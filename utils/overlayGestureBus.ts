import type { GestureCommandEvent, GesturePointerEvent } from '../types';

export type OverlayScaleEvent = {
  active: boolean;
  mode: 'hands' | 'depth';
  distance: number;
  x: number;
  y: number;
  at: number;
};

export type OverlayGestureStatus = {
  active: boolean;
  tracking: boolean;
  phase: string;
  landmarksTracked: number;
  gestureLabel: string;
  workerStatus: string;
  error: string;
  cameraReady: boolean;
};

type PointerListener = (event: GesturePointerEvent) => void;
type CommandListener = (event: GestureCommandEvent) => void;
type ScaleListener = (event: OverlayScaleEvent) => void;
type StatusListener = (status: OverlayGestureStatus) => void;
type StartListener = () => void;

const pointerListeners = new Set<PointerListener>();
const commandListeners = new Set<CommandListener>();
const scaleListeners = new Set<ScaleListener>();
const statusListeners = new Set<StatusListener>();
const startListeners = new Set<StartListener>();

export const emptyOverlayGestureStatus = (): OverlayGestureStatus => ({
  active: false,
  tracking: false,
  phase: 'idle',
  landmarksTracked: 0,
  gestureLabel: 'Idle',
  workerStatus: 'idle',
  error: '',
  cameraReady: false,
});

let lastStatus: OverlayGestureStatus = emptyOverlayGestureStatus();

export function publishOverlayPointer(event: GesturePointerEvent) {
  pointerListeners.forEach(listener => listener(event));
}

export function publishOverlayCommand(event: GestureCommandEvent) {
  commandListeners.forEach(listener => listener(event));
}

export function publishOverlayScale(event: OverlayScaleEvent) {
  scaleListeners.forEach(listener => listener(event));
}

export function publishOverlayStatus(status: OverlayGestureStatus) {
  lastStatus = status;
  statusListeners.forEach(listener => listener(status));
}

export function requestOverlayGestureStart() {
  startListeners.forEach(listener => listener());
}

export function subscribeOverlayPointer(listener: PointerListener) {
  pointerListeners.add(listener);
  return () => {
    pointerListeners.delete(listener);
  };
}

export function subscribeOverlayCommand(listener: CommandListener) {
  commandListeners.add(listener);
  return () => {
    commandListeners.delete(listener);
  };
}

export function subscribeOverlayScale(listener: ScaleListener) {
  scaleListeners.add(listener);
  return () => {
    scaleListeners.delete(listener);
  };
}

export function subscribeOverlayStatus(listener: StatusListener) {
  listener(lastStatus);
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function subscribeOverlayStartRequest(listener: StartListener) {
  startListeners.add(listener);
  return () => {
    startListeners.delete(listener);
  };
}


export const OVERLAY_MAGNET_RADIUS_PX = 8;
export const OVERLAY_SCALE_DEADZONE = 0.08;
export const OVERLAY_SCALE_GAIN = 0.42;
export const OVERLAY_FLICK_SPEED_PX_MS = 0.35;
export const OVERLAY_FLICK_MIN_TRAVEL_PX = 32;
export const OVERLAY_HOLD_OPEN_MS = 1050;
export const OVERLAY_HOLD_OPEN_TRAVEL_PX = 22;

export function distanceToRect(
  x: number,
  y: number,
  rect: { left: number; right: number; top: number; bottom: number },
) {
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

export function magnetHitsRect(
  x: number,
  y: number,
  rect: { left: number; right: number; top: number; bottom: number },
  radius = OVERLAY_MAGNET_RADIUS_PX,
) {
  return distanceToRect(x, y, rect) <= radius;
}

export function dampedOverlayScale(
  startScale: number,
  startDistance: number,
  distance: number,
  min: number,
  max: number,
) {
  const ratio = distance / Math.max(0.04, startDistance);
  if (Math.abs(ratio - 1) < OVERLAY_SCALE_DEADZONE) return null;
  const next = startScale * (1 + (ratio - 1) * OVERLAY_SCALE_GAIN);
  return Math.min(max, Math.max(min, next));
}

export type OverlayGrabTarget = 'eye' | 'card';

let grabTarget: OverlayGrabTarget | null = null;
let grabId = '';

export function claimOverlayGrab(target: OverlayGrabTarget, id = '') {
  if (grabTarget && (grabTarget !== target || (id && grabId && grabId !== id))) return false;
  grabTarget = target;
  grabId = id;
  return true;
}

export function overlayGrabIs(target: OverlayGrabTarget, id?: string) {
  if (grabTarget !== target) return false;
  if (id !== undefined && grabId !== id) return false;
  return true;
}

export function releaseOverlayGrab(target?: OverlayGrabTarget) {
  if (target && grabTarget !== target) return;
  grabTarget = null;
  grabId = '';
}

export function currentOverlayGrab() {
  return grabTarget ? { target: grabTarget, id: grabId } : null;
}
