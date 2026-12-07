// Work Brain live sync.
//
// Shares the Work Brain with the Neural Work Map in Claude through one
// Cloudflare D1 database named "work-brain-sync" in the user's own Cloudflare
// account. Each neuron, connection, note, idea, link and to-do is one row:
//
//   items(kind, id, data, updated, deleted, rev, origin)
//
// Both sides push what changed (newest edit of an item wins; deletes travel as
// tombstones) and pull rows past their last seen `rev`. The Claude map reaches
// the database through the user's Cloudflare connector; Jasper reaches it here
// with a Cloudflare API token kept in the Mac's Keychain.

import path from 'node:path';

export const SYNC_DB_NAME = 'work-brain-sync';
export const SYNC_KINDS = ['e', 'f', 'i', 'l', 'n', 't'];
const ID = /^[A-Za-z0-9_-]{1,80}$/;
const BUCKET = /^([efilnt])-(\d{4})$/;
const NEURON_TYPES = new Set(['person', 'project', 'feature', 'idea', 'platform', 'org', 'source']);
const MAX_ITEM = 120_000;
const MAX_BUCKET_BYTES = 100_000;
const PAGE = 400;
const CF_API = 'https://api.cloudflare.com/client/v4';

export const SQL_SCHEMA = 'CREATE TABLE IF NOT EXISTS items (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT, updated INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL, origin TEXT NOT NULL DEFAULT \'\', PRIMARY KEY (kind, id))';
export const SQL_UPSERT = "INSERT INTO items (kind, id, data, updated, deleted, rev, origin) SELECT json_extract(j.value, '$.k'), json_extract(j.value, '$.i'), json_extract(j.value, '$.d'), json_extract(j.value, '$.u'), json_extract(j.value, '$.x'), (SELECT COALESCE(MAX(rev), 0) + 1 FROM items), ?2 FROM json_each(?1) AS j WHERE true ON CONFLICT (kind, id) DO UPDATE SET data = excluded.data, updated = excluded.updated, deleted = excluded.deleted, rev = excluded.rev, origin = excluded.origin WHERE excluded.updated > items.updated";
export const SQL_PULL = `SELECT kind, id, data, updated, deleted, rev, origin FROM items WHERE rev > ?1 OR (rev = ?1 AND kind || '|' || id > ?2) ORDER BY rev, kind, id LIMIT ${PAGE}`;

export class SyncError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/** Items that differ between two versions of a bucket document: [{ kind, id, deleted }]. */
export function diffBucket(bucketId, before, after) {
  const m = BUCKET.exec(bucketId || '');
  if (!m) return [];
  const a = (before && before.items) || {}, b = (after && after.items) || {};
  const out = [];
  for (const [id, v] of Object.entries(b)) if (v && typeof v === 'object' && JSON.stringify(v) !== JSON.stringify(a[id])) out.push({ kind: m[1], id, deleted: false });
  for (const [id, v] of Object.entries(a)) if (v && (!b[id] || typeof b[id] !== 'object')) out.push({ kind: m[1], id, deleted: true });
  return out;
}

/** A remote row as a storable item, or null when it isn't one. */
export function readRemote(row) {
  if (!row || !SYNC_KINDS.includes(row.kind) || typeof row.id !== 'string' || !ID.test(row.id)) return null;
  if (Number(row.deleted)) return { kind: row.kind, id: row.id, deleted: true, updated: Number(row.updated) || 0 };
  if (typeof row.data !== 'string' || row.data.length > MAX_ITEM) return null;
  let data;
  try { data = JSON.parse(row.data); } catch { return null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (row.kind === 'n' && (!NEURON_TYPES.has(data.type) || typeof data.label !== 'string' || !data.label.trim())) return null;
  if (row.kind === 'e' && (typeof data.s !== 'string' || typeof data.t !== 'string')) return null;
  return { kind: row.kind, id: row.id, deleted: false, updated: Number(row.updated) || 0, data };
}

/** Cloudflare D1 over the REST API, found by name in the token's account. */
export function createD1Client({ getToken, fetchImpl = fetch }) {
  let found = null;
  async function call(method, url, body) {
    const token = String(await getToken() || '').trim();
    if (!token) throw new SyncError('not_configured', 'Live sync is not set up. Add a Cloudflare token in the Work Brain.');
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      throw new SyncError('offline', `Cloudflare could not be reached (${String(error?.message || error).slice(0, 120)}).`);
    }
    const json = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) throw new SyncError('bad_token', 'Cloudflare refused the token. It needs the "D1 Edit" permission for your account.');
    if (!response.ok || json.success === false) {
      const msg = Array.isArray(json.errors) && json.errors[0]?.message ? json.errors[0].message : `HTTP ${response.status}`;
      throw new SyncError('cloudflare_error', `Cloudflare said: ${String(msg).slice(0, 200)}`);
    }
    return json;
  }
  async function locate() {
    if (found) return found;
    const accounts = (await call('GET', `${CF_API}/accounts?per_page=50`)).result || [];
    for (const account of accounts) {
      const dbs = (await call('GET', `${CF_API}/accounts/${encodeURIComponent(account.id)}/d1/database?name=${SYNC_DB_NAME}`)).result || [];
      const hit = dbs.find(d => d && d.name === SYNC_DB_NAME);
      if (hit) { found = { accountId: account.id, databaseId: hit.uuid }; return found; }
    }
    throw new SyncError('no_database', `No "${SYNC_DB_NAME}" database was found for this Cloudflare token.`);
  }
  async function query(sql, params = []) {
    const { accountId, databaseId } = await locate();
    const json = await call('POST', `${CF_API}/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/query`, { sql, params });
    const first = Array.isArray(json.result) ? json.result[0] : null;
    if (!first || first.success === false) throw new SyncError('cloudflare_error', 'The sync database did not answer.');
    return Array.isArray(first.results) ? first.results : [];
  }
  return { query, locate, reset() { found = null; } };
}

/**
 * The sync engine for Jasper's side.
 * store: { listGraph() -> [{id, data}], applyItems(changes) -> number, readState(), writeState(state) }
 */
export function createBrainSync({ d1, store, origin, now = () => Date.now(), isPaused = () => false, onRemoteChange = () => {} }) {
  let state = null;
  let running = null;
  let timer = null;
  let every = null;
  let enabled = false; // only changes made while sync is connected are tracked

  async function load() {
    if (state) return state;
    const s = (await store.readState()) || {};
    state = {
      rev: Number(s.rev) || 0, cur: typeof s.cur === 'string' ? s.cur : '', seeded: s.seeded === true,
      pend: new Map(Object.entries(s.pend || {}).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, { u: Number(v[0]) || 0, x: v[1] ? 1 : 0 }])),
      last: Number(s.last) || 0, err: typeof s.err === 'string' ? s.err : '', remoteAt: Number(s.remoteAt) || 0,
    };
    return state;
  }
  async function save() {
    const pend = {};
    for (const [k, v] of state.pend) pend[k] = [v.u, v.x];
    await store.writeState({ rev: state.rev, cur: state.cur, seeded: state.seeded, pend, last: state.last, err: state.err, remoteAt: state.remoteAt });
  }

  /** Called for every local change to a graph item. */
  async function track(changes) {
    if (!enabled || !changes.length) return;
    await load();
    const t = now();
    for (const c of changes) if (SYNC_KINDS.includes(c.kind) && ID.test(c.id)) state.pend.set(`${c.kind}:${c.id}`, { u: t, x: c.deleted ? 1 : 0 });
    await save();
    clearTimeout(timer);
    timer = setTimeout(() => { run().catch(() => {}); }, 5000);
    timer.unref?.();
  }

  function rowsToPush(docs) {
    const items = new Map();
    for (const d of docs) {
      const m = BUCKET.exec(d.id || '');
      if (!m) continue;
      for (const [id, v] of Object.entries((d.data && d.data.items) || {})) if (v && typeof v === 'object') items.set(`${m[1]}:${id}`, v);
    }
    const rows = [], pushed = new Map();
    if (!state.seeded) for (const [key, v] of items) rows.push({ k: key[0], i: key.slice(2), d: JSON.stringify(v), u: Number(v.at) || 1, x: 0 });
    for (const [key, p] of state.pend) {
      const v = items.get(key);
      pushed.set(key, p.u);
      rows.push(v && !p.x ? { k: key[0], i: key.slice(2), d: JSON.stringify(v), u: p.u, x: 0 } : { k: key[0], i: key.slice(2), d: null, u: p.u, x: 1 });
    }
    return { rows, pushed };
  }

  async function cycle() {
    await load();
    if (isPaused()) throw new SyncError('paused', 'Sync is paused while the kill switch is on.');
    const { rows, pushed } = rowsToPush(await store.listGraph());
    let chunk = [], size = 0;
    const flush = async () => { if (chunk.length) { await d1.query(SQL_UPSERT, [JSON.stringify(chunk), origin]); chunk = []; size = 0; } };
    for (const row of rows) {
      const len = (row.d ? row.d.length : 0) + 120;
      if (chunk.length && (size + len > 180_000 || chunk.length >= PAGE)) await flush();
      chunk.push(row); size += len;
    }
    await flush();
    for (const [key, u] of pushed) if (state.pend.get(key)?.u === u) state.pend.delete(key);
    state.seeded = true;

    let applied = 0;
    for (let page = 0; page < 50; page++) {
      const list = await d1.query(SQL_PULL, [state.rev, state.cur]);
      if (!list.length) break;
      const changes = [];
      for (const row of list) {
        if (row.origin === origin) continue;
        const item = readRemote(row);
        if (!item) continue;
        const key = `${item.kind}:${item.id}`, mine = state.pend.get(key);
        if (mine && mine.u >= item.updated) continue;
        state.pend.delete(key);
        changes.push(item);
      }
      if (changes.length) applied += await store.applyItems(changes);
      const last = list[list.length - 1];
      state.rev = Number(last.rev) || state.rev; state.cur = `${last.kind}|${last.id}`;
      if (list.length < PAGE) break;
    }
    state.last = now(); state.err = '';
    if (applied) { state.remoteAt = now(); onRemoteChange(applied); }
    await save();
    return { pushed: rows.length, applied };
  }

  async function run() {
    if (running) return running;
    running = (async () => {
      try { return await cycle(); }
      catch (error) {
        await load();
        state.err = String(error?.message || error).slice(0, 300);
        await save().catch(() => {});
        throw error;
      } finally { running = null; }
    })();
    return running;
  }

  async function status(configured) {
    await load();
    return { configured: Boolean(configured), last: state.last, err: state.err, pending: state.pend.size, remoteAt: state.remoteAt, seeded: state.seeded, busy: Boolean(running) };
  }

  function start(intervalMs = 60_000) {
    stop();
    enabled = true;
    every = setInterval(() => { run().catch(() => {}); }, intervalMs);
    every.unref?.();
    setTimeout(() => { run().catch(() => {}); }, 3000).unref?.();
  }
  function stop() { enabled = false; clearInterval(every); every = null; clearTimeout(timer); timer = null; }

  /** After a disconnect, the next connect sends everything again, oldest-first. */
  async function forget() {
    await load();
    state.seeded = false; state.pend.clear(); state.err = '';
    await save();
  }

  return { track, run, status, start, stop, load, forget };
}

/** Bucket placement for incoming items, mirroring the map's own layout. */
export function placeItems(docs, changes) {
  const where = new Map(), bytes = new Map(), buckets = Object.fromEntries(SYNC_KINDS.map(k => [k, []]));
  for (const d of docs) {
    const m = BUCKET.exec(d.id || '');
    if (!m) continue;
    buckets[m[1]].push(d.id);
    let size = 0;
    for (const [id, v] of Object.entries((d.data && d.data.items) || {})) {
      if (!v || typeof v !== 'object') continue;
      where.set(`${m[1]}:${id}`, { bucket: d.id, value: v });
      size += JSON.stringify(v).length + 24;
    }
    bytes.set(d.id, size);
  }
  for (const k of SYNC_KINDS) buckets[k].sort();
  const writes = new Map();
  const patch = (bucket, kind, id, value) => {
    if (!writes.has(bucket)) writes.set(bucket, { id: bucket, kind, items: {} });
    writes.get(bucket).items[id] = value;
  };
  let applied = 0;
  for (const c of changes) {
    const key = `${c.kind}:${c.id}`, at = where.get(key);
    if (c.deleted) { if (at) { patch(at.bucket, c.kind, c.id, null); where.delete(key); applied++; } continue; }
    if (at) {
      if (JSON.stringify(at.value) === JSON.stringify(c.data)) continue;
      patch(at.bucket, c.kind, c.id, c.data); at.value = c.data; applied++;
      continue;
    }
    const size = JSON.stringify(c.data).length + 24;
    const list = buckets[c.kind];
    let bucket = list[list.length - 1];
    if (!bucket || (bytes.get(bucket) || 0) + size > MAX_BUCKET_BYTES) {
      const max = list.reduce((n, b) => Math.max(n, parseInt(b.slice(2), 10) || 0), 0);
      bucket = `${c.kind}-${String(max + 1).padStart(4, '0')}`;
      list.push(bucket); bytes.set(bucket, 0);
    }
    bytes.set(bucket, (bytes.get(bucket) || 0) + size);
    where.set(key, { bucket, value: c.data });
    patch(bucket, c.kind, c.id, c.data); applied++;
  }
  return { writes: [...writes.values()], applied };
}

export const syncStateFile = brainRoot => path.join(brainRoot, 'sync-state.json');
