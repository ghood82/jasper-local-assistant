import { executionFetch as fetch } from '../security/executionContext.mjs';
// Wave Developer API client.
//
// Use this for durable workflows, synchronization, writeback, folders,
// events, webhooks, media, and account/status checks. Quick assistant-facing
// meeting retrieval still uses Wave MCP.

const DEFAULT_WAVE_API_BASE_URL = 'https://api.wave.co/v1';
const DEFAULT_WAVE_API_TIMEOUT_MS = 12000;
const DEFAULT_WAVE_API_LIMIT = 20;

const WRITE_ACTIONS = new Set([
  'wave_api_update_session',
  'wave_api_update_action_items',
  'wave_api_create_folder',
  'wave_api_add_session_to_folder',
  'wave_api_remove_session_from_folder',
  'wave_api_ack_events',
  'wave_api_create_webhook',
  'wave_api_update_webhook',
  'wave_api_delete_webhook',
  'wave_api_rotate_webhook_secret',
  'wave_api_test_webhook',
]);

function cleanString(value) {
  return String(value || '').trim();
}

function isPlaceholderToken(value) {
  return !value || /^your[_-]/i.test(value) || /token_here$/i.test(value);
}

function getWaveApiConfig() {
  const rawToken = cleanString(process.env.WAVE_API_TOKEN || process.env.WAVE_DEVELOPER_API_TOKEN);
  const token = isPlaceholderToken(rawToken) ? '' : rawToken;
  return {
    label: 'Wave API',
    baseUrl: cleanString(process.env.WAVE_API_BASE_URL) || DEFAULT_WAVE_API_BASE_URL,
    token,
    timeoutMs: Number(process.env.WAVE_API_TIMEOUT_MS || DEFAULT_WAVE_API_TIMEOUT_MS),
  };
}

function redactWaveSecrets(value) {
  return String(value || '')
    .replace(/wave_api_[A-Za-z0-9._-]+/g, 'wave_api_***')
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

function tokenWarnings(config) {
  if (!config.token) return [];
  if (!config.token.startsWith('wave_api_')) {
    return ['WAVE_API_TOKEN does not start with wave_api_. Wave Developer API tokens normally use that prefix.'];
  }
  return [];
}

function describeMissingConfig(config) {
  if (config.token) return null;
  return 'Wave API is not configured. Create a Developer API token at app.wave.co/settings/integrations/api, then set WAVE_API_TOKEN in .env.local.';
}

function safeErrorMessage(error) {
  return redactWaveSecrets(error instanceof Error ? error.message : String(error));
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

function buildUrl(config, path, query = {}) {
  const base = config.baseUrl.endsWith('/') ? config.baseUrl : `${config.baseUrl}/`;
  const url = new URL(String(path || '').replace(/^\/+/, ''), base);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item !== undefined && item !== null && item !== '') url.searchParams.append(key, String(item));
      }
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function waveApiRequest(path, {
  method = 'GET',
  query = {},
  body,
  headers = {},
  writeAction = '',
  confirmed = false,
} = {}) {
  const config = getWaveApiConfig();
  const missing = describeMissingConfig(config);
  if (missing) return { ok: false, message: missing, required: ['WAVE_API_TOKEN'] };

  if (writeAction && WRITE_ACTIONS.has(writeAction) && confirmed !== true) {
    return {
      ok: true,
      staged: true,
      requiresConfirmation: true,
      message: `Wave API write staged for ${writeAction}. Ask the user to confirm before calling again with confirmed true.`,
      action: writeAction,
    };
  }

  const requestHeaders = {
    Accept: 'application/json',
    Authorization: `Bearer ${config.token}`,
    ...headers,
  };

  const init = { method, headers: requestHeaders };
  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const response = await fetchWithTimeout(buildUrl(config, path, query), init, config.timeoutMs);
  const text = await response.text().catch(() => '');
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { text };
    }
  }

  if (!response.ok) {
    const detail = payload?.error?.message || payload?.error?.code || payload?.text || response.statusText;
    return {
      ok: false,
      message: redactWaveSecrets(`Wave API request failed (${response.status}): ${detail}`),
      status: response.status,
      error: payload?.error || null,
    };
  }

  return {
    ok: true,
    message: 'Wave API request completed.',
    data: payload,
    rateLimit: {
      limit: response.headers.get('x-ratelimit-limit') || '',
      remaining: response.headers.get('x-ratelimit-remaining') || '',
      reset: response.headers.get('x-ratelimit-reset') || '',
    },
    warnings: tokenWarnings(config),
  };
}

function clampLimit(value, fallback = DEFAULT_WAVE_API_LIMIT, max = 50) {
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

function folderIdFromArgs(args = {}) {
  return optionalString(args.folderId || args.folder_id || args.folder);
}

function webhookIdFromArgs(args = {}) {
  return optionalString(args.webhookId || args.webhook_id || args.id);
}

function getWriteBody(args = {}, allowedKeys = []) {
  if (args.input && typeof args.input === 'object' && !Array.isArray(args.input)) return args.input;
  const body = {};
  for (const key of allowedKeys) {
    if (args[key] !== undefined) body[key] = args[key];
  }
  return body;
}

function response(message, result, extras = {}) {
  // Keep failure and staged results untouched: replacing a staged result's
  // message with the success text would report an unsent write as completed.
  if (!result?.ok || result?.staged) {
    return {
      ...result,
      provider: 'wave_api',
      ...extras,
    };
  }
  return {
    ...result,
    message,
    provider: 'wave_api',
    ...extras,
  };
}

export function getWaveApiStatus() {
  const config = getWaveApiConfig();
  const missing = [];
  if (!config.token) missing.push('WAVE_API_TOKEN');
  return {
    configured: Boolean(config.token),
    ready: Boolean(config.token),
    mode: 'rest_api',
    baseUrl: redactUrl(config.baseUrl),
    required: ['WAVE_API_TOKEN'],
    optional: ['WAVE_API_BASE_URL', 'WAVE_API_TIMEOUT_MS'],
    missing,
    supportedScopes: [
      'sessions:read',
      'sessions:write',
      'sessions:search',
      'transcripts:read',
      'media:read',
      'account:read',
      'webhooks:manage',
      'events:read',
      'folders:write',
    ],
    writeConfirmationRequired: true,
    warnings: tokenWarnings(config),
  };
}

export async function waveApiAccount() {
  try {
    return response('Wave account loaded.', await waveApiRequest('/account'));
  } catch (error) {
    return { ok: false, message: `Wave account load failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiListSessions(args = {}) {
  const tag = args.tags || args.tag;
  const query = {
    limit: clampLimit(args.limit),
    cursor: optionalString(args.cursor),
    type: optionalString(args.type || args.sessionType),
    since: optionalString(args.since),
    folder: optionalString(args.folder),
    tag,
    tag_mode: optionalString(args.tagMode || args.tag_mode),
  };
  try {
    return response('Wave API sessions listed.', await waveApiRequest('/sessions', { query }));
  } catch (error) {
    return { ok: false, message: `Wave API session list failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiGetSession(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  if (!sessionId) return { ok: false, message: 'wave_api_get_session requires sessionId.' };
  try {
    return response('Wave API session loaded.', await waveApiRequest(`/sessions/${encodeURIComponent(sessionId)}`), { sessionId });
  } catch (error) {
    return { ok: false, message: `Wave API session load failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiSearchSessions(args = {}) {
  const queryText = cleanString(args.query || args.text || args.content);
  if (!queryText) return { ok: false, message: 'wave_api_search_sessions requires a non-empty query.' };
  const body = {
    query: queryText,
    limit: clampLimit(args.limit),
    ...(optionalString(args.folder) ? { folder: optionalString(args.folder) } : {}),
  };
  try {
    return response('Wave API session search completed.', await waveApiRequest('/sessions/search', {
      method: 'POST',
      body,
    }), { query: queryText });
  } catch (error) {
    return { ok: false, message: `Wave API search failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiGetTranscript(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  if (!sessionId) return { ok: false, message: 'wave_api_get_transcript requires sessionId.' };
  try {
    return response('Wave API transcript loaded.', await waveApiRequest(`/sessions/${encodeURIComponent(sessionId)}/transcript`), { sessionId });
  } catch (error) {
    return { ok: false, message: `Wave API transcript load failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiGetMedia(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  if (!sessionId) return { ok: false, message: 'wave_api_get_media requires sessionId.' };
  try {
    return response('Wave API media URLs loaded.', await waveApiRequest(`/sessions/${encodeURIComponent(sessionId)}/media`), { sessionId });
  } catch (error) {
    return { ok: false, message: `Wave API media load failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiGetActionItems(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  if (!sessionId) return { ok: false, message: 'wave_api_get_action_items requires sessionId.' };
  try {
    return response('Wave API action items loaded.', await waveApiRequest(`/sessions/${encodeURIComponent(sessionId)}/action-items`), { sessionId });
  } catch (error) {
    return { ok: false, message: `Wave API action-item load failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiUpdateSession(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  if (!sessionId) return { ok: false, message: 'wave_api_update_session requires sessionId.' };
  const body = getWriteBody(args, ['title', 'notes', 'tags', 'favorite', 'action_items']);
  try {
    return response('Wave API session update completed.', await waveApiRequest(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      body,
      headers: optionalString(args.ifMatch || args.if_match) ? { 'If-Match': optionalString(args.ifMatch || args.if_match) } : {},
      writeAction: 'wave_api_update_session',
      confirmed: args.confirmed,
    }), { sessionId });
  } catch (error) {
    return { ok: false, message: `Wave API session update failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiUpdateActionItems(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  if (!sessionId) return { ok: false, message: 'wave_api_update_action_items requires sessionId.' };
  const actionItems = args.action_items || args.actionItems || args.items || args.input?.action_items;
  if (!Array.isArray(actionItems)) return { ok: false, message: 'wave_api_update_action_items requires actionItems.' };
  try {
    return response('Wave API action-item update completed.', await waveApiRequest(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'PATCH',
      body: { action_items: actionItems },
      headers: optionalString(args.ifMatch || args.if_match) ? { 'If-Match': optionalString(args.ifMatch || args.if_match) } : {},
      writeAction: 'wave_api_update_action_items',
      confirmed: args.confirmed,
    }), { sessionId });
  } catch (error) {
    return { ok: false, message: `Wave API action-item update failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiStats(args = {}) {
  const query = {
    start: optionalString(args.start || args.startDate),
    end: optionalString(args.end || args.endDate),
  };
  try {
    return response('Wave API session stats loaded.', await waveApiRequest('/sessions/stats', { query }));
  } catch (error) {
    return { ok: false, message: `Wave API stats load failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiBulkExport(args = {}) {
  const ids = Array.isArray(args.ids) ? args.ids : Array.isArray(args.sessionIds) ? args.sessionIds : [];
  const cleanIds = ids.map(item => cleanString(item)).filter(Boolean).slice(0, 50);
  if (!cleanIds.length) return { ok: false, message: 'wave_api_bulk_export requires ids or sessionIds.' };
  try {
    return response('Wave API bulk export completed.', await waveApiRequest('/sessions/bulk', {
      method: 'POST',
      body: {
        ids: cleanIds,
        include_transcript: args.includeTranscript === true || args.include_transcript === true,
      },
    }), { count: cleanIds.length });
  } catch (error) {
    return { ok: false, message: `Wave API bulk export failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiListFolders() {
  try {
    return response('Wave API folders listed.', await waveApiRequest('/folders'));
  } catch (error) {
    return { ok: false, message: `Wave API folder list failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiCreateFolder(args = {}) {
  const name = cleanString(args.name || args.title);
  if (!name) return { ok: false, message: 'wave_api_create_folder requires name.' };
  try {
    return response('Wave API folder creation completed.', await waveApiRequest('/folders', {
      method: 'POST',
      body: {
        name,
        ...(optionalString(args.color) ? { color: optionalString(args.color) } : {}),
      },
      writeAction: 'wave_api_create_folder',
      confirmed: args.confirmed,
    }));
  } catch (error) {
    return { ok: false, message: `Wave API folder creation failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiAddSessionToFolder(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  const folderId = folderIdFromArgs(args);
  if (!sessionId || !folderId) return { ok: false, message: 'wave_api_add_session_to_folder requires sessionId and folderId.' };
  try {
    return response('Wave API folder membership added.', await waveApiRequest(`/sessions/${encodeURIComponent(sessionId)}/folders/${encodeURIComponent(folderId)}`, {
      method: 'POST',
      writeAction: 'wave_api_add_session_to_folder',
      confirmed: args.confirmed,
    }), { sessionId, folderId });
  } catch (error) {
    return { ok: false, message: `Wave API folder add failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiRemoveSessionFromFolder(args = {}) {
  const sessionId = sessionIdFromArgs(args);
  const folderId = folderIdFromArgs(args);
  if (!sessionId || !folderId) return { ok: false, message: 'wave_api_remove_session_from_folder requires sessionId and folderId.' };
  try {
    return response('Wave API folder membership removed.', await waveApiRequest(`/sessions/${encodeURIComponent(sessionId)}/folders/${encodeURIComponent(folderId)}`, {
      method: 'DELETE',
      writeAction: 'wave_api_remove_session_from_folder',
      confirmed: args.confirmed,
    }), { sessionId, folderId });
  } catch (error) {
    return { ok: false, message: `Wave API folder remove failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiListEvents(args = {}) {
  const query = {
    cursor: optionalString(args.cursor),
    limit: clampLimit(args.limit),
  };
  try {
    return response('Wave API events loaded.', await waveApiRequest('/events', { query }));
  } catch (error) {
    return { ok: false, message: `Wave API event list failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiAckEvents(args = {}) {
  const cursor = cleanString(args.cursor);
  if (!cursor) return { ok: false, message: 'wave_api_ack_events requires cursor.' };
  try {
    return response('Wave API event cursor acknowledged.', await waveApiRequest('/events/ack', {
      method: 'POST',
      body: { cursor },
      writeAction: 'wave_api_ack_events',
      confirmed: args.confirmed,
    }));
  } catch (error) {
    return { ok: false, message: `Wave API event ack failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiListWebhooks() {
  try {
    return response('Wave API webhooks listed.', await waveApiRequest('/webhooks'));
  } catch (error) {
    return { ok: false, message: `Wave API webhook list failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiCreateWebhook(args = {}) {
  const body = getWriteBody(args, ['url', 'events', 'active']);
  if (!body.url) return { ok: false, message: 'wave_api_create_webhook requires url.' };
  try {
    return response('Wave API webhook creation completed.', await waveApiRequest('/webhooks', {
      method: 'POST',
      body,
      writeAction: 'wave_api_create_webhook',
      confirmed: args.confirmed,
    }));
  } catch (error) {
    return { ok: false, message: `Wave API webhook creation failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiUpdateWebhook(args = {}) {
  const webhookId = webhookIdFromArgs(args);
  if (!webhookId) return { ok: false, message: 'wave_api_update_webhook requires webhookId.' };
  const body = getWriteBody(args, ['url', 'events', 'active']);
  try {
    return response('Wave API webhook update completed.', await waveApiRequest(`/webhooks/${encodeURIComponent(webhookId)}`, {
      method: 'PATCH',
      body,
      writeAction: 'wave_api_update_webhook',
      confirmed: args.confirmed,
    }), { webhookId });
  } catch (error) {
    return { ok: false, message: `Wave API webhook update failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiDeleteWebhook(args = {}) {
  const webhookId = webhookIdFromArgs(args);
  if (!webhookId) return { ok: false, message: 'wave_api_delete_webhook requires webhookId.' };
  try {
    return response('Wave API webhook deletion completed.', await waveApiRequest(`/webhooks/${encodeURIComponent(webhookId)}`, {
      method: 'DELETE',
      writeAction: 'wave_api_delete_webhook',
      confirmed: args.confirmed,
    }), { webhookId });
  } catch (error) {
    return { ok: false, message: `Wave API webhook deletion failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiRotateWebhookSecret(args = {}) {
  const webhookId = webhookIdFromArgs(args);
  if (!webhookId) return { ok: false, message: 'wave_api_rotate_webhook_secret requires webhookId.' };
  try {
    return response('Wave API webhook secret rotation completed.', await waveApiRequest(`/webhooks/${encodeURIComponent(webhookId)}/rotate-secret`, {
      method: 'POST',
      writeAction: 'wave_api_rotate_webhook_secret',
      confirmed: args.confirmed,
    }), { webhookId });
  } catch (error) {
    return { ok: false, message: `Wave API webhook secret rotation failed: ${safeErrorMessage(error)}` };
  }
}

export async function waveApiTestWebhook(args = {}) {
  const webhookId = webhookIdFromArgs(args);
  if (!webhookId) return { ok: false, message: 'wave_api_test_webhook requires webhookId.' };
  try {
    return response('Wave API webhook test sent.', await waveApiRequest(`/webhooks/${encodeURIComponent(webhookId)}/test`, {
      method: 'POST',
      writeAction: 'wave_api_test_webhook',
      confirmed: args.confirmed,
    }), { webhookId });
  } catch (error) {
    return { ok: false, message: `Wave API webhook test failed: ${safeErrorMessage(error)}` };
  }
}
