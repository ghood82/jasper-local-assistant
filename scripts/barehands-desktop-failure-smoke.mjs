import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const { installMainProcessFailures, isTransientNetworkError, transientNetworkDetails } = require('../desktop/mainProcessFailures.cjs');
const { openBarehandsRender } = require('../desktop/barehandsRenderWindow.cjs');
assert.equal(isTransientNetworkError({ code: 'ECONNRESET', syscall: 'read' }), true);
const dnsFailure = Object.assign(new Error('getaddrinfo ENOTFOUND private-host.invalid'), { errno: -3008, code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'private-host.invalid' });
const socketReset = Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
const socketTimeout = Object.assign(new Error('Socket timed out'), { code: 'ETIMEDOUT' });
for (const error of [dnsFailure, socketReset, socketTimeout, new TypeError('fetch failed', { cause: dnsFailure }), new Error('request failed', { cause: new TypeError('fetch failed', { cause: socketReset }) })]) assert.equal(isTransientNetworkError(error), true);
assert.deepEqual(transientNetworkDetails(new TypeError('fetch failed', { cause: dnsFailure })), { code: 'ENOTFOUND', syscall: 'getaddrinfo' });
assert.doesNotMatch(JSON.stringify(transientNetworkDetails(dnsFailure)), /private-host|errno|message/);
const cycle = new Error('cycle'); cycle.cause = cycle;
const inaccessibleCause = { get cause() { throw new Error('unreadable cause'); } };
const inaccessibleCode = { get code() { throw new Error('unreadable code'); } };
for (const error of [new Error('ETIMEDOUT in storage'), new Error('getaddrinfo ENOTFOUND'), { code: 'EIO', syscall: 'read', cause: dnsFailure },
  { code: 'ETIMEDOUT', syscall: 'open', cause: dnsFailure }, { code: 'ENOTFOUND', syscall: 'stat' }, { code: 'ENOTFOUND' },
  { syscall: 'fsync', cause: dnsFailure }, cycle, inaccessibleCause, inaccessibleCode, null, 'ECONNRESET']) assert.equal(isTransientNetworkError(error), false);
let nested = dnsFailure;
for (let depth = 0; depth < 7; depth++) nested = new Error('wrapper', { cause: nested });
assert.equal(isTransientNetworkError(nested), true);
assert.equal(isTransientNetworkError(new Error('wrapper beyond bound', { cause: nested })), false);
for (const failShutdown of [false, true]) {
  const process = new EventEmitter(); const events = [];
  installMainProcessFailures({ process, isTransient: error => error?.code === 'ECONNRESET', logTransient: () => events.push('transient'),
    logFatal: () => events.push('fatal'), showError: () => events.push('dialog'), shutdown: () => { events.push('shutdown'); if (failShutdown) throw new Error('fixture'); }, exit: code => events.push(code) });
  process.emit('uncaughtException', { code: 'ECONNRESET' }); assert.deepEqual(events, ['transient']);
  process.emit('unhandledRejection', new Error('Unknown storage failure'));
  process.emit('uncaughtException', new Error('Second unknown failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['transient', 'fatal', 'shutdown', 'dialog', 1]);
}
{
  const process = new EventEmitter(); let exits = 0;
  installMainProcessFailures({ process, isTransient: () => false, logTransient() {}, logFatal() {}, showError() {}, shutdown: () => new Promise(() => {}), exit: () => exits++, timeoutMs: 10 });
  process.emit('uncaughtException', new Error('fixture'));
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(exits, 1);
}

// Execute the actual main.cjs registration and the actual failure module, with
// synthetic process/dialog/drain and deterministic timers. Never load Electron.
const mainText = readFileSync(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
const source = ts.createSourceFile('main.cjs', mainText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
const registrations = source.statements.filter(statement => ts.isExpressionStatement(statement) && ts.isCallExpression(statement.expression)
  && ts.isIdentifier(statement.expression.expression) && statement.expression.expression.text === 'installMainProcessFailures');
assert.equal(registrations.length, 1, 'main must install one fatal failure handler');
const failureText = readFileSync(new URL('../desktop/mainProcessFailures.cjs', import.meta.url), 'utf8');
for (const dialogResult of ['pending', 'rejected']) for (const completion of ['drain', 'deadline']) {
  const events = []; const timers = []; const process = new EventEmitter();
  const fixtureModule = { exports: {} };
  vm.runInNewContext(failureText, {
    module: fixtureModule,
    setTimeout: (callback, milliseconds) => { const timer = { callback, milliseconds, cleared: false }; timers.push(timer); return timer; },
    clearTimeout: timer => { timer.cleared = true; },
  });
  let finishDrain;
  const drain = new Promise(resolve => { finishDrain = resolve; });
  vm.runInNewContext(registrations[0].getText(source), {
    installMainProcessFailures: fixtureModule.exports.installMainProcessFailures,
    process, isTransientNetworkError, logTransientNetworkError: () => events.push('transient'),
    log: (message, details) => events.push(['log', message, details]),
    dialog: { showMessageBox: options => { events.push(['dialog', options]); return dialogResult === 'pending' ? new Promise(() => {}) : Promise.reject(new Error('Synthetic dialog failure')); } },
    stopAll: () => { events.push('shutdown'); return drain; },
    app: { exit: code => events.push(['exit', code]) }, shutdownBudget: () => ({ supervisorMs: 123 }),
  });
  process.emit('unhandledRejection', new TypeError('fetch failed', { cause: dnsFailure }));
  assert.deepEqual(events, ['transient']);
  process.emit('unhandledRejection', inaccessibleCode);
  process.emit('uncaughtException', new Error('second unknown failure'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(events.filter(value => Array.isArray(value) && value[0] === 'dialog').length, 1);
  assert.equal(events.filter(value => value === 'shutdown').length, 1);
  assert.equal(events.some(value => Array.isArray(value) && value[0] === 'exit'), false);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].milliseconds, 10123, 'fatal ceiling must include the real main callsite supervisor budget');
  assert.equal(events.find(value => Array.isArray(value) && value[0] === 'log')[2].code, 'UNKNOWN');
  const options = events.find(value => Array.isArray(value) && value[0] === 'dialog')[1];
  assert.equal(options.title, 'Jasper must close');
  assert.deepEqual(Array.from(options.buttons), ['OK']);
  assert.doesNotMatch(JSON.stringify(options), /private-host|unreadable code|fetch failed/);
  if (completion === 'deadline') timers[0].callback();
  finishDrain();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events.filter(value => Array.isArray(value) && value[0] === 'exit'), [['exit', 1]]);
  assert.equal(timers[0].cleared, true);
}
const records = {};
class WindowFixture {
  constructor(options) {
    records.options = options; this.webContents = new EventEmitter();
    this.webContents.session = { setPermissionRequestHandler: fn => records.permission = fn, setPermissionCheckHandler: fn => records.check = fn,
      webRequest: { onBeforeRequest: fn => records.request = fn } };
    this.webContents.setWindowOpenHandler = fn => records.open = fn;
  }
  async loadURL(url) { records.url = url; }
  show() {} focus() {} destroy() { records.destroyed = true; } isDestroyed() { return false; }
}
const window = await openBarehandsRender({ BrowserWindow: WindowFixture, runtime: { apiUrl: 'http://127.0.0.1:43196', token: 'synthetic-token' } });
assert.equal(records.options.webPreferences.sandbox, true);
assert(!records.options.webPreferences.partition.startsWith('persist:'));
assert.equal(records.options.webPreferences.preload, undefined);
assert.equal(records.check(), false);
records.permission(null, 'media', allowed => assert.equal(allowed, false));
records.request({ url: 'https://external.invalid/token' }, result => assert.equal(result.cancel, true));
records.request({ url: 'http://127.0.0.1:43196/state' }, result => assert.equal(result.cancel, false));
assert.equal(records.open().action, 'deny');
let prevented = false; window.webContents.emit('will-navigate', { preventDefault: () => { prevented = true; } }); assert(prevented);
assert(records.url.includes('#api=') && records.url.includes('token='));
console.log('Barehands fatal shutdown and owned render-window boundaries passed.');
