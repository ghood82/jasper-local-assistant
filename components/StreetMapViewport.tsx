/// <reference types="vite/client" />
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AttributionControl, MapLibreMap, Marker, setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { AnimatePresence, motion } from 'motion/react';
import { VisualData } from '../types';
import { LocalMapViewport } from './LocalMapViewport';
import {
  STREET_MAP_LOAD_TIMEOUT_MS,
  STREET_MAP_STYLE_URL,
  createStreetMapHealth,
  judgeStreetMap,
} from '../utils/streetMap.js';

// MapLibre looks for its worker next to its own module, which is not where a
// bundler puts it. The worker is one self-contained file, served as it is.
setWorkerUrl(maplibreWorkerUrl);

type MapVisual = NonNullable<VisualData['map']>;

interface StreetMapViewportProps {
  map: MapVisual;
}

const DEFAULT_CENTER: [number, number] = [-98.5795, 39.8283];
const TARGET_PULSE_LAYERS = [0, 1, 2];

const formatCoord = (value: number) => Math.abs(value).toFixed(4);

const locationHash = (map: MapVisual) => `${map.location}:${map.center.join(',')}:${map.zoom || 10}`;

const cameraFor = (map: MapVisual) => ({
  center: map.center || DEFAULT_CENTER,
  zoom: Number.isFinite(map.zoom) ? Number(map.zoom) : 10,
  pitch: Number.isFinite(map.pitch) ? Math.min(60, Number(map.pitch)) : 60,
  bearing: Number.isFinite(map.bearing) ? Number(map.bearing) : -17,
  duration: Number.isFinite(map.durationMs) ? Number(map.durationMs) : 6000,
});

// The map opens pulled back and turned away from the place, then flies in once
// the place has drawn.
const openingView = (camera: ReturnType<typeof cameraFor>) => ({
  center: camera.center,
  zoom: Math.max(1, camera.zoom - 2.4),
  pitch: Math.max(0, camera.pitch - 22),
  bearing: camera.bearing - 28,
});

/**
 * The map panel: a real street map of the place, or the coordinate grid when
 * the street map cannot be shown. A fallback is remembered only for the place
 * it happened to, and only until another place is asked for or the connection
 * comes back; after either, that place is tried again.
 */
export const StreetMapViewport: React.FC<StreetMapViewportProps> = ({ map }) => {
  const targetKey = useMemo(() => locationHash(map), [map]);
  const [gridTarget, setGridTarget] = useState<string | null>(null);

  useEffect(() => {
    setGridTarget(current => (current === targetKey ? current : null));
  }, [targetKey]);

  useEffect(() => {
    if (gridTarget === null) return;
    const retry = () => setGridTarget(null);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [gridTarget]);

  if (gridTarget === targetKey) return <LocalMapViewport map={map} />;
  // The grid is asked for by place: a late verdict on an earlier place names that
  // place, which is no longer current, so the new one is still tried.
  return <StreetMap map={map} targetKey={targetKey} onUnavailable={key => setGridTarget(key)} />;
};

interface StreetMapProps extends StreetMapViewportProps {
  targetKey: string;
  onUnavailable: (placeKey: string) => void;
}

const WATCH_INTERVAL_MS = 1000;

const StreetMap: React.FC<StreetMapProps> = ({ map, targetKey, onUnavailable }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const markerRef = useRef<Marker | null>(null);
  // Moves the running map to the current place and judges that place afresh.
  const retargetRef = useRef<(() => void) | null>(null);
  const [online, setOnline] = useState(false);
  const camera = cameraFor(map);
  const { center, zoom, pitch, bearing } = camera;
  const cameraRef = useRef(camera);
  const targetKeyRef = useRef(targetKey);
  const onUnavailableRef = useRef(onUnavailable);

  useEffect(() => {
    onUnavailableRef.current = onUnavailable;
  });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // One attempt per place. `arrived` is set once the first place has drawn
    // and the map has flown in to it.
    let health = createStreetMapHealth();
    // The place this attempt is judging. Verdicts name it, so one that lands
    // after a new place has rendered, but before this effect hears of it,
    // cannot send the new place to the grid.
    let attemptKey = targetKeyRef.current;
    let shownMs = 0;
    let arrived = false;
    // Set on cleanup, so a map that is being torn down cannot call for the grid.
    let disposed = false;
    let activeMap: MapLibreMap | null = null;

    const countDrawn = () => {
      try {
        return activeMap ? activeMap.queryRenderedFeatures().length : 0;
      } catch {
        return 0;
      }
    };
    // Counting what is on screen is the costly part, so it happens only when
    // the verdict asks for it, never once the place is decided.
    const happened = (type: string, tile = false) => ({
      type,
      tile,
      get drawnFeatures() {
        return health.styleReady ? countDrawn() : 0;
      },
    });
    const report = (event: ReturnType<typeof happened>) => {
      if (disposed) return;
      const waitingOnStyle = !health.styleReady;
      const verdict = judgeStreetMap(health, event);
      if (verdict === 'grid') {
        const why = event.type === 'error' ? (waitingOnStyle ? 'style failed to load' : 'tiles failed to load') : event.type;
        console.warn(`Street map unavailable (${why}); showing the coordinate grid.`);
        onUnavailableRef.current(attemptKey);
      }
      if (verdict === 'street') {
        setOnline(true);
        if (!arrived && activeMap) {
          arrived = true;
          // Without `essential`, MapLibre jumps instead when the user prefers reduced motion.
          activeMap.flyTo({ ...cameraRef.current, curve: 1.42 });
        }
      }
    };

    const start = cameraRef.current;
    let nextMap: MapLibreMap;
    try {
      nextMap = new MapLibreMap({
        container,
        style: STREET_MAP_STYLE_URL,
        ...openingView(start),
        attributionControl: false,
      });
    } catch {
      report(happened('unsupported'));
      return;
    }
    activeMap = nextMap;

    // The tile provider's credit, kept expanded and clear of the status box.
    nextMap.addControl(new AttributionControl({ compact: false }), 'bottom-left');

    const markerEl = document.createElement('div');
    markerEl.className = 'jasper-map-target-marker';
    for (const className of [
      'jasper-map-target-marker-core',
      'jasper-map-target-marker-ring',
      'jasper-map-target-marker-ring jasper-map-target-marker-ring-delayed',
    ]) {
      const part = document.createElement('span');
      part.className = className;
      markerEl.appendChild(part);
    }
    markerRef.current = new Marker({ element: markerEl, anchor: 'center' })
      .setLngLat(start.center)
      .addTo(nextMap);

    // A hidden page or a minimised panel does not draw, and a map in flight
    // still shows the place it left, so neither says anything about this place.
    const settledOnPlace = () => (
      !document.hidden && container.offsetWidth > 0 && container.offsetHeight > 0 && !nextMap.isMoving()
    );
    const look = () => {
      if (!health.settled && settledOnPlace()) report(happened('drawn'));
    };

    nextMap.once('styledata', () => report(happened('style')));
    nextMap.on('error', event => {
      if (health.settled) return;
      const tile = 'tile' in event;
      // A failed tile only counts against this place while this place is on screen.
      if (tile && !settledOnPlace()) return;
      report(happened('error', tile));
    });
    nextMap.once('load', look);
    nextMap.on('idle', look);
    const watch = window.setInterval(() => {
      if (health.settled || !settledOnPlace()) return;
      shownMs += WATCH_INTERVAL_MS;
      report(happened(shownMs >= STREET_MAP_LOAD_TIMEOUT_MS ? 'timeout' : 'drawn'));
    }, WATCH_INTERVAL_MS);

    retargetRef.current = () => {
      const key = targetKeyRef.current;
      if (!arrived) {
        // Nothing has drawn yet, so the fly-in will go to whatever is current.
        // A new place restarts the judging from an opening view over it, so
        // tiles drawn at the earlier place cannot vouch for this one.
        if (key === attemptKey) return;
        attemptKey = key;
        health = createStreetMapHealth(health.styleReady);
        shownMs = 0;
        nextMap.jumpTo(openingView(cameraRef.current));
        return;
      }
      attemptKey = key;
      health = createStreetMapHealth(true);
      shownMs = 0;
      nextMap.flyTo({ ...cameraRef.current, curve: 1.42 });
    };

    return () => {
      disposed = true;
      retargetRef.current = null;
      window.clearInterval(watch);
      markerRef.current?.remove();
      markerRef.current = null;
      nextMap.remove();
    };
  }, []);

  useEffect(() => {
    const target = cameraFor(map);
    cameraRef.current = target;
    targetKeyRef.current = targetKey;
    markerRef.current?.setLngLat(target.center);
    retargetRef.current?.();
    // `map` is a new object whenever its status line changes; only a change of
    // place or camera should move the map.
  }, [targetKey, pitch, bearing]);

  const longitude = center[0];
  const latitude = center[1];
  const hemisphereLat = latitude >= 0 ? 'N' : 'S';
  const hemisphereLng = longitude >= 0 ? 'E' : 'W';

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
    >
      <style>{`
        .jasper-street-map .maplibregl-canvas {
          filter: saturate(1.18) contrast(1.12) brightness(0.86);
        }
        .jasper-street-map .maplibregl-ctrl-bottom-left {
          max-width: calc(100% - 14rem);
        }
        .jasper-street-map .maplibregl-ctrl-attrib {
          border: 1px solid rgba(34, 211, 238, 0.18);
          background: rgba(2, 6, 23, 0.68);
          color: rgba(165, 243, 252, 0.72);
          font-family: "JetBrains Mono", monospace;
          font-size: 9px;
          letter-spacing: 0.05em;
          backdrop-filter: blur(10px);
        }
        .jasper-street-map .maplibregl-ctrl-attrib a {
          color: rgba(103, 232, 249, 0.86);
        }
        .jasper-map-target-marker {
          position: relative;
          width: 72px;
          height: 72px;
          pointer-events: none;
        }
        .jasper-map-target-marker-core {
          position: absolute;
          left: 50%;
          top: 50%;
          width: 14px;
          height: 14px;
          transform: translate(-50%, -50%);
          /* The dark edge keeps the dot visible on a bright map. */
          border: 2px solid rgba(2, 6, 23, 0.9);
          border-radius: 999px;
          background: #a7f3d0;
          box-shadow: 0 0 14px rgba(52, 211, 153, 0.95), 0 0 34px rgba(34, 211, 238, 0.6);
        }
        .jasper-map-target-marker-ring {
          position: absolute;
          inset: 13px;
          border: 2px solid rgba(8, 145, 178, 0.9);
          border-radius: 999px;
          animation: jasper-map-target-pulse 2.1s ease-out infinite;
          box-shadow: 0 0 24px rgba(34, 211, 238, 0.28);
        }
        .jasper-map-target-marker-ring-delayed {
          animation-delay: 0.68s;
          border-color: rgba(5, 150, 105, 0.85);
        }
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
        @media (prefers-reduced-motion: reduce) {
          .jasper-map-animated,
          .jasper-map-target-marker-ring {
            animation: none !important;
            transition-duration: 0.01ms !important;
          }
        }
      `}</style>

      <div
        ref={containerRef}
        className="jasper-street-map"
        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
        aria-label={`Street map of ${map.location}`}
      />

      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_44%,transparent_0,rgba(2,6,23,0.08)_42%,rgba(0,0,0,0.38)_100%)]" />
      <div
        className="jasper-map-animated pointer-events-none absolute left-0 right-0 top-0 h-1/3 bg-gradient-to-b from-transparent via-cyan-300/20 to-transparent"
        style={{ animation: 'jasper-map-scanline 4.8s ease-in-out infinite' }}
      />

      {TARGET_PULSE_LAYERS.map(layer => (
        <motion.div
          key={layer}
          className="pointer-events-none absolute left-1/2 top-1/2 hidden aspect-square rounded-full border border-cyan-300/20 md:block"
          initial={{ opacity: 0, scale: 0.62, x: '-50%', y: '-50%' }}
          animate={{ opacity: [0.14, 0.34, 0.14], scale: [0.78 + layer * 0.12, 1.16 + layer * 0.18, 0.78 + layer * 0.12], rotate: layer % 2 ? -360 : 360, x: '-50%', y: '-50%' }}
          transition={{ duration: 12 + layer * 4, repeat: Infinity, ease: 'linear' }}
          style={{ width: `${34 + layer * 13}%` }}
        />
      ))}

      <AnimatePresence mode="wait">
        <motion.div
          key={targetKey}
          // Solid enough to read over a bright map. The cyan and emerald
          // backings are the ones the light dashboard theme turns pale.
          className="pointer-events-none absolute left-4 top-4 max-w-[calc(100%-2rem)] border border-cyan-300/30 bg-cyan-950/80 px-4 py-3 font-mono shadow-[0_0_30px_rgba(8,145,178,0.16)] backdrop-blur-md sm:max-w-xl"
          initial={{ opacity: 0, y: -12, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.99 }}
          transition={{ duration: 0.28 }}
        >
          <div className="text-[9px] uppercase tracking-[0.32em] text-cyan-500/80">Tactical Map View</div>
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

      <div className="pointer-events-none absolute bottom-4 right-4 min-w-[11rem] border border-emerald-300/25 bg-emerald-950/80 px-3 py-2 font-mono text-[9px] uppercase tracking-[0.24em] text-emerald-200/80 backdrop-blur-md">
        <div className="flex items-center gap-2">
          <span className={`h-1.5 w-1.5 rounded-full ${online ? 'animate-pulse bg-emerald-300' : 'bg-amber-300'}`} />
          <span>{online ? 'Map_Link_Online' : 'Map_Link_Booting'}</span>
        </div>
        <div className="mt-1 max-w-[16rem] truncate text-cyan-300/60">{map.statusLabel || map.source || 'Street map locked'}</div>
      </div>
    </div>
  );
};
