import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { GestureCommandEvent, GestureMode, GesturePointerEvent, GestureState } from '../types';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { GestureInterpreter, type HandLandmarkPoint } from '../utils/gestureControl';
import { useSemiHeadlessMode } from '../hooks/useSemiHeadlessMode';
import {
  publishOverlayCommand,
  publishOverlayPointer,
  publishOverlayScale,
  publishOverlayStatus,
} from '../utils/overlayGestureBus';

type LogFunction = (message: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;

type VideoFrameCallbackHandle = number;

type VideoElementWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: DOMHighResTimeStamp) => void) => VideoFrameCallbackHandle;
  cancelVideoFrameCallback?: (handle: VideoFrameCallbackHandle) => void;
};

interface GestureControlPanelProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  cameraStream?: MediaStream | null;
  isVisionActive: boolean;
  isOrbMode?: boolean;
  compactDashboardHud?: boolean;
  placement?: 'floating' | 'inline';
  onEnsureCameraActive: () => Promise<boolean>;
  onResolveCameraVideoElement: () => Promise<HTMLVideoElement | null>;
  onStopCamera: () => void;
  onLog: LogFunction;
  onInAppPointerEvent?: (event: GesturePointerEvent) => void;
  onGestureCommand?: (event: GestureCommandEvent) => void;
}

const getVisibleViewport = () => {
  if (typeof window === 'undefined') return { width: 1440, height: 900 };
  const widthCandidates = [
    window.innerWidth,
    window.visualViewport?.width,
    window.outerWidth,
    document.documentElement.clientWidth,
  ].filter((value): value is number => Number.isFinite(value) && value > 0);
  const heightCandidates = [
    window.innerHeight,
    window.visualViewport?.height,
    window.outerHeight,
    document.documentElement.clientHeight,
  ].filter((value): value is number => Number.isFinite(value) && value > 0);
  return {
    width: Math.max(320, Math.floor(Math.min(...widthCandidates))),
    height: Math.max(360, Math.floor(Math.min(...heightCandidates))),
  };
};

const emptyGestureState = (): GestureState => ({
  mode: 'off',
  active: false,
  tracking: false,
  phase: 'idle',
  x: 0,
  y: 0,
  normalizedX: 0,
  normalizedY: 0,
  landmarksTracked: 0,
  isIndexExtended: false,
  isPinching: false,
  gestureLabel: 'Idle',
  commandCandidate: null,
  commandProgress: 0,
  lastCommand: null,
  processingMs: 0,
  p95ProcessingMs: 0,
  updatedAt: new Date().toISOString(),
  message: 'Gesture control idle.',
});

const waitForUsableVideo = async (video: HTMLVideoElement, timeoutMs = 2500) => {
  if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) return true;

  const startedAt = performance.now();
  while (performance.now() - startedAt < timeoutMs) {
    if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) return true;
    await new Promise(resolve => window.setTimeout(resolve, 60));
  }

  return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
};

export const GestureControlPanel: React.FC<GestureControlPanelProps> = ({
  videoRef,
  cameraStream = null,
  isVisionActive,
  isOrbMode = false,
  compactDashboardHud = false,
  placement = 'floating',
  onEnsureCameraActive,
  onResolveCameraVideoElement,
  onStopCamera,
  onLog,
  onInAppPointerEvent,
  onGestureCommand,
}) => {
  const [gestureMode, setGestureMode] = useState<GestureMode>('off');
  const [gestureStatus, setGestureStatus] = useState<GestureState>(() => emptyGestureState());
  const [gestureError, setGestureError] = useState('');
  const [workerStatus, setWorkerStatus] = useState('idle');
  const [gestureSessionId, setGestureSessionId] = useState('');

  const workerRef = useRef<Worker | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastLandmarksRef = useRef<HandLandmarkPoint[] | null>(null);
  const [modelStuck, setModelStuck] = useState(false);
  const [commandFlash, setCommandFlash] = useState('');
  const frameTimerRef = useRef<number | null>(null);
  const videoFrameCallbackRef = useRef<VideoFrameCallbackHandle | null>(null);
  const inFlightRef = useRef(false);
  const socketRef = useRef<WebSocket | null>(null);
  const ensureCameraRef = useRef(onEnsureCameraActive);
  const resolveCameraVideoRef = useRef(onResolveCameraVideoElement);
  const interpreterRef = useRef(new GestureInterpreter({ mode: 'in_app' }));
  const gestureStartedCameraRef = useRef(false);
  const detectionIntervalRef = useRef(50);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);
  const twoHandScaleRef = useRef(false);
  const scaleDistanceRef = useRef<number | null>(null);
  const scaleModeRef = useRef<'hands' | 'depth' | null>(null);
  const { isSemiHeadless } = useSemiHeadlessMode();
  const autoStartedRef = useRef(false);
  const startInFlightRef = useRef(false);
  const startGenerationRef = useRef(0);
  const gestureModeRef = useRef(gestureMode);
  const gestureSessionIdRef = useRef(gestureSessionId);
  const isVisionActiveRef = useRef(isVisionActive);
  const onInAppPointerEventRef = useRef(onInAppPointerEvent);
  const onGestureCommandRef = useRef(onGestureCommand);
  const onLogRef = useRef(onLog);
  const onStopCameraRef = useRef(onStopCamera);
  const handleGestureEventsRef = useRef<(events: GesturePointerEvent[]) => void>(() => {});
  const handleGestureCommandsRef = useRef<(commands: GestureCommandEvent[]) => void>(() => {});

  useEffect(() => {
    ensureCameraRef.current = onEnsureCameraActive;
  }, [onEnsureCameraActive]);

  useEffect(() => {
    resolveCameraVideoRef.current = onResolveCameraVideoElement;
  }, [onResolveCameraVideoElement]);

  useEffect(() => {
    gestureModeRef.current = gestureMode;
  }, [gestureMode]);

  useEffect(() => {
    gestureSessionIdRef.current = gestureSessionId;
  }, [gestureSessionId]);

  useEffect(() => {
    isVisionActiveRef.current = isVisionActive;
  }, [isVisionActive]);

  useEffect(() => {
    onInAppPointerEventRef.current = onInAppPointerEvent;
  }, [onInAppPointerEvent]);

  useEffect(() => {
    onGestureCommandRef.current = onGestureCommand;
  }, [onGestureCommand]);

  useEffect(() => {
    onLogRef.current = onLog;
  }, [onLog]);

  useEffect(() => {
    onStopCameraRef.current = onStopCamera;
  }, [onStopCamera]);

  const clearFrameSchedule = useCallback(() => {
    if (frameTimerRef.current) window.clearTimeout(frameTimerRef.current);
    frameTimerRef.current = null;
    const video = activeVideoRef.current as VideoElementWithFrameCallback | null;
    if (videoFrameCallbackRef.current !== null && video?.cancelVideoFrameCallback) {
      video.cancelVideoFrameCallback(videoFrameCallbackRef.current);
    }
    videoFrameCallbackRef.current = null;
  }, []);

  const closeNativeSocket = useCallback(() => {
    if (socketRef.current) {
      socketRef.current.close();
      socketRef.current = null;
    }
  }, []);

  const stopGestureMode = useCallback(async () => {
    startGenerationRef.current += 1;
    gestureModeRef.current = 'off';
    setGestureMode('off');
    setGestureError('');
    setWorkerStatus('idle');
    const sessionIdToStop = gestureSessionIdRef.current;
    gestureSessionIdRef.current = '';
    setGestureSessionId('');
    closeNativeSocket();
    workerRef.current?.postMessage({ type: 'close' });
    workerRef.current?.terminate();
    workerRef.current = null;
    clearFrameSchedule();
    inFlightRef.current = false;
    activeVideoRef.current = null;
    lastLandmarksRef.current = null;
    interpreterRef.current.reset('off');
    setGestureStatus(emptyGestureState());
    if (gestureStartedCameraRef.current) {
      gestureStartedCameraRef.current = false;
      onStopCameraRef.current();
    }
    if (sessionIdToStop) {
      await executeLocalAgentAction('stop_gesture_control', { sessionId: sessionIdToStop }, 5000).catch(() => undefined);
    }
  }, [clearFrameSchedule, closeNativeSocket]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && gestureModeRef.current !== 'off' && !isSemiHeadless) {
        void stopGestureMode();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSemiHeadless, stopGestureMode]);

  const openNativeSocket = useCallback((wsUrl: string) => {
    closeNativeSocket();
    if (!wsUrl) return;
    const socket = new WebSocket(wsUrl);
    socketRef.current = socket;
    socket.addEventListener('open', () => setWorkerStatus('native linked'));
    socket.addEventListener('error', () => setGestureError('Native cursor socket failed. Gesture control stayed in Jasper mode only.'));
    socket.addEventListener('close', () => {
      if (socketRef.current === socket) socketRef.current = null;
    });
  }, [closeNativeSocket]);

  const startGestureMode = useCallback(async (mode: Exclude<GestureMode, 'off'>) => {
    if (startInFlightRef.current) return;
    if (gestureModeRef.current === mode) return;
    startInFlightRef.current = true;
    setGestureError('');
    if (gestureModeRef.current !== 'off') void stopGestureMode();
    const generation = ++startGenerationRef.current;
    const cancelled = () => generation !== startGenerationRef.current;
    try {
      try {
        const result = await executeLocalAgentAction('start_gesture_control', {
          mode,
          ttlMs: 10 * 60 * 1000,
        }, 8000);
        const session = result.gestureControl || {};
        const sessionId = String(session.sessionId || '');
        if (!sessionId) throw new Error('The local agent did not acknowledge a gesture session.');
        if (cancelled()) {
          if (sessionId) await executeLocalAgentAction('stop_gesture_control', { sessionId }, 5000).catch(() => undefined);
          return;
        }
        gestureSessionIdRef.current = sessionId;
        setGestureSessionId(sessionId);
        if (mode === 'native') openNativeSocket(String(session.wsUrl || ''));
      } catch (agentError) {
        if (cancelled()) return;
        // Camera/control authority requires a successful governed session in
        // every mode. Denials and uncertain transport failures stay closed.
        throw agentError;
      }
      interpreterRef.current.reset(mode);
      gestureModeRef.current = mode;
      setGestureMode(mode);
      setWorkerStatus('starting camera');
      onLogRef.current(
        mode === 'native'
          ? 'Gesture Control: native cursor session armed.'
          : 'Gesture Control: Jasper command gestures armed.',
        'SYSTEM',
      );
    } catch (error) {
      if (cancelled()) return;
      setGestureError(error instanceof Error ? error.message : 'Gesture control could not start.');
    } finally {
      startInFlightRef.current = false;
    }
  }, [openNativeSocket, stopGestureMode]);

  useEffect(() => () => { void stopGestureMode(); }, [stopGestureMode]);

  useEffect(() => {
    // Semi-headless overlay owns HandTracker + camera. Do not auto-start
    // this panel's worker, or the two controllers fight.
    if (isSemiHeadless && (gestureModeRef.current !== 'off' || startInFlightRef.current)) {
      void stopGestureMode();
    }
    autoStartedRef.current = false;
  }, [isSemiHeadless, stopGestureMode]);

  useEffect(() => {
    if (isSemiHeadless) return;
    publishOverlayStatus({
      active: gestureMode !== 'off',
      tracking: gestureStatus.tracking,
      phase: gestureStatus.phase,
      landmarksTracked: gestureStatus.landmarksTracked,
      gestureLabel: gestureStatus.gestureLabel || '',
      workerStatus,
      error: gestureError,
      cameraReady: Boolean(cameraStream?.active || isVisionActive),
    });
  }, [cameraStream, gestureError, gestureMode, gestureStatus, isSemiHeadless, isVisionActive, workerStatus]);

  // Live preview with the detected hand skeleton — the direct answer to
  // "is hand tracking actually working?".
  const HAND_CONNECTIONS: [number, number][] = [
    [0, 1], [1, 2], [2, 3], [3, 4],
    [0, 5], [5, 6], [6, 7], [7, 8],
    [5, 9], [9, 10], [10, 11], [11, 12],
    [9, 13], [13, 14], [14, 15], [15, 16],
    [13, 17], [17, 18], [18, 19], [19, 20],
    [0, 17],
  ];

  const drawPreview = useCallback(() => {
    const canvas = previewCanvasRef.current;
    const video = activeVideoRef.current || videoRef.current;
    if (!canvas || !video || video.readyState < 2) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    ctx.save();
    // Mirror so the preview behaves like a selfie view.
    ctx.translate(width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0, width, height);
    const landmarks = lastLandmarksRef.current;
    if (landmarks && landmarks.length >= 21) {
      ctx.strokeStyle = 'rgba(45, 212, 168, 0.9)';
      ctx.lineWidth = 1.5;
      for (const [a, b] of HAND_CONNECTIONS) {
        ctx.beginPath();
        ctx.moveTo(landmarks[a].x * width, landmarks[a].y * height);
        ctx.lineTo(landmarks[b].x * width, landmarks[b].y * height);
        ctx.stroke();
      }
      landmarks.forEach((point, index) => {
        ctx.beginPath();
        ctx.arc(point.x * width, point.y * height, index % 4 === 0 ? 3 : 2, 0, Math.PI * 2);
        ctx.fillStyle = index % 4 === 0 ? 'rgba(103, 232, 249, 1)' : 'rgba(34, 211, 238, 0.85)';
        ctx.fill();
      });
    }
    ctx.restore();
  }, [videoRef]);

  // If the model download hangs (the WASM and model come from the network),
  // say so instead of sitting on "loading model" forever.
  useEffect(() => {
    if (gestureMode === 'off' || workerStatus !== 'loading model') {
      setModelStuck(false);
      return;
    }
    const timer = window.setTimeout(() => setModelStuck(true), 12000);
    return () => window.clearTimeout(timer);
  }, [gestureMode, workerStatus]);

  const sendNativePointerEvent = useCallback((event: GesturePointerEvent) => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    const chromeOffsetY = Math.max(0, window.outerHeight - window.innerHeight);
    const payload = {
      type: event.type,
      x: Math.round(window.screenX + event.x),
      y: Math.round(window.screenY + chromeOffsetY + event.y),
    };
    socket.send(JSON.stringify(payload));
  }, []);

  const handleGestureEvents = useCallback((events: GesturePointerEvent[]) => {
    for (const event of events) {
      if (gestureModeRef.current === 'native') {
        sendNativePointerEvent(event);
      } else {
        onInAppPointerEventRef.current?.(event);
        if (!isSemiHeadless) publishOverlayPointer(event);
      }
    }
  }, [sendNativePointerEvent]);

  const handleGestureCommands = useCallback((commands: GestureCommandEvent[]) => {
    if (gestureModeRef.current !== 'in_app') return;
    for (const command of commands) {
      setCommandFlash(command.label || command.command);
      onGestureCommandRef.current?.(command);
      if (!isSemiHeadless) publishOverlayCommand(command);
    }
  }, []);

  useEffect(() => {
    if (!commandFlash) return;
    const timer = window.setTimeout(() => setCommandFlash(''), 1800);
    return () => window.clearTimeout(timer);
  }, [commandFlash]);

  handleGestureEventsRef.current = handleGestureEvents;
  handleGestureCommandsRef.current = handleGestureCommands;

  useEffect(() => {
    if (gestureMode === 'off') return;
    let cancelled = false;

    const worker = new Worker(new URL('../workers/handLandmarker.worker.ts', import.meta.url), { type: 'module' });
    workerRef.current = worker;
    interpreterRef.current.reset(gestureMode);
    setWorkerStatus('loading model');

    const scheduleFrame = () => {
      if (cancelled || gestureMode === 'off') return;
      clearFrameSchedule();
      const video = (activeVideoRef.current || videoRef.current) as VideoElementWithFrameCallback | null;
      const delayMs = detectionIntervalRef.current;

      const queueWork = () => {
        if (cancelled || gestureMode === 'off') return;
        frameTimerRef.current = window.setTimeout(() => {
          frameTimerRef.current = null;
          void processFrame();
        }, delayMs);
      };

      if (video?.requestVideoFrameCallback) {
        frameTimerRef.current = window.setTimeout(() => {
          frameTimerRef.current = null;
          videoFrameCallbackRef.current = video.requestVideoFrameCallback?.(() => {
            videoFrameCallbackRef.current = null;
            void processFrame();
          }) ?? null;
        }, delayMs);
      } else {
        queueWork();
      }
    };

    const resolveVideoSource = async () => {
      const video = await resolveCameraVideoRef.current();
      if (video) {
        activeVideoRef.current = video;
        return video;
      }
      activeVideoRef.current = videoRef.current;
      return videoRef.current;
    };

    const processFrame = async () => {
      if (cancelled || inFlightRef.current) {
        scheduleFrame();
        return;
      }

      let video = activeVideoRef.current || videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        setWorkerStatus('waiting for video');
        video = await resolveVideoSource();
        if (!video || !(await waitForUsableVideo(video, 900))) {
          scheduleFrame();
          return;
        }
      }

      try {
        inFlightRef.current = true;
        const frame = await createImageBitmap(video);
        worker.postMessage({ type: 'frame', frame, timestamp: performance.now() }, [frame]);
      } catch (error) {
        inFlightRef.current = false;
        setGestureError(error instanceof Error ? error.message : 'Could not read camera frame for gesture tracking.');
        scheduleFrame();
      }
    };

    worker.onmessage = (event: MessageEvent<any>) => {
      const message = event.data || {};
      if (message.type === 'ready') {
        setWorkerStatus(`tracking ${message.delegate || 'model'}`);
        return;
      }
      if (message.type === 'error') {
        inFlightRef.current = false;
        setGestureError(String(message.message || 'Gesture worker error.'));
        scheduleFrame();
        return;
      }
      if (message.type !== 'result') return;

      inFlightRef.current = false;
      const viewport = getVisibleViewport();
      const landmarks = Array.isArray(message.landmarks?.[0])
        ? message.landmarks[0] as HandLandmarkPoint[]
        : null;
      lastLandmarksRef.current = landmarks;
      drawPreview();
      const update = interpreterRef.current.update(landmarks, viewport, Date.now(), Number(message.processingMs || 0));
      detectionIntervalRef.current = update.state.p95ProcessingMs > 45 ? 110 : update.state.p95ProcessingMs > 30 ? 66 : 33;
      setGestureStatus(update.state);
      setGestureError(current => (
        /usable video frame|Could not read camera frame/i.test(current) ? '' : current
      ));
      handleGestureEventsRef.current(update.events);
      handleGestureCommandsRef.current(update.commands);
      const secondHand = Array.isArray(message.landmarks?.[1])
        ? message.landmarks[1] as HandLandmarkPoint[]
        : null;
      if (landmarks && secondHand && landmarks[8] && secondHand[8]) {
        const ax = (1 - landmarks[8].x) * viewport.width;
        const ay = landmarks[8].y * viewport.height;
        const bx = (1 - secondHand[8].x) * viewport.width;
        const by = secondHand[8].y * viewport.height;
        twoHandScaleRef.current = true;
        if (scaleModeRef.current !== 'hands') {
          scaleModeRef.current = 'hands';
          scaleDistanceRef.current = null;
        }
        const rawHands = Math.hypot(ax - bx, ay - by);
        const prevHands = scaleDistanceRef.current;
        const handsDistance = prevHands == null ? rawHands : prevHands + (rawHands - prevHands) * 0.28;
        scaleDistanceRef.current = handsDistance;
        publishOverlayScale({
          active: true,
          mode: 'hands',
          distance: handsDistance,
          x: (ax + bx) / 2,
          y: (ay + by) / 2,
          at: Date.now(),
        });
      } else if (update.state.phase === 'grab' && landmarks?.[8]) {
        twoHandScaleRef.current = false;
        if (scaleModeRef.current !== 'depth') {
          scaleModeRef.current = 'depth';
          scaleDistanceRef.current = null;
        }
        const depth = 1 - Math.max(-0.45, Math.min(0.45, Number(landmarks[8].z || 0)));
        const prevDepth = scaleDistanceRef.current;
        const depthDistance = prevDepth == null ? depth : prevDepth + (depth - prevDepth) * 0.22;
        scaleDistanceRef.current = depthDistance;
        publishOverlayScale({
          active: true,
          mode: 'depth',
          distance: depthDistance,
          x: update.state.x,
          y: update.state.y,
          at: Date.now(),
        });
      } else if (twoHandScaleRef.current || update.state.phase !== 'grab') {
        if (twoHandScaleRef.current) {
          twoHandScaleRef.current = false;
          scaleDistanceRef.current = null;
          scaleModeRef.current = null;
          publishOverlayScale({
            active: false,
            mode: 'hands',
            distance: 0,
            x: update.state.x,
            y: update.state.y,
            at: Date.now(),
          });
        }
      }
      scheduleFrame();
    };

    const start = async () => {
      const wasVisionActive = isVisionActiveRef.current;
      if (!wasVisionActive) gestureStartedCameraRef.current = true;
      const cameraReady = wasVisionActive || await ensureCameraRef.current();
      if (cancelled) {
        if (!wasVisionActive && gestureModeRef.current === 'off') onStopCameraRef.current();
        return;
      }
      if (!cameraReady) {
        setGestureError('Camera access is required for hand tracking.');
        setWorkerStatus('camera blocked');
      } else {
        setWorkerStatus('camera ready');
        const video = await resolveVideoSource();
        if (!video || !(await waitForUsableVideo(video))) {
          setWorkerStatus('waiting for video');
        }
      }
      if (!cancelled) scheduleFrame();
    };

    worker.postMessage({ type: 'init' });
    void start();

    return () => {
      cancelled = true;
      clearFrameSchedule();
      inFlightRef.current = false;
      activeVideoRef.current = null;
      worker.postMessage({ type: 'close' });
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
    };
  }, [clearFrameSchedule, gestureMode]);

  // The inline transform overrides Tailwind's translate classes entirely, so
  // the -50% centering has to live here too or the ring sits 14px off-target.
  const pointerStyle = useMemo<React.CSSProperties>(() => ({
    transform: `translate3d(${gestureStatus.x}px, ${gestureStatus.y}px, 0) translate(-50%, -50%)`,
  }), [gestureStatus.x, gestureStatus.y]);

  const handVisible = gestureStatus.tracking && (gestureStatus.landmarksTracked || 0) > 0;
  const isInlineDashboardPanel = placement === 'inline' && compactDashboardHud && !isOrbMode;
  const cameraStatusText = cameraStream?.active || isVisionActive ? 'Ready' : 'Off';
  const commandProgress = Math.round((gestureStatus.commandProgress || 0) * 100);
  const commandText = gestureStatus.commandCandidate
    ? `${gestureStatus.gestureLabel || gestureStatus.commandCandidate} ${commandProgress}%`
    : gestureStatus.gestureLabel || gestureStatus.phase;
  const statusSummary = gestureError || `${commandText} / ${workerStatus}`;
  const modeOptions: Array<{ mode: GestureMode; label: string; onSelect: () => void }> = [
    { mode: 'off', label: 'Off', onSelect: () => void stopGestureMode() },
    { mode: 'in_app', label: 'Jasper', onSelect: () => void startGestureMode('in_app') },
    { mode: 'native', label: placement === 'inline' && compactDashboardHud && !isOrbMode ? 'Native Cursor' : 'Native', onSelect: () => void startGestureMode('native') },
  ];
  const renderModeControl = (size: 'small' | 'regular') => (
    <div role="group" aria-label="Gesture mode" className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--jx-fill)] p-0.5">
      {modeOptions.map(option => {
        const selected = gestureMode === option.mode;
        return (
          <button
            key={option.mode}
            type="button"
            onClick={option.onSelect}
            aria-pressed={selected}
            className={`rounded-full font-semibold transition-[background-color,color,box-shadow] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px] ${
              size === 'small' ? 'px-2.5 py-1 text-[12px]' : 'px-3 py-1.5 text-[13px]'
            } ${
              selected
                ? 'bg-[var(--jx-surface-raised)] text-[color:var(--jx-label)] shadow-[0_1px_3px_rgba(0,0,0,0.18)]'
                : 'text-[color:var(--jx-label-secondary)] hover:text-[color:var(--jx-label)]'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
  const handGlyph = (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 12V5.5a1.5 1.5 0 0 1 3 0V11" /><path d="M11 10.5V4.5a1.5 1.5 0 0 1 3 0V11" /><path d="M14 10.5V6a1.5 1.5 0 0 1 3 0v7.5" />
      <path d="M8 12.5V9.5a1.5 1.5 0 0 0-3 0V14a7 7 0 0 0 7 7h1a6 6 0 0 0 4-1.6" />
    </svg>
  );
  const modeTint = gestureMode === 'native' ? 'var(--jx-orange)' : gestureMode === 'in_app' ? 'var(--jx-green)' : 'var(--jx-label-tertiary)';
  const panelPlacement = compactDashboardHud && !isOrbMode
    ? 'right-5 top-[148px] max-w-[320px]'
    : 'right-5 bottom-5';
  const floatingScheme = isOrbMode ? 'jx-scheme-dark' : '';
  const panelFrameClass = placement === 'inline'
    ? 'jx pointer-events-auto w-full overflow-hidden rounded-[12px] bg-[var(--jx-fill)] text-[color:var(--jx-label)]'
    : `jx jx-material ${floatingScheme} pointer-events-auto fixed z-[84] w-[min(340px,calc(100vw-40px))] rounded-[18px] border-[0.5px] border-[color:var(--jx-separator)] p-3.5 text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)] ${panelPlacement}`;

  const pointerOverlay = gestureStatus.active && gestureStatus.tracking ? (
    <div
      className={`pointer-events-none fixed left-0 top-0 z-[90] h-7 w-7 rounded-full border-2 transition-[border-color,background-color,box-shadow] duration-100 ${
        gestureStatus.phase === 'grab'
          ? 'border-white bg-[color-mix(in_srgb,var(--jx-orange)_40%,transparent)] shadow-[0_2px_12px_rgba(0,0,0,0.35)]'
          : 'border-white bg-[color-mix(in_srgb,var(--jx-accent)_30%,transparent)] shadow-[0_2px_10px_rgba(0,0,0,0.3)]'
      }`}
      style={pointerStyle}
    >
      <div className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white" />
    </div>
  ) : null;

  if (isSemiHeadless) {
    return null;
  }

  if (isInlineDashboardPanel) {
    return (
      <>
        {pointerOverlay}
        <section className={panelFrameClass}>
          <div className="jx-row flex-wrap">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-white" style={{ background: gestureMode === 'off' ? 'var(--jx-label-tertiary)' : modeTint }}>
              {handGlyph}
            </span>
            <div className="min-w-[160px] flex-1">
              <div className="text-[13px] font-semibold">Gesture control</div>
              <div className={`jx-caption truncate ${gestureError ? 'font-semibold' : ''}`} style={gestureError ? { color: 'var(--jx-red)' } : undefined}>
                {statusSummary}
              </div>
            </div>
            {renderModeControl('small')}
          </div>
          {gestureMode !== 'off' && (
            <div className="jx-row flex-wrap max-sm:!hidden">
              <span className={`jx-chip ${handVisible ? 'jx-chip-green' : 'jx-chip-orange'}`}>
                {handVisible ? 'Hand locked' : 'No hand in view'}
              </span>
              <span className="jx-chip">Camera {cameraStatusText}</span>
              <span className="jx-chip">Last gesture {gestureStatus.lastCommand || 'none'}</span>
              <span className="jx-chip tabular-nums">Landmarks {gestureStatus.landmarksTracked || 0}/21</span>
              <span className="jx-chip tabular-nums">p95 {gestureStatus.p95ProcessingMs || 0}ms</span>
            </div>
          )}
        </section>
      </>
    );
  }

  if (gestureMode === 'off') {
    // Collapsed: a small pill so gesture control stays out of the way until it is used.
    return (
      <>
        {pointerOverlay}
        <section
          aria-label="Gesture control"
          className={`jx jx-material ${floatingScheme} pointer-events-auto fixed z-[84] flex max-w-[calc(100vw-40px)] flex-col items-end gap-1.5 rounded-[22px] border-[0.5px] border-[color:var(--jx-separator)] py-1 pl-2.5 pr-1 text-[color:var(--jx-label)] shadow-[var(--jx-shadow)] ${panelPlacement}`}
        >
          <div className="flex items-center gap-2">
            <span className="text-[color:var(--jx-label-secondary)]" title="Gesture control">{handGlyph}</span>
            {renderModeControl('small')}
          </div>
          {gestureError && (
            <p aria-live="polite" className="max-w-[300px] px-1.5 pb-1 text-[12px] leading-4" style={{ color: 'var(--jx-red)' }}>{gestureError}</p>
          )}
        </section>
      </>
    );
  }

  const detailRowClass = 'flex items-center justify-between gap-3 px-3 py-2 text-[13px]';

  return (
    <>
      {pointerOverlay}

      <section className={panelFrameClass} aria-label="Gesture control">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[7px] text-white" style={{ background: modeTint }}>{handGlyph}</span>
            <div className="min-w-0 text-[13px] font-semibold">Gesture control</div>
          </div>
          {renderModeControl('small')}
        </div>

        <div className="mt-3 flex items-stretch gap-3">
          <div className="relative shrink-0 overflow-hidden rounded-[10px] bg-black">
            <canvas ref={previewCanvasRef} width={176} height={132} className="block h-[90px] w-[120px]" aria-label="Live hand-tracking preview" />
            {!handVisible && (
              <div className="absolute inset-0 grid place-items-center bg-black/40 px-1.5 text-center text-[12px] font-medium leading-4 text-white/85">
                {workerStatus.startsWith('tracking') ? 'Show your hand' : workerStatus}
              </div>
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col justify-center gap-1">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold">
              <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: handVisible ? 'var(--jx-green)' : 'var(--jx-orange)' }} />
              {handVisible ? 'Hand locked' : 'No hand in view'}
            </div>
            <div className="jx-caption">
              {handVisible
                ? `${gestureStatus.gestureLabel || gestureStatus.phase} — skeleton overlay live`
                : 'Raise a hand toward the camera until the skeleton appears.'}
            </div>
            {modelStuck && (
              <div className="jx-caption" style={{ color: 'var(--jx-orange)' }}>
                Model still downloading — needs internet (cdn.jsdelivr.net + storage.googleapis.com).
              </div>
            )}
          </div>
        </div>

        <div className="mt-3 overflow-hidden rounded-[10px] bg-[var(--jx-fill)] divide-y-[0.5px] divide-[color:var(--jx-separator)]">
          <div className={detailRowClass}>
            <span>Hand tracking</span>
            <span className="text-[color:var(--jx-label-secondary)]">{handVisible ? 'Tracking' : workerStatus.startsWith('tracking') ? 'Waiting for hand' : 'Starting'}</span>
          </div>
          <div className={detailRowClass}>
            <span>Camera</span>
            <span className="text-[color:var(--jx-label-secondary)]">{cameraStatusText}</span>
          </div>
          <div className={`${detailRowClass} transition-colors duration-300`} style={commandFlash ? { background: 'color-mix(in srgb, var(--jx-green) 16%, transparent)' } : undefined}>
            <span>Last gesture</span>
            <span className="min-w-0 truncate font-medium" style={{ color: commandFlash ? 'var(--jx-green)' : 'var(--jx-label-secondary)' }}>
              {commandFlash || (gestureStatus.commandCandidate ? `${commandProgress}%` : gestureStatus.lastCommand || 'None')}
            </span>
          </div>
        </div>

        {gestureError && (
          <p aria-live="polite" className="mt-2 text-[12px] leading-4" style={{ color: 'var(--jx-red)' }}>{gestureError}</p>
        )}

        <details className="group mt-2">
          <summary className="flex cursor-pointer list-none items-center gap-1 rounded-[6px] py-1 text-[12px] font-medium text-[color:var(--jx-label-secondary)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] [&::-webkit-details-marker]:hidden">
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3 w-3 transition-transform group-open:rotate-90" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
            Diagnostics
          </summary>
          <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-[12px] text-[color:var(--jx-label-secondary)]">
            <dt>Landmarks</dt><dd className="text-right tabular-nums text-[color:var(--jx-label)]">{gestureStatus.landmarksTracked || 0}/21</dd>
            <dt>Frame p95</dt>
            <dd className="text-right tabular-nums" style={{ color: gestureStatus.p95ProcessingMs > 30 ? 'var(--jx-orange)' : 'var(--jx-label)' }}>{gestureStatus.p95ProcessingMs || 0}ms</dd>
            <dt>Gesture</dt><dd className="truncate text-right text-[color:var(--jx-label)]">{gestureStatus.gestureLabel || 'Idle'}</dd>
            <dt>State</dt><dd className="truncate text-right text-[color:var(--jx-label)]">{gestureStatus.phase} / {workerStatus}</dd>
          </dl>
          {(gestureStatus.message || gestureSessionId) && (
            <div className="mt-1 truncate text-[12px] text-[color:var(--jx-label-tertiary)]">
              {gestureStatus.message || `Session ${gestureSessionId.slice(0, 18)}`}
            </div>
          )}
        </details>
      </section>
    </>
  );
};
