// Injected only with Node --import by the native approval smoke; never installed in Electron.
// The injected execFile below stands in for macOS tools (osascript, open), so the smoke declares the
// platform the agent sees instead of inheriting the CI host's (Linux runners would otherwise hit the
// real non-darwin fail-closed gates). Unset means the real host platform.
if (process.env.JASPER_FIXTURE_PLATFORM) {
  Object.defineProperty(process, 'platform', { value: process.env.JASPER_FIXTURE_PLATFORM, configurable: true, enumerable: true });
}
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs/promises';
import http from 'node:http';
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, ...args) {
  if (event === 'request') {
    process.send?.({ type: 'fixture-request', route: args[0].url });
    args[1].once('close', () => process.send?.({ type: 'fixture-response-close', route: args[0].url }));
  }
  return emit.call(this, event, ...args);
};
let barrier;
let releaseBarrier;
const hold = async (kind, file) => {
  if (barrier?.kind !== kind || !String(file).endsWith(barrier.suffix)) return;
  barrier = undefined;
  await new Promise(resolve => { releaseBarrier = resolve; process.send?.({ type: 'fixture-held' }); });
  process.send?.({ type: 'fixture-released' });
};
let holdPermissions = false;
let releasePermissions;
const readFile = fs.readFile;
fs.readFile = async (file, ...args) => {
  if (holdPermissions && String(file).endsWith('action-permissions.json')) {
    holdPermissions = false;
    await new Promise(resolve => { releasePermissions = resolve; process.send?.({ type: 'fixture-permissions-held' }); });
  }
  await hold('read', file);
  return readFile(file, ...args);
};
const stat = fs.stat;
fs.stat = async (file, ...args) => { await hold('stat', file); return stat(file, ...args); };
const rename = fs.rename;
fs.rename = async (from, to) => {
  if (String(to).endsWith('/config/config.json')) process.send?.({ type: 'execution', file: 'config-commit' });
  return rename(from, to);
};

let holdCalculator = false;
let holdCli = false;
let offset = 0;
const originalNow = Date.now;
Date.now = () => originalNow() + offset;
process.on('message', message => {
  if (message?.type === 'fixture-arm') { barrier = message; process.send?.({ type: 'fixture-armed' }); }
  if (message?.type === 'fixture-release') releaseBarrier?.();
  if (message?.type === 'fixture-hold-cli') holdCli = true;
  if (message?.type === 'fixture-hold') holdCalculator = true;
  if (message?.type === 'fixture-hold-permissions') holdPermissions = true;
  if (message?.type === 'fixture-release-permissions') releasePermissions?.();
  if (message?.type === 'fixture-expire') offset += 60001;
  if (message?.type === 'fixture-ready') process.send?.({ type: 'fixture-ready' });
});
const execute = (file, args) => {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
  let rejectExecution;
  const result = new Promise((resolve, reject) => {
    rejectExecution = reject;
    process.send?.({ type: 'execution', file, args });
    if ((holdCalculator && file === 'open' && args.includes('Calculator')) || (holdCli && file.endsWith('/codex'))) {
      holdCalculator = false;
      holdCli = false;
      process.send?.({ type: 'fixture-active' });
      return;
    }
    setImmediate(() => { child.exitCode = 0; child.emit('exit', 0); resolve({ stdout: 'injected native-auth test execution', stderr: '' }); });
  });
  child.kill = () => {
    child.signalCode = 'SIGKILL'; child.emit('exit', null, 'SIGKILL');
    process.send?.({ type: 'fixture-killed' });
    rejectExecution(new Error('Simulated tracked process terminated'));
    return true;
  };
  result.child = child;
  return result;
};
childProcess.execFile = Object.assign((file, args, options, callback) => {
  const result = execute(file, args);
  result.then(value => callback(null, value.stdout, value.stderr), error => callback(error));
  return result.child;
}, { [promisify.custom]: execute });
syncBuiltinESMExports();
