/**
 * Decides which animation frames the Jasper eye draws.
 *
 * Even pacing: a frame is due once 80% of the wanted interval has passed.
 * Frames only arrive on display refreshes, so a strict check that misses the
 * due time by a fraction of a millisecond would wait a whole extra refresh
 * and the eye would stutter between, say, 33 ms and 50 ms frames. With the
 * slack, a 30 fps limit draws every 2nd refresh at 60 Hz and every 4th at
 * 120 Hz, always evenly.
 *
 * Adaptive limit (optional): a draw that holds up the next frame shows what
 * drawing costs. The cost is measured on every drawn frame, from how much
 * later the next frame arrives than an undrawn one does, so it stays current
 * while the eye is limited. When drawing keeps costing more than a few
 * milliseconds (older Macs, software rendering), frames are spaced out so
 * drawing takes at most about a quarter of the time; when the cost drops, so
 * does the limit. A single hiccup (opening Orb mode, a busy moment in the app)
 * moves the median of recent costs very little, so it neither limits the eye
 * nor leaves it stuck at a low frame rate.
 */

/** Share of the wanted interval after which a frame counts as due. */
const DUE_SHARE = 0.8;
/** Recent draw costs kept; the limit follows their median. */
const COST_SAMPLES = 5;
/** Fewer samples than this say too little to limit anything. */
const MIN_COST_SAMPLES = 3;
/** A draw cheaper than this needs no limit. */
const CHEAP_DRAW_MS = 6;
/** Frames are spaced at least this many times the draw cost apart: drawing takes at most a quarter of the time. */
const DRAW_SHARE = 4;
const MAX_LIMIT_MS = 1000;
/** A gap this long is a tab switch or a sleeping display, not drawing cost. */
const IGNORED_GAP_MS = 2000;

export interface EyeFramePacerOptions {
  /** Space frames out when drawing is expensive. Default true. */
  adaptive?: boolean;
}

export class EyeFramePacer {
  /** Extra interval imposed by the adaptive limit, in ms; 0 when none. */
  limitMs = 0;

  private readonly adaptive: boolean;
  private lastTick = Number.NaN;
  private lastDraw = Number.NEGATIVE_INFINITY;
  private drewLast = false;
  /** How far apart frames arrive when nothing is drawn: the refresh interval plus any other work. */
  private idleFrameMs = 1000 / 60;
  private costs: number[] = [];

  constructor({ adaptive = true }: EyeFramePacerOptions = {}) {
    this.adaptive = adaptive;
  }

  /**
   * Call on every animation frame. `minimumFrameMs` is the caller's own limit
   * (for example 1000 / 30 while the eye is quiet). `measure` is false while
   * the eye can't be seen, so those frames don't feed the adaptive limit.
   * Returns true when this frame should draw.
   */
  shouldDraw(now: number, minimumFrameMs: number, measure = true): boolean {
    const delta = now - this.lastTick;
    this.lastTick = now;
    if (delta > 0 && delta <= IGNORED_GAP_MS) {
      if (!this.drewLast) {
        if (delta <= 50) this.idleFrameMs += (delta - this.idleFrameMs) * 0.1;
      } else if (this.adaptive && measure) {
        this.noteDrawCost(Math.max(0, delta - this.idleFrameMs));
      }
    }

    const wantedMs = Math.max(this.limitMs, minimumFrameMs);
    if (now - this.lastDraw < wantedMs * DUE_SHARE) {
      this.drewLast = false;
      return false;
    }
    this.lastDraw = now;
    this.drewLast = true;
    return true;
  }

  private noteDrawCost(cost: number) {
    this.costs.push(cost);
    if (this.costs.length > COST_SAMPLES) this.costs.shift();
    if (this.costs.length < MIN_COST_SAMPLES) return;
    const sorted = [...this.costs].sort((a, b) => a - b);
    const median = sorted[Math.floor((sorted.length - 1) / 2)];
    this.limitMs = median < CHEAP_DRAW_MS ? 0 : Math.min(MAX_LIMIT_MS, median * DRAW_SHARE);
  }
}
