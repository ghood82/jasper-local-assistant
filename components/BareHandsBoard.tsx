import { createBoardMemoryActions } from '../utils/barehands/boardMemory';
import React, { useEffect, useRef, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { subscribeBoardCommands } from '../utils/barehands/boardBus';
import { buildBoardStageSrc, subscribeBoardStageMode } from '../utils/barehands/stageQuery';
import { ingestBoardHands } from '../utils/handControl/overlayHandControl';
import {
  claimOverlayGrab,
  overlayGrabIs,
  releaseOverlayGrab,
} from '../utils/overlayGestureBus';

interface BareHandsBoardProps {
  visible: boolean;
}

export const BareHandsBoard: React.FC<BareHandsBoardProps> = ({ visible }) => {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [memoryActions] = useState(() => createBoardMemoryActions(executeLocalAgentAction));
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const runtimeRef = useRef<{ apiUrl: string; token: string } | null>(null);

  useEffect(() => {
    setSrc('');
    setError('');
    setReady(false);
    if (!visible) return;
    let cancelled = false;
    const desktop = (window as any).jasperDesktop;
    Promise.resolve().then(async () => {
      if (typeof desktop?.barehandsConfig !== 'function') throw new Error('Open the Jasper desktop evaluation to use the glass board.');
      const runtime = await desktop.barehandsConfig();
      const url = new URL(runtime.apiUrl);
      if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || typeof runtime.token !== 'string' || runtime.token.length < 32) {
        throw new Error('The local glass helper returned an invalid connection.');
      }
      if (cancelled) return;
      runtimeRef.current = runtime;
      setSrc(buildBoardStageSrc(undefined, runtime));
    }).catch(error => { if (!cancelled) setError(error.message || 'Glass helper unavailable.'); });
    return () => { cancelled = true; runtimeRef.current = null; };
  }, [visible]);

  useEffect(() => subscribeBoardStageMode(mode => {
    if (runtimeRef.current) { setReady(false); setSrc(buildBoardStageSrc(mode, runtimeRef.current)); }
  }), []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || data.type !== 'jasper-barehands') return;
      if (data.event === 'hands' || data.event === 'camera') {
        const holding = Boolean(data.holding);
        ingestBoardHands({
          cameraReady: Boolean(data.cameraReady),
          error: String(data.error || ''),
          cursors: Array.isArray(data.cursors) ? data.cursors : [],
          holding,
        });
        if (holding) {
          if (!overlayGrabIs('card')) {
            releaseOverlayGrab();
            claimOverlayGrab('card');
          }
        } else if (overlayGrabIs('card')) {
          releaseOverlayGrab('card');
        }
      }
      if (data.event === 'flick' && data.direction === 'right') {
        const requestId = String(data.requestId || '');
        if (!requestId || requestId.length > 128) return;
        const target = event.source as Window;
        void memoryActions.remember(requestId, String(data.title || ''), String(data.body || ''), String(data.kind || 'note')).then(id => {
          target.postMessage({ type: 'jasper-remember-result', requestId, ok: true, memoryId: id }, window.location.origin);
        }).catch(() => {
          target.postMessage({ type: 'jasper-remember-result', requestId, ok: false, message: 'Save was not confirmed. Check Jasper before retrying.' }, window.location.origin);
        });
      }
      if (data.event === 'undo-remember') {
        const requestId = String(data.requestId || '');
        const target = event.source as Window;
        void memoryActions.undo(requestId).then(() => target.postMessage({ type: 'jasper-undo-remember-result', requestId, ok: true }, window.location.origin))
          .catch(() => target.postMessage({ type: 'jasper-undo-remember-result', requestId, ok: false }, window.location.origin));
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      ingestBoardHands({ cameraReady: false, error: '', cursors: [], holding: false });
      releaseOverlayGrab('card');
    };
  }, []);

  useEffect(() => {
    if (!visible || !ready) return;
    return subscribeBoardCommands((cmd) => {
      frameRef.current?.contentWindow?.postMessage({ type: 'jasper-cmd', cmds: [cmd] }, window.location.origin);
    });
  }, [visible, ready]);

  useEffect(() => {
    if (!visible || !ready) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const key = event.key;
      const target = event.target;
      const inField = target instanceof HTMLElement && (
        target.tagName === 'INPUT'
        || target.tagName === 'TEXTAREA'
        || target.tagName === 'SELECT'
        || target.isContentEditable
      );
      const zUndo = (event.metaKey || event.ctrlKey) && !event.shiftKey && (key === 'z' || key === 'Z');
      if (zUndo) {
        if (inField) return;
        event.preventDefault();
        frameRef.current?.contentWindow?.postMessage({
          type: 'jasper-key',
          key: 'z',
          metaKey: !!event.metaKey,
          ctrlKey: !!event.ctrlKey,
          undo: true,
        }, window.location.origin);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (key !== 'd' && key !== 'D' && key !== 'p' && key !== 'P') return;
      if (inField) return;
      // Overlay/eye chips hold window focus; iframe never sees native D/P.
      frameRef.current?.contentWindow?.postMessage({ type: 'jasper-key', key }, window.location.origin);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, ready]);

  if (!visible) return null;
  if (error) return <p role="alert" className="fixed bottom-20 left-4 z-[100] bg-black p-3 text-amber-100">{error}</p>;
  if (!src) return <p role="status" className="fixed bottom-20 left-4 z-[100] bg-black p-3 text-cyan-100">Opening local glass helper…</p>;
  return (
    <iframe
      ref={frameRef}
      title="Jasper glass board"
      src={src}
      allow="camera"
      onLoad={() => setReady(true)}
      className="jasper-barehands-frame"
      style={{
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? 'auto' : 'none',
      }}
    />
  );
};
