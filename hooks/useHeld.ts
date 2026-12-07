import { useEffect, useState } from 'react';

/**
 * True while `on` is true and for `holdMs` after it turns false.
 *
 * Used for "Jasper is speaking": the voice level drops between words, and
 * without a hold the state would flicker back to "listening" mid-sentence.
 */
export function useHeld(on: boolean, holdMs: number): boolean {
  const [held, setHeld] = useState(on);
  useEffect(() => {
    if (on) {
      setHeld(true);
      return undefined;
    }
    const timer = window.setTimeout(() => setHeld(false), holdMs);
    return () => window.clearTimeout(timer);
  }, [on, holdMs]);
  return on || held;
}
