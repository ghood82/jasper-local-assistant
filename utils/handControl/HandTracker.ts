/**
 * HandTracker - framework-agnostic hand gesture tracking.
 *
 * No React, no Three.js, no build-tool assumptions. Give it a <video> element,
 * call start(), then read tracker.state every frame from whatever render loop
 * you already have.
 *
 * Landmarker creation runs in workers/handLandmarker.worker.ts (module WASM).
 * This class owns the camera and the spec math via ingest()/build().
 */
import {
  HandFilter, DoubleTap, Poke,
  palmRoll, palmYaw, handSpan, isOpenPalm, isPalmUp,
  thumbIndex, thumbMiddle, isPointing, indexTip, scrubPosition,
} from "./gestures";

export type Hand = {
  /** normalised 0..1, origin top-left, mirrored so it feels like a mirror */
  x: number; y: number;
  /** depth proxy from hand span, 0 far .. 1 near */
  z: number;
  /** smoothed radians */
  roll: number; yaw: number;
  pinching: boolean;
  pinchDist: number;
  openPalm: boolean;
  palmUp: boolean;
  pointing: boolean;
  /** index fingertip in normalised screen space */
  tip: { x: number; y: number };
  /** true for ONE frame on a forward jab */
  poke: boolean;
  /** true for ONE frame on a thumb+middle double tap */
  doubleTap: boolean;
  /** thumb position along the index finger, 0..1, or null if not scrubbing */
  scrub: number | null;
  /** screen velocity per second */
  vx: number; vy: number;
  /** "Left" | "Right" as MediaPipe reports the real hand */
  label: string;
};

export type HandsState = {
  hands: Hand[];
  /** the hand that owns the current grab, held stable across frames */
  primary: Hand | null;
  bothPinching: boolean;
  /** distance between the two pinch points when bothPinching */
  spread: number;
  /** true for ONE frame on a flat-hand swipe */
  swipe: "none" | "left" | "right";
  /** a palm-up hand that is not the pointing hand */
  palette: Hand | null;
  pointer: Hand | null;
  present: boolean;
};

export type TrackerOptions = {
  /** where the vendored wasm folder is served from */
  wasmPath?: string;
  /** where the vendored .task model is served from */
  modelPath?: string;
  numHands?: number;
  /** normalised pinch thresholds. Hysteresis: ON to grab, OFF to release. */
  pinchOn?: number;
  pinchOff?: number;
  /** flat-hand swipe speed, screen widths per second */
  swipeSpeed?: number;
  /** if false, reuse video.srcObject instead of calling getUserMedia */
  ownCamera?: boolean;
  onError?: (e: Error) => void;
};

const EMPTY: HandsState = {
  hands: [], primary: null, bothPinching: false, spread: 0,
  swipe: "none", palette: null, pointer: null, present: false,
};

export const EMPTY_HANDS_STATE: HandsState = EMPTY;

/** Same 1.55 as public/barehands/stage.html toScreen — chest-front reach maps to overlay edges. */
export const HAND_REACH_GAIN = 1.55;
const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);
const reachGainNorm = (nx: number, ny: number) => ({
  x: clamp01(0.5 + (nx - 0.5) * HAND_REACH_GAIN),
  y: clamp01(0.5 + (ny - 0.5) * HAND_REACH_GAIN),
});

type ThrowSample = { x: number; y: number; t: number };

export class HandTracker {
  state: HandsState = EMPTY;
  ready = false;

  private worker: Worker | null = null;
  private video: HTMLVideoElement;
  private raf = 0;
  private stopped = false;
  private generation = 0;
  private cancelInitialization: (() => void) | null = null;
  private ownedCamera = false;
  private frameInFlight = false;
  private opts: Required<Omit<TrackerOptions, "onError" | "ownCamera">> & {
    ownCamera: boolean;
    onError?: (e: Error) => void;
  };

  private filters: Record<string, HandFilter> = {};
  private taps: Record<string, DoubleTap> = {};
  private pokes: Record<string, Poke> = {};
  private pinchMem: Record<string, boolean> = {};
  private prevPos: Record<string, { x: number; y: number }> = {};
  private throwBuf: Record<string, ThrowSample[]> = {};
  private primaryLabel: string | null = null;
  private swipeCooldown = 0;
  private lastT = performance.now();
  private lastVideoTime = -1;
  private lostFrames = 0;
  private lastPresentState: HandsState | null = null;

  constructor(video: HTMLVideoElement, options: TrackerOptions = {}) {
    this.video = video;
    this.opts = {
      wasmPath: options.wasmPath ?? "/barehands/mediapipe/wasm",
      modelPath: options.modelPath ?? "/barehands/models/hand_landmarker.task",
      numHands: options.numHands ?? 2,
      pinchOn: options.pinchOn ?? 0.42,
      pinchOff: options.pinchOff ?? 0.62,
      swipeSpeed: options.swipeSpeed ?? 1.5,
      ownCamera: options.ownCamera ?? true,
      onError: options.onError,
    };
  }

  /** Same-origin absolute URL so Electron's http://127.0.0.1:port root resolves. */
  private resolveAssetUrl(pathOrUrl: string): string {
    const trimmed = String(pathOrUrl || "").trim();
    if (!trimmed) return trimmed;
    if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, "");
    const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    if (typeof window !== "undefined" && window.location?.origin) {
      return new URL(normalized, `${window.location.origin}/`).href.replace(/\/+$/, "");
    }
    return normalized.replace(/\/+$/, "");
  }

  private attachWorker(): Promise<void> {
    if (typeof Worker === "undefined") {
      throw new Error("Hand landmarker worker is not available.");
    }
    const worker = new Worker(
      new URL("../../workers/handLandmarker.worker.ts", import.meta.url),
      { type: "module" },
    );
    this.worker = worker;

    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("Hand landmarker worker timed out creating the model."));
      }, 25000);

      this.cancelInitialization = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(new Error("Hand tracking start cancelled."));
      };
      worker.onerror = (event) => {
        const message = event.message || "Hand landmarker worker failed.";
        console.error("[jasper-hands] worker error", message);
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          reject(new Error(message));
          return;
        }
        this.opts.onError?.(new Error(message));
      };

      worker.onmessage = (event: MessageEvent<any>) => {
        const msg = event.data || {};
        if (msg.type === "ready") {
          console.info("[jasper-hands] landmarker created", msg.delegate || "CPU");
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve();
          }
          return;
        }
        if (msg.type === "error") {
          const message = String(msg.message || "Hand landmarker worker error.");
          console.error("[jasper-hands] landmarker failed", message);
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            reject(new Error(message));
            return;
          }
          this.frameInFlight = false;
          this.opts.onError?.(new Error(message));
          return;
        }
        if (msg.type === "result") {
          this.frameInFlight = false;
          const now = performance.now();
          const dt = Math.min(0.1, Math.max(1e-3, (now - this.lastT) / 1000));
          this.lastT = now;
          this.ingest({
            landmarks: msg.landmarks,
            handedness: msg.handedness,
            handednesses: msg.handednesses,
          }, dt, now);
        }
      };

      worker.postMessage({
        type: "init",
        wasmPath: this.resolveAssetUrl(this.opts.wasmPath),
        modelPath: this.resolveAssetUrl(this.opts.modelPath),
      });
    });
  }

  async start(): Promise<void> {
    this.stop();
    const generation = ++this.generation;
    try {
      this.stopped = false;
      this.frameInFlight = false;

      if (this.opts.ownCamera && !this.video.srcObject) {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 1280, height: 720, frameRate: { ideal: 60 }, facingMode: "user" },
        });
        if (this.stopped || generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
        this.video.srcObject = stream;
        this.ownedCamera = true;
      }
      await this.video.play();
      if (this.stopped || generation !== this.generation) return;
      await this.attachWorker();
      if (this.stopped || generation !== this.generation) return;

      this.ready = true;
      console.info("[jasper-hands] hands ready");
      this.tick();
    } catch (e) {
      if (generation !== this.generation) return;
      this.stop();
      const err = e as Error;
      console.error("[jasper-hands] start failed", err?.message || String(e));
      this.opts.onError?.(err);
    }
  }

  stop(): void {
    this.generation += 1;
    this.stopped = true;
    this.cancelInitialization?.();
    this.cancelInitialization = null;
    cancelAnimationFrame(this.raf);
    this.frameInFlight = false;
    if (this.worker) {
      try { this.worker.postMessage({ type: "close" }); } catch { /* ignore */ }
      this.worker.terminate();
      this.worker = null;
    }
    if (this.ownedCamera) {
      const s = this.video.srcObject as MediaStream | null;
      s?.getTracks().forEach((t) => t.stop());
      this.video.srcObject = null;
      this.ownedCamera = false;
    }
    this.ready = false;
    this.state = EMPTY;
    this.lostFrames = 0;
    this.lastPresentState = null;
  }

  /**
   * Spec §4.13: 6-frame ring buffer velocity.
   * velocity = (p_newest - p_oldest) / (t_newest - t_oldest)
   */
  getThrowVelocity(label: string): { vx: number; vy: number } {
    const buf = this.throwBuf[label];
    if (!buf || buf.length < 2) return { vx: 0, vy: 0 };
    const newest = buf[buf.length - 1];
    const oldest = buf[0];
    const dt = Math.max(1e-3, (newest.t - oldest.t) / 1000);
    return {
      vx: (newest.x - oldest.x) / dt,
      vy: (newest.y - oldest.y) / dt,
    };
  }

  /**
   * Public so an existing landmark worker can feed the same build() math
   * without a second landmarker. `res` matches MediaPipe detectForVideo.
   */
  ingest(res: { landmarks?: unknown; handedness?: unknown; handednesses?: unknown }, dt: number, now: number): HandsState {
    this.state = this.build(res, dt, now);
    return this.state;
  }

  private tick = () => {
    if (this.stopped || !this.worker) return;
    if (
      this.video.currentTime !== this.lastVideoTime
      && !this.frameInFlight
      && this.video.readyState >= 2
      && this.video.videoWidth > 0
    ) {
      this.lastVideoTime = this.video.currentTime;
      this.frameInFlight = true;
      const timestamp = performance.now();
      createImageBitmap(this.video).then((frame) => {
        if (this.stopped || !this.worker) {
          frame.close();
          this.frameInFlight = false;
          return;
        }
        this.worker.postMessage({ type: "frame", frame, timestamp }, [frame]);
      }).catch((error) => {
        this.frameInFlight = false;
        console.error("[jasper-hands] frame failed", error instanceof Error ? error.message : String(error));
      });
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  // Public build: same math as the spec. Adapter path calls this via ingest().
  build(res: any, dt: number, now: number): HandsState {
    const sets = res?.landmarks ?? [];
    if (!sets.length) {
      this.lostFrames += 1;
      if (this.lostFrames <= 6 && this.lastPresentState) {
        return this.lastPresentState;
      }
      Object.values(this.filters).forEach((f) => f.reset());
      this.pinchMem = {};
      this.prevPos = {};
      this.throwBuf = {};
      this.primaryLabel = null;
      this.lastPresentState = null;
      this.lostFrames = 0;
      return EMPTY;
    }
    this.lostFrames = 0;

    const hands: Hand[] = sets.map((lm: any[], i: number) => {
      const label: string = res?.handedness?.[i]?.[0]?.categoryName
        ?? res?.handednesses?.[i]?.[0]?.categoryName
        ?? `hand${i}`;
      if (!this.filters[label]) this.filters[label] = new HandFilter();
      if (!this.taps[label]) this.taps[label] = new DoubleTap();
      if (!this.pokes[label]) this.pokes[label] = new Poke();
      const f = this.filters[label];

      const thumb = lm[4], index = lm[8];
      const raw = reachGainNorm(1 - (thumb.x + index.x) / 2, (thumb.y + index.y) / 2);
      const x = f.x.filter(raw.x, dt);   // mirrored + reach-gain
      const y = f.y.filter(raw.y, dt);
      const span = handSpan(lm);
      const z = f.z.filter(Math.min(1, Math.max(0, (span - 0.12) / 0.18)), dt);
      const roll = f.roll.filter(-palmRoll(lm), dt);           // negated to match mirror
      const yaw = f.yaw.filter(palmYaw(lm), dt);

      const pinchDist = thumbIndex(lm);
      const was = this.pinchMem[label] ?? false;
      const pinching = was ? pinchDist < this.opts.pinchOff : pinchDist < this.opts.pinchOn;
      this.pinchMem[label] = pinching;

      const prev = this.prevPos[label];
      const vx = prev ? (x - prev.x) / dt : 0;
      const vy = prev ? (y - prev.y) / dt : 0;
      this.prevPos[label] = { x, y };

      const samples = this.throwBuf[label] || (this.throwBuf[label] = []);
      samples.push({ x, y, t: now });
      if (samples.length > 6) samples.shift();

      const tipRaw = indexTip(lm);
      return {
        x, y, z, roll, yaw, pinching, pinchDist,
        openPalm: isOpenPalm(lm),
        palmUp: isPalmUp(lm),
        pointing: isPointing(lm),
        tip: { x: tipRaw.x, y: tipRaw.y },
        poke: this.pokes[label].update(tipRaw.z, now, dt),
        doubleTap: this.taps[label].update(thumbMiddle(lm), now),
        scrub: scrubPosition(lm),
        vx, vy, label,
      };
    });

    const pinchers = hands.filter((h) => h.pinching);
    const bothPinching = pinchers.length >= 2;

    // Stable primary: keep the same hand driving while it stays pinched, so two
    // visible hands don't make the grabbed object jump between them.
    let primary: Hand | null = null;
    if (this.primaryLabel) {
      primary = pinchers.find((h) => h.label === this.primaryLabel) ?? null;
    }
    if (!primary) primary = pinchers[0] ?? null;
    if (primary) this.primaryLabel = primary.label;
    else {
      primary = hands.find((h) => h.label === this.primaryLabel) ?? hands[0] ?? null;
      this.primaryLabel = null;
    }

    const spread = bothPinching
      ? Math.hypot(pinchers[0].x - pinchers[1].x, pinchers[0].y - pinchers[1].y)
      : 0;

    let swipe: HandsState["swipe"] = "none";
    if (now > this.swipeCooldown && !pinchers.length) {
      const sw = hands.find((h) => h.openPalm && Math.abs(h.vx) > this.opts.swipeSpeed);
      if (sw) {
        swipe = sw.vx > 0 ? "right" : "left";
        this.swipeCooldown = now + 900;
      }
    }

    const pointer = hands.find((h) => h.pointing) ?? null;
    const palette = hands.find((h) => h.palmUp && h.label !== pointer?.label) ?? null;

    const next = { hands, primary, bothPinching, spread, swipe, palette, pointer, present: true };
    this.lastPresentState = next;
    return next;
  }
}
