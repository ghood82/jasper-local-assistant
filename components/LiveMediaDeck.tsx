import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { HudManifest, HudSegmentKey } from '../types';

interface LiveMediaDeckProps {
  currentSegment: HudSegmentKey;
  manifest: HudManifest | null;
}

const segmentLabel = (segment: HudSegmentKey) => segment.replace(/_/g, ' ').toUpperCase();

export const LiveMediaDeck: React.FC<LiveMediaDeckProps> = ({ currentSegment, manifest }) => {
  const asset = currentSegment === 'map' ? null : manifest?.segments?.[currentSegment];

  if (!asset) {
    return (
      <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-slate-950">
        <div className="absolute inset-0 opacity-20 bg-[linear-gradient(rgba(34,211,238,0.12)_1px,transparent_1px),linear-gradient(90deg,rgba(34,211,238,0.1)_1px,transparent_1px)] bg-[size:28px_28px]" />
        <div className="relative border border-cyan-500/20 bg-black/55 px-4 py-3 font-mono text-[10px] uppercase tracking-[0.35em] text-cyan-500/70 shadow-[0_0_28px_rgba(6,182,212,0.1)]">
          Acquiring Feed
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden bg-slate-950 shadow-[0_0_30px_rgba(6,182,212,0.1)]">
      <div className="absolute inset-0 opacity-25 bg-[linear-gradient(rgba(34,211,238,0.09)_1px,transparent_1px),linear-gradient(90deg,rgba(34,211,238,0.06)_1px,transparent_1px)] bg-[size:38px_38px]" />
      <div className="absolute left-3 top-3 z-20 border border-cyan-400/25 bg-black/70 px-3 py-1 font-mono text-[9px] uppercase tracking-[0.28em] text-cyan-200/80 backdrop-blur">
        {segmentLabel(currentSegment)}
      </div>
      <AnimatePresence mode="popLayout">
        <motion.div
          key={currentSegment}
          initial={{ opacity: 0, scale: 0.99 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 1.01 }}
          transition={{ duration: 0.35, ease: 'easeInOut' }}
          className="absolute inset-0 h-full w-full"
        >
          <iframe
            src={asset.url}
            title={asset.title || segmentLabel(currentSegment)}
            className="h-full w-full border-0 grayscale-[15%] contrast-[105%]"
            allow="autoplay; encrypted-media; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
          />
          <div className="pointer-events-none absolute inset-0 border border-cyan-500/20 shadow-[inset_0_0_35px_rgba(34,211,238,0.08)]" />
          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(rgba(18,16,16,0)_50%,rgba(0,0,0,0.16)_50%)] bg-[length:100%_4px] opacity-20" />
        </motion.div>
      </AnimatePresence>
    </div>
  );
};
