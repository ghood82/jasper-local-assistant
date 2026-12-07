// Connectors and plugins: the add-on tools Jasper can use.
//
// Connectors are MCP (Model Context Protocol) servers: a remote URL ("http")
// or a local command ("stdio"). Jasper lists their tools and calls them.
//
// Plugins are small JSON manifests that add tools without running any code
// inside Jasper. A plugin tool is one of:
//   - "prompt":   a reusable instruction ("skill") filled in with arguments.
//   - "http":     one HTTPS request to a fixed site, filled in with arguments.
//   - "shortcut": runs a macOS Shortcut whose name starts with "JASPER".
//
// Settings live in <app config dir>/extensions.json; plugin manifests in
// <app config dir>/plugins/<id>/plugin.json; tokens go to the macOS Keychain
// (or the local credential file) through the injected secret store, never
// into either file.
//
// Every tool has a policy: on (runs), ask (needs a spoken yes, then
// confirmed: true) or off. Read-only tools default to on, the rest to ask.

import fs from 'node:fs/promises';
import path from 'node:path';
import { hasUrlSecrets } from '../security/urlRedaction.mjs';
import { createTransactionQueue } from '../storageTransactions.mjs';
import { createHttpMcpSession, createStdioMcpSession, mcpResultText } from './mcpClient.mjs';

export const EXTENSIONS_FILE = 'extensions.json';
export const PLUGINS_DIR = 'plugins';
export const TOOL_POLICIES = ['on', 'ask', 'off'];
const MAX_CONNECTORS = 40;
const MAX_PLUGINS = 60;
const MAX_TOOLS_PER_SOURCE = 80;
const MAX_ARGS_BYTES = 32 * 1024;
const MAX_OUTPUT_CHARS = 8000;
// The most a connector's reply may be when Jasper's own code asks for a long
// one. A connector's whole response is already limited to 1 MiB.
const MAX_LONG_OUTPUT_CHARS = 1_000_000;
const STDIO_IDLE_MS = 10 * 60 * 1000;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;
const PARAM_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const HEADER_PATTERN = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const BLOCKED_ENV_NAMES = /^(PATH|HOME|USER|LOGNAME|SHELL|PWD|TMPDIR|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONSTARTUP|LD_.*|DYLD_.*|JASPER_.*)$/;
const BARE_COMMAND = /^[A-Za-z0-9._-]{1,64}$/;

// Ready-made starting points shown in Settings. Each one still has to be
// reviewed and confirmed before it is saved.
export const CONNECTOR_PRESETS = [
  {
    id: 'github',
    name: 'GitHub',
    transport: 'http',
    url: 'https://api.githubcopilot.com/mcp/',
    needsSecret: true,
    secretHint: 'A GitHub personal access token.',
    description: 'Issues, pull requests and code in your GitHub repos.',
  },
  {
    id: 'wave',
    name: 'Wave',
    transport: 'http',
    url: 'https://mcp.wave.co',
    needsSecret: true,
    secretHint: 'Your Wave MCP key from app.wave.co/settings/integrations/mcp (starts with wave_mcp_).',
    description: 'Your Wave meeting recordings, summaries and action items. Lets the Work Brain import meetings and Jasper alert you to new action items.',
  },
  {
    id: 'files',
    name: 'Files (Documents folder)',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '~/Documents'],
    needsSecret: false,
    description: 'Read and search files in your Documents folder. Needs Node.js.',
  },
];

function cleanText(value, max = 200) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

export function slugify(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'connector';
}

function isLoopbackHost(hostname) {
  return ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(hostname);
}

// HTTPS anywhere, or plain HTTP only to this Mac. No credentials in the URL.
export function validateRemoteUrl(raw, { label = 'URL' } = {}) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { return { ok: false, message: `Enter a valid ${label}.` }; }
  if (!['https:', 'http:'].includes(url.protocol)) return { ok: false, message: `${label} must start with https://.` };
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname)) return { ok: false, message: `${label} must use https:// (plain http:// is only allowed for this Mac).` };
  if (url.username || url.password) return { ok: false, message: `Remove the user name or password from the ${label}; use the token field instead.` };
  if (hasUrlSecrets(url.href)) return { ok: false, message: `Remove keys, tokens and #fragments from the ${label}; use the token field instead.` };
  return { ok: true, url: url.href };
}

function normalizePolicy(value) {
  const policy = String(value || '').trim().toLowerCase();
  return TOOL_POLICIES.includes(policy) ? policy : '';
}

function normalizeToolPolicies(value) {
  const result = {};
  if (!value || typeof value !== 'object') return result;
  for (const [name, policy] of Object.entries(value).slice(0, 200)) {
    const normalized = normalizePolicy(policy);
    if (normalized && TOOL_NAME_PATTERN.test(name)) result[name] = normalized;
  }
  return result;
}

function trimSchema(schema) {
  if (!schema || typeof schema !== 'object') return { type: 'object', properties: {} };
  const text = JSON.stringify(schema);
  if (text.length <= 4000) return schema;
  // Keep property names, types and descriptions so the model can still call it.
  const properties = {};
  for (const [key, prop] of Object.entries(schema.properties || {}).slice(0, 30)) {
    properties[key] = { type: prop?.type || 'string', description: cleanText(prop?.description, 160) };
  }
  return { type: 'object', properties, required: Array.isArray(schema.required) ? schema.required.slice(0, 30) : [] };
}

function normalizeCachedTool(tool) {
  const name = String(tool?.name || '');
  if (!TOOL_NAME_PATTERN.test(name)) return null;
  return {
    name,
    title: cleanText(tool.title || tool.annotations?.title, 120),
    description: cleanText(tool.description, 600),
    inputSchema: trimSchema(tool.inputSchema),
    readOnly: tool.readOnly === true || tool.annotations?.readOnlyHint === true,
    destructive: tool.destructive === true || tool.annotations?.destructiveHint === true,
  };
}

// ---------------------------------------------------------------------------
// Connector validation
// ---------------------------------------------------------------------------

export function normalizeConnectorInput(input = {}, { existingIds = [], current = null } = {}) {
  const name = cleanText(input.name ?? current?.name, 80);
  if (!name) return { ok: false, message: 'Give the connector a name.' };
  const transport = String(input.transport ?? current?.transport ?? 'http').trim();
  if (!['http', 'stdio'].includes(transport)) return { ok: false, message: 'Choose a remote (URL) or local (command) connector.' };

  let id = current?.id;
  if (!id) {
    let base = ID_PATTERN.test(String(input.id || '')) ? String(input.id) : slugify(name);
    // "plugin-" ids name plugin tools, so a connector can't use that prefix.
    if (base.startsWith('plugin-')) base = `connector-${base}`.slice(0, 40).replace(/-+$/, '');
    id = base;
    for (let n = 2; existingIds.includes(id); n += 1) id = `${base.slice(0, 36)}-${n}`;
  }

  const connector = {
    id,
    name,
    transport,
    enabled: input.enabled === undefined ? (current?.enabled ?? true) : input.enabled === true,
    description: cleanText(input.description ?? current?.description, 300),
    toolPolicies: normalizeToolPolicies(input.toolPolicies ?? current?.toolPolicies),
    cachedTools: Array.isArray(current?.cachedTools) ? current.cachedTools : [],
    lastCheckedAt: current?.lastCheckedAt || '',
    lastError: current?.lastError || '',
    hasSecret: current?.hasSecret === true,
  };

  if (transport === 'http') {
    const checked = validateRemoteUrl(input.url ?? current?.url, { label: 'connector URL' });
    if (!checked.ok) return checked;
    connector.url = checked.url;
    const header = String(input.authHeader ?? current?.authHeader ?? 'Authorization').trim() || 'Authorization';
    if (!HEADER_PATTERN.test(header)) return { ok: false, message: 'The token header name can only use letters, numbers and dashes.' };
    connector.authHeader = header;
    const scheme = String(input.authScheme ?? current?.authScheme ?? 'bearer').trim().toLowerCase();
    connector.authScheme = scheme === 'raw' ? 'raw' : 'bearer';
  } else {
    const command = String(input.command ?? current?.command ?? '').trim();
    if (!command) return { ok: false, message: 'Enter the command that starts the connector, such as npx.' };
    if (!(BARE_COMMAND.test(command) || (path.isAbsolute(command) && !command.includes('\0') && command.length <= 500))) {
      return { ok: false, message: 'The command must be a program name (like npx or uvx) or a full path, with arguments in the arguments box.' };
    }
    const rawArgs = input.args ?? current?.args ?? [];
    const args = (Array.isArray(rawArgs) ? rawArgs : String(rawArgs).split(/\s+/)).map(arg => String(arg)).filter(Boolean);
    if (args.length > 40 || args.some(arg => arg.length > 500 || arg.includes('\0'))) return { ok: false, message: 'Too many or too long command arguments.' };
    connector.command = command;
    connector.args = args;
    const envName = String(input.secretEnvName ?? current?.secretEnvName ?? '').trim();
    if (envName && (!ENV_NAME_PATTERN.test(envName) || BLOCKED_ENV_NAMES.test(envName))) {
      return { ok: false, message: 'The token variable name must be uppercase letters, numbers and underscores, and cannot be a system variable.' };
    }
    connector.secretEnvName = envName;
  }
  return { ok: true, connector };
}

// ---------------------------------------------------------------------------
// Plugin manifest validation
// ---------------------------------------------------------------------------

function normalizeParameters(raw) {
  const parameters = {};
  if (!raw || typeof raw !== 'object') return { ok: true, parameters };
  const entries = Object.entries(raw);
  if (entries.length > 20) return { ok: false, message: 'A plugin tool can have at most 20 inputs.' };
  for (const [name, spec] of entries) {
    if (!PARAM_NAME_PATTERN.test(name)) return { ok: false, message: `Input name "${cleanText(name, 40)}" must start with a letter and use letters, numbers or underscores.` };
    const type = ['string', 'number', 'boolean'].includes(spec?.type) ? spec.type : 'string';
    parameters[name] = { type, description: cleanText(spec?.description, 200), required: spec?.required === true };
  }
  return { ok: true, parameters };
}

function templateNames(template) {
  return [...String(template || '').matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g)].map(match => match[1]);
}

export function validatePluginManifest(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return { ok: false, message: 'A plugin must be a JSON object.' };
  const id = String(manifest.id || '').trim();
  if (!ID_PATTERN.test(id)) return { ok: false, message: 'Plugin "id" must be lowercase letters, numbers and dashes (up to 40).' };
  const name = cleanText(manifest.name, 80);
  if (!name) return { ok: false, message: 'Plugin needs a "name".' };
  const rawTools = Array.isArray(manifest.tools) ? manifest.tools : [];
  if (!rawTools.length) return { ok: false, message: 'Plugin needs at least one tool in "tools".' };
  if (rawTools.length > 30) return { ok: false, message: 'A plugin can have at most 30 tools.' };

  const tools = [];
  const seen = new Set();
  for (const raw of rawTools) {
    const toolName = String(raw?.name || '').trim();
    if (!/^[a-z0-9_]{1,64}$/.test(toolName)) return { ok: false, message: `Tool name "${cleanText(toolName, 40)}" must be lowercase letters, numbers and underscores.` };
    if (seen.has(toolName)) return { ok: false, message: `Tool "${toolName}" is listed twice.` };
    seen.add(toolName);
    const params = normalizeParameters(raw.parameters);
    if (!params.ok) return params;
    const kind = String(raw.kind || '').trim();
    const tool = {
      name: toolName,
      description: cleanText(raw.description, 500),
      kind,
      parameters: params.parameters,
      readOnly: raw.readOnly === true,
    };
    if (kind === 'prompt') {
      const prompt = String(raw.prompt || '').slice(0, 6000);
      if (!prompt.trim()) return { ok: false, message: `Tool "${toolName}" needs a "prompt".` };
      tool.prompt = prompt;
      tool.readOnly = true;
    } else if (kind === 'http') {
      const method = String(raw.method || 'GET').toUpperCase();
      if (!['GET', 'POST'].includes(method)) return { ok: false, message: `Tool "${toolName}" can only use GET or POST.` };
      // Check the fixed part of the URL (placeholders filled with a sample).
      const sample = String(raw.url || '').replace(/\{\{\s*[A-Za-z][A-Za-z0-9_]*\s*\}\}/g, 'x');
      const checked = validateRemoteUrl(sample, { label: `URL for "${toolName}"` });
      if (!checked.ok) return checked;
      const host = new URL(sample).host;
      if (/\{\{/.test(String(raw.url).split('/').slice(0, 3).join('/'))) return { ok: false, message: `Tool "${toolName}" cannot fill in the site name; only the path or query.` };
      tool.method = method;
      tool.url = String(raw.url);
      tool.host = host;
      tool.readOnly = method === 'GET' && raw.readOnly !== false;
    } else if (kind === 'shortcut') {
      const shortcut = cleanText(raw.shortcut, 120);
      if (!shortcut.toLowerCase().startsWith('jasper')) return { ok: false, message: `Tool "${toolName}" can only run Shortcuts whose names start with JASPER.` };
      tool.shortcut = shortcut;
      tool.readOnly = false;
    } else {
      return { ok: false, message: `Tool "${toolName}" needs "kind": "prompt", "http" or "shortcut".` };
    }
    const unknown = templateNames(tool.prompt || tool.url).filter(param => !tool.parameters[param]);
    if (unknown.length) return { ok: false, message: `Tool "${toolName}" uses {{${unknown[0]}}} but has no input with that name.` };
    tools.push(tool);
  }

  let auth = null;
  if (manifest.auth && typeof manifest.auth === 'object') {
    const header = String(manifest.auth.header || 'Authorization').trim();
    if (!HEADER_PATTERN.test(header)) return { ok: false, message: 'Plugin auth header name can only use letters, numbers and dashes.' };
    auth = { header, scheme: String(manifest.auth.scheme || 'bearer').toLowerCase() === 'raw' ? 'raw' : 'bearer', hint: cleanText(manifest.auth.hint, 200) };
  }

  return {
    ok: true,
    manifest: {
      id,
      name,
      version: cleanText(manifest.version || '1.0.0', 20),
      description: cleanText(manifest.description, 500),
      author: cleanText(manifest.author, 80),
      instructions: String(manifest.instructions || '').slice(0, 2000),
      auth,
      tools,
    },
  };
}

function fillTemplate(template, args, { encode = false } = {}) {
  return String(template).replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g, (_match, key) => {
    const value = args[key] === undefined || args[key] === null ? '' : String(args[key]);
    return encode ? encodeURIComponent(value) : value;
  });
}

function defaultPolicyFor(tool) {
  return tool.readOnly && !tool.destructive ? 'on' : 'ask';
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export function createExtensionRegistry({
  configDir,
  secretStore,
  buildStdioEnv = extra => ({ PATH: process.env.PATH || '', HOME: process.env.HOME || '', ...extra }),
  runShortcut = async () => ({ ok: false, message: 'Shortcuts are not available.' }),
  homeDir = process.env.HOME || '',
  fetchImpl = fetch,
  spawnImpl,
  now = () => new Date(),
  log = () => undefined,
}) {
  const queue = createTransactionQueue();
  const sessions = new Map();
  const filePath = () => path.join(configDir, EXTENSIONS_FILE);
  const pluginsRoot = () => path.join(configDir, PLUGINS_DIR);
  const secretKey = (kind, id) => `${kind}-${id}`;

  async function readState() {
    try {
      const parsed = JSON.parse(await fs.readFile(filePath(), 'utf8'));
      return {
        version: 1,
        connectors: Array.isArray(parsed?.connectors) ? parsed.connectors.filter(item => item && ID_PATTERN.test(item.id)) : [],
        plugins: parsed?.plugins && typeof parsed.plugins === 'object' ? parsed.plugins : {},
      };
    } catch (error) {
      if (error?.code === 'ENOENT') return { version: 1, connectors: [], plugins: {} };
      throw new Error('Jasper could not read its connector settings (extensions.json). Fix or remove that file to continue.');
    }
  }

  async function writeState(state) {
    await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
    const target = filePath();
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(state, null, 2), { mode: 0o600 });
    await fs.rename(temp, target);
  }

  const mutate = operation => queue.run('extensions', async () => {
    const state = await readState();
    const result = await operation(state);
    if (result?.ok !== false) await writeState(state);
    return result;
  });

  async function readPlugins() {
    let names = [];
    try { names = await fs.readdir(pluginsRoot()); } catch { return []; }
    const plugins = [];
    for (const name of names.slice(0, MAX_PLUGINS)) {
      if (!ID_PATTERN.test(name)) continue;
      try {
        const raw = JSON.parse(await fs.readFile(path.join(pluginsRoot(), name, 'plugin.json'), 'utf8'));
        const checked = validatePluginManifest(raw);
        if (checked.ok && checked.manifest.id === name) plugins.push({ ...checked.manifest, valid: true });
        else plugins.push({ id: name, name, valid: false, error: checked.ok ? 'The folder name must match the plugin id.' : checked.message, tools: [] });
      } catch {
        plugins.push({ id: name, name, valid: false, error: 'plugin.json is missing or is not valid JSON.', tools: [] });
      }
    }
    return plugins;
  }

  function expandHomeArgs(args = []) {
    return args.map(arg => (arg === '~' ? homeDir : arg.startsWith('~/') ? path.join(homeDir, arg.slice(2)) : arg));
  }

  async function sessionFor(connector) {
    const existing = sessions.get(connector.id);
    if (existing) { existing.touch(); return existing.session; }
    const secret = connector.hasSecret ? await secretStore.read(secretKey('connector', connector.id)) : '';
    let session;
    if (connector.transport === 'http') {
      const headers = {};
      if (secret) headers[connector.authHeader || 'Authorization'] = connector.authScheme === 'raw' ? secret : `Bearer ${secret}`;
      session = createHttpMcpSession({ url: connector.url, headers, fetchImpl });
    } else {
      const extra = secret && connector.secretEnvName ? { [connector.secretEnvName]: secret } : {};
      session = createStdioMcpSession({
        command: connector.command,
        args: expandHomeArgs(connector.args),
        env: buildStdioEnv(extra),
        cwd: homeDir || undefined,
        ...(spawnImpl ? { spawnImpl } : {}),
      });
    }
    let timer = null;
    const entry = {
      session,
      touch() {
        if (session.transport !== 'stdio') return;
        clearTimeout(timer);
        timer = setTimeout(() => { void closeSession(connector.id); }, STDIO_IDLE_MS);
        timer.unref?.();
      },
      stop() { clearTimeout(timer); },
    };
    entry.touch();
    sessions.set(connector.id, entry);
    return session;
  }

  async function closeSession(id) {
    const entry = sessions.get(id);
    if (!entry) return;
    sessions.delete(id);
    entry.stop();
    await entry.session.close().catch(() => undefined);
  }

  function publicConnector(connector) {
    const policies = connector.toolPolicies || {};
    return {
      id: connector.id,
      name: connector.name,
      transport: connector.transport,
      description: connector.description || '',
      enabled: connector.enabled !== false,
      url: connector.url || '',
      command: connector.command || '',
      args: connector.args || [],
      authHeader: connector.authHeader || '',
      authScheme: connector.authScheme || '',
      secretEnvName: connector.secretEnvName || '',
      hasSecret: connector.hasSecret === true,
      lastCheckedAt: connector.lastCheckedAt || '',
      lastError: connector.lastError || '',
      tools: (connector.cachedTools || []).map(tool => ({
        name: tool.name,
        title: tool.title || '',
        description: tool.description,
        readOnly: tool.readOnly,
        policy: policies[tool.name] || defaultPolicyFor(tool),
      })),
    };
  }

  function publicPlugin(plugin, settings = {}) {
    const policies = settings.toolPolicies || {};
    return {
      id: plugin.id,
      name: plugin.name,
      version: plugin.version || '',
      description: plugin.description || '',
      author: plugin.author || '',
      valid: plugin.valid !== false,
      error: plugin.error || '',
      enabled: plugin.valid !== false && settings.enabled === true,
      needsSecret: Boolean(plugin.auth),
      secretHint: plugin.auth?.hint || '',
      hasSecret: settings.hasSecret === true,
      tools: (plugin.tools || []).map(tool => ({
        name: tool.name,
        description: tool.description,
        kind: tool.kind,
        readOnly: tool.readOnly,
        host: tool.host || '',
        policy: policies[tool.name] || defaultPolicyFor(tool),
      })),
    };
  }

  // Everything the Settings screen shows.
  async function overview() {
    const state = await readState();
    const plugins = await readPlugins();
    return {
      ok: true,
      connectors: state.connectors.map(publicConnector),
      plugins: plugins.map(plugin => publicPlugin(plugin, state.plugins[plugin.id])),
      presets: CONNECTOR_PRESETS,
      pluginsFolder: pluginsRoot(),
    };
  }

  // What the voice model sees: enabled tools that are not turned off.
  async function listTools({ query = '' } = {}) {
    const state = await readState();
    const plugins = await readPlugins();
    const tools = [];
    for (const connector of state.connectors) {
      if (connector.enabled === false) continue;
      for (const tool of connector.cachedTools || []) {
        const policy = connector.toolPolicies?.[tool.name] || defaultPolicyFor(tool);
        if (policy === 'off') continue;
        tools.push({ id: `${connector.id}/${tool.name}`, source: connector.name, description: tool.description, needsYes: policy === 'ask', readOnly: Boolean(tool.readOnly && !tool.destructive), switchedOnByUser: connector.toolPolicies?.[tool.name] === 'on', inputSchema: tool.inputSchema });
      }
    }
    const guidance = [];
    for (const plugin of plugins) {
      const settings = state.plugins[plugin.id] || {};
      if (!plugin.valid || settings.enabled !== true) continue;
      if (plugin.instructions) guidance.push({ plugin: plugin.name, instructions: plugin.instructions });
      for (const tool of plugin.tools) {
        const policy = settings.toolPolicies?.[tool.name] || defaultPolicyFor(tool);
        if (policy === 'off') continue;
        const properties = {};
        const required = [];
        for (const [name, spec] of Object.entries(tool.parameters)) {
          properties[name] = { type: spec.type, description: spec.description };
          if (spec.required) required.push(name);
        }
        tools.push({ id: `plugin-${plugin.id}/${tool.name}`, source: plugin.name, description: tool.description, needsYes: policy === 'ask', readOnly: Boolean(tool.readOnly && !tool.destructive), switchedOnByUser: settings.toolPolicies?.[tool.name] === 'on', inputSchema: { type: 'object', properties, required } });
      }
    }
    const needle = String(query || '').trim().toLowerCase();
    const filtered = needle
      ? tools.filter(tool => `${tool.id} ${tool.source} ${tool.description}`.toLowerCase().includes(needle))
      : tools;
    return {
      ok: true,
      message: filtered.length
        ? `${filtered.length} connector and plugin tool${filtered.length === 1 ? '' : 's'} available.`
        : 'No connector or plugin tools are set up yet. The user can add them in Settings › Connectors & plugins.',
      tools: filtered.slice(0, 120),
      guidance,
    };
  }

  function parseArgs(raw) {
    let value = raw;
    if (typeof raw === 'string') {
      if (!raw.trim()) value = {};
      else { try { value = JSON.parse(raw); } catch { return { ok: false, message: 'Tool arguments must be JSON.' }; } }
    }
    if (value === undefined || value === null) value = {};
    if (typeof value !== 'object' || Array.isArray(value)) return { ok: false, message: 'Tool arguments must be a JSON object.' };
    if (JSON.stringify(value).length > MAX_ARGS_BYTES) return { ok: false, message: 'Tool arguments are too large.' };
    return { ok: true, value };
  }

  // Replies are kept short so they fit in the voice model's context. Jasper's
  // own pages (the Work Brain) read whole lists and transcripts, so server
  // code may ask for a longer reply through the second argument. It is never
  // taken from a tool call's own arguments, so the model cannot ask for it.
  async function callTool({ toolId, arguments: rawArgs, argumentsJson, confirmed } = {}, { maxOutputChars } = {}) {
    const outputLimit = Math.min(Math.max(Math.floor(Number(maxOutputChars)) || MAX_OUTPUT_CHARS, MAX_OUTPUT_CHARS), MAX_LONG_OUTPUT_CHARS);
    const id = String(toolId || '').trim();
    const slash = id.indexOf('/');
    if (slash <= 0) return { ok: false, message: 'Pick a tool id from the connector list, such as "github/search_issues".' };
    const sourceId = id.slice(0, slash);
    const toolName = id.slice(slash + 1);
    const parsed = parseArgs(rawArgs ?? argumentsJson);
    if (!parsed.ok) return parsed;
    const state = await readState();

    if (sourceId.startsWith('plugin-')) {
      const pluginId = sourceId.slice('plugin-'.length);
      const plugin = (await readPlugins()).find(item => item.id === pluginId && item.valid);
      const settings = state.plugins[pluginId] || {};
      if (!plugin || settings.enabled !== true) return { ok: false, message: `The plugin for ${id} is not installed or is turned off.` };
      const tool = plugin.tools.find(item => item.name === toolName);
      if (!tool) return { ok: false, message: `${plugin.name} has no tool called ${toolName}.` };
      const gate = checkPolicy(settings.toolPolicies?.[tool.name] || defaultPolicyFor(tool), `${plugin.name} › ${tool.name}`, confirmed);
      if (gate) return gate;
      const missing = Object.entries(tool.parameters).filter(([name, spec]) => spec.required && (parsed.value[name] === undefined || parsed.value[name] === '')).map(([name]) => name);
      if (missing.length) return { ok: false, message: `${tool.name} needs: ${missing.join(', ')}.` };
      const args = Object.fromEntries(Object.keys(tool.parameters).filter(name => parsed.value[name] !== undefined).map(name => [name, parsed.value[name]]));
      return runPluginTool(plugin, settings, tool, args);
    }

    const connector = state.connectors.find(item => item.id === sourceId);
    if (!connector) return { ok: false, message: `No connector called ${sourceId} is set up.` };
    if (connector.enabled === false) return { ok: false, message: `${connector.name} is turned off in Settings.` };
    const tool = (connector.cachedTools || []).find(item => item.name === toolName);
    if (!tool) return { ok: false, message: `${connector.name} has no tool called ${toolName}. Refresh it in Settings if it was just added.` };
    const gate = checkPolicy(connector.toolPolicies?.[tool.name] || defaultPolicyFor(tool), `${connector.name} › ${tool.title || tool.name}`, confirmed);
    if (gate) return gate;
    try {
      const session = await sessionFor(connector);
      const result = await session.callTool(tool.name, parsed.value);
      const text = mcpResultText(result, outputLimit);
      if (result?.isError) return { ok: false, message: text ? `${connector.name} reported a problem: ${text.slice(0, 400)}` : `${connector.name} reported a problem.`, untrusted: true };
      // A cut-off reply is longer than the limit by the "(trimmed)" note.
      return { ok: true, message: `${connector.name} › ${tool.name} finished.`, output: text || '(no text returned)', source: connector.name, untrusted: true, ...(text.length > outputLimit ? { trimmed: true } : {}) };
    } catch (error) {
      await closeSession(connector.id);
      return { ok: false, message: `${connector.name} could not run ${tool.name}: ${cleanText(error?.message, 240)}` };
    }
  }

  // Self-refreshing Home cards re-run one tool on a timer, with nobody there
  // to say yes. So only tools that are marked read-only, not destructive,
  // switched On, and that do not run anything on this Mac (no local command,
  // Shortcut or AI prompt) may be used.
  // With requireUserOn, the tool must have been switched On by the user, not
  // just On by default because the connector says it is read-only.
  // The second argument is the same server-only longer reply as callTool's.
  async function readOnlyCall({ toolId, argumentsJson, requireUserOn = false } = {}, { maxOutputChars } = {}) {
    const id = String(toolId || '').trim();
    const slash = id.indexOf('/');
    if (slash <= 0) return { ok: false, message: 'That card has no valid tool id.' };
    const sourceId = id.slice(0, slash);
    const toolName = id.slice(slash + 1);
    const state = await readState();
    let tool;
    let policy;
    let userOn = false;
    if (sourceId.startsWith('plugin-')) {
      const pluginId = sourceId.slice('plugin-'.length);
      const plugin = (await readPlugins()).find(item => item.id === pluginId && item.valid);
      const settings = state.plugins[pluginId] || {};
      tool = plugin?.tools?.find(item => item.name === toolName);
      if (!tool || settings.enabled !== true) return { ok: false, status: 'unavailable', message: `${id} is not installed or is turned off.` };
      if (tool.kind !== 'http') return { ok: false, status: 'not_refreshable', message: 'Only web tools can refresh a card by themselves.' };
      policy = settings.toolPolicies?.[tool.name] || defaultPolicyFor(tool);
      userOn = settings.toolPolicies?.[tool.name] === 'on';
    } else {
      const connector = state.connectors.find(item => item.id === sourceId);
      if (!connector || connector.enabled === false) return { ok: false, status: 'unavailable', message: `${sourceId} is not set up or is turned off.` };
      if (connector.transport === 'stdio') return { ok: false, status: 'not_refreshable', message: `${connector.name} runs a command on this Mac, which needs your approval each time, so it cannot refresh a card by itself.` };
      tool = (connector.cachedTools || []).find(item => item.name === toolName);
      if (!tool) return { ok: false, status: 'unavailable', message: `${connector.name} has no tool called ${toolName}.` };
      policy = connector.toolPolicies?.[tool.name] || defaultPolicyFor(tool);
      userOn = connector.toolPolicies?.[tool.name] === 'on';
    }
    if (!tool.readOnly || tool.destructive) return { ok: false, status: 'not_refreshable', message: `${toolName} is not marked read-only, so it cannot run on a timer.` };
    if (policy !== 'on') return { ok: false, status: 'not_refreshable', message: `${toolName} is not switched On in Connectors & plugins, so it cannot run on a timer.` };
    if (requireUserOn && !userOn) return { ok: false, status: 'needs_user_on', message: `${toolName} is only On by default. Switch it On yourself in Connectors & plugins to let it run without asking.` };
    return callTool({ toolId: id, argumentsJson, confirmed: false }, { maxOutputChars });
  }

  // True when calling this tool runs something on this Mac: a local (stdio)
  // connector's command or a plugin Shortcut. Those need native Mac approval,
  // like terminal_command and run_shortcut. Unknown ids return false here and
  // callTool then refuses them.
  async function runsOnMac({ toolId } = {}) {
    const id = String(toolId || '').trim();
    const slash = id.indexOf('/');
    if (slash <= 0) return false;
    const sourceId = id.slice(0, slash);
    const toolName = id.slice(slash + 1);
    if (sourceId.startsWith('plugin-')) {
      const pluginId = sourceId.slice('plugin-'.length);
      const plugin = (await readPlugins()).find(item => item.id === pluginId && item.valid);
      return plugin?.tools?.find(item => item.name === toolName)?.kind === 'shortcut';
    }
    const state = await readState();
    return state.connectors.find(item => item.id === sourceId)?.transport === 'stdio';
  }

  function checkPolicy(policy, label, confirmed) {
    if (policy === 'off') return { ok: false, status: 'tool_off', message: `${label} is turned off in Settings › Connectors & plugins.` };
    if (policy === 'ask' && confirmed !== true) {
      return { ok: false, status: 'confirmation_required', requiresConfirmation: true, message: `${label} needs a yes first. Tell the user what it will do, and only after they clearly say yes, call it again with confirmed true.` };
    }
    return null;
  }

  async function runPluginTool(plugin, settings, tool, args) {
    if (tool.kind === 'prompt') {
      return { ok: true, message: `${plugin.name} › ${tool.name}`, output: fillTemplate(tool.prompt, args).slice(0, MAX_OUTPUT_CHARS), source: plugin.name };
    }
    if (tool.kind === 'shortcut') {
      const result = await runShortcut({ name: tool.shortcut, confirmed: true });
      return { ok: result?.ok === true, message: result?.message || `Ran ${tool.shortcut}.`, source: plugin.name };
    }
    // http
    const target = fillTemplate(tool.url, args, { encode: true });
    const checked = validateRemoteUrl(target, { label: 'plugin URL' });
    if (!checked.ok || new URL(target).host !== tool.host) return { ok: false, message: `${plugin.name} tried to reach a different site than it declared, so Jasper stopped it.` };
    const headers = { Accept: 'application/json, text/plain;q=0.9, */*;q=0.5' };
    if (plugin.auth) {
      const secret = settings.hasSecret ? await secretStore.read(secretKey('plugin', plugin.id)) : '';
      if (!secret) return { ok: false, message: `${plugin.name} needs its token. Add it in Settings › Connectors & plugins.` };
      headers[plugin.auth.header] = plugin.auth.scheme === 'raw' ? secret : `Bearer ${secret}`;
    }
    const init = { method: tool.method, headers, redirect: 'error' };
    if (tool.method === 'POST') { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(args); }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetchImpl(target, { ...init, signal: controller.signal });
      const text = (await response.text()).slice(0, 1024 * 1024);
      if (!response.ok) return { ok: false, message: `${plugin.name} › ${tool.name} got HTTP ${response.status}.`, untrusted: true };
      const output = text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n…(trimmed)` : text;
      return { ok: true, message: `${plugin.name} › ${tool.name} finished.`, output, source: plugin.name, untrusted: true };
    } catch (error) {
      return { ok: false, message: error?.name === 'AbortError' ? `${plugin.name} › ${tool.name} took too long.` : `${plugin.name} › ${tool.name} could not reach its site.` };
    } finally {
      clearTimeout(timer);
    }
  }

  // -------------------------------------------------------------------------
  // Settings changes (dashboard only)
  // -------------------------------------------------------------------------

  async function refreshConnector({ id }) {
    const state = await readState();
    const connector = state.connectors.find(item => item.id === id);
    if (!connector) return { ok: false, message: 'That connector was not found.' };
    await closeSession(connector.id);
    let tools = [];
    let lastError = '';
    try {
      const session = await sessionFor(connector);
      tools = (await session.listTools()).map(normalizeCachedTool).filter(Boolean).slice(0, MAX_TOOLS_PER_SOURCE);
    } catch (error) {
      lastError = cleanText(error?.message, 240) || 'Jasper could not reach this connector.';
      const extra = typeof sessions.get(connector.id)?.session.lastError === 'function' ? cleanText(sessions.get(connector.id).session.lastError(), 300) : '';
      if (extra) lastError = `${lastError} ${extra}`;
      await closeSession(connector.id);
    }
    // The check is saved either way, so Settings can show the error.
    const saved = await mutate(async latest => {
      const target = latest.connectors.find(item => item.id === id);
      if (!target) return { ok: false, message: 'That connector was removed.' };
      target.lastCheckedAt = now().toISOString();
      target.lastError = lastError;
      if (!lastError) target.cachedTools = tools;
      return { ok: true, target };
    });
    if (!saved.ok) return saved;
    const { target } = saved;
    return lastError
      ? { ok: false, message: `${target.name}: ${lastError}`, connector: publicConnector(target) }
      : { ok: true, message: `${target.name} is connected with ${tools.length} tool${tools.length === 1 ? '' : 's'}.`, connector: publicConnector(target) };
  }

  // After a restart a connector can still show a problem from an older check,
  // for example when its key was replaced since. Check those once more so
  // Settings shows what is true now. Only connectors reached over the network:
  // a local one starts a program, which waits until it is used or refreshed.
  async function recheckFailedConnectors() {
    const state = await readState();
    const results = [];
    for (const connector of state.connectors) {
      if (connector.enabled === false || !connector.lastError || connector.transport !== 'http') continue;
      const checked = await refreshConnector({ id: connector.id }).catch(error => ({ ok: false, message: cleanText(error?.message, 240) || 'Jasper could not check this connector.' }));
      results.push({ id: connector.id, ok: checked.ok === true, message: checked.message || '' });
    }
    return results;
  }

  async function addConnector(input = {}) {
    const result = await mutate(async state => {
      if (state.connectors.length >= MAX_CONNECTORS) return { ok: false, message: `Jasper supports up to ${MAX_CONNECTORS} connectors.` };
      const checked = normalizeConnectorInput(input, { existingIds: state.connectors.map(item => item.id) });
      if (!checked.ok) return checked;
      const secret = String(input.secret || '').trim();
      if (secret) {
        await secretStore.save(secretKey('connector', checked.connector.id), secret);
        checked.connector.hasSecret = true;
      }
      state.connectors.push(checked.connector);
      return { ok: true, id: checked.connector.id };
    });
    if (!result.ok) return result;
    const refreshed = await refreshConnector({ id: result.id });
    return { ...refreshed, ok: true, message: refreshed.ok ? refreshed.message : `Saved, but ${refreshed.message}` };
  }

  async function updateConnector(input = {}) {
    const result = await mutate(async state => {
      const current = state.connectors.find(item => item.id === input.id);
      if (!current) return { ok: false, message: 'That connector was not found.' };
      const checked = normalizeConnectorInput(input, { current });
      if (!checked.ok) return checked;
      if (input.clearSecret === true) {
        await secretStore.remove(secretKey('connector', current.id));
        checked.connector.hasSecret = false;
      }
      const secret = String(input.secret || '').trim();
      if (secret) {
        await secretStore.save(secretKey('connector', current.id), secret);
        checked.connector.hasSecret = true;
      }
      const reconnect = Boolean(secret) || input.clearSecret === true || checked.connector.url !== current.url;
      Object.assign(current, checked.connector);
      return { ok: true, reconnect, connector: publicConnector(current), message: `${current.name} updated.` };
    });
    if (!result.ok) return result;
    await closeSession(input.id);
    // A new token or address: check it right away, so the screen shows
    // whether it works instead of the old error.
    if (!result.reconnect) return result;
    const refreshed = await refreshConnector({ id: input.id });
    return { ...refreshed, ok: true, message: refreshed.ok ? refreshed.message : `Saved, but ${refreshed.message}` };
  }

  async function removeConnector({ id }) {
    await closeSession(id);
    return mutate(async state => {
      const index = state.connectors.findIndex(item => item.id === id);
      if (index < 0) return { ok: false, message: 'That connector was not found.' };
      const [removed] = state.connectors.splice(index, 1);
      await secretStore.remove(secretKey('connector', removed.id)).catch(() => undefined);
      return { ok: true, message: `${removed.name} removed.` };
    });
  }

  async function setToolPolicy({ sourceType, sourceId, tool, policy }) {
    const normalized = normalizePolicy(policy);
    if (!normalized) return { ok: false, message: 'Choose On, Ask or Off.' };
    if (!TOOL_NAME_PATTERN.test(String(tool || ''))) return { ok: false, message: 'Unknown tool.' };
    return mutate(async state => {
      if (sourceType === 'plugin') {
        state.plugins[sourceId] = { ...(state.plugins[sourceId] || {}), toolPolicies: { ...(state.plugins[sourceId]?.toolPolicies || {}), [tool]: normalized } };
      } else {
        const connector = state.connectors.find(item => item.id === sourceId);
        if (!connector) return { ok: false, message: 'That connector was not found.' };
        connector.toolPolicies = { ...(connector.toolPolicies || {}), [tool]: normalized };
      }
      return { ok: true, message: `${tool} set to ${normalized === 'on' ? 'On' : normalized === 'ask' ? 'Ask first' : 'Off'}.` };
    });
  }

  async function installPlugin({ manifest, manifestJson, enable = true }) {
    let raw = manifest;
    if (typeof manifestJson === 'string') {
      try { raw = JSON.parse(manifestJson); } catch { return { ok: false, message: 'That plugin is not valid JSON.' }; }
    }
    const checked = validatePluginManifest(raw);
    if (!checked.ok) return checked;
    const plugin = checked.manifest;
    const existing = await readPlugins();
    if (!existing.some(item => item.id === plugin.id) && existing.length >= MAX_PLUGINS) return { ok: false, message: `Jasper supports up to ${MAX_PLUGINS} plugins.` };
    const dir = path.join(pluginsRoot(), plugin.id);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const target = path.join(dir, 'plugin.json');
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, JSON.stringify(plugin, null, 2), { mode: 0o600 });
    await fs.rename(temp, target);
    await mutate(async state => {
      state.plugins[plugin.id] = { ...(state.plugins[plugin.id] || {}), enabled: enable === true };
      return { ok: true };
    });
    const replaced = existing.some(item => item.id === plugin.id);
    return { ok: true, message: `${plugin.name} ${replaced ? 'updated' : 'installed'} with ${plugin.tools.length} tool${plugin.tools.length === 1 ? '' : 's'}.`, plugin: publicPlugin({ ...plugin, valid: true }, { enabled: enable === true }) };
  }

  async function setPluginEnabled({ id, enabled }) {
    const plugin = (await readPlugins()).find(item => item.id === id);
    if (!plugin) return { ok: false, message: 'That plugin was not found.' };
    if (!plugin.valid && enabled) return { ok: false, message: `${plugin.name} has a problem: ${plugin.error}` };
    return mutate(async state => {
      state.plugins[id] = { ...(state.plugins[id] || {}), enabled: enabled === true };
      return { ok: true, message: `${plugin.name} turned ${enabled ? 'on' : 'off'}.` };
    });
  }

  async function setPluginSecret({ id, secret, clear }) {
    const plugin = (await readPlugins()).find(item => item.id === id && item.valid);
    if (!plugin) return { ok: false, message: 'That plugin was not found.' };
    return mutate(async state => {
      const settings = state.plugins[id] || {};
      if (clear === true) { await secretStore.remove(secretKey('plugin', id)); settings.hasSecret = false; }
      const value = String(secret || '').trim();
      if (value) { await secretStore.save(secretKey('plugin', id), value); settings.hasSecret = true; }
      state.plugins[id] = settings;
      return { ok: true, message: settings.hasSecret ? `${plugin.name} token saved.` : `${plugin.name} token removed.` };
    });
  }

  async function removePlugin({ id }) {
    if (!ID_PATTERN.test(String(id || ''))) return { ok: false, message: 'That plugin was not found.' };
    const dir = path.join(pluginsRoot(), id);
    // Only remove Jasper's own plugin folder, never a path outside it.
    if (path.dirname(dir) !== pluginsRoot()) return { ok: false, message: 'That plugin was not found.' };
    await fs.rm(dir, { recursive: true, force: true });
    return mutate(async state => {
      delete state.plugins[id];
      await secretStore.remove(secretKey('plugin', id)).catch(() => undefined);
      return { ok: true, message: 'Plugin removed.' };
    });
  }

  async function manage(payload = {}) {
    const args = payload.args && typeof payload.args === 'object' ? payload.args : {};
    switch (payload.operation) {
      case 'overview': return overview();
      case 'add_connector': return addConnector(args);
      case 'update_connector': return updateConnector(args);
      case 'remove_connector': return removeConnector(args);
      case 'refresh_connector': return refreshConnector(args);
      case 'set_tool_policy': return setToolPolicy(args);
      case 'install_plugin': return installPlugin(args);
      case 'set_plugin_enabled': return setPluginEnabled(args);
      case 'set_plugin_secret': return setPluginSecret(args);
      case 'remove_plugin': return removePlugin(args);
      default: return { ok: false, message: 'Unsupported connector change.' };
    }
  }

  async function closeAll() {
    await Promise.all([...sessions.keys()].map(closeSession));
  }

  return { overview, listTools, callTool, readOnlyCall, runsOnMac, manage, recheckFailedConnectors, closeAll, readState };
}
