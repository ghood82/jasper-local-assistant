// Test-only boundary guards. Both branches load the real production modules.
const path = require('node:path');
const fs = require('node:fs');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');
const root = process.env.JASPER_RECOVERY_TEST_ROOT;
if (process.env.NODE_ENV !== 'test' || !root || process.env.HOME !== root
    || process.env.JASPER_SKIP_LOCAL_ENV !== '1' || process.env.JASPER_PROVIDER_CREDENTIAL_STORE !== 'file') {
  throw new Error('A disposable recovery test environment is required.');
}
const appRoot = path.resolve(__dirname, '../../..');
const agentScript = path.join(appRoot, 'server/localAgent.mjs');

if (process.env.JASPER_RECOVERY_TEST_AGENT === '1') {
  const audit = entry => fs.appendFileSync(path.join(root, 'helper-audit.jsonl'), `${JSON.stringify(entry)}\n`);
  const blocked = operation => { audit({ type: 'blocked', operation }); throw new Error(`Recovery fixture blocks ${operation}`); };
  const http = require('node:http');
  const originalServer = http.createServer;
  http.createServer = (...args) => {
    const server = originalServer(...args);
    server.prependListener('request', (req, res) => {
      let body = '';
      req.on('data', chunk => { if (body.length < 4096) body += chunk; });
      res.once('finish', () => {
        let action;
        try { action = JSON.parse(body).action; } catch {}
        audit({ type: 'request', method: req.method, path: String(req.url).split('?')[0], status: res.statusCode,
          ...(typeof action === 'string' ? { action } : {}) });
      });
    });
    return server;
  };
  for (const protocol of [http, require('node:https')]) {
    protocol.request = () => blocked('outbound HTTP');
    protocol.get = () => blocked('outbound HTTP');
  }
  require('node:net').Socket.prototype.connect = () => blocked('outbound socket');
  require('node:tls').connect = () => blocked('outbound TLS');
  global.fetch = async () => blocked('outbound fetch');
  const originalExecFileSync = childProcess.execFileSync;
  childProcess.execFileSync = (file, args, options) => {
    if (file === 'git' && args?.[0] === '-C' && path.resolve(args[1]) === appRoot
        && ['rev-parse', 'status', 'diff', 'ls-files'].includes(args[2])) {
      return originalExecFileSync(file, args, options);
    }
    return blocked('native command');
  };
  for (const name of ['exec', 'execFile', 'execSync', 'spawn', 'spawnSync', 'fork']) childProcess[name] = () => blocked('native command');
  const credentials = path.join(root, 'profile/runtime/.jasper-autonomy/provider-credentials.json');
  const fsp = require('node:fs/promises');
  for (const [owner, name] of [[fs, 'readFileSync'], [fsp, 'readFile']]) {
    const original = owner[name];
    owner[name] = (...args) => {
      if (typeof args[0] === 'string' && path.resolve(args[0]) === credentials) audit({ type: 'credential-read' });
      return original.apply(owner, args);
    };
  }
  syncBuiltinESMExports();
  audit({ type: 'guard-ready', actualAgent: process.argv[1] === agentScript });
} else {
  const electron = require('electron');
  // Isolate Electron before a freshness assertion can fail or app startup runs.
  fs.mkdirSync(path.join(root, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  electron.app.setPath('userData', path.join(root, 'profile'));
  electron.app.setAppLogsPath(path.join(root, 'logs'));
  const ports = new Set();
  global.__recoveryFixture = { children: [], blockedRendererRequests: [], hardErrors: [] };
  const originalSpawn = childProcess.spawn;
  childProcess.spawn = (command, args, options) => {
    const index = Array.isArray(args) ? args.indexOf(agentScript) : -1;
    if (command !== '/usr/bin/env' || index < 0) throw new Error('Unexpected process in recovery fixture');
    ports.add(String(options.env.JASPER_AGENT_PORT)); ports.add(String(options.env.JASPER_UI_PORT));
    const guardedArgs = [...args]; guardedArgs.splice(index, 0, '--require', __filename);
    const child = originalSpawn(command, guardedArgs, { ...options, env: { ...options.env, JASPER_RECOVERY_TEST_AGENT: '1' } });
    global.__recoveryFixture.children.push({ pid: child.pid, script: agentScript, port: options.env.JASPER_AGENT_PORT,
      instanceId: options.env.JASPER_DESKTOP_INSTANCE_ID, uiUrl: options.env.JASPER_UI_URL });
    return child;
  };
  electron.systemPreferences.askForMediaAccess = async () => false;
  electron.systemPreferences.getMediaAccessStatus = () => 'denied';
  electron.shell.openExternal = async () => { throw new Error('External navigation is blocked in recovery fixture'); };
  electron.dialog.showErrorBox = (title, message) => global.__recoveryFixture.hardErrors.push({ title, message });
  electron.app.whenReady().then(() => {
    const session = electron.session.defaultSession;
    const originalPermissionRequest = session.setPermissionRequestHandler.bind(session);
    const originalPermissionCheck = session.setPermissionCheckHandler.bind(session);
    session.setPermissionRequestHandler = () => originalPermissionRequest((_contents, _permission, callback) => callback(false));
    session.setPermissionCheckHandler = () => originalPermissionCheck(() => false);
    session.setPermissionRequestHandler(); session.setPermissionCheckHandler();
    session.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
      const url = new URL(details.url);
      const allowed = ['data:', 'file:'].includes(url.protocol)
        || (url.protocol === 'http:' && url.hostname === '127.0.0.1' && ports.has(url.port));
      if (!allowed) global.__recoveryFixture.blockedRendererRequests.push(url.origin);
      callback({ cancel: !allowed });
    });
  });
  require('../../../desktop/releaseIdentity.cjs').assertFreshBuild(appRoot);
  require('../../../desktop/main.cjs');
}
