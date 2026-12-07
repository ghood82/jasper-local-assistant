// Minimal Model Context Protocol (MCP) client for user-added connectors.
//
// Two transports, both from the MCP spec:
//   - "http":  Streamable HTTP (JSON or SSE replies, optional Mcp-Session-Id).
//   - "stdio": a local command that speaks newline-delimited JSON-RPC on
//              stdin/stdout (how most published MCP servers run).
//
// Only tools/list and tools/call are used. Responses are size-capped and every
// request has a timeout, so a misbehaving server cannot hang the local agent.

import { spawn } from 'node:child_process';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
const CLIENT_INFO = { name: 'jasper-local-agent', version: '1.0.0' };
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_STDERR_CHARS = 4000;

function rpcError(message, code) {
  const error = new Error(message);
  if (code !== undefined) error.code = code;
  return error;
}

function parseServerSentEvents(text, id) {
  const payloads = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try { payloads.push(JSON.parse(data)); } catch { /* keepalive frame */ }
  }
  return payloads.find(item => item?.id === id && (item.result || item.error))
    || payloads.find(item => item?.result || item?.error)
    || null;
}

async function readCapped(response, controller) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        controller.abort();
        throw rpcError('Connector response exceeded the 1 MiB limit.', 'MCP_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}

// ---------------------------------------------------------------------------
// Streamable HTTP
// ---------------------------------------------------------------------------

export function createHttpMcpSession({ url, headers = {}, timeoutMs = 15000, fetchImpl = fetch }) {
  let sessionId = '';
  let nextId = 1;
  let initialized = false;

  async function send(method, params, { notification = false } = {}) {
    const id = notification ? undefined : nextId++;
    const body = notification ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
          ...headers,
          ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
        },
        body: JSON.stringify(body),
      });
      const text = await readCapped(response, controller);
      const nextSession = response.headers.get('mcp-session-id');
      if (nextSession) sessionId = nextSession;
      if (notification) return null;
      if (response.status === 401 || response.status === 403) throw rpcError(Object.keys(headers).length ? 'The connector rejected the saved token. Open it in Settings › Connectors & plugins and save a new one.' : 'The connector needs a token. Open it in Settings › Connectors & plugins and save one.', 'MCP_UNAUTHORIZED');
      if (!response.ok) throw rpcError(`The connector answered HTTP ${response.status}.`, 'MCP_HTTP_ERROR');
      const contentType = response.headers.get('content-type') || '';
      let payload = null;
      if (contentType.includes('text/event-stream') || /^(event|data):/m.test(text)) payload = parseServerSentEvents(text, id);
      if (!payload) { try { payload = JSON.parse(text); } catch { payload = null; } }
      if (!payload) throw rpcError('The connector sent a reply Jasper could not read.', 'MCP_BAD_REPLY');
      if (payload.error) throw rpcError(String(payload.error.message || 'The connector reported an error.'), payload.error.code);
      return payload.result;
    } catch (error) {
      if (error?.name === 'AbortError') throw rpcError('The connector took too long to answer.', 'MCP_TIMEOUT');
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function ensureInitialized() {
    if (initialized) return;
    await send('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO });
    await send('notifications/initialized', {}, { notification: true }).catch(() => undefined);
    initialized = true;
  }

  return {
    transport: 'http',
    async listTools() {
      await ensureInitialized();
      const tools = [];
      let cursor;
      for (let page = 0; page < 10; page += 1) {
        const result = await send('tools/list', cursor ? { cursor } : {});
        tools.push(...(Array.isArray(result?.tools) ? result.tools : []));
        cursor = result?.nextCursor;
        if (!cursor) break;
      }
      return tools;
    },
    async callTool(name, args = {}) {
      await ensureInitialized();
      return send('tools/call', { name, arguments: args });
    },
    async close() {
      initialized = false;
      sessionId = '';
    },
  };
}

// ---------------------------------------------------------------------------
// stdio
// ---------------------------------------------------------------------------

export function createStdioMcpSession({ command, args = [], env = {}, cwd, timeoutMs = 20000, spawnImpl = spawn }) {
  let child = null;
  let buffer = '';
  let stderr = '';
  let nextId = 1;
  let initialized = null;
  const pending = new Map();

  function failAll(error) {
    for (const entry of pending.values()) { clearTimeout(entry.timer); entry.reject(error); }
    pending.clear();
  }

  function start() {
    if (child) return;
    // No shell: the command and its arguments are passed straight to the OS.
    child = spawnImpl(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > MAX_RESPONSE_BYTES * 2) {
        failAll(rpcError('Connector output exceeded the size limit.', 'MCP_RESPONSE_TOO_LARGE'));
        stop();
        return;
      }
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); } catch { continue; }
        if (message?.id === undefined || !pending.has(message.id)) continue;
        const entry = pending.get(message.id);
        pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(rpcError(String(message.error.message || 'The connector reported an error.'), message.error.code));
        else entry.resolve(message.result);
      }
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-MAX_STDERR_CHARS); });
    child.on('error', error => {
      failAll(rpcError(error?.code === 'ENOENT' ? `Jasper could not find the command "${command}".` : 'The connector command could not start.', 'MCP_SPAWN_FAILED'));
      child = null; initialized = null;
    });
    child.on('exit', () => {
      failAll(rpcError('The connector command stopped.', 'MCP_EXITED'));
      child = null; initialized = null;
    });
  }

  function stop() {
    if (!child) return;
    const running = child;
    child = null; initialized = null;
    try { running.stdin.end(); } catch { /* already closed */ }
    try { running.kill('SIGTERM'); } catch { /* already gone */ }
    const killer = setTimeout(() => { try { running.kill('SIGKILL'); } catch { /* gone */ } }, 2000);
    killer.unref?.();
  }

  function write(message) {
    if (!child?.stdin?.writable) throw rpcError('The connector command is not running.', 'MCP_EXITED');
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  function request(method, params = {}) {
    start();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(rpcError('The connector took too long to answer.', 'MCP_TIMEOUT'));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      try { write({ jsonrpc: '2.0', id, method, params }); } catch (error) {
        clearTimeout(timer); pending.delete(id); reject(error);
      }
    });
  }

  async function ensureInitialized() {
    if (!initialized) {
      initialized = (async () => {
        await request('initialize', { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO });
        write({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
      })();
      initialized.catch(() => { initialized = null; });
    }
    return initialized;
  }

  return {
    transport: 'stdio',
    async listTools() {
      await ensureInitialized();
      const tools = [];
      let cursor;
      for (let page = 0; page < 10; page += 1) {
        const result = await request('tools/list', cursor ? { cursor } : {});
        tools.push(...(Array.isArray(result?.tools) ? result.tools : []));
        cursor = result?.nextCursor;
        if (!cursor) break;
      }
      return tools;
    },
    async callTool(name, toolArgs = {}) {
      await ensureInitialized();
      return request('tools/call', { name, arguments: toolArgs });
    },
    lastError() { return stderr.trim().split('\n').slice(-3).join('\n'); },
    async close() { failAll(rpcError('The connector was closed.', 'MCP_CLOSED')); stop(); },
  };
}

// Flattens an MCP tools/call result into plain text for the voice model.
export function mcpResultText(result, maxChars = 8000) {
  const parts = [];
  for (const item of Array.isArray(result?.content) ? result.content : []) {
    if (item?.type === 'text') parts.push(String(item.text || ''));
    else if (item?.type === 'resource' && item.resource?.text) parts.push(String(item.resource.text));
    else if (item?.type === 'image') parts.push('[image returned]');
    else if (item?.type === 'resource_link' && item.uri) parts.push(`[link: ${String(item.name || item.uri)}]`);
  }
  if (!parts.length && result?.structuredContent) parts.push(JSON.stringify(result.structuredContent));
  const text = parts.join('\n').trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n…(trimmed)` : text;
}
