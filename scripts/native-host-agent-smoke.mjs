import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { attachHostApprovalBridge } from '../desktop/nativeHostApproval.cjs';
import { bindingFor } from '../server/security/hostApprovalProtocol.cjs';
const pause = () => new Promise(resolve => setTimeout(resolve, 15));
const waitFor = async predicate => {
  const end = Date.now() + 10000;
  while (!predicate()) { if (Date.now() > end) throw new Error('Fixture condition timed out'); await pause(); }
};

// The injected process layer simulates macOS tools, so the agent's platform is declared, never inherited from the host.
async function withAgent(check, { platform = 'darwin' } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-native-auth-agent-'));
  await fs.mkdir(path.join(root, 'bin'));
  for (const command of ['codex', 'claude']) await fs.writeFile(path.join(root, 'bin', command), 'fixture, never executed', { mode: 0o700 });
  const executions = [], reviews = [], events = [];
  const child = spawn(process.execPath, ['--import', './scripts/host-approval-agent-smoke.mjs', '--import', './scripts/fixtures/native-auth-agent.mjs', '--import', './scripts/fixtures/dashboard-authority.mjs', 'server/localAgent.mjs'], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe', 'ipc', 'pipe'], env: {
      PATH: path.join(root, 'bin'), HOME: root, NODE_ENV: 'test', JASPER_HOST_APPROVAL_FIXTURE: '1', JASPER_HOST_APPROVAL_FD: '4', JASPER_FIXTURE_PLATFORM: platform,
      JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_AGENT_PORT: '0', JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
      JASPER_MEMORY_ROOT: path.join(root, 'vault'), JASPER_OBSIDIAN_VAULT: path.join(root, 'vault'),
      JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
    },
  });
  child.on('message', message => { events.push(message); if (message.type === 'execution') executions.push(message); });
  const fixture = { child, executions, reviews, events, authenticate: async () => 'approved', transform: value => value };
  const write = child.stdio[4].write.bind(child.stdio[4]);
  child.stdio[4].write = chunk => {
    const message = JSON.parse(String(chunk));
    const result = write(`${JSON.stringify(message.type === 'result' ? fixture.transform(message) : message)}\n`);
    if (message.type === 'result' && fixture.duplicate) write(`${JSON.stringify(fixture.transform(message))}\n`);
    return result;
  };
  const bridge = attachHostApprovalBridge(child.stdio[4], { authenticate: async (request, signal) => {
    reviews.push(request); return fixture.authenticate(request, signal);
  } });
  fixture.bridge = bridge;
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', () => {});
  try {
    await waitFor(() => /Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/.test(output));
    const url = output.match(/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    fixture.request = async (route, payload, headers = {}, signal = AbortSignal.timeout(12000)) => {
      const response = await fetch(`${url}${route}`, { method: 'POST', headers: {
        'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001', ...headers,
      }, body: JSON.stringify(payload), signal });
      return { http: response.status, ...await response.json() };
    };
    fixture.post = (action, args = {}, dashboard = false, signal) => fixture.request('/action', { action, args },
      dashboard ? { 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000' } : {}, signal);
    fixture.beginBody = (route, payload, headers) => {
      const body = JSON.stringify(payload);
      let request;
      const result = new Promise((resolve, reject) => {
        request = http.request(`${url}${route}`, { method: 'POST', agent: false, headers: {
          'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Origin: 'http://127.0.0.1:3001', ...headers,
        } }, response => {
          let data = '';
          response.on('data', chunk => { data += chunk; });
          response.on('end', () => { try { resolve({ http: response.statusCode, ...JSON.parse(data) }); } catch (error) { reject(error); } });
          response.on('error', reject);
        });
        request.on('error', reject);
        request.write(body.slice(0, 1));
      });
      return { result, release: () => request.end(body.slice(1)) };
    };
    await check(fixture);
  } finally {
    bridge.close();
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit'); child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited.finally(() => clearTimeout(timer));
    }
    await fs.rm(root, { recursive: true, force: true });
  }
}

const nativeMacControl = [{ command: 'type_text', text: 'fixture text' }, { command: 'press_keys', keys: 'return' }, { command: 'focus_app', appName: 'Script Editor' }];
await withAgent(async ({ post, reviews, executions }) => {
  assert.equal((await post('terminal_command', { command: 'pwd' })).ok, true, 'native auth replaces model confirmation, not an extra model boolean');
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].action, 'terminal_command');
  assert.deepEqual(reviews[0].args, { command: 'pwd' });
  assert(executions.some(item => item.file === 'pwd'));
  for (const args of nativeMacControl) {
    const before = executions.length;
    const result = await post('mac_control', args);
    assert.equal(result.ok, true, `mac_control ${args.command}: ${JSON.stringify(result)}`);
    assert.equal(reviews.at(-1).action, 'mac_control', `${args.command} is natively reviewed`);
    assert.deepEqual(reviews.at(-1).args, args);
    assert(executions.slice(before).some(item => item.file === 'osascript'), `${args.command} executes through the injected macOS process layer`);
  }
  assert.equal((await post('open_app', { appName: 'Terminal' })).ok, true);
  const reviewed = reviews.length;
  assert.equal((await post('open_app', { appName: 'Calculator' })).ok, true);
  assert.equal((await post('list_mac_commands')).ok, true);
  assert.equal(reviews.length, reviewed, 'ordinary/read-only requests do not demand authentication');
  assert.equal((await post('set_action_permission', { action: 'send_message', policy: 'disabled' }, true)).ok, true);
  assert.equal(reviews.length, reviewed, 'tightening remains immediate');
  assert.equal((await post('set_action_permission', { action: 'send_message', policy: 'askEveryTime' }, true)).ok, true);
  assert.equal(reviews.at(-1).action, 'set_action_permission');
  assert.equal((await post('list_connectors')).policies.send_message.policy, 'askEveryTime');
  assert.equal((await post('restore_connector', { connectorId: 'openai' }, true)).ok, true);
  assert.equal((await post('set_kill_switch', { enabled: true })).ok, true);
  assert.equal((await post('set_kill_switch', { enabled: false }, true)).ok, true);
  assert.equal((await post('security_status')).security.killSwitch, false);
  console.log('Real agent approved path: terminal, typing/keys, Script Editor, Terminal app, exact permission loosening/restore/kill-off; ordinary/read-only/tightening unchanged.');
});

await withAgent(async ({ post, executions }) => {
  for (const args of nativeMacControl) assert.equal((await post('mac_control', args)).status, 'unsupported_platform', `${args.command} fails closed off macOS`);
  assert(!executions.some(item => item.file === 'osascript'), 'non-macOS host never reaches osascript');
  console.log('Real agent on a simulated non-macOS host fails native Mac control closed without process execution.');
}, { platform: 'linux' });

for (const kind of ['action', 'args', 'session', 'rejection', 'missing-helper', 'disconnect', 'expiry']) {
  await withAgent(async f => {
    const before = f.executions.length;
    if (kind === 'action' || kind === 'args') f.transform = result => ({ ...result, binding: bindingFor({ ...f.reviews.at(-1), ...(kind === 'action' ? { action: 'mac_control' } : { args: { command: 'tampered' } }) }) });
    if (kind === 'session') f.transform = result => ({ ...result, session: 'unrelated-session' });
    if (kind === 'rejection') f.authenticate = async () => 'rejected';
    if (kind === 'missing-helper') f.authenticate = async () => 'unavailable';
    if (kind === 'disconnect') f.authenticate = async () => { f.bridge.close(); return 'approved'; };
    if (kind === 'expiry') f.authenticate = async () => {
      f.child.send({ type: 'fixture-expire' }); f.child.send({ type: 'fixture-ready' });
      await waitFor(() => f.events.some(event => event.type === 'fixture-ready'));
      return 'approved';
    };
    const result = await f.post('terminal_command', { command: 'pwd', confirmed: true, approvalToken: 'spoof' });
    assert.equal(result.ok, false, kind);
    assert.equal(f.executions.length, before, `${kind} never reaches process execution`);
    console.log(`Real agent rejected ${kind}; no action execution.`);
  });
}

await withAgent(async f => {
  let finish;
  f.authenticate = () => new Promise(resolve => { finish = resolve; });
  const before = f.executions.length;
  const pending = f.post('terminal_command', { command: 'pwd', confirmed: true });
  await waitFor(() => finish);
  const request = f.reviews[0];
  f.child.send({ type: 'result', session: request.session, id: request.id, binding: request.binding, decision: 'approved' });
  assert.equal((await f.post('open_app', { appName: 'Calculator' })).status, 'host_approval_pending', 'pending review freezes new UI/process dispatch');
  f.duplicate = true;
  assert.equal((await f.post('terminal_command', { command: 'pwd', confirmed: true })).status, 'host_approval_pending');
  assert.equal((await f.post('security_status')).ok, true);
  assert.equal(f.executions.length, before, 'wrong IPC pipe never grants authority');
  finish('approved');
  assert.equal((await pending).ok, true);
  f.duplicate = false;
  assert.equal(f.executions.filter(item => item.file === 'pwd').length, 1, 'simultaneous duplicate approvals dispatch only once');
  const approvedCount = f.executions.length;
  f.transform = result => ({ ...result, id: request.id, binding: request.binding });
  f.authenticate = async () => 'approved';
  assert.equal((await f.post('terminal_command', { command: 'pwd', confirmed: true })).ok, false, 'replay cannot authorize a new request');
  assert.equal(f.executions.length, approvedCount);
  console.log('Real agent pending/wrong-pipe/concurrent request/replay checks passed.');
});

await withAgent(async f => {
  f.child.send({ type: 'fixture-hold' });
  const active = f.post('open_app', { appName: 'Calculator' });
  await waitFor(() => f.events.some(event => event.type === 'fixture-active'));
  f.authenticate = async () => {
    assert(f.events.some(event => event.type === 'fixture-killed'), 'native review waits for tracked process termination/drain');
    return 'rejected';
  };
  assert.equal((await f.post('terminal_command', { command: 'pwd' })).ok, false);
  assert.equal((await active).status, 'host_approval_cancelled');
  assert(!f.executions.some(event => event.file === 'pwd'));
  assert.equal((await f.post('open_app', { appName: 'Calculator' })).ok, true, 'fresh ordinary request resumes after cancellation');
  console.log('Real agent cancels, kills and drains tracked active work before native review; rejection never resumes old work.');
});

await withAgent(async f => {
  let authSignal;
  f.authenticate = (_request, signal) => { authSignal = signal; return new Promise(resolve => signal.addEventListener('abort', () => resolve('rejected'), { once: true })); };
  const controller = new AbortController();
  const pending = f.post('terminal_command', { command: 'pwd' }, false, controller.signal);
  await waitFor(() => authSignal);
  controller.abort();
  await assert.rejects(pending);
  await waitFor(() => authSignal.aborted);
  assert(!f.executions.some(event => event.file === 'pwd'));
  console.log('Real agent requester disconnect cancels native review without dispatch.');
});

await withAgent(async f => {
  let reviewing = false;
  f.authenticate = (_request, signal) => { reviewing = true; return new Promise(resolve => signal.addEventListener('abort', () => resolve('rejected'), { once: true })); };
  const pending = f.post('terminal_command', { command: 'pwd', confirmed: true });
  await waitFor(() => reviewing);
  assert.equal((await f.post('set_kill_switch', { enabled: true })).ok, true, 'emergency stop remains available during native review');
  assert.equal((await pending).ok, false);
  assert(!f.executions.some(item => item.file === 'pwd'));
  assert.equal((await f.post('security_status')).security.killSwitch, true);
  console.log('Real agent emergency stop cancels native review and preserves the active kill switch.');
});

await withAgent(async f => {
  f.child.send({ type: 'fixture-hold-permissions' });
  const pending = f.post('open_app', { appName: 'Calculator' });
  await waitFor(() => f.events.some(event => event.type === 'fixture-permissions-held'));
  f.authenticate = async () => 'rejected';
  assert.equal((await f.post('terminal_command', { command: 'pwd' })).ok, false);
  const before = f.executions.length;
  f.child.send({ type: 'fixture-release-permissions' });
  assert.equal((await pending).status, 'host_approval_cancelled', 'pre-review permission wait must remain cancelled even after review closes');
  assert.equal(f.executions.length, before);
  console.log('Real agent pre-review admission waiting on permissions cannot dispatch after review completion.');
});

const consentRoutes = [
  { name: 'memory', route: '/memory-connectors/consent', header: 'X-Jasper-Memory-Consent',
    prepare: { operation: 'prepare', action: 'add_memory_connector', args: { name: 'Fixture', url: 'http://127.0.0.1:9/mcp', accessKey: 'synthetic' } },
    boundary: { kind: 'read', suffix: '/config/config.json' }, effect: event => event.file === 'config-commit' },
  { name: 'CLI', route: '/setup/cli-consent', header: 'X-Jasper-Setup-Consent', prepare: { operation: 'prepare' },
    boundary: { kind: 'stat', suffix: '/bin/codex' }, effect: event => /\/(codex|claude)$/.test(event.file) },
];
const prepareConsent = async (f, route) => {
  const headers = { 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000', [route.header]: 'dashboard' };
  const prepared = await f.request(route.route, route.prepare, headers);
  assert.equal(prepared.ok, true, JSON.stringify(prepared));
  return { headers, payload: { operation: 'commit', token: prepared.token } };
};
for (const route of consentRoutes) {
  for (const decision of ['approved', 'rejected']) for (const timing of ['permission-before', 'body-before', 'body-during']) {
    await withAgent(async f => {
      const { headers, payload } = await prepareConsent(f, route);
      const before = f.executions.filter(route.effect).length;
      let finish;
      f.authenticate = () => new Promise(resolve => { finish = resolve; });
      let review;
      if (timing === 'body-during') {
        review = f.post('terminal_command', { command: 'pwd' });
        await waitFor(() => finish);
      }
      let stale, release;
      if (timing === 'permission-before') {
        f.child.send({ type: 'fixture-hold-permissions' });
        stale = f.request(route.route, payload, headers);
        await waitFor(() => f.events.some(event => event.type === 'fixture-permissions-held'));
        release = () => f.child.send({ type: 'fixture-release-permissions' });
      } else {
        const requestCount = f.events.filter(event => event.type === 'fixture-request' && event.route === route.route).length;
        ({ result: stale, release } = f.beginBody(route.route, payload, headers));
        await waitFor(() => f.events.filter(event => event.type === 'fixture-request' && event.route === route.route).length > requestCount);
      }
      review ||= f.post('terminal_command', { command: 'pwd' });
      await waitFor(() => finish);
      // Only a safely cancelled read may remain held when authentication starts.
      assert.equal((await stale).status, timing === 'body-during' ? 'host_approval_pending' : 'host_approval_cancelled');
      finish(decision);
      assert.equal((await review).ok, decision === 'approved');
      release();
      assert.equal((await f.post('security_status')).ok, true);
      assert.equal(f.executions.filter(route.effect).length, before, 'no stale commit/probe after review completion');
      const fresh = await prepareConsent(f, route);
      assert.equal((await f.request(route.route, fresh.payload, fresh.headers)).ok, true, 'fresh consent still works');
      assert.equal(f.executions.filter(route.effect).length - before, route.name === 'CLI' ? 2 : 1, 'positive control reaches injected boundary');
      console.log(`Direct ${route.name} ${timing}: cancelled/refused before authentication; release after ${decision} cannot execute; fresh consent works.`);
    });
  }
  await withAgent(async f => {
    const { headers, payload } = await prepareConsent(f, route);
    f.child.send({ type: 'fixture-arm', ...route.boundary });
    await waitFor(() => f.events.some(event => event.type === 'fixture-armed'));
    const stale = f.request(route.route, payload, headers);
    await waitFor(() => f.events.some(event => event.type === 'fixture-held'));
    const before = f.executions.filter(route.effect).length;
    const review = await f.post('terminal_command', { command: 'pwd' });
    assert.equal(review.status, 'host_approval_busy', 'full commit/probe operation must drain, not just its authorization');
    assert.equal(f.reviews.length, 0, 'undrainable mutation/probe never shows authentication');
    f.child.send({ type: 'fixture-release' });
    assert.equal((await stale).status, 'host_approval_cancelled');
    assert.equal(f.executions.filter(route.effect).length, before, 'final commit/process guard rejects revoked generation after review exits');
    assert.equal((await f.post('terminal_command', { command: 'pwd' })).ok, true);
    console.log(`Direct ${route.name}: undrainable operation refuses authentication; final boundary stays revoked after review.`);
  });
  for (const cancel of ['disconnect', 'stop']) await withAgent(async f => {
    const { headers, payload } = await prepareConsent(f, route);
    f.child.send({ type: 'fixture-arm', ...route.boundary });
    await waitFor(() => f.events.some(event => event.type === 'fixture-armed'));
    const lifetime = new AbortController();
    const stale = f.request(route.route, payload, headers, lifetime.signal);
    await waitFor(() => f.events.some(event => event.type === 'fixture-held'));
    const before = f.executions.filter(route.effect).length;
    if (cancel === 'disconnect') {
      const closed = f.events.filter(event => event.type === 'fixture-response-close' && event.route === route.route).length;
      lifetime.abort(); await assert.rejects(stale);
      await waitFor(() => f.events.filter(event => event.type === 'fixture-response-close' && event.route === route.route).length > closed);
    }
    else assert.equal((await f.post('set_kill_switch', { enabled: true })).ok, true);
    f.child.send({ type: 'fixture-release' });
    await waitFor(() => f.events.some(event => event.type === 'fixture-released'));
    if (cancel === 'stop') { assert.equal((await stale).ok, false); assert.equal((await f.post('security_status')).security.killSwitch, true); }
    // A completed review is a drain barrier for any disconnected request still finishing.
    f.authenticate = async () => 'rejected';
    if (cancel === 'disconnect') assert.equal((await f.post('terminal_command', { command: 'pwd' })).status, 'host_approval_cancelled');
    assert.equal(f.executions.filter(route.effect).length, before, `${cancel} cannot revive direct consent`);
    console.log(`Direct ${route.name}: ${cancel} blocks the held final commit/process boundary.`);
  });
}

await withAgent(async f => {
  const route = consentRoutes[1];
  const { headers, payload } = await prepareConsent(f, route);
  f.child.send({ type: 'fixture-hold-cli' });
  const active = f.request(route.route, payload, headers);
  await waitFor(() => f.events.some(event => event.type === 'fixture-active'));
  f.authenticate = async () => {
    assert(f.events.some(event => event.type === 'fixture-killed'), 'direct CLI process killed/drained before authentication');
    return 'rejected';
  };
  assert.equal((await f.post('terminal_command', { command: 'pwd' })).status, 'host_approval_cancelled');
  assert.equal((await active).status, 'host_approval_cancelled');
  console.log('Direct CLI: full route tracks and terminates active injected child before authentication.');
});

await withAgent(async f => {
  let finish;
  f.authenticate = () => new Promise(resolve => { finish = resolve; });
  const pending = f.post('terminal_command', { command: 'pwd' });
  await waitFor(() => finish);
  const tightened = await f.post('set_action_permission', { action: 'terminal_command', policy: 'disabled' }, true);
  finish('approved');
  const result = await pending;
  assert.equal(tightened.ok, true, `Dashboard revocation must reach saved policy during native review: ${JSON.stringify({ tightened, result, executed: f.executions.some(event => event.file === 'pwd') })}`);
  assert.equal(result.status, 'action_disabled', 'native approval rechecks the saved revocation');
  assert(!f.executions.some(event => event.file === 'pwd'), 'revoked terminal action never executes');
  assert.equal((await f.post('list_connectors')).policies.terminal_command.policy, 'disabled');
  console.log('Pending native review accepts immediate dashboard tightening; approved action rechecks saved disabled policy and executes nothing.');
});

await withAgent(async f => {
  assert.equal((await f.post('set_action_permission', { action: 'send_message', policy: 'disabled' }, true)).ok, true);
  const beforePolicies = (await f.post('list_connectors')).policies;
  let finish;
  f.authenticate = () => new Promise(resolve => { finish = resolve; });
  const pending = f.post('terminal_command', { command: 'pwd' });
  await waitFor(() => finish);
  const spoof = { action: 'terminal_command', policy: 'disabled', authority: 'dashboard', dashboard: true, confirmed: true, hostApproved: true };
  assert.equal((await f.post('set_action_permission', spoof)).status, 'permission_change_requires_dashboard', 'model arguments do not acquire the tightening exception');
  assert.equal((await f.request('/action', { action: 'set_action_permission', args: spoof }, { 'X-Jasper-Dashboard': 'wrong-key' })).status, 'permission_change_requires_dashboard');
  const mixed = { actions: [{ action: 'add_todo', policy: 'disabled' }, { action: 'send_message', policy: 'askEveryTime' }] };
  assert.equal((await f.post('set_action_permission', mixed, true)).status, 'host_approval_pending', 'mixed saved-policy loosening is refused as a whole, not partially tightened');
  assert.equal((await f.post('set_action_permission', { actions: [{ action: 'add_todo', policy: 'disabled' }, { action: 'send_message', policy: 'unknown' }] }, true)).status, 'invalid_permission_change');
  assert.equal((await f.post('set_action_permission', { actions: Array.from({ length: 65 }, () => ({ action: 'add_todo', policy: 'disabled' })) }, true)).status, 'invalid_permission_change', 'exception remains bounded');
  let limited;
  for (let attempt = 0; attempt < 35; attempt++) {
    limited = await f.post('set_action_permission', mixed, true);
    if (limited.status === 'rate_limited') break;
    assert.equal(limited.status, 'host_approval_pending');
  }
  assert.equal(limited.status, 'rate_limited', 'pending-review exception does not exempt loosening from its quota');
  assert.equal((await f.post('set_action_permission', { actions: [{ action: 'terminal_command', policy: 'disabled' }, { action: 'open_app', policy: 'disabled' }] }, true)).ok, true, 'bounded atomic revocation remains immediate despite exhausted loosening quota');
  assert.equal(f.reviews.length, 1, 'no spoofed/mixed request starts another authentication');
  finish('approved');
  assert.equal((await pending).status, 'action_disabled');
  assert(!f.executions.some(event => event.file === 'pwd'));
  const policies = (await f.post('list_connectors')).policies;
  assert.equal(policies.send_message.policy, 'disabled');
  assert.deepEqual(policies.add_todo, beforePolicies.add_todo, 'mixed/invalid/oversize batches changed no member');
  assert.equal(policies.terminal_command.policy, 'disabled');
  assert.equal(policies.open_app.policy, 'disabled');
  assert.equal((await f.post('add_todo', { title: 'Atomic batch positive control' })).ok, true);
  assert.equal((await f.post('set_kill_switch', { enabled: true })).ok, true);
  assert.equal((await f.post('set_action_permission', { action: 'add_todo', policy: 'disabled' }, true)).status, 'kill_switch_active', 'tightening exception does not override kill policy');
  console.log('Pending tightening: dashboard-only authority, saved-policy mixed/invalid/oversize atomic refusal, preserved loosening quota, immediate bounded revocation, and kill policy passed.');
});
