import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHabitCoach } from '../server/proactive/habitCoach.mjs';
import { createProactiveWatch, PROACTIVE_SOURCES } from '../server/proactive/proactiveWatch.mjs';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-habit-coach-'));
const statePath = path.join(dir, 'coach.json');
const day = 86_400_000;
let at = Date.parse('2026-10-30T16:30:00Z'); // 9:30 in Los Angeles before DST ends
let paused = false;
const make = () => createHabitCoach({ statePath, atomicWriteFile: fs.writeFile, now: () => at,
  timeZone: 'America/Los_Angeles', isPaused: () => paused });
const coach = make();
const dashboard = coach.dashboard;
const observe = (key = 'calendar') => dashboard({ op: 'observe', key, title: 'must never persist' });
const status = () => dashboard({ op: 'status' });
const setting = options => dashboard({ op: 'settings', ...options });
const banners = [];
const notify = async alert => banners.push(alert);
const tick = () => coach.tick({ watchEnabled: true, notify });
try {
  await observe();
  assert.equal((await status()).enabled, false);
  await assert.rejects(fs.access(statePath), { code: 'ENOENT' });
  await setting({ enabled: true });
  await Promise.all(Array.from({ length: 12 }, () => observe()));
  assert.equal((await status()).patterns[0].days, 1);
  await assert.rejects(dashboard({ op: 'review', key: 'calendar', hour: 9, outcome: 'accepted' }));
  at += day; await observe();
  at += day + 3_600_000; await observe(); // same local hour after DST
  const candidate = (await status()).patterns[0];
  assert.equal(candidate.hour, 9);
  assert.ok(candidate.eligible && candidate.enabled === null);
  assert.ok(candidate.confidence >= 78);
  assert.doesNotMatch(await fs.readFile(statePath, 'utf8'), /must never persist/);

  const watch = createProactiveWatch({ statePath: path.join(dir, 'watch.json'), atomicWriteFile: fs.writeFile,
    read: () => { throw new Error('Unexpected source read'); }, now: () => at, notify: () => assert.fail(),
    onHabitTick: watchEnabled => coach.tick({ watchEnabled, notify }) });
  for (const source of PROACTIVE_SOURCES) await watch.setEnabled({ source, enabled: false });
  await watch.checkNow(); // watch disabled
  await watch.checkNow({ force: true });
  assert.equal(banners.length, 0);
  await watch.setEnabled({ enabled: true });
  await setting({ quiet: true }); await watch.checkNow();
  await setting({ quiet: false }); paused = true; await watch.checkNow();
  assert.equal(banners.length, 0);
  paused = false;
  await watch.checkNow(); await watch.checkNow();
  assert.equal(banners.length, 1);
  assert.match(banners[0].message, /review/i);
  assert.equal((await status()).patterns[0].enabled, null);
  await assert.rejects(dashboard({ op: 'review', key: 'calendar', hour: 8, outcome: 'accepted' }), /hour has changed/);
  const accepted = await dashboard({ op: 'review', key: 'calendar', hour: 9, outcome: 'accepted' });
  assert.equal(accepted.patterns[0].enabled, true);
  assert.ok(accepted.patterns[0].confidence > candidate.confidence);
  assert.equal(accepted.history[0].outcome, 'accepted');
  await assert.rejects(dashboard({ op: 'review', key: 'calendar', hour: 9, outcome: 'accepted' }));
  at += day;
  await dashboard({ op: 'rule', key: 'calendar', enabled: false }); await tick();
  assert.equal(banners.length, 1);
  await dashboard({ op: 'rule', key: 'calendar', enabled: true });
  await make().tick({ watchEnabled: true, notify });
  await tick();
  assert.equal(banners.length, 2);
  const pending = (await status()).history[0];
  assert.equal(pending.type, 'suggestion');
  const dismissed = await dashboard({ op: 'feedback', id: pending.id, outcome: 'dismissed' });
  assert.equal(dismissed.history[0].outcome, 'dismissed');
  assert.ok(!dismissed.patterns[0].eligible);
  at += day; await tick();
  assert.equal(banners.length, 2);
  // Different context gets its own threshold and a separate permission decision.
  await observe('addTodo'); at += day; await observe('addTodo'); at += day; await observe('addTodo');
  await tick();
  assert.equal((await status()).history[0].type, 'proposal');
  at += day; await tick();
  assert.equal((await status()).history.find(item => item.key === 'addTodo').outcome, 'ignored');
  assert.equal((await status()).patterns.find(item => item.key === 'addTodo').eligible, false);
  at += day; await observe('addTodo');
  const rejected = await dashboard({ op: 'review', key: 'addTodo', outcome: 'dismissed' });
  assert.equal(rejected.patterns.find(item => item.key === 'addTodo').enabled, null);

  await setting({ retentionDays: 7, enabled: false });
  at += 8 * day; await coach.prune();
  const expired = JSON.parse(await fs.readFile(statePath, 'utf8'));
  assert.deepEqual(expired.observations, []); assert.deepEqual(expired.history, []);
  assert.equal(expired.rules.calendar.enabled, true); // consent survives evidence expiration
  assert.equal((await status()).patterns[0].eligible, false);
  await coach.archiveForReset(file => fs.rename(file, path.join(dir, 'archive.json')));
  assert.equal((await status()).enabled, false);
  assert.deepEqual((await status()).patterns, []);
  await setting({ retentionDays: 90, enabled: true });
  for (let i = 0; i < 4; i++) { at += day; await observe('addTodo'); }
  at += 12 * day;
  assert.equal((await status()).patterns[0].eligible, false, 'retained evidence can go cold');
  const started = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const slow = createProactiveWatch({ statePath: path.join(dir, 'slow.json'), atomicWriteFile: fs.writeFile,
    defaultEnabled: true, read: async () => { started.resolve(); return delayed.promise; } });
  const checking = slow.checkNow({ sources: ['calendar'] });
  await started.promise;
  try {
    assert.equal(await Promise.race([slow.noticesEnabled(), new Promise(resolve => setTimeout(() => resolve('timeout'), 250))]), true);
  } finally { delayed.resolve({ ok: true, events: [] }); await checking; }
  console.log('Habit Coach consent, scoring, retention, feedback and proactive watch checks passed.');
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
