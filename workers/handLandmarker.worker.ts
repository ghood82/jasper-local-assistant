/// <reference lib="webworker" />

import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';

type WorkerFrameMessage = {
  type: 'frame';
  frame: ImageBitmap;
  timestamp: number;
};

type WorkerMessage =
  | { type: 'init'; wasmPath?: string; modelPath?: string }
  | { type: 'close' }
  | WorkerFrameMessage;

const evaluation = Boolean((import.meta as any).env?.JASPER_BAREHANDS_EVALUATION);
let wasmRoot = evaluation ? '/barehands/mediapipe/wasm' : 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm';
let modelUrl = evaluation ? '/barehands/models/hand_landmarker.task' : 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
let handLandmarker: HandLandmarker | null = null;
let initializing: Promise<void> | null = null;

const post = (message: Record<string, unknown>) => {
  self.postMessage(message);
};

const resolveAssetUrl = (pathOrUrl: string): string => {
  const trimmed = String(pathOrUrl || '').trim();
  if (!trimmed) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed.replace(/\/+$/, '');
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const origin = self.location?.origin || '';
  return origin ? `${origin}${normalized}`.replace(/\/+$/, '') : normalized;
};

const initialize = async () => {
  if (handLandmarker) return;
  if (initializing) return initializing;

  initializing = (async () => {
    // Module worker: MediaPipe's ES-module wasm loader is valid here.
    // The window classic loader left ModuleFactory undefined in Electron.
    const vision = await FilesetResolver.forVisionTasks(resolveAssetUrl(wasmRoot), true);
    handLandmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath: resolveAssetUrl(modelUrl),
        delegate: 'CPU',
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.4,
      minHandPresenceConfidence: 0.4,
      minTrackingConfidence: 0.6,
    });
    console.info('[jasper-hands] worker landmarker created CPU');
    post({ type: 'ready', delegate: 'CPU' });
  })().catch(error => {
    // Clear the cached promise so a later frame/init can retry after a
    // transient failure (offline CDN, blocked model download).
    initializing = null;
    throw error;
  });

  return initializing;
};

const handleFrame = async ({ frame, timestamp }: WorkerFrameMessage) => {
  const startedAt = performance.now();
  try {
    await initialize();
    if (!handLandmarker) throw new Error('Hand landmarker did not initialize.');
    const result = handLandmarker.detectForVideo(frame, timestamp);
    const processingMs = performance.now() - startedAt;
    post({
      type: 'result',
      timestamp,
      processingMs,
      landmarks: (result.landmarks || []).slice(0, 2).map(hand => (
        hand.map(point => ({ x: point.x, y: point.y, z: point.z }))
      )),
      handedness: result.handedness || result.handednesses || [],
      handednesses: result.handednesses || result.handedness || [],
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[jasper-hands] worker landmarker failed', message);
    post({ type: 'error', message });
  } finally {
    frame.close();
  }
};

self.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const message = event.data;
  if (message.type === 'init') {
    if (message.wasmPath) wasmRoot = message.wasmPath;
    if (message.modelPath) modelUrl = message.modelPath;
    initialize().catch(error => {
      const text = error instanceof Error ? error.message : String(error);
      console.error('[jasper-hands] worker landmarker failed', text);
      post({ type: 'error', message: text });
    });
    return;
  }
  if (message.type === 'close') {
    handLandmarker?.close();
    handLandmarker = null;
    initializing = null;
    post({ type: 'closed' });
    return;
  }
  if (message.type === 'frame') {
    handleFrame(message);
  }
};

export {};
