import { useCallback, useEffect, useRef } from 'react';

type LogFunction = (msg: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;
const DUCK_RAMP_SECONDS = 0.9;

interface MorningIntroAudioOptions {
  src: string;
  fullVolumeSeconds: number;
  totalSeconds: number;
  fadeSeconds: number;
  duckVolume: number;
  addLog: LogFunction;
  onAudioLevel: (level: number) => void;
}

export function useMorningIntroAudio({
  src,
  fullVolumeSeconds,
  totalSeconds,
  fadeSeconds,
  duckVolume,
  addLog,
  onAudioLevel,
}: MorningIntroAudioOptions) {
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const audioBufferPromiseRef = useRef<Promise<AudioBuffer | null> | null>(null);
  const audioUnlockedRef = useRef(false);
  const missingAudioLoggedRef = useRef(false);
  const gainRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const meterDataRef = useRef<Uint8Array | null>(null);
  const meterFrameRef = useRef<number | null>(null);
  const timersRef = useRef<number[]>([]);
  const isPlayingRef = useRef(false);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach(timer => window.clearTimeout(timer));
    timersRef.current = [];
  }, []);

  const stop = useCallback(() => {
    const wasPlaying = isPlayingRef.current;
    clearTimers();

    if (meterFrameRef.current) {
      cancelAnimationFrame(meterFrameRef.current);
      meterFrameRef.current = null;
    }

    if (audioSourceRef.current) {
      try {
        audioSourceRef.current.stop();
      } catch {
        // Source may already be stopped.
      }
      audioSourceRef.current.disconnect();
      audioSourceRef.current = null;
    }

    gainRef.current?.disconnect();
    analyserRef.current?.disconnect();
    gainRef.current = null;
    analyserRef.current = null;
    meterDataRef.current = null;
    isPlayingRef.current = false;
    onAudioLevel(0);
    return wasPlaying;
  }, [clearTimers, onAudioLevel]);

  const trackAudioLevel = useCallback(() => {
    const analyser = analyserRef.current;
    const data = meterDataRef.current;
    if (!analyser || !data) {
      onAudioLevel(0);
      return;
    }

    analyser.getByteFrequencyData(data);
    const average = data.reduce((sum, value) => sum + value, 0) / Math.max(1, data.length);
    onAudioLevel(Math.min(1, average / 96));
    meterFrameRef.current = requestAnimationFrame(trackAudioLevel);
  }, [onAudioLevel]);

  const getAudioContext = useCallback(() => {
    const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext;
    if (!audioContextRef.current || audioContextRef.current.state === 'closed') {
      audioContextRef.current = new AudioContextCtor();
      audioUnlockedRef.current = false;
    }
    return audioContextRef.current;
  }, []);

  const unlock = useCallback(async () => {
    try {
      const context = getAudioContext();
      if (context.state !== 'running') await context.resume();
      const sourceNode = context.createBufferSource();
      sourceNode.buffer = context.createBuffer(1, 1, context.sampleRate);
      sourceNode.connect(context.destination);
      sourceNode.start(0);
      audioUnlockedRef.current = context.state === 'running';
      if (audioUnlockedRef.current) {
        addLog('Morning Intro: audio unlocked.', 'SYSTEM');
      }
    } catch (e: any) {
      addLog(`Morning Intro Unlock Failed: ${e.message}`, 'SYSTEM');
    }
  }, [addLog, getAudioContext]);

  const logOptionalAudioUnavailable = useCallback((reason: string) => {
    if (missingAudioLoggedRef.current) return;
    missingAudioLoggedRef.current = true;
    addLog(`Morning Intro: optional audio unavailable (${reason}); greeting will continue without music.`, 'SYSTEM');
  }, [addLog]);

  const loadBuffer = useCallback(async (context: AudioContext) => {
    if (!src) return null;
    if (!audioBufferPromiseRef.current) {
      audioBufferPromiseRef.current = fetch(src)
        .then(response => {
          if (response.status === 404) return null;
          if (!response.ok) throw new Error(`Morning intro audio request failed (${response.status}).`);
          return response.arrayBuffer();
        })
        .then(buffer => buffer ? context.decodeAudioData(buffer.slice(0)) : null)
        .catch(error => {
          audioBufferPromiseRef.current = null;
          throw error;
        });
    }
    return audioBufferPromiseRef.current;
  }, [src]);

  const preload = useCallback(async () => {
    const context = getAudioContext();
    const alreadyLoading = !!audioBufferPromiseRef.current;
    const audioBuffer = await loadBuffer(context);
    if (!audioBuffer) {
      logOptionalAudioUnavailable('file not found');
    } else if (!alreadyLoading) {
      addLog('Morning Intro: audio preloaded.', 'SYSTEM');
    }
  }, [addLog, getAudioContext, loadBuffer, logOptionalAudioUnavailable]);

  const start = useCallback(async (onGreetingStart: () => void) => {
    stop();

    const context = getAudioContext();
    if (context.state !== 'running') {
      await context.resume();
    }
    if (context.state !== 'running') {
      throw new Error('Morning intro audio is blocked by the browser. Click WAKE or INITIATE once, then try again.');
    }

    const audioBuffer = await loadBuffer(context);
    if (!audioBuffer) {
      logOptionalAudioUnavailable('file not found');
      onGreetingStart();
      return;
    }

    const sourceNode = context.createBufferSource();
    const gain = context.createGain();
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    sourceNode.buffer = audioBuffer;

    sourceNode.connect(gain);
    gain.connect(analyser);
    analyser.connect(context.destination);

    audioSourceRef.current = sourceNode;
    audioContextRef.current = context;
    gainRef.current = gain;
    analyserRef.current = analyser;
    meterDataRef.current = new Uint8Array(analyser.frequencyBinCount);

    gain.gain.setValueAtTime(1, context.currentTime);
    sourceNode.start(0);
    isPlayingRef.current = true;
    trackAudioLevel();
    addLog('Morning Intro: song started.', 'SYSTEM');

    const duckTimer = window.setTimeout(() => {
      const activeContext = audioContextRef.current;
      const gainNode = gainRef.current;
      if (activeContext && gainNode) {
        gainNode.gain.cancelScheduledValues(activeContext.currentTime);
        gainNode.gain.setValueAtTime(gainNode.gain.value, activeContext.currentTime);
        gainNode.gain.linearRampToValueAtTime(duckVolume, activeContext.currentTime + DUCK_RAMP_SECONDS);
      }
      addLog('Morning Intro: lowering volume before greeting.', 'SYSTEM');

      const greetingTimer = window.setTimeout(() => {
        addLog('Morning Intro: reduced volume; greeting started.', 'SYSTEM');
        onGreetingStart();
      }, DUCK_RAMP_SECONDS * 1000);
      timersRef.current.push(greetingTimer);
    }, fullVolumeSeconds * 1000);

    const fadeTimer = window.setTimeout(() => {
      const activeContext = audioContextRef.current;
      const gainNode = gainRef.current;
      if (activeContext && gainNode) {
        gainNode.gain.cancelScheduledValues(activeContext.currentTime);
        gainNode.gain.setValueAtTime(gainNode.gain.value, activeContext.currentTime);
        gainNode.gain.linearRampToValueAtTime(0.0001, activeContext.currentTime + fadeSeconds);
      }
      addLog('Morning Intro: fading out.', 'SYSTEM');
    }, Math.max(0, totalSeconds - fadeSeconds) * 1000);

    const stopTimer = window.setTimeout(() => {
      stop();
      addLog('Morning Intro: complete.', 'SYSTEM');
    }, totalSeconds * 1000);

    timersRef.current.push(duckTimer, fadeTimer, stopTimer);
  }, [addLog, duckVolume, fadeSeconds, fullVolumeSeconds, getAudioContext, loadBuffer, logOptionalAudioUnavailable, stop, totalSeconds, trackAudioLevel]);

  useEffect(() => () => {
    stop();
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context && context.state !== 'closed') {
      context.close().catch(() => undefined);
    }
  }, [stop]);

  return {
    preload,
    unlock,
    start,
    stop,
  };
}
