import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';
import nativeSpeech from '../desktop/nativeMacSpeech.cjs';

const id = '00000000-0000-4000-8000-000000000001';
const next = '00000000-0000-4000-8000-000000000002';
const children = [], messages = [];
const bridge = nativeSpeech.createMacSpeech({
  directory: '/fixture',
  spawnHelper(command, args, options) {
    assert.equal(command, '/fixture/jasper-mac-speech');
    assert.deepEqual(args, ['--listen']);
    assert.equal(options.shell, undefined);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), kill() { this.stopped = true; },
    });
    children.push(child);
    return child;
  },
});
const notify = message => messages.push(message);
assert.throws(() => bridge.start(id, notify), /Click Start/);
assert.equal(children.length, 0);
bridge.enable();
assert.throws(() => bridge.start('/wrong', notify), /Invalid/);
bridge.start(id, notify);
children[0].stdout.write('{"type":"rea');
children[0].stdout.write('dy","text":""}\n{"type":"partial","text":"fixt');
children[0].stdout.write('ure"}\n');
assert.deepEqual(messages.map(event => event.type), ['ready', 'partial']);
bridge.start(next, notify);
assert.equal(children[0].stopped, true);
bridge.stop(id);
assert.equal(children[1].stopped, undefined);
children[0].stdout.write('{"type":"final","text":"stale"}\n');
assert.equal(messages.length, 2);
children[1].stdout.write('{"type":"unsafe","text":""}\n');
assert.equal(children[1].stopped, true);
assert.equal(messages.at(-1).type, 'error');
bridge.start(id, notify);
bridge.reset(); // navigation, window close, renderer crash, app quit
assert.equal(children[2].stopped, true);
assert.throws(() => bridge.start(next, notify), /Click Start/);

const preload = await readFile(new URL('../desktop/preload.cjs', import.meta.url), 'utf8');
let exposed;
const invokes = [];
const nativeListeners = new EventEmitter();
const gesture = { isActive: false };
const ipc = Object.assign(nativeListeners, { invoke: async (...args) => { invokes.push(args); return true; } });
runInNewContext(preload, {
  navigator: { userActivation: gesture }, process: { argv: ['--jasper-native-mac-voice'] },
  require: () => ({ contextBridge: { exposeInMainWorld: (_, api) => { exposed = api; } }, ipcRenderer: ipc }),
});
assert.equal(await exposed.enableMacVoice(), false);
assert.deepEqual(invokes, []);
gesture.isActive = true;
await exposed.enableMacVoice();
assert.deepEqual(invokes[0], ['jasper-mac-voice-enable']);

const { outputFiles } = await build({ entryPoints: ['services/nativeMacRecognition.ts'], bundle: true, write: false, format: 'esm' });
const module = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
globalThis.window = { jasperDesktop: exposed };
const recognition = new module.NativeMacRecognition();
const outputs = [];
recognition.onstart = () => outputs.push('ready');
recognition.onresult = event => outputs.push(event.results[0][0].transcript);
recognition.start();
const session = invokes.at(-1)[1];
nativeListeners.emit('jasper-mac-voice-event', null, { id: next, type: 'ready', text: '' });
nativeListeners.emit('jasper-mac-voice-event', null, { id: session, type: 'ready', text: '' });
nativeListeners.emit('jasper-mac-voice-event', null, { id: session, type: 'final', text: 'fixture words' });
recognition.abort();
nativeListeners.emit('jasper-mac-voice-event', null, { id: session, type: 'final', text: 'discarded' });
assert.deepEqual(outputs, ['ready', 'fixture words']);
assert.deepEqual(invokes.at(-1), ['jasper-mac-voice-stop', session]);
console.log('Native Mac Voice consent, helper ownership, and transcript transport passed.');
