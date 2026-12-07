// Smoke checks for the Work Brain adapter (server/workBrain/workBrain.mjs):
// document storage and merge-deletes, path safety, model routing and JSON
// replies, connector matching and refusals, Wave routing, and file saves.
// Runs offline with fakes for the model router and the connector registry.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkBrain, deepMerge, parseJsonReply, matchConnector, docPath } from '../server/workBrain/workBrain.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'work-brain-smoke-'));
const writeFileAtomic = async (file, data, opts) => {
  const tmp = `${file}.tmp-${process.pid}`;
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(tmp, data, opts);
  await fs.rename(tmp, file);
};

const prompts = [];
let rememberReply = {};
let routed = { provider: 'anthropic', model: 'test-model' };
const modelRouter = {
  routeFor: async component => { assert.equal(component, 'workBrain'); return routed; },
  completeWithRoute: async (route, { system, prompt }) => {
    prompts.push({ route, system, prompt });
    if (/additions to their Work Brain/.test(system)) return JSON.stringify(rememberReply);
    if (/JSON/.test(system)) return '```json\n{"ok": true, "n": 2}\n```';
    if (/speaking out loud|briefing the user/.test(system)) return 'Spoken answer.';
    return 'Plain answer.';
  },
};
const calls = [];
const callOptions = [];
const extensions = {
  readState: async () => ({
    connectors: [
      { id: 'gcal', name: 'Google Calendar', transport: 'http', cachedTools: [{ name: 'list_events' }] },
      { id: 'local-files', name: 'Local Gmail bridge', transport: 'stdio', cachedTools: [{ name: 'create_draft' }] },
    ],
  }),
  callTool: async (request, options) => {
    calls.push(request); callOptions.push(options);
    if (request.arguments?.pageSize === 999) return { ok: true, output: '{"events":[{"id":1},\n…(trimmed)', trimmed: true };
    return { ok: true, output: '{"events":[]}' };
  },
};
const waveCalls = [];
const brain = createWorkBrain({
  getStorageRoot: () => root,
  modelRouter,
  getApiKey: async () => '',
  extensions,
  callWaveTool: async (tool, input) => { waveCalls.push({ tool, input }); return { ok: true, result: { content: [{ type: 'text', text: '{"sessions":[]}' }] } }; },
  waveReady: () => true,
  writeFileAtomic,
  anthropicDefaultModel: 'fallback-model',
});
const call = (op, args) => brain.handle({ op, args });

// --- storage -------------------------------------------------------------
let r = await call('db.get', { path: 'graph/meta' });
assert.deepEqual(r, { ok: true, exists: false, data: null });
r = await call('db.update', { path: 'graph/n-0001', data: { items: {} } });
assert.equal(r.ok, false); assert.equal(r.code, 'invalid_argument');
assert.equal((await call('db.set', { path: 'graph/n-0001', data: { kind: 'n', items: { a: { l: 'Alpha' }, b: { l: 'Beta' } } } })).ok, true);
assert.equal((await call('db.update', { path: 'graph/n-0001', data: { items: { b: null, c: { l: 'Gamma' } } } })).ok, true);
r = await call('db.get', { path: 'graph/n-0001' });
assert.deepEqual(r.data, { kind: 'n', items: { a: { l: 'Alpha' }, c: { l: 'Gamma' } } });
await call('db.set', { path: 'graph/meta', data: { updated: 5 } });
r = await call('db.list', { collection: 'graph' });
assert.deepEqual(r.docs.map(d => d.id), ['meta', 'n-0001']);
const file = path.join(root, 'Work Brain', 'db', 'graph', 'n-0001.json');
assert.ok((await fs.stat(file)).isFile(), 'documents are plain JSON files under Work Brain/db');
await Promise.all(Array.from({ length: 20 }, (_, i) => call('db.update', { path: 'graph/n-0001', data: { items: { [`k${i}`]: { l: String(i) } } } })));
r = await call('db.get', { path: 'graph/n-0001' });
assert.equal(Object.keys(r.data.items).length, 22, 'parallel updates to one document all land');
await call('db.set', { path: 'graph/n-0001', data: { kind: 'n', items: { z9: { l: 'Late' } } } });
assert.ok((await call('db.get', { path: 'graph/n-0001' })).data.items.a, 're-creating a bucket keeps the items already in it');
assert.equal((await call('db.delete', { path: 'graph/meta' })).ok, true);
assert.equal((await call('db.get', { path: 'graph/meta' })).exists, false);
for (const bad of ['../etc/passwd', 'graph/../../x', 'graph/a b', '', 'graph//x']) {
  r = await call('db.get', { path: bad });
  assert.equal(r.ok, false, `path ${JSON.stringify(bad)} is refused`); assert.equal(r.code, 'bad_request');
}
assert.throws(() => docPath(root, '/abs/path'));
assert.deepEqual(deepMerge({ a: { b: 1, c: 2 } }, { a: { c: null, d: 3 } }), { a: { b: 1, d: 3 } });

// --- model -----------------------------------------------------------------
r = await call('sample', { input: [{ role: 'user', content: 'Hello map' }] });
assert.deepEqual(r, { ok: true, text: 'Plain answer.', truncated: false });
assert.match(prompts.at(-1).prompt, /Hello map/);
r = await call('sample', { input: 'Give JSON', json: true });
assert.deepEqual(r.data, { ok: true, n: 2 });
assert.deepEqual(parseJsonReply('Sure: {"x": [1, {"y": "}"}]} done'), { x: [1, { y: '}' }] });
routed = null;
r = await call('sample', { input: 'x' });
assert.equal(r.code, 'sampling_disabled', 'no route and no Claude key means no model');

// --- connectors ------------------------------------------------------------
r = await call('mcp', { server: 'Google Calendar', tool: 'list_events', input: { pageSize: 5 } });
assert.equal(r.ok, true);
assert.equal(calls.at(-1).toolId, 'gcal/list_events');
assert.equal(r.result.content[0].text, '{"events":[]}');
assert.equal(callOptions.at(-1).maxOutputChars, 1_000_000, 'the map asks for the whole reply, not the short one the voice model gets');
r = await call('mcp', { server: 'Google Calendar', tool: 'list_events', input: { pageSize: 999 } });
assert.equal(r.code, 'tool_error', 'a reply that is still cut off is an error, not an empty list');
assert.match(r.message, /more than the Work Brain can read/);
r = await call('mcp', { server: 'Gmail', tool: 'create_draft', input: {} });
assert.equal(r.code, 'not_allowed', 'connectors that run on the Mac are refused');
r = await call('mcp', { server: 'github', tool: 'search_code', input: {} });
assert.equal(r.code, 'server_not_connected');
r = await call('mcp', { server: 'Google Calendar', tool: '../x', input: {} });
assert.equal(r.code, 'bad_request');
r = await call('mcp', { server: 'Wave AI Note Taker', tool: 'list_sessions', input: { limit: 3 } });
assert.equal(r.ok, true); assert.equal(waveCalls.at(-1).tool, 'list_sessions');
assert.equal(matchConnector('Atlassian MCP', 'getJiraIssue', [{ id: 'jira', name: 'Atlassian', cachedTools: [{ name: 'getJiraIssue' }] }])?.id, 'jira');

// --- saves -----------------------------------------------------------------
r = await call('save', { filename: 'Plan.md', text: '# Plan' });
assert.equal(r.ok, true);
r = await call('save', { filename: 'Plan.md', text: '# Plan 2' });
assert.equal(r.name, 'Plan (1).md', 'a second save never overwrites the first');
r = await call('save', { filename: 'Report.pdf', base64: Buffer.from('%PDF-1.4').toString('base64') });
assert.equal(await fs.readFile(r.path, 'utf8'), '%PDF-1.4');
r = await call('save', { filename: 'evil.sh', text: 'rm -rf /' });
assert.equal(r.code, 'rejected_extension');
r = await call('save', { filename: '../../escape.md', text: 'x' });
assert.equal(path.dirname(r.path), path.join(root, 'Work Brain', 'Exports'), 'saves stay in Exports');

r = await call('status', {});
assert.equal(r.ok, true); assert.equal(r.wave, true);
assert.equal((await call('nope', {})).code, 'bad_request');

// --- voice: ask, todos, prep, remember --------------------------------------
routed = { provider: 'anthropic', model: 'test-model' };
const node = (type, label, extra = {}) => ({ type, label, about: '', notes: '', aliases: [], origin: 'me', at: 1, ...extra });
await call('db.delete', { path: 'graph/n-0001' });
await call('db.set', { path: 'graph/n-0001', data: { kind: 'n', items: {
  pMaya: node('person', 'Maya Chen', { about: 'Security engineer' }),
  pHdp: node('project', 'Harbor Data Platform', { aliases: ['HDP'] }),
  fScore: node('feature', 'Risk score'),
} } });
await call('db.set', { path: 'graph/e-0001', data: { kind: 'e', items: { e1: { s: 'pMaya', t: 'pHdp', label: 'works on' }, e2: { s: 'fScore', t: 'pHdp', label: 'part of' } } } });
await call('db.set', { path: 'graph/f-0001', data: { kind: 'f', items: { f1: { n: 'pHdp', text: 'Pilot moves to January', k: 'decision', at: 2 } } } });
await call('db.set', { path: 'graph/t-0001', data: { kind: 't', items: {
  t1: { text: 'Finish score weights', owner: 'Maya Chen', oid: 'pMaya', due: '2020-01-01', done: false, nodes: ['fScore'] },
  t2: { text: 'Send pilot plan', owner: 'Alex Morgan', due: '2999-01-01', done: false, nodes: ['pHdp'] },
  t3: { text: 'Old thing', owner: 'Maya Chen', done: true, nodes: [] },
} } });

r = await call('voice.ask', { question: 'Where does HDP stand?' });
assert.equal(r.ok, true); assert.equal(r.answer, 'Spoken answer.');
assert.deepEqual(r.matched.slice(0, 1), ['Harbor Data Platform'], 'an alias finds the neuron');
assert.match(prompts.at(-1).prompt, /Pilot moves to January/, 'the answer is grounded in the neuron\'s facts');
assert.match(prompts.at(-1).prompt, /Maya Chen/, 'and its connections');

r = await call('voice.todos', {});
assert.equal(r.total, 2); assert.equal(r.overdue, 1);
assert.equal(r.todos[0].text, 'Finish score weights', 'overdue first');
r = await call('voice.todos', { person: 'Maya' });
assert.deepEqual(r.todos.map(t => t.text), ['Finish score weights'], 'a first name finds the person');
r = await call('voice.todos', { about: 'HDP' });
assert.deepEqual(r.todos.map(t => t.text), ['Send pilot plan']);

r = await call('voice.prep', { meeting: 'HDP weekly', attendees: ['maya.chen@example.com'] });
assert.equal(r.brief, 'Spoken answer.');
assert.ok(r.matched.includes('Maya Chen') && r.matched.includes('Harbor Data Platform'));
r = await call('voice.prep', { meeting: 'Dentist' });
assert.match(r.brief, /don't have anything/);

rememberReply = {
  neurons: [{ label: 'Omar', type: 'person', about: 'Runs the pilot site' }],
  links: [{ from: 'Omar', to: 'HDP', label: 'works on' }, { from: 'Maya Chen', to: 'Harbor Data Platform', label: 'works on' }],
  facts: [{ about: 'Risk score', text: 'Weights are reviewed monthly', kind: 'decision' }, { about: 'Harbor Data Platform', text: 'Pilot moves to January', kind: 'decision' }],
  todos: [{ text: 'Call Omar about the pilot', owner: 'Alex', due: '2026-12-05', about: ['Omar', 'HDP'] }],
  summary: 'Saved Omar and the pilot call.',
};
r = await call('voice.remember', { text: 'Omar runs the pilot site for HDP. Remind me to call him by Dec 5.' });
assert.equal(r.ok, true); assert.equal(r.changed, true);
assert.deepEqual(r.added, { neurons: ['Omar'], links: 1, facts: 1, todos: 1 }, 'existing links and facts are not added twice');
const docs = Object.fromEntries((await call('db.list', { collection: 'graph' })).docs.map(d => [d.id, d.data]));
const omar = Object.entries(docs['n-0001'].items).find(([, n]) => n.label === 'Omar');
assert.ok(omar, 'new neurons go into the existing bucket');
assert.equal(Object.keys(docs['n-0001'].items).length, 4, 'existing neurons are kept');
assert.ok(Object.values(docs['e-0001'].items).some(e => e.s === omar[0] && e.t === 'pHdp' && e.conf === 'said'));
assert.ok(Object.values(docs['t-0001'].items).some(t => t.text === 'Call Omar about the pilot' && t.nodes.includes('pHdp') && t.due === '2026-12-05'));
assert.ok(docs.meta?.updated > 0, 'the map sees the change');
r = await call('voice.remember', { text: 'same again' });
assert.equal(r.changed, false, 'repeating it saves nothing new');
rememberReply = { neurons: [{ label: 'Bad', type: 'source' }], summary: '' };
await call('voice.remember', { text: 'x' });
const bad = Object.values((await call('db.get', { path: 'graph/n-0001' })).data.items).find(n => n.label === 'Bad');
assert.equal(bad.type, 'project', 'unknown neuron types fall back to project');
r = await call('voice.nope', {});
assert.equal(r.code, 'bad_request');

// --- live sync ---------------------------------------------------------------
// A fake Cloudflare REST API with one D1 database, run the same way D1 runs the SQL.
const remote = { rows: new Map(), rev: 0, calls: [] };
const fakeFetch = async (url, init = {}) => {
  const ok = body => ({ ok: true, status: 200, json: async () => ({ success: true, ...body }) });
  if (init.headers?.Authorization !== 'Bearer good-token-good-token-good-token-1234') return { ok: false, status: 403, json: async () => ({ success: false, errors: [{ message: 'Authentication error' }] }) };
  remote.calls.push(`${init.method} ${url.replace('https://api.cloudflare.com/client/v4', '')}`);
  if (url.endsWith('/accounts?per_page=50')) return ok({ result: [{ id: 'acct1' }] });
  if (url.includes('/d1/database?name=')) return ok({ result: [{ uuid: 'db1', name: 'work-brain-sync' }] });
  const { sql, params } = JSON.parse(init.body);
  if (sql.startsWith('CREATE')) return ok({ result: [{ results: [], success: true }] });
  if (sql.startsWith('INSERT')) {
    const rev = ++remote.rev;
    for (const j of JSON.parse(params[0])) { const k = `${j.k}|${j.i}`, cur = remote.rows.get(k); if (!cur || j.u > cur.updated) remote.rows.set(k, { kind: j.k, id: j.i, data: j.d, updated: j.u, deleted: j.x, rev, origin: params[1] }); }
    return ok({ result: [{ results: [], success: true }] });
  }
  const [r, c] = [Number(params[0]), String(params[1])];
  const out = [...remote.rows.values()].filter(x => x.rev > r || (x.rev === r && `${x.kind}|${x.id}` > c)).sort((a, b) => a.rev - b.rev || (`${a.kind}|${a.id}` < `${b.kind}|${b.id}` ? -1 : 1)).slice(0, 400);
  return ok({ result: [{ results: out, success: true }] });
};
let savedToken = '';
let syncOn = false;
const syncRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'work-brain-sync-'));
const jb = createWorkBrain({
  getStorageRoot: () => syncRoot, modelRouter, getApiKey: async () => '', extensions, writeFileAtomic,
  sync: { enabled: () => syncOn, getToken: async () => savedToken, saveToken: async t => { savedToken = t; }, deleteToken: async () => { savedToken = ''; }, fetchImpl: fakeFetch, origin: 'jasper-test' },
});
const jcall = (op, args) => jb.handle({ op, args });
await jcall('db.set', { path: 'graph/n-0001', data: { kind: 'n', items: { a1: node('person', 'Ava', { at: 10 }), a2: node('project', 'Portal', { at: 11 }) } } });
await jcall('db.set', { path: 'graph/t-0001', data: { kind: 't', items: { td1: { text: 'Ship it', done: false, at: 12 } } } });

r = await jcall('sync.status', {});
assert.equal(r.configured, false);
assert.equal(r.available, false, 'sync is hidden unless it is turned on');
r = await jcall('sync.connect', { token: 'good-token-good-token-good-token-1234' });
assert.equal(r.code, 'not_available', 'and cannot be connected while it is off');
syncOn = true;
assert.equal((await jcall('sync.status', {})).available, true);
r = await jcall('sync.connect', { token: 'bad-token-bad-token-bad-token-12345' });
assert.equal(r.code, 'bad_token', 'a token Cloudflare refuses is not kept');
assert.equal(savedToken, '');
r = await jcall('sync.connect', { token: 'good-token-good-token-good-token-1234' });
assert.equal(r.ok, true);
assert.equal(remote.rows.size, 3, 'connecting sends the whole Work Brain once');
assert.equal(remote.rows.get('n|a1').updated, 10, 'first-time copies carry their creation time, so real edits win');
assert.equal(remote.rows.get('n|a1').origin, 'jasper-test');

// A change made in the Claude map arrives in Jasper.
remote.rev++;
remote.rows.set('n|c1', { kind: 'n', id: 'c1', data: JSON.stringify(node('person', 'Omar', { at: 20 })), updated: Date.now() + 1000, deleted: 0, rev: remote.rev, origin: 'claude-x' });
remote.rows.set('t|td1', { kind: 't', id: 'td1', data: null, updated: Date.now() + 1000, deleted: 1, rev: remote.rev, origin: 'claude-x' });
remote.rows.set('n|bad', { kind: 'n', id: 'bad', data: '{"type":"spaceship","label":"x"}', updated: Date.now(), deleted: 0, rev: remote.rev, origin: 'claude-x' });
r = await jcall('sync.now', {});
assert.equal(r.applied, 2);
let nDoc = (await jcall('db.get', { path: 'graph/n-0001' })).data;
assert.equal(nDoc.items.c1.label, 'Omar', 'new neurons land in the existing bucket');
assert.equal(nDoc.items.bad, undefined, 'rows that are not valid map items are ignored');
assert.equal((await jcall('db.get', { path: 'graph/t-0001' })).data.items.td1, undefined, 'deletes come across');
assert.ok((await jcall('sync.status', {})).remoteAt > 0, 'an open map knows to reload');
r = await jcall('sync.now', {});
assert.equal(r.applied, 0, 'applied changes are not pushed back as new edits');
assert.equal(remote.rows.get('n|c1').origin, 'claude-x');

// A change made in Jasper goes out, including voice and deletes.
await jcall('db.update', { path: 'graph/n-0001', data: { items: { a2: null, a1: { about: 'Lead' } } } });
r = await jcall('sync.status', {});
assert.equal(r.pending, 2);
await jcall('sync.now', {});
assert.equal(remote.rows.get('n|a2').deleted, 1);
assert.equal(JSON.parse(remote.rows.get('n|a1').data).about, 'Lead');
assert.equal((await jcall('sync.status', {})).pending, 0);

// The newest edit wins in both directions.
await jcall('db.update', { path: 'graph/n-0001', data: { items: { a1: { about: 'Newest from Jasper' } } } });
remote.rev++;
remote.rows.set('n|a1', { kind: 'n', id: 'a1', data: JSON.stringify(node('person', 'Ava', { about: 'Older from Claude' })), updated: 1, deleted: 0, rev: remote.rev, origin: 'claude-x' });
await jcall('sync.now', {});
assert.equal((await jcall('db.get', { path: 'graph/n-0001' })).data.items.a1.about, 'Newest from Jasper');
assert.equal(JSON.parse(remote.rows.get('n|a1').data).about, 'Newest from Jasper');

r = await jcall('sync.disconnect', {});
assert.equal(savedToken, '');
r = await jcall('sync.now', {});
assert.equal(r.code, 'not_configured');
await fs.rm(syncRoot, { recursive: true, force: true });

// Erase map (Jasper's own button on the page) saves its backup before it deletes anything.
const builtPage = await fs.readFile(new URL('../public/work-brain/index.html', import.meta.url), 'utf8');
assert.ok(builtPage.includes('id="exErase"'), 'the Export box has the Erase map button');
const eraseCode = builtPage.slice(builtPage.indexOf("var btn = $('#exErase')"));
const backupAt = eraseCode.indexOf('downloads.save('), deleteAt = eraseCode.indexOf("store.del('e'");
assert.ok(backupAt > 0 && deleteAt > backupAt, 'the backup is saved before the first delete');
assert.ok(eraseCode.slice(backupAt, deleteAt).includes("saved.status !== 'saved'"), 'a failed backup stops the erase');

await fs.rm(root, { recursive: true, force: true });
console.log('work-brain smoke: ok');
