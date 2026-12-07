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

if (process.env.JASPER_HOST_APPROVAL_FIXTURE === '1') {
  const execute = async (file, args) => {
    process.send?.({ type: 'execution', file, args });
    return { stdout: 'injected execution only', stderr: '' };
  };
  childProcess.execFile = Object.assign((file, args, options, callback) => {
    execute(file, args).then(result => callback(null, result.stdout, result.stderr));
    return new EventEmitter();
  }, { [promisify.custom]: execute });
  childProcess.spawn = () => { throw new Error('Unexpected process launch in host-approval fixture'); };
  syncBuiltinESMExports();
  globalThis.fetch = () => { throw new Error('Unexpected outbound request in host-approval fixture'); };
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const value = Array.isArray(args[0]) ? args[0][0] : args[0];
    const host = typeof value === 'object' ? value.host : args[1];
    if (host && !['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('Unexpected external socket in host-approval fixture');
    return connect.apply(this, args);
  };
} else {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-host-approval-'));
  const executions = [];
  const child = childProcess.spawn(process.execPath, ['--import', fileURLToPath(import.meta.url), '--import', './scripts/fixtures/dashboard-authority.mjs', 'server/localAgent.mjs'], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: {
      PATH: process.env.PATH, HOME: root, NODE_ENV: 'test', JASPER_HOST_APPROVAL_FIXTURE: '1',
      JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_AGENT_PORT: '0', JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
      JASPER_MEMORY_ROOT: path.join(root, 'vault'), JASPER_OBSIDIAN_VAULT: path.join(root, 'vault'),
      JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
    },
  });
  child.on('message', message => { if (message.type === 'execution') executions.push(message); });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try {
    const deadline = Date.now() + 20000;
    while (!/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/.test(output)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error('Fixture agent did not start');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const url = output.match(/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    const post = async (action, args = {}, dashboard = false) => {
      const response = await fetch(`${url}/action`, { method: 'POST', headers: {
        'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001',
        ...(dashboard ? { 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000' } : {}),
      }, body: JSON.stringify({ action, args }), signal: AbortSignal.timeout(5000) });
      return { http: response.status, ...await response.json() };
    };
    const before = executions.length;
    const result = await post('terminal_command', { command: 'pwd', confirmed: true, hostApproved: true, approvalToken: 'model-spoof', sessionId: 'model-session' });
    assert.equal(result.status, 'host_approval_unavailable', 'model confirmed:true is not host approval for terminal execution');
    assert.equal(executions.length, before, 'refused terminal action cannot reach subprocess execution');
    console.log('Real agent refuses model-confirmed terminal execution without an enforceable host channel.');
    for (const [action, args] of [
      ['mac_control', { command: 'type_text', text: 'echo fixture', confirmed: true }],
      ['mac_control', { command: 'press_keys', keys: 'return', confirmed: true }],
      ['mac_control', { action: 'press_keys', combo: 'return', confirmed: true }],
      ['mac_control', { command: ' PRESS_KEYS ', key: 'return', confirmed: true }],
      ['mac_control', { command: 'focus_app', appName: 'Script Editor', confirmed: true }],
      ['mac_control', { command: 'open_path', path: '~/fixture.command', confirmed: true }],
      ['open_app', { appName: 'Terminal', confirmed: true }],
      ['open_app', { appName: 'Unknown Script Runner', confirmed: true }],
    ]) assert.equal((await post(action, args)).status, 'host_approval_unavailable', `${action} ${args.command || args.appName} cannot bypass terminal approval`);
    assert.equal(executions.length, before, 'refused Mac input and script launching never reaches OS execution');
    assert.equal((await post('open_app', { appName: 'Calculator' })).ok, true, 'ordinary app opening remains available through injected execution');
    for (const action of ['run_shortcut', 'run_workflow', 'start_workflow', 'codex_code_project', 'claude_code_project', 'browser_validate_code_project', 'heal_jasper_failure', 'start_design_agent', 'start_jasper_ui', 'restart_jasper_ui', 'start_gesture_control', 'wave_start_recording', 'set_thermostat_temperature']) {
      const result = await post(action, { confirmed: true, mode: 'native', name: 'Jasper Fixture', shortcutName: 'Jasper Fixture', workflow: 'generated_app_check' });
      assert.equal(result.status, 'host_approval_unavailable', `${action} cannot be an alternate script execution route`);
    }
    assert.equal((await post('code_sentinel_check', { repos: [root], confirmed: true })).status, 'host_approval_unavailable', 'repository-local git hooks cannot become another process execution route');
    assert.equal((await post('start_code_sentinel_monitor', { repos: [root], confirmed: true })).status, 'host_approval_unavailable');
    assert.equal((await post('set_action_permission', { action: 'send_message', policy: 'disabled' }, true)).ok, true, 'host dashboard can still tighten immediately');
    const mixed = await post('set_action_permission', { actions: [{ action: 'send_message', policy: 'askEveryTime' }, { action: 'add_todo', policy: 'disabled' }], confirmed: true }, true);
    assert.equal(mixed.status, 'host_approval_unavailable', 'one loosening rejects the entire mixed batch');
    assert.equal((await post('add_todo', { title: 'Unchanged batch member' })).ok, true, 'no tightening from a rejected mixed batch is applied');
    assert.equal((await post('set_action_permission', { action: 'add_todo', policy: 'askEveryTime' }, true)).ok, true, 'genuine saved-policy tightening is still available');
    assert.equal((await post('set_action_permission', { action: 'send_message', policy: 'askEveryTime', confirmed: true }, true)).status, 'host_approval_unavailable', 'the real dashboard key does not authorize permission loosening');
    assert.equal((await post('list_connectors')).policies.send_message.policy, 'disabled', 'refused loosening leaves the saved revocation unchanged');
    assert.equal((await post('restore_connector', { connectorId: 'openai', confirmed: true }, true)).status, 'host_approval_unavailable');
    assert.equal((await post('set_kill_switch', { enabled: true })).ok, true, 'emergency stop never needs host approval');
    assert.equal((await post('set_kill_switch', { enabled: false, confirmed: true }, true)).status, 'host_approval_unavailable', 'dashboard control cannot substitute for genuine host approval');
    assert.equal((await post('security_status')).security.killSwitch, true);
    const audit = (await post('list_audit_events', { limit: 100 })).auditEvents;
    assert(audit.some(event => event.action === 'set_kill_switch' && event.result === 'failed' && event.status === 'host_approval_unavailable'), 'audit must distinguish refused human authority from allowed transport');
    console.log('Real agent preserves tightening and emergency stop; dashboard transport cannot loosen permissions or bypass targeted execution approval.');
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited.finally(() => clearTimeout(timer));
    }
    await fs.rm(root, { recursive: true, force: true });
  }
  await import('./kill-switch-execution-race-smoke.mjs');
  await import('./native-host-approval-smoke.mjs');
  await import('./host-approval-work-smoke.mjs');
  await import('./native-host-bridge-smoke.mjs');
  await import('./native-host-agent-smoke.mjs');
}
