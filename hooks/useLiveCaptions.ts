import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface LiveCaption { id: number; role: 'user' | 'assistant'; text: string; at: number }
export const CAPTION_MAX_AGE_MS = 20_000;

/** Ephemeral captions belong only to the active visible voice session. */
export function useLiveCaptions(active: boolean) {
  const [captions, setCaptions] = useState<LiveCaption[]>([]);
  const accepting = useRef(false);
  const sequence = useRef(0);
  const clear = useCallback(() => { setCaptions([]); }, []);
  const stop = useCallback(() => { accepting.current = false; setCaptions([]); }, []);
  useLayoutEffect(() => { accepting.current = active; if (!active) setCaptions([]); return () => { accepting.current = false; }; }, [active]);
  const append = useCallback((role: LiveCaption['role'], value: string) => {
    const text = value.trim();
    if (!accepting.current || !text) return;
    // Allocate outside the updater: React may repeat an updater in StrictMode.
    const caption = { id: ++sequence.current, role, text, at: Date.now() };
    setCaptions(previous => [...previous.filter(line => line.at > caption.at - CAPTION_MAX_AGE_MS), caption].slice(-8));
  }, []);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setCaptions(previous => {
      const next = previous.filter(line => line.at > Date.now() - CAPTION_MAX_AGE_MS);
      return next.length === previous.length ? previous : next;
    }), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return { captions: active ? captions : [], append, clear, stop };
}
