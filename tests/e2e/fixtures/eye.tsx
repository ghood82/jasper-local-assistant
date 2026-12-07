import * as THREE from 'three';
import React, { useCallback, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import '../../../index.css';
import { VoiceFirstOrbMode } from '../../../components/VoiceFirstOrbMode';
import { ConnectionState } from '../../../types';
import { JasperEye3D } from '../../../components/JasperEye3D';

const params = new URLSearchParams(location.search);
const released = { composer: 0, bloom: 0, contexts: 0, geometryFailures: 0, targets: 0, legacyAdds: 0, legacyRemoves: 0, bloomResizes: 0 };
const getContext = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (...args: any[]) {
  if (params.has('noWebGL') && /webgl/i.test(String(args[0]))) return null;
  const context = (getContext as any).apply(this, args);
  if (context?.getExtension && !context.__eyeTracked) {
    context.__eyeTracked = true;
    const getExtension = context.getExtension.bind(context);
    context.getExtension = (name: string) => {
      const extension = getExtension(name);
      if (name === 'WEBGL_lose_context' && extension && !extension.__eyeTracked) {
        extension.__eyeTracked = true;
        const lose = extension.loseContext.bind(extension);
        extension.loseContext = () => { released.contexts++; lose(); };
      }
      return extension;
    };
  }
  return context;
} as typeof getContext;
const matchMedia = window.matchMedia.bind(window);
window.matchMedia = query => {
  const media = matchMedia(query);
  if (query === '(prefers-reduced-motion: reduce)' && !(window as any).eyeMotionQuery) (window as any).eyeMotionQuery = media;
  if (query === '(prefers-reduced-motion: reduce)' && (params.has('legacyMotion') || params.has('staticMotion'))) {
    const add = media.addEventListener.bind(media);
    const remove = media.removeEventListener.bind(media);
    Object.defineProperties(media, {
      addEventListener: { value: undefined }, removeEventListener: { value: undefined },
      addListener: { value: params.has('staticMotion') ? undefined : (listener: EventListener) => { released.legacyAdds++; add('change', listener); } },
      removeListener: { value: params.has('staticMotion') ? undefined : (listener: EventListener) => { released.legacyRemoves++; remove('change', listener); } },
    });
  }
  return media;
};
const render = EffectComposer.prototype.render;
let draws = 0;
let rasterizedDraws = 0;
EffectComposer.prototype.render = function (...args) {
  draws++;
  (window as any).eyeBufferSize = { width: this.renderTarget1.width, height: this.renderTarget1.height };
  // Cadence cases advance a synthetic clock synchronously and assert call
  // counts, not pixels. Avoid queuing hundreds of software-GL bloom frames;
  // the other fixture cases still execute the real composer below.
  if (params.has('manualFrames')) return;
  rasterizedDraws++;
  return render.apply(this, args);
};
(window as any).eyeDraws = () => draws;
(window as any).eyeRasterizedDraws = () => rasterizedDraws;
// Disposal cases use the same controlled clock but retain actual rasterization.
if (params.has('manualFrames') || params.has('manualRasterFrames')) {
  let time = performance.now();
  let nextId = 1;
  const pending = new Map<number, FrameRequestCallback>();
  Object.defineProperty(performance, 'now', { value: () => time });
  window.requestAnimationFrame = callback => { const id = nextId++; pending.set(id, callback); return id; };
  window.cancelAnimationFrame = id => { pending.delete(id); };
  (window as any).advanceEyeFrames = (count: number, step = 1000 / 60) => {
    for (let i = 0; i < count; i++) {
      time += step;
      const callbacks = [...pending.values()]; pending.clear();
      for (const callback of callbacks) callback(time);
    }
    return draws;
  };
}
if (params.has('failDispose')) {
  const dispose = THREE.BufferGeometry.prototype.dispose;
  THREE.BufferGeometry.prototype.dispose = function () {
    dispose.call(this);
    if (released.geometryFailures++ === 0) throw new Error('Simulated geometry cleanup failure');
  };
}
if (params.has('missingBloomInternal')) {
  // Hide only the app's capability probe. Keep the actual pinned pass's
  // material available to its own dispose implementation so this fixture does
  // not manufacture a separate library-internal resource leak.
  const materials = new WeakMap<object, unknown>();
  const read = new WeakSet<object>();
  Object.defineProperty(UnrealBloomPass.prototype, '_basic', {
    configurable: true,
    get() { if (!read.has(this)) { read.add(this); return undefined; } return materials.get(this); },
    set(value) { materials.set(this, value); },
  });
}

const testWindow = window as Window & { eyeReleased?: typeof released };
testWindow.eyeReleased = released;
const targetDispose = THREE.WebGLRenderTarget.prototype.dispose;
THREE.WebGLRenderTarget.prototype.dispose = function () { released.targets++; return targetDispose.call(this); };
const bloomResize = UnrealBloomPass.prototype.setSize;
UnrealBloomPass.prototype.setSize = function (...args) { released.bloomResizes++; return bloomResize.apply(this, args); };
if (params.has('failComposer')) {
  THREE.WebGLRenderTarget.prototype.clone = () => { throw new Error('Simulated composer target-clone failure'); };
}
const composerDispose = EffectComposer.prototype.dispose;
EffectComposer.prototype.dispose = function () { released.composer++; return composerDispose.call(this); };
const bloomDispose = UnrealBloomPass.prototype.dispose;
UnrealBloomPass.prototype.dispose = function () { released.bloom++; return bloomDispose.call(this); };
if (params.has('failInit')) {
  EffectComposer.prototype.addPass = () => { throw new Error('Simulated postprocessing initialization failure'); };
}

function Fixture() {
  const [mounted, setMounted] = useState(true);
  const [unavailable, setUnavailable] = useState(0);
  const [audio, setAudio] = useState(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onUnavailable = useCallback(() => setUnavailable(value => value + 1), []);
  return <main style={{ background: '#070b17', color: 'white', minHeight: '100vh' }}>
    <button onClick={() => setMounted(value => !value)}>Toggle eye</button>
    <button onClick={() => setAudio(value => value ? 0 : 0.8)}>Toggle sample speech</button>
    <output aria-label="Unavailable count">{unavailable}</output>
    <div style={{ width: 600, height: 600 }}>
      {mounted && (params.has('orbConsumer') ? <VoiceFirstOrbMode
        videoRef={videoRef} connectionState={ConnectionState.DISCONNECTED} audioLevel={audio}
        isProcessing={false} isWakeListening={params.has('wakeArmed')} isInputMuted={false}
        statusText="Synthetic fixture" voiceProviderLabel="Fixture" selectedVoiceLabel="Fixture" selectedVoiceProfileLabel="Fixture"
        calendarCount={0} openTaskCount={0} reminderCount={0} callAssistActive={false} meetingStatus="off" hasVisual={false}
        onExit={() => setMounted(false)} onOpenMemoryMap={() => {}} onOpenAlerts={() => {}} onOpenSettings={() => {}}
        onMicToggle={() => {}} onToggleWake={() => {}} onToggleInputMute={() => {}}
      /> : <JasperEye3D className="h-full w-full" audioLevel={audio} active={audio > 0} isProcessing={false} hasVisual={false} onUnavailable={params.has('inlineCallback') ? () => setUnavailable(value => value + 1) : onUnavailable} />)}
    </div>
  </main>;
}
createRoot(document.getElementById('root')!).render(params.has('strictMode') ? <React.StrictMode><Fixture /></React.StrictMode> : <Fixture />);
