import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { loadAppConfig, saveAppConfig, resolveStorageRoot } from '../server/memory/storageConfig.mjs';

const require = createRequire(import.meta.url);
const { createAgentStartupRecovery } = require('../desktop/agent-startup-recovery.cjs');
let clock = 0;
const notices = [];
const recovery = createAgentStartupRecovery({ now: () => clock, onBlocked: reason => notices.push(reason) });
assert(recovery.canAttempt());
recovery.exited();
assert(!recovery.canAttempt());
clock = 2000;
assert(recovery.canAttempt());
recovery.exited();
clock = 5999;
assert(!recovery.canAttempt());
clock = 6000;
assert(recovery.canAttempt());
recovery.healthy();
recovery.exited(); // A healthy startup resets the failure count.
assert.equal(notices.length, 0);
recovery.exited();
recovery.exited();
assert.equal(notices.length, 1);
assert.match(notices[0], /exited repeatedly/);
assert(!recovery.canAttempt());
recovery.healthy();
assert(!recovery.canAttempt(), 'health cannot silently undo manual recovery');
for (const error of [
  'Jasper storage is already owned or has an unrecovered ownership lock: /fixture/local.lock.',
  'Jasper found a legacy or cloud-synced vault ownership lock: /fixture/synced.lock.',
  'Memory migration has an unrecovered lock: /fixture/storage-migration.lock.',
]) {
  const messages = [];
  const gate = createAgentStartupRecovery({ onBlocked: reason => messages.push(reason) });
  gate.beginAttempt();
  gate.observeStderr('  throw new Error(`Jasper storage is already owned`);\n');
  assert(gate.canAttempt(), 'source context alone must not trigger recovery');
  gate.observeStderr(`Error: ${error.slice(0, 20)}`);
  gate.observeStderr(`${error.slice(20)}\n`);
  gate.exited();
  assert.equal(messages.length, 1);
  assert(messages[0].includes(error));
  assert.match(messages[0], /Quit Jasper.*stop every helper/s);
  assert(!gate.canAttempt());
}

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-desktop-memory-')));
const env = { JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_PACKAGED_STORAGE_ROOT: path.join(root, 'initial') };
try {
  assert.deepEqual(resolveStorageRoot(await loadAppConfig(env), env), { root: env.JASPER_PACKAGED_STORAGE_ROOT, source: 'packaged-default', envOverride: false });
  await saveAppConfig({ storageRoot: path.join(root, 'chosen'), memoryConnectors: [{ id: 'preserved' }] }, env);
  const configPath = path.join(env.JASPER_APP_CONFIG_DIR, 'config.json');
  const chosenBytes = await fs.readFile(configPath, 'utf8');
  assert.equal(resolveStorageRoot(await loadAppConfig(env), env).root, path.join(root, 'chosen'));
  assert.equal(await fs.readFile(configPath, 'utf8'), chosenBytes, 'launch preserves the existing pointer and connector config');
  const explicit = { ...env, JASPER_APP_CONFIG_DIR: path.join(root, 'explicit'), JASPER_MEMORY_ROOT: path.join(root, 'explicit-vault') };
  assert.equal(resolveStorageRoot(await loadAppConfig(explicit), explicit).source, 'env:JASPER_MEMORY_ROOT');
  assert.equal(await fs.stat(path.join(explicit.JASPER_APP_CONFIG_DIR, 'config.json')).catch(() => null), null);
  await fs.writeFile(configPath, '{broken');
  await assert.rejects(loadAppConfig(env), /refusing to replace/);
  assert.equal(await fs.readFile(configPath, 'utf8'), '{broken');

  // Evaluate the actual Electron entry point with a mocked OS boundary. No
  // Electron process, helper, HTTP request, personal profile or provider starts.
  const mainPath = fileURLToPath(new URL('../desktop/main.cjs', import.meta.url));
  const desktopRequire = createRequire(mainPath);
  const launches = [];
  const dialogs = [];
  const intervals = [];
  const app = new EventEmitter();
  Object.assign(app, {
    isPackaged: true, commandLine: { appendSwitch() {} }, setName() {}, setPath() {},
    getPath: key => path.join(root, key), whenReady: () => ({ then: () => ({ catch() {} }) }),
  });
  const context = vm.createContext({
    require: name => {
      if (name === 'electron') return { app, ipcMain: { handle() {}, on() {} }, dialog: { showErrorBox: (...args) => dialogs.push(args) } };
      // Storage wiring uses a synthetic identity; identity acceptance has its own gate.
      if (name === './releaseIdentity.cjs') return { ...desktopRequire(name), desktopSpawnIdentity: () => ({}) };
      if (name === 'node:child_process') return { spawn: (...args) => {
        const child = new EventEmitter();
        Object.assign(child, { pid: 101, exitCode: null, signalCode: null, killed: false, stderr: new EventEmitter() });
        child.stdio = [null, null, child.stderr, new PassThrough(), new PassThrough()];
        launches.push({ args, child });
        return child;
      } };
      if (name === 'node:http') return { get() { throw new Error('Unexpected test network request'); } };
      return desktopRequire(name);
    },
    __dirname: path.dirname(mainPath), process: Object.assign(new EventEmitter(), { env: { JASPER_NATIVE_AUTH_DISABLED: '1' }, execPath: process.execPath, platform: process.platform, resourcesPath: path.join(root, 'resources') }),
    console: { log() {}, error() {} }, Buffer,
    setTimeout, clearTimeout, setInterval: callback => { intervals.push(callback); return intervals.length; }, clearInterval() {},
  });
  await fs.mkdir(path.join(root, 'logs'));
  vm.runInContext(await fs.readFile(mainPath, 'utf8'), context, { filename: mainPath });
  context.fixtureRoot = root;
  vm.runInContext("localAgent = spawnLocalAgent(fixtureRoot, 'http://127.0.0.1:3001', 3001, fixtureRoot + '/logs')", context);
  assert.equal(launches.length, 1);
  const childEnv = launches[0].args[2].env;
  assert.equal(childEnv.JASPER_PACKAGED_STORAGE_ROOT, path.join(root, 'userData', 'storage'));
  assert.equal(childEnv.JASPER_MEMORY_ROOT, undefined);
  assert.equal(childEnv.JASPER_OBSIDIAN_VAULT, undefined);
  assert.equal(childEnv.JASPER_HOST_APPROVAL_FD, '', 'desktop fixture has no native authentication mechanism');
  // Exercise the actual exit handler with the exact intentional-stop marker.
  // Retry must remain eligible, while an unexpected exit still applies backoff.
  context.fixtureChild = launches[0].child;
  launches[0].child.kill = signal => {
    launches[0].child.killed = true;
    launches[0].child.exitCode = 0;
    launches[0].child.emit('exit', 0, signal);
  };
  await vm.runInContext(`(async () => {
    intentionalAgentStops.add(fixtureChild);
    try { await stopOwnedStartupHelper(fixtureChild); }
    finally { intentionalAgentStops.delete(fixtureChild); }
  })()`, context);
  assert.equal(vm.runInContext('agentRecovery.canAttempt()', context), true, 'an intentional retry stop is not a crash');
  assert.equal(vm.runInContext('intentionalAgentStops.has(fixtureChild)', context), false, 'the marker is scoped to the owned stop');
  vm.runInContext("localAgent = spawnLocalAgent(fixtureRoot, 'http://127.0.0.1:3001', 3001, fixtureRoot + '/logs')", context);
  assert.equal(launches.length, 2);
  launches[1].child.pid = undefined;
  launches[1].child.emit('error', Object.assign(new Error('Synthetic spawn failure'), { code: 'ENOENT' }));
  assert.equal(vm.runInContext('localAgent', context), null, 'Failed spawn with no PID must not retain a writer handle');
  assert.equal(vm.runInContext('ownsLocalAgent', context), false);
  vm.runInContext("localAgent = spawnLocalAgent(fixtureRoot, 'http://127.0.0.1:3001', 3001, fixtureRoot + '/logs')", context);
  launches[2].child.emit('exit', 1, null);
  assert.equal(vm.runInContext('agentRecovery.canAttempt()', context), false, 'an unmarked crash still applies backoff');
  launches[2].child.stderr.emit('data', Buffer.from('Error: Jasper storage is already owned or has an unrecovered ownership lock: /fixture/local.lock.\n'));

  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0][1], /Helper log:.*local-agent.log/s);
  assert.equal(await vm.runInContext("ensureLocalAgent(fixtureRoot, 'http://127.0.0.1:3001', 3001, fixtureRoot + '/logs')", context), false);
  vm.runInContext("startAgentWatchdog(fixtureRoot, 'http://127.0.0.1:3001', 3001, fixtureRoot + '/logs')", context);
  await intervals[0]();
  assert.equal(launches.length, 3, 'a confirmed ownership failure must not restart repeatedly');
  vm.runInContext('fs.closeSync(agentLogFd); agentLogFd = null;', context);
  console.log('Desktop memory startup smoke passed (process-scoped packaged default, saved location preservation, fail-closed config, recovery backoff, actual main-process environment/dialog/watchdog with mocked OS boundary).');
} finally { await fs.rm(root, { recursive: true, force: true }); }
