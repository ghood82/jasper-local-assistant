const { randomUUID } = require('node:crypto');
async function openBarehandsRender({ BrowserWindow, runtime, parent, existing }) {
  if (existing && !existing.isDestroyed()) { existing.show(); existing.focus(); return existing; }
  const origin = new URL(runtime.apiUrl).origin;
  const window = new BrowserWindow({ width: 960, height: 720, show: false, parent,
    title: 'Jasper evaluation render',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: `jasper-render-${randomUUID()}` } });
  const ownSession = window.webContents.session;
  ownSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ownSession.setPermissionCheckHandler(() => false);
  ownSession.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try { allowed = new URL(details.url).origin === origin; } catch {}
    callback({ cancel: !allowed });
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  const fragment = new URLSearchParams({ api: origin, token: runtime.token });
  try { await window.loadURL(`${origin}/stage.html?role=render&cursors=0&ss=2#${fragment}`); window.show(); }
  catch (error) { window.destroy(); throw error; }
  return window;
}
module.exports = { openBarehandsRender };
