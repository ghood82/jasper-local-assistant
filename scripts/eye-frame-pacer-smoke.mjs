import assert from 'node:assert/strict';
import { EyeFramePacer } from '../utils/eyeFramePacer.ts';

// Deterministic jitter, so a failure reproduces.
let seed = 7;
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};

/**
 * Drives a pacer with a simulated display. `minimumFrameMs(t)` is the eye's own
 * limit, `hitchAt(i)` adds a main-thread stall before frame i, and `drawCostMs`
 * delays the next frame after a draw (a GPU that can't keep up).
 */
function simulate({ hz, seconds, minimumFrameMs = () => 0, hitchAt = () => 0, drawCostMs = 0, jitterMs = 0.6, pacer = new EyeFramePacer(), start = 1000 }) {
  const refresh = 1000 / hz;
  const draws = [];
  const limits = [];
  let t = start;
  let owed = 0;
  for (let i = 0; t < start + seconds * 1000; i++) {
    // A frame arrives on the next refresh after any stall or draw cost.
    const delay = owed + hitchAt(i);
    t += refresh * Math.max(1, Math.ceil((delay + refresh) / refresh - 1e-9)) + (random() - 0.5) * 2 * jitterMs;
    owed = 0;
    if (pacer.shouldDraw(t, minimumFrameMs(t))) {
      draws.push(t);
      owed = drawCostMs;
    }
    limits.push([t, pacer.limitMs]);
  }
  return { draws, limits, pacer, end: t };
}

function window(draws, from, to) {
  const inside = draws.filter(t => t >= from && t < to);
  const gaps = inside.slice(1).map((t, i) => t - inside[i]);
  return { fps: inside.length / ((to - from) / 1000), minGap: Math.min(...gaps), maxGap: Math.max(...gaps) };
}

const IDLE = () => 1000 / 30;

// A quiet eye draws an even 30 fps; no more alternating 33 ms and 50 ms frames.
for (const hz of [60, 120]) {
  const { draws } = simulate({ hz, seconds: 10, minimumFrameMs: IDLE });
  const w = window(draws, 4000, 11000);
  assert.ok(w.fps >= 29 && w.fps <= 31.5, `${hz} Hz idle: expected ~30 fps, got ${w.fps.toFixed(1)}`);
  assert.ok(w.maxGap < 36 && w.minGap > 30, `${hz} Hz idle: uneven gaps ${w.minGap.toFixed(1)}–${w.maxGap.toFixed(1)} ms`);
}

// A speaking eye draws every refresh.
{
  const { draws } = simulate({ hz: 60, seconds: 5, minimumFrameMs: () => 0 });
  const w = window(draws, 2000, 6000);
  assert.ok(w.fps > 58, `60 Hz speaking: expected ~60 fps, got ${w.fps.toFixed(1)}`);
}

// A single hiccup never limits the eye.
{
  const { limits } = simulate({ hz: 60, seconds: 10, minimumFrameMs: () => 0, hitchAt: i => (i === 3 || i === 300 ? 150 : 0) });
  assert.ok(limits.every(([, limit]) => limit === 0), 'one hiccup should not limit the eye');
}

// Several hiccups in a row (opening Orb mode, a busy moment) may limit it briefly,
// but it is back to full rate within two seconds and never stays stuck.
for (const [label, minimumFrameMs] of [['idle', IDLE], ['speaking', () => 0]]) {
  for (const hitchStart of [3, 400]) {
    const { draws, limits } = simulate({ hz: 60, seconds: 20, minimumFrameMs, hitchAt: i => (i >= hitchStart && i < hitchStart + 4 ? 120 : 0) });
    const hitchEnd = limits[hitchStart + 4][0];
    const stuck = limits.filter(([t, limit]) => t > hitchEnd + 2000 && limit > 0);
    assert.equal(stuck.length, 0, `${label}, hiccups at frame ${hitchStart}: limit should clear within 2 s`);
    const after = window(draws, hitchEnd + 2500, 20000);
    assert.ok(after.fps > (label === 'idle' ? 29 : 58), `${label}: expected full rate after hiccups, got ${after.fps.toFixed(1)} fps`);
  }
}

// A GPU that really can't keep up is limited quickly, stays limited, and spends
// at most about a quarter of the time drawing, so the rest of Jasper stays responsive.
for (const drawCostMs of [45, 120]) {
  const { limits, draws } = simulate({ hz: 60, seconds: 30, minimumFrameMs: () => 0, drawCostMs });
  const firstLimit = limits.find(([, limit]) => limit > 0);
  assert.ok(firstLimit && firstLimit[0] - 1000 < 1000, `slow GPU (${drawCostMs} ms): should be limited within a second`);
  assert.ok(limits.filter(([t]) => t > 3000).every(([, limit]) => limit > 0), `slow GPU (${drawCostMs} ms): should stay limited`);
  const inside = draws.filter(t => t >= 5000 && t < 31000);
  const busy = (inside.length * drawCostMs) / 26000;
  assert.ok(busy <= 0.3, `slow GPU (${drawCostMs} ms): drawing should take at most about a quarter of the time, took ${(busy * 100).toFixed(0)}%`);
  assert.ok(inside.length / 26 >= 1, `slow GPU (${drawCostMs} ms): the eye should keep moving, drew ${(inside.length / 26).toFixed(1)} fps`);
}

// Once the GPU is fast again (a heavy moment passes), the limit goes away.
{
  const { limits } = simulate({ hz: 60, seconds: 20, minimumFrameMs: IDLE, drawCostMs: 0, hitchAt: () => 0 });
  assert.ok(limits.every(([, limit]) => limit === 0), 'a cheap eye is never limited');
  const pacer = new EyeFramePacer();
  const { end } = simulate({ hz: 60, seconds: 10, minimumFrameMs: () => 0, drawCostMs: 60, pacer });
  assert.ok(pacer.limitMs > 0, 'slow drawing limits the eye');
  simulate({ hz: 60, seconds: 5, minimumFrameMs: () => 0, drawCostMs: 0, pacer, start: end });
  assert.equal(pacer.limitMs, 0, 'cheap drawing lifts the limit again');
}

// The flat renderer only paces; it never adds a limit.
{
  const pacer = new EyeFramePacer({ adaptive: false });
  simulate({ hz: 60, seconds: 10, minimumFrameMs: () => 0, drawCostMs: 45, pacer });
  assert.equal(pacer.limitMs, 0);
}

console.log('eye frame pacer smoke passed');
