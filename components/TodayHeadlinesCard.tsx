import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { HudHeadline, HudHeadlinesResponse } from '../types';
import { executeLocalAgentAction, LOCAL_AGENT_URL } from '../utils/computerAgent';

const HEADLINE_REFRESH_MS = 5 * 60 * 1000;
const HEADLINE_ROTATE_MS = 12 * 1000;

const formatHeadlineTime = (value?: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const safeHeadlineUrl = (value?: string): string | null => {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
  } catch {
    return null;
  }
};

const storyKey = (story?: HudHeadline | null) => (story ? (story.id || story.url || story.title) : '');

const isConfirmationRequiredError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;
  const record = error as { code?: unknown; message?: unknown; payload?: { code?: unknown } };
  if (record.code === 'confirmation_required' || record.payload?.code === 'confirmation_required') return true;
  return typeof record.message === 'string' && /confirmation_required|confirmation required|confirm/i.test(record.message);
};

export const TodayHeadlinesCard: React.FC = () => {
  const [headlines, setHeadlines] = useState<HudHeadline[]>([]);
  const [headlineError, setHeadlineError] = useState('');
  const [headlineUpdatedAt, setHeadlineUpdatedAt] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pendingOpenUrl, setPendingOpenUrl] = useState<string | null>(null);
  const primaryLinkRef = useRef<HTMLAnchorElement | null>(null);
  const activeKeyRef = useRef('');

  useEffect(() => {
    const current = headlines.length ? headlines[activeIndex % headlines.length] : null;
    activeKeyRef.current = storyKey(current);
  }, [activeIndex, headlines]);

  const fetchHeadlines = useCallback(async (manual = false) => {
    if (manual) setRefreshing(true);
    try {
      const response = await fetch(`${LOCAL_AGENT_URL}/hud/headlines?topic=ai&limit=8`, { cache: 'no-store' });
      const data = await response.json() as HudHeadlinesResponse;
      if (!response.ok || !data.ok) throw new Error(data.message || `HTTP ${response.status}`);
      const stories = Array.isArray(data.stories) ? data.stories : [];
      const feedOutage = stories.length === 0 && Boolean(data.message);
      setHeadlines(stories);
      setHeadlineUpdatedAt(feedOutage ? '' : (data.refreshedAt || new Date().toISOString()));
      setHeadlineError(
        data.stale
          ? (data.message || 'Using cached headlines.')
          : feedOutage
            ? String(data.message)
            : '',
      );
      if (manual || !activeKeyRef.current) {
        setActiveIndex(0);
      } else {
        const preserved = stories.findIndex(story => storyKey(story) === activeKeyRef.current);
        setActiveIndex(preserved >= 0 ? preserved : 0);
      }
    } catch (error) {
      setHeadlineError(error instanceof Error ? error.message : 'Could not load headlines.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchHeadlines(false);
    const timer = window.setInterval(() => { void fetchHeadlines(false); }, HEADLINE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [fetchHeadlines]);

  const rotationPaused = hovered || focused || Boolean(pendingOpenUrl);

  useEffect(() => {
    if (rotationPaused || headlines.length <= 1) return;
    const timer = window.setInterval(() => {
      setActiveIndex(index => (index + 1) % headlines.length);
    }, HEADLINE_ROTATE_MS);
    return () => window.clearInterval(timer);
  }, [headlines.length, rotationPaused]);

  const currentIdx = headlines.length ? activeIndex % headlines.length : 0;
  const activeHeadline = headlines.length ? headlines[currentIdx] : null;
  const activeUrl = safeHeadlineUrl(activeHeadline?.url);
  const secondaryCount = Math.min(2, Math.max(0, headlines.length - 1));
  const secondaryHeadlines = Array.from({ length: secondaryCount }, (_, offset) => {
    const index = (currentIdx + offset + 1) % headlines.length;
    return { story: headlines[index], index };
  }).filter(entry => entry.story && entry.index !== currentIdx);

  const stepHeadline = (delta: number) => {
    if (headlines.length <= 1) return;
    setPendingOpenUrl(null);
    setActiveIndex(index => (index + delta + headlines.length) % headlines.length);
  };

  const selectSecondaryHeadline = (index: number) => {
    setPendingOpenUrl(null);
    setActiveIndex(index);
    window.requestAnimationFrame(() => {
      primaryLinkRef.current?.focus();
    });
  };

  const openDesktopUrl = async (url: string, confirmed: boolean) => {
    try {
      const result = await executeLocalAgentAction('open_url', confirmed ? { url, confirmed: true } : { url });
      if (result && result.ok === false && result.code === 'confirmation_required') {
        setPendingOpenUrl(url);
        return;
      }
      setPendingOpenUrl(null);
    } catch (error) {
      if (!confirmed && isConfirmationRequiredError(error)) {
        setPendingOpenUrl(url);
        return;
      }
      setPendingOpenUrl(null);
      setHeadlineError(error instanceof Error ? error.message : 'Could not open article.');
    }
  };

  const handleOpenHeadline = (event: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    if (typeof window === 'undefined' || !(window as Window & { jasperDesktop?: unknown }).jasperDesktop) return;
    event.preventDefault();
    void openDesktopUrl(url, false);
  };

  return (
    <section
      className="jx-card flex min-h-0 flex-col overflow-hidden"
      aria-label="Today's headlines"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false);
        }
      }}
    >
      <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] text-white"
            style={{ background: 'var(--jx-red)' }}
            aria-hidden="true"
          >
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 5h11v14H7a2 2 0 0 1-2-2V5Z" />
              <path d="M16 9h3v8a2 2 0 0 1-2 2" />
              <path d="M8.5 9h4M8.5 12.5h4M8.5 16h2.5" />
            </svg>
          </span>
          <div className="min-w-0">
            <h3 className="jx-headline truncate">Today’s headlines</h3>
            <div className="jx-caption mt-0.5 truncate">
              {headlineUpdatedAt
                ? `Updated ${formatHeadlineTime(headlineUpdatedAt)}`
                : loading
                  ? 'Loading AI briefing…'
                  : headlineError
                    ? 'Feed unavailable'
                    : 'AI news'}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {headlines.length > 1 && (
            <>
              <button
                type="button"
                onClick={() => stepHeadline(-1)}
                className="jx-icon-button"
                aria-label="Previous headline"
                title="Previous headline"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m15 18-6-6 6-6" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => stepHeadline(1)}
                className="jx-icon-button"
                aria-label="Next headline"
                title="Next headline"
              >
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m9 18 6-6-6-6" />
                </svg>
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => void fetchHeadlines(true)}
            disabled={refreshing}
            className="jx-icon-button"
            aria-label="Refresh AI headlines"
            title="Refresh AI headlines"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M20 11A8 8 0 1 0 18.7 16M20 5v6h-6" />
            </svg>
          </button>
        </div>
      </div>

      <div className="flex flex-1 flex-col px-5 pb-4 pt-2">
        {headlineError && (
          <div
            className="jx-caption mb-2.5 rounded-[8px] px-3 py-1.5"
            style={{ background: 'color-mix(in srgb, var(--jx-orange) 14%, transparent)', color: 'var(--jx-label)' }}
          >
            {headlineError}
          </div>
        )}

        {pendingOpenUrl && (
          <div
            role="alert"
            className="mb-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-[12px]"
            style={{ background: 'color-mix(in srgb, var(--jx-accent) 12%, transparent)' }}
          >
            <span className="min-w-0 flex-1 truncate">Open this article in your browser?</span>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => void openDesktopUrl(pendingOpenUrl, true)}
                className="jx-button !min-h-[28px] !px-2.5 !text-[12px]"
              >
                Open link
              </button>
              <button
                type="button"
                onClick={() => setPendingOpenUrl(null)}
                className="jx-button jx-button-secondary !min-h-[28px] !px-2.5 !text-[12px]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {activeHeadline ? (
          <>
            {activeUrl ? (
              <a
                ref={primaryLinkRef}
                href={activeUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={event => handleOpenHeadline(event, activeUrl)}
                className="group block rounded-[10px] p-2.5 -mx-2.5 transition hover:bg-[var(--jx-fill)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
              >
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold" style={{ color: 'var(--jx-accent)' }}>{activeHeadline.source}</span>
                  <span className="jx-caption tabular-nums">
                    {formatHeadlineTime(activeHeadline.publishedAt) || 'Live'} · {currentIdx + 1} of {headlines.length}
                  </span>
                </div>
                <div className="mt-1 text-[15px] font-semibold leading-snug tracking-[-0.01em] group-hover:underline">
                  {activeHeadline.title}
                </div>
                {activeHeadline.summary && (
                  <p className="jx-caption mt-1.5 line-clamp-2 text-[13px] leading-[1.45]">
                    {activeHeadline.summary}
                  </p>
                )}
              </a>
            ) : (
              <div className="rounded-[10px] p-2.5 -mx-2.5">
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="font-semibold" style={{ color: 'var(--jx-accent)' }}>{activeHeadline.source}</span>
                  <span className="jx-caption tabular-nums">
                    {formatHeadlineTime(activeHeadline.publishedAt) || 'Live'} · {currentIdx + 1} of {headlines.length}
                  </span>
                </div>
                <div className="mt-1 text-[15px] font-semibold leading-snug tracking-[-0.01em]">
                  {activeHeadline.title}
                </div>
                {activeHeadline.summary && (
                  <p className="jx-caption mt-1.5 line-clamp-2 text-[13px] leading-[1.45]">
                    {activeHeadline.summary}
                  </p>
                )}
              </div>
            )}

            {secondaryHeadlines.length > 0 && (
              <div className="mt-2 space-y-1 border-t-[0.5px] border-[color:var(--jx-separator)] pt-2">
                {secondaryHeadlines.map(({ story, index }) => (
                  <button
                    key={`${storyKey(story)}-${index}`}
                    type="button"
                    onClick={() => selectSecondaryHeadline(index)}
                    className="flex w-full items-baseline justify-between gap-3 rounded-[8px] px-2 py-1 text-left transition hover:bg-[var(--jx-fill)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
                  >
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{story.title}</span>
                    <span className="jx-caption shrink-0">{story.source}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : loading ? (
          <div className="flex flex-col gap-2.5 py-1" role="status">
            <span className="sr-only">Loading AI headlines</span>
            <div aria-hidden="true" className="flex flex-col gap-2.5 motion-safe:animate-pulse">
              <div className="h-2.5 w-20 rounded-full bg-[var(--jx-fill-strong)]" />
              <div className="h-4 w-11/12 rounded-full bg-[var(--jx-fill-strong)]" />
              <div className="h-3 w-4/5 rounded-full bg-[var(--jx-fill)]" />
            </div>
          </div>
        ) : headlineError ? (
          <div className="jx-empty">Could not reach the headlines feed. Try refreshing in a moment.</div>
        ) : (
          <div className="jx-empty">No headlines loaded yet.</div>
        )}
      </div>
    </section>
  );
};
