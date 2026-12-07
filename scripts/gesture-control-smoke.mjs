import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  GestureInterpreter,
  classifyHandGesture,
  hasTwentyOneLandmarks,
  mapIndexFingerToViewport,
} from '../utils/gestureControl.ts';

const makeHand = ({ indexX = 0.25, indexY = 0.25, thumbX = 0.45, thumbY = 0.35 } = {}) => {
  const hand = Array.from({ length: 21 }, (_, index) => ({
    x: 0.5 + index * 0.001,
    y: 0.7,
    z: 0,
  }));
  hand[4] = { x: thumbX, y: thumbY, z: 0 };
  hand[5] = { x: indexX, y: 0.55, z: 0 };
  hand[6] = { x: indexX, y: 0.38, z: 0 };
  hand[8] = { x: indexX, y: indexY, z: 0 };
  return hand;
};

const makePoseHand = (pose) => {
  const hand = makeHand({ indexY: 0.66, thumbX: 0.38, thumbY: 0.48 });
  hand[3] = { x: 0.38, y: 0.48, z: 0 };
  hand[6] = { x: 0.25, y: 0.52, z: 0 };
  hand[8] = { x: 0.25, y: 0.66, z: 0 };
  hand[10] = { x: 0.34, y: 0.52, z: 0 };
  hand[12] = { x: 0.34, y: 0.66, z: 0 };
  hand[14] = { x: 0.43, y: 0.53, z: 0 };
  hand[16] = { x: 0.43, y: 0.67, z: 0 };
  hand[18] = { x: 0.52, y: 0.54, z: 0 };
  hand[20] = { x: 0.52, y: 0.68, z: 0 };

  if (pose === 'open_palm') {
    hand[8] = { x: 0.25, y: 0.22, z: 0 };
    hand[12] = { x: 0.34, y: 0.2, z: 0 };
    hand[16] = { x: 0.43, y: 0.23, z: 0 };
    hand[20] = { x: 0.52, y: 0.26, z: 0 };
  }

  if (pose === 'victory') {
    hand[8] = { x: 0.25, y: 0.22, z: 0 };
    hand[12] = { x: 0.34, y: 0.2, z: 0 };
  }

  if (pose === 'thumb_up') {
    hand[3] = { x: 0.38, y: 0.46, z: 0 };
    hand[4] = { x: 0.38, y: 0.3, z: 0 };
  }

  if (pose === 'thumb_down') {
    hand[3] = { x: 0.38, y: 0.46, z: 0 };
    hand[4] = { x: 0.38, y: 0.64, z: 0 };
  }

  return hand;
};

assert.equal(hasTwentyOneLandmarks(makeHand()), true);
assert.equal(hasTwentyOneLandmarks(makeHand().slice(0, 20)), false);

const hoverHand = makeHand();
const hover = classifyHandGesture(hoverHand);
assert.equal(hover.valid, true);
assert.equal(hover.isIndexExtended, true);
assert.equal(hover.isPinching, false);
assert.equal(hover.command, null);

assert.equal(classifyHandGesture(makePoseHand('open_palm')).command, 'open_palm');
assert.equal(classifyHandGesture(makePoseHand('victory')).command, 'victory');
assert.equal(classifyHandGesture(makePoseHand('thumb_up')).command, 'thumb_up');
assert.equal(classifyHandGesture(makePoseHand('thumb_down')).command, 'thumb_down');
assert.equal(classifyHandGesture(makePoseHand('closed_fist')).command, 'closed_fist');

const mapped = mapIndexFingerToViewport(hoverHand, { width: 1000, height: 500 }, true);
assert.equal(mapped.x, 750, 'mirrorX maps the camera image to natural screen direction');
assert.equal(mapped.y, 125);

const interpreter = new GestureInterpreter({
  mode: 'in_app',
  smoothing: 1,
  pinchFramesRequired: 3,
  releaseFramesRequired: 2,
  lostFramesRequired: 2,
});

let update = interpreter.update(hoverHand, { width: 1000, height: 500 }, 1, 12);
assert.equal(update.state.phase, 'hover');
assert.equal(update.events.some(event => event.type === 'move'), true);
assert.equal(update.state.landmarksTracked, 21);

const pinchHand = makeHand({ indexX: 0.25, indexY: 0.25, thumbX: 0.255, thumbY: 0.255 });
update = interpreter.update(pinchHand, { width: 1000, height: 500 }, 2, 18);
assert.equal(update.events.some(event => event.type === 'down'), false);
update = interpreter.update(pinchHand, { width: 1000, height: 500 }, 3, 20);
assert.equal(update.events.some(event => event.type === 'down'), false);
update = interpreter.update(pinchHand, { width: 1000, height: 500 }, 4, 22);
assert.equal(update.state.phase, 'grab');
assert.equal(update.events.some(event => event.type === 'down'), true);

update = interpreter.update(hoverHand, { width: 1000, height: 500 }, 5, 24);
assert.equal(update.state.phase, 'grab', 'release requires hysteresis');
update = interpreter.update(hoverHand, { width: 1000, height: 500 }, 6, 26);
assert.equal(update.state.phase, 'hover');
assert.equal(update.events.some(event => event.type === 'up'), true);

interpreter.update(pinchHand, { width: 1000, height: 500 }, 7, 28);
interpreter.update(pinchHand, { width: 1000, height: 500 }, 8, 31);
update = interpreter.update(pinchHand, { width: 1000, height: 500 }, 9, 35);
assert.equal(update.state.phase, 'grab');
update = interpreter.update(null, { width: 1000, height: 500 }, 10, 40);
assert.equal(update.state.phase, 'grab');
update = interpreter.update(null, { width: 1000, height: 500 }, 11, 44);
assert.equal(update.state.phase, 'lost');
assert.equal(update.events.some(event => event.type === 'up'), false, 'lost tracking should hold pose, not fire a pinch-up');
assert.equal(update.events.some(event => event.type === 'lost'), true);
assert.equal(update.state.p95ProcessingMs >= 40, true);

const commandInterpreter = new GestureInterpreter({
  mode: 'in_app',
  smoothing: 1,
  commandFramesRequired: 3,
});
commandInterpreter.update(makePoseHand('thumb_up'), { width: 1000, height: 500 }, 12, 10);
commandInterpreter.update(makePoseHand('thumb_up'), { width: 1000, height: 500 }, 13, 10);
update = commandInterpreter.update(makePoseHand('thumb_up'), { width: 1000, height: 500 }, 14, 10);
assert.equal(update.commands.length, 1);
assert.equal(update.commands[0].command, 'thumb_up');
assert.equal(update.state.lastCommand, 'thumb_up');
update = commandInterpreter.update(makePoseHand('thumb_up'), { width: 1000, height: 500 }, 15, 10);
assert.equal(update.commands.length, 0, 'held command should not repeat until the pose changes');
update = commandInterpreter.update(makePoseHand('open_palm'), { width: 1000, height: 500 }, Date.now(), 10);
assert.ok(
  new Date(update.state.updatedAt).getFullYear() >= 2025,
  'Gesture state updatedAt should use wall-clock time for UI status, not performance.now()',
);
commandInterpreter.update(hoverHand, { width: 1000, height: 500 }, 16, 10);
commandInterpreter.update(makePoseHand('victory'), { width: 1000, height: 500 }, 17, 10);
commandInterpreter.update(makePoseHand('victory'), { width: 1000, height: 500 }, 18, 10);
update = commandInterpreter.update(makePoseHand('victory'), { width: 1000, height: 500 }, 19, 10);
assert.equal(update.commands[0].command, 'victory');

const workerSource = fs.readFileSync(new URL('../workers/handLandmarker.worker.ts', import.meta.url), 'utf8');
const gesturePanelSource = fs.readFileSync(new URL('../components/GestureControlPanel.tsx', import.meta.url), 'utf8');
const floatingHudSource = fs.readFileSync(new URL('../components/FloatingHudLayer.tsx', import.meta.url), 'utf8');

assert.match(
  workerSource,
  /FilesetResolver\.forVisionTasks\(resolveAssetUrl\(wasmRoot\),\s*true\)/,
  'MediaPipe must use the module WASM loader inside the Vite module worker',
);
assert.match(
  workerSource,
  /delegate:\s*'CPU'/,
  'Gesture worker should initialize CPU-first so WebGL failures do not strand MediaPipe startup',
);
assert.match(
  gesturePanelSource,
  /onResolveCameraVideoElement/,
  'Gesture Control must resolve the active or hidden camera video element before reading frames',
);
assert.match(
  gesturePanelSource,
  /requestVideoFrameCallback/,
  'Gesture Control should use video-frame callbacks when the browser exposes them',
);
assert.match(
  gesturePanelSource,
  /sessionIdToStop/,
  'Gesture Control must explicitly stop both in-app and native local-agent sessions',
);
assert.match(
  gesturePanelSource,
  /onGestureCommand/,
  'Gesture Control should expose in-app command gestures separately from native cursor events',
);
assert.match(
  gesturePanelSource,
  /gestureModeRef\.current === 'native'[\s\S]*sendNativePointerEvent\(event\);[\s\S]*else[\s\S]*onInAppPointerEventRef\.current\?\.\(event\)/,
  'Native cursor mode should not also route pointer events into Jasper HUD dragging',
);
assert.doesNotMatch(
  floatingHudSource,
  /new Worker\(new URL\('\.\.\/workers\/handLandmarker\.worker\.ts'/,
  'FloatingHudLayer should not own the MediaPipe worker; GestureControlPanel owns tracking',
);

console.log('gesture-control-smoke: ok');
