/**
 * Live signals for Jasper's eye that change too fast, or too briefly, to be
 * worth a React render: how loud the microphone is, and the moment you cut
 * Jasper off. The voice services publish them; each eye renderer reads them
 * once per frame.
 *
 * Only a loudness number, a counter and when each last changed are kept. No
 * audio is stored here.
 */

/** A microphone reading older than this is treated as silence. */
const MIC_STALE_MS = 400;
/**
 * An interruption is only worth reacting to in the moment. An eye that was
 * hidden or off screen when it happened should not act it out on its return.
 */
const INTERRUPTION_FRESH_MS = 500;

let micLevel = 0;
let micAt = -Infinity;
let interruptions = 0;
let interruptedAt = -Infinity;

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/** Microphone loudness, 0..1, on the same scale as the voice meter. */
export function publishMicLevel(level: number) {
  micLevel = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  micAt = now();
}

/** You started talking while Jasper was still speaking. */
export function publishInterruption() {
  interruptions += 1;
  interruptedAt = now();
}

export interface EyeSignalReader {
  /** Current microphone loudness, or 0 when nothing has published recently. */
  mic(): number;
  /** True once for an interruption that happened since this reader last asked, if it is still fresh. */
  takeInterruption(): boolean;
}

export function createEyeSignalReader(): EyeSignalReader {
  let seen = interruptions;
  return {
    mic: () => (now() - micAt > MIC_STALE_MS ? 0 : micLevel),
    takeInterruption: () => {
      if (seen === interruptions) return false;
      seen = interruptions;
      return now() - interruptedAt <= INTERRUPTION_FRESH_MS;
    },
  };
}
