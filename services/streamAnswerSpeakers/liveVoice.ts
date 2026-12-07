import type { VoiceProfileId } from '../../constants.ts';
import type { LiveVoiceService, VoiceProviderMode } from '../liveVoiceTypes.ts';
import type { StreamAnswerVoiceAdapter } from '../streamAnswerSpeaker.ts';

export const STREAM_ANSWER_TOOL_REFUSAL = { error: 'Tools are disabled for stream answers.' };
const STREAM_ANSWER_PROFILE: VoiceProfileId = 'stream-answer';

export interface SilentInput {
  stream: MediaStream;
  close(): void;
}

export function createSilentInput(): SilentInput {
  const context = new AudioContext();
  const destination = context.createMediaStreamDestination();
  return {
    stream: destination.stream,
    close: () => {
      destination.stream.getTracks().forEach(track => track.stop());
      void context.close().catch(() => undefined);
    },
  };
}

export interface LiveVoiceAnswerConfig {
  createService: () => LiveVoiceService;
  credential: string | (() => Promise<string>);
  voiceName: string;
  voiceProviderMode: VoiceProviderMode;
  geminiLiveModel?: string;
  createInput?: () => SilentInput;
  maxSpeechMs?: number;
}

interface AnswerSession {
  service: LiveVoiceService;
  input: SilentInput;
  sinkId: string | null;
  ready: Promise<void>;
  ended: boolean;
}

export function createLiveVoiceAnswerAdapter(config: LiveVoiceAnswerConfig): StreamAnswerVoiceAdapter {
  let session: AnswerSession | null = null;
  let settle: ((error?: Error) => void) | null = null;

  const end = async (target: AnswerSession | null = session) => {
    if (!target || target.ended) return;
    target.ended = true;
    if (session === target) session = null;
    target.service.setOutputMuted(true);
    target.input.close();
    await target.service.disconnect('stream answer stopped').catch(() => undefined);
  };

  const open = (sinkId: string | null) => {
    if (session?.sinkId === sinkId) return session;
    if (session) void end(session);
    const service = config.createService();
    const input = (config.createInput || createSilentInput)();
    const opened: AnswerSession = { service, input, sinkId, ready: Promise.resolve(), ended: false };
    const current = () => session === opened;
    service.setInputMuted(true);
    session = opened;
    opened.ready = (async () => {
      const credential = typeof config.credential === 'function' ? await config.credential() : config.credential;
      if (!current()) return;
      await service.connect(
        credential,
        config.voiceName,
        null,
        () => undefined,
        async () => STREAM_ANSWER_TOOL_REFUSAL,
        () => {
          if (!current()) return;
          void end(opened);
          settle?.(new Error('The answer voice disconnected.'));
        },
        undefined,
        undefined,
        () => { if (current()) settle?.(); },
        {
          mediaStream: input.stream,
          voiceProfileId: STREAM_ANSWER_PROFILE,
          voiceProviderMode: config.voiceProviderMode,
          geminiLiveModel: config.geminiLiveModel,
          ...(sinkId === null ? {} : { audioSinkId: sinkId }),
        },
      );
    })().catch(async error => {
      await end(opened);
      throw error;
    });
    return opened;
  };

  return {
    canTargetSink: true,
    async play(text, { signal, sinkId }) {
      if (signal.aborted) return;
      await new Promise<void>((resolve, reject) => {
        let opened: AnswerSession | null = null;
        let finished = false;
        const done = (error?: Error) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          if (settle === done) settle = null;
          signal.removeEventListener('abort', abort);
          if (!error) return resolve();
          void end(opened);
          reject(error);
        };
        const abort = () => {
          void end(opened);
          done();
        };
        const timer = setTimeout(() => done(new Error('The answer did not finish in time.')), config.maxSpeechMs ?? 45_000);
        settle = done;
        signal.addEventListener('abort', abort, { once: true });
        try {
          opened = open(sinkId);
          if (finished || signal.aborted) { void end(opened); done(); return; }
          const target = opened;
          void target.ready.then(() => {
            if (finished || target.ended) return;
            target.service.setOutputMuted(false);
            if (!target.service.speakText(text)) done(new Error('The answer voice did not accept the text.'));
          }).catch(done);
        } catch (error) {
          done(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    close: () => { settle?.(); return end(); }
  };
}
