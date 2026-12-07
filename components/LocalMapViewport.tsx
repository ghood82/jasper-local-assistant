import React, { useMemo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { VisualData } from '../types';

type MapVisual = NonNullable<VisualData['map']>;

interface LocalMapViewportProps {
  map: MapVisual;
}

const DEFAULT_CENTER: [number, number] = [-98.5795, 39.8283];
const TARGET_PULSE_LAYERS = [0, 1, 2];

const formatCoord = (value: number) => Math.abs(value).toFixed(4);

const locationHash = (map: MapVisual) => `${map.location}:${map.center.join(',')}:${map.zoom || 10}`;

export const LocalMapViewport: React.FC<LocalMapViewportProps> = ({ map }) => {
  const targetKey = useMemo(() => locationHash(map), [map]);
  const center = map.center || DEFAULT_CENTER;
  const zoom = Number.isFinite(map.zoom) ? Number(map.zoom) : 10;
  const pitch = Number.isFinite(map.pitch) ? Math.min(60, Number(map.pitch)) : 60;
  const bearing = Number.isFinite(map.bearing) ? Number(map.bearing) : -17;
  const longitude = center[0];
  const latitude = center[1];
  const hemisphereLat = latitude >= 0 ? 'N' : 'S';
  const hemisphereLng = longitude >= 0 ? 'E' : 'W';
  const markerX = `${Math.min(78, Math.max(22, 50 + longitude / 4))}%`;
  const markerY = `${Math.min(78, Math.max(22, 50 - latitude / 3))}%`;

  return (
    <div
      className="bg-slate-950"
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        overflow: 'hidden',
        minHeight: 0,
      }}
      aria-label={`Local tactical coordinate view for ${map.location}`}
    >
      <style>{`
        @keyframes jasper-map-target-pulse {
          0% { opacity: 0.95; transform: scale(0.38); }
          72% { opacity: 0.08; transform: scale(1.28); }
          100% { opacity: 0; transform: scale(1.42); }
        }
        @keyframes jasper-map-scanline {
          0% { transform: translateY(-100%); opacity: 0; }
          8% { opacity: 0.72; }
          56% { opacity: 0.32; }
          100% { transform: translateY(100%); opacity: 0; }
        }
        @keyframes jasper-map-grid-drift {
          from { background-position: 0 0, 0 0; }
          to { background-position: 56px 28px, -44px 36px; }
        }
        @media (prefers-reduced-motion: reduce) {
          .jasper-map-animated,
          .jasper-map-target-marker-ring {
            animation: none !important;
            transition-duration: 0.01ms !important;
          }
        }
      `}</style>

      <div
        className="absolute inset-0 opacity-[0.34]"
        style={{
          backgroundImage:
            'linear-gradient(rgba(34,211,238,0.38) 1px, transparent 1px), linear-gradient(90deg, rgba(34,211,238,0.24) 1px, transparent 1px)',
          backgroundSize: '56px 56px, 56px 56px',
        }}
      />
      <div
        className="jasper-map-animated pointer-events-none absolute inset-0 opacity-[0.16]"
        style={{
          backgroundImage:
            'linear-gradient(rgba(34,211,238,0.45) 1px, transparent 1px), linear-gradient(90deg, rgba(34,211,238,0.28) 1px, transparent 1px)',
          backgroundSize: '56px 56px, 56px 56px',
          animation: 'jasper-map-grid-drift 18s linear infinite',
        }}
      />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_44%,transparent_0,rgba(2,6,23,0.18)_42%,rgba(0,0,0,0.58)_100%)]" />
      <div
        className="jasper-map-animated pointer-events-none absolute left-0 right-0 top-0 h-1/3 bg-gradient-to-b from-transparent via-cyan-300/20 to-transparent"
        style={{ animation: 'jasper-map-scanline 4.8s ease-in-out infinite' }}
      />

      <div className="pointer-events-none absolute inset-x-8 top-1/2 h-px bg-cyan-300/25" />
      <div className="pointer-events-none absolute inset-y-8 left-1/2 w-px bg-cyan-300/25" />

      {TARGET_PULSE_LAYERS.map(layer => (
        <motion.div
          key={layer}
          className="pointer-events-none absolute hidden aspect-square rounded-full border border-cyan-300/20 md:block"
          initial={{ opacity: 0, scale: 0.62, x: '-50%', y: '-50%' }}
          animate={{ opacity: [0.14, 0.34, 0.14], scale: [0.78 + layer * 0.12, 1.16 + layer * 0.18, 0.78 + layer * 0.12], rotate: layer % 2 ? -360 : 360, x: '-50%', y: '-50%' }}
          transition={{ duration: 12 + layer * 4, repeat: Infinity, ease: 'linear' }}
          style={{ width: `${34 + layer * 13}%`, left: markerX, top: markerY }}
        />
      ))}

      <motion.div
        className="pointer-events-none absolute h-[72px] w-[72px]"
        style={{ left: markerX, top: markerY }}
        // Centering must live in motion's transform values (like the pulse
        // rings above): animating scale overwrites style.transform entirely.
        initial={{ opacity: 0, scale: 0.84, x: '-50%', y: '-50%' }}
        animate={{ opacity: 1, scale: 1, x: '-50%', y: '-50%' }}
        transition={{ duration: 0.24 }}
      >
        <span className="absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-200 shadow-[0_0_14px_rgba(52,211,153,0.95),0_0_34px_rgba(34,211,238,0.6)]" />
        <span className="jasper-map-target-marker-ring absolute inset-[13px] rounded-full border border-cyan-300/70 shadow-[0_0_24px_rgba(34,211,238,0.28)]" style={{ animation: 'jasper-map-target-pulse 2.1s ease-out infinite' }} />
        <span className="jasper-map-target-marker-ring absolute inset-[13px] rounded-full border border-emerald-400/60 shadow-[0_0_24px_rgba(34,211,238,0.28)]" style={{ animation: 'jasper-map-target-pulse 2.1s ease-out infinite', animationDelay: '0.68s' }} />
      </motion.div>

      <AnimatePresence mode="wait">
        <motion.div
          key={targetKey}
          className="pointer-events-none absolute left-4 top-4 max-w-[calc(100%-2rem)] border border-cyan-300/30 bg-slate-950/58 px-4 py-3 font-mono shadow-[0_0_30px_rgba(8,145,178,0.16)] backdrop-blur-md sm:max-w-xl"
          initial={{ opacity: 0, y: -12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.99 }}
          transition={{ duration: 0.28 }}
        >
          <div className="text-[9px] uppercase tracking-[0.32em] text-cyan-500/80">Local Tactical View</div>
          <div className="mt-1 break-words font-hud text-xl font-bold uppercase leading-none tracking-[0.08em] text-cyan-100 lg:text-2xl">
            {map.location}
          </div>
          <div className="mt-2 grid grid-cols-2 gap-3 text-[10px] uppercase text-cyan-300/80">
            <span>LAT {formatCoord(latitude)} {hemisphereLat}</span>
            <span>LNG {formatCoord(longitude)} {hemisphereLng}</span>
            <span>ZOOM {zoom.toFixed(1)}</span>
            <span>PITCH {pitch.toFixed(0)}</span>
          </div>
        </motion.div>
      </AnimatePresence>

      <div className="pointer-events-none absolute bottom-4 right-4 min-w-[12rem] border border-emerald-300/25 bg-emerald-950/18 px-3 py-2 font-mono text-[9px] uppercase tracking-[0.24em] text-emerald-200/80 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-300" />
          <span>Local_Map_Ready</span>
        </div>
        <div className="mt-1 max-w-[16rem] truncate text-cyan-300/60">{map.statusLabel || map.source || 'Dependency-free coordinate lock'}</div>
      </div>

      <div className="pointer-events-none absolute bottom-4 left-4 max-w-[calc(100%-2rem)] border border-cyan-300/20 bg-slate-950/42 px-3 py-2 font-mono text-[9px] uppercase tracking-[0.18em] text-cyan-200/72 backdrop-blur-md">
        Street map unavailable. Showing coordinates only.
      </div>
    </div>
  );
};
