import React, { useEffect, useRef } from 'react';
import { createEyeSignalReader } from '../utils/eyeSignals';
import { EyeFramePacer } from '../utils/eyeFramePacer';
import { EyeBehavior, type EyeMood } from './eyeBehavior';

export { EYE_BLINK_TOTAL, EyeBehavior, eyeBlinkEnvelope, type EyeMood } from './eyeBehavior';

/**
 * ProfessionalJasperEye
 * ---------------------------------------------------------------------------
 * Lightweight, dependency-free WebGL eye. It is the compatibility renderer for
 * surfaces that do not load three.js (Presence) and the fallback when the
 * three.js eye cannot start. The whole eye is painted procedurally by one
 * fragment shader on one full-canvas triangle, so it costs one draw call.
 *
 * The look itself lives in JASPER_EYE_GLSL below and is shared with
 * JasperEye3D, so both renderers draw the same glowing cyber eye:
 *   - outer HUD: concentric electric-cyan bands of different weight, some cut
 *     into arcs and dashes, with tick marks; each band turns at its own speed
 *   - two hot orange arcs hugging the iris (upper-left and lower-right) that
 *     slowly orbit
 *   - an electric-blue iris of high-frequency radial fibres with white
 *     lightning-like streaks, darkening toward a ragged outer edge
 *   - a fiery orange/amber fibrous corona around a large black pupil
 *   - gaze moves the iris off-centre (slightly foreshortened), and a blink
 *     squeezes it into a thin glowing horizontal slit
 *   - Jasper's voice flares the corona and pushes the HUD bands outward on
 *     each syllable; ripples of light cross the bands on stressed words
 *
 * How it moves (blinks, glances, the voice pulse, reactions to your voice)
 * lives in EyeBehavior, in ./eyeBehavior.
 */

interface ProfessionalJasperEyeProps {
  audioLevel: number;
  active: boolean;
  isProcessing: boolean;
  hasVisual: boolean;
  className?: string;
  onUnavailable?: () => void;
  /** Optional: tints the HUD rings and orange arcs red for an error state. */
  error?: boolean;
  /** Optional: what Jasper is doing; drives the eye's per-mood body language. */
  mood?: EyeMood;
  /** Optional: change this number when Jasper hears its wake word. */
  wakeSignal?: number;
  /** Optional: something just appeared over there; look at it for a moment. */
  glance?: EyeGlance;
}

/**
 * A place to look, relative to the eye (x right, y up, each -1..1). The eye
 * glances there whenever `id` changes.
 */
export interface EyeGlance {
  x: number;
  y: number;
  id: number;
}

/* -------------------------------------------------------------------------- */
/* Shared eye surface (GLSL ES 1.00, also compiled by three.js)               */
/* -------------------------------------------------------------------------- */

/**
 * Requires the including shader to call
 *   vec4 shadeEye(vec2 p)
 * where p is the offset from the eye centre in eye radii (y up): the outer HUD
 * ring sits at |p| = 1. Returns premultiplied colour and alpha: an opaque
 * black disc inside the HUD and additive-style glow outside it.
 */
export const JASPER_EYE_GLSL = /* glsl */ `
  #define TAU 6.28318530718

  uniform float uTime;
  uniform float uMotion;    // 0 = reduced motion, 1 = full
  uniform float uPupil;     // pupil radius, fraction of the iris radius
  uniform float uBlink;     // 0 = open, 1 = closed (thin slit)
  uniform vec2  uGaze;      // iris centre offset, in eye radii
  uniform float uSpin;      // accumulated ring rotation clock (s)
  uniform float uEnergy;    // 0 calm .. 1 speaking / thinking
  uniform float uAudio;     // Jasper's voice, syllable by syllable, 0..1
  uniform float uRing;      // the same pulse a beat later; negative while hearing you
  uniform vec4  uRipple;    // two ripples crossing the HUD: radius, strength, radius, strength
  uniform float uError;     // 0..1, tints rings and arcs red
  uniform float uAA;        // one device pixel, in eye radii
  uniform float uZoom;      // 1 = normal; >1 widens the eye (wake "pop", stressed words)
  uniform float uScan;      // 0..1 thinking: a bright sweep circles the HUD
  uniform float uWork;      // 0..1 working: orange arcs spin fast, ticks chase
  uniform float uDim;       // 0..1 sleeping: overall glow dims
  uniform float uArcSpin;   // orange-arc rotation, in turns

  const float IRIS_R = 0.585;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  // Value noise that tiles on x, so polar sampling has no seam.
  float pnoise(vec2 p, float period) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float x0 = mod(i.x, period);
    float x1 = mod(i.x + 1.0, period);
    float a = hash21(vec2(x0, i.y));
    float b = hash21(vec2(x1, i.y));
    float c = hash21(vec2(x0, i.y + 1.0));
    float d = hash21(vec2(x1, i.y + 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  // Hard-edged ring of width w centred on radius c, anti-aliased.
  float ring(float r, float c, float w) {
    return 1.0 - smoothstep(w * 0.5 - uAA, w * 0.5 + uAA, abs(r - c));
  }

  // Soft ring profile.
  float soft(float r, float c, float w) {
    float k = (r - c) / w;
    return exp(-k * k);
  }

  // Segment mask along the angle u (turns): n cells, each lit for a random
  // share of its length and some cells dark, so the arcs look hand-laid.
  float segs(float u, float n, float seed, float lo, float hi, float gapChance, float r) {
    float x = fract(u) * n;
    float idx = floor(x);
    float f = x - idx;
    float h = hash21(vec2(mod(idx, n), seed));
    float duty = mix(lo, hi, h);
    float e = max(uAA * n / (TAU * max(r, 0.05)), 0.002);
    float on = smoothstep(0.0, e, f) * (1.0 - smoothstep(duty - e, duty, f));
    return on * step(gapChance, fract(h * 7.31 + 0.13));
  }

  vec3 shadeHud(float r, float u, float spin) {
    vec3 cyan = mix(vec3(0.08, 0.66, 1.0), vec3(1.0, 0.16, 0.10), uError);
    vec3 hot  = mix(vec3(0.78, 0.97, 1.0), vec3(1.0, 0.74, 0.66), uError);
    vec3 deep = mix(vec3(0.01, 0.20, 0.55), vec3(0.40, 0.03, 0.02), uError);
    // Jasper's voice pushes the bands outward and lights them; your voice
    // draws them in with a softer glow.
    float r0 = r;
    r -= uRing * 0.016;
    float lift = 0.72 + 0.22 * uEnergy + 0.5 * max(uRing, 0.0) + 0.22 * max(-uRing, 0.0);
    // A slow sheen around the ring, so one side reads brighter.
    float sheen = 0.62 + 0.38 * sin(TAU * (u + spin * 0.006) + 2.4);

    vec3 c = vec3(0.0);

    // A: fine inner line.
    c += cyan * ring(r, 0.718, 0.005) * 0.55;

    // B: the main thick band with a white-hot core, cut into long arcs.
    float sB = segs(u + spin * 0.011, 3.0, 1.0, 0.80, 0.97, 0.0, r);
    float body = soft(r, 0.785, 0.026);
    c += deep * body * 0.9 * (0.5 + 0.5 * sB);
    c += cyan * (ring(r, 0.785, 0.048) * 0.55 + soft(r, 0.785, 0.018) * 0.4) * sB;
    c += hot * ring(r, 0.789, 0.010) * 0.65 * sB * sheen;

    // C: medium band, counter-rotating arcs.
    float sC = segs(u - spin * 0.008, 7.0, 2.0, 0.45, 0.92, 0.2, r);
    c += cyan * ring(r, 0.842, 0.016) * 0.8 * sC * sheen;
    c += hot * ring(r, 0.842, 0.004) * 0.35 * sC;

    // D: thin full line with fine and coarse ticks.
    c += cyan * ring(r, 0.873, 0.004) * 0.6;
    float fine = segs(u + spin * 0.004, 120.0, 3.0, 0.22, 0.30, 0.0, r);
    c += cyan * ring(r, 0.892, 0.016) * fine * 0.45;
    float coarse = segs(u + spin * 0.004, 12.0, 4.0, 0.035, 0.05, 0.0, r);
    c += hot * ring(r, 0.897, 0.028) * coarse * 0.45;

    // E: outer band of dashes.
    float sE = segs(u + spin * 0.017, 44.0, 5.0, 0.35, 0.85, 0.3, r);
    c += deep * soft(r, 0.937, 0.02) * 0.7;
    c += cyan * ring(r, 0.937, 0.022) * 0.75 * sE * (0.6 + 0.4 * sheen);

    // F: faint outermost line in a few long sweeps.
    float sF = segs(u - spin * 0.005, 5.0, 6.0, 0.55, 0.9, 0.0, r);
    c += cyan * ring(r, 0.975, 0.005) * 0.55 * sF;

    // Ripples of light crossing the bands: outward on a stressed word,
    // inward when Jasper hears you. They light whatever band they pass.
    float band = smoothstep(0.70, 0.74, r) * (1.0 - smoothstep(0.96, 0.99, r));
    float ripple = uRipple.y * soft(r0, uRipple.x, 0.03) + uRipple.w * soft(r0, uRipple.z, 0.03);
    c *= 1.0 + 1.8 * ripple;
    c += (cyan * 0.22 + hot * 0.10) * ripple * band;

    // Thinking: a bright sweep circles the HUD, like a radar scan.
    float scanU = fract(u - uTime * 0.42);
    c += (cyan * 0.55 + hot * 0.35) * exp(-scanU * 14.0) * band * uScan;
    // Working: the tick ring lights up in a chasing wave, like a progress bar.
    float chase = pow(0.5 + 0.5 * sin(TAU * (u * 6.0 - uTime * 1.6)), 6.0);
    c += hot * ring(r, 0.892, 0.018) * fine * chase * uWork * 0.9;
    c += cyan * ring(r, 0.937, 0.022) * sE * chase * uWork * 0.5;

    // Haze that ties the bands together and spills past the rim.
    c += cyan * 0.05 * exp(-abs(r - 0.81) * 7.0) * smoothstep(0.70, 0.74, r);
    c += cyan * 0.06 * exp(-max(r - 0.99, 0.0) * 16.0) * step(0.99, r);
    // Deep-blue fill behind the bands.
    c += deep * 0.28 * smoothstep(0.70, 0.74, r) * (1.0 - smoothstep(0.95, 0.99, r));

    return c * lift;
  }

  vec3 shadeArcs(vec2 p, float spin) {
    float r = length(p);
    float u = atan(p.y, p.x) / TAU;
    vec3 core = mix(vec3(1.0, 0.48, 0.10), vec3(1.0, 0.80, 0.78), uError);
    vec3 orange = mix(vec3(1.0, 0.30, 0.0), vec3(1.0, 0.12, 0.08), uError);
    vec3 ember = mix(vec3(0.55, 0.10, 0.0), vec3(0.45, 0.02, 0.02), uError);
    float lift = 0.8 + 0.2 * uEnergy + 0.45 * uAudio + 0.3 * uWork;
    vec3 c = vec3(0.0);
    for (int i = 0; i < 2; i++) {
      float fi = float(i);
      float centre = mix(0.36, -0.14, fi) + uArcSpin;
      float half_ = mix(0.18, 0.16, fi);
      float R = mix(0.678, 0.664, fi) + uAudio * 0.012;
      float d = abs(fract(u - centre + 0.5) - 0.5);
      // Brightest just ahead of the middle, tapering to fine tails.
      float w = 1.0 - smoothstep(half_ * 0.25, half_, d);
      float lead = 0.75 + 0.25 * sin(TAU * (u - centre) * 2.2 + 1.2);
      float thick = mix(0.003, 0.020, w);
      float dr = r - R;
      float kc = dr / (thick * 0.55 + uAA);
      float hotCore = exp(-kc * kc);
      float body = exp(-abs(dr) / (0.012 + 0.03 * w));
      float haze = exp(-max(dr, -dr * 2.5) / 0.045);
      c += (core * hotCore * 0.35 + orange * body * 0.75 + ember * haze * 0.4) * w * lead;
    }
    return c * lift;
  }

  // Iris colour; .a is coverage.
  vec4 shadeIris(vec2 q, float t, float pr) {
    float rr = length(q) / IRIS_R;         // 1 = iris edge
    float u = atan(q.y, q.x) / TAU + 0.5;
    float edge = 1.0 + (pnoise(vec2(u * 46.0, 0.5 + t * 0.06), 46.0) - 0.5) * 0.12;
    float halo = exp(-max(rr - edge, 0.0) * 7.0);
    if (rr > edge + 0.6) return vec4(0.0);

    float s = clamp((rr - pr) / max(edge - pr, 0.05), 0.0, 1.0);
    float flow = t * 0.05;

    // Radial fibres at three scales with a gentle wave.
    float warp = (pnoise(vec2(u * 12.0, s * 3.0 + flow), 12.0) - 0.5) * 0.0025 * (0.3 + s)
               + (pnoise(vec2(u * 60.0, s * 9.0 - flow), 60.0) - 0.5) * 0.0008;
    float uu = u + warp;
    float f1 = pnoise(vec2(uu * 260.0, s * 3.5 - flow), 260.0);
    float f2 = pnoise(vec2(uu * 96.0, s * 1.2 + 3.1), 96.0);
    float f3 = pnoise(vec2(uu * 520.0, s * 6.0 + 7.7 - flow * 2.0), 520.0);
    float fib = f1 * 0.42 + f2 * 0.2 + f3 * 0.42;
    float fibers = smoothstep(0.32, 0.78, fib);
    float streak = smoothstep(0.66, 0.92, f1 * 0.5 + f3 * 0.5);

    // Lightning: jagged strands whose angle jitters with radius.
    float jag = (pnoise(vec2(u * 9.0, s * 4.0 + flow), 9.0) - 0.5) * 0.7;
    float wisp = pnoise(vec2(u * 110.0 + jag, s * 1.2 + 11.0), 110.0);
    float bolt = smoothstep(0.80, 0.97, wisp) * smoothstep(0.22, 0.55, s) * (1.0 - smoothstep(0.90, 1.02, s));

    vec3 blueDeep = vec3(0.02, 0.13, 0.38);
    vec3 blue = vec3(0.16, 0.52, 0.92);  // slightly deeper than #3fa9ff
    vec3 ice = vec3(0.45, 0.78, 1.0);    // toward #8fd8ff
    vec3 c = mix(blueDeep, blue, fibers);
    c = mix(c, ice, streak * 0.55);
    // Thin near-white strands (#e6f7ff) from the finest fibre scale.
    float thin = smoothstep(0.66, 0.92, f3) * smoothstep(0.50, 0.80, f1);
    c = mix(c, vec3(0.85, 0.95, 1.0), thin * 0.45 * smoothstep(0.15, 0.4, s));
    c += vec3(0.80, 0.93, 1.0) * bolt * 0.45;
    float mid = (s - 0.45) / 0.3;
    c *= 0.8 + 0.2 * exp(-mid * mid);
    c *= mix(1.0, 0.25, smoothstep(0.80, 1.0, s));
    c *= 1.0 + 0.18 * uAudio;

    // Fiery orange corona around the pupil with a ragged outer boundary. It
    // stands in for a mouth: each syllable flares it outward and hotter, with
    // longer tongues.
    float ob = 0.40 + (f2 - 0.5) * (0.34 + 0.20 * uAudio) + (f1 - 0.5) * 0.14 + uAudio * 0.20;
    float om = 1.0 - smoothstep(ob - 0.07, ob + 0.07, s);
    vec3 oc = mix(vec3(0.28, 0.03, 0.0), vec3(1.0, 0.36, 0.02), fibers);
    oc += vec3(1.0, 0.62, 0.22) * streak * 0.4;
    oc *= 0.30 + 0.70 * smoothstep(0.0, 0.14, s);
    oc *= 1.0 + 0.9 * uAudio;
    c = mix(c, oc, om);

    // Deep black pupil with a soft edge.
    float pm = 1.0 - smoothstep(pr - 0.045, pr + 0.012, rr);
    c = mix(c, vec3(0.0), pm);

    float cover = 1.0 - smoothstep(edge - 0.08, edge + 0.02, rr);
    // Premultiplied; blue wisps bleed a little past the ragged edge.
    c = c * cover + vec3(0.02, 0.20, 0.55) * halo * halo * (1.0 - cover) * 0.3 * fibers;
    return vec4(c, cover);
  }

  vec4 shadeEye(vec2 p) {
    p /= max(uZoom, 0.5);
    float t = uTime * uMotion;
    float spin = uSpin;
    float r = length(p);
    float u = atan(p.y, p.x) / TAU;

    vec3 col = shadeHud(r, u, spin);

    /* ---- iris, following gaze and squeezed by blinks ------------------- */
    vec2 q = p - uGaze;
    float gd = length(uGaze);
    if (gd > 0.0001) {
      // Slight foreshortening, as if the eyeball turned toward the gaze.
      vec2 dir = uGaze / gd;
      float par = dot(q, dir);
      float fs = min(gd * 1.6, 0.28);
      q += dir * par * (1.0 / (1.0 - fs) - 1.0);
    }
    float open = max(1.0 - uBlink * 0.96, 0.035);
    q.y /= open;

    float pr = clamp(uPupil, 0.2, 0.62) + (sin(t * 0.63) * 0.006 + sin(t * 1.71 + 1.3) * 0.004);
    // The iris sits in the dark socket inside the HUD.
    float socket = 1.0 - smoothstep(0.67, 0.715, r);
    vec4 iris = shadeIris(q, t, pr);
    col = col * (1.0 - iris.a * socket) + iris.rgb * socket;

    /* ---- orange arcs hugging the iris, leaning with the gaze ----------- */
    vec3 arcs = shadeArcs(p - uGaze * 0.45, spin);
    // Lay the arcs over the iris rather than adding, so they stay orange.
    float arcA = clamp(max(arcs.r, max(arcs.g, arcs.b)), 0.0, 1.0) * 0.85;
    col = col * (1.0 - arcA) + arcs;

    /* ---- blink slit ------------------------------------------------------ */
    float fy = p.y - uGaze.y;
    // A blink leaves a thin glowing horizontal slit.
    float slit = exp(-abs(fy) / 0.012) * (1.0 - smoothstep(IRIS_R * 0.6, IRIS_R * 1.05, abs(p.x - uGaze.x)));
    col += vec3(0.30, 0.75, 1.0) * slit * smoothstep(0.35, 1.0, uBlink) * 0.7;

    col = min(col, vec3(3.0));
    col *= mix(1.0, 0.5, uDim);
    // Filmic-style shoulder: highlights roll off instead of clipping to flat
    // white, so the rings and iris keep their colour like the reference.
    col = vec3(1.0) - exp(-col * 1.45);
    float disc = 1.0 - smoothstep(0.995, 1.035, r);
    float glowA = clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0);
    float a = max(disc, glowA);
    col = min(col, vec3(max(a, disc * 3.0)));
    return vec4(col, a);
  }
`;

/* -------------------------------------------------------------------------- */
/* Flat compatibility renderer                                                */
/* -------------------------------------------------------------------------- */

const VERTEX_SOURCE = `
attribute vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const FRAGMENT_SOURCE = `
precision highp float;

uniform vec2 uCenter;      // eye centre, device pixels
uniform float uEyePx;      // outer HUD radius, device pixels

${JASPER_EYE_GLSL}

void main() {
  vec2 p = (gl_FragCoord.xy - uCenter) / uEyePx;
  vec4 c = shadeEye(p);
  gl_FragColor = vec4(min(c.rgb, vec3(1.0)), c.a);
}`;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** Share of the smaller canvas side covered by the HUD radius. */
export const EYE_FRAME = 0.42;

class ProfessionalJasperEyeRenderer {
  private gl: WebGLRenderingContext | WebGL2RenderingContext;
  private animationFrame = 0;
  private disposed = false;
  private audioTarget = 0;
  /** Smoothed copy of the level, used only to decide when the eye is quiet. */
  private audio = 0;
  private active = false;
  private processing = false;
  private hasVisual = false;
  private error = false;
  private reducedMotion = false;
  private reducedMotionQuery: MediaQueryList | null = null;
  private reducedMotionListener: ((event: MediaQueryListEvent) => void) | null = null;
  private program: WebGLProgram;
  private shaders: WebGLShader[] = [];
  private buffer: WebGLBuffer;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private behavior = new EyeBehavior();
  private signals = createEyeSignalReader();
  private startTime = performance.now();
  private lastTime = 0;
  // Evenly paced frames; this renderer has no adaptive limit.
  private pacer = new EyeFramePacer({ adaptive: false });

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: true, premultipliedAlpha: true })
      || canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: true });
    if (!gl) throw new Error('WebGL unavailable');
    this.gl = gl;

    if (typeof window.matchMedia === 'function') {
      this.reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.reducedMotion = this.reducedMotionQuery.matches;
      this.reducedMotionListener = (event) => {
        this.reducedMotion = event.matches;
      };
      if (typeof this.reducedMotionQuery.addEventListener === 'function') {
        this.reducedMotionQuery.addEventListener('change', this.reducedMotionListener);
      } else if (typeof this.reducedMotionQuery.addListener === 'function') {
        this.reducedMotionQuery.addListener(this.reducedMotionListener);
      }
    }

    this.program = this.createProgram();
    const buffer = gl.createBuffer();
    if (!buffer) throw new Error('Unable to create WebGL buffer');
    this.buffer = buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    for (const name of ['uCenter', 'uEyePx', 'uTime', 'uMotion', 'uPupil', 'uBlink', 'uGaze', 'uSpin', 'uEnergy', 'uAudio', 'uRing', 'uRipple', 'uError', 'uAA', 'uZoom', 'uScan', 'uWork', 'uDim', 'uArcSpin']) {
      this.uniforms[name] = gl.getUniformLocation(this.program, name);
    }
    this.animationFrame = window.requestAnimationFrame(this.render);
  }

  setAudioLevel(value: number) { this.audioTarget = Number.isFinite(value) ? clamp01(value) : 0; }
  setActive(value: boolean) { this.active = value; }
  setProcessing(value: boolean) { this.processing = value; }
  setHasVisual(value: boolean) { this.hasVisual = value; }
  setError(value: boolean) { this.error = value; }
  private mood: EyeMood | undefined = undefined;
  setMood(value: EyeMood | undefined) { this.mood = value; }
  wake() { if (!this.reducedMotion) this.behavior.wake(); }
  glanceAt(x: number, y: number) { if (!this.reducedMotion) this.behavior.glanceAt(x, y); }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    window.cancelAnimationFrame(this.animationFrame);
    if (this.reducedMotionQuery && this.reducedMotionListener) {
      if (typeof this.reducedMotionQuery.removeEventListener === 'function') {
        this.reducedMotionQuery.removeEventListener('change', this.reducedMotionListener);
      } else if (typeof this.reducedMotionQuery.removeListener === 'function') {
        this.reducedMotionQuery.removeListener(this.reducedMotionListener);
      }
    }
    try {
      const gl = this.gl;
      gl.deleteBuffer(this.buffer);
      for (const shader of this.shaders) gl.deleteShader(shader);
      gl.deleteProgram(this.program);
    } catch {
      // Best-effort GPU cleanup; the context is released with its canvas.
    }
  }

  private compileShader(type: number, source: string) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Unable to create shader');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) || 'Shader compilation failed');
    }
    this.shaders.push(shader);
    return shader;
  }

  private createProgram() {
    const gl = this.gl;
    const program = gl.createProgram();
    if (!program) throw new Error('Unable to create WebGL program');
    gl.attachShader(program, this.compileShader(gl.VERTEX_SHADER, VERTEX_SOURCE));
    gl.attachShader(program, this.compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SOURCE));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'WebGL program link failed');
    }
    return program;
  }

  private resize() {
    const basePR = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = Math.max(1, this.canvas.clientWidth);
    const cssH = Math.max(1, this.canvas.clientHeight);
    // Cap the buffer (~2.4 MP) so a full-screen canvas stays cheap.
    const pr = Math.max(1, Math.min(basePR, Math.sqrt(2_400_000 / (cssW * cssH))));
    const width = Math.max(1, Math.floor(cssW * pr));
    const height = Math.max(1, Math.floor(cssH * pr));
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.viewport(0, 0, width, height);
  }

  private render = (now: number) => {
    if (this.disposed) return;
    this.animationFrame = window.requestAnimationFrame(this.render);

    const idle = Math.max(this.audioTarget, this.audio, this.processing ? 1 : 0) < 0.02;
    const minimumFrameMs = this.reducedMotion || idle ? 1000 / 30 : 0;
    if (!this.pacer.shouldDraw(now, minimumFrameMs)) return;

    const t = (now - this.startTime) / 1000;
    const dt = Math.min(Math.max((now - (this.lastTime || now)) / 1000, 0), 0.1);
    this.lastTime = now;
    this.audio += (this.audioTarget - this.audio) * (1 - Math.exp(-dt * (this.audioTarget > this.audio ? 16 : 5)));

    const b = this.behavior;
    if (this.signals.takeInterruption()) b.yieldTurn();
    b.update(t, dt, {
      // The behaviour does its own smoothing; give it the level as measured.
      audio: this.audioTarget,
      mic: this.signals.mic(),
      active: this.active,
      processing: this.processing,
      visual: this.hasVisual,
      error: this.error,
      reducedMotion: this.reducedMotion,
      mood: this.mood,
    });

    const gl = this.gl;
    this.resize();
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    const w = this.canvas.width;
    const h = this.canvas.height;
    const eyePx = Math.min(w, h) * EYE_FRAME;

    const u = this.uniforms;
    gl.uniform2f(u.uCenter, w / 2, h / 2);
    gl.uniform1f(u.uEyePx, eyePx);
    gl.uniform1f(u.uTime, t);
    gl.uniform1f(u.uMotion, this.reducedMotion ? 0 : 1);
    gl.uniform1f(u.uPupil, b.pupil);
    gl.uniform1f(u.uBlink, b.blink);
    gl.uniform2f(u.uGaze, b.lookX(), b.lookY());
    gl.uniform1f(u.uSpin, b.spin);
    gl.uniform1f(u.uEnergy, b.energy);
    gl.uniform1f(u.uAudio, b.flare);
    gl.uniform1f(u.uRing, b.ring);
    gl.uniform4f(u.uRipple, b.ripples[0], b.ripples[1], b.ripples[2], b.ripples[3]);
    gl.uniform1f(u.uError, b.errorAmt);
    gl.uniform1f(u.uAA, 1 / eyePx);
    gl.uniform1f(u.uZoom, b.zoom);
    gl.uniform1f(u.uScan, b.scan);
    gl.uniform1f(u.uWork, b.work);
    gl.uniform1f(u.uDim, b.dim);
    gl.uniform1f(u.uArcSpin, b.arcSpin);

    const location = gl.getAttribLocation(this.program, 'aPosition');
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

export const ProfessionalJasperEye: React.FC<ProfessionalJasperEyeProps> = ({
  audioLevel,
  active,
  isProcessing,
  hasVisual,
  className,
  onUnavailable,
  error = false,
  mood,
  wakeSignal,
  glance,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<ProfessionalJasperEyeRenderer | null>(null);
  // Hold the callback in a ref so an unstable prop identity cannot tear down
  // and rebuild the WebGL context on every parent render.
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    try {
      const renderer = new ProfessionalJasperEyeRenderer(canvas);
      rendererRef.current = renderer;
      renderer.setAudioLevel(audioLevel);
      renderer.setActive(active);
      renderer.setProcessing(isProcessing);
      renderer.setHasVisual(hasVisual);
      renderer.setError(error);
      renderer.setMood(mood);
    } catch (failure) {
      console.warn('Professional Jasper eye unavailable:', failure);
      onUnavailableRef.current?.();
    }

    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { rendererRef.current?.setAudioLevel(audioLevel); }, [audioLevel]);
  useEffect(() => { rendererRef.current?.setActive(active); }, [active]);
  useEffect(() => { rendererRef.current?.setProcessing(isProcessing); }, [isProcessing]);
  useEffect(() => { rendererRef.current?.setHasVisual(hasVisual); }, [hasVisual]);
  useEffect(() => { rendererRef.current?.setError(error); }, [error]);
  useEffect(() => { rendererRef.current?.setMood(mood); }, [mood]);
  const firstWake = useRef(true);
  useEffect(() => {
    if (firstWake.current) { firstWake.current = false; return; }
    rendererRef.current?.wake();
  }, [wakeSignal]);
  const glanceRef = useRef(glance);
  glanceRef.current = glance;
  const firstGlance = useRef(true);
  useEffect(() => {
    if (firstGlance.current) { firstGlance.current = false; return; }
    const target = glanceRef.current;
    if (target) rendererRef.current?.glanceAt(target.x, target.y);
  }, [glance?.id]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
};
