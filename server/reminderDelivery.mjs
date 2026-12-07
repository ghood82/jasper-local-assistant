const OUTCOME_FIELDS = ['firedAt', 'status', 'notifyAttempts', 'notificationError', 'voiceNotificationError'];
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;
const LOG_THROTTLE_MS = 30 * 60_000;
const MAX_NOTIFY_ATTEMPTS = 3;

const statusOf = record => String(record.status || '').toLowerCase();
const keyOf = record => `${record.id}\u0000${record.dueDate || ''}`;
const errorCode = error => String(error?.code || 'unknown');
const outcomeOf = record => Object.fromEntries(OUTCOME_FIELDS.filter(field => record[field] !== undefined).map(field => [field, record[field]]));

export function createReminderDelivery({
  readReminders,
  writeReminders,
  writeReminderFile,
  queueVoice,
  notifyDesktop,
  dueAt,
  now = Date.now,
  log = message => console.error(message),
}) {
  let running = false;
  const unsaved = new Map();
  const retry = { failures: 0, nextAttemptAt: 0 };
  const lastLogAt = new Map();

  function throttledLog(kind, error, message) {
    const key = `${kind}:${errorCode(error)}`;
    const last = lastLogAt.get(key);
    if (last !== undefined && now() - last < LOG_THROTTLE_MS) return;
    lastLogAt.set(key, now());
    log(message);
  }

  function selectDeliveries(records, current) {
    const changed = [];
    const firing = [];
    const live = new Set();
    for (const record of records) {
      const key = keyOf(record);
      const outcome = unsaved.get(key);
      if (outcome) {
        live.add(key);
        if (['open', 'notifying'].includes(statusOf(record))) {
          Object.assign(record, outcome);
          changed.push(record);
        } else {
          unsaved.delete(key);
        }
        continue;
      }
      const status = statusOf(record);
      if (status === 'notifying') {
        if ((Number(record.notifyAttempts) || 0) >= MAX_NOTIFY_ATTEMPTS) {
          record.status = 'notification_failed';
          record.notificationError = `Jasper stopped retrying this reminder notification after ${MAX_NOTIFY_ATTEMPTS} attempts.`;
          unsaved.set(key, outcomeOf(record));
          live.add(key);
          changed.push(record);
        } else {
          firing.push(record);
        }
        continue;
      }
      if (status !== 'open' || record.firedAt) continue;
      const due = dueAt(record);
      if (!due || due.getTime() > current) continue;
      firing.push(record);
    }
    for (const key of [...unsaved.keys()]) if (!live.has(key)) unsaved.delete(key);
    return { changed, firing };
  }

  async function deliver(record) {
    await queueVoice(record).catch(error => {
      record.voiceNotificationError = error instanceof Error ? error.message : 'Unknown voice notification error.';
    });
    try {
      await notifyDesktop(record);
      record.status = 'notified';
      record.notificationError = '';
    } catch (error) {
      record.status = 'notification_failed';
      record.notificationError = error instanceof Error ? error.message : 'Unknown notification error.';
    }
    unsaved.set(keyOf(record), outcomeOf(record));
  }

  async function save(records, changed, current) {
    try {
      await writeReminders(records);
      for (const record of changed) await writeReminderFile(record);
      if (retry.failures) log(`Reminder state saved after ${retry.failures} failed attempt${retry.failures === 1 ? '' : 's'}.`);
      unsaved.clear();
      retry.failures = 0;
      retry.nextAttemptAt = 0;
    } catch (error) {
      retry.failures += 1;
      const delayMs = Math.min(RETRY_BASE_MS * 2 ** (retry.failures - 1), RETRY_MAX_MS);
      retry.nextAttemptAt = current + delayMs;
      throttledLog('save', error, `Reminder state could not be saved (${errorCode(error)}); due reminders were shown once and will not repeat. Retrying the save with backoff.`);
    }
  }

  async function checkDue() {
    if (running) return;
    running = true;
    try {
      const records = await readReminders();
      const current = now();
      const { changed, firing } = selectDeliveries(records, current);
      for (const record of firing) {
        record.firedAt ||= new Date(current).toISOString();
        record.status = 'notifying';
        record.notifyAttempts = (Number(record.notifyAttempts) || 0) + 1;
        unsaved.set(keyOf(record), outcomeOf(record));
      }
      // Save "notifying" before any side effect. If that fails the in-process
      // record above still prevents a repeat, and the outcome save below retries.
      if (firing.length) await writeReminders(records).catch(() => undefined);
      for (const record of firing) {
        await deliver(record);
        changed.push(record);
      }
      if (!unsaved.size) return;
      if (!firing.length && current < retry.nextAttemptAt) return;
      await save(records, changed, current);
    } finally {
      running = false;
    }
  }

  function reportCheckFailure(error) {
    throttledLog('check', error, `Reminder check failed (${errorCode(error)}). Check the reminders view for index repair guidance; other agent actions remain available.`);
  }

  return { checkDue, reportCheckFailure };
}
