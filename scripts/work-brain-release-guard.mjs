// Keeps the owner's Work Brain out of release builds and the public source copy.
//
// On the Mac that builds a release or exports the public copy, this reads the
// local Work Brain (people, organisations, projects, ideas, meetings, facts and
// to-dos) and finds any of those phrases in the files about to ship. Platforms,
// features, relationship labels, single words and all-lowercase phrases are left
// out: they are ordinary vocabulary that Jasper's own code also uses. Findings
// print a masked hint, never the phrase. A Mac without a Work Brain (such as a
// CI runner) finds nothing.
//
//   node scripts/work-brain-release-guard.mjs <folder> [<folder>…]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GRAPH = ['Work Brain', 'db', 'graph'];
// Public product names and generic labels a Work Brain may also hold.
const ALLOW = new Set(['google cloud', 'chief of staff', 'microsoft teams', 'jasper alpha', 'work brain']);
const GENERIC = /^speaker \d+$/i;
const MAX_FILE = 2 * 1024 * 1024;

const expandHome = (value, home) => {
  const raw = String(value || '').trim();
  if (raw === '~') return home;
  return raw.startsWith('~/') ? path.join(home, raw.slice(2)) : raw;
};

const readJson = file => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
};

/** Every place this Mac may keep a Work Brain: app storage, the standalone default, env overrides and a moved vault. */
export function defaultWorkBrainRoots(env = process.env, home = os.homedir()) {
  const storage = [
    path.join(home, 'Library', 'Application Support', 'Jasper Alpha', 'storage'),
    path.join(home, 'Documents', 'JASPER'),
    env.JASPER_MEMORY_ROOT, env.JASPER_OBSIDIAN_VAULT, env.JASPER_PACKAGED_STORAGE_ROOT,
  ];
  for (const dir of [expandHome(env.JASPER_APP_CONFIG_DIR || '~/.jasper', home), path.join(home, 'Library', 'Application Support', 'Jasper Alpha')]) {
    const config = readJson(path.join(dir, 'config.json'));
    if (config && typeof config.storageRoot === 'string') storage.push(config.storageRoot);
  }
  const roots = storage.filter(Boolean).map(root => path.join(path.resolve(expandHome(root, home)), ...GRAPH));
  return [...new Set(roots)];
}

const keep = (phrases, value, minWords) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (text.length < 6 || text.split(' ').length < minWords || !/[A-Z]/.test(text)) return;
  if (GENERIC.test(text) || ALLOW.has(text.toLowerCase())) return;
  phrases.add(text);
};

/** The owner's private Work Brain phrases, from every Work Brain folder that exists. */
export function loadWorkBrainPhrases({ roots = defaultWorkBrainRoots() } = {}) {
  const phrases = new Set();
  const found = [];
  for (const root of roots) {
    let names;
    try { names = fs.readdirSync(root); } catch { continue; }
    found.push(root);
    for (const name of names) {
      const kind = /^([nftil])-\d+\.json$/.exec(name)?.[1];
      if (!kind) continue;
      const items = readJson(path.join(root, name))?.items;
      if (!items || typeof items !== 'object') continue;
      for (const item of Object.values(items)) {
        if (!item || typeof item !== 'object') continue;
        if (kind === 'n') {
          if (['person', 'org', 'project'].includes(item.type)) {
            keep(phrases, item.label, 2);
            for (const alias of Array.isArray(item.aliases) ? item.aliases : []) keep(phrases, alias, 2);
          } else if (['idea', 'source'].includes(item.type)) keep(phrases, item.label, 3);
        } else if (kind === 'i') { keep(phrases, item.title, 2); keep(phrases, item.text, 3); }
        else if (kind !== 'l') keep(phrases, item.text, 3);
      }
    }
  }
  return { phrases, roots: found };
}

const firstWord = phrase => {
  const match = /[A-Za-z0-9]+/.exec(phrase);
  return match ? { word: match[0], offset: match.index } : null;
};
const mask = phrase => phrase.split(' ').map(word => (word.match(/[A-Za-z0-9]/) || ['?'])[0] + '…').join(' ') + ` (${phrase.length} characters)`;

/** A scanner returning a masked hint for each Work Brain phrase found in a text. */
export function createWorkBrainScanner(phrases) {
  const byWord = new Map();
  for (const phrase of phrases) {
    const first = firstWord(phrase);
    if (!first) continue;
    if (!byWord.has(first.word)) byWord.set(first.word, []);
    byWord.get(first.word).push({ phrase, offset: first.offset });
  }
  return text => {
    if (!byWord.size || !text) return [];
    const hits = new Set();
    const words = /[A-Za-z0-9]+/g;
    let match;
    while ((match = words.exec(text))) {
      const candidates = byWord.get(match[0]);
      if (!candidates) continue;
      for (const { phrase, offset } of candidates) {
        const start = match.index - offset;
        if (start < 0 || !text.startsWith(phrase, start)) continue;
        const after = text.charAt(start + phrase.length);
        if (/[A-Za-z0-9]/.test(phrase.at(-1)) && /[A-Za-z0-9]/.test(after)) continue;
        hits.add(mask(phrase));
      }
    }
    return [...hits];
  };
}

/** Licence texts carry the copyright holder's name by design. */
export const isWorkBrainExempt = relativePath => /^LICENSES?([.-]|$)/i.test(path.basename(String(relativePath)));

function listFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { phrases, roots } = loadWorkBrainPhrases();
  if (!roots.length) { console.log('No Work Brain on this Mac; nothing to check against.'); process.exit(0); }
  console.log(`Checking against ${phrases.size} Work Brain phrases from ${roots.length} folder(s).`);
  const scan = createWorkBrainScanner(phrases);
  let failures = 0;
  for (const target of process.argv.slice(2)) {
    for (const file of listFiles(path.resolve(target))) {
      const relative = path.relative(target, file);
      if (isWorkBrainExempt(relative) || fs.statSync(file).size > MAX_FILE) continue;
      const hints = scan(fs.readFileSync(file, 'utf8'));
      if (hints.length) { failures += 1; console.error(`Work Brain content in ${relative}: ${hints.join(', ')}`); }
    }
  }
  if (failures) { console.error(`${failures} file(s) contain Work Brain content.`); process.exit(1); }
  console.log('No Work Brain content found.');
}
