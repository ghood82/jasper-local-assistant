/**
 * How Jasper's eye moves. Shared by both WebGL renderers (JasperEye3D and the
 * flat ProfessionalJasperEye). It has no React, DOM or WebGL in it, so it can
 * be driven by a scripted clock in tests.
 */

import { SPEAKING_LEVEL } from '../utils/voiceMeter.ts';

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const TAU = Math.PI * 2;

// ~230 ms: long enough to read as a real blink, short enough to stay snappy.
const BLINK_CLOSE = 0.07;
const BLINK_HOLD = 0.05;
const BLINK_OPEN = 0.11;

/** 0 = open, 1 = closed. */
export function eyeBlinkEnvelope(p: number): number {
  if (p < BLINK_CLOSE) {
    const x = p / BLINK_CLOSE;
    return x * x * (3 - 2 * x);
  }
  if (p < BLINK_CLOSE + BLINK_HOLD) return 1;
  const x = (p - BLINK_CLOSE - BLINK_HOLD) / BLINK_OPEN;
  if (x >= 1) return 0;
  return 1 - x * x * (3 - 2 * x);
}
export const EYE_BLINK_TOTAL = BLINK_CLOSE + BLINK_HOLD + BLINK_OPEN;

/** Largest iris travel, in eye radii (~20% of the iris radius). */
const GAZE_TRAVEL = 0.125;

/**
 * What Jasper is doing. Each mood gives the eye its own body language:
 * - sleeping:  dim, half-lidded, slow drowsy drift, slow heavy blinks.
 * - listening: wide pupil, eye settles on you, calm attentive micro-moves.
 * - thinking:  glances up and aside, quick "reading" flicks, a radar sweep
 *              circles the rings, rings turn faster.
 * - working:   focused squint, small pupil, orange arcs spin like a loader
 *              and the tick ring chases like a progress bar.
 * - speaking:  the corona, pupil and rings pulse with each syllable.
 * - confused:  looks up and to the side with a puzzled wobble and a squint.
 * - error:     red tint and a quick "no" shake.
 * Hearing "Hey Jasper" (wake) makes the eye pop wide with a double blink.
 */
export type EyeMood = 'sleeping' | 'listening' | 'thinking' | 'working' | 'speaking' | 'confused' | 'error';

/* -------------------------------------------------------------------------- */
/* Loudness envelope                                                          */
/* -------------------------------------------------------------------------- */

/** Loudest level assumed before any sound has been heard. */
const PEAK_START = 0.25;
/** The loudest recent sound is never treated as quieter than this above the gate. */
const PEAK_FLOOR = 0.1;

/**
 * Turns a raw loudness reading into a 0..1 pulse that follows each syllable,
 * and reports when a stretch of talking starts and stops.
 *
 * The pulse is levelled against the loudest recent sound, so a quiet voice and
 * a loud one both use the full range whatever scale the source reports in.
 */
export class LoudnessEnvelope {
  /** 0..1; rises and falls with each syllable. */
  pulse = 0;
  /** True from the first sound until `hold` seconds of silence. */
  talking = false;
  /** True for the one update in which talking began. */
  started = false;
  /** True for the one update in which talking ended. */
  stopped = false;
  /** Seconds of silence before the talking that just started. */
  quietFor = Infinity;
  /** Seconds the talking that just ended lasted. */
  talkedFor = 0;
  /**
   * Above 0 for the one update in which a syllable peaks clearly louder than
   * the syllables around it: 0.25 at a quarter louder, 1 at twice as loud.
   */
  stress = 0;

  private gate: number;
  private hold: number;
  private level = 0;
  private peak = PEAK_START;
  /** Highest level since the last dip: the syllable now forming. */
  private crest = 0;
  /** Lowest level since the last syllable was counted. */
  private trough = 0;
  /** False from a syllable's peak until the level has dipped and risen again. */
  private rising = true;
  /** Usual height of recent syllables above the gate. */
  private typical = 0;
  private startedAt = 0;
  private lastSoundAt = -Infinity;
  private lastStressAt = -Infinity;

  /**
   * @param gate readings at or below this are silence
   * @param hold seconds of silence that end a stretch of talking
   */
  constructor(gate: number, hold: number) {
    this.gate = gate;
    this.hold = hold;
  }

  update(raw: number, t: number, dt: number) {
    const input = Number.isFinite(raw) ? clamp01(raw) : 0;
    const ease = (rate: number) => 1 - Math.exp(-dt * rate);

    // Quick up, a little slower down: rides each syllable without flickering
    // between meter readings.
    this.level += (input - this.level) * ease(input > this.level ? 45 : 16);

    const sounding = this.level > this.gate;
    if (sounding) {
      // Follow the loudest recent sound up quickly and forget it over a few
      // seconds, so a quieter voice is levelled within a sentence.
      if (this.level > this.peak) this.peak += (this.level - this.peak) * ease(12);
      else this.peak *= Math.exp(-dt * 0.28);
    }
    const top = Math.max(this.peak, this.gate + PEAK_FLOOR);
    const level = clamp01((this.level - this.gate) / (top - this.gate));
    // A little extra contrast, so the dips between syllables read clearly.
    this.pulse = Math.pow(level, 1.3);

    this.started = false;
    this.stopped = false;
    this.stress = 0;
    if (sounding) {
      if (!this.talking) {
        this.talking = true;
        this.started = true;
        this.quietFor = t - this.lastSoundAt;
        this.startedAt = t;
      }
      this.lastSoundAt = t;
    } else if (this.talking && t - this.lastSoundAt > this.hold) {
      this.talking = false;
      this.stopped = true;
      this.talkedFor = this.lastSoundAt - this.startedAt;
    }

    // Count syllables: each is a rise to a crest followed by a clear dip. One
    // that crests well above the usual height is a stressed word.
    if (this.rising) {
      this.crest = Math.max(this.crest, this.level);
      if (this.crest > this.gate && this.level < this.crest * 0.8) {
        const height = this.crest - this.gate;
        if (this.typical > 0 && height > this.typical * 1.25 && t - this.lastStressAt > 0.45) {
          this.lastStressAt = t;
          this.stress = clamp01(height / this.typical - 1);
        }
        this.typical = this.typical > 0 ? this.typical + (height - this.typical) * 0.3 : height;
        this.rising = false;
        this.trough = this.level;
      }
    } else {
      this.trough = Math.min(this.trough, this.level);
      if (this.level > this.trough * 1.2 + 0.005) {
        this.rising = true;
        this.crest = this.level;
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Behaviour                                                                  */
/* -------------------------------------------------------------------------- */

export interface EyeBehaviorState {
  /** Jasper's own voice loudness, 0..1, as measured (not smoothed). */
  audio: number;
  /** Microphone loudness, 0..1, as measured. Omit when no microphone is live. */
  mic?: number;
  active: boolean;
  processing: boolean;
  visual: boolean;
  error: boolean;
  reducedMotion: boolean;
  mood?: EyeMood;
}

/** Seconds the pupil stays wide before the first word of a new sentence. */
const INTAKE_SECONDS = 0.13;
const NOD_SECONDS = 0.42;
const RIPPLE_SECONDS = 0.5;
/** The HUD bands a ripple crosses, in eye radii. */
const RIPPLE_INNER = 0.7;
const RIPPLE_OUTER = 1.0;

type Fidget = 'look' | 'stretch' | 'sleepy';

/**
 * Motion shared by both WebGL renderers.
 *
 * Always on: randomised blinks every 3.5–7 s, glances every 1.5–4 s
 * (following the pointer while it moves, with a blink on the big jumps), a
 * tiny drift, slow breathing, a ring rotation clock and the per-mood
 * behaviour described on EyeMood.
 *
 * With Jasper's voice: the corona flares and the pupil tightens on each
 * syllable, the rings push outward a beat later, stressed words widen the eye
 * and send a ripple out through the rings, the pupil opens for an instant
 * before a new sentence, and a blink and a small exhale close it.
 *
 * With your voice: the rings draw inward and ripple toward the pupil, the eye
 * nods when you finish, and it yields (blink, wide pupil, eyes on you) when
 * you cut in.
 *
 * Left alone, it occasionally looks around, stretches or blinks slowly.
 *
 * With reduced motion all of that stops; only slow pupil and brightness
 * changes remain.
 */
export class EyeBehavior {
  blink = 0;
  gazeX = 0;
  gazeY = 0;
  /** Pupil radius as a share of the iris, including the fast voice response. */
  pupil = 0.44;
  speak = 0;
  listen = 0;
  process = 0;
  /** 0 calm .. 1 speaking or thinking. Brightens the glow. */
  energy = 0;
  /** Smoothed error tint 0..1. */
  errorAmt = 0;
  /** Ring rotation clock in seconds; frozen under reduced motion. */
  spin = 0;
  /** Orange-arc rotation in turns. */
  arcSpin = 0;
  /** Eye scale (wake pop, stressed words, breathing). */
  zoom = 1;
  /** Thinking radar sweep 0..1. */
  scan = 0;
  /** Working loader 0..1. */
  work = 0;
  /** Sleep dimming 0..1. */
  dim = 0;
  /** Jasper's voice, syllable by syllable, 0..1. Flares the corona and arcs. */
  flare = 0;
  /**
   * The same pulse a beat later, pushing the rings outward (0..1). Goes
   * negative, to about -0.6, while the eye hears you: the rings draw inward.
   */
  ring = 0;
  /** How strongly the eye is hearing you, 0..1. */
  hear = 0;
  /** Two ripples of light crossing the rings: radius, strength, radius, strength. */
  ripples: [number, number, number, number] = [0, 0, 0, 0];

  private voice = new LoudnessEnvelope(SPEAKING_LEVEL, 0.45);
  private ears = new LoudnessEnvelope(0.06, 0.6);
  private now = 0;
  private pupilBase = 0.44;
  private lid = 0;
  private lidBump = 0;
  private blinking = false;
  private blinkPhase = 0;
  private blinkRate = 1;
  private nextBlinkAt = 1.4 + Math.random() * 2;
  private lastBlinkAt = -Infinity;
  private pendingDouble = false;
  private targetX = 0;
  private targetY = 0;
  private nextSaccadeAt = 0.8 + Math.random() * 1.2;
  private pointerX = 0;
  private pointerY = 0;
  private pointerAt = -Infinity;
  private driftX = 0;
  private driftY = 0;
  private shakeX = 0;
  private shakeUntil = -Infinity;
  private nodAt = -Infinity;
  private nodY = 0;
  private popVel = 0;
  private wakeRequested = false;
  private yieldRequested = false;
  private glanceRequest: { x: number; y: number } | null = null;
  private lastGlanceAt = -Infinity;
  private lastVoiceAt = -Infinity;
  private intake = 0;
  private intakeUntil = -Infinity;
  private intakePop = false;
  private surprise = 0;
  private breathPhase = Math.random() * TAU;
  private rippleSlots = [
    { at: -Infinity, outward: true, strength: 0 },
    { at: -Infinity, outward: true, strength: 0 },
  ];
  private nextRipple = 0;
  private fidget: Fidget | null = null;
  private fidgetAt = 0;
  private fidgetSide = 1;
  private nextFidgetAt = 12 + Math.random() * 14;
  private spinKick = 0;
  private lastMood: EyeMood | null = null;

  blinkNow() {
    if (this.blinking) return;
    this.startBlink(1, false);
  }

  /** "Hey Jasper": pop wide with a happy double blink. */
  wake() {
    this.wakeRequested = true;
  }

  /** You cut in while Jasper was talking: blink, widen and look at you. */
  yieldTurn() {
    this.yieldRequested = true;
  }

  /**
   * Look briefly toward something that just appeared (x right, y up, each
   * -1..1), then carry on. Ignored if the eye glanced a moment ago.
   */
  glanceAt(x: number, y: number) {
    this.glanceRequest = { x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)) };
  }

  lookAt(x: number, y: number, t: number) {
    this.pointerX = Math.max(-1, Math.min(1, x));
    this.pointerY = Math.max(-1, Math.min(1, y));
    this.pointerAt = t;
  }

  private startBlink(rate: number, double: boolean) {
    this.blinking = true;
    this.blinkPhase = 0;
    this.blinkRate = rate;
    this.pendingDouble = double;
    this.lastBlinkAt = this.now;
  }

  /** Aim the gaze somewhere new; a big jump usually comes with a blink. */
  private retarget(x: number, y: number) {
    const jump = Math.hypot(x - this.gazeX, y - this.gazeY);
    this.targetX = x;
    this.targetY = y;
    if (jump > 0.75 && !this.blinking && this.now - this.lastBlinkAt > 1.5 && Math.random() < 0.6) {
      this.startBlink(1.15, false);
    }
  }

  private addRipple(outward: boolean, strength: number) {
    const slot = this.rippleSlots[this.nextRipple];
    this.nextRipple = (this.nextRipple + 1) % this.rippleSlots.length;
    slot.at = this.now;
    slot.outward = outward;
    slot.strength = strength;
  }

  private clearRipples() {
    for (const slot of this.rippleSlots) slot.at = -Infinity;
    this.ripples[0] = this.ripples[1] = this.ripples[2] = this.ripples[3] = 0;
  }

  update(t: number, dt: number, state: EyeBehaviorState) {
    const ease = (rate: number) => 1 - Math.exp(-dt * rate);
    this.now = t;
    this.voice.update(state.audio, t, dt);
    this.ears.update(state.active ? state.mic ?? 0 : 0, t, dt);
    if (this.voice.talking) this.lastVoiceAt = t;

    let mood: EyeMood = state.mood
      ?? (state.error ? 'error'
        : state.processing ? 'thinking'
          : this.voice.talking ? 'speaking'
            : state.active ? 'listening'
              : 'sleeping');
    // Callers judge "speaking" frame by frame, so they report "listening" in
    // the gaps between words. Hold it until Jasper has actually stopped.
    if ((mood === 'listening' || mood === 'sleeping') && this.voice.talking) mood = 'speaking';
    const is = (m: EyeMood) => (mood === m ? 1 : 0);

    const speakTarget = this.voice.talking ? 1 : 0;
    this.speak += (speakTarget - this.speak) * ease(speakTarget > this.speak ? 10 : 3);
    this.listen += ((state.active || mood === 'listening' ? 1 : 0) - this.listen) * ease(4);
    // Jasper's own voice can leak into the microphone, so it only "hears"
    // while it is not the one talking.
    const hearTarget = this.ears.pulse * (1 - this.speak);
    this.hear += (hearTarget - this.hear) * ease(hearTarget > this.hear ? 20 : 7);
    const busy = state.processing || mood === 'thinking' || mood === 'working';
    this.process += ((busy ? 1 : 0) - this.process) * ease(4);
    const energy = clamp01(Math.max(
      this.speak, this.process * 0.85, this.listen * 0.3 + this.hear * 0.25, is('confused') * 0.4,
    ));
    this.energy += (energy - this.energy) * ease(3);
    this.errorAmt += ((state.error || mood === 'error' ? 1 : 0) - this.errorAmt) * ease(4);
    this.scan += (is('thinking') - this.scan) * ease(3);
    this.work += (is('working') - this.work) * ease(3);
    const sleepy = mood === 'sleeping' && !state.active ? 1 : 0;
    this.dim += (sleepy - this.dim) * ease(sleepy ? 0.8 : 4);

    // Resting lid: drowsy when asleep, a focused squint when working, a
    // puzzled squint when confused.
    this.lidBump += (0 - this.lidBump) * ease(1.6);
    const lidTarget = sleepy * 0.42 + is('working') * 0.14 + is('confused') * 0.2 + this.lidBump * 0.24;
    this.lid += (lidTarget - this.lid) * ease(sleepy ? 1.2 : 5);

    // Resting pupil: wide and receptive while listening, narrow and focused
    // while speaking, thinking or working. The voice moves it further below.
    let pupil = 0.44 + this.listen * 0.06 + sleepy * 0.03;
    pupil -= this.speak * 0.07;
    pupil -= this.scan * 0.06 + this.work * 0.1;
    if (state.visual) pupil -= 0.04;
    pupil = Math.max(0.26, Math.min(0.54, pupil));
    this.pupilBase += (pupil - this.pupilBase) * ease(state.reducedMotion ? 1.2 : 2.6);

    if (mood === 'error' && this.lastMood !== 'error') this.shakeUntil = t + 0.7;
    if (mood !== this.lastMood && (mood === 'listening' || mood === 'speaking') && this.lastMood === 'sleeping') {
      this.wakeRequested = true;
    }
    this.lastMood = mood;

    if (state.reducedMotion) {
      this.blink = this.lid;
      this.blinking = false;
      this.wakeRequested = false;
      this.yieldRequested = false;
      this.glanceRequest = null;
      this.fidget = null;
      this.driftX = 0;
      this.driftY = 0;
      this.shakeX = 0;
      this.nodY = 0;
      this.nodAt = -Infinity;
      this.intake = 0;
      this.intakeUntil = -Infinity;
      this.intakePop = false;
      this.surprise = 0;
      this.spinKick = 0;
      this.popVel = 0;
      this.zoom = 1;
      this.clearRipples();
      // A steady glow while speaking instead of a pulse.
      this.flare += (this.speak * 0.45 - this.flare) * ease(2);
      this.ring += (this.speak * 0.35 - this.ring) * ease(2);
      this.pupil = this.pupilBase;
      this.gazeX += (0 - this.gazeX) * ease(2);
      this.gazeY += (0 - this.gazeY) * ease(2);
      return;
    }

    /* ---- voice: Jasper speaking ---------------------------------------- */

    // A new sentence opens with a small intake: the pupil widens and the
    // flare waits a beat, then the first word pops.
    if (this.voice.started && this.voice.quietFor > 0.6) {
      this.intakeUntil = t + INTAKE_SECONDS;
      this.intakePop = true;
    }
    const intaking = t < this.intakeUntil;
    this.intake += ((intaking ? 1 : 0) - this.intake) * ease(intaking ? 40 : 22);
    if (!intaking && this.intakePop) {
      this.intakePop = false;
      this.popVel += 0.45;
      this.addRipple(true, 0.7);
    }
    this.flare = this.voice.pulse * (1 - this.intake);

    // A stressed word widens the eye and sends a ripple out through the rings.
    if (this.voice.stress > 0 && !intaking && !this.intakePop) {
      this.popVel += 0.2 + this.voice.stress * 0.35;
      this.addRipple(true, 0.5 + this.voice.stress * 0.5);
    }

    // End of a sentence: a blink, a small exhale, and the eyes come back to you.
    if (this.voice.stopped && this.voice.talkedFor > 0.8) {
      if (!this.blinking && t - this.lastBlinkAt > 1.2) this.startBlink(0.9, false);
      this.popVel -= 0.4;
      this.targetX = (Math.random() - 0.5) * 0.15;
      this.targetY = (Math.random() - 0.5) * 0.1;
      this.nextSaccadeAt = t + 0.9 + Math.random() * 0.6;
    }

    /* ---- voice: hearing you -------------------------------------------- */

    if (this.speak < 0.3) {
      if (this.ears.started) {
        // You started talking: eyes on you.
        this.targetX = (Math.random() - 0.5) * 0.12;
        this.targetY = (Math.random() - 0.5) * 0.1;
        this.nextSaccadeAt = t + 1.2 + Math.random();
        this.addRipple(false, 0.55);
      } else if (this.ears.stress > 0) {
        this.addRipple(false, 0.4 + this.ears.stress * 0.4);
      }
      // You finished: a small nod.
      if (this.ears.stopped && this.ears.talkedFor > 0.5 && !sleepy) this.nodAt = t;
    }
    const nod = (t - this.nodAt) / NOD_SECONDS;
    const nodding = nod >= 0 && nod < 1 ? Math.sin(Math.PI * nod) : 0;
    this.nodY = -nodding * 0.7;

    // You cut in while Jasper was talking: blink, widen, look at you.
    if (this.yieldRequested) {
      this.yieldRequested = false;
      if (t - this.lastVoiceAt < 1) {
        if (!this.blinking) this.startBlink(1.4, false);
        this.surprise = 1;
        this.popVel += 0.45;
        this.fidget = null;
        this.targetX = 0;
        this.targetY = 0;
        this.nextSaccadeAt = t + 1.6;
      }
    }
    this.surprise += (0 - this.surprise) * ease(2.5);

    /* ---- rings ---------------------------------------------------------- */

    // Slow breathing, so the eye is never frozen; deeper and slower asleep.
    this.breathPhase += dt * TAU * (sleepy ? 0.13 : 0.2);
    const breath = Math.sin(this.breathPhase) * (1 - this.speak * 0.6) * (1 + sleepy * 0.6);

    // The rings follow the voice a beat behind the corona, and draw inward
    // while hearing you.
    const ringTarget = this.flare - this.hear * 0.6 + breath * 0.08;
    this.ring += (ringTarget - this.ring) * ease(13);

    for (let i = 0; i < this.rippleSlots.length; i++) {
      const slot = this.rippleSlots[i];
      const p = (t - slot.at) / RIPPLE_SECONDS;
      if (p >= 0 && p < 1) {
        const travel = 1 - (1 - p) * (1 - p);
        const from = slot.outward ? RIPPLE_INNER : RIPPLE_OUTER;
        const to = slot.outward ? RIPPLE_OUTER : RIPPLE_INNER;
        this.ripples[i * 2] = from + (to - from) * travel;
        this.ripples[i * 2 + 1] = slot.strength * Math.min(1, p / 0.12) * (1 - p);
      } else {
        this.ripples[i * 2 + 1] = 0;
      }
    }

    /* ---- idle fidgets --------------------------------------------------- */

    const quiet = !this.voice.talking && !this.ears.talking && !busy && this.errorAmt < 0.1
      && mood !== 'confused' && t - this.pointerAt > 4 && nodding === 0;
    if (!quiet) {
      this.fidget = null;
      this.nextFidgetAt = Math.max(this.nextFidgetAt, t + 8);
    } else if (!this.fidget && t >= this.nextFidgetAt) {
      const r = Math.random();
      this.fidget = sleepy ? (r < 0.6 ? 'sleepy' : 'look') : r < 0.45 ? 'look' : r < 0.75 ? 'stretch' : 'sleepy';
      this.fidgetAt = t;
      this.fidgetSide = Math.random() < 0.5 ? -1 : 1;
      if (this.fidget === 'stretch') {
        this.spinKick = 1;
        this.popVel += 0.6;
      } else if (this.fidget === 'sleepy') {
        this.lidBump = 1;
        if (!this.blinking) this.startBlink(0.4, false);
      }
    }
    let fidgetGlide = false;
    if (this.fidget) {
      const e = t - this.fidgetAt;
      let done = false;
      if (this.fidget === 'look') {
        // A slow look around the room: one side, the other, back to you.
        fidgetGlide = true;
        if (e < 1.1) { this.targetX = -0.85 * this.fidgetSide; this.targetY = 0.12; }
        else if (e < 2.3) { this.targetX = 0.85 * this.fidgetSide; this.targetY = 0.16; }
        else if (e < 3) { this.targetX = 0; this.targetY = 0; }
        else done = true;
        this.nextSaccadeAt = Math.max(this.nextSaccadeAt, t + 0.6);
      } else if (this.fidget === 'stretch') {
        // A stretch: the rings spin up and settle, then a blink.
        if (e >= 1.4) {
          done = true;
          if (!this.blinking) this.startBlink(1, false);
        }
      } else if (e >= 1.6) {
        done = true;
      }
      if (done) {
        this.fidget = null;
        this.nextFidgetAt = t + 16 + Math.random() * 24;
      }
    }
    this.spinKick += (0 - this.spinKick) * ease(2.2);

    /* ---- rotation, zoom, pupil ------------------------------------------ */

    // Rotation: drowsy when asleep, brisk when thinking, fast loader when working.
    const spinRate = 1 + this.energy * 0.7 + this.scan * 0.8 - this.dim * 0.6 + this.spinKick * 4.5;
    this.spin += dt * spinRate;
    this.arcSpin += dt * (0.02 * spinRate + this.work * 0.85 + this.scan * 0.06);

    // Wake: spring the eye wide and blink twice, happily.
    if (this.wakeRequested) {
      this.wakeRequested = false;
      this.popVel = 1.6;
      this.startBlink(1.3, true);
      this.targetX = 0;
      this.targetY = 0;
      this.nextSaccadeAt = t + 1.2;
    }
    // Zoom target: a lean-in while speaking or listening, breathing at rest.
    const zoomTarget = 1 + this.speak * 0.02 + this.flare * 0.022 + this.listen * 0.015 + this.hear * 0.012
      + this.surprise * 0.02 - this.dim * 0.02 + breath * 0.006;
    // Damped spring, so pops overshoot and settle.
    this.popVel += ((zoomTarget - this.zoom) * 60 - this.popVel * 9) * dt;
    this.zoom += this.popVel * dt;

    this.pupil = Math.max(0.2, Math.min(0.6,
      this.pupilBase - this.flare * 0.065 + this.intake * 0.05 + this.hear * 0.03 + this.surprise * 0.06
      + breath * 0.006));

    /* ---- blinks --------------------------------------------------------- */

    // Slow and heavy when sleepy, quick when busy.
    if (!this.blinking && t >= this.nextBlinkAt) {
      this.startBlink(sleepy ? 0.45 : 1, Math.random() < (is('confused') ? 0.45 : 0.12));
    }
    let blinkAmt = 0;
    if (this.blinking) {
      this.blinkPhase += dt * this.blinkRate;
      if (this.blinkPhase >= EYE_BLINK_TOTAL) {
        this.blinking = false;
        if (this.pendingDouble) {
          this.pendingDouble = false;
          this.startBlink(this.blinkRate, false);
          this.blinkPhase = -0.08;
          this.blinking = true;
        } else {
          this.nextBlinkAt = t + (3.5 + Math.random() * 3.5) * (1 + this.process * 0.3 + this.dim * 0.4);
        }
      } else if (this.blinkPhase > 0) {
        blinkAmt = eyeBlinkEnvelope(this.blinkPhase);
      }
    }
    // The eye narrows a little at the bottom of a nod.
    this.blink = Math.max(blinkAmt, this.lid, nodding * 0.2);

    /* ---- glances -------------------------------------------------------- */

    // Something just appeared: look at it for a moment.
    if (this.glanceRequest) {
      const glance = this.glanceRequest;
      this.glanceRequest = null;
      if (t - this.lastGlanceAt > 3.5 && !sleepy) {
        this.lastGlanceAt = t;
        this.fidget = null;
        this.nextFidgetAt = Math.max(this.nextFidgetAt, t + 8);
        fidgetGlide = false;
        this.retarget(glance.x * 0.9, glance.y * 0.9);
        this.nextSaccadeAt = t + 0.8 + Math.random() * 0.4;
      }
    }

    // The pointer wins while it's moving; otherwise each mood looks around in
    // its own way.
    if (t >= this.nextSaccadeAt) {
      const r = Math.random();
      if (t - this.pointerAt < 2.5) {
        this.targetX = this.pointerX * 0.9;
        this.targetY = this.pointerY * 0.9;
        this.nextSaccadeAt = t + 1.2 + r * 1.5;
      } else if (mood === 'thinking') {
        // Up and aside, with quick little "reading" flicks.
        const side = Math.random() < 0.7 ? -1 : 1;
        this.targetX = side * (0.45 + Math.random() * 0.25);
        this.targetY = 0.4 + Math.random() * 0.25;
        this.nextSaccadeAt = t + 0.35 + r * 0.9;
      } else if (mood === 'working') {
        // Locked on the task: tiny scanning moves near the centre.
        this.targetX = (Math.random() - 0.5) * 0.3;
        this.targetY = -0.05 + (Math.random() - 0.5) * 0.12;
        this.nextSaccadeAt = t + 0.5 + r * 0.8;
      } else if (mood === 'confused') {
        this.targetX = 0.55 + (Math.random() - 0.5) * 0.2;
        this.targetY = 0.5 + (Math.random() - 0.5) * 0.2;
        this.nextSaccadeAt = t + 1.2 + r * 1.5;
      } else if (mood === 'listening') {
        // Attentive: stays on you with small, calm moves.
        this.targetX = (Math.random() - 0.5) * 0.25;
        this.targetY = (Math.random() - 0.5) * 0.2;
        this.nextSaccadeAt = t + 1.6 + r * 2;
      } else if (mood === 'speaking') {
        this.retarget((Math.random() * 2 - 1) * 0.35, (Math.random() * 2 - 1) * 0.25);
        this.nextSaccadeAt = t + 1 + r * 1.8;
      } else if (sleepy) {
        // Drowsy: drifts slowly and a little downward.
        this.targetX = (Math.random() * 2 - 1) * 0.5;
        this.targetY = -0.2 - Math.random() * 0.25;
        this.nextSaccadeAt = t + 4 + r * 4;
      } else if (r < 0.25) {
        this.retarget(0, 0);
        this.nextSaccadeAt = t + 1.5 + Math.random() * 2.5;
      } else {
        const spread = Math.random() < 0.6 ? 0.55 : 0.9;
        this.retarget((Math.random() * 2 - 1) * spread, (Math.random() * 2 - 1) * spread * 0.75);
        this.nextSaccadeAt = t + 1.5 + Math.random() * 2.5;
      }
    } else if (t - this.pointerAt < 0.05) {
      this.targetX = this.pointerX * 0.9;
      this.targetY = this.pointerY * 0.9;
    }
    const glide = ease(sleepy ? 2.2 : fidgetGlide ? 2.6 : mood === 'thinking' ? 9 : 6.5);
    this.driftX = Math.sin(t * 0.9) * 0.02 + Math.sin(t * 2.3 + 1.1) * 0.01;
    this.driftY = Math.cos(t * 1.1) * 0.016 + Math.sin(t * 1.7 + 0.4) * 0.008;
    // Puzzled wobble.
    this.driftX += is('confused') * Math.sin(t * 2.6) * 0.08;
    // Error: a quick, decaying "no" shake.
    const shakeLeft = this.shakeUntil - t;
    this.shakeX = shakeLeft > 0 ? Math.sin(t * 34) * 0.55 * (shakeLeft / 0.7) : 0;
    this.gazeX += (this.targetX - this.gazeX) * glide;
    this.gazeY += (this.targetY - this.gazeY) * glide;
  }

  /** Iris centre offset in eye radii (x right, y up), including drift. */
  lookX() { return Math.max(-1.2, Math.min(1.2, this.gazeX + this.driftX + this.shakeX)) * GAZE_TRAVEL; }
  lookY() { return Math.max(-1, Math.min(1, this.gazeY + this.driftY + this.nodY)) * GAZE_TRAVEL; }
}
