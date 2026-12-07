import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GlassDisplayHub } from '../../../components/GlassDisplayHub';
import type { GesturePointerEvent, VisualData } from '../../../types';
import '../../../index.css';

function Fixture() {
  const [data, setData] = useState<VisualData | null>({ type: 'info', info: { title: 'Sample briefing', description: 'Offline fixture' } });
  const gestureRef = useRef<((event: GesturePointerEvent) => void) | null>(null);
  useEffect(() => {
    (window as any).__glassGesture = (event: GesturePointerEvent) => gestureRef.current?.(event);
    (window as any).__glassGestureRegistered = () => Boolean(gestureRef.current);
    (window as any).__glassPlay = () => setData(current => current?.type === 'youtube'
      ? { ...current, youtube: { ...current.youtube!, command: { type: 'play', issuedAt: Date.now() } } } : current);
    return () => { delete (window as any).__glassGesture; delete (window as any).__glassGestureRegistered; delete (window as any).__glassPlay; };
  }, []);
  return <>
    <aside data-testid="fixture-rail" style={{ position: 'fixed', top: 88, right: 16, bottom: 112, width: 260, zIndex: 45, pointerEvents: 'auto', background: '#20252b' }}>Activity rail</aside>
    <div data-testid="fixture-captions" style={{ position: 'fixed', bottom: 140, left: '50%', transform: 'translateX(-50%)', width: 640, maxWidth: 'calc(100vw - 32px)', height: 96, zIndex: 48, pointerEvents: 'none', background: '#283743' }}>Synthetic captions</div>
    <button data-testid="fixture-exit" style={{ position: 'fixed', top: 28, right: 24, zIndex: 55 }}>Exit Glass</button>
    <div data-testid="fixture-dock" style={{ position: 'fixed', bottom: 24, height: 136, insetInline: 0, zIndex: 50, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <button aria-label="Start Jasper voice">Fixture voice anchor</button>
      <button onClick={() => setData({ type: 'info', info: { title: 'Updated briefing', description: 'New content' } })}>Show another briefing</button>
      <button onClick={() => setData({ type: 'memory_graph', memoryGraph: { title: 'Stateful fixture', url: '/tests/e2e/fixtures/glass-state.html' } })}>Show stateful frame</button>
      <button onClick={() => setData({ type: 'youtube', youtube: { source: 'synthetic', videoId: 'offline1234', title: 'Synthetic video' } })}>Show synthetic video</button>
      <button onClick={() => setData({ type: 'youtube', youtube: { source: 'synthetic', channelId: 'synthetic-channel', title: 'Synthetic channel' } })}>Show synthetic channel</button>
      <button onClick={() => setData(null)}>Close from fixture</button>
    </div>
    {data && <GlassDisplayHub data={data} theme="default" onClose={() => setData(null)} gesturePointerEventHandlerRef={gestureRef} />}
  </>;
}

createRoot(document.getElementById('root')!).render(<Fixture />);
