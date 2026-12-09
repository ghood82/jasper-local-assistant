import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
// These pure lifecycle modules are the only production imports. Never load
// desktop/main.cjs: its top-level native/setup/update registration is not a fixture.
const { createQuitHandler } = require('../desktop/quitLifecycle.cjs');
const { ensureHelperWithRetry } = require('../desktop/helperStartup.cjs');
const { shutdownBudget } = require('../server/shutdownBudget.cjs');
const source = await fs.readFile(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
const ast = ts.createSourceFile('main.cjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
assert.equal(ast.parseDiagnostics.length, 0, 'Actual desktop main must parse');
const mainFunction = name => {
  const matches = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.equal(matches.length, 1, `Locate actual ${name}`);
  return matches[0];
};
function assertActualImport(binding, file) {
  assert(ast.statements.some(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(item =>
    ts.isObjectBindingPattern(item.name) && item.name.elements.some(element => element.name.getText(ast) === binding)
    && item.initializer && ts.isCallExpression(item.initializer) && item.initializer.expression.getText(ast) === 'require'
    && item.initializer.arguments[0]?.text === file)), `Actual main must import ${binding} from ${file}`);
}
assertActualImport('createQuitHandler', './quitLifecycle.cjs');
assertActualImport('ensureHelperWithRetry', './helperStartup.cjs');
const registrations = ast.statements.filter(node => ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
  && node.expression.expression.getText(ast) === 'app.on' && node.expression.arguments[0]?.text === 'before-quit');
assert.equal(registrations.length, 1, 'Locate the real before-quit registration');
assert.equal(registrations[0].expression.arguments[1]?.expression?.getText(ast), 'createQuitHandler', 'The actual registration must use the tested lifecycle');
const quitSource = [...['stopAll', 'showStoppingWindow', 'ensureLocalAgent', 'localAgentChildAlive', 'startAgentWatchdog'].map(mainFunction), ...registrations]
  .map(node => node.getText(ast)).join('\n');
// Execute the actual readiness registration and its guarded opening tail, without
// invoking unrelated menu, storage, updater or native initialization in start().
const startup = mainFunction('start').body.statements;
const readiness = startup.filter(node => ts.isVariableStatement(node) && node.declarationList.declarations.some(item =>
  item.name.getText(ast) === 'localAgentHealthy' && item.initializer && ts.isAwaitExpression(item.initializer)
  && ts.isCallExpression(item.initializer.expression) && item.initializer.expression.expression.getText(ast) === 'ensureHelperWithRetry'));
assert.equal(readiness.length, 1, 'Locate the actual startup readiness call');
const startupSource = startup.slice(startup.indexOf(readiness[0])).map(node => node.getText(ast)).join('\n');
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({ choice = 0, stop = async () => {} } = {}) {
  const events = new Map();
  const state = { windows: [], quits: 0, exits: [], closes: 0, connections: 0, fds: [], stops: [], spawns: 0, dialogs: [], steps: [] };
  const app = { isQuitting: false, on: (name, fn) => events.set(name, fn), quit: () => state.quits++, exit: code => state.exits.push(code) };
  class BrowserWindow {
    constructor(options) { this.options = options; state.windows.push(this); }
    isDestroyed() { return Boolean(this.destroyed); }
    destroy() { this.destroyed = true; }
    show() { this.visible = true; }
    async loadURL(url) { this.html = decodeURIComponent(url.split(',').slice(1).join(',')); }
  }
  const sandbox = {
    app, BrowserWindow, createQuitHandler, ensureHelperWithRetry, shutdownBudget, barehandsStarting: null,
    require: name => { throw new Error(`Unexpected production module access in read-only lifecycle fixture: ${name}`); },
    mainWindow: { isDestroyed: () => false, setEnabled: enabled => { state.dashboardEnabled = enabled; } },
    stoppingWindow: null, setupWindow: null,
    localAgent: { id: 'local', exitCode: null, signalCode: null }, ownsLocalAgent: true,
    intentionalAgentStops: new WeakSet(),
    barehandsHelper: { id: 'barehands', exitCode: null, signalCode: null },
    barehandsRenderWindow: { isDestroyed: () => false, destroy: () => { state.barehandsDestroyed = true; } },
    stopOwnedStartupHelper: async child => { state.stops.push(child?.id ?? null); return stop(child); },
    staticServer: { close: () => state.closes++, closeAllConnections: () => state.connections++ },
    agentLogFd: 42, fs: { closeSync: fd => state.fds.push(fd) },
    dialog: { showMessageBox: async (...args) => { state.dialogs.push(args.at(-1)); return { response: choice }; } },
    agentRestartTimer: 1, agentWatchdogInFlight: false, agentWatchdogResumeAt: 0, agentRestartFailures: 0,
    agentRecovery: { canAttempt: () => true, healthy: () => {} },
    macSpeech: { reset: () => { state.speechStopped = true; } },
    readinessReporter: { reject() {}, last: () => null }, readinessDiagnostics: { recovery: () => 'Synthetic recovery guidance' },
    releaseIdentity: { identityFailureCause: () => null }, agentIdentityFailureReason: null,
    recordAgentRestartFailure: () => { state.restartFailure = true; },
    activeAgentPort: 1, agentLogPath: '/synthetic/helper.log', HOST: '127.0.0.1',
    log() {}, setInterval: fn => { state.watchdog = fn; return 1; }, clearInterval() {},
    isAgentHealthy: async () => false, waitForAgentHealth: async () => false,
    spawnLocalAgent: () => { state.spawns++; return { id: 'replacement', exitCode: null, signalCode: null }; },
    appRoot: '/synthetic', uiUrl: 'http://127.0.0.1:1/', uiPort: 1, logsDir: '/synthetic',
    setSetupStep: (...step) => state.steps.push(step), createWindow: async () => { state.dashboard = true; },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(quitSource, context);
  return { state, context, runReadiness: () => vm.runInContext(`(async () => {${startupSource}\n})()`, context),
    quit: () => { let prevented = false; const pending = events.get('before-quit')({ preventDefault: () => { prevented = true; } }); return { pending, prevented }; } };
}

// Either child may fail first. Neither cleanup nor the failure choice may run
// until the other child settles; Promise.all would fail these assertions.
for (const firstId of ['local', 'barehands']) for (const choice of [0, 1]) {
  const gates = { local: deferred(), barehands: deferred() };
  const f = fixture({ choice, stop: child => gates[child.id].promise });
  const first = f.quit(); const duplicate = f.quit();
  assert.equal(first.pending, duplicate.pending);
  assert.equal(first.prevented, true);
  assert.match(f.state.windows[0].html, /Stopping Jasper/);
  assert.equal(f.state.windows[0].visible, true);
  assert.equal(f.state.windows[0].options.webPreferences.sandbox, true);
  assert.equal(f.state.dashboardEnabled, false);
  assert.deepEqual(f.state.exits, []);
  await tick();
  assert.deepEqual(f.state.stops, ['local', 'barehands']);
  assert.equal(f.state.speechStopped, true);
  gates[firstId].reject(new Error('Synthetic child stop rejection'));
  await tick();
  assert.equal(f.state.closes, 0);
  assert.deepEqual(f.state.fds, []);
  assert.equal(f.state.barehandsDestroyed, undefined);
  assert.deepEqual(f.state.dialogs, []);
  assert.deepEqual(f.state.exits, []);
  gates[firstId === 'local' ? 'barehands' : 'local'].resolve();
  await first.pending;
  assert.equal(f.state.closes, 1); assert.equal(f.state.connections, 1); assert.deepEqual(f.state.fds, [42]);
  assert.equal(f.state.barehandsDestroyed, true);
  assert.equal(f.state.windows.length, 1);
  assert.match(f.state.windows[0].html, /could not finish stopping/);
  assert.deepEqual(Array.from(f.state.dialogs[0].buttons), ['Keep open', 'Quit anyway']);
  assert.equal(f.state.dialogs[0].defaultId, 0);
  assert.equal(f.state.dialogs[0].cancelId, 0);
  assert.match(f.state.dialogs[0].detail, /Accepted work may be incomplete/);
  assert.match(f.state.dialogs[0].detail, /Do not reopen Jasper until the existing helper has stopped/);
  assert.equal(await vm.runInContext("ensureLocalAgent('', '', 0, '')", f.context), false);
  vm.runInContext("startAgentWatchdog('', '', 0, '')", f.context);
  await f.state.watchdog();
  assert.equal(f.state.spawns, 0);
  assert.deepEqual(f.state.exits, choice === 1 ? [0] : []);
  assert.equal(f.state.quits, 0);
  if (choice === 1) assert.equal(f.quit().prevented, false);
}
const successfulGate = deferred();
const success = fixture({ stop: child => child.id === 'barehands' ? successfulGate.promise : Promise.resolve() });
const pending = success.quit().pending;
await tick();
assert.equal(success.state.quits, 0); assert.equal(success.state.closes, 0);
successfulGate.resolve();
await pending;
assert.equal(success.state.quits, 1);
assert.equal(success.state.windows[0].destroyed, true);
assert.equal(success.quit().prevented, false);
assert.deepEqual(success.state.stops, ['local', 'barehands']);
assert.deepEqual(success.state.exits, []);

// Preserve the integrated recovery guards around actual helper creation.
const live = fixture();
live.context.localAgent.killed = true;
await vm.runInContext("ensureLocalAgent('', '', 0, '')", live.context);
assert.equal(live.state.spawns, 0, 'A sent signal is not permission for a second writer');
const health = deferred();
live.context.isAgentHealthy = () => health.promise;
vm.runInContext("startAgentWatchdog('', '', 0, '')", live.context);
const poll = live.state.watchdog();
live.context.app.isQuitting = true;
health.resolve(false); await poll;
assert.equal(live.state.spawns, 0, 'Post-await watchdog guard must retain shutdown ownership');

for (const responses of [[false, true], [false]]) {
  const f = fixture({ choice: responses.length === 1 ? 1 : 0 });
  const remaining = [...responses];
  f.context.ensureLocalAgent = async () => remaining.shift();
  f.context.startAgentWatchdog = () => { f.state.startedWatchdog = true; };
  await f.runReadiness();
  assert.equal(Boolean(f.state.dashboard), responses.length === 2);
  assert.equal(Boolean(f.state.startedWatchdog), responses.length === 2);
  assert.equal(f.state.quits, responses.length === 1 ? 1 : 0);
  assert.deepEqual(f.state.stops, responses.length === 2 ? ['local'] : []);
  assert.deepEqual(Array.from(f.state.dialogs[0].buttons), ['Retry', 'Quit']);
}
const interrupted = fixture();
interrupted.context.ensureLocalAgent = async () => { interrupted.context.app.isQuitting = true; return true; };
interrupted.context.startAgentWatchdog = () => { interrupted.state.startedWatchdog = true; };
await interrupted.runReadiness();
assert.equal(interrupted.state.dashboard, undefined);
assert.equal(interrupted.state.startedWatchdog, undefined);
assert.throws(() => vm.runInContext("require('./barehandsLauncher.cjs')", interrupted.context), /Unexpected production module access/, 'Unexpected modules must fail closed');
console.log('Actual integrated desktop lifecycle passed: both-child settlement, cleanup after either failure, visible progress, explicit Quit anyway/default Keep open, readiness and no second writer.');
