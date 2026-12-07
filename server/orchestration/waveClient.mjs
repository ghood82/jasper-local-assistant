import { executionFetch as fetch } from '../security/executionContext.mjs';
// Wave MCP client.
//
// Wave's MCP endpoint is read-only and exposes meeting/session search,
// metadata, folders, and transcripts. Jasper keeps this optional so missing
// Wave credentials never break local meeting recording or local memory.

const DEFAULT_WAVE_MCP_URL = 'https://mcp.wave.co';
const DEFAULT_WAVE_TIMEOUT_MS = 12000;
const DEFAULT_WAVE_PROTOCOL_VERSION = '2025-11-25';
const DEFAULT_WAVE_LIMIT = 10;

const WAVE_TOOL_NAMES = new Set([
  'search_sessions',
  'list_sessions',
  'list_folders',
  'get_session',
  'get_transcript',
]);

let nextJsonRpcId = 1;

function cleanString(value) {
  return String(value || '').trim();
}

function isPlaceholderToken(value) {
  return !value || /^your[_-]/i.test(value) || /token_here$/i.test(value);
}

function getWaveConfig() {
  const url = cleanString(process.env.WAVE_MCP_URL) || DEFAULT_WAVE_MCP_URL;
  const rawAccessToken = cleanString(
    process.env.WAVE_MCP_ACCESS_TOKEN ||
    process.env.WAVE_MCP_TOKEN
  );
  const accessToken = isPlaceholderToken(rawAccessToken) ? '' : rawAccessToken;

  return {
    label: 'Wave MCP',
    url,
    accessToken,
    timeoutMs: Number(process.env.WAVE_MCP_TIMEOUT_MS || DEFAULT_WAVE_TIMEOUT_MS),
    protocolVersion: cleanString(process.env.WAVE_MCP_PROTOCOL_VERSION) || DEFAULT_WAVE_PROTOCOL_VERSION,
  };
}

function redactWaveSecrets(value) {
  return String(value || '')
    .replace(/wave_mcp_[A-Za-z0-9._-]+/g, 'wave_mcp_***')
    .replace(/(Authorization:\s*Bearer\s+)[^\s]+/gi, '$1***');
}

function redactUrl(rawUrl) {
  if (!rawUrl) return '';
  try {
    const url = new URL(rawUrl);
    for (const key of ['token', 'access_token', 'key']) {
      if (url.searchParams.has(key)) url.searchParams.set(key, '***');
    }
    return url.toString();
  } catch {
    return redactWaveSecrets(rawUrl);
  }
}

function describeMissingConfig(config) {
  if (config.accessToken) return null;
  return 'Wave MCP is not configured. Create a static MCP token at app.wave.co/settings/integrations/mcp, then set WAVE_MCP_ACCESS_TOKEN in .env.local.';
}

function tokenWarnings(config) {
  if (!config.accessToken) return [];
  if (!config.accessToken.startsWith('wave_mcp_')) {
    return ['WAVE_MCP_ACCESS_TOKEN does not start with wave_mcp_. Wave MCP static tokens normally use that prefix.'];
  }
  return [];
}

function mcpHeaders(config, sessionId = '') {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${config.accessToken}`,
    'MCP-Protocol-Version': config.protocolVersion,
    ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
  };
}

function parseServerSentJson(text) {
  const payloads = [];
  for (const line of String(text || '').split(/\r?\n/)) {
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
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function mcpRequest(config, method, params = {}, options = {}) {
  const id = options.notification ? undefined : nextJsonRpcId++;
  const body = options.notification
    ? { jsonrpc: '2.0', method, params }
    : { jsonrpc: '2.0', id, method, params };

  const response = await fetchWithTimeout(
    config.url,
    {
      method: 'POST',
      headers: mcpHeaders(config, options.sessionId),
      body: JSON.stringify(body),
    },
    config.timeoutMs
  );

  const responseText = await response.text().catch(() => '');
  const payload = parseMcpPayload(responseText, response.headers.get('content-type') || '');

  if (!response.ok) {
    const detail = payload?.error?.message || payload?.error || responseText || response.statusText;
    throw new Error(redactWaveSecrets(`${config.label} request failed (${response.status}): ${detail}`));
  }

  if (payload?.error) {
    const detail = payload.error.message || JSON.stringify(payload.error);
    const error = new Error(redactWaveSecrets(detail));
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

export async function callWaveTool(name, toolArgs = {}) {
  if (!WAVE_TOOL_NAMES.has(name)) {
    return {
      ok: false,
      message: `Unsupported Wave MCP tool: ${name || '(missing)'}.`,
      allowedTools: [...WAVE_TOOL_NAMES],
    };
  }

  const config = getWaveConfig();
  const missing = describeMissingConfig(config);
  if (missing) return { ok: false, message: missing, allowedTools: [...WAVE_TOOL_NAMES] };

  try {
    const direct = await mcpRequest(config, 'tools/call', { name, arguments: toolArgs });
    return { ok: true, result: direct.payload?.result, sessionId: direct.sessionId, warnings: tokenWarnings(config) };
  } catch (error) {
    if (!shouldRetryWithInitialize(error)) throw error;
  }

  const initialized = await mcpRequest(config, 'initialize', {
    protocolVersion: config.protocolVersion,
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
  return { ok: true, result: called.payload?.result, sessionId: called.sessionId, warnings: tokenWarnings(config) };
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

function normalizeToolResult(tool, called, message, extras = {}) {
  const text = toolText(called.result);
  const parsed = parseJsonText(text);
  const structured = called.result?.structuredContent || null;
  return {
    ok: true,
    message,
    mode: 'remote_mcp',
    provider: 'wave',
    tool,
    text,
    data: structured || parsed || null,
    warnings: called.warnings || [],
    ...extras,
  };
}

function safeErrorMessage(error) {
  return redactWaveSecrets(error instanceof Error ? error.message : String(error));
}

function clampLimit(value, fallback = DEFAULT_WAVE_LIMIT, max = 50) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(Math.floor(num), max);
}

function optionalString(value) {
  const cleaned = cleanString(value);
  return cleaned ? cleaned : undefined;
}

function sessionIdFromArgs(args = {}) {
  return optionalString(args.session_id || args.sessionId || args.id);
}

export function getWaveAdapterStatus() {
  const config = getWaveConfig();
  const missing = [];
  if (!config.accessToken) missing.push('WAVE_MCP_ACCESS_TOKEN');

  return {
    configured: Boolean(config.accessToken),
    ready: Boolean(config.accessToken),
    mode: 'remote_mcp',
    url: redactUrl(config.url),
    required: ['WAVE_MCP_ACCESS_TOKEN'],
    optional: ['WAVE_MCP_URL', 'WAVE_MCP_TIMEOUT_MS'],
    missing,
    allowedTools: [...WAVE_TOOL_NAMES],
    dataScope: 'read-only user-owned Wave sessions, folders, summaries, transcripts, and semantic search',
    warnings: tokenWarnings(config),
  };
}

export async function waveListSessions(args = {}) {
  const type = optionalString(args.type || args.sessionType);
  const toolArgs = {
    limit: clampLimit(args.limit),
    ...(type ? { type } : {}),
    ...(optionalString(args.since) ? { since: optionalString(args.since) } : {}),
    ...(optionalString(args.cursor) ? { cursor: optionalString(args.cursor) } : {}),
    ...(optionalString(args.folder) ? { folder: optionalString(args.folder) } : {}),
  };

  try {
    const called = await callWaveTool('list_sessions', toolArgs);
    if (!called.ok) return called;
    return normalizeToolResult('list_sessions', called, 'Wave sessions listed.', { limit: toolArgs.limit });
  } catch (error) {
    return { ok: false, message: `Wave session list failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveSearchSessions(args = {}) {
  const query = cleanString(args.query || args.text || args.content);
  if (!query) return { ok: false, message: 'wave_search_sessions requires a non-empty query.' };

  const toolArgs = {
    query,
    limit: clampLimit(args.limit),
    ...(optionalString(args.folder) ? { folder: optionalString(args.folder) } : {}),
  };

  try {
    const called = await callWaveTool('search_sessions', toolArgs);
    if (!called.ok) return called;
    return normalizeToolResult('search_sessions', called, 'Wave session search completed.', {
      query,
      limit: toolArgs.limit,
    });
  } catch (error) {
    return { ok: false, message: `Wave session search failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveListFolders() {
  try {
    const called = await callWaveTool('list_folders', {});
    if (!called.ok) return called;
    return normalizeToolResult('list_folders', called, 'Wave folders listed.');
  } catch (error) {
    return { ok: false, message: `Wave folder list failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveGetSession(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  if (!sessionId) return { ok: false, message: 'wave_get_session requires sessionId.' };

  const toolArgs = {
    session_id: sessionId,
    ...(typeof args.includeTranscript === 'boolean' ? { include_transcript: args.includeTranscript } : {}),
    ...(typeof args.include_transcript === 'boolean' ? { include_transcript: args.include_transcript } : {}),
  };

  try {
    const called = await callWaveTool('get_session', toolArgs);
    if (!called.ok) return called;
    return normalizeToolResult('get_session', called, 'Wave session loaded.', { sessionId });
  } catch (error) {
    return { ok: false, message: `Wave session load failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveGetTranscript(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  if (!sessionId) return { ok: false, message: 'wave_get_transcript requires sessionId.' };

  const requestedFormat = cleanString(args.format) || 'speaker_labeled';
  const format = ['segments', 'plain', 'speaker_labeled'].includes(requestedFormat)
    ? requestedFormat
    : 'speaker_labeled';

  try {
    const called = await callWaveTool('get_transcript', { session_id: sessionId, format });
    if (!called.ok) return called;
    return normalizeToolResult('get_transcript', called, 'Wave transcript loaded.', { sessionId, format });
  } catch (error) {
    return { ok: false, message: `Wave transcript load failed: ${safeErrorMessage(error)}` };
  }
}
