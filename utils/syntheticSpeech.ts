/**
 * A stand-in for a voice: loudness patterns shaped like speech, for the
 * `?voice-demo` preview and for tests. No audio is involved.
 */

const hash = (n: number) => {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * Loudness (0..1, on the voice meter's scale) `t` seconds into a sentence:
 * about five syllables a second, every fifth one stressed.
 */
export function syntheticSyllables(t: number): number {
  if (t < 0) return 0;
  const rate = 4.8;
  const index = Math.floor(t * rate);
  const phase = t * rate - index;
  const loudness = index % 5 === 2 ? 1 : 0.45 + hash(index) * 0.3;
  return 0.06 + 0.5 * loudness * Math.pow(Math.sin(Math.PI * phase), 1.6);
}

export type VoiceDemoMode = 'speaking' | 'conversation';

export function parseVoiceDemoMode(value: string | null): VoiceDemoMode | null {
  return value === 'speaking' || value === 'conversation' ? value : null;
}

export interface VoiceDemoFrame {
  /** Jasper's voice loudness. */
  voice: number;
  /** Your (microphone) loudness. */
  mic: number;
}

/** Length of the conversation demo before it repeats, in seconds. */
export const DEMO_CONVERSATION_SECONDS = 14;
/** When, in the conversation demo, you cut Jasper off. */
export const DEMO_INTERRUPT_AT = 12;

const between = (t: number, from: number, to: number) => t >= from && t < to;

/**
 * The demo at `t` seconds.
 *
 * - speaking: Jasper says two sentences, pauses, and repeats.
 * - conversation: you talk, Jasper answers in two sentences, starts a third
 *   and you cut in.
 */
export function voiceDemoFrame(mode: VoiceDemoMode, t: number): VoiceDemoFrame {
  if (mode === 'speaking') {
    const loop = t % 5.2;
    if (between(loop, 0, 2)) return { voice: syntheticSyllables(loop), mic: 0 };
    if (between(loop, 2.7, 3.8)) return { voice: syntheticSyllables(loop - 2.7), mic: 0 };
    return { voice: 0, mic: 0 };
  }

  const loop = t % DEMO_CONVERSATION_SECONDS;
  let voice = 0;
  if (between(loop, 5.6, 7.6)) voice = syntheticSyllables(loop - 5.6);
  else if (between(loop, 8.3, 9.4)) voice = syntheticSyllables(loop - 8.3);
  else if (between(loop, 10.4, DEMO_INTERRUPT_AT + 0.05)) voice = syntheticSyllables(loop - 10.4);
  let mic = 0;
  if (between(loop, 1.5, 4.5)) mic = syntheticSyllables(loop - 1.5);
  else if (between(loop, DEMO_INTERRUPT_AT - 0.1, 13.4)) mic = syntheticSyllables(loop - DEMO_INTERRUPT_AT + 0.1);
  return { voice, mic };
}
