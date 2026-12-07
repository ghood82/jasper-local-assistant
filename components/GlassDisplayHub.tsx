import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  FloatingWidgetLayout,
  GesturePointerEvent,
  HudManifest,
  HudSegmentKey,
  VisionFrameMeta,
  VisualData,
} from '../types';
import { VisualDisplay } from './VisualDisplay';

const HUB_LAYOUT_STORAGE_KEY = 'jasper-glass-display-hub-layout:v1';
const HUB_HEADER_HEIGHT = 48;
const HUB_MIN_WIDTH = 340;
const HUB_MIN_HEIGHT = 240;
// Keep the hub clear of the fixed glass header bar (top-4 + h-14).
const HUB_TOP_CLEARANCE = 76;
// The bottom mic and wrapping chip row are above the hub in Glass mode.
const HUB_BOTTOM_CLEARANCE = 160;
const PERSIST_DELAY_MS = 250;
const KEYBOARD_NUDGE_PX = 16;

const easing = 'cubic-bezier(0.16, 1, 0.3, 1)';

const CONTENT_LABELS: Partial<Record<VisualData['type'], string>> = {
  map: 'Map',
  memory_graph: 'Memory Map',
  youtube: 'YouTube',
  image: 'Image',
  image_grid: 'Images',
  weather: 'Weather',
  list: 'Search Results',
  searching: 'Searching',
  file_confirmation: 'File Saved',
  info: 'Briefing',
  camera_inspection: 'Camera',
};

interface GlassDisplayHubProps {
  data: VisualData;
  theme: 'default' | 'critical' | 'minimal';
  isProcessing?: boolean;
  activeHudSegment?: HudSegmentKey;
  hudManifest?: HudManifest | null;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  cameraStream?: MediaStream | null;
  isVisionActive?: boolean;
  lastVisionFrame?: VisionFrameMeta | null;
  onClose: () => void;
  gesturePointerEventHandlerRef?: React.MutableRefObject<((event: GesturePointerEvent) => void) | null>;
}

const getVisibleViewport = () => {
  if (typeof window === 'undefined') return { width: 1440, height: 900 };
  const widthCandidates = [
    window.innerWidth,
    window.visualViewport?.width,
    document.documentElement.clientWidth,
  ].filter((value): value is number => Number.isFinite(value) && value > 0);
  const heightCandidates = [
    window.innerHeight,
    window.visualViewport?.height,
    document.documentElement.clientHeight,
  ].filter((value): value is number => Number.isFinite(value) && value > 0);
  return {
    width: Math.max(1, Math.floor(Math.min(...widthCandidates))),
    height: Math.max(1, Math.floor(Math.min(...heightCandidates))),
  };
};

const getOrbDock = () => document.querySelector<HTMLElement>('button[aria-label="Start Jasper voice"], button[aria-label="Stop Jasper voice"]')?.parentElement;

const defaultHubLayout = (): FloatingWidgetLayout => {
  const viewport = getVisibleViewport();
  const width = Math.min(680, Math.max(HUB_MIN_WIDTH, Math.round(viewport.width * 0.52)));
  const height = Math.min(540, Math.max(HUB_MIN_HEIGHT, viewport.height - HUB_TOP_CLEARANCE - 170));
  return {
    id: 'glass_display',
    visible: true,
    minimized: false,
    width,
    height,
    x: 24,
    y: HUB_TOP_CLEARANCE + 12,
  };
};

// When the transcript panel is docked on the left (tablet and up), the hub
// keeps to the space beside it instead of floating over it.
const getTranscriptClearance = (viewportWidth: number) => {
  if (typeof document === 'undefined' || viewportWidth < 768) return 12;
  const panel = document.querySelector<HTMLElement>('[data-voice-captions-panel]');
  if (!panel || panel.offsetWidth <= 0) return 12;
  // Layout box, not the animated transform, so the clearance is final at once.
  return Math.round((parseFloat(getComputedStyle(panel).left) || 0) + panel.offsetWidth + 16);
};

const clampHubLayout = (layout: FloatingWidgetLayout): FloatingWidgetLayout => {
  if (typeof window === 'undefined') return layout;
  const viewport = getVisibleViewport();
  const minX = Math.min(getTranscriptClearance(viewport.width), Math.max(12, viewport.width - HUB_MIN_WIDTH - 12));
  const maxWidth = Math.max(1, viewport.width - minX - 12);
  const topClearance = Math.min(HUB_TOP_CLEARANCE, Math.max(12, viewport.height - HUB_HEADER_HEIGHT - 12));
  const dockBounds = getOrbDock()?.getBoundingClientRect();
  const requestedBottomClearance = dockBounds && dockBounds.height > 0
    ? Math.max(HUB_BOTTOM_CLEARANCE, viewport.height - dockBounds.top + 12)
    : HUB_BOTTOM_CLEARANCE;
  const bottomClearance = Math.min(requestedBottomClearance, Math.max(12, viewport.height - topClearance - HUB_HEADER_HEIGHT));
  const maxHeight = Math.max(HUB_HEADER_HEIGHT, viewport.height - topClearance - bottomClearance);
  const width = Math.max(Math.min(HUB_MIN_WIDTH, maxWidth), Math.min(layout.width, maxWidth));
  // Keep the expanded size while minimized so reopening restores the user's layout.
  const height = Math.max(Math.min(HUB_MIN_HEIGHT, maxHeight), Math.min(layout.height, maxHeight));
  const visibleHeight = layout.minimized ? HUB_HEADER_HEIGHT : height;
  return {
    ...layout,
    width,
    height,
    x: Math.round(Math.max(minX, Math.min(layout.x, viewport.width - width - 12))),
    y: Math.round(Math.max(topClearance, Math.min(layout.y, viewport.height - visibleHeight - bottomClearance))),
  };
};

const loadHubLayout = (): FloatingWidgetLayout => {
  const fallback = defaultHubLayout();
  if (typeof window === 'undefined') return fallback;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(HUB_LAYOUT_STORAGE_KEY) || 'null');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback;
    const restored = { ...fallback };
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (typeof parsed[key] === 'number' && Number.isFinite(parsed[key])
        && (!['width', 'height'].includes(key) || parsed[key] > 0)) restored[key] = parsed[key];
    }
    // A newly opened display is visible even if its previous instance was minimized.
    return restored;
  } catch {
    return fallback;
  }
};

const pointInHub = (event: GesturePointerEvent, layout: FloatingWidgetLayout) => (
  event.x >= layout.x
  && event.x <= layout.x + layout.width
  && event.y >= layout.y
  && event.y <= layout.y + (layout.minimized ? HUB_HEADER_HEIGHT : layout.height)
);

export const GlassDisplayHub: React.FC<GlassDisplayHubProps> = ({
  data,
  theme,
  isProcessing = false,
  activeHudSegment = 'map',
  hudManifest = null,
  videoRef,
  cameraStream = null,
  isVisionActive = false,
  lastVisionFrame = null,
  onClose,
  gesturePointerEventHandlerRef,
}) => {
  const [requestedLayout, setRequestedLayout] = useState<FloatingWidgetLayout>(() => loadHubLayout());
  const [, setViewportRevision] = useState(0);
  const requestedLayoutRef = useRef(requestedLayout);
  const lastContentRef = useRef(data);
  // New content must be expanded in this commit, before child media effects
  // can consume Play as a hidden-player pause. The effect below stores it.
  const layout = clampHubLayout(lastContentRef.current !== data
    ? { ...requestedLayout, minimized: false } : requestedLayout);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const hubRef = useRef<HTMLElement>(null);
  const persistTimerRef = useRef<number | null>(null);
  const persistencePendingRef = useRef(false);
  const activeGestureDragRef = useRef<{ offsetX: number; offsetY: number } | null>(null);
  const pointerCleanupRef = useRef<(() => void) | null>(null);

  const contentLabel = CONTENT_LABELS[data.type] || 'Active';
  const contentTitle = data.info?.title || data.memoryGraph?.title || '';
  const [announcement, setAnnouncement] = useState('');

  const flushPersistence = useCallback(() => {
    if (persistTimerRef.current !== null) window.clearTimeout(persistTimerRef.current);
    persistTimerRef.current = null;
    if (!persistencePendingRef.current) return;
    persistencePendingRef.current = false;
    const { x, y, width, height } = requestedLayoutRef.current;
    try {
      window.localStorage.setItem(HUB_LAYOUT_STORAGE_KEY, JSON.stringify({ x, y, width, height }));
    } catch {
      // Layout persistence is optional, including in private browsing.
    }
  }, []);

  const updateLayout = useCallback((updater: (current: FloatingWidgetLayout) => FloatingWidgetLayout) => {
    const current = layoutRef.current;
    const proposed = updater(current);
    const requested = { ...requestedLayoutRef.current, minimized: proposed.minimized };
    let geometryChanged = false;
    for (const key of ['x', 'y', 'width', 'height'] as const) {
      if (proposed[key] !== current[key] && Number.isFinite(proposed[key])) {
        requested[key] = key === 'width' ? Math.max(HUB_MIN_WIDTH, proposed[key]) : key === 'height' ? Math.max(HUB_MIN_HEIGHT, proposed[key]) : proposed[key];
        geometryChanged = true;
      }
    }
    requestedLayoutRef.current = requested;
    layoutRef.current = clampHubLayout(requested);
    setRequestedLayout(requested);
    if (geometryChanged) {
      persistencePendingRef.current = true;
      if (persistTimerRef.current !== null) window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = window.setTimeout(flushPersistence, PERSIST_DELAY_MS);
    }
  }, [flushPersistence]);

  useEffect(() => () => {
    pointerCleanupRef.current?.();
    activeGestureDragRef.current = null;
    flushPersistence();
  }, [flushPersistence]);

  useLayoutEffect(() => {
    const hub = hubRef.current;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    hub?.focus({ preventScroll: true });
    return () => {
      if (hub?.contains(document.activeElement) || document.activeElement === document.body) {
        const fallback = document.querySelector<HTMLElement>('button[aria-label="Start Jasper voice"], button[aria-label="Stop Jasper voice"]');
        const previousAvailable = previous?.isConnected && previous !== document.body
          && previous.getClientRects().length > 0 && !previous.closest('[hidden], [inert]')
          && !previous.matches(':disabled');
        const target = previousAvailable ? previous : fallback;
        target?.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    // Clearing before updating also announces a second request of the same type.
    setAnnouncement('');
    const timer = window.setTimeout(() => setAnnouncement(`${contentLabel} display ${layout.minimized ? 'minimized' : 'open'}${contentTitle ? `: ${contentTitle}` : ''}.`), 30);
    return () => window.clearTimeout(timer);
  }, [data, contentLabel, contentTitle, layout.minimized]);

  // A fresh "show me ..." request should surface the content even if the hub
  // was left minimized from a previous session.
  useEffect(() => {
    if (lastContentRef.current !== data) {
      lastContentRef.current = data;
      updateLayout(current => (current.minimized ? { ...current, minimized: false } : current));
    }
  }, [data, updateLayout]);

  useEffect(() => {
    const onResize = () => {
      layoutRef.current = clampHubLayout(requestedLayoutRef.current);
      setViewportRevision(value => value + 1);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('jasper:captions-layout', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    const dock = getOrbDock();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onResize) : null;
    if (dock) observer?.observe(dock);
    onResize();
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('jasper:captions-layout', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      observer?.disconnect();
    };
  }, []);

  // Pinch-drag support: gesture pointer events land here while Glass view is
  // active, mirroring the FloatingHudLayer drag behavior on the dashboard.
  const applyGesturePointerEvent = useCallback((event: GesturePointerEvent) => {
    const current = layoutRef.current;
    if (event.type === 'down') {
      activeGestureDragRef.current = null;
      if (pointInHub(event, current)) {
        activeGestureDragRef.current = {
          offsetX: event.x - current.x,
          offsetY: event.y - current.y,
        };
      }
      return;
    }

    if (event.type === 'move') {
      const drag = activeGestureDragRef.current;
      if (drag) {
        updateLayout(layoutValue => ({
          ...layoutValue,
          x: event.x - drag.offsetX,
          y: event.y - drag.offsetY,
        }));
      }
      return;
    }

    if (['up', 'lost', 'stop'].includes(event.type)) {
      activeGestureDragRef.current = null;
      flushPersistence();
    }
  }, [updateLayout, flushPersistence]);

  useEffect(() => {
    if (!gesturePointerEventHandlerRef) return;
    gesturePointerEventHandlerRef.current = applyGesturePointerEvent;
    return () => {
      if (gesturePointerEventHandlerRef.current === applyGesturePointerEvent) {
        gesturePointerEventHandlerRef.current = null;
      }
    };
  }, [applyGesturePointerEvent, gesturePointerEventHandlerRef]);

  const trackPointer = (event: React.PointerEvent<HTMLElement>, onMove: (event: PointerEvent) => void) => {
    pointerCleanupRef.current?.();
    const element = event.currentTarget;
    const pointerId = event.pointerId;
    element.setPointerCapture(pointerId);
    const move = (next: PointerEvent) => {
      if (next.pointerId === pointerId) onMove(next);
    };
    const end = (next: PointerEvent) => {
      if (next.pointerId === pointerId) cleanup();
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', cleanup);
      if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
      if (pointerCleanupRef.current === cleanup) pointerCleanupRef.current = null;
      flushPersistence();
    };
    pointerCleanupRef.current = cleanup;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', cleanup);
  };

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    hubRef.current?.focus({ preventScroll: true });
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = { x: layoutRef.current.x, y: layoutRef.current.y };
    trackPointer(event, moveEvent => {
      updateLayout(layoutValue => ({
        ...layoutValue,
        x: origin.x + moveEvent.clientX - startX,
        y: origin.y + moveEvent.clientY - startY,
      }));
    });
  };

  const beginResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = { width: layoutRef.current.width, height: layoutRef.current.height };
    trackPointer(event, moveEvent => {
      updateLayout(layoutValue => ({
        ...layoutValue,
        width: origin.width + moveEvent.clientX - startX,
        height: origin.height + moveEvent.clientY - startY,
      }));
    });
  };

  const handleHubKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    // Inner controls and embedded content keep their own Escape/arrow behavior.
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      updateLayout(layoutValue => ({ ...layoutValue, minimized: true }));
      return;
    }
    // Arrow nudging only when the hub container itself is focused, so inner
    // controls and embedded content keep their native keyboard behavior.
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-KEYBOARD_NUDGE_PX, 0],
      ArrowRight: [KEYBOARD_NUDGE_PX, 0],
      ArrowUp: [0, -KEYBOARD_NUDGE_PX],
      ArrowDown: [0, KEYBOARD_NUDGE_PX],
    };
    const move = delta[event.key];
    if (!move) return;
    event.preventDefault();
    updateLayout(layoutValue => ({ ...layoutValue, x: layoutValue.x + move[0], y: layoutValue.y + move[1] }));
  };

  const handleResizeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-KEYBOARD_NUDGE_PX, 0], ArrowRight: [KEYBOARD_NUDGE_PX, 0],
      ArrowUp: [0, -KEYBOARD_NUDGE_PX], ArrowDown: [0, KEYBOARD_NUDGE_PX],
    };
    const resize = delta[event.key];
    if (!resize) return;
    event.preventDefault();
    event.stopPropagation();
    updateLayout(current => ({ ...current, width: Math.max(HUB_MIN_WIDTH, current.width + resize[0]), height: Math.max(HUB_MIN_HEIGHT, current.height + resize[1]) }));
    setAnnouncement(`Display size ${Math.round(layoutRef.current.width)} by ${Math.round(layoutRef.current.height)} pixels.`);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-[47] overflow-hidden">
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</span>
      <style>{`
        @keyframes glass-hub-enter {
          from { opacity: 0; transform: translateY(10px) scale(0.985); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        .glass-hub-window {
          animation: glass-hub-enter 320ms ${easing} both;
        }
        @media (prefers-reduced-motion: reduce) {
          .glass-hub-window {
            animation: none !important;
          }
        }
      `}</style>
      <section
        ref={hubRef}
        className="glass-hub-window jx jx-scheme-dark jx-material pointer-events-auto fixed flex flex-col overflow-hidden rounded-[14px] border-[0.5px] border-[color:var(--jx-separator)] text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
        style={{
          left: layout.x,
          top: layout.y,
          width: layout.width,
          height: layout.minimized ? HUB_HEADER_HEIGHT : layout.height,
        }}
        tabIndex={0}
        aria-label={`Floating display hub showing ${contentLabel}. Use arrow keys to move, Escape to minimize.`}
        onKeyDown={handleHubKeyDown}
      >
        <div
          className="flex h-12 shrink-0 touch-none cursor-grab items-center justify-between gap-2 border-b-[0.5px] border-[color:var(--jx-separator)] px-3.5 active:cursor-grabbing"
          onPointerDown={beginDrag}
        >
          <div className="flex min-w-0 items-center gap-2.5">
            <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${data.type === 'searching' || isProcessing ? 'animate-pulse bg-[var(--jx-accent)]' : 'bg-[var(--jx-green)]'}`} />
            <span className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Display</span>
            <span className="truncate text-[13px] font-semibold text-[color:var(--jx-label)]">{contentLabel}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => updateLayout(layoutValue => ({ ...layoutValue, minimized: !layoutValue.minimized }))}
              aria-label={layout.minimized ? 'Expand display hub' : 'Minimize display hub'}
              title={layout.minimized ? 'Expand display hub' : 'Minimize display hub'}
              className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--jx-fill)] text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-fill-strong)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                {layout.minimized ? <path d="M12 6v12M6 12h12" /> : <path d="M6 12h12" />}
              </svg>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close display"
              title="Close display"
              className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--jx-fill)] text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-red)] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </div>

        <div hidden={layout.minimized} className="relative min-h-0 flex-1">
            <VisualDisplay
              data={data}
              theme={theme}
              appearance="glass"
              playbackPaused={layout.minimized}
              isProcessing={isProcessing}
              activeHudSegment={activeHudSegment}
              hudManifest={hudManifest}
              videoRef={videoRef}
              cameraStream={cameraStream}
              isVisionActive={isVisionActive}
              lastVisionFrame={lastVisionFrame}
            />
            <button
              type="button"
              onPointerDown={beginResize}
              onKeyDown={handleResizeKeyDown}
              className="absolute bottom-1 right-1 z-[60] h-5 w-5 touch-none cursor-nwse-resize rounded-br-[10px] border-b-2 border-r-2 border-[color:var(--jx-label-tertiary)] bg-transparent transition-colors hover:border-[color:var(--jx-label-secondary)] focus-visible:outline-none focus-visible:border-[color:var(--jx-accent)]"
              aria-label="Resize display hub"
              aria-describedby="glass-resize-instructions"
              title="Resize display hub with arrow keys"
            />
            <span id="glass-resize-instructions" className="sr-only">Use arrow keys to change width and height.</span>
        </div>
      </section>
    </div>
  );
};
