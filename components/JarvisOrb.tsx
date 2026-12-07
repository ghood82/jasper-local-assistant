
import React, { useEffect, useMemo, useRef, useState } from 'react';

export type JarvisOrbActivity = 'sleeping' | 'listening' | 'thinking' | 'working' | 'speaking' | 'error' | 'confused';

/* -------------------------------------------------------------------------- */
/* RealisticEyeCSS — a lightweight, GPU-free cyber eye                        */
/* -------------------------------------------------------------------------- */

export type RealisticEyeState = 'idle' | 'sleeping' | 'listening' | 'speaking' | 'thinking' | 'working' | 'confused' | 'error';

interface RealisticEyeCSSProps {
  /** Pupil radius as a fraction of the iris radius (about 0.26–0.46). */
  pupil?: number;
  state?: RealisticEyeState;
  /** Blinks, glances and ring rotation. Always off under prefers-reduced-motion. */
  animate?: boolean;
  /** Soft cyan halo around the eye, tinted by state. */
  glow?: boolean;
  /**
   * Jasper's voice loudness, 0..1. While speaking, the eye and its corona
   * pulse with it instead of bouncing at a fixed tempo.
   */
  voice?: number;
  className?: string;
}

// Same geometry as the WebGL eye (JASPER_EYE_GLSL), in eye radii: the outer
// HUD ring is radius 1, the iris 0.585 and the dark socket 0.70.
const IRIS_R = 0.585;
const SOCKET_R = 0.7;
const GAZE_TRAVEL = 0.125;

const haloByState: Record<RealisticEyeState, string> = {
  idle: 'rgba(24, 150, 255, 0.30)',
  listening: 'rgba(30, 170, 255, 0.42)',
  speaking: 'rgba(60, 190, 255, 0.48)',
  thinking: 'rgba(40, 170, 255, 0.44)',
  error: 'rgba(255, 50, 40, 0.42)',
  sleeping: 'rgba(20, 110, 220, 0.18)',
  working: 'rgba(255, 130, 40, 0.34)',
  confused: 'rgba(150, 120, 255, 0.36)',
};

// Resting eye opening per mood (1 = fully open): drowsy, focused squint,
// puzzled squint.
const lidByState: Partial<Record<RealisticEyeState, number>> = { sleeping: 0.55, working: 0.86, confused: 0.8 };

/** A radial band: [radius %, colour] stops inside a transparent surround. */
const band = (stops: Array<[number, string]>) => {
  const first = stops[0][0];
  const last = stops[stops.length - 1][0];
  return `radial-gradient(circle closest-side, transparent ${first - 0.6}%, ${stops
    .map(([at, color]) => `${color} ${at}%`)
    .join(', ')}, transparent ${last + 0.6}%)`;
};

/** Conic mask with lit spans [from, to] in degrees and hard edges. */
const segments = (spans: Array<[number, number]>) => {
  const parts: string[] = [];
  for (const [from, to] of spans) parts.push(`transparent ${from}deg`, `#000 ${from}deg ${to}deg`, `transparent ${to}deg`);
  return `conic-gradient(${parts.join(', ')})`;
};

const RING_MASK_B = segments([[0, 112], [119, 236], [241, 352]]);
const RING_MASK_C = segments([[4, 38], [50, 71], [86, 140], [152, 176], [196, 250], [262, 300], [312, 346]]);
const RING_MASK_F = segments([[10, 82], [104, 170], [186, 240], [258, 330]]);
// Two orange windows: upper-left (≈255°→25°) and lower-right (≈82°→198°),
// fading to fine tails, as conic angles clockwise from 12 o'clock.
const ARC_MASK = 'conic-gradient(#000 0deg, transparent 26deg, transparent 82deg, #000 122deg, #000 152deg, transparent 198deg, transparent 254deg, #000 298deg, #000 342deg, #000 360deg)';

const RINGS: Array<{ background: string; mask?: string; spin?: string }> = [
  // Deep-blue fill, inner fine line and haze.
  {
    background: [
      band([[71.8, 'rgba(80, 205, 255, 0.8)']]),
      'radial-gradient(circle closest-side, transparent 70%, rgba(2, 40, 110, 0.4) 74%, rgba(2, 30, 90, 0.3) 90%, rgba(4, 60, 150, 0.4) 97%, transparent 99.5%)',
    ].join(', '),
  },
  // Main thick band with a white-hot core, three long arcs.
  {
    background: band([[75.6, 'rgba(10, 90, 190, 0.75)'], [77, 'rgba(50, 200, 255, 1)'], [78.9, 'rgba(235, 252, 255, 1)'], [80.8, 'rgba(50, 200, 255, 1)'], [82.2, 'rgba(10, 90, 190, 0.65)']]),
    mask: RING_MASK_B,
    spin: 'jxe-spin 95s linear infinite',
  },
  // Medium counter-rotating arcs.
  {
    background: band([[83.4, 'rgba(60, 200, 255, 0.9)'], [84.2, 'rgba(210, 248, 255, 1)'], [85, 'rgba(60, 200, 255, 0.9)']]),
    mask: RING_MASK_C,
    spin: 'jxe-spin-rev 130s linear infinite',
  },
  // Thin full line and fine ticks.
  {
    background: [
      band([[87.3, 'rgba(80, 205, 255, 0.85)']]),
    ].join(', '),
  },
  {
    background: band([[88.5, 'rgba(60, 185, 255, 0.75)'], [90, 'rgba(60, 185, 255, 0.75)']]),
    mask: 'repeating-conic-gradient(#000 0deg 0.8deg, transparent 0.8deg 3deg)',
    spin: 'jxe-spin 240s linear infinite',
  },
  {
    background: band([[88.3, 'rgba(210, 245, 255, 0.95)'], [91.2, 'rgba(210, 245, 255, 0.95)']]),
    mask: 'repeating-conic-gradient(#000 0deg 1.3deg, transparent 1.3deg 30deg)',
    spin: 'jxe-spin 240s linear infinite',
  },
  // Outer band of dashes.
  {
    background: band([[93, 'rgba(60, 195, 255, 0.6)'], [94.4, 'rgba(60, 195, 255, 0.6)']]),
    mask: 'repeating-conic-gradient(#000 0deg 4.6deg, transparent 4.6deg 8.2deg)',
    spin: 'jxe-spin 60s linear infinite',
  },
  // Faint outermost sweeps.
  {
    background: band([[97.5, 'rgba(60, 185, 255, 0.7)']]),
    mask: RING_MASK_F,
    spin: 'jxe-spin-rev 200s linear infinite',
  },
];

const IRIS_BACKGROUND = [
  // Darker toward the outer edge.
  'radial-gradient(circle closest-side, transparent 78%, rgba(0, 10, 34, 0.5) 91%, rgba(0, 4, 16, 0.92) 100%)',
  // White hairline fibres and brighter cyan strands at mixed periods, so the
  // pattern never looks regular.
  'repeating-conic-gradient(from 0deg, rgba(230, 247, 255, 0.8) 0deg 0.35deg, transparent 0.6deg 2.3deg)',
  'repeating-conic-gradient(from 2deg, rgba(230, 247, 255, 0.6) 0deg 0.25deg, transparent 0.5deg 5.3deg)',
  'repeating-conic-gradient(from 1deg, rgba(143, 216, 255, 0.7) 0deg 0.8deg, transparent 1.2deg 3.1deg)',
  'repeating-conic-gradient(from 3deg, rgba(0, 20, 70, 0.4) 0deg 1.1deg, transparent 1.6deg 4.7deg)',
  'radial-gradient(circle closest-side, #2f95f5 30%, #3fa9ff 55%, #58b8ff 72%, #1f6fd0 88%, #06285e 100%)',
].join(', ');

const LIGHTNING_BACKGROUND = [
  'repeating-conic-gradient(from 5deg, rgba(235, 250, 255, 0.95) 0deg 0.45deg, transparent 0.8deg 9deg)',
  'repeating-conic-gradient(from 11deg, rgba(170, 225, 255, 0.7) 0deg 0.3deg, transparent 0.6deg 23deg)',
].join(', ');

const usePrefersReducedMotion = () => {
  const [reduced, setReduced] = useState(() => {
    try {
      return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    } catch {
      return false;
    }
  });
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return undefined;
    const update = () => setReduced(query.matches);
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', update);
      return () => query.removeEventListener('change', update);
    }
    if (typeof query.addListener === 'function') {
      query.addListener(update);
      return () => query.removeListener(update);
    }
    return undefined;
  }, []);
  return reduced;
};

const EYE_CSS = `
  @keyframes jxe-spin { to { transform: rotate(360deg); } }
  @keyframes jxe-spin-rev { to { transform: rotate(-360deg); } }
  @keyframes jxe-talk { from { scale: 1; } to { scale: 1.03; } }
  @keyframes jxe-shake { 0%, 100% { translate: 0 0; } 15% { translate: -3.5% 0; } 30% { translate: 3% 0; } 45% { translate: -2.2% 0; } 60% { translate: 1.6% 0; } 75% { translate: -0.8% 0; } }
  @keyframes jxe-wobble { 0%, 100% { rotate: -4deg; } 50% { rotate: 4deg; } }
  @keyframes jxe-breathe { 0%, 100% { scale: 0.985; } 50% { scale: 1.005; } }
  @keyframes jxe-listen { 0%, 100% { scale: 1.01; } 50% { scale: 1.03; } }
  @media (prefers-reduced-motion: reduce) {
    [data-jasper-eye="css"] * { animation: none !important; transition: none !important; }
  }
`;

const fill: React.CSSProperties = { position: 'absolute', inset: 0, borderRadius: '50%' };

export const RealisticEyeCSS: React.FC<RealisticEyeCSSProps> = ({
  pupil = 0.4,
  state = 'idle',
  animate = true,
  glow = true,
  voice,
  className,
}) => {
  const reducedMotion = usePrefersReducedMotion();
  const alive = animate && !reducedMotion;
  const pulse = alive && state === 'speaking' && voice !== undefined ? Math.max(0, Math.min(1, voice)) : null;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [blinking, setBlinking] = useState(false);
  const [gaze, setGaze] = useState({ x: 0, y: 0 });
  const stateRef = useRef(state);
  stateRef.current = state;
  const pointerAtRef = useRef(-Infinity);

  // Blinks every 4–9 s: the iris squeezes to a glowing slit (~180 ms).
  useEffect(() => {
    if (!alive) {
      setBlinking(false);
      return undefined;
    }
    let timer = 0;
    const schedule = (delay: number) => {
      timer = window.setTimeout(() => {
        setBlinking(true);
        const sleepy = stateRef.current === 'sleeping';
        timer = window.setTimeout(() => {
          setBlinking(false);
          schedule((3500 + Math.random() * 3500) * (sleepy ? 1.5 : 1));
        }, sleepy ? 260 : 120);
      }, delay);
    };
    schedule(1600 + Math.random() * 2400);
    return () => window.clearTimeout(timer);
  }, [alive]);

  // Glances every 1.5–4 s; the pointer wins while it is moving.
  useEffect(() => {
    if (!alive) {
      setGaze({ x: 0, y: 0 });
      return undefined;
    }
    let timer = 0;
    const step = () => {
      if (performance.now() - pointerAtRef.current > 2500) {
        const current = stateRef.current;
        if (current === 'thinking') {
          const side = Math.random() < 0.7 ? -1 : 1;
          setGaze({ x: side * (0.45 + Math.random() * 0.25), y: 0.4 + Math.random() * 0.25 });
        } else if (current === 'working') {
          setGaze({ x: (Math.random() - 0.5) * 0.3, y: -0.05 + (Math.random() - 0.5) * 0.12 });
        } else if (current === 'confused') {
          setGaze({ x: 0.55 + (Math.random() - 0.5) * 0.2, y: 0.5 + (Math.random() - 0.5) * 0.2 });
        } else if (current === 'listening') {
          setGaze({ x: (Math.random() - 0.5) * 0.25, y: (Math.random() - 0.5) * 0.2 });
        } else if (current === 'sleeping') {
          setGaze({ x: (Math.random() * 2 - 1) * 0.5, y: -0.2 - Math.random() * 0.25 });
        } else if (Math.random() < 0.25) {
          setGaze({ x: 0, y: 0 });
        } else {
          const spread = current === 'speaking' ? 0.4 : Math.random() < 0.6 ? 0.55 : 0.9;
          setGaze({ x: (Math.random() * 2 - 1) * spread, y: (Math.random() * 2 - 1) * spread * 0.75 });
        }
      }
      const mood = stateRef.current;
      const base = mood === 'thinking' ? 400 : mood === 'working' ? 600 : mood === 'sleeping' ? 4000 : 1500;
      const spread = mood === 'thinking' ? 900 : mood === 'working' ? 800 : mood === 'sleeping' ? 4000 : 2500;
      timer = window.setTimeout(step, base + Math.random() * spread);
    };
    timer = window.setTimeout(step, 900 + Math.random() * 1200);

    let frame = 0;
    let last: PointerEvent | null = null;
    const follow = () => {
      frame = 0;
      const root = rootRef.current;
      if (!root || !last) return;
      const rect = root.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return;
      // Normalise against a generous area so a far pointer means full travel.
      const reach = Math.max(rect.width, rect.height) * 1.5;
      const nx = (last.clientX - (rect.left + rect.width / 2)) / reach;
      const ny = -(last.clientY - (rect.top + rect.height / 2)) / reach;
      const clamp = (v: number) => Math.max(-0.9, Math.min(0.9, v));
      pointerAtRef.current = performance.now();
      setGaze({ x: clamp(nx), y: clamp(ny) });
    };
    const onPointer = (event: PointerEvent) => {
      last = event;
      if (!frame) frame = window.requestAnimationFrame(follow);
    };
    window.addEventListener('pointermove', onPointer, { passive: true });
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onPointer);
    };
  }, [alive]);

  // Callers pass a physiological pupil (~0.3–0.43); the cyber eye's pupil
  // reads a little larger.
  const pupilFrac = Math.max(0.24, Math.min(0.56, pupil * 1.1));
  const pupilPct = pupilFrac * 100;
  const gx = gaze.x * GAZE_TRAVEL;
  const gy = -gaze.y * GAZE_TRAVEL;
  const energetic = state === 'speaking' || state === 'thinking' || state === 'working';
  const error = state === 'error';
  const lid = lidByState[state] ?? 1;
  // Whole-eye body language per mood (uses the independent scale/translate/
  // rotate properties so it never fights the centring transform).
  const bodyAnimation = !alive ? 'none'
    : state === 'speaking' ? (pulse === null ? 'jxe-talk 0.42s ease-in-out infinite alternate' : 'none')
      : state === 'error' ? 'jxe-shake 0.7s ease-out 1'
        : state === 'confused' ? 'jxe-wobble 2.6s ease-in-out infinite'
          : state === 'sleeping' ? 'jxe-breathe 5s ease-in-out infinite'
            : state === 'listening' ? 'jxe-listen 2.4s ease-in-out infinite'
              : 'none';

  const coronaBackground = useMemo(() => [
    'repeating-conic-gradient(from 0deg, rgba(255, 214, 130, 0.55) 0deg 0.5deg, transparent 0.8deg 2.1deg)',
    'repeating-conic-gradient(from 2deg, rgba(80, 12, 0, 0.6) 0deg 0.9deg, transparent 1.3deg 3.3deg)',
    `radial-gradient(circle closest-side, #2a0500 ${pupilPct}%, #d84a04 ${pupilPct + 5}%, #ff720c ${pupilPct + 11}%, #e05806 ${pupilPct + 18}%, #a03000 ${pupilPct + 26}%)`,
  ].join(', '), [pupilPct]);
  const coronaMask = `radial-gradient(circle closest-side, #000 ${pupilPct + 9}%, rgba(0, 0, 0, 0.55) ${pupilPct + 16}%, transparent ${pupilPct + 25}%)`;

  const glide = alive ? 'transform 900ms cubic-bezier(0.45, 0, 0.2, 1)' : 'none';
  const blinkEase = alive ? `transform ${blinking ? 80 : 100}ms cubic-bezier(0.4, 0, 0.2, 1)` : 'none';
  const ringFilter = [
    `drop-shadow(0 0 1.1cqmin ${error ? 'rgba(255, 60, 40, 0.9)' : 'rgba(60, 200, 255, 0.9)'})`,
    error ? 'grayscale(1) sepia(1) saturate(6) hue-rotate(-55deg) brightness(1.05)' : '',
    energetic ? 'brightness(1.18)' : state === 'listening' ? 'brightness(1.08)' : state === 'sleeping' ? 'brightness(0.62) saturate(0.8)' : '',
  ].filter(Boolean).join(' ');

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className={className}
      data-jasper-eye="css"
      style={{ position: 'relative', width: '100%', height: '100%', containerType: 'size' }}
    >
      <style>{EYE_CSS}</style>
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: 'min(100cqw, 100cqh)',
          aspectRatio: '1 / 1',
          transform: 'translate(-50%, -50%)',
          animation: bodyAnimation,
          scale: pulse === null ? undefined : String(1 + pulse * 0.035),
          transition: pulse === null ? undefined : 'scale 90ms linear',
        }}
        key={state === 'error' ? 'error' : 'eye'}
      >
        {glow && (
          <div
            style={{
              position: 'absolute',
              inset: '-9%',
              borderRadius: '50%',
              background: `radial-gradient(circle closest-side, ${haloByState[state]} 78%, transparent 100%)`,
              transition: 'background 600ms ease',
            }}
          />
        )}
        {/* Black disc, so the eye reads the same on light and dark pages. */}
        <div style={{ ...fill, background: '#000', overflow: 'hidden' }}>
          {/* Cyan HUD bands. */}
          <div style={{ ...fill, filter: ringFilter, transition: 'filter 600ms ease' }}>
            {RINGS.map((ring, index) => (
              <div
                key={index}
                style={{
                  ...fill,
                  background: ring.background,
                  WebkitMaskImage: ring.mask,
                  maskImage: ring.mask,
                  animation: alive && ring.spin ? ring.spin : 'none',
                }}
              />
            ))}
          </div>

          {/* Dark socket holding the iris; it clips the iris as it glances. */}
          <div
            style={{
              position: 'absolute',
              inset: `${(1 - SOCKET_R) * 50}%`,
              borderRadius: '50%',
              overflow: 'hidden',
            }}
          >
            <div style={{ ...fill, transform: `translate(${((gx / (2 * SOCKET_R)) * 100).toFixed(2)}%, ${((gy / (2 * SOCKET_R)) * 100).toFixed(2)}%)`, transition: glide }}>
              <div style={{ ...fill, transform: `scaleY(${blinking ? 0.05 : lid})`, transition: blinking ? blinkEase : alive ? 'transform 500ms cubic-bezier(0.4, 0, 0.2, 1)' : 'none' }}>
                <div
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: `${((IRIS_R / SOCKET_R) * 100).toFixed(2)}%`,
                    aspectRatio: '1 / 1',
                    borderRadius: '50%',
                    transform: 'translate(-50%, -50%)',
                    background: IRIS_BACKGROUND,
                    boxShadow: '0 0 2.2cqmin rgba(20, 110, 255, 0.45)',
                  }}
                >
                  {/* Lightning-like white strands through the middle of the iris. */}
                  <div
                    style={{
                      ...fill,
                      background: LIGHTNING_BACKGROUND,
                      WebkitMaskImage: 'radial-gradient(circle closest-side, transparent 45%, #000 62%, #000 80%, transparent 96%)',
                      maskImage: 'radial-gradient(circle closest-side, transparent 45%, #000 62%, #000 80%, transparent 96%)',
                      opacity: 0.7,
                    }}
                  />
                  {/* Fiery orange corona around the pupil. */}
                  <div
                    style={{
                      ...fill,
                      background: coronaBackground,
                      WebkitMaskImage: coronaMask,
                      maskImage: coronaMask,
                      // The voice flares the corona outward and hotter.
                      scale: pulse === null ? undefined : String(1 + pulse * 0.1),
                      filter: pulse === null ? undefined : `brightness(${1 + pulse * 0.7})`,
                      transition: reducedMotion ? 'none'
                        : pulse === null ? 'all 450ms ease' : 'all 450ms ease, scale 90ms linear, filter 90ms linear',
                    }}
                  />
                  {/* Pupil. */}
                  <div
                    style={{
                      position: 'absolute',
                      left: '50%',
                      top: '50%',
                      width: `${pupilPct}%`,
                      aspectRatio: '1 / 1',
                      borderRadius: '50%',
                      transform: 'translate(-50%, -50%)',
                      background: 'radial-gradient(circle closest-side, #000 84%, rgba(0, 0, 0, 0.8) 93%, transparent 100%)',
                      transition: reducedMotion ? 'width 900ms ease' : 'width 450ms cubic-bezier(0.25, 1, 0.5, 1)',
                    }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Thinking: a bright radar sweep circles the HUD rings. */}
          {state === 'thinking' && alive && (
            <div
              style={{
                ...fill,
                background: 'conic-gradient(from 0deg, rgba(160, 235, 255, 0.85) 0deg, rgba(60, 190, 255, 0.35) 18deg, transparent 60deg, transparent 360deg)',
                WebkitMaskImage: 'radial-gradient(circle closest-side, transparent 71%, #000 73%, #000 96%, transparent 98%)',
                maskImage: 'radial-gradient(circle closest-side, transparent 71%, #000 73%, #000 96%, transparent 98%)',
                mixBlendMode: 'screen',
                animation: 'jxe-spin-rev 2.4s linear infinite',
              }}
            />
          )}

          {/* Orange arcs hugging the iris; they lean with the gaze and orbit. */}
          <div style={{ ...fill, transform: `translate(${(gx * 0.45 * 50).toFixed(2)}%, ${(gy * 0.45 * 50).toFixed(2)}%)`, transition: glide }}>
            <div
              style={{
                ...fill,
                filter: `drop-shadow(0 0 1.3cqmin ${error ? 'rgba(255, 40, 20, 0.95)' : 'rgba(255, 110, 10, 0.95)'})${error ? ' hue-rotate(-25deg)' : ''}`,
                // Working: the orange arcs become a fast loader.
                animation: alive ? (state === 'working' ? 'jxe-spin 1.3s linear infinite' : state === 'thinking' ? 'jxe-spin 24s linear infinite' : 'jxe-spin 70s linear infinite') : 'none',
              }}
            >
              <div
                style={{
                  ...fill,
                  background: band([[64.4, 'rgba(140, 26, 0, 0.5)'], [65.9, 'rgba(255, 77, 0, 1)'], [67.2, 'rgba(255, 150, 60, 1)'], [68.5, 'rgba(255, 77, 0, 1)'], [70.2, 'rgba(140, 26, 0, 0.45)']]),
                  WebkitMaskImage: ARC_MASK,
                  maskImage: ARC_MASK,
                }}
              />
            </div>
          </div>

          {/* Blink glow: a soft horizontal glow only while the eye blinks. */}
          <div style={{ ...fill, transform: `translateY(${(gy * 50).toFixed(2)}%)`, transition: glide }}>
            <div
              style={{
                position: 'absolute',
                left: '26%',
                right: '26%',
                top: '50%',
                height: '3cqmin',
                transform: 'translateY(-50%)',
                borderRadius: '50%',
                background: 'radial-gradient(closest-side, rgba(200, 240, 255, 0.95), rgba(60, 170, 255, 0.5) 45%, transparent 100%)',
                opacity: blinking ? 1 : 0,
                transition: alive ? 'opacity 80ms ease' : 'none',
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

/* -------------------------------------------------------------------------- */
/* JarvisOrb — dashboard eye button                                           */
/* -------------------------------------------------------------------------- */

interface JarvisOrbProps {
  isActive: boolean;
  isProcessing: boolean;
  mode: 'default' | 'critical' | 'minimal';
  audioLevel?: number;
  activity?: JarvisOrbActivity;
  /** Optional click handler for the orb button (clicks still bubble to parent wrappers). */
  onActivate?: () => void;
  /** Bump this counter/timestamp to fire a one-shot wake "pop" animation. */
  wakePulse?: number;
}

const activityAria: Record<JarvisOrbActivity, string> = {
  sleeping: 'Jasper sleeping',
  listening: 'Jasper listening',
  thinking: 'Jasper thinking',
  working: 'Jasper working',
  speaking: 'Jasper speaking',
  error: 'Jasper hit a problem',
  confused: 'Jasper did not catch that',
};

const activityEyeState: Record<JarvisOrbActivity, RealisticEyeState> = {
  sleeping: 'sleeping',
  listening: 'listening',
  thinking: 'thinking',
  working: 'working',
  speaking: 'speaking',
  error: 'error',
  confused: 'confused',
};

export const JarvisOrb: React.FC<JarvisOrbProps> = ({ isActive, isProcessing, mode, audioLevel = 0, activity, onActivate, wakePulse }) => {
  const level = isActive ? Math.max(0, Math.min(1, audioLevel)) : 0;
  const speaking = level > 0.045;
  const resolvedActivity: JarvisOrbActivity = activity || (
    isProcessing ? 'working' : isActive ? (speaking ? 'speaking' : 'listening') : 'sleeping'
  );
  const eyeState: RealisticEyeState = mode === 'critical' ? 'error' : activityEyeState[resolvedActivity];

  // Pupil: dilated at rest and while listening, narrower while talking or thinking.
  const pupil = resolvedActivity === 'speaking'
    ? 0.33 - level * 0.07
    : resolvedActivity === 'thinking' || resolvedActivity === 'working'
      ? 0.31
      : resolvedActivity === 'listening'
        ? 0.43
        : resolvedActivity === 'error'
          ? 0.36
          : 0.4;

  // One-shot wake "pop" when wakePulse changes.
  const [wakeActive, setWakeActive] = useState(false);
  const wakePulseRef = useRef<number | undefined>(wakePulse);
  useEffect(() => {
    if (wakePulse === undefined || wakePulse === wakePulseRef.current) return;
    wakePulseRef.current = wakePulse;
    setWakeActive(true);
    const timeout = window.setTimeout(() => setWakeActive(false), 350);
    return () => window.clearTimeout(timeout);
  }, [wakePulse]);

  return (
    <button
      type="button"
      className={`group relative m-0 flex h-36 w-36 cursor-pointer appearance-none items-center justify-center rounded-full border-0 bg-transparent p-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0a84ff]/70 ${wakeActive ? 'jasper-orb-wake' : ''}`}
      aria-label={isActive ? `Disconnect Jasper, currently ${resolvedActivity}` : `${activityAria[resolvedActivity]}. Connect Jasper`}
      aria-pressed={isActive}
      onClick={onActivate}
    >
      <style>{`
        @keyframes jasper-orb-wake-pop {
          0% { transform: scale(1); }
          45% { transform: scale(1.08); }
          100% { transform: scale(1); }
        }
        .jasper-orb-wake .jasper-orb-eye {
          animation: jasper-orb-wake-pop 350ms cubic-bezier(0.32, 0.72, 0, 1);
        }
        @media (prefers-reduced-motion: reduce) {
          .jasper-orb-wake .jasper-orb-eye { animation: none !important; }
          .jasper-orb-eye { transition: none !important; }
        }
      `}</style>
      <div
        className="jasper-orb-eye relative h-full w-full transition-transform duration-300 group-hover:scale-[1.03]"
        style={{
          filter: mode === 'minimal' ? 'grayscale(1) contrast(1.05)' : undefined,
          opacity: resolvedActivity === 'sleeping' ? 0.86 : 1,
          transition: 'opacity 500ms ease, transform 300ms cubic-bezier(0.32, 0.72, 0, 1)',
        }}
      >
        <RealisticEyeCSS pupil={pupil} state={eyeState} voice={Math.min(1, level * 2.2)} />
      </div>
    </button>
  );
};
