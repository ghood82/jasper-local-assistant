import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { installMainProcessFailures } = require('../desktop/mainProcessFailures.cjs');
const { stopOwnedStartupHelper } = require('../desktop/helperStartup.cjs');
const nativeHostApproval = require('../desktop/nativeHostApproval.cjs');
const crypto = require('node:crypto');
const source = await fs.readFile(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
const start = source.indexOf('async function stopAll()');
const end = source.indexOf("\napp.on('web-contents-created'", start);
assert(start > 0 && end > start);
const body = source.slice(start, end);
function actualFunction(name, next) {
  const start = source.indexOf(name), end = source.indexOf(next, start);
  assert(start > 0 && end > start);
  return source.slice(start, end);
}
const ensureBody = actualFunction('async function ensureBarehandsHelper(', '\nasync function start()');
const spawnBody = actualFunction('function spawnLocalAgent(', '\nasync function waitForAgentHealth(');
const owned = [];
async function child(stubborn) {
  const process = spawn(globalThis.process.execPath, ['-e', `process.on('SIGTERM', () => { ${stubborn ? '' : 'setTimeout(() => process.exit(0), 30);'} }); setInterval(() => {}, 1000); process.stdout.write('ready');`], { env: {}, stdio: ['ignore', 'pipe', 'ignore'] });
  owned.push(process);
  await once(process.stdout, 'data');
  return process;
}
try {
  // A real failed spawn has no pid and never emits exit. Do not wait for the
  // supervisor timer before recognizing that there was no process to drain.
  const failed = spawn('/jasper-synthetic-missing-executable', [], { env: {}, stdio: ['ignore', 'ignore', 'pipe'] });
  let emittedExit = false; failed.once('exit', () => { emittedExit = true; });
  const errorReceipt = new Promise(resolve => failed.once('error', resolve));
  const closeReceipt = new Promise(resolve => failed.once('close', resolve));
  let timer;
  try {
    await Promise.race([stopOwnedStartupHelper(failed, { graceMs: 10_000 }), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Failed spawn incorrectly waited for a supervisor drain')), 1000);
    })]);
  } finally { clearTimeout(timer); }
  assert.equal((await errorReceipt).code, 'ENOENT'); await closeReceipt;
  assert.equal(failed.pid, undefined); assert.equal(emittedExit, false);

  // The actual agent spawn handler clears only its own failed-spawn reference.
  for (const replaced of [false, true]) {
    let failedAgent, closed;
    const replacement = {};
    const context = vm.createContext({ path, app: { getPath: () => '/synthetic-profile' }, process: { env: {} },
      require: createRequire(new URL('../desktop/main.cjs', import.meta.url)),
      dialog: { showMessageBox: () => assert.fail('A failed helper cannot request a document handoff') },
      releaseIdentity: { desktopSpawnIdentity: () => ({ schema: 'synthetic' }) }, startupBuildIdentity: {},
      crypto, ...nativeHostApproval, readinessReporter: { reset() {} },
      readinessDiagnostics: { writeDiagnostic() {}, FILE_NAME: 'synthetic-readiness.json' },
      agentRecovery: { beginAttempt() {}, exited() {}, observeStderr() {} }, intentionalAgentStops: new WeakSet(),
      resolveNodeRuntime: () => '/synthetic-node', supervisedTimeoutEnv: () => ({}), log() {},
      activeAgentPort: 1, agentLogFd: 42, localAgent: null, ownsLocalAgent: true,
      spawn: (command, args, options) => {
        // Keep the actual child's descriptor shape (capability fd 3, approval fd 4);
        // only the synthetic log descriptor is not a real open file here.
        const stdio = options.stdio.map(entry => typeof entry === 'number' ? 'ignore' : entry);
        failedAgent = spawn('/jasper-synthetic-missing-executable', [], { env: {}, stdio });
        closed = new Promise(resolve => failedAgent.once('close', resolve)); return failedAgent;
      } });
    vm.runInContext(spawnBody, context);
    context.localAgent = vm.runInContext("spawnLocalAgent('/synthetic-app', 'http://127.0.0.1:1', 1, '/synthetic-logs')", context);
    if (replaced) context.localAgent = replacement;
    await closed;
    assert.equal(context.localAgent, replaced ? replacement : null);
    assert.equal(context.ownsLocalAgent, replaced);
  }

  for (const receipt of ['close', 'error']) {
    const process = new EventEmitter(); Object.assign(process, { pid: 123, exitCode: null, signalCode: null, killed: false });
    process.kill = () => queueMicrotask(() => process.emit(receipt, ...(receipt === 'error' ? [new Error('synthetic signal failure')] : [])));
    const drain = stopOwnedStartupHelper(process, { graceMs: 1000 });
    if (receipt === 'error') await assert.rejects(drain, /synthetic signal failure/);
    else await drain;
    assert.equal(process.listenerCount('exit') + process.listenerCount('close') + process.listenerCount('error'), 0);
  }
  for (const stubborn of [false, true]) {
    const agent = await child(stubborn), board = await child(stubborn);
    const events = [], emitter = new EventEmitter();
    const context = vm.createContext({ app: {}, macSpeech: { reset() {} }, agentRestartTimer: null, clearInterval, setTimeout, clearTimeout,
      shutdownBudget: () => ({ supervisorMs: 2000 }), barehandsStarting: null,
      ownsLocalAgent: true, localAgent: agent, barehandsHelper: board,
      barehandsRenderWindow: { isDestroyed: () => false, destroy: () => events.push('window destroyed') },
      staticServer: { close: () => events.push('server closed'), closeAllConnections() {} },
      agentLogFd: 42, fs: { closeSync: () => events.push('fd closed') },
      stopOwnedStartupHelper: child => stopOwnedStartupHelper(child, { graceMs: 60, killWaitMs: 1000 }),
    });
    vm.runInContext(body, context);
    let exited;
    const exit = new Promise(resolve => { exited = resolve; });
    installMainProcessFailures({ process: emitter, isTransient: () => false, logTransient() {}, logFatal() {}, showError() {},
      shutdown: () => vm.runInContext('stopAll()', context), timeoutMs: 2000, exit: code => {
        events.push({ code, agentExited: agent.exitCode !== null || agent.signalCode !== null, boardExited: board.exitCode !== null || board.signalCode !== null });
        exited();
      } });
    emitter.emit('unhandledRejection', new Error('synthetic fatal failure'));
    await exit;
    assert.deepEqual(events.at(-1), { code: 1, agentExited: true, boardExited: true }, 'fatal exit must follow owned child exit receipts');
    assert(events.includes('window destroyed') && events.includes('server closed') && events.includes('fd closed'));
    if (stubborn) { assert.equal(agent.signalCode, 'SIGKILL'); assert.equal(board.signalCode, 'SIGKILL'); }
    for (const process of [agent, board]) assert.throws(() => globalThis.process.kill(process.pid, 0), error => error.code === 'ESRCH');
  }

  // Execute the actual ensure/start and stopAll bodies, delaying launch either
  // before onChild or after it. A late resolved child must exit before Quit does.
  for (const stage of ['beforeChild', 'afterChild', 'failedSpawn']) {
    let release, created, board;
    const gate = new Promise(resolve => { release = resolve; });
    const observedChild = new Promise(resolve => { created = resolve; });
    const context = vm.createContext({ path, URL, macSpeech: { reset() {} }, app: { getPath: () => '/synthetic-profile' },
      barehandsEvaluation: true, activeUiUrl: 'http://127.0.0.1:1', barehandsStarting: null,
      barehandsHelper: null, barehandsRuntime: null, barehandsRenderWindow: null,
      agentRestartTimer: null, ownsLocalAgent: false, localAgent: null, staticServer: null, agentLogFd: null,
      clearInterval, setTimeout, clearTimeout, shutdownBudget: () => ({ supervisorMs: 2000 }),
      stopOwnedStartupHelper: process => stopOwnedStartupHelper(process, { graceMs: 60, killWaitMs: 1000 }),
      launchBarehands: async ({ onChild }) => {
        if (stage === 'beforeChild') await gate;
        if (stage === 'failedSpawn') {
          board = spawn('/jasper-synthetic-missing-executable', [], { env: {}, stdio: ['ignore', 'ignore', 'pipe'] });
          const failed = new Promise((_, reject) => board.once('error', reject)); onChild(board); created(); return failed;
        }
        board = await child(false); onChild(board); created();
        if (stage === 'afterChild') await gate;
        return { child: board, runtime: { token: 'synthetic' } };
      },
    });
    vm.runInContext(ensureBody + '\n' + body, context);
    const launch = vm.runInContext("ensureBarehandsHelper('/synthetic-app', '/synthetic-logs')", context);
    const rejected = assert.rejects(launch, stage === 'failedSpawn' ? /ENOENT/ : /shutting down/);
    if (stage !== 'beforeChild') await observedChild;
    if (stage === 'afterChild') release(); // resolved launch continuation is still pending.
    const stopping = vm.runInContext('stopAll()', context);
    if (stage === 'beforeChild') release();
    await Promise.all([stopping, rejected]);
    assert.equal(context.barehandsHelper, null); assert.equal(context.barehandsRuntime, null);
    assert.equal(context.barehandsStarting, null);
    if (board.pid) assert.throws(() => globalThis.process.kill(board.pid, 0), error => error.code === 'ESRCH');
    await assert.rejects(vm.runInContext("ensureBarehandsHelper('/synthetic-app', '/synthetic-logs')", context), /unavailable/);
  }
  // Unsettled startup is bounded and reports an unconfirmed stop, never success.
  {
    const context = vm.createContext({ app: {}, macSpeech: { reset() {} }, agentRestartTimer: null, clearInterval, setTimeout, clearTimeout,
      shutdownBudget: () => ({ supervisorMs: 10 }), barehandsStarting: new Promise(() => {}),
      ownsLocalAgent: false, localAgent: null, barehandsHelper: null, barehandsRenderWindow: null,
      staticServer: null, agentLogFd: null, stopOwnedStartupHelper });
    vm.runInContext(body, context);
    await assert.rejects(vm.runInContext('stopAll()', context), /startup did not settle/);
  }
} finally {
  await Promise.all(owned.map(async child => {
    if (child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGKILL'); await exited; }
  }));
}
// Normal Quit uses the same owned drain; duplicate requests share the promise.
const { createQuitHandler } = require('../desktop/quitLifecycle.cjs');
assert.match(source, /app\.on\('before-quit', createQuitHandler\(\{/);
for (const fails of [false, true]) {
  let finish, stops = 0, quits = 0, forced = 0, failures = 0;
  const gate = new Promise((resolve, reject) => { finish = fails ? reject : resolve; });
  const quit = createQuitHandler({ stop: () => { stops++; return gate; }, showStopping() {}, showFailure: () => failures++,
    chooseAfterFailure: async () => 'wait', quit: () => quits++, exit: () => forced++ });
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  const first = quit(event), second = quit(event);
  assert.equal(first, second); await Promise.resolve();
  assert.equal(stops, 1); assert.equal(quits, 0); assert.equal(prevented, 2);
  finish(fails ? new Error('synthetic missing exit receipt') : undefined); await first;
  assert.equal(quits, fails ? 0 : 1); assert.equal(failures, fails ? 1 : 0); assert.equal(forced, 0);
}
console.log('Actual Barehands stopAll + fatal handler waits for real owned child exits, escalates stubborn children, and closes resources before exit.');
