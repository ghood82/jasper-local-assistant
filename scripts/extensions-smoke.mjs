// Smoke checks for connectors (MCP servers) and plugins (JSON manifests):
// add, refresh, list and call tools over HTTP and stdio, the On / Ask / Off
// policy gate, plugin install and run, and the validation that keeps bad
// URLs, commands and templates out. Runs offline against loopback servers.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createExtensionRegistry,
  normalizeConnectorInput,
  validatePluginManifest,
  validateRemoteUrl,
} from '../server/extensions/extensionRegistry.mjs';
import { mcpResultText } from '../server/extensions/mcpClient.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const originalFetch = globalThis.fetch;
const guardedFetch = (input, init) => {
  const { hostname } = new URL(String(input));
  if (hostname !== '127.0.0.1') throw new Error(`Offline smoke blocked ${hostname}`);
  return originalFetch(input, init);
};

// --- fake remote MCP server (Streamable HTTP, SSE replies, session id) -----
const seen = { auth: [], sessionIds: [] };
const mcpServer = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  seen.auth.push(req.headers.authorization || '');
  seen.sessionIds.push(req.headers['mcp-session-id'] || '');
  // /locked answers only with the right token, like a real service.
  if (req.url === '/locked' && req.headers.authorization !== 'Bearer right-token') { res.writeHead(401).end(); return; }
  const message = JSON.parse(body || '{}');
  if (message.id === undefined) { res.writeHead(202).end(); return; }
  const send = result => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'session-abc' });
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n\n`);
  };
  if (message.method === 'initialize') return send({ protocolVersion: '2025-03-26', capabilities: { tools: {} } });
  if (message.method === 'tools/list') {
    if (!message.params?.cursor) {
      return send({ tools: [{ name: 'search_issues', description: 'Search issues.', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }], nextCursor: 'page2' });
    }
    return send({ tools: [{ name: 'create_issue', description: 'Create an issue.', inputSchema: { type: 'object', properties: { title: { type: 'string' } } } }] });
  }
  if (message.method === 'tools/call') {
    const { name, arguments: args } = message.params;
    // A long list, like a page of meeting recordings.
    if (name === 'search_issues' && args.q === 'long') return send({ content: [{ type: 'text', text: JSON.stringify({ sessions: Array.from({ length: 60 }, (_item, index) => ({ id: `s${index}`, summary: 'x'.repeat(300) })) }) }] });
    if (name === 'search_issues') return send({ content: [{ type: 'text', text: `found 2 issues for ${args.q}` }] });
    if (name === 'create_issue') return send({ content: [{ type: 'text', text: `created "${args.title}"` }] });
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'nope' } }));
});

// --- fake website a plugin http tool talks to -------------------------------
const siteRequests = [];
const site = http.createServer((req, res) => {
  siteRequests.push({ url: req.url, auth: req.headers['x-api-key'] || '' });
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`weather for ${decodeURIComponent(req.url.split('/').pop())}: sunny`);
});

const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const mcpPort = await listen(mcpServer);
const sitePort = await listen(site);

const configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-extensions-'));
const secrets = new Map();
const secretStore = {
  async read(key) { return secrets.get(key) || ''; },
  async save(key, value) { secrets.set(key, value); },
  async remove(key) { secrets.delete(key); },
};
const shortcutsRun = [];
const registry = createExtensionRegistry({
  configDir,
  secretStore,
  fetchImpl: guardedFetch,
  homeDir: configDir,
  buildStdioEnv: extra => ({ PATH: process.env.PATH || '', ...extra }),
  runShortcut: async ({ name }) => { shortcutsRun.push(name); return { ok: true, message: `Ran ${name}.` }; },
});

try {
  // ---------------- validation ----------------
  assert.equal(validateRemoteUrl('http://example.com/mcp').ok, false, 'plain http to another machine is refused');
  assert.equal(validateRemoteUrl('http://127.0.0.1:9/mcp').ok, true, 'plain http to this Mac is allowed');
  assert.equal(validateRemoteUrl('https://user:pw@example.com/mcp').ok, false, 'credentials in a URL are refused');
  assert.equal(validateRemoteUrl('ftp://example.com').ok, false);
  assert.equal(normalizeConnectorInput({ name: 'x', transport: 'stdio', command: 'npx; rm -rf /' }).ok, false, 'shell syntax in a command is refused');
  assert.equal(normalizeConnectorInput({ name: 'x', transport: 'stdio', command: '../bin/tool' }).ok, false, 'relative paths are refused');
  assert.equal(normalizeConnectorInput({ name: 'x', transport: 'stdio', command: 'npx', secretEnvName: 'NODE_OPTIONS' }).ok, false, 'system env names are refused');
  assert.equal(normalizeConnectorInput({ name: 'x', transport: 'stdio', command: 'npx', secretEnvName: 'DYLD_INSERT_LIBRARIES' }).ok, false);
  assert.equal(normalizeConnectorInput({ name: 'x', transport: 'stdio', command: 'npx', secretEnvName: 'MY_TOKEN' }).ok, true);
  const reserved = normalizeConnectorInput({ name: 'Plugin Echo', transport: 'stdio', command: 'npx' });
  assert.equal(reserved.ok, true);
  assert.ok(!reserved.connector.id.startsWith('plugin-'), 'connector ids never use the plugin- prefix');
  assert.ok(!normalizeConnectorInput({ id: 'plugin-x', name: 'x', transport: 'stdio', command: 'npx' }).connector.id.startsWith('plugin-'));
  assert.equal(normalizeConnectorInput({ name: 'x', transport: 'ftp' }).ok, false);

  const goodTool = { name: 'look', kind: 'prompt', prompt: 'Look at {{thing}}', parameters: { thing: { type: 'string', required: true } } };
  assert.equal(validatePluginManifest({ id: 'ok-plugin', name: 'Ok', tools: [goodTool] }).ok, true);
  assert.equal(validatePluginManifest({ id: 'Bad Id', name: 'x', tools: [goodTool] }).ok, false);
  assert.equal(validatePluginManifest({ id: 'p', name: 'x', tools: [] }).ok, false);
  assert.equal(validatePluginManifest({ id: 'p', name: 'x', tools: [{ ...goodTool, kind: 'script' }] }).ok, false, 'no code-running tool kinds');
  assert.equal(validatePluginManifest({ id: 'p', name: 'x', tools: [{ ...goodTool, prompt: 'Look at {{other}}' }] }).ok, false, 'undeclared placeholders are refused');
  assert.equal(validatePluginManifest({ id: 'p', name: 'x', tools: [{ name: 'h', kind: 'http', url: 'https://{{host}}/x', parameters: { host: {} } }] }).ok, false, 'a plugin cannot choose its site at run time');
  assert.equal(validatePluginManifest({ id: 'p', name: 'x', tools: [{ name: 'h', kind: 'http', url: 'http://example.com/x' }] }).ok, false);
  assert.equal(validatePluginManifest({ id: 'p', name: 'x', tools: [{ name: 'h', kind: 'http', method: 'DELETE', url: 'https://example.com/x' }] }).ok, false);
  assert.equal(validatePluginManifest({ id: 'p', name: 'x', tools: [{ name: 's', kind: 'shortcut', shortcut: 'Delete Everything' }] }).ok, false, 'only JASPER shortcuts');

  assert.equal(mcpResultText({ content: [{ type: 'text', text: 'a' }, { type: 'image' }] }), 'a\n[image returned]');

  // The Settings screen runs on another origin in development, so the agent's
  // CORS preflight must allow its headers, and the registry must use the
  // kill-switch-aware fetch.
  const agentSource = await fs.readFile(path.join(here, '..', 'server', 'localAgent.mjs'), 'utf8');
  const allowHeaders = agentSource.match(/'Access-Control-Allow-Headers': '([^']*X-Jasper-Dashboard[^']*)'/)?.[1] || '';
  assert.match(allowHeaders, /X-Jasper-Extensions/, 'CORS allows X-Jasper-Extensions');
  assert.match(agentSource, /createExtensionRegistry\(\{[\s\S]{0,1500}fetchImpl: fetch,/, 'the registry gets the guarded fetch');
  assert.match(agentSource, /executionFetch as fetch/);

  // ---------------- remote connector ----------------
  let overview = await registry.manage({ operation: 'overview' });
  assert.equal(overview.ok, true);
  assert.equal(overview.connectors.length, 0);
  assert.ok(overview.presets.some(preset => preset.id === 'github'));
  const wavePreset = overview.presets.find(preset => preset.id === 'wave');
  assert.equal(wavePreset?.url, 'https://mcp.wave.co', 'Wave is a ready-made connection');
  assert.equal(wavePreset.needsSecret, true);

  const added = await registry.manage({ operation: 'add_connector', args: { name: 'Tracker', transport: 'http', url: `http://127.0.0.1:${mcpPort}/mcp`, secret: 'test-token-123' } });
  assert.equal(added.ok, true, added.message);
  assert.match(added.message, /2 tools/, 'tools/list follows pagination');
  assert.ok(seen.auth.includes('Bearer test-token-123'), 'token is sent as a bearer header');
  assert.ok(seen.sessionIds.includes('session-abc'), 'the MCP session id is sent back');

  const stored = await fs.readFile(path.join(configDir, 'extensions.json'), 'utf8');
  assert.ok(!stored.includes('test-token-123'), 'the token never lands in extensions.json');
  assert.equal(secrets.get('connector-tracker'), 'test-token-123');

  let listed = await registry.listTools();
  const ids = listed.tools.map(tool => tool.id);
  assert.deepEqual(ids.sort(), ['tracker/create_issue', 'tracker/search_issues']);
  assert.equal(listed.tools.find(tool => tool.id === 'tracker/search_issues').needsYes, false, 'read-only tools default to On');
  assert.equal(listed.tools.find(tool => tool.id === 'tracker/create_issue').needsYes, true, 'other tools default to Ask first');

  const read = await registry.callTool({ toolId: 'tracker/search_issues', argumentsJson: '{"q":"login"}' });
  assert.equal(read.ok, true);
  assert.equal(read.output, 'found 2 issues for login');
  assert.equal(read.untrusted, true, 'connector output is marked untrusted');

  // Self-refreshing Home cards may only re-run read-only tools that are On.
  assert.equal((await registry.readOnlyCall({ toolId: 'tracker/search_issues', argumentsJson: '{"q":"login"}' })).output, 'found 2 issues for login');

  // Long replies are cut short for the voice model. Jasper's own code can ask
  // for the whole reply; a tool call's own arguments cannot.
  const short = await registry.callTool({ toolId: 'tracker/search_issues', arguments: { q: 'long' } });
  assert.equal(short.trimmed, true);
  assert.match(short.output, /\(trimmed\)$/);
  assert.ok(short.output.length < 8100);
  const whole = await registry.callTool({ toolId: 'tracker/search_issues', arguments: { q: 'long' } }, { maxOutputChars: 1_000_000 });
  assert.equal(whole.trimmed, undefined);
  assert.equal(JSON.parse(whole.output).sessions.length, 60, 'the whole list arrives and reads as data');
  const sneaky = await registry.callTool({ toolId: 'tracker/search_issues', arguments: { q: 'long' }, maxOutputChars: 1_000_000 });
  assert.equal(sneaky.trimmed, true, 'the longer limit cannot be asked for from a tool call');
  assert.equal(read.trimmed, undefined, 'a short reply is not marked as cut off');
  const wholeRead = await registry.readOnlyCall({ toolId: 'tracker/search_issues', argumentsJson: '{"q":"long"}' }, { maxOutputChars: 1_000_000 });
  assert.equal(JSON.parse(wholeRead.output).sessions.length, 60, "Jasper's own background reads can get the whole reply too");
  assert.equal((await registry.readOnlyCall({ toolId: 'tracker/search_issues', argumentsJson: '{"q":"long"}', maxOutputChars: 1_000_000 })).trimmed, true);
  assert.equal((await registry.readOnlyCall({ toolId: 'tracker/create_issue', argumentsJson: '{}' })).status, 'not_refreshable', 'write tools never run on a timer');

  // Helpers ask for tools the user switched On themselves; On by default is not enough.
  assert.equal(listed.tools.find(tool => tool.id === 'tracker/search_issues').switchedOnByUser, false);
  assert.equal((await registry.readOnlyCall({ toolId: 'tracker/search_issues', argumentsJson: '{"q":"a"}', requireUserOn: true })).status, 'needs_user_on');
  await registry.manage({ operation: 'set_tool_policy', args: { sourceType: 'connector', sourceId: 'tracker', tool: 'search_issues', policy: 'on' } });
  assert.equal((await registry.listTools()).tools.find(tool => tool.id === 'tracker/search_issues').switchedOnByUser, true);
  assert.equal((await registry.readOnlyCall({ toolId: 'tracker/search_issues', argumentsJson: '{"q":"login"}', requireUserOn: true })).output, 'found 2 issues for login');

  const blocked = await registry.callTool({ toolId: 'tracker/create_issue', arguments: { title: 'Bug' } });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 'confirmation_required', 'Ask-first tools wait for a yes');
  const allowed = await registry.callTool({ toolId: 'tracker/create_issue', arguments: { title: 'Bug' }, confirmed: true });
  assert.equal(allowed.output, 'created "Bug"');

  assert.equal((await registry.manage({ operation: 'set_tool_policy', args: { sourceType: 'connector', sourceId: 'tracker', tool: 'search_issues', policy: 'off' } })).ok, true);
  const off = await registry.callTool({ toolId: 'tracker/search_issues', arguments: { q: 'x' } });
  assert.equal(off.status, 'tool_off');
  assert.equal((await registry.readOnlyCall({ toolId: 'tracker/search_issues' })).status, 'not_refreshable', 'a read-only tool switched Off cannot refresh');
  listed = await registry.listTools();
  assert.ok(!listed.tools.some(tool => tool.id === 'tracker/search_issues'), 'Off tools are hidden from the voice model');

  await registry.manage({ operation: 'set_tool_policy', args: { sourceType: 'connector', sourceId: 'tracker', tool: 'create_issue', policy: 'on' } });
  assert.equal((await registry.callTool({ toolId: 'tracker/create_issue', arguments: { title: 'Two' } })).ok, true, 'On runs without a yes');
  assert.equal((await registry.readOnlyCall({ toolId: 'tracker/create_issue' })).status, 'not_refreshable', 'switching a write tool On still keeps it off timers');

  assert.equal((await registry.manage({ operation: 'update_connector', args: { id: 'tracker', enabled: false } })).ok, true);
  assert.equal((await registry.callTool({ toolId: 'tracker/create_issue', arguments: {} })).ok, false, 'a turned-off connector does nothing');
  assert.equal((await registry.listTools()).tools.length, 0);

  assert.equal((await registry.callTool({ toolId: 'nope/thing' })).ok, false);
  assert.equal((await registry.callTool({ toolId: 'no-slash' })).ok, false);
  assert.equal((await registry.callTool({ toolId: 'tracker/create_issue', argumentsJson: '[1]' })).ok, false, 'arguments must be an object');

  // A connection saved without its token can be given one later, and is
  // checked again right away.
  const locked = await registry.manage({ operation: 'add_connector', args: { name: 'Locked', transport: 'http', url: `http://127.0.0.1:${mcpPort}/locked` } });
  assert.equal(locked.ok, true, 'it is saved even though the check failed');
  let lockedRow = (await registry.manage({ operation: 'overview' })).connectors.find(item => item.id === 'locked');
  assert.match(lockedRow.lastError, /needs a token/, 'the error says a token is missing, not that a saved one was rejected');
  assert.equal(lockedRow.hasSecret, false);
  const wrong = await registry.manage({ operation: 'update_connector', args: { id: 'locked', secret: 'wrong-token' } });
  assert.match(wrong.message, /rejected the saved token/);
  const fixed = await registry.manage({ operation: 'update_connector', args: { id: 'locked', secret: 'right-token' } });
  assert.equal(fixed.ok, true);
  assert.match(fixed.message, /connected with 2 tools/, 'saving a token checks the connection again');
  lockedRow = (await registry.manage({ operation: 'overview' })).connectors.find(item => item.id === 'locked');
  assert.equal(lockedRow.lastError, '');
  assert.equal(lockedRow.hasSecret, true);
  assert.equal(secrets.get('connector-locked'), 'right-token');
  const renamed = await registry.manage({ operation: 'update_connector', args: { id: 'locked', name: 'Locked tracker' } });
  assert.match(renamed.message, /updated/, 'a plain rename does not reconnect');
  // After a restart, a connection still showing an old problem is checked
  // again by itself; healthy and switched-off ones are left alone.
  secrets.set('connector-locked', 'wrong-token');
  await registry.manage({ operation: 'refresh_connector', args: { id: 'locked' } });
  lockedRow = (await registry.manage({ operation: 'overview' })).connectors.find(item => item.id === 'locked');
  assert.match(lockedRow.lastError, /rejected the saved token/);
  assert.deepEqual(await registry.recheckFailedConnectors().then(rows => rows.map(row => [row.id, row.ok])), [['locked', false]], 'only the failing connection is checked, and a real failure stays a failure');
  secrets.set('connector-locked', 'right-token');
  const healthyBefore = (await registry.manage({ operation: 'overview' })).connectors.filter(item => item.id !== 'locked').map(item => [item.id, item.lastCheckedAt]);
  const rechecked = await registry.recheckFailedConnectors();
  assert.deepEqual(rechecked.map(row => [row.id, row.ok]), [['locked', true]]);
  assert.match(rechecked[0].message, /connected with 2 tools/);
  lockedRow = (await registry.manage({ operation: 'overview' })).connectors.find(item => item.id === 'locked');
  assert.equal(lockedRow.lastError, '', 'the old error is gone once the check passes');
  assert.deepEqual((await registry.manage({ operation: 'overview' })).connectors.filter(item => item.id !== 'locked').map(item => [item.id, item.lastCheckedAt]), healthyBefore, 'healthy connections are not re-checked');
  assert.deepEqual(await registry.recheckFailedConnectors(), [], 'nothing to check when nothing is failing');
  secrets.set('connector-locked', 'wrong-token');
  await registry.manage({ operation: 'refresh_connector', args: { id: 'locked' } });
  await registry.manage({ operation: 'update_connector', args: { id: 'locked', enabled: false } });
  assert.deepEqual(await registry.recheckFailedConnectors(), [], 'a switched-off connection is not checked');
  await registry.manage({ operation: 'remove_connector', args: { id: 'locked' } });

  // ---------------- local (stdio) connector ----------------
  const stdio = await registry.manage({ operation: 'add_connector', args: {
    name: 'Local echo', transport: 'stdio', command: process.execPath,
    args: [path.join(here, 'fixtures', 'fake-mcp-stdio-server.mjs')], secret: 'stdio-secret', secretEnvName: 'FAKE_TOKEN',
  } });
  assert.equal(stdio.ok, true, stdio.message);
  assert.match(stdio.message, /2 tools/);
  const echo = await registry.callTool({ toolId: 'local-echo/echo', arguments: { text: 'hi' } });
  assert.equal(echo.output, 'stdio says: hi');
  assert.equal((await registry.readOnlyCall({ toolId: 'local-echo/echo' })).status, 'not_refreshable', 'local commands need approval, so they never refresh cards');
  const env = await registry.callTool({ toolId: 'local-echo/env_check', confirmed: true });
  assert.match(env.output, /token=present/, 'the token reaches the local command as its env variable');
  assert.match(env.output, /node_options=unset/, 'the local command gets a minimal environment');

  const missing = await registry.manage({ operation: 'add_connector', args: { name: 'Missing', transport: 'stdio', command: 'definitely-not-a-real-command-xyz' } });
  assert.equal(missing.ok, true, 'a connector that cannot start is still saved');
  assert.match(missing.message, /could not find the command/);
  overview = await registry.manage({ operation: 'overview' });
  assert.ok(overview.connectors.find(item => item.id === 'missing').lastError, 'the error shows in Settings');

  // ---------------- plugins ----------------
  const plugin = {
    id: 'weather',
    name: 'Weather',
    instructions: 'Use for weather questions.',
    auth: { header: 'X-Api-Key', scheme: 'raw', hint: 'Key from the weather site' },
    tools: [
      { name: 'now', description: 'Weather now.', kind: 'http', url: `http://127.0.0.1:${sitePort}/w/{{city}}`, parameters: { city: { type: 'string', required: true } } },
      { name: 'tip', description: 'A tip.', kind: 'prompt', prompt: 'Pack for {{city}}.', parameters: { city: { type: 'string' } } },
      { name: 'lights', description: 'Lights.', kind: 'shortcut', shortcut: 'JASPER Lights Off' },
    ],
  };
  const installed = await registry.manage({ operation: 'install_plugin', args: { manifestJson: JSON.stringify(plugin) } });
  assert.equal(installed.ok, true, installed.message);
  listed = await registry.listTools();
  assert.ok(listed.guidance.some(item => item.plugin === 'Weather'), 'plugin instructions reach the voice model as guidance');
  assert.equal(listed.tools.find(tool => tool.id === 'plugin-weather/now').needsYes, false);
  assert.equal(listed.tools.find(tool => tool.id === 'plugin-weather/lights').needsYes, true, 'shortcuts ask first');

  // Tools that run something on this Mac need native approval in the local agent.
  assert.equal(await registry.runsOnMac({ toolId: 'plugin-weather/lights' }), true, 'plugin Shortcuts run on the Mac');
  assert.equal(await registry.runsOnMac({ toolId: 'plugin-weather/tip' }), false, 'prompt tools do not');
  assert.equal(await registry.runsOnMac({ toolId: 'plugin-weather/now' }), false, 'http tools do not');
  assert.equal(await registry.runsOnMac({ toolId: 'local-echo/echo' }), true, 'local (stdio) connectors run on the Mac');
  assert.equal(await registry.runsOnMac({ toolId: 'tracker/search_issues' }), false, 'remote connectors do not');
  assert.equal(await registry.runsOnMac({ toolId: 'no-slash' }), false);
  const tip = await registry.callTool({ toolId: 'plugin-weather/tip', arguments: { city: 'Leeds' } });
  assert.equal(tip.output, 'Pack for Leeds.');

  const noKey = await registry.callTool({ toolId: 'plugin-weather/now', arguments: { city: 'Leeds' } });
  assert.equal(noKey.ok, false);
  assert.match(noKey.message, /needs its token/);
  await registry.manage({ operation: 'set_plugin_secret', args: { id: 'weather', secret: 'site-key' } });
  const weather = await registry.callTool({ toolId: 'plugin-weather/now', arguments: { city: 'New York/../../admin?x=1' } });
  assert.equal(weather.ok, true, weather.message);
  assert.equal(siteRequests.at(-1).auth, 'site-key', 'the plugin token is sent in its declared header');
  assert.ok(siteRequests.at(-1).url.startsWith('/w/New%20York%2F'), 'inputs are URL-encoded, so they cannot change the path');
  assert.equal(weather.untrusted, true);
  assert.equal((await registry.callTool({ toolId: 'plugin-weather/now', arguments: {} })).ok, false, 'required inputs are checked');

  assert.equal((await registry.callTool({ toolId: 'plugin-weather/lights' })).status, 'confirmation_required');
  assert.equal((await registry.callTool({ toolId: 'plugin-weather/lights', confirmed: true })).ok, true);
  assert.deepEqual(shortcutsRun, ['JASPER Lights Off']);

  await registry.manage({ operation: 'set_plugin_enabled', args: { id: 'weather', enabled: false } });
  assert.equal((await registry.callTool({ toolId: 'plugin-weather/tip', arguments: {} })).ok, false);

  // A broken plugin dropped into the folder shows up as a problem, not a crash.
  await fs.mkdir(path.join(configDir, 'plugins', 'broken'), { recursive: true });
  await fs.writeFile(path.join(configDir, 'plugins', 'broken', 'plugin.json'), '{ not json');
  overview = await registry.manage({ operation: 'overview' });
  const broken = overview.plugins.find(item => item.id === 'broken');
  assert.equal(broken.valid, false);
  assert.equal((await registry.manage({ operation: 'set_plugin_enabled', args: { id: 'broken', enabled: true } })).ok, false);

  assert.equal((await registry.manage({ operation: 'remove_plugin', args: { id: '../evil' } })).ok, false, 'remove cannot leave the plugins folder');
  assert.equal((await registry.manage({ operation: 'remove_plugin', args: { id: 'weather' } })).ok, true);
  assert.equal(secrets.has('plugin-weather'), false, 'removing a plugin deletes its token');
  await assert.rejects(fs.access(path.join(configDir, 'plugins', 'weather')));

  assert.equal((await registry.manage({ operation: 'remove_connector', args: { id: 'tracker' } })).ok, true);
  assert.equal(secrets.has('connector-tracker'), false, 'removing a connector deletes its token');
  assert.equal((await registry.manage({ operation: 'bogus' })).ok, false);

  // The helper runs that check once at start, and never while the kill switch
  // is on, local data is being deleted, or it is shutting down.
  assert.match(
    agentSource,
    /if \(offboardingPaused \|\| shutdownStarted \|\| killSwitchStore\.isActive\(\)\) return;\s+extensions\.recheckFailedConnectors\(\)/,
    'the start-up connector check stays behind the pause and kill-switch checks',
  );

  console.log('extensions smoke passed');
} finally {
  await registry.closeAll();
  mcpServer.close();
  site.close();
  await fs.rm(configDir, { recursive: true, force: true });
}
