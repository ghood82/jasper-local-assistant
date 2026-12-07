import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createReminderDelivery } from '../server/reminderDelivery.mjs';

const MINUTE = 60_000;
const clone = value => JSON.parse(JSON.stringify(value));
const enospc = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });

function dueReminder(overrides = {}) {
  return { id: 'rem_due', type: 'reminder', title: 'Call the bank', dueDate: '2026-10-09T09:00:00.000Z', source: 'fixture', notes: '', status: 'open', createdAt: '2026-10-09T08:00:00.000Z', ...overrides };
}

function createHarness(initialRecords) {
  const harness = {
    clock: Date.parse('2026-10-09T10:00:00.000Z'),
    diskFull: false,
    failedIndexWrites: 0,
    persisted: clone(initialRecords),
    files: new Map(),
    desktop: [],
    voice: [],
    logs: [],
  };
  harness.delivery = () => {
    const delivery = createReminderDelivery({
      readReminders: async () => clone(harness.persisted),
      writeReminders: async records => {
        if (harness.diskFull) { harness.failedIndexWrites += 1; throw enospc(); }
        harness.persisted = clone(records);
      },
      writeReminderFile: async record => { if (harness.diskFull) throw enospc(); harness.files.set(record.id, clone(record)); },
      queueVoice: async record => { harness.voice.push(`reminder:${record.id}:${record.dueDate}:due`); },
      notifyDesktop: async record => { harness.desktop.push({ id: record.id, persistedAtNotify: clone(harness.persisted.find(item => item.id === record.id)) }); },
      dueAt: record => (record.dueDate ? new Date(record.dueDate) : null),
      now: () => harness.clock,
      log: message => harness.logs.push(message),
    });
    // The agent's timer runs exactly this: check, and report a thrown failure.
    return { ...delivery, tick: () => delivery.checkDue().catch(delivery.reportCheckFailure) };
  };
  return harness;
}

{
  // Writes fail (disk full) for five one-minute ticks, then the disk recovers.
  const harness = createHarness([dueReminder()]);
  const delivery = harness.delivery();
  harness.diskFull = true;
  for (let tick = 0; tick < 5; tick += 1) {
    await delivery.tick();
    harness.clock += MINUTE;
  }
  assert.equal(harness.desktop.length, 1, `exactly one desktop notification while writes fail (saw ${harness.desktop.length})`);
  assert.equal(harness.voice.length, 1, 'the voice announcement is queued once');
  assert.equal(harness.logs.length, 1, `one throttled failure line for five failing ticks (saw ${harness.logs.length}):\n${harness.logs.join('\n')}`);
  assert.match(harness.logs[0], /ENOSPC/);
  assert.equal(harness.persisted[0].status, 'open', 'nothing could be written yet');
  assert.ok(harness.failedIndexWrites <= 4, `saves back off instead of retrying every tick (${harness.failedIndexWrites} attempts)`);

  harness.diskFull = false;
  harness.clock += 30 * MINUTE;
  await delivery.tick();
  assert.equal(harness.desktop.length, 1, 'recovery persists without notifying again');
  assert.equal(harness.persisted[0].status, 'notified', 'the reminder is saved as notified once the disk recovers');
  assert.ok(harness.persisted[0].firedAt, 'the fired time is saved');
  assert.equal(harness.files.get('rem_due')?.status, 'notified', 'the reminder note is rewritten too');
  for (let tick = 0; tick < 5; tick += 1) {
    harness.clock += MINUTE;
    await delivery.tick();
  }
  assert.equal(harness.desktop.length, 1, 'no repeat after recovery');
  assert.ok(harness.logs.length <= 2, `at most one recovery line is added (saw ${harness.logs.length})`);
}

{
  // With a healthy disk the fired state is saved before any notification.
  const harness = createHarness([dueReminder()]);
  await harness.delivery().tick();
  assert.equal(harness.desktop.length, 1);
  assert.equal(harness.desktop[0].persistedAtNotify.status, 'notifying', 'the notifying state is persisted before the notification is sent');
  assert.ok(harness.desktop[0].persistedAtNotify.firedAt, 'firedAt is persisted before the notification is sent');
  assert.equal(harness.persisted[0].status, 'notified');
  assert.equal(harness.logs.length, 0);
}

{
  // A crash after "notifying" was saved retries once on restart, never zero and never unbounded.
  const harness = createHarness([dueReminder({ status: 'notifying', firedAt: '2026-10-09T09:00:05.000Z', notifyAttempts: 1 })]);
  const restarted = harness.delivery();
  await restarted.tick();
  harness.clock += MINUTE;
  await restarted.tick();
  assert.equal(harness.desktop.length, 1, 'the interrupted notification is retried once after restart');
  assert.equal(harness.persisted[0].status, 'notified');
  assert.equal(harness.persisted[0].notifyAttempts, 2);

  const exhausted = createHarness([dueReminder({ status: 'notifying', firedAt: '2026-10-09T09:00:05.000Z', notifyAttempts: 3 })]);
  await exhausted.delivery().tick();
  assert.equal(exhausted.desktop.length, 0, 'a reminder that already used every attempt is not notified again');
  assert.equal(exhausted.persisted[0].status, 'notification_failed');
  assert.match(exhausted.persisted[0].notificationError, /3 attempts/);
}

{
  // A reminder completed while its notified state was waiting to be saved stays complete.
  const harness = createHarness([dueReminder()]);
  const delivery = harness.delivery();
  harness.diskFull = true;
  await delivery.tick();
  harness.diskFull = false;
  harness.persisted[0].status = 'complete';
  harness.clock += 30 * MINUTE;
  await delivery.tick();
  assert.equal(harness.persisted[0].status, 'complete');
  assert.equal(harness.desktop.length, 1);
}

{
  // Index read failures are throttled per error code and name the code.
  const harness = createHarness([]);
  const delivery = harness.delivery();
  for (let tick = 0; tick < 10; tick += 1) {
    delivery.reportCheckFailure(Object.assign(new Error('read failed'), { code: 'EACCES' }));
    harness.clock += MINUTE;
  }
  delivery.reportCheckFailure(Object.assign(new Error('read failed'), { code: 'EIO' }));
  assert.equal(harness.logs.length, 2, `one line per error code per window (saw ${harness.logs.length})`);
  assert.match(harness.logs[0], /EACCES/);
  assert.match(harness.logs[1], /EIO/);
}
console.log('Reminder delivery: one notification while writes fail, bounded logs, saved after recovery, bounded restart retry.');

const repoRoot = process.cwd();
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-reminder-retry-')));

async function waitUntil(condition, describe, timeoutMs = 20000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(describe());
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

// Test-only preload: every osascript call is answered locally (no real
// notification is shown), reminder writes fail with ENOSPC while the sentinel
// file exists, and the 60 s reminder timer ticks every 25 ms.
const preloadSource = `
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
const diskFull = process.env.JASPER_REMINDER_FIXTURE_DISK_FULL;
const isReminderWrite = file => /[\\\\/]Reminders[\\\\/]/.test(String(file)) || /reminders\\.json\\./.test(String(file));
const originalWriteFile = fs.writeFile;
fs.writeFile = async function (file, ...args) {
  if (isReminderWrite(file) && existsSync(diskFull)) {
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write' });
  }
  return originalWriteFile.call(this, file, ...args);
};
const originalExecFile = childProcess.execFile;
const originalCustom = originalExecFile[promisify.custom];
const record = args => process.send?.({ event: 'osascript', reminder: String(args?.join(' ') || '').includes('JASPER Reminder') });
function fakeExecFile(file, args, ...rest) {
  if (file !== 'osascript') return originalExecFile.call(this, file, args, ...rest);
  record(args);
  const callback = rest.find(value => typeof value === 'function');
  if (callback) process.nextTick(callback, null, '', '');
  return { pid: 0, kill() {}, on() {}, once() {} };
}
fakeExecFile[promisify.custom] = (file, args, options) => {
  if (file !== 'osascript') return originalCustom(file, args, options);
  record(args);
  return Promise.resolve({ stdout: '', stderr: '' });
};
childProcess.execFile = fakeExecFile;
syncBuiltinESMExports();
const originalSetInterval = globalThis.setInterval;
globalThis.setInterval = (callback, ms, ...args) => ms === 60000
  ? originalSetInterval(() => { process.send?.({ event: 'tick' }); callback(); }, 25, ...args)
  : originalSetInterval(callback, ms, ...args);
`;

async function runAgentWithFailingDisk() {
  const memoryRoot = path.join(root, 'agent-vault');
  const preloadPath = path.join(root, 'reminder-preload.mjs');
  const diskFull = path.join(root, 'disk-full');
  await fs.writeFile(preloadPath, preloadSource);
  await fs.writeFile(diskFull, '1');
  await fs.mkdir(path.join(memoryRoot, '.jasper'), { recursive: true });
  await fs.writeFile(path.join(memoryRoot, '.jasper', 'reminders.json'), JSON.stringify([{
    id: 'rem_fixture', type: 'reminder', title: 'Fixture reminder', dueDate: '2020-01-01T09:00:00.000Z',
    source: 'fixture', notes: '', status: 'open', createdAt: '2020-01-01T08:00:00.000Z',
  }]));
  const child = spawn(process.execPath, ['--import', pathToFileURL(preloadPath).href, 'server/localAgent.mjs'], {
    cwd: repoRoot,
    env: {
      PATH: process.env.PATH, NODE_ENV: 'test', HOME: path.join(root, 'home'),
      JASPER_RUNTIME_ROOT: path.join(root, 'runtime'), JASPER_APP_CONFIG_DIR: path.join(root, 'config'),
      JASPER_HOME_INTERCOM_PORT: '0', JASPER_AGENT_PORT: '0',
      JASPER_MEMORY_ROOT: memoryRoot, JASPER_OBSIDIAN_VAULT: memoryRoot,
      JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_SKIP_LOCAL_ENV: '1', JASPER_SKIP_GENERATED_APP_RESTORE: '1',
      JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
      JASPER_REMINDER_FIXTURE_DISK_FULL: diskFull,
    },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const state = { output: '', stderr: '', reminderNotifications: 0, ticks: 0 };
  const exited = once(child, 'exit');
  child.stdout.on('data', chunk => { state.output += chunk; });
  child.stderr.on('data', chunk => { state.output += chunk; state.stderr += chunk; });
  child.on('message', message => {
    if (message?.event === 'osascript' && message.reminder) state.reminderNotifications += 1;
    if (message?.event === 'tick') state.ticks += 1;
  });
  try {
    await waitUntil(() => state.output.includes('Local Agent listening'), () => `Agent did not start:\n${state.output}`);
    // Two 60 s timers share the patched interval, so 12 ticks are at least 6 reminder checks.
    await waitUntil(() => state.ticks >= 12, () => `Reminder timer did not tick:\n${state.output}`);
    await new Promise(resolve => setTimeout(resolve, 100));
    const reminderLogLines = state.stderr.split('\n').filter(line => /reminder/i.test(line));
    return { reminderNotifications: state.reminderNotifications, reminderLogLines, ticks: state.ticks };
  } finally {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 8000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

try {
  const agent = await runAgentWithFailingDisk();
  console.log(`Observed: ${agent.reminderNotifications} desktop notifications and ${agent.reminderLogLines.length} reminder log lines over ${agent.ticks} timer ticks.`);
  assert.equal(agent.reminderNotifications, 1, `A due reminder must notify once while its writes fail; saw ${agent.reminderNotifications} desktop notifications over ${agent.ticks} timer ticks`);
  assert.ok(agent.reminderLogLines.length <= 1, `Reminder failure logging must be bounded; saw ${agent.reminderLogLines.length} lines:\n${agent.reminderLogLines.join('\n')}`);
  assert.ok(agent.reminderLogLines.every(line => /ENOSPC/.test(line)), `The reminder failure line names the error code:\n${agent.reminderLogLines.join('\n')}`);
  console.log(`Real agent with failing reminder writes: 1 desktop notification over ${agent.ticks} timer ticks, ${agent.reminderLogLines.length} log line.`);
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
