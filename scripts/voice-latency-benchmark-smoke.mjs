import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, rmdir, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import {
  buildCombos, median, parseProbeArgs, elapsed, formatRanking, OUTPUT_DIR, elevenLabsTtfb, createElevenLabsPipeline,
  runOpenAIRealtimeTrial, runGeminiLiveTrial, runGeminiHybridTrial, runProbeMatrix, timingBaselineFor, filterCombos, withTrialTimeout, main, reportExitCode,
} from './voice-latency-benchmark.mjs';
import { normalizeElevenLabsStreamingLatency, ELEVENLABS_SPAM_CALLER_VOICE_VALUE } from '../utils/elevenLabsSegmentation.js';

// Fail closed if any test accidentally falls back to a real provider request.
globalThis.fetch = async () => { throw new Error('Unexpected network request in offline test'); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const audioFetch = async () => new Response(new Uint8Array([1, 2, 3]));
assert.equal(buildCombos({ voiceIdFor: () => 'same-synthetic-voice' }).length, 20);
assert.equal(buildCombos({ voiceIdFor: name => name === ELEVENLABS_SPAM_CALLER_VOICE_VALUE ? 'second-voice' : 'same-voice' }).length, 23);
assert.equal(buildCombos().reduce((count, item) => count + item.aliases.length + 1, 0), 29);
for (const value of [' 3 ', '3.0', '3']) assert.equal(normalizeElevenLabsStreamingLatency(value), '3');
for (const value of ['', '5', 'no', '1.5']) assert.equal(normalizeElevenLabsStreamingLatency(value), '');
assert.throws(() => elapsed({ startedAt: null }), /before the timing baseline/);
assert.match(formatRanking({ mode: 'probe', voice: 'synthetic', medianSpeechOnsetMs: 10, successfulTrials: 1, attemptedTrials: 3 }), /n=1\/3 \(failures\)/);
assert.deepEqual(parseProbeArgs(['--list=1']), { list: true, live: false, help: false });
for (const args of [['--only', 'openai'], ['--listt'], ['--onlyy=openai'], ['--list', '--list'], ['--live=false']]) assert.throws(() => parseProbeArgs(args));
assert.equal(median([20, 10]), 15);
assert.equal(median([]), null);
assert.equal((await elevenLabsTtfb('hello', 'ElevenLabs', { fetchImpl: audioFetch })).bytes, 3);
await assert.rejects(elevenLabsTtfb('hello', 'ElevenLabs', { fetchImpl: async () => new Response(new Uint8Array()) }), /empty audio/);
await assert.rejects(elevenLabsTtfb('hello', 'ElevenLabs', { fetchImpl: async () => new Response('private detail', { status: 401 }) }), error => error.message === 'ElevenLabs request failed (401)');
const pipeline = createElevenLabsPipeline('ElevenLabs Fast', { startedAt: performance.now() }, { fetchImpl: async () => { throw new Error('TTS failed'); } });
pipeline.push('This is a complete sentence that should be spoken immediately.');
await new Promise(resolve => setImmediate(resolve));
await assert.rejects(pipeline.finish(), /TTS failed/);

const socketObservations = [];
function socketClass(events = [], stall = false) {
  return class FakeSocket extends EventEmitter {
    static last;
    constructor(url, options) {
      super();
      this.constructor.last = this;
      socketObservations.push({ url, options });
      queueMicrotask(() => { if (!stall) this.emit('open'); });
    }
    send(raw) {
      const payload = JSON.parse(raw);
      if (payload.type === 'session.update') queueMicrotask(() => this.emit('message', JSON.stringify({ type: 'session.updated' })));
      if (payload.type === 'response.create') queueMicrotask(() => {
        for (const event of events) this.emit('message', JSON.stringify(event));
      });
    }
    terminate() { this.closeCount = (this.closeCount || 0) + 1; this.terminated = true; this.emit('close', 1000, 'closed'); }
  };
}
const done = { type: 'response.done', response: { status: 'completed' } };
const nativeSocket = socketClass([{ type: 'response.output_audio.delta', delta: 'AAAA' }, done]);
assert.ok(Number.isFinite((await runOpenAIRealtimeTrial({ voiceName: 'cedar' }, { WebSocketClass: nativeSocket, timeoutMs: 5000 })).firstAudioMs));
assert.equal(nativeSocket.last.terminated, true);
await assert.rejects(runOpenAIRealtimeTrial({ voiceName: 'cedar' }, { WebSocketClass: socketClass([done]), timeoutMs: 5000 }), /without audio/);
await assert.rejects(runOpenAIRealtimeTrial({ voiceName: 'cedar' }, { WebSocketClass: socketClass([{ type: 'response.done', response: { status: 'failed' } }]), timeoutMs: 5000 }), /response failed/);
const stalledSocket = socketClass([], true);
await assert.rejects(runOpenAIRealtimeTrial({ voiceName: 'cedar' }, { WebSocketClass: stalledSocket, timeoutMs: 20 }), /timed out/);
assert.equal(stalledSocket.last.terminated, true);
await new Promise(resolve => setImmediate(resolve));
assert.equal(stalledSocket.last.closeCount, 2, 'Timeout settles the inner trial and reaches its finally cleanup');
const textSocket = socketClass([{ type: 'response.output_text.delta', delta: 'Here is a short response.' }, done]);
assert.ok(Number.isFinite((await runOpenAIRealtimeTrial({ voiceName: 'ElevenLabs', elevenLabs: true }, { WebSocketClass: textSocket, fetchImpl: audioFetch, timeoutMs: 5000 })).firstAudioMs));

let geminiClosed = false;
const gemini = { live: { connect: async ({ callbacks }) => {
  callbacks.onopen();
  return {
    sendClientContent: () => callbacks.onmessage({ serverContent: { modelTurn: { parts: [{ inlineData: { data: 'AAAA' } }] }, turnComplete: true } }),
    close: () => { geminiClosed = true; },
  };
} } };
assert.ok(Number.isFinite((await runGeminiLiveTrial({ model: 'test', voiceName: 'Schedar' }, { ai: gemini, timeoutMs: 5000 })).firstAudioMs));
assert.equal(geminiClosed, true);
let stalledGeminiCloses = 0;
await assert.rejects(runGeminiLiveTrial({ model: 'test', voiceName: 'Schedar' }, {
  ai: { live: { connect: async () => ({ sendClientContent() {}, close() { stalledGeminiCloses++; } }) } }, timeoutMs: 10,
}), /timed out/);
await new Promise(resolve => setImmediate(resolve));
assert.equal(stalledGeminiCloses, 2, 'Established Gemini trial abort also reaches its finally cleanup');
const lateConnection = deferred();
const lateClosed = deferred();
await assert.rejects(runGeminiLiveTrial({ model: 'test', voiceName: 'Schedar' }, {
  ai: { live: { connect: () => lateConnection.promise } }, timeoutMs: 10,
}), /timed out/);
lateConnection.resolve({ close: () => lateClosed.resolve(true) });
assert.equal(await withTrialTimeout(() => lateClosed.promise, 'late connection cleanup', 5000), true);
let hybridSignal;
await assert.rejects(runGeminiHybridTrial({ voiceName: 'ElevenLabs' }, {
  ai: { models: { generateContentStream: async ({ config }) => { hybridSignal = config.abortSignal; return new Promise(() => {}); } } }, timeoutMs: 10,
}), /timed out/);
assert.equal(hybridSignal.aborted, true);
assert.ok(Number.isFinite((await runGeminiHybridTrial({ voiceName: 'ElevenLabs' }, {
  ai: { models: { generateContentStream: async function* () { yield { text: 'Hello there.' }; } } }, fetchImpl: audioFetch, timeoutMs: 5000,
})).firstAudioMs));

const earlySocket = socketClass([]);
class MisorderedSocket extends earlySocket {
  send(raw) {
    if (JSON.parse(raw).type === 'session.update') queueMicrotask(() => this.emit('message', JSON.stringify({ type: 'response.output_audio.delta', delta: 'AAAA' })));
  }
}
await assert.rejects(runOpenAIRealtimeTrial({ voiceName: 'cedar' }, { WebSocketClass: MisorderedSocket, timeoutMs: 5000 }), /before the timing baseline/);
await assert.rejects(runGeminiLiveTrial({ voiceName: 'Schedar', model: 'synthetic' }, {
  ai: { live: { connect: async ({ callbacks }) => {
    callbacks.onmessage({ serverContent: { turnComplete: true } });
    return { sendClientContent() {}, close() {} };
  } } }, timeoutMs: 5000,
}), /before the timing baseline/);
const ttsStarted = deferred(); const releaseTts = deferred();
let ttsFinished; let hybridSettled = false;
const hybridCompletion = runGeminiHybridTrial({ voiceName: 'ElevenLabs' }, {
  ai: { models: { generateContentStream: async function* () { yield { text: 'Hello there.' }; } } },
  fetchImpl: async () => { ttsStarted.resolve(); await releaseTts.promise; ttsFinished = performance.now(); return audioFetch(); }, timeoutMs: 5000,
}).finally(() => { hybridSettled = true; });
await withTrialTimeout(() => ttsStarted.promise, 'TTS started', 5000);
assert.equal(hybridSettled, false, 'Probe must wait for the held TTS response');
releaseTts.resolve();
const hybridComplete = await hybridCompletion;
assert.equal(hybridComplete.connectMs, null, 'HTTP connect was not measured');
assert.ok(hybridComplete.totalMs >= ttsFinished - hybridComplete.startedAt, 'Probe completion includes TTS completion');
assert.equal(timingBaselineFor('gemini-35-hybrid'), 'http-request-start');
for (const mode of ['gemini-live+11labs', 'openai-rt+11labs-ws-probe']) assert.equal(timingBaselineFor(mode), 'established-session+http-tts');
for (const mode of ['gemini-live', 'gemini-live-31', 'openai-realtime-ws-probe']) assert.equal(timingBaselineFor(mode), 'established-session');
let ttsAbortSignal; let ttsAborted = false;
await assert.rejects(runOpenAIRealtimeTrial({ voiceName: 'ElevenLabs', elevenLabs: true }, {
  WebSocketClass: socketClass([{ type: 'response.output_text.delta', delta: 'A synthetic full sentence.' }, done]), timeoutMs: 20,
  fetchImpl: (_url, { signal }) => { ttsAbortSignal = signal; return new Promise((_, reject) => signal.addEventListener('abort', () => { ttsAborted = true; reject(new Error('Synthetic TTS cancelled')); }, { once: true })); },
}), /timed out/);
assert.equal(ttsAborted, true); assert.equal(ttsAbortSignal.aborted, true);
assert.match(formatRanking({ mode: 'gemini-35-hybrid' }), /http-request-start/);
assert.deepEqual(filterCombos(buildCombos(), 'OpenAI').map(combo => combo.mode), filterCombos(buildCombos(), 'openai').map(combo => combo.mode));

// Pin all duplicated defaults without reading or evaluating the operator's env.
const constantsSource = await readFile(new URL('../constants.ts', import.meta.url), 'utf8');
const benchmarkSource = await readFile(new URL('./voice-latency-benchmark.mjs', import.meta.url), 'utf8');
for (const name of ['GEMINI_LIVE_25_MODEL', 'GEMINI_LIVE_31_MODEL', 'GEMINI_TEXT_BRAIN_MODEL', 'OPENAI_REALTIME_MODEL', 'ELEVENLABS_TTS_MODEL', 'ELEVENLABS_OUTPUT_FORMAT', 'ELEVENLABS_SPEED', 'ELEVENLABS_OPTIMIZE_STREAMING_LATENCY']) {
  const expression = new RegExp(`process\\.env\\.${name}\\s*\\|\\|\\s*('[^']*'|[0-9.]+)`);
  const appDefault = constantsSource.match(expression)?.[1];
  const probeDefault = benchmarkSource.match(expression)?.[1];
  assert.notEqual(appDefault, undefined, `Find app default for ${name}`);
  assert.equal(probeDefault, appDefault, `Benchmark default drifted from app: ${name}`);
}

// A malformed asynchronous provider callback rejects its trial instead of
// escaping the emitter/SDK and crashing every remaining combination.
for (const malformed of [null, { type: 123 }]) {
  await assert.rejects(runOpenAIRealtimeTrial({ voiceName: 'cedar' }, { WebSocketClass: socketClass([malformed]), timeoutMs: 5000 }), /OpenAI Realtime event failed/);
}
class SendThrowsSocket extends socketClass([]) { send() { throw new Error('synthetic send failure'); } }
await assert.rejects(runOpenAIRealtimeTrial({ voiceName: 'cedar' }, { WebSocketClass: SendThrowsSocket, timeoutMs: 5000 }), /synthetic send failure/);
await assert.rejects(runGeminiLiveTrial({ model: 'synthetic', voiceName: 'Schedar' }, {
  ai: { live: { connect: async ({ callbacks }) => ({
    sendClientContent: () => queueMicrotask(() => callbacks.onmessage({ serverContent: { modelTurn: { parts: {} } } })), close() {},
  }) } }, timeoutMs: 5000,
}), /Gemini Live event failed/);

const scratch = await mkdtemp(path.join(os.tmpdir(), 'jasper-benchmark-smoke-'));
const script = fileURLToPath(new URL('./voice-latency-benchmark.mjs', import.meta.url));
// Do not inherit provider credentials or runtime configuration into subprocesses.
const childEnv = { PATH: process.env.PATH };
const ownedReports = [];
const reportsExisted = await access(OUTPUT_DIR).then(() => true, () => false);
try {
  const list = spawnSync(process.execPath, [script, '--list'], { cwd: scratch, env: childEnv, encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  assert.equal(list.stdout.trim().split('\n').length, 21);
  assert.match(list.stdout, /openai-realtime-ws-probe/);
  assert.match(list.stdout, /same probe configuration/);
  assert.match(list.stdout, /environment variables only; saved app voice settings are not read/);
  const alias = spawnSync(process.execPath, [script, '--list', '--only=Jarvis'], { cwd: scratch, env: childEnv, encoding: 'utf8' });
  assert.equal(alias.status, 0, alias.stderr);
  assert.equal(alias.stdout.trim().split('\n').length, 4);
  const skipped = spawnSync(process.execPath, [script, '--live', '--trials=1'], { cwd: scratch, env: childEnv, encoding: 'utf8' });
  const reportFile = skipped.stdout.match(/Saved \(complete\): (.+\.json)/)?.[1];
  if (reportFile) ownedReports.push(reportFile, reportFile.replace(/\.json$/, '.md'));
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.equal((skipped.stdout.match(/^SKIP/gm) || []).length, 20);
  assert.ok(reportFile, 'Keyless CLI did not announce a completed JSON report');
  assert.equal(path.dirname(reportFile), path.resolve(OUTPUT_DIR));
  const report = JSON.parse(await readFile(reportFile, 'utf8'));
  assert.equal(report.results.length, 20);
  assert.deepEqual(await readdir(scratch), []);
  assert.match(await readFile(ownedReports[1], 'utf8'), /direct-key WebSocket probes/);
  assert.ok(report.results.every(result => result.skipped));
  assert.equal(report.status, 'complete');
  assert.equal(report.completedCombinations, 0);
  assert.equal(report.skippedCombinations, 20);
  const skippedMarkdown = await readFile(ownedReports[1], 'utf8');
  assert.match(skippedMarkdown, /completed combinations: 0; skipped: 20; planned: 20/);
  assert.match(skippedMarkdown, /skipped: missing keys: .*same probe configuration:/);
  assert.match(skippedMarkdown, /No warmup is performed/);
  assert.match(report.measurement, /HTTP hybrid starts before connection setup with connect time unmeasured/);
  assert.equal(report.runConfiguration.timeoutMs, 45000);
  assert.equal(report.runConfiguration.elevenLabs.optimizeStreamingLatency, null);
  assert.equal(report.configurationProvenance, 'prompt and settings captured by all built provider probes');
  assert.match(skippedMarkdown, /Effective per-trial timeout: 45000 ms/);
  assert.match(skipped.stdout, /Report \(partial until complete\):/);
  assert.match(skipped.stdout, /Saved \(complete\):/);

  // Report provenance comes from built probe closures, not a separately supplied label.
  const captured = buildCombos({ prompt: 'Captured synthetic prompt', timeoutMs: 10000 });
  await assert.rejects(runProbeMatrix({ combos: captured, prompt: 'Different label', outputDir: path.join(scratch, 'must-not-write') }), /Reported prompt differs/);
  await assert.rejects(runProbeMatrix({ combos: captured, timeoutMs: 45000, outputDir: path.join(scratch, 'must-not-write') }), /Reported configuration differs/);
  assert.equal(await access(path.join(scratch, 'must-not-write')).then(() => true, () => false), false);
  const derived = await runProbeMatrix({ combos: captured, available: {}, outputDir: path.join(scratch, 'captured'), log: () => {} });
  assert.equal(derived.report.prompt, 'Captured synthetic prompt');
  assert.equal(derived.report.runConfiguration.timeoutMs, 10000);
  assert(derived.report.results.every(row => row.skipped));

  // Fresh imports resolve two different, nonsecret provider configurations. All
  // combinations skip (no keys) and network is disabled as an additional guard.
  const configuredReports = [];
  for (const [suffix, timeout, speed, latency] of [['a', 10000, '0.9', '3.0'], ['b', 60000, '1.1', 'invalid']]) {
    const output = path.join(scratch, `configuration-${suffix}`);
    const modelEnv = Object.fromEntries(['GEMINI_LIVE_25_MODEL', 'GEMINI_LIVE_31_MODEL', 'GEMINI_TEXT_BRAIN_MODEL', 'OPENAI_REALTIME_MODEL', 'ELEVENLABS_TTS_MODEL'].map(name => [name, `${name.toLowerCase()}-${suffix}`]));
    const values = { ...childEnv, ...modelEnv, ELEVENLABS_OUTPUT_FORMAT: `mp3_fixture_${suffix}`, ELEVENLABS_SPEED: speed, ELEVENLABS_OPTIMIZE_STREAMING_LATENCY: latency,
      ELEVENLABS_VOICE_ID: 'private-voice-canary', ELEVENLABS_SPAM_CALLER_VOICE_ID: 'private-spam-canary', UNRELATED_PRIVATE_SETTING: 'private-env-canary' };
    const runSource = `import {main,runProbeMatrix} from ${JSON.stringify(pathToFileURL(script).href)};
globalThis.fetch=async()=>{throw new Error('No network in configuration fixture')};
process.exitCode=await main(['--live','--trials=1','--timeout=${timeout}'],{runMatrix: options=>runProbeMatrix({...options,outputDir:${JSON.stringify(output)}})});`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', runSource], { cwd: scratch, env: values, encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    const files = await readdir(output);
    const json = await readFile(path.join(output, files.find(name => name.endsWith('.json'))), 'utf8');
    const md = await readFile(path.join(output, files.find(name => name.endsWith('.md'))), 'utf8');
    const result = JSON.parse(json);
    configuredReports.push(result);
    assert(result.results.every(row => row.skipped));
    assert.deepEqual(result.runConfiguration.models, modelEnv);
    assert.equal(result.runConfiguration.timeoutMs, timeout);
    assert.equal(result.runConfiguration.elevenLabs.outputFormat, `mp3_fixture_${suffix}`);
    assert.equal(result.runConfiguration.elevenLabs.speed, Number(speed));
    assert.equal(result.runConfiguration.elevenLabs.optimizeStreamingLatency, suffix === 'a' ? '3' : null);
    for (const text of [md, child.stdout]) {
      for (const model of Object.values(modelEnv)) assert(text.includes(model));
      assert(text.includes(`Effective per-trial timeout: ${timeout} ms`));
      assert(text.includes(`output format=mp3_fixture_${suffix}; speed=${speed}; optimize_streaming_latency=${suffix === 'a' ? '3' : 'omitted'}`));
      assert.match(text, /output=native audio; timing baseline=established-session/);
      assert.match(text, /gemini-35-hybrid: .*output=text \+ ElevenLabs HTTP TTS.*timing baseline=http-request-start/);
    }
    for (const row of result.results) assert.deepEqual(row.configuration, result.runConfiguration.modes[row.mode]);
    assert.doesNotMatch(json + md + child.stdout, /private-voice-canary|private-spam-canary|private-env-canary|ELEVENLABS_VOICE_ID|UNRELATED_PRIVATE_SETTING/);
  }
  assert.notDeepEqual(configuredReports[0].runConfiguration, configuredReports[1].runConfiguration);
  // Invalid identifiers never become raw diagnostics, report content or CLI text.
  const inspectSource = `import {resolvedRunConfiguration} from ${JSON.stringify(pathToFileURL(script).href)}; try {console.log(JSON.stringify(resolvedRunConfiguration()))} catch(error) {console.error(error.message);process.exitCode=1}`;
  for (const invalidModel of ['secret-private-canary', 'model-secret-private-canary-suffix', 'model\nprivate-canary', 'x'.repeat(161), 'sk-private-canary']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', inspectSource], { cwd: scratch, env: { ...childEnv, OPENAI_REALTIME_MODEL: invalidModel, OPENAI_API_KEY: 'secret-private-canary' }, encoding: 'utf8' });
    assert.equal(child.status, 1); assert.equal(child.stdout, '');
    assert.match(child.stderr, /Invalid benchmark setting OPENAI_REALTIME_MODEL/);
    assert.doesNotMatch(child.stderr, /private-canary|x{161}/);
  }
  const incrementalDir = path.join(scratch, 'incremental');
  const secondStarted = deferred(); const releaseSecond = deferred();
  let incrementalPath; let nativeTrial = 0;
  const logs = []; const snapshots = [];
  const incremental = runProbeMatrix({
    outputDir: incrementalDir, trials: 2, prompt: 'Synthetic fixture only.',
    log: message => { logs.push(message); incrementalPath ||= message.match(/^Report \(partial until complete\): (.+\.json)/)?.[1]; },
    combos: [
      { mode: 'openai-realtime-ws-probe', voice: 'synthetic', aliases: [], needs: [], run: async () => {
        const snapshot = JSON.parse(await readFile(incrementalPath, 'utf8'));
        snapshots.push(snapshot);
        nativeTrial++;
        return runOpenAIRealtimeTrial({ voiceName: 'cedar' }, { WebSocketClass: socketClass(nativeTrial === 1 ? [null] : [{ type: 'response.output_audio.delta', delta: 'AAAA' }, done]), timeoutMs: 5000 });
      } },
      { mode: 'gemini-35-hybrid', voice: 'synthetic', aliases: [], needs: [], run: async () => { secondStarted.resolve(); await releaseSecond.promise; return hybridComplete; } },
      { mode: 'gemini-live+11labs', voice: 'synthetic', aliases: [], needs: [], run: async () => ({ ...hybridComplete, connectMs: 2 }) },
    ],
  });
  incremental.catch(() => undefined);
  try {
    await withTrialTimeout(() => secondStarted.promise, 'second combination started', 5000);
    const partial = JSON.parse(await readFile(incrementalPath, 'utf8'));
    assert.equal(partial.status, 'running');
    assert.equal(partial.completedCombinations, 1);
    assert.equal(partial.results[0].successfulTrials, 1);
    assert.equal(partial.results[0].attemptedTrials, 2);
    assert.equal(partial.results[0].trials[0].error, 'PROVIDER_TRIAL_FAILED (details omitted to protect credentials)');
    assert.match(await readFile(incrementalPath.replace(/\.json$/, '.md'), 'utf8'), /running report is partial/);
    releaseSecond.resolve();
    const completed = await incremental;
    assert.equal(completed.report.status, 'complete');
    assert.match(completed.report.configurationProvenance, /unverified for injected combinations/);
    assert(logs.findIndex(line => line.startsWith('Saved (complete):')) > logs.findIndex(line => line.startsWith('OK    gemini-live+11labs')));
    assert.deepEqual(snapshots.map(snapshot => snapshot.status), ['running', 'running']);
    assert.deepEqual(snapshots.map(snapshot => snapshot.results[0].attemptedTrials), [0, 1], 'Every completed trial persists before the next starts');
    assert.equal(completed.report.results[1].trials[0].connectMs, null);
    assert.match(await readFile(completed.mdPath, 'utf8'), /gemini-35-hybrid \| synthetic \| http-request-start/);
    assert.equal(logs.filter(line => /fastest first in this group only/.test(line)).length, 3);
    assert.match(logs.find(line => line.startsWith('OK    gemini-35-hybrid')), /connect unmeasured/);
    assert.deepEqual((await readdir(incrementalDir)).filter(file => file.endsWith('.tmp')), []);
  } finally { releaseSecond.resolve(); await incremental.catch(() => undefined); }
  for (const helpArgs of [['--help'], ['-h'], ['--help', '--trials=1.5'], ['--bad-input', '-h']]) {
    const help = spawnSync(process.execPath, [script, ...helpArgs], { cwd: scratch, env: childEnv, encoding: 'utf8' });
    assert.equal(help.status, 0); assert.match(help.stdout, /Usage:/); assert.doesNotMatch(help.stdout, /^(?:Saved|Report \(partial)/m);
  }
  const listWins = spawnSync(process.execPath, [script, '--list', '--live'], { cwd: scratch, env: childEnv, encoding: 'utf8' });
  assert.equal(listWins.status, 0); assert.doesNotMatch(listWins.stdout, /^(?:Saved|Report \(partial)|^SKIP/m);

  // Assertions remain outside trial/writer callbacks, where matrix containment
  // intentionally converts throws into results instead of failing this smoke.
  let runCount = 0; let writeCount = 0; const persistLogs = [];
  const synthetic = { mode: 'gemini-live', voice: 'synthetic', aliases: [], needs: [], run: async () => { runCount++; return { firstAudioMs: 1, totalMs: 2, connectMs: 3 }; } };
  const recovered = await runProbeMatrix({ combos: [synthetic, synthetic], trials: 2, outputDir: path.join(scratch, 'write-recovery'), log: message => persistLogs.push(message),
    writeReport: (file, contents) => { if (++writeCount === 5) throw Object.assign(new Error('Synthetic disk full'), { code: 'ENOSPC' }); writeFileSync(file, contents); },
  });
  assert.equal(runCount, 4); assert.equal(recovered.report.completedCombinations, 2);
  assert.equal(recovered.report.persistFailures, 1); assert.equal(recovered.finalPersistSucceeded, true);
  assert.equal(reportExitCode(recovered.report), 1, 'A recovered report-write failure still produces a nonzero operator result');
  assert.equal(JSON.parse(await readFile(recovered.jsonPath, 'utf8')).status, 'complete');
  assert.equal(JSON.parse(await readFile(recovered.jsonPath, 'utf8')).persistFailures, 1);
  assert.match(persistLogs.join('\n'), /ENOSPC.*continuing with results in memory/);
  assert.match(persistLogs.join('\n'), /final save succeeded/);
  runCount = 0;
  const unavailableLogs = [];
  const unavailable = await runProbeMatrix({ combos: [synthetic, synthetic], trials: 2, outputDir: path.join(scratch, 'write-failure'), log: message => unavailableLogs.push(message), writeReport: () => { throw Object.assign(new Error('Synthetic unavailable'), { code: 'EIO' }); } });
  assert.equal(runCount, 4); assert.equal(unavailable.report.status, 'complete');
  assert.equal(unavailable.finalPersistSucceeded, false); assert(unavailable.report.persistFailures > 1);
  assert.equal(reportExitCode(unavailable.report), 1);
  assert.equal(unavailableLogs.filter(line => line.startsWith('Report write failed')).length, 2);
  assert(unavailable.report.persistFailures > 2);
  assert.doesNotMatch(unavailableLogs.join('\n'), /Saved \(complete\)/);
  const blockedOutput = path.join(scratch, 'blocked-output');
  writeFileSync(blockedOutput, 'Preserve this synthetic output-path obstruction.'); runCount = 0;
  const blocked = await runProbeMatrix({ combos: [synthetic, synthetic], trials: 2, outputDir: blockedOutput, log: () => {} });
  assert.equal(runCount, 4); assert.equal(blocked.finalPersistSucceeded, false);
  assert.equal(await readFile(blockedOutput, 'utf8'), 'Preserve this synthetic output-path obstruction.');
  // Invoke the exported CLI main with synthetic combinations and a synthetic key;
  // only the same return-to-process.exitCode mapping as the entry point is used.
  const failedOutput = path.join(scratch, 'failed-cli');
  const failedCliSource = `import {main,runProbeMatrix} from ${JSON.stringify(pathToFileURL(script).href)};
globalThis.fetch=async()=>{throw new Error('No network in failure fixture')};
const privateMessage='https://provider.invalid/ws?key=query-secret-canary&api_key=other-secret-canary '+process.env.GEMINI_API_KEY+'\\n'+ 'private-response-canary'.repeat(1000);
const failures=[new Error(privateMessage), privateMessage, {get message(){throw new Error('Untrusted message getter must not run')}, toString(){throw new Error('Untrusted string conversion must not run')}}];
process.exitCode = await main(['--live','--trials=3'], {makeCombos: () => [{mode:'synthetic',voice:'synthetic',aliases:[],needs:[],run:async()=>{throw failures.shift()}}], runMatrix: options => runProbeMatrix({...options,outputDir:${JSON.stringify(failedOutput)}})});`;
  const failedCli = spawnSync(process.execPath, ['--input-type=module', '-e', failedCliSource], { cwd: scratch, env: { ...childEnv, GEMINI_API_KEY: 'synthetic-known-key-canary' }, encoding: 'utf8' });
  assert.equal(failedCli.status, 1); assert.equal(failedCli.stderr, '');
  assert.equal((failedCli.stdout.match(/^FAIL .*PROVIDER_TRIAL_FAILED \(details omitted to protect credentials\)$/gm) || []).length, 3);
  const failedFiles = await readdir(failedOutput);
  assert.equal(failedFiles.length, 2);
  const failedJson = await readFile(path.join(failedOutput, failedFiles.find(name => name.endsWith('.json'))), 'utf8');
  const failedMd = await readFile(path.join(failedOutput, failedFiles.find(name => name.endsWith('.md'))), 'utf8');
  assert.deepEqual(JSON.parse(failedJson).results[0].trials.map(trial => trial.error), Array(3).fill('PROVIDER_TRIAL_FAILED (details omitted to protect credentials)'));
  assert.doesNotMatch(failedJson + failedMd + failedCli.stdout + failedCli.stderr, /query-secret-canary|other-secret-canary|synthetic-known-key-canary|private-response-canary|Untrusted|provider\.invalid/);
  const optionCaptures = []; let matrixOptions;
  assert.equal(await main(['--live', '--trials=2', '--prompt=Synthetic CLI prompt', '--timeout=10000'], { log: () => {}, makeCombos: options => { optionCaptures.push(options); return [synthetic]; }, runMatrix: async options => { matrixOptions = options; return { report: { persistFailures: 0, results: [] } }; } }), 0);
  assert.equal(optionCaptures[0].timeoutMs, 10000); assert.equal(optionCaptures[0].prompt, 'Synthetic CLI prompt');
  assert.equal(matrixOptions.trials, 2); assert.equal(matrixOptions.prompt, 'Synthetic CLI prompt');
  assert.equal(matrixOptions.timeoutMs, 10000);
  const upper = spawnSync(process.execPath, [script, '--list', '--only=OpenAI'], { cwd: scratch, env: childEnv, encoding: 'utf8' });
  assert.equal(upper.status, 0); assert.equal((upper.stdout.match(/^openai-/gm) || []).length, 12);
  for (const arg of ['--trials=Infinity', '--trials=1.5', '--only=no-such-pipeline', '--listt', '--onlyy=openai', '--trials=1', '--timeout=9999', '--timeout=300001', '--timeout=Infinity']) {
    const invalid = spawnSync(process.execPath, [script, arg], { cwd: scratch, env: childEnv, encoding: 'utf8' });
    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, /^Benchmark failed: [^\n]+\n$/);
    assert.doesNotMatch(invalid.stdout, /^(?:Saved|Report \(partial)/m);
  }
} finally {
  for (const reportFile of ownedReports) {
    if (path.dirname(reportFile) === path.resolve(OUTPUT_DIR)) await rm(reportFile, { force: true });
  }
  if (!reportsExisted) await rmdir(OUTPUT_DIR).catch(error => { if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error; });
  await rm(scratch, { recursive: true, force: true });
}
for (const { url, options } of socketObservations) {
  assert.match(url, /^wss:\/\/api\.openai\.com\/v1\/realtime/);
  assert.ok(Object.hasOwn(options.headers, 'Authorization'));
}
console.log('Voice latency benchmark smoke passed (offline providers, cleanup, errors, medians, CLI skip/list).');
