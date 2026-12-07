import type { StreamAnswerVoiceAdapter } from '../streamAnswerSpeaker.ts';

export interface LocalSpeechEngine {
  speak(utterance: SpeechSynthesisUtterance): void;
  cancel(): void;
}

export function createLocalTtsAnswerAdapter(config: {
  engine?: LocalSpeechEngine;
  createUtterance?: (text: string) => SpeechSynthesisUtterance;
  maxSpeechMs?: number;
} = {}): StreamAnswerVoiceAdapter {
  const engine = () => config.engine || window.speechSynthesis;
  const createUtterance = config.createUtterance || (text => new SpeechSynthesisUtterance(text));
  let active: SpeechSynthesisUtterance | null = null;
  const stop = (utterance = active) => {
    if (!utterance || active !== utterance) return;
    active = null;
    engine().cancel();
  };

  return {
    canTargetSink: false,
    async play(text, { signal, sinkId }) {
      if (sinkId !== null) throw new Error('Local speech plays only on the default output.');
      await new Promise<void>((resolve, reject) => {
        const utterance = createUtterance(text);
        const done = (error?: Error) => {
          clearTimeout(timer);
          if (active === utterance) active = null;
          signal.removeEventListener('abort', abort);
          if (error) reject(error);
          else resolve();
        };
        const abort = () => {
          stop(utterance);
          done();
        };
        const timer = setTimeout(() => {
          stop(utterance);
          done(new Error('Local speech did not finish in time.'));
        }, config.maxSpeechMs ?? 45_000);
        utterance.onend = () => done();
        utterance.onerror = event => done(new Error(`Local speech failed (${event.error || 'unknown error'}).`));
        signal.addEventListener('abort', abort, { once: true });
        active = utterance;
        engine().speak(utterance);
      });
    },
    async close() {
      stop();
    },
  };
}
