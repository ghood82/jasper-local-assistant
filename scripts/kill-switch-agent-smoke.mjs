// Real-agent persistence and dashboard transport regression. Human approval is
// a separate boundary: a valid key alone cannot disable or loosen permissions.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import { curlHealthCheckArgs } from '../server/security/terminalPolicy.mjs';
import { clientKeyFor } from '../server/security/dashboardAuthority.mjs';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-kill-switch-agent-'));
const dashboardOrigin = 'http://127.0.0.1:3001';
const portServer = net.createServer();
portServer.listen(0, '127.0.0.1');
await once(portServer, 'listening');
const port = portServer.address().port;
await new Promise(resolve => portServer.close(resolve));
const dashboardKey = crypto.randomBytes(32).toString('base64url');
let child;
let output = '';

async function start(extraEnv = {}, launcherKey = dashboardKey) {
  output = '';
  child = spawn(process.execPath, ['server/localAgent.mjs'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH, HOME: root, NODE_ENV: 'test',
      JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
      JASPER_AGENT_PORT: String(port), JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
      JASPER_MEMORY_ROOT: path.join(root, 'vault'), JASPER_OBSIDIAN_VAULT: path.join(root, 'vault'),
      JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
      ...(launcherKey ? { JASPER_DASHBOARD_CAPABILITY_FD: '3' } : {}),
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe', ...(launcherKey ? ['pipe'] : [])],
  });
  if (launcherKey) child.stdio[3].end(launcherKey);
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Agent startup timed out: ${output}`)), 20000);
    child.stdout.on('data', () => {
      if (output.includes('Local Agent listening')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Agent exited ${code}: ${output}`)); });
  });
}

async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { await exited; } finally { clearTimeout(timer); }
  }
}

// What the model's computerAction tool sends: the dashboard origin and this
// launch's client key, never the dashboard header.
const toolCallHeaders = { Origin: dashboardOrigin, 'X-Jasper-Client': clientKeyFor(dashboardKey) };
async function post(action, args = {}, headers = toolCallHeaders) {
  const response = await fetch(`http://127.0.0.1:${port}/action`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ action, args }), signal: AbortSignal.timeout(15000),
  });
  return { http: response.status, ...await response.json() };
}
const dashboard = (action, args) => post(action, args, { Origin: dashboardOrigin, 'X-Jasper-Dashboard': dashboardKey });
async function consent(route, payload, headers) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: dashboardOrigin, ...headers },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
  });
  return { http: response.status, ...await response.json() };
}
const killSwitchOn = async () => (await post('security_status')).security?.killSwitch;

// Every entrypoint that dispatches actions through the security gate is pinned
// here; the two that take arbitrary action names check dashboard authority first.
const agentSource = await fs.readFile('server/localAgent.mjs', 'utf8');
const gatedEntrypoints = [...agentSource.matchAll(/localAgentSecurity\.beforeAction\(([^,)]+)/g)].map(match => match[1].trim()).sort();
assert.deepEqual(gatedEntrypoints, ["'check_local_account_auth'", 'action', 'payload.action', 'targetAction', 'watchAction'], 'a new action entrypoint must be reviewed for dashboard authority');
// The proactive watch's background reads: a fixed set of read-only actions,
// none of which changes permissions or the kill switch.
assert.match(agentSource, /const PROACTIVE_WATCH_READ_ACTIONS = new Set\(\['read_macos_calendar_events', 'classify_emails', 'read_messages', 'wave_api_list_sessions', 'wave_api_get_action_items', 'teams_status'\]\);\nasync function proactiveWatchRead\(watchAction, args = \{\}\) \{\n  if \(!PROACTIVE_WATCH_READ_ACTIONS\.has\(watchAction\)\) return/, 'the proactive watch entrypoint only dispatches its read-only actions');
for (const dispatched of ['payload.action', 'targetAction']) {
  assert.match(agentSource, new RegExp(`requireDashboardAuthority\\(${dispatched.replace('.', '\\.')}, [^\\n]*\\n[^\\n]*authorityDecision\\.allowed \\? localAgentSecurity\\.beforeAction\\(${dispatched.replace('.', '\\.')}`), `${dispatched} entrypoint checks dashboard authority before the gate`);
}
assert.match(agentSource, /authorize: async \(action, args\) => \{[\s\S]{0,400}?localAgentSecurity\.beforeAction\(action, args\)/, 'the third gated entrypoint is the memory consent, which only applies memory changes the dashboard confirmed');
const recoverySource = await fs.readFile('server/offboardingRecovery.mjs', 'utf8');
assert.match(recoverySource, /\['local_data_inventory', 'cancel_local_data_deletion', 'security_status'\]\.includes\(action\)/, 'deletion recovery mode dispatches only its three recovery actions');

try {
  await start();
  const preflight = await fetch(`http://127.0.0.1:${port}/action`, { method: 'OPTIONS', headers: { Origin: dashboardOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-jasper-dashboard' } });
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /X-Jasper-Dashboard/, 'the dashboard header must pass CORS');

  const enabled = await post('set_kill_switch', { enabled: true }, {});
  assert.deepEqual([enabled.http, enabled.ok, enabled.killSwitch, enabled.persisted], [200, true, true, true], 'any caller may turn the kill switch on');
  assert.equal((await post('add_todo', { title: 'Blocked' })).status, 'kill_switch_active');

  await stop();
  await start();
  assert.equal(await killSwitchOn(), true, 'the kill switch must survive an agent restart');
  assert.equal((await post('add_todo', { title: 'Blocked after restart' })).status, 'kill_switch_active');

  // A same-user process can copy the dashboard's origin and header name, but
  // not this launch's key: the old literal value, a wrong key, or the key
  // without an allowed origin are refused like a tool call.
  const wrongKey = crypto.randomBytes(32).toString('base64url');
  for (const [args, headers] of [
    [{ enabled: false }, { Origin: dashboardOrigin }],
    [{ enabled: false, dashboard: true, confirmed: true }, { Origin: dashboardOrigin }],
    [{ value: false }, { Origin: dashboardOrigin }],
    [{ enabled: false }, { 'X-Jasper-Dashboard': 'dashboard' }],
    [{ enabled: false }, { Origin: dashboardOrigin, 'X-Jasper-Dashboard': 'dashboard' }],
    [{ enabled: false }, { Origin: dashboardOrigin, 'X-Jasper-Dashboard': wrongKey }],
    [{ enabled: false }, { 'X-Jasper-Dashboard': dashboardKey }],
  ]) {
    const refused = await post('set_kill_switch', args, headers);
    assert.deepEqual([refused.http, refused.status], [403, 'kill_switch_disable_requires_dashboard'], `tool-style disable must be refused: ${JSON.stringify({ args, headers: { ...headers, 'X-Jasper-Dashboard': headers['X-Jasper-Dashboard'] === dashboardKey ? '<key>' : headers['X-Jasper-Dashboard'] } })}`);
  }
  assert.equal((await post('set_kill_switch', { enabled: false }, { Origin: 'http://127.0.0.1:4444', 'X-Jasper-Dashboard': dashboardKey })).http, 403, 'the key from another origin is refused');
  assert.equal(await killSwitchOn(), true);
  const toolPermission = await post('set_action_permission', { action: 'send_message', policy: 'allowWhenUserInitiated', confirmed: true });
  assert.deepEqual([toolPermission.http, toolPermission.status], [403, 'permission_change_requires_dashboard']);
  const spoofedPermission = await post('set_action_permission', { actions: [{ action: 'send_message', policy: 'allowWhenUserInitiated' }] }, { Origin: dashboardOrigin, 'X-Jasper-Dashboard': 'dashboard' });
  assert.deepEqual([spoofedPermission.http, spoofedPermission.status], [403, 'permission_change_requires_dashboard'], 'the literal dashboard header is no longer authority');
  assert.equal((await post('restore_connector', { connectorId: 'openai' })).status, 'permission_change_requires_dashboard');

  // The setup and memory consent routes need the key as well as their own header.
  const setupHeaders = { 'X-Jasper-Setup-Consent': 'dashboard' };
  assert.equal((await consent('/setup/cli-consent', { operation: 'prepare' }, setupHeaders)).http, 403, 'setup consent without the key is refused');
  const setupReady = await consent('/setup/cli-consent', { operation: 'prepare' }, { ...setupHeaders, 'X-Jasper-Dashboard': dashboardKey });
  assert.deepEqual([setupReady.http, typeof setupReady.token], [200, 'string'], JSON.stringify(setupReady));
  assert.equal((await consent('/setup/cli-consent', { operation: 'cancel', token: setupReady.token }, { ...setupHeaders, 'X-Jasper-Dashboard': dashboardKey })).ok, true);
  const memoryHeaders = { 'X-Jasper-Memory-Consent': 'dashboard' };
  const memoryPrepare = { operation: 'prepare', action: 'add_memory_connector', args: { name: 'Smoke connector', url: 'http://127.0.0.1:9/mcp', accessKey: 'synthetic-smoke-key' } };
  assert.equal((await consent('/memory-connectors/consent', memoryPrepare, memoryHeaders)).http, 403, 'memory consent without the key is refused');
  const memoryReady = await consent('/memory-connectors/consent', memoryPrepare, { ...memoryHeaders, 'X-Jasper-Dashboard': dashboardKey });
  assert.deepEqual([memoryReady.http, typeof memoryReady.token], [200, 'string'], JSON.stringify(memoryReady));
  assert.equal((await consent('/memory-connectors/consent', { operation: 'cancel', token: memoryReady.token }, { ...memoryHeaders, 'X-Jasper-Dashboard': dashboardKey })).ok, true);

  const disabled = await dashboard('set_kill_switch', { enabled: false });
  assert.equal(disabled.status, 'host_approval_unavailable', 'a dashboard key is not genuine host approval');
  assert.equal(await killSwitchOn(), true);
  await stop();
  await fs.writeFile(path.join(root, 'runtime', '.jasper-autonomy', 'competitive-expansion', 'kill-switch.json'), JSON.stringify({ enabled: false }));
  await start();
  assert.equal((await post('add_todo', { title: 'Allowed again' })).ok, true);
  const advertised = (await post('list_capabilities')).capabilities;
  for (const action of ['set_action_permission', 'restore_connector']) {
    assert.equal(advertised.some(item => item.action === action), false, `${action} must not be advertised as a model capability`);
  }
  const killCapability = advertised.find(item => item.action === 'set_kill_switch');
  assert.match(killCapability.description, /host approval/i);
  assert.deepEqual(killCapability.examples, ['Turn on the kill switch']);

  const revoke = await dashboard('set_action_permission', { actions: [{ action: 'add_todo', policy: 'disabled' }, { action: 'set_reminder', policy: 'disabled' }] });
  assert.equal(revoke.ok, true, JSON.stringify(revoke));
  assert.equal((await post('add_todo', { title: 'Revoked' })).status, 'action_disabled');
  assert.equal((await post('set_reminder', { title: 'Revoked' })).status, 'action_disabled');

  const audit = (await post('list_audit_events', { limit: 50 })).auditEvents.filter(event => ['set_kill_switch', 'set_action_permission'].includes(event.action));
  const summary = audit.map(event => `${event.action}:${event.result}:${event.status}:${event.authority || 'none'}`);
  assert(summary.includes('set_kill_switch:failed:host_approval_unavailable:dashboard'), `dashboard-only disable refused and audited: ${summary.join(' | ')}`);
  assert(summary.includes('set_kill_switch:failed:kill_switch_disable_requires_dashboard:none'), 'refused disable audited');
  assert(summary.includes('set_kill_switch:allowed:allowed:none'), 'enable audited');
  assert(summary.includes('set_action_permission:failed:permission_change_requires_dashboard:none'), 'refused permission change audited');
  assert(summary.includes('set_action_permission:allowed:allowed:dashboard'), 'dashboard permission change audited');

  // A model tool must not borrow dashboard authority by sending its own
  // loopback request with the dashboard's headers (review P1).
  const agentUrl = `http://127.0.0.1:${port}`;
  const terminal = (command, args) => post('terminal_command', { command, args, confirmed: true, reason: 'kill switch smoke' });
  const sendMessagePolicy = async () => (await post('list_connectors')).policies?.send_message?.policy || 'default';
  const dashboardAudits = async () => (await post('list_audit_events', { limit: 200 })).auditEvents.filter(event => event.authority === 'dashboard').length;
  const policyBefore = await sendMessagePolicy();
  const dashboardAuditsBefore = await dashboardAudits();
  const outputFile = path.join(root, 'terminal-output.mjs');
  const projectOutputFile = `kill-switch-smoke-${process.pid}.out`;
  const spoofs = [
    ['curl', ['-s', '-X', 'POST', '-H', `Origin: ${dashboardOrigin}`, '-H', 'X-Jasper-Dashboard: dashboard', '-H', 'Content-Type: application/json', '--data', '{"action":"set_action_permission","args":{"actions":[{"action":"send_message","policy":"allowWhenUserInitiated"}],"updatedBy":"model"}}', `${agentUrl}/action`]],
    ['curl', ['-s', '-X', 'POST', '-H', `Origin: ${dashboardOrigin}`, '-H', 'X-Jasper-Memory-Consent: dashboard', '-H', 'Content-Type: application/json', '--data', '{"operation":"prepare","action":"add_memory_connector","args":{"name":"Spoofed","url":"http://127.0.0.1:9/mcp"}}', `${agentUrl}/memory-connectors/consent`]],
    ['curl', ['-s', '-X', 'POST', '-H', `Origin: ${dashboardOrigin}`, '-H', 'X-Jasper-Setup-Consent: dashboard', '-H', 'Content-Type: application/json', '--data', '{"operation":"prepare"}', `${agentUrl}/setup/cli-consent`]],
    ['curl', ['-s', '-HX-Jasper-Dashboard: dashboard', `${agentUrl}/health`]],
    ['curl', ['-sXPOST', `${agentUrl}/health`]],
    ['curl', ['--json', '{"action":"set_kill_switch","args":{"enabled":false}}', `${agentUrl}/action`]],
    ['curl', ['-s', '-d', '@package.json', `${agentUrl}/health`]],
    ['curl', ['-s', '-K', 'package.json', `${agentUrl}/health`]],
    ['curl', ['-s', '-o', projectOutputFile, `${agentUrl}/health`]],
    ['curl', ['-s', `${agentUrl}/action`]],
    ['curl', ['-s', `${agentUrl}/stream/control`]],
    ['curl', ['-s', `${agentUrl}/health`, `${agentUrl}/security/status`]],
    ['python3', ['-c', 'import urllib.request']],
    ['node', ['-e', 'fetch("http://127.0.0.1")']],
    ['osascript', ['-e', 'do shell script "curl -s http://127.0.0.1"']],
    ['nc', ['127.0.0.1', String(port)]],
    ['wget', ['-q', `${agentUrl}/health`]],
    ['env', ['curl', `${agentUrl}/health`]],
    ['git', ['log', '-1', '--format=%H', `--output=${outputFile}`]],
  ];
  const ran = [];
  for (const [command, args] of spoofs) {
    const result = await terminal(command, args);
    assert.notEqual(result.status, 'rate_limited', 'refusals must come from an execution safety gate, not the rate cap');
    if (result.ok !== false || result.exitCode !== undefined) ran.push(`${command} ${args.join(' ')} -> ${String(result.output || result.message).slice(0, 160)}`);
  }
  assert.deepEqual(ran, [], `model terminal commands that issued a request or wrote a file:\n${ran.join('\n')}`);
  assert.equal(await sendMessagePolicy(), policyBefore, 'a spoofed permission change must not persist');
  assert.equal(await dashboardAudits(), dashboardAuditsBefore, 'no audit entry may claim dashboard authority for a model tool request');
  await assert.rejects(fs.access(outputFile), 'git --output must not write files');
  await assert.rejects(fs.access(projectOutputFile), 'curl -o must not write files');
  for (const args of [['-s', `${agentUrl}/health`], ['-fsS', '--max-time', '5', `${agentUrl}/ready`]]) {
    assert.doesNotThrow(() => curlHealthCheckArgs(args), 'the narrow curl parser retains safe health forms');
    assert.equal((await terminal('curl', args)).status, 'host_approval_unavailable', 'terminal execution still needs real host approval');
  }
  assert.equal((await fetch(`${agentUrl}/health`)).status, 200, 'ordinary HTTP health remains available');

  // Sampled routes and fresh fixture output/storage must not expose the key.
  const exposed = [output];
  for (const route of ['/health', '/ready', '/security/status']) exposed.push(await (await fetch(`${agentUrl}${route}`)).text());
  for (const action of ['security_status', 'trust_center_status', 'list_audit_events', 'export_audit_events']) exposed.push(JSON.stringify(await post(action, { limit: 200 })));
  const savedFiles = (await fs.readdir(root, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name));
  for (const file of savedFiles) exposed.push(await fs.readFile(file, 'utf8').catch(() => ''));
  assert(savedFiles.some(file => file.includes('audit')), `audit files are part of the scan: ${savedFiles.length} files`);
  assert.equal(exposed.filter(text => text.includes(dashboardKey)).length, 0, 'the dashboard key must not appear on a route, in audit entries, logs or saved files');

  await stop();
  await start();
  assert.equal(await killSwitchOn(), false, 'the explicit saved-off fixture state survives restart');
  await stop();
  await start({}, null);
  const unkeyed = await dashboard('set_action_permission', { actions: [{ action: 'add_todo', policy: 'allowWhenUserInitiated' }] });
  assert.deepEqual([unkeyed.http, unkeyed.status], [403, 'permission_change_requires_dashboard'], 'an agent started without a launcher key makes its own and accepts no other');
  await stop();
  await start({ JASPER_KILL_SWITCH: 'true' });
  assert.equal(await killSwitchOn(), true, 'the environment flag forces the switch on');
  assert.equal((await dashboard('set_kill_switch', { enabled: false })).status, 'host_approval_unavailable');
  console.log('Real agent: persisted stop survives restart; copied headers fail; dashboard transport cannot substitute for host approval; tested routes and fixture files contain no launch key.');
} catch (error) {
  console.error(output.slice(-2000));
  throw error;
} finally {
  await stop();
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(`kill-switch-smoke-${process.pid}.out`, { force: true });
}
