import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FloatingWidgetLayout,
  GesturePointerEvent,
  HudHeadline,
  HudHeadlinesResponse,
} from '../types';
import { LOCAL_AGENT_URL } from '../utils/computerAgent';

const HUD_LAYOUT_STORAGE_KEY = 'jasper-floating-hud-layout:v1';
const HEADLINE_REFRESH_MS = 5 * 60 * 1000;
const HEADLINE_ROTATE_MS = 10 * 1000;

interface FloatingHudLayerProps {
  isOrbMode?: boolean;
  compactDashboardHud?: boolean;
  gesturePointerEventHandlerRef?: React.MutableRefObject<((event: GesturePointerEvent) => void) | null>;
}

type LayoutMap = Record<string, FloatingWidgetLayout>;

const getVisibleViewport = () => {
  if (typeof window === 'undefined') return { width: 1440, height: 900 };
  const widthCandidates = [
    window.innerWidth,
    window.visualViewport?.width,
    window.outerWidth,
    document.documentElement.clientWidth,
  ].filter((value): value is number => Number.isFinite(value) && value > 0);
  const heightCandidates = [
    window.innerHeight,
    window.visualViewport?.height,
    window.outerHeight,
    document.documentElement.clientHeight,
  ].filter((value): value is number => Number.isFinite(value) && value > 0);
  return {
    width: Math.max(320, Math.floor(Math.min(...widthCandidates))),
    height: Math.max(360, Math.floor(Math.min(...heightCandidates))),
  };
};

const defaultNewsLayout = (): FloatingWidgetLayout => {
  const width = 360;
  const height = 280;
  const viewport = getVisibleViewport();
  return {
    id: 'ai_news',
    visible: true,
    minimized: false,
    width: Math.min(width, viewport.width - 24),
    height,
    x: Math.max(16, viewport.width - width - 28),
    y: 84,
  };
};

const clampLayout = (layout: FloatingWidgetLayout): FloatingWidgetLayout => {
  if (typeof window === 'undefined') return layout;
  const viewport = getVisibleViewport();
  const minWidth = 260;
  const minHeight = 120;
  const width = Math.max(minWidth, Math.min(layout.width, Math.max(minWidth, viewport.width - 24)));
  const height = layout.minimized ? 48 : Math.max(minHeight, Math.min(layout.height, Math.max(minHeight, viewport.height - 24)));
  return {
    ...layout,
    width,
    height,
    x: Math.round(Math.max(12, Math.min(layout.x, viewport.width - width - 12))),
    y: Math.round(Math.max(12, Math.min(layout.y, viewport.height - height - 12))),
  };
};

const snapToQuadrant = (layout: FloatingWidgetLayout): FloatingWidgetLayout => {
  const next = clampLayout(layout);
  if (typeof window === 'undefined') return next;
  const viewport = getVisibleViewport();
  const right = next.x + next.width / 2 >= viewport.width / 2;
  const bottom = next.y + next.height / 2 >= viewport.height / 2;
  return clampLayout({
    ...next,
    x: right ? viewport.width - next.width - 24 : 24,
    y: bottom ? viewport.height - next.height - 24 : 74,
  });
};

const loadLayouts = (): LayoutMap => {
  const fallback = { ai_news: defaultNewsLayout() };
  if (typeof window === 'undefined') return fallback;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(HUD_LAYOUT_STORAGE_KEY) || '{}');
    return {
      ai_news: clampLayout({
        ...fallback.ai_news,
        ...(parsed.ai_news || {}),
        id: 'ai_news',
      }),
    };
  } catch {
    return fallback;
  }
};

const formatHeadlineTime = (value?: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const pointInLayout = (event: GesturePointerEvent, layout: FloatingWidgetLayout) => (
  layout.visible
  && event.x >= layout.x
  && event.x <= layout.x + layout.width
  && event.y >= layout.y
  && event.y <= layout.y + (layout.minimized ? 52 : layout.height)
);

export const FloatingHudLayer: React.FC<FloatingHudLayerProps> = ({
  isOrbMode = false,
  compactDashboardHud = false,
  gesturePointerEventHandlerRef,
}) => {
  const [layouts, setLayouts] = useState<LayoutMap>(() => loadLayouts());
  const [headlines, setHeadlines] = useState<HudHeadline[]>([]);
  const [headlineError, setHeadlineError] = useState('');
  const [headlineUpdatedAt, setHeadlineUpdatedAt] = useState('');
  const [activeHeadlineIndex, setActiveHeadlineIndex] = useState(0);

  const activeGestureDragRef = useRef<{ widgetId: string; offsetX: number; offsetY: number } | null>(null);

  const newsLayout = layouts.ai_news || defaultNewsLayout();
  const useCompactDashboardHud = compactDashboardHud && !isOrbMode;
  const activeHeadline = headlines.length ? headlines[activeHeadlineIndex % headlines.length] : null;
  const compactNews = newsLayout.width < 310 || newsLayout.height < 210;

  const updateNewsLayout = useCallback((updater: (layout: FloatingWidgetLayout) => FloatingWidgetLayout) => {
    setLayouts(current => ({
      ...current,
      ai_news: clampLayout(updater(current.ai_news || defaultNewsLayout())),
    }));
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(HUD_LAYOUT_STORAGE_KEY, JSON.stringify(layouts));
    } catch {
      // Layout persistence is a convenience; ignore private-mode storage failures.
    }
  }, [layouts]);

  useEffect(() => {
    const onResize = () => {
      setLayouts(current => ({
        ...current,
        ai_news: useCompactDashboardHud
          ? (() => {
              const viewport = getVisibleViewport();
              const width = Math.min(viewport.width < 768 ? 170 : 220, viewport.width - 24);
              return clampLayout({
                ...(current.ai_news || defaultNewsLayout()),
                minimized: true,
                width,
                height: 48,
                x: Math.max(12, viewport.width - width - 16),
                y: viewport.width < 768 ? 128 : 84,
              });
            })()
          : clampLayout(current.ai_news || defaultNewsLayout()),
      }));
    };
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
    };
  }, [useCompactDashboardHud]);

  useEffect(() => {
    if (!useCompactDashboardHud) return;
    setLayouts(current => {
      const viewport = getVisibleViewport();
      const width = Math.min(viewport.width < 768 ? 170 : 220, viewport.width - 24);
      return {
        ...current,
        ai_news: clampLayout({
          ...(current.ai_news || defaultNewsLayout()),
          minimized: true,
          width,
          height: 48,
          x: Math.max(12, viewport.width - width - 16),
          y: viewport.width < 768 ? 128 : 84,
        }),
      };
    });
  }, [useCompactDashboardHud]);

  const fetchHeadlines = useCallback(async () => {
    try {
      const response = await fetch(`${LOCAL_AGENT_URL}/hud/headlines?topic=ai&limit=8`, { cache: 'no-store' });
      const data = await response.json() as HudHeadlinesResponse;
      if (!response.ok || !data.ok) throw new Error(data.message || `HTTP ${response.status}`);
      setHeadlines(data.stories || []);
      setHeadlineUpdatedAt(data.refreshedAt || new Date().toISOString());
      setHeadlineError(data.stale ? (data.message || 'Using cached headlines.') : '');
      setActiveHeadlineIndex(0);
    } catch (error) {
      setHeadlineError(error instanceof Error ? error.message : 'Could not load headlines.');
    }
  }, []);

  useEffect(() => {
    void fetchHeadlines();
    const timer = window.setInterval(fetchHeadlines, HEADLINE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [fetchHeadlines]);

  useEffect(() => {
    if (headlines.length <= 1) return;
    const timer = window.setInterval(() => {
      setActiveHeadlineIndex(index => (index + 1) % Math.max(1, headlines.length));
    }, HEADLINE_ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [headlines.length]);

  const applyInAppPointerEvent = useCallback((event: GesturePointerEvent) => {
    if (event.type === 'down') {
      if (pointInLayout(event, newsLayout)) {
        activeGestureDragRef.current = {
          widgetId: 'ai_news',
          offsetX: event.x - newsLayout.x,
          offsetY: event.y - newsLayout.y,
        };
      }
      return;
    }

    if (event.type === 'move') {
      const drag = activeGestureDragRef.current;
      if (drag?.widgetId === 'ai_news') {
        updateNewsLayout(layout => ({
          ...layout,
          x: event.x - drag.offsetX,
          y: event.y - drag.offsetY,
        }));
      }
      return;
    }

    if (['up', 'lost', 'stop'].includes(event.type)) {
      if (activeGestureDragRef.current?.widgetId === 'ai_news') {
        updateNewsLayout(layout => snapToQuadrant(layout));
      }
      activeGestureDragRef.current = null;
    }
  }, [newsLayout, updateNewsLayout]);

  useEffect(() => {
    if (!gesturePointerEventHandlerRef) return;
    gesturePointerEventHandlerRef.current = applyInAppPointerEvent;
    return () => {
      if (gesturePointerEventHandlerRef.current === applyInAppPointerEvent) {
        gesturePointerEventHandlerRef.current = null;
      }
    };
  }, [applyInAppPointerEvent, gesturePointerEventHandlerRef]);

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = { x: newsLayout.x, y: newsLayout.y };
    const onMove = (moveEvent: PointerEvent) => {
      updateNewsLayout(layout => ({
        ...layout,
        x: origin.x + moveEvent.clientX - startX,
        y: origin.y + moveEvent.clientY - startY,
      }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      updateNewsLayout(layout => snapToQuadrant(layout));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  const beginResize = (event: React.PointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const origin = { width: newsLayout.width, height: newsLayout.height };
    const onMove = (moveEvent: PointerEvent) => {
      updateNewsLayout(layout => ({
        ...layout,
        width: origin.width + moveEvent.clientX - startX,
        height: origin.height + moveEvent.clientY - startY,
      }));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp, { once: true });
  };

  const KEYBOARD_NUDGE_PX = 16;

  const handleWidgetKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      updateNewsLayout(layout => ({ ...layout, minimized: true }));
      return;
    }
    // Arrow nudging only when the widget container itself is focused, so inner
    // controls and links keep their native keyboard behavior.
    if (event.target !== event.currentTarget) return;
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-KEYBOARD_NUDGE_PX, 0],
      ArrowRight: [KEYBOARD_NUDGE_PX, 0],
      ArrowUp: [0, -KEYBOARD_NUDGE_PX],
      ArrowDown: [0, KEYBOARD_NUDGE_PX],
    };
    const move = delta[event.key];
    if (!move) return;
    event.preventDefault();
    updateNewsLayout(layout => ({ ...layout, x: layout.x + move[0], y: layout.y + move[1] }));
  };

  const iconButtonClass = 'grid h-7 w-7 place-items-center rounded-full bg-[var(--jx-fill)] text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-fill-strong)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-md:h-11 max-md:w-11';

  return (
    <div className="jasper-floating-hud pointer-events-none fixed inset-0 z-[80] overflow-hidden">
      {newsLayout.visible ? (
        <section
          className={`jx jx-material pointer-events-auto fixed overflow-hidden rounded-[14px] border-[0.5px] border-[color:var(--jx-separator)] text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] ${
            useCompactDashboardHud ? 'hidden md:block' : ''
          } ${
            isOrbMode ? 'jx-scheme-dark' : ''
          }`}
          style={{
            left: newsLayout.x,
            top: newsLayout.y,
            width: newsLayout.width,
            height: newsLayout.minimized ? 48 : newsLayout.height,
            containerType: 'size',
            fontSize: `clamp(12px, ${Math.max(12, newsLayout.width / 30)}px, 14px)`,
          } as React.CSSProperties}
          tabIndex={0}
          aria-label="Floating AI news HUD. Use arrow keys to move, Escape to minimize."
          onKeyDown={handleWidgetKeyDown}
        >
          <div
            className="flex h-12 cursor-grab items-center justify-between gap-2 border-b-[0.5px] border-[color:var(--jx-separator)] px-3.5 active:cursor-grabbing"
            onPointerDown={beginDrag}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-[7px] bg-[var(--jx-red)] text-white" aria-hidden="true">
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5 5h11v14H7a2 2 0 0 1-2-2V5Z" /><path d="M16 9h3v8a2 2 0 0 1-2 2" /><path d="M8.5 9h4M8.5 12.5h4M8.5 16h2.5" />
                </svg>
              </span>
              <div className="min-w-0">
                <div className="truncate text-[13px] font-semibold leading-4">Today’s headlines</div>
                {headlineUpdatedAt ? (
                  <div className="truncate text-[12px] leading-4 text-[color:var(--jx-label-secondary)]">Updated {formatHeadlineTime(headlineUpdatedAt)}</div>
                ) : (
                  <div className="mt-1 h-2 w-20 animate-pulse rounded-full bg-[var(--jx-fill-strong)]" aria-hidden="true" />
                )}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => updateNewsLayout(layout => ({ ...layout, minimized: !layout.minimized }))}
                className={iconButtonClass}
                aria-label={newsLayout.minimized ? 'Expand news widget' : 'Minimize news widget'}
                title={newsLayout.minimized ? 'Expand news widget' : 'Minimize news widget'}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  {newsLayout.minimized ? <path d="M12 6v12M6 12h12" /> : <path d="M6 12h12" />}
                </svg>
              </button>
              <button
                type="button"
                onClick={() => updateNewsLayout(layout => ({ ...layout, visible: false }))}
                className={iconButtonClass}
                aria-label="Hide news widget"
                title="Hide news widget"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
                  <path d="M7 7l10 10M17 7 7 17" />
                </svg>
              </button>
            </div>
          </div>

          {!newsLayout.minimized && (
            <div className="relative flex h-[calc(100%-48px)] flex-col px-3.5 pb-3 pt-3">
              {headlineError && (
                <div className="jx-caption mb-2 rounded-[8px] px-2.5 py-1.5" style={{ background: 'color-mix(in srgb, var(--jx-orange) 14%, transparent)', color: 'var(--jx-label)' }}>
                  {headlineError}
                </div>
              )}
              {activeHeadline ? (
                <>
                  <a
                    href={activeHeadline.url}
                    target="_blank"
                    rel="noreferrer"
                    className="group block min-h-0 flex-1 rounded-[8px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
                  >
                    <div className="text-[12px] font-semibold text-[color:var(--jx-accent)]">
                      {activeHeadline.source}
                    </div>
                    <h2 className={`mt-1 font-semibold leading-snug tracking-[-0.01em] text-[color:var(--jx-label)] group-hover:underline ${compactNews ? 'text-[14px]' : 'text-[17px]'}`}>
                      {activeHeadline.title}
                    </h2>
                    {!compactNews && activeHeadline.summary && (
                      <p className="mt-2 line-clamp-3 text-[13px] leading-[1.45] text-[color:var(--jx-label-secondary)]">
                        {activeHeadline.summary}
                      </p>
                    )}
                  </a>
                  <div className="mt-2 flex items-center justify-between gap-3 border-t-[0.5px] border-[color:var(--jx-separator)] pt-2 text-[12px] text-[color:var(--jx-label-tertiary)]">
                    <span className="tabular-nums">{headlines.length ? `${activeHeadlineIndex + 1} of ${headlines.length}` : '0 of 0'}</span>
                    <span className="flex items-center gap-2">
                      <span>{formatHeadlineTime(activeHeadline.publishedAt) || 'Live'}</span>
                      <button
                        type="button"
                        onClick={() => void fetchHeadlines()}
                        className="grid h-6 w-6 place-items-center rounded-full text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-fill)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-md:h-11 max-md:w-11"
                        aria-label="Refresh AI headlines"
                        title="Refresh AI headlines"
                      >
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                          <path d="M20 11A8 8 0 1 0 18.7 16M20 5v6h-6" />
                        </svg>
                      </button>
                    </span>
                  </div>
                </>
              ) : (
                <div className="flex flex-1 flex-col gap-2.5" role="status">
                  <span className="sr-only">Loading AI headlines</span>
                  <div aria-hidden="true" className="flex flex-col gap-2.5 motion-safe:animate-pulse">
                    <div className="h-2.5 w-16 rounded-full bg-[var(--jx-fill-strong)]" />
                    <div className="h-3.5 w-11/12 rounded-full bg-[var(--jx-fill-strong)]" />
                    <div className="h-3.5 w-3/4 rounded-full bg-[var(--jx-fill-strong)]" />
                    <div className="mt-1 h-2.5 w-full rounded-full bg-[var(--jx-fill)]" />
                    <div className="h-2.5 w-5/6 rounded-full bg-[var(--jx-fill)]" />
                  </div>
                  <button
                    type="button"
                    onClick={() => void fetchHeadlines()}
                    className="jx-button jx-button-secondary mt-auto self-start max-md:!min-h-[44px]"
                    aria-label="Refresh AI headlines"
                  >
                    Refresh
                  </button>
                </div>
              )}
              <button
                type="button"
                onPointerDown={beginResize}
                className="absolute bottom-1 right-1 h-5 w-5 cursor-nwse-resize rounded-br-[10px] border-b-2 border-r-2 border-[color:var(--jx-label-tertiary)] bg-transparent hover:border-[color:var(--jx-label-secondary)] focus-visible:outline-none focus-visible:border-[color:var(--jx-accent)]"
                aria-label="Resize AI news widget"
              />
            </div>
          )}
        </section>
      ) : (
        <button
          type="button"
          onClick={() => updateNewsLayout(layout => ({ ...layout, visible: true, minimized: false }))}
          className={`jx jx-material pointer-events-auto fixed right-4 top-[128px] min-h-[32px] rounded-full border-[0.5px] border-[color:var(--jx-separator)] px-3.5 py-1.5 text-[12px] font-semibold text-[color:var(--jx-label)] shadow-[var(--jx-shadow)] transition hover:bg-[var(--jx-surface-solid)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-md:min-h-[44px] md:right-5 md:top-20 ${
            useCompactDashboardHud ? 'hidden md:block' : ''
          }`}
        >
          Show headlines
        </button>
      )}

    </div>
  );
};
