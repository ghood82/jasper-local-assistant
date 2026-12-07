// Work Brain: runs the Neural Work Map inside Jasper.
//
// The map was built for Claude's artifact runtime, which gives a page four
// capabilities: a small document database, model calls ("sample"), connector
// calls ("mcp") and file saves ("downloads"). This module answers the same four
// calls from Jasper's own pieces, so the map runs unchanged:
//
//   db        -> JSON files under <storage root>/Work Brain/db
//   sample    -> Jasper's model router (the "workBrain" component, or Claude
//                when a Claude key is saved and nothing is picked)
//   mcp       -> Jasper's built-in Wave client, else a matching connector from
//                Settings › Connectors & plugins
//   downloads -> files saved to <storage root>/Work Brain/Exports
//
// Only the dashboard reaches this module (see the /work-brain/rpc route in
// localAgent.mjs). Jasper's voice reaches the "voice.*" operations through the
// dashboard's workBrain tool handler, never the storage, model or connector
// calls directly.

import fs from 'node:fs/promises';
import path from 'node:path';
import * as voice from './brainVoice.mjs';
import { createBrainSync, createD1Client, diffBucket, placeItems, syncStateFile, SQL_SCHEMA } from './brainSync.mjs';

const SEGMENT = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_DOC_BYTES = 2_000_000;
const MAX_SAVE_BYTES = 40_000_000;
const MAX_PROMPT_CHARS = 600_000;
// The longest connector reply the map reads (a long meeting transcript fits).
const MAX_TOOL_REPLY_CHARS = 1_000_000;
const SAVE_EXT = new Set(['pdf', 'docx', 'md', 'json', 'html', 'csv', 'txt', 'png', 'svg', 'xlsx', 'zip']);

// The map names the connectors it was built with. Each maps to words that a
// connector's name or id in Jasper is likely to contain.
const SERVER_MATCH = {
  'wave ai note taker': ['wave'],
  'google calendar': ['calendar', 'gcal'],
  gmail: ['gmail', 'mail'],
  'atlassian mcp': ['atlassian', 'jira', 'confluence'],
  'google drive': ['drive', 'gdrive'],
  github: ['github'],
  'parallel search': ['parallel', 'search', 'web'],
};

export class WorkBrainError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

export function docPath(root, docId) {
  const parts = String(docId || '').split('/');
  if (parts.length < 2 || parts.length % 2 !== 0 || !parts.every(p => SEGMENT.test(p))) {
    throw new WorkBrainError('bad_request', 'That document path is not allowed.');
  }
  return path.join(root, ...parts) + '.json';
}

export function collectionDir(root, collection) {
  const parts = String(collection || '').split('/');
  if (parts.length % 2 !== 1 || !parts.every(p => SEGMENT.test(p))) {
    throw new WorkBrainError('bad_request', 'That collection path is not allowed.');
  }
  return path.join(root, ...parts);
}

// Firestore-style merge: nested plain objects merge, null removes a key.
export function deepMerge(target, patch) {
  const out = target && typeof target === 'object' && !Array.isArray(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (value === null) { delete out[key]; continue; }
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else out[key] = value;
  }
  return out;
}

function stripNulls(value) {
  if (Array.isArray(value)) return value.map(stripNulls);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (v !== null) out[k] = stripNulls(v);
    return out;
  }
  return value;
}

export function messagesToPrompt(input) {
  if (typeof input === 'string') return input;
  if (!Array.isArray(input)) return String(input ?? '');
  const text = part => {
    if (typeof part === 'string') return part;
    if (Array.isArray(part)) return part.map(text).join('\n');
    if (part && typeof part === 'object') return typeof part.text === 'string' ? part.text : typeof part.content === 'string' ? part.content : '';
    return '';
  };
  if (input.length === 1) return text(input[0]?.content ?? input[0]);
  return input.map(m => `${m?.role === 'assistant' ? 'ASSISTANT' : 'USER'}:\n${text(m?.content ?? m)}`).join('\n\n');
}

export function parseJsonReply(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(raw); } catch {}
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) { try { return JSON.parse(raw.slice(start, end + 1)); } catch {} }
  throw new WorkBrainError('invalid_json', "The model's answer could not be read as JSON.");
}

export function matchConnector(serverName, tool, connectors) {
  const words = SERVER_MATCH[String(serverName || '').toLowerCase()] || [String(serverName || '').toLowerCase()];
  const usable = (connectors || []).filter(c => c && c.enabled !== false && (c.cachedTools || []).some(t => t.name === tool));
  const hay = c => `${c.id || ''} ${c.name || ''}`.toLowerCase();
  return usable.find(c => words.some(w => w && hay(c).includes(w))) || null;
}

export function createWorkBrain({ getStorageRoot, modelRouter, getApiKey, extensions, callWaveTool, waveReady, writeFileAtomic, anthropicDefaultModel,
  sync: syncDeps = {} }) {
  const brainRoot = () => path.join(getStorageRoot(), 'Work Brain');
  const dbRoot = () => path.join(brainRoot(), 'db');
  const locks = new Map();

  // One write at a time per document, so merges never race.
  async function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve();
    let release;
    const next = new Promise(r => { release = r; });
    locks.set(key, prev.then(() => next));
    await prev;
    try { return await fn(); } finally { release(); if (locks.get(key) === next) locks.delete(key); }
  }

  async function readDoc(file) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (error?.code === 'ENOENT') return undefined; throw error; }
  }
  async function writeDoc(file, data) {
    const body = JSON.stringify(data);
    if (body.length > MAX_DOC_BYTES) throw new WorkBrainError('too_large', 'That document is too large to save.');
    await writeFileAtomic(file, body, { mode: 0o600 });
  }

  // Every write to a graph bucket goes through here, so live sync sees each
  // changed item. Items that arrive from sync are written with track = false.
  async function commit(file, docPathText, before, after, track = true) {
    if (after === undefined) await fs.rm(file, { force: true });
    else await writeDoc(file, after);
    const m = /^graph\/([efilnt]-\d{4})$/.exec(docPathText || '');
    if (track && m && sync) await sync.track(diffBucket(m[1], before, after)).catch(() => {});
  }

  async function db(op, args) {
    if (op === 'list') {
      const dir = collectionDir(dbRoot(), args.collection);
      let names = [];
      try { names = await fs.readdir(dir); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
      const docs = [];
      for (const name of names.filter(n => n.endsWith('.json')).sort()) {
        const id = name.slice(0, -5); if (!SEGMENT.test(id)) continue;
        const data = await readDoc(path.join(dir, name)); if (data !== undefined) docs.push({ id, data });
      }
      return { docs };
    }
    const file = docPath(dbRoot(), args.path);
    if (op === 'get') { const data = await readDoc(file); return { exists: data !== undefined, data: data ?? null }; }
    return withLock(file, async () => {
      const cur = await readDoc(file);
      if (op === 'set') {
        // A map page that has not seen items synced into a bucket may "create"
        // that bucket again; merge so those items survive.
        const merge = cur !== undefined && /^graph\/[efilnt]-\d{4}$/.test(String(args.path));
        await commit(file, args.path, cur, merge ? deepMerge(cur, args.data || {}) : stripNulls(args.data || {}));
        return { ok: true };
      }
      if (op === 'update') {
        if (cur === undefined) throw new WorkBrainError('invalid_argument', 'That document does not exist yet.');
        await commit(file, args.path, cur, deepMerge(cur, args.data || {})); return { ok: true };
      }
      if (op === 'delete') { await commit(file, args.path, cur, undefined); return { ok: true }; }
      throw new WorkBrainError('bad_request', 'Unknown storage operation.');
    });
  }

  async function route() {
    const chosen = await modelRouter.routeFor('workBrain');
    if (chosen) return chosen;
    let key = '';
    try { key = String(await getApiKey('anthropic') || '').trim(); } catch {}
    if (key) return { provider: 'anthropic', model: anthropicDefaultModel || 'claude-opus-5' };
    throw new WorkBrainError('sampling_disabled', 'Pick a model for "Work brain" in Settings › AI Models, or save a Claude key.');
  }

  async function sample(args) {
    const prompt = messagesToPrompt(args.input);
    if (!prompt.trim()) throw new WorkBrainError('bad_request', 'Nothing to send to the model.');
    if (prompt.length > MAX_PROMPT_CHARS) throw new WorkBrainError('too_large', 'That request is too large for the model.');
    const r = await route();
    const system = args.json
      ? 'You are the reasoning engine of a work knowledge map. Reply with only one valid JSON object and nothing else: no markdown fences, no comments.'
      : 'You are the reasoning engine of a work knowledge map. Follow the instructions in the message exactly.';
    let text;
    try { text = await modelRouter.completeWithRoute(r, { system, prompt, maxTokens: Number(args.maxTokens) || 12000 }); }
    catch (error) { throw new WorkBrainError('model_error', String(error?.message || 'The model could not answer.').slice(0, 300)); }
    if (args.json) return { data: parseJsonReply(text) };
    return { text: String(text || ''), truncated: false };
  }

  async function mcp(args) {
    const server = String(args.server || ''), tool = String(args.tool || ''), input = args.input && typeof args.input === 'object' ? args.input : {};
    if (!/^[a-z0-9_.-]{1,80}$/i.test(tool)) throw new WorkBrainError('bad_request', 'That tool name is not allowed.');
    if (server.toLowerCase() === 'wave ai note taker' && callWaveTool && waveReady()) {
      const r = await callWaveTool(tool, input);
      if (!r?.ok) throw new WorkBrainError('tool_error', String(r?.message || 'Wave could not answer.').slice(0, 300));
      return { result: r.result ?? null };
    }
    const state = await extensions.readState();
    const connector = matchConnector(server, tool, state.connectors);
    if (!connector) throw new WorkBrainError('server_not_connected', `${server} is not connected in Jasper. Add it in Settings › Connectors & plugins.`);
    if (connector.transport === 'stdio') throw new WorkBrainError('not_allowed', `${connector.name} runs on this Mac, so the Work Brain can't call it. Use a web connector for ${server}.`);
    // The map reads whole lists and transcripts, so it asks for the long reply
    // instead of the short one the voice model gets. A reply that is still cut
    // off could not be read as data, so say so instead of showing nothing.
    const r = await extensions.callTool({ toolId: `${connector.id}/${tool}`, arguments: input, confirmed: true }, { maxOutputChars: MAX_TOOL_REPLY_CHARS });
    if (!r?.ok) throw new WorkBrainError('tool_error', String(r?.message || `${server} could not answer.`).slice(0, 300));
    if (r.trimmed) throw new WorkBrainError('tool_error', `${connector.name} sent more than the Work Brain can read at once.`);
    return { result: { content: [{ type: 'text', text: String(r.output || '') }] } };
  }

  async function save(args) {
    const name = String(args.filename || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim().slice(0, 160);
    const ext = (/\.([a-z0-9]+)$/i.exec(name) || [, ''])[1].toLowerCase();
    if (!name || !SAVE_EXT.has(ext)) throw new WorkBrainError('rejected_extension', 'That kind of file cannot be saved.');
    const data = typeof args.base64 === 'string' ? Buffer.from(args.base64, 'base64') : Buffer.from(String(args.text ?? ''), 'utf8');
    if (!data.length) throw new WorkBrainError('bad_request', 'The file is empty.');
    if (data.length > MAX_SAVE_BYTES) throw new WorkBrainError('too_large', 'That file is too large.');
    const dir = path.join(brainRoot(), 'Exports');
    await fs.mkdir(dir, { recursive: true });
    let file = path.join(dir, name), n = 1;
    while (await fs.stat(file).then(() => true, () => false)) file = path.join(dir, name.replace(/(\.[a-z0-9]+)$/i, ` (${n++})$1`));
    await writeFileAtomic(file, data);
    return { status: 'saved', path: file, name: path.basename(file) };
  }

  async function graph() {
    const { docs } = await db('list', { collection: 'graph' });
    return voice.loadGraph(docs);
  }

  async function complete(system, prompt, maxTokens) {
    const r = await route();
    try { return String(await modelRouter.completeWithRoute(r, { system, prompt, maxTokens }) || '').trim(); }
    catch (error) { throw new WorkBrainError('model_error', String(error?.message || 'The model could not answer.').slice(0, 300)); }
  }

  // Adds items to a bucket document, creating it if needed. Never replaces items.
  async function addItems(write, track = true) {
    const file = docPath(dbRoot(), `graph/${write.id}`);
    await withLock(file, async () => {
      const cur = await readDoc(file);
      const next = cur === undefined ? { kind: write.kind, items: stripNulls(write.items) } : deepMerge(cur, { items: write.items });
      await commit(file, `graph/${write.id}`, cur, next, track);
    });
  }

  async function touchMeta() {
    const meta = docPath(dbRoot(), 'graph/meta');
    await withLock(meta, () => writeDoc(meta, { updated: Date.now() }));
  }

  // ---------------------------------------------------------------- live sync
  const d1 = syncDeps.getToken ? createD1Client({ getToken: syncDeps.getToken, fetchImpl: syncDeps.fetchImpl }) : null;
  const sync = d1 ? createBrainSync({
    d1,
    origin: syncDeps.origin || 'jasper',
    isPaused: syncDeps.isPaused || (() => false),
    store: {
      listGraph: async () => (await db('list', { collection: 'graph' })).docs,
      readState: async () => readDoc(syncStateFile(brainRoot())).catch(() => undefined),
      writeState: async st => { const f = syncStateFile(brainRoot()); await withLock(f, () => writeDoc(f, st)); },
      applyItems: async changes => {
        const { writes, applied } = placeItems((await db('list', { collection: 'graph' })).docs, changes);
        for (const w of writes) await addItems(w, false);
        if (applied) await touchMeta();
        return applied;
      },
    },
  }) : null;

  async function syncConfigured() {
    try { return Boolean(String(await syncDeps.getToken() || '').trim()); } catch { return false; }
  }

  // Live sync is opt-in: hidden unless JASPER_WORK_BRAIN_SYNC=1, or a token is already saved.
  const syncEnabled = () => Boolean(syncDeps.enabled && syncDeps.enabled());

  async function syncOp(name, args) {
    if (!sync) throw new WorkBrainError('not_available', 'Live sync is not available in this build.');
    const configured = await syncConfigured();
    if (name === 'status') return { ok: true, available: syncEnabled() || configured, ...(await sync.status(configured)) };
    if (name === 'connect' && !syncEnabled()) throw new WorkBrainError('not_available', 'Live sync is turned off. Start Jasper with JASPER_WORK_BRAIN_SYNC=1 to use it.');
    if (name === 'now') {
      if (!(await syncConfigured())) throw new WorkBrainError('not_configured', 'Add a Cloudflare token first.');
      const r = await sync.run().catch(e => { throw new WorkBrainError(e.code || 'sync_failed', e.message); });
      return { ok: true, ...r };
    }
    if (name === 'connect') {
      const token = String(args.token || '').trim();
      if (!/^[A-Za-z0-9_-]{30,200}$/.test(token)) throw new WorkBrainError('bad_request', 'That does not look like a Cloudflare API token.');
      await syncDeps.saveToken(token);
      d1.reset();
      try {
        await d1.query(SQL_SCHEMA);
      } catch (e) {
        await syncDeps.deleteToken().catch(() => {});
        throw new WorkBrainError(e.code || 'sync_failed', e.message);
      }
      sync.start();
      const r = await sync.run().catch(e => ({ error: e.message }));
      return { ok: true, ...(r.error ? { warning: r.error } : r) };
    }
    if (name === 'disconnect') {
      sync.stop();
      await sync.forget();
      await syncDeps.deleteToken();
      d1.reset();
      return { ok: true };
    }
    throw new WorkBrainError('bad_request', 'Unknown sync request.');
  }

  async function startSync() {
    if (sync && await syncConfigured()) sync.start();
  }

  async function voiceOp(name, args) {
    const g = await graph();
    if (name === 'ask') return voice.ask(g, args.question, complete);
    if (name === 'todos') return voice.todos(g, args);
    if (name === 'find') return voice.find(g, String(args.query || ''));
    if (name === 'prep') return voice.prep(g, args, complete);
    if (name === 'remember') {
      const text = String(args.text || '').trim();
      if (!text) throw new WorkBrainError('bad_request', 'What should I remember?');
      const plan = parseJsonReply(await complete(voice.REMEMBER_RULES, voice.rememberPrompt(g, text), 2000));
      const { writes, summary, added } = voice.planRemember(g, plan);
      for (const w of writes) await addItems(w);
      if (writes.length) await touchMeta();
      return { ok: true, summary, added, changed: writes.length > 0 };
    }
    throw new WorkBrainError('bad_request', 'Unknown Work Brain request.');
  }

  async function handle(payload = {}) {
    const op = String(payload.op || '');
    const args = payload.args && typeof payload.args === 'object' ? payload.args : {};
    try {
      if (op.startsWith('db.')) return { ok: true, ...(await db(op.slice(3), args)) };
      if (op === 'sample') return { ok: true, ...(await sample(args)) };
      if (op === 'mcp') return { ok: true, ...(await mcp(args)) };
      if (op === 'save') return { ok: true, ...(await save(args)) };
      if (op.startsWith('voice.')) return { ok: true, ...(await voiceOp(op.slice(6), args)) };
      if (op.startsWith('sync.')) return await syncOp(op.slice(5), args);
      if (op === 'status') {
        let model = null; try { model = await route(); } catch {}
        return { ok: true, root: brainRoot(), model: model ? `${model.provider} · ${model.model}` : null, wave: Boolean(waveReady && waveReady()) };
      }
      throw new WorkBrainError('bad_request', 'Unknown Work Brain request.');
    } catch (error) {
      return { ok: false, code: error?.code || 'error', message: String(error?.message || 'The Work Brain request failed.').slice(0, 400) };
    }
  }

  return { handle, brainRoot, startSync };
}
