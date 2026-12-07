import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RealisticEyeCSS, type JarvisOrbActivity, type RealisticEyeState } from './JarvisOrb';
import { JasperEye3D as ProfessionalJasperEye } from './JasperEye3D';
import { ProfessionalJasperEye as LegacyProfessionalJasperEye } from './ProfessionalJasperEye';
import { throwOntoGlass } from './AirGlassOverlay';
import { enqueueBoardCommand } from '../utils/barehands/boardBus';
import { executeLocalAgentAction } from '../utils/computerAgent';
import {
  getBoardStageMode,
  subscribeBoardStageMode,
  toggleBoardPortrait,
  toggleBoardRes,
  type BoardStageMode,
} from '../utils/barehands/stageQuery';
import {
  claimOverlayGrab,
  overlayGrabIs,
  releaseOverlayGrab,
} from '../utils/overlayGestureBus';
import { subscribeOverlayVoiceStatus, type OverlayVoiceStatus } from '../utils/overlayVoiceStatus';
import {
  DOUBLE_PINCH_MS,
  DWELL_OPEN_MS,
  DWELL_STILL_PX,
  EYE_MAX_SCALE,
  EYE_MIN_SCALE,
  ThrowBuffer,
  applyThrowDrag,
  cursorHand,
  getOverlayTracker,
  isBoardHolding,
  isRealFlick,
  screenFromHand,
} from '../utils/handControl/overlayHandControl';

const EYE_STORAGE_KEY = 'jasper.floatingEyePosition';
const EYE_SCALE_KEY = 'jasper.floatingEyeScale';
const BASE_EYE_SIZE = 200;
const MIN_SCALE = EYE_MIN_SCALE;
const MAX_SCALE = EYE_MAX_SCALE;

const activityCopy: Record<JarvisOrbActivity, string> = {
  error: 'Check Jasper',
  confused: 'Needs clarification',
  sleeping: 'Idle',
  listening: 'Listening',
  thinking: 'Thinking',
  working: 'Thinking',
  speaking: 'Speaking',
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const quitDesktopApp = () => {
  const desktop = (window as Window & { jasperDesktop?: { quit: () => Promise<unknown> } }).jasperDesktop;
  if (typeof desktop?.quit === 'function') {
    void desktop.quit();
  }
};

const readScale = () => {
  if (typeof window === 'undefined') return 1;
  try {
    const parsed = Number(window.localStorage.getItem(EYE_SCALE_KEY));
    if (Number.isFinite(parsed) && parsed > 0) return clamp(parsed, MIN_SCALE, MAX_SCALE);
  } catch {
    // Scale persistence is a convenience.
  }
  return 1;
};

const readPosition = (eyeSize: number) => {
  if (typeof window === 'undefined') return { x: 0, y: 0 };
  try {
    const parsed = JSON.parse(window.localStorage.getItem(EYE_STORAGE_KEY) || 'null');
    if (parsed && Number.isFinite(parsed.x) && Number.isFinite(parsed.y)) {
      return { x: parsed.x as number, y: parsed.y as number };
    }
  } catch {
    // Position persistence is a convenience.
  }
  return {
    x: Math.max(24, window.innerWidth - eyeSize - 36),
    y: Math.max(24, Math.round(window.innerHeight * 0.5 - eyeSize * 0.72)),
  };
};

const clampToViewport = (x: number, eyeSize: number) => {
  if (typeof window === 'undefined') return x;
  return Math.max(12, Math.min(x, window.innerWidth - eyeSize - 12));
};

const clampToViewportY = (y: number, eyeSize: number) => {
  if (typeof window === 'undefined') return y;
  return Math.max(12, Math.min(y, window.innerHeight - eyeSize - 96));
};

interface FloatingEyeOverlayProps {
  audioLevel: number;
  active: boolean;
  isProcessing: boolean;
  hasVisual: boolean;
  activity: JarvisOrbActivity;
  visible: boolean;
  glassVisible: boolean;
  onSummonDashboard: () => void;
  onOpenMemory: () => void;
  onToggleGlass: () => void;
}

export const FloatingEyeOverlay: React.FC<FloatingEyeOverlayProps> = ({
  audioLevel,
  active,
  isProcessing,
  hasVisual,
  activity,
  visible,
  glassVisible,
  onSummonDashboard,
  onOpenMemory,
  onToggleGlass,
}) => {
  // 3D eye first, then the dependency-free WebGL eye, then pure CSS.
  const [eyeRenderer, setEyeRenderer] = useState<'3d' | 'webgl' | 'css'>('3d');
  const [scale, setScale] = useState(readScale);
  const eyeSize = Math.round(BASE_EYE_SIZE * scale);
  const [position, setPosition] = useState(() => readPosition(Math.round(BASE_EYE_SIZE * readScale())));
  const [parked, setParked] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<OverlayVoiceStatus>({ kind: 'idle', text: '', at: 0 });
  const [stageMode, setStageMode] = useState<BoardStageMode>(getBoardStageMode);
  const [obsUrlOnCard, setObsUrlOnCard] = useState('');
  const positionRef = useRef(position);
  const scaleRef = useRef(scale);
  const parkedRef = useRef(parked);
  const eyeRef = useRef<HTMLElement | null>(null);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    moved: boolean;
  } | null>(null);
  const heldRef = useRef<{
    originX: number;
    originY: number;
    startX: number;
    startY: number;
    stillSince: number;
    opened: boolean;
    throwBuf: ThrowBuffer;
  } | null>(null);
  const twoHandScaleRef = useRef<{ spread0: number; scale0: number } | null>(null);
  const flightRef = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const lastPinchTapRef = useRef<number | null>(null);

  positionRef.current = position;
  scaleRef.current = scale;
  parkedRef.current = parked;

  const handleEyeUnavailable = useCallback(() => {
    setEyeRenderer('webgl');
  }, []);
  const handleCompatibilityEyeUnavailable = useCallback(() => {
    setEyeRenderer('css');
  }, []);
  const eyeActive = active || activity === 'listening' || activity === 'speaking';
  const eyeProcessing = isProcessing || activity === 'thinking' || activity === 'working';
  const eyeError = activity === 'error';
  const cssEyeState: RealisticEyeState = eyeError
    ? 'error'
    : eyeProcessing
      ? 'thinking'
      : activity === 'speaking'
        ? 'speaking'
        : eyeActive
          ? 'listening'
          : 'idle';

  useEffect(() => {
    try {
      window.localStorage.setItem(EYE_STORAGE_KEY, JSON.stringify(position));
      window.localStorage.setItem(EYE_SCALE_KEY, String(scale));
    } catch {
      // Ignore private-mode storage failures.
    }
  }, [position, scale]);

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: position.x,
      originY: position.y,
      moved: false,
    };
  }, [position.x, position.y]);

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 4) drag.moved = true;
    const size = Math.round(BASE_EYE_SIZE * scaleRef.current);
    setPosition({
      x: clampToViewport(drag.originX + dx, size),
      y: clampToViewportY(drag.originY + dy, size),
    });
  }, []);

  const onPointerUp = useCallback(() => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag && !drag.moved) onOpenMemory();
  }, [onOpenMemory]);

  const throwDemoNote = useCallback(() => {
    const now = new Date();
    throwOntoGlass({
      kind: 'note',
      title: 'Thrown onto glass',
      body: `Pinned from the floating eye at ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`,
    });
  }, []);

  const restoreEye = useCallback(() => {
    setParked(false);
    const size = Math.round(BASE_EYE_SIZE * scaleRef.current);
    setPosition({
      x: clampToViewport(positionRef.current.x, size),
      y: clampToViewportY(positionRef.current.y, size),
    });
  }, []);

  useEffect(() => {
    if (!visible) return undefined;

    const hitEye = (x: number, y: number) => {
      // Eye disc only — not the chip/buttons, not a 120px magnet pad.
      // Nearby board tiles must stay pinchable.
      const el = eyeRef.current;
      const rect = el?.getBoundingClientRect();
      if (!rect) return false;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const r = Math.min(rect.width, rect.height) * 0.34; // globe, not 200px disc / 120px pad
      return Math.hypot(x - cx, y - cy) <= r;
    };

    const postBoardEyeGrab = (held: boolean) => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe.jasper-barehands-frame');
      frame?.contentWindow?.postMessage({ type: 'jasper-eye-grab', held }, window.location.origin);
    };
    const takeEye = () => {
      if (!claimOverlayGrab('eye')) return false;
      postBoardEyeGrab(true);
      return true;
    };
    const dropEye = () => {
      releaseOverlayGrab('eye');
      postBoardEyeGrab(false);
    };

    let raf = 0;
    let lastT = performance.now();

    const loop = (now: number) => {
      const dt = Math.min(0.1, Math.max(1e-3, (now - lastT) / 1000));
      lastT = now;
      const size = Math.round(BASE_EYE_SIZE * scaleRef.current);
      const tracker = getOverlayTracker();
      const state = tracker?.state;
      const flight = flightRef.current;
      if (flight) {
        flight.x += flight.vx * dt;
        flight.y += flight.vy * dt;
        const dragged = applyThrowDrag(flight.vx, flight.vy, dt);
        flight.vx = dragged.vx;
        flight.vy = dragged.vy;
        setPosition({
          x: clampToViewport(flight.x, 56),
          y: clampToViewportY(flight.y, 56),
        });
        if (Math.hypot(flight.vx, flight.vy) < 80) {
          flightRef.current = null;
          throwDemoNote();
          setPosition({
            x: flight.vx >= 0 ? window.innerWidth - 72 : 16,
            y: clampToViewportY(flight.y, 56),
          });
          setParked(true);
        }
        raf = requestAnimationFrame(loop);
        return;
      }

      if (!state) {
        if (heldRef.current) {
          heldRef.current = null;
          dropEye();
        }
        raf = requestAnimationFrame(loop);
        return;
      }

      const hand = cursorHand(state);
      const px = hand ? screenFromHand(hand) : null;
      const pinching = Boolean(state.primary?.pinching);
      const held = heldRef.current;
      const cardOwns = overlayGrabIs('card') || isBoardHolding();

      if (cardOwns) {
        if (held) {
          heldRef.current = null;
          dropEye();
        }
        twoHandScaleRef.current = null;
        raf = requestAnimationFrame(loop);
        return;
      }

      if (state.swipe !== 'none' && px && hitEye(px.x, px.y) && !pinching) {
        onSummonDashboard();
      }

      if (state.bothPinching && (overlayGrabIs('eye') || (px && hitEye(px.x, px.y)))) {
        if (!overlayGrabIs('eye')) takeEye();
        if (!twoHandScaleRef.current) {
          twoHandScaleRef.current = {
            spread0: Math.max(1e-3, state.spread),
            scale0: scaleRef.current,
          };
        } else {
          const next = clamp(
            twoHandScaleRef.current.scale0 * (state.spread / twoHandScaleRef.current.spread0),
            MIN_SCALE,
            MAX_SCALE,
          );
          setScale(next);
        }
        raf = requestAnimationFrame(loop);
        return;
      }
      twoHandScaleRef.current = null;

      const grabbing = pinching;

      if (grabbing && px) {
        if (!held) {
          if (overlayGrabIs('card')) {
            raf = requestAnimationFrame(loop);
            return;
          }
          if (hitEye(px.x, px.y) && takeEye()) {
            const doubleOpen = Boolean(lastPinchTapRef.current && now - lastPinchTapRef.current <= DOUBLE_PINCH_MS);
            if (parkedRef.current) setParked(false);
            heldRef.current = {
              originX: positionRef.current.x,
              originY: positionRef.current.y,
              startX: px.x,
              startY: px.y,
              stillSince: now,
              opened: doubleOpen,
              throwBuf: new ThrowBuffer(),
            };
            heldRef.current.throwBuf.push(px.x, px.y, now);
            if (doubleOpen) {
              lastPinchTapRef.current = null;
              onSummonDashboard();
            }
          }
        } else if (overlayGrabIs('eye')) {
          held.throwBuf.push(px.x, px.y, now);
          const travel = Math.hypot(px.x - held.startX, px.y - held.startY);
          if (travel > DWELL_STILL_PX) held.stillSince = now;
          if (!held.opened && now - held.stillSince >= DWELL_OPEN_MS && travel <= DWELL_STILL_PX) {
            held.opened = true;
            onSummonDashboard();
          }
          setPosition({
            x: clampToViewport(held.originX + px.x - held.startX, size),
            y: clampToViewportY(held.originY + px.y - held.startY, size),
          });
        }
      } else if (held) {
        if (!hand || !px) {
          heldRef.current = null;
          dropEye();
        } else {
          held.throwBuf.push(px.x, px.y, now);
          const travel = held.throwBuf.travel();
          const vel = held.throwBuf.velocity();
          if (isRealFlick(vel.vx, vel.vy, travel)) {
            lastPinchTapRef.current = null;
            flightRef.current = {
              x: positionRef.current.x,
              y: positionRef.current.y,
              vx: vel.vx,
              vy: vel.vy,
            };
          } else {
            lastPinchTapRef.current = now;
          }
          heldRef.current = null;
          dropEye();
        }
      }

      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      heldRef.current = null;
      twoHandScaleRef.current = null;
      flightRef.current = null;
      lastPinchTapRef.current = null;
      dropEye();
    };
  }, [onSummonDashboard, throwDemoNote, visible]);

  useEffect(() => subscribeOverlayVoiceStatus(setVoiceStatus), []);
  useEffect(() => subscribeBoardStageMode(setStageMode), []);

  const postBoardKey = (key: string) => {
    const frame = document.querySelector<HTMLIFrameElement>('iframe.jasper-barehands-frame');
    frame?.contentWindow?.postMessage({ type: 'jasper-key', key }, window.location.origin);
  };

  const openObsRender = useCallback(() => {
    const desktop = (window as Window & {
      jasperDesktop?: { openObsRender?: () => Promise<unknown> };
    }).jasperDesktop;
    if (typeof desktop?.openObsRender !== 'function') {
      setObsUrlOnCard('Open the desktop evaluation to use the local render view.');
      return;
    }
    void desktop.openObsRender().then(() => setObsUrlOnCard('')).catch(() => {
      setObsUrlOnCard('The local render view could not open. Try again.');
    });
  }, []);

  const openClinic = useCallback(() => {
    postBoardKey('d');
    throwOntoGlass({
      kind: 'note',
      title: 'Gesture clinic',
      body: 'D = debug overlay (live pinch/claw/fps). P = hold ONE pose 4 seconds for min–median–max. Measure first, edit second. Open Sample → Field Guide → Gesture Tuning Clinic.',
    });
    enqueueBoardCommand({
      a: 'add_card',
      title: 'Clinic',
      body: 'Press D for telemetry, P to sample a pose for 4s. Full method: Sample orb → Field Guide → Gesture Tuning Clinic.',
    });
  }, []);

  if (!visible) return null;

  if (parked) {
    return (
      <div className="pointer-events-none fixed inset-0 z-[93] overflow-hidden">
        <div
          className="pointer-events-auto absolute flex flex-col items-start gap-1.5"
          style={{ left: position.x, top: position.y }}
        >
          <button
            ref={node => {
              eyeRef.current = node;
            }}
            type="button"
            onClick={restoreEye}
            className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
          >
            Jasper eye
          </button>
          <button
            type="button"
            onClick={onOpenMemory}
            className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
          >
            Memory
          </button>
          <button
            type="button"
            onClick={quitDesktopApp}
            className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
          >
            Quit
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-[93] overflow-hidden">
      <div
        className="pointer-events-none absolute"
        style={{ left: position.x, top: position.y, width: eyeSize }}
      >
        <div
          ref={eyeRef}
          role="img"
          aria-label={`Jasper eye, ${activityCopy[activity]}`}
          data-jasper-overlay-face="jasper-eye-3d"
          className="relative cursor-grab active:cursor-grabbing pointer-events-auto"
          style={{ width: eyeSize, height: eyeSize, background: 'transparent' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {eyeRenderer === '3d' ? (
            <ProfessionalJasperEye
              audioLevel={audioLevel}
              active={eyeActive}
              isProcessing={eyeProcessing}
              hasVisual={hasVisual}
              error={eyeError}
              className="h-full w-full"
              onUnavailable={handleEyeUnavailable}
            />
          ) : eyeRenderer === 'webgl' ? (
            <LegacyProfessionalJasperEye
              audioLevel={audioLevel}
              active={eyeActive}
              isProcessing={eyeProcessing}
              hasVisual={hasVisual}
              error={eyeError}
              className="h-full w-full"
              onUnavailable={handleCompatibilityEyeUnavailable}
            />
          ) : (
            <RealisticEyeCSS
              state={cssEyeState}
              voice={Math.min(1, audioLevel * 2.2)}
              pupil={cssEyeState === 'speaking' ? 0.32 : cssEyeState === 'thinking' ? 0.31 : cssEyeState === 'listening' ? 0.43 : 0.4}
            />
          )}
        </div>
        <div className="pointer-events-auto mt-3 flex flex-col items-center gap-1.5">
          <span className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/85 backdrop-blur-xl">
            {activityCopy[activity]}
          </span>
          {voiceStatus.text && voiceStatus.kind !== 'idle' && (
            <p
              aria-live="polite"
              className={`max-w-[220px] rounded-[12px] px-3 py-1.5 text-center text-[12px] leading-snug backdrop-blur-xl ${
                voiceStatus.kind === 'error'
                  ? 'bg-[#ff9f0a]/20 text-[#ffe2bd]'
                  : 'bg-black/55 text-white/85'
              }`}
            >
              {voiceStatus.text}
            </p>
          )}
          {/* A developer demo of pinning a note; not shown in the downloaded app. */}
          {(import.meta as any).env?.DEV && (
            <button
              type="button"
              onClick={throwDemoNote}
              className="rounded-full bg-white/90 px-3.5 py-1.5 text-[12px] font-semibold text-black shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition hover:bg-white active:scale-[0.97]"
            >
              Throw onto glass
            </button>
          )}
          <div className="flex max-w-[220px] flex-wrap justify-center gap-1.5">
            <button
              type="button"
              onClick={onToggleGlass}
              className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
            >
              {glassVisible ? 'Hide glass' : 'Show glass'}
            </button>
            <button
              type="button"
              onClick={onSummonDashboard}
              className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
            >
              Dashboard
            </button>
            <button
              type="button"
              onClick={onOpenMemory}
              className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
            >
              Memory
            </button>
            <button
              type="button"
              onClick={quitDesktopApp}
              className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
            >
              Quit
            </button>
          </div>
          <div className="flex max-w-[240px] flex-wrap justify-center gap-1.5">
            <button
              type="button"
              onClick={openObsRender}
              title="Open the authenticated local render view"
              className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
            >
              OBS
            </button>
            {obsUrlOnCard ? (
              <p className="max-w-[220px] break-all rounded-[8px] bg-black/55 px-2 py-1 text-[12px] leading-snug text-white/85">
                {obsUrlOnCard}
              </p>
            ) : null}
            <button
              type="button"
              onClick={openClinic}
              className="rounded-full bg-black/55 px-3 py-1 text-[12px] font-medium text-white/80 shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors hover:bg-black/70 hover:text-white"
            >
              Clinic
            </button>
            <button
              type="button"
              onClick={toggleBoardPortrait}
              className={`rounded-full px-3 py-1 text-[12px] font-medium shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors ${
                stageMode.portrait
                  ? 'bg-[#0a84ff] text-white'
                  : 'bg-black/55 text-white/80 hover:bg-black/70 hover:text-white'
              }`}
            >
              9:16
            </button>
            <button
              type="button"
              onClick={() => toggleBoardRes('3840x2160')}
              className={`rounded-full px-3 py-1 text-[12px] font-medium shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors ${
                stageMode.res === '3840x2160'
                  ? 'bg-[#0a84ff] text-white'
                  : 'bg-black/55 text-white/80 hover:bg-black/70 hover:text-white'
              }`}
            >
              4K
            </button>
            <button
              type="button"
              onClick={() => toggleBoardRes('1280x720')}
              className={`rounded-full px-3 py-1 text-[12px] font-medium shadow-[0_4px_16px_rgba(0,0,0,0.3)] backdrop-blur-xl transition-colors ${
                stageMode.res === '1280x720'
                  ? 'bg-[#0a84ff] text-white'
                  : 'bg-black/55 text-white/80 hover:bg-black/70 hover:text-white'
              }`}
            >
              720
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
