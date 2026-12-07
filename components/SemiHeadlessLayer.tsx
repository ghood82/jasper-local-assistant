import React, { useEffect, useState } from 'react';
import type { JarvisOrbActivity } from './JarvisOrb';
import { BareHandsBoard } from './BareHandsBoard';
import { FloatingEyeOverlay } from './FloatingEyeOverlay';
import { useSemiHeadlessMode } from '../hooks/useSemiHeadlessMode';
import {
  emptyOverlayHandStatus,
  subscribeOverlayHandStatus,
  type OverlayHandStatus,
} from '../utils/handControl/overlayHandControl';

interface SemiHeadlessLayerProps {
  audioLevel: number;
  active: boolean;
  isProcessing: boolean;
  hasVisual: boolean;
  activity: JarvisOrbActivity;
}

const isHardCameraFailure = (status: OverlayHandStatus) => {
  const text = (status.error || '').toLowerCase();
  return /permission denied|notallowederror|access denied|camera access is required|could not start video source|notreadableerror|overconstrained|failed to boot|getusermedia/.test(text);
};

export const SemiHeadlessLayer: React.FC<SemiHeadlessLayerProps> = ({
  audioLevel,
  active,
  isProcessing,
  hasVisual,
  activity,
}) => {
  const {
    isSemiHeadless,
    isGlassVisible,
    setSemiHeadless,
    toggleGlass,
    openMemory,
  } = useSemiHeadlessMode();
  const [status, setStatus] = useState<OverlayHandStatus>(() => emptyOverlayHandStatus());
  const [cameraArmed, setCameraArmed] = useState(false);
  const [frameKey, setFrameKey] = useState(0);

  useEffect(() => subscribeOverlayHandStatus(setStatus), []);

  useEffect(() => {
    if (status.cameraReady) setCameraArmed(true);
  }, [status.cameraReady]);

  useEffect(() => {
    if (!isSemiHeadless || !isGlassVisible) setCameraArmed(false);
  }, [isGlassVisible, isSemiHeadless]);

  const cameraDenied = isHardCameraFailure(status);
  const needsCamera = isSemiHeadless && isGlassVisible && (!cameraArmed || cameraDenied);

  return (
    <div data-jasper-overlay="true">
      {isSemiHeadless && (
        <div
          className="jasper-overlay-veil pointer-events-none fixed inset-0 z-[90] bg-transparent"
          aria-hidden="true"
        />
      )}
      {isSemiHeadless && (
        <div className="pointer-events-none fixed bottom-4 left-1/2 z-[94] flex -translate-x-1/2 flex-col items-center gap-2">
          <div className="jx jx-scheme-dark jx-material max-w-[min(92vw,640px)] rounded-full border-[0.5px] border-[color:var(--jx-separator)] px-3.5 py-1.5 text-center text-[12px] font-medium leading-4 !text-[color:var(--jx-label-secondary)] shadow-[var(--jx-shadow)]">
            {status.tracking
              ? `${status.gestureLabel} · ${status.landmarksTracked || 0}/21`
              : cameraDenied || status.error
                ? 'Camera needed for hands'
                : 'Show a hand · tap open · pinch-drag · two-hand scale · flick up dismiss · flick right remember · clap clear'}
            {' · '}⌘/Ctrl+\ dashboard
          </div>
        </div>
      )}
      {needsCamera && (
        <div className="pointer-events-auto fixed inset-x-0 top-8 z-[97] flex justify-center px-4">
          <div className="jx jx-scheme-dark jx-material jx-pop-in w-full max-w-md rounded-[18px] border-[0.5px] border-[color:var(--jx-separator)] p-4 text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)]">
            <div className="flex items-center gap-2.5">
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[var(--jx-accent)] text-white" aria-hidden="true">
                <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.5-2h6l1.5 2h2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z" /><circle cx="12" cy="13" r="3.2" /></svg>
              </span>
              <div className="jx-headline">Camera for hand control</div>
            </div>
            <p className="jx-body mt-2 text-[color:var(--jx-label-secondary)]">
              Jasper uses the Mac camera so the glass board can track your hands. Allow Camera for Jasper Alpha when macOS asks.
            </p>
            {status.error && <p className="jx-caption mt-2" style={{ color: 'var(--jx-orange)' }}>{status.error}</p>}
            <button
              type="button"
              onClick={() => {
                setCameraArmed(true);
                setFrameKey(value => value + 1);
              }}
              className="jx-button mt-3 max-sm:!min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-black"
            >
              {cameraArmed ? 'Retry camera and hands' : 'Enable camera and hands'}
            </button>
          </div>
        </div>
      )}
      <FloatingEyeOverlay
        audioLevel={audioLevel}
        active={active}
        isProcessing={isProcessing}
        hasVisual={hasVisual}
        activity={activity}
        visible={isSemiHeadless}
        glassVisible={isGlassVisible}
        onSummonDashboard={() => setSemiHeadless(false)}
        onOpenMemory={openMemory}
        onToggleGlass={toggleGlass}
      />
      {isSemiHeadless && isGlassVisible && cameraArmed && (
        <BareHandsBoard key={frameKey} visible={isGlassVisible} />
      )}
    </div>
  );
};
