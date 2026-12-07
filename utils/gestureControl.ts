import type {
  GestureCommandEvent,
  GestureCommandType,
  GestureMode,
  GesturePointerEvent,
  GesturePointerPhase,
  GestureState,
} from '../types';

export type HandLandmarkPoint = {
  x: number;
  y: number;
  z?: number;
};

export type GestureViewport = {
  width: number;
  height: number;
};

type GesturePoint = {
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
};

export type GestureInterpreterOptions = {
  mode?: GestureMode;
  mirrorX?: boolean;
  smoothing?: number;
  pinchStartDistance?: number;
  pinchReleaseDistance?: number;
  pinchFramesRequired?: number;
  releaseFramesRequired?: number;
  lostFramesRequired?: number;
  commandFramesRequired?: number;
};

export type GestureInterpreterUpdate = {
  state: GestureState;
  events: GesturePointerEvent[];
  commands: GestureCommandEvent[];
};

const HAND_LANDMARK_COUNT = 21;
const THUMB_IP = 3;
const THUMB_TIP = 4;
const INDEX_MCP = 5;
const INDEX_PIP = 6;
const INDEX_TIP = 8;
const MIDDLE_PIP = 10;
const MIDDLE_TIP = 12;
const RING_PIP = 14;
const RING_TIP = 16;
const PINKY_PIP = 18;
const PINKY_TIP = 20;
const DEFAULT_VIEWPORT: GestureViewport = { width: 1, height: 1 };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const distance = (a: HandLandmarkPoint, b: HandLandmarkPoint) => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z || 0) - (b.z || 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};

const percentile = (values: number[], rank: number) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = clamp(Math.ceil((rank / 100) * sorted.length) - 1, 0, sorted.length - 1);
  return sorted[index] || 0;
};

const nowIso = (at: number) => new Date(at || Date.now()).toISOString();

const gestureLabels: Record<GestureCommandType, string> = {
  open_palm: 'Open palm',
  closed_fist: 'Closed fist',
  thumb_up: 'Thumbs up',
  thumb_down: 'Thumbs down',
  victory: 'Victory',
};

export const hasTwentyOneLandmarks = (landmarks: HandLandmarkPoint[] | null | undefined) => (
  Array.isArray(landmarks) && landmarks.length === HAND_LANDMARK_COUNT
);

export const mapIndexFingerToViewport = (
  landmarks: HandLandmarkPoint[],
  viewport: GestureViewport = DEFAULT_VIEWPORT,
  mirrorX = true,
) => {
  const tip = landmarks[INDEX_TIP];
  const normalizedX = clamp(mirrorX ? 1 - tip.x : tip.x, 0, 1);
  const normalizedY = clamp(tip.y, 0, 1);
  return {
    normalizedX,
    normalizedY,
    x: Math.round(normalizedX * Math.max(1, viewport.width)),
    y: Math.round(normalizedY * Math.max(1, viewport.height)),
  };
};

export const classifyHandGesture = (
  landmarks: HandLandmarkPoint[] | null | undefined,
  options: Pick<GestureInterpreterOptions, 'pinchStartDistance' | 'pinchReleaseDistance'> = {},
) => {
  if (!hasTwentyOneLandmarks(landmarks)) {
    return {
      valid: false,
      landmarksTracked: Array.isArray(landmarks) ? landmarks.length : 0,
      isIndexExtended: false,
      isPinching: false,
      pinchDistance: Number.POSITIVE_INFINITY,
      gestureLabel: 'No hand',
      command: null as GestureCommandType | null,
      confidence: 0,
    };
  }

  const points = landmarks as HandLandmarkPoint[];
  const indexTip = points[INDEX_TIP];
  const indexPip = points[INDEX_PIP];
  const indexMcp = points[INDEX_MCP];
  const middleTip = points[MIDDLE_TIP];
  const middlePip = points[MIDDLE_PIP];
  const ringTip = points[RING_TIP];
  const ringPip = points[RING_PIP];
  const pinkyTip = points[PINKY_TIP];
  const pinkyPip = points[PINKY_PIP];
  const thumbTip = points[THUMB_TIP];
  const thumbIp = points[THUMB_IP];
  const pinchDistance = distance(indexTip, thumbTip);
  const isIndexExtended = indexTip.y < indexPip.y - 0.015 && indexTip.y < indexMcp.y - 0.03;
  const isMiddleExtended = middleTip.y < middlePip.y - 0.025;
  const isRingExtended = ringTip.y < ringPip.y - 0.025;
  const isPinkyExtended = pinkyTip.y < pinkyPip.y - 0.025;
  const isMiddleFolded = middleTip.y > middlePip.y - 0.005;
  const isRingFolded = ringTip.y > ringPip.y - 0.005;
  const isPinkyFolded = pinkyTip.y > pinkyPip.y - 0.005;
  const pinchStart = options.pinchStartDistance || 0.078;
  const pinchRelease = options.pinchReleaseDistance || 0.13;
  const isPinching = pinchDistance <= pinchStart;
  const thumbVerticalDelta = thumbIp.y - thumbTip.y;
  const thumbUp = thumbVerticalDelta > 0.075 && !isIndexExtended && isMiddleFolded && isRingFolded && isPinkyFolded;
  const thumbDown = thumbVerticalDelta < -0.075 && !isIndexExtended && isMiddleFolded && isRingFolded && isPinkyFolded;
  const openPalm = isIndexExtended && isMiddleExtended && isRingExtended && isPinkyExtended && pinchDistance >= pinchRelease && !isPinching;
  const victory = isIndexExtended && isMiddleExtended && isRingFolded && isPinkyFolded && !isPinching;
  const closedFist = !isIndexExtended && isMiddleFolded && isRingFolded && isPinkyFolded && !thumbUp && !thumbDown;

  let command: GestureCommandType | null = null;
  if (thumbUp) command = 'thumb_up';
  else if (thumbDown) command = 'thumb_down';
  else if (openPalm) command = 'open_palm';
  else if (victory) command = 'victory';
  else if (closedFist) command = 'closed_fist';

  const gestureLabel = command
    ? gestureLabels[command]
    : isPinching
      ? 'Pinch'
      : isIndexExtended
        ? 'Point'
        : 'Hand';

  return {
    valid: true,
    landmarksTracked: points.length,
    isIndexExtended,
    isPinching,
    pinchDistance,
    gestureLabel,
    command,
    confidence: command ? 0.82 : isIndexExtended ? 0.62 : 0.4,
  };
};

export class GestureInterpreter {
  private mode: GestureMode;
  private mirrorX: boolean;
  private smoothing: number;
  private pinchStartDistance: number;
  private pinchReleaseDistance: number;
  private pinchFramesRequired: number;
  private releaseFramesRequired: number;
  private lostFramesRequired: number;
  private commandFramesRequired: number;
  private pinchFrames = 0;
  private releaseFrames = 0;
  private lostFrames = 0;
  private commandFrames = 0;
  private commandCandidate: GestureCommandType | null = null;
  private commandFiredForCandidate = false;
  private lastCommand: GestureCommandType | null = null;
  private smoothedPoint: GesturePoint | null = null;
  private phase: GesturePointerPhase = 'idle';
  private processingSamples: number[] = [];
  private lastState: GestureState;

  constructor(options: GestureInterpreterOptions = {}) {
    this.mode = options.mode || 'in_app';
    this.mirrorX = options.mirrorX ?? true;
    this.smoothing = options.smoothing ?? 0.30;
    this.pinchStartDistance = options.pinchStartDistance || 0.078;
    this.pinchReleaseDistance = options.pinchReleaseDistance || 0.13;
    this.pinchFramesRequired = options.pinchFramesRequired || 2;
    this.releaseFramesRequired = options.releaseFramesRequired || 5;
    this.lostFramesRequired = options.lostFramesRequired || 8;
    this.commandFramesRequired = options.commandFramesRequired || 12;
    this.lastState = this.createState({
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
      at: Date.now(),
      message: 'Gesture control idle.',
    });
  }

  setMode(mode: GestureMode) {
    this.mode = mode;
    this.lastState = { ...this.lastState, mode, active: mode !== 'off' };
  }

  reset(mode = this.mode) {
    this.mode = mode;
    this.pinchFrames = 0;
    this.releaseFrames = 0;
    this.lostFrames = 0;
    this.commandFrames = 0;
    this.commandCandidate = null;
    this.commandFiredForCandidate = false;
    this.smoothedPoint = null;
    this.phase = 'idle';
    this.processingSamples = [];
    this.lastState = this.createState({
      active: mode !== 'off',
      tracking: false,
      phase: mode === 'off' ? 'idle' : 'lost',
      x: 0,
      y: 0,
      normalizedX: 0,
      normalizedY: 0,
      landmarksTracked: 0,
      isIndexExtended: false,
      isPinching: false,
      gestureLabel: mode === 'off' ? 'Idle' : 'Waiting',
      commandCandidate: null,
      commandProgress: 0,
      lastCommand: this.lastCommand,
      processingMs: 0,
      at: Date.now(),
      message: mode === 'off' ? 'Gesture control idle.' : 'Waiting for hand.',
    });
    return this.lastState;
  }

  update(
    landmarks: HandLandmarkPoint[] | null | undefined,
    viewport: GestureViewport,
    at = Date.now(),
    processingMs = 0,
  ): GestureInterpreterUpdate {
    this.recordProcessing(processingMs);

    if (this.mode === 'off') {
      this.lastState = this.createState({
        active: false,
        tracking: false,
        phase: 'idle',
        x: this.lastState.x,
        y: this.lastState.y,
        normalizedX: this.lastState.normalizedX,
        normalizedY: this.lastState.normalizedY,
        landmarksTracked: 0,
        isIndexExtended: false,
        isPinching: false,
        gestureLabel: 'Idle',
        commandCandidate: null,
        commandProgress: 0,
        lastCommand: this.lastCommand,
        processingMs,
        at,
        message: 'Gesture control idle.',
      });
      return { state: this.lastState, events: [], commands: [] };
    }

    const previousPhase = this.phase;
    const gesture = classifyHandGesture(landmarks, {
      pinchStartDistance: this.pinchStartDistance,
      pinchReleaseDistance: this.pinchReleaseDistance,
    });
    const events: GesturePointerEvent[] = [];
    const commands: GestureCommandEvent[] = [];

    if (!gesture.valid) {
      this.resetCommandCandidate();
      this.lostFrames += 1;
      this.pinchFrames = 0;
      this.releaseFrames = 0;
      if (this.lostFrames >= this.lostFramesRequired && this.phase !== 'lost') {
        this.phase = 'lost';
        events.push(this.event('lost', at));
      }
      this.lastState = this.createState({
        active: true,
        tracking: false,
        phase: this.phase,
        x: this.lastState.x,
        y: this.lastState.y,
        normalizedX: this.lastState.normalizedX,
        normalizedY: this.lastState.normalizedY,
        landmarksTracked: gesture.landmarksTracked,
        isIndexExtended: false,
        isPinching: false,
        gestureLabel: gesture.gestureLabel,
        commandCandidate: null,
        commandProgress: 0,
        lastCommand: this.lastCommand,
        processingMs,
        at,
        message: 'Hand lost; pointer frozen.',
      });
      return { state: this.lastState, events, commands };
    }

    const rawPoint = mapIndexFingerToViewport(landmarks as HandLandmarkPoint[], viewport, this.mirrorX);
    const point = this.smoothPoint(rawPoint);
    commands.push(...this.trackCommand(gesture.command, gesture.gestureLabel, gesture.confidence, at, point));

    const pinching = gesture.pinchDistance <= this.pinchStartDistance;
    const released = gesture.pinchDistance >= this.pinchReleaseDistance;
    const keepGrab = this.phase === 'grab' || pinching;

    if (!gesture.isIndexExtended && !keepGrab) {
      this.lostFrames = 0;
      this.pinchFrames = 0;
      this.releaseFrames = 0;
      this.phase = 'hover';
      this.lastState = this.createState({
        active: true,
        tracking: true,
        phase: this.phase,
        x: point.x,
        y: point.y,
        normalizedX: point.normalizedX,
        normalizedY: point.normalizedY,
        landmarksTracked: gesture.landmarksTracked,
        isIndexExtended: false,
        isPinching: gesture.isPinching,
        gestureLabel: gesture.gestureLabel,
        commandCandidate: this.commandCandidate,
        commandProgress: this.commandProgress(),
        lastCommand: this.lastCommand,
        processingMs,
        at,
        message: gesture.command
          ? `${gesture.gestureLabel} command ${commands.length ? 'sent' : 'holding'}.`
          : 'Hand visible; extend index finger to steer.',
      });
      return { state: this.lastState, events, commands };
    }

    this.lostFrames = 0;

    if (pinching) {
      this.pinchFrames += 1;
      this.releaseFrames = 0;
    } else if (released) {
      this.releaseFrames += 1;
      this.pinchFrames = 0;
    } else {
      this.pinchFrames = 0;
      this.releaseFrames = 0;
    }

    if (this.phase !== 'grab' && this.pinchFrames >= this.pinchFramesRequired) {
      this.phase = 'grab';
      events.push(this.event('down', at, point));
    } else if (this.phase === 'grab' && this.releaseFrames >= this.releaseFramesRequired) {
      this.phase = 'hover';
      events.push(this.event('up', at, point));
    } else {
      this.phase = 'hover';
      if (previousPhase === 'grab') this.phase = 'grab';
    }

    events.push(this.event('move', at, point));
    this.lastState = this.createState({
      active: true,
      tracking: true,
      phase: this.phase,
      x: point.x,
      y: point.y,
      normalizedX: point.normalizedX,
      normalizedY: point.normalizedY,
      landmarksTracked: gesture.landmarksTracked,
      isIndexExtended: gesture.isIndexExtended,
      isPinching: pinching,
      gestureLabel: gesture.gestureLabel,
      commandCandidate: this.commandCandidate,
      commandProgress: this.commandProgress(),
      lastCommand: this.lastCommand,
      processingMs,
      at,
      message: commands.length
        ? `${commands[0].label} command sent.`
        : this.phase === 'grab'
          ? 'Pinch grab active.'
          : gesture.command
            ? `${gesture.gestureLabel} command holding.`
            : 'Hover tracking.',
    });
    return { state: this.lastState, events, commands };
  }

  private smoothPoint(point: GesturePoint) {
    if (!this.smoothedPoint) {
      this.smoothedPoint = point;
      return point;
    }
    const alpha = clamp(this.smoothing, 0.05, 1);
    this.smoothedPoint = {
      x: this.smoothedPoint.x + (point.x - this.smoothedPoint.x) * alpha,
      y: this.smoothedPoint.y + (point.y - this.smoothedPoint.y) * alpha,
      normalizedX: this.smoothedPoint.normalizedX + (point.normalizedX - this.smoothedPoint.normalizedX) * alpha,
      normalizedY: this.smoothedPoint.normalizedY + (point.normalizedY - this.smoothedPoint.normalizedY) * alpha,
    };
    return this.smoothedPoint;
  }

  private resetCommandCandidate() {
    this.commandFrames = 0;
    this.commandCandidate = null;
    this.commandFiredForCandidate = false;
  }

  private commandProgress() {
    if (!this.commandCandidate) return 0;
    return clamp(this.commandFrames / this.commandFramesRequired, 0, 1);
  }

  private trackCommand(
    command: GestureCommandType | null,
    label: string,
    confidence: number,
    at: number,
    point: GesturePoint,
  ): GestureCommandEvent[] {
    if (!command) {
      this.resetCommandCandidate();
      return [];
    }

    if (this.commandCandidate !== command) {
      this.commandCandidate = command;
      this.commandFrames = 1;
      this.commandFiredForCandidate = false;
    } else {
      this.commandFrames += 1;
    }

    if (this.commandFrames < this.commandFramesRequired || this.commandFiredForCandidate) return [];

    this.commandFiredForCandidate = true;
    this.lastCommand = command;
    return [this.commandEvent(command, label, confidence, at, point)];
  }

  private recordProcessing(processingMs: number) {
    if (!Number.isFinite(processingMs) || processingMs < 0) return;
    this.processingSamples.push(processingMs);
    if (this.processingSamples.length > 90) this.processingSamples.shift();
  }

  private createState(args: Omit<GestureState, 'mode' | 'p95ProcessingMs' | 'updatedAt'> & { at: number }): GestureState {
    return {
      mode: this.mode,
      active: args.active,
      tracking: args.tracking,
      phase: args.phase,
      x: args.x,
      y: args.y,
      normalizedX: args.normalizedX,
      normalizedY: args.normalizedY,
      landmarksTracked: args.landmarksTracked,
      isIndexExtended: args.isIndexExtended,
      isPinching: args.isPinching,
      gestureLabel: args.gestureLabel,
      commandCandidate: args.commandCandidate ?? null,
      commandProgress: Math.round((args.commandProgress ?? 0) * 100) / 100,
      lastCommand: args.lastCommand ?? this.lastCommand,
      processingMs: Math.round(args.processingMs * 10) / 10,
      p95ProcessingMs: Math.round(percentile(this.processingSamples, 95) * 10) / 10,
      updatedAt: nowIso(args.at),
      message: args.message,
    };
  }

  private commandEvent(
    command: GestureCommandType,
    label: string,
    confidence: number,
    at: number,
    point: GesturePoint,
  ): GestureCommandEvent {
    return {
      command,
      label,
      mode: this.mode,
      confidence,
      x: point.x,
      y: point.y,
      normalizedX: point.normalizedX,
      normalizedY: point.normalizedY,
      at,
    };
  }

  private event(
    type: GesturePointerEvent['type'],
    at: number,
    point = this.smoothedPoint || {
      x: this.lastState.x,
      y: this.lastState.y,
      normalizedX: this.lastState.normalizedX,
      normalizedY: this.lastState.normalizedY,
    },
  ): GesturePointerEvent {
    return {
      type,
      mode: this.mode,
      x: point.x,
      y: point.y,
      normalizedX: point.normalizedX,
      normalizedY: point.normalizedY,
      phase: this.phase,
      at,
    };
  }
}
