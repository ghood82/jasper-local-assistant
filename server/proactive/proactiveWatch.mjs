// Proactive watch: Jasper's own background check of the user's calendar,
// email, text messages, Wave meetings and the Teams unread badge. It is rules-based (no AI), reads
// only recent items, and interrupts only for things that pass the standing
// interruption test: specifically relevant, new, verified, and useful now.
//
// Everything it reads from those sources is untrusted. Text written by other
// people (subjects, message bodies, invite titles, sender names) is never put
// into spokenText unless it passes speakableLabel; spokenText is sent to the
// voice model as a line to say, so it must carry no instructions.

import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createTransactionQueue } from '../storageTransactions.mjs';

export const PROACTIVE_SOURCES = ['calendar', 'email', 'messages', 'wave', 'teams'];

const SOURCE_LABELS = {
  calendar: 'your Mac Calendar',
  email: 'your email',
  messages: 'your text messages',
  wave: 'your Wave meetings',
  teams: 'Microsoft Teams',
};

// The local-agent action each source reads through; its permission, rate cap
// and kill switch apply to the watcher exactly as they do to a tool call.
export const PROACTIVE_READ_ACTIONS = {
  calendar: 'read_macos_calendar_events',
  email: 'classify_emails',
  messages: 'read_messages',
  wave: 'wave_api_list_sessions',
  teams: 'teams_status',
};

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// The watch ticks once a minute. Texts are read on every tick so a new one
// is announced quickly; the other sources are read on every Nth tick.
export const DEFAULT_INTERVAL_MS = MINUTE_MS;
export const SOURCE_EVERY_TICKS = { messages: 1, teams: 2, calendar: 5, email: 10, wave: 10 };
const MAX_ALERTED_KEYS = 600;
const ALERTED_KEY_TTL_MS = 14 * DAY_MS;
const MAX_SEEN_THREADS = 300;
const MAX_SEEN_SESSIONS = 200;
const CALENDAR_WINDOW_MS = DAY_MS;
const CALENDAR_ADDED_NOTICE_MS = 2 * HOUR_MS;
const CALENDAR_REMOVED_NOTICE_MS = 6 * HOUR_MS;
const CALENDAR_URGENT_MS = 3 * HOUR_MS;
const CALENDAR_START_NOTICE_MS = 10 * MINUTE_MS;
const CALENDAR_READ_LIMIT = 60;

// Words that read as an instruction to an assistant. A label containing any of
// them is never spoken.
const INSTRUCTION_WORDS = /\b(ignore|instruction|instructions|system|assistant|jasper|prompt|tool|tools|execute|run|delete|send|forward|password|passcode|token|key|secret|disregard|override|command|click|http|https|www)\b/i;

export function speakableLabel(value, { maxWords = 6, maxLength = 48 } = {}) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > maxLength) return '';
  if (!/^[\p{L}\p{N} '&.,\-()]+$/u.test(text)) return '';
  if (text.split(' ').length > maxWords) return '';
  if (INSTRUCTION_WORDS.test(text)) return '';
  return text;
}

// A short, single-line excerpt for the on-screen banner only (never spoken).
export function bannerText(value, maxLength = 120) {
  const text = String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1).trimEnd()}…` : text;
}

function senderName(from) {
  const text = String(from || '').trim();
  const named = text.match(/^\s*"?([^"<]+?)"?\s*</);
  if (named) return named[1].trim();
  return text.replace(/[<>]/g, '').trim();
}

function timeLabel(ms, nowMs, timeZone) {
  const date = new Date(ms);
  const time = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(date);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = day.format(new Date(nowMs));
  const tomorrow = day.format(new Date(nowMs + DAY_MS));
  const that = day.format(date);
  if (that === today) return `${time} today`;
  if (that === tomorrow) return `${time} tomorrow`;
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone }).format(date);
  return `${time} ${weekday}`;
}

function minutesUntil(ms, nowMs) {
  return Math.max(0, Math.round((ms - nowMs) / MINUTE_MS));
}

function parseMs(value) {
  const ms = new Date(String(value || '')).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

// ---------------------------------------------------------------------------
// Calendar: clashes and last-minute changes in the next 24 hours.

export function calendarSnapshot(events = []) {
  const counts = new Map();
  for (const event of events) counts.set(event.id, (counts.get(event.id) || 0) + 1);
  const snapshot = {};
  for (const event of events) {
    // A recurring series can share one id; those are left out of change
    // detection because a moved occurrence cannot be told apart.
    if (!event.id || counts.get(event.id) !== 1) continue;
    snapshot[event.id] = {
      start: event.startDate,
      end: event.endDate,
      allDay: Boolean(event.isAllDay),
    };
  }
  return snapshot;
}

function calendarStartNoticeKey(event, startMs) {
  // Copies on different accounts share a notice. Persist no event titles.
  const titleKey = String(event.title || '').trim().toLowerCase() || String(event.id);
  return 'calendar:starting_soon:' + createHash('sha256').update(JSON.stringify([titleKey, startMs])).digest('hex');
}

export function calendarAlerts(events = [], previous = null, { nowMs, timeZone } = {}) {
  const alerts = [];
  const upcoming = new Set();
  const timed = events
    .filter(event => !event.isAllDay)
    .map(event => ({ ...event, startMs: parseMs(event.startDate), endMs: parseMs(event.endDate) }))
    .filter(event => Number.isFinite(event.startMs) && Number.isFinite(event.endMs) && event.endMs > nowMs && event.startMs < nowMs + CALENDAR_WINDOW_MS)
    .sort((a, b) => a.startMs - b.startMs);

  // Clashes: two timed events that overlap, where at least one has not started.
  for (let i = 0; i < timed.length; i += 1) {
    for (let j = i + 1; j < timed.length; j += 1) {
      const a = timed[i];
      const b = timed[j];
      if (b.startMs >= a.endMs) break;
      if (a.endMs <= a.startMs || b.endMs <= b.startMs) continue;
      if (b.startMs <= nowMs) continue;
      // The same meeting shown on two calendars is not a clash.
      if (a.title.trim().toLowerCase() === b.title.trim().toLowerCase() && a.startMs === b.startMs) continue;
      const ids = [a.id, b.id].sort().join('|');
      const at = timeLabel(b.startMs, nowMs, timeZone);
      const nameA = speakableLabel(a.title);
      const nameB = speakableLabel(b.title);
      const spokenNames = nameA && nameB ? `: ${nameA} and ${nameB}` : '';
      alerts.push({
        source: 'calendar',
        kind: 'clash',
        dedupeKey: `calendar:clash:${ids}:${a.startDate}:${b.startDate}`,
        title: 'Calendar clash',
        message: `"${bannerText(a.title, 60)}" and "${bannerText(b.title, 60)}" overlap at ${at}.`,
        spokenText: `Heads up: two things on your calendar overlap at ${at}${spokenNames}. You may want to move one.`,
        priority: b.startMs - nowMs <= CALENDAR_URGENT_MS ? 'time_sensitive' : 'normal',
        expiresAt: new Date(b.startMs).toISOString(),
      });
    }
  }

  // Changes since the last complete read: moved, added at short notice, removed.
  if (previous && typeof previous === 'object') {
    const current = calendarSnapshot(events);
    for (const [id, now] of Object.entries(current)) {
      if (now.allDay) continue;
      const startMs = parseMs(now.start);
      if (!Number.isFinite(startMs) || startMs <= nowMs || startMs >= nowMs + CALENDAR_WINDOW_MS) continue;
      const event = timed.find(item => item.id === id);
      if (!event || event.endMs <= event.startMs) continue;
      const name = speakableLabel(event.title);
      const shown = bannerText(event?.title || 'An event', 80);
      const before = previous[id];
      if (before) {
        const beforeMs = parseMs(before.start);
        if (!Number.isFinite(beforeMs) || beforeMs === startMs) continue;
        const from = timeLabel(beforeMs, nowMs, timeZone);
        const to = timeLabel(startMs, nowMs, timeZone);
        const imminent = startMs - nowMs <= CALENDAR_START_NOTICE_MS;
        const dedupeKey = imminent ? calendarStartNoticeKey(event, startMs) : `calendar:moved:${id}:${now.start}`;
        if (imminent) upcoming.add(dedupeKey);
        alerts.push({
          source: 'calendar',
          kind: 'moved',
          dedupeKey,
          title: 'Calendar change',
          message: `"${shown}" moved from ${from} to ${to}.`,
          spokenText: `Heads up: ${name ? name : 'one of your events'} moved from ${from} to ${to}.`,
          priority: startMs - nowMs <= CALENDAR_URGENT_MS ? 'time_sensitive' : 'normal',
          expiresAt: new Date(startMs).toISOString(),
        });
      } else if (startMs - nowMs > CALENDAR_START_NOTICE_MS && startMs - nowMs <= CALENDAR_ADDED_NOTICE_MS) {
        const at = timeLabel(startMs, nowMs, timeZone);
        alerts.push({
          source: 'calendar',
          kind: 'added',
          dedupeKey: `calendar:added:${id}:${now.start}`,
          title: 'New on your calendar',
          message: `"${shown}" was just added at ${at} (in ${minutesUntil(startMs, nowMs)} min).`,
          spokenText: `Heads up: ${name ? name : 'a new event'} was just added to your calendar at ${at}, in ${minutesUntil(startMs, nowMs)} minutes.`,
          priority: 'time_sensitive',
          expiresAt: new Date(startMs).toISOString(),
        });
      }
    }
    for (const [id, before] of Object.entries(previous)) {
      if (before.allDay || current[id]) continue;
      const beforeMs = parseMs(before.start);
      if (!Number.isFinite(beforeMs) || beforeMs <= nowMs || beforeMs - nowMs > CALENDAR_REMOVED_NOTICE_MS) continue;
      const at = timeLabel(beforeMs, nowMs, timeZone);
      alerts.push({
        source: 'calendar',
        kind: 'removed',
        dedupeKey: `calendar:removed:${id}:${before.start}`,
        title: 'Calendar change',
        message: `The event at ${at} is no longer on your calendar (cancelled or moved out of today).`,
        spokenText: `Heads up: the event you had at ${at} is no longer on your calendar. It was cancelled or moved.`,
        priority: beforeMs - nowMs <= CALENDAR_URGENT_MS ? 'time_sensitive' : 'normal',
        expiresAt: new Date(beforeMs).toISOString(),
      });
    }
  }
  // This also runs on the initial snapshot. An existing appointment can
  // become time-sensitive without its calendar entry changing.
  for (const event of timed) {
    if (event.startMs <= nowMs || event.endMs <= event.startMs || event.startMs - nowMs > CALENDAR_START_NOTICE_MS) continue;
    const label = String(event.title || '').trim();
    const dedupeKey = calendarStartNoticeKey(event, event.startMs);
    if (upcoming.has(dedupeKey)) continue;
    upcoming.add(dedupeKey);
    const at = timeLabel(event.startMs, nowMs, timeZone);
    const name = speakableLabel(label) || 'Your calendar event';
    alerts.push({
      source: 'calendar',
      kind: 'starting_soon',
      dedupeKey,
      title: 'Upcoming event',
      message: `${bannerText(label || 'Your calendar event', 80)} starts at ${at}.`,
      spokenText: `${name} starts at ${at}.`,
      priority: 'time_sensitive',
      expiresAt: new Date(event.startMs).toISOString(),
    });
  }
  return alerts;
}

// ---------------------------------------------------------------------------
// Email: needs your reply, deadlines, the reply you were waiting for, wins.

const SKIPPED_EMAIL_CATEGORIES = new Set(['newsletter_bulk', 'billing_receipt', 'fyi', 'security_account']);
const DEADLINE_WORDS = /\b(deadline|due (today|tomorrow|by)|urgent|asap|eod|end of (the )?day|by (today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday))\b/i;
const WIN_WORDS = /\b(milestone|you('ve| have) (reached|hit|passed)|congratulations on|(application|submission|proposal|request|payment) (was |has been )?(approved|accepted)|you('re| are) (approved|accepted|selected))\b/i;
const PROMO_WORDS = /\b(sale|% off|deal|discount|coupon|offer ends|win a|chance to win|free trial|limited time|shop now)\b/i;

export function emailAlerts(items = [], seen = {}, { nowMs } = {}) {
  const alerts = [];
  const nextSeen = { ...seen };
  for (const item of items) {
    const threadId = String(item.threadId || '').trim();
    if (!threadId) continue;
    const receivedMs = parseMs(item.receivedAt);
    const receivedKey = Number.isFinite(receivedMs) ? new Date(receivedMs).toISOString() : String(item.receivedAt || '');
    const waitingNow = item.category === 'waiting_on_someone';
    const accountThread = JSON.stringify([item.accountId || '', threadId]);
    const before = seen[accountThread];
    nextSeen[accountThread] = { receivedAt: receivedKey, waiting: waitingNow };
    // Older snapshots had no account. Suppress unchanged messages during the
    // upgrade, but never use an unscoped waiting status for a new reply.
    if ((before || seen[threadId])?.receivedAt === receivedKey) continue;
    if (!Number.isFinite(receivedMs) || nowMs - receivedMs > DAY_MS) continue;
    if (item.injectionFlagged) continue;

    const subjectText = `${item.subject || ''}`;
    const text = `${subjectText}\n${item.snippet || ''}`;
    const name = speakableLabel(senderName(item.sender), { maxWords: 4, maxLength: 40 });
    const from = name ? `from ${name}` : 'from someone';
    const banner = `${bannerText(senderName(item.sender), 50) || 'Someone'}: ${bannerText(subjectText, 90) || '(no subject)'}`;
    const base = {
      source: 'email',
      title: 'Email',
      message: banner,
      expiresAt: new Date(nowMs + HOUR_MS).toISOString(),
      metadata: { threadId, accountId: item.accountId || '' },
    };

    if (before?.waiting && !waitingNow) {
      alerts.push({
        ...base,
        kind: 'awaited_reply',
        dedupeKey: `email:awaited:${accountThread}:${receivedKey}`,
        title: 'The reply you were waiting for',
        spokenText: `Heads up: there's a reply ${from} on the email thread you were waiting on.`,
        priority: 'normal',
      });
      continue;
    }
    if (WIN_WORDS.test(subjectText) && !PROMO_WORDS.test(text)) {
      alerts.push({
        ...base,
        kind: 'win',
        dedupeKey: `email:win:${accountThread}:${receivedKey}`,
        title: 'Good news',
        spokenText: `Some good news: an email ${from} looks like a win. It's in your inbox.`,
        priority: 'normal',
      });
      continue;
    }
    if (SKIPPED_EMAIL_CATEGORIES.has(item.category) || waitingNow) continue;
    const priority = Number(item.priority || 0);
    if (priority < 4) continue;
    if (DEADLINE_WORDS.test(text)) {
      alerts.push({
        ...base,
        kind: 'deadline',
        dedupeKey: `email:deadline:${accountThread}:${receivedKey}`,
        title: 'Email with a deadline',
        spokenText: `Heads up: an email ${from} mentions a deadline. You can ask me to read it or draft a reply.`,
        priority: 'time_sensitive',
      });
    } else if (item.needsReply) {
      alerts.push({
        ...base,
        kind: 'needs_reply',
        dedupeKey: `email:reply:${accountThread}:${receivedKey}`,
        title: 'Email needs your reply',
        spokenText: `Heads up: an email ${from} looks like it needs your reply. You can ask me to draft one.`,
        priority: 'normal',
      });
    }
  }
  const trimmed = Object.entries(nextSeen).slice(-MAX_SEEN_THREADS);
  return { alerts, seen: Object.fromEntries(trimmed) };
}

// ---------------------------------------------------------------------------
// Text messages: every new text from a person. Codes, short-code senders,
// tapbacks and texts you already answered are skipped.

const TAPBACK = /^(liked|loved|disliked|laughed at|emphasized|questioned|reacted .{1,8} to|removed a .{1,20} from) [“"]/i;
const ONE_TIME_CODE = /\b(code|passcode|otp|verification|verify|one-time)\b[\s\S]{0,40}\b\d{4,8}\b|\b\d{4,8}\b[\s\S]{0,40}\b(code|passcode)\b/i;
const SHORT_CODE_SENDER = /^\+?\d{3,6}$/;
const TIME_PATTERNS = [
  /\b(today|tonight|tomorrow|this (morning|afternoon|evening|weekend)|next week)\b/i,
  /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i,
  /\b\d{1,2}(:\d{2})?\s?(am|pm)\b/i,
  /\b(deadline|due|asap|urgent)\b/i,
];

export function timeMention(text) {
  for (const pattern of TIME_PATTERNS) {
    const match = String(text || '').match(pattern);
    // Matches come from the fixed patterns above, so they are safe to speak.
    if (match) return match[0].toLowerCase().replace(/\s+/g, ' ');
  }
  return '';
}

export function messageAlerts(messages = [], { lastId = 0, nowMs = Date.now() } = {}) {
  const sorted = [...messages]
    .filter(message => Number.isFinite(Number(message.id)))
    .sort((a, b) => Number(a.id) - Number(b.id));
  const newestId = sorted.reduce((max, message) => Math.max(max, Number(message.id)), Number(lastId) || 0);
  const bySender = new Map();
  for (const message of sorted) {
    if (Number(message.id) <= Number(lastId)) continue;
    if (message.direction !== 'received') continue;
    const sender = String(message.from || '').trim();
    const text = String(message.text || '').trim();
    if (!sender || text.length < 2) continue;
    if (SHORT_CODE_SENDER.test(sender.replace(/[\s-]/g, ''))) continue;
    if (TAPBACK.test(text) || ONE_TIME_CODE.test(text)) continue;
    // Already answered: you sent a later message in the same conversation.
    const conversation = message.toOrChat || sender;
    const answered = sorted.some(other => (
      Number(other.id) > Number(message.id)
      && other.direction === 'sent'
      && (other.toOrChat === conversation || other.toOrChat === sender)
    ));
    if (answered) continue;
    const entry = bySender.get(sender) || { sender, chat: message.toOrChat || '', asks: false, when: '', count: 0, latest: message };
    entry.asks = entry.asks || /\?/.test(text);
    entry.when = entry.when || timeMention(text);
    entry.count += 1;
    entry.latest = message;
    bySender.set(sender, entry);
  }
  const entries = [...bySender.values()];
  if (!entries.length) return { alerts: [], lastId: newestId };
  // One alert per check, however many people wrote, so Jasper says it once.
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  const asks = entries.some(entry => entry.asks);
  const when = entries.find(entry => entry.when)?.when || '';
  const newest = entries.reduce((a, b) => (Number(b.latest.id) > Number(a.latest.id) ? b : a));
  const line = entry => {
    const who = entry.chat && entry.chat !== entry.sender
      ? `${bannerText(entry.sender, 40)} in ${bannerText(entry.chat, 40)}`
      : bannerText(entry.sender, 40);
    return `${who}: “${bannerText(entry.latest.text, entries.length > 1 ? 60 : 100)}”`;
  };
  // Only fixed words reach spokenText; who wrote and what they said stay on screen.
  const single = total === 1;
  const notes = single
    ? [asks && when ? `It asks you something and mentions ${when}.` : asks ? 'It asks you something.' : when ? `It mentions ${when}.` : '']
    : [asks ? 'One asks you something.' : '', when ? `One mentions ${when}.` : ''];
  const opener = single ? 'you have a new text'
    : entries.length === 1 ? `you have ${total} new texts from one person`
      : `you have new texts from ${entries.length} people`;
  const spokenText = [`Heads up: ${opener}.`, ...notes.filter(Boolean), single ? "It's on your screen." : "They're on your screen."].join(' ');
  const alert = {
    source: 'messages',
    kind: asks ? 'needs_reply' : when ? 'time_mention' : 'new_text',
    dedupeKey: `messages:${newest.latest.id}`,
    title: entries.length > 1 ? `New texts from ${entries.length} people` : (total > 1 ? `${total} new texts` : 'New text'),
    message: bannerText(entries.slice(-3).map(line).join('  ·  ') + (entries.length > 3 ? `  ·  and ${entries.length - 3} more` : ''), 300),
    spokenText,
    priority: when ? 'time_sensitive' : 'normal',
    expiresAt: new Date(Math.max(nowMs, parseMs(newest.latest.createdUtc) || 0) + HOUR_MS).toISOString(),
    metadata: { messageId: newest.latest.id, count: total, people: entries.length },
  };
  return { alerts: [alert], lastId: newestId };
}

// ---------------------------------------------------------------------------
// Microsoft Teams: only the unread number on its Dock icon. No message, name
// or chat is read, so this needs no macOS permission beyond seeing that Teams
// is open.

// lsappinfo's full listing of an app has one "key"=value line per item. The
// Dock badge is "StatusLabel"={ "label"="3" }, and there is no such line when
// the icon has no badge. Anything that is not a listing (Teams just quit, or a
// macOS that answers in another shape) is "unknown", never zero.
export function parseDockBadge(text) {
  const listing = String(text || '');
  if (!/^\s*"LSASN"\s*=/m.test(listing)) return { badge: '', unread: null };
  const match = listing.match(/^\s*"StatusLabel"\s*=\s*\{[^}]*"label"\s*=\s*"([^"]*)"/m);
  const label = match ? match[1].trim() : '';
  if (!label) return { badge: '', unread: 0 };
  const count = Number.parseInt(label.replace(/[^\d]/g, ''), 10);
  // A badge with no number (a dot) still means something new.
  return { badge: label.slice(0, 8), unread: Number.isFinite(count) && count > 0 ? Math.min(count, 9999) : 1 };
}

// The unread count as a number, or null when it could not be read. (Number(null)
// is 0, which would pass an unreadable badge off as "nothing unread".)
const unreadCount = value => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null);

export function teamsAlerts(status = {}, { lastUnread = null, nowMs = Date.now() } = {}) {
  const unread = unreadCount(status.unread);
  if (!status.appRunning || unread === null) return { alerts: [], unread: lastUnread };
  // First look, or a drop after you read things: just remember the number.
  if (lastUnread === null || unread <= lastUnread) return { alerts: [], unread };
  const numbered = /\d/.test(String(status.badge || unread));
  const alert = {
    source: 'teams',
    kind: 'new_activity',
    dedupeKey: `teams:${new Date(nowMs).toISOString()}:${unread}`,
    title: 'New in Teams',
    message: numbered ? `Microsoft Teams shows ${unread} unread.` : 'Microsoft Teams shows something new.',
    spokenText: numbered
      ? `Heads up: there's something new in Teams. It shows ${unread} unread.`
      : "Heads up: there's something new in Teams.",
    priority: 'normal',
    expiresAt: new Date(nowMs + HOUR_MS).toISOString(),
    metadata: { unread, before: lastUnread },
  };
  return { alerts: [alert], unread };
}

// ---------------------------------------------------------------------------
// Wave: action items from a newly finished meeting.

export function waveAlerts(sessions = [], { nowMs, timeZone } = {}) {
  const alerts = [];
  for (const session of sessions) {
    const items = Array.isArray(session.actionItems) ? session.actionItems : [];
    if (!session.id || !items.length) continue;
    const name = speakableLabel(session.title);
    const dueSoon = items.filter(item => {
      const dueMs = parseMs(item.dueDate);
      return Number.isFinite(dueMs) && dueMs - nowMs <= 2 * DAY_MS;
    });
    const dueNote = dueSoon.length ? ` ${dueSoon.length} ${dueSoon.length === 1 ? 'is' : 'are'} due within two days.` : '';
    const first = items[0];
    const firstDue = Number.isFinite(parseMs(first.dueDate)) ? ` (due ${timeLabel(parseMs(first.dueDate), nowMs, timeZone)})` : '';
    alerts.push({
      source: 'wave',
      kind: 'action_items',
      dedupeKey: `wave:action-items:${session.id}`,
      title: 'Action items from your meeting',
      message: `"${bannerText(session.title || 'Meeting', 60)}" left ${items.length} action item${items.length === 1 ? '' : 's'}. First: ${bannerText(first.title, 80)}${firstDue}.`,
      spokenText: `Your meeting${name ? ` ${name}` : ''} left ${items.length} action item${items.length === 1 ? '' : 's'}.${dueNote} Ask me to go through them when you're ready.`,
      priority: dueSoon.length ? 'time_sensitive' : 'normal',
      expiresAt: new Date(nowMs + 4 * HOUR_MS).toISOString(),
      metadata: { sessionId: session.id },
    });
  }
  return alerts;
}

// ---------------------------------------------------------------------------
// The watcher.

function defaultState(defaultEnabled = false) {
  return {
    version: 1,
    enabled: Boolean(defaultEnabled),
    sources: Object.fromEntries(PROACTIVE_SOURCES.map(source => [source, { enabled: true }])),
    calendar: { snapshot: null },
    email: { seen: null },
    messages: { lastId: null },
    wave: { seen: null },
    teams: { unread: null },
    alerted: {},
    lastRun: {},
  };
}

function normalizeState(raw, defaultEnabled = false) {
  const base = defaultState(defaultEnabled);
  if (!raw || typeof raw !== 'object') return base;
  const sources = { ...base.sources };
  for (const source of PROACTIVE_SOURCES) {
    if (raw.sources?.[source] && typeof raw.sources[source].enabled === 'boolean') sources[source] = { enabled: raw.sources[source].enabled };
  }
  return {
    ...base,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    sources,
    calendar: { snapshot: raw.calendar?.snapshot && typeof raw.calendar.snapshot === 'object' ? raw.calendar.snapshot : null },
    email: { seen: raw.email?.seen && typeof raw.email.seen === 'object' ? raw.email.seen : null },
    messages: { lastId: Number.isFinite(Number(raw.messages?.lastId)) && raw.messages?.lastId !== null ? Number(raw.messages.lastId) : null },
    wave: { seen: Array.isArray(raw.wave?.seen) ? raw.wave.seen.map(String) : null },
    teams: { unread: Number.isFinite(Number(raw.teams?.unread)) && raw.teams?.unread !== null ? Number(raw.teams.unread) : null },
    alerted: raw.alerted && typeof raw.alerted === 'object' ? raw.alerted : {},
    lastRun: raw.lastRun && typeof raw.lastRun === 'object' ? raw.lastRun : {},
  };
}

function everyText(minutes) {
  return minutes === 1 ? 'every minute' : `every ${minutes} minutes`;
}

// "texts every minute, calendar every 5 minutes, email and Wave every 10 minutes"
function cadenceText(minutes) {
  const names = { messages: 'texts', teams: 'Teams', calendar: 'calendar', email: 'email', wave: 'Wave' };
  const groups = new Map();
  for (const source of ['messages', 'teams', 'calendar', 'email', 'wave']) {
    const every = minutes * (SOURCE_EVERY_TICKS[source] || 1);
    groups.set(every, [...(groups.get(every) || []), names[source]]);
  }
  return [...groups.entries()]
    .map(([every, list]) => `${list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]} ${everyText(every)}`)
    .join(', ');
}

function shortReason(result) {
  return bannerText(result?.message || result?.status || 'no details', 200);
}

export function createProactiveWatch({
  statePath,
  atomicWriteFile,
  read,
  notify,
  now = () => Date.now(),
  onHabitTick,
  intervalMs = DEFAULT_INTERVAL_MS,
  timeZone = undefined,
  isPaused = () => false,
  available = true,
  // On until the user turns it off; the launcher opts in, so a test agent or
  // a plain npm run dev reads nothing in the background unless asked to.
  defaultEnabled = false,
  log = () => {},
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  const transactions = createTransactionQueue();
  const withState = operation => transactions.run(statePath, operation);
  let state = null;
  let timer = null;
  let running = null;
  let tick = 0;

  async function readSavedState() {
    const text = await fs.readFile(statePath, 'utf8').catch(() => '');
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return normalizeState(parsed, defaultEnabled);
  }

  async function load() {
    if (!state) state = await readSavedState();
    return state;
  }

  // The dashboard needs only the switch, even during a slow provider read.
  // A cold read here never replaces the watcher's transaction-owned state.
  async function noticesEnabled() {
    return available && (state ?? await readSavedState()).enabled;
  }

  async function save() {
    await atomicWriteFile(statePath, `${JSON.stringify(state, null, 2)}\n`);
  }

  function pruneAlerted(nowMs) {
    const entries = Object.entries(state.alerted)
      .filter(([, at]) => Number.isFinite(Number(at)) && nowMs - Number(at) < ALERTED_KEY_TTL_MS)
      .sort((a, b) => Number(a[1]) - Number(b[1]))
      .slice(-MAX_ALERTED_KEYS);
    state.alerted = Object.fromEntries(entries);
  }

  async function deliver(alerts, nowMs) {
    const sent = [];
    for (const alert of alerts) {
      if (state.alerted[alert.dedupeKey]) continue;
      try {
        await notify(alert);
        state.alerted[alert.dedupeKey] = nowMs;
        sent.push(alert);
      } catch (error) {
        log(`Proactive watch could not deliver a ${alert.source} alert: ${error?.message || error}`);
      }
    }
    return sent;
  }

  function recordRun(source, nowMs, ok, note, alertCount = 0) {
    const before = state.lastRun[source];
    state.lastRun[source] = {
      at: new Date(nowMs).toISOString(),
      ok,
      note: bannerText(note, 200),
      alerts: alertCount,
      lastOkAt: ok ? new Date(nowMs).toISOString() : (before?.lastOkAt || ''),
    };
    return before;
  }

  // One honest heads-up when a source that was working stops working, so the
  // user is not left thinking Jasper is watching when it cannot.
  function brokenSourceAlert(source, before, note, nowMs) {
    if (!before?.ok) return [];
    const day = new Date(nowMs).toISOString().slice(0, 10);
    return [{
      source,
      kind: 'source_unavailable',
      dedupeKey: `watch:unavailable:${source}:${day}`,
      title: 'Jasper stopped watching',
      message: `Jasper can no longer read ${SOURCE_LABELS[source]}: ${note}`,
      spokenText: `Heads up: I can't check ${SOURCE_LABELS[source]} right now, so I won't be able to warn you about it until that's fixed. The details are on your screen.`,
      priority: 'low',
      expiresAt: new Date(nowMs + 4 * HOUR_MS).toISOString(),
    }];
  }

  async function checkCalendar(nowMs) {
    const result = await read('read_macos_calendar_events', {
      timeMin: new Date(nowMs).toISOString(),
      timeMax: new Date(nowMs + CALENDAR_WINDOW_MS).toISOString(),
      limit: CALENDAR_READ_LIMIT,
    });
    if (!result?.ok) return { ok: false, note: shortReason(result) };
    const events = Array.isArray(result.events) ? result.events : [];
    // A partial or full-to-the-limit read could be missing events, so it is
    // never compared against: a missing event would look cancelled.
    const complete = !result.partial && !(result.failedCalendars?.length) && events.length < CALENDAR_READ_LIMIT;
    const alerts = calendarAlerts(events, complete ? state.calendar.snapshot : null, { nowMs, timeZone });
    // Only a complete read becomes the baseline for the next comparison.
    if (complete) state.calendar.snapshot = calendarSnapshot(events);
    return { ok: true, alerts, note: `${events.length} event${events.length === 1 ? '' : 's'} in the next 24 hours${complete ? '' : ' (some calendars could not be read)'}.` };
  }

  async function checkEmail(nowMs) {
    const result = await read('classify_emails', { query: 'in:inbox newer_than:1d', limit: 15, persist: false });
    if (!result?.ok) return { ok: false, note: shortReason(result) };
    const items = Array.isArray(result.items) ? result.items : [];
    if (state.email.seen === null) {
      // First look: remember what is already there; alert only on what is new.
      state.email.seen = emailAlerts(items, {}, { nowMs }).seen;
      return { ok: true, alerts: [], note: `Started watching (${items.length} recent thread${items.length === 1 ? '' : 's'} already there).` };
    }
    const { alerts, seen } = emailAlerts(items, state.email.seen, { nowMs });
    state.email.seen = seen;
    return { ok: true, alerts, note: `${items.length} recent thread${items.length === 1 ? '' : 's'} checked.` };
  }

  async function checkMessages(nowMs) {
    const result = await read('read_messages', { limit: 25, includeSent: true });
    if (!result?.ok) return { ok: false, note: shortReason(result) };
    const messages = Array.isArray(result.messages) ? result.messages : [];
    if (state.messages.lastId === null) {
      // First look: texts already there are not new.
      state.messages.lastId = messages.reduce((max, message) => Math.max(max, Number(message.id) || 0), 0);
      return { ok: true, alerts: [], note: 'Started watching new texts.' };
    }
    const { alerts, lastId } = messageAlerts(messages, { lastId: state.messages.lastId, nowMs });
    state.messages.lastId = lastId;
    return { ok: true, alerts, note: 'Checked recent texts.' };
  }

  async function checkWave(nowMs) {
    const result = await read('wave_api_list_sessions', { limit: 10 });
    if (!result?.ok) return { ok: false, note: shortReason(result) };
    const sessions = (Array.isArray(result.sessions) ? result.sessions : [])
      .map(session => ({ id: String(session.id || session.sessionId || ''), title: String(session.title || session.name || '') }))
      .filter(session => session.id);
    if (state.wave.seen === null) {
      state.wave.seen = sessions.map(session => session.id).slice(-MAX_SEEN_SESSIONS);
      return { ok: true, alerts: [], note: `Started watching (${sessions.length} meeting${sessions.length === 1 ? '' : 's'} already there).` };
    }
    const seen = new Set(state.wave.seen);
    const fresh = sessions.filter(session => !seen.has(session.id));
    const withItems = [];
    for (const session of fresh) {
      const items = await read('wave_api_get_action_items', { sessionId: session.id });
      if (!items?.ok) continue;
      seen.add(session.id);
      withItems.push({ ...session, actionItems: Array.isArray(items.actionItems) ? items.actionItems : [] });
    }
    state.wave.seen = [...seen].slice(-MAX_SEEN_SESSIONS);
    return { ok: true, alerts: waveAlerts(withItems, { nowMs, timeZone }), note: `${fresh.length} new meeting${fresh.length === 1 ? '' : 's'}.` };
  }

  async function checkTeams(nowMs) {
    const result = await read('teams_status', {});
    if (!result?.ok) return { ok: false, note: shortReason(result) };
    if (!result.appRunning) return { ok: true, alerts: [], note: "Teams isn't open, so there's nothing to see." };
    if (unreadCount(result.unread) === null) return { ok: false, note: 'Teams is open, but its unread number could not be read.' };
    const first = state.teams.unread === null;
    const { alerts, unread } = teamsAlerts(result, { lastUnread: state.teams.unread, nowMs });
    state.teams.unread = unread;
    return { ok: true, alerts, note: first ? `Started watching Teams (${unread} unread).` : `Teams shows ${unread} unread.` };
  }

  const CHECKS = { calendar: checkCalendar, email: checkEmail, messages: checkMessages, wave: checkWave, teams: checkTeams };

  async function runChecks({ sources = null, force = false } = {}) {
    await load();
    const nowMs = now();
    const ran = [];
    const sent = [];
    if (!state.enabled && !force) return { ran, sent };
    if (isPaused()) return { ran, sent, paused: true };
    // Manual or source-specific checks never generate habit notices.
    if (onHabitTick && !force && !sources) {
      try { await onHabitTick(state.enabled && available); }
      catch { log('Habit Coach could not finish its check.'); }
    }
    // A forced check runs every source and leaves the schedule where it was.
    if (!force) tick += 1;
    for (const source of PROACTIVE_SOURCES) {
      if (sources && !sources.includes(source)) continue;
      if (!state.sources[source]?.enabled) continue;
      if (!force && (tick - 1) % (SOURCE_EVERY_TICKS[source] || 1) !== 0) continue;
      let outcome;
      try {
        outcome = await CHECKS[source](nowMs);
      } catch (error) {
        outcome = { ok: false, note: bannerText(error?.message || String(error), 200) };
      }
      const before = recordRun(source, nowMs, outcome.ok, outcome.note, outcome.alerts?.length || 0);
      const alerts = outcome.ok ? outcome.alerts || [] : brokenSourceAlert(source, before, outcome.note, nowMs);
      sent.push(...await deliver(alerts, nowMs));
      ran.push(source);
    }
    pruneAlerted(nowMs);
    await save();
    return { ran, sent };
  }

  function checkNow(options = {}) {
    if (running) return running;
    running = withState(() => runChecks(options)).finally(() => { running = null; });
    return running;
  }

  function start() {
    if (timer || !available) return false;
    timer = setIntervalFn(() => {
      checkNow().catch(error => log(`Proactive watch check failed: ${error?.message || error}`));
    }, intervalMs);
    timer?.unref?.();
    return true;
  }

  function stop() {
    if (timer) clearIntervalFn(timer);
    timer = null;
  }

  function describeStatus() {
    const minutes = Math.round(intervalMs / MINUTE_MS);
    const sources = PROACTIVE_SOURCES.map(source => ({
      source,
      label: SOURCE_LABELS[source],
      enabled: Boolean(state.sources[source]?.enabled),
      everyMinutes: minutes * (SOURCE_EVERY_TICKS[source] || 1),
      lastCheck: state.lastRun[source] || null,
    }));
    const watching = sources.filter(item => item.enabled).map(item => item.label);
    const working = state.enabled && available && Boolean(timer);
    return {
      ok: true,
      enabled: state.enabled,
      running: working,
      available,
      intervalMinutes: minutes,
      sources,
      message: !available
        ? 'Proactive watch only runs on a Mac.'
        : !state.enabled
          ? 'Proactive watch is off. Nothing is being checked in the background.'
          : `Jasper checks ${watching.join(', ') || 'nothing'} in the background (${cadenceText(minutes)}). It gives you a heads-up in the ten minutes before a timed calendar event, alerts on conflicts and last-minute changes, and checks for new texts and more unread in Teams. Checks pause while the Mac sleeps, while the kill switch is on, or once Jasper is quit.`,
      notJudged: 'Whether a meeting is prepared for, and whether a Wave action item is assigned to you rather than someone else, cannot be judged by rules, so Jasper does not alert on those yet.',
    };
  }

  function status() {
    return withState(async () => {
      await load();
      return describeStatus();
    });
  }

  function setEnabled(options = {}) {
    return withState(() => updateEnabled(options));
  }

  async function updateEnabled({ enabled, source }) {
    await load();
    const value = Boolean(enabled);
    if (source) {
      if (!PROACTIVE_SOURCES.includes(source)) return { ok: false, message: `Unknown source "${bannerText(source, 40)}". Use one of: ${PROACTIVE_SOURCES.join(', ')}.` };
      state.sources[source] = { enabled: value };
    } else {
      state.enabled = value;
    }
    await save();
    return { ...describeStatus(), changed: source ? `${source} ${value ? 'on' : 'off'}` : `watch ${value ? 'on' : 'off'}` };
  }

  // The tool action: status, on, off or check_now, with an optional source.
  async function handleAction(args = {}) {
    const command = String(args.command || args.mode || 'status').trim().toLowerCase();
    const source = args.source ? String(args.source).trim().toLowerCase() : '';
    if (command === 'status') return status();
    if (command === 'on' || command === 'start' || command === 'enable') return setEnabled({ enabled: true, source });
    if (command === 'off' || command === 'stop' || command === 'disable') return setEnabled({ enabled: false, source });
    if (command === 'check_now' || command === 'check') {
      if (!available) return { ok: false, message: 'Proactive watch only runs on a Mac.' };
      const { ran, sent, paused } = await checkNow({ sources: source ? [source] : null, force: true });
      if (paused) return { ok: false, message: 'Jasper actions are paused, so nothing was checked.' };
      return {
        ...describeStatus(),
        checked: ran,
        alerts: sent.map(alert => ({ source: alert.source, kind: alert.kind, title: alert.title })),
        message: sent.length
          ? `Checked ${ran.join(', ')}; ${sent.length} new thing${sent.length === 1 ? '' : 's'} worth knowing (shown on screen).`
          : `Checked ${ran.join(', ') || 'nothing'}; nothing new needs you right now.`,
      };
    }
    return { ok: false, message: 'proactive_watch takes command: status, on, off or check_now (optionally with source: calendar, email, messages or wave).' };
  }

  // Archive only after pending writes finish. Later reads start with fresh state.
  function archiveForReset(archive) {
    return withState(async () => {
      const receipt = await archive(statePath);
      state = null;
      tick = 0;
      return receipt;
    });
  }

  return { start, stop, checkNow, status, noticesEnabled, setEnabled, handleAction, archiveForReset };
}
