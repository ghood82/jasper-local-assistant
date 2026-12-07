// Work Brain, by voice.
//
// Lets Jasper's voice use the Work Brain without the map being open: answer a
// work question from the map, remember something new, list work to-dos and
// prepare for a meeting. It reads and writes the same documents the map page
// keeps in <storage root>/Work Brain/db/graph, in the same shapes the map
// writes, so the map shows the changes the next time it loads.
//
// Storage shape (written by the map page):
//   graph/n-0001 { kind: 'n', items: { <id>: neuron } }   neurons (people, projects...)
//   graph/e-0001 edges, graph/f-0001 facts, graph/t-0001 to-dos,
//   graph/l-0001 links, graph/i-0001 ideas, graph/meta { updated }

export const NEURON_TYPES = ['person', 'project', 'feature', 'idea', 'platform', 'org', 'source'];
const TYPE_WORD = { person: 'person', project: 'project', feature: 'feature', idea: 'idea', platform: 'tool', org: 'organization', source: 'source' };
const FACT_KINDS = ['fact', 'decision', 'action', 'status', 'risk', 'question', 'conflict'];
const BUCKET = /^([nefilt])-(\d{4})$/;
const MAX_BUCKET_BYTES = 100_000; // the map starts a new bucket at 110 KB
const MAX_CONTEXT = 60_000;
const DAY = 86_400_000;

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const norm = s => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const ymd = t => new Date(t).toISOString().slice(0, 10);

// ---------------------------------------------------------------- loading

export function loadGraph(docs) {
  const g = { nodes: new Map(), edges: new Map(), facts: new Map(), todos: new Map(), links: new Map(), ideas: new Map(), buckets: { n: [], e: [], f: [], i: [], l: [], t: [] } };
  const into = { n: g.nodes, e: g.edges, f: g.facts, t: g.todos, l: g.links, i: g.ideas };
  for (const d of docs || []) {
    const m = BUCKET.exec(d.id || '');
    if (!m) continue;
    const items = (d.data && d.data.items) || {};
    let bytes = 0;
    for (const [id, v] of Object.entries(items)) {
      if (!v || typeof v !== 'object') continue;
      bytes += JSON.stringify(v).length + 24;
      if (m[1] === 'n' && (!NEURON_TYPES.includes(v.type) || !v.label)) continue;
      into[m[1]].set(id, { id, ...v });
    }
    g.buckets[m[1]].push({ id: d.id, bytes });
  }
  for (const list of Object.values(g.buckets)) list.sort((a, b) => a.id.localeCompare(b.id));
  return g;
}

// ---------------------------------------------------------------- finding

function namesOf(n) { return [n.label, ...(Array.isArray(n.aliases) ? n.aliases : [])].map(norm).filter(x => x.length > 1); }

/** Neurons named in a piece of text, best match first. */
export function findNodes(g, text, limit = 8) {
  const hay = ` ${norm(text)} `;
  const words = new Set(hay.trim().split(' ').filter(w => w.length > 2));
  const scored = [];
  for (const n of g.nodes.values()) {
    if (n.type === 'source') continue;
    let score = 0;
    for (const name of namesOf(n)) {
      if (hay.includes(` ${name} `)) score = Math.max(score, 10 + name.length);
      else {
        const parts = name.split(' ').filter(w => w.length > 2);
        const hit = parts.filter(w => words.has(w)).length;
        if (hit && n.type === 'person' && parts[0] && words.has(parts[0])) score = Math.max(score, 8);
        else if (parts.length > 1 && hit >= Math.ceil(parts.length * 0.6)) score = Math.max(score, 4 + hit);
      }
    }
    if (score) scored.push({ n, score });
  }
  return scored.sort((a, b) => b.score - a.score || (b.n.at || 0) - (a.n.at || 0)).slice(0, limit).map(x => x.n);
}

/** The neuron with exactly this name or alias, if there is one. */
export function nodeByName(g, label, type) {
  const key = norm(label);
  if (!key) return null;
  let best = null;
  for (const n of g.nodes.values()) {
    if (!namesOf(n).includes(key)) continue;
    if (!type || n.type === type) return n;
    best = best || n;
  }
  return best;
}

const label = (g, id) => g.nodes.get(id)?.label || '';

function neighbours(g, id) {
  const out = [];
  for (const e of g.edges.values()) {
    if (e.s !== id && e.t !== id) continue;
    const other = g.nodes.get(e.s === id ? e.t : e.s);
    if (!other || other.type === 'source') continue;
    out.push({ e, other, outgoing: e.s === id });
  }
  return out;
}

function todoTouches(t, id) { return t.src === id || t.oid === id || (Array.isArray(t.nodes) && t.nodes.includes(id)); }

function openTodos(g, now = Date.now()) {
  const today = ymd(now);
  return [...g.todos.values()].filter(t => !t.done && t.text).sort((a, b) => {
    const ao = a.due && a.due < today ? 0 : a.due ? 1 : 2, bo = b.due && b.due < today ? 0 : b.due ? 1 : 2;
    return ao - bo || String(a.due || '9').localeCompare(String(b.due || '9')) || (b.at || 0) - (a.at || 0);
  });
}

function todoLine(g, t, today) {
  const owner = t.owner || label(g, t.oid);
  const due = t.due ? (t.due < today ? `overdue since ${t.due}` : `due ${t.due}`) : '';
  const about = (t.nodes || []).map(id => label(g, id)).filter(Boolean).slice(0, 3).join(', ');
  return `- ${clip(t.text, 200)}${owner ? ` (owner: ${owner})` : ''}${due ? ` [${due}]` : ''}${about ? ` {${about}}` : ''}${t.jira ? ` Jira ${t.jira}` : ''}`;
}

function describeNode(g, n, now, { facts = 14, links = 18, todos = 10 } = {}) {
  const today = ymd(now);
  const lines = [`## ${n.label} (${TYPE_WORD[n.type] || n.type})`];
  if (n.aliases?.length) lines.push(`Also called: ${n.aliases.slice(0, 6).join(', ')}`);
  if (n.about) lines.push(`About: ${clip(n.about, 600)}`);
  if (n.notes) lines.push(`Notes: ${clip(n.notes, 1500)}`);
  const fs = [...g.facts.values()].filter(f => f.n === n.id).sort((a, b) => (b.core ? 1 : 0) - (a.core ? 1 : 0) || (b.at || 0) - (a.at || 0)).slice(0, facts);
  for (const f of fs) lines.push(`- ${f.k && f.k !== 'fact' ? `${f.k}: ` : ''}${clip(f.text, 300)}${f.at ? ` (${ymd(f.at)})` : ''}`);
  const nb = neighbours(g, n.id).slice(0, links);
  if (nb.length) lines.push(`Connected to: ${nb.map(({ e, other, outgoing }) => `${outgoing ? '' : '← '}${e.label ? `${e.label} ` : ''}${other.label} (${TYPE_WORD[other.type] || other.type})`).join('; ')}`);
  const ts = openTodos(g, now).filter(t => todoTouches(t, n.id) || (n.type === 'person' && norm(t.owner) === norm(n.label))).slice(0, todos);
  if (ts.length) lines.push('Open to-dos:', ...ts.map(t => todoLine(g, t, today)));
  return lines.join('\n');
}

/** A compact, question-focused slice of the map for the model to answer from. */
export function buildContext(g, question, now = Date.now()) {
  const today = ymd(now);
  const hits = findNodes(g, question, 6);
  const parts = [];
  const counts = NEURON_TYPES.filter(t => t !== 'source').map(t => `${[...g.nodes.values()].filter(n => n.type === t).length} ${TYPE_WORD[t]}s`).join(', ');
  parts.push(`Today is ${today}. The map has ${counts}, ${g.edges.size} links and ${[...g.todos.values()].filter(t => !t.done).length} open to-dos.`);
  if (hits.length) {
    parts.push('# Neurons named in the question');
    for (const n of hits) parts.push(describeNode(g, n, now));
    const seen = new Set(hits.map(n => n.id));
    const near = [];
    for (const n of hits.slice(0, 3)) for (const { other } of neighbours(g, n.id)) if (!seen.has(other.id) && other.type !== 'source') { seen.add(other.id); near.push(other); }
    if (near.length) {
      parts.push('# Closely connected');
      for (const n of near.slice(0, 8)) parts.push(describeNode(g, n, now, { facts: 4, links: 6, todos: 3 }));
    }
  }
  const todos = openTodos(g, now).slice(0, 25);
  if (todos.length) parts.push('# Open to-dos (overdue first)', ...todos.map(t => todoLine(g, t, today)));
  const decisions = [...g.facts.values()].filter(f => f.k === 'decision' || f.k === 'risk' || f.k === 'status').sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 20);
  if (decisions.length) parts.push('# Recent decisions, status and risks', ...decisions.map(f => `- ${label(g, f.n) || 'General'} — ${f.k}: ${clip(f.text, 240)}${f.at ? ` (${ymd(f.at)})` : ''}`));
  const byType = t => [...g.nodes.values()].filter(n => n.type === t).sort((a, b) => (b.at || 0) - (a.at || 0)).map(n => n.label).slice(0, 80).join(', ');
  parts.push('# Everything on the map', `Projects: ${byType('project')}`, `Features: ${byType('feature')}`, `People: ${byType('person')}`, `Tools: ${byType('platform')}`, `Organizations: ${byType('org')}`, `Ideas: ${byType('idea')}`);
  let text = parts.join('\n\n');
  if (text.length > MAX_CONTEXT) text = `${text.slice(0, MAX_CONTEXT)}\n…`;
  return { text, hits };
}

// ---------------------------------------------------------------- answers

const SPEAK_RULES = 'You are Jasper, speaking out loud. Use only the Work Brain notes provided. If the notes do not cover it, say so in one sentence and suggest what to add. Keep it to two to four short sentences of plain speech: no lists, markdown, ids or brackets. Say dates like "November 20th".';

export async function ask(g, question, complete, now = Date.now()) {
  const q = clip(question, 1000);
  if (!q) return { ok: false, code: 'bad_request', message: 'What should I look up in the Work Brain?' };
  if (!g.nodes.size) return { ok: true, answer: 'Your Work Brain is empty. Restore a backup or import a meeting first.', matched: [] };
  const { text, hits } = buildContext(g, q, now);
  const answer = await complete(SPEAK_RULES, `Work Brain notes:\n\n${text}\n\nQuestion: ${q}`, 700);
  return { ok: true, answer: clip(answer, 1500), matched: hits.map(n => n.label) };
}

export function todos(g, { person = '', about = '', includeDone = false, limit = 10 } = {}, now = Date.now()) {
  const today = ymd(now);
  let list = includeDone ? [...g.todos.values()].filter(t => t.text) : openTodos(g, now);
  let who = null, topic = null;
  if (person) {
    who = nodeByName(g, person, 'person') || findNodes(g, person, 3).find(n => n.type === 'person') || null;
    const name = norm(who?.label || person), first = name.split(' ')[0];
    list = list.filter(t => (who && (t.oid === who.id)) || norm(t.owner) === name || (first && norm(t.owner).split(' ')[0] === first));
  }
  if (about) {
    topic = nodeByName(g, about) || findNodes(g, about, 1)[0] || null;
    list = topic ? list.filter(t => todoTouches(t, topic.id)) : list.filter(t => norm(t.text).includes(norm(about)));
  }
  const overdue = list.filter(t => !t.done && t.due && t.due < today).length;
  const shown = list.slice(0, Math.max(1, Math.min(25, Number(limit) || 10)));
  return {
    ok: true,
    total: list.length,
    overdue,
    person: who?.label || person || '',
    about: topic?.label || about || '',
    todos: shown.map(t => ({ text: clip(t.text, 200), owner: t.owner || label(g, t.oid) || '', due: t.due || '', overdue: Boolean(!t.done && t.due && t.due < today), done: Boolean(t.done), about: (t.nodes || []).map(id => label(g, id)).filter(Boolean).slice(0, 3), jira: t.jira || '' })),
  };
}

const PREP_RULES = 'You are Jasper, briefing the user out loud before a meeting. Use only the Work Brain notes. In four to six short spoken sentences: who is in it and their role, where the related work stands, open to-dos and anything overdue, recent decisions or risks, and one thing worth raising. Plain speech only: no lists, markdown, ids or brackets. If the notes have little on this meeting, say so and give what there is.';

export async function prep(g, { meeting = '', attendees = [], notes = '' } = {}, complete, now = Date.now()) {
  const names = (Array.isArray(attendees) ? attendees : String(attendees || '').split(/[,;\n]/)).map(x => clip(x, 120)).filter(Boolean).slice(0, 20);
  const seed = [meeting, notes, ...names].join(' . ');
  const found = new Map();
  for (const name of names) {
    const local = name.includes('@') ? name.split('@')[0].replace(/[._-]+/g, ' ') : name;
    const n = nodeByName(g, local, 'person') || findNodes(g, local, 2).find(x => x.type === 'person');
    if (n) found.set(n.id, n);
  }
  for (const n of findNodes(g, seed, 8)) found.set(n.id, n);
  if (!found.size) return { ok: true, brief: `I don't have anything in the Work Brain about ${meeting ? `"${clip(meeting, 80)}"` : 'that meeting'} yet.`, matched: [] };
  const people = [...found.values()].filter(n => n.type === 'person');
  const work = [...found.values()].filter(n => n.type !== 'person');
  // Projects the attendees are linked to, when the meeting title names none.
  if (!work.length) for (const p of people.slice(0, 4)) for (const { other } of neighbours(g, p.id)) if (['project', 'feature'].includes(other.type) && work.length < 4 && !work.some(w => w.id === other.id)) work.push(other);
  const text = [`Today is ${ymd(now)}. Meeting: ${clip(meeting, 200) || 'not named'}.${names.length ? ` Attendees: ${names.join(', ')}.` : ''}`,
    ...people.slice(0, 6).map(n => describeNode(g, n, now, { facts: 6, links: 8, todos: 6 })),
    ...work.slice(0, 4).map(n => describeNode(g, n, now, { facts: 10, links: 10, todos: 8 }))].join('\n\n').slice(0, MAX_CONTEXT);
  const brief = await complete(PREP_RULES, `Work Brain notes:\n\n${text}`, 800);
  return { ok: true, brief: clip(brief, 2000), matched: [...people, ...work].map(n => n.label) };
}

export function find(g, query) {
  const hits = findNodes(g, query, 5);
  return { ok: true, matches: hits.map(n => ({ label: n.label, type: TYPE_WORD[n.type] || n.type, about: clip(n.about, 160), links: neighbours(g, n.id).length })) };
}

// ---------------------------------------------------------------- remembering

const REMEMBER_RULES = `You turn something the user said about their work into additions to their Work Brain map.
Reply with one JSON object only:
{"neurons":[{"label":"","type":"person|project|feature|idea|platform|org","about":""}],
 "links":[{"from":"","to":"","label":""}],
 "facts":[{"about":"","text":"","kind":"fact|decision|action|status|risk|question"}],
 "todos":[{"text":"","owner":"","due":"YYYY-MM-DD or empty","about":[""]}],
 "summary":""}
Rules:
- Reuse the exact name of an existing neuron when the user means it. Only list a neuron under "neurons" if it is new.
- A feature is part of a project: link it to the project with label "part of".
- Short link labels such as "works on", "owns", "part of", "uses", "reports to".
- "about" in facts and to-dos names neurons (existing or new). Keep the user's meaning; do not invent details.
- "summary" is one short spoken sentence saying what you saved, like "Saved that Maya owns the risk score."`;

function pickBucket(g, kind, size) {
  const list = g.buckets[kind];
  const last = list[list.length - 1];
  if (last && last.bytes + size <= MAX_BUCKET_BYTES) return { id: last.id, fresh: false, ref: last };
  let max = 0; for (const b of list) max = Math.max(max, parseInt(b.id.slice(2), 10) || 0);
  const b = { id: `${kind}-${String(max + 1).padStart(4, '0')}`, bytes: 0 };
  list.push(b);
  return { id: b.id, fresh: true, ref: b };
}

/**
 * Works out what to add, then hands back the bucket writes to make.
 * `plan` is the model's JSON. Returns { writes: [{ id, kind, fresh, items }], summary, added }.
 */
export function planRemember(g, plan, now = Date.now()) {
  const created = new Map();
  const added = { neurons: [], links: 0, facts: 0, todos: 0 };
  const groups = new Map();
  const queue = (kind, id, body) => {
    const size = JSON.stringify(body).length + 24;
    const b = pickBucket(g, kind, size);
    b.ref.bytes += size;
    const key = b.id;
    if (!groups.has(key)) groups.set(key, { id: b.id, kind, fresh: b.fresh, items: {} });
    groups.get(key).items[id] = body;
  };
  const resolve = name => {
    const key = norm(name);
    if (!key) return null;
    return created.get(key) || nodeByName(g, name) || null;
  };
  const makeNode = (name, type, about) => {
    const lbl = clip(name, 120);
    if (!lbl) return null;
    const existing = resolve(lbl);
    if (existing) return existing;
    const t = NEURON_TYPES.includes(type) && type !== 'source' ? type : 'project';
    const id = uid('n');
    const node = { type: t, label: lbl, about: clip(about, 600), notes: '', aliases: [], origin: 'me', at: now, kind: '', file: '', ext: '', url: '', nv: 0, fj: '{"f":{},"fs":{},"alt":{}}', research: '', rat: 0, miss: [], filed: '', spk: '', ia: 0, ch: '', fp: '', imp: '' };
    queue('n', id, node);
    const rec = { id, ...node };
    created.set(norm(lbl), rec);
    g.nodes.set(id, rec);
    added.neurons.push(lbl);
    return rec;
  };

  for (const n of Array.isArray(plan?.neurons) ? plan.neurons.slice(0, 12) : []) makeNode(n?.label, n?.type, n?.about);

  const edgeKeys = new Set([...g.edges.values()].map(e => `${e.s}|${e.t}`));
  for (const l of Array.isArray(plan?.links) ? plan.links.slice(0, 20) : []) {
    const a = resolve(l?.from) || makeNode(l?.from, 'project', ''), b = resolve(l?.to) || makeNode(l?.to, 'project', '');
    if (!a || !b || a.id === b.id || edgeKeys.has(`${a.id}|${b.id}`) || edgeKeys.has(`${b.id}|${a.id}`)) continue;
    edgeKeys.add(`${a.id}|${b.id}`);
    queue('e', uid('e'), { s: a.id, t: b.id, label: clip(l?.label, 60), origin: 'me', src: '', why: 'You told Jasper.', at: now, conf: 'said', manual: false, moves: '' });
    added.links++;
  }

  const factKeys = new Set([...g.facts.values()].map(f => `${f.n}|${norm(f.text)}`));
  for (const f of Array.isArray(plan?.facts) ? plan.facts.slice(0, 20) : []) {
    const n = resolve(f?.about) || makeNode(f?.about, 'project', '');
    const text = clip(f?.text, 400);
    if (!n || !text || factKeys.has(`${n.id}|${norm(text)}`)) continue;
    factKeys.add(`${n.id}|${norm(text)}`);
    queue('f', uid('f'), { n: n.id, text, k: FACT_KINDS.includes(f?.kind) ? f.kind : 'fact', core: false, src: '', at: now, o: 'me', ad: now });
    added.facts++;
  }

  const todoKeys = new Set([...g.todos.values()].filter(t => !t.done).map(t => norm(t.text)));
  for (const t of Array.isArray(plan?.todos) ? plan.todos.slice(0, 12) : []) {
    const text = clip(t?.text, 300);
    if (!text || todoKeys.has(norm(text))) continue;
    todoKeys.add(norm(text));
    const owner = clip(t?.owner, 80);
    const ownerNode = owner ? (nodeByName(g, owner, 'person') || null) : null;
    const nodes = (Array.isArray(t?.about) ? t.about : []).map(x => resolve(x)).filter(Boolean).map(n => n.id).slice(0, 20);
    queue('t', uid('t'), { text, owner: ownerNode?.label || owner, oid: ownerNode?.id || '', due: /^\d{4}-\d{2}-\d{2}$/.test(t?.due || '') ? t.due : '', done: false, doneAt: 0, doneBy: '', nodes, src: '', at: now, o: 'me', jira: '' });
    added.todos++;
  }

  const total = added.neurons.length + added.links + added.facts + added.todos;
  const summary = total ? clip(plan?.summary, 300) || 'Saved that to your Work Brain.' : 'That was already in your Work Brain, so nothing new was saved.';
  return { writes: [...groups.values()], summary, added };
}

export function rememberPrompt(g, text, now = Date.now()) {
  const known = [...g.nodes.values()].filter(n => n.type !== 'source').sort((a, b) => (b.at || 0) - (a.at || 0)).slice(0, 500)
    .map(n => `${n.label} (${n.type})`).join('; ');
  const related = findNodes(g, text, 5).map(n => describeNode(g, n, now, { facts: 4, links: 8, todos: 0 })).join('\n\n');
  return `Today is ${ymd(now)}.\nExisting neurons: ${known || 'none yet'}\n\n${related ? `Closest matches:\n${related}\n\n` : ''}The user said: ${clip(text, 2000)}`;
}

export { REMEMBER_RULES, DAY };
