// Checks the Home widget board: data validation (charts must name a source),
// replacing a card by title, voice rearranging ("move X to the top"), and
// self-refreshing cards that re-read a connector tool's JSON.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildWidget, connectBoardPersistence, disconnectBoardPersistence, executeWidgetTool, flushBoardSave, isRefreshDue, isWorkBrainTodoWidget, parseToolJson, refreshWidget, widgetBoard, widgetDataFromOutput } from '../utils/widgetBoard.ts';
import { cleanBoard, createWidgetBoardStore } from '../server/widgets/widgetBoardStore.mjs';

const show = args => executeWidgetTool(args);

assert.match(await show({ type: 'bar', title: 'Revenue', dataJson: '[{"label":"Mon","value":1}]' }), /where the numbers came from/);
assert.match(await show({ type: 'pie', title: 'X' }), /must be one of/);
assert.match(await show({ type: 'line', title: 'X', source: 's', dataJson: '{bad' }), /not valid JSON/);
assert.match(await show({ type: 'funnel', title: 'X', source: 's', dataJson: '[{"label":"a","value":1}]' }), /needs points/);

const stat = buildWidget({ type: 'stat', title: 'MRR', source: 'stripe', dataJson: '{"value":"$12,400","unit":"$","change":"+8%"}' });
assert.equal(stat.ok, true);
assert.equal(stat.widget.value, 12400, 'currency text becomes a number');

// Lists and briefs are words, so they need no source.
assert.match(await show({ type: 'brief', title: 'Morning brief', dataJson: '[{"heading":"Today","body":"Two meetings."}]' }), /^Showing/);
assert.match(await show({ type: 'bar', title: 'Stripe revenue', source: 'stripe/list_charges', dataJson: '[{"label":"Mon","value":10},{"label":"Tue","value":"12"}]' }), /^Showing/);
assert.match(await show({ type: 'funnel', title: 'Signup funnel', source: 'analytics', dataJson: '{"steps":[{"label":"Visit","value":100},{"label":"Sign up","value":20}]}' }), /^Showing/);

const order = () => widgetBoard.snapshot().map(item => item.title);
assert.deepEqual(order(), ['Signup funnel', 'Stripe revenue', 'Morning brief']);

assert.match(await show({ operation: 'move', title: 'brief', position: 'top' }), /number 1/);
assert.deepEqual(order(), ['Morning brief', 'Signup funnel', 'Stripe revenue']);
assert.match(await show({ operation: 'move', widgetId: 'stripe-revenue', position: '2' }), /number 2/);
assert.deepEqual(order(), ['Morning brief', 'Stripe revenue', 'Signup funnel']);

// Same title updates in place and keeps its spot.
assert.match(await show({ type: 'line', title: 'Stripe revenue', source: 'stripe', dataJson: '[{"label":"Mon","value":5},{"label":"Tue","value":9}]' }), /^Updated/);
assert.deepEqual(order(), ['Morning brief', 'Stripe revenue', 'Signup funnel']);
assert.equal(widgetBoard.find('stripe revenue').type, 'line');

assert.match(await show({ operation: 'list' }), /1\. Morning brief/);
assert.match(await show({ operation: 'refresh', title: 'Morning brief' }), /does not refresh itself/);
assert.match(await show({ operation: 'remove', title: 'Signup funnel' }), /Removed/);
assert.match(await show({ operation: 'move', title: 'nothing like this' }), /No widget matches/);
assert.equal(await show({ operation: 'clear' }), 'Widgets cleared.');
assert.equal(widgetBoard.snapshot().length, 0);

// ---------------- reading numbers out of tool output ----------------
assert.deepEqual(parseToolJson('Here you go: {"a":[1,2]} thanks'), { a: [1, 2] });
assert.equal(parseToolJson('no json here'), undefined);

// Stripe-style charges: unix seconds, amounts in cents, added up per day.
const day = 86400;
const base = Date.UTC(2026, 10, 30) / 1000;
const charges = JSON.stringify({ data: [
  { created: base + 3600, amount: 1000 },
  { created: base + 7200, amount: 2550 },
  { created: base + day + 60, amount: 4000 },
  { created: base - day, amount: 999, note: 'older day comes first after sorting' },
] });
const daily = widgetDataFromOutput('line', { path: 'data', labelKey: 'created', valueKey: 'amount', groupBy: 'day', scale: 0.01, limit: 24 }, charges);
assert.equal(daily.ok, true);
assert.deepEqual(daily.fields.points.map(point => point.value), [9.99, 35.5, 40]);

const total = widgetDataFromOutput('stat', { path: 'data', valueKey: 'amount', scale: 0.01 }, charges);
assert.equal(total.fields.value, 85.49);
assert.equal(widgetDataFromOutput('stat', { path: 'data', aggregate: 'count' }, charges).fields.value, 4);
assert.equal(widgetDataFromOutput('stat', { path: 'balance.available' }, '{"balance":{"available":"1,250"}}').fields.value, 1250);
assert.equal(widgetDataFromOutput('line', { path: 'missing', labelKey: 'x', valueKey: 'y' }, charges).ok, false);
assert.deepEqual(
  widgetDataFromOutput('list', { path: 'items', labelKey: 'title', detailKey: 'state' }, '{"items":[{"title":"Login bug","state":"open"}]}').fields.items,
  [{ label: 'Login bug', detail: 'open' }],
);

// ---------------- self-refreshing cards ----------------
const calls = [];
let reply = charges;
const fetcher = async (toolId, argumentsJson) => { calls.push([toolId, argumentsJson]); if (reply instanceof Error) throw reply; return reply; };
const refreshArgs = {
  type: 'line', title: 'Daily revenue',
  refreshToolId: 'stripe/list_charges', refreshArgumentsJson: '{"limit":100}',
  refreshMapJson: '{"path":"data","labelKey":"created","valueKey":"amount","groupBy":"day","scale":0.01}',
  refreshEveryMinutes: 2,
};

// No numbers given: the first refresh fills the card, and nothing needs a source.
const shown = await executeWidgetTool(refreshArgs, fetcher);
assert.match(shown, /refreshes itself every 5 minutes/, 'refresh interval is at least 5 minutes');
assert.deepEqual(calls, [['stripe/list_charges', '{"limit":100}']]);
const card = widgetBoard.find('Daily revenue');
assert.equal(card.source, 'stripe/list_charges');
assert.deepEqual(card.points.map(point => point.value), [9.99, 35.5, 40]);
assert.equal(isRefreshDue(card), false);
assert.equal(isRefreshDue(card, Date.now() + 5 * 60000 + 1000), true);

// New data arrives on the next refresh.
reply = JSON.stringify({ data: [{ created: base, amount: 500 }] });
assert.equal((await refreshWidget(card.id, fetcher)).ok, true);
assert.deepEqual(widgetBoard.find('Daily revenue').points.map(point => point.value), [5]);

// A failed refresh keeps the old numbers and shows why.
reply = new Error('Stripe is turned off in Settings.');
assert.equal((await refreshWidget(card.id, fetcher)).ok, false);
const failed = widgetBoard.find('Daily revenue');
assert.deepEqual(failed.points.map(point => point.value), [5]);
assert.match(failed.refreshError, /turned off/);
reply = charges;
assert.match(await show({ operation: 'refresh', title: 'daily revenue' }), /not available/, 'voice refresh needs a fetcher');
assert.match(await executeWidgetTool({ operation: 'refresh', title: 'daily revenue' }, fetcher), /refreshed/);
assert.equal(widgetBoard.find('Daily revenue').refreshError, '');

// Re-showing with new numbers but no refresh settings keeps the auto-refresh.
await show({ type: 'line', title: 'Daily revenue', source: 'stripe', dataJson: '[{"label":"a","value":1}]' });
assert.ok(widgetBoard.find('Daily revenue').refresh, 'refresh settings survive a manual update');

// A wrong map with no starting numbers adds nothing.
const bad = await executeWidgetTool({ ...refreshArgs, title: 'Broken', refreshMapJson: '{"path":"nope","labelKey":"created","valueKey":"amount"}' }, fetcher);
assert.match(bad, /Nothing was added/);
assert.equal(widgetBoard.find('Broken'), null);

// A wrong map with starting numbers keeps the card and says so.
const kept = await executeWidgetTool({ ...refreshArgs, title: 'Kept', dataJson: '[{"label":"a","value":1}]', refreshMapJson: '{"path":"nope","labelKey":"created","valueKey":"amount"}' }, fetcher);
assert.match(kept, /could not read/);
assert.ok(widgetBoard.find('Kept'));

// Bad refresh settings are refused up front.
assert.match(await executeWidgetTool({ ...refreshArgs, refreshToolId: 'no-slash' }, fetcher), /tool id like/);
assert.match(await executeWidgetTool({ ...refreshArgs, refreshArgumentsJson: '[1]' }, fetcher), /JSON object/);
assert.match(await executeWidgetTool({ ...refreshArgs, refreshMapJson: '{"path":"data"}' }, fetcher), /needs labelKey/);
assert.match(await executeWidgetTool({ type: 'brief', title: 'B', refreshToolId: 'a/b', refreshMapJson: '{}' }, fetcher), /cannot refresh/);

widgetBoard.clear();

// ---------------- saving to the JASPER folder ----------------
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const root = await mkdtemp(path.join(os.tmpdir(), 'jasper-widgets-'));
try {
  const store = createWidgetBoardStore({ rootDir: () => root });
  assert.deepEqual(await store.load().then(result => [result.ok, result.exists]), [true, false]);

  // The file store checks what it keeps.
  assert.equal(cleanBoard([{ id: 'a', type: 'stat', title: 'A' }, { id: 'a', type: 'stat', title: 'dupe' }, { id: 'b', type: 'pie', title: 'B' }, null, 'x']).length, 1);
  assert.equal(cleanBoard(Array.from({ length: 20 }, (_, i) => ({ id: `w${i}`, type: 'list', title: 'T' }))).length, 12);
  assert.equal((await store.save({ widgets: 'nope' })).ok, false);

  const saves = [];
  const folder = {
    load: () => store.load(),
    save: async list => { saves.push(list.map(item => item.title)); await store.save({ widgets: list }); },
  };

  // First run: a board that only lived in this browser moves into the folder.
  await show({ type: 'brief', title: 'Local only', dataJson: '[{"heading":"Hi","body":"There"}]' });
  assert.equal(await connectBoardPersistence(folder), 'migrated');
  await pause(50);
  const file = JSON.parse(await readFile(path.join(root, 'Widgets', 'board.json'), 'utf8'));
  assert.deepEqual(file.widgets.map(item => item.title), ['Local only']);
  assert.equal(file.version, 1);

  // Changes are saved shortly after, batched.
  await show({ type: 'stat', title: 'MRR', source: 'stripe', dataJson: '{"value":5}' });
  await show({ operation: 'move', title: 'Local only', position: 'top' });
  await pause(800);
  assert.deepEqual(saves.at(-1), ['Local only', 'MRR']);
  assert.equal(saves.length, 2, 'two quick changes make one save');

  // Next start: the folder copy wins over this browser's copy.
  disconnectBoardPersistence();
  widgetBoard.clear();
  await show({ type: 'brief', title: 'Stale browser copy', dataJson: '[{"heading":"x","body":"y"}]' });
  disconnectBoardPersistence();
  assert.equal(await connectBoardPersistence(folder), 'loaded');
  assert.deepEqual(widgetBoard.snapshot().map(item => item.title), ['Local only', 'MRR']);

  // Helper not running: the board keeps working and saves once it is back.
  disconnectBoardPersistence();
  let up = false;
  const flaky = {
    load: async () => { if (!up) throw new Error('helper down'); return store.load(); },
    save: async list => { if (!up) throw new Error('helper down'); await store.save({ widgets: list }); },
  };
  assert.equal(await connectBoardPersistence(flaky), 'offline');
  await show({ type: 'stat', title: 'While offline', source: 's', dataJson: '{"value":1}' });
  up = true;
  assert.equal(await connectBoardPersistence(flaky), 'kept-local', 'a change made while offline is not lost');
  await pause(800);
  const afterOffline = JSON.parse(await readFile(path.join(root, 'Widgets', 'board.json'), 'utf8'));
  assert.ok(afterOffline.widgets.some(item => item.title === 'While offline'));

  // A pending initial read must not replace a populated folder with a fresh browser's cache.
  disconnectBoardPersistence();
  widgetBoard.clear();
  disconnectBoardPersistence();
  let finishLoad;
  const writes = [];
  const slow = connectBoardPersistence({
    load: () => new Promise(resolve => { finishLoad = resolve; }),
    save: async widgets => { writes.push(widgets.map(item => item.title)); },
  });
  await show({ type: 'stat', title: 'While loading', source: 's', dataJson: '{"value":1}' });
  await flushBoardSave();
  assert.deepEqual(writes, [], 'no save before the initial read returns');
  finishLoad({ exists: true, widgets: [stat.widget] });
  assert.equal(await slow, 'kept-local');
  await flushBoardSave();
  assert.deepEqual(writes, [['While loading', 'MRR']]);
  assert.deepEqual(order(), writes[0]);

  // Reconnect after a failed write: keep edits on both sides of the new load.
  disconnectBoardPersistence();
  const named = title => ({ ...stat.widget, id: title, title });
  let disk = [named('Folder')];
  let failWrite = true;
  const retrying = {
    load: async () => ({ exists: true, widgets: disk }),
    save: async widgets => { if (failWrite) throw new Error('offline'); disk = widgets; },
  };
  assert.equal(await connectBoardPersistence(retrying), 'loaded');
  widgetBoard.upsert(named('Before reconnect'));
  await flushBoardSave();
  assert.deepEqual(disk.map(item => item.title), ['Folder']);
  const reconnect = connectBoardPersistence({ ...retrying, load: () => new Promise(resolve => { finishLoad = resolve; }) });
  widgetBoard.upsert(named('During reconnect'));
  finishLoad(await retrying.load());
  assert.equal(await reconnect, 'kept-local');
  failWrite = false;
  await flushBoardSave();
  assert.deepEqual(order(), ['During reconnect', 'Before reconnect', 'Folder']);
  assert.deepEqual(disk.map(item => item.title), order());

  // Reconnect also waits for an in-flight write; new edits survive its acknowledgement.
  let finishWrite;
  let reads = 0;
  await connectBoardPersistence({
    ...retrying,
    save: widgets => new Promise(resolve => { finishWrite = () => { disk = widgets; resolve(); }; }),
  });
  widgetBoard.upsert(named('Saving'));
  const writing = flushBoardSave();
  const waitingForWrite = connectBoardPersistence({ ...retrying, load: () => { reads++; return retrying.load(); } });
  widgetBoard.upsert(named('While saving'));
  assert.equal(reads, 0);
  finishWrite();
  await writing;
  assert.equal(await waitingForWrite, 'kept-local');
  assert.equal(reads, 1);
  await flushBoardSave();
  assert.deepEqual(order(), ['While saving', 'Saving', 'During reconnect', 'Before reconnect', 'Folder']);
  assert.deepEqual(disk.map(item => item.title), order());

  // Concurrent writers each replace the target from their own temporary file.
  const widgetsDir = path.join(root, 'Widgets');
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => store.save({ widgets: [named('Card ' + i)] })));
  assert.ok(results.every(result => result.ok));
  assert.match((await store.load()).widgets[0].title, /^Card \d+$/);
  assert.deepEqual(await readdir(widgetsDir), ['board.json']);
  const badRoot = path.join(root, 'rename-failure');
  await mkdir(path.join(badRoot, 'Widgets', 'board.json'), { recursive: true });
  await assert.rejects(createWidgetBoardStore({ rootDir: badRoot }).save({ widgets: [] }));
  assert.deepEqual(await readdir(path.join(badRoot, 'Widgets')), ['board.json']);

  // A damaged file is never overwritten.
  disconnectBoardPersistence();
  await writeFile(path.join(root, 'Widgets', 'board.json'), '{ broken');
  const unreadable = await store.load();
  assert.equal(unreadable.unreadable, true);
  assert.match(unreadable.message, /not valid JSON/);
  assert.equal(await connectBoardPersistence(folder), 'unreadable');
  await show({ type: 'stat', title: 'After damage', source: 's', dataJson: '{"value":2}' });
  await pause(800);
  assert.equal(await readFile(path.join(root, 'Widgets', 'board.json'), 'utf8'), '{ broken');

  // Once fixed, the next connect loads it and saving resumes.
  await mkdir(path.join(root, 'Widgets'), { recursive: true });
  await writeFile(path.join(root, 'Widgets', 'board.json'), JSON.stringify({ version: 1, widgets: [{ id: 'fixed', type: 'stat', title: 'Fixed', value: 3, source: 's', updatedAt: '' }] }));
  disconnectBoardPersistence();
  assert.equal(await connectBoardPersistence(folder), 'loaded');
  assert.deepEqual(widgetBoard.snapshot().map(item => item.title), ['Fixed']);
} finally {
  disconnectBoardPersistence();
  widgetBoard.clear();
  await rm(root, { recursive: true, force: true });
}

// Home's To-dos card lists Work Brain to-dos itself, so Home leaves out a
// board card that lists the same thing. Charts from that source still show.
const todoCard = fields => ({ id: 'c', type: 'list', title: 'Work to-dos', source: '', updatedAt: '', ...fields });
assert.equal(isWorkBrainTodoWidget(todoCard({ source: 'workBrain.todos' })), true);
assert.equal(isWorkBrainTodoWidget(todoCard({ source: 'Work Brain to-dos' })), true);
assert.equal(isWorkBrainTodoWidget(todoCard({ type: 'brief', source: 'workBrain todos' })), true);
assert.equal(isWorkBrainTodoWidget(todoCard({ source: 'Jasper', refresh: { toolId: 'workbrain/list_todos', argumentsJson: '{}', map: {}, everyMinutes: 15 } })), true);
assert.equal(isWorkBrainTodoWidget(todoCard({ source: 'jira/search_issues' })), false, 'another to-do list stays on the board');
assert.equal(isWorkBrainTodoWidget(todoCard({ source: 'workBrain.ask' })), false);
assert.equal(isWorkBrainTodoWidget(todoCard({ type: 'stat', source: 'workBrain.todos' })), false, 'a number from the same source stays on the board');
console.log('widget board smoke: all checks passed.');
