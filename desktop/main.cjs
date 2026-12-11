const { ensureHelperWithRetry, stopOwnedStartupHelper } = require('./helperStartup.cjs');
const { createQuitHandler } = require('./quitLifecycle.cjs');
const { shutdownBudget, supervisedTimeoutEnv } = require('../server/shutdownBudget.cjs');
const { appendBoundedLog, rotateLogIfOversize } = require('../server/boundedLog.cjs');
const { launchBarehands } = require('./barehandsLauncher.cjs');
const { openBarehandsRender } = require('./barehandsRenderWindow.cjs');
const { installMainProcessFailures, isTransientNetworkError, transientNetworkDetails } = require('./mainProcessFailures.cjs');
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, screen, session, shell, desktopCapturer, systemPreferences, safeStorage } = require('electron');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { createOfflineHelp, quitWithMainWindow } = require('./offlineHelp.cjs');
const offlineHelp = createOfflineHelp({ BrowserWindow, session, dialog });
const releaseIdentity = require('./releaseIdentity.cjs');
const { DesktopUpdates, waitForOwnedHelper, createVersionedMacUpdater } = require('./updates.cjs');
const { UpdateError } = require('./updatePolicy.cjs');
const { ReleaseNotice } = require('./releaseNotice.cjs');
const { userToolPath } = require('./shellPath.cjs');
const readinessDiagnostics = require('./readinessDiagnostics.cjs');
const { evaluationEnabled, sameOrigin, trustedFrame, mediaAllowed, redactEvaluationToken } = require('./barehandsSecurity.cjs');
const barehandsEvaluation = evaluationEnabled(process.env, app.isPackaged);
const { createAgentStartupRecovery } = require('./agent-startup-recovery.cjs');
const { nativeAuthenticationEnabled, attachHostApprovalBridge, createNativeAuthenticator, macApprovalStatus, enrollLocalMacApproval } = require('./nativeHostApproval.cjs');
const { createLocalMacApprovalConsent } = require('./localMacApprovalConsent.cjs');

const APP_NAME = 'Jasper Alpha';
const HOST = '127.0.0.1';
const DEFAULT_UI_PORT = Number(process.env.JASPER_UI_PORT || 3001);
const DEFAULT_AGENT_PORT = Number(process.env.JASPER_AGENT_PORT || 8787);
let dashboardCapability = '';

app.setName(APP_NAME);
if (typeof process.title === 'string') {
  process.title = APP_NAME;
}

const macSpeech = require('./nativeMacSpeech.cjs').createMacSpeech({ directory: path.join(__dirname, 'native') });
const packagedMacVoice = process.platform === 'darwin' && app.isPackaged && !process.env.JASPER_UI_DEV_URL;
function assertSpeechDashboard(event) {
  assertTrustedRenderer(event);
  if (!packagedMacVoice) throw new Error('Native Mac Voice requires the packaged dashboard.');
}
ipcMain.handle('jasper-mac-voice-enable', event => {
  assertSpeechDashboard(event);
  macSpeech.enable();
  return true;
});
ipcMain.handle('jasper-mac-voice-start', (event, id) => {
  assertSpeechDashboard(event);
  const frame = event.senderFrame;
  macSpeech.start(id, data => { if (!frame.isDestroyed()) frame.send('jasper-mac-voice-event', data); });
});
ipcMain.handle('jasper-mac-voice-stop', (event, id) => {
  assertSpeechDashboard(event);
  macSpeech.stop(id);
});

function assertTrustedRenderer(event) {
  if (!trustedFrame(event, mainWindow, activeUiUrl)) throw new Error('Untrusted desktop frame');
}
ipcMain.handle('jasper-dashboard-authority', event => {
  assertTrustedRenderer(event);
  return dashboardCapability;
});
// Must match clientKeyFor in server/security/dashboardAuthority.mjs.
ipcMain.handle('jasper-client-key', event => {
  assertTrustedRenderer(event);
  return dashboardCapability ? crypto.createHmac('sha256', dashboardCapability).update('jasper-client-key-v1').digest('base64url') : '';
});
const { macPermissionStatus, openMacPermission, requestMacPermission, readOwnBundleId } = require('./macPermissions.cjs');
// Runs only the fixed macOS tools the permission flow names (plutil, tccutil).
function runSystemTool(file, args) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 10000, maxBuffer: 64 * 1024, env: { ...process.env, PATH: '/usr/bin:/bin' } }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim()));
      else resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
  });
}
let ownBundleId = null;
function bundleId() {
  if (!ownBundleId) ownBundleId = readOwnBundleId({ run: runSystemTool, execPath: process.execPath, packaged: app.isPackaged }).catch(() => '');
  return ownBundleId;
}
let permissionRequestOpen = false;
function hostReviewOptions(appRoot) {
  return { appRoot, packaged: app.isPackaged, log,
    localConsent: createLocalMacApprovalConsent(app.getPath('userData'), safeStorage) };
}
let localApprovalChanging = false;
ipcMain.handle('jasper-mac-permissions', async event => {
  assertTrustedRenderer(event);
  if (process.platform !== 'darwin') return null;
  return { ...macPermissionStatus(systemPreferences), ...await macApprovalStatus(hostReviewOptions(lastAppRoot)) };
});
ipcMain.handle('jasper-local-mac-approvals', async (event, enabled) => {
  assertTrustedRenderer(event);
  if (!nativeAuthenticationEnabled({ packaged: app.isPackaged }) || typeof enabled !== 'boolean') {
    throw new Error('Use the installed Jasper Mac app to change local approvals.');
  }
  if (localApprovalChanging) throw new Error('Finish the open Mac approval first.');
  localApprovalChanging = true;
  try {
    const options = hostReviewOptions(lastAppRoot);
    if (enabled) return await enrollLocalMacApproval(options);
    await options.localConsent.revoke();
    return true;
  } finally { localApprovalChanging = false; }
});
ipcMain.handle('jasper-open-mac-permission', (event, pane) => {
  assertTrustedRenderer(event);
  if (process.platform !== 'darwin') throw new Error('Mac permissions require macOS.');
  return openMacPermission(pane, systemPreferences, shell);
});
ipcMain.handle('jasper-request-mac-permission', async (event, kind) => {
  assertTrustedRenderer(event);
  if (process.platform !== 'darwin') throw new Error('Mac permissions require macOS.');
  if (permissionRequestOpen) throw new Error('Finish the open macOS request first.');
  permissionRequestOpen = true;
  try {
    return await requestMacPermission(kind, { systemPreferences, desktopCapturer, shell, run: runSystemTool, bundleId, log });
  } finally { permissionRequestOpen = false; }
});
// macOS applies a new Screen Recording grant only to a fresh process. The normal
// quit path stops the helper first, then the app exits and reopens.
ipcMain.handle('jasper-relaunch', event => {
  assertTrustedRenderer(event);
  app.relaunch();
  app.quit();
});
ipcMain.handle('jasper-choose-document', async event => {
  assertTrustedRenderer(event);
  const choice = await dialog.showOpenDialog(mainWindow, {
    title: 'Open a document', defaultPath: app.getPath('documents'), properties: ['openFile'],
    filters: [{ name: 'Documents', extensions: ['docx', 'doc', 'pdf', 'rtf', 'odt', 'md', 'txt', 'csv', 'tsv'] }],
  });
  if (choice.canceled) return '';
  const child = localAgent;
  if (!ownsLocalAgent || !child?.connected) throw new Error('The Jasper helper is unavailable. Open Mac permissions to recover it.');
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const finish = (error, value) => {
      clearTimeout(timer);
      child.off('message', receive);
      child.off('exit', disconnected);
      if (error) reject(error);
      else resolve(value);
    };
    const disconnected = () => finish(new Error('The helper stopped. Choose the document again.'));
    const receive = message => {
      if (message?.kind === 'chosen-document' && message.id === id) finish(message.error ? new Error(message.error) : null, message.path);
    };
    const timer = setTimeout(() => finish(new Error('The file picker could not reach the Jasper helper.')), 8000);
    child.once('exit', disconnected);
    child.on('message', receive);
    child.send({ kind: 'choose-document', id, path: choice.filePaths[0] }, error => { if (error) finish(error); });
  });
});
ipcMain.handle('jasper-recover-helper', async event => {
  assertTrustedRenderer(event);
  if (await isAgentHealthy(3000)) return 'The installed helper is healthy.';
  if (!app.isPackaged || !lastAppRoot || !activeUiUrl || app.isQuitting) return 'Open the installed Jasper app to recover its helper.';
  const healthy = await ensureLocalAgent(lastAppRoot, activeUiUrl, Number(new URL(activeUiUrl).port), lastLogsDir, 8000);
  return healthy ? 'Jasper’s helper recovered and passed its health check.' : 'The helper is still unavailable. Quit and reopen Jasper to run startup recovery.';
});
ipcMain.handle('jasper-quit', event => {
  assertTrustedRenderer(event);
  app.quit();
});
ipcMain.handle('jasper-write-clipboard', (event, text) => {
  assertTrustedRenderer(event);
  if (typeof text !== 'string' || text.length > 65536) throw new Error('Invalid clipboard text');
  clipboard.writeText(text);
  return true;
});
ipcMain.handle('jasper-barehands-config', async event => {
  assertTrustedRenderer(event);
  if (!barehandsEvaluation) throw new Error('Barehands evaluation is disabled');
  await ensureBarehandsHelper(lastAppRoot, lastLogsDir);
  return { ...barehandsRuntime };
});
ipcMain.handle('jasper-open-obs-render', async event => {
  assertTrustedRenderer(event);
  if (!barehandsEvaluation) throw new Error('Barehands evaluation is disabled');
  await ensureBarehandsHelper(lastAppRoot, lastLogsDir);
  barehandsRenderWindow = await openBarehandsRender({ BrowserWindow, runtime: barehandsRuntime, parent: mainWindow, existing: barehandsRenderWindow });
  return { ok: true };
});

function presentInDock() {
  if (process.platform !== 'darwin') return;
  if (typeof app.setActivationPolicy === 'function') {
    app.setActivationPolicy('regular');
  }
  app.dock?.show();
}

function installApplicationMenu() {
  const quitItem = {
    label: `Quit ${APP_NAME}`,
    accelerator: 'CommandOrControl+Q',
    click: () => {
      app.quit();
    },
  };
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [{
          label: APP_NAME,
          submenu: [
            { role: 'about', label: `About ${APP_NAME}` },
            { label: 'Check for Updates…', click: () => { void showUpdates(); } },
            { label: 'Private Test Builds…', click: () => { void shell.openExternal('https://github.com/ghood82/JASPER2-main/actions/workflows/mac-alpha.yml')
              .catch(error => log('Could not open the private builds page.', { message: error.message })); } },
            { type: 'separator' },
            { role: 'hide', label: `Hide ${APP_NAME}` },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            quitItem,
          ],
        }]
      : []),
    {
      label: 'File',
      submenu: isMac ? [{ role: 'close' }] : [quitItem],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo', label: 'Undo', accelerator: 'CommandOrControl+Z', registerAccelerator: false },
        { role: 'redo', label: 'Redo', accelerator: 'Shift+CommandOrControl+Z', registerAccelerator: false },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Toggle Dashboard',
          accelerator: 'CommandOrControl+\\',
          click: () => sendToggleDashboard(),
        },
      ],
    },
  ];
  template.push({ role: 'help', label: 'Help', submenu: [
    { label: 'Jasper Help', click: () => { void offlineHelp.open('start'); } },
    { label: 'Data Use and Privacy Guidance', click: () => { void offlineHelp.open('data-use'); } },
  ] });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

let lastDashboardToggleAt = 0;

function isDashboardToggleShortcut(input) {
  if (!input || input.type !== 'keyDown') return false;
  if (!(input.meta || input.control) || input.alt) return false;
  const key = String(input.key || '');
  const code = String(input.code || '');
  return code === 'Backslash' || key === '\\' || key === '|' || key.toLowerCase() === 'backslash';
}

function sendToggleDashboard() {
  const now = Date.now();
  if (now - lastDashboardToggleAt < 120) return;
  lastDashboardToggleAt = now;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('jasper-toggle-dashboard');
  log('shortcut: toggle dashboard (Cmd/Ctrl+\\)');
}

function attachInputShortcuts(contents) {
  if (!contents || contents.isDestroyed()) return;
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if ((input.meta || input.control) && String(input.key).toLowerCase() === 'q') {
      event.preventDefault();
      app.quit();
      return;
    }
    if (isDashboardToggleShortcut(input)) {
      event.preventDefault();
      sendToggleDashboard();
    }
  });
}

let mainWindow = null;
let setupWindow = null;
let setupWindowReady = false;
let setupWindowCanClose = false;
let staticServer = null;
let desktopUpdates = null;
let releaseNotice = null;

// Signed builds with an enabled feed use the in-app updater. Every other build
// (including unsigned GitHub betas) gets a notice with a Download button.
async function signedUpdatesEnabled(appRoot) {
  if (!appRoot) return false;
  try { return JSON.parse(await fsp.readFile(path.join(appRoot, 'desktop/update-config.json'), 'utf8')).enabled === true; }
  catch { return false; }
}

async function showUpdates() {
  try {
    if (await signedUpdatesEnabled(lastAppRoot)) await desktopUpdates?.show();
    else await releaseNotice?.checkNow();
  } catch (error) {
    log('Could not show the update dialog.', { message: error.message });
  }
}
let localAgent = null;
let expectedBuildIdentity = null;
let startupBuildIdentity = null;
let agentInstanceId = '';
let ownsLocalAgent = false;
let barehandsHelper = null;
let barehandsRenderWindow = null;
let barehandsRuntime = null;
let barehandsStarting = null;
let lastAppRoot = '';
let lastLogsDir = '';
const intentionalAgentStops = new WeakSet();
let agentLogFd = null;
let appLogPath = null;
let agentLogPath = null;
const readinessReporter = readinessDiagnostics.createReporter({ packaged: app.isPackaged, report(diagnostic, { first }) {
  if (first) log('Local helper readiness rejected.', diagnostic);
  try { if (lastLogsDir) readinessDiagnostics.writeDiagnostic(lastLogsDir, diagnostic); }
  catch { log('Could not save helper readiness diagnostic.'); }
  if (diagnostic?.reason === 'build_mismatch' || diagnostic?.reason === 'source_identity_unavailable') {
    setSetupStep('local_helper', 'running', diagnostic.recovery);
  }
} });
let agentRestartTimer = null;
let agentWatchdogInFlight = false;
let agentRestartFailures = 0;
let agentWatchdogResumeAt = 0;
let agentIdentityFailureReason = null;
let activeAgentPort = DEFAULT_AGENT_PORT;
let activeUiUrl = '';
let earlyUserDataOverride = '';
const AGENT_WATCHDOG_MAX_BURST = 3;
const AGENT_WATCHDOG_BACKOFF_MS = 30000;
// /ready is bounded identity metadata, independent of the capabilities catalog.
const AGENT_HEALTH_MAX_BYTES = 16 * 1024;
let stoppingWindow = null;
const agentRecovery = createAgentStartupRecovery({ onBlocked: reason => {
  log('Jasper local-agent automatic restart stopped; manual recovery required.');
  dialog.showErrorBox('Jasper helper recovery needed', `${reason}\n\nHelper log: ${agentLogPath || 'not yet available'}`);
} });

const STARTUP_SETUP_SCHEMA = 'jasper.startupSetup.v1';
const SETUP_STEPS = Object.freeze([
  { id: 'prerequisites', label: 'Prerequisites' },
  { id: 'app_bundle', label: 'App bundle' },
  { id: 'local_storage', label: 'Local storage' },
  { id: 'static_ui', label: 'Static UI' },
  { id: 'runtime_config', label: 'Runtime config' },
  { id: 'local_helper', label: 'Local helper' },
  { id: 'first_run_setup', label: 'Open Jasper dashboard' },
  { id: 'complete', label: 'Complete' },
]);
let setupState = createInitialSetupState();

function resolveAppRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'app');
  return path.resolve(__dirname, '..');
}

function resolveNodeRuntime() {
  if (!app.isPackaged) return process.execPath;
  return path.join(
    process.resourcesPath,
    '..',
    'Frameworks',
    `${APP_NAME} Helper.app`,
    'Contents',
    'MacOS',
    `${APP_NAME} Helper`,
  );
}

let lastTransientLogAt = 0;
let suppressedTransientLogs = 0;

function log(message, details = undefined) {
  const line = redactEvaluationToken(`[${new Date().toISOString()}] ${message}${details ? ` ${JSON.stringify(details)}` : ''}`, barehandsRuntime?.token);
  console.log(line);
  if (appLogPath) {
    try { appendBoundedLog(appLogPath, `${line}\n`); } catch {}
  }
}

function logTransientNetworkError(error) {
  const now = Date.now();
  if (now - lastTransientLogAt < 2000) {
    suppressedTransientLogs += 1;
    return;
  }
  const suppressed = suppressedTransientLogs;
  suppressedTransientLogs = 0;
  lastTransientLogAt = now;
  log('Ignored transient network exception in main process.', {
    ...transientNetworkDetails(error),
    suppressed,
  });
}

installMainProcessFailures({
  process, isTransient: isTransientNetworkError, logTransient: logTransientNetworkError,
  logFatal: (kind, code) => log('Fatal main-process failure; closing Jasper.', { kind, code }),
  showError: () => dialog.showMessageBox({ type: 'error', title: 'Jasper must close',
    message: 'An unexpected internal error occurred.',
    detail: 'Restart Jasper and review local diagnostics if it happens again.', buttons: ['OK'] }),
  shutdown: () => stopAll(), exit: code => app.exit(code),
  timeoutMs: shutdownBudget().supervisorMs + 10000, // Preserve approved integrated grace for escalation and exit receipts.
});

function resolveOptionalEnvPath(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('~/')) return path.join(userHomePath(), raw.slice(2));
  return path.resolve(raw);
}

function userHomePath() {
  try {
    return app.getPath('home');
  } catch {
    return os.homedir();
  }
}

// The professional eye renders with WebGL. If the machine's GPU is missing
// or blocklisted, fall back to Chromium's built-in software renderer
// (SwiftShader) so the real eye still draws instead of the canvas fallback.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

function configureEarlyAppStoragePaths() {
  earlyUserDataOverride = resolveOptionalEnvPath(process.env.JASPER_ALPHA_USER_DATA_DIR);
  if (!earlyUserDataOverride) return;
  fs.mkdirSync(earlyUserDataOverride, { recursive: true });
  app.setPath('userData', earlyUserDataOverride);
  app.commandLine.appendSwitch('user-data-dir', earlyUserDataOverride);
}

function configureAppStoragePaths() {
  const userDataDir = earlyUserDataOverride
    || resolveOptionalEnvPath(process.env.JASPER_ALPHA_USER_DATA_DIR)
    || path.join(app.getPath('appData'), APP_NAME);
  app.setPath('userData', userDataDir);
  const logsOverride = resolveOptionalEnvPath(process.env.JASPER_ALPHA_LOGS_DIR);
  if (logsOverride) {
    app.setAppLogsPath(logsOverride);
    return;
  }
  if (process.platform === 'darwin') {
    app.setAppLogsPath(path.join(app.getPath('home'), 'Library', 'Logs', APP_NAME));
  } else {
    app.setAppLogsPath(path.join(userDataDir, 'logs'));
  }
}

configureEarlyAppStoragePaths();

function createInitialSetupState() {
  return {
    currentStepId: SETUP_STEPS[0]?.id || '',
    startedAt: Date.now(),
    outputLines: [],
    steps: SETUP_STEPS.map(step => ({
      ...step,
      status: 'pending',
      message: '',
      startedAt: null,
      completedAt: null,
      durationMs: null,
    })),
  };
}

function startupSetupStatePath() {
  return path.join(app.getPath('userData'), 'setup', 'startup-setup.json');
}

async function hasCompletedStartupSetup() {
  if (process.env.JASPER_FORCE_SETUP_WINDOW === '1') return false;
  if (process.env.JASPER_SKIP_SETUP_WINDOW === '1') return true;

  try {
    const payload = JSON.parse(await fsp.readFile(startupSetupStatePath(), 'utf8'));
    return payload?.schema === STARTUP_SETUP_SCHEMA && payload?.completed === true;
  } catch {
    return false;
  }
}

async function markStartupSetupComplete() {
  const statePath = startupSetupStatePath();
  await fsp.mkdir(path.dirname(statePath), { recursive: true });
  await fsp.writeFile(statePath, `${JSON.stringify({
    schema: STARTUP_SETUP_SCHEMA,
    completed: true,
    completedAt: new Date().toISOString(),
    appName: APP_NAME,
    setupSteps: SETUP_STEPS.map(step => step.id),
  }, null, 2)}\n`, 'utf8');
}

function setupStepById(stepId) {
  return setupState.steps.find(step => step.id === stepId);
}

function setSetupStep(stepId, status, message = '', details = undefined) {
  const now = Date.now();
  const step = setupStepById(stepId);
  if (!step) return;

  setupState.currentStepId = stepId;
  if (status === 'running' && !step.startedAt) step.startedAt = now;
  if (status === 'complete' || status === 'failed') {
    if (!step.startedAt) step.startedAt = now;
    step.completedAt = now;
    step.durationMs = Math.max(0, now - step.startedAt);
  }
  step.status = status;
  step.message = message;

  const outputMessage = `${step.label}: ${message || status}`;
  setupState.outputLines.push(`[${new Date(now).toLocaleTimeString()}] ${outputMessage}`);
  if (setupState.outputLines.length > 200) setupState.outputLines = setupState.outputLines.slice(-200);
  log('Jasper startup setup step updated.', { step: stepId, status, message, details });
  flushSetupWindowState();
}

function markSetupFailed(error) {
  const identityCause = releaseIdentity.identityFailureCause(error);
  if (identityCause) log('Jasper build identity rejected.', { cause: identityCause });
  const runningStep = setupState.steps.find(step => step.status === 'running');
  const stepId = runningStep?.id || setupState.currentStepId || SETUP_STEPS[0]?.id;
  setSetupStep(stepId, 'failed', error?.message || 'Setup failed.');
}

function serializableSetupState() {
  const completedCount = setupState.steps.filter(step => step.status === 'complete').length;
  const failedCount = setupState.steps.filter(step => step.status === 'failed').length;
  return {
    ...setupState,
    completedCount,
    failedCount,
    totalCount: setupState.steps.length,
    now: Date.now(),
  };
}

async function createSetupWindowIfNeeded() {
  if (await hasCompletedStartupSetup()) return false;

  setupState = createInitialSetupState();
  setupWindowReady = false;
  setupWindowCanClose = false;
  setupWindow = new BrowserWindow({
    backgroundColor: '#f4f7fb',
    height: 800,
    minHeight: 620,
    minWidth: 760,
    show: false,
    title: 'Setting up Jasper',
    width: 980,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  setupWindow.on('close', () => {
    if (!setupWindowCanClose && !app.isQuitting) {
      app.quit();
    }
  });
  setupWindow.on('closed', () => {
    setupWindow = null;
    setupWindowReady = false;
  });
  setupWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (String(targetUrl || '').startsWith('jasper-startup-setup://cancel')) {
      event.preventDefault();
      app.quit();
    }
  });
  setupWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (String(url || '').startsWith('jasper-startup-setup://cancel')) {
      app.quit();
      return { action: 'deny' };
    }
    return { action: 'deny' };
  });
  setupWindow.once('ready-to-show', () => {
    setupWindow?.show();
  });

  await setupWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(setupWindowHtml())}`);
  setupWindowReady = true;
  flushSetupWindowState();
  return true;
}

function flushSetupWindowState() {
  if (!setupWindow || setupWindow.isDestroyed() || !setupWindowReady) return;
  setupWindow.webContents.executeJavaScript(
    `window.__JASPER_SETUP_UPDATE__(${JSON.stringify(serializableSetupState())});`,
  ).catch(error => {
    log('Unable to update Jasper setup window.', { message: error.message });
  });
}

function closeSetupWindow() {
  if (!setupWindow || setupWindow.isDestroyed()) return;
  setupWindowCanClose = true;
  setupWindow.close();
}

function setupWindowCloseDelayMs() {
  if (!setupWindow) return 0;
  const minVisibleMs = Math.max(0, Number(process.env.JASPER_SETUP_MIN_VISIBLE_MS || 1500));
  const elapsedMs = Math.max(0, Date.now() - setupState.startedAt);
  return Math.max(450, minVisibleMs - elapsedMs);
}

function transitionFromSetupToMainWindow() {
  const delayMs = setupWindowCloseDelayMs();
  if (setupWindow && !setupWindow.isDestroyed() && delayMs > 0) {
    setTimeout(() => {
      closeSetupWindow();
      mainWindow?.show();
    }, delayMs);
    return;
  }
  closeSetupWindow();
  mainWindow?.show();
}

function setupWindowHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Setting up Jasper</title>
  <style>
    :root {
      color-scheme: light;
      --page: #f4f7fb;
      --panel: #ffffff;
      --ink: #242936;
      --muted: #7a8290;
      --line: #d9e1f5;
      --line-strong: #c8d2ef;
      --blue: #2457f5;
      --blue-soft: #eef3ff;
      --green: #07875f;
      --red: #b42318;
      --shadow: rgba(31, 45, 72, 0.14);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: var(--page);
      color: var(--ink);
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    main {
      width: min(860px, calc(100vw - 56px));
      border: 1px solid var(--line-strong);
      background: var(--panel);
      box-shadow: 0 22px 48px var(--shadow);
    }
    .content { padding: 42px 48px 24px; }
    h1 {
      margin: 0;
      color: #20232b;
      font-size: 34px;
      line-height: 1.1;
      letter-spacing: 0;
    }
    .summary {
      max-width: 760px;
      margin: 12px 0 22px;
      color: var(--muted);
      font-size: 18px;
      line-height: 1.42;
    }
    .progress-copy {
      display: flex;
      justify-content: space-between;
      gap: 18px;
      margin-bottom: 7px;
      color: var(--muted);
      font-size: 15px;
      font-weight: 650;
    }
    .track {
      height: 8px;
      overflow: hidden;
      border-radius: 999px;
      background: #eef3ff;
    }
    .bar {
      width: 0%;
      height: 100%;
      border-radius: inherit;
      background: var(--blue);
      transition: width 180ms ease;
    }
    .steps {
      display: grid;
      gap: 0;
      margin-top: 24px;
    }
    .step {
      display: grid;
      grid-template-columns: 24px minmax(0, 1fr) auto;
      align-items: center;
      gap: 18px;
      min-height: 48px;
      padding: 0 20px;
      color: var(--muted);
      font-size: 17px;
      font-weight: 650;
    }
    .step.running {
      background: #f4f7ff;
      color: var(--ink);
    }
    .step.complete { color: var(--ink); }
    .step.failed { color: var(--red); }
    .status {
      position: relative;
      width: 18px;
      height: 18px;
      border-radius: 999px;
      border: 2px solid #d0d6e3;
    }
    .complete .status {
      border-color: transparent;
    }
    .complete .status::before {
      content: "";
      position: absolute;
      left: 4px;
      top: 1px;
      width: 6px;
      height: 11px;
      border: solid var(--green);
      border-width: 0 2px 2px 0;
      transform: rotate(45deg);
    }
    .running .status {
      border-color: #dbe5ff;
      border-top-color: var(--blue);
      animation: spin 840ms linear infinite;
    }
    .failed .status {
      border-color: var(--red);
    }
    .failed .status::before,
    .failed .status::after {
      content: "";
      position: absolute;
      left: 7px;
      top: 3px;
      width: 2px;
      height: 10px;
      background: var(--red);
    }
    .failed .status::before { transform: rotate(45deg); }
    .failed .status::after { transform: rotate(-45deg); }
    .duration {
      color: var(--muted);
      font-size: 15px;
      font-weight: 500;
      white-space: nowrap;
    }
    details {
      margin-top: 20px;
      border-top: 1px solid var(--line);
      color: var(--muted);
    }
    summary {
      padding: 14px 0 0;
      cursor: pointer;
      font-size: 15px;
      font-weight: 650;
    }
    pre {
      max-height: 116px;
      overflow: auto;
      margin: 14px 0 0;
      padding: 14px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      color: #394256;
      font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      white-space: pre-wrap;
    }
    footer {
      display: flex;
      justify-content: flex-end;
      gap: 12px;
      padding: 18px 36px;
      border-top: 1px solid var(--line);
      background: #fbfcff;
    }
    button {
      border: 0;
      background: transparent;
      color: #5c6472;
      cursor: pointer;
      font: inherit;
      font-weight: 700;
    }
    button:hover { color: #1f2633; }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (max-width: 720px) {
      main { width: calc(100vw - 24px); }
      .content { padding: 32px 26px 26px; }
      h1 { font-size: 29px; }
      .summary { font-size: 16px; }
      .step {
        grid-template-columns: 22px minmax(0, 1fr);
        padding: 0 8px;
      }
      .duration {
        grid-column: 2;
        justify-self: start;
        margin-top: -10px;
      }
    }
  </style>
</head>
<body>
  <main>
    <section class="content">
      <h1>Setting up Jasper</h1>
      <p class="summary">This is a one-time setup. Jasper is preparing the local helper and configuring this Mac. Future launches will open the dashboard directly after the helper is ready.</p>
      <div class="progress-copy">
        <span id="progress-label">Preparing setup...</span>
        <span id="progress-percent">0%</span>
      </div>
      <div class="track"><div id="progress-bar" class="bar"></div></div>
      <div id="steps" class="steps" aria-live="polite"></div>
      <p id="current-step-message" aria-live="polite"></p>
      <details>
        <summary id="output-summary">Show installer output (0 lines)</summary>
        <pre id="output"></pre>
      </details>
    </section>
    <footer>
      <button id="cancel" type="button">Cancel install</button>
    </footer>
  </main>
  <script>
    const state = { current: null };
    const progressLabel = document.getElementById('progress-label');
    const progressPercent = document.getElementById('progress-percent');
    const progressBar = document.getElementById('progress-bar');
    const stepsEl = document.getElementById('steps');
    const outputSummary = document.getElementById('output-summary');
    const outputEl = document.getElementById('output');
    document.getElementById('cancel').addEventListener('click', () => {
      window.location.href = 'jasper-startup-setup://cancel';
    });

    function durationLabel(step, now) {
      if (!step.startedAt) return '';
      const elapsed = step.durationMs === null || step.durationMs === undefined
        ? Math.max(0, now - step.startedAt)
        : step.durationMs;
      if (elapsed < 1000) return Math.round(elapsed) + ' ms';
      return Math.round(elapsed / 1000) + 's';
    }

    function render(nextState) {
      state.current = nextState;
      const steps = nextState.steps || [];
      const running = steps.find(step => step.id === nextState.currentStepId) || steps.find(step => step.status === 'running') || steps[0];
      const completed = Number(nextState.completedCount || 0);
      const total = Number(nextState.totalCount || steps.length || 1);
      const percent = Math.max(0, Math.min(100, Math.round((completed / total) * 100)));
      const nowLabel = running ? running.label + ' (' + (durationLabel(running, nextState.now || Date.now()) || '0s') + ')' : 'Preparing';
      progressLabel.textContent = completed + ' of ' + total + ' steps complete -- now: ' + nowLabel;
      document.getElementById('current-step-message').textContent = running?.message || '';
      progressPercent.textContent = percent + '%';
      progressBar.style.width = percent + '%';
      stepsEl.innerHTML = '';
      for (const step of steps) {
        const row = document.createElement('div');
        row.className = 'step ' + step.status;
        const status = document.createElement('div');
        status.className = 'status';
        const label = document.createElement('div');
        label.textContent = step.label;
        const duration = document.createElement('div');
        duration.className = 'duration';
        duration.textContent = step.status === 'running'
          ? 'Installing - ' + (durationLabel(step, nextState.now || Date.now()) || '0s')
          : durationLabel(step, nextState.now || Date.now());
        row.append(status, label, duration);
        stepsEl.append(row);
      }
      const lines = nextState.outputLines || [];
      outputSummary.textContent = 'Show installer output (' + lines.length + ' lines)';
      outputEl.textContent = lines.join('\\n');
    }

    window.__JASPER_SETUP_UPDATE__ = render;
    window.setInterval(() => {
      if (state.current) render({ ...state.current, now: Date.now() });
    }, 1000);
  </script>
</body>
</html>`;
}

function contentTypeFor(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.woff':
      return 'font/woff';
    case '.woff2':
      return 'font/woff2';
    case '.wasm':
      return 'application/wasm';
    case '.task':
      return 'application/octet-stream';
    default:
      return 'application/octet-stream';
  }
}

async function pathExists(filePath) {
  try {
    await fsp.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function runtimeConfigScript() {
  return `window.__JASPER_RUNTIME_CONFIG__ = ${JSON.stringify({
    localAgentUrl: `http://${HOST}:${activeAgentPort}`,
    uiUrl: activeUiUrl,
    packaged: app.isPackaged,
    barehandsEvaluation,
  })};\n`;
}

function injectRuntimeConfigIntoHtml(html) {
  const tag = `<script>${runtimeConfigScript().trim()}</script>`;
  if (html.includes('src="/jasper-runtime-config.js"')) {
    return html.replace('<script src="/jasper-runtime-config.js"></script>', `${tag}\n    <script src="/jasper-runtime-config.js"></script>`);
  }
  if (html.includes('<head>')) return html.replace('<head>', `<head>\n    ${tag}`);
  return `${tag}${html}`;
}

function isIgnorableSocketError(error) {
  const code = error && error.code;
  return code === 'EPIPE' || code === 'ECONNRESET' || code === 'ECONNABORTED';
}

function attachQuietSocket(socket) {
  if (!socket || socket.__jasperQuiet) return;
  socket.__jasperQuiet = true;
  socket.on('error', error => {
    if (isIgnorableSocketError(error)) return;
  });
}

function safeEnd(res, body) {
  try {
    if (res.writableEnded || res.destroyed) return;
    if (arguments.length > 1) res.end(body);
    else res.end();
  } catch (error) {
    if (!isIgnorableSocketError(error)) throw error;
    try { res.destroy(); } catch { /* already closed */ }
  }
}

function pipeFileToResponse(req, res, filePath) {
  const stream = fs.createReadStream(filePath);
  const fail = () => {
    stream.destroy();
    if (!res.writableEnded) {
      res.destroy();
    }
  };
  req.on('aborted', fail);
  res.on('close', () => {
    if (!stream.destroyed) stream.destroy();
  });
  res.on('error', error => {
    if (!isIgnorableSocketError(error) && !isTransientNetworkError(error)) {
      log('Static response error.', { message: error && error.message, code: error && error.code });
    }
    fail();
  });
  stream.on('error', fail);
  stream.pipe(res);
}

function createStaticServer(distRoot) {
  const normalizedRoot = path.resolve(distRoot);

  const server = http.createServer(async (req, res) => {
    attachQuietSocket(req.socket);
    req.on('error', error => {
      if (isIgnorableSocketError(error) || isTransientNetworkError(error)) return;
    });
    res.on('error', error => {
      if (isIgnorableSocketError(error) || isTransientNetworkError(error)) {
        try { res.destroy(); } catch { /* already closed */ }
        return;
      }
      log('Static response error.', { message: error && error.message, code: error && error.code });
    });
    try {
      const method = String(req.method || 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, {
          allow: 'GET, HEAD',
          'content-type': 'text/plain; charset=utf-8',
        });
        safeEnd(res, 'Method not allowed');
        return;
      }

      const requestUrl = new URL(req.url || '/', `http://${HOST}`);
      const rawPath = decodeURIComponent(requestUrl.pathname);
      if (rawPath === '/jasper-runtime-config.js') {
        const body = runtimeConfigScript();
        res.writeHead(200, {
          'cache-control': 'no-store',
          'content-length': Buffer.byteLength(body),
          'content-type': 'text/javascript; charset=utf-8',
        });
        safeEnd(res, method === 'HEAD' ? undefined : body);
        return;
      }

      const relativePath = rawPath.replace(/^\/+/, '');
      let filePath = path.resolve(normalizedRoot, relativePath);

      if (filePath !== normalizedRoot && !filePath.startsWith(`${normalizedRoot}${path.sep}`)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        safeEnd(res, method === 'HEAD' ? undefined : 'Forbidden');
        return;
      }

      if (filePath === normalizedRoot || rawPath.endsWith('/')) {
        filePath = path.join(filePath, 'index.html');
      }

      const isStaticAsset = (
        rawPath.startsWith('/mediapipe/')
        || rawPath.startsWith('/models/')
        || rawPath.startsWith('/audio/')
        || Boolean(path.extname(rawPath))
      );

      if (!(await pathExists(filePath))) {
        if (isStaticAsset) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          safeEnd(res, method === 'HEAD' ? undefined : 'Not found');
          return;
        }
        filePath = path.join(normalizedRoot, 'index.html');
      }

      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        safeEnd(res, method === 'HEAD' ? undefined : 'Not found');
        return;
      }

      const noStore = path.extname(filePath).toLowerCase() === '.html'
        || path.basename(filePath) === 'index.html';
      if (path.basename(filePath) === 'index.html' && method === 'GET') {
        const html = injectRuntimeConfigIntoHtml(await fsp.readFile(filePath, 'utf8'));
        const body = Buffer.from(html, 'utf8');
        res.writeHead(200, {
          'cache-control': 'no-store',
          'content-length': body.length,
          'content-type': 'text/html; charset=utf-8',
        });
        safeEnd(res, body);
        return;
      }
      res.writeHead(200, {
        'cache-control': noStore ? 'no-store' : 'public, max-age=31536000, immutable',
        'content-length': stat.size,
        'content-type': contentTypeFor(filePath),
      });
      if (method === 'HEAD') {
        safeEnd(res);
        return;
      }
      pipeFileToResponse(req, res, filePath);
    } catch (error) {
      if (isIgnorableSocketError(error) || isTransientNetworkError(error) || res.headersSent || res.writableEnded || res.destroyed) {
        try { res.destroy(); } catch { /* already closed */ }
        return;
      }
      try {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
        safeEnd(res, `Jasper Alpha static server failed: ${error.message}`);
      } catch {
        try { res.destroy(); } catch { /* already closed */ }
      }
    }
  });
  server.timeout = 20000;
  server.headersTimeout = 10000;
  server.requestTimeout = 20000;
  server.keepAliveTimeout = 5000;
  server.on('connection', socket => {
    attachQuietSocket(socket);
  });
  server.on('error', error => {
    if (isIgnorableSocketError(error) || isTransientNetworkError(error)) {
      logTransientNetworkError(error);
      return;
    }
    log('Jasper Alpha static UI server error.', {
        code: error && error.code,
    });
  });
  server.on('clientError', (_err, socket) => {
    try { socket.destroy(); } catch { /* already closed */ }
  });
  return server;
}

function listen(server, preferredPort) {
  return new Promise((resolve, reject) => {
    function tryPort(port) {
      const onError = error => {
        server.off('listening', onListening);
        if (error.code === 'EADDRINUSE' && port !== 0) {
          tryPort(0);
          return;
        }
        reject(error);
      };
      const onListening = () => {
        server.off('error', onError);
        const address = server.address();
        resolve(typeof address === 'object' && address ? address.port : port);
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, HOST);
    }

    tryPort(Number.isInteger(preferredPort) && preferredPort > 0 ? preferredPort : 0);
  });
}

function chooseAvailablePort(preferredPort) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();

    const onError = error => {
      probe.off('listening', onListening);
      if (error.code === 'EADDRINUSE' && preferredPort !== 0) {
        chooseAvailablePort(0).then(resolve, reject);
        return;
      }
      reject(error);
    };
    const onListening = () => {
      probe.off('error', onError);
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : preferredPort;
      probe.close(() => resolve(port));
    };

    probe.once('error', onError);
    probe.once('listening', onListening);
    probe.listen(Number.isInteger(preferredPort) && preferredPort > 0 ? preferredPort : 0, HOST);
  });
}

function spawnLocalAgent(appRoot, uiUrl, uiPort, logsDir) {
  expectedBuildIdentity = releaseIdentity.desktopSpawnIdentity(appRoot, {
    packaged: app.isPackaged, devServer: Boolean(process.env.JASPER_UI_DEV_URL), expected: startupBuildIdentity,
  });
  agentIdentityFailureReason = null;
  agentInstanceId = crypto.randomUUID();
  readinessReporter.reset();
  try { readinessDiagnostics.writeDiagnostic(logsDir, null); } catch {}
  const localAgentPath = path.join(appRoot, 'server', 'localAgent.mjs');
  const nodeRuntimePath = resolveNodeRuntime();
  const runtimeRoot = path.join(app.getPath('userData'), 'runtime');
  const storageRoot = path.join(app.getPath('userData'), 'storage');
  agentLogPath = path.join(logsDir, 'local-agent.log');
  if (agentLogFd === null) {
    try { rotateLogIfOversize(agentLogPath); } catch (error) { log('Could not rotate the local helper log.', { code: error?.code }); }
    agentLogFd = fs.openSync(agentLogPath, 'a');
  }

  const allowedOrigins = [
    uiUrl,
    `http://localhost:${uiPort}`,
  ].join(',');

  log('Starting packaged Jasper local agent.', {
    executable: nodeRuntimePath,
    localAgentPath,
    logPath: agentLogPath,
    port: activeAgentPort,
    runtimeRoot,
    storageRoot,
    uiUrl,
  });

  agentRecovery.beginAttempt();
  dashboardCapability = crypto.randomBytes(32).toString('base64url');
  const nativeAuthEnabled = nativeAuthenticationEnabled({ packaged: app.isPackaged, env: process.env });
  const child = spawn('/usr/bin/env', [
    'ELECTRON_RUN_AS_NODE=1',
    nodeRuntimePath,
    localAgentPath,
  ], {
    cwd: appRoot,
    env: {
      ...process.env,
      ...supervisedTimeoutEnv(process.env),
      JASPER_ALLOWED_ORIGINS: allowedOrigins,
      JASPER_DASHBOARD_CAPABILITY_FD: '3',
      JASPER_HOST_APPROVAL_FD: nativeAuthEnabled ? '4' : '',
      JASPER_AGENT_PORT: String(activeAgentPort),
      JASPER_AGENT_LOG_FILES: agentLogPath,
      JASPER_ALPHA_APP: '1',
      JASPER_DESKTOP_SCREEN_CHANNEL: process.platform === 'darwin' ? '1' : '',
      JASPER_PACKAGED_APP: app.isPackaged ? '1' : '0',
      JASPER_DESKTOP_INSTANCE_ID: agentInstanceId,
      JASPER_DESKTOP_READINESS_PATH: path.join(logsDir, readinessDiagnostics.FILE_NAME),
      JASPER_APP_ROOT: appRoot,
      JASPER_PACKAGED_STORAGE_ROOT: storageRoot,
      JASPER_RUNTIME_ROOT: runtimeRoot,
      JASPER_SKIP_GENERATED_APP_RESTORE: process.env.JASPER_SKIP_GENERATED_APP_RESTORE || '1',
      JASPER_UI_PORT: String(uiPort),
      JASPER_UI_URL: uiUrl,
    },
    stdio: ['ignore', agentLogFd, 'pipe', 'pipe', 'pipe', 'ipc'],
  });
  require('./documentHandoff.cjs').attachHandoffReview(child, { dialog, getWindow: () => mainWindow });
  if (process.platform === 'darwin') require('./screenSnapshots.cjs').attachScreenSnapshots(child, { desktopCapturer, systemPreferences });
  child.stdio[3].on('error', () => {});
  child.stdio[3].end(dashboardCapability);
  if (nativeAuthEnabled) {
    const approvalBridge = attachHostApprovalBridge(child.stdio[4], {
      authenticate: createNativeAuthenticator(hostReviewOptions(appRoot)),
    });
    child.once('exit', () => approvalBridge.close());
    child.once('error', () => approvalBridge.close());
  } else {
    child.stdio[4].destroy();
  }
  log('Packaged Jasper local agent process spawned.', { pid: child.pid });

  let exitRecorded = false;
  const recordExit = () => {
    if (!exitRecorded && !app.isQuitting && !intentionalAgentStops.has(child)) agentRecovery.exited();
    exitRecorded = true;
  };
  child.stderr.on('data', chunk => {
    if (agentLogFd !== null) { try { fs.writeSync(agentLogFd, chunk); } catch {} }
    if (!app.isQuitting) agentRecovery.observeStderr(chunk);
  });
  child.on('exit', (code, signal) => {
    recordExit();
    log('Packaged Jasper local agent exited.', { code, signal });
    if (localAgent === child) { localAgent = null; ownsLocalAgent = false; agentInstanceId = ''; }
    if (!app.isQuitting) {
      console.error(`Jasper local agent exited with code=${code} signal=${signal}`);
    }
  });

  child.on('error', error => {
    recordExit();
    if (child.pid === undefined && localAgent === child) { localAgent = null; ownsLocalAgent = false; }
    log('Packaged Jasper local agent spawn failed.', {
      message: error.message,
      code: error.code,
      path: error.path,
    });
  });

  return child;
}

async function waitForAgentHealth(timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;

  while (!app.isQuitting && Date.now() < deadline) {
    if (agentRecovery.isBlocked()) return false;
    if (await isAgentHealthy()) { agentRecovery.healthy(); return true; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }

  return false;
}

async function isAgentHealthy(timeoutMs = 3000) {
  if (!localAgentChildAlive() || !agentInstanceId || !expectedBuildIdentity) {
    readinessReporter.reject(!localAgentChildAlive() ? 'child_not_running' : !agentInstanceId ? 'missing_instance' : 'expected_identity_unavailable');
    return false;
  }
  const expectedInstance = agentInstanceId;
  const expectedBuild = expectedBuildIdentity;
  return new Promise(resolve => {
    let settled = false;
    let timer = null;
    let request = null;

    const finish = (reason = null, received = null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (request) {
        request.removeAllListeners();
        try {
          request.destroy();
        } catch (error) {
          if (!isTransientNetworkError(error)) {
            log('Local agent health request destroy failed.', {
              message: error.message,
              code: error.code,
            });
          }
        }
      }
      if (reason) readinessReporter.reject(reason, expectedBuild, received);
      else readinessReporter.resolve();
      resolve(reason === null);
    };

    timer = setTimeout(() => finish('timeout'), timeoutMs);

    try {
      request = http.get({
        host: HOST,
        path: '/ready',
        port: activeAgentPort,
        timeout: timeoutMs,
      });
    } catch (error) {
      log('Local agent health request failed to start.', {
        message: error.message,
        code: error.code,
        port: activeAgentPort,
      });
      finish('connection_error');
      return;
    }

    request.on('socket', socket => {
      try {
        socket.setTimeout(timeoutMs);
      } catch {
        // Socket timeout is best-effort.
      }
      socket.on('timeout', () => finish('timeout'));
      socket.on('error', () => finish('connection_error'));
    });
    request.on('timeout', () => finish('timeout'));
    request.on('error', () => finish('connection_error'));
    request.on('response', response => {
      if (response.statusCode !== 200) {
        finish('http_status');
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('error', () => finish('connection_error'));
      response.on('data', chunk => {
        body += chunk;
        if (Buffer.byteLength(body, 'utf8') > AGENT_HEALTH_MAX_BYTES) finish('oversized_response');
      });
      response.on('end', () => {
        if (settled) return;
        try {
          const payload = JSON.parse(body || '{}');
          finish(agentInstanceId !== expectedInstance || !localAgentChildAlive() ? 'child_changed'
            : releaseIdentity.readinessRejection(payload, expectedBuild, expectedInstance), payload.build);
        } catch {
          finish('invalid_json');
        }
      });
    });
  });
}

async function ensureLocalAgent(appRoot, uiUrl, uiPort, logsDir, timeoutMs = 20000) {
  if (app.isQuitting || !agentRecovery.canAttempt()) return false;
  log('Ensuring Jasper local agent is available.', { port: activeAgentPort, timeoutMs });
  if (app.isQuitting) return false;
  if (!localAgentChildAlive()) {
    try {
      localAgent = spawnLocalAgent(appRoot, uiUrl, uiPort, logsDir);
      ownsLocalAgent = true;
    } catch (error) {
      const cause = releaseIdentity.identityFailureCause(error);
      agentIdentityFailureReason = cause
        ? ['source_unavailable', 'ui_unreadable'].includes(cause) ? 'identity_read_unavailable'
          : ['source_changed', 'ui_inventory_mismatch'].includes(cause) ? 'build_mismatch' : 'expected_identity_unavailable'
        : null;
      if (agentIdentityFailureReason) readinessReporter.reject(agentIdentityFailureReason);
      log('Jasper local agent could not start.', { cause: cause || 'spawn_failed' });
      return false;
    }
  } else {
    log('Jasper local agent process already exists; waiting for health.');
  }

  const healthy = await waitForAgentHealth(timeoutMs);
  log(healthy ? 'Jasper local agent became healthy.' : 'Jasper local agent did not become healthy before timeout.', {
    timeoutMs,
    agentLogPath,
  });
  return healthy && !app.isQuitting;
}

function localAgentChildAlive() {
  // A sent termination signal is not proof that the writer has exited.
  return Boolean(localAgent && localAgent.exitCode === null && localAgent.signalCode === null);
}

function recordAgentRestartFailure() {
  if (app.isQuitting) return; // An in-flight poll may settle after interval cleanup.
  agentRestartFailures += 1;
  if (agentRestartFailures < AGENT_WATCHDOG_MAX_BURST) return;
  const lastReason = readinessReporter.last()?.reason;
  const identityReason = agentIdentityFailureReason || (['build_mismatch', 'expected_identity_unavailable', 'source_identity_unavailable',
    'helper_identity_unavailable'].includes(lastReason) ? lastReason : null);
  if (identityReason && !['identity_read_unavailable', 'source_identity_unavailable'].includes(identityReason)) {
    if (agentRestartTimer) clearInterval(agentRestartTimer);
    agentRestartTimer = null;
    const message = readinessDiagnostics.recovery(identityReason, { packaged: app.isPackaged });
    setSetupStep('local_helper', 'failed', message);
    log('Jasper helper retries stopped after repeated identity rejection.', { reason: identityReason, agentRestartFailures });
    dialog.showErrorBox('Jasper helper needs recovery', message);
    return;
  }
  agentWatchdogResumeAt = Date.now() + AGENT_WATCHDOG_BACKOFF_MS;
  log('Jasper local agent restart did not recover; backing off.', {
    agentRestartFailures, backoffMs: AGENT_WATCHDOG_BACKOFF_MS, port: activeAgentPort,
  });
}

function startAgentWatchdog(appRoot, uiUrl, uiPort, logsDir) {
  if (agentRestartTimer) clearInterval(agentRestartTimer);
  agentRestartTimer = setInterval(async () => {
    if (app.isQuitting || agentWatchdogInFlight || !agentRecovery.canAttempt()) return;
    if (Date.now() < agentWatchdogResumeAt) return;
    agentWatchdogInFlight = true;
    try {
      const alreadyHealthy = await isAgentHealthy();
      if (app.isQuitting) return;
      if (alreadyHealthy) {
        agentRecovery.healthy();
        agentRestartFailures = 0;
        return;
      }
      if (localAgentChildAlive()) {
        log('Jasper local agent process is still running; waiting for health instead of restarting.', {
          pid: localAgent && localAgent.pid,
          port: activeAgentPort,
        });
        const healthy = await waitForAgentHealth(4000);
        if (app.isQuitting) return;
        if (healthy) {
          agentRecovery.healthy();
          agentRestartFailures = 0;
          return;
        }
        recordAgentRestartFailure();
        return;
      }
      log('Jasper local agent health check failed; attempting packaged restart.');
      const healthy = await ensureLocalAgent(appRoot, uiUrl, uiPort, logsDir, 8000);
      if (app.isQuitting) return;
      if (healthy) {
        agentRecovery.healthy();
        agentRestartFailures = 0;
        return;
      }
      recordAgentRestartFailure();
    } catch (error) {
      log('Jasper local agent watchdog failed.', {
        cause: releaseIdentity.identityFailureCause(error) || 'watchdog_failed',
      });
      recordAgentRestartFailure();
    } finally {
      agentWatchdogInFlight = false;
    }
  }, 5000);
}

function applyMediaPermissions(uiUrl) {
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(mediaAllowed(contents, mainWindow, uiUrl, permission, details?.requestingUrl, details));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin, details) => {
    return mediaAllowed(contents, mainWindow, uiUrl, permission, origin, details);
  });
}


async function createWindow(uiUrl) {
  const overlayMode = barehandsEvaluation && String(process.env.JASPER_DESKTOP_WINDOW || 'overlay').toLowerCase() !== 'framed';
  const work = screen.getPrimaryDisplay().workArea;
  mainWindow = new BrowserWindow({
    x: work.x,
    y: work.y,
    width: work.width,
    height: work.height,
    minHeight: 680,
    minWidth: 960,
    show: false,
    title: APP_NAME,
    frame: !overlayMode,
    transparent: overlayMode,
    backgroundColor: overlayMode ? '#00000000' : '#02040a',
    alwaysOnTop: overlayMode,
    hasShadow: !overlayMode,
    fullscreenable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      additionalArguments: packagedMacVoice ? ['--jasper-native-mac-voice'] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (overlayMode && process.platform === 'darwin') {
    mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    mainWindow.setAlwaysOnTop(true, 'floating');
  }

  mainWindow.on('closed', () => macSpeech.reset());
  mainWindow.webContents.on('render-process-gone', () => macSpeech.reset());
  mainWindow.webContents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument) macSpeech.reset();
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!sameOrigin(url, uiUrl)) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.webContents.on('console-message', (_event, level, message) => {
    const text = String(message || '');
    const interesting = /\[jasper-hands\]|\[jasper-barehands\]|\[jasper-voice\]|Wake Status|Wake Listener|Orb Mode: arming|microphone ready|Live session armed|ModuleFactory|GLASS FAILED|board iframe|board landmarker|board start/i.test(text);
    if (!interesting && level < 2) return;
    log(`renderer[${level}]: ${text}`);
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, desc, url, isMainFrame) => {
    log('did-fail-load', { code, desc, url, isMainFrame });
  });
  mainWindow.webContents.on('did-frame-finish-load', (_event, isMainFrame) => {
    log('did-frame-finish-load', { isMainFrame });
  });

  quitWithMainWindow(mainWindow, app);
  mainWindow.once('ready-to-show', () => {
    presentInDock();
    setSetupStep('first_run_setup', 'complete', 'Jasper dashboard is ready.');
    setSetupStep('complete', 'complete', 'Startup complete. Continue setup in the dashboard.');
    markStartupSetupComplete().catch(error => {
      log('Unable to save Jasper startup setup completion state.', { message: error.message });
    });
    transitionFromSetupToMainWindow();
  });

  await mainWindow.loadURL(uiUrl);
}


async function ensureBarehandsHelper(appRoot, logsDir) {
  if (!barehandsEvaluation || app.isQuitting) throw new Error('Barehands evaluation is unavailable');
  if (barehandsStarting) return barehandsStarting;
  if (barehandsHelper && barehandsHelper.exitCode === null && !barehandsHelper.killed && barehandsRuntime) return;
  barehandsStarting = (async () => {
    const result = await launchBarehands({ appRoot,
      runtimeRoot: path.join(app.getPath('userData'), 'barehands-evaluation'),
      uiOrigin: new URL(activeUiUrl).origin, shouldStop: () => app.isQuitting,
      onChild: child => {
        barehandsHelper = child;
        const clearOwnedReference = () => {
          if (barehandsHelper === child) {
            barehandsHelper = null; barehandsRuntime = null;
            if (barehandsRenderWindow && !barehandsRenderWindow.isDestroyed()) barehandsRenderWindow.destroy();
            barehandsRenderWindow = null;
          }
        };
        child.once('exit', clearOwnedReference);
        child.once('close', clearOwnedReference);
        child.once('error', () => { if (child.pid === undefined) clearOwnedReference(); });
      },
    });
    if (app.isQuitting || result.child.exitCode !== null || result.child.killed) {
      await stopOwnedStartupHelper(result.child);
      throw new Error('Jasper is shutting down');
    }
    barehandsRuntime = result.runtime;
  })();
  try { await barehandsStarting; } finally { barehandsStarting = null; }
}

async function start() {
  installApplicationMenu();
  configureAppStoragePaths();
  await createSetupWindowIfNeeded();
  setSetupStep('prerequisites', 'running', 'Checking this Mac.');
  // Opened from Finder, the app can't see the person's own tools (claude, codex).
  if (app.isPackaged && process.platform === 'darwin') {
    process.env.PATH = await userToolPath();
  }
  setSetupStep('prerequisites', 'complete', 'macOS app runtime is ready.');

  setSetupStep('app_bundle', 'running', 'Finding the bundled Jasper app files.');
  const appRoot = resolveAppRoot();
  const distRoot = path.join(appRoot, 'dist');
  const indexPath = path.join(distRoot, 'index.html');

  if (!(await pathExists(indexPath))) {
    throw new Error(`Missing built Jasper UI at ${indexPath}. Run npm run build before launching the desktop app.`);
  }
  expectedBuildIdentity = app.isPackaged
    ? releaseIdentity.readBuiltIdentity(appRoot)
    : (process.env.JASPER_UI_DEV_URL ? releaseIdentity.sourceIdentity(appRoot) : releaseIdentity.assertFreshBuild(appRoot));
  startupBuildIdentity = expectedBuildIdentity;
  app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: expectedBuildIdentity.version,
    version: `Build ${expectedBuildIdentity.sourceCommit.slice(0, 12)}${expectedBuildIdentity.dirty ? ' (local changes)' : ''}` });
  setSetupStep('app_bundle', 'complete', process.env.JASPER_UI_DEV_URL ? 'Development source identity recorded.' : 'Bundled UI files match their recorded build digests.');

  setSetupStep('local_storage', 'running', 'Preparing Jasper-owned local storage and logs.');
  const logsDir = app.getPath('logs');
  await fsp.mkdir(logsDir, { recursive: true });
  appLogPath = path.join(logsDir, 'app.log');
  log('Starting Jasper Alpha app shell.', {
    appRoot,
    distRoot,
    logsDir,
    packaged: app.isPackaged,
  });
  setSetupStep('local_storage', 'complete', 'Local storage and logs are ready.');

  setSetupStep('static_ui', 'running', 'Starting the local Jasper UI.');
  const devUiUrl = String(process.env.JASPER_UI_DEV_URL || '').trim();
  if (app.isPackaged && devUiUrl) throw new Error('Development UI URL is not supported in a packaged Jasper app.');
  if (devUiUrl) {
    const parsed = new URL(devUiUrl);
    if (parsed.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(parsed.hostname)) throw new Error('Desktop development URL must be loopback HTTP');
  }
  let uiUrl;
  let uiPort;
  if (devUiUrl) {
    uiUrl = devUiUrl.endsWith('/') ? devUiUrl : `${devUiUrl}/`;
    try {
      uiPort = Number(new URL(uiUrl).port || DEFAULT_UI_PORT);
    } catch {
      uiPort = DEFAULT_UI_PORT;
    }
    log('Using JASPER_UI_DEV_URL.', { uiUrl, uiPort });
  } else {
    staticServer = createStaticServer(distRoot);
    const preferredUiPort = Number(process.env.JASPER_ALPHA_UI_PORT || (app.isPackaged ? 0 : DEFAULT_UI_PORT));
    uiPort = await listen(staticServer, preferredUiPort);
    uiUrl = `http://${HOST}:${uiPort}/`;
    log('Jasper Alpha static UI server listening.', { uiUrl, preferredUiPort });
  }
  setSetupStep('static_ui', 'complete', `Local Jasper UI is listening on ${uiUrl}`);

  setSetupStep('runtime_config', 'running', 'Choosing local runtime ports.');
  activeAgentPort = await chooseAvailablePort(DEFAULT_AGENT_PORT);
  if (app.isQuitting) { staticServer?.close(); return; }
  activeUiUrl = uiUrl;
  applyMediaPermissions(uiUrl);
  if (activeAgentPort !== DEFAULT_AGENT_PORT) {
    log('Default Jasper local-agent port was unavailable; selected fallback port.', {
      defaultPort: DEFAULT_AGENT_PORT,
      activeAgentPort,
    });
  }
  setSetupStep('runtime_config', 'complete', `Runtime config points to local port ${activeAgentPort}.`);

  lastAppRoot = appRoot;
  lastLogsDir = logsDir;
  presentInDock();
  let updateHelperShutdownStarted = false;
  desktopUpdates = new DesktopUpdates({ app, appRoot, dialog,
    createUpdater: version => createVersionedMacUpdater(app, version),
    stopHelpers: async () => {
      // Evaluation is disabled in packaged builds. Fail closed if that invariant
      // changes: this helper has no clean-exit/recovery contract for updates.
      if (barehandsHelper && barehandsHelper.exitCode === null && barehandsHelper.signalCode === null) {
        throw new UpdateError('unsupported-helper', 'An evaluation helper is active. Finish evaluation and reopen the trusted packaged release before updating.');
      }
      updateHelperShutdownStarted = true;
      app.isQuitting = true;
      if (agentRestartTimer) clearInterval(agentRestartTimer);
      await waitForOwnedHelper(ownsLocalAgent ? localAgent : null, shutdownBudget().supervisorMs);
    },
    restoreHelpers: async () => {
      app.isQuitting = false;
      try {
        if (!updateHelperShutdownStarted) return;
        // Do not spawn a second writer while a timed-out helper is still stopping.
        if (localAgentChildAlive()) throw new Error('The previous helper is still stopping');
        if (!await ensureLocalAgent(appRoot, uiUrl, uiPort, logsDir, 20000)) throw new Error('Helper recovery failed');
      } finally {
        updateHelperShutdownStarted = false;
        // Even a failed immediate recovery must retain supervised retries.
        startAgentWatchdog(appRoot, uiUrl, uiPort, logsDir);
      }
    },
  });
  releaseNotice = new ReleaseNotice({ app, dialog, shell, currentVersion: expectedBuildIdentity.version,
    stateDir: app.getPath('userData'), log });
  if (app.isPackaged && !(await signedUpdatesEnabled(appRoot))) {
    app.once('before-quit', releaseNotice.startBackgroundChecks());
  }
  const localAgentHealthy = await ensureHelperWithRetry({
    ensure: async attempt => {
      if (app.isQuitting) return false;
      if (attempt > 0 && ownsLocalAgent && localAgent) {
        const previous = localAgent;
        // User-requested replacement is not a crash. Retain existing failure
        // history and lock refusals, and wait for this writer to exit first.
        intentionalAgentStops.add(previous);
        try { await stopOwnedStartupHelper(previous); }
        finally { intentionalAgentStops.delete(previous); }
        if (localAgent === previous) { localAgent = null; ownsLocalAgent = false; }
      }
      return ensureLocalAgent(appRoot, uiUrl, uiPort, logsDir, 30000);
    },
    onWaiting: () => setSetupStep('local_helper', 'running', 'Starting the Jasper local helper.'),
    onFailure: () => {
      const diagnostic = readinessReporter.last();
      setSetupStep('local_helper', 'failed', `Jasper local helper did not become ready (${diagnostic?.reason || 'timeout'}). ${diagnostic?.recovery || readinessDiagnostics.recovery('timeout')}`);
    },
    choose: async attempts => {
      if (app.isQuitting) return 'quit';
      const options = {
        type: 'warning', title: 'Jasper helper is not ready',
        message: 'Jasper could not reach its local helper yet.',
        detail: `${readinessReporter.last()?.recovery || readinessDiagnostics.recovery('timeout')} A slow first launch or a macOS permission prompt may delay startup. Retry restarts the owned helper while keeping the prepared app open; it may wait about three minutes for pending work to stop. Quit stops Jasper. ${attempts > 1 ? `Repeated startup failure. Inspect the local helper log: ${agentLogPath}` : ''}`,
        buttons: ['Retry', 'Quit'], defaultId: 0, cancelId: 1, noLink: true,
      };
      const result = setupWindow && !setupWindow.isDestroyed()
        ? await dialog.showMessageBox(setupWindow, options)
        : await dialog.showMessageBox(options);
      return result.response === 0 && !app.isQuitting ? 'retry' : 'quit';
    },
  });
  if (!localAgentHealthy || app.isQuitting) { app.quit(); return; }
  setSetupStep('local_helper', 'complete', `Local helper is ready at http://${HOST}:${activeAgentPort}.`);
  startAgentWatchdog(appRoot, uiUrl, uiPort, logsDir);
  setSetupStep('first_run_setup', 'running', 'Opening the Jasper dashboard.');
  if (app.isQuitting) return;
  await createWindow(uiUrl);
}

async function stopAll() {
  app.isQuitting = true;
  try { macSpeech.reset(); } catch (error) { log('Could not stop Mac Voice: ' + error.message); }
  try { desktopUpdates?.cancel(); } catch { /* Updater cleanup must not prevent helper shutdown. */ }
  if (agentRestartTimer) { clearInterval(agentRestartTimer); agentRestartTimer = null; }
  try {
    const deadline = Date.now() + shutdownBudget().supervisorMs;
    const drained = new Set();
    const drain = child => {
      if (!child || drained.has(child)) return;
      drained.add(child);
      return stopOwnedStartupHelper(child, { graceMs: Math.max(0, deadline - Date.now()) });
    };
    // Startup can be waiting for a pipe receipt when Quit begins. Do not let its
    // later resolution publish a live helper after our first ownership snapshot.
    const starting = barehandsStarting && new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Barehands startup did not settle while quitting.')), Math.max(0, deadline - Date.now()));
      const settled = () => { clearTimeout(timer); resolve(); };
      barehandsStarting.then(settled, settled);
    });
    // Owned children drain concurrently under the same supervisor budget.
    // A previously sent SIGTERM is not proof that a child exited.
    const results = await Promise.allSettled([
      drain(ownsLocalAgent ? localAgent : null),
      drain(barehandsHelper),
      starting,
    ]);
    results.push(...await Promise.allSettled([
      drain(ownsLocalAgent ? localAgent : null), drain(barehandsHelper),
    ]));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  } finally {
    if (barehandsRenderWindow && !barehandsRenderWindow.isDestroyed()) barehandsRenderWindow.destroy();
    if (staticServer) {
      try { staticServer.close(); staticServer.closeAllConnections?.(); } catch { /* already closed */ }
      staticServer = null;
    }
    if (agentLogFd !== null) {
      try { fs.closeSync(agentLogFd); } catch { /* already closed */ }
      agentLogFd = null;
    }
  }
}

app.on('web-contents-created', (_event, contents) => {
  attachInputShortcuts(contents);
});
function showStoppingWindow(failed = false) {
  app.isQuitting = true; // Block startup/watchdog before any asynchronous UI work.
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setEnabled(false);
  if (!stoppingWindow || stoppingWindow.isDestroyed()) {
    stoppingWindow = new BrowserWindow({
      width: 520, height: 250, title: 'Stopping Jasper', show: true,
      resizable: false, minimizable: false, maximizable: false, closable: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
  }
  const heading = failed ? 'Jasper could not finish stopping' : 'Stopping Jasper…';
  const detail = failed
    ? 'The local helper did not confirm its exit. Jasper will stay stopped. Use Quit to retry, or choose Quit anyway in the dialog.'
    : 'Waiting for the local helper to finish accepted work and save it. This can take several minutes. Jasper will close when it finishes.';
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${heading}</title><style>body{font:16px system-ui;background:#111827;color:#f9fafb;padding:24px}h1{font-size:22px}p{line-height:1.5;color:#d1d5db}</style><main role="status" aria-live="polite"><h1>${heading}</h1><p>${detail}</p></main>`;
  void stoppingWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
  stoppingWindow.show();
}

app.whenReady().then(start).catch(error => {
  if (app.isQuitting) return;
  markSetupFailed(error);
  dialog.showErrorBox('Jasper Alpha failed to start', error.stack || error.message);
  app.quit();
});

app.on('before-quit', createQuitHandler({
  stop: stopAll,
  showStopping: () => showStoppingWindow(),
  showFailure: () => showStoppingWindow(true),
  chooseAfterFailure: async () => {
    const result = await dialog.showMessageBox(stoppingWindow, {
      type: 'warning', title: 'Jasper is still stopping',
      message: 'The local helper did not confirm that it stopped.',
      detail: 'Quit anyway closes the app without confirming that the local helper stopped. Accepted work may be incomplete. Do not reopen Jasper until the existing helper has stopped; inspect its log before reopening.',
      buttons: ['Keep open', 'Quit anyway'], defaultId: 0, cancelId: 0,
    });
    return result.response === 1 ? 'quit' : 'wait';
  },
  quit: () => {
    if (stoppingWindow && !stoppingWindow.isDestroyed()) stoppingWindow.destroy();
    stoppingWindow = null;
    app.quit();
  },
  exit: code => app.exit(code),
}));

app.on('window-all-closed', () => {
  app.quit();
});
