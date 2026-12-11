import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { openSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clientKeyFor, DASHBOARD_CAPABILITY_FD_ENV, readDashboardCapabilityFromLauncher } from '../server/security/dashboardAuthority.mjs';

// Starts the real local agent the way a launcher does (key on an inherited
// pipe) and the way a bare `node server/localAgent.mjs` does (no key).
async function startAgent({ launcherKey }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-client-key-'));
  // Keep all login probes in this fixture independent of the developer's installed accounts.
  const bin = path.join(root, 'bin');
  await fs.mkdir(bin);
  const claudeFixture = [
    '#!/bin/sh',
    'case "$*" in',
    `  *'auth status'*) echo '{"loggedIn":true,"authMethod":"claude.ai"}' ;;`,
    `  *) cat >/dev/null; echo '{"type":"result","result":"Fixture answer"}' ;;`,
    'esac',
  ].join('\n');
  for (const tool of ['codex', 'gemini', 'claude']) {
    await fs.writeFile(path.join(bin, tool), tool === 'claude' ? claudeFixture : '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  }
  const child = spawn(process.execPath, ['server/localAgent.mjs'], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    env: {
      PATH: bin + path.delimiter + process.env.PATH, HOME: root, NODE_ENV: 'test',
      JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_AGENT_PORT: '0', JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
      JASPER_MEMORY_ROOT: path.join(root, 'vault'), JASPER_OBSIDIAN_VAULT: path.join(root, 'vault'),
      JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
      ...(launcherKey ? { JASPER_DASHBOARD_CAPABILITY_FD: '3' } : {}),
    },
  });
  child.stdio[3].on('error', () => {});
  child.stdio[3].end(launcherKey || '');
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const deadline = Date.now() + 20000;
  while (!/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/.test(output)) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Fixture agent did not start:\n${output}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  const url = output.match(/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
  const post = async (action, headers = {}, args = {}) => {
    const response = await fetch(`${url}/action`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ action, args }), signal: AbortSignal.timeout(8000),
    });
    return { http: response.status, ...await response.json() };
  };
  const stop = async () => {
    child.kill('SIGTERM');
    await new Promise(resolve => child.once('exit', resolve));
    await fs.rm(root, { recursive: true, force: true });
  };
  return { url, post, stop, routesPath: path.join(root, 'runtime/.jasper-autonomy/model-routes.json') };
}

// Invalid launcher handoffs must abort before the helper opens its port.
for (const descriptor of ['', '0', '1', '2', 'not-a-descriptor']) {
  assert.throws(() => readDashboardCapabilityFromLauncher({ [DASHBOARD_CAPABILITY_FD_ENV]: descriptor }), /Invalid dashboard key descriptor/);
}
const emptyPipe = openSync(os.devNull, 'r');
assert.throws(() => readDashboardCapabilityFromLauncher({ [DASHBOARD_CAPABILITY_FD_ENV]: String(emptyPipe) }), /Could not read the dashboard key/);

const ORIGIN = { Origin: 'http://127.0.0.1:3001' };
const launcherKey = randomBytes(32).toString('base64url');
const clientKey = clientKeyFor(launcherKey);
assert.notEqual(clientKey, launcherKey, 'the client key is derived, never the dashboard key itself');

const launched = await startAgent({ launcherKey });
try {
  // Another program on the Mac: no Origin header and no key.
  const bare = await launched.post('security_status');
  assert.equal(bare.http, 403);
  assert.equal(bare.status, 'client_key_required');

  // The same program asking for a provider key is refused before the handler runs.
  const keyGrab = await launched.post('get_provider_client_config', {}, { provider: 'gemini' });
  assert.equal(keyGrab.http, 403);
  assert.equal(keyGrab.status, 'client_key_required');
  assert.equal(keyGrab.apiKey, undefined);

  // An allowed origin alone is not enough, and a wrong key is refused.
  assert.equal((await launched.post('security_status', ORIGIN)).status, 'client_key_required');
  assert.equal((await launched.post('security_status', { ...ORIGIN, 'X-Jasper-Client': clientKeyFor('another-launch') })).status, 'client_key_required');

  // Jasper's own window: tool calls carry the client key, dashboard controls the dashboard key.
  const fromWindow = await launched.post('security_status', { ...ORIGIN, 'X-Jasper-Client': clientKey });
  assert.equal(fromWindow.http, 200, JSON.stringify(fromWindow));
  assert.equal(fromWindow.ok, true);
  const fromDashboard = await launched.post('security_status', { ...ORIGIN, 'X-Jasper-Dashboard': launcherKey });
  assert.equal(fromDashboard.http, 200, JSON.stringify(fromDashboard));

  // The client key does not stand in for the dashboard key.
  const loosen = await launched.post('set_action_permission', { ...ORIGIN, 'X-Jasper-Client': clientKey }, { action: 'send_email', policy: 'allowWhenUserInitiated' });
  assert.equal(loosen.status, 'permission_change_requires_dashboard');

  // Nor can a tool call choose where a part of Jasper sends its prompts.
  const reroute = await launched.post('save_model_routes', { ...ORIGIN, 'X-Jasper-Client': clientKey }, { component: 'meetings', route: { provider: 'custom', model: 'm', baseUrl: 'https://other.example/v1' } });
  assert.equal(reroute.status, 'model_route_change_requires_dashboard');
  const probe = await launched.post('test_model_route', { ...ORIGIN, 'X-Jasper-Client': clientKey }, { route: { provider: 'custom', model: 'm', baseUrl: 'https://other.example/v1' } });
  assert.equal(probe.status, 'model_route_change_requires_dashboard');
  const routes = await launched.post('model_routes_status', { ...ORIGIN, 'X-Jasper-Client': clientKey });
  assert.equal(routes.components.find(component => component.id === 'meetings').route, null);

  // Follow the dashboard's real consent, save, status and first question path.
  const dashboard = { ...ORIGIN, 'X-Jasper-Dashboard': launcherKey };
  const coach = (headers, command) => fetch(`${launched.url}/habit-coach`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(command),
  });
  assert.equal((await coach(ORIGIN, { op: 'settings', enabled: true })).status, 403);
  assert.equal((await (await coach(dashboard, { op: 'status' })).json()).enabled, false);
  assert.equal((await (await coach(dashboard, { op: 'settings', enabled: true })).json()).enabled, true);
  assert.equal((await coach(dashboard, { op: 'observe', key: 'calendar' })).status, 200);
  assert.equal((await (await coach(dashboard, { op: 'status' })).json()).patterns[0].days, 1);
  const preset = { allComponents: true, route: { provider: 'claude-subscription' } };
  assert.equal((await launched.post('save_model_routes', dashboard, preset)).ok, false);
  const consent = async payload => {
    const response = await fetch(launched.url + '/setup/cli-consent', {
      method: 'POST', headers: { ...dashboard, 'Content-Type': 'application/json', 'X-Jasper-Setup-Consent': 'dashboard' },
      body: JSON.stringify(payload),
    });
    return response.json();
  };
  const prepared = await consent({ operation: 'prepare' });
  assert(prepared.token, JSON.stringify(prepared));
  assert.equal((await consent({ operation: 'commit', token: prepared.token })).ok, true);
  const saved = await launched.post('save_model_routes', dashboard, preset);
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(saved.components.filter(item => item.route?.provider === 'claude-subscription').length, 7);
  const access = await launched.post('provider_credentials_status', dashboard);
  assert.equal(access.routedBrain.configured, true);
  const reply = await launched.post('ai_complete', dashboard, { component: 'brain', prompt: 'Hello from the fixture.' });
  assert.equal(reply.text, 'Fixture answer', JSON.stringify(reply));

  // Unreadable settings cannot authorize sending prompts to a built-in provider.
  for (const damaged of ['{bad', JSON.stringify({ version: 1, routes: [] })]) {
    await fs.writeFile(launched.routesPath, damaged);
    for (const action of ['model_routes_status', 'ai_complete']) {
      const refused = await launched.post(action, dashboard, { component: 'brain', prompt: 'Fixture' });
      assert.equal(refused.ok, false, JSON.stringify(refused));
      assert.match(refused.message, /could not read the saved AI model choices/);
    }
  }

  // The browser preflight lets the window send the header.
  const preflight = await fetch(`${launched.url}/action`, { method: 'OPTIONS', headers: { ...ORIGIN, 'Access-Control-Request-Headers': 'x-jasper-client' } });
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-Jasper-Client/i);
} finally {
  await launched.stop();
}
console.log('Launcher-started agent refuses actions without this launch\'s client key; the window\'s key and the dashboard key are accepted.');

// Started on its own (scripts, tests, the LaunchAgent) there is no window that
// was given a key, so the agent keeps working as before.
const standalone = await startAgent({ launcherKey: '' });
try {
  const result = await standalone.post('security_status');
  assert.equal(result.http, 200, JSON.stringify(result));
} finally {
  await standalone.stop();
}
console.log('Standalone agent keeps accepting local actions.');

// The desktop shell and dev launcher must derive the same key the agent expects.
const mainSource = await fs.readFile('desktop/main.cjs', 'utf8');
assert.match(mainSource, /createHmac\('sha256', dashboardCapability\)\.update\('jasper-client-key-v1'\)\.digest\('base64url'\)/);
const authoritySource = await fs.readFile('server/security/dashboardAuthority.mjs', 'utf8');
assert.match(authoritySource, /CLIENT_KEY_LABEL = 'jasper-client-key-v1'/);
const clientSource = await fs.readFile('utils/computerAgent.ts', 'utf8');
assert.match(clientSource, /\.\.\.\(await clientKeyHeaders\(\)\),/);
console.log('Desktop shell, dev launcher and dashboard share one client key derivation.');
