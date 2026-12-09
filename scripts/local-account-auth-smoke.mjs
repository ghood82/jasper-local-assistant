import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createLocalAccountAuthMonitor, localAccountProbeEnv, parseLocalAccountStatus, resolveLocalAccountCommand } from '../server/localAccountAuth.mjs';
import { createLocalAgentSecurity } from '../server/security/actionSecurity.mjs';
import { isDashboardRequest, setDashboardCapability } from '../server/security/dashboardAuthority.mjs';
const source = { HOME: '/fixture-home', PATH: '/fixture-bin', CODEX_HOME: '/fixture-codex', CLAUDE_CONFIG_DIR: '/fixture-claude', GEMINI_CLI_HOME: '/fixture-gemini', OPENAI_API_KEY: 'secret', GEMINI_API_KEY: 'secret', GOOGLE_CLIENT_SECRET: 'secret', NODE_OPTIONS: '--import malicious', SSH_AUTH_SOCK: '/private-socket' };
assert.deepEqual(Object.keys(localAccountProbeEnv('codex', source)).sort(), ['CODEX_HOME', 'HOME', 'PATH']);
assert.deepEqual(Object.keys(localAccountProbeEnv('claude', source)).sort(), ['CLAUDE_CONFIG_DIR', 'HOME', 'PATH']);
assert.deepEqual(Object.keys(localAccountProbeEnv('gemini', source)).sort(), ['GEMINI_CLI_HOME', 'HOME', 'PATH']);
let calls = 0;
let now = 1000000;
let outputs = {
  codex: { stderr: 'Logged in using ChatGPT' },
  claude: { stdout: '{"loggedIn":true,"authMethod":"claude.ai","email":"not-returned@example.test"}' },
  gemini: { stdout: '0.72.1' },
};
let geminiFiles = { '/fixture-gemini/.gemini/settings.json': JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }) };
const monitor = createLocalAccountAuthMonitor({ source, now: () => now,
  resolveCommand: async command => `/fixture-bin/${command}`,
  fsImpl: {
    stat: async file => {
      assert.equal(file, '/fixture-gemini/.gemini/oauth_creds.json');
      return { isFile: () => true };
    },
    readFile: async file => {
      assert(!file.endsWith('oauth_creds.json'), 'Jasper never reads OAuth tokens');
      if (Object.prototype.hasOwnProperty.call(geminiFiles, file)) return geminiFiles[file];
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
  },
  runCommand: async (executable, args, options) => {
    calls++;
    const command = path.basename(executable);
    if (command === 'codex' && args[0] === '--version') return { stdout: 'codex-cli 0.174.0' };
    assert.deepEqual(args, command === 'codex' ? ['login', 'status'] : command === 'claude' ? ['--restricted', 'auth', 'status'] : ['--version']);
    assert.equal(options.timeout, 4500);
    assert.deepEqual(options.env, localAccountProbeEnv(command, source));
    if (outputs[command] instanceof Error) throw outputs[command];
    return outputs[command] || {};
  },
});
const initial = await monitor.status();
assert.equal(calls, 0);
assert.equal(initial['codex-cli'].installed, true);
assert.equal(initial['gemini-cli'].installed, true);
assert.equal(initial['codex-cli'].statusChecked, false);
await assert.rejects(monitor.probe({ confirmed: false }), /explicit confirmation/);
assert.equal(calls, 0);
const checked = await monitor.probe({ confirmed: true });
assert.equal(calls, 4);
assert.equal(checked['codex-cli'].signedIn, true);
assert.equal(checked['claude-code'].signedIn, true);
assert.equal(checked['gemini-cli'].signedIn, true);
assert.doesNotMatch(JSON.stringify(checked), /example\.test|ChatGPT|secret|fixture-bin|synthetic-refresh/);
assert.equal((await monitor.status())['codex-cli'].cached, true);
assert.equal(calls, 4);
now += 300001;
assert.equal((await monitor.status())['codex-cli'].statusChecked, false);
assert.equal(calls, 4);
for (const output of ['API key required', 'Error: login failed', 'authenticated?', '']) assert.equal(parseLocalAccountStatus('codex', output), null);
for (const output of ['not JSON', '{}', '{"loggedIn":"true"}']) assert.equal(parseLocalAccountStatus('claude', output), null);
assert.equal(parseLocalAccountStatus('codex', 'Not logged in'), false);
assert.equal(parseLocalAccountStatus('codex', 'Logged in using an API key'), false);
assert.equal(parseLocalAccountStatus('claude', '{"loggedIn":true,"authMethod":"api_key"}'), false);
assert.equal(parseLocalAccountStatus('claude', '{"loggedIn":false}'), false);
outputs = { codex: new Error('timeout'), claude: { stdout: 'unrecognized output' }, gemini: { stdout: '0.72.1' } };
geminiFiles = {};
const unavailable = await monitor.probe({ confirmed: true });
assert.equal(unavailable['codex-cli'].statusChecked, false);
assert.equal(unavailable['claude-code'].statusChecked, false);
assert.equal(unavailable['claude-code'].statusUnavailable, true);
assert.equal(unavailable['gemini-cli'].signedIn, false);
const missing = createLocalAccountAuthMonitor({ resolveCommand: async () => '', runCommand: async () => assert.fail('Absent CLI must not execute') });
assert.equal((await missing.probe({ confirmed: true }))['codex-cli'].installed, false);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-cli-detection-'));
try {
  await fs.writeFile(path.join(root, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o700 });
  assert.equal(await resolveLocalAccountCommand('codex', { PATH: root }), path.join(root, 'codex'));
  assert.equal(await resolveLocalAccountCommand('claude', { PATH: root }), '');
} finally { await fs.rm(root, { recursive: true, force: true }); }
const security = createLocalAgentSecurity({ env: { JASPER_KILL_SWITCH: '1' } });
assert.equal(security.beforeAction('provider_credentials_status').allowed, true);
assert.equal(security.beforeAction('check_local_account_auth', { confirmed: true }).allowed, false);
console.log('Local account auth checks passed: no implicit spawn, restricted env, explicit confirmation, cache expiry, unknown output and kill switch.');

const { createSetupCliConsent, isSetupConsentRequest } = await import('../server/setupCliConsent.mjs');
let consentCalls = 0, allowed = true, consentTime = 0;
const consent = createSetupCliConsent({ authorize: async () => ({ allowed }), probe: async () => { consentCalls++; }, now: () => consentTime, ttlMs: 1000 });
const origin = 'http://127.0.0.1:3000';
assert.equal(isSetupConsentRequest({ headers: {} }, new Set([origin])), false);
assert.equal(isSetupConsentRequest({ headers: { origin, 'x-jasper-setup-consent': 'dashboard' } }, new Set([origin])), true);
assert.equal(isSetupConsentRequest({ headers: { origin: 'https://evil.example', 'x-jasper-setup-consent': 'dashboard' } }, new Set([origin])), false);
const prepare = () => consent({ operation: 'prepare' }, origin);
let proposal = await prepare();
assert.equal(consentCalls, 0);
assert.equal((await consent({ operation: 'commit', token: proposal.token }, 'http://localhost:3000')).ok, false);
assert.equal((await consent({ operation: 'cancel', token: proposal.token }, origin)).ok, true);
assert.equal((await consent({ operation: 'commit', token: proposal.token }, origin)).ok, false);
proposal = await prepare(); consentTime = 1001;
assert.equal((await consent({ operation: 'commit', token: proposal.token }, origin)).ok, false);
proposal = await prepare(); allowed = false;
assert.equal((await consent({ operation: 'commit', token: proposal.token }, origin)).ok, false);
proposal = await prepare(); allowed = true;
assert.equal((await consent({ operation: 'commit', token: proposal.token, confirmed: false, command: 'arbitrary' }, origin)).ok, true);
assert.equal(consentCalls, 1);
assert.equal((await consent({ operation: 'commit', token: proposal.token }, origin)).ok, false);
console.log('Dashboard CLI consent origin/header, cancellation, expiry, permission recheck and replay checks passed.');

// Exercise the actual HTTP route body with a synthetic monitor and a private
// loopback listener. It never starts the app or executes a CLI.
const http = await import('node:http');
const { readSetupConsentBody } = await import('../server/setupCliConsent.mjs');
const { createHostApprovalWork, waitForHostRead } = await import('../server/security/hostApprovalWork.mjs');
const hostApprovalWork = createHostApprovalWork();
const agentSource = await fs.readFile(new URL('../server/localAgent.mjs', import.meta.url), 'utf8');
const hostConsentStart = agentSource.indexOf('async function runHostConsent(');
assert(hostConsentStart >= 0);
const hostConsentSource = agentSource.slice(hostConsentStart, agentSource.indexOf('\n}\n', hostConsentStart) + 3);
const routeStart = agentSource.indexOf("  if (req.method === 'POST' && req.url === '/setup/cli-consent') {");
const routeEnd = agentSource.indexOf("  if (req.method === 'GET'", routeStart);
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
let httpProbeCalls = 0;
const httpConsent = createSetupCliConsent({ authorize: async () => ({ allowed: true }), probe: async () => { httpProbeCalls++; } });
const httpRoute = new AsyncFunction('req', 'res', 'isSetupConsentRequest', 'allowedOrigins', 'setupCliConsent', 'readSetupConsentBody', 'sendJson', 'isDashboardRequest', 'hostApprovalWork', 'waitForHostRead', `const origin = req.headers.origin; const offboardingPaused = false; let activeAgentActions = 0; ${hostConsentSource}\n${agentSource.slice(routeStart, routeEnd)}`);
const listener = http.createServer((req, res) => {
  const send = (response, status, payload) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(payload)); };
  httpRoute(req, res, isSetupConsentRequest, new Set([origin]), httpConsent, readSetupConsentBody, send, isDashboardRequest, hostApprovalWork, waitForHostRead).catch(error => { res.destroy(error); });
});
await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
try {
  const post = (payload, headers = {}) => fetch(`http://127.0.0.1:${listener.address().port}/setup/cli-consent`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload) });
  assert.equal((await post({ operation: 'prepare', confirmed: true })).status, 403);
  assert.equal((await post({ operation: 'prepare' }, { origin })).status, 403);
  const headers = { origin, 'X-Jasper-Setup-Consent': 'dashboard' };
  assert.equal((await post({ operation: 'prepare' }, headers)).status, 403, 'Setup consent header alone is not dashboard authority');
  const dashboardKey = 'synthetic-cli-consent-key-000000000000000000';
  setDashboardCapability(dashboardKey);
  headers['X-Jasper-Dashboard'] = dashboardKey;
  const ready = await (await post({ operation: 'prepare' }, headers)).json();
  assert.equal(ready.ok, true, JSON.stringify(ready));
  assert.equal(httpProbeCalls, 0);
  assert.equal((await post({ operation: 'commit', token: ready.token }, headers)).status, 200);
  assert.equal(httpProbeCalls, 1);
  assert.equal((await post({ operation: 'commit', token: ready.token }, headers)).status, 400);
  const actionStart = agentSource.indexOf("    case 'check_local_account_auth':");
  const actionEnd = agentSource.indexOf("    case ", actionStart + 6);
  const denied = new Function(agentSource.slice(actionStart, actionEnd).replace("    case 'check_local_account_auth':", ''))();
  assert.equal(denied.status, 'dashboard_confirmation_required');
  assert.equal(denied.ok, false);
  console.log('Actual setup HTTP route denies missing origin/header and replay; model action cannot approve a probe.');
} finally { listener.closeAllConnections(); await new Promise(resolve => listener.close(resolve)); }
