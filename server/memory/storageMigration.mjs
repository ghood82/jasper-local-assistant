// Vault moves happen before runtime stores or background writers are initialized.
// Staging a change never redirects the current agent's reads or writes.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  appConfigDir, loadAppConfig, saveAppConfig, resolveStorageRoot,
  validateStorageRootCandidate, appConfigRevision,
} from './storageConfig.mjs';

export const STORAGE_SWITCH_MODES = new Set(['migrate', 'adopt', 'fresh', 'reattach']);
const MANAGED_ENTRIES = [
  'Memories', 'Todos', 'Reminders', 'Meetings', 'Morning Briefings', 'Conversations',
  'Documents', 'Exports', 'Lifelog', 'sources', 'memory', 'chief-of-staff', '.jasper',
];
const PATH_FIELDS = new Set(['path', 'sourcePath', 'exportPath', 'audioPath', 'sourceTranscriptPath', 'transcriptPath', 'filePath']);

export function remapStoredPaths(value, oldRoot, newRoot, field = '') {
  if (typeof value === 'string') {
    if (!PATH_FIELDS.has(field)) return value;
    return value === oldRoot || value.startsWith(`${oldRoot}${path.sep}`)
      ? `${newRoot}${value.slice(oldRoot.length)}` : value;
  }
  if (Array.isArray(value)) return value.map(item => remapStoredPaths(item, oldRoot, newRoot, field));
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, remapStoredPaths(item, oldRoot, newRoot, key)]),
  );
  return value;
}

async function entriesAt(root) {
  try { return await fs.readdir(root); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

async function validateModeDestination(root, mode) {
  const entries = await entriesAt(root);
  if (mode === 'reattach') {
    const managed = await fs.lstat(path.join(root, '.jasper')).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!managed?.isDirectory()) throw new Error('Reattach requires an existing Jasper vault with a regular .jasper folder. Choose the retained vault path recorded by reset.');
  } else if (mode === 'adopt') {
    if (entries.some(entry => MANAGED_ENTRIES.includes(entry))) throw new Error('Adopt requires a folder without existing Jasper-managed folders (.jasper, memory, Memories, sources, etc.) so existing files cannot collide.');
  } else if (entries.some(entry => entry !== '.obsidian')) {
    throw new Error(`${mode} requires an empty destination (an Obsidian settings folder is allowed). Existing data will not be overwritten.`);
  }
}

function requireExternalConfig(env, ...roots) {
  const configRoot = path.resolve(appConfigDir(env));
  if (roots.some(root => {
    const relative = path.relative(path.resolve(root), configRoot);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
  })) throw new Error('JASPER_APP_CONFIG_DIR must stay outside both memory roots.');
}

export async function prepareStorageSwitch(args = {}, currentRoot, env = process.env) {
  const config = await loadAppConfig(env);
  const active = resolveStorageRoot(config, env);
  const revision = appConfigRevision(config);
  if (args.cancelPending === true) {
    if (!config.pendingStorageSwitch) return { ok: false, message: 'There is no pending memory change to cancel.' };
    return { ok: true, revision, args: { cancelPending: true }, preview: { currentRoot, root: config.pendingStorageSwitch.root, mode: 'cancel', message: 'Cancel the pending memory change. Keep using the current vault; preserve all destination files and ownership locks.' } };
  }
  const mode = String(args.mode || '').trim().toLowerCase();
  if (!STORAGE_SWITCH_MODES.has(mode)) return { ok: false, message: 'Choose migrate, adopt, fresh, or reattach.' };
  if (active.envOverride) return { ok: false, message: 'Memory storage is locked by an environment variable.' };
  if (currentRoot && currentRoot !== active.root) return { ok: false, message: 'Storage configuration changed. Restart the agent before scheduling another move.' };
  const validation = await validateStorageRootCandidate(args.root || args.path, currentRoot || active.root, { probe: false });
  if (!validation.ok) return validation;
  try { requireExternalConfig(env, active.root, validation.root); await validateModeDestination(validation.root, mode); } catch (error) { return { ok: false, message: error.message }; }
  const impact = {
    migrate: 'Copy existing Jasper-managed data to the new folder; the current vault is retained.',
    adopt: 'Create up to three Jasper-managed copies per Markdown note (up to 500 notes / 1500 copies), plus indexes. Original notes remain untouched.',
    fresh: 'Start with an empty vault. The current vault and all its memories remain at the current path.',
    reattach: 'Use the existing Jasper-managed vault in place. No migration, import, copying or deletion is performed; the current vault is retained. Existing ownership locks are never reclaimed.',
  }[mode];
  return { ok: true, revision, args: { root: validation.root, mode }, preview: { currentRoot: currentRoot || active.root, root: validation.root, mode, message: `${impact} Apply only on the next agent start; no automatic restart.` } };
}

export async function stageStorageSwitch({ root, mode, currentRoot, cancelPending = false, revision }, env = process.env) {
  const prepared = await prepareStorageSwitch({ root, mode, cancelPending }, currentRoot, env);
  if (!prepared.ok) return prepared;
  if (revision !== undefined && revision !== prepared.revision) return { ok: false, message: 'Storage configuration changed. Review and confirm the new details again.' };
  try {
    if (cancelPending) {
      await saveAppConfig({ pendingStorageSwitch: null }, env, { expectedRevision: prepared.revision });
      return { ok: true, restartRequired: false, pendingStorageSwitch: null, message: 'Pending memory change cancelled. Existing vaults and locks were preserved.' };
    }
    // Only a committed proposal creates/probes a destination, after mode checks.
    const validation = await validateStorageRootCandidate(prepared.args.root, prepared.preview.currentRoot, { probe: prepared.args.mode !== 'reattach' });
    if (!validation.ok) return validation;
    const pendingStorageSwitch = { root: validation.root, previousRoot: prepared.preview.currentRoot, mode: prepared.args.mode, requestedAt: new Date().toISOString() };
    await saveAppConfig({ pendingStorageSwitch }, env, { expectedRevision: prepared.revision });
    return { ok: true, restartRequired: true, pendingStorageSwitch, message: `Memory ${mode} to ${validation.root} is scheduled for the next agent start. Restart the local agent when ready; this running agent continues using ${pendingStorageSwitch.previousRoot}.` };
  } catch (error) { return { ok: false, message: error.message }; }
}

async function assertNoSymlinks(root) {
  const stat = await fs.lstat(root);
  if (stat.isSymbolicLink()) throw new Error('Memory migration does not follow symbolic links. Choose a vault containing regular files and directories.');
  if (stat.isDirectory()) for (const entry of await fs.readdir(root)) await assertNoSymlinks(path.join(root, entry));
}

async function remapFiles(directory, oldRoot, newRoot) {
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) { await remapFiles(file, oldRoot, newRoot); continue; }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith('.json')) {
      const raw = await fs.readFile(file, 'utf8');
      // A malformed durable index blocks migration instead of silently resetting it.
      const data = JSON.parse(raw);
      await fs.writeFile(file, `${JSON.stringify(remapStoredPaths(data, oldRoot, newRoot), null, 2)}\n`, { mode: 0o600 });
    } else if (entry.name.endsWith('.md')) {
      const raw = await fs.readFile(file, 'utf8');
      if (!raw.startsWith('---\n')) continue;
      const end = raw.indexOf('\n---', 4);
      if (end < 0) continue;
      const header = raw.slice(4, end).split('\n').map(line => {
        const colon = line.indexOf(':');
        if (colon < 0) return line;
        const field = line.slice(0, colon);
        const value = line.slice(colon + 1).trim();
        if (PATH_FIELDS.has(field)) {
          let parsed = value;
          try { parsed = JSON.parse(value); } catch { /* plain frontmatter string */ }
          return `${field}: ${JSON.stringify(remapStoredPaths(parsed, oldRoot, newRoot, field))}`;
        }
        if (field === 'relatedMemories') {
          try { return `${field}: ${JSON.stringify(remapStoredPaths(JSON.parse(value), oldRoot, newRoot))}`; } catch { return line; }
        }
        return line;
      }).join('\n');
      await fs.writeFile(file, `---\n${header}${raw.slice(end)}`);
    }
  }
}

async function prepareAdoptedNotes(root, staging) {
  const notes = [];
  async function walk(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error('Adopt does not follow symbolic links.');
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        if (notes.length >= 500 || (await fs.stat(file)).size > 1024 * 1024) throw new Error('Adopt supports up to 500 Markdown notes of 1 MiB each; split larger imports first.');
        notes.push(file);
      }
    }
  }
  await walk(root);
  const records = [];
  for (const file of notes) {
    const content = await fs.readFile(file, 'utf8');
    const relative = path.relative(root, file);
    const id = `imported-${createHash('sha256').update(relative).digest('hex').slice(0, 24)}`;
    const title = content.match(/^#\s+(.+)$/m)?.[1] || path.basename(file, '.md');
    const record = {
      id, type: 'memory', title, content, category: 'general', importance: 5,
      source: 'obsidian-import', sourceOriginalPath: file, createdAt: new Date().toISOString(),
      relatedMemoryIds: [], relatedMemories: [],
      sourcePath: path.join(root, 'sources', 'notes', `${id}.md`),
      exportPath: path.join(root, 'Memories', 'records', `${id}.md`),
      path: path.join(root, 'memory', 'general', `${id}.md`),
    };
    records.push(record);
    for (const [field, layer] of [['sourcePath', 'source'], ['exportPath', 'record'], ['path', 'wiki']]) {
      const destination = path.join(staging, path.relative(root, record[field]));
      await fs.mkdir(path.dirname(destination), { recursive: true });
      const metadata = Object.entries({ ...record, layer }).map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join('\n');
      await fs.writeFile(destination, `---\n${metadata}\n---\n# ${title}\n\n${content}\n`, { flag: 'wx', mode: 0o600 });
    }
  }
  await fs.mkdir(path.join(staging, '.jasper'), { recursive: true });
  await fs.writeFile(path.join(staging, '.jasper', 'memories.json'), `${JSON.stringify(records, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}

export async function applyPendingStorageSwitch(env = process.env, { claimDestination } = {}) {
  const config = await loadAppConfig(env);
  const active = resolveStorageRoot(config, env);
  const pending = config.pendingStorageSwitch;
  if (!pending || active.envOverride) return { applied: false };
  if (!STORAGE_SWITCH_MODES.has(pending.mode) || pending.previousRoot !== active.root) throw new Error('Pending memory move no longer matches the active vault. Re-stage the move.');
  const configRoot = appConfigDir(env);
  const lockPath = path.join(configRoot, 'storage-migration.lock');
  const lockedError = () => new Error(`Memory migration has an unrecovered lock: ${lockPath}. Stop every agent and supervisor using these stores, confirm no migration is still running, then manually remove only this lock. Preserve the old vault and partial destination; use a new empty destination before retrying.`);
  // Surface recovery even when a killed copy left a non-empty destination.
  try { await fs.lstat(lockPath); throw lockedError(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const validation = await validateStorageRootCandidate(pending.root, active.root, { probe: false });
  if (!validation.ok) throw new Error(validation.message);
  requireExternalConfig(env, active.root, validation.root);
  await validateModeDestination(validation.root, pending.mode);
  if (pending.mode === 'reattach') await assertNoSymlinks(validation.root);
  // The local agent holds this claim for its lifetime, along with the old root,
  // app config and runtime claims acquired before entering this function.
  await claimDestination?.(validation.root);
  const writable = await validateStorageRootCandidate(validation.root, active.root);
  if (!writable.ok) throw new Error(writable.message);
  await fs.mkdir(configRoot, { recursive: true });
  const lock = await fs.open(lockPath, 'wx', 0o600).catch(error => {
    if (error.code !== 'EEXIST') throw error;
    throw lockedError();
  });
  let staging;
  try {
    if (pending.mode === 'migrate') {
      staging = await fs.mkdtemp(path.join(configRoot, 'storage-migration-'));
      const existing = await entriesAt(active.root);
      for (const entry of MANAGED_ENTRIES.filter(name => existing.includes(name))) {
        const source = path.join(active.root, entry);
        await assertNoSymlinks(source);
        await fs.cp(source, path.join(staging, entry), { recursive: true, force: false, errorOnExist: true });
      }
      await remapFiles(staging, active.root, validation.root);
    } else if (pending.mode === 'adopt') {
      staging = await fs.mkdtemp(path.join(configRoot, 'storage-adopt-'));
      await prepareAdoptedNotes(validation.root, staging);
    }
    if (staging) {
      for (const entry of await fs.readdir(staging)) {
        await fs.cp(path.join(staging, entry), path.join(validation.root, entry), { recursive: true, force: false, errorOnExist: true });
      }
    }
    await saveAppConfig({ storageRoot: validation.root, pendingStorageSwitch: null }, env);
    if (staging) await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
    return { applied: true, mode: pending.mode, previousRoot: active.root, root: validation.root };
  } finally {
    await lock.close();
    await fs.unlink(lockPath);
    // A partial destination or staging copy is preserved on failure. The config
    // still points at the old root; never delete files to force a retry.
  }
}
