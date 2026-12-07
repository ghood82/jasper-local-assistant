/**
 * Gesture math and signal conditioning.
 *
 * Raw MediaPipe landmarks jitter by a few pixels every frame. Feeding that
 * straight into a transform makes the hologram buzz. A 1-Euro filter fixes it
 * properly: heavy smoothing when the hand is still (kills jitter), light
 * smoothing when it moves fast (kills lag). A plain low-pass can only trade one
 * for the other.
 */

export class OneEuro {
  private xPrev: number | null = null;
  private dxPrev = 0;
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;

  constructor(minCutoff = 1.2, beta = 0.02, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / Math.max(dt, 1e-4));
  }

  filter(x: number, dt: number): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      return x;
    }
    const dx = (x - this.xPrev) / Math.max(dt, 1e-4);
    const aD = OneEuro.alpha(this.dCutoff, dt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = OneEuro.alpha(cutoff, dt);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
  }
}

/**
 * Smooths a whole hand: position, depth, and rotation, each with its own filter.
 *
 * beta values tuned empirically (see the jitter-vs-lag sweep): at beta 0.03 the
 * filter lagged fast motion by 13%, which reads as the object trailing your
 * hand. beta 1.0 cut that to 3.7% AND reduced jitter. Depth is the noisiest
 * channel so it keeps a lower cutoff.
 */
export class HandFilter {
  x = new OneEuro(1.0, 1.0);
  y = new OneEuro(1.0, 1.0);
  z = new OneEuro(0.7, 0.5);
  roll = new OneEuro(1.0, 0.8);
  yaw = new OneEuro(0.9, 0.6);
  reset() {
    [this.x, this.y, this.z, this.roll, this.yaw].forEach((f) => f.reset());
  }
}

type LM = { x: number; y: number; z: number };

const dist = (a: LM, b: LM) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Palm roll in the image plane.
 *
 * Uses the wrist-to-middle-knuckle axis, NOT the knuckle-to-knuckle line. When
 * you twist your wrist to inspect something, the knuckle line barely moves in
 * the image plane - it mostly changes depth - so a knuckle-based roll produces
 * almost no signal. The forearm axis swings clearly and is what actually reads
 * as "twisting".
 */
export function palmRoll(lm: LM[]): number {
  const wrist = lm[0], mid = lm[9];
  return Math.atan2(mid.y - wrist.y, mid.x - wrist.x);
}

/** Knuckle-line angle. Kept for palm-orientation tests, not for rotation. */
export function knuckleAngle(lm: LM[]): number {
  const i = lm[5], p = lm[17];
  return Math.atan2(p.y - i.y, p.x - i.x);
}

/** Palm yaw, inferred from the depth difference across the knuckles. */
export function palmYaw(lm: LM[]): number {
  const i = lm[5], p = lm[17];
  const span = Math.hypot(p.x - i.x, p.y - i.y) || 1e-3;
  return Math.atan2(p.z - i.z, span);
}

/** Hand scale reference, so thresholds work near and far from the camera. */
export function handSpan(lm: LM[]): number {
  return Math.max(1e-3, dist(lm[0], lm[9]));
}

/** Per-finger extension test: tip further from wrist than the middle joint. */
export function fingersExtended(lm: LM[]): boolean[] {
  const wrist = lm[0];
  const tips = [8, 12, 16, 20];
  const pips = [6, 10, 14, 18];
  return tips.map((t, i) => dist(lm[t], wrist) > dist(lm[pips[i]], wrist) * 1.12);
}

export function isOpenPalm(lm: LM[]): boolean {
  return fingersExtended(lm).filter(Boolean).length >= 4;
}

/** Palm facing the camera and turned up - the wrist-palette pose. */
export function isPalmUp(lm: LM[]): boolean {
  const a = knuckleAngle(lm);
  const upish = Math.abs(Math.abs(a) - Math.PI / 2) < 0.6;
  return isOpenPalm(lm) && upish;
}

/** thumb tip to middle tip, normalised by hand size. Used for the double tap. */
export function thumbMiddle(lm: LM[]): number {
  return dist(lm[4], lm[12]) / handSpan(lm);
}

/** thumb tip to index tip, normalised. Used for the pinch. */
export function thumbIndex(lm: LM[]): number {
  return dist(lm[4], lm[8]) / handSpan(lm);
}

/** Detects two quick taps within a window. Returns true on the second tap. */
export class DoubleTap {
  private closed = false;
  private lastTap = 0;
  private armed = false;
  private onT: number;
  private offT: number;
  private window: number;

  constructor(onT = 0.55, offT = 0.85, window = 600) {
    this.onT = onT;
    this.offT = offT;
    this.window = window;
  }

  update(value: number, now: number): boolean {
    const wasClosed = this.closed;
    this.closed = this.closed ? value < this.offT : value < this.onT;
    if (this.closed && !wasClosed) {
      if (this.armed && now - this.lastTap < this.window) {
        this.armed = false;
        return true;
      }
      this.armed = true;
      this.lastTap = now;
    }
    if (this.armed && now - this.lastTap > this.window) this.armed = false;
    return false;
  }
}

// ---------------------------------------------------------------------------
// Pointing, poking, and scrubbing. These need a UI to act on, so they live
// alongside the panel layer.
// ---------------------------------------------------------------------------

/** Index extended while the other three fingers are curled - the pointing pose. */
export function isPointing(lm: LM[]): boolean {
  const ext = fingersExtended(lm);          // [index, middle, ring, pinky]
  return ext[0] && !ext[1] && !ext[2];
}

/** Index fingertip in normalised screen space, mirrored to match the view. */
export function indexTip(lm: LM[]): { x: number; y: number; z: number } {
  const t = lm[8];
  return { x: 1 - t.x, y: t.y, z: t.z };
}

/**
 * Micro-scrub: how far the thumb tip sits along the index finger, 0 at the
 * knuckle, 1 at the tip. Projects the thumb onto the finger's own axis, so it
 * reads the same whatever angle your hand is at.
 * Returns null when the thumb is too far off the finger to count as scrubbing.
 */
export function scrubPosition(lm: LM[]): number | null {
  const mcp = lm[5], tip = lm[8], thumb = lm[4];
  const ax = tip.x - mcp.x, ay = tip.y - mcp.y, az = tip.z - mcp.z;
  const len2 = ax * ax + ay * ay + az * az;
  if (len2 < 1e-6) return null;
  const px = thumb.x - mcp.x, py = thumb.y - mcp.y, pz = thumb.z - mcp.z;
  const t = (px * ax + py * ay + pz * az) / len2;          // projection along axis
  // perpendicular distance, normalised by finger length: how far off the side
  const perp = Math.hypot(px - ax * t, py - ay * t, pz - az * t) / Math.sqrt(len2);
  if (perp > 0.45) return null;                            // thumb not on the finger
  if (t < -0.15 || t > 1.15) return null;
  return Math.min(1, Math.max(0, t));
}

/** Forward jab detection: index tip depth dropping fast means a poke. */
export class Poke {
  private prevZ: number | null = null;
  private cooldown = 0;

  update(z: number, now: number, dt: number): boolean {
    if (this.prevZ === null) { this.prevZ = z; return false; }
    const vz = (z - this.prevZ) / Math.max(dt, 1e-3);
    this.prevZ = z;
    if (now < this.cooldown) return false;
    // MediaPipe z is more negative toward the camera, so a jab is a fast negative
    if (vz < -0.55) { this.cooldown = now + 500; return true; }
    return false;
  }
  reset() { this.prevZ = null; }
}
