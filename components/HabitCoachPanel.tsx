import React, { useCallback, useEffect, useRef, useState } from 'react';
import { habitDashboard, type HabitCommand, type HabitState } from '../utils/habitCoach';

const hourLabel = (hour: number) => `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
const secondary = 'jx-button jx-button-secondary';
const muted = 'text-sm text-[color:var(--jx-label-secondary)]';
const row = 'jx-inset flex flex-wrap items-center justify-between gap-3 p-3';

export function HabitCoachPanel() {
  const [state, setState] = useState<HabitState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const version = useRef(0);
  const run = useCallback(async (cmd: Exclude<HabitCommand, { op: 'observe' }>) => {
    if (writing.current) return;
    const mutation = cmd.op !== 'status';
    const current = ++version.current;
    if (mutation) { writing.current = true; setBusy(true); }
    try {
      const next = await habitDashboard(cmd);
      if (current === version.current) { setState(next); setError(''); }
    } catch (e) {
      if (current === version.current) setError(e instanceof Error && !(e instanceof TypeError)
        ? e.message : 'Could not reach the Jasper helper. Open Jasper and try again.');
    } finally {
      if (mutation) { writing.current = false; if (current === version.current) setBusy(false); }
    }
  }, []);
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void run({ op: 'status' }); };
    refresh();
    const interval = window.setInterval(refresh, 60_000);
    window.addEventListener('jasper-habit-observed', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      ++version.current;
      window.clearInterval(interval);
      window.removeEventListener('jasper-habit-observed', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [run]);
  const candidates = state?.patterns.filter(item => item.eligible && item.enabled === null) ?? [];
  const dateLabel = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: state?.timeZone });
  return <section id="habit-coach" aria-label="Habit Coach" className="jx-card space-y-4 p-5">
    <header><h2 className="text-lg font-semibold">Habit Coach</h2>
      <p className={muted}>Jasper can notice when you usually open Calendar, add a task, or finish one. You choose which routines get a nudge.</p>
    </header>
    {error && <div role="alert">{error} <button className={secondary} onClick={() => run({ op: 'status' })}>Retry</button></div>}
    {!state && !error && <p role="status">Loading Habit Coach…</p>}
    {state && <fieldset disabled={busy} className="min-w-0 space-y-4">
      <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={state.enabled}
        onChange={e => run({ op: 'settings', enabled: e.target.checked })} />Learn routines on this device</label>
      {state.enabled && <p className={muted}>{state.actionsPaused ? 'The kill switch has paused learning and notices.'
        : state.quiet ? 'Quiet mode is on. You can still review your routines here.'
        : state.watchEnabled ? 'Proactive watch can show one Habit Coach notice per day, around a routine’s usual hour.'
        : 'Background notices are off. On a Mac, ask Jasper to turn on proactive watch to receive them.'}</p>}
      {state.enabled && <section aria-label="Review queue" className="space-y-2"><h3 className="font-semibold">Review queue</h3>
        {candidates.length === 0 && <p className={muted}>No routines awaiting approval. Jasper looks for repeats on at least three different days.</p>}
        {candidates.map(item => <div key={item.key} className={row}><div className="min-w-0 flex-1">
          <strong>{item.label}</strong><p className={muted}>{item.kind} around {hourLabel(item.hour)} · {item.confidence}% confidence</p>
          <p className="mt-1 text-sm">{item.suggestion}</p></div>
          <div className="flex gap-2"><button className="jx-button" onClick={() => run({ op: 'review', key: item.key, hour: item.hour, outcome: 'accepted' })}>Approve habit</button>
          <button className={secondary} onClick={() => run({ op: 'review', key: item.key, hour: item.hour, outcome: 'dismissed' })}>Dismiss</button></div>
        </div>)}
      </section>}
      {state.patterns.length > 0 && <section aria-label="Detected habits" className="space-y-2"><h3 className="font-semibold">Detected habits</h3>
        {state.patterns.map(item => <div key={item.key} className={row}>
          <div><strong>{item.label}</strong><p className={muted}>{item.confidence}% confidence · {item.days} observed {item.days === 1 ? 'day' : 'days'}
            {item.lastSeen !== null && <> · Last seen {dateLabel(item.lastSeen)}</>}</p></div>
          {item.enabled !== null ? <label className="flex items-center gap-2"><input type="checkbox" checked={item.enabled}
            onChange={e => run({ op: 'rule', key: item.key, enabled: e.target.checked })} />{item.kind} at {hourLabel(item.hour)}</label>
            : <span className={muted}>{item.eligible ? 'Awaiting review' : 'Learning'}</span>}
        </div>)}
      </section>}
      <details open={state.history.some(item => item.type === 'suggestion' && item.outcome === 'pending') || undefined}>
        <summary className="cursor-pointer font-medium">Suggestions history ({state.history.length})</summary>
        {!state.history.length && <p className={muted}>Suggestions and your responses will appear here.</p>}
        <ul className="mt-2 space-y-2">{state.history.map(entry => <li key={entry.id} className={row}>
          <div><strong>{entry.label}</strong><p className={muted}>{dateLabel(entry.at)} · {entry.type === 'proposal' ? 'Habit proposal' : 'Coaching suggestion'} · {entry.outcome}</p>
          {entry.type === 'suggestion' && <p className="text-sm">{entry.message}</p>}</div>
          {entry.type === 'suggestion' && entry.outcome === 'pending' && <div className="flex gap-2">
            <button className="jx-button" onClick={() => run({ op: 'feedback', id: entry.id, outcome: 'accepted' })}>Helpful</button>
            <button className={secondary} onClick={() => run({ op: 'feedback', id: entry.id, outcome: 'dismissed' })}>Dismiss suggestion</button>
          </div>}</li>)}</ul>
      </details>
      <details><summary className="cursor-pointer font-medium">Habit Coach settings</summary>
        <div className="mt-3 space-y-3"><label className="flex items-center gap-2"><input type="checkbox" checked={state.quiet}
          onChange={e => run({ op: 'settings', quiet: e.target.checked })} />Quiet mode for all habits</label>
          <label className="flex items-center gap-2">Keep observations and history for <select className="jx-inset p-1" value={state.retentionDays}
            onChange={e => run({ op: 'settings', retentionDays: Number(e.target.value) })}>{[7, 30, 90].map(days => <option key={days} value={days}>{days} days</option>)}</select></label>
          <p className={muted}>External sync is off. Routine names and times stay on this device. Times use {state.timeZone}.</p>
        </div>
      </details>
    </fieldset>}
  </section>;
}
