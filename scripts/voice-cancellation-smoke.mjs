import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-voice-cancellation-'));
const output = path.join(root, 'voice.cjs');
const contexts = [];
const unhandled = [];
const onUnhandled = error => unhandled.push(error);
process.on('unhandledRejection', onUnhandled);

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

class AudioContextMock {
  constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; contexts.push(this); }
  createAnalyser() { return { connect() {}, disconnect() {}, frequencyBinCount: 32, getByteFrequencyData(data) { data.fill(0); } }; }
  createGain() { return { connect() {}, disconnect() {}, gain: { value: 1 } }; }
  async close() { this.state = 'closed'; }
}

function microphone() {
  const track = { enabled: true, stops: 0, stop() { this.stops++; this.enabled = false; } };
  return { track, stream: { getTracks: () => [track], getAudioTracks: () => [track] } };
}

async function until(condition) {
  for (let i = 0; !condition() && i < 100; i++) await new Promise(resolve => setImmediate(resolve));
  assert(condition(), 'expected async startup milestone');
}

try {
  await build({
    stdin: { contents: "export { JarvisService } from './services/jarvisService'; export { LazyJarvisService } from './services/lazyJarvisService';", resolveDir: process.cwd() },
    outfile: output, bundle: true, platform: 'node', format: 'cjs', define: { 'process.env': '{}' },
    plugins: [{ name: 'controlled-provider', setup(builder) {
      builder.onResolve({ filter: /^@google\/genai$/ }, () => ({ path: 'google', namespace: 'fake' }));
      builder.onLoad({ filter: /.*/, namespace: 'fake' }, () => ({ contents: `
        export const Type = new Proxy({}, { get: (_, property) => String(property) });
        export const Modality = { AUDIO: 'AUDIO' };
        export class GoogleGenAI { constructor() { this.live = { connect: args => globalThis.__providerConnect(args) }; } }
      ` }));
    } }],
  });
  globalThis.window = { AudioContext: AudioContextMock, setTimeout, clearTimeout };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  let micRequests = [];
  let providerRequests = [];
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: {
    getUserMedia() { const request = deferred(); micRequests.push(request); return request.promise; },
  } } });
  globalThis.__providerConnect = args => { const request = { ...deferred(), args }; providerRequests.push(request); return request.promise; };
  const { JarvisService, LazyJarvisService } = require(output);
  const connect = service => service.connect('fake-test-key', 'Puck', null, () => {}, async () => ({ ok: true }), () => {})
    .then(value => ({ value }), error => ({ error }));

  for (const Service of [JarvisService, LazyJarvisService]) {
    micRequests = []; providerRequests = [];
    const service = new Service();
    const pending = connect(service);
    await until(() => micRequests.length === 1);
    await service.disconnect('Stop during microphone permission');
    const mic = microphone();
    micRequests[0].resolve(mic.stream);
    await until(() => mic.track.stops > 0 || providerRequests.length > 0);
    assert.equal(providerRequests.length, 0, 'Stop must prevent provider startup');
    assert((await pending).error);
    assert.equal(mic.track.stops, 1, 'late microphone must stop without waiting for provider setup');
    assert.equal(providerRequests.length, 0, 'Stop must prevent the provider connection');
    assert(contexts.every(context => context.state === 'closed'));
  }

  micRequests = []; providerRequests = [];
  const service = new JarvisService();
  const immediate = connect(service);
  await service.disconnect('Stop during initial cleanup');
  assert((await immediate).error);
  assert.equal(micRequests.length, 0, 'Stop must also cancel before microphone acquisition starts');

  // Superseding a pending microphone must not let its eventual rejection close the new session.
  const old = connect(service);
  await until(() => micRequests.length === 1);
  const current = connect(service);
  await until(() => micRequests.length === 2);
  const currentMic = microphone();
  micRequests[1].resolve(currentMic.stream);
  await until(() => providerRequests.length === 1);
  micRequests[0].reject(new Error('Old permission request rejected'));
  assert((await old).error);
  assert.equal(currentMic.track.stops, 0);
  providerRequests[0].resolve({ close() {} });
  assert((await current).value);
  await service.disconnect();
  assert.equal(currentMic.track.stops, 1);

  micRequests = []; providerRequests = [];
  const lateProvider = connect(service);
  await until(() => micRequests.length === 1);
  const lateMic = microphone();
  micRequests[0].resolve(lateMic.stream);
  await until(() => providerRequests.length === 1);
  await service.disconnect('Stop during provider setup');
  let sessionCloses = 0;
  providerRequests[0].resolve({ close() { sessionCloses++; } });
  assert((await lateProvider).error);
  assert.equal(sessionCloses, 1);
  assert.equal(lateMic.track.stops, 1);

  for (const synchronous of [false, true]) {
    micRequests = []; providerRequests = [];
    if (synchronous) globalThis.__providerConnect = () => { throw new Error('Provider startup failed synchronously'); };
    const failed = connect(service);
    await until(() => micRequests.length === 1);
    const mic = microphone();
    micRequests[0].resolve(mic.stream);
    if (!synchronous) {
      await until(() => providerRequests.length === 1);
      providerRequests[0].reject(new Error('Provider startup failed'));
    }
    assert((await failed).error);
    assert.equal(mic.track.stops, 1, 'provider failure must release the microphone');
    assert(contexts.every(context => context.state === 'closed'));
  }
  // Text/image parts may precede and interleave multiple native audio parts.
  for (const cancel of [false, true]) {
    micRequests = []; providerRequests = [];
    globalThis.__providerConnect = args => { const request = { ...deferred(), args }; providerRequests.push(request); return request.promise; };
    const audioService = new JarvisService(); const chunks = []; const gate = deferred(); const transcripts = [];
    audioService.playAudioResponse = async data => { chunks.push(data); if (chunks.length === 1) await gate.promise; };
    const pending = audioService.connect('fake-test-key', 'Puck', null, () => {}, async () => ({}), () => {}, undefined, (role, text) => transcripts.push({role, text}));
    await until(() => micRequests.length === 1); const mic = microphone(); micRequests[0].resolve(mic.stream);
    await until(() => providerRequests.length === 1); providerRequests[0].resolve({ close() {} }); await pending;
    const onmessage = providerRequests[0].args.callbacks.onmessage;
    const message = { serverContent: { outputTranscription: { text: 'Synthetic fixture answer.' }, modelTurn: { parts: [
      { text: 'do not duplicate this text' },
      { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'audio-one' } },
      { inlineData: { mimeType: 'image/png', data: 'not-audio' } },
      { inlineData: { data: 'audio-two' } },
    ] } } };
    const receiving = onmessage(message); await until(() => chunks.length === 1);
    assert.deepEqual(chunks, ['audio-one'], 'audio parts must be processed sequentially');
    if (cancel) await audioService.disconnect('Stop between multipart chunks');
    gate.resolve(); await receiving;
    assert.deepEqual(chunks, cancel ? ['audio-one'] : ['audio-one', 'audio-two']);
    assert.deepEqual(transcripts, [{role: 'assistant', text: 'Synthetic fixture answer.'}]);
    if (!cancel) {
      audioService.outputMuted = true; await onmessage(message);
      audioService.outputMuted = false; audioService.isElevenLabsMode = true; await onmessage({serverContent: {modelTurn: message.serverContent.modelTurn}});
      assert.deepEqual(chunks, ['audio-one', 'audio-two'], 'muted/hybrid output must not play native audio');
    }
    await audioService.disconnect(); assert.equal(mic.track.stops, 1);
  }
  // A caller-supplied stream (a stream answer's silent input) replaces the
  // microphone and stays the caller's to stop, on success and on failure.
  for (const providerFails of [false, true]) {
    micRequests = []; providerRequests = [];
    const supplied = new JarvisService(); const input = microphone();
    const pending = supplied.connect('fake-test-key', 'Puck', null, () => {}, async () => ({}), () => {}, undefined, undefined, undefined, { mediaStream: input.stream })
      .then(value => ({ value }), error => ({ error }));
    await until(() => providerRequests.length === 1 || micRequests.length === 1);
    assert.equal(micRequests.length, 0, 'a caller-supplied stream must not open the microphone');
    if (providerFails) providerRequests[0].reject(new Error('Provider startup failed'));
    else providerRequests[0].resolve({ close() {} });
    assert.equal(Boolean((await pending).error), providerFails);
    await supplied.disconnect();
    assert.equal(input.track.stops, 0, 'the service never stops a caller-supplied stream');
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unhandled, [], 'provider rejection must not create an unhandled detached promise');
  console.log('Voice cancellation regression checks passed.');
} finally {
  process.off('unhandledRejection', onUnhandled);
  await fs.rm(root, { recursive: true, force: true });
}
