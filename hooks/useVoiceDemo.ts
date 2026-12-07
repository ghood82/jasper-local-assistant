import { useEffect, useState } from 'react';
import { publishInterruption, publishMicLevel } from '../utils/eyeSignals';
import {
  DEMO_CONVERSATION_SECONDS,
  DEMO_INTERRUPT_AT,
  voiceDemoFrame,
  type VoiceDemoMode,
} from '../utils/syntheticSpeech';

/**
 * Plays a speech-shaped loudness pattern so the eye's voice reactions can be
 * watched and tuned without a live call. Returns Jasper's voice level; in
 * `conversation` mode it also plays your side through the eye's signals.
 */
export function useVoiceDemo(mode: VoiceDemoMode | null): number {
  const [level, setLevel] = useState(0);

  useEffect(() => {
    if (!mode) {
      setLevel(0);
      return undefined;
    }
    const startedAt = performance.now();
    let frame = 0;
    let previous = 0;
    const tick = () => {
      const t = (performance.now() - startedAt) / 1000;
      const { voice, mic } = voiceDemoFrame(mode, t);
      if (mode === 'conversation') {
        publishMicLevel(mic);
        const before = previous % DEMO_CONVERSATION_SECONDS;
        const after = t % DEMO_CONVERSATION_SECONDS;
        if (before < DEMO_INTERRUPT_AT && after >= DEMO_INTERRUPT_AT) publishInterruption();
      }
      previous = t;
      setLevel(voice);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(frame);
      publishMicLevel(0);
    };
  }, [mode]);

  return level;
}
