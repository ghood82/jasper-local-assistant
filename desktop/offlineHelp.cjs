const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs/promises');

const SECTIONS = new Set(['start', 'voice', 'data-use', 'data-controls', 'support']);

function helpPaths(directory = path.join(__dirname, 'help')) {
  return { index: path.join(directory, 'index.html'), style: path.join(directory, 'help.css') };
}
function allowedHelpUrl(value, files, { navigation = false } = {}) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'file:' || url.search || url.username || url.password) return false;
    if (url.hash && !SECTIONS.has(url.hash.slice(1))) return false;
    url.hash = '';
    return url.href === pathToFileURL(files.index).href
      || (!navigation && url.href === pathToFileURL(files.style).href);
  } catch { return false; }
}
function secureHelpSession(session, files) {
  session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    callback({ cancel: !allowedHelpUrl(details.url, files) });
  });
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.setPermissionCheckHandler(() => false);
  session.setDevicePermissionHandler(() => false);
  session.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  session.on('will-download', event => event.preventDefault());
}
function protectHelpWindow(window, files) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => {
    if (!allowedHelpUrl(event.url, files, { navigation: true })) event.preventDefault();
  });
  window.webContents.on('will-frame-navigate', event => {
    if (!event.isMainFrame || !allowedHelpUrl(event.url, files, { navigation: true })) event.preventDefault();
  });
  window.webContents.on('will-redirect', event => event.preventDefault());
  window.webContents.on('will-attach-webview', event => event.preventDefault());
  window.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') { event.preventDefault(); window.close(); }
  });
}

function createOfflineHelp({ BrowserWindow, session, dialog, directory = path.join(__dirname, 'help') }) {
  const files = helpPaths(directory);
  let window = null;
  let helpSession = null;
  let pending = null;
  let pendingSection = 'start';
  const loadedWindows = new WeakSet();
  async function open(section = 'start') {
    if (!SECTIONS.has(section)) section = 'start';
    pendingSection = section;
    if (pending) return pending;
    pending = (async () => {
      let activeWindow = null;
      try {
        await Promise.all([fs.access(files.index), fs.access(files.style)]);
        if (!helpSession) {
          // No persist: prefix: this help window does not share app cookies,
          // credentials, cache or persistent browser storage.
          helpSession = session.fromPartition('jasper-offline-help', { cache: false });
          secureHelpSession(helpSession, files);
        }
        if (!window || window.isDestroyed()) {
          window = new BrowserWindow({ title: 'Jasper Help', width: 860, height: 740,
            minWidth: 420, minHeight: 360, show: false, autoHideMenuBar: true,
            webPreferences: { session: helpSession, sandbox: true, contextIsolation: true,
              nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
              webviewTag: false, javascript: false, webSecurity: true, allowRunningInsecureContent: false,
              spellcheck: false, navigateOnDragDrop: false, devTools: false },
          });
          const created = window;
          protectHelpWindow(created, files);
          created.on('closed', () => { if (window === created) window = null; });
        }
        const target = window;
        activeWindow = target;
        let loadedSection;
        do {
          loadedSection = pendingSection;
          const desiredUrl = `${pathToFileURL(files.index).href}#${loadedSection}`;
          if (target.webContents.getURL() !== desiredUrl) await target.loadFile(files.index, { hash: loadedSection });
        } while (loadedSection !== pendingSection && !target.isDestroyed());
        if (!target.isDestroyed()) { loadedWindows.add(target); target.show(); target.focus(); }
        return target;
      } catch {
        if (activeWindow?.isDestroyed()) return null;
        if (window && !window.isDestroyed() && !loadedWindows.has(window)) { window.destroy(); window = null; }
        dialog.showErrorBox('Jasper Help is unavailable', 'The bundled help files could not be opened. Reinstall the same trusted Jasper release or ask the person who supplied your beta. No website or account is required to read bundled help.');
        return null;
      } finally { pending = null; }
    })();
    return pending;
  }
  return { open };
}
function quitWithMainWindow(mainWindow, app) {
  mainWindow.once('closed', () => app.quit());
}
async function assertHelpAssets(appRoot) {
  const files = helpPaths(path.join(appRoot, 'desktop/help'));
  for (const [kind, file] of Object.entries(files)) {
    const failure = () => new Error(`Bundled Help requires complete, regular HTML and stylesheet files: ${file}`);
    let stat;
    try { stat = await fs.lstat(file); } catch { throw failure(); }
    if (!stat.isFile() || stat.size < 100 || stat.size > 1024 * 1024) throw failure();
    const content = await fs.readFile(file, 'utf8');
    const markers = kind === 'index'
      ? ['Content-Security-Policy', 'id="data-use"', 'id="support"', '</html>']
      : [':root', '@media', 'focus-visible'];
    if (markers.some(marker => !content.includes(marker))) throw failure();
  }
}
module.exports = { quitWithMainWindow, assertHelpAssets, SECTIONS, helpPaths, allowedHelpUrl, secureHelpSession, protectHelpWindow, createOfflineHelp };
