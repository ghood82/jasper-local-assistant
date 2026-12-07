import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-hand-tracker-'));
try {
  const outfile = path.join(root, 'tracker.mjs');
  await build({ entryPoints: ['utils/handControl/HandTracker.ts'], outfile, bundle: true, format: 'esm', platform: 'browser', logLevel: 'silent' });
  const { HandTracker } = await import(pathToFileURL(outfile));
  globalThis.window = { setTimeout, clearTimeout, location: { origin: 'http://127.0.0.1:43195' } };
  globalThis.cancelAnimationFrame = () => {};
  let resolveCamera;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: { getUserMedia: () => new Promise(resolve => { resolveCamera = resolve; }) } } });
  const stopped = [];
  const stream = { getTracks: () => [{ stop: () => stopped.push(true) }] };
  const video = { srcObject: null, play: async () => {} };
  const tracker = new HandTracker(video);
  const starting = tracker.start();
  tracker.stop();
  resolveCamera(stream);
  await starting;
  assert.equal(stopped.length, 1);
  assert.equal(video.srcObject, null);
  assert.equal(tracker.ready, false);
  let terminated = 0;
  let worker;
  globalThis.Worker = class {
    constructor() { worker = this; }
    postMessage(message) { if (message.type === 'init') queueMicrotask(() => this.onmessage({ data: { type: 'error', message: 'offline fixture failure' } })); }
    terminate() { terminated++; }
  };
  const errors = [];
  const failing = new HandTracker(video, { onError: error => errors.push(error.message) });
  const failingStart = failing.start();
  resolveCamera(stream);
  await failingStart;
  assert.equal(stopped.length, 2, 'model failure releases owned camera');
  assert.equal(terminated, 1, 'model failure terminates owned worker');
  assert.equal(video.srcObject, null);
  assert.deepEqual(errors, ['offline fixture failure']);
  console.log('HandTracker late-camera cancellation and model-failure media/worker cleanup passed with device mocks.');
} finally { await fs.rm(root, { recursive: true, force: true }); }
