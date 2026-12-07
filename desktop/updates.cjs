const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const policy = require('./updatePolicy.cjs');
const releaseIdentity = require('./releaseIdentity.cjs');
const semver = require('semver');

const ERROR_MESSAGES = {
  ERR_UPDATER_INVALID_SIGNATURE: 'macOS rejected the update signature. The application was not replaced.',
  ERR_CHECKSUM_MISMATCH: 'The update checksum did not match. The download has not been installed.',
};
function safeError(error) {
  return error instanceof policy.UpdateError ? error.message
    : ERROR_MESSAGES[error?.code] || 'The update could not be completed. Check your connection and try again. If this continues, contact support with the update error code.';
}

function displayReleaseNotes(notes) {
  const normalized = String(notes).replace(/\r\n?|\u2028|\u2029/g, '\n')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
  const lines = normalized.split('\n');
  const characters = Array.from(lines.slice(0, 12).join('\n'));
  const clipped = lines.length > 12 || characters.length > 1600;
  return `${characters.slice(0, 1600).join('') || '(No displayable notes.)'}${clipped ? '\n[Notes shortened]' : ''}`;
}

// This controller never polls, checks on launch, downloads automatically, or
// stages an update during ordinary quit. Only native application-menu actions
// invoke it; update authority is not exposed to renderer content or IPC.
class DesktopUpdates {
  constructor({ app, appRoot, dialog, createUpdater, stopHelpers, restoreHelpers, verify = policy.verifyDownloadedArchive,
    preflight = policy.signaturePreflight, readIdentity = releaseIdentity.readBuiltIdentity, config, arch = process.arch, platform = process.platform,
    systemVersion = os.release(), checkTimeout = 30000, preflightTimeout = policy.SIGNATURE_PREFLIGHT_BUDGET_MS,
    downloadTimeout = 10 * 60 * 1000, installTimeout = 3 * 60 * 1000 }) {
    Object.assign(this, { app, appRoot, dialog, createUpdater, stopHelpers, restoreHelpers, verify, preflight,
      readIdentity, config, arch, platform, systemVersion, checkTimeout, preflightTimeout, downloadTimeout, installTimeout });
    this.state = { status: 'idle', message: 'Check for a new release when you are ready.' };
    this.operation = null;
    this.sequence = 0;
    this.dialogOpen = false;
    this.installRequested = false;
    this.installAttempted = false;
    this.app.once?.('before-quit', () => { this.quitting = true; clearTimeout(this.installTimer); });
  }
  snapshot() { return { ...this.state }; }
  async prepare(operation) {
    policy.requireUpdate(this.app.isPackaged && this.platform === 'darwin', 'development', 'Updates are available only in the signed macOS installer. Development builds never contact an update service.');
    if (!this.config) this.config = JSON.parse(await fs.readFile(path.join(this.appRoot, 'desktop/update-config.json'), 'utf8'));
    policy.validateConfig(this.config);
    await this.preflight(path.resolve(this.appRoot, '../../..'), this.config, undefined, { signal: operation?.abort.signal });
    operation?.abort.signal.throwIfAborted();
    const identity = this.readIdentity(this.appRoot);
    policy.requireUpdate(identity?.dirty === false && semver.valid(identity?.version), 'identity', 'The installed release identity is invalid. Reinstall the trusted release before updating.');
    this.context = { config: this.config, currentVersion: identity.version, arch: this.arch, systemVersion: this.systemVersion };
    if (this.updater) return;
    const updater = this.createUpdater(identity.version);
    configureUpdaterPrivacy(updater);
    updater.logger = null; // Upstream logs can include feed URLs, cache paths and response text.
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.allowPrerelease = this.config.channel === 'beta';
    updater.channel = this.config.channel === 'stable' ? 'latest' : 'beta';
    updater.allowDowngrade = false; // Setting channel implicitly enables downgrades upstream.
    updater.disableDifferentialDownload = true;
    updater.autoRunAppAfterInstall = true;
    const feed = policy.feedFor(this.config, this.arch);
    updater.setFeedURL({ provider: 'generic', url: feed, channel: updater.channel, useMultipleRangeRequest: false });
    // A dedicated updater session blocks HTTP and feed/archive redirects outside
    // the signed channel directory, including redirects to a CDN or loopback.
    updater.netSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      callback({ cancel: Boolean(this.operation?.cancelled) || !policy.allowedRequest(details.url, feed) });
    });
    // Upstream invokes this before comparing older versions. Validate the feed
    // contract here; allowDowngrade=false and download/install enforce direction.
    updater.isUpdateSupported = info => { policy.validateUpdate(info, this.context, true, { allowOlder: true }); return true; };
    updater.on('error', error => {
      if (this.state.status === 'installing') void this.installFailed(error);
      // During check/download the returned promise is the single error owner.
    });
    updater.on('download-progress', progress => {
      if (this.operation && !this.operation.cancelled && this.state.status === 'downloading') {
        this.state.percent = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)));
      }
    });
    updater.on('update-downloaded', event => {
      if (this.operation && !this.operation.cancelled && this.state.status === 'downloading') this.downloadedFile = event.downloadedFile;
    });
    this.updater = updater;
  }
  async perform(kind, task) {
    if (this.operation || this.installRequested || this.installAttempted || this.state.status === 'downloaded') return this.snapshot();
    const operation = { sequence: ++this.sequence, cancelled: false, abort: new AbortController() };
    this.operation = operation;
    this.state = { status: kind, message: kind === 'checking' ? 'Checking the trusted release channel…' : 'Downloading the update…', percent: 0 };
    this.armOperationTimeout(operation, kind === 'checking' ? this.preflightTimeout : this.downloadTimeout);
    try { await task(operation); }
    catch (error) {
      if (!operation.cancelled) this.state = { status: 'error', message: safeError(error), code: /^[A-Z_a-z0-9-]{1,80}$/.test(error?.code) ? error.code : 'update-failed' };
    } finally {
      clearTimeout(operation.timer);
      if (operation.cancelled || this.state.status === 'error') this.closeProxy();
      if (this.operation === operation) this.operation = null;
    }
    return this.snapshot();
  }
  armOperationTimeout(operation, timeout) {
    clearTimeout(operation.timer);
    operation.timer = setTimeout(() => { if (this.operation === operation) this.cancel(true); }, timeout);
  }
  closeProxy() {
    try { this.updater?.closeServerIfExists?.(); } catch { /* Cleanup must not interrupt cancellation or quit. */ }
    try { this.updater?.server?.closeAllConnections?.(); } catch { /* Best-effort connection cleanup. */ }
  }
  check() {
    return this.perform('checking', async operation => {
      await this.prepare(operation);
      if (operation.cancelled) return;
      // Signature verification has its own derived budget. Network time starts now.
      this.armOperationTimeout(operation, this.checkTimeout);
      const result = await this.updater.checkForUpdates();
      if (operation.cancelled) return;
      policy.requireUpdate(result?.updateInfo, 'feed', 'The update service did not return a usable release.');
      policy.validateUpdate(result.updateInfo, this.context, true, { allowOlder: result.isUpdateAvailable === false });
      this.result = result;
      this.state = result.isUpdateAvailable
        ? { status: 'available', version: result.updateInfo.version, message: displayReleaseNotes(result.updateInfo.releaseNotes) }
        : { status: 'current', message: `You are running the current ${this.config.channel} release (${this.context.currentVersion}).` };
    });
  }
  download() {
    if (this.state.status !== 'available') return Promise.resolve(this.snapshot());
    return this.perform('downloading', async operation => {
      policy.validateUpdate(this.result.updateInfo, this.context);
      this.downloadedFile = null;
      const files = await this.updater.downloadUpdate(this.result.cancellationToken);
      if (operation.cancelled) return;
      const file = this.downloadedFile || files?.[0];
      policy.requireUpdate(typeof file === 'string', 'download', 'The update download did not complete.');
      await this.verify(file, this.result.updateInfo, this.context, undefined, { signal: operation.abort.signal });
      if (operation.cancelled) return;
      this.downloadedFile = file;
      this.state = { status: 'downloaded', version: this.result.updateInfo.version,
        message: 'The download and release identity have been checked. macOS will verify the application signature when you choose Install and Restart. Your current release stays active until then.' };
    });
  }
  cancel(timedOut = false) {
    if (this.installRequested) return this.snapshot();
    this.closeProxy();
    if (!this.operation || this.operation.cancelled) {
      if (this.state.status === 'downloaded') { this.downloadedFile = null; this.state = { status: 'cancelled', message: 'Update cancelled. No update was installed.' }; }
      return this.snapshot();
    }
    this.operation.cancelled = true;
    this.operation.abort.abort(new policy.UpdateError('cancelled', 'Update cancelled.'));
    this.result?.cancellationToken?.cancel();
    // Metadata checking has no cancellation token. Closing its dedicated
    // connections aborts transport; keep the operation locked until it settles.
    try { void Promise.resolve(this.updater?.netSession.closeAllConnections()).catch(() => {}); }
    catch { /* The native session may already be unavailable during quit. */ }
    this.state = { status: 'cancelled', message: timedOut
      ? 'The update operation timed out. No update was installed. Check again after the request finishes, or restart Jasper if the connection remains stuck.'
      : 'Update cancelled. No update was installed. Check again when you are ready.' };
    return this.snapshot();
  }
  async installFailed(error) {
    if (!this.installRequested) return;
    this.installRequested = false;
    clearTimeout(this.installTimer);
    this.installAbort?.abort(error);
    this.updater?.cancelNativeInstall?.();
    this.closeProxy();
    this.state = { status: 'error', message: `${safeError(error)} Quit and reopen Jasper before another update attempt.`, code: 'install-failed' };
    if (this.quitting) return;
    if (this.helpersStopStarted) {
      try { await this.restoreHelpers(); }
      catch { this.state.message += ' The local helper could not recover. Quit and reopen this version of Jasper.'; }
    }
    this.pendingShow = true;
    void this.show().catch(() => {});
  }
  async install() {
    if (this.state.status !== 'downloaded' || this.operation || this.installRequested) return this.snapshot();
    this.installRequested = true;
    this.installAttempted = true;
    this.installAbort = new AbortController();
    this.armInstallTimeout(this.downloadTimeout, 'preparation');
    this.state = { status: 'installing', message: 'Stopping Jasper’s helper safely, then asking macOS to verify and install the update…' };
    try {
      // Recheck cache bytes/identity immediately before native signature checking.
      await this.verify(this.downloadedFile, this.result.updateInfo, this.context, undefined, { signal: this.installAbort.signal });
      if (!this.installRequested || this.quitting) return this.snapshot();
      this.helpersStopStarted = true;
      await this.stopHelpers();
      if (!this.installRequested || this.quitting) return this.snapshot();
      this.armInstallTimeout(this.installTimeout);
      this.updater.quitAndInstall();
    } catch (error) { await this.installFailed(error); }
    return this.snapshot();
  }
  armInstallTimeout(timeout, phase = 'native') {
    clearTimeout(this.installTimer);
    this.installTimer = setTimeout(() => void this.installFailed(new policy.UpdateError('install-timeout',
      phase === 'preparation' ? 'Update verification or helper shutdown timed out. Jasper has not started the native installation.'
        : 'macOS did not finish the update handoff in time. The current app has not confirmed a replacement.')), timeout);
    this.installTimer.unref?.();
  }
  async show() {
    if (this.dialogOpen || this.quitting) return;
    this.dialogOpen = true;
    this.pendingShow = false;
    let selectedAction;
    try {
      const state = this.snapshot();
      let buttons = ['Check for Updates', 'Close'];
      let action = () => this.check();
      if (this.operation) {
        buttons = ['Cancel Update', 'Close']; action = () => this.cancel();
      } else if (state.status === 'available') {
        buttons = ['Download Update', 'Later']; action = () => this.download();
      } else if (state.status === 'downloaded') {
        buttons = ['Install and Restart', 'Later']; action = () => this.install();
      } else if (state.status === 'installing' || this.installAttempted) buttons = ['Close'];
      const response = await this.dialog.showMessageBox({ type: state.status === 'error' ? 'error' : 'info',
        title: 'Jasper Updates', message: state.version ? `Jasper ${state.version}` : 'Jasper Updates',
        detail: `Updates install only after you choose Install and Restart. Installing restarts Jasper and interrupts current conversations or jobs; finish them first.${this.installAttempted ? ' After an attempted install, macOS staging may still complete. Check the installed version after reopening.' : ''}\n\n${state.status === 'available' ? 'Release notes from the update feed (not yet authenticated by the application signature):\n' : ''}${state.status === 'available' ? displayReleaseNotes(state.message) : state.message}${state.percent ? ` (${state.percent}%)` : ''}`,
        buttons, defaultId: buttons.length - 1, cancelId: buttons.length - 1, noLink: true });
      if (buttons.length > 1 && response.response === 0) {
        selectedAction = action;
      }
    } finally { this.dialogOpen = false; }
    // Release dialog ownership before starting work so another menu invocation
    // can show progress/cancel. A recovery arriving during an open dialog queues
    // one refresh, including when that old dialog is dismissed with Close/Escape.
    if (selectedAction) {
      await selectedAction();
      if (this.state.status !== 'installing') this.pendingShow = true;
    }
    if (this.pendingShow && !this.quitting) return this.show();
  }
}

// electron-updater 6.8.9 accepts an AppAdapter but treats that overload as
// test injection and omits its HTTP executor. Preserve the standard Electron
// adapter/executor behavior while supplying the signed Jasper SemVer; native
// CFBundleShortVersionString contains only numeric major.minor.patch.
function createVersionedMacUpdater(app, version) {
  policy.requireUpdate(semver.valid(version), 'version', 'The installed Jasper version is invalid.');
  const { ElectronAppAdapter } = require('electron-updater/out/ElectronAppAdapter');
  const { ElectronHttpExecutor } = require('electron-updater/out/electronHttpExecutor');
  const { MacUpdater } = require('electron-updater');
  const adapter = new ElectronAppAdapter(app);
  Object.defineProperty(adapter, 'version', { value: version });
  const updater = new MacUpdater(undefined, adapter);
  updater.httpExecutor = new ElectronHttpExecutor((authInfo, callback) => updater.emit('login', authInfo, callback));
  configureUpdaterPrivacy(updater);
  // Pinned MacUpdater installs an anonymous native listener. Keep a revocable
  // authorization guard and remove only listeners added by our explicit attempt.
  let authorized = false;
  let addedListeners = [];
  const handleDownloaded = updater.handleUpdateDownloaded.bind(updater);
  updater.handleUpdateDownloaded = () => { if (authorized) handleDownloaded(); };
  const quitAndInstall = updater.quitAndInstall.bind(updater);
  updater.quitAndInstall = () => {
    authorized = true;
    const before = new Set(updater.nativeUpdater.rawListeners('update-downloaded'));
    try { quitAndInstall(); }
    finally {
      addedListeners = updater.nativeUpdater.rawListeners('update-downloaded').filter(listener => !before.has(listener));
      if (!authorized) updater.cancelNativeInstall(); // Also cover a synchronous native error.
    }
  };
  updater.cancelNativeInstall = () => {
    authorized = false;
    for (const listener of addedListeners) updater.nativeUpdater.removeListener('update-downloaded', listener);
    addedListeners = [];
  };
  return updater;
}

function configureUpdaterPrivacy(updater) {
  if (updater.jasperPrivacyConfigured) return;
  updater.jasperPrivacyConfigured = true;
  // 6.8.9 reads Lazy.value before every metadata request, even without staged
  // rollout. Replace it before first access so .updaterId is never read/written.
  updater.stagingUserIdPromise = { value: Promise.resolve(undefined) };
  updater.isUserWithinRollout = async () => true;
  const finalHeaders = updater.computeFinalHeaders?.bind(updater) || (headers => headers);
  updater.computeFinalHeaders = headers => {
    const result = finalHeaders({ ...headers });
    for (const key of Object.keys(result)) if (key.toLowerCase() === 'x-user-staging-id') delete result[key];
    return result;
  };
}

function waitForOwnedHelper(child, timeoutMs = 15000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = error => { clearTimeout(timer); child.removeListener('exit', exited); error ? reject(error) : resolve(); };
    const exited = (code, signal) => finish(code === 0 && !signal ? null
      : new policy.UpdateError('helper-stop', 'The local helper did not confirm a clean shutdown. Update installation is blocked; reopen Jasper and contact support if this repeats.'));
    const timer = setTimeout(() => finish(new policy.UpdateError('helper-stop',
      'The local helper is still stopping. Update installation is blocked to protect current work. No force-stop was used.')), timeoutMs);
    child.once('exit', exited);
    try { child.kill('SIGTERM'); } catch { finish(new policy.UpdateError('helper-stop', 'The local helper could not be stopped safely. No update was installed.')); }
  });
}
module.exports = { DesktopUpdates, waitForOwnedHelper, safeError, createVersionedMacUpdater, configureUpdaterPrivacy };
