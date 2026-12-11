// Only these dashboard interactions enter the detector. Never accept titles,
// notes, app names, IDs, or caller-supplied times as observations.
import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createTransactionQueue } from '../storageTransactions.mjs';

const DAY = 86_400_000;
const MINUTE = 60_000;
const THRESHOLD = 78;
const routines = {
  calendar: {
    label: 'Review your calendar', kind: 'Reminder', contextWeight: 0.8,
    suggestion: 'Take a minute to check your next appointment and leave time to get ready.',
  },
  addTodo: {
    label: 'Plan your tasks', kind: 'Schedule tweak', contextWeight: 1,
    suggestion: 'Try batching your task planning into one short session around this time.',
  },
  completeTodo: {
    label: 'Wrap up your tasks', kind: 'Checklist', contextWeight: 1,
    suggestion: 'Check off finished tasks, review what is still open, and pick your next task.',
  },
};
const keys = Object.keys(routines);
const initial = () => ({ enabled: false, quiet: false, retentionDays: 30, observations: [], rules: {}, history: [] });
const distance = (a, b) => Math.min(Math.abs(a - b), 24 - Math.abs(a - b));

function maintain(state, now) {
  const cutoff = now - state.retentionDays * DAY;
  state.observations = state.observations.filter(item => item.at >= cutoff);
  state.history = state.history.filter(item => item.at >= cutoff);
  for (const entry of state.history) {
    if (entry.outcome === 'pending' && now - entry.at >= DAY) {
      entry.outcome = 'ignored';
      entry.respondedAt = entry.at + DAY;
    }
  }
}

function detect(state, key, now) {
  const events = state.observations.filter(event => event.key === key);
  const rule = state.rules[key];
  if (!events.length && !rule) return null;
  // Each day contributes once. Pick the observed hour with the most neighbors,
  // breaking ties by total distance and then most recent observation.
  const ranked = events.map(event => ({
    hour: event.hour,
    matches: events.filter(other => distance(event.hour, other.hour) <= 1).length,
    spread: events.reduce((n, other) => n + distance(event.hour, other.hour), 0),
    at: event.at,
  })).sort((a, b) => b.matches - a.matches || a.spread - b.spread || b.at - a.at);
  const hour = rule?.hour ?? ranked[0].hour;
  const matches = events.filter(event => distance(event.hour, hour) <= 1);
  const lastSeen = events.at(-1)?.at ?? null;
  const age = (now - (matches.at(-1)?.at ?? 0)) / DAY;
  const history = state.history.filter(item => item.key === key);
  const feedback = history.reduce((n, entry) => {
    const weight = { accepted: 5, dismissed: -10, ignored: -5 }[entry.outcome] || 0;
    return n + weight * Math.max(0, 1 - (now - (entry.respondedAt ?? entry.at)) / (14 * DAY));
  }, 0);
  const confidence = events.length ? Math.round(Math.min(100, Math.max(0,
    35 * Math.min(matches.length / 4, 1) + 30 * matches.length / events.length
    + 20 * Math.max(0, 1 - age / 10) + 15 * routines[key].contextWeight + Math.max(-24, Math.min(10, feedback)),
  ))) : 0;
  const negative = history.filter(item => ['dismissed', 'ignored'].includes(item.outcome));
  const lastNegative = negative.at(-1);
  const cooldown = Math.min(14, (lastNegative?.outcome === 'dismissed' ? 3 : 1) * 2 ** Math.min(3, negative.length - 1));
  const eligible = age <= 7 && matches.length >= 3 && confidence >= THRESHOLD
    && (!lastNegative || now - (lastNegative.respondedAt ?? lastNegative.at) >= cooldown * DAY);
  return { key, label: routines[key].label, kind: routines[key].kind, suggestion: routines[key].suggestion,
    hour, confidence, days: events.length, lastSeen, eligible, enabled: rule?.enabled ?? null };
}

function applyDecision(state, command, patterns, now) {
  const { op, key } = command;
  const pattern = patterns.find(item => item.key === key);
  if (op === 'review') {
    if (!state.enabled || !pattern?.eligible || pattern.enabled !== null) throw new Error('This routine is no longer awaiting review.');
    if (!['accepted', 'dismissed'].includes(command.outcome)) throw new Error('Choose Approve or Dismiss.');
    if (command.outcome === 'accepted' && command.hour !== pattern.hour) throw new Error('The usual hour has changed. Refresh and review this habit again.');
    let entry = state.history.find(item => item.key === key && item.type === 'proposal' && item.outcome === 'pending');
    if (!entry) {
      entry = { id: randomUUID(), key, type: 'proposal', at: now };
      state.history.push(entry);
    }
    entry.outcome = command.outcome;
    entry.respondedAt = now;
    if (entry.outcome === 'accepted') state.rules[key] = { hour: pattern.hour, enabled: true };
  } else if (op === 'rule') {
    if (!pattern || pattern.enabled === null || typeof command.enabled !== 'boolean') throw new Error('Select an approved habit.');
    state.rules[key].enabled = command.enabled;
    if (!command.enabled) {
      for (const entry of state.history) {
        if (entry.key === key && entry.outcome === 'pending') entry.outcome = 'paused';
      }
    }
  } else if (op === 'feedback') {
    const entry = state.history.find(item => item.id === command.id && item.type === 'suggestion');
    if (entry?.outcome !== 'pending' || !['accepted', 'dismissed'].includes(command.outcome)) throw new Error('This suggestion is no longer awaiting feedback.');
    entry.outcome = command.outcome;
    entry.respondedAt = now;
  } else {
    throw new Error('Unknown Habit Coach change.');
  }
}

export function createHabitCoach({ statePath, atomicWriteFile, now = Date.now, timeZone, isPaused = () => false, queue = createTransactionQueue() }) {
  const clock = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function localTime(at) {
    const parts = Object.fromEntries(clock.formatToParts(at).map(part => [part.type, part.value]));
    return { day: [parts.year, parts.month, parts.day].join('-'), hour: Number(parts.hour), minute: Number(parts.minute) };
  }
  async function transaction(operation) {
    return queue.run(statePath, async () => {
      let state;
      try { state = JSON.parse(await fs.readFile(statePath, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; state = initial(); }
      const previous = JSON.stringify(state);
      const at = now();
      maintain(state, at);
      const result = operation(state, at);
      const next = JSON.stringify(state);
      if (previous !== next) await atomicWriteFile(statePath, next + '\n', { mode: 0o600 });
      return result;
    });
  }
  const patternsAt = (state, at) => keys.map(key => detect(state, key, at)).filter(Boolean);
  function snapshot(state, at) {
    return { enabled: state.enabled, quiet: state.quiet, retentionDays: state.retentionDays,
      timeZone: clock.resolvedOptions().timeZone, patterns: patternsAt(state, at),
      history: state.history.slice().reverse().map(entry => ({ ...entry, label: routines[entry.key].label,
        message: routines[entry.key].suggestion })) };
  }
  function dashboard(command = { op: 'status' }) {
    return transaction((state, at) => {
      const { op } = command;
      if (op === 'observe') {
        if (!keys.includes(command.key)) throw new Error('Unknown routine signal.');
        if (state.enabled && !isPaused()) {
          const { day, hour, minute } = localTime(at);
          if (!state.observations.some(item => item.key === command.key && item.day === day)) {
            state.observations.push({ key: command.key, day, hour, at: (Math.floor(at / MINUTE) - minute) * MINUTE });
          }
        }
        return { ok: true };
      }
      if (op === 'settings') {
        if (Object.hasOwn(command, 'enabled')) {
          if (typeof command.enabled !== 'boolean') throw new Error('Invalid learning setting.');
          state.enabled = command.enabled;
        }
        if (Object.hasOwn(command, 'quiet')) {
          if (typeof command.quiet !== 'boolean') throw new Error('Invalid quiet mode.');
          state.quiet = command.quiet;
        }
        if (Object.hasOwn(command, 'retentionDays')) {
          if (![7, 30, 90].includes(command.retentionDays)) throw new Error('Choose 7, 30, or 90 days.');
          state.retentionDays = command.retentionDays;
          maintain(state, at);
        }
      } else if (op !== 'status') {
        applyDecision(state, command, patternsAt(state, at), at);
      }
      return snapshot(state, at);
    });
  }
  // Record in the local review/history inbox before attempting the optional
  // Mac banner. A restart or failed banner must never duplicate a suggestion.
  function tick({ watchEnabled, notify }) {
    return queue.run(statePath, async () => {
      const alert = await transaction((state, at) => {
        if (!watchEnabled || !state.enabled || state.quiet || isPaused()) return null;
        const { day, hour } = localTime(at);
        if (state.history.some(item => item.notified && localTime(item.at).day === day)) return null;
        const eligible = patternsAt(state, at).filter(pattern => pattern.eligible && pattern.enabled !== false && pattern.hour === hour);
        for (const pattern of eligible.sort((a, b) => Number(b.enabled) - Number(a.enabled) || b.confidence - a.confidence)) {
          const { key } = pattern;
          if (state.history.some(item => item.key === key && item.outcome === 'pending')) continue;
          if (pattern.enabled && state.observations.some(item => item.key === key && item.day === day)) continue;
          const type = pattern.enabled ? 'suggestion' : 'proposal';
          state.history.push({ id: randomUUID(), key, type, at, notified: true, outcome: 'pending' });
          return { title: 'Jasper Habit Coach', message: type === 'proposal'
            ? 'A routine is ready for review. Open Tasks → Habit Coach to choose whether Jasper should help.'
            : pattern.suggestion + ' Open Tasks → Habit Coach to give feedback.' };
        }
        return null;
      });
      if (alert && !isPaused()) await notify(alert);
    });
  }
  return { dashboard, tick, prune: () => transaction(() => undefined), archiveForReset: archive => queue.run(statePath, () => archive(statePath)) };
}
