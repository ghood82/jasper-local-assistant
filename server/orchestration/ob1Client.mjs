import { executionFetch as fetch } from '../security/executionContext.mjs';
// OB1 / Open Brain client.
//
// Official OB1 exposes memory through a remote MCP Edge Function, not direct
// anonymous Supabase REST. This adapter keeps OB1 optional: missing credentials
// return structured ok:false results and Jasper's local memory remains usable.

const DEFAULT_OB1_TIMEOUT_MS = Number(process.env.OB1_MCP_TIMEOUT_MS || 12000);
const DEFAULT_OB1_SEARCH_LIMIT = 8;

const BRAIN_TOOL_NAMES = new Set([
  'search',
  'fetch',
  'search_thoughts',
  'list_thoughts',
  'thought_stats',
  'capture_thought',
]);

const FAMILY_CALENDAR_TOOL_NAMES = new Set([
  'add_family_member',
  'add_activity',
  'get_week_schedule',
  'search_activities',
  'add_important_date',
  'get_upcoming_dates',
]);

let nextJsonRpcId = 1;

function cleanUrl(value) {
  return String(value || '').trim();
}

function cleanKey(value) {
  return String(value || '').trim();
}

function getBrainConfig() {
  const url = cleanUrl(
    process.env.OB1_MCP_URL ||
    process.env.OPEN_BRAIN_MCP_URL ||
    process.env.OB1_REMOTE_MCP_URL
  );
  const accessKey = cleanKey(
    process.env.OB1_MCP_ACCESS_KEY ||
    process.env.OPEN_BRAIN_MCP_ACCESS_KEY ||
    process.env.OB1_ACCESS_KEY
  );
  return {
    kind: 'brain',
    label: 'Open Brain MCP',
    url,
    accessKey,
    timeoutMs: DEFAULT_OB1_TIMEOUT_MS,
  };
}

function getFamilyCalendarConfig() {
  const url = cleanUrl(
    process.env.OB1_CALENDAR_MCP_URL ||
    process.env.OB1_FAMILY_CALENDAR_MCP_URL ||
    process.env.FAMILY_CALENDAR_MCP_URL
  );
  const accessKey = cleanKey(
    process.env.OB1_CALENDAR_MCP_ACCESS_KEY ||
    process.env.OB1_FAMILY_CALENDAR_MCP_ACCESS_KEY ||
    process.env.FAMILY_CALENDAR_MCP_ACCESS_KEY ||
    process.env.OB1_MCP_ACCESS_KEY ||
    process.env.OPEN_BRAIN_MCP_ACCESS_KEY ||
    process.env.OB1_ACCESS_KEY
  );
  return {
    kind: 'family_calendar',
    label: 'OB1 Family Calendar MCP',
    url,
    accessKey,
    timeoutMs: DEFAULT_OB1_TIMEOUT_MS,
  };
}

function describeMissingConfig(config) {
  const missing = [];
  if (!config.url) {
    missing.push(config.kind === 'family_calendar' ? 'OB1_CALENDAR_MCP_URL' : 'OB1_MCP_URL');
  }
  if (!config.accessKey) {
    missing.push(config.kind === 'family_calendar' ? 'OB1_CALENDAR_MCP_ACCESS_KEY or OB1_MCP_ACCESS_KEY' : 'OB1_MCP_ACCESS_KEY');
  }
  if (!missing.length) return null;
  return `${config.label} is not configured. Set ${missing.join(' and ')}. Jasper will keep using local memory until OB1 is ready.`;
}

function redactUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const url = new URL(rawUrl);
    if (url.searchParams.has('key')) url.searchParams.set('key', '***');
    return url.toString();
  } catch {
    return rawUrl.replace(/([?&]key=)[^&]+/i, '$1***');
  }
}

function urlWithAccessKey(rawUrl, accessKey) {
  const url = new URL(rawUrl);
  if (!url.searchParams.has('key')) url.searchParams.set('key', accessKey);
  return url.toString();
}

function mcpHeaders(accessKey, sessionId = '') {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'x-brain-key': accessKey,
    'x-access-key': accessKey,
    ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
  };
}

function parseServerSentJson(text) {
  const payloads = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      payloads.push(JSON.parse(data));
    } catch {
      // Ignore non-JSON SSE keepalive frames.
    }
  }
  return payloads.find(item => item?.result || item?.error) || payloads[0] || null;
}

function parseMcpPayload(text, contentType = '') {
  if (!text) return null;
  if (contentType.includes('text/event-stream') || /^event:|^data:/m.test(text)) {
    const sse = parseServerSentJson(text);
    if (sse) return sse;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { result: { content: [{ type: 'text', text }] } };
  }
}

async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: init.signal ? AbortSignal.any([controller.signal, init.signal]) : controller.signal });
    const limit = 1024 * 1024;
    const reader = response.body?.getReader();
    if (!reader) return { response, responseText: '' };
    const chunks = []; let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          controller.abort();
          void reader.cancel().catch(() => undefined);
          const error = new Error('Memory connector response exceeded the 1 MiB limit.');
          error.code = 'MCP_RESPONSE_TOO_LARGE';
          throw error;
        }
        chunks.push(value);
      }
      return { response, responseText: Buffer.concat(chunks).toString('utf8') };
    } finally { reader.releaseLock(); }
  } finally {
    clearTimeout(timeout);
  }
}

async function mcpRequest(config, method, params = {}, options = {}) {
  const id = options.notification ? undefined : nextJsonRpcId++;
  const body = options.notification
    ? { jsonrpc: '2.0', method, params }
    : { jsonrpc: '2.0', id, method, params };

  const { response, responseText } = await fetchWithTimeout(
    config.kind === 'custom' ? config.url : urlWithAccessKey(config.url, config.accessKey),
    {
      method: 'POST',
      signal: config.signal,
      ...(config.kind === 'custom' ? { redirect: 'error' } : {}),
      headers: mcpHeaders(config.accessKey, options.sessionId),
      body: JSON.stringify(body),
    },
    config.timeoutMs
  );

  const payload = parseMcpPayload(responseText, response.headers.get('content-type') || '');

  if (!response.ok) {
    const detail = payload?.error?.message || payload?.error || responseText || response.statusText;
    throw new Error(`${config.label} request failed (${response.status}): ${detail}`);
  }

  if (payload?.error) {
    const detail = payload.error.message || JSON.stringify(payload.error);
    const error = new Error(detail);
    error.code = payload.error.code;
    throw error;
  }

  return {
    payload,
    sessionId: response.headers.get('mcp-session-id') || options.sessionId || '',
  };
}

function shouldRetryWithInitialize(error) {
  return /initiali[sz]ed|initiali[sz]ation|session/i.test(String(error?.message || ''));
}

async function callMcpTool(config, name, toolArgs = {}) {
  if (!config.url || !config.accessKey) {
    return { ok: false, message: describeMissingConfig(config) };
  }

  try {
    const direct = await mcpRequest(config, 'tools/call', { name, arguments: toolArgs });
    return { ok: true, result: direct.payload?.result, sessionId: direct.sessionId };
  } catch (error) {
    if (!shouldRetryWithInitialize(error)) throw error;
  }

  const initialized = await mcpRequest(config, 'initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'jasper-local-agent', version: '1.0.0' },
  });
  await mcpRequest(config, 'notifications/initialized', {}, {
    notification: true,
    sessionId: initialized.sessionId,
  }).catch(() => undefined);

  const called = await mcpRequest(config, 'tools/call', { name, arguments: toolArgs }, {
    sessionId: initialized.sessionId,
  });
  return { ok: true, result: called.payload?.result, sessionId: called.sessionId };
}

function toolText(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content
    .map(item => item?.type === 'text' ? String(item.text || '') : '')
    .filter(Boolean)
    .join('\n')
    .trim();
}

function parseJsonText(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function clampLimit(value, fallback = DEFAULT_OB1_SEARCH_LIMIT, max = 50) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(Math.floor(num), max);
}

export function getOB1AdapterStatus() {
  const brain = getBrainConfig();
  const calendar = getFamilyCalendarConfig();
  return {
    configured: Boolean(brain.url && brain.accessKey),
    ready: Boolean(brain.url && brain.accessKey),
    mode: 'remote_mcp',
    url: redactUrl(brain.url),
    required: ['OB1_MCP_URL', 'OB1_MCP_ACCESS_KEY'],
    missing: [!brain.url ? 'OB1_MCP_URL' : '', !brain.accessKey ? 'OB1_MCP_ACCESS_KEY' : ''].filter(Boolean),
    mirrorMode: process.env.JASPER_OB1_MIRROR_MODE || 'mirror',
    familyCalendar: {
      configured: Boolean(calendar.url && calendar.accessKey),
      ready: Boolean(calendar.url && calendar.accessKey),
      url: redactUrl(calendar.url),
      required: ['OB1_CALENDAR_MCP_URL', 'OB1_CALENDAR_MCP_ACCESS_KEY or OB1_MCP_ACCESS_KEY'],
      missing: [
        !calendar.url ? 'OB1_CALENDAR_MCP_URL' : '',
        !calendar.accessKey ? 'OB1_CALENDAR_MCP_ACCESS_KEY or OB1_MCP_ACCESS_KEY' : '',
      ].filter(Boolean),
    },
  };
}

export async function ob1Search(args = {}) {
  const query = String(args.query || '').trim();
  if (!query) return { ok: false, message: 'ob1_search requires a non-empty "query".' };

  const config = getBrainConfig();
  const missing = describeMissingConfig(config);
  if (missing) return { ok: false, message: missing };

  const limit = clampLimit(args.limit);
  const threshold = Number.isFinite(Number(args.threshold)) ? Number(args.threshold) : 0.5;
  const tool = args.compatibility === true ? 'search' : 'search_thoughts';

  try {
    const called = await callMcpTool(config, tool, tool === 'search'
      ? { query }
      : { query, limit, threshold });
    const text = toolText(called.result);
    const parsed = parseJsonText(text);
    return {
      ok: true,
      message: 'OB1 search completed.',
      mode: 'remote_mcp',
      tool,
      query,
      limit,
      threshold,
      text,
      results: Array.isArray(parsed?.results) ? parsed.results : [],
    };
  } catch (error) {
    return {
      ok: false,
      message: `OB1 search failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function ob1Capture(args = {}) {
  const config = getBrainConfig();
  const missing = describeMissingConfig(config);
  if (missing) return { ok: false, message: missing };

  const content = String(args.content || args.text || '').trim();
  if (!content) return { ok: false, message: 'ob1_capture requires non-empty "content" or "text".' };

  try {
    const called = await callMcpTool(config, 'capture_thought', { content });
    return {
      ok: true,
      message: toolText(called.result) || 'OB1 thought captured.',
      mode: 'remote_mcp',
      tool: 'capture_thought',
    };
  } catch (error) {
    return {
      ok: false,
      message: `OB1 capture failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function ob1ListThoughts(args = {}) {
  const config = getBrainConfig();
  const missing = describeMissingConfig(config);
  if (missing) return { ok: false, message: missing };

  const toolArgs = {
    limit: clampLimit(args.limit, 10),
    ...(args.type ? { type: String(args.type) } : {}),
    ...(args.topic ? { topic: String(args.topic) } : {}),
    ...(args.person ? { person: String(args.person) } : {}),
    ...(args.days ? { days: Number(args.days) } : {}),
  };

  try {
    const called = await callMcpTool(config, 'list_thoughts', toolArgs);
    return {
      ok: true,
      message: 'OB1 thoughts listed.',
      text: toolText(called.result),
      tool: 'list_thoughts',
    };
  } catch (error) {
    return {
      ok: false,
      message: `OB1 list failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function ob1ThoughtStats() {
  const config = getBrainConfig();
  const missing = describeMissingConfig(config);
  if (missing) return { ok: false, message: missing };

  try {
    const called = await callMcpTool(config, 'thought_stats', {});
    return {
      ok: true,
      message: 'OB1 thought stats loaded.',
      text: toolText(called.result),
      tool: 'thought_stats',
    };
  } catch (error) {
    return {
      ok: false,
      message: `OB1 stats failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

export async function ob1FamilyCalendar(args = {}) {
  const tool = String(args.tool || args.calendarTool || '').trim();
  if (!FAMILY_CALENDAR_TOOL_NAMES.has(tool)) {
    return {
      ok: false,
      message: `Unsupported OB1 family calendar tool: ${tool || '(missing)'}.`,
      allowedTools: [...FAMILY_CALENDAR_TOOL_NAMES],
    };
  }

  const config = getFamilyCalendarConfig();
  const missing = describeMissingConfig(config);
  if (missing) return { ok: false, message: missing, allowedTools: [...FAMILY_CALENDAR_TOOL_NAMES] };

  const input = args.input && typeof args.input === 'object' ? args.input : {};
  try {
    const called = await callMcpTool(config, tool, input);
    return {
      ok: true,
      message: `OB1 family calendar tool completed: ${tool}.`,
      tool,
      text: toolText(called.result),
    };
  } catch (error) {
    return {
      ok: false,
      message: `OB1 family calendar failed: ${error instanceof Error ? error.message : String(error)}`,
      tool,
    };
  }
}

export function isOB1Configured() {
  const config = getBrainConfig();
  return Boolean(config.url && config.accessKey);
}

// Generic remote MCP tool call for user-configured memory connectors. Reuses
// the same Streamable HTTP transport, SSE parsing, and lazy initialize retry
// as the official OB1 path.
export async function callRemoteMcpTool({ url, accessKey, label = 'Remote MCP memory server', timeoutMs = DEFAULT_OB1_TIMEOUT_MS, signal }, toolName, toolArgs = {}) {
  const config = {
    kind: 'custom',
    signal,
    label,
    url: cleanUrl(url),
    accessKey: cleanKey(accessKey),
    timeoutMs: Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : DEFAULT_OB1_TIMEOUT_MS,
  };
  if (!config.url) return { ok: false, message: `${label} is missing a server URL.` };
  if (!config.accessKey) return { ok: false, message: `${label} is missing an access key.` };
  try {
    const called = await callMcpTool(config, toolName, toolArgs);
    if (called.result?.isError) return { ok: false, message: `${label} reported a tool error.` };
    return { ok: true, text: toolText(called.result), result: called.result };
  } catch (error) {
    if (error?.code === 'MCP_RESPONSE_TOO_LARGE') return { ok: false, message: 'Memory connector response exceeded the 1 MiB limit.' };
    return { ok: false, message: `${label} call failed; check the server URL, access key, and connection.` };
  }
}

export function shouldMirrorToOB1() {
  const mode = String(process.env.JASPER_OB1_MIRROR_MODE || 'mirror').trim().toLowerCase();
  return mode !== 'off' && mode !== 'ask' && isOB1Configured();
}
