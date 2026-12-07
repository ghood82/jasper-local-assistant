import assert from 'node:assert/strict';
import vm from 'node:vm';
import ts from 'typescript';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-support-diagnostics-smoke-'));
const runtimeRoot = path.join(tempRoot, 'runtime');
const storageRoot = path.join(tempRoot, 'storage');
const offboardingRoot = path.join(tempRoot, 'offboarding');
const port = await openPort();
const origin = 'http://127.0.0.1:3001';
const localAgentUrl = `http://127.0.0.1:${port}`;

const sentinels = {
  openaiKey: 'OPENAI_DIAGNOSTICS_SMOKE_SECRET',
  geminiKey: 'GEMINI_DIAGNOSTICS_SMOKE_SECRET',
  googleSecret: 'GOOGLE_CLIENT_DIAGNOSTICS_SMOKE_SECRET',
  gmailAccessToken: 'ya29.diagnostics-smoke-access-token',
  gmailRefreshToken: '1//diagnostics-smoke-refresh-token',
  privateEmail: 'private.user@example.com',
  privateEmailBody: 'PRIVATE_DIAGNOSTICS_EMAIL_BODY_SHOULD_NOT_LEAK',
};

let child = null;
let actionSequence = 0;

try {
  await verifyExplicitSetupOptIn();
  await fs.mkdir(path.join(storageRoot, 'memory'), { recursive: true });
  await fs.writeFile(
    path.join(storageRoot, 'memory', 'private-note.md'),
    `# Private fixture\n\n${sentinels.privateEmailBody}\n`,
    'utf8',
  );

  child = spawn(process.execPath, ['server/localAgent.mjs'], {
    cwd: projectRoot,
    env: childEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const output = await waitForListening(child, port, 15000);
  const response = await postAction('collect_support_bundle');
  assert.equal(response.ok, true, `collect_support_bundle failed: ${response.message || JSON.stringify(response)}`);
  assert(response.path, 'support bundle response did not include a file path');
  assert(response.path.startsWith(runtimeRoot), 'support bundle was not written under the isolated runtime root');

  const bundleText = await fs.readFile(response.path, 'utf8');
  const bundle = JSON.parse(bundleText);

  assert.equal(bundle.schemaVersion, 1, 'support bundle schema version changed');
  assert.equal(bundle.product, 'Jasper Alpha', 'support bundle product label changed');
  assert.equal(bundle.redaction?.secretsIncluded, false, 'support bundle must declare secretsIncluded=false');
  assert.equal(bundle.redaction?.messageBodiesIncluded, false, 'support bundle must declare messageBodiesIncluded=false');
  assert.equal(bundle.redaction?.screenCaptureIncluded, false, 'support bundle must declare screenCaptureIncluded=false');
  assert.equal(bundle.redaction?.gmailAddressesIncluded, false, 'support bundle must declare gmailAddressesIncluded=false');
  assert.equal(bundle.gmail?.connectedAccounts, 1, 'support bundle should summarize Gmail account count without exposing account details');
  assert.equal(bundle.gmail?.setup?.clientIdConfigured, true, 'support bundle should preserve OAuth setup readiness as a boolean');
  assert.equal(bundle.setupDiagnostics?.message, 'Setup diagnostics skipped.', 'support bundle should record skipped setup diagnostics explicitly');

  for (const [label, sentinel] of Object.entries(sentinels)) {
    assert(!bundleText.includes(sentinel), `support bundle leaked ${label}`);
  }

  const explicit = await postAction('collect_support_bundle', { setupDiagnostics: false });
  assert.equal(JSON.parse(await fs.readFile(explicit.path, 'utf8')).setupDiagnostics.message, 'Setup diagnostics skipped.');

  // The bundle downloads through /artifacts/; a malformed escape is a missing artifact, not a server error.
  const download = await fetch(response.artifactUrl, { headers: { origin } });
  assert.equal(download.status, 200, 'support bundle artifact should download');
  assert.equal(await download.text(), bundleText);
  const malformed = await fetch(`${localAgentUrl}/artifacts/support-bundles/%E0%A4%A.json`, { headers: { origin } });
  assert.equal(malformed.status, 404, 'malformed artifact escapes should return 404');
  assert.equal((await malformed.json()).message, 'Artifact not found.');

  const prohibitedKeys = new Set([
    'accessToken',
    'access_token',
    'refreshToken',
    'refresh_token',
    'clientSecret',
    'client_secret',
    'emailAddress',
    'displayName',
    'body',
    'htmlBody',
    'textBody',
    'screenshot',
    'screenContents',
  ]);
  const presentProhibitedKeys = collectKeys(bundle).filter(key => prohibitedKeys.has(key));
  assert.deepEqual(presentProhibitedKeys, [], `support bundle included prohibited keys: ${presentProhibitedKeys.join(', ')}`);

  console.log(JSON.stringify({
    ok: true,
    localAgentUrl,
    bundlePath: response.path,
    publicPath: response.publicPath,
    connectedGmailAccounts: bundle.gmail.connectedAccounts,
    setupDiagnostics: bundle.setupDiagnostics.message,
    outputPreview: output.split(/\r?\n/).find(line => line.includes('listening')) || '',
  }, null, 2));
} finally {
  await stopChild(child);
  await fs.rm(tempRoot, { recursive: true, force: true });
}

function childEnv() {
  const gmailAccount = {
    accountId: 'fixture-account',
    emailAddress: sentinels.privateEmail,
    displayName: sentinels.privateEmail,
    accessToken: sentinels.gmailAccessToken,
    refreshToken: sentinels.gmailRefreshToken,
    scopes: [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/gmail.send',
    ],
  };

  return {
    PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: tempRoot,
    TMPDIR: os.tmpdir(),
    USER: process.env.USER || 'jasper',
    LOGNAME: process.env.LOGNAME || process.env.USER || 'jasper',
    NODE_ENV: 'test',
    JASPER_AGENT_PORT: String(port),
    JASPER_ALLOWED_ORIGINS: origin,
    JASPER_APP_ROOT: projectRoot,
    JASPER_RUNTIME_ROOT: runtimeRoot,
    JASPER_APP_CONFIG_DIR: path.join(tempRoot, 'app-config'),
    JASPER_HOME_INTERCOM_PORT: '0',
    JASPER_OBSIDIAN_VAULT: storageRoot,
    JASPER_OFFBOARDING_ARCHIVES_DIR: offboardingRoot,
    JASPER_SKIP_LOCAL_ENV: '1',
    JASPER_SKIP_GENERATED_APP_RESTORE: '1',
    JASPER_CODE_SENTINEL_AUTOSTART: '0',
    JASPER_AUTOSTART_UI: '0',
    JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
    JASPER_GMAIL_ACCOUNTS_JSON: JSON.stringify([gmailAccount]),
    OPENAI_API_KEY: sentinels.openaiKey,
    GEMINI_API_KEY: sentinels.geminiKey,
    API_KEY: sentinels.geminiKey,
    GOOGLE_CLIENT_ID: 'jasper-diagnostics-smoke.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: sentinels.googleSecret,
    ELEVENLABS_API_KEY: 'elevenlabs-diagnostics-smoke-secret',
    WAVE_API_TOKEN: 'wave-diagnostics-smoke-secret',
    WAVE_MCP_ACCESS_TOKEN: 'wave-mcp-diagnostics-smoke-secret',
  };
}

async function postAction(action, args = {}) {
  const response = await fetch(`${localAgentUrl}/action`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
    },
    body: JSON.stringify({
      action,
      args,
      requestId: `support_diagnostics_smoke_${action}_${++actionSequence}`,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  assert(response.ok, `${action} returned HTTP ${response.status}: ${payload.message || response.statusText}`);
  return payload;
}

function collectKeys(value, keys = []) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
    return keys;
  }
  if (!value || typeof value !== 'object') return keys;
  for (const [key, childValue] of Object.entries(value)) {
    keys.push(key);
    collectKeys(childValue, keys);
  }
  return keys;
}

function openPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function waitForListening(childProcess, expectedPort, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`local agent did not start on port ${expectedPort}. Output:\n${chunks.join('')}`));
    }, timeoutMs);

    const onData = chunk => {
      chunks.push(String(chunk));
      const output = chunks.join('');
      if (output.includes(`JASPER Local Agent listening on http://127.0.0.1:${expectedPort}`)) {
        cleanup();
        resolve(output);
      }
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`local agent exited before readiness (code=${code}, signal=${signal}). Output:\n${chunks.join('')}`));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      childProcess.stdout?.off('data', onData);
      childProcess.stderr?.off('data', onData);
      childProcess.off('exit', onExit);
    };

    childProcess.stdout?.on('data', onData);
    childProcess.stderr?.on('data', onData);
    childProcess.once('exit', onExit);
  });
}

async function stopChild(childProcess) {
  if (!childProcess || childProcess.exitCode !== null || childProcess.signalCode !== null) return;
  childProcess.kill('SIGTERM');
  await waitForExit(childProcess, 5000).catch(() => undefined);
  if (childProcess.exitCode !== null || childProcess.signalCode !== null) return;
  childProcess.kill('SIGKILL');
  await waitForExit(childProcess, 5000).catch(() => undefined);
}

function waitForExit(childProcess, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (childProcess.exitCode !== null || childProcess.signalCode !== null) {
      resolve();
      return;
    }
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('timed out waiting for local agent to stop'));
    }, timeoutMs);
    const onExit = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      clearTimeout(timeout);
      childProcess.off('exit', onExit);
    };
    childProcess.once('exit', onExit);
  });
}

// Exercise the actual opt-in collector and profile dispatch without probing
// Messages, Teams, Gmail, native permissions or provider accounts on this Mac.
async function verifyExplicitSetupOptIn() {
  const text = await fs.readFile(path.join(projectRoot, 'server/localAgent.mjs'), 'utf8');
  const source = ts.createSourceFile('localAgent.mjs', text, ts.ScriptTarget.Latest, true);
  const names = new Set(['collectSupportBundle', 'profileSetupDiagnostics', 'setupDiagnosticsForSupport', 'supportResult']);
  const functions = [];
  for (const statement of source.statements) if (ts.isFunctionDeclaration(statement) && names.has(statement.name?.text)) functions.push(statement.getText(source));
  assert.equal(functions.length, names.size);
  const probes = []; let id = 0;
  const diagnostic = connectorId => async () => {
    probes.push(connectorId);
    return { connectorId, connectorName: connectorId, status: 'ready', ok: true, message: 'Synthetic ready', checks: [], setupSteps: [] };
  };
  const identity = value => value;
  const collect = vm.runInNewContext(`${functions.join('\n')}; collectSupportBundle`, {
    runtimeStatus: async () => ({}), supervisorStatus: async () => ({}), emailStore: { status: async () => ({ ready: true }) },
    competitiveFeatures: { nativeContextStatus: async () => ({}), trustCenterStatus: async () => ({}) },
    messagesSetupDiagnostic: diagnostic('mac-messages'), teamsSetupDiagnostic: diagnostic('microsoft-teams'), gmailSetupDiagnostic: diagnostic('gmail'),
    fs, path, os: { release: () => 'synthetic' }, process: { env: {}, platform: 'synthetic', arch: 'synthetic', version: 'synthetic', pid: 0 },
    BUILD_IDENTITY: null, BUILD_IDENTITY_DIAGNOSTIC: null, readinessDiagnostics: { readDiagnostic: () => null },
    PACKAGE_VERSION: 'synthetic', PORT: 0, AUTONOMY_DEV_PORT: 0, RUNTIME_ROOT: runtimeRoot, STORAGE_ROOT: storageRoot,
    SUPPORT_BUNDLES_DIR: path.join(tempRoot, 'opt-in-bundles'), publicSupportPath: identity, supportMessage: identity,
    runtimeStatusForSupport: identity, supervisorStatusForSupport: identity, gmailStatusForSupport: identity,
    nativeContextForSupport: identity, trustCenterForSupport: identity,
    createId: () => String(++id), atomicWriteFile: (file, value) => fs.writeFile(file, value), artifactUrlForPath: () => '',
  }, { timeout: 1000 });
  for (const args of [{}, { setupDiagnostics: false }, { setupDiagnostics: 'true' }]) {
    const result = await collect(args); const bundle = JSON.parse(await fs.readFile(result.path, 'utf8'));
    assert.equal(bundle.setupDiagnostics.message, 'Setup diagnostics skipped.'); assert.deepEqual(probes, []);
  }
  const result = await collect({ setupDiagnostics: true }); const bundle = JSON.parse(await fs.readFile(result.path, 'utf8'));
  assert.equal(result.ok, true); assert.equal(bundle.setupDiagnostics.summary.total, 3);
  assert.deepEqual(bundle.setupDiagnostics.diagnostics.map(item => item.connectorId).sort(), ['gmail', 'mac-messages', 'microsoft-teams']);
  assert.deepEqual(probes.sort(), ['gmail', 'mac-messages', 'microsoft-teams']);
}
