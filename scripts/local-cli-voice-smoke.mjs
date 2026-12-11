import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Exercise the real services. The helper and browser speech interfaces are fakes so the
// suite can run offline without a microphone, provider account, or access to a real Mac.
const bundle = await build({
  stdin: {
    contents: "export * from './services/localCliVoiceService.ts'; export * from './services/lazyLocalCliVoiceService.ts';",
    resolveDir: process.cwd(),
  },
  bundle: true, format: 'esm', platform: 'node', write: false,
  plugins: [{
    name: 'fixture-helper',
    setup(builder) {
      builder.onResolve({ filter: /\/computerAgent$/ }, () => ({ path: 'helper', namespace: 'fake' }));
      builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({
        contents: 'export const executeLocalAgentAction = (...args) => globalThis.fixtureHelper(...args)',
      }));
    },
  }],
});
const source = Buffer.from(bundle.outputFiles[0].contents).toString('base64');
const { LocalCliVoiceService, LazyLocalCliVoiceService } = await import('data:text/javascript;base64,' + source);
const recognizers = [];
const utterances = [];
class Recognition {
  constructor() { recognizers.push(this); }
  start() { if (Recognition.failStart) throw new Error('cannot start'); }
  abort() { this.aborted = true; }
}
class Utterance {
  constructor(text) { this.text = text; }
}
globalThis.window = {
  setTimeout, clearTimeout, setInterval, clearInterval,
  SpeechRecognition: Recognition, SpeechSynthesisUtterance: Utterance,
  speechSynthesis: { getVoices: () => [], speak: item => utterances.push(item), cancel() {} },
};
function fixture(Service = LocalCliVoiceService, options = {}, respondToTool) {
  const service = new Service();
  const events = { transcripts: [], disconnects: [], tools: [], ready: 0 };
  const connect = () => service.connect('', '', null, () => {}, async (tool, args, signal) => {
    events.tools.push({ tool, args });
    if (respondToTool) return respondToTool(signal);
    return 'Fixture result';
  }, info => events.disconnects.push(info), undefined, (...args) => events.transcripts.push(args), undefined,
  { ...options, onReady: () => events.ready++ });
  return { service, events, connect };
}
const next = () => new Promise(resolve => setImmediate(resolve));
const heard = text => ({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] });
let requests = [];
globalThis.fixtureHelper = async (...args) => { requests.push(args); return { text: 'Fixture answer' }; };

for (const Service of [LocalCliVoiceService, LazyLocalCliVoiceService]) {
  const { service, events, connect } = fixture(Service);
  const count = recognizers.length;
  const pending = connect();
  await next();
  assert.equal(recognizers.length, count + 1);
  assert.equal(events.ready, 0);
  assert.equal(service.sendTextCommand('test'), false);
  const lateStart = recognizers.at(-1).onstart;
  const cancelled = assert.rejects(pending, /cancelled/i);
  await service.disconnect();
  await cancelled;
  lateStart();
  assert.equal(events.ready, 0);
  assert.equal(events.disconnects.length, 0);
}

const offline = fixture();
delete window.SpeechRecognition;
await assert.rejects(offline.connect(), /unavailable.*⌘J/);
window.SpeechRecognition = Recognition;
Recognition.failStart = true;
await assert.rejects(offline.connect(), /could not open.*⌘J/);
Recognition.failStart = false;
assert.equal(offline.events.ready, 0);
for (const options of [{ audioSinkId: 'chosen-device' }, { mediaStream: {} }]) {
  await assert.rejects(fixture(LocalCliVoiceService, options).connect(), /default/);
}
const dead = fixture();
const begun = dead.connect();
recognizers.at(-1).onstart();
await begun;
const lateEnd = recognizers.at(-1).onend;
const priorCount = recognizers.length;
recognizers.at(-1).onerror({ error: 'network' });
lateEnd();
await new Promise(resolve => setTimeout(resolve, 300));
assert.equal(dead.events.disconnects.length, 1);
assert.equal(dead.events.disconnects[0].recoverable, false);
assert.equal(recognizers.length, priorCount);

for (const options of [{ wakeOnly: true }, { transcriptionOnly: true }]) {
  const { service, events, connect } = fixture(LocalCliVoiceService, options);
  const ready = connect();
  recognizers.at(-1).onstart();
  await ready;
  recognizers.at(-1).onresult(heard('volume up'));
  assert.deepEqual(events.transcripts, [['user', 'volume up']]);
  assert.equal(service.sendTextCommand('volume up'), false);
  assert.deepEqual(events.tools, []);
  assert.deepEqual(requests, []);
  await service.disconnect();
}

const { service, events, connect } = fixture();
const ready = connect();
const mic = recognizers.at(-1);
mic.onstart();
await ready;
let completeOldAnswer;
globalThis.fixtureHelper = () => new Promise(resolve => { completeOldAnswer = resolve; });
service.sendTextCommand('Initial question');
mic.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'actually' } }] });
completeOldAnswer({ text: '{"tool":"listTodos","args":{}}' });
await next();
assert.equal(events.tools.length, 0, 'new speech invalidates an older answer before the final transcript');
const lateResult = mic.onresult;
mic.onresult(heard('volume up'));
await next();
assert.deepEqual(events.tools, [{ tool: 'macControl', args: { command: 'volume_up' } }]);
assert.deepEqual(requests, []);
assert.equal(mic.aborted, true);
lateResult(heard('turn volume up'));
assert.equal(events.tools.length, 1);
const firstEnd = utterances.at(-1).onend;
service.speakScripted('Replacement');
firstEnd();
assert.equal(service.isAssistantAudioActive(), true);
utterances.at(-1).onend();
assert.equal(service.isAssistantAudioActive(), false);

// Spoken product questions work even when the model and helper are unavailable.
globalThis.fixtureHelper = async () => { throw new Error('Unexpected model call for a capability answer'); };
const capabilityVoice = fixture();
const capabilityReady = capabilityVoice.connect();
await next();
const capabilityMic = recognizers.at(-1);
capabilityMic.onstart();
await capabilityReady;
capabilityMic.onresult(heard('What can you do?'));
await next();
assert.match(utterances.at(-1).text, /Proactive Watch.*Habit Coach/);
await capabilityVoice.service.disconnect();

for (const directive of [
  { tool: 'files', args: { operation: 'write', confirmed: true } },
  { tool: 'memoryAction', args: { action: 'create_memory', query: 'test' } },
  { tool: 'memoryAction', args: { action: 'search_memories', query: 'test', confirmed: true } },
  { tool: 'macControl', args: { command: 'quit_app' } },
]) {
  globalThis.fixtureHelper = async () => ({ text: JSON.stringify(directive) });
  service.sendTextCommand('fixture question');
  await next();
  assert.equal(events.tools.length, 1);
}
globalThis.fixtureHelper = async () => ({ text: '{"tool":"listTodos","args":{"status":"open"}}' });
service.sendTextCommand('What is on my list?');
await next();
assert.deepEqual(events.tools[1], { tool: 'listTodos', args: { status: 'open' } });
let finish;
globalThis.fixtureHelper = () => new Promise(resolve => { finish = resolve; });
service.sendTextCommand('A question');
service.suppressGenericAssistantOutput(3000);
assert.equal(service.speakScripted('Direct response'), true);
finish({ text: '{"tool":"listTodos","args":{}}' });
await next();
assert.equal(events.tools.length, 2);
assert.equal(utterances.at(-1).text, 'Direct response');
await service.disconnect();
{
  const desktop = fixture();
  const startup = desktop.connect();
  recognizers.at(-1).onstart();
  await startup;
  for (const [phrase, tool, args] of [
    ['Navigate to the home screen', 'dashboard', { operation: 'navigate', view: 'overview' }],
    ['Open Codex and enter Review Q4', 'macControl', { command: 'codex_draft', text: 'Review Q4' }],
    ['Open Codex and type summarize the Q4 budget spreadsheet', 'macControl', { command: 'codex_draft', text: 'summarize the Q4 budget spreadsheet' }],
    ['Open Codex notes.docx', 'files', { operation: 'open', target: 'Codex notes.docx' }],
    ['Open the Codex document', 'files', { operation: 'open', target: 'Codex document' }],
    ['Open Documents/Budget.docx', 'files', { operation: 'open', target: 'Documents/Budget.docx' }],
    ['Change draft to ready in that Word document', 'files', { operation: 'edit', target: 'that Word document', findText: 'draft', replacement: 'ready' }],
  ]) {
    desktop.service.sendTextCommand(phrase);
    await next();
    assert.deepEqual(desktop.events.tools.at(-1), { tool, args }, phrase);
  }
  await desktop.service.disconnect();
}
for (const interrupt of ['disconnect', 'new question']) {
  let approval;
  const check = fixture(LocalCliVoiceService, {}, signal => {
    approval = signal;
    return new Promise(resolve => signal.addEventListener('abort', () => resolve('Web search canceled.'), { once: true }));
  });
  const connected = check.connect();
  recognizers.at(-1).onstart();
  await connected;
  globalThis.fixtureHelper = async () => ({ text: '{"tool":"performGoogleSearch","args":{"query":"fixture history"}}' });
  check.service.sendTextCommand('Search for fixture history');
  await next();
  assert.equal(approval.aborted, false);
  if (interrupt === 'disconnect') await check.service.disconnect();
  else recognizers.at(-1).onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: 'actually' } }] });
  assert.equal(approval.aborted, true);
  await check.service.disconnect();
}
console.log('Mac Voice startup, device, cancellation, echo, lookups, dashboard navigation, Codex and document commands passed.');
