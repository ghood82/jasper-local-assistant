// Exercise the real desktop shell with a local mock agent, never user services.
const path = require('node:path');
const childProcess = require('node:child_process');
const electron = require('electron');
// Isolate Electron before a stale-build guard or any production import can fail.
if (!process.env.JASPER_ALPHA_USER_DATA_DIR || !process.env.JASPER_ALPHA_LOGS_DIR) throw new Error('Isolated fixture paths required');
electron.app.setPath('userData', process.env.JASPER_ALPHA_USER_DATA_DIR);
electron.app.setPath('logs', process.env.JASPER_ALPHA_LOGS_DIR);
const originalSpawn = childProcess.spawn;
const agentScript = path.resolve(__dirname, '../../../server/localAgent.mjs');
const allowedPorts = new Set();
childProcess.spawn = (command, args, options) => {
  const index = Array.isArray(args) ? args.indexOf(agentScript) : -1;
  if (command !== '/usr/bin/env' || index < 0) throw new Error('Unexpected native process in Electron fixture');
  allowedPorts.add(options.env.JASPER_AGENT_PORT);
  allowedPorts.add(options.env.JASPER_UI_PORT);
  const isolatedArgs = [...args];
  isolatedArgs[index] = path.join(__dirname, 'electron-presence-agent.cjs');
  return originalSpawn(command, isolatedArgs, options);
};
electron.systemPreferences.askForMediaAccess = async () => false;
electron.systemPreferences.getMediaAccessStatus = () => 'denied';
// Assertions inspect the real setup DOM. Native error dialogs are not the
// acceptance target and must not block cleanup of a deliberately failed start.
electron.dialog.showErrorBox = () => {};
electron.app.whenReady().then(() => {
  electron.session.defaultSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    const url = new URL(details.url);
    callback({ cancel: !['data:', 'file:'].includes(url.protocol)
      && !(url.protocol === 'http:' && url.hostname === '127.0.0.1' && allowedPorts.has(url.port)) });
  });
});
// Direct Playwright invocation must follow npm run build. The supported
// npm run test:desktop-e2e entry point builds first, even after a commit/edit.
try { require('../../../desktop/releaseIdentity.cjs').assertFreshBuild(path.resolve(__dirname, '../../..')); }
catch (error) { process.stderr.write(`Fixture build is stale: ${error.code || 'unknown'}\n`); electron.app.exit(1); }
require('../../../desktop/main.cjs');
