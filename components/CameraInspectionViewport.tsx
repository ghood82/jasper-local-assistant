import React, { useCallback, useEffect, useRef, useState } from 'react';
import { VisionFrameMeta } from '../types';

interface CameraInspectionViewportProps {
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  stream?: MediaStream | null;
  isActive?: boolean;
  lastFrame?: VisionFrameMeta | null;
}

export const CameraInspectionViewport: React.FC<CameraInspectionViewportProps> = ({
  videoRef,
  stream = null,
  isActive = false,
  lastFrame,
}) => {
  const internalVideoRef = useRef<HTMLVideoElement | null>(null);
  const [localError, setLocalError] = useState('');

  const setVideoNode = useCallback((node: HTMLVideoElement | null) => {
    internalVideoRef.current = node;
    if (videoRef) {
      (videoRef as React.MutableRefObject<HTMLVideoElement | null>).current = node;
    }
  }, [videoRef]);

  useEffect(() => {
    const videoElement = internalVideoRef.current;
    if (!videoElement || !stream?.active) return;
    if (videoElement.srcObject !== stream) {
      videoElement.srcObject = stream;
    }
    void videoElement.play().catch(() => undefined);
  }, [stream, isActive]);

  useEffect(() => {
    if (videoRef) return;

    let localStream: MediaStream | null = null;
    let cancelled = false;
    navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
    }).then(stream => {
      if (cancelled) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      localStream = stream;
      setLocalError('');
      if (internalVideoRef.current) {
        internalVideoRef.current.srcObject = stream;
        void internalVideoRef.current.play().catch(() => undefined);
      }
    }).catch(error => {
      if (!cancelled) setLocalError(error?.message || 'Camera access denied.');
    });

    return () => {
      cancelled = true;
      localStream?.getTracks().forEach(track => track.stop());
      localStream = null;
    };
  }, [videoRef]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-black shadow-[0_0_36px_rgba(6,182,212,0.14)]">
      <video
        ref={setVideoNode}
        autoPlay
        muted
        playsInline
        className="h-full w-full bg-black object-contain"
      />
      <div className="pointer-events-none absolute inset-0 border border-cyan-400/25 shadow-[inset_0_0_45px_rgba(34,211,238,0.12)]" />
      <div className="pointer-events-none absolute inset-0 opacity-20 bg-[linear-gradient(rgba(18,16,16,0)_50%,rgba(0,0,0,0.22)_50%)] bg-[length:100%_4px]" />
      <div className="pointer-events-none absolute inset-0 opacity-20 bg-[linear-gradient(rgba(34,211,238,0.14)_1px,transparent_1px),linear-gradient(90deg,rgba(34,211,238,0.1)_1px,transparent_1px)] bg-[size:34px_34px]" />
      <div className="absolute left-3 top-3 z-10 border border-cyan-400/25 bg-black/70 px-3 py-1 font-mono text-[9px] uppercase tracking-[0.28em] text-cyan-200/80 backdrop-blur">
        Camera Inspection
      </div>
      <div className="absolute bottom-3 right-3 z-10 border border-cyan-500/20 bg-black/60 px-3 py-1 font-mono text-[9px] uppercase tracking-[0.22em] text-cyan-300/70 backdrop-blur">
        {localError || (isActive ? 'Optical Feed Live' : 'Acquiring Camera')}
        {lastFrame ? ` / ${lastFrame.width}x${lastFrame.height}` : ''}
      </div>
    </div>
  );
};
