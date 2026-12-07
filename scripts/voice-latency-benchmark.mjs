#!/usr/bin/env node
// Provider transport probes for the preset matrix listed by --list.
// These measurements do not establish Jasper app or audible speech latency.
//
// "Speech onset" here means the first playable audio bytes arrive on the
// client. This is a transport measurement, not audible playback: app buffering,
// decoding, device scheduling, mic capture and VAD are not measured here.
//
// Provider probes (reuse app segmentation; not end-to-end app pipelines):
//   gemini-live            Gemini 2.5 native audio (voices: Schedar, Algieba)
//   gemini-live-31         Gemini 3.8 Live native audio (Schedar, Algieba)
//   gemini-live+11labs     Gemini 2.5 live output transcription -> segmentation -> ElevenLabs TTS
//   gemini-35-hybrid       Gemini 3.5 text brain stream -> segmentation -> ElevenLabs TTS
//   openai-realtime-ws-probe OpenAI raw WebSocket native audio (cedar, marin, alloy, ash, ballad, coral, echo, sage, shimmer, verse)
//   openai-rt+11labs-ws-probe OpenAI raw WebSocket text stream -> segmentation -> ElevenLabs TTS
//
// OpenAI probes use an operator-supplied long-lived key over WebSocket.
// Jasper instead mints ephemeral credentials and uses WebRTC; its provider
// approval, tools, ICE/DTLS, codecs and jitter buffering are not exercised here.
// --live explicitly opts into direct, potentially billed provider calls.
// Usage:
//   GEMINI_API_KEY=... OPENAI_API_KEY=... ELEVENLABS_API_KEY=... ELEVENLABS_VOICE_ID=... \
//     node scripts/voice-latency-benchmark.mjs --live [--trials=3] [--only=openai-realtime] [--prompt="..."] [--list]
//
// Combos with missing keys are skipped (reported, not failed). Results are
// printed as a table and written to bench-results/voice-latency-<ts>.{json,md}.

import { mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { GoogleGenAI, Modality } from '@google/genai';
import WebSocketImpl from 'ws';
import {
  ELEVENLABS_FAST_VOICE_VALUE,
  ELEVENLABS_SMOOTH_VOICE_VALUE,
  ELEVENLABS_SPAM_CALLER_VOICE_VALUE,
  getElevenLabsLatencyModeForVoice,
  takeElevenLabsSegment,
  normalizeElevenLabsStreamingLatency,
} from '../utils/elevenLabsSegmentation.js';

// Node's built-in WebSocket does not support ws auth headers or EventEmitter APIs.
const WS = WebSocketImpl;

// Keep these defaults in sync with constants.ts
const GEMINI_LIVE_25_MODEL = process.env.GEMINI_LIVE_25_MODEL || 'gemini-2.5-flash-native-audio-preview-12-2025';
const GEMINI_LIVE_31_MODEL = process.env.GEMINI_LIVE_31_MODEL || 'gemini-3.8-live';
const GEMINI_TEXT_BRAIN_MODEL = process.env.GEMINI_TEXT_BRAIN_MODEL || 'gemini-3.5-flash';
const OPENAI_REALTIME_MODEL = process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1';
const ELEVENLABS_TTS_MODEL = process.env.ELEVENLABS_TTS_MODEL || 'eleven_flash_v2_5';
const ELEVENLABS_OUTPUT_FORMAT = process.env.ELEVENLABS_OUTPUT_FORMAT || 'mp3_44100_128';
const ELEVENLABS_SPEED = Number(process.env.ELEVENLABS_SPEED || 1.0);
const ELEVENLABS_OPTIMIZE_STREAMING_LATENCY = process.env.ELEVENLABS_OPTIMIZE_STREAMING_LATENCY || '';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || process.env.API_KEY || '';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || '';
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || '';
const ELEVENLABS_SPAM_CALLER_VOICE_ID = process.env.ELEVENLABS_SPAM_CALLER_VOICE_ID || ELEVENLABS_VOICE_ID;

const SYSTEM_PROMPT = 'You are JASPER, a concise British voice assistant. Answer in one short sentence.';
const GEMINI_NATIVE_VOICES = ['Schedar', 'Algieba'];
const OPENAI_REALTIME_VOICES = ['cedar', 'marin', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];
const ELEVENLABS_VOICE_OPTIONS = [
  'ElevenLabs',
  'Jarvis (British)',
  ELEVENLABS_SMOOTH_VOICE_VALUE,
  ELEVENLABS_FAST_VOICE_VALUE,
  ELEVENLABS_SPAM_CALLER_VOICE_VALUE,
];

export function parseProbeArgs(args) {
  const seen = new Set();
  for (const arg of args) {
    if (!/^(?:-h|--help|--(?:list|live)(?:=(?:true|1))?|--(?:trials|prompt|only|timeout)=.+)$/.test(arg)) {
      throw new Error(`Unknown or invalid argument: ${arg}. Use --list or --live, and --name=value options.`);
    }
    const name = arg === '-h' ? '--help' : arg.split('=')[0];
    if (seen.has(name)) throw new Error(`Duplicate argument: ${name}`);
    seen.add(name);
  }
  return { list: seen.has('--list'), live: seen.has('--live'), help: seen.has('--help') };
}
const TRIALS = 3;
const PROMPT = 'What time is it in London right now? Just estimate.';
const TRIAL_TIMEOUT_MS = 45_000;

function probeOptions(args) {
  const parsed = parseProbeArgs(args);
  const getArg = (name, fallback) => {
    const hit = args.find(arg => arg.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
  };
  const trials = Number(getArg('trials', TRIALS));
  const timeoutMs = Number(getArg('timeout', TRIAL_TIMEOUT_MS));
  if (!Number.isInteger(trials) || trials < 1 || trials > 100) throw new Error('--trials must be an integer from 1 to 100');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 10_000 || timeoutMs > 300_000) throw new Error('--timeout must be from 10000 to 300000 milliseconds');
  return { ...parsed, trials, timeoutMs, prompt: getArg('prompt', PROMPT), only: getArg('only', '') };
}

export const OUTPUT_DIR = fileURLToPath(new URL('../bench-results/', import.meta.url));
const now = () => performance.now();
export const elapsed = marks => {
  if (!Number.isFinite(marks.startedAt)) throw new Error('Provider response arrived before the timing baseline');
  return now() - marks.startedAt;
};
const round = value => (Number.isFinite(value) ? Math.round(value) : null);

export async function withTrialTimeout(run, label, timeoutMs = TRIAL_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label}: timed out after ${timeoutMs}ms`));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function requireAudio(marks) {
  if (!Number.isFinite(marks.firstAudioMs)) throw new Error('Provider response completed without audio');
  return marks;
}

const elevenLabsVoiceIdFor = voiceName => (
  voiceName === ELEVENLABS_SPAM_CALLER_VOICE_VALUE ? ELEVENLABS_SPAM_CALLER_VOICE_ID : ELEVENLABS_VOICE_ID
);

// Matches jarvisService.speakWithElevenLabs: streaming endpoint, same body, same voice settings.
export async function elevenLabsTtfb(text, voiceName, { signal, fetchImpl = fetch } = {}) {
  const voiceId = elevenLabsVoiceIdFor(voiceName);
  const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream`);
  url.searchParams.set('output_format', ELEVENLABS_OUTPUT_FORMAT);
  const latency = normalizeElevenLabsStreamingLatency(ELEVENLABS_OPTIMIZE_STREAMING_LATENCY);
  if (latency) url.searchParams.set('optimize_streaming_latency', latency);
  const startedAt = now();
  const response = await fetchImpl(url, {
    signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'xi-api-key': ELEVENLABS_API_KEY },
    body: JSON.stringify({
      text,
      model_id: ELEVENLABS_TTS_MODEL,
      voice_settings: { stability: 0.35, similarity_boost: 0.7, style: 0, speed: ELEVENLABS_SPEED },
    }),
  });
  if (!response.ok) throw new Error(`ElevenLabs request failed (${response.status})`);
  if (!response.body) throw new Error('ElevenLabs returned no audio body');
  const reader = response.body.getReader();
  let firstAudioMs = null;
  let bytes = 0;
  try {
    for (;;) {
      const { value: chunk, done } = await reader.read();
      if (done) break;
      if (chunk?.byteLength) {
        if (firstAudioMs === null) firstAudioMs = now() - startedAt;
        bytes += chunk.byteLength;
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (!bytes) throw new Error('ElevenLabs returned an empty audio stream');
  return { firstAudioMs, totalMs: now() - startedAt, bytes };
}

// Drives an incoming text stream through the app's real segmentation logic and
// fires ElevenLabs TTS for the first segment, exactly like handleElevenLabsTextStream.
export function createElevenLabsPipeline(voiceName, marks, transportOptions = {}) {
  const latencyMode = getElevenLabsLatencyModeForVoice(voiceName);
  let buffer = '';
  let firstSegmentSent = false;
  let ttsPromise = null;
  const trySend = (options = {}) => {
    if (firstSegmentSent) return;
    const cut = takeElevenLabsSegment(buffer, { latencyMode, ...options });
    if (!cut) return;
    buffer = cut.rest;
    firstSegmentSent = true;
    marks.segmentReadyMs = elapsed(marks);
    marks.segmentChars = cut.segment.length;
    ttsPromise = elevenLabsTtfb(cut.segment, voiceName, transportOptions).then(tts => {
      marks.ttsFirstAudioMs = tts.firstAudioMs;
      marks.firstAudioMs = marks.segmentReadyMs + tts.firstAudioMs;
    });
    // Observe early TTS failures immediately, then propagate at finish().
    ttsPromise.catch(() => undefined);
  };
  return {
    push(text) {
      buffer += text;
      trySend();
    },
    async finish() {
      trySend({ final: true });
      if (ttsPromise) await ttsPromise;
    },
  };
}

// --- Gemini Live (native audio, and live + ElevenLabs transcription path) ---
export async function runGeminiLiveTrial({ model, voiceName, elevenLabs }, { ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY }), timeoutMs, fetchImpl, prompt = PROMPT } = {}) {
  return withTrialTimeout(async signal => {
  const marks = { connectMs: null, firstAudioMs: null, firstTextMs: null, totalMs: null, startedAt: null };
  let resolveDone, rejectDone;
  const done = new Promise((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  const pipeline = elevenLabs ? createElevenLabsPipeline(voiceName, marks, { signal, fetchImpl }) : null;
  done.catch(() => undefined);
  const guarded = handler => (...values) => {
    try { if (!signal.aborted) handler(...values); }
    catch (error) { rejectDone(new Error(`Gemini Live event failed: ${error?.message || error}`)); }
  };
  let session;
  const close = () => { try { session?.close(); } catch { /* already closed */ } };
  const abort = () => { rejectDone(new Error('Gemini Live trial aborted')); close(); };
  signal.addEventListener('abort', abort, { once: true });
  const connectStartedAt = now();

  const config = {
    responseModalities: [Modality.AUDIO],
    systemInstruction: SYSTEM_PROMPT,
    ...(elevenLabs
      ? { outputAudioTranscription: {} }
      : { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } }),
  };

  try {
  session = await ai.live.connect({
    model,
    config,
    callbacks: {
      onopen: guarded(() => { marks.connectMs = now() - connectStartedAt; }),
      onmessage: guarded(message => {
        const content = message.serverContent;
        if (!content) return;
        if (marks.startedAt === null) { rejectDone(new Error('Provider response arrived before the timing baseline')); return; }
        if (!elevenLabs) {
          const audioPart = content.modelTurn?.parts?.find(part => part.inlineData?.data);
          if (audioPart && marks.firstAudioMs === null) marks.firstAudioMs = elapsed(marks);
        }
        const transcript = content.outputTranscription?.text;
        if (transcript) {
          if (marks.firstTextMs === null) marks.firstTextMs = elapsed(marks);
          pipeline?.push(transcript);
        }
        if (content.turnComplete) {
          marks.totalMs = elapsed(marks);
          resolveDone();
        }
      }),
      onerror: guarded(error => rejectDone(new Error(`Gemini Live error: ${error?.message || error}`))),
      onclose: guarded(event => rejectDone(new Error(`Gemini Live closed early: ${event?.reason || 'unknown'}`))),
    },
  });

    if (signal.aborted) throw new Error('Gemini Live connection timed out');
    marks.startedAt = now();
    session.sendClientContent({ turns: [{ role: 'user', parts: [{ text: prompt }] }], turnComplete: true });
    await done;
    if (pipeline) { await pipeline.finish(); marks.totalMs = elapsed(marks); }
  } finally {
    close();
    signal.removeEventListener('abort', abort);
  }
  return requireAudio(marks);
  }, `${model}/${voiceName}`, timeoutMs);
}

// --- Gemini 3.5 hybrid brain (text stream -> ElevenLabs), per App.tsx gemini-live-35-elevenlabs ---
export async function runGeminiHybridTrial({ voiceName }, { ai = new GoogleGenAI({ apiKey: GEMINI_API_KEY }), timeoutMs, fetchImpl, prompt = PROMPT } = {}) {
  return withTrialTimeout(async signal => {
  // HTTP stream setup is included from request start; no separate connect time
  // is available from this SDK call. Reports keep this baseline separate.
  // Transport teardown relies on @google/genai honoring config.abortSignal;
  // this probe does not establish provider-side cancellation or billing cessation.
  const marks = { connectMs: null, firstAudioMs: null, firstTextMs: null, totalMs: null, startedAt: now() };
  const pipeline = createElevenLabsPipeline(voiceName, marks, { signal, fetchImpl });
  const stream = await ai.models.generateContentStream({
    model: GEMINI_TEXT_BRAIN_MODEL,
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    config: { systemInstruction: SYSTEM_PROMPT, abortSignal: signal },
  });
  for await (const chunk of stream) {
    const text = chunk.text;
    if (text) {
      if (marks.firstTextMs === null) marks.firstTextMs = elapsed(marks);
      pipeline.push(text);
    }
  }
  await pipeline.finish();
  marks.totalMs = elapsed(marks);
  return requireAudio(marks);
  }, `gemini-hybrid/${voiceName}`, timeoutMs);
}

// --- OpenAI Realtime over WebSocket (native audio, or text -> ElevenLabs) ---
export async function runOpenAIRealtimeTrial({ voiceName, elevenLabs }, { WebSocketClass = WS, timeoutMs, fetchImpl, prompt = PROMPT } = {}) {
  return withTrialTimeout(async signal => {
  const marks = { connectMs: null, firstAudioMs: null, firstTextMs: null, totalMs: null, startedAt: null };
  const pipeline = elevenLabs ? createElevenLabsPipeline(voiceName, marks, { signal, fetchImpl }) : null;
  const connectStartedAt = now();
  const ws = new WebSocketClass(`wss://api.openai.com/v1/realtime?model=${encodeURIComponent(OPENAI_REALTIME_MODEL)}`, {
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
  });

  const close = () => { try { ws.terminate(); } catch { /* already closed */ } };
  let rejectTrial;
  const abort = () => { rejectTrial?.(new Error('OpenAI Realtime trial aborted')); close(); };
  signal.addEventListener('abort', abort, { once: true });
  const trial = new Promise((resolve, reject) => {
    rejectTrial = reject;
    const guarded = handler => (...values) => {
      try { if (!signal.aborted) handler(...values); }
      catch (error) { reject(new Error(`OpenAI Realtime event failed: ${error?.message || error}`)); }
    };
    ws.on('error', guarded(error => reject(new Error(`OpenAI Realtime socket error: ${error?.message || error}`))));
    ws.on('close', guarded((code, reason) => {
      if (marks.totalMs === null) reject(new Error(`OpenAI Realtime closed early (${code}): ${reason || 'unknown'}`));
    }));
    ws.on('open', guarded(() => {
      marks.connectMs = now() - connectStartedAt;
      ws.send(JSON.stringify({
        type: 'session.update',
        session: {
          type: 'realtime',
          instructions: SYSTEM_PROMPT,
          output_modalities: elevenLabs ? ['text'] : ['audio'],
          ...(elevenLabs ? {} : { audio: { output: { voice: voiceName } } }),
        },
      }));
    }));
    ws.on('message', guarded(raw => {
      const event = JSON.parse(raw.toString());
      if (event.type === 'error') {
        reject(new Error(`OpenAI Realtime error: ${event.error?.message || JSON.stringify(event.error)}`));
        return;
      }
      if (event.type === 'session.updated' && marks.startedAt === null) {
        marks.startedAt = now();
        ws.send(JSON.stringify({
          type: 'conversation.item.create',
          item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] },
        }));
        ws.send(JSON.stringify({ type: 'response.create' }));
        return;
      }
      if (event.type?.startsWith('response.') && marks.startedAt === null) {
        reject(new Error('Provider response arrived before the timing baseline')); return;
      }
      if ((event.type === 'response.output_audio.delta' || event.type === 'response.audio.delta') && event.delta && marks.firstAudioMs === null) {
        marks.firstAudioMs = elapsed(marks);
      }
      if (event.type === 'response.output_text.delta' || event.type === 'response.text.delta') {
        if (marks.firstTextMs === null) marks.firstTextMs = elapsed(marks);
        pipeline?.push(event.delta || '');
      }
      if (event.type === 'response.done') {
        if (event.response?.status && event.response.status !== 'completed') {
          reject(new Error(`OpenAI response ${event.response.status}`));
          return;
        }
        marks.totalMs = elapsed(marks);
        resolve();
      }
    }));
  });

  try {
    await trial;
    if (pipeline) { await pipeline.finish(); marks.totalMs = elapsed(marks); }
  } finally {
    close();
    signal.removeEventListener('abort', abort);
  }
  return requireAudio(marks);
  }, `openai-realtime/${voiceName}`, timeoutMs);
}

// --- Combination matrix ---
export function buildCombos({ voiceIdFor = elevenLabsVoiceIdFor, timeoutMs, prompt } = {}) {
  const trialOptions = { timeoutMs: timeoutMs ?? TRIAL_TIMEOUT_MS, prompt: prompt ?? PROMPT };
  const runConfiguration = resolvedRunConfiguration(trialOptions.timeoutMs);
  const combos = [];
  for (const model of [['gemini-live', GEMINI_LIVE_25_MODEL], ['gemini-live-31', GEMINI_LIVE_31_MODEL]]) {
    for (const voice of GEMINI_NATIVE_VOICES) {
      combos.push({
        mode: model[0], voice, needs: ['gemini'],
        run: () => runGeminiLiveTrial({ model: model[1], voiceName: voice, elevenLabs: false }, trialOptions),
      });
    }
  }
  for (const voice of ELEVENLABS_VOICE_OPTIONS) {
    combos.push({
      mode: 'gemini-live+11labs', voice, needs: ['gemini', 'elevenlabs'],
      run: () => runGeminiLiveTrial({ model: GEMINI_LIVE_25_MODEL, voiceName: voice, elevenLabs: true }, trialOptions),
    });
    combos.push({
      mode: 'gemini-35-hybrid', voice, needs: ['gemini', 'elevenlabs'],
      run: () => runGeminiHybridTrial({ voiceName: voice }, trialOptions),
    });
  }
  for (const voice of OPENAI_REALTIME_VOICES) {
    combos.push({
      mode: 'openai-realtime-ws-probe', voice, needs: ['openai'],
      run: () => runOpenAIRealtimeTrial({ voiceName: voice, elevenLabs: false }, trialOptions),
    });
  }
  for (const voice of ELEVENLABS_VOICE_OPTIONS) {
    combos.push({
      mode: 'openai-rt+11labs-ws-probe', voice, needs: ['openai', 'elevenlabs'],
      run: () => runOpenAIRealtimeTrial({ voiceName: voice, elevenLabs: true }, trialOptions),
    });
  }
  const unique = new Map();
  for (const combo of combos) {
    const key = combo.needs.includes('elevenlabs')
      ? JSON.stringify([combo.mode, voiceIdFor(combo.voice), getElevenLabsLatencyModeForVoice(combo.voice)])
      : JSON.stringify([combo.mode, combo.voice]);
    const existing = unique.get(key);
    if (existing) existing.aliases.push(combo.voice);
    else unique.set(key, { ...combo, aliases: [] });
  }
  return [...unique.values()].map(combo => ({ ...combo, prompt: trialOptions.prompt, runConfiguration }));
}

const keyAvailable = {
  gemini: !!GEMINI_API_KEY,
  openai: !!OPENAI_API_KEY,
  elevenlabs: !!(ELEVENLABS_API_KEY && ELEVENLABS_VOICE_ID),
};

export const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export const TIMING_BASELINES = {
  'established-session': 'Prompt submission after the live session is ready; connection setup excluded.',
  'established-session+http-tts': 'Prompt submission after the live session is ready; includes an ElevenLabs HTTP TTS request with unmeasured connection setup. Connect reports only the live leg.',
  'http-request-start': 'HTTP hybrid request start; connection setup included and connect time unmeasured.',
};
export const timingBaselineFor = mode => mode === 'gemini-35-hybrid' ? 'http-request-start'
  : ['gemini-live+11labs', 'openai-rt+11labs-ws-probe'].includes(mode) ? 'established-session+http-tts' : 'established-session';
export const TTS_CONNECTION_NOTE = 'ElevenLabs HTTP connection setup is included but unmeasured separately. No warmup is performed; connection reuse and cold first requests can affect medians. Connect measures only the live-provider leg when present.';
export const VOICE_RESOLUTION_NOTE = 'Voice IDs and aliases resolve from environment variables only; saved app voice settings are not read. Same configuration means the probe configuration only, not necessarily the app configuration.';
const MEASUREMENT = 'provider transport probe; OpenAI direct-key WebSocket, not app WebRTC; no playback latency. Live modes start after session readiness; HTTP hybrid starts before connection setup with connect time unmeasured. ElevenLabs-backed live modes additionally include unmeasured HTTP TTS connection setup. Do not compare timing-baseline groups as one ranking.';

// Record only these nonsecret settings, never spread process.env or include
// voice IDs/keys. Reject invalid identifiers without echoing their raw values.
function reportIdentifier(value, setting) {
  const secrets = [GEMINI_API_KEY, OPENAI_API_KEY, ELEVENLABS_API_KEY, ELEVENLABS_VOICE_ID, ELEVENLABS_SPAM_CALLER_VOICE_ID].filter(Boolean);
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,159}$/.test(value)
    || /^(?:sk-|AIza|gsk_|xai-)/.test(value) || secrets.some(secret => value.includes(secret))) {
    throw new Error(`Invalid benchmark setting ${setting}; use a nonsecret model or format identifier of at most 160 characters.`);
  }
  return value;
}
export function resolvedRunConfiguration(timeoutMs = TRIAL_TIMEOUT_MS) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 10000 || timeoutMs > 300000) throw new Error('Invalid benchmark timeoutMs; expected 10000 to 300000 milliseconds.');
  if (!Number.isFinite(ELEVENLABS_SPEED) || ELEVENLABS_SPEED <= 0) throw new Error('Invalid benchmark setting ELEVENLABS_SPEED; expected a finite positive number.');
  const models = Object.fromEntries(Object.entries({ GEMINI_LIVE_25_MODEL, GEMINI_LIVE_31_MODEL, GEMINI_TEXT_BRAIN_MODEL, OPENAI_REALTIME_MODEL, ELEVENLABS_TTS_MODEL })
    .map(([name, value]) => [name, reportIdentifier(value, name)]));
  const elevenLabs = {
    outputFormat: reportIdentifier(ELEVENLABS_OUTPUT_FORMAT, 'ELEVENLABS_OUTPUT_FORMAT'),
    speed: ELEVENLABS_SPEED,
    optimizeStreamingLatency: normalizeElevenLabsStreamingLatency(ELEVENLABS_OPTIMIZE_STREAMING_LATENCY) || null,
  };
  const modes = Object.fromEntries([
    ['gemini-live', models.GEMINI_LIVE_25_MODEL, false],
    ['gemini-live-31', models.GEMINI_LIVE_31_MODEL, false],
    ['gemini-live+11labs', models.GEMINI_LIVE_25_MODEL, true],
    ['gemini-35-hybrid', models.GEMINI_TEXT_BRAIN_MODEL, true],
    ['openai-realtime-ws-probe', models.OPENAI_REALTIME_MODEL, false],
    ['openai-rt+11labs-ws-probe', models.OPENAI_REALTIME_MODEL, true],
  ].map(([mode, model, tts]) => [mode, { model, output: tts ? 'text + ElevenLabs HTTP TTS' : 'native audio',
    ttsModel: tts ? models.ELEVENLABS_TTS_MODEL : null, timingBaseline: timingBaselineFor(mode) }]));
  return { schema: 'jasper.voice-probe-configuration.v1', timeoutMs, models, elevenLabs, modes };
}
export function formatRunConfiguration(config) {
  return [
    `Effective per-trial timeout: ${config.timeoutMs} ms. Timeouts count as failures; medians use successful trials only. Compare runs only with matching configuration and timing baseline.`,
    ...Object.entries(config.models).map(([name, value]) => `${name}: ${value}`),
    `ElevenLabs HTTP TTS: output format=${config.elevenLabs.outputFormat}; speed=${config.elevenLabs.speed}; optimize_streaming_latency=${config.elevenLabs.optimizeStreamingLatency ?? 'omitted'}. These settings do not apply to native audio rows.`,
    ...Object.entries(config.modes).map(([mode, value]) => `${mode}: model=${value.model}; output=${value.output}${value.ttsModel ? `; TTS model=${value.ttsModel}` : ''}; timing baseline=${value.timingBaseline}.`),
  ];
}

export const filterCombos = (combos, only) => combos.filter(combo => [combo.mode, combo.voice, ...combo.aliases].some(value => value.toLowerCase().includes(only.toLowerCase())));
export const formatRanking = result => `${String(result.medianSpeechOnsetMs).padStart(6)}ms  ${result.mode} / ${result.voice} [${result.timingBaseline || timingBaselineFor(result.mode)}] n=${result.successfulTrials}/${result.attemptedTrials}${result.successfulTrials < result.attemptedTrials ? ' (failures)' : ''}`;

const summarizeTrials = trials => {
  const speech = trials.map(trial => trial.firstAudioMs).filter(Number.isFinite);
  return {
    successfulTrials: speech.length,
    attemptedTrials: trials.length,
    trials: trials.map(trial => ({
      connectMs: round(trial.connectMs), firstTextMs: round(trial.firstTextMs),
      segmentReadyMs: round(trial.segmentReadyMs), ttsFirstAudioMs: round(trial.ttsFirstAudioMs),
      speechOnsetMs: round(trial.firstAudioMs), probeCompleteMs: round(trial.totalMs), error: trial.error,
    })),
    medianSpeechOnsetMs: round(median(speech)),
  };
};

export function formatReport(report) {
  const lines = [
    '# Jasper provider transport probes', '',
    'OpenAI rows are direct-key WebSocket probes, not the app’s ephemeral-key WebRTC path. Provider approval, tools, ICE/DTLS, codecs and jitter buffering are excluded.',
    'Probe complete includes the native response or text stream plus first-segment TTS. It does not measure full hybrid spoken playback. Identical resolved voice/segmentation configurations are run once and listed as aliases.',
    VOICE_RESOLUTION_NOTE, TTS_CONNECTION_NOTE,
    ...Object.entries(TIMING_BASELINES).map(([key, value]) => `${key}: ${value}`),
    'Timing-baseline groups must not be compared as one fastest-first ranking. Connect is shown as — when unmeasured.', '',
    `Status: ${report.status}; completed combinations: ${report.completedCombinations}; skipped: ${report.skippedCombinations}; planned: ${report.plannedCombinations}. Report write failures: ${report.persistFailures}. A running report is partial, including any completed trials of the active combination.`,
    `Date: ${report.date}  |  Prompt: "${report.prompt}"  |  Trials per combo: ${report.trials}`,
    `Configuration provenance: ${report.configurationProvenance}.`,
    ...formatRunConfiguration(report.runConfiguration), '',
    'First audio bytes excludes app buffering, decode, playback, mic capture and VAD.', '',
    '| Mode | Voice | Timing baseline | Median speech onset (ms) | First text (ms) | Connect (ms) | Probe complete (ms) | Notes |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const result of report.results) {
    if (result.skipped) {
      lines.push(`| ${result.mode} | ${result.voice} | ${result.timingBaseline} | — | — | — | — | skipped: ${result.skipped}${result.aliases.length ? `; same probe configuration: ${result.aliases.join(', ')}` : ''} |`);
      continue;
    }
    const ok = result.trials.filter(trial => !trial.error);
    const cell = key => {
      const values = ok.map(trial => trial[key]).filter(Number.isFinite);
      return values.length ? round(median(values)) : '—';
    };
    const errors = result.trials.filter(trial => trial.error).length;
    lines.push(`| ${result.mode} | ${result.voice} | ${result.timingBaseline} | ${cell('speechOnsetMs')} | ${cell('firstTextMs')} | ${cell('connectMs')} | ${cell('probeCompleteMs')} | n=${result.successfulTrials}/${result.attemptedTrials}${result.status === 'running' ? '; partial' : ''}${errors ? `; ${errors} failed trial(s)` : ''}${result.aliases.length ? `; same probe configuration: ${result.aliases.join(', ')}` : ''} |`);
  }
  return `${lines.join('\n')}\n`;
}

function atomicReportWrite(file, contents) {
  const temporary = `${file}.tmp`;
  try {
    writeFileSync(temporary, contents, { mode: 0o600 });
    renameSync(temporary, file);
  } finally { rmSync(temporary, { force: true }); }
}

// Exposed for synthetic matrix tests; the CLI enforces --live before calling it.
export async function runProbeMatrix({ combos, trials = TRIALS, prompt, timeoutMs, available = keyAvailable, outputDir = OUTPUT_DIR, log = console.log, writeReport = atomicReportWrite }) {
  prompt ??= combos.find(combo => combo.prompt !== undefined)?.prompt ?? PROMPT;
  timeoutMs ??= combos.find(combo => combo.runConfiguration)?.runConfiguration.timeoutMs ?? TRIAL_TIMEOUT_MS;
  const runConfiguration = resolvedRunConfiguration(timeoutMs);
  for (const combo of combos) {
    if (combo.prompt !== undefined && combo.prompt !== prompt) throw new Error('Reported prompt differs from the prompt captured by a probe combination.');
    if (combo.runConfiguration && JSON.stringify(combo.runConfiguration) !== JSON.stringify(runConfiguration)) throw new Error('Reported configuration differs from the configuration captured by a probe combination.');
  }
  const configurationProvenance = combos.every(combo => combo.prompt !== undefined && combo.runConfiguration)
    ? 'prompt and settings captured by all built provider probes'
    : 'caller-supplied prompt label and resolved settings; unverified for injected combinations';
  const date = new Date().toISOString();
  const stamp = `${date.replace(/[:.]/g, '-')}-${process.pid}-${randomUUID().slice(0, 8)}`;
  const jsonPath = path.join(outputDir, `voice-latency-${stamp}.json`);
  const mdPath = path.join(outputDir, `voice-latency-${stamp}.md`);
  const report = { measurement: MEASUREMENT, voiceResolution: VOICE_RESOLUTION_NOTE, ttsConnection: TTS_CONNECTION_NOTE, timingBaselines: TIMING_BASELINES, runConfiguration, configurationProvenance, prompt, trials, date, status: 'running', completedCombinations: 0, skippedCombinations: 0, persistFailures: 0, plannedCombinations: combos.length, results: [] };
  let savedNotice = false;
  const reportedWriteFailures = new Set();
  const persist = () => {
    let saved = true;
    for (const [file, contents] of [[jsonPath, () => JSON.stringify(report, null, 2)], [mdPath, () => formatReport(report)]]) {
      try {
        mkdirSync(outputDir, { recursive: true });
        writeReport(file, contents());
      } catch (error) {
        saved = false;
        report.persistFailures++;
        // Avoid serializing filesystem error paths or arbitrary writer errors.
        const code = /^[A-Z_0-9]+$/.test(error?.code || '') ? error.code : 'WRITE_FAILED';
        if (!reportedWriteFailures.has(file)) {
          log(`Report write failed (${code}) for ${path.basename(file)}; continuing with results in memory.`);
          reportedWriteFailures.add(file);
        }
      }
    }
    if (saved && !savedNotice && report.status !== 'complete') { log(`Report (partial until complete): ${jsonPath}\n       ${mdPath}`); savedNotice = true; }
    return saved;
  };
  persist();
  for (const combo of combos) {
    const row = { mode: combo.mode, voice: combo.voice, aliases: combo.aliases, timingBaseline: timingBaselineFor(combo.mode), configuration: runConfiguration.modes[combo.mode] ?? null, status: 'running', ...summarizeTrials([]) };
    report.results.push(row);
    const missing = combo.needs.filter(need => !available[need]);
    if (missing.length) {
      row.skipped = `missing keys: ${missing.join(', ')}`;
      log(`SKIP  ${combo.mode} / ${combo.voice} (missing ${missing.join(', ')})`);
    } else {
      persist();
      const completedTrials = [];
      for (let trial = 0; trial < trials; trial += 1) {
        try {
          const marks = await combo.run();
          completedTrials.push(marks);
          log(`OK    ${combo.mode} / ${combo.voice} trial ${trial + 1}: speech in ${round(marks.firstAudioMs)}ms [${row.timingBaseline}]` +
            `${Number.isFinite(marks.firstTextMs) ? ` (first text ${round(marks.firstTextMs)}ms)` : ''}` +
            ` connect ${Number.isFinite(marks.connectMs) ? `${round(marks.connectMs)}ms` : 'unmeasured'}, probe complete ${round(marks.totalMs)}ms`);
        } catch {
          // SDK errors can embed authenticated URLs, response bodies or keys.
          // Reports are shareable: never inspect or serialize the thrown value.
          const failure = 'PROVIDER_TRIAL_FAILED (details omitted to protect credentials)';
          completedTrials.push({ error: failure });
          log(`FAIL  ${combo.mode} / ${combo.voice} trial ${trial + 1}: ${failure}`);
        }
        Object.assign(row, summarizeTrials(completedTrials));
        persist();
      }
    }
    row.status = row.skipped ? 'skipped' : 'complete';
    if (row.skipped) report.skippedCombinations += 1;
    else report.completedCombinations += 1;
    persist();
  }
  report.status = 'complete';
  const finalPersistSucceeded = persist();
  if (finalPersistSucceeded) log(`Saved (complete): ${jsonPath}\n                  ${mdPath}`);
  if (report.persistFailures) log(`Report persistence had ${report.persistFailures} failed file write(s); final save ${finalPersistSucceeded ? 'succeeded' : 'failed; disk reports may be incomplete or absent'}.`);
  for (const [baseline, description] of Object.entries(TIMING_BASELINES)) {
    const measured = report.results.filter(result => result.timingBaseline === baseline && Number.isFinite(result.medianSpeechOnsetMs)).sort((a, b) => a.medianSpeechOnsetMs - b.medianSpeechOnsetMs);
    if (!measured.length) continue;
    log(`\n=== First audio bytes within ${baseline} (fastest first in this group only) ===\n${description}`);
    for (const result of measured) log(formatRanking(result));
  }
  return { report, jsonPath, mdPath, finalPersistSucceeded };
}

export const reportExitCode = report => report.persistFailures || report.results.some(result => result.trials?.some(trial => trial.error)) ? 1 : 0;

// Dependencies can be injected only by importing this function in offline tests;
// the real CLI never accepts transport or writer overrides from arguments/env.
export async function main(args = process.argv.slice(2), { makeCombos = buildCombos, runMatrix = runProbeMatrix, log = console.log } = {}) {
  if (args.includes('--help') || args.includes('-h')) {
    log('Usage: node scripts/voice-latency-benchmark.mjs [--help|-h] [--list] [--live] [--trials=3] [--only=mode-or-voice] [--prompt="text"] [--timeout=45000]');
    log('--list is offline; --live opts into potentially billed direct provider requests. --only matches modes and voice aliases without case sensitivity.');
    log(MEASUREMENT); log(VOICE_RESOLUTION_NOTE); log(TTS_CONNECTION_NOTE);
    return 0;
  }
  const options = probeOptions(args);
  const combos = filterCombos(makeCombos(options), options.only);
  if (!combos.length) throw new Error(`No combinations match --only=${options.only}`);
  if (options.list) {
    log(VOICE_RESOLUTION_NOTE);
    for (const combo of combos) log(`${combo.mode.padEnd(28)} ${combo.voice}${combo.aliases.length ? ` (same probe configuration: ${combo.aliases.join(', ')})` : ''}`);
    return 0;
  }
  if (!options.live) throw new Error('Live probes require --live and may bill your provider accounts. Use --list to inspect configurations.');
  log(MEASUREMENT); log(VOICE_RESOLUTION_NOTE); log(TTS_CONNECTION_NOTE);
  log(`Voice latency benchmark — ${combos.length} combinations, ${options.trials} trial(s) each.`);
  log(`Prompt: "${options.prompt}"`);
  for (const line of formatRunConfiguration(resolvedRunConfiguration(options.timeoutMs))) log(line);
  log(`Keys: gemini=${keyAvailable.gemini} openai=${keyAvailable.openai} elevenlabs=${keyAvailable.elevenlabs}\n`);
  const { report } = await runMatrix({ combos, trials: options.trials, prompt: options.prompt, timeoutMs: options.timeoutMs, log });
  return reportExitCode(report);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    console.error(`Benchmark failed: ${error.message}`);
    process.exitCode = 1;
  });
}
