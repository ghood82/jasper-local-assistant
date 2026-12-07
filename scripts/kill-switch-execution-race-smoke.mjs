import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.JASPER_KILL_RACE_FIXTURE === '1') {
  let barrier;
  let release;
  process.on('message', message => {
    if (message.type === 'arm') {
      barrier = message;
      process.send({ type: 'armed' });
    } else if (message.type === 'release') {
      release?.();
      release = undefined;
    } else if (message.type === 'checkpoint') {
      process.send({ type: 'checkpoint' });
    }
  });
  const pause = async (kind, value) => {
    if (barrier?.kind !== kind || !String(value).endsWith(barrier.suffix)) return;
    if (barrier.skip > 0) { barrier.skip -= 1; return; }
    barrier = undefined;
    await new Promise(resolve => {
      release = resolve;
      process.send({ type: 'held' });
    });
  };
  const readFile = fs.readFile;
  fs.readFile = async (file, ...args) => { await pause('read', file); return readFile(file, ...args); };
  const stat = fs.stat;
  fs.stat = async (file, ...args) => { await pause('stat', file); return stat(file, ...args); };
  const rename = fs.rename;
  fs.rename = async (from, to) => {
    if (String(to).endsWith('/config/config.json')) process.send({ type: 'execution', file: 'config-commit', args: [] });
    return rename(from, to);
  };
  const execute = async (file, args) => {
    process.send({ type: 'execution', file, args });
    await pause('exec', file);
    return { stdout: 'injected execution only', stderr: '' };
  };
  childProcess.execFile = Object.assign((file, args, options, callback) => {
    execute(file, args).then(result => callback(null, result.stdout, result.stderr));
    return new EventEmitter();
  }, { [promisify.custom]: execute });
  for (const name of ['exec', 'execSync', 'execFileSync', 'spawn', 'spawnSync', 'fork']) {
    childProcess[name] = () => { throw new Error(`Unexpected ${name} in kill-race fixture`); };
  }
  syncBuiltinESMExports();
  globalThis.fetch = async url => {
    if (String(url) !== 'http://127.0.0.1:11434/v1/chat/completions') throw new Error('Unexpected outbound request in kill-race fixture');
    process.send({ type: 'execution', file: 'fetch', args: [String(url)] });
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Injected provider response.' } }] }), { status: 200 });
  };
  net.Socket.prototype.connect = () => { throw new Error('Unexpected outbound socket in kill-race fixture'); };
} else {
  async function scenario(name, exercise) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-kill-race-'));
    await fs.mkdir(path.join(root, 'bin'));
    for (const command of ['codex', 'claude']) await fs.writeFile(path.join(root, 'bin', command), 'fixture, never executed', { mode: 0o700 });
    const executions = [];
    const events = new EventEmitter();
    const child = childProcess.spawn(process.execPath, ['--import', fileURLToPath(import.meta.url), '--import', './scripts/fixtures/dashboard-authority.mjs', 'server/localAgent.mjs'], {
      cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: {
        PATH: path.join(root, 'bin'), HOME: root, NODE_ENV: 'test', JASPER_KILL_RACE_FIXTURE: '1',
        JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_AGENT_PORT: '0', JASPER_HOME_INTERCOM_PORT: '0',
        JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
        JASPER_MEMORY_ROOT: path.join(root, 'vault'), JASPER_OBSIDIAN_VAULT: path.join(root, 'vault'),
        JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
        JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
      },
    });
    child.on('message', message => {
      if (message.type === 'execution') executions.push(message);
      events.emit(message.type, message);
    });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    const wait = type => once(events, type, { signal: AbortSignal.timeout(5000) });
    try {
      const deadline = Date.now() + 20000;
      while (!/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/.test(output)) {
        if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Fixture agent did not start: ${output}`);
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      const url = output.match(/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
      const request = async (route, payload, headers = {}) => {
        const response = await fetch(`${url}${route}`, { method: 'POST', headers: {
          'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001', ...headers,
        }, body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
        const result = { http: response.status, ...await response.json() };
        const checkpoint = wait('checkpoint');
        child.send({ type: 'checkpoint' });
        await checkpoint;
        return result;
      };
      const post = (action, args = {}) => request('/action', { action, args });
      const arm = async (kind, suffix, skip = 0) => {
        const armed = wait('armed');
        child.send({ type: 'arm', kind, suffix, skip });
        await armed;
      };
      await exercise({ root, post, request, arm, wait, release: () => child.send({ type: 'release' }), executions });
      console.log(`Kill execution race: ${name} passed (actual agent; injected processes; no outbound traffic).`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
        await exited.finally(() => clearTimeout(timer));
      }
      await fs.rm(root, { recursive: true, force: true });
    }
  }

  await scenario('permission read cannot authorize execution after stop', async ({ post, arm, wait, release, executions }) => {
    assert.equal((await post('open_app', { appName: 'Calculator' })).ok, true);
    assert.equal(executions.at(-1).file, 'open', 'positive control reaches injected OS boundary');
    await arm('read', 'action-permissions.json');
    const held = wait('held');
    const pending = post('open_app', { appName: 'Calculator' });
    await held;
    assert.equal((await post('set_kill_switch', { enabled: true })).ok, true);
    const before = executions.length;
    release();
    const result = await pending;
    assert.equal(executions.length, before, `No process may start after stop: ${JSON.stringify({ result, executions: executions.slice(before) })}`);
    assert.equal(result.status, 'kill_switch_active');
    assert.equal((await post('security_status')).security.killSwitch, true);
  });

  await scenario('a stopped multi-step action cannot launch its next process', async ({ post, arm, wait, release, executions }) => {
    assert.equal((await post('start_call', { recipient: 'fixture@example.invalid' })).staged, true);
    await arm('exec', 'open');
    const held = wait('held');
    const pending = post('start_call', { confirmed: true });
    await held;
    assert.equal((await post('set_kill_switch', { enabled: true })).ok, true);
    const before = executions.length;
    release();
    const result = await pending;
    assert.equal(executions.length, before, `No follow-up process after stop: ${JSON.stringify({ result, executions: executions.slice(before) })}`);
    assert.equal(result.status, 'kill_switch_active');
  });

  for (const [kind, suffix] of [['read', 'action-permissions.json'], ['stat', '/bin/codex']]) await scenario(`setup consent cannot run CLI checks after ${kind} wait`, async ({ post, request, arm, wait, release, executions }) => {
    const headers = { 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000', 'X-Jasper-Setup-Consent': 'dashboard' };
    const prepared = await request('/setup/cli-consent', { operation: 'prepare' }, headers);
    assert.equal(prepared.ok, true);
    await arm(kind, suffix);
    const held = wait('held');
    const pending = request('/setup/cli-consent', { operation: 'commit', token: prepared.token }, headers);
    await held;
    assert.equal((await post('set_kill_switch', { enabled: true })).ok, true);
    const before = executions.length;
    release();
    const result = await pending;
    assert.equal(executions.length, before, `CLI launches after stop: ${JSON.stringify(executions.slice(before))}`);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.message, /kill switch/i);
  });

  for (const suffix of ['action-permissions.json', '/config/config.json']) await scenario(`memory consent cannot apply after ${suffix} wait`, async ({ post, request, arm, wait, release, executions }) => {
    const headers = { 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000', 'X-Jasper-Memory-Consent': 'dashboard' };
    const prepared = await request('/memory-connectors/consent', { operation: 'prepare', action: 'add_memory_connector', args: { name: 'Fixture', url: 'http://127.0.0.1:9/mcp', accessKey: 'synthetic' } }, headers);
    assert.equal(prepared.ok, true, JSON.stringify(prepared));
    await arm('read', suffix);
    const held = wait('held');
    const pending = request('/memory-connectors/consent', { operation: 'commit', token: prepared.token }, headers);
    await held;
    assert.equal((await post('set_kill_switch', { enabled: true })).ok, true);
    const before = executions.length;
    release();
    const result = await pending;
    assert.equal(executions.length, before, 'No connector configuration commit after stop');
    assert.equal(result.ok, false, `Memory consent must not persist a connector after stop: ${JSON.stringify(result)}`);
    assert.match(result.message, /kill switch/i);
  });

  await scenario('provider request cannot start after route preparation wait', async ({ post, request, arm, wait, release, executions }) => {
    // Choosing a model route is a Settings change, so it carries the dashboard key; a tool call is refused.
    assert.equal((await post('save_model_routes', { routes: { brain: { provider: 'ollama', model: 'fixture' } } })).status, 'model_route_change_requires_dashboard');
    assert.equal((await request('/action', { action: 'save_model_routes', args: { routes: { brain: { provider: 'ollama', model: 'fixture' } } } }, { 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000' })).ok, true);
    assert.equal((await post('ai_complete', { prompt: 'Synthetic fixture' })).ok, true);
    assert.equal(executions.at(-1).file, 'fetch', 'positive control uses injected provider transport');
    await arm('read', 'model-routes.json');
    const held = wait('held');
    const pending = post('ai_complete', { prompt: 'Synthetic fixture' });
    await held;
    assert.equal((await post('set_kill_switch', { enabled: true })).ok, true);
    const before = executions.length;
    release();
    const result = await pending;
    assert.equal(executions.length, before, 'No outbound request may start after stop, even when dispatched before it');
    assert.equal(result.status, 'kill_switch_active');
  });

  await scenario('mobile staged action cannot dispatch after target permission wait', async ({ post, arm, wait, release, executions }) => {
    const pairing = await post('create_mobile_pairing_code', { deviceName: 'Synthetic fixture', confirmed: true });
    assert.equal(pairing.ok, true, JSON.stringify(pairing));
    const verified = await post('verify_mobile_pairing_code', { pairingId: pairing.pairing.id, code: pairing.code, confirmed: true });
    assert.equal(verified.ok, true, JSON.stringify(verified));
    assert.equal((await post('start_call', { recipient: 'fixture@example.invalid' })).staged, true);
    await arm('read', 'action-permissions.json', 1);
    const held = wait('held');
    const pending = post('approve_staged_action', { pairingId: pairing.pairing.id, approvalToken: verified.approvalToken, targetAction: 'start_call', confirmed: true });
    await held;
    assert.equal((await post('set_kill_switch', { enabled: true })).ok, true);
    const before = executions.length;
    release();
    const result = await pending;
    assert.equal(executions.length, before, 'Mobile target must not open FaceTime after stop');
    assert.equal(result.status, 'kill_switch_active');
  });
}
