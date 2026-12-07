import fs from 'node:fs/promises';

const DEFAULT_MAX_RECORDS = 200;
const DEFAULT_CLAIM_STALE_MS = 2 * 60 * 1000;

const TERMINAL_STATUSES = new Set(['announced', 'dismissed', 'failed']);
const NON_TERMINAL_COMPLETION_STATUSES = new Set(['pending']);
const VALID_PRIORITIES = new Set(['low', 'normal', 'time_sensitive', 'critical']);
const PRIORITY_RANK = {
  critical: 0,
  time_sensitive: 1,
  normal: 2,
  low: 3,
};

function nowIso() {
  return new Date().toISOString();
}

function validDateIso(value, fallback = '') {
  const text = String(value || '').trim();
  if (!text) return fallback;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function cleanObject(value) {
  if (!value || typeof value !== 'object') return {};
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return {};
  }
}

function publicNotification(record) {
  return {
    ok: true,
    id: record.id,
    type: record.type,
    source: record.source,
    title: record.title,
    message: record.message,
    spokenText: record.spokenText,
    priority: record.priority,
    status: record.status,
    channel: record.channel,
    announceAt: record.announceAt,
    expiresAt: record.expiresAt || '',
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    claimedAt: record.claimedAt || '',
    completedAt: record.completedAt || '',
    error: record.error || '',
    dedupeKey: record.dedupeKey || '',
    metadata: record.metadata || {},
  };
}

function notificationReady(record, nowMs) {
  if (record.status !== 'pending') return false;
  const announceAt = new Date(record.announceAt || record.createdAt || 0).getTime();
  if (Number.isFinite(announceAt) && announceAt > nowMs) return false;

  if (record.expiresAt) {
    const expiresAt = new Date(record.expiresAt).getTime();
    if (Number.isFinite(expiresAt) && expiresAt <= nowMs) return false;
  }

  return true;
}

function compareNotifications(a, b) {
  return (PRIORITY_RANK[a.priority] ?? PRIORITY_RANK.normal) - (PRIORITY_RANK[b.priority] ?? PRIORITY_RANK.normal)
    || String(a.announceAt || a.createdAt || '').localeCompare(String(b.announceAt || b.createdAt || ''))
    || String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
}

export function createNotificationCenter({
  indexPath,
  createId,
  atomicWriteFile,
  maxRecords = DEFAULT_MAX_RECORDS,
  claimStaleMs = DEFAULT_CLAIM_STALE_MS,
}) {
  const notifications = new Map();

  async function persistNotifications() {
    const records = [...notifications.values()]
      .map(publicNotification)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, maxRecords);
    await atomicWriteFile(indexPath, `${JSON.stringify(records, null, 2)}\n`);
  }

  function releaseStaleClaims() {
    const nowMs = Date.now();
    let changed = false;
    for (const record of notifications.values()) {
      if (record.status !== 'announcing' || !record.claimedAt) continue;
      const claimedAt = new Date(record.claimedAt).getTime();
      if (!Number.isFinite(claimedAt) || nowMs - claimedAt <= claimStaleMs) continue;
      record.status = 'pending';
      record.claimedAt = '';
      record.updatedAt = nowIso();
      record.error = '';
      changed = true;
    }
    return changed;
  }

  async function restoreNotifications() {
    const text = await fs.readFile(indexPath, 'utf8').catch(() => '[]');
    let records = [];
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) records = parsed;
    } catch {
      records = [];
    }

    notifications.clear();
    for (const record of records) {
      if (!record?.id) continue;
      const restored = {
        ...record,
        status: record.status === 'announcing' ? 'pending' : (record.status || 'pending'),
        claimedAt: record.status === 'announcing' ? '' : (record.claimedAt || ''),
        metadata: cleanObject(record.metadata),
      };
      notifications.set(restored.id, restored);
    }
    if (records.some(record => record?.status === 'announcing')) {
      await persistNotifications().catch(() => {});
    }
  }

  async function queueNotification(args = {}) {
    const spokenText = String(args.spokenText || args.message || args.title || '').trim();
    const message = String(args.message || spokenText).trim();
    if (!spokenText) {
      return { ok: false, message: 'Notification requires spokenText, message, or title.' };
    }

    const dedupeKey = String(args.dedupeKey || '').trim();
    if (dedupeKey) {
      // Only dedupe against notifications that are still in flight. A record
      // that was already announced (or failed) must not block a re-alert with
      // the same key — monitors like Code Sentinel re-queue on purpose.
      const existing = [...notifications.values()].find(record => (
        record.dedupeKey === dedupeKey && !TERMINAL_STATUSES.has(record.status)
      ));
      if (existing) {
        return {
          ok: true,
          message: `Notification already exists for ${dedupeKey}.`,
          notification: publicNotification(existing),
          deduped: true,
        };
      }
    }

    const createdAt = nowIso();
    const priority = VALID_PRIORITIES.has(args.priority) ? args.priority : 'normal';
    const record = {
      id: createId('notification'),
      type: String(args.type || 'general').trim() || 'general',
      source: String(args.source || 'system').trim() || 'system',
      title: String(args.title || 'JASPER Notification').trim() || 'JASPER Notification',
      message,
      spokenText,
      priority,
      status: 'pending',
      channel: String(args.channel || 'voice').trim() || 'voice',
      announceAt: validDateIso(args.announceAt, createdAt),
      expiresAt: validDateIso(args.expiresAt, ''),
      createdAt,
      updatedAt: createdAt,
      claimedAt: '',
      completedAt: '',
      error: '',
      dedupeKey,
      metadata: cleanObject(args.metadata),
    };

    notifications.set(record.id, record);
    await persistNotifications();
    return {
      ok: true,
      message: `Queued ${record.source} notification.`,
      notification: publicNotification(record),
      deduped: false,
    };
  }

  async function claimNotifications(args = {}) {
    const changed = releaseStaleClaims();
    const limit = Math.max(1, Math.min(5, Number(args.limit || 1)));
    // 'all' claims across channels; otherwise notifications queued with a
    // non-default channel would be unreachable (the default is 'voice').
    const requestedChannel = String(args.channel ?? 'voice').trim() || 'voice';
    const channel = requestedChannel === 'all' ? '' : requestedChannel;
    const now = nowIso();
    const nowMs = Date.now();
    const claimed = [...notifications.values()]
      .filter(record => !channel || record.channel === channel)
      .filter(record => notificationReady(record, nowMs))
      .sort(compareNotifications)
      .slice(0, limit);

    for (const record of claimed) {
      record.status = 'announcing';
      record.claimedAt = now;
      record.updatedAt = now;
      record.error = '';
    }

    if (changed || claimed.length) await persistNotifications().catch(() => {});
    return {
      ok: true,
      message: claimed.length ? `Claimed ${claimed.length} notification${claimed.length === 1 ? '' : 's'}.` : 'No pending notifications.',
      notifications: claimed.map(publicNotification),
    };
  }

  async function completeNotification(args = {}) {
    const id = String(args.notificationId || args.id || '').trim();
    if (!id) return { ok: false, message: 'complete_notification requires notificationId.' };
    const record = notifications.get(id);
    if (!record) return { ok: false, message: `Notification "${id}" was not found.` };

    const requestedStatus = String(args.status || 'announced').trim();
    const requestedError = String(args.error || '').trim();
    const requestedMetadata = cleanObject(args.metadata);
    const retryableVoiceFailure = requestedStatus === 'failed'
      && /voice session|not ready|session was not ready|could not open/i.test(requestedError);
    if (retryableVoiceFailure) {
      // Count retries from the stored record only: callers echo back the
      // metadata they received, and honoring an echoed retryCount would pin
      // the counter below the cap forever.
      const retryCount = Number(record.metadata?.retryCount || 0) + 1;
      if (retryCount <= 3) {
        const retryDelayMs = Math.min(60000, 10000 * retryCount);
        const retryAt = new Date(Date.now() + retryDelayMs).toISOString();
        record.status = 'pending';
        record.completedAt = '';
        record.updatedAt = nowIso();
        record.error = requestedError;
        record.claimedAt = '';
        record.announceAt = validDateIso(args.announceAt, retryAt);
        record.metadata = {
          ...cleanObject(record.metadata),
          ...requestedMetadata,
          retryCount,
          lastVoiceError: requestedError,
        };
        await persistNotifications();
        return {
          ok: true,
          message: `Notification returned to pending after voice failure retry ${retryCount}/3.`,
          notification: publicNotification(record),
        };
      }
    }

    if (NON_TERMINAL_COMPLETION_STATUSES.has(requestedStatus)) {
      record.status = requestedStatus;
      record.completedAt = '';
      record.updatedAt = nowIso();
      record.error = requestedError;
      record.claimedAt = '';
      record.announceAt = validDateIso(args.announceAt, record.announceAt || record.updatedAt);
      record.metadata = {
        ...cleanObject(record.metadata),
        ...requestedMetadata,
      };
      await persistNotifications();
      return {
        ok: true,
        message: `Notification returned to ${requestedStatus}.`,
        notification: publicNotification(record),
      };
    }

    const status = TERMINAL_STATUSES.has(requestedStatus) ? requestedStatus : 'announced';
    record.status = status;
    record.completedAt = nowIso();
    record.updatedAt = record.completedAt;
    record.error = requestedError;
    record.claimedAt = '';
    record.metadata = {
      ...cleanObject(record.metadata),
      ...requestedMetadata,
    };
    await persistNotifications();
    return {
      ok: true,
      message: `Notification ${status}.`,
      notification: publicNotification(record),
    };
  }

  function listNotifications(args = {}) {
    releaseStaleClaims();
    const status = String(args.status || 'pending').trim();
    const limit = Math.max(1, Math.min(50, Number(args.limit || 20)));
    const records = [...notifications.values()]
      .filter(record => status === 'all' || record.status === status)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
      .slice(0, limit)
      .map(publicNotification);
    return {
      ok: true,
      message: `Found ${records.length} notification${records.length === 1 ? '' : 's'}.`,
      notifications: records,
    };
  }

  function stats() {
    const counts = {};
    for (const record of notifications.values()) {
      counts[record.status] = (counts[record.status] || 0) + 1;
    }
    return {
      total: notifications.size,
      pending: counts.pending || 0,
      announcing: counts.announcing || 0,
      announced: counts.announced || 0,
      failed: counts.failed || 0,
      dismissed: counts.dismissed || 0,
    };
  }

  return {
    queueNotification,
    claimNotifications,
    completeNotification,
    listNotifications,
    restoreNotifications,
    persistNotifications,
    stats,
  };
}
