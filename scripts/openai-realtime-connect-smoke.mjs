import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { isOpenAIRealtimeConnectCancelled } from '../utils/openAIRealtimeErrors.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-openai-connect-'));
const bundle = path.join(root, 'service.cjs');
const require = createRequire(import.meta.url);
const sessions = [];
const requests = [];
const logs = [];
const fallbacks = [];
const disconnects = [];
const tracks = [];
const contexts = [];
let resumeAudio = async () => {};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const until = async condition => {
  for (let i = 0; !condition() && i < 100; i++) await new Promise(resolve => setImmediate(resolve));
  assert(condition(), 'Expected connection milestone');
};
// Like MediaStreamTrack: stop() on an ended track is a no-op, and clone()
// returns an independent track with the same state.
const fakeTrack = () => ({ kind: 'audio', readyState: 'live', enabled: true, stops: 0, clones: [],
  stop() { if (this.readyState === 'live') this.stops++; this.readyState = 'ended'; },
  clone() { const copy = fakeTrack(); copy.readyState = this.readyState; copy.enabled = this.enabled; this.clones.push(copy); return copy; } });
const microphone = () => {
  const track = fakeTrack();
  tracks.push(track);
  return { getTracks: () => [track], getAudioTracks: () => [track] };
};
const refusal = model => new Error(`The model ${model} does not exist or you do not have access to it.`);
// Like the SDK (openaiRealtimeBase.js _onMessage), a server error sent over the
// data channel is emitted as an 'error' event carrying the parsed server event.
const serverErrorEvent = (message, code) => ({ type: 'error', error: { type: 'error', event_id: 'event_fixture', error: { type: 'invalid_request_error', ...(code ? { code } : {}), message } } });
let getMicrophone = async () => microphone();

try {
  await build({
    entryPoints: ['services/openAIRealtimeService.ts'], outfile: bundle,
    bundle: true, platform: 'node', format: 'cjs', define: { 'process.env': JSON.stringify({ OPENAI_REALTIME_FALLBACK_MODEL: 'invalid-fixture-model' }) },
    plugins: [{ name: 'offline-provider-boundaries', setup(builder) {
      builder.onResolve({ filter: /^@openai\/agents\/realtime$/ }, () => ({ path: 'realtime', namespace: 'mock' }));
      builder.onResolve({ filter: /utils\/computerAgent$/ }, () => ({ path: 'agent', namespace: 'mock' }));
      builder.onResolve({ filter: /^\.\/jarvisService$/ }, () => ({ path: 'jarvis', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path: name }) => ({ resolveDir: process.cwd(), contents: name === 'agent'
        ? 'export const executeLocalAgentAction = (...args) => globalThis.__mint(...args);'
        : name === 'jarvis' ? 'export const buildLiveSystemInstruction = () => "test"; export const GEMINI_LIVE_FUNCTION_DECLARATIONS = [{ name: "get_time", description: "fixture tool", parameters: { type: "OBJECT", properties: {} } }];'
        : `import { EventEmitter } from 'node:events';
           import { RealtimeSession as ActualRealtimeSession } from ${JSON.stringify(require.resolve('@openai/agents/realtime'))};
           export { RealtimeAgent, tool } from ${JSON.stringify(require.resolve('@openai/agents/realtime'))};
           export class OpenAIRealtimeWebRTC extends EventEmitter {
             constructor(options) { super(); this.options = options; this.connects = []; this.connectTrackStates = []; this.closes = 0; this.interrupts = 0; }
             async connect(args) { this.connects.push(args); this.connectTrackStates.push(this.options?.mediaStream?.getAudioTracks()[0]?.readyState); return globalThis.__sessionConnect(this); }
             // Like the SDK (openaiRealtimeWebRtc.js close()), stop the sender tracks taken from options.mediaStream.
             close() { this.closes++; this.options?.mediaStream?.getAudioTracks().forEach(track => track.stop()); }
             mute() {} sendEvent() {} interrupt() { this.interrupts++; }
           }
           export class RealtimeSession extends ActualRealtimeSession {
             constructor(agent, options) { super(agent, options); globalThis.__sessions.push(this); }
           }` }));
    } }],
  });
  globalThis.fetch = async () => { throw new Error('Network calls are forbidden in the offline SDK test'); };
  globalThis.__sessions = sessions;
  globalThis.__sessionConnect = async () => {};
  globalThis.__mint = (action, args) => {
    assert.equal(action, 'openai_realtime_client_secret');
    const pending = deferred(); requests.push({ ...pending, args }); return pending.promise;
  };
  globalThis.window = { localStorage: { getItem: () => null }, requestAnimationFrame: () => 1, cancelAnimationFrame() {} };
  globalThis.AudioContext = class {
    constructor() { this.state = 'running'; this.destination = {}; this.sources = 0; contexts.push(this); }
    resume() { return resumeAudio(this); }
    async close() { this.state = 'closed'; }
    createMediaStreamSource() { this.sources++; return { connect() {} }; }
    createMediaElementSource() { this.sources++; return { connect() {} }; }
    createGain() { return { gain: { value: 1 }, connect() {} }; }
    createAnalyser() { return { frequencyBinCount: 32, connect() {}, getFloatTimeDomainData() {}, getByteFrequencyData() {} }; }
  };
  globalThis.Audio = class { setAttribute() {} pause() {} load() {} };
  globalThis.MediaStream = class {
    constructor(list = []) { this.list = [...list]; }
    getTracks() { return [...this.list]; }
    getAudioTracks() { return this.list.filter(track => track.kind === 'audio'); }
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => getMicrophone() } } });
  const { OpenAIRealtimeService } = require(bundle);
  const connect = (service, extra = {}) => service.connect('', 'marin', null, message => logs.push(message), async () => ({}), info => disconnects.push(info), undefined, undefined, undefined, { onModelFallback: info => fallbacks.push(info), ...extra })
    .then(() => ({ ok: true }), error => ({ error }));
  const mintOk = (request, secret = 'ephemeral-test-only') => request.resolve({ clientSecret: secret, model: request.args.model });
  const reset = () => { disconnects.length = 0; fallbacks.length = 0; requests.length = 0; sessions.length = 0; logs.length = 0; tracks.length = 0; contexts.length = 0; resumeAudio = async () => {}; globalThis.__sessionConnect = async () => {}; getMicrophone = async () => microphone(); };

  {
    reset(); const service = new OpenAIRealtimeService(); const task = connect(service);
    await until(() => requests.length === 1);
    requests[0].reject(new Error('The model gpt-realtime-2.1 is currently unavailable, please try again later'));
    await until(() => requests.length === 2);
    mintOk(requests[1]); assert.equal((await task).ok, true);
    assert.deepEqual(fallbacks, [{ requestedModel: 'gpt-realtime-2.1', actualModel: 'gpt-realtime-2' }]);
    assert(logs.some(message => /started on rollback model gpt-realtime-2 because gpt-realtime-2.1 could not start this session/.test(message)));
    assert(!logs.some(message => /available to this.*account|account could not access/.test(message)));
    await service.disconnect('fixture complete');
  }

  for (const fallback of [false, true]) {
    reset(); const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1);
    assert.equal(requests[0].args.model, 'gpt-realtime-2.1');
    if (fallback) {
      requests[0].reject(refusal('gpt-realtime-2.1'));
      await until(() => requests.length === 2);
      assert.equal(requests[1].args.model, 'gpt-realtime-2');
    }
    mintOk(requests.at(-1)); assert.equal((await pending).ok, true);
    assert.deepEqual(sessions[0].transport.connects.map(item => item.model), [fallback ? 'gpt-realtime-2' : 'gpt-realtime-2.1']);
    assert.equal(sessions[0].transport.connects[0].initialSessionConfig.model, fallback ? 'gpt-realtime-2' : 'gpt-realtime-2.1');
    assert.equal(logs.some(message => message.includes('started on rollback model')), fallback);
    assert.deepEqual(fallbacks, fallback ? [{ requestedModel: 'gpt-realtime-2.1', actualModel: 'gpt-realtime-2' }] : []);
    assert.equal(logs.some(message => message.includes('invalid configured fallback model; using gpt-realtime-2')), fallback);
    assert(!logs.some(message => message.includes('ephemeral-test-only')));
    await service.disconnect(); assert.equal(tracks[0].stops, 1);
  }


  for (const fallback of [false, true]) {
    reset(); const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1);
    requests[0].reject(fallback ? refusal('gpt-realtime-2.1') : new Error('Invalid API key'));
    if (fallback) { await until(() => requests.length === 2); requests[1].reject(refusal('gpt-realtime-2')); }
    const failure = (await pending).error;
    assert(failure); assert.deepEqual(failure.attemptedModels, fallback ? ['gpt-realtime-2.1', 'gpt-realtime-2'] : ['gpt-realtime-2.1']); assert.equal(failure.usedFallback, fallback); assert.equal(requests.length, fallback ? 2 : 1);
    assert.equal(sessions.length, 0); assert.equal(tracks[0].stops, 1);
    await service.disconnect();
  }

  // A successful mint does not guarantee the WebRTC handshake accepts a model.
  // The SDK stops its sender tracks when the failed attempt closes, so the retry,
  // the input meter and a caller-supplied stream must keep a live microphone.
  for (const callerSupplied of [false, true]) {
    reset();
    let attempts = 0;
    globalThis.__sessionConnect = async () => { if (++attempts === 1) throw refusal('gpt-realtime-2.1'); };
    const service = new OpenAIRealtimeService(); const pending = connect(service, callerSupplied ? { mediaStream: microphone() } : {});
    await until(() => requests.length === 1); mintOk(requests[0]);
    await until(() => requests.length === 2);
    const oldSession = sessions[0];
    assert.equal(oldSession.transport.closes, 1);
    assert.equal(tracks.length, 1, 'fallback must reuse the acquired microphone');
    assert.equal(tracks[0].readyState, 'live', 'closing the failed attempt must not end the microphone');
    assert.deepEqual(disconnects, [], 'failed startup must not notify the UI to tear down fallback');
    mintOk(requests[1]); assert.equal((await pending).ok, true);
    oldSession.emit('error', refusal('gpt-realtime-2.1'));
    oldSession.transport.emit('connection_change', 'disconnected');
    assert.deepEqual(disconnects, [], 'late failed-session events cannot disconnect the replacement');
    assert.equal(service.isConnected, true);
    assert.equal(sessions.length, 2);
    assert.equal(sessions[1].transport.connects[0].model, 'gpt-realtime-2');
    assert.deepEqual(sessions[1].transport.connectTrackStates, ['live'], 'fallback attempt must send a live microphone track');
    assert.equal(fallbacks.length, 1);
    const sentTrack = sessions[1].transport.options.mediaStream.getAudioTracks()[0];
    service.setInputMuted(true); assert.equal(sentTrack.enabled, false, 'mute must reach the track the transport sends');
    service.setInputMuted(false); assert.equal(sentTrack.enabled, true);
    await service.disconnect();
    assert.equal(sessions[1].transport.closes, 1);
    assert.equal(tracks[0].stops, callerSupplied ? 0 : 1, callerSupplied ? 'a caller-supplied microphone must never be stopped' : 'an owned microphone is released on disconnect');
    assert(tracks[0].clones.every(track => track.readyState === 'ended'), 'per-attempt microphone copies are released on disconnect');
  }
  // Not every engine's clone() copies enabled (WebKit bug 282465), so a mute set
  // before connect must reach every attempt's copy without relying on clone().
  {
    reset();
    getMicrophone = async () => {
      const track = fakeTrack();
      track.clone = function clone() { const copy = fakeTrack(); this.clones.push(copy); return copy; };
      tracks.push(track);
      return { getTracks: () => [track], getAudioTracks: () => [track] };
    };
    let attempts = 0;
    globalThis.__sessionConnect = async () => { if (++attempts === 1) throw refusal('gpt-realtime-2.1'); };
    const service = new OpenAIRealtimeService();
    service.setInputMuted(true);
    const pending = connect(service);
    await until(() => requests.length === 1); mintOk(requests[0]);
    await until(() => requests.length === 2); mintOk(requests[1]);
    assert.equal((await pending).ok, true);
    assert.deepEqual(tracks[0].clones.map(track => track.enabled), [false, false], 'a mute set before connect must reach every attempt\'s microphone copy');
    await service.disconnect();
  }
  // A server error during the handshake, before connect() resolves, reaches the
  // client only as an 'error' event. When the SDK then rejects with its generic
  // close error, the server's reason must still drive model fallback.
  reset(); {
    let attempts = 0;
    globalThis.__sessionConnect = async transport => {
      if (++attempts > 1) return;
      transport.emit('error', serverErrorEvent('The model gpt-realtime-2.1 does not exist or you do not have access to it.'));
      throw new Error('Connection closed before session config was acknowledged');
    };
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    let settled = null; pending.then(result => { settled = result; });
    await until(() => requests.length === 1); mintOk(requests[0]);
    await until(() => requests.length === 2 || settled);
    assert.equal(requests.length, 2, `a model refusal sent during the handshake must reach fallback, got: ${settled?.error?.message}`);
    assert.equal(sessions[0].transport.closes, 1);
    assert.equal(tracks[0].readyState, 'live', 'closing the failed handshake must not end the microphone');
    mintOk(requests[1]); assert.equal((await pending).ok, true);
    assert.deepEqual(fallbacks, [{ requestedModel: 'gpt-realtime-2.1', actualModel: 'gpt-realtime-2' }]);
    assert.deepEqual(sessions[1].transport.connectTrackStates, ['live']);
    assert.deepEqual(disconnects, [], 'a failed handshake must not notify the UI to tear down fallback');
    await service.disconnect();
  }
  // The SDK resolves connect() anyway when its 5 s wait for the session config
  // ack times out. A rejected session config must fail the attempt rather than
  // report a session running on server defaults (no instructions or tools).
  reset(); {
    const ready = [];
    globalThis.__sessionConnect = async transport => {
      transport.emit('error', serverErrorEvent("Invalid value: 'xhigh'. Supported values are: 'low' and 'medium'."));
    };
    const service = new OpenAIRealtimeService(); const pending = connect(service, { onReady: () => ready.push(true) });
    await until(() => requests.length === 1); mintOk(requests[0]);
    const result = await pending;
    assert.match(String(result.error?.message), /Invalid value: 'xhigh'/, 'a handshake error must fail the attempt with the server reason');
    assert.equal(service.isConnected, false); assert.deepEqual(ready, []);
    assert.equal(requests.length, 1, 'a config error is not a model refusal and must not retry another model');
    assert.equal(sessions[0].transport.closes, 1);
    assert.equal(tracks[0].stops, 1, 'an owned microphone is released when the attempt fails');
    assert(tracks[0].clones.every(track => track.readyState === 'ended'), 'the failed attempt\'s microphone copy is released');
    assert.deepEqual(disconnects, []);
  }
  for (const failure of [refusal('gpt-realtime-2.1'), new Error('Invalid API key'), new Error('insufficient_quota'), new Error('network failed')]) {
    reset(); globalThis.__sessionConnect = async () => { throw failure; };
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1); mintOk(requests[0]);
    const shouldFallback = failure.message.includes('does not exist');
    if (shouldFallback) { await until(() => requests.length === 2); mintOk(requests[1]); }
    const result = await pending;
    assert(result.error);
    assert.equal(requests.length, shouldFallback ? 2 : 1, 'auth/quota/network errors must not retry another model');
    assert.equal(sessions.length, requests.length);
    assert(sessions.every(session => session.transport.closes === 1));
    assert.equal(tracks[0].stops, 1);
    assert.deepEqual(fallbacks, []);
    assert.deepEqual(result.error.attemptedModels, shouldFallback ? ['gpt-realtime-2.1', 'gpt-realtime-2'] : ['gpt-realtime-2.1']);
    await service.disconnect();
  }
  reset(); {
    const handshake = deferred(); globalThis.__sessionConnect = () => handshake.promise;
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1); mintOk(requests[0]);
    await until(() => sessions[0]?.transport.connects.length === 1);
    await service.disconnect('cancel first handshake'); handshake.reject(refusal('gpt-realtime-2.1'));
    assert(isOpenAIRealtimeConnectCancelled((await pending).error));
    assert.equal(requests.length, 1); assert.deepEqual(fallbacks, []);
    assert.equal(tracks[0].stops, 1);
  }

  // Stop while either mint is pending must never connect or claim success.

  for (const fallback of [false, true]) {
    reset(); const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1);
    if (fallback) { requests[0].reject(refusal('gpt-realtime-2.1')); await until(() => requests.length === 2); }
    await service.disconnect('cancel pending mint'); mintOk(requests.at(-1));
    assert(isOpenAIRealtimeConnectCancelled((await pending).error)); assert.equal(sessions.length, 0);
    assert(!logs.some(message => message.includes('started on rollback model')));
    assert.deepEqual(fallbacks, [], 'cancellation or alias must not emit fallback notice');
  }

  reset(); {
    const service = new OpenAIRealtimeService(); const old = connect(service);
    await until(() => requests.length === 1);
    const current = connect(service); await until(() => requests.length === 2);
    mintOk(requests[0], 'old-secret'); assert(isOpenAIRealtimeConnectCancelled((await old).error));
    assert.equal(sessions.length, 0, 'old mint must never construct or connect a newer session');
    assert.equal(tracks[1].stops, 0, 'old failure must not stop newer microphone');
    mintOk(requests[1], 'new-secret'); assert.equal((await current).ok, true);
    assert.equal(sessions[0].transport.connects[0].apiKey, 'new-secret'); await service.disconnect();
  }

  reset(); {
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1); await service.disconnect();
    requests[0].reject(refusal('gpt-realtime-2.1')); assert(isOpenAIRealtimeConnectCancelled((await pending).error));
    assert.equal(requests.length, 1, 'cancelled refusal must not retry');
  }

  reset(); {
    const mic = deferred(); getMicrophone = () => mic.promise;
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await new Promise(resolve => setImmediate(resolve)); await service.disconnect();
    mic.resolve(microphone()); assert(isOpenAIRealtimeConnectCancelled((await pending).error));
    assert.equal(tracks[0].stops, 1, 'late microphone must stop'); assert.equal(requests.length, 0);
  }

  reset(); {
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await service.disconnect('cancel initial cleanup'); assert(isOpenAIRealtimeConnectCancelled((await pending).error));
    assert.equal(requests.length, 0); assert.equal(tracks.length, 0);
  }
  reset(); {
    const handshake = deferred(); globalThis.__sessionConnect = () => handshake.promise;
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1);
    requests[0].reject(refusal('gpt-realtime-2.1')); await until(() => requests.length === 2);
    mintOk(requests[1]); await until(() => sessions[0]?.transport.connects.length === 1);
    await service.disconnect('cancel provider handshake'); handshake.resolve();
    assert(isOpenAIRealtimeConnectCancelled((await pending).error));
    assert(!logs.some(message => message.includes('started on rollback model')));
    assert.deepEqual(fallbacks, [], 'cancellation or alias must not emit fallback notice');
  }

  // A suspended browser AudioContext must not resume work into the new session.
  for (const delayedContextIndex of [0, 1]) {
    reset(); const gate = deferred();
    resumeAudio = context => contexts.indexOf(context) === delayedContextIndex ? gate.promise : Promise.resolve();
    const service = new OpenAIRealtimeService(); const old = connect(service);
    await until(() => contexts.length === delayedContextIndex + 1);
    const staleContext = contexts[delayedContextIndex];
    const current = connect(service); await until(() => requests.length === 1);
    gate.resolve(); assert(isOpenAIRealtimeConnectCancelled((await old).error));
    assert.equal(staleContext.sources, 0, 'stale resume must not rebuild meters');
    assert.equal(tracks[1].stops, 0);
    mintOk(requests[0]); assert.equal((await current).ok, true); await service.disconnect();
    assert(contexts.every(context => context.state === 'closed'));
  }
  // A provider alias is not evidence of fallback.
  reset(); {
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1);
    requests[0].resolve({ clientSecret: 'alias-fixture', model: 'gpt-realtime-2.1-2026-09-01' });
    assert.equal((await pending).ok, true);
    assert.equal(sessions[0].transport.connects[0].model, 'gpt-realtime-2.1-2026-09-01');
    assert(!logs.some(message => message.includes('started on rollback model')));
    assert.deepEqual(fallbacks, [], 'cancellation or alias must not emit fallback notice');
    await service.disconnect();
  }
  // A fallback mint echoing the selected model is not an actual rollback.
  reset(); {
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1); requests[0].reject(refusal('gpt-realtime-2.1'));
    await until(() => requests.length === 2);
    requests[1].resolve({ clientSecret: 'echo-fixture', model: 'gpt-realtime-2.1' });
    assert.equal((await pending).ok, true);
    assert.equal(sessions[0].transport.connects[0].model, 'gpt-realtime-2.1');
    assert.deepEqual(fallbacks, []);
    assert(!logs.some(message => message.includes('started on rollback model')));
    await service.disconnect();
  }
  // When the selected model is already the fallback, record exactly one attempt.
  reset(); {
    window.localStorage.getItem = key => key.includes('model') ? 'gpt-realtime-2' : null;
    const service = new OpenAIRealtimeService(); const pending = connect(service);
    await until(() => requests.length === 1);
    assert.equal(requests[0].args.model, 'gpt-realtime-2'); requests[0].reject(refusal('gpt-realtime-2'));
    const failure = (await pending).error;
    assert.deepEqual(failure.attemptedModels, ['gpt-realtime-2']); assert.equal(failure.usedFallback, false);
    assert.equal(requests.length, 1); window.localStorage.getItem = () => null;
  }
  // A server 'error' after connect is not by itself a lost session. Benign
  // races keep the session; anything else tears it down before the UI hears.
  const liveSession = async (extra = {}) => {
    const seen = { tools: [], transcripts: [], levels: [], atNotify: [] };
    const service = new OpenAIRealtimeService();
    const pending = service.connect('', 'marin', null, message => logs.push(message),
      async name => { seen.tools.push(name); return { ok: true }; },
      info => {
        const transport = sessions.at(-1).transport;
        disconnects.push(info);
        seen.atNotify.push({ closes: transport.closes, clone: transport.options.mediaStream.getAudioTracks()[0].readyState, lastLevel: seen.levels.at(-1) });
      },
      level => seen.levels.push(level), (role, text) => seen.transcripts.push([role, text]), undefined, extra)
      .then(() => ({ ok: true }), error => ({ error }));
    await until(() => requests.length === 1); mintOk(requests[0]);
    assert.equal((await pending).ok, true);
    const session = sessions.at(-1);
    return { service, session, transport: session.transport, clone: session.transport.options.mediaStream.getAudioTracks()[0], seen };
  };
  const userTurn = (itemId, transcript) => [{ type: 'message', itemId, role: 'user', status: 'completed', content: [{ type: 'input_audio', transcript }] }];
  const invokeTool = session => session.initialAgent.tools[0].invoke({ context: {} }, '{}');
  const tick = () => new Promise(resolve => setImmediate(resolve));

  for (const mode of ['active', 'callassist']) {
    reset();
    const callerStream = mode === 'callassist' ? microphone() : null;
    const { service, session, transport, clone, seen } = await liveSession(callerStream ? { transcriptionOnly: true, mediaStream: callerStream } : {});
    for (let i = 0; i < 3; i++) session.emit('error', serverErrorEvent('Cancellation failed: no active response found', 'response_cancel_not_active'));
    await tick();
    assert.deepEqual(disconnects, [], `${mode}: a benign server error must not disconnect the session`);
    assert.equal(service.isConnected, true);
    assert.equal(transport.closes, 0);
    assert.equal(clone.readyState, 'live');
    const benignLogs = logs.filter(message => message.includes('response_cancel_not_active'));
    assert.equal(benignLogs.length, 1, `${mode}: repeated benign errors are logged once per window, got ${benignLogs.length}`);
    assert(!benignLogs[0].includes('[object Object]') && benignLogs[0].includes('Cancellation failed'), 'the server reason must be readable');
    session.emit('history_updated', userTurn('user-before', 'still in the conversation'));
    assert.deepEqual(seen.transcripts, [['user', 'still in the conversation']]);
    if (mode === 'active') {
      await invokeTool(session);
      assert.deepEqual(seen.tools, ['get_time'], 'tools keep working after a benign error');
    }
    await service.disconnect();
    assert.equal(tracks[0].stops, callerStream ? 0 : 1);
  }

  const fatalTriggers = {
    'unknown server error': session => session.emit('error', serverErrorEvent('The server had an error while processing your request.', 'server_error')),
    'client-side error': session => session.emit('error', { type: 'error', error: new Error('Tool missing_tool not found') }),
    'transport closed': session => session.transport.emit('connection_change', 'disconnected'),
  };
  for (const mode of ['active', 'callassist']) {
    for (const [trigger, fail] of Object.entries(fatalTriggers)) {
      reset();
      const callerStream = mode === 'callassist' ? microphone() : null;
      const { service, session, transport, clone, seen } = await liveSession(callerStream ? { transcriptionOnly: true, mediaStream: callerStream } : {});
      const label = `${mode} ${trigger}`;
      transport.emit('*', { type: 'response.created', response: { id: 'response_fixture' } });
      fail(session);
      await tick();
      assert.equal(disconnects.length, 1, `${label}: exactly one disconnect notification`);
      assert.equal(disconnects[0].recoverable, true);
      assert(!String(disconnects[0].message).includes('[object Object]'), `${label}: the disconnect carries the real reason, got ${disconnects[0].message}`);
      assert.deepEqual(seen.atNotify, [{ closes: 1, clone: 'ended', lastLevel: 0 }], `${label}: the transport is closed, the microphone copy released and the level zeroed before the UI is told`);
      assert.equal(transport.interrupts, trigger === 'transport closed' ? 0 : 1, `${label}: an in-flight response is cancelled before closing`);
      assert.equal(service.isConnected, false);
      assert.equal(clone.readyState, 'ended');
      assert.equal(tracks[0].stops, callerStream ? 0 : 1, `${label}: ${callerStream ? 'a caller-supplied microphone is never stopped' : 'an owned microphone is released'}`);
      session.emit('history_updated', userTurn('user-late', 'heard after the UI said disconnected'));
      transport.emit('*', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'user-late-2', transcript: 'also late' });
      assert.deepEqual(seen.transcripts, [], `${label}: late transcripts are dropped`);
      const refusal = mode === 'active' ? await invokeTool(session) : null;
      assert.deepEqual(seen.tools, [], `${label}: a tool call after teardown must not reach the app`);
      if (refusal !== null) assert.match(String(refusal), /session.*(closed|ended)/i);
      const levelsAfterNotify = seen.levels.length;
      session.emit('error', serverErrorEvent('late', 'server_error'));
      transport.emit('connection_change', 'disconnected');
      await service.disconnect('second disconnect');
      assert.equal(disconnects.length, 1, `${label}: later events and a second disconnect do not notify again`);
      assert.equal(transport.closes, 1, `${label}: a second disconnect is a no-op`);
      assert(seen.levels.slice(levelsAfterNotify).every(level => level === 0), `${label}: no audio level above zero after teardown`);
    }
  }

  // Over WebRTC the server finishes making a reply ('audio_done', which the SDK
  // reports as 'audio_stopped') before the speaker finishes playing it. Speech
  // is complete only when the playback buffer drains, so a caller that hangs up
  // afterwards (a spoken alert returning to wake mode) does not cut it off.
  {
    reset();
    let completes = 0;
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const service = new OpenAIRealtimeService();
    const pending = service.connect('', 'marin', null, message => logs.push(message), async () => ({}), info => disconnects.push(info),
      undefined, undefined, () => { completes++; }, {})
      .then(() => ({ ok: true }), error => ({ error }));
    await until(() => requests.length === 1); mintOk(requests[0]);
    assert.equal((await pending).ok, true);
    const transport = sessions.at(-1).transport;

    transport.emit('*', { type: 'output_audio_buffer.started', response_id: 'r1' });
    assert.equal(service.isAssistantAudioActive(), true, 'audio still playing counts as speaking');
    transport.emit('audio_done');
    await tick();
    assert.equal(completes, 0, 'a reply that is made but still playing is not finished');
    assert.equal(service.isAssistantAudioActive(), true);
    transport.emit('*', { type: 'output_audio_buffer.stopped', response_id: 'r1' });
    assert.equal(completes, 1, 'finished once the speaker goes quiet');

    transport.emit('*', { type: 'output_audio_buffer.started', response_id: 'r2' });
    transport.emit('audio_done');
    transport.emit('*', { type: 'output_audio_buffer.cleared', response_id: 'r2' });
    assert.equal(completes, 2, 'a cleared buffer (barge-in) finishes at once');
    assert.equal(service.isAssistantAudioActive(), false);

    transport.emit('audio_done');
    assert.equal(completes, 2);
    await wait(900);
    assert.equal(completes, 3, 'with no playback reported, the short grace still finishes it');

    transport.emit('audio_done');
    transport.emit('*', { type: 'output_audio_buffer.started', response_id: 'r4' });
    await wait(900);
    assert.equal(completes, 3, 'a playback start inside the grace waits for the real stop');
    transport.emit('*', { type: 'output_audio_buffer.stopped', response_id: 'r4' });
    assert.equal(completes, 4);

    transport.emit('*', { type: 'output_audio_buffer.started', response_id: 'r5' });
    transport.emit('audio_done');
    await service.disconnect('fixture complete');
    transport.emit('*', { type: 'output_audio_buffer.stopped', response_id: 'r5' });
    await wait(900);
    assert.equal(completes, 4, 'nothing completes after disconnect');
  }

  console.log('OpenAI Realtime service checks passed using the installed SDK session/agent and a mocked transport/network boundary.');
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
