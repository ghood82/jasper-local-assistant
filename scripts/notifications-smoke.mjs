import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createNotificationCenter } from '../server/notifications/notificationCenter.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-notifications-'));
const indexPath = path.join(root, 'notifications.json');
let seq = 0;

const atomicWriteFile = async (filePath, content) => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content);
};

const center = createNotificationCenter({
  indexPath,
  createId: prefix => `${prefix}_${++seq}`,
  atomicWriteFile,
});

const queued = await center.queueNotification({
  type: 'workflow.completed',
  source: 'workflow',
  title: 'Workflow Completed',
  message: 'Workflow done.',
  spokenText: 'Done. The app is ready.',
  priority: 'normal',
  dedupeKey: 'workflow:test:finished',
  metadata: { jobId: 'workflow_test' },
});

assert.equal(queued.ok, true);
assert.equal(queued.notification.status, 'pending');

const duplicate = await center.queueNotification({
  type: 'workflow.completed',
  source: 'workflow',
  spokenText: 'Duplicate should not create a new record.',
  dedupeKey: 'workflow:test:finished',
});

assert.equal(duplicate.ok, true);
assert.equal(duplicate.deduped, true);

const claimed = await center.claimNotifications({ channel: 'voice', limit: 1 });
assert.equal(claimed.ok, true);
assert.equal(claimed.notifications.length, 1);
assert.equal(claimed.notifications[0].status, 'announcing');
assert.equal(claimed.notifications[0].spokenText, 'Done. The app is ready.');

const completed = await center.completeNotification({
  notificationId: claimed.notifications[0].id,
  status: 'announced',
});

assert.equal(completed.ok, true);
assert.equal(completed.notification.status, 'announced');

await center.queueNotification({
  type: 'reminder.due',
  source: 'reminder',
  title: 'Meeting',
  spokenText: 'Reminder: meeting in five minutes.',
  priority: 'time_sensitive',
});
const reminderClaim = await center.claimNotifications({ channel: 'voice', limit: 1 });
assert.equal(reminderClaim.notifications[0].source, 'reminder');

const restored = createNotificationCenter({
  indexPath,
  createId: prefix => `${prefix}_${++seq}`,
  atomicWriteFile,
});
await restored.restoreNotifications();
const pendingAfterRestore = restored.listNotifications({ status: 'pending' });
assert.equal(pendingAfterRestore.notifications.length, 1);
assert.equal(pendingAfterRestore.notifications[0].status, 'pending');

console.log('Notification smoke checks passed.');
