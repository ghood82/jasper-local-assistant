// Builds utils/computerAgent.ts with Vite the way the app is built, then checks
// which local agent the client talks to. Electron always injects a boolean
// `packaged` with the port it chose for its own helper, and that port must win
// over a build-time VITE_JASPER_LOCAL_AGENT_URL; a plain browser build keeps
// the build-time value. Env files come from a temporary directory only.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'vite';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-local-agent-url-'));
const originalFetch = globalThis.fetch;
delete process.env.VITE_JASPER_LOCAL_AGENT_URL;

async function buildClient(name, envLocal) {
  const envDir = path.join(root, `${name}-env`);
  const outDir = path.join(root, name);
  await fs.mkdir(envDir, { recursive: true });
  if (envLocal) await fs.writeFile(path.join(envDir, '.env.local'), envLocal);
  await build({
    configFile: false,
    envDir,
    publicDir: false,
    logLevel: 'silent',
    mode: 'production',
    build: {
      outDir,
      emptyOutDir: true,
      minify: false,
      lib: { entry: path.resolve('utils/computerAgent.ts'), formats: ['es'], fileName: () => 'computerAgent.mjs' },
    },
  });
  return pathToFileURL(path.join(outDir, 'computerAgent.mjs')).href;
}

let loads = 0;
async function load(bundle, runtimeConfig) {
  if (runtimeConfig === undefined) delete globalThis.window;
  else globalThis.window = { __JASPER_RUNTIME_CONFIG__: runtimeConfig, setTimeout, clearTimeout };
  loads += 1;
  return import(`${bundle}?load=${loads}`);
}

try {
  const withBuildUrl = await buildClient('with-build-url', 'VITE_JASPER_LOCAL_AGENT_URL=http://127.0.0.1:8799\n');
  const withoutBuildUrl = await buildClient('without-build-url', '');
  assert.match(await fs.readFile(new URL(withBuildUrl), 'utf8'), /127\.0\.0\.1:8799/, 'the build inlines the build-time agent URL');

  const cases = [
    ['Electron source build with a build-time URL', withBuildUrl, { packaged: false, localAgentUrl: 'http://127.0.0.1:8788', uiUrl: 'http://127.0.0.1:5199/' }, 'http://127.0.0.1:8788'],
    ['packaged Electron with a build-time URL', withBuildUrl, { packaged: true, localAgentUrl: 'http://127.0.0.1:8788/' }, 'http://127.0.0.1:8788'],
    ['browser build with a build-time URL', withBuildUrl, { localAgentUrl: 'http://127.0.0.1:8787' }, 'http://127.0.0.1:8799'],
    ['no runtime config with a build-time URL', withBuildUrl, undefined, 'http://127.0.0.1:8799'],
    ['Electron source build without a build-time URL', withoutBuildUrl, { packaged: false, localAgentUrl: 'http://127.0.0.1:8788' }, 'http://127.0.0.1:8788'],
    ['browser build without a build-time URL', withoutBuildUrl, { localAgentUrl: 'http://127.0.0.1:8787/' }, 'http://127.0.0.1:8787'],
    ['no runtime config and no build-time URL', withoutBuildUrl, {}, 'http://127.0.0.1:8787'],
  ];
  for (const [name, bundle, runtimeConfig, expected] of cases) {
    assert.equal((await load(bundle, runtimeConfig)).LOCAL_AGENT_URL, expected, name);
  }
  console.log('Electron uses the agent port it chose; browser builds keep the build-time agent URL.');

  const example = await fs.readFile('.env.example', 'utf8');
  assert.doesNotMatch(example, /^VITE_JASPER_LOCAL_AGENT_URL=/m, '.env.example must not set a build-time agent URL that would override Electron');

  // Model tool calls (executeComputerAction) never carry dashboard authority and
  // cannot change permissions or turn the kill switch off; dashboard controls can.
  const client = await load(withoutBuildUrl, { packaged: true, localAgentUrl: 'http://127.0.0.1:8788' });
  const requests = [];
  globalThis.fetch = async (url, init = {}) => {
    requests.push({ url: String(url), headers: init.headers || {}, body: JSON.parse(init.body || '{}') });
    return new Response(JSON.stringify({ ok: true, message: 'Fixture agent accepted.' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const logs = [];
  const addLog = message => logs.push(message);
  const spoofed = { dashboard: true, headers: { 'X-Jasper-Dashboard': 'dashboard' }, confirmed: true };
  for (const [args, status] of [
    [{ action: 'set_action_permission', policy: 'allowWhenUserInitiated', ...spoofed }, 'permission_change_requires_dashboard'],
    [{ action: 'restore_connector', id: 'openai', ...spoofed }, 'permission_change_requires_dashboard'],
    [{ action: 'set_kill_switch', enabled: false, ...spoofed }, 'kill_switch_disable_requires_dashboard'],
    [{ action: 'set_kill_switch', active: false }, 'kill_switch_disable_requires_dashboard'],
    [{ action: 'set_kill_switch', value: false }, 'kill_switch_disable_requires_dashboard'],
  ]) {
    const reply = await client.executeComputerAction(args, addLog);
    assert.match(reply, new RegExp(status), `${JSON.stringify(args)} must be refused on the model path`);
    assert.doesNotMatch(reply, /requires an action/);
  }
  assert.deepEqual(requests, [], 'refused model calls never reach the agent');
  assert.equal(await client.executeComputerAction({ action: 'set_kill_switch', enabled: true, ...spoofed }, addLog), 'Fixture agent accepted.');
  assert.equal(requests.length, 1, 'Jasper can still turn the kill switch on');
  assert.equal(requests[0].body.args.enabled, true);
  assert.equal(Object.keys(requests[0].headers).some(name => name.toLowerCase() === 'x-jasper-dashboard'), false, 'a model call never sends the dashboard header');
  assert.equal('dashboard' in requests[0].body.args || 'headers' in requests[0].body.args || 'policy' in requests[0].body.args, false, 'model arguments cannot smuggle authority');
  globalThis.window.jasperDesktop = { dashboardAuthority: async () => 'synthetic-dashboard-key-000000000000000000' };
  await client.executeLocalAgentAction('set_action_permission', { actions: [{ action: 'send_message', policy: 'disabled' }] }, 5000, { dashboard: true });
  assert.equal(requests[1].headers['X-Jasper-Dashboard'], 'synthetic-dashboard-key-000000000000000000', 'dashboard controls retrieve this launch key through preload');
  console.log('Model calls never carry dashboard authority; desktop controls retrieve the launch key through preload.');

  // A configured Settings connector and an installed desktop app work independently of the Developer API.
  const waveConnection = { added: true, ready: true };
  const waveApi = { ready: false };
  globalThis.fetch = async (_url, init) => {
    const { action } = JSON.parse(init.body);
    const result = action === 'runtime_status'
      ? { runtime: { waveConnection, waveApi, waveDesktopInstalled: true } }
      : { waveConnection, waveApi, wave: { ready: false } };
    return Response.json({ ok: true, ...result });
  };
  const runtime = await client.executeComputerAction({ action: 'runtime_status' }, addLog);
  assert.match(runtime, /Wave desktop app installed on this Mac/);
  assert.match(runtime, /Wave connector in Settings is configured/);
  assert.match(runtime, /Wave Developer API not configured/);
  for (const action of ['wave_status', 'wave_api_status']) {
    assert.match(await client.executeComputerAction({ action }, addLog), /Wave connector in Settings is configured/);
  }

} finally {
  delete globalThis.window;
  globalThis.fetch = originalFetch;
  await fs.rm(root, { recursive: true, force: true });
}
