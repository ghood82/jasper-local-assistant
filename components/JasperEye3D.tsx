import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { createEyeSignalReader } from '../utils/eyeSignals';
import { EyeFramePacer } from '../utils/eyeFramePacer';
import { EyeBehavior, type EyeMood } from './eyeBehavior';
import { EYE_FRAME, JASPER_EYE_GLSL, type EyeGlance } from './ProfessionalJasperEye';

/**
 * JasperEye3D
 * ---------------------------------------------------------------------------
 * A three.js eye with the same props as ProfessionalJasperEye, so it is a
 * drop-in swap:
 *
 *   import { JasperEye3D as ProfessionalJasperEye } from './JasperEye3D';
 *
 * Scene (one mesh + UnrealBloomPass):
 *   - PlaneGeometry  : one full-frame quad. Its fragment shader
 *                      (JASPER_EYE_GLSL, shared with the flat compatibility
 *                      renderer) paints the whole glowing cyber eye
 *                      procedurally: cyan HUD bands and ticks, two orbiting
 *                      orange arcs, the electric-blue fibrous iris with its
 *                      orange corona, the black pupil and the blink slit.
 *   - EffectComposer + UnrealBloomPass: a strong bloom on the bright cores
 *                      (ring highlights and arcs) for the HUD glow.
 * Canvas clear is transparent; the eye is an opaque black disc with glow
 * spilling past its rim.
 *
 * Reactivity (see EyeBehavior):
 *   audioLevel   -> the corona flares and the pupil tightens on each syllable,
 *                   the rings push outward a beat later and the glow swells
 *   active       -> listening: pupil dilates
 *   isProcessing -> pupil narrows, glance up and aside, rings turn faster
 *   hasVisual    -> pupil narrows a little
 *   error        -> rings and arcs tint red
 *   Glances every 1.5–4 s (following the pointer), a blink that squeezes the
 *   iris to a slit every 4–9 s, and slow continuous ring rotation. All of that
 *   stops under prefers-reduced-motion.
 */

export interface JasperEye3DProps {
  audioLevel: number;
  active: boolean;
  isProcessing: boolean;
  hasVisual: boolean;
  className?: string;
  onUnavailable?: () => void;
  /**
   * Optional. Change this number to make the eye blink immediately — useful
   * for punctuating a reply, acknowledging a wake word, or testing. The eye
   * blinks on its own regardless; this is purely additive.
   */
  blinkSignal?: number;
  /** Optional. Tints the ambient glow a soft red. */
  error?: boolean;
  /** Optional. What Jasper is doing; gives the eye its per-mood body language. */
  mood?: EyeMood;
  /** Optional. Change this number when Jasper hears its wake word: the eye pops wide and double-blinks. */
  wakeSignal?: number;
  /** Optional. Something just appeared over there; look at it for a moment. */
  glance?: EyeGlance;
}

/* -------------------------------------------------------------------------- */
/* Eye quad                                                                   */
/* -------------------------------------------------------------------------- */

// The quad is drawn straight in clip space; the camera only feeds RenderPass.
const EYE_VERT = /* glsl */ `
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const EYE_FRAG = /* glsl */ `
  precision highp float;

  uniform vec2  uCenter;    // eye centre, render-target pixels
  uniform float uEyePx;     // outer HUD radius, render-target pixels

  ${JASPER_EYE_GLSL}

  void main() {
    gl_FragColor = shadeEye((gl_FragCoord.xy - uCenter) / uEyePx);
  }
`;

/* -------------------------------------------------------------------------- */
/* Renderer                                                                   */
/* -------------------------------------------------------------------------- */

const FOV = 34;

/** Upper bound on drawing-buffer pixels per frame (~2.4 MP). */
const MAX_BUFFER_PIXELS = 2_400_000;

/** Resting bloom strength; the voice swells it. */
const BLOOM_STRENGTH = 0.5;

class JasperEyeRenderer {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private eyeMat: THREE.ShaderMaterial;

  private disposables: Array<{ dispose: () => void }> = [];
  private frame = 0;
  private disposed = false;
  private startTime = 0;
  private lastTime = 0;
  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private onScreen = true;
  private reducedMotion = false;
  private motionPreference: MediaQueryList | null = null;
  private stopMotionPreference: (() => void) | null = null;
  // Even frame pacing, plus an adaptive limit: a slow GPU (older Macs,
  // software rendering) draws fewer frames, at full sharpness, so the eye
  // never starves the app.
  private pacer = new EyeFramePacer();
  private updateMotionPreference = () => { this.reducedMotion = this.motionPreference?.matches === true; };

  // Raw targets, set from React.
  private targetAudio = 0;
  private targetActive = false;
  private targetProcess = 0;
  private targetVisual = false;
  private targetError = false;

  // Smoothed values. `audio` only decides when the eye is quiet; the
  // behaviour smooths the level it animates with.
  private audio = 0;
  private processAmt = 0;
  private behavior = new EyeBehavior();
  private signals = createEyeSignalReader();
  private targetMood: EyeMood | undefined = undefined;

  private pointerHandler: ((e: PointerEvent) => void) | null = null;
  private scrollHandler: (() => void) | null = null;
  private cachedRect: { x: number; y: number; w: number; h: number } | null = null;

  constructor(canvas: HTMLCanvasElement, onReducedEffects: () => void) {
    this.canvas = canvas;

    try {
      const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: true,
        powerPreference: 'high-performance',
        failIfMajorPerformanceCaveat: false,
      });
      this.renderer = renderer;
      if (!renderer.getContext()) throw new Error('WebGL context unavailable');

      renderer.setPixelRatio(1);
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.NoToneMapping;

      this.scene = new THREE.Scene();
      this.scene.background = null;
      this.camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
      this.camera.position.set(0, 0, 8);

      const bloomTarget = new THREE.WebGLRenderTarget(256, 256, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
      });
      // Own the target before entering a constructor that can throw. Transfer
      // ownership only after the composer has successfully adopted it.
      this.disposables.push(bloomTarget);
      this.composer = new EffectComposer(renderer, bloomTarget);
      this.disposables.pop();
      const renderPass = new RenderPass(this.scene, this.camera);
      this.disposables.push(renderPass);
      this.composer.addPass(renderPass);
      // Strong bloom on the bright cores only: ring highlights, the orange
      // and arcs; the iris fibres stay crisp.
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(256, 256), BLOOM_STRENGTH, 0.45, 0.86);
      // UnrealBloomPass's screen blit uses an opaque MeshBasicMaterial, which
      // writes alpha=1 over the whole canvas and becomes the black rectangular
      // plate. Keep the texture alpha so desktop/glass shows through.
      // Optional internal in pinned Three 0.184: types deliberately do not
      // assert it exists. Keep the scene usable if a future pass changes it.
      const bloomScreenMaterial = (this.bloomPass as UnrealBloomPass & { _basic?: unknown })._basic;
      if (bloomScreenMaterial instanceof THREE.MeshBasicMaterial) {
        bloomScreenMaterial.transparent = true;
        bloomScreenMaterial.depthWrite = false;
        this.composer.addPass(this.bloomPass);
      } else {
        try { this.bloomPass.dispose(); } catch { console.warn('Unused eye bloom cleanup failed.'); }
        this.bloomPass = null;
        canvas.dataset.reducedEffects = 'true';
        onReducedEffects();
        console.warn('Jasper eye glow is unavailable; rendering the 3D scene without bloom.');
      }
      // EffectComposer owns both render targets.

      this.motionPreference = typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
      this.updateMotionPreference();
      const preference = this.motionPreference;
      if (typeof preference?.addEventListener === 'function') {
        preference.addEventListener('change', this.updateMotionPreference);
        this.stopMotionPreference = () => preference.removeEventListener?.('change', this.updateMotionPreference);
      } else if (typeof preference?.addListener === 'function') {
        preference.addListener(this.updateMotionPreference);
        this.stopMotionPreference = () => preference.removeListener?.(this.updateMotionPreference);
      }

      /* -- eye quad ---------------------------------------------------- */
      const eyeGeo = new THREE.PlaneGeometry(2, 2);
      this.disposables.push(eyeGeo);
      this.eyeMat = new THREE.ShaderMaterial({
        vertexShader: EYE_VERT,
        fragmentShader: EYE_FRAG,
        transparent: true,
        premultipliedAlpha: true,
        depthWrite: false,
        depthTest: false,
        uniforms: {
          uCenter: { value: new THREE.Vector2(150, 150) },
          uEyePx: { value: 135 },
          uTime: { value: 0 },
          uMotion: { value: 1 },
          uPupil: { value: 0.44 },
          uBlink: { value: 0 },
          uGaze: { value: new THREE.Vector2(0, 0) },
          uSpin: { value: 0 },
          uEnergy: { value: 0 },
          uAudio: { value: 0 },
          uRing: { value: 0 },
          uRipple: { value: new THREE.Vector4(0, 0, 0, 0) },
          uError: { value: 0 },
          uZoom: { value: 1 },
          uScan: { value: 0 },
          uWork: { value: 0 },
          uDim: { value: 0 },
          uArcSpin: { value: 0 },
          uAA: { value: 0.004 },
        },
      });
      this.disposables.push(this.eyeMat);
      const eyeMesh = new THREE.Mesh(eyeGeo, this.eyeMat);
      eyeMesh.frustumCulled = false;
      this.scene.add(eyeMesh);

      // The rect is cached in resize() rather than measured per event: this
      // listener is global, and a getBoundingClientRect() on every pointermove
      // would force layout across the whole app.
      this.pointerHandler = (e: PointerEvent) => {
        const r = this.cachedRect;
        if (!r || r.w < 2 || r.h < 2) return;
        const nx = ((e.clientX - r.x) / r.w) * 2 - 1;
        const ny = -(((e.clientY - r.y) / r.h) * 2 - 1);
        this.behavior.lookAt(nx, ny, (performance.now() - this.startTime) / 1000);
      };
      window.addEventListener('pointermove', this.pointerHandler, { passive: true });

      // Scrolling moves the canvas without resizing it, so refresh the cache.
      this.scrollHandler = () => {
        const r = this.canvas.getBoundingClientRect();
        if (this.cachedRect) {
          this.cachedRect.x = r.left;
          this.cachedRect.y = r.top;
        }
      };
      window.addEventListener('scroll', this.scrollHandler, { passive: true, capture: true });

      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
      if (canvas.parentElement) this.resizeObserver.observe(canvas.parentElement);
      this.resize();

      // Stop rasterising while the orb is scrolled or tabbed out of view.
      // requestAnimationFrame already idles on a hidden tab, but not when the
      // canvas is simply covered or off-screen in a long-lived dashboard.
      if (typeof IntersectionObserver === 'function') {
        this.intersectionObserver = new IntersectionObserver(
          (entries) => {
            for (const entry of entries) this.onScreen = entry.isIntersecting;
          },
          { threshold: 0 },
        );
        this.intersectionObserver.observe(canvas);
      }

      this.startTime = performance.now();
      this.lastTime = this.startTime;
      this.frame = window.requestAnimationFrame(this.render);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private resize() {
    // A <canvas> is a replaced element, so `position:absolute; inset:0` alone
    // does NOT stretch it — it keeps its 300x150 intrinsic size. Fall back to
    // the parent box so the eye fills its container either way.
    const rect = this.canvas.getBoundingClientRect();
    let w = Math.round(rect.width);
    let h = Math.round(rect.height);

    if (w < 2 || h < 2) {
      const parent = this.canvas.parentElement?.getBoundingClientRect();
      if (parent) {
        if (w < 2) w = Math.round(parent.width);
        if (h < 2) h = Math.round(parent.height);
      }
    }
    if (w < 2) w = 300;
    if (h < 2) h = 300;

    this.cachedRect = { x: rect.left, y: rect.top, w, h };

    const aspect = w / h;

    // The eye shader is fragment-heavy, so cap the drawing buffer. Without
    // this a full-screen orb on a 5K display would rasterise ~20M pixels a
    // frame; DPR is reduced (never below 1) instead of dropping resolution
    // on smaller canvases, which keep the full retina ratio.
    const basePR = Math.min(window.devicePixelRatio || 1, 2);
    const wanted = w * h * basePR * basePR;
    const pr = wanted > MAX_BUFFER_PIXELS
      ? Math.max(1, basePR * Math.sqrt(MAX_BUFFER_PIXELS / wanted))
      : basePR;
    this.renderer.setPixelRatio(pr);

    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(w, h);
    // Composer resizes attached passes; a disabled bloom pass is already released.
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();

    // The shader works in render-target pixels; frame the HUD in the smaller
    // side with room for the glow.
    const bw = w * pr;
    const bh = h * pr;
    const eyePx = Math.min(bw, bh) * EYE_FRAME;
    const eyeU = this.eyeMat.uniforms;
    (eyeU.uCenter.value as THREE.Vector2).set(bw / 2, bh / 2);
    eyeU.uEyePx.value = eyePx;
    eyeU.uAA.value = 1 / Math.max(eyePx, 1);
  }

  setAudioLevel(v: number) {
    this.targetAudio = Number.isFinite(v) ? THREE.MathUtils.clamp(v, 0, 1) : 0;
  }
  setActive(v: boolean) {
    this.targetActive = v;
  }
  setProcessing(v: boolean) {
    this.targetProcess = v ? 1 : 0;
  }
  setHasVisual(v: boolean) {
    this.targetVisual = v;
  }
  setError(v: boolean) {
    this.targetError = v;
  }
  setMood(v: EyeMood | undefined) {
    this.targetMood = v;
  }
  wake() {
    if (this.reducedMotion) return;
    this.behavior.wake();
  }

  glanceAt(x: number, y: number) {
    if (this.reducedMotion) return;
    this.behavior.glanceAt(x, y);
  }

  /** Blink right now, unless one is already in flight. */
  blinkNow() {
    if (this.reducedMotion) return;
    this.behavior.blinkNow();
  }

  private render = () => {
    if (this.disposed) return;
    this.frame = window.requestAnimationFrame(this.render);

    const now = performance.now();
    // A quiet eye need not run its bloom chain on every display refresh.
    // Reduced motion also caps redraws during active speech/processing.
    // `active` also describes an armed wake listener: it affects appearance,
    // not whether silent listening needs a full-rate postprocessing pass.
    const idle = Math.max(this.targetAudio, this.targetProcess, this.audio, this.processAmt) < 0.02;
    const minimumFrameMs = this.reducedMotion || idle ? 1000 / 30 : 0;
    if (!this.pacer.shouldDraw(now, minimumFrameMs, this.onScreen && !document.hidden)) return;
    const dt = Math.min((now - this.lastTime) / 1000, 0.1);
    this.lastTime = now;

    // Keep the clock running so the eye doesn't jump when it reappears, but
    // skip the draw entirely while it isn't on screen.
    if (!this.onScreen) return;

    const t = (now - this.startTime) / 1000;

    // Asymmetric smoothing: snap up on audio, ease down.
    const up = 1 - Math.exp(-dt * 16);
    const down = 1 - Math.exp(-dt * 5);
    this.audio += (this.targetAudio - this.audio) * (this.targetAudio > this.audio ? up : down);
    this.processAmt += (this.targetProcess - this.processAmt) * (1 - Math.exp(-dt * 4.5));

    const b = this.behavior;
    if (this.signals.takeInterruption()) b.yieldTurn();
    b.update(t, dt, {
      audio: this.targetAudio,
      mic: this.signals.mic(),
      active: this.targetActive,
      processing: this.targetProcess > 0,
      visual: this.targetVisual,
      error: this.targetError,
      reducedMotion: this.reducedMotion,
      mood: this.targetMood,
    });

    const eyeU = this.eyeMat.uniforms;
    eyeU.uTime.value = t;
    eyeU.uMotion.value = this.reducedMotion ? 0 : 1;
    eyeU.uPupil.value = b.pupil;
    eyeU.uBlink.value = b.blink;
    (eyeU.uGaze.value as THREE.Vector2).set(b.lookX(), b.lookY());
    eyeU.uSpin.value = b.spin;
    eyeU.uEnergy.value = b.energy;
    eyeU.uAudio.value = b.flare;
    eyeU.uRing.value = b.ring;
    (eyeU.uRipple.value as THREE.Vector4).fromArray(b.ripples);
    eyeU.uError.value = b.errorAmt;
    eyeU.uZoom.value = b.zoom;
    eyeU.uScan.value = b.scan;
    eyeU.uWork.value = b.work;
    eyeU.uDim.value = b.dim;
    eyeU.uArcSpin.value = b.arcSpin;
    // The glow swells with the voice.
    if (this.bloomPass) this.bloomPass.strength = BLOOM_STRENGTH + 0.4 * Math.max(b.ring, 0) + 0.15 * b.flare;

    this.composer.render();
  };

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    // Every cleanup is independent: a damaged GPU resource must not stop
    // observer cleanup or release of the renderer/context on failure paths.
    const cleanup = [
      () => window.cancelAnimationFrame(this.frame),
      () => { if (this.pointerHandler) window.removeEventListener('pointermove', this.pointerHandler); },
      () => { if (this.scrollHandler) window.removeEventListener('scroll', this.scrollHandler, { capture: true }); },
      () => this.stopMotionPreference?.(),
      () => this.resizeObserver?.disconnect(),
      () => this.intersectionObserver?.disconnect(),
      ...this.disposables.map(item => () => item.dispose()),
      () => this.bloomPass?.dispose(),
      () => this.composer?.dispose(),
      () => this.renderer?.dispose(),
      () => this.renderer?.forceContextLoss?.(),
    ];
    for (const release of cleanup) {
      try { release(); } catch { console.warn('Jasper eye resource cleanup failed; continuing teardown.'); }
    }
    this.pointerHandler = null;
    this.scrollHandler = null;
    this.motionPreference = null;
    this.stopMotionPreference = null;
    this.resizeObserver = null;
    this.intersectionObserver = null;
    this.disposables = [];
  }
}

/* -------------------------------------------------------------------------- */
/* React wrapper                                                              */
/* -------------------------------------------------------------------------- */

export const JasperEye3D: React.FC<JasperEye3DProps> = ({
  audioLevel,
  active,
  isProcessing,
  hasVisual,
  className,
  onUnavailable,
  blinkSignal,
  error = false,
  mood,
  wakeSignal,
  glance,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [reducedEffects, setReducedEffects] = useState(false);
  const rendererRef = useRef<JasperEyeRenderer | null>(null);
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;

  // Keep the latest props in a ref so the init effect can seed state without
  // listing them as dependencies (which would tear down the scene on every
  // audio frame).
  const propsRef = useRef({ audioLevel, active, isProcessing, hasVisual, error, mood });
  propsRef.current = { audioLevel, active, isProcessing, hasVisual, error, mood };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // React StrictMode replays effects on the same host. A released WebGL
    // context cannot safely be reused: delayed loss events belong to that old
    // canvas, so each effect owns a fresh canvas and removes only its own node.
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    Object.assign(canvas.style, {
      width: '100%', height: '100%', display: 'block', background: 'transparent',
    });
    host.appendChild(canvas);

    let renderer: JasperEyeRenderer | null = null;
    setReducedEffects(false);
    delete canvas.dataset.reducedEffects;
    try {
      renderer = new JasperEyeRenderer(canvas, () => setReducedEffects(true));
      rendererRef.current = renderer;

      const p = propsRef.current;
      renderer.setAudioLevel(p.audioLevel);
      renderer.setActive(p.active);
      renderer.setProcessing(p.isProcessing);
      renderer.setHasVisual(p.hasVisual);
      renderer.setError(p.error);
      renderer.setMood(p.mood);
    } catch (error) {
      console.warn('Jasper 3D eye unavailable:', error);
      renderer?.dispose();
      rendererRef.current = null;
      canvas.remove();
      unavailableRef.current?.();
      return;
    }

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      console.warn('Jasper 3D eye lost its WebGL context');
      rendererRef.current?.dispose();
      rendererRef.current = null;
      unavailableRef.current?.();
    };
    canvas.addEventListener('webglcontextlost', handleContextLost);

    return () => {
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      renderer?.dispose();
      if (rendererRef.current === renderer) rendererRef.current = null;
      canvas.remove();
    };
  }, []);

  useEffect(() => {
    rendererRef.current?.setAudioLevel(audioLevel);
  }, [audioLevel]);

  useEffect(() => {
    rendererRef.current?.setActive(active);
  }, [active]);

  useEffect(() => {
    rendererRef.current?.setProcessing(isProcessing);
  }, [isProcessing]);

  useEffect(() => {
    rendererRef.current?.setHasVisual(hasVisual);
  }, [hasVisual]);

  useEffect(() => {
    rendererRef.current?.setError(error);
  }, [error]);

  useEffect(() => {
    rendererRef.current?.setMood(mood);
  }, [mood]);

  const firstWakeSignal = useRef(true);
  useEffect(() => {
    if (firstWakeSignal.current) {
      firstWakeSignal.current = false;
      return;
    }
    rendererRef.current?.wake();
  }, [wakeSignal]);

  const glanceRef = useRef(glance);
  glanceRef.current = glance;
  const firstGlance = useRef(true);
  useEffect(() => {
    if (firstGlance.current) {
      firstGlance.current = false;
      return;
    }
    const target = glanceRef.current;
    if (target) rendererRef.current?.glanceAt(target.x, target.y);
  }, [glance?.id]);

  const firstBlinkSignal = useRef(true);
  useEffect(() => {
    // Skip the mount pass, or the eye would blink the instant it appears.
    if (firstBlinkSignal.current) {
      firstBlinkSignal.current = false;
      return;
    }
    rendererRef.current?.blinkNow();
  }, [blinkSignal]);

  return (
    <>
    <div ref={hostRef} className={className} aria-hidden="true" />
    {reducedEffects && <p role="status" className="pointer-events-none absolute inset-x-0 bottom-32 z-40 text-center text-xs text-amber-200">Glow effects unavailable. 3D visuals remain active.</p>}
    </>
  );
};

export default JasperEye3D;
