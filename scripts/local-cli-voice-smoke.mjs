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
function fixture(Service = LocalCliVoiceService, options = {}) {
  const service = new Service();
  const events = { transcripts: [], disconnects: [], tools: [], ready: 0 };
  const connect = () => service.connect('', '', null, () => {}, async (tool, args) => {
    events.tools.push({ tool, args });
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
console.log('Mac Voice startup, device, cancellation, echo, and lookup checks passed.');
