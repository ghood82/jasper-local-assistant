/**
 * Overlay hand state for the floating eye.
 * The visible glass board owns the camera; ingestBoardHands mirrors its cursors
 * so the eye can still be grabbed without a second getUserMedia.
 */
import { HandTracker, EMPTY_HANDS_STATE, type Hand, type HandsState } from './HandTracker';

export type { Hand, HandsState };

export const DWELL_OPEN_MS = 650;
export const DWELL_STILL_PX = 22;
export const FLICK_SPEED_PX_S = 350;
export const FLICK_TRAVEL_PX = 32;
export const THROW_DRAG = 1.8;
export const ROTATION_SENSITIVITY = 2.2;
export const CARD_MIN_SCALE = 0.55;
export const CARD_MAX_SCALE = 2.4;
export const EYE_MIN_SCALE = 0.55;
export const EYE_MAX_SCALE = 2.2;

export type OverlayHandStatus = {
  ready: boolean;
  present: boolean;
  tracking: boolean;
  cameraReady: boolean;
  error: string;
  gestureLabel: string;
  landmarksTracked: number;
  pinching: boolean;
  bothPinching: boolean;
};

export type BoardCursor = {
  x: number;
  y: number;
  pinched?: boolean;
};

type TrackerLike = {
  ready: boolean;
  state: HandsState;
};

const emptyStatus = (): OverlayHandStatus => ({
  ready: false,
  present: false,
  tracking: false,
  cameraReady: false,
  error: '',
  gestureLabel: 'Idle',
  landmarksTracked: 0,
  pinching: false,
  bothPinching: false,
});

let tracker: HandTracker | null = null;
let boardTracker: TrackerLike | null = null;
let boardHolding = false;
let video: HTMLVideoElement | null = null;
let starting = false;
let lastError = '';
const statusListeners = new Set<(status: OverlayHandStatus) => void>();

const emitStatus = () => {
  const status = getOverlayHandStatus();
  statusListeners.forEach((listener) => listener(status));
};

const attachVideo = () => {
  if (video) return video;
  const el = document.createElement('video');
  el.playsInline = true;
  el.muted = true;
  el.autoplay = true;
  el.setAttribute('playsinline', 'true');
  el.style.position = 'fixed';
  el.style.width = '1px';
  el.style.height = '1px';
  el.style.opacity = '0';
  el.style.pointerEvents = 'none';
  el.setAttribute('aria-hidden', 'true');
  document.body.appendChild(el);
  video = el;
  return el;
};

const detachVideo = () => {
  if (!video) return;
  video.remove();
  video = null;
};

const activeTracker = (): TrackerLike | null => tracker || boardTracker;

export function ingestBoardHands(input: {
  cursors?: BoardCursor[];
  cameraReady?: boolean;
  error?: string;
  holding?: boolean;
}) {
  lastError = input.error || '';
  boardHolding = Boolean(input.holding);
  const cursors = input.cursors || [];
  const hands: Hand[] = cursors.map((cursor, index) => ({
    x: Number(cursor.x) || 0,
    y: Number(cursor.y) || 0,
    z: 0.5,
    roll: 0,
    yaw: 0,
    pinching: Boolean(cursor.pinched),
    pinchDist: cursor.pinched ? 0.2 : 0.8,
    openPalm: !cursor.pinched,
    palmUp: false,
    pointing: !cursor.pinched,
    tip: { x: Number(cursor.x) || 0, y: Number(cursor.y) || 0 },
    poke: false,
    doubleTap: false,
    scrub: null,
    vx: 0,
    vy: 0,
    label: index === 0 ? 'Right' : 'Left',
  }));
  const pinched = hands.filter(hand => hand.pinching);
  const both = pinched.length >= 2;
  const spread = both
    ? Math.hypot(pinched[0].x - pinched[1].x, pinched[0].y - pinched[1].y)
    : 0;
  boardTracker = {
    ready: Boolean(input.cameraReady),
    state: {
      hands,
      primary: pinched[0] || hands[0] || null,
      bothPinching: both,
      spread,
      swipe: 'none',
      palette: null,
      pointer: hands.find(hand => hand.pointing) || hands[0] || null,
      present: hands.length > 0,
    },
  };
  emitStatus();
}

export function isBoardHolding() {
  return boardHolding;
}

export function getOverlayTracker(): TrackerLike | null {
  return activeTracker();
}

export function getOverlayHandState(): HandsState {
  return activeTracker()?.state ?? EMPTY_HANDS_STATE;
}

export function getOverlayHandStatus(): OverlayHandStatus {
  const state = getOverlayHandState();
  const current = activeTracker();
  const primary = state.primary;
  const label = state.bothPinching
    ? 'Scale'
    : primary?.pinching
      ? 'Pinch'
      : primary?.openPalm
        ? 'Open palm'
        : primary?.pointing
          ? 'Point'
          : state.present
            ? 'Hand'
            : 'Idle';
  return {
    ready: Boolean(current?.ready),
    present: state.present,
    tracking: state.present,
    cameraReady: Boolean(current?.ready),
    error: lastError,
    gestureLabel: label,
    landmarksTracked: state.present ? 21 : 0,
    pinching: Boolean(primary?.pinching),
    bothPinching: state.bothPinching,
  };
}

export function subscribeOverlayHandStatus(listener: (status: OverlayHandStatus) => void) {
  listener(getOverlayHandStatus());
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export async function startOverlayHandControl(): Promise<void> {
  if (typeof document === 'undefined') return;
  if (!(import.meta as any).env?.JASPER_BAREHANDS_EVALUATION && !(window as any).__JASPER_RUNTIME_CONFIG__?.barehandsEvaluation) return;
  if (starting) {
    emitStatus();
    return;
  }
  if (tracker?.ready || boardTracker?.ready) {
    emitStatus();
    return;
  }
  if (tracker) {
    tracker.stop();
    tracker = null;
  }
  starting = true;
  lastError = '';
  emitStatus();
  try {
    const el = attachVideo();
    const next = new HandTracker(el, {
      wasmPath: '/barehands/mediapipe/wasm',
      modelPath: '/barehands/models/hand_landmarker.task',
      pinchOn: 0.42,
      pinchOff: 0.62,
      swipeSpeed: 1.5,
      ownCamera: true,
      onError: (error) => {
        lastError = error.message || String(error);
        emitStatus();
      },
    });
    tracker = next;
    await next.start();
    if (next.ready) {
      console.info('[jasper-hands] overlay start() succeeded');
    } else if (!lastError) {
      lastError = 'Hand tracking did not start. Allow the camera and try again.';
      console.error('[jasper-hands] overlay start() did not become ready', lastError);
    } else {
      console.error('[jasper-hands] overlay start() failed', lastError);
    }
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error);
  } finally {
    starting = false;
    emitStatus();
  }
}

export function stopOverlayHandControl(): void {
  starting = false;
  tracker?.stop();
  tracker = null;
  boardTracker = null;
  boardHolding = false;
  detachVideo();
  emitStatus();
}

export function screenFromHand(hand: Pick<Hand, 'x' | 'y'>) {
  // Reach-gain is applied once, upstream: board toScreen() and HandTracker.build().
  // Board ingest posts those already-gained screen fractions — do not gain again.
  const width = typeof window === 'undefined' ? 1 : window.innerWidth;
  const height = typeof window === 'undefined' ? 1 : window.innerHeight;
  return {
    x: hand.x * width,
    y: hand.y * height,
  };
}

export function cursorHand(state: HandsState): Hand | null {
  return state.primary || state.pointer || state.hands[0] || null;
}

export function unwrapRollDelta(delta: number) {
  let d = delta;
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Spec §4.13: 6-frame ring buffer of positions + timestamps. */
export class ThrowBuffer {
  private samples: { x: number; y: number; t: number }[] = [];

  push(x: number, y: number, t: number) {
    this.samples.push({ x, y, t });
    if (this.samples.length > 6) this.samples.shift();
  }

  velocity(): { vx: number; vy: number } {
    if (this.samples.length < 2) return { vx: 0, vy: 0 };
    const newest = this.samples[this.samples.length - 1];
    const oldest = this.samples[0];
    const dt = Math.max(1e-3, (newest.t - oldest.t) / 1000);
    return {
      vx: (newest.x - oldest.x) / dt,
      vy: (newest.y - oldest.y) / dt,
    };
  }

  /** Pixel travel across the 6-frame window (not from grab origin). */
  travel(): number {
    if (this.samples.length < 2) return 0;
    const newest = this.samples[this.samples.length - 1];
    const oldest = this.samples[0];
    return Math.hypot(newest.x - oldest.x, newest.y - oldest.y);
  }

  reset() {
    this.samples = [];
  }
}

/** Per-frame throw drag: velocity *= (1 - min(1, dt * 1.8)). */
export function applyThrowDrag(vx: number, vy: number, dt: number) {
  const k = 1 - Math.min(1, dt * THROW_DRAG);
  return { vx: vx * k, vy: vy * k };
}

export function isRealFlick(vx: number, vy: number, travel: number) {
  return Math.hypot(vx, vy) >= FLICK_SPEED_PX_S && travel >= FLICK_TRAVEL_PX;
}

export const DOUBLE_PINCH_MS = 500;

export type ThrowDirection = 'up' | 'down' | 'left' | 'right';

/** Dominant-axis throw from the 6-frame buffer. Screen y grows downward.
 *  Wide ~60° cones so a mostly-up or mostly-right casual flick still counts. */
export function classifyThrow(vx: number, vy: number): ThrowDirection {
  const ax = Math.abs(vx);
  const ay = Math.abs(vy);
  const upish = vy < 0 && ay >= ax * 0.55;
  const rightish = vx > 0 && ax >= ay * 0.55;
  if (upish && rightish) return ay >= ax ? 'up' : 'right';
  if (upish) return 'up';
  if (rightish) return 'right';
  if (ay >= ax) return vy < 0 ? 'up' : 'down';
  return vx >= 0 ? 'right' : 'left';
}

export { emptyStatus as emptyOverlayHandStatus };
