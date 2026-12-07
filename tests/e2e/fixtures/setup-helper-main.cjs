// Test-only bootstrapping; production never imports this file.
const path = require('node:path');
const childProcess = require('node:child_process');
const electron = require('electron');
// Establish isolation before any build guard or production import can fail.
if (!process.env.JASPER_ALPHA_USER_DATA_DIR || !process.env.JASPER_ALPHA_LOGS_DIR) throw new Error('Isolated fixture paths required');
electron.app.setPath('userData', process.env.JASPER_ALPHA_USER_DATA_DIR);
electron.app.setPath('logs', process.env.JASPER_ALPHA_LOGS_DIR);
global.__setupDialogs = [];
global.__setupHelperPids = [];
global.__setupHelperExits = [];
electron.dialog.showMessageBox = async (...args) => {
  global.__setupDialogs.push(args.at(-1));
  return new Promise(resolve => { global.__chooseSetupDialog = response => resolve({ response }); });
};
electron.dialog.showErrorBox = () => { throw new Error('Unexpected hard-quit error box'); };
const originalSpawn = childProcess.spawn;
const agentScript = path.resolve(__dirname, '../../../server/localAgent.mjs');
childProcess.spawn = (command, args, options) => {
  const index = Array.isArray(args) ? args.indexOf(agentScript) : -1;
  if (command !== '/usr/bin/env' || index < 0) throw new Error('Unexpected native process in setup fixture');
  if (global.__setupHelperPids.some(pid => !global.__setupHelperExits.includes(pid))) throw new Error('A replacement helper must not overlap the previous writer');
  const isolatedArgs = [...args];
  isolatedArgs[index] = path.join(__dirname, 'setup-helper-agent.cjs');
  const child = originalSpawn(command, isolatedArgs, { ...options, env: { ...options.env, JASPER_HELPER_FIXTURE_HEALTHY: global.__setupHelperPids.length ? '1' : '0' } });
  global.__setupHelperPids.push(child.pid);
  child.once('exit', () => global.__setupHelperExits.push(child.pid));
  return child;
};
electron.systemPreferences.askForMediaAccess = async () => false;
electron.systemPreferences.getMediaAccessStatus = () => 'denied';
require('../../../desktop/main.cjs');
