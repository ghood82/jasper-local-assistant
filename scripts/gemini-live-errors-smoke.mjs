import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as errors from '../utils/geminiLiveErrors.js';

const refused = 'models/gemini-3.1-flash-live-preview is not found for this API version, or is not supported for bidiGenerateContent';
for (const message of [refused, 'Permission denied for model gemini-3.1-flash-live-preview', 'You do not have access to this model']) {
  assert(errors.isGeminiLiveModelUnavailableError(new Error(message)));
}
for (const message of ['', 'operation not supported', 'service unavailable', 'internal error',
  'Invalid API key for model gemini-3.1-flash-live-preview', 'gemini model quota unavailable',
  'Network error: model not found', 'model timeout', 'authentication: permission denied for model']) {
  assert.equal(errors.isGeminiLiveModelUnavailableError(message), false, message);
}
for (const message of ['Voice Schedar not supported for model gemini-3.1-flash-live-preview',
  'Tool calls not supported by model gemini-3.1-flash-live-preview',
  'Session resumption not supported by gemini-3.1-flash-live-preview',
  'Response modality AUDIO is not supported by model gemini-3.1-flash-live-preview',
  'Proactivity is not supported by model gemini-3.1-flash-live-preview',
  'Input transcription not enabled for model gemini-3.1-flash-live-preview']) {
  assert.equal(errors.isGeminiLiveModelUnavailableError(message), false, message);
}
assert.match(errors.buildGeminiLiveModelUnavailableMessage('gemini-live-31'), /manually choose Google Live 2.5/);
assert.match(errors.buildGeminiLiveModelUnavailableMessage('gemini-live-31'), /requires access.*saved voice choice unchanged/);
assert.doesNotMatch(errors.buildGeminiLiveModelUnavailableMessage('gemini-live'), /choose Google Live 2.5/);

// Source-shape fixtures: extract callback text and run it with replaced globals.
// These are not React-mounted App or complete SDK/wiring tests.
// No SDK, provider, helper, microphone or user profile is loaded by this harness.
function findOne(source, predicate) {
  const matches = [];
  function visit(node) { if (predicate(node)) matches.push(node); ts.forEachChild(node, visit); }
  visit(source);
  assert.equal(matches.length, 1, 'Expected one source function');
  return matches[0];
}
function compile(expression, context) {
  const code = ts.transpileModule(`module.exports = ${expression};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  return vm.runInNewContext(code, { module: {}, ...context }, { timeout: 1000 });
}
const source = ts.createSourceFile('jarvisService.ts', await fs.readFile('services/jarvisService.ts', 'utf8'), ts.ScriptTarget.Latest, true);
function callback(name, context) {
  const node = findOne(source, node => ts.isPropertyAssignment(node) && node.name.getText(source) === name);
  // A normal function permits a fake service as `this`; the body is unchanged.
  const arrow = node.initializer;
  return compile(`function (${arrow.parameters.map(p => p.getText(source)).join(',')}) ${arrow.body.getText(source)}`, context);
}
function method(name) {
  const node = findOne(source, node => ts.isMethodDeclaration(node) && node.name.getText(source) === name);
  return compile(`function (${node.parameters.map(p => p.getText(source)).join(',')}) ${node.body.getText(source)}`, {});
}
for (const [reason, code, recoverable, reductions] of [
  [refused, 1008, false, 0],
  ['operation not supported', 1008, true, 1],
  ['Tool calls not supported by model gemini-3.1-flash-live-preview', 1008, true, 1],
  ['Response modality AUDIO is not supported by model gemini-3.1-flash-live-preview', 1008, true, 1],
  ['Proactivity is not supported by model gemini-3.1-flash-live-preview', 1008, true, 1],
  ['Input transcription not enabled for model gemini-3.1-flash-live-preview', 1008, true, 1],
  ['internal error: service unavailable', 1011, true, 1],
]) {
  const notices = [], logs = [];
  let reduced = 0;
  const service = {
    isUnsupportedLiveOperationClose: method('isUnsupportedLiveOperationClose'),
    isProviderInternalClose: method('isProviderInternalClose'),
    noteProviderClose: () => 1000,
    reduceLiveSetupForProviderClose: () => { reduced++; },
    liveSetupLabel: () => 'fixture', expectedServerCloseMessage: '', disconnectExpected: false,
    isAssistantAudioActive: () => false, assistantAudioHoldUntil: 0,
  };
  callback('onclose', { ...errors, isCurrentConnection: () => true, sessionMode: 'active',
    onLog: message => logs.push(message), notifyDisconnect: info => notices.push(info),
  }).call(service, { reason, code, wasClean: false });
  assert.equal(notices.length, 1); assert.equal(notices[0].recoverable, recoverable);
  assert.equal(reduced, reductions); assert.equal(notices[0].closeReason, reason);
  if (!recoverable) assert(!logs.some(line => line.includes('retrying')));
}
{
  const logs = [], notices = [];
  const onerror = callback('onerror', { ...errors, isCurrentConnection: () => true,
    onLog: message => logs.push(message), notifyDisconnect: info => notices.push(info) });
  onerror(new Error(refused));
  assert.match(logs[0], /^Google Live Model Error:/);
  assert.equal(notices[0].message, refused);
}

const app = ts.createSourceFile('App.tsx', await fs.readFile('App.tsx', 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const guidance = findOne(app, node => ts.isVariableDeclaration(node) && node.name.getText(app) === 'showGeminiLiveModelUnavailable');
for (const provider of ['gemini-live-31', 'gemini-live', 'openai-realtime']) {
  const refusals = [], diagnostics = [], states = [], state = { current: 'CONNECTING' }, blocked = { current: null };
  const notice = errors.getGeminiLiveModelUnavailableNotice(refused, provider);
  assert.equal(Boolean(notice), errors.isGeminiVoiceProvider(provider));
  assert.equal(errors.getGeminiLiveModelUnavailableNotice('Network error', provider), null);
  assert.equal(errors.isGeminiLiveModelUnavailableNotice(notice), Boolean(notice));
  const show = compile(guidance.initializer.getText(app), { ...errors,
    refusedVoiceProviderRef: blocked, addLog: () => {},
    recordJasperDiagnostic: (event, details) => diagnostics.push({ event, details }),
    setRefusedVoiceProvider: value => refusals.push(value), connectionStateRef: state,
    ConnectionState: { DISCONNECTED: 'DISCONNECTED' }, setConnectionState: value => states.push(value) });
  assert.equal(show('Network error', provider), false);
  const handled = show(new Error(refused), provider);
  assert.equal(handled, provider.startsWith('gemini-live'));
  if (handled) {
    assert.equal(state.current, 'DISCONNECTED'); assert.deepEqual(states, ['DISCONNECTED']);
    assert.equal(blocked.current, provider);
    assert.deepEqual(refusals, [provider]);
    assert.deepEqual(diagnostics.map(entry => Object.keys(entry.details).sort()), [['classifierVersion', 'modelRefused', 'provider'], ['classifierVersion', 'modelRefused', 'provider']]);
    assert.deepEqual(diagnostics.map(entry => entry.details.modelRefused), [false, true]);
    assert(!JSON.stringify(diagnostics).includes(refused));
  } else { assert.equal(refusals.length, 0); assert.equal(diagnostics.length, 0); }
}
// Source-shape blocked entry fixtures report refusal without starting a provider until an explicit choice.
const declaration = name => findOne(app, node => ts.isVariableDeclaration(node) && node.name.getText(app) === name).initializer.getText(app);
const blocked = { current: 'gemini-live-31' }, provider = { current: 'gemini-live-31' };
const blockedLogs = [], blockedDiagnostics = [];
const context = { refusedVoiceProviderRef: blocked, voiceProviderRef: provider,
  addLog: message => blockedLogs.push(message), recordJasperDiagnostic: (event, data) => blockedDiagnostics.push({ event, data }) };
assert.equal(await compile(declaration('startWakeListener'), context)(), false);
assert.equal(await compile(declaration('initializeJarvis'), context)(), false);
assert.equal(blockedLogs.length, 2);
assert.deepEqual(blockedDiagnostics.map(item => item.data.entry), ['wake', 'active']);
const canArm = compile(declaration('canArmOrbModeWakeListener'), { ...context,
  connectionStateRef: {current: 'DISCONNECTED'}, ConnectionState: { DISCONNECTED: 'DISCONNECTED' },
  wakeSession: { isRunning: () => false }, meetingRecorder: { isRecordingRef: { current: false } },
  callAssistActiveRef: { current: false }, returningToWakeRef: { current: false },
});
assert.equal(canArm(), false);
let wakeStarts = 0; let refusalState = blocked.current;
let visual = { type: 'info', info: { title: 'Other content' } };
const unrelated = visual;
const clear = compile(declaration('clearGeminiLiveRefusalNotice'), { ...errors, refusedVoiceProviderRef: blocked,
  setRefusedVoiceProvider: value => { refusalState = value; }, setVisualData: update => { visual = update(visual); },
});
clear('gemini-live');
assert.equal(blocked.current, 'gemini-live-31', 'Old provider success cannot clear a newer refusal');
clear('gemini-live-31');
assert.equal(blocked.current, null); assert.equal(refusalState, null); assert.equal(visual, unrelated);
visual = errors.getGeminiLiveModelUnavailableNotice(refused, 'gemini-live-31');
blocked.current = 'gemini-live-31'; clear(); assert.equal(visual.type, 'none');
blocked.current = 'gemini-live-31';
const select = compile(declaration('handleVoiceProviderChange'), { ...context,
  isSimpleOrbModeRef: { current: true }, voiceProviderSwitchRequestRef: { current: 0 }, serviceRef: { current: {} }, persistVoiceProviderMode: () => {},
  startWakeListener: () => { wakeStarts++; }, clearGeminiLiveRefusalNotice: clear,
  voiceProviderDisplayLabel: value => value,
});
await select('gemini-live-31');
assert.equal(blocked.current, null); assert.equal(wakeStarts, 1); assert.equal(canArm(), true);
blocked.current = 'gemini-live'; await select('gemini-live-31');
assert.equal(wakeStarts, 1, 'An unrelated stale refusal cannot resume a microphone session');
for (const name of ['toggleWakeListener', 'handleOrbPrimaryAction', 'handleSetupStartVoice', 'handleSetupStartWake', 'handleVoiceProviderChange']) {
  assert.match(declaration(name), /clearGeminiLiveRefusalNotice\(\)/, `${name} clears stale guidance before an explicit action`);
}
assert.match(declaration('startWakeListener'), /markArmed\(wakeToken\);\s*clearGeminiLiveRefusalNotice\(voiceProvider\)/);
const orbVisible = compile(declaration('shouldShowVisualInOrbMode'), { ...errors, ORB_MODE_VISUAL_TYPES: new Set() });
assert.equal(orbVisible(errors.getGeminiLiveModelUnavailableNotice(refused, 'gemini-live-31')), true);
assert.equal(orbVisible({ type: 'info', info: { title: 'Unrelated info' } }), false);
console.log('Gemini model-refusal guidance and isolated source-shape provider-close/App callback fixtures passed (offline).');
