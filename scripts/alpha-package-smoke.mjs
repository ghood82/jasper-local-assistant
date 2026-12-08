import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertReleaseDependencyInventory } from './release-dependency-inventory.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const args = new Set(process.argv.slice(2));
const argValues = new Map(process.argv.slice(2)
  .filter(arg => arg.startsWith('--') && arg.includes('='))
  .map(arg => {
    const [key, ...value] = arg.split('=');
    return [key, value.join('=')];
  }));

const arch = String(argValues.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64')).trim();
const zipPath = path.resolve(argValues.get('--zip') || path.join(projectRoot, 'release', 'alpha', `Jasper Alpha-darwin-${arch}.zip`));
const releaseManifestPath = path.resolve(argValues.get('--manifest') || zipPath.replace(/\.zip$/i, '.manifest.json'));
const releaseChecksumPath = path.resolve(argValues.get('--checksum') || zipPath.replace(/\.zip$/i, '.sha256'));
const keepTemp = args.has('--keep-temp');
const blockDefaultAgentPort = !args.has('--no-port-block');
const requireCleanSource = args.has('--require-clean-source');
const expectedReleaseBranch = String(argValues.get('--release-branch') || 'main').trim();
const timeoutMs = Math.max(15000, Number(argValues.get('--timeout-ms') || 90000));
const defaultAgentPort = 8787;
const appName = 'Jasper Alpha';

if (process.platform !== 'darwin') {
  throw new Error('The Jasper Alpha package smoke test only runs on macOS.');
}

const startedAt = Date.now();
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-alpha-package-smoke-'));
const extractDir = path.join(tempRoot, 'extract');
const userDataDir = path.join(tempRoot, 'user-data');
const logsDir = path.join(tempRoot, 'logs');
let portBlocker = null;
let appProcess = null;
let activeAgentPort = 0;
let activeUiUrl = '';
let spawnedAgentPid = 0;

try {
  await assertFile(zipPath, 'alpha zip');
  const { manifest, zipSha256 } = await assertReleaseManifest(zipPath, releaseManifestPath, releaseChecksumPath);
  await fs.mkdir(extractDir, { recursive: true });
  await fs.mkdir(userDataDir, { recursive: true });
  await fs.mkdir(logsDir, { recursive: true });

  const portBlockState = blockDefaultAgentPort
    ? await occupyPort(defaultAgentPort)
    : { occupied: false, ownsBlocker: false, reason: 'disabled' };

  await run('ditto', ['-x', '-k', zipPath, extractDir]);

  const appPath = await findExtractedApp(extractDir);
  const notesPath = await findInstallNotes(extractDir);
  const setupGuidePath = await findReleaseFile(extractDir, `${appName} Setup Guide.txt`);
  const cleanInstallChecklistPath = await findReleaseFile(extractDir, `${appName} Clean Install Checklist.txt`);
  const dependencyInventoryPath = await findReleaseFile(extractDir, `${appName} Dependency Inventory.json`);
  const dependencyNoticesPath = await findReleaseFile(extractDir, `${appName} Dependency Notices.txt`);
  await assertReleasePayload(extractDir, notesPath, setupGuidePath, cleanInstallChecklistPath, dependencyInventoryPath, dependencyNoticesPath);

  appProcess = launchApp(appPath);

  const appLogPath = path.join(logsDir, 'app.log');
  await waitFor(async () => {
    const logText = await readFileSafe(appLogPath);
    const uiDetails = latestLogDetails(logText, 'Jasper Alpha static UI server listening.');
    const agentDetails = latestLogDetails(logText, 'Starting packaged Jasper local agent.');
    const agentSpawnDetails = latestLogDetails(logText, 'Packaged Jasper local agent process spawned.');
    activeUiUrl = String(uiDetails?.uiUrl || activeUiUrl || '');
    activeAgentPort = Number(agentDetails?.port || activeAgentPort || 0);
    spawnedAgentPid = Number(agentSpawnDetails?.pid || spawnedAgentPid || 0);
    return Boolean(activeUiUrl && activeAgentPort);
  }, timeoutMs, 'packaged app did not log its UI and local-agent ports');

  if (portBlockState.occupied && activeAgentPort === defaultAgentPort) {
    throw new Error(`Expected packaged app to avoid occupied local-agent port ${defaultAgentPort}.`);
  }

  const localAgentUrl = `http://127.0.0.1:${activeAgentPort}`;
  const health = await waitForJson(`${localAgentUrl}/health`, timeoutMs, 'local-agent health did not become ready');
  assert(health.ok === true, 'local-agent health did not return ok=true');
  assert(health.service === 'JASPER Local Agent', 'unexpected local-agent service name');
  assert(Array.isArray(health.capabilities) && health.capabilities.length > 0, 'local-agent capabilities were empty');

  const runtimeConfig = await waitForRuntimeConfig(activeUiUrl, timeoutMs);
  assert(runtimeConfig.packaged === true, 'runtime config did not report packaged=true');
  assert(runtimeConfig.localAgentUrl === localAgentUrl, 'runtime config local-agent URL did not match active packaged agent');
  assert(String(runtimeConfig.localAgentUrl).startsWith('http://127.0.0.1:'), 'runtime config local-agent URL was not loopback');
  assert(String(runtimeConfig.uiUrl).startsWith('http://127.0.0.1:'), 'runtime config UI URL was not loopback');
  await assertElectronProfileIsolation();

  const providerStatus = await postAction(localAgentUrl, 'provider_credentials_status');
  const configuredProviders = (providerStatus.providers || []).filter(provider => provider.configured);
  const accessRegistry = providerStatus.accessRegistry || {};
  const accessProviders = Array.isArray(accessRegistry.providers) ? accessRegistry.providers : [];
  assert(providerStatus.ok === true, 'provider status action failed');
  assert(configuredProviders.length === 0, `clean package unexpectedly found configured provider credentials: ${configuredProviders.map(provider => provider.id).join(', ')}`);
  assert(accessProviders.some(provider => provider.id === 'openai' && provider.routes?.some(route => route.type === 'api-key' && route.supported)), 'provider access registry did not expose OpenAI API-key setup');
  assert(accessProviders.some(provider => provider.id === 'openai' && provider.routes?.some(route => route.type === 'account' && route.status === 'not-supported-yet')), 'provider access registry did not mark unsupported OpenAI account auth');
  assert(accessProviders.some(provider => provider.id === 'codex-cli' && provider.routes?.some(route => route.type === 'local-session')), 'provider access registry did not expose Codex local-session route');
  assert(/does not scrape/i.test(String(accessRegistry.policyNote || '')), 'provider access registry did not include no-scraping policy note');

  const emailStatus = await postAction(localAgentUrl, 'email_status');
  const connectedGmail = (emailStatus.accounts || []).filter(account => account.connected);
  assert(emailStatus.ok === true, 'email status action failed');
  assert(emailStatus.ready !== true, 'clean package unexpectedly started with Gmail ready');
  assert(connectedGmail.length === 0, 'clean package unexpectedly included a connected Gmail account');
  assert(String(emailStatus.setup?.tokenFile || '').startsWith(path.join(userDataDir, 'storage')), 'Gmail token path is not isolated under packaged user data');

  const morningStatus = await postAction(localAgentUrl, 'get_morning_briefing');
  assert(morningStatus.ok === true || morningStatus.status === 'needs-ai-provider', 'morning briefing status did not return a setup-safe state');

  const orchestrationStatus = await postAction(localAgentUrl, 'orchestration_status');
  assert(orchestrationStatus.ok === true, 'orchestration status action failed');
  assert(orchestrationStatus.adapters?.langGraph?.installed, 'packaged app should include LangGraph workflow adapter dependencies');
  assert(orchestrationStatus.adapters?.openaiAgents?.installed, 'packaged app should include OpenAI Agents adapter dependencies');
  assert(orchestrationStatus.adapters?.mastra?.installed === false, 'packaged alpha should not bundle unused Mastra dependencies');

  await assertNoRuntimeSecrets(userDataDir);

  console.log(JSON.stringify({
    ok: true,
    zipPath,
    releaseManifestPath,
    releaseChecksumPath,
    zipSha256,
    releaseSource: manifest.source,
    appPath,
    uiUrl: activeUiUrl,
    localAgentUrl,
    defaultAgentPort,
    defaultAgentPortOccupied: portBlockState.occupied,
    ownsPortBlocker: portBlockState.ownsBlocker,
    capabilityCount: health.capabilities.length,
    configuredProviderCount: configuredProviders.length,
    providerAccessCount: accessProviders.length,
    mastraBundled: orchestrationStatus.adapters?.mastra?.installed === true,
    gmailSetupState: emailStatus.setupState,
    gmailTokenFile: emailStatus.setup?.tokenFile || '',
    morningStatus: morningStatus.status || (morningStatus.ok ? 'ok' : 'unknown'),
    tempRoot,
    elapsedMs: Date.now() - startedAt,
  }, null, 2));
} finally {
  await cleanupAppProcess();
  if (portBlocker) await closeServer(portBlocker);
  if (!keepTemp) {
    await fs.rm(tempRoot, { recursive: true, force: true });
  } else {
    console.log(`Kept smoke temp directory: ${tempRoot}`);
  }
}

function launchApp(appPath) {
  const executablePath = path.join(appPath, 'Contents', 'MacOS', appName);
  const env = {
    ...process.env,
    API_KEY: '',
    ELEVENLABS_API_KEY: '',
    ELEVENLABS_SPAM_CALLER_VOICE_ID: '',
    ELEVENLABS_VOICE_ID: '',
    GEMINI_API_KEY: '',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    JASPER_ALPHA_LOGS_DIR: logsDir,
    JASPER_ALPHA_USER_DATA_DIR: userDataDir,
    JASPER_GMAIL_ACCOUNTS_JSON: '',
    JASPER_GMAIL_ACCOUNTS_PATH: '',
    JASPER_GMAIL_CLIENT_ID: '',
    JASPER_GMAIL_CLIENT_SECRET: '',
    JASPER_GMAIL_OAUTH_CLIENT_JSON: '',
    JASPER_GMAIL_REDIRECT_URI: '',
    // A clean package must not pick up the host Mac's own Mail app.
    JASPER_MAC_MAIL: '0',
    JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
    MAPBOX_TOKEN: '',
    OPENAI_API_KEY: '',
    WAVE_API_TOKEN: '',
    WAVE_MCP_ACCESS_TOKEN: '',
  };
  return spawn(executablePath, [], {
    cwd: path.dirname(executablePath),
    env,
    stdio: ['ignore', 'ignore', 'ignore'],
  });
}

async function cleanupAppProcess() {
  if (childStillRunning(appProcess)) {
    appProcess.kill('SIGTERM');
    await waitForProcessExit(appProcess, 5000).catch(() => undefined);
  }
  if (childStillRunning(appProcess)) {
    appProcess.kill('SIGKILL');
    await waitForProcessExit(appProcess, 5000).catch(() => undefined);
  }
  if (spawnedAgentPid) {
    try {
      process.kill(spawnedAgentPid, 'SIGTERM');
    } catch {
      // The app may already have stopped its local-agent child.
    }
  }
  if (activeAgentPort) {
    await waitFor(async () => !(await canFetchJson(`http://127.0.0.1:${activeAgentPort}/health`)), 5000, 'packaged local agent was still reachable after cleanup')
      .catch(error => console.warn(error.message));
  }
}

async function assertElectronProfileIsolation() {
  const psOutput = await runCapture('ps', ['-axo', 'command']);
  const realTempRoot = await fs.realpath(tempRoot);
  const realUserDataDir = await fs.realpath(userDataDir);
  const relevant = psOutput
    .split(/\r?\n/)
    .filter(line => line.includes(tempRoot) || line.includes(realTempRoot));
  assert(relevant.length > 0, 'could not find smoke-owned Electron processes for user-data isolation check');
  const badProfileArgs = [];
  for (const line of relevant) {
    const match = line.match(/--user-data-dir=("[^"]+"|'[^']+'|\S+)/);
    if (!match) continue;
    const rawProfilePath = match[1].replace(/^['"]|['"]$/g, '');
    const realProfilePath = await fs.realpath(rawProfilePath).catch(() => path.resolve(rawProfilePath));
    if (realProfilePath !== realUserDataDir) badProfileArgs.push(rawProfilePath);
  }
  assert(!badProfileArgs.length, `packaged Electron helper used a non-isolated user-data-dir: ${badProfileArgs.join(', ')}`);
}

function childStillRunning(child) {
  return Boolean(child && child.exitCode === null && child.signalCode === null);
}

async function assertReleasePayload(root, notesPath, setupGuidePath, cleanInstallChecklistPath, dependencyInventoryPath, dependencyNoticesPath) {
  const files = await listFiles(root);
  const bad = files
    .map(filePath => path.relative(root, filePath).split(path.sep).join('/'))
    .filter(relativePath => [
      /^.*\/?\.env(?:\.|$)/,
      /gmail-accounts\.json$/,
      /oauth-states\.json$/,
      /provider-credentials\.json$/,
      /morning-briefings\.json$/,
    ].some(pattern => pattern.test(relativePath)));
  assert(!bad.length, `release payload contained disallowed local config/data files: ${bad.slice(0, 12).join(', ')}`);

  const notes = await fs.readFile(notesPath, 'utf8');
  assert(/local server on 127\.0\.0\.1/i.test(notes), 'install notes did not explain local loopback runtime');
  assert(/cloud/i.test(notes), 'install notes did not mention optional cloud provider behavior');
  assert(/Setup Guide\.txt/i.test(notes), 'install notes did not point users to the bundled setup guide');
  assert(/PKG is an unverified installer candidate, not an approved distribution artifact/i.test(notes), 'install notes must keep PKG candidate-only');
  assert(/Open the downloaded DMG/i.test(notes), 'install notes must use the DMG distribution path');
  assert(/first visible app window is Setting up Jasper/i.test(notes), 'install notes did not describe the startup setup window');
  assert(/without Terminal, Node, npm, Xcode, command line tools, or source repo files/i.test(notes), 'install notes did not preserve no-developer-tools startup setup');

  const setupGuide = await fs.readFile(setupGuidePath, 'utf8');
  assert(/without using Terminal/i.test(setupGuide), 'setup guide did not cover no-Terminal setup');
  assert(/Does Jasper Run Locally Or In The Cloud/i.test(setupGuide), 'setup guide did not explain local versus cloud behavior');
  assert(/AI access/i.test(setupGuide), 'setup guide did not cover mandatory AI access setup');
  assert(/first visible window is \*\*Setting up\s+Jasper\*\*/i.test(setupGuide), 'setup guide did not describe the first-launch setup window');
  assert(/Google Cloud/i.test(setupGuide), 'setup guide did not explain that normal users should not create Google Cloud credentials');
  assert(/Uninstall And Local Data Reset/i.test(setupGuide), 'setup guide did not cover uninstall and local data reset');
  assert(/Support Diagnostics/i.test(setupGuide), 'setup guide did not cover support diagnostics');
  assert(/not yet ready for a broad "download and fully set up yourself" launch/i.test(setupGuide), 'setup guide did not preserve current alpha limitation');

  const checklist = await fs.readFile(cleanInstallChecklistPath, 'utf8');
  assert(/without Terminal/i.test(checklist), 'clean install checklist did not cover no-Terminal install');
  assert(/macOS blocks/i.test(checklist), 'clean install checklist did not cover expected macOS block approval');
  assert(/Setting up Jasper window appeared/i.test(checklist), 'clean install checklist did not require startup setup window evidence');
  assert(/Setting up Jasper completed without Terminal, Node, npm, Xcode, command line tools, or source repo files/i.test(checklist), 'clean install checklist did not require no-developer-tools startup setup proof');
  assert(/Model Access/i.test(checklist), 'clean install checklist did not cover Model Access setup');
  assert(/Clean Install Evidence/i.test(checklist), 'clean install checklist did not cover Clean Install Evidence setup');
  assert(/Admin Controls/i.test(checklist), 'clean install checklist did not cover Admin Controls');
  assert(/Uninstall & Data/i.test(checklist), 'clean install checklist did not cover offboarding controls');
  assert(/Google Cloud credentials/i.test(checklist), 'clean install checklist did not cover no user Google Cloud setup');
  assert(/Jasper Google app/i.test(checklist), 'clean install checklist did not cover Jasper-owned Google app setup');
  assert(/PASS \/ FAIL/i.test(checklist), 'clean install checklist did not include pass/fail reporting');
  assert(/Return rules:/i.test(checklist), 'clean install checklist did not include tester return rules');
  assert(/email or team/i.test(checklist), 'clean install checklist did not require contact metadata');
  assert(/Blocking issue: None or N\/A/i.test(checklist), 'clean install checklist did not require explicit no-blocker status for PASS');
  assert(/Do not include API keys, OAuth tokens/i.test(checklist), 'clean install checklist did not warn against returning secrets');

  const dependencyInventory = JSON.parse(await fs.readFile(dependencyInventoryPath, 'utf8'));
  assertReleaseDependencyInventory(dependencyInventory);
  assert(dependencyInventory.summary.totalPackages > 100, 'dependency inventory did not include package graph');
  assert(dependencyInventory.packages.some(pkg => pkg.name === 'react' && pkg.directType === 'runtime'), 'dependency inventory did not include React runtime dependency');
  assert(dependencyInventory.packages.some(pkg => pkg.name === 'electron' && pkg.directType === 'development'), 'dependency inventory did not include Electron packaging dependency');

  const dependencyNotices = await fs.readFile(dependencyNoticesPath, 'utf8');
  assert(/Jasper Alpha Dependency Notices/i.test(dependencyNotices), 'dependency notices title was missing');
  assert(/Package inventory:/i.test(dependencyNotices), 'dependency notices did not include package inventory');
  assert(/react@/i.test(dependencyNotices), 'dependency notices did not include React');
}

async function assertReleaseManifest(currentZipPath, manifestPath, checksumPath) {
  await assertFile(manifestPath, 'release manifest');
  await assertFile(checksumPath, 'release checksum');
  const [zipSha256, zipStats, manifestText, checksumText] = await Promise.all([
    fileSha256(currentZipPath),
    fs.stat(currentZipPath),
    fs.readFile(manifestPath, 'utf8'),
    fs.readFile(checksumPath, 'utf8'),
  ]);
  const manifest = JSON.parse(manifestText);
  assert(manifest.schema === 'jasper.alphaReleaseManifest.v1', 'release manifest schema mismatch');
  assert(manifest.product === 'Jasper Alpha', 'release manifest product mismatch');
  assert(manifest.channel === 'controlled-alpha', 'release manifest channel mismatch');
  assert(manifest.package?.platform === 'darwin', 'release manifest platform mismatch');
  assert(manifest.package?.arch === arch, 'release manifest arch mismatch');
  assert(manifest.package?.paidBetaRequiresSigningAndNotarization === true, 'release manifest must preserve paid-beta signing requirement');
  assert(manifest.zip?.fileName === path.basename(currentZipPath), 'release manifest zip fileName mismatch');
  assert(manifest.zip?.sizeBytes === zipStats.size, 'release manifest zip size mismatch');
  assert(manifest.zip?.sha256 === zipSha256, 'release manifest zip sha256 mismatch');
  assert(/^[a-f0-9]{64}$/.test(String(manifest.zip?.sha256 || '')), 'release manifest sha256 was not a hex digest');
  assert(Array.isArray(manifest.includedEvidence) && manifest.includedEvidence.includes(`${appName} Setup Guide.txt`), 'release manifest did not include setup guide evidence');
  assert(Array.isArray(manifest.includedEvidence) && manifest.includedEvidence.includes(`${appName} Clean Install Checklist.txt`), 'release manifest did not include clean install checklist evidence');
  assert(Array.isArray(manifest.commercialBlockers) && manifest.commercialBlockers.some(item => /signing and notarization/i.test(item)), 'release manifest did not preserve signing/notarization blocker');
  assert(String(checksumText).includes(zipSha256), 'release checksum did not include computed sha256');
  assert(String(checksumText).includes(path.basename(currentZipPath)), 'release checksum did not include zip filename');
  assert(/^[a-f0-9]{40}$/.test(String(manifest.source?.gitCommit || '')), 'release manifest source git commit was missing or invalid');
  if (requireCleanSource) {
    assert(manifest.source?.dirty === false, 'release manifest source must be clean for release sharing');
    assert(manifest.source?.gitBranch === expectedReleaseBranch, `release manifest branch must be ${expectedReleaseBranch}`);
  }
  return { manifest, zipSha256 };
}

async function assertNoRuntimeSecrets(root) {
  const files = await listFiles(root).catch(() => []);
  const bad = files
    .map(filePath => path.relative(root, filePath).split(path.sep).join('/'))
    .filter(relativePath => [
      /^.*\/?\.env(?:\.|$)/,
      /gmail-accounts\.json$/,
      /provider-credentials\.json$/,
    ].some(pattern => pattern.test(relativePath)));
  assert(!bad.length, `clean runtime wrote unexpected credential files before setup: ${bad.slice(0, 12).join(', ')}`);
}

async function fileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function occupyPort(port) {
  return new Promise(resolve => {
    const server = net.createServer(socket => socket.destroy());
    server.once('error', error => {
      if (error.code === 'EADDRINUSE') {
        resolve({ occupied: true, ownsBlocker: false, reason: 'already-in-use' });
        return;
      }
      resolve({ occupied: false, ownsBlocker: false, reason: error.code || error.message });
    });
    server.once('listening', () => {
      portBlocker = server;
      resolve({ occupied: true, ownsBlocker: true, reason: 'smoke-blocker' });
    });
    server.listen(port, '127.0.0.1');
  });
}

async function findExtractedApp(root) {
  const dirs = await listDirs(root);
  const found = dirs.find(dir => path.basename(dir) === `${appName}.app`);
  assert(found, `could not find ${appName}.app after extracting ${zipPath}`);
  await assertFile(path.join(found, 'Contents', 'MacOS', appName), 'packaged app executable');
  return found;
}

async function findInstallNotes(root) {
  return findReleaseFile(root, `${appName} Install Notes.txt`);
}

async function findReleaseFile(root, name) {
  const files = await listFiles(root);
  const found = files.find(filePath => path.basename(filePath) === name);
  assert(found, `could not find ${name} after extracting ${zipPath}`);
  return found;
}

function latestLogDetails(logText, message) {
  const lines = String(logText || '').split(/\r?\n/).filter(line => line.includes(message));
  const latest = lines[lines.length - 1] || '';
  const jsonText = latest.slice(latest.indexOf('{'));
  if (!jsonText.startsWith('{')) return null;
  try {
    return JSON.parse(jsonText);
  } catch {
    return null;
  }
}

async function waitForRuntimeConfig(uiUrl, timeout) {
  return waitForValue(async () => {
    const text = await fetchText(new URL('/jasper-runtime-config.js', uiUrl).toString()).catch(() => '');
    const match = text.match(/window\.__JASPER_RUNTIME_CONFIG__\s*=\s*(\{[\s\S]*?\});?\s*$/);
    if (!match) return null;
    return JSON.parse(match[1]);
  }, timeout, 'runtime config did not become available');
}

async function waitForJson(url, timeout, message) {
  return waitForValue(() => fetchJson(url).catch(() => null), timeout, message);
}

async function postAction(localAgentUrl, action, args = {}) {
  const response = await fetch(`${localAgentUrl}/action`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, args, requestId: `alpha_package_smoke_${action}` }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok && !payload?.status) {
    throw new Error(`${action} failed with HTTP ${response.status}: ${payload?.message || response.statusText}`);
  }
  return payload;
}

async function canFetchJson(url) {
  const payload = await fetchJson(url).catch(() => null);
  return Boolean(payload);
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

async function fetchText(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.text();
}

async function waitForValue(fn, timeout, message) {
  let lastError = null;
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`${message}${lastError ? `: ${lastError.message}` : ''}`);
}

async function waitFor(fn, timeout, message) {
  await waitForValue(async () => (await fn()) ? true : null, timeout, message);
}

function waitForProcessExit(child, timeout) {
  return new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      reject(new Error('process did not exit before timeout'));
    }, timeout);
    const onExit = () => {
      clearTimeout(timer);
      resolve();
    };
    child.once('exit', onExit);
  });
}

async function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: options.cwd || projectRoot,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${commandArgs.join(' ')} exited with code ${code}`));
    });
  });
}

async function runCapture(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: options.cwd || projectRoot,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} ${commandArgs.join(' ')} exited with code ${code}: ${stderr.trim()}`));
    });
  });
}

async function listFiles(root) {
  const files = [];
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(fullPath);
      else if (entry.isFile()) files.push(fullPath);
    }
  }
  await walk(root);
  return files;
}

async function listDirs(root) {
  const dirs = [];
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        dirs.push(fullPath);
        await walk(fullPath);
      }
    }
  }
  await walk(root);
  return dirs;
}

async function readFileSafe(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return '';
  }
}

async function assertFile(filePath, label) {
  try {
    const stat = await fs.stat(filePath);
    assert(stat.isFile(), `${label} is not a file: ${filePath}`);
  } catch (error) {
    throw new Error(`Missing ${label}: ${filePath}${error?.message ? ` (${error.message})` : ''}`);
  }
}

function closeServer(server) {
  return new Promise(resolve => server.close(resolve));
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
