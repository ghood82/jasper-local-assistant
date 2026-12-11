import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as errors from '../utils/openAIRealtimeErrors.js';
import { ELEVENLABS_SMOOTH_VOICE_VALUE, ELEVENLABS_SPAM_CALLER_VOICE_VALUE } from '../utils/elevenLabsSegmentation.js';
import { normalizeProviderSetupValue } from '../utils/providerSetupValues.js';

// Execute the actual App function bodies, with only their surrounding UI,
// provider and browser boundaries replaced. No source-pattern assertion stands
// in for the async races these callers must handle.
const text = await fs.readFile('App.tsx', 'utf8');
const source = ts.createSourceFile('App.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
function load(name, context) {
  let declaration;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === name) declaration = node;
    ts.forEachChild(node, visit);
  }
  visit(source); assert(declaration?.initializer, `Missing actual App function ${name}`);
  const code = ts.transpileModule(`module.exports = ${declaration.initializer.getText(source)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React },
  }).outputText;
  return vm.runInNewContext(code, { module: {}, ...context }, { timeout: 1000 });
}
function loadWakeControl(context) {
  let control;
  function visit(node) {
    if (ts.isObjectLiteralExpression(node) && node.properties.some(property => ts.isPropertyAssignment(property) && property.name.getText(source) === 'id' && property.initializer.getText(source) === "'wake'")) control = node;
    ts.forEachChild(node, visit);
  }
  visit(source); assert(control, 'Missing actual hands-free UI control');
  const code = ts.transpileModule(`module.exports = ${control.getText(source)};`, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText;
  return vm.runInNewContext(code, {module: {}, ...context}, {timeout: 1000});
}
const ref = current => ({ current });
const noop = () => {};
const pending = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return { promise, resolve, reject }; };
const until = async fn => { for (let i=0; !fn() && i<100; i++) await new Promise(resolve => setImmediate(resolve)); assert(fn()); };
function cameraMedia() {
  const track = { readyState: 'live', stops: 0, stop() { if (this.readyState === 'live') this.stops++; this.readyState = 'ended'; }, addEventListener: noop };
  return { track, stream: { get active() { return track.readyState === 'live'; }, getTracks: () => [track], getVideoTracks: () => [track] } };
}
const State = { CONNECTING: 'connecting', CONNECTED: 'connected', DISCONNECTED: 'disconnected', ERROR: 'error' };
function fixture() {
  const operations = [], logs = [], releases = [], states = [], visuals = [], fallbacks = [], captionStops = [], videoStops = [], cameraStates = [], frames = [];
  const service = { connect: (...args) => { const task = pending(); operations.push({ ...task, args }); return task.promise; }, disconnect: async () => {}, stopVideoStream: () => videoStops.push('stop') };
  const ctx = { ...errors, normalizeProviderSetupValue, ELEVENLABS_SMOOTH_VOICE_VALUE, ELEVENLABS_SPAM_CALLER_VOICE_VALUE, refusedVoiceProviderRef: ref(null), isSimpleOrbModeRef: ref(false),
    clearGeminiLiveRefusalNotice: noop, showGeminiLiveModelUnavailable: () => false, recordJasperDiagnostic: noop, ConnectionState: State, morningIntroAudio: { unlock: noop }, stopWakeListener: async () => {},
    stopLiveCaptions: () => captionStops.push('stop'),
    activeSession: { createReadyGate: () => ({ markReady: noop, waitForReady: async () => {} }) },
    voiceProviderRef: ref('openai-realtime'), selectedVoiceProfileIdRef: ref('default'), selectedVoiceProfileId: 'default',
    isInputMutedRef: ref(false), streamHostInputGatedRef: ref(false),
    selectedOpenAIRealtimeVoice: 'marin', selectedGeminiVoice: 'charon', isGeminiVoiceProvider: () => false,
    isGeminiHybrid35Provider: () => false, isElevenLabsVoiceName: () => false,
    elevenLabsApiKey: '', elevenLabsVoiceId: '', elevenLabsSpamCallerVoiceId: '', callAssistActiveRef: ref(false),
    voiceSessionAttemptRef: ref(0), voiceProviderSwitchRequestRef: ref(0), voiceSessionLockHeldRef: ref(false), voiceSessionLockModeRef: ref(''),
    voiceSessionLockHeartbeatRef: ref(null), voiceSessionOwnerIdRef: ref('fixture-owner'), VOICE_SESSION_LOCK_KEY: 'fixture-lock',
    serviceRef: ref(service), connectionStateRef: ref(State.DISCONNECTED), addLog: message => logs.push(message),
    setOpenAIModelFallback: value => fallbacks.push(value), setConnectionState: value => states.push(value), setVisualData: value => visuals.push(value),
    currentConversationSource: () => 'test', beginActiveConversationSession: () => 'current-conversation',
    handleToolCall: async () => {}, handleAudioLevel: noop, handleLiveTranscript: noop, handleAssistantSpeechComplete: noop,
    handleUserSpeechActivity: noop, activeConversationMessagesRef: ref([]), activeConversationSessionIdRef: ref('current-conversation'),
    OPENAI_REALTIME_MODEL_UNAVAILABLE_TITLE: errors.OPENAI_REALTIME_MODEL_UNAVAILABLE_TITLE,
    OPENAI_REALTIME_QUOTA_ERROR_TITLE: errors.OPENAI_REALTIME_QUOTA_ERROR_TITLE,
    clearActiveIdleTimeout: noop, clearSpamCallerStartupGreeting: noop, activeRecoveryTimerRef: ref(null),
    clearThinkingCue: noop, hybridBrainTimerRef: ref(null), hybridBrainBufferRef: ref(''), hybridBrainPendingRef: ref(''),
    hybridBrainCurrentRequestRef: ref(''), stopMorningIntroAudio: noop, isVisionActiveRef: ref(false),
    cameraAttemptRef: ref(0), cameraPendingAttemptRef: ref(null), cameraStreamRef: ref(null), pendingCameraStreamRef: ref(null),
    activeCameraSession: ref(''), cameraExpiry: ref(undefined), setTimeout, clearTimeout,
    runPermissionedAction: async action => { assert.equal(action, 'start_vision_session'); return { visionSession: { id: 'approved-camera' } }; },
    executeLocalAgentAction: async (action, args) => { assert.equal(action, 'stop_vision_session'); assert.ok(args.sessionId); },
    videoRef: ref(null), hiddenCameraVideoRef: ref(null), visionSnapshotCacheRef: ref(null), visualDataRef: ref({ type: 'none' }),
    cameraDiagnosticState: () => 'fixture', setLastVisionFrame: value => frames.push(value), setIsVisionActive: value => cameraStates.push(value),
    jasperAudioLevelRef: ref(0), setAudioLevel: noop, voiceDiagnosticSnapshot: () => 'fixture',
    window: { clearInterval: noop, clearTimeout: noop, setInterval: () => 1, localStorage: { removeItem: () => releases.push('storage') } },
    readVoiceSessionLock: () => ({ ownerId: 'fixture-owner' }),
  };
  ctx.endCameraSession = load('endCameraSession', ctx);
  ctx.stopCamera = load('stopCamera', ctx);
  ctx.releaseVoiceSessionLock = load('releaseVoiceSessionLock', ctx);
  ctx.acquireVoiceSessionLock = mode => { ctx.voiceSessionAttemptRef.current++; ctx.voiceSessionLockHeldRef.current=true; ctx.voiceSessionLockModeRef.current=mode; return true; };
  let wakeToken = 0, clears = 0, deactivations = 0;
  const wake = { isListeningRef: ref(false), isRunning: () => wake.isListeningRef.current,
    beginStarting: () => { wake.isListeningRef.current=true; return ++wakeToken; }, isCurrent: token => token===wakeToken,
    deactivate: invalidate => { if(invalidate) wakeToken++; wake.isListeningRef.current=false; deactivations++; },
    clearNoTranscriptTimer: () => { clears++; }, scheduleNoTranscriptWarning: noop, markArmed: noop, elapsedMs: () => 0 };
  Object.assign(ctx, { wakeSession: wake, clearWakeCommandGraceTimer: noop,
    wakeHandoffCoordinatorRef: ref({ reset: noop }), wakeSpeechActiveRef: ref(false), resetWakeTranscriptBuffer: noop,
    DEFAULT_VOICE: 'marin', isOpenAIToolMode: false });
  return { ctx, operations, logs, releases, states, visuals, fallbacks, captionStops, videoStops, cameraStates, frames, wakeCounts: () => ({ clears, deactivations }) };
}

for (const state of Object.values(State)) {
  const control = loadWakeControl({connectionState: state, ConnectionState: State, isWakeListening: false, toggleWakeListener: noop});
  assert.equal(control.disabled, state === State.CONNECTED || state === State.CONNECTING);
  if (state === State.ERROR) assert.doesNotMatch(control.title, /Stop the active/);
}
for (const voiceId of ['', 'your_elevenlabs_voice_id_here']) {
  const f = fixture(); f.ctx.voiceProviderRef.current = 'openai-realtime-elevenlabs';
  f.ctx.resolveElevenLabsClientConfig = async () => ({apiKey: 'synthetic-key', voiceId});
  assert.equal(await load('initializeJarvis', f.ctx)(), false);
  assert.equal(f.operations.length, 0, 'missing chosen voice must fail before provider startup');
  assert.equal(f.ctx.connectionStateRef.current, State.ERROR);
  assert.match(f.visuals[0].info.description, /Voice ID/);
  assert.match(f.visuals[0].info.description, /Troubleshooting > Advanced > Connect AI > ElevenLabs/);
  assert.doesNotMatch(f.visuals[0].info.description, /ELEVENLABS_VOICE_ID|built-in voice/);
}
// Hands-free can recover from an idle failure without claiming another session.
{
  const f = fixture(); const cleanup = pending(); let closes = 0;
  f.ctx.connectionStateRef.current = State.ERROR;
  const media = cameraMedia();
  f.ctx.cameraAttemptRef.current = 1; f.ctx.cameraPendingAttemptRef.current = 1;
  f.ctx.cameraStreamRef.current = media.stream; f.ctx.pendingCameraStreamRef.current = media.stream;
  f.ctx.videoRef.current = { srcObject: media.stream }; f.ctx.hiddenCameraVideoRef.current = { srcObject: media.stream };
  f.ctx.visionSnapshotCacheRef.current = { stale: true }; f.ctx.visualDataRef.current = { type: 'camera_inspection' };
  f.ctx.acquireVoiceSessionLock('failed session');
  f.ctx.serviceRef.current.disconnect = () => { closes++; return cleanup.promise; };
  f.ctx.disconnectJarvis = load('disconnectJarvis', f.ctx);
  const starting = load('startWakeListener', f.ctx)();
  assert.equal(closes, 1); assert.equal(f.operations.length, 0, 'failed-session cleanup must precede wake startup');
  assert.equal(media.track.readyState, 'ended', 'local camera cleanup precedes pending transport teardown even while vision is not active');
  assert.equal(media.track.stops, 1); assert.deepEqual(f.videoStops, ['stop']);
  assert.equal(f.ctx.cameraAttemptRef.current, 2); assert.equal(f.ctx.cameraPendingAttemptRef.current, null);
  for (const name of ['cameraStreamRef', 'pendingCameraStreamRef', 'visionSnapshotCacheRef']) assert.equal(f.ctx[name].current, null);
  assert.equal(f.ctx.videoRef.current.srcObject, null); assert.equal(f.ctx.hiddenCameraVideoRef.current.srcObject, null);
  assert.deepEqual(f.cameraStates, [false]); assert.deepEqual(f.frames, [null]); assert.equal(f.visuals.at(-1).type, 'none');
  assert.equal(f.releases.length, 0, 'failed-session lease cannot be released before transport cleanup');
  cleanup.resolve(); await until(() => f.operations.length === 1);
  f.operations[0].resolve(); assert.equal(await starting, true);
  assert.equal(f.ctx.connectionStateRef.current, State.DISCONNECTED);
  assert.equal(f.ctx.wakeSession.isListeningRef.current, true);
  assert(!f.logs.some(message => /already active/.test(message)));
}
for (const state of [State.CONNECTED, State.CONNECTING]) {
  const f = fixture(); f.ctx.connectionStateRef.current = state;
  f.ctx.disconnectJarvis = () => { throw new Error('an active session must not be stopped by hands-free'); };
  assert.equal(await load('startWakeListener', f.ctx)(), false);
  assert.equal(f.operations.length, 0);
}
{
  const f = fixture(); const cleanup = pending(); f.ctx.connectionStateRef.current = State.ERROR;
  f.ctx.serviceRef.current.disconnect = () => cleanup.promise;
  f.ctx.disconnectJarvis = load('disconnectJarvis', f.ctx);
  const starting = load('startWakeListener', f.ctx)();
  // A newer active attempt owns the service while the failed cleanup settles.
  f.ctx.voiceSessionAttemptRef.current++; f.ctx.connectionStateRef.current = State.CONNECTED;
  cleanup.resolve(); assert.equal(await starting, false);
  assert.equal(f.operations.length, 0); assert.equal(f.ctx.connectionStateRef.current, State.CONNECTED);
  assert.deepEqual(f.videoStops, ['stop'], 'late cleanup cannot repeat camera teardown');
  assert.equal(f.releases.length, 0, 'late failed-session cleanup cannot release the newer voice lease');
}

// A declined approval, or a cancelled approval that arrives late, must never open the camera.
for (const cancelled of [false, true]) {
  const f = fixture(), approval = pending(), stopped = [];
  let cameraReads = 0;
  Object.assign(f.ctx, { performance, cameraFailureRef: ref(''), runPermissionedAction: () => approval.promise,
    executeLocalAgentAction: async (_action, { sessionId }) => stopped.push(sessionId),
    navigator: { mediaDevices: { getUserMedia: () => { cameraReads++; } } },
  });
  f.ctx.endCameraSession = load('endCameraSession', f.ctx);
  const starting = load('startCamera', f.ctx)();
  if (cancelled) {
    f.ctx.stopCamera();
    approval.resolve({ visionSession: { id: 'cancelled-session' } });
  } else {
    approval.reject(new Error('Camera access denied'));
  }
  assert.equal(await starting, false);
  assert.equal(cameraReads, 0);
  assert.deepEqual(stopped, cancelled ? ['cancelled-session'] : []);
}

for (const outcome of ['resolve', 'reject']) {
  const f = fixture(), oldCamera = pending(), newCamera = pending(), cleanup = pending(), attachments = [];
  const oldMedia = cameraMedia(), newMedia = cameraMedia(); let requests = 0;
  Object.assign(f.ctx, { performance, cameraFailureRef: ref(''),
    navigator: { mediaDevices: { getUserMedia: () => (++requests === 1 ? oldCamera : newCamera).promise } },
    attachCameraStream: async stream => { attachments.push(stream); f.ctx.videoRef.current = { srcObject: stream }; } });
  f.ctx.serviceRef.current.disconnect = () => cleanup.promise;
  f.ctx.acquireVoiceSessionLock('active'); f.ctx.connectionStateRef.current = State.CONNECTED;
  const startCamera = load('startCamera', f.ctx);
  const old = startCamera(); await until(() => requests === 1);
  const stopping = load('disconnectJarvis', f.ctx)('Stop during pending camera');
  assert.equal(f.ctx.cameraPendingAttemptRef.current, null); assert.deepEqual(f.videoStops, ['stop']);
  const current = startCamera(), cameraEpoch = f.ctx.cameraAttemptRef.current;
  await until(() => requests === 2);
  f.ctx.acquireVoiceSessionLock('new owner');
  const voiceEpoch = f.ctx.voiceSessionAttemptRef.current;
  if (outcome === 'resolve') oldCamera.resolve(oldMedia.stream); else oldCamera.reject(new Error('late camera denial'));
  assert.equal(await old, false);
  assert.equal(oldMedia.track.stops, outcome === 'resolve' ? 1 : 0);
  assert.equal(f.ctx.cameraPendingAttemptRef.current, cameraEpoch, 'obsolete acquisition cannot clear the newer pending request');
  assert.equal(attachments.length, 0, 'cancelled acquisition must never attach a video stream');
  newCamera.resolve(newMedia.stream); assert.equal(await current, true);
  assert.equal(f.ctx.cameraPendingAttemptRef.current, null); assert.deepEqual(attachments, [newMedia.stream]);
  cleanup.resolve(); assert.equal(await stopping, false, 'old disconnect must not complete against the newer voice owner');
  assert.equal(f.ctx.voiceSessionAttemptRef.current, voiceEpoch); assert.equal(f.ctx.voiceSessionLockHeldRef.current, true);
  assert.equal(f.releases.length, 0); assert.equal(f.ctx.connectionStateRef.current, State.CONNECTED);
  assert.equal(f.ctx.cameraStreamRef.current, newMedia.stream); assert.equal(f.ctx.videoRef.current.srcObject, newMedia.stream);
  assert.equal(newMedia.track.readyState, 'live'); assert.equal(newMedia.track.stops, 0);
  assert.equal(f.ctx.isVisionActiveRef.current, true); assert.deepEqual(f.cameraStates, [false, true]);
  assert.deepEqual(f.videoStops, ['stop'], 'late transport cleanup must not tear down the replacement camera');
}

for (const cancellation of [false,true]) {
  const f=fixture(); const start=load('initializeJarvis',f.ctx);
  const old=start(); await until(()=>f.operations.length===1);
  const current=start(); await until(()=>f.operations.length===2);
  const currentEpoch=f.ctx.voiceSessionAttemptRef.current;
  f.operations[1].resolve(); assert.equal(await current,true);
  f.operations[0].reject(cancellation ? errors.createOpenAIRealtimeConnectCancelled() : new Error('late old failure'));
  assert.equal(await old,false); assert.equal(f.ctx.voiceSessionAttemptRef.current,currentEpoch);
  assert.equal(f.ctx.connectionStateRef.current,State.CONNECTED); assert.equal(f.releases.length,0);
  assert(!f.logs.some(line=>line.includes('Init Failed')));
}
{
  const f=fixture(); const start=load('initializeJarvis',f.ctx); const stop=load('disconnectJarvis',f.ctx);
  const task=start(); await until(()=>f.operations.length===1); await stop('user Stop');
  assert.equal(f.captionStops.length,1, 'Explicit voice Stop also clears captions after the UX merge');
  f.operations[0].reject(errors.createOpenAIRealtimeConnectCancelled()); assert.equal(await task,false);
  assert.equal(f.ctx.connectionStateRef.current,State.DISCONNECTED); assert(!f.logs.some(line=>line.includes('Init Failed')));
}
{
  const f=fixture(), cleanup=pending();
  f.ctx.serviceRef.current.disconnect=()=>cleanup.promise;
  const stop=load('disconnectJarvis',f.ctx)('slow stop');
  const current=load('initializeJarvis',f.ctx)(); await until(()=>f.operations.length===1);
  f.operations[0].resolve(); assert.equal(await current,true);
  const epoch=f.ctx.voiceSessionAttemptRef.current;
  cleanup.resolve(); await stop;
  assert.equal(f.ctx.voiceSessionAttemptRef.current,epoch); assert.equal(f.releases.length,0);
  assert.equal(f.ctx.connectionStateRef.current,State.CONNECTED);
}
{
  const f=fixture(); const current=load('initializeJarvis',f.ctx)();
  await until(()=>f.operations.length===1);
  const failure=errors.withOpenAIRealtimeAttemptDetails(new Error('The model gpt-realtime-2 does not exist or you do not have access to it.'),['gpt-realtime-2'],false);
  f.operations[0].reject(failure); assert.equal(await current,false);
  assert.equal(f.ctx.connectionStateRef.current,State.ERROR); assert.equal(f.releases.length,1);
  assert.equal(f.visuals[0].info.title,errors.OPENAI_REALTIME_MODEL_UNAVAILABLE_TITLE);
  assert.match(f.visuals[0].info.description,/Attempted: gpt-realtime-2/);
  assert.doesNotMatch(f.visuals[0].info.description,/retried|rollback model/);
}
{
  const f=fixture(); const startWake=load('startWakeListener',f.ctx);
  const old=startWake(); await until(()=>f.operations.length===1);
  f.ctx.wakeSession.deactivate(true); f.ctx.releaseVoiceSessionLock('wake handoff');
  const active=load('initializeJarvis',f.ctx)(); await until(()=>f.operations.length===2);
  f.operations[1].resolve(); assert.equal(await active,true);
  const counts=f.wakeCounts(), releaseCount=f.releases.length;
  f.operations[0].reject(errors.createOpenAIRealtimeConnectCancelled()); assert.equal(await old,false);
  assert.deepEqual(f.wakeCounts(),counts); assert.equal(f.releases.length,releaseCount);
  assert.equal(f.ctx.connectionStateRef.current,State.CONNECTED); assert(!f.logs.some(line=>line.includes('Wake Listener Failed')));
}
{
  const f=fixture(); const startWake=load('startWakeListener',f.ctx);
  const old=startWake(); await until(()=>f.operations.length===1);
  f.ctx.wakeSession.deactivate(true); f.ctx.releaseVoiceSessionLock('wake stopped');
  const current=startWake(); await until(()=>f.operations.length===2);
  const counts=f.wakeCounts(), epoch=f.ctx.voiceSessionAttemptRef.current;
  f.operations[0].reject(new Error('late wake failure')); assert.equal(await old,false);
  assert.deepEqual(f.wakeCounts(),counts); assert.equal(f.ctx.voiceSessionAttemptRef.current,epoch);
  f.operations[1].resolve(); assert.equal(await current,true);
}
for (const cancellation of [false,true]) {
  const f=fixture(), instances=[];
  class Service {
    constructor() { this.pending=pending(); this.stops=0; instances.push(this); }
    connect() { return this.pending.promise; } async disconnect() { this.stops++; }
  }
  const stream={};
  Object.assign(f.ctx,{ callAssistStreamRef:ref(stream),callAssistRealtimeServiceRef:ref(null),
    callAssistStatusRef:ref('listening'),LazyOpenAIRealtimeService:Service,OPENAI_REALTIME_VOICE:'marin',appendCallAssistTranscript:noop });
  f.ctx.callAssistActiveRef.current=true;
  f.ctx.stopCallAssistRealtimeTranscription=load('stopCallAssistRealtimeTranscription',f.ctx);
  const start=load('startCallAssistRealtimeTranscription',f.ctx);
  const old=start(stream,0); await until(()=>instances.length===1);
  f.ctx.voiceSessionAttemptRef.current=1;
  const current=start(stream,1); await until(()=>instances.length===2);
  instances[0].pending.reject(cancellation ? errors.createOpenAIRealtimeConnectCancelled() : new Error('late call assist failure'));
  assert.equal(await old,false); assert.equal(f.ctx.callAssistRealtimeServiceRef.current,instances[1]);
  assert.equal(instances[1].stops,0); assert(!f.logs.some(line=>line.includes('falling back')));
  instances[1].pending.resolve(); assert.equal(await current,true);
}
{
  const f=fixture(); const microphone=pending(); let stopped=0, started=0;
  Object.assign(f.ctx,{setCallAssistError:noop,setCallAssistDraftReply:noop,callAssistDraftReplyRef:ref(''),
    meetingRecorder:{isRecordingRef:ref(false),statusRef:ref('idle')},navigator:{mediaDevices:{getUserMedia:()=>microphone.promise}},
    startCallAssistRealtimeTranscription:async()=>{started++;return true;}});
  const start=load('startCallAssist',f.ctx);const old=start();await until(()=>f.ctx.voiceSessionAttemptRef.current===1);
  f.ctx.releaseVoiceSessionLock('call assist Stop');
  microphone.resolve({getTracks:()=>[{stop(){stopped++;}}]});await old;assert.equal(stopped,1);assert.equal(started,0);
}
{
  const f=fixture(); const ready=pending(), stream={getTracks:()=>[]}; let speechStarts=0;
  Object.assign(f.ctx,{setCallAssistError:noop,setCallAssistDraftReply:noop,callAssistDraftReplyRef:ref(''),
    meetingRecorder:{isRecordingRef:ref(false),statusRef:ref('idle')},navigator:{mediaDevices:{getUserMedia:async()=>stream}},
    callAssistStreamRef:ref(null),callAssistRecognitionStopExpectedRef:ref(false),callAssistTranscriptRef:ref(''),
    setCallAssistTranscript:noop,startCallAssistRealtimeTranscription:()=>ready.promise});
  f.ctx.window.SpeechRecognition=class{constructor(){speechStarts++;}};
  const old=load('startCallAssist',f.ctx)();await until(()=>f.ctx.callAssistStreamRef.current===stream);
  const newerStream={};f.ctx.voiceSessionAttemptRef.current++;f.ctx.callAssistStreamRef.current=newerStream;
  ready.resolve(false);await old;assert.equal(speechStarts,0);assert.equal(f.ctx.callAssistStreamRef.current,newerStream);
}
console.log('Actual App caller races passed: active Stop/newer connect, wake handoff/restart, call-assist replacement/late microphone/no stale browser fallback.');

// A current epoch still owns cleanup even when the service or wake token changes.
for (const method of ['initializeJarvis', 'startWakeListener']) {
  for (const outcome of ['cancel', 'swapped-reject', 'swapped-resolve']) {
    const f = fixture(); let oldStops = 0, replacementStops = 0;
    f.ctx.serviceRef.current.disconnect = async () => { oldStops++; };
    const start = load(method, f.ctx); const task = start(); await until(() => f.operations.length === 1);
    if (outcome.startsWith('swapped')) f.ctx.serviceRef.current = { disconnect: async () => { replacementStops++; } };
    if (outcome === 'swapped-resolve') f.operations[0].resolve();
    else f.operations[0].reject(outcome === 'cancel' ? errors.createOpenAIRealtimeConnectCancelled() : new Error('old service'));
    assert.equal(await task, false); assert.equal(f.releases.length, 1); assert.equal(oldStops, 1); assert.equal(replacementStops, 0);
    assert.equal(f.ctx.connectionStateRef.current, State.DISCONNECTED); assert.equal(f.ctx.voiceSessionLockHeldRef.current, false);
    assert.equal(f.ctx.wakeSession.isListeningRef.current, false);
    assert(!f.logs.some(line => /Init Failed|Wake Listener Failed/.test(line)));
  }
}
{
  const f = fixture(); const task = load('startWakeListener', f.ctx)(); await until(() => f.operations.length === 1);
  f.ctx.wakeSession.deactivate(true); f.operations[0].resolve(); assert.equal(await task, false);
  assert.equal(f.releases.length, 1); assert.equal(f.ctx.voiceSessionLockHeldRef.current, false);
}
// A new owner acquired during old cleanup must remain untouched.
for (const method of ['initializeJarvis', 'startWakeListener']) {
  const f = fixture(), cleanup = pending(); let stopping = false;
  f.ctx.serviceRef.current.disconnect = () => { stopping = true; return cleanup.promise; };
  const task = load(method, f.ctx)(); await until(() => f.operations.length === 1);
  f.operations[0].reject(errors.createOpenAIRealtimeConnectCancelled()); await until(() => stopping);
  f.ctx.acquireVoiceSessionLock('new owner'); f.ctx.connectionStateRef.current = State.CONNECTED;
  const epoch = f.ctx.voiceSessionAttemptRef.current; cleanup.resolve(); assert.equal(await task, false);
  assert.equal(f.ctx.voiceSessionAttemptRef.current, epoch); assert.equal(f.ctx.connectionStateRef.current, State.CONNECTED); assert.equal(f.releases.length, 0);
}
// Stop invalidates state callbacks before disconnect, but its diagnostics survive.
{
  const f = fixture(); const task = load('initializeJarvis', f.ctx)(); await until(() => f.operations.length === 1);
  f.ctx.serviceRef.current.disconnect = async () => { f.operations[0].args[3]('actual teardown diagnostic', 'SYSTEM'); };
  await load('disconnectJarvis', f.ctx)('Stop'); f.operations[0].reject(errors.createOpenAIRealtimeConnectCancelled()); await task;
  assert(f.logs.includes('actual teardown diagnostic'));
}
{
  const f = fixture(); f.ctx.serviceRef.current.disconnect = async () => { throw new Error('synthetic stop failure'); };
  f.ctx.acquireVoiceSessionLock('active'); f.ctx.connectionStateRef.current = State.CONNECTING;
  assert.equal(await load('disconnectJarvis', f.ctx)('Stop failed transport'), true);
  assert.equal(f.ctx.connectionStateRef.current, State.DISCONNECTED); assert.equal(f.releases.length, 1);
}
// Execute the real provider switch while CONNECTING, including its owner-aware stop.
{
  const f = fixture(); let replacements = 0;
  Object.assign(f.ctx, { setVoiceProviderMode: noop, persistVoiceProviderMode: noop, voiceProviderDisplayLabel: value => value,
    replaceVoiceService: provider => { replacements++; f.ctx.voiceProviderRef.current = provider; }, startWakeListener: noop });
  f.ctx.disconnectJarvis = load('disconnectJarvis', f.ctx); f.ctx.initializeJarvis = load('initializeJarvis', f.ctx);
  const task = f.ctx.initializeJarvis(); await until(() => f.operations.length === 1);
  const switched = load('handleVoiceProviderChange', f.ctx)('gemini-live');
  await until(() => replacements === 1 && f.operations.length === 2);
  f.operations[0].reject(errors.createOpenAIRealtimeConnectCancelled()); assert.equal(await task, false);
  f.operations[1].resolve(); assert.equal(await switched, true);
  assert.equal(f.ctx.connectionStateRef.current, State.CONNECTED); assert.equal(f.releases.length, 1);
}
// Keep the rendered selection, persisted preference and service identity
// together across each actual await boundary, including the completion gap.
function providerSwitchFixture() {
  const f = fixture(); let selected = 'openai-realtime', persisted = selected;
  f.ctx.serviceRef.current.provider = selected;
  Object.assign(f.ctx, {
    useCallback: fn => fn,
    createVoiceService: provider => ({ provider, disconnect: async () => {}, setInputMuted(muted) { this.inputMuted = muted; }, setInputGated(gated) { this.inputGated = gated; } }),
    setVoiceProviderMode: provider => { selected = provider; },
    persistVoiceProviderMode: provider => { persisted = provider; },
    voiceProviderDisplayLabel: value => value,
    startWakeListener: async () => true,
    initializeJarvis: async () => true,
  });
  f.ctx.replaceVoiceService = load('replaceVoiceService', f.ctx);
  f.ctx.disconnectJarvis = load('disconnectJarvis', f.ctx);
  return { ...f, change: load('handleVoiceProviderChange', f.ctx), identity: () => [selected, persisted, f.ctx.voiceProviderRef.current, f.ctx.serviceRef.current.provider] };
}
for (const muted of [false, true]) for (const gated of [false, true]) {
  const f = providerSwitchFixture();
  f.ctx.isInputMutedRef.current = muted;
  f.ctx.streamHostInputGatedRef.current = gated;
  f.ctx.replaceVoiceService('gemini-live');
  assert.equal(f.ctx.serviceRef.current.inputMuted, muted, 'replacement preserves explicit host mute independently');
  assert.equal(f.ctx.serviceRef.current.inputGated, gated, 'replacement preserves the provider-only input gate');
}
for (const boundary of ['wake', 'active', 'idle', 'after-stop']) {
  const f = providerSwitchFixture(), gate = pending(); let waiting = false;
  const oldService = f.ctx.serviceRef.current;
  if (boundary === 'wake') f.ctx.stopWakeListener = () => { f.ctx.releaseVoiceSessionLock('wake stopped'); waiting = true; return gate.promise; };
  else {
    oldService.disconnect = () => { waiting = true; return gate.promise; };
    if (boundary !== 'idle') f.ctx.connectionStateRef.current = State.CONNECTING;
  }
  const actualStop = load('disconnectJarvis', f.ctx);
  f.ctx.disconnectJarvis = async (...args) => {
    const stopped = await actualStop(...args);
    if (boundary === 'after-stop') f.ctx.acquireVoiceSessionLock('new owner after stop');
    return stopped;
  };
  // Reload after boundary injection: load() snapshots lexical function values.
  const task = load('handleVoiceProviderChange', f.ctx)('gemini-live');
  await until(() => waiting);
  assert.deepEqual(f.identity(), Array(4).fill('openai-realtime'), 'pending teardown must not publish a new provider');
  if (boundary !== 'after-stop') f.ctx.acquireVoiceSessionLock('new owner during stop');
  gate.resolve(); assert.equal(await task, false, boundary);
  assert.deepEqual(f.identity(), Array(4).fill('openai-realtime'), boundary);
  assert.equal(f.ctx.serviceRef.current, oldService);
  assert.equal(f.ctx.voiceSessionLockHeldRef.current, true, 'new owner retains its lock');
  assert(f.logs.some(line => /switch to gemini-live was interrupted.*Current selection: openai-realtime/.test(line)));
}
for (const latest of ['gemini-live-31', 'openai-realtime']) {
  const f = providerSwitchFixture(), gates = [];
  f.ctx.stopWakeListener = () => { f.ctx.releaseVoiceSessionLock('wake stopped'); const gate = pending(); gates.push(gate); return gate.promise; };
  const change = load('handleVoiceProviderChange', f.ctx);
  const first = change('gemini-live'); await until(() => gates.length === 1);
  const second = change(latest);
  if (latest !== 'openai-realtime') { await until(() => gates.length === 2); gates[1].resolve(); assert.equal(await second, true); }
  else assert.equal(await second, false);
  gates[0].resolve(); assert.equal(await first, false);
  assert.deepEqual(f.identity(), Array(4).fill(latest), 'latest explicit selection wins');
}
{
  const f = providerSwitchFixture(); let wakeStarts = 0;
  f.ctx.wakeSession.isListeningRef.current = true;
  f.ctx.startWakeListener = async () => { wakeStarts++; return true; };
  // Mirror the real stopWakeListener synchronous lock release before its await.
  f.ctx.stopWakeListener = async () => { f.ctx.releaseVoiceSessionLock('wake stopped'); f.ctx.wakeSession.deactivate(true); };
  assert.equal(await load('handleVoiceProviderChange', f.ctx)('gemini-live'), true);
  assert.deepEqual(f.identity(), Array(4).fill('gemini-live'));
  assert.equal(wakeStarts, 1, 'the switch must not invalidate itself at the wake stop boundary');
}
// All three actual callers publish model notices only for the current owner.
const info = { requestedModel: 'gpt-realtime-2.1', actualModel: 'gpt-realtime-2-actual-fixture' };
for (const method of ['initializeJarvis', 'startWakeListener']) {
  const f = fixture(); const task = load(method, f.ctx)(); await until(() => f.operations.length === 1);
  f.operations[0].args[9].onModelFallback(info); assert.equal(f.fallbacks.at(-1), info);
  f.ctx.voiceSessionAttemptRef.current++; const count = f.fallbacks.length;
  f.operations[0].args[9].onModelFallback(info); assert.equal(f.fallbacks.length, count);
  f.operations[0].reject(errors.createOpenAIRealtimeConnectCancelled()); await task;
}
{
  const f = fixture(), instances = []; const stream = {};
  class Service {
    constructor() { this.pending = pending(); instances.push(this); }
    connect(...args) { this.args = args; return this.pending.promise; }
    async disconnect() { this.args[3]('call-assist teardown diagnostic', 'SYSTEM'); }
  }
  Object.assign(f.ctx, { callAssistStreamRef: ref(stream), callAssistRealtimeServiceRef: ref(null), callAssistStatusRef: ref('listening'),
    LazyOpenAIRealtimeService: Service, OPENAI_REALTIME_VOICE: 'marin', appendCallAssistTranscript: noop });
  f.ctx.callAssistActiveRef.current = true;
  f.ctx.stopCallAssistRealtimeTranscription = load('stopCallAssistRealtimeTranscription', f.ctx);
  const task = load('startCallAssistRealtimeTranscription', f.ctx)(stream, 0); await until(() => instances.length === 1);
  const rejection = assert.rejects(task, errors.isOpenAIRealtimeConnectCancelled);
  instances[0].args[9].onModelFallback(info); assert.equal(f.fallbacks.at(-1), info);
  instances[0].pending.reject(errors.createOpenAIRealtimeConnectCancelled()); await rejection;
  assert.equal(f.ctx.callAssistRealtimeServiceRef.current, null); assert(!f.logs.some(line => line.includes('falling back')));
  assert(f.logs.includes('call-assist teardown diagnostic'));
  const count = f.fallbacks.length; instances[0].args[9].onModelFallback(info); assert.equal(f.fallbacks.length, count);
}
function callFixture() {
  const f = fixture(), modes = [], failures = []; let stops = 0;
  const stream = { getTracks: () => [{ stop: () => { stops++; } }] };
  Object.assign(f.ctx, { setCallAssistError: error => failures.push(error), setCallAssistMode: mode => modes.push(mode),
    setCallAssistDraftReply: noop, callAssistDraftReplyRef: ref(''), meetingRecorder: { isRecordingRef: ref(false), statusRef: ref('idle') },
    navigator: { mediaDevices: { getUserMedia: async () => stream } }, callAssistStreamRef: ref(null), callAssistRecognitionStopExpectedRef: ref(false),
    callAssistRecognitionRef: ref(null), callAssistTranscriptRef: ref(''), setCallAssistTranscript: noop, stopCallAssistTimer: noop,
    stopCallAssistRealtimeTranscription: async () => {}, startCallAssistRealtimeTranscription: async () => { throw errors.createOpenAIRealtimeConnectCancelled(); } });
  return { ...f, modes, failures, stream, stops: () => stops };
}
{
  const f = callFixture(); await load('startCallAssist', f.ctx)();
  assert.equal(f.stops(), 1); assert.equal(f.releases.length, 1); assert.equal(f.modes.at(-1), 'idle'); assert.equal(f.failures.at(-1), '');
  assert.equal(f.ctx.connectionStateRef.current, State.DISCONNECTED); assert(!f.logs.some(line => line.includes('Call Assist Failed')));
}
{
  const f = callFixture(); f.ctx.meetingRecorder.isRecordingRef.current = true; await load('startCallAssist', f.ctx)();
  assert.equal(f.modes.at(-1), 'error'); assert.match(f.failures.at(-1), /meeting recorder/); assert(f.logs.some(line => line.includes('Call Assist Failed')));
  assert.equal(f.stops(), 0); assert.equal(f.releases.length, 0);
}
{
  const f = callFixture(), cleanup = pending(); let stopping = false;
  f.ctx.stopCallAssistRealtimeTranscription = () => { stopping = true; return cleanup.promise; };
  const task = load('startCallAssist', f.ctx)(); await until(() => stopping); assert.equal(f.stops(), 1);
  const newStream = {}; f.ctx.acquireVoiceSessionLock('new'); f.ctx.callAssistStreamRef.current = newStream; f.ctx.callAssistActiveRef.current = true;
  const epoch = f.ctx.voiceSessionAttemptRef.current; cleanup.resolve(); await task;
  assert.equal(f.ctx.voiceSessionAttemptRef.current, epoch); assert.equal(f.ctx.callAssistStreamRef.current, newStream); assert.equal(f.releases.length, 0);
}
// Actual App start + transcription helper + disconnect: an unrelated stop can
// invalidate the epoch while this attempt still owns a live microphone.
for (const outcome of ['resolve', 'reject']) for (const newerOwner of [false, true]) {
  const f = callFixture(), gate = pending(), instances = [];
  class Service {
    constructor() { this.stops = 0; instances.push(this); }
    connect() { return gate.promise; }
    async disconnect() { this.stops++; }
  }
  Object.assign(f.ctx, { LazyOpenAIRealtimeService: Service, OPENAI_REALTIME_VOICE: 'marin',
    callAssistRealtimeServiceRef: ref(null), callAssistStatusRef: ref('idle'), appendCallAssistTranscript: noop });
  f.ctx.stopCallAssistRealtimeTranscription = load('stopCallAssistRealtimeTranscription', f.ctx);
  f.ctx.startCallAssistRealtimeTranscription = load('startCallAssistRealtimeTranscription', f.ctx);
  const task = load('startCallAssist', f.ctx)(); await until(() => instances.length === 1);
  assert.equal(f.ctx.callAssistStreamRef.current, f.stream);
  assert.equal(f.ctx.callAssistActiveRef.current, true);
  await load('disconnectJarvis', f.ctx)('meeting recorder interrupted startup');
  if (newerOwner) f.ctx.acquireVoiceSessionLock('meeting recorder');
  const epoch = f.ctx.voiceSessionAttemptRef.current, releaseCount = f.releases.length;
  if (outcome === 'resolve') gate.resolve(); else gate.reject(errors.createOpenAIRealtimeConnectCancelled());
  await task;
  assert.equal(f.stops(), 1, `${outcome}: superseded startup must close its microphone`);
  assert.equal(f.ctx.callAssistStreamRef.current, null);
  assert.equal(f.ctx.callAssistActiveRef.current, false);
  assert.equal(f.ctx.callAssistRealtimeServiceRef.current, null);
  assert.equal(instances[0].stops, 1, 'captured transcription service is disconnected once');
  assert.equal(f.modes.at(-1), 'idle');
  assert.equal(f.ctx.voiceSessionAttemptRef.current, epoch);
  assert.equal(f.ctx.voiceSessionLockHeldRef.current, newerOwner);
  assert.equal(f.releases.length, releaseCount);
  assert(!f.logs.some(line => /Call Assist Failed|falling back/.test(line)));
}
// The fixture tests the component below; this AST guard also requires its wiring
// in every production App JSX return, including Orb's early return.
let app;
function findApp(node) { if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'App') app = node.initializer; if (ts.isFunctionDeclaration(node) && node.name?.text === 'App') app = node; ts.forEachChild(node, findApp); }
findApp(source); assert(app?.body); let branches = 0;
function visitReturns(node) {
  if (node !== app.body && ts.isFunctionLike(node)) return;
  if (ts.isReturnStatement(node) && node.expression && /<|jsx/.test(node.expression.getText(source))) {
    assert.match(node.expression.getText(source), /<OpenAIModelFallbackNotice fallback=\{openAIModelFallback\} onDismiss=\{\(\) => setOpenAIModelFallback\(null\)\}/);
    branches++;
  }
  ts.forEachChild(node, visitReturns);
}
visitReturns(app.body); assert.equal(branches, 2);
console.log('R2 actual App callers passed: owned cancellation/ref swaps, teardown races/logs, CONNECTING provider switch, Call Assist errors and all-shell notice wiring.');

// A CLI preset and a working Google voice key can coexist. The call transcript
// must use the explicit calls route even in that configuration.
{
  const calls = [];
  const transcript = 'Synthetic caller transcript';
  const ctx = {
    callAssistTranscriptRef: { current: transcript }, callAssistDraftReplyRef: { current: '' },
    callAssistActiveRef: { current: false }, voiceProviderRef: { current: 'gemini-live' }, isOpenAIToolMode: false,
    setCallAssistDraftReply() {}, setCallAssistMode() {}, setCallAssistError(message) { assert.equal(message, ''); },
    addLog() {}, resolveGoogleApiKey: async () => assert.fail('No Google key needed for the selected route'),
    generateGeminiCallReply: async () => assert.fail('Do not send a routed transcript to Gemini'),
    executeLocalAgentAction: async (action, args) => {
      calls.push(action);
      if (action === 'model_routes_status') return { components: [{ id: 'calls', route: { provider: 'claude-subscription' } }] };
      assert.equal(args.routeOnly, true);
      assert.equal(args.transcript, transcript);
      return { reply: 'Fixture response' };
    },
  };
  await load('suggestCallAssistReply', ctx)();
  assert.deepEqual(calls, ['model_routes_status', 'openai_call_reply']);
  assert.equal(ctx.callAssistDraftReplyRef.current, 'Fixture response');
}

// Exercise the recorder's real start → transcript → stop → save path. No microphone,
// provider account, disk storage, or network access is used by this fixture.
{
  const hookCode = ts.transpileModule(await fs.readFile('hooks/useMeetingRecorder.ts', 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const transcript = 'Synthetic project meeting transcript.';
  const meetings = route => ({ components: [{ id: 'meetings', route }] });
  const routed = meetings({ provider: 'chatgpt-subscription' });
  const defaults = meetings(null);
  const runMeeting = async ({ statuses, key = '', helper = 'ok' }) => {
    const calls = [];
    const hooks = {};
    const googleReply = 'CLEAN_TRANSCRIPT: Cleaned fixture. SUMMARY: Google summary. ACTION_ITEMS_JSON: []';
    const modules = {
      react: { useState: value => [value, noop], useRef: ref, useEffect: noop, useCallback: fn => fn },
      '../constants': { IS_OPENAI_CONTEST_BUILD: false },
      '../services/lazyOpenAIRealtimeService': {},
      '../utils/transcriptFilters': { filterTranscriptLines: lines => lines },
      '@google/genai': { GoogleGenAI: class {
        models = { generateContent: async () => { calls.push('gemini'); return { text: googleReply }; } };
      } },
    };
    vm.runInNewContext(hookCode, {
      exports: hooks, require: name => { assert.ok(Object.hasOwn(modules, name)); return modules[name]; },
      process: { env: { API_KEY: key } }, Blob, Error,
      FileReader: class { readAsDataURL() { this.result = ''; this.onloadend(); } },
      MediaRecorder: class { start() {} stop() { this.onstop(); } },
      navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
      window: { setInterval: () => 1, clearInterval: noop, setTimeout: noop },
    });
    let saved;
    const recorder = hooks.useMeetingRecorder({
      addLog: noop, setVisualData: noop, refreshTasks: async () => {}, serviceRef: ref(null),
      isWakeListening: () => false, isActiveSessionConnected: () => true,
      disconnectActiveSession: async () => {}, startWakeListener: noop,
      executeLocalAgentAction: async (action, args) => {
        calls.push(action);
        if (action === 'model_routes_status') return statuses.shift();
        if (action === 'openai_meeting_summary') {
          assert.equal(args.transcript, transcript);
          calls.push(args.routeOnly === true ? 'selected' : 'default');
          if (helper === 'timeout') throw Object.assign(new Error('Fixture timeout.'), { timeoutMs: 5000 });
          if (helper === 'missing') throw new Error('OpenAI is not set up.');
          return { transcript, summary: 'Helper summary.', actionItems: [] };
        }
        if (action === 'get_provider_client_config') return { apiKey: 'fixture-only' };
        if (action === 'save_meeting') { saved = args; return {}; }
        assert.fail(`Unexpected recorder action: ${action}`);
      },
    });
    await recorder.start('Fixture meeting', { silentMode: true });
    assert.equal(recorder.handleConversationMessage('user', transcript), true);
    await recorder.stop();
    assert.equal(saved.rawTranscript, transcript);
    return { calls, saved };
  };
  for (const key of ['', 'fixture-build-key']) {
    const success = await runMeeting({ statuses: [routed], key });
    assert.deepEqual(success.calls, ['model_routes_status', 'openai_meeting_summary', 'selected', 'save_meeting']);
    assert.equal(success.saved.summary, 'Helper summary.');
    const failed = await runMeeting({ statuses: [routed], key, helper: 'timeout' });
    assert.deepEqual(failed.calls, success.calls);
    assert.equal(failed.saved.transcript, transcript);
    assert.match(failed.saved.summary, /summary was unavailable/);
  }
  const unknown = await runMeeting({ statuses: [{}], key: 'fixture-build-key' });
  assert.deepEqual(unknown.calls, ['model_routes_status', 'save_meeting']);
  assert.equal(unknown.saved.transcript, transcript);
  const defaultTimeout = await runMeeting({ statuses: [defaults], helper: 'timeout' });
  assert.deepEqual(defaultTimeout.calls, ['model_routes_status', 'openai_meeting_summary', 'default', 'save_meeting']);
  const changed = await runMeeting({ statuses: [defaults, routed], helper: 'missing' });
  assert.deepEqual(changed.calls, ['model_routes_status', 'openai_meeting_summary', 'default', 'model_routes_status', 'save_meeting']);
  const builtIn = await runMeeting({ statuses: [defaults], key: 'fixture-build-key' });
  assert.deepEqual(builtIn.calls, ['model_routes_status', 'gemini', 'save_meeting']);
  assert.equal(builtIn.saved.summary, 'Google summary.');
  const storedKey = await runMeeting({ statuses: [defaults, defaults], helper: 'missing' });
  assert.deepEqual(storedKey.calls, ['model_routes_status', 'openai_meeting_summary', 'default', 'model_routes_status',
    'get_provider_client_config', 'gemini', 'save_meeting']);
  console.log('Meeting recorder route precedence, local transcript retention, and default providers passed.');
}
