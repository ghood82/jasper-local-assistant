import { LocalSpeechActivity } from '../utils/localSpeechActivity';
import { FunctionDeclaration, Type } from '@google/genai';
import { OpenAIRealtimeWebRTC, RealtimeAgent, RealtimeItem, RealtimeSession, tool } from '@openai/agents/realtime';
import {
  DEFAULT_VOICE_PROFILE_ID,
  ELEVENLABS_OUTPUT_FORMAT,
  ELEVENLABS_OPTIMIZE_STREAMING_LATENCY,
  ELEVENLABS_SPEED,
  ELEVENLABS_TTS_MODEL,
  OPENAI_REALTIME_FALLBACK_MODEL,
  OPENAI_REALTIME_MODEL,
  OPENAI_REALTIME_REASONING_EFFORT,
  OPENAI_REALTIME_VOICE,
  WAKE_ONLY_INSTRUCTION,
  voiceProfileAllowsTools,
} from '../constants';
import {
  normalizeOpenAIRealtimeModel,
  selectedOpenAIRealtimeModel,
  selectedOpenAIRealtimeReasoningEffort,
} from './openAIRealtimePreferences';
import { resolveOpenAIRealtimeFallbackModel, createOpenAIRealtimeConnectCancelled, isOpenAIRealtimeConnectCancelled, withOpenAIRealtimeAttemptDetails } from '../utils/openAIRealtimeErrors.js';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { publishInterruption, publishMicLevel } from '../utils/eyeSignals';
import { createStreamVoiceTap, createVoiceLevelMeter, VOICE_LEVEL_GAIN, type StreamVoiceTap } from '../utils/voiceMeter';
import {
  getElevenLabsSegmentationConfig,
  takeElevenLabsSegment,
  normalizeElevenLabsStreamingLatency,
} from '../utils/elevenLabsSegmentation.js';
import { buildLiveSystemInstruction, GEMINI_LIVE_FUNCTION_DECLARATIONS } from './jarvisService';
import {
  buildOpenAIRealtimePersonalityResponseOverride,
  buildOpenAIRealtimeUserTextInput,
  isNewJarvisOpenAIRealtimeProfile,
} from './openAIRealtimePersonality.js';
import { routeAudioOutput, type ElevenLabsLatencyMode, type ElevenLabsVoiceConfig, type JarvisConnectOptions, type JarvisDisconnectInfo, type LiveVoiceService } from './liveVoiceTypes';

const ASSISTANT_AUDIO_HOLD_MS = 450;
// Over WebRTC the server finishes making a reply before the speaker finishes
// playing it, so "speech complete" waits for the playback buffer to drain.
// The grace covers a reply whose playback start has not been reported yet;
// the safety cap keeps a lost "stopped" event from leaving Jasper "speaking".
const REMOTE_PLAYBACK_START_GRACE_MS = 800;
const REMOTE_PLAYBACK_SAFETY_MS = 120000;
const INPUT_SPEECH_ACTIVITY_INTERVAL_MS = 1200;
const INPUT_SPEECH_ACTIVITY_RMS = 0.015;
const OPENAI_REALTIME_SECRET_TIMEOUT_MS = 12000;
const OPENAI_REALTIME_SDP_ERROR_PREFIX = 'OpenAI Realtime SDP negotiation failed';
const OPENAI_REALTIME_SDP_PREVIEW_CHARS = 360;
const ELEVENLABS_STREAM_MIME_TYPE = 'audio/mpeg';
const ELEVENLABS_STREAM_OPEN_TIMEOUT_MS = 2500;
const VOICE_CUE_TRANSCRIPT_DEDUPE_MS = 6000;
const ASSISTANT_OUTPUT_DEDUPE_MS = 12000;
const ASSISTANT_OUTPUT_SIMILARITY_THRESHOLD = 0.86;


const OPENAI_REALTIME_VOICE_SET = new Set([
  'alloy',
  'ash',
  'ballad',
  'cedar',
  'coral',
  'echo',
  'marin',
  'sage',
  'shimmer',
  'verse',
]);

type LogSource = 'SYSTEM' | 'JARVIS' | 'USER';

type ElevenLabsSpeechMeta = {
  reason?: string;
  isFinal?: boolean;
  playbackGate?: Promise<void>;
  releasePlaybackSlot?: () => void;
};

type JsonSchema = {
  type?: string;
  description?: string;
  enum?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  required?: string[];
  additionalProperties?: boolean;
};

const normalizeWhitespace = (text: string) => text.replace(/\s+/g, ' ').trim();

const TEXT_DEDUPE_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'but',
  'by',
  'for',
  'from',
  'has',
  'have',
  'i',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'with',
  'you',
  'your',
]);

const normalizeDedupeText = (text: string) => normalizeWhitespace(String(text || '')
  .toLowerCase()
  .replace(/['’]/g, '')
  .replace(/[^a-z0-9\s]/g, ' '));

const buildDedupeTokenSet = (text: string) => new Set(
  normalizeDedupeText(text)
    .split(' ')
    .filter(token => token.length > 2 && !TEXT_DEDUPE_STOPWORDS.has(token))
);

const tokenContainmentScore = (a: Set<string>, b: Set<string>) => {
  const smaller = a.size <= b.size ? a : b;
  const larger = a.size <= b.size ? b : a;
  if (smaller.size === 0 || larger.size === 0) return 0;
  let overlap = 0;
  for (const token of smaller) {
    if (larger.has(token)) overlap += 1;
  }
  return overlap / smaller.size;
};

const extractUserTranscript = (item: RealtimeItem) => {
  if (item.type !== 'message' || item.role !== 'user') return '';
  return normalizeWhitespace(
    item.content
      .map(part => {
        if (part.type === 'input_text') return part.text || '';
        if (part.type === 'input_audio') return part.transcript || '';
        return '';
      })
      .join(' ')
  );
};

const extractAssistantTranscript = (item: RealtimeItem) => {
  if (item.type !== 'message' || item.role !== 'assistant') return '';
  return normalizeWhitespace(
    item.content
      .map(part => {
        if (part.type === 'output_text') return part.text || '';
        if (part.type === 'output_audio') return part.transcript || '';
        return '';
      })
      .join(' ')
  );
};

const toSchemaType = (type: unknown) => {
  const normalized = String(type || '').toUpperCase();
  if (normalized.includes('OBJECT')) return 'object';
  if (normalized.includes('ARRAY')) return 'array';
  if (normalized.includes('NUMBER')) return 'number';
  if (normalized.includes('INTEGER')) return 'integer';
  if (normalized.includes('BOOLEAN')) return 'boolean';
  return 'string';
};

const geminiSchemaToJsonSchema = (schema: any): JsonSchema => {
  const description = typeof schema?.description === 'string' ? schema.description : undefined;
  const baseType = toSchemaType(schema?.type);

  if (baseType === 'object') {
    const properties = Object.entries(schema?.properties || {}).reduce<Record<string, JsonSchema>>((acc, [key, value]) => {
      acc[key] = geminiSchemaToJsonSchema(value);
      return acc;
    }, {});
    return {
      type: 'object',
      description,
      properties,
      required: Array.isArray(schema?.required) ? [...schema.required] : undefined,
      additionalProperties: false,
    };
  }

  if (baseType === 'array') {
    return {
      type: 'array',
      description,
      items: geminiSchemaToJsonSchema(schema?.items || { type: Type.STRING }),
    };
  }

  return {
    type: baseType,
    description,
    enum: Array.isArray(schema?.enum) ? schema.enum.map((value: unknown) => String(value)) : undefined,
  };
};

const resolveOpenAIRealtimeVoice = (voiceName: string) => {
  const normalized = String(voiceName || '').trim().toLowerCase();
  if (OPENAI_REALTIME_VOICE_SET.has(normalized)) return normalized;
  return OPENAI_REALTIME_VOICE;
};

const OPENAI_REALTIME_TRANSCRIPTION_INSTRUCTION = `
You are JASPER's silent live transcription session.
Transcribe the user's microphone input only.
Do not answer questions, do not speak, do not call tools, and do not add commentary.
`;

const summarizeRealtimeError = (error: unknown) => {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    const anyError = error as any;
    return String(anyError.message || anyError.error?.message || anyError.type || JSON.stringify(anyError));
  }
  return String(error || 'unknown');
};

const summarizeOpenAISdpBody = (body: string) => {
  const trimmed = String(body || '').trim();
  if (!trimmed) return 'empty response body';

  try {
    const payload = JSON.parse(trimmed);
    const message = payload?.error?.message || payload?.message || payload?.error?.type;
    if (message) return String(message);
  } catch {
    // Fall through to a compact text preview.
  }

  const compact = trimmed
    .replace(/\b(?:sk|ek)[-_][A-Za-z0-9_-]{12,}\b/g, '[redacted-key]')
    .replace(/\s+/g, ' ');
  return compact.length > OPENAI_REALTIME_SDP_PREVIEW_CHARS
    ? `${compact.slice(0, OPENAI_REALTIME_SDP_PREVIEW_CHARS)}...`
    : compact;
};

const headerValue = (headers: HeadersInit | undefined, name: string) => {
  if (!headers) return '';
  if (headers instanceof Headers) return headers.get(name) || '';
  if (Array.isArray(headers)) {
    const match = headers.find(([key]) => key.toLowerCase() === name.toLowerCase());
    return match?.[1] || '';
  }
  const matchKey = Object.keys(headers).find(key => key.toLowerCase() === name.toLowerCase());
  return matchKey ? String((headers as Record<string, string>)[matchKey] || '') : '';
};

const isOpenAIRealtimeSdpRequest = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const contentType = headerValue(init?.headers || (input instanceof Request ? input.headers : undefined), 'content-type').toLowerCase();
  return method === 'POST'
    && url.includes('/v1/realtime/calls')
    && contentType.includes('application/sdp');
};

const looksLikeSdpAnswer = (body: string) => String(body || '').trimStart().startsWith('v=');

const withOpenAIRealtimeSdpDiagnostics = async <T,>(operation: () => Promise<T>) => {
  const originalFetch = globalThis.fetch;
  if (typeof originalFetch !== 'function') return operation();

  const diagnosticFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await originalFetch(input, init);
    if (!isOpenAIRealtimeSdpRequest(input, init)) return response;

    const body = await response.clone().text().catch(() => '');
    if (!response.ok) {
      const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
      throw new Error(`${OPENAI_REALTIME_SDP_ERROR_PREFIX} (HTTP ${status}): ${summarizeOpenAISdpBody(body)}`);
    }

    if (!looksLikeSdpAnswer(body)) {
      const contentType = response.headers.get('content-type') || 'non-SDP response';
      throw new Error(`${OPENAI_REALTIME_SDP_ERROR_PREFIX}: OpenAI returned ${contentType} instead of SDP: ${summarizeOpenAISdpBody(body)}`);
    }

    return response;
  }) as typeof fetch;

  globalThis.fetch = diagnosticFetch;
  try {
    return await operation();
  } finally {
    if (globalThis.fetch === diagnosticFetch) {
      globalThis.fetch = originalFetch;
    }
  }
};

// The SDK reports a server error sent during the handshake (for example a
// rejected session config) only as an 'error' event. connect() then either
// rejects with a generic close error or resolves once its 5 s config-ack wait
// times out. Fail the attempt with the server's reason instead, so model
// fallback and the caller see it and no session runs on server defaults.
const connectRealtimeSession = (session: RealtimeSession, options: Parameters<RealtimeSession['connect']>[0]) => new Promise<void>((resolve, reject) => {
  const fail = (event: any) => {
    session.off('error', fail);
    reject(new Error(summarizeRealtimeError(event?.error ?? event)));
  };
  session.on('error', fail);
  session.connect(options).then(
    () => { session.off('error', fail); resolve(); },
    error => { session.off('error', fail); reject(error); },
  );
});

const isOpenAIRealtimeSetupError = (message: string) => {
  const normalized = String(message || '');
  return normalized.includes(OPENAI_REALTIME_SDP_ERROR_PREFIX)
    || normalized.includes("Failed to execute 'setRemoteDescription'")
    || normalized.includes('Failed to parse SessionDescription')
    || normalized.includes('Using the WebRTC connection in a browser environment requires an ephemeral client key');
};

// Server errors for harmless races (a cancel or commit that arrives after the
// response or buffer already ended). The session stays usable; anything else
// after connect is treated as a lost session.
const OPENAI_REALTIME_BENIGN_ERROR_CODES = new Set([
  'response_cancel_not_active',
  'conversation_already_has_active_response',
  'input_audio_buffer_commit_empty',
]);
const OPENAI_REALTIME_BENIGN_ERROR_LOG_MS = 10000;

const describeRealtimeSessionError = (event: any) => {
  const detail = event?.error;
  const serverError = detail && !(detail instanceof Error) && typeof detail.error === 'object' ? detail.error : null;
  const code = String(serverError?.code || '');
  return {
    code,
    message: summarizeRealtimeError(detail ?? 'Unknown realtime error'),
    benign: OPENAI_REALTIME_BENIGN_ERROR_CODES.has(code),
  };
};

export class OpenAIRealtimeService implements LiveVoiceService {
  private session: RealtimeSession | null = null;
  private transport: OpenAIRealtimeWebRTC | null = null;
  private peerConnectionDiagnosticsCleanup: (() => void) | null = null;
  private stream: MediaStream | null = null;
  // Per-attempt clones of `stream` handed to the SDK transport, which stops its
  // sender tracks on close() (including after a failed handshake).
  private transportStream: MediaStream | null = null;
  private audioElement: HTMLAudioElement | null = null;
  private inputAudioContext: AudioContext | null = null;
  private inputAnalyser: AnalyserNode | null = null;
  private inputMeterFrame: number | null = null;
  private inputMeterData: Float32Array | null = null;
  private outputAudioContext: AudioContext | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private outputGainNode: GainNode | null = null;
  private outputMeterFrame: number | null = null;
  private readOutputLevel: (() => number) | null = null;
  private remoteVoiceTap: StreamVoiceTap | null = null;
  private isConnected = false;
  private inputMuted = false;
  private inputGated = false;
  private localSpeech = new LocalSpeechActivity(() => this.userSpeechStartCallback?.(), () => this.userSpeechEndCallback?.());
  private outputMuted = false;
  private wakeOnly = false;
  private transcriptionOnly = false;
  private ownsMediaStream = true;
  private disconnectExpected = false;
  private disconnectNotified = false;
  private connectionId = 0;
  private assistantAudioActive = false;
  private assistantAudioHoldUntil = 0;
  private remotePlaybackActive = false;
  private speechCompleteAwaitingPlayback = false;
  private remotePlaybackTimer: ReturnType<typeof setTimeout> | null = null;
  private lastInputSpeechAt = 0;
  private lastEmittedContentByItemId = new Map<string, string>();
  private logCallback: ((msg: string, source: LogSource) => void) | null = null;
  private audioLevelCallback: ((level: number) => void) | null = null;
  private userSpeechActivityCallback: (() => void) | null = null;
  private userSpeechStartCallback: (() => void) | null = null;
  private userSpeechEndCallback: (() => void) | null = null;
  private transcriptCallback: ((role: 'user' | 'assistant', text: string) => void) | null = null;
  private assistantSpeechCompleteCallback: (() => void) | null = null;
  private suppressGenericAssistantOutputUntil = 0;
  private suppressGenericAssistantOutputReason = '';
  private connectStartedAt = 0;
  private connectedAt = 0;
  private currentSessionMode: 'active' | 'wake' | 'transcription' = 'active';
  private currentRealtimeVoice = '';
  private currentVoiceLabel = '';
  private sessionInstructions = '';
  private currentVoiceProfileId = DEFAULT_VOICE_PROFILE_ID;
  private disconnectRequestReason = '';
  private voiceCueResponseRequestedItemIds = new Set<string>();
  private recentVoiceCueTranscriptKeys = new Map<string, number>();
  private recentAssistantOutputs: Array<{ text: string; tokens: Set<string>; at: number }> = [];
  private activeRealtimeResponseId = '';
  private suppressedAssistantItemIds = new Set<string>();
  private voiceTraceSequence = 0;
  private activeInputTrace: { id: string; startedAt: number; itemId: string } | null = null;
  private inputTraceByItemId = new Map<string, { id: string; startedAt: number; stoppedAt?: number }>();
  private pendingResponseOrigins: Array<{ id: string; origin: string; requestedAt: number }> = [];
  private responseTraceById = new Map<string, { id: string; origin: string; startedAt: number }>();
  private isElevenLabsMode = false;
  private elevenLabsConfig: ElevenLabsVoiceConfig | null = null;
  private elevenLabsLatencyMode: ElevenLabsLatencyMode = 'standard';
  private elevenLabsSegmentSeq = 0;
  private elevenLabsPlaybackGeneration = 0;
  private elevenLabsPlaybackTail: Promise<void> = Promise.resolve();
  private elevenLabsTurnActive = false;
  private elevenLabsAudioElements = new Set<HTMLAudioElement>();
  private elevenLabsElementSources = new Map<HTMLAudioElement, MediaElementAudioSourceNode>();
  private elevenLabsObjectUrls = new Map<HTMLAudioElement, string>();
  private elevenLabsAbortController: AbortController | null = null;

  private reserveElevenLabsPlaybackSlot() {
    const gate = this.elevenLabsPlaybackTail.catch(() => undefined);
    let released = false;
    let releaseSlot: () => void = () => undefined;
    const slot = new Promise<void>(resolve => {
      releaseSlot = () => {
        if (released) return;
        released = true;
        resolve();
      };
    });
    this.elevenLabsPlaybackTail = slot.catch(() => undefined);
    return {
      gate,
      release: releaseSlot,
    };
  }

  setOutputMuted(muted: boolean) {
    this.outputMuted = muted;
    if (this.outputGainNode) {
      this.outputGainNode.gain.value = muted || this.wakeOnly || this.transcriptionOnly ? 0 : 1;
    }
    if (this.audioElement) {
      this.audioElement.muted = muted || this.wakeOnly || this.transcriptionOnly;
    }
    for (const audio of this.elevenLabsAudioElements) {
      audio.muted = muted || this.wakeOnly || this.transcriptionOnly;
    }
  }

  setInputMuted(muted: boolean) {
    this.inputMuted = muted;
    this.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    if (muted) this.localSpeech.reset();
    this.setInputGated(this.inputGated);
  }

  setInputGated(gated: boolean) {
    this.inputGated = gated;
    const muted = this.inputMuted || gated;
    this.transportStream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
    this.session?.mute(muted);
  }

  isAssistantAudioActive() {
    return this.isConnected && !this.outputMuted && !this.transcriptionOnly && (this.assistantAudioActive || Date.now() < this.assistantAudioHoldUntil);
  }

  private clearRemotePlaybackTimer() {
    if (this.remotePlaybackTimer !== null) clearTimeout(this.remotePlaybackTimer);
    this.remotePlaybackTimer = null;
  }

  private armRemotePlaybackTimer(ms: number, reason: string) {
    this.clearRemotePlaybackTimer();
    const connectionId = this.connectionId;
    this.remotePlaybackTimer = setTimeout(() => {
      this.remotePlaybackTimer = null;
      if (this.connectionId !== connectionId) return;
      if (reason === 'safety') {
        this.logCallback?.(`OpenAI Realtime Playback: no stop signal after ${Math.round(ms / 1000)}s; treating speech as finished.`, 'SYSTEM');
      }
      this.endRemotePlayback(ASSISTANT_AUDIO_HOLD_MS);
    }, ms);
  }

  private resetRemotePlayback() {
    this.clearRemotePlaybackTimer();
    this.remotePlaybackActive = false;
    this.speechCompleteAwaitingPlayback = false;
  }

  // The speaker has gone quiet (or the wait gave up): only now is the reply
  // really finished, so callers that hang up afterwards do not cut it off.
  private endRemotePlayback(holdMs: number) {
    this.clearRemotePlaybackTimer();
    this.remotePlaybackActive = false;
    this.assistantAudioActive = false;
    this.assistantAudioHoldUntil = holdMs > 0 ? Date.now() + holdMs : 0;
    if (!this.speechCompleteAwaitingPlayback) return;
    this.speechCompleteAwaitingPlayback = false;
    this.assistantSpeechCompleteCallback?.();
  }

  private trackRemotePlayback(eventType: string) {
    if (eventType === 'output_audio_buffer.started') {
      this.remotePlaybackActive = true;
      this.assistantAudioActive = true;
      this.assistantAudioHoldUntil = Date.now() + ASSISTANT_AUDIO_HOLD_MS;
      this.armRemotePlaybackTimer(REMOTE_PLAYBACK_SAFETY_MS, 'safety');
    } else if (eventType === 'output_audio_buffer.stopped') {
      this.endRemotePlayback(ASSISTANT_AUDIO_HOLD_MS);
    } else if (eventType === 'output_audio_buffer.cleared') {
      this.endRemotePlayback(0);
    }
  }

  speakScripted(text: string) {
    const script = text.trim();
    if (!script || !this.session || !this.isConnected || this.wakeOnly || this.transcriptionOnly) return false;

    if (this.isElevenLabsMode) {
      void this.queueElevenLabsSpeech(script, { reason: 'scripted_speech', isFinal: true });
      this.logCallback?.(`OpenAI + ElevenLabs Scripted Speech: queued local line; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
      return true;
    }

    try {
      const requestResponse = this.session.transport.requestResponse;
      if (typeof requestResponse !== 'function') {
        this.logCallback?.('OpenAI Realtime Scripted Speech: transport does not support one-off response requests.', 'SYSTEM');
        return false;
      }
      this.noteResponseRequestOrigin('scripted_speech');
      requestResponse.call(this.session.transport, {
        instructions: [
          'This is a local JASPER status utterance, not a user message.',
          'Say exactly the line below aloud once, then stop.',
          'Do not explain it, do not mention instructions, and do not say the user told you to say it.',
          `Line: ${script}`,
        ].join('\n'),
        output_modalities: ['audio'],
      });
      this.logCallback?.(`OpenAI Realtime Scripted Speech: one-off response requested; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
      return true;
    } catch (error) {
      this.discardMostRecentResponseOrigin('scripted_speech');
      this.logCallback?.(`OpenAI Realtime Scripted Speech: request failed (${summarizeRealtimeError(error)}).`, 'SYSTEM');
      return false;
    }
  }

  speakText(text: string) {
    return this.speakScripted(text);
  }

  suppressGenericAssistantOutput(ms = 6000, reason = 'client status already spoken') {
    this.suppressGenericAssistantOutputUntil = Date.now() + Math.max(0, ms);
    this.suppressGenericAssistantOutputReason = reason;
  }

  sendTextCommand(text: string) {
    const command = text.trim();
    if (!command || !this.session || !this.isConnected) return false;
	    const transport = this.session.transport;
	    const responseOverride = buildOpenAIRealtimePersonalityResponseOverride(this.currentVoiceProfileId, command, this.sessionInstructions);
    if (responseOverride && this.isElevenLabsMode) {
      responseOverride.output_modalities = ['text'];
    }
	    const userTextInput = buildOpenAIRealtimeUserTextInput(command) as Parameters<typeof transport.sendMessage>[0] | null;
    const requestResponse = transport.requestResponse;
	    if (responseOverride && userTextInput && typeof requestResponse === 'function' && this.shouldUseNewJarvisRealtimeCue()) {
      try {
	        this.noteResponseRequestOrigin('text_command_override');
        transport.sendMessage(userTextInput, {}, { triggerResponse: false });
        requestResponse.call(transport, responseOverride);
	        this.logCallback?.(`OpenAI Realtime Voice Cue: requested ${this.isElevenLabsMode ? 'text' : 'spoken'} response with New Jarvis override; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
        return true;
      } catch (error) {
	        this.discardMostRecentResponseOrigin('text_command_override');
        this.logCallback?.(`OpenAI Realtime Voice Cue: text override failed (${summarizeRealtimeError(error)}); falling back to normal send.`, 'SYSTEM');
      }
    }
    this.noteResponseRequestOrigin('text_command');
    try {
      this.session.sendMessage(command);
      return true;
    } catch (error) {
      this.discardMostRecentResponseOrigin('text_command');
      throw error;
    }
  }

  async connect(
    _credential: string,
    voiceName: string,
    elevenLabsConfig: ElevenLabsVoiceConfig | null,
    onLog: (msg: string, source: LogSource) => void,
    onToolCall: (name: string, args: any) => Promise<any>,
    onDisconnect: (info?: JarvisDisconnectInfo) => void,
    onAudioLevel?: (level: number) => void,
    onTranscript?: (role: 'user' | 'assistant', text: string) => void,
    onAssistantSpeechComplete?: () => void,
    options: JarvisConnectOptions = {},
	  ) {
    const connectionId = this.beginConnectionEpoch();
    const cleanup = this.disconnectEpoch('new OpenAI Realtime connect replacing existing session', connectionId);
    const assertCurrentConnection = () => {
      if (this.connectionId !== connectionId) {
        throw createOpenAIRealtimeConnectCancelled();
      }
    };
    await cleanup;
    assertCurrentConnection();
    this.disconnectExpected = false;
    this.disconnectNotified = false;
    this.isConnected = false;
    this.wakeOnly = !!options.wakeOnly;
    this.transcriptionOnly = !!options.transcriptionOnly;
    this.ownsMediaStream = !options.mediaStream;
    this.logCallback = onLog;
    this.audioLevelCallback = onAudioLevel || null;
    this.userSpeechActivityCallback = options.onUserSpeechActivity || null;
    this.userSpeechStartCallback = options.onUserSpeechStart || null;
    this.userSpeechEndCallback = options.onUserSpeechEnd || null;
    this.transcriptCallback = onTranscript || null;
    this.assistantSpeechCompleteCallback = onAssistantSpeechComplete || null;
    this.lastEmittedContentByItemId.clear();
    this.voiceCueResponseRequestedItemIds.clear();
    this.recentVoiceCueTranscriptKeys.clear();
    this.recentAssistantOutputs = [];
    this.activeRealtimeResponseId = '';
    this.suppressedAssistantItemIds.clear();
    this.activeInputTrace = null;
    this.inputTraceByItemId.clear();
    this.pendingResponseOrigins = [];
    this.responseTraceById.clear();
		    this.assistantAudioActive = false;
	    this.assistantAudioHoldUntil = 0;
	    this.resetRemotePlayback();
	    this.connectStartedAt = Date.now();
	    this.connectedAt = 0;
    this.currentSessionMode = this.wakeOnly ? 'wake' : this.transcriptionOnly ? 'transcription' : 'active';
    this.currentVoiceProfileId = options.voiceProfileId || DEFAULT_VOICE_PROFILE_ID;
	    this.disconnectRequestReason = '';
    this.elevenLabsConfig = elevenLabsConfig;
    this.isElevenLabsMode = !!elevenLabsConfig && !this.wakeOnly && !this.transcriptionOnly;
    this.elevenLabsLatencyMode = this.elevenLabsConfig?.latencyMode === 'fast' ? 'fast' : 'standard';
    this.elevenLabsPlaybackGeneration += 1;
    this.elevenLabsPlaybackTail = Promise.resolve();
    this.elevenLabsSegmentSeq = 0;
    this.elevenLabsAbortController?.abort();
    this.elevenLabsAbortController = this.isElevenLabsMode ? new AbortController() : null;

		    const realtimeVoice = resolveOpenAIRealtimeVoice(voiceName);
    this.currentRealtimeVoice = realtimeVoice;
    this.currentVoiceLabel = this.isElevenLabsMode ? `elevenlabs:${ELEVENLABS_TTS_MODEL}` : realtimeVoice;
    if (this.isElevenLabsMode) {
      onLog(`OpenAI + ElevenLabs Voice: ${voiceName || 'ElevenLabs'} via ${ELEVENLABS_TTS_MODEL}.`, 'SYSTEM');
    } else if (realtimeVoice !== String(voiceName || '').trim().toLowerCase()) {
		      onLog(`OpenAI Realtime Voice: using ${realtimeVoice} (selected voice ${voiceName || 'default'} is not supported by the Realtime API).`, 'SYSTEM');
		    } else {
		      onLog(`OpenAI Realtime Voice: ${realtimeVoice}`, 'SYSTEM');
	    }
    const realtimeModel = selectedOpenAIRealtimeModel(OPENAI_REALTIME_MODEL);
    const reasoningEffort = selectedOpenAIRealtimeReasoningEffort(
      OPENAI_REALTIME_REASONING_EFFORT,
      this.currentSessionMode,
    );
    onLog(
      `OpenAI Realtime Diagnostics: opening session id=${connectionId} mode=${this.currentSessionMode} model=${realtimeModel} reasoning=${reasoningEffort} voice=${this.isElevenLabsMode ? (voiceName || 'ElevenLabs') : realtimeVoice}${options.transcriptionLabel ? ` label=${options.transcriptionLabel}` : ''}.`,
      'SYSTEM',
    );
    if (this.isElevenLabsMode) {
      const segmentation = getElevenLabsSegmentationConfig(this.elevenLabsLatencyMode);
      onLog(
        `OpenAI + ElevenLabs: model=${realtimeModel} reasoning=${reasoningEffort} tts=${ELEVENLABS_TTS_MODEL} latency=${this.elevenLabsLatencyMode} flushWait=${segmentation.flushWaitMs}ms maxChunk=${segmentation.maxChunkChars}.`,
        'SYSTEM',
      );
    }

    try {
      const stream = options.mediaStream || await navigator.mediaDevices.getUserMedia({ audio: true });
      if (this.connectionId !== connectionId) {
        if (!options.mediaStream) stream.getTracks().forEach(track => track.stop());
        assertCurrentConnection();
      }
      this.stream = stream;
      this.setInputMuted(this.inputMuted);
      await this.setupInputMeter(stream, connectionId);
      assertCurrentConnection();
	      const audioTrack = this.stream.getAudioTracks()[0];
	      onLog(
	        `OpenAI Realtime Diagnostics: microphone ready id=${connectionId} track=${audioTrack?.label || 'unknown'} state=${audioTrack?.readyState || 'unknown'} enabled=${audioTrack?.enabled ?? 'unknown'} muted=${audioTrack?.muted ?? 'unknown'}.`,
	        'SYSTEM',
	      );

	      this.audioElement = new Audio();
      this.audioElement.autoplay = true;
      this.audioElement.setAttribute('playsinline', 'true');
      this.audioElement.crossOrigin = 'anonymous';
      await this.setupOutputMeter(this.audioElement, connectionId);
      assertCurrentConnection();
      if (options.audioSinkId) {
        await routeAudioOutput([this.audioElement, this.outputAudioContext], options.audioSinkId);
        assertCurrentConnection();
      }
      this.setOutputMuted(this.outputMuted);

      const toolsAllowed = !this.wakeOnly && !this.transcriptionOnly && voiceProfileAllowsTools(this.currentVoiceProfileId);
      const tools = toolsAllowed ? this.buildRealtimeTools(onToolCall, connectionId) : [];
      if (!toolsAllowed && !this.wakeOnly && !this.transcriptionOnly) {
        onLog(`Voice Profile: tools disabled for ${this.currentVoiceProfileId}.`, 'SYSTEM');
      }
      const instructions = this.wakeOnly
        ? WAKE_ONLY_INSTRUCTION
        : this.transcriptionOnly
          ? OPENAI_REALTIME_TRANSCRIPTION_INSTRUCTION
        : buildLiveSystemInstruction(
            this.currentVoiceProfileId,
            this.isElevenLabsMode ? 'openai-realtime-elevenlabs' : 'openai-realtime',
          );
      this.sessionInstructions = instructions;
      const useNewJarvisCue = this.shouldUseNewJarvisRealtimeCue();

      const agent = new RealtimeAgent({
        name: 'jasper',
        instructions,
        voice: realtimeVoice,
        tools,
      });

      const attemptedModels: string[] = [];
      let requestedModel: string = realtimeModel;
      for (;;) {
        let session: RealtimeSession | null = null;
        try {
          attemptedModels.push(requestedModel);
          const { secretResult, clientSecret, model: mintedModel } = await this.mintClientSecret(
            requestedModel, reasoningEffort, connectionId,
          );
          assertCurrentConnection();
          onLog(`OpenAI Realtime Diagnostics: client secret minted id=${connectionId} requested=${requestedModel} actual=${mintedModel} reasoning=${reasoningEffort} expires=${secretResult?.expiresAt || 'unknown'}.`, 'SYSTEM');
          this.transport = new OpenAIRealtimeWebRTC({
            mediaStream: this.createTransportStream(stream),
            audioElement: this.audioElement,
            changePeerConnection: peerConnection => {
              this.attachPeerConnectionDiagnostics(peerConnection, connectionId);
              return peerConnection;
            },
          });
          this.session = new RealtimeSession(agent, {
            model: mintedModel,
            transport: this.transport,
            config: {
              model: mintedModel,
              reasoning: { effort: reasoningEffort },
              outputModalities: this.wakeOnly || this.transcriptionOnly || this.isElevenLabsMode ? ['text'] : ['audio'],
              audio: {
                input: {
                  noiseReduction: { type: 'near_field' },
                  transcription: {
                    model: 'gpt-4o-mini-transcribe',
                    language: 'en',
                    prompt: 'Transcribe English speech only. Do not translate. Ignore non-speech audio, background noise, music, and unclear fragments instead of guessing in another language.',
                  },
                  turnDetection: {
                    type: 'server_vad',
                    createResponse: !this.wakeOnly && !this.transcriptionOnly && !useNewJarvisCue,
                    interruptResponse: true,
                    prefixPaddingMs: 240,
                    silenceDurationMs: this.wakeOnly ? 420 : this.transcriptionOnly ? 520 : 680,
                  },
                },
                output: {
                  voice: realtimeVoice,
                },
              },
              voice: realtimeVoice,
            },
          });

          session = this.session;
          this.attachSessionHandlers(session, connectionId, onDisconnect);
          await withOpenAIRealtimeSdpDiagnostics(() => connectRealtimeSession(session, {
            apiKey: clientSecret,
            model: mintedModel,
          }));

          if (this.disconnectExpected || this.connectionId !== connectionId) {
            try {
              session?.close();
            } catch {
              // The session may already be closed by the disconnect that superseded us.
            }
            throw createOpenAIRealtimeConnectCancelled();
          }

          if (attemptedModels.length > 1 && mintedModel !== realtimeModel) {
            options.onModelFallback?.({ requestedModel: realtimeModel, actualModel: mintedModel });
            onLog(`OpenAI Realtime: started on rollback model ${mintedModel} because ${realtimeModel} could not start this session. Your saved model choice was left unchanged.`, 'SYSTEM');
          }
          break;
        } catch (error) {
          assertCurrentConnection();
          // Detach the failed attempt before closing it. Late SDK events must
          // not disconnect a replacement that uses the same microphone/epoch.
          if (session && this.session === session) {
            this.session = null;
            this.transport = null;
            this.releasePeerConnectionDiagnostics();
            try { session.close(); } catch { /* failed transport is already closed */ }
            this.releaseTransportStream();
          }
          const configuredFallback = normalizeOpenAIRealtimeModel(OPENAI_REALTIME_FALLBACK_MODEL, 'gpt-realtime-2');
          const fallbackModel = attemptedModels.length === 1
            ? resolveOpenAIRealtimeFallbackModel(requestedModel, configuredFallback, error)
            : '';
          if (!fallbackModel) throw withOpenAIRealtimeAttemptDetails(error, attemptedModels, attemptedModels.length > 1);
          if (OPENAI_REALTIME_FALLBACK_MODEL && OPENAI_REALTIME_FALLBACK_MODEL !== configuredFallback) {
            onLog(`OpenAI Realtime Diagnostics: invalid configured fallback model; using ${configuredFallback}.`, 'SYSTEM');
          }
          onLog(`OpenAI Realtime Diagnostics: ${requestedModel} could not start this session id=${connectionId}; retrying on rollback model ${fallbackModel}.`, 'SYSTEM');
          requestedModel = fallbackModel;
        }
      }
	      this.isConnected = true;
	      this.connectedAt = Date.now();
	      options.onReady?.();
	      onLog(`OpenAI Realtime: ${this.wakeOnly ? 'wake listener armed' : 'voice session connected'}.`, 'SYSTEM');
	      onLog(`OpenAI Realtime Diagnostics: connected id=${connectionId}; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
	    } catch (error) {
      if (this.connectionId !== connectionId || isOpenAIRealtimeConnectCancelled(error)) {
        throw createOpenAIRealtimeConnectCancelled();
      }
	      onLog(`OpenAI Realtime Diagnostics: connect failed id=${connectionId}: ${summarizeRealtimeError(error)}; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
	      // Only release if this attempt still owns the instance; a newer connect
	      // may have replaced the stream/contexts we would otherwise tear down.
	      if (this.connectionId === connectionId) {
	        await this.releaseResources('connect failed');
	      }
	      throw error;
	    }
	  }

  // The caller bounds fallback across both minting and the SDK handshake.
  private async mintClientSecret(
    model: string,
    reasoningEffort: string,
    connectionId: number,
  ) {
    const assertCurrent = () => {
      if (this.disconnectExpected || this.connectionId !== connectionId) throw createOpenAIRealtimeConnectCancelled();
    };
    assertCurrent();
    const secretResult = await executeLocalAgentAction('openai_realtime_client_secret',
      { model, reasoningEffort }, OPENAI_REALTIME_SECRET_TIMEOUT_MS);
    assertCurrent();
    const clientSecret = String(secretResult?.clientSecret || '').trim();
    if (!clientSecret) throw new Error('The JASPER Local Agent did not return an OpenAI Realtime client secret.');
    return { secretResult, clientSecret, model: String(secretResult?.model || model) };
  }

  stopVideoStream() {
    // OpenAI Realtime audio mode does not manage a video stream.
  }

  private beginConnectionEpoch() { return ++this.connectionId; }

  async disconnect(reason = 'manual') {
    return this.disconnectEpoch(reason, this.beginConnectionEpoch());
  }

  private async disconnectEpoch(reason: string, connectionId: number) {
	    const hadRuntime = Boolean(
	      this.session ||
	      this.transport ||
	      this.stream ||
	      this.inputAudioContext ||
	      this.outputAudioContext ||
	      this.isConnected
	    );
	    this.disconnectRequestReason = reason;
	    if (hadRuntime) {
	      this.logCallback?.(`OpenAI Realtime Diagnostics: disconnect requested reason=${reason}; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
	    }
	    this.disconnectExpected = true;
	    this.isConnected = false;
	    this.assistantAudioActive = false;
	    this.assistantAudioHoldUntil = 0;
	    this.resetRemotePlayback();
	    try {
	      this.session?.close();
	    } catch (error) {
	      this.logCallback?.(`OpenAI Realtime Diagnostics: session close threw (${summarizeRealtimeError(error)}).`, 'SYSTEM');
	    }
    this.session = null;
    this.transport = null;
    await this.releaseResources(reason);
    if (this.connectionId !== connectionId) return;
    this.wakeOnly = false;
    this.transcriptionOnly = false;
    this.ownsMediaStream = true;
    this.sessionInstructions = '';
    this.currentVoiceProfileId = DEFAULT_VOICE_PROFILE_ID;
    this.voiceCueResponseRequestedItemIds.clear();
    this.recentVoiceCueTranscriptKeys.clear();
    this.recentAssistantOutputs = [];
    this.activeRealtimeResponseId = '';
    this.suppressedAssistantItemIds.clear();
    this.activeInputTrace = null;
    this.inputTraceByItemId.clear();
    this.pendingResponseOrigins = [];
    this.responseTraceById.clear();
  }

  private nextVoiceTraceId(kind: 'turn' | 'response') {
    this.voiceTraceSequence += 1;
    return `${kind}-${this.connectionId}-${this.voiceTraceSequence}`;
  }

  private noteResponseRequestOrigin(origin: string) {
    const entry = { id: this.nextVoiceTraceId('response'), origin, requestedAt: Date.now() };
    this.pendingResponseOrigins.push(entry);
    if (this.activeRealtimeResponseId || this.isAssistantAudioActive()) {
      this.logCallback?.(
        `OpenAI Realtime Ownership Warning: requested=${entry.id} origin=${origin} while response=${this.activeRealtimeResponseId || 'audio-active'} is still audible; ${this.formatRuntimeSnapshot()}.`,
        'SYSTEM',
      );
    }
    return entry.id;
  }

  private discardMostRecentResponseOrigin(origin: string) {
    const index = this.pendingResponseOrigins.map(entry => entry.origin).lastIndexOf(origin);
    if (index >= 0) this.pendingResponseOrigins.splice(index, 1);
  }

  private takeResponseOrigin() {
    const now = Date.now();
    this.pendingResponseOrigins = this.pendingResponseOrigins.filter(entry => now - entry.requestedAt <= 8000);
    return this.pendingResponseOrigins.shift() || {
      id: this.nextVoiceTraceId('response'),
      origin: 'server_vad_or_tool',
      requestedAt: now,
    };
  }

	  private formatRuntimeSnapshot(extra: string[] = []) {
	    const state = this.transport?.connectionState;
	    const peerConnection = state?.peerConnection;
	    const dataChannel = state?.dataChannel;
	    const connectedFor = this.connectedAt ? `${Date.now() - this.connectedAt}ms` : 'not-connected';
	    const openingFor = this.connectStartedAt && !this.connectedAt ? `${Date.now() - this.connectStartedAt}ms` : 'n/a';

	    return [
		      `mode=${this.currentSessionMode}`,
		      `model=${OPENAI_REALTIME_MODEL}`,
		      `voice=${this.currentVoiceLabel || (this.isElevenLabsMode ? `elevenlabs:${ELEVENLABS_TTS_MODEL}` : this.currentRealtimeVoice) || 'unknown'}`,
	      `transport=${this.transport?.status || 'none'}`,
	      `callId=${this.transport?.callId || state?.callId || 'none'}`,
	      `pc=${peerConnection?.connectionState || 'none'}`,
	      `ice=${peerConnection?.iceConnectionState || 'none'}`,
	      `gathering=${peerConnection?.iceGatheringState || 'none'}`,
	      `signal=${peerConnection?.signalingState || 'none'}`,
	      `dc=${dataChannel?.readyState || 'none'}`,
	      `connectedFor=${connectedFor}`,
	      `openingFor=${openingFor}`,
	      `expectedDisconnect=${this.disconnectExpected}`,
	      `disconnectReason=${this.disconnectRequestReason || 'none'}`,
	      `assistantAudio=${this.isAssistantAudioActive()}`,
	      ...extra,
	    ].join(' ');
	  }

	  private attachPeerConnectionDiagnostics(peerConnection: RTCPeerConnection, connectionId: number) {
    if (this.connectionId !== connectionId || this.disconnectExpected) {
      this.logCallback?.(`OpenAI Realtime WebRTC: stale peer rejected id=${connectionId} current=${this.connectionId} expectedDisconnect=${this.disconnectExpected}.`, 'SYSTEM');
      peerConnection.close();
      return;
    }
	    const logPeerState = (eventName: string) => {
	      if (this.connectionId !== connectionId) return;
	      this.logCallback?.(
	        `OpenAI Realtime WebRTC: ${eventName} id=${connectionId}; pc=${peerConnection.connectionState} ice=${peerConnection.iceConnectionState} gathering=${peerConnection.iceGatheringState} signal=${peerConnection.signalingState} expectedDisconnect=${this.disconnectExpected}.`,
	        'SYSTEM',
	      );
	    };

	    // A fresh peer connection (and four fresh listeners) is created on every
	    // connect; release any previous connection's listeners first so reconnects
	    // do not accumulate handlers on abandoned RTCPeerConnections.
	    this.releasePeerConnectionDiagnostics();
	    const controller = new AbortController();
	    const { signal } = controller;
	    logPeerState('peer created');
	    peerConnection.addEventListener('connectionstatechange', () => logPeerState('connectionstatechange'), { signal });
	    peerConnection.addEventListener('iceconnectionstatechange', () => logPeerState('iceconnectionstatechange'), { signal });
	    peerConnection.addEventListener('icegatheringstatechange', () => logPeerState('icegatheringstatechange'), { signal });
	    peerConnection.addEventListener('signalingstatechange', () => logPeerState('signalingstatechange'), { signal });
	    this.peerConnectionDiagnosticsCleanup = () => {
	      controller.abort();
	      try {
	        peerConnection.close();
	      } catch {
	        // Closing an already-closed peer connection is a no-op.
	      }
	    };
	  }

	  private releasePeerConnectionDiagnostics() {
	    const cleanup = this.peerConnectionDiagnosticsCleanup;
	    this.peerConnectionDiagnosticsCleanup = null;
	    cleanup?.();
	  }

		  private logRealtimeTransportEvent(event: any, connectionId: number) {
	    if (this.connectionId !== connectionId) return;
		    const eventType = String(event?.type || 'unknown');
	    if (eventType === 'response.created') {
	      const responseId = String(event?.response?.id || '');
	      const responseOrigin = this.takeResponseOrigin();
	      this.activeRealtimeResponseId = responseId;
	      if (responseId) {
	        this.responseTraceById.set(responseId, {
	          id: responseOrigin.id,
	          origin: responseOrigin.origin,
	          startedAt: Date.now(),
	        });
	      }
	    }
	    if (eventType === 'input_audio_buffer.speech_started') {
	      const itemId = String(event?.item_id || event?.itemId || '');
	      const trace = { id: this.nextVoiceTraceId('turn'), startedAt: Date.now(), itemId };
	      this.activeInputTrace = trace;
	      if (itemId) this.inputTraceByItemId.set(itemId, trace);
          if (!this.inputMuted && !this.inputGated && !this.localSpeech.speaking) this.userSpeechStartCallback?.();
	      this.handleRealtimeInputSpeechStarted();
	    }
	    if (eventType === 'input_audio_buffer.speech_stopped') {
	      const itemId = String(event?.item_id || event?.itemId || this.activeInputTrace?.itemId || '');
	      const trace = (itemId && this.inputTraceByItemId.get(itemId)) || this.activeInputTrace;
	      if (trace) {
	        const completedTrace = { id: trace.id, startedAt: trace.startedAt, stoppedAt: Date.now() };
	        if (itemId) this.inputTraceByItemId.set(itemId, completedTrace);
	      }
	      this.activeInputTrace = null;
          if (!this.inputMuted && !this.inputGated && !this.localSpeech.speaking) this.userSpeechEndCallback?.();
	    }
	    if (eventType === 'response.done') {
      this.suppressIncompleteResponseOutput(event);
	      const responseId = String(event?.response?.id || '');
      if (responseId && responseId === this.activeRealtimeResponseId) {
        this.activeRealtimeResponseId = '';
      }
    }
	    if (
	      eventType === 'conversation.item.input_audio_transcription.completed' &&
	      typeof event?.transcript === 'string'
    ) {
	      const itemId = String(event.item_id || event.itemId || '');
      this.emitUserTranscript(itemId, event.transcript);
      this.requestNewJarvisSpokenResponse(itemId, event.transcript);
    }

		    const inputItemId = String(event?.item_id || event?.itemId || '');
		    const inputTrace = inputItemId ? this.inputTraceByItemId.get(inputItemId) : undefined;
		    const responseId = String(event?.response?.id || '');
		    const responseTrace = responseId ? this.responseTraceById.get(responseId) : undefined;
		    const shouldLog = [
	      'session.created',
	      'session.updated',
	      'response.created',
	      'response.done',
	      'input_audio_buffer.speech_started',
	      'input_audio_buffer.speech_stopped',
	      'output_audio_buffer.started',
	      'output_audio_buffer.stopped',
	      'output_audio_buffer.cleared',
	      'conversation.item.input_audio_transcription.completed',
	      'rate_limits.updated',
	    ].includes(eventType);
	    if (!shouldLog) return;

			    const details = [
		      inputTrace?.id ? `turn=${inputTrace.id}` : '',
		      inputTrace?.stoppedAt ? `speechMs=${inputTrace.stoppedAt - inputTrace.startedAt}` : '',
		      responseTrace?.id ? `responseTrace=${responseTrace.id}` : '',
		      responseTrace?.origin ? `origin=${responseTrace.origin}` : '',
		      responseTrace?.startedAt ? `responseMs=${Date.now() - responseTrace.startedAt}` : '',
		      event?.response?.id ? `response=${event.response.id}` : '',
      event?.response?.status ? `status=${event.response.status}` : '',
		      event?.item_id ? `item=${event.item_id}` : '',
		      typeof event?.transcript === 'string' ? `transcriptChars=${event.transcript.length}` : '',
		      event?.error ? `error=${summarizeRealtimeError(event.error)}` : '',
	    ].filter(Boolean).join(' ');

	    this.logCallback?.(
	      `OpenAI Realtime Event: ${eventType}${details ? ` ${details}` : ''}; ${this.formatRuntimeSnapshot()}.`,
	      'SYSTEM',
	    );
	    if (eventType === 'response.done' && responseId) this.responseTraceById.delete(responseId);
	    if (eventType === 'conversation.item.input_audio_transcription.completed' && inputItemId) {
	      this.inputTraceByItemId.delete(inputItemId);
	    }
	  }

  private handleRealtimeInputSpeechStarted() {
    if (!this.isElevenLabsMode || this.wakeOnly || this.transcriptionOnly) return;

    const cancelledLocalAudio = this.cancelElevenLabsPlayback('user_speech_started');
    if (this.activeRealtimeResponseId) {
      try {
        this.session?.interrupt();
      } catch (error) {
        this.logCallback?.(`OpenAI + ElevenLabs Interrupt: Realtime cancel failed (${summarizeRealtimeError(error)}).`, 'SYSTEM');
      }
    }

    if (cancelledLocalAudio) {
      publishInterruption();
      this.logCallback?.(`OpenAI + ElevenLabs Interrupt: stopped local ElevenLabs playback after user speech started; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
    }
  }

  private suppressIncompleteResponseOutput(event: any) {
    const status = String(event?.response?.status || '');
    if (!status || status === 'completed') return;

    const output = Array.isArray(event?.response?.output) ? event.response.output : [];
    let suppressedCount = 0;
    for (const item of output) {
      const itemId = String(item?.id || item?.item_id || item?.itemId || '');
      if (!itemId) continue;
      this.suppressedAssistantItemIds.add(itemId);
      suppressedCount += 1;
    }

    if (suppressedCount > 0) {
      this.logCallback?.(
        `OpenAI + ElevenLabs Interrupt: suppressed ${suppressedCount} assistant item(s) from ${status} response.`,
        'SYSTEM',
      );
    }
  }

  private shouldUseNewJarvisRealtimeCue() {
    return !this.wakeOnly
      && !this.transcriptionOnly
      && this.currentSessionMode === 'active'
      && isNewJarvisOpenAIRealtimeProfile(this.currentVoiceProfileId);
  }

  private requestNewJarvisSpokenResponse(itemId: string, transcript: string) {
    if (!this.shouldUseNewJarvisRealtimeCue() || !this.session || !this.isConnected) return false;
    const responseOverride = buildOpenAIRealtimePersonalityResponseOverride(this.currentVoiceProfileId, transcript, this.sessionInstructions);
    if (!responseOverride) return false;
    if (this.isElevenLabsMode) {
      responseOverride.output_modalities = ['text'];
    }

    const key = itemId || `spoken:${normalizeWhitespace(transcript)}`;
    if (this.voiceCueResponseRequestedItemIds.has(key)) return false;
    if (this.hasRecentDuplicateVoiceCue(transcript)) {
      this.logCallback?.('OpenAI Realtime Voice Cue: skipped duplicate transcript response request.', 'SYSTEM');
      return false;
    }

    const requestResponse = this.session.transport.requestResponse;
    if (typeof requestResponse !== 'function') {
      this.logCallback?.('OpenAI Realtime Voice Cue: transport does not support one-off response requests.', 'SYSTEM');
      return false;
    }

    try {
	  this.noteResponseRequestOrigin('voice_cue');
      requestResponse.call(this.session.transport, responseOverride);
      this.voiceCueResponseRequestedItemIds.add(key);
      this.noteVoiceCueTranscript(transcript);
      this.logCallback?.(`OpenAI Realtime Voice Cue: requested ${this.isElevenLabsMode ? 'text' : 'spoken'} response with New Jarvis override; ${this.formatRuntimeSnapshot([`item=${key}`])}.`, 'SYSTEM');
      return true;
    } catch (error) {
	  this.discardMostRecentResponseOrigin('voice_cue');
      this.logCallback?.(`OpenAI Realtime Voice Cue: spoken override failed (${summarizeRealtimeError(error)}).`, 'SYSTEM');
      return false;
    }
  }

  private hasRecentDuplicateVoiceCue(transcript: string) {
    const key = normalizeDedupeText(transcript);
    if (!key) return false;
    const now = Date.now();
    for (const [existingKey, seenAt] of this.recentVoiceCueTranscriptKeys) {
      if (now - seenAt > VOICE_CUE_TRANSCRIPT_DEDUPE_MS) {
        this.recentVoiceCueTranscriptKeys.delete(existingKey);
      }
    }
    const previousAt = this.recentVoiceCueTranscriptKeys.get(key);
    return Boolean(previousAt && now - previousAt <= VOICE_CUE_TRANSCRIPT_DEDUPE_MS);
  }

  private noteVoiceCueTranscript(transcript: string) {
    const key = normalizeDedupeText(transcript);
    if (!key) return;
    this.recentVoiceCueTranscriptKeys.set(key, Date.now());
  }

  private buildRealtimeTools(onToolCall: (name: string, args: any) => Promise<any>, connectionId: number) {
    return GEMINI_LIVE_FUNCTION_DECLARATIONS.map((declaration: FunctionDeclaration) =>
      tool({
        name: declaration.name,
        description: declaration.description || declaration.parameters?.description || `${declaration.name} tool`,
        parameters: geminiSchemaToJsonSchema(declaration.parameters || { type: Type.OBJECT, properties: {} }) as any,
        strict: false,
        execute: async (args: any) => {
          if (this.connectionId !== connectionId) {
            return JSON.stringify({ ok: false, error: 'The voice session has ended, so this tool call was not run.' });
          }
          const result = await onToolCall(declaration.name, args || {});
          return typeof result === 'string' ? result : JSON.stringify(result);
        },
      })
    );
  }

  private attachSessionHandlers(
    session: RealtimeSession,
    connectionId: number,
    onDisconnect: (info?: JarvisDisconnectInfo) => void,
  ) {
    const sessionMode: 'active' | 'wake' | 'transcription' = this.currentSessionMode;

	    // Tear the session down before telling the UI, so a lost session cannot
	    // keep hearing the microphone, playing audio or running tools.
	    const notifyDisconnect = (info: JarvisDisconnectInfo, cancelResponse = false) => {
	      if (this.disconnectExpected || this.disconnectNotified || this.connectionId !== connectionId || this.session !== session) return;
	      this.disconnectNotified = true;
	      this.logCallback?.(
	        `OpenAI Realtime Disconnect: reason=${info.reason} unexpected=${info.unexpected} recoverable=${info.recoverable ?? false} mode=${sessionMode} message=${info.message || 'none'}; ${this.formatRuntimeSnapshot()}.`,
	        'SYSTEM',
	      );
	      if (cancelResponse && this.activeRealtimeResponseId) {
	        try {
	          session.interrupt();
	        } catch {
	          // The transport may already be unusable; closing it ends the response.
	        }
	      }
	      void this.disconnectEpoch(`realtime ${info.reason}`, this.beginConnectionEpoch());
	      onDisconnect(info);
	    };
	    const benignErrorLoggedAt = new Map<string, number>();

    session.on('history_updated', history => {
      if (this.connectionId !== connectionId || this.session !== session) return;
      this.handleHistoryUpdated(history);
    });

    session.on('audio_start', () => {
      if (this.connectionId !== connectionId || this.session !== session) return;
      this.assistantAudioActive = true;
      this.assistantAudioHoldUntil = Date.now() + ASSISTANT_AUDIO_HOLD_MS;
    });

    // "audio_stopped" means the server finished making the reply. Over WebRTC
    // the speaker can still be saying it, so speech is reported complete when
    // the playback buffer drains (see trackRemotePlayback).
    session.on('audio_stopped', () => {
      if (this.connectionId !== connectionId || this.session !== session) return;
      this.speechCompleteAwaitingPlayback = true;
      if (this.remotePlaybackActive) return;
      this.assistantAudioActive = false;
      this.assistantAudioHoldUntil = Date.now() + ASSISTANT_AUDIO_HOLD_MS;
      this.armRemotePlaybackTimer(REMOTE_PLAYBACK_START_GRACE_MS, 'grace');
    });

    session.on('audio_interrupted', () => {
      if (this.connectionId !== connectionId || this.session !== session) return;
      publishInterruption();
      this.resetRemotePlayback();
      this.assistantAudioActive = false;
      this.assistantAudioHoldUntil = 0;
      this.assistantSpeechCompleteCallback?.();
    });

	    session.on('error', error => {
	      if (this.connectionId !== connectionId || this.session !== session) return;
	      if (!this.isConnected && !this.connectedAt) return;
	      const { code, message, benign } = describeRealtimeSessionError(error);
	      if (benign) {
	        const now = Date.now();
	        if (now - (benignErrorLoggedAt.get(code) ?? 0) >= OPENAI_REALTIME_BENIGN_ERROR_LOG_MS) {
	          benignErrorLoggedAt.set(code, now);
	          this.logCallback?.(`OpenAI Realtime Warning: ${code}: ${message}; session kept.`, 'SYSTEM');
	        }
	        return;
	      }
	      const recoverable = !isOpenAIRealtimeSetupError(message);
	      this.logCallback?.(`OpenAI Realtime Error: ${code ? `${code}: ` : ''}${message}; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
	      notifyDisconnect({
	        unexpected: true,
	        reason: 'error',
        message,
        recoverable,
        retryDelayMs: recoverable ? (sessionMode === 'active' ? 1000 : 750) : undefined,
        sessionMode,
        assistantAudioActive: this.isAssistantAudioActive(),
      }, true);
	    });

	    session.transport.on('*', event => {
	      if (this.session !== session) return;
	      if (this.connectionId === connectionId) this.trackRemotePlayback(String(event?.type || ''));
	      this.logRealtimeTransportEvent(event, connectionId);
	    });

	    session.transport.on('connection_change', status => {
	      if (this.connectionId !== connectionId || this.session !== session) return;
	      this.logCallback?.(`OpenAI Realtime Transport: ${status}; ${this.formatRuntimeSnapshot()}.`, 'SYSTEM');
	      if (status === 'disconnected') {
	        if (!this.isConnected && !this.connectedAt) return;
	        notifyDisconnect({
	          unexpected: true,
	          reason: 'closed',
	          message: `OpenAI Realtime connection closed (${this.formatRuntimeSnapshot()}).`,
	          recoverable: true,
	          retryDelayMs: sessionMode === 'active' ? 1000 : 750,
	          sessionMode,
          assistantAudioActive: this.isAssistantAudioActive(),
        });
      }
    });
  }

  private handleHistoryUpdated(history: RealtimeItem[]) {
    for (const item of history) {
      if (item.type !== 'message') continue;
      if ('status' in item && item.status === 'in_progress') continue;

      if (item.role === 'user') {
        const text = extractUserTranscript(item);
        this.emitUserTranscript(item.itemId, text);
        continue;
      }

	      if (item.role === 'assistant') {
        if (this.suppressedAssistantItemIds.has(item.itemId)) {
          continue;
        }
        const status = 'status' in item ? item.status : undefined;
        if (status && status !== 'completed') {
          continue;
        }
	        const rawText = extractAssistantTranscript(item);
        const text = this.normalizeNewJarvisRealtimeDelivery(rawText);
        if (!text) {
          if (rawText) this.lastEmittedContentByItemId.set(item.itemId, rawText);
          continue;
        }
	        if (this.lastEmittedContentByItemId.get(item.itemId) === text) continue;
        this.lastEmittedContentByItemId.set(item.itemId, text);
	        if (this.shouldSuppressGenericAssistantOutput(text)) {
	          this.logCallback?.(
            `Assistant Guard: suppressed generic acknowledgement (${this.suppressGenericAssistantOutputReason || 'status already handled'}).`,
            'SYSTEM',
          );
          this.suppressGenericAssistantOutputUntil = 0;
          this.suppressGenericAssistantOutputReason = '';
	          continue;
	        }
        if (this.isElevenLabsMode && this.shouldSuppressDuplicateAssistantOutput(text)) {
          this.logCallback?.('OpenAI + ElevenLabs Guard: suppressed near-duplicate assistant response.', 'SYSTEM');
          continue;
        }
	        this.transcriptCallback?.('assistant', text);
	        if (this.isElevenLabsMode && !this.outputMuted && !this.wakeOnly && !this.transcriptionOnly) {
          void this.queueElevenLabsSpeech(text, { reason: 'assistant_final', isFinal: true });
        }
      }
    }
  }

  private emitUserTranscript(itemId: string, text: string) {
    const content = normalizeWhitespace(text || '');
    if (!content) return;
    const key = itemId || `transcript:${content}`;
    if (this.lastEmittedContentByItemId.get(key) === content) return;
    this.lastEmittedContentByItemId.set(key, content);
    this.transcriptCallback?.('user', content);
  }

	  private shouldSuppressGenericAssistantOutput(text: string) {
    if (Date.now() > this.suppressGenericAssistantOutputUntil) return false;
    const normalized = String(text || '')
      .toLowerCase()
      .replace(/[^\w\s']/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!normalized) return false;

    const genericAcknowledgements = [
      'yes',
      'yes sir',
      'okay',
      'ok',
      'got it',
      'sure',
      'on it',
      'understood',
      'right away',
      'no problem',
      'absolutely',
      'working on it',
      'righto',
      'no worries',
      'too easy',
    ];

	    if (genericAcknowledgements.includes(normalized)) return true;
	    return /^(yes|okay|ok|sure|got it|understood|right away|absolutely|no worries|too easy)( sir| mate)?[.! ]*$/.test(normalized);
	  }

  private normalizeNewJarvisRealtimeDelivery(text: string) {
    let output = normalizeWhitespace(text || '');
    if (!output || !this.isElevenLabsMode || !isNewJarvisOpenAIRealtimeProfile(this.currentVoiceProfileId)) {
      return output;
    }

    const original = output;
    output = output
      .replace(/^(?:yes,?\s+sir|yes\s+sir)[.!?,;:\s-]*/i, '')
      .replace(/^(?:sir|chief)[.!?,;:\s-]*/i, '')
      .replace(/\s*,\s*(?:sir|chief)\b(?=\.|!|\?|,|;|:|$)/gi, '')
      .replace(/\s+\b(?:sir|chief)\b(?=\.|!|\?|,|;|:|$)/gi, '')
      .replace(/\s+([.!?,;:])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (output && output !== original) {
      this.logCallback?.('OpenAI + ElevenLabs Guard: removed routine Sir acknowledgement from New Jarvis output.', 'SYSTEM');
    }
    return output;
  }

  private shouldSuppressDuplicateAssistantOutput(text: string) {
    const normalized = normalizeDedupeText(text);
    if (normalized.length < 24) return false;
    const now = Date.now();
    this.recentAssistantOutputs = this.recentAssistantOutputs.filter(entry => now - entry.at <= ASSISTANT_OUTPUT_DEDUPE_MS);

    const tokens = buildDedupeTokenSet(normalized);
    for (const entry of this.recentAssistantOutputs) {
      if (entry.text === normalized) {
        return true;
      }
      const score = tokenContainmentScore(tokens, entry.tokens);
      if (score >= ASSISTANT_OUTPUT_SIMILARITY_THRESHOLD) {
        return true;
      }
    }

    this.recentAssistantOutputs.push({ text: normalized, tokens, at: now });
    return false;
  }

	  private queueElevenLabsSpeech(text: string, meta: { reason?: string; isFinal?: boolean } = {}) {
	    if (!this.isElevenLabsMode || !this.elevenLabsConfig || !this.isConnected || this.outputMuted) return;
	    let buffer = text.trim();
	    if (!buffer) return;

    const segments: Array<{ text: string; reason: string }> = [];
    while (buffer) {
      const result = takeElevenLabsSegment(buffer, { latencyMode: this.elevenLabsLatencyMode })
        || takeElevenLabsSegment(buffer, { latencyMode: this.elevenLabsLatencyMode, final: true });
      if (!result?.segment) break;
      segments.push({ text: result.segment, reason: result.reason || meta.reason || 'assistant_text' });
	      buffer = result.rest;
	    }
    if (segments.length > 0) {
      this.elevenLabsTurnActive = true;
    }

	    segments.forEach((segment, index) => {
      const playbackSlot = this.reserveElevenLabsPlaybackSlot();
      void this.speakWithElevenLabs(segment.text, {
        reason: segment.reason,
        isFinal: !!meta.isFinal && index === segments.length - 1,
        playbackGate: playbackSlot.gate,
        releasePlaybackSlot: playbackSlot.release,
      });
    });
  }

  private logElevenLabsTiming(event: string, details: Record<string, string | number | boolean | undefined>) {
    const parts = Object.entries(details)
      .filter(([, value]) => value !== undefined && value !== '')
      .map(([key, value]) => `${key}=${value}`);
    this.logCallback?.(
      `OpenAI + ElevenLabs Timing: ${event}${parts.length ? ` ${parts.join(' ')}` : ''}.`,
      'SYSTEM',
    );
  }

	  private async speakWithElevenLabs(text: string, meta: ElevenLabsSpeechMeta = {}) {
	    if (!this.elevenLabsConfig || !this.outputAudioContext || !this.isConnected) {
      meta.releasePlaybackSlot?.();
      return;
    }
	    const outputContext = this.outputAudioContext;
	    const generation = this.elevenLabsPlaybackGeneration;
	    const segmentSeq = this.elevenLabsSegmentSeq;
	    this.elevenLabsSegmentSeq += 1;
    this.elevenLabsTurnActive = true;

    try {
      this.logElevenLabsTiming('tts_request_start', {
        seq: segmentSeq,
        chars: text.length,
        final: !!meta.isFinal,
        reason: meta.reason || 'unknown',
      });

      const url = new URL(`https://api.elevenlabs.io/v1/text-to-speech/${this.elevenLabsConfig.voiceId}/stream`);
      url.searchParams.set('output_format', ELEVENLABS_OUTPUT_FORMAT);
      const streamingLatency = normalizeElevenLabsStreamingLatency(ELEVENLABS_OPTIMIZE_STREAMING_LATENCY);
      if (streamingLatency) {
        url.searchParams.set('optimize_streaming_latency', streamingLatency);
      }

      const response = await fetch(url.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'xi-api-key': this.elevenLabsConfig.apiKey,
        },
        body: JSON.stringify({
          text,
          model_id: ELEVENLABS_TTS_MODEL,
          voice_settings: {
            stability: 0.35,
            similarity_boost: 0.7,
            style: 0,
            speed: ELEVENLABS_SPEED,
          },
        }),
        signal: this.elevenLabsAbortController?.signal,
      });

      if (this.elevenLabsAbortController?.signal.aborted || !this.isElevenLabsPlaybackCurrent(outputContext, generation)) return;

      if (!response.ok) {
        const errText = await response.text().catch(() => '');
        console.error('OpenAI + ElevenLabs API Error', errText);
        this.logCallback?.(`OpenAI + ElevenLabs TTS Error: ${response.status}`, 'SYSTEM');
        if (meta.isFinal) this.markElevenLabsSpeechComplete(outputContext, generation);
        return;
      }

      if (this.canStreamElevenLabsResponse(response)) {
        await this.playElevenLabsStreamingResponse(
          response,
          outputContext,
          generation,
          segmentSeq,
          text.length,
          !!meta.isFinal,
          meta.playbackGate,
        );
      } else {
        await this.playElevenLabsBlobResponse(
          response,
          outputContext,
          generation,
          segmentSeq,
          text.length,
          !!meta.isFinal,
          meta.playbackGate,
        );
      }
	    } catch (error: any) {
	      if (error?.name === 'AbortError') return;
      if (!this.isElevenLabsPlaybackCurrent(outputContext, generation)) return;
	      console.error('OpenAI + ElevenLabs TTS failed', error);
	      this.logCallback?.(`OpenAI + ElevenLabs TTS Network Error: ${summarizeRealtimeError(error)}`, 'SYSTEM');
	      if (meta.isFinal) this.markElevenLabsSpeechComplete(outputContext, generation);
	    } finally {
      meta.releasePlaybackSlot?.();
	    }
  }

  private canStreamElevenLabsResponse(response: Response) {
    return Boolean(
      response.body &&
      typeof MediaSource !== 'undefined' &&
      typeof MediaSource.isTypeSupported === 'function' &&
      MediaSource.isTypeSupported(ELEVENLABS_STREAM_MIME_TYPE)
    );
  }

  private async playElevenLabsBlobResponse(
    response: Response,
    outputContext: AudioContext,
    generation: number,
    segmentSeq: number,
    segmentChars: number,
    isFinal: boolean,
    playbackGate?: Promise<void>,
  ) {
    const blob = await response.blob();
    if (!this.isElevenLabsPlaybackCurrent(outputContext, generation) || this.outputMuted) return;

    const audio = new Audio();
    audio.preload = 'auto';
    audio.muted = this.outputMuted || this.wakeOnly || this.transcriptionOnly;
    const objectUrl = URL.createObjectURL(blob);
    audio.src = objectUrl;
    this.elevenLabsAudioElements.add(audio);
    this.elevenLabsObjectUrls.set(audio, objectUrl);
    this.attachElevenLabsAudioElement(audio, outputContext);

    const previousPlayback = playbackGate || this.elevenLabsPlaybackTail.catch(() => undefined);
    const playbackPromise = previousPlayback.then(async () => {
      if (!this.isElevenLabsPlaybackCurrent(outputContext, generation) || this.outputMuted) return;
      if (outputContext.state === 'suspended') await outputContext.resume().catch(() => undefined);
      this.assistantAudioActive = true;
      this.assistantAudioHoldUntil = Date.now() + ASSISTANT_AUDIO_HOLD_MS;
      const ended = this.waitForElevenLabsAudioEnd(audio);
      this.logElevenLabsTiming('playback_start', { seq: segmentSeq, chars: segmentChars, final: isFinal, mode: 'blob' });
      await audio.play();
      await ended;
    });
    if (!playbackGate) {
      this.elevenLabsPlaybackTail = playbackPromise.catch(() => undefined);
    }

    try {
      await playbackPromise;
    } finally {
      this.cleanupElevenLabsAudioElement(audio);
      if (isFinal) this.markElevenLabsSpeechComplete(outputContext, generation);
    }
  }

  private async playElevenLabsStreamingResponse(
    response: Response,
    outputContext: AudioContext,
    generation: number,
    segmentSeq: number,
    segmentChars: number,
    isFinal: boolean,
    playbackGate?: Promise<void>,
  ) {
    const body = response.body;
    if (!body) return;

    const mediaSource = new MediaSource();
    const audio = new Audio();
    audio.preload = 'auto';
    audio.muted = this.outputMuted || this.wakeOnly || this.transcriptionOnly;
    const objectUrl = URL.createObjectURL(mediaSource);
    audio.src = objectUrl;

    this.elevenLabsAudioElements.add(audio);
    this.elevenLabsObjectUrls.set(audio, objectUrl);
    this.attachElevenLabsAudioElement(audio, outputContext);

    let markFirstChunkReady: () => void = () => undefined;
    let markFirstChunkFailed: (err: any) => void = () => undefined;
    let firstChunkSeen = false;
    const firstChunkReady = new Promise<void>((resolve, reject) => {
      markFirstChunkReady = () => {
        if (firstChunkSeen) return;
        firstChunkSeen = true;
        resolve();
      };
      markFirstChunkFailed = (err: any) => {
        if (firstChunkSeen) return;
        firstChunkSeen = true;
        reject(err);
      };
    });

    const appendPromise = this.appendElevenLabsStream(
      body,
      mediaSource,
      generation,
      outputContext,
      markFirstChunkReady,
      markFirstChunkFailed,
      segmentSeq,
      isFinal,
    );
    const previousPlayback = playbackGate || this.elevenLabsPlaybackTail.catch(() => undefined);
    const playbackPromise = previousPlayback.then(async () => {
      await firstChunkReady;
      if (!this.isElevenLabsPlaybackCurrent(outputContext, generation) || this.outputMuted) return;
      if (outputContext.state === 'suspended') await outputContext.resume().catch(() => undefined);
      this.assistantAudioActive = true;
      this.assistantAudioHoldUntil = Date.now() + ASSISTANT_AUDIO_HOLD_MS;
      const ended = this.waitForElevenLabsAudioEnd(audio);
      this.logElevenLabsTiming('playback_start', { seq: segmentSeq, chars: segmentChars, final: isFinal, mode: 'stream' });
      await audio.play();
      await ended;
    });

    if (!playbackGate) {
      this.elevenLabsPlaybackTail = playbackPromise.catch(() => undefined);
    }

    try {
      await Promise.all([appendPromise, playbackPromise]);
    } finally {
      this.cleanupElevenLabsAudioElement(audio);
      if (isFinal) this.markElevenLabsSpeechComplete(outputContext, generation);
    }
  }

  private attachElevenLabsAudioElement(audio: HTMLAudioElement, outputContext: AudioContext) {
    try {
      const elementSource = outputContext.createMediaElementSource(audio);
      this.elevenLabsElementSources.set(audio, elementSource);
      elementSource.connect(this.outputGainNode || this.outputAnalyser || outputContext.destination);
    } catch (error) {
      console.warn('OpenAI + ElevenLabs audio could not attach to output meter', error);
    }
  }

  private async appendElevenLabsStream(
    body: ReadableStream<Uint8Array>,
    mediaSource: MediaSource,
    generation: number,
    outputContext: AudioContext,
    markFirstChunkReady: () => void,
    markFirstChunkFailed: (err: any) => void,
    segmentSeq: number,
    isFinal: boolean,
  ) {
    const sourceBuffer = await this.createElevenLabsSourceBuffer(mediaSource);
    const reader = body.getReader();
    let firstChunkLogged = false;

    try {
      while (this.isElevenLabsPlaybackCurrent(outputContext, generation)) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        if (!firstChunkLogged) {
          firstChunkLogged = true;
          this.logElevenLabsTiming('first_tts_chunk', { seq: segmentSeq, bytes: value.byteLength, final: isFinal });
        }
        await this.appendElevenLabsChunk(sourceBuffer, value);
        markFirstChunkReady();
      }
      markFirstChunkReady();
      await this.waitForSourceBufferIdle(sourceBuffer);
      if (mediaSource.readyState === 'open') mediaSource.endOfStream();
    } catch (error) {
      markFirstChunkFailed(error);
      if (mediaSource.readyState === 'open') {
        try { mediaSource.endOfStream('network'); } catch (_) {}
      }
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  private createElevenLabsSourceBuffer(mediaSource: MediaSource) {
    return new Promise<SourceBuffer>((resolve, reject) => {
      let settled = false;
      const settle = (fn: () => void) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        mediaSource.removeEventListener('sourceopen', handleOpen);
        mediaSource.removeEventListener('error', handleError);
        fn();
      };
      const handleOpen = () => settle(() => {
        try {
          const sourceBuffer = mediaSource.addSourceBuffer(ELEVENLABS_STREAM_MIME_TYPE);
          try { sourceBuffer.mode = 'sequence'; } catch (_) {}
          resolve(sourceBuffer);
        } catch (error) {
          reject(error);
        }
      });
      const handleError = () => settle(() => reject(new Error('OpenAI + ElevenLabs MediaSource failed to open.')));
      const timeout = window.setTimeout(
        () => settle(() => reject(new Error('Timed out opening OpenAI + ElevenLabs MediaSource.'))),
        ELEVENLABS_STREAM_OPEN_TIMEOUT_MS,
      );
      mediaSource.addEventListener('sourceopen', handleOpen, { once: true });
      mediaSource.addEventListener('error', handleError, { once: true });
      if (mediaSource.readyState === 'open') {
        window.queueMicrotask(handleOpen);
      }
    });
  }

  private appendElevenLabsChunk(sourceBuffer: SourceBuffer, chunk: Uint8Array) {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        sourceBuffer.removeEventListener('updateend', handleUpdateEnd);
        sourceBuffer.removeEventListener('error', handleError);
      };
      const handleUpdateEnd = () => {
        cleanup();
        resolve();
      };
      const handleError = () => {
        cleanup();
        reject(new Error('OpenAI + ElevenLabs SourceBuffer append failed.'));
      };
      sourceBuffer.addEventListener('updateend', handleUpdateEnd, { once: true });
      sourceBuffer.addEventListener('error', handleError, { once: true });
      try {
        sourceBuffer.appendBuffer(chunk);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  private waitForSourceBufferIdle(sourceBuffer: SourceBuffer) {
    if (!sourceBuffer.updating) return Promise.resolve();
    return new Promise<void>(resolve => {
      sourceBuffer.addEventListener('updateend', () => resolve(), { once: true });
    });
  }

  private waitForElevenLabsAudioEnd(audio: HTMLAudioElement) {
    return new Promise<void>((resolve, reject) => {
      if (audio.ended) {
        resolve();
        return;
      }
      const cleanup = () => {
        audio.removeEventListener('ended', handleEnded);
        audio.removeEventListener('error', handleError);
      };
      const handleEnded = () => {
        cleanup();
        resolve();
      };
      const handleError = () => {
        cleanup();
        reject(new Error('OpenAI + ElevenLabs streamed audio playback failed.'));
      };
      audio.addEventListener('ended', handleEnded, { once: true });
      audio.addEventListener('error', handleError, { once: true });
    });
  }

  private isElevenLabsPlaybackCurrent(outputContext: AudioContext, generation: number) {
    return (
      this.isConnected &&
      this.isElevenLabsMode &&
      this.outputAudioContext === outputContext &&
      this.elevenLabsPlaybackGeneration === generation &&
      !this.elevenLabsAbortController?.signal.aborted
    );
  }

  private cleanupElevenLabsAudioElement(audio: HTMLAudioElement) {
    try { audio.pause(); } catch (_) {}
    const elementSource = this.elevenLabsElementSources.get(audio);
    if (elementSource) {
      try { elementSource.disconnect(); } catch (_) {}
      this.elevenLabsElementSources.delete(audio);
    }
    const objectUrl = this.elevenLabsObjectUrls.get(audio);
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      this.elevenLabsObjectUrls.delete(audio);
    }
    this.elevenLabsAudioElements.delete(audio);
    audio.removeAttribute('src');
    try { audio.load(); } catch (_) {}
  }

	  private markElevenLabsSpeechComplete(outputContext: AudioContext, generation: number) {
	    if (this.outputAudioContext !== outputContext || this.elevenLabsPlaybackGeneration !== generation) return;
	    if (this.elevenLabsAudioElements.size > 0) return;
    this.elevenLabsTurnActive = false;
	    this.assistantAudioActive = false;
	    this.assistantAudioHoldUntil = Date.now() + ASSISTANT_AUDIO_HOLD_MS;
	    this.assistantSpeechCompleteCallback?.();
	  }

  private cancelElevenLabsPlayback(reason: string) {
    if (!this.isElevenLabsMode) return false;
    const hadLocalAudio = this.elevenLabsTurnActive
      || this.elevenLabsAudioElements.size > 0
      || this.assistantAudioActive
      || Date.now() < this.assistantAudioHoldUntil;

    this.elevenLabsAbortController?.abort();
    this.elevenLabsAbortController = this.elevenLabsConfig ? new AbortController() : null;
    this.elevenLabsPlaybackGeneration += 1;
    this.elevenLabsPlaybackTail = Promise.resolve();
    this.elevenLabsTurnActive = false;
    Array.from(this.elevenLabsAudioElements).forEach(audio => this.cleanupElevenLabsAudioElement(audio));
    this.assistantAudioActive = false;
    this.assistantAudioHoldUntil = 0;
    this.audioLevelCallback?.(0);
    if (hadLocalAudio) {
      this.assistantSpeechCompleteCallback?.();
      this.logElevenLabsTiming('playback_cancelled', { reason });
    }
    return hadLocalAudio;
  }

  private async setupInputMeter(stream: MediaStream, connectionId: number) {
    const context = new AudioContext();
    this.inputAudioContext = context;
    await context.resume().catch(() => undefined);
    if (this.connectionId !== connectionId) return;

    const inputSource = this.inputAudioContext.createMediaStreamSource(stream);
    this.inputAnalyser = this.inputAudioContext.createAnalyser();
    this.inputAnalyser.fftSize = 1024;
    this.inputMeterData = new Float32Array(this.inputAnalyser.fftSize);
    inputSource.connect(this.inputAnalyser);

    const tick = () => {
      if (!this.inputAnalyser || !this.inputMeterData) return;
      this.inputAnalyser.getFloatTimeDomainData(this.inputMeterData);
      let sumSquares = 0;
      for (let index = 0; index < this.inputMeterData.length; index += 1) {
        const sample = this.inputMeterData[index];
        sumSquares += sample * sample;
      }

      const rms = Math.sqrt(sumSquares / this.inputMeterData.length);
      // The eye reacts to your voice in a conversation, not while it only
      // listens for the wake word or transcribes.
      if (!this.wakeOnly && !this.transcriptionOnly && !this.inputMuted) publishMicLevel(rms * VOICE_LEVEL_GAIN);
      const now = Date.now();
      if (!this.inputMuted && (this.inputGated || this.localSpeech.speaking)) this.localSpeech.update(rms, now);
      if (!this.inputMuted && rms >= INPUT_SPEECH_ACTIVITY_RMS && now - this.lastInputSpeechAt >= INPUT_SPEECH_ACTIVITY_INTERVAL_MS) {
        this.lastInputSpeechAt = now;
        this.userSpeechActivityCallback?.();
      }

      this.inputMeterFrame = window.requestAnimationFrame(tick);
    };

    this.inputMeterFrame = window.requestAnimationFrame(tick);
  }

  private async setupOutputMeter(audioElement: HTMLAudioElement, connectionId: number) {
    const context = new AudioContext();
    this.outputAudioContext = context;
    await context.resume().catch(() => undefined);
    if (this.connectionId !== connectionId) return;

    const source = this.outputAudioContext.createMediaElementSource(audioElement);
    this.outputGainNode = this.outputAudioContext.createGain();
    this.outputAnalyser = this.outputAudioContext.createAnalyser();
    this.readOutputLevel = createVoiceLevelMeter(this.outputAnalyser, this.outputAudioContext.sampleRate);
    // Realtime speech reaches the element as a WebRTC stream, which the chain
    // above cannot hear in Chromium; ElevenLabs speech does go through it.
    this.remoteVoiceTap = createStreamVoiceTap(this.outputAudioContext);

    source.connect(this.outputGainNode);
    this.outputGainNode.connect(this.outputAnalyser);
    this.outputAnalyser.connect(this.outputAudioContext.destination);

    const tick = () => {
      if (!this.readOutputLevel) return;
      this.audioLevelCallback?.(Math.max(this.readOutputLevel(), this.remoteVoiceTap?.read(audioElement) ?? 0));
      this.outputMeterFrame = window.requestAnimationFrame(tick);
    };

    this.outputMeterFrame = window.requestAnimationFrame(tick);
  }

  // The SDK stops its sender tracks when a transport closes, so each attempt
  // gets its own clones. A model-fallback retry, the input meter and a
  // caller-supplied stream keep the original track live. Not every engine's
  // clone() copies enabled, so apply the current mute state explicitly.
  private createTransportStream(stream: MediaStream) {
    this.releaseTransportStream();
    this.transportStream = new MediaStream(stream.getAudioTracks().map(track => {
      const clone = track.clone();
      clone.enabled = !this.inputMuted && !this.inputGated;
      return clone;
    }));
    return this.transportStream;
  }

  private releaseTransportStream() {
    this.transportStream?.getTracks().forEach(track => track.stop());
    this.transportStream = null;
  }

	  private async releaseResources(reason = 'cleanup') {
    this.localSpeech.reset();
	    const startedAt = Date.now();
	    const inputContextState = this.inputAudioContext?.state || 'none';
	    const outputContextState = this.outputAudioContext?.state || 'none';
	    const trackSummary = this.stream
	      ? this.stream.getTracks().map(track => `${track.kind}:${track.readyState}:${track.enabled ? 'enabled' : 'disabled'}`).join(',')
	      : 'none';
		    const hadResources = Boolean(
		      this.stream ||
		      this.audioElement ||
      this.elevenLabsAudioElements.size > 0 ||
		      this.inputAudioContext ||
		      this.outputAudioContext ||
		      this.inputMeterFrame !== null ||
		      this.outputMeterFrame !== null
		    );

	    this.releasePeerConnectionDiagnostics();

	    if (this.inputMeterFrame !== null) {
	      window.cancelAnimationFrame(this.inputMeterFrame);
	      this.inputMeterFrame = null;
    }
    if (this.outputMeterFrame !== null) {
      window.cancelAnimationFrame(this.outputMeterFrame);
      this.outputMeterFrame = null;
    }

	    this.audioLevelCallback?.(0);
	    this.elevenLabsAbortController?.abort();
	    this.elevenLabsAbortController = null;
	    this.elevenLabsPlaybackGeneration += 1;
	    this.elevenLabsPlaybackTail = Promise.resolve();
    this.elevenLabsTurnActive = false;
	    Array.from(this.elevenLabsAudioElements).forEach(audio => this.cleanupElevenLabsAudioElement(audio));
    this.elevenLabsConfig = null;
    this.isElevenLabsMode = false;
    this.elevenLabsSegmentSeq = 0;
    this.assistantAudioActive = false;
    this.assistantAudioHoldUntil = 0;
    this.resetRemotePlayback();

    // Clones are always ours, even when the caller supplied the original stream.
    this.releaseTransportStream();
	    if (this.stream && this.ownsMediaStream) {
      this.stream.getTracks().forEach(track => track.stop());
      this.stream = null;
    } else if (this.stream) {
      this.stream = null;
    }

    if (this.audioElement) {
      this.audioElement.pause();
      this.audioElement.srcObject = null;
      this.audioElement.src = '';
      this.audioElement.load();
      this.audioElement = null;
    }

    // Detach resources synchronously so delayed close() callbacks cannot clear
    // contexts belonging to a newer connection attempt.
    const inputContext = this.inputAudioContext;
    const outputContext = this.outputAudioContext;
    this.inputAudioContext = null;
    this.outputAudioContext = null;
    this.inputAnalyser = null;
    this.inputMeterData = null;
    this.outputAnalyser = null;
    this.outputGainNode = null;
    this.readOutputLevel = null;
    this.remoteVoiceTap?.release();
    this.remoteVoiceTap = null;
    await Promise.all([inputContext, outputContext].map(async context => {
      if (context && context.state !== 'closed') await context.close().catch(() => undefined);
    }));
	    if (hadResources) {
	      this.logCallback?.(
	        `OpenAI Realtime Diagnostics: resources released reason=${reason} duration=${Date.now() - startedAt}ms tracks=${trackSummary} inputCtx=${inputContextState} outputCtx=${outputContextState}.`,
	        'SYSTEM',
	      );
	    }
	  }
	}
