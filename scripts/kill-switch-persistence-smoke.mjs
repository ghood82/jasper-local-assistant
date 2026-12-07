// The kill switch must survive a local-agent restart, fail closed when its
// saved state cannot be read, stay on while the environment forces it, and
// only turn off with dashboard authority. Each "restart" below is a separate
// Node process against the same temporary runtime directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompetitiveFeatureStore } from '../server/competitiveExpansion.mjs';
import { classifyActionRisk, createLocalAgentSecurity } from '../server/security/actionSecurity.mjs';
import { DASHBOARD_AUTHORITY_HEADER, isDashboardRequest, requireDashboardAuthority, setDashboardCapability } from '../server/security/dashboardAuthority.mjs';
import { createKillSwitchStore } from '../server/security/killSwitchStore.mjs';

const self = fileURLToPath(import.meta.url);
const killSwitchFile = root => path.join(root, 'autonomy', 'competitive-expansion', 'kill-switch.json');

async function atomicWriteFile(filePath, contents) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, contents);
}

function boot(root, { env = {}, writeFile } = {}) {
  const killSwitch = createKillSwitchStore({ filePath: killSwitchFile(root), env, ...(writeFile ? { writeFile } : {}) });
  const security = createLocalAgentSecurity({ env, killSwitch });
  const store = createCompetitiveFeatureStore({
    projectRoot: root,
    storageRoot: path.join(root, 'vault'),
    indexDir: path.join(root, 'index'),
    autonomyDir: path.join(root, 'autonomy'),
    env,
    killSwitch,
    classifyActionRisk,
    getSecurityStatus: () => security.status(),
    atomicWriteFile,
    readIndex: async () => [],
    writeIndex: async () => {},
  });
  return { killSwitch, security, store };
}

// Same order as the agent's /action handler: dashboard authority, the
// security gate, the permission gate, the handler, then the audit record.
async function act({ security, store }, action, args = {}, { dashboard = false } = {}) {
  const authority = requireDashboardAuthority(action, args, { dashboard });
  if (!authority.allowed) {
    await store.recordAuditEvent({ action, args, securityDecision: authority, result: { ok: false, message: authority.message } });
    return authority.status;
  }
  const gate = security.beforeAction(action, args);
  if (!gate.allowed) return gate.status;
  const permission = await store.beforeAction(action, args);
  if (!permission.allowed) {
    gate.refund?.();
    return permission.status;
  }
  const result = action === 'set_kill_switch' ? await store.setKillSwitch(args) : { ok: true };
  await store.recordAuditEvent({ action, args, securityDecision: gate, permissionDecision: permission, result, authority: authority.authority });
  return result.ok ? 'ran' : result.status;
}

const phase = process.argv[2];
if (phase) {
  const agent = boot(process.argv[3]);
  const report = { phase };
  if (phase === 'enable') {
    report.sendBefore = agent.security.beforeAction('send_message', {}).status;
    report.enable = await act(agent, 'set_kill_switch', { enabled: true });
  } else if (phase === 'restart-and-disable') {
    report.activeAfterRestart = agent.killSwitch.isActive();
    report.sendAfterRestart = agent.security.beforeAction('send_message', {}).status;
    report.statusKillSwitch = agent.security.status().killSwitch;
    report.modelDisable = await act(agent, 'set_kill_switch', { enabled: false });
    report.activeAfterModelDisable = agent.killSwitch.isActive();
    report.dashboardDisable = await act(agent, 'set_kill_switch', { enabled: false }, { dashboard: true });
    report.audit = (await agent.store.listAuditEvents({ action: 'set_kill_switch' })).auditEvents
      .map(event => `${event.result}:${event.status}:${event.authority || 'none'}`);
  } else {
    report.activeAfterSecondRestart = agent.killSwitch.isActive();
    report.sendAfterSecondRestart = agent.security.beforeAction('send_message', {}).status;
  }
  console.log(JSON.stringify(report));
  process.exit(0);
}

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-kill-switch-'));
const run = (name, root) => JSON.parse(execFileSync(process.execPath, [self, name, root], {
  env: { PATH: process.env.PATH, HOME: tempRoot },
  encoding: 'utf8',
}));

try {
  // 1. Enable, restart, the switch is still on; only the dashboard turns it off, and that also survives a restart.
  const restartRoot = path.join(tempRoot, 'restart');
  const enabled = run('enable', restartRoot);
  assert.equal(enabled.sendBefore, 'allowed');
  assert.equal(enabled.enable, 'ran');
  const restarted = run('restart-and-disable', restartRoot);
  assert.equal(restarted.activeAfterRestart, true, `the kill switch must survive a restart: ${JSON.stringify(restarted)}`);
  assert.equal(restarted.sendAfterRestart, 'kill_switch_active');
  assert.equal(restarted.statusKillSwitch, true);
  assert.equal(restarted.modelDisable, 'kill_switch_disable_requires_dashboard', 'a tool call cannot turn the kill switch off');
  assert.equal(restarted.activeAfterModelDisable, true);
  assert.equal(restarted.dashboardDisable, 'ran');
  assert.deepEqual(restarted.audit, [
    'allowed:allowed:dashboard',
    'failed:kill_switch_disable_requires_dashboard:none',
    'allowed:allowed:none',
  ], 'the enable, the refused tool disable and the dashboard disable are all audited (newest first)');
  const secondRestart = run('after-disable', restartRoot);
  assert.equal(secondRestart.activeAfterSecondRestart, false, 'a dashboard disable is saved too');
  assert.equal(secondRestart.sendAfterSecondRestart, 'allowed');
  console.log('Kill switch state survives restarts; only the dashboard turns it off.');

  // 2. A saved record that cannot be trusted keeps the switch on and says why; only a dashboard disable replaces it.
  for (const [name, contents] of [['corrupt', '{"enabled":'], ['wrong-shape', '{"enabled":"false"}'], ['array', '[]']]) {
    const root = path.join(tempRoot, name);
    await atomicWriteFile(killSwitchFile(root), contents);
    const agent = boot(root);
    assert.equal(agent.killSwitch.isActive(), true, `${name} record must keep the kill switch on`);
    assert.equal(agent.security.beforeAction('send_message', {}).status, 'kill_switch_active');
    const state = agent.security.status().killSwitchState;
    assert.equal(state.saved, 'unreadable');
    assert.match(state.problem, /kill-switch\.json .*stays on/);
    assert.equal(await act(agent, 'set_kill_switch', { enabled: false }), 'kill_switch_disable_requires_dashboard');
    assert.equal(await fs.readFile(killSwitchFile(root), 'utf8'), contents, 'a refused change must not touch the record');
    assert.equal(await act(agent, 'set_kill_switch', { enabled: false }, { dashboard: true }), 'ran');
    assert.equal(boot(root).killSwitch.isActive(), false, `${name}: the dashboard's choice is saved over the bad record`);
  }
  const unreadableRoot = path.join(tempRoot, 'unreadable');
  await fs.mkdir(killSwitchFile(unreadableRoot), { recursive: true });
  assert.equal(boot(unreadableRoot).killSwitch.isActive(), true, 'a record that cannot be read at all keeps the switch on');
  assert.equal(boot(path.join(tempRoot, 'fresh')).killSwitch.isActive(), false, 'no saved record and no environment flag means off');
  console.log('An unreadable or invalid kill switch record fails closed and names the problem.');

  // 3. JASPER_KILL_SWITCH at start forces the switch on, over a saved "off" and over the dashboard.
  const envRoot = path.join(tempRoot, 'env');
  await atomicWriteFile(killSwitchFile(envRoot), '{"version":1,"enabled":false}');
  const forced = boot(envRoot, { env: { JASPER_KILL_SWITCH: 'true' } });
  assert.equal(forced.killSwitch.isActive(), true);
  assert.equal(await act(forced, 'set_kill_switch', { enabled: false }, { dashboard: true }), 'kill_switch_forced_by_environment');
  assert.equal(forced.killSwitch.isActive(), true);
  assert.equal(forced.security.status().killSwitchState.source, 'environment');
  assert.equal(boot(envRoot, { env: { JASPER_KILL_SWITCH: 'false' } }).killSwitch.isActive(), false, 'the saved record applies when the environment does not force it');
  console.log('The environment flag forces the kill switch on and the dashboard cannot override it.');

  // Deletion recovery mode builds only the security gate; it must honour the saved switch too.
  const recoveryRoot = path.join(tempRoot, 'recovery');
  await atomicWriteFile(killSwitchFile(recoveryRoot), '{"version":1,"enabled":true}');
  const recovery = createLocalAgentSecurity({ env: {}, killSwitch: createKillSwitchStore({ filePath: killSwitchFile(recoveryRoot), env: {} }) });
  assert.equal(recovery.publicSummary().killSwitch, true);
  for (const action of ['local_data_inventory', 'cancel_local_data_deletion', 'security_status']) assert.equal(recovery.beforeAction(action, {}).allowed, true, `${action} stays available in recovery`);
  assert.equal(recovery.beforeAction('add_todo', {}).status, 'kill_switch_active');
  console.log('Deletion recovery mode honours the saved kill switch.');

  // 4. Saving fails: an enable still takes effect now and says it is not saved; a disable keeps the switch on.
  const failingRoot = path.join(tempRoot, 'write-failure');
  const failingWrite = async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  const failing = boot(failingRoot, { writeFile: failingWrite });
  const unsaved = await failing.store.setKillSwitch({ enabled: true });
  assert.deepEqual([unsaved.ok, unsaved.killSwitch, unsaved.persisted, unsaved.status], [true, true, false, 'kill_switch_not_saved']);
  assert.match(unsaved.message, /could not be saved \(ENOSPC\)/);
  assert.equal(failing.security.beforeAction('send_message', {}).status, 'kill_switch_active');
  assert.equal(failing.security.status().killSwitchState.persisted, false);
  const keptOn = await failing.store.setKillSwitch({ enabled: false });
  assert.deepEqual([keptOn.ok, keptOn.killSwitch, keptOn.status], [false, true, 'kill_switch_save_failed']);
  const savedRoot = path.join(tempRoot, 'save-off-failure');
  assert.equal((await boot(savedRoot).store.setKillSwitch({ enabled: true })).persisted, true);
  assert.equal((await boot(savedRoot, { writeFile: failingWrite }).store.setKillSwitch({ enabled: false })).status, 'kill_switch_save_failed');
  assert.equal(boot(savedRoot).killSwitch.isActive(), true, 'a failed disable leaves the saved switch on');
  console.log('A failed save never turns the kill switch off and reports an unsaved enable.');

  // 5. Turning the kill switch on is never rate limited, never blocked by a saved policy and never blocked by unreadable permissions.
  const floodRoot = path.join(tempRoot, 'flood');
  const flood = boot(floodRoot);
  const outcomes = [];
  for (let i = 0; i < 25; i += 1) {
    outcomes.push(await act(flood, 'set_kill_switch', { enabled: true }));
    outcomes.push(await act(flood, 'set_kill_switch', { enabled: false }, { dashboard: true }));
  }
  assert.deepEqual([...new Set(outcomes)], ['ran'], `25 enable/disable cycles must all run: ${outcomes.join(',')}`);
  for (let i = 0; i < 25; i += 1) assert.equal(await act(flood, 'set_kill_switch', { enabled: true }), 'ran');
  assert.equal(flood.security.status().rateLimits.some(limit => limit.action === 'set_kill_switch'), false, 'the kill switch has no quota to exhaust');
  await act(flood, 'set_kill_switch', { enabled: false }, { dashboard: true });
  assert.equal((await flood.store.setActionPermission({ action: 'set_kill_switch', policy: 'disabled' })).ok, true);
  assert.equal(await act(flood, 'set_kill_switch', { enabled: true }), 'ran', 'a saved policy cannot take away the emergency stop');
  await act(flood, 'set_kill_switch', { enabled: false }, { dashboard: true });
  await fs.writeFile(path.join(floodRoot, 'autonomy', 'competitive-expansion', 'action-permissions.json'), '{broken-permissions');
  assert.equal(await act(flood, 'add_todo', {}), 'action_permissions_unreadable', 'positive control: ordinary actions are blocked by unreadable permissions');
  assert.equal(await act(flood, 'set_kill_switch', { enabled: true }), 'ran', 'unreadable permissions cannot block turning the switch on');
  assert.equal(flood.killSwitch.isActive(), true);
  console.log('Turning the kill switch on is never rate limited or blocked by permissions.');

  // A launch key identifies the dashboard transport, not a human approval.
  const allowedOrigins = new Set(['http://127.0.0.1:3001', 'https://jasper.example.test']);
  const request = headers => ({ headers });
  const capability = 'synthetic-dashboard-key-000000000000000000';
  setDashboardCapability(capability);
  assert.equal(isDashboardRequest(request({ origin: 'http://127.0.0.1:3001', [DASHBOARD_AUTHORITY_HEADER]: capability }), allowedOrigins), true);
  for (const headers of [
    { origin: 'http://127.0.0.1:3001', [DASHBOARD_AUTHORITY_HEADER]: 'dashboard' },
    { [DASHBOARD_AUTHORITY_HEADER]: 'dashboard' },
    { origin: 'http://127.0.0.1:4444', [DASHBOARD_AUTHORITY_HEADER]: 'dashboard' },
    { origin: 'https://jasper.example.test', [DASHBOARD_AUTHORITY_HEADER]: 'dashboard' },
    { origin: 'http://127.0.0.1:3001' },
    { origin: 'http://127.0.0.1:3001', [DASHBOARD_AUTHORITY_HEADER]: 'true' },
  ]) assert.equal(isDashboardRequest(request(headers), allowedOrigins), false, `not a dashboard request: ${JSON.stringify(headers)}`);
  const spoofedArgs = { dashboard: true, authority: 'dashboard', confirmed: true, [DASHBOARD_AUTHORITY_HEADER]: 'dashboard' };
  for (const [action, args, status] of [
    ['set_action_permission', { action: 'send_message', policy: 'allowWhenUserInitiated', ...spoofedArgs }, 'permission_change_requires_dashboard'],
    ['set_action_permission', { actions: [{ action: 'send_message', policy: 'disabled' }] }, 'permission_change_requires_dashboard'],
    ['restore_connector', { connectorId: 'openai', ...spoofedArgs }, 'permission_change_requires_dashboard'],
    ['set_kill_switch', { enabled: false, ...spoofedArgs }, 'kill_switch_disable_requires_dashboard'],
    ['set_kill_switch', { active: false }, 'kill_switch_disable_requires_dashboard'],
    ['set_kill_switch', { value: false }, 'kill_switch_disable_requires_dashboard'],
  ]) {
    const decision = requireDashboardAuthority(action, args);
    assert.deepEqual([decision.allowed, decision.status, decision.httpStatus], [false, status, 403], `${action} ${JSON.stringify(args)}`);
    assert.equal(requireDashboardAuthority(action, args, { dashboard: true }).allowed, true);
  }
  for (const [action, args] of [['set_kill_switch', { enabled: true }], ['set_kill_switch', {}], ['revoke_connector', { connectorId: 'openai' }], ['send_message', {}]]) {
    assert.equal(requireDashboardAuthority(action, args).allowed, true, `${action} does not need the dashboard`);
  }
  console.log('Dashboard transport needs the origin and launch key; arguments cannot claim it.');
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
