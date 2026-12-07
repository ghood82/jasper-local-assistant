#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { OpenAIRealtimeWebSocket } from '@openai/agents/realtime';

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const hit = args.find(arg => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};

const AGENT_URL = String(argValue('agent-url', process.env.JASPER_AGENT_URL || 'http://127.0.0.1:8899')).replace(/\/$/, '');
const MODELS = String(argValue('models', 'gpt-realtime-2.1,gpt-realtime-2')).split(',').map(value => value.trim()).filter(Boolean);
const LATENCY_TRIALS = Math.max(1, Number(argValue('latency-trials', '20')) || 20);
const INTERRUPTION_TRIALS = Math.max(1, Number(argValue('interruption-trials', '20')) || 20);
const TIMEOUT_MS = Math.max(5000, Number(argValue('timeout-ms', '30000')) || 30000);
const VOICE = String(argValue('voice', 'cedar'));
const REASONING_EFFORT = String(argValue('reasoning', 'low'));
const SAY_VOICE = String(argValue('say-voice', 'Samantha'));
const TRANSCRIPT_CASE_IDS = String(argValue('transcript-case', '')).split(',').map(value => value.trim()).filter(Boolean);
const QUICK = args.includes('--quick');
const TRANSCRIPTION_ONLY = args.includes('--transcription-only');
const effectiveLatencyTrials = QUICK ? Math.min(3, LATENCY_TRIALS) : LATENCY_TRIALS;
const effectiveInterruptionTrials = QUICK ? Math.min(3, INTERRUPTION_TRIALS) : INTERRUPTION_TRIALS;

const now = () => performance.now();
const round = value => Number.isFinite(value) ? Math.round(value) : null;
const percentile = (values, fraction) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
};
const median = values => percentile(values, 0.5);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class EventQueue {
  constructor(label) {
    this.label = label;
    this.events = [];
    this.waiters = [];
  }

  push(event) {
    const index = this.waiters.findIndex(waiter => waiter.predicate(event));
    if (index >= 0) {
      const [waiter] = this.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(event);
      return;
    }
    this.events.push(event);
    if (this.events.length > 1000) this.events.shift();
  }

  next(predicate, timeoutMs = TIMEOUT_MS) {
    const index = this.events.findIndex(predicate);
    if (index >= 0) return Promise.resolve(this.events.splice(index, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const waiterIndex = this.waiters.indexOf(waiter);
        if (waiterIndex >= 0) this.waiters.splice(waiterIndex, 1);
        reject(new Error(`${this.label} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }
}

async function localAgentAction(action, actionArgs = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const requestId = `audio-matrix-${action}-${randomUUID()}`;
    try {
      const response = await fetch(`${AGENT_URL}/action`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Jasper-Request-Id': requestId,
        },
        body: JSON.stringify({ action, args: actionArgs, requestId }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        const error = new Error(result.message || `Local agent returned ${response.status}`);
        error.status = response.status;
        error.code = result.errorCode || '';
        throw error;
      }
      return result;
    } catch (error) {
      lastError = error;
      const retryable = !error?.status || Number(error.status) >= 500;
      if (!retryable || attempt === 3) throw error;
      await sleep(500 * attempt);
    }
  }
  throw lastError || new Error(`Local agent action ${action} failed`);
}

async function openTransport(model, overrides = {}) {
  const mintedAt = now();
  const secret = await localAgentAction('openai_realtime_client_secret', {
    model,
    reasoningEffort: REASONING_EFFORT,
  });
  const actualModel = String(secret.model || model);
  const clientSecret = String(secret.clientSecret || '').trim();
  if (!clientSecret) throw new Error(`No client secret returned for ${model}`);

  const transport = new OpenAIRealtimeWebSocket();
  const raw = new EventQueue(`${model} transport event`);
  const audio = new EventQueue(`${model} audio`);
  const responseCreatedCounts = new Map();
  transport.on('*', event => {
    raw.push(event);
    if (event?.type === 'response.created' && event?.response?.id) {
      const responseId = String(event.response.id);
      responseCreatedCounts.set(responseId, (responseCreatedCounts.get(responseId) || 0) + 1);
    }
  });
  transport.on('error', event => raw.push({ type: 'transport_error_observed', event }));
  transport.on('audio', event => audio.push({ ...event, receivedAt: now() }));
  const connectStartedAt = now();
  await transport.connect({
    apiKey: clientSecret,
    model: actualModel,
    initialSessionConfig: {
      model: actualModel,
      instructions: 'You are JASPER. Follow the requested output exactly and keep responses concise.',
      outputModalities: ['audio'],
      reasoning: { effort: REASONING_EFFORT },
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24000 },
          noiseReduction: { type: 'near_field' },
          transcription: {
            model: 'gpt-4o-mini-transcribe',
            language: 'en',
            prompt: 'Transcribe English speech exactly. Preserve names, letters, numbers, dates, and addresses.',
          },
          turnDetection: null,
        },
        output: {
          format: { type: 'audio/pcm', rate: 24000 },
          voice: VOICE,
        },
      },
      tools: [],
      toolChoice: 'auto',
      ...overrides,
    },
  });
  return {
    transport,
    raw,
    audio,
    requestedModel: model,
    actualModel,
    secretMintMs: now() - mintedAt,
    connectMs: now() - connectStartedAt,
    responseCreatedCounts,
  };
}

async function waitForResponseDone(raw, responseId) {
  return raw.next(event => event?.type === 'response.done' && (!responseId || event?.response?.id === responseId));
}

async function latencyTrial(session, trial) {
  const startedAt = now();
  session.transport.sendMessage(`Latency probe ${trial}. Reply with only the word ready.`, {}, { triggerResponse: true });
  const firstAudio = await session.audio.next(event => event.receivedAt >= startedAt);
  const responseId = String(firstAudio.responseId || '');
  const done = await waitForResponseDone(session.raw, responseId);
  const responseStatus = String(done?.response?.status || 'unknown');
  return {
    speechOnsetMs: firstAudio.receivedAt - startedAt,
    responseId,
    responseStatus,
    responseCreatedCount: session.responseCreatedCounts.get(responseId) || 0,
  };
}

async function runLatencyComparison(models) {
  const sessions = new Map();
  const trialsByModel = new Map(models.map(model => [model, []]));
  try {
    for (const model of models) sessions.set(model, await openTransport(model));
    for (let index = 0; index < effectiveLatencyTrials; index += 1) {
      const order = index % 2 === 0 ? models : [...models].reverse();
      for (const model of order) {
        const result = await latencyTrial(sessions.get(model), index + 1);
        trialsByModel.get(model).push(result);
        console.log(`LATENCY-PAIRED ${model} ${index + 1}/${effectiveLatencyTrials}: ${round(result.speechOnsetMs)}ms status=${result.responseStatus}`);
      }
    }
  } finally {
    for (const session of sessions.values()) session.transport.close();
  }
  return models.map(model => {
    const session = sessions.get(model);
    const trials = trialsByModel.get(model);
    const timings = trials.map(trial => trial.speechOnsetMs);
    return {
      requestedModel: model,
      actualModel: session.actualModel,
      secretMintMs: round(session.secretMintMs),
      connectMs: round(session.connectMs),
      trials: trials.map(trial => ({ ...trial, speechOnsetMs: round(trial.speechOnsetMs) })),
      medianSpeechOnsetMs: round(median(timings)),
      p95SpeechOnsetMs: round(percentile(timings, 0.95)),
      duplicateResponseCount: trials.filter(trial => trial.responseCreatedCount > 1).length,
    };
  });
}

async function interruptionTrial(session, trial) {
  const existingResponseIds = new Set(session.responseCreatedCounts.keys());
  const startedAt = now();
  session.transport.sendMessage(`Interruption probe ${trial}. Count slowly from one to fifty.`, {}, { triggerResponse: true });
  const firstAudio = await session.audio.next(event => event.receivedAt >= startedAt);
  const interruptedResponseId = String(firstAudio.responseId || '');
  session.transport.interrupt(true);
  const interruptedDone = await waitForResponseDone(session.raw, interruptedResponseId);
  const recoveryStartedAt = now();
  session.transport.sendMessage('Reply with only the word blue.', {}, { triggerResponse: true });
  const recoveredAudio = await session.audio.next(event => event.receivedAt >= recoveryStartedAt && event.responseId !== interruptedResponseId);
  const recoveryResponseId = String(recoveredAudio.responseId || '');
  const recoveredDone = await waitForResponseDone(session.raw, recoveryResponseId);
  const createdResponseIds = Array.from(session.responseCreatedCounts.keys())
    .filter(responseId => !existingResponseIds.has(responseId));
  const noDuplicateResponses = createdResponseIds.length === 2
    && createdResponseIds.includes(interruptedResponseId)
    && createdResponseIds.includes(recoveryResponseId)
    && createdResponseIds.every(responseId => session.responseCreatedCounts.get(responseId) === 1);
  return {
    interruptedResponseId,
    interruptionStatus: String(interruptedDone?.response?.status || 'unknown'),
    recoveryResponseId,
    recoveryStatus: String(recoveredDone?.response?.status || 'unknown'),
    recoverySpeechOnsetMs: recoveredAudio.receivedAt - recoveryStartedAt,
    createdResponseIds,
    noDuplicateResponses,
    success: Boolean(
      interruptedResponseId
      && recoveryResponseId
      && interruptedResponseId !== recoveryResponseId
      && String(interruptedDone?.response?.status || '') === 'cancelled'
      && String(recoveredDone?.response?.status || '') === 'completed'
      && noDuplicateResponses
    ),
  };
}

async function runInterruptions(model) {
  const session = await openTransport(model, {
    instructions: 'For interruption probes, count from one to fifty slowly and do not stop early. For recovery probes, follow the exact short reply instruction.',
  });
  const trials = [];
  try {
    for (let index = 0; index < effectiveInterruptionTrials; index += 1) {
      const result = await interruptionTrial(session, index + 1);
      trials.push(result);
      console.log(`INTERRUPT ${model} ${index + 1}/${effectiveInterruptionTrials}: ${result.success ? 'pass' : 'fail'} recovery=${round(result.recoverySpeechOnsetMs)}ms`);
    }
  } finally {
    session.transport.close();
  }
  const successes = trials.filter(trial => trial.success).length;
  return {
    requestedModel: model,
    actualModel: session.actualModel,
    successes,
    attempts: trials.length,
    successRate: trials.length ? successes / trials.length : 0,
    trials: trials.map(trial => ({ ...trial, recoverySpeechOnsetMs: round(trial.recoverySpeechOnsetMs) })),
  };
}

const TRANSCRIPT_CASES = [
  { id: 'name-1', text: 'My name is Alex Morgan.' },
  { id: 'name-2', text: 'Schedule time with Siobhan McCarthy.' },
  { id: 'email-1', text: 'The email is Alex dot Morgan at example dot com.', aliases: ['The email is alex.morgan@example.com.'] },
  { id: 'email-2', text: 'Send it to Delta seven at Jasper dot A I.', aliases: ['Send it to delta7@jasper.ai.', 'Send it to delta7 at jasper.ai.'] },
  { id: 'code-1', text: 'The confirmation code is A seven K nine Q two.', aliases: ['The confirmation code is A7K9Q2.'] },
  { id: 'code-2', text: 'The access code is H D P dash four two B.', aliases: ['The access code is HDP-42B.'] },
  { id: 'mixed-1', text: 'Use account X nine seven B C three.', aliases: ['Use account X97BC3.'] },
  { id: 'mixed-2', text: 'The serial number is M. Four. N. Eight. T. Two.', aliases: ['The serial number is M4N8T2.'], voice: 'Daniel' },
  { id: 'date-1', text: 'The appointment is July twenty ninth twenty twenty six.', aliases: ['The appointment is July 29th 2026.', 'The appointment is July 29 2026.'] },
  { id: 'date-2', text: 'Move it to September third at ten thirty A M.', aliases: ['Move it to September 3rd at 10:30 AM.', 'Move it to September 3rd at 10:30 A.M.'] },
  { id: 'address-1', text: 'The address is one two three four Market Street.', aliases: ['The address is 1234 Market Street.'] },
  { id: 'address-2', text: 'Meet me at nine zero one South Lake Avenue.', aliases: ['Meet me at 901 South Lake Avenue.'] },
  { id: 'phone-1', text: 'The phone number is four one five five five five zero one nine nine.', aliases: ['The phone number is 415-555-0199.'] },
  { id: 'amount-1', text: 'The total is one hundred forty two dollars and seventy five cents.', aliases: ['The total is $142.75.'] },
  { id: 'correction-1', text: 'The code is A seven, correction, A eight.', aliases: ['The code is A7. Correction A8.'] },
  { id: 'correction-2', text: 'The room is twelve, no, room twenty one.', aliases: ['The room is 12. No room 21.'] },
  { id: 'order-1', text: 'The order number is seven four nine two.', aliases: ['The order number is 7492.'] },
  { id: 'flight-1', text: 'The flight code is Bravo six two.', aliases: ['The flight code is Bravo 62.', 'The flight code is BRAVO62.'] },
  { id: 'user-id-1', text: 'The user I D is Kilo three Echo nine.', aliases: ['The user ID is Kilo 3 Echo 9.', 'The user ID is Kilo3Echo9.'], voice: 'Daniel' },
  { id: 'postal-1', text: 'The postal code is nine four one zero seven.', aliases: ['The postal code is 94107.'] },
  { id: 'noise-1', text: 'The project name is Northern Star.', noise: 0.025, set: 'resilience' },
  { id: 'noise-2', text: 'The reference is capital Z six P three.', aliases: ['The reference is Z6P3.', 'The reference is capital Z6P3.'], noise: 0.04, tone: 0.025, set: 'resilience' },
  { id: 'pause-1', parts: ['Remember alpha five.', 'Then remember beta nine.'], aliases: ['Remember Alpha 5 then remember Beta 9.'], pauseMs: 1800, set: 'resilience' },
  { id: 'pause-2', parts: ['The first date is August fourth.', 'The corrected date is August fifth.'], aliases: ['The first date is August 4th. The corrected date is August 5th.'], pauseMs: 2400, set: 'resilience' },
];
const selectedTranscriptCases = TRANSCRIPT_CASE_IDS.length
  ? TRANSCRIPT_CASES.filter(testCase => TRANSCRIPT_CASE_IDS.includes(testCase.id))
  : TRANSCRIPT_CASES;

if (TRANSCRIPT_CASE_IDS.length && selectedTranscriptCases.length !== TRANSCRIPT_CASE_IDS.length) {
  throw new Error(`Unknown transcript case in: ${TRANSCRIPT_CASE_IDS.join(',')}`);
}

const normalizeTranscript = value => String(value || '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function pcmFromSpeech(text, tempRoot, id, voice = SAY_VOICE) {
  const audioPath = join(tempRoot, `${id}.aiff`);
  execFileSync('/usr/bin/say', ['-v', voice, '-r', '160', '-o', audioPath, text], { stdio: ['ignore', 'ignore', 'pipe'] });
  return execFileSync('/opt/homebrew/bin/ffmpeg', [
    '-v', 'error', '-i', audioPath, '-f', 's16le', '-ar', '24000', '-ac', '1', 'pipe:1',
  ], { encoding: null, maxBuffer: 32 * 1024 * 1024 });
}

function addNoiseAndTone(buffer, noise = 0, tone = 0) {
  if (!noise && !tone) return buffer;
  const output = Buffer.from(buffer);
  let seed = 0x5f3759df;
  for (let offset = 0, sampleIndex = 0; offset + 1 < output.length; offset += 2, sampleIndex += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const white = ((seed / 0xffffffff) * 2 - 1) * noise;
    const sine = Math.sin((sampleIndex / 24000) * Math.PI * 2 * 220) * tone;
    const sample = output.readInt16LE(offset);
    const mixed = Math.max(-32768, Math.min(32767, Math.round(sample + (white + sine) * 32767)));
    output.writeInt16LE(mixed, offset);
  }
  return output;
}

function fixtureForCase(testCase, tempRoot) {
  if (!testCase.parts) {
    return addNoiseAndTone(pcmFromSpeech(testCase.text, tempRoot, testCase.id, testCase.voice), testCase.noise, testCase.tone);
  }
  const chunks = testCase.parts.map((part, index) => pcmFromSpeech(part, tempRoot, `${testCase.id}-${index}`, testCase.voice));
  const silence = Buffer.alloc(Math.round(24000 * 2 * (testCase.pauseMs / 1000)));
  return Buffer.concat([chunks[0], silence, ...chunks.slice(1)]);
}

const arrayBufferFor = buffer => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

function sendPcmBuffer(transport, buffer) {
  const chunkBytes = 24000 * 2;
  for (let offset = 0; offset < buffer.length; offset += chunkBytes) {
    const chunk = buffer.subarray(offset, Math.min(buffer.length, offset + chunkBytes));
    const final = offset + chunk.length >= buffer.length;
    transport.sendAudio(arrayBufferFor(chunk), { commit: final });
  }
}

async function openTranscriptionTransport(model) {
  return openTransport(model, {
    outputModalities: ['text'],
    instructions: 'Do not respond unless a response is explicitly requested.',
    audio: {
      input: {
        format: { type: 'audio/pcm', rate: 24000 },
        noiseReduction: { type: 'near_field' },
        transcription: {
          model: 'gpt-4o-mini-transcribe',
          language: 'en',
          prompt: 'Transcribe English speech exactly. Preserve names, letters, numbers, dates, and addresses.',
        },
        turnDetection: null,
      },
    },
  });
}

async function runTranscriptionMatrix(model) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'jasper-audio-matrix-'));
  const results = [];
  let actualModel = model;
  try {
    for (const testCase of selectedTranscriptCases) {
      const fixture = fixtureForCase(testCase, tempRoot);
      let completed = null;
      let lastError = null;
      for (let attempt = 1; attempt <= 2 && !completed; attempt += 1) {
        let session = null;
        const startedAt = now();
        try {
          session = await openTranscriptionTransport(model);
          actualModel = session.actualModel;
          sendPcmBuffer(session.transport, fixture);
          const event = await session.raw.next(candidate => candidate?.type === 'conversation.item.input_audio_transcription.completed');
          completed = { event, durationMs: round(now() - startedAt), attempt };
        } catch (error) {
          lastError = error;
          console.log(`TRANSCRIPT ${testCase.id}: retry ${attempt}/2 after ${error.message}`);
          if (attempt < 2) await sleep(750);
        } finally {
          session?.transport.close();
        }
      }
      if (!completed) throw lastError || new Error(`Transcription failed for ${testCase.id}`);

      const expected = testCase.text || testCase.parts.join(' ');
      const actual = String(completed.event.transcript || '');
      const accepted = [expected, ...(testCase.aliases || [])];
      const exact = accepted.some(candidate => normalizeTranscript(actual) === normalizeTranscript(candidate));
      results.push({
        id: testCase.id,
        expected,
        actual,
        exact,
        durationMs: completed.durationMs,
        attempt: completed.attempt,
        noise: testCase.noise || 0,
        tone: testCase.tone || 0,
        pauseMs: testCase.pauseMs || 0,
        voice: testCase.voice || SAY_VOICE,
        set: testCase.set || 'exact',
      });
      console.log(`TRANSCRIPT ${testCase.id}: ${exact ? 'pass' : 'fail'} "${actual}"${completed.attempt > 1 ? ` attempt=${completed.attempt}` : ''}`);
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
  const exactSet = results.filter(result => result.set === 'exact');
  const exactCount = exactSet.filter(result => result.exact).length;
  const resilienceSet = results.filter(result => result.set === 'resilience');
  return {
    requestedModel: model,
    actualModel,
    exactCount,
    attempts: exactSet.length,
    exactRate: exactSet.length ? exactCount / exactSet.length : 0,
    resiliencePasses: resilienceSet.filter(result => result.exact).length,
    resilienceAttempts: resilienceSet.length,
    results,
  };
}

async function runRecoveryProbe(model) {
  const first = await openTransport(model);
  first.transport.close();
  await sleep(100);
  const second = await openTransport(model);
  try {
    const trial = await latencyTrial(second, 'recovery');
    return {
      success: trial.responseStatus === 'completed' && trial.responseCreatedCount <= 1,
      actualModel: second.actualModel,
      speechOnsetMs: round(trial.speechOnsetMs),
      responseCreatedCount: trial.responseCreatedCount,
    };
  } finally {
    second.transport.close();
  }
}

function gateSummary(report) {
  const realtime21 = report.latency.find(result => result.requestedModel === 'gpt-realtime-2.1');
  const realtime2 = report.latency.find(result => result.requestedModel === 'gpt-realtime-2');
  const latencyComparable = Number.isFinite(realtime21?.p95SpeechOnsetMs) && Number.isFinite(realtime2?.p95SpeechOnsetMs);
  const latencyPass = latencyComparable && realtime21.p95SpeechOnsetMs <= realtime2.p95SpeechOnsetMs * 1.15;
  const transcriptPass = report.transcription.exactRate >= 0.95;
  const interruptionPass = report.interruption.every(result => result.successRate >= 0.95);
  const duplicatePass = report.latency.every(result => result.duplicateResponseCount === 0)
    && report.interruption.every(result => result.trials.every(trial => trial.noDuplicateResponses))
    && report.recovery.every(result => result.success && result.responseCreatedCount <= 1);
  return {
    latencyPass,
    transcriptPass,
    interruptionPass,
    duplicatePass,
    pass: latencyPass && transcriptPass && interruptionPass && duplicatePass,
  };
}

async function main() {
  console.log(`OpenAI Realtime audio matrix: models=${MODELS.join(',')} latencyTrials=${effectiveLatencyTrials} interruptionTrials=${effectiveInterruptionTrials}`);
  console.log(`Local agent: ${AGENT_URL}; secrets are minted by Jasper and are never printed.`);
  const health = await fetch(`${AGENT_URL}/health`).then(response => response.json());
  if (!health.ok) throw new Error('Jasper local agent is not healthy');

  if (TRANSCRIPTION_ONLY) {
    const transcription = await runTranscriptionMatrix(MODELS[0]);
    console.log(`TRANSCRIPTION ${transcription.exactCount}/${transcription.attempts} exact; resilience ${transcription.resiliencePasses}/${transcription.resilienceAttempts}`);
    if (transcription.exactRate < 0.95) process.exitCode = 2;
    return;
  }

  const latency = await runLatencyComparison(MODELS);
  const interruption = [];
  for (const model of MODELS) interruption.push(await runInterruptions(model));
  const transcription = await runTranscriptionMatrix(MODELS[0]);
  const recovery = [];
  for (const model of MODELS) recovery.push({ requestedModel: model, ...(await runRecoveryProbe(model)) });

  const report = {
    generatedAt: new Date().toISOString(),
    agentUrl: AGENT_URL,
    models: MODELS,
    reasoningEffort: REASONING_EFFORT,
    voice: VOICE,
    latencyTrials: effectiveLatencyTrials,
    interruptionTrials: effectiveInterruptionTrials,
    latency,
    interruption,
    transcription,
    recovery,
  };
  report.gates = gateSummary(report);

  mkdirSync('bench-results', { recursive: true });
  const stamp = report.generatedAt.replace(/[:.]/g, '-');
  const jsonPath = `bench-results/openai-realtime-audio-matrix-${stamp}.json`;
  const mdPath = `bench-results/openai-realtime-audio-matrix-${stamp}.md`;
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
  const md = [
    '# OpenAI Realtime audio matrix',
    '',
    `Generated: ${report.generatedAt}`,
    '',
    '| Gate | Result |',
    '|---|---|',
    `| GPT-Realtime-2.1 p95 no more than 15% slower than Realtime-2 | ${report.gates.latencyPass ? 'PASS' : 'FAIL'} |`,
    `| Alphanumeric recorded-audio exact capture at least 95% | ${report.gates.transcriptPass ? 'PASS' : 'FAIL'} (${transcription.exactCount}/${transcription.attempts}) |`,
    `| Clean interruption success at least 95% | ${report.gates.interruptionPass ? 'PASS' : 'FAIL'} |`,
    `| No duplicate responses after normal turns or reconnect | ${report.gates.duplicatePass ? 'PASS' : 'FAIL'} |`,
    '',
    '| Model | Median first audio | p95 first audio | Interruption | Reconnect |',
    '|---|---:|---:|---:|---:|',
    ...latency.map(item => {
      const interrupt = interruption.find(result => result.requestedModel === item.requestedModel);
      const reconnect = recovery.find(result => result.requestedModel === item.requestedModel);
      return `| ${item.requestedModel} (actual: ${item.actualModel}) | ${item.medianSpeechOnsetMs} ms | ${item.p95SpeechOnsetMs} ms | ${interrupt.successes}/${interrupt.attempts} | ${reconnect.success ? 'PASS' : 'FAIL'} |`;
    }),
    '',
    `Overall: **${report.gates.pass ? 'PASS' : 'FAIL'}**`,
    '',
  ].join('\n');
  writeFileSync(mdPath, md);
  console.log(`Saved ${jsonPath}`);
  console.log(`Saved ${mdPath}`);
  console.log(`OVERALL ${report.gates.pass ? 'PASS' : 'FAIL'} ${JSON.stringify(report.gates)}`);
  if (!report.gates.pass) process.exitCode = 2;
}

main().catch(error => {
  console.error(`Audio matrix failed: ${error.message}`);
  process.exit(1);
});
