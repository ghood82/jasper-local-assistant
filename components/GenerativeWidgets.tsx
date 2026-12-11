import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { isRefreshDue, refreshWidget, widgetBoard, type BoardWidget, type WidgetPoint } from '../utils/widgetBoard';
import { fetchWidgetToolOutput } from '../utils/assistantExtras';

const TICK_MS = 60000;

// Refreshes due cards one at a time, only while Jasper is on screen. Cards
// this board leaves out are not refreshed, so their saved data stays as it is.
function useAutoRefresh(hide?: (widget: BoardWidget) => boolean) {
  const running = useRef(false);
  const hideRef = useRef(hide);
  hideRef.current = hide;
  useEffect(() => {
    const tick = async () => {
      if (running.current || document.visibilityState !== 'visible') return;
      running.current = true;
      try {
        for (const widget of widgetBoard.snapshot()) {
          if (hideRef.current?.(widget)) continue;
          if (isRefreshDue(widget)) await refreshWidget(widget.id, fetchWidgetToolOutput);
        }
      } finally {
        running.current = false;
      }
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, TICK_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
}

const minutesAgo = (iso?: string) => {
  const ms = Date.now() - (Date.parse(iso || '') || 0);
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} days ago`;
};

const RefreshButton: React.FC<{ widget: BoardWidget }> = ({ widget }) => {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="jx-icon-button shrink-0"
      aria-label={`Refresh ${widget.title}`}
      title="Refresh now"
      disabled={busy}
      onClick={async () => { setBusy(true); await refreshWidget(widget.id, fetchWidgetToolOutput); setBusy(false); }}
    >
      <svg viewBox="0 0 24 24" className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></svg>
    </button>
  );
};

// Cards Jasper puts on Home by voice. Plain SVG charts, so no chart library.

const formatNumber = (value: number, unit = '') => {
  const abs = Math.abs(value);
  const short = abs >= 1e9 ? `${(value / 1e9).toFixed(1)}B` : abs >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : abs >= 1e4 ? `${(value / 1e3).toFixed(1)}K` : value.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (!unit) return short;
  return /^[$£€¥]$/.test(unit) ? `${unit}${short}` : `${short} ${unit}`;
};

const BarChart: React.FC<{ points: WidgetPoint[] }> = ({ points }) => {
  const max = Math.max(...points.map(point => Math.abs(point.value)), 1);
  return (
    <div className="flex h-36 items-end gap-1.5" role="img" aria-label={points.map(point => `${point.label} ${point.value}`).join(', ')}>
      {points.map(point => (
        <div key={point.label} className="flex min-w-0 flex-1 flex-col items-center gap-1">
          <div className="jx-caption text-[10px]">{formatNumber(point.value)}</div>
          <div className="w-full rounded-t-[4px]" style={{ height: `${Math.max(3, (Math.abs(point.value) / max) * 96)}px`, background: 'var(--jx-accent)' }} />
          <div className="jx-caption w-full truncate text-center text-[10px]" title={point.label}>{point.label}</div>
        </div>
      ))}
    </div>
  );
};

const LineChart: React.FC<{ points: WidgetPoint[] }> = ({ points }) => {
  const width = 320;
  const height = 120;
  const values = points.map(point => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const x = (index: number) => (points.length === 1 ? width / 2 : (index / (points.length - 1)) * (width - 8) + 4);
  const y = (value: number) => height - 8 - ((value - min) / span) * (height - 16);
  const line = points.map((point, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${height} L${x(0).toFixed(1)},${height} Z`;
  const last = points[points.length - 1];
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-32 w-full" role="img" aria-label={points.map(point => `${point.label} ${point.value}`).join(', ')}>
        <path d={area} fill="var(--jx-accent)" opacity={0.12} />
        <path d={line} fill="none" stroke="var(--jx-accent)" strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={x(points.length - 1)} cy={y(last.value)} r={3.5} fill="var(--jx-accent)" />
      </svg>
      <div className="jx-caption flex justify-between text-[10px]">
        <span>{points[0].label}</span>
        <span>{last.label}: {formatNumber(last.value)}</span>
      </div>
    </div>
  );
};

const FunnelChart: React.FC<{ points: WidgetPoint[] }> = ({ points }) => {
  const top = Math.max(points[0]?.value || 0, 1);
  return (
    <div className="space-y-1.5">
      {points.map((point, index) => {
        const rate = index > 0 && points[index - 1].value ? Math.round((point.value / points[index - 1].value) * 100) : null;
        return (
          <div key={point.label}>
            <div className="mb-0.5 flex justify-between text-[12px]">
              <span className="truncate">{point.label}</span>
              <span className="jx-caption">{formatNumber(point.value)}{rate !== null ? ` · ${rate}%` : ''}</span>
            </div>
            <div className="h-2.5 rounded-full" style={{ background: 'var(--jx-fill)' }}>
              <div className="h-2.5 rounded-full" style={{ width: `${Math.max(2, (point.value / top) * 100)}%`, background: 'var(--jx-accent)' }} />
            </div>
          </div>
        );
      })}
    </div>
  );
};

const WidgetBody: React.FC<{ widget: BoardWidget }> = ({ widget }) => {
  switch (widget.type) {
    case 'stat':
      return (
        <div className="py-2">
          <div className="text-[34px] font-semibold leading-none tracking-tight">{formatNumber(widget.value ?? 0, widget.unit)}</div>
          {widget.change && <div className="jx-caption mt-2">{widget.change}</div>}
        </div>
      );
    case 'bar':
      return <BarChart points={widget.points || []} />;
    case 'line':
      return <LineChart points={widget.points || []} />;
    case 'funnel':
      return <FunnelChart points={widget.points || []} />;
    case 'list':
      return (
        <ul className="space-y-1.5">
          {(widget.items || []).map((item, index) => (
            <li key={`${item.label}-${index}`} className="text-[13px]">
              <span className="font-medium">{item.label}</span>
              {item.detail && <span className="jx-caption block">{item.detail}</span>}
            </li>
          ))}
        </ul>
      );
    case 'brief':
      return (
        <div className="space-y-2.5">
          {(widget.sections || []).map((section, index) => (
            <div key={`${section.heading}-${index}`}>
              {section.heading && <div className="jx-section-label">{section.heading}</div>}
              <p className="text-[13px] leading-relaxed">{section.body}</p>
            </div>
          ))}
        </div>
      );
    default:
      return null;
  }
};

// `hide` leaves cards off this board (Home shows Work Brain to-dos in its own
// card). Hidden cards stay saved and still answer to voice.
export const GenerativeWidgetBoard: React.FC<{ hide?: (widget: BoardWidget) => boolean }> = ({ hide }) => {
  const saved = useSyncExternalStore(widgetBoard.subscribe, widgetBoard.snapshot, widgetBoard.snapshot);
  useAutoRefresh(hide);
  const widgets = hide ? saved.filter(widget => !hide(widget)) : saved;
  if (!widgets.length) return null;
  return (
    <section aria-label="Widgets from Jasper">
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="jx-section-label">Your board</span>
        <span className="jx-caption">Say "move … to the top" to rearrange</span>
      </div>
      <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
        {widgets.map(widget => (
          <section key={widget.id} className="jx-card min-h-0 overflow-hidden">
            <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-4">
              <h3 className="jx-headline truncate" title={widget.title}>{widget.title}</h3>
              <div className="flex shrink-0 gap-1">
              {widget.refresh && <RefreshButton widget={widget} />}
              <button
                type="button"
                className="jx-icon-button shrink-0"
                aria-label={`Remove ${widget.title}`}
                title="Remove"
                onClick={() => widgetBoard.remove(widget.id)}
              >
                <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
              </div>
            </div>
            <div className="px-5 pb-3">
              <WidgetBody widget={widget} />
            </div>
            <div className="jx-caption truncate px-5 pb-4" title={widget.refreshError || widget.source}>
              {widget.source ? `From: ${widget.source}` : 'Written by Jasper'} · {widget.refresh
                ? `Refreshed ${minutesAgo(widget.updatedAt)}, every ${widget.refresh.everyMinutes} min`
                : new Date(widget.updatedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </div>
            {widget.refreshError && (
              <div className="jx-caption -mt-3 truncate px-5 pb-4" style={{ color: 'var(--jx-orange)' }} title={widget.refreshError}>
                Couldn't refresh: {widget.refreshError}
              </div>
            )}
          </section>
        ))}
      </div>
    </section>
  );
};
