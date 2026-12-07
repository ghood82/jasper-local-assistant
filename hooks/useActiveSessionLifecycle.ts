import { useCallback } from 'react';

type LogFunction = (msg: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;

interface RecoverableCloseInfo {
  recoverable?: boolean;
  retryDelayMs?: number;
  message?: string;
}

interface ActiveSessionLifecycleOptions {
  addLog: LogFunction;
  readyWaitMs: number;
}

const delay = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

export function useActiveSessionLifecycle({ addLog, readyWaitMs }: ActiveSessionLifecycleOptions) {
  const createReadyGate = useCallback(() => {
    const startedAt = performance.now();
    let ready = false;
    let resolveReady: () => void = () => undefined;
    const readyPromise = new Promise<void>(resolve => {
      resolveReady = resolve;
    });

    return {
      markReady: () => {
        if (ready) return;
        ready = true;
        addLog(`Live Timing [active]: ready callback in ${Math.round(performance.now() - startedAt)}ms.`, 'SYSTEM');
        resolveReady();
      },
      waitForReady: async () => {
        await Promise.race([readyPromise, delay(readyWaitMs)]);
        if (!ready) {
          addLog(`Live Timing [active]: session promise resolved; open callback still pending after ${readyWaitMs}ms.`, 'SYSTEM');
        }
      },
    };
  }, [addLog, readyWaitMs]);

  const scheduleWakeReturnIfRecoverable = useCallback((
    info: RecoverableCloseInfo | undefined,
    canReturnToWake: () => boolean,
    startWakeListener: () => void,
  ) => {
    if (!info?.recoverable) return;
    const retryDelayMs = info.retryDelayMs ?? 500;
    addLog(`Live Recovery: returning to wake listener${info.message ? ` (${info.message})` : ''}.`, 'SYSTEM');
    window.setTimeout(() => {
      if (canReturnToWake()) startWakeListener();
    }, retryDelayMs);
  }, [addLog]);

  return {
    createReadyGate,
    scheduleWakeReturnIfRecoverable,
  };
}
