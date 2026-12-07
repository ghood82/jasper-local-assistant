import { Dispatch, SetStateAction, useCallback, useRef } from 'react';

type LogFunction = (msg: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;

interface WakeSessionStateOptions {
  addLog: LogFunction;
  noTranscriptMs: number;
  setIsWakeListening: Dispatch<SetStateAction<boolean>>;
}

export function useWakeSessionState({ addLog, noTranscriptMs, setIsWakeListening }: WakeSessionStateOptions) {
  const isListeningRef = useRef(false);
  const activeRef = useRef(false);
  const startingRef = useRef(false);
  const tokenRef = useRef(0);
  const timingRef = useRef<{ startedAt: number; firstTranscriptAt: number | null }>({
    startedAt: 0,
    firstTranscriptAt: null,
  });
  const noTranscriptTimerRef = useRef<number | null>(null);

  const clearNoTranscriptTimer = useCallback(() => {
    if (!noTranscriptTimerRef.current) return;
    window.clearTimeout(noTranscriptTimerRef.current);
    noTranscriptTimerRef.current = null;
  }, []);

  const isCurrent = useCallback((token: number) => tokenRef.current === token, []);

  const isRunning = useCallback(() => activeRef.current || startingRef.current, []);

  const elapsedMs = useCallback(() => Math.round(performance.now() - timingRef.current.startedAt), []);

  const beginStarting = useCallback(() => {
    const token = tokenRef.current + 1;
    tokenRef.current = token;
    timingRef.current = { startedAt: performance.now(), firstTranscriptAt: null };
    startingRef.current = true;
    activeRef.current = false;
    isListeningRef.current = true;
    setIsWakeListening(true);
    return token;
  }, [setIsWakeListening]);

  const scheduleNoTranscriptWarning = useCallback((token: number) => {
    clearNoTranscriptTimer();
    noTranscriptTimerRef.current = window.setTimeout(() => {
      noTranscriptTimerRef.current = null;
      if (
        tokenRef.current === token &&
        isListeningRef.current &&
        (activeRef.current || startingRef.current) &&
        !timingRef.current.firstTranscriptAt
      ) {
        addLog('Wake Status: armed but no speech transcript received yet; if you spoke, check mic input or system load.', 'SYSTEM');
      }
    }, noTranscriptMs);
  }, [addLog, clearNoTranscriptTimer, noTranscriptMs]);

  const markArmed = useCallback((token: number) => {
    if (!isCurrent(token) || !isListeningRef.current) return false;
    // Keep the no-transcript timer running: its warning is specifically about
    // an armed session that hears nothing. markFirstTranscript and deactivate
    // clear it.
    startingRef.current = false;
    activeRef.current = true;
    return true;
  }, [isCurrent]);

  const markFirstTranscript = useCallback((token: number) => {
    if (!isCurrent(token)) return false;
    if (!timingRef.current.firstTranscriptAt) {
      timingRef.current.firstTranscriptAt = performance.now();
      clearNoTranscriptTimer();
    }
    return true;
  }, [clearNoTranscriptTimer, isCurrent]);

  const deactivate = useCallback((invalidateToken = false) => {
    if (invalidateToken) tokenRef.current += 1;
    clearNoTranscriptTimer();
    activeRef.current = false;
    startingRef.current = false;
    isListeningRef.current = false;
    setIsWakeListening(false);
  }, [clearNoTranscriptTimer, setIsWakeListening]);

  return {
    activeRef,
    clearNoTranscriptTimer,
    deactivate,
    elapsedMs,
    isCurrent,
    isListeningRef,
    isRunning,
    markArmed,
    markFirstTranscript,
    beginStarting,
    scheduleNoTranscriptWarning,
    startingRef,
    tokenRef,
  };
}
