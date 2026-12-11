// Deletion runs only during startup, under lifetime store ownership, before any
// provider/store/worker is initialized. Requests contain IDs, never caller paths.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { appConfigPath, loadAppConfig, saveAppConfig } from './memory/storageConfig.mjs';

export const DELETE_PHRASE = 'PERMANENTLY DELETE JASPER DATA';

export function deletionTargets({ storageRoot, runtimeRoot }) {
  const runtime = path.join(runtimeRoot, '.jasper-autonomy');
  return [
    { id: 'provider_credentials', label: 'Saved AI provider credentials', description: 'Delete keys and settings from Jasper’s current credential store. macOS Keychain entries belong to this macOS user and are shared across Jasper profiles; removing them also disconnects those profiles. Credentials in other stores, environment variables or other apps remain.', paths: ['provider-credentials.json', 'provider-settings.json', 'model-routes.json', 'ui-settings.json'].map(name => path.join(runtime, name)) },
    { id: 'gmail_tokens', label: 'Local Gmail tokens and cache', description: 'Delete Jasper’s local Gmail connection files. Revoke the Google grant separately in your Google account.', paths: [path.join(storageRoot, '.jasper', 'email-command-center')] },
    { id: 'private_records', label: 'Private record indexes and pairing state', description: 'Delete the private .jasper store, including Gmail tokens, indexes, connector retry queues and pairing records. Also remove saved external memory connections and their access keys from the retained configuration file. Shared Markdown, documents and source folders remain and may still be found by memory search.', paths: [path.join(storageRoot, '.jasper')] },
    { id: 'runtime_state', label: 'Jobs, logs and diagnostics', description: 'Delete Jasper jobs, snapshots, logs, screenshots, policies, proactive watch and Habit Coach settings and history, diagnostics, the OpenAI safety identifier and generated helper caches. Saved provider credentials are a separate choice.', paths: ['jobs', 'snapshots', 'logs', 'jobs.json', 'workflow-jobs.json', 'notifications.json', 'proactive-watch.json', 'habit-coach.json', 'competitive-expansion', 'screenshots', 'openai-realtime-safety-id', 'swift-module-cache', 'gesture-pointer-helper'].map(name => path.join(runtime, name)) },
    { id: 'memory_connectors', label: 'Saved external memory connections', description: 'Remove saved connector configuration and keys, and cancel queued mirrors. Remote copies and environment credentials remain.', paths: [path.join(storageRoot, '.jasper', 'connector-mirror-queue.json')] },
    { id: 'generated_apps', label: 'Generated apps folder', description: 'Delete everything in Jasper’s generated-apps folder, including files added to those apps. Shared project folders elsewhere remain.', paths: [path.join(runtimeRoot, 'generated-apps')] },
    { id: 'offboarding_archives', label: 'Recognized offboarding archives', description: 'Delete data listed by valid Jasper reset manifests, including archived Gmail tokens. Unrecognized archives and files added outside the manifest remain.', paths: [] },
  ].map(target => ({ ...target, defaultSelected: false }));
}

const inside = (root, child) => {
  const relative = path.relative(root, child);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
};

async function statIfPresent(file) {
  try { return await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// Resolve existing ancestors, so a later symlink cannot silently redirect a
// missing archive root. Symlinked configured roots are supported by identity;
// symlinks beneath those roots are never followed for deletion.
async function canonical(file) {
  try { return await fs.realpath(path.resolve(file)); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(path.resolve(file));
    if (parent === path.resolve(file)) throw error;
    return path.join(await canonical(parent), path.basename(file));
  }
}

async function identities(roots) {
  return Object.fromEntries(await Promise.all(Object.entries(roots).map(async ([key, value]) => [key, await canonical(value)])));
}

export async function assertDeletionPath(root, candidate, protectedRoots = []) {
  if (candidate === root || !inside(root, candidate)) throw new Error('Deletion path is outside its approved boundary.');
  if (protectedRoots.some(protectedRoot => inside(candidate, protectedRoot))) throw new Error('Deletion would include a configured root or ownership boundary.');
  let current = root;
  for (const segment of path.relative(root, candidate).split(path.sep)) {
    current = path.join(current, segment);
    const stat = await statIfPresent(current);
    if (stat?.isSymbolicLink()) throw new Error('Deletion refuses a symlink in an approved path.');
    if (!stat) break;
  }
}

async function assertTreeSafe(file) {
  const stat = await statIfPresent(file);
  if (!stat) return;
  if (stat.isSymbolicLink()) throw new Error('Deletion refuses symlinked data; remove or relocate the link first.');
  if (!stat.isDirectory() && !stat.isFile()) throw new Error('Deletion refuses special files.');
  if (!stat.isDirectory()) return;
  for (const entry of await fs.readdir(file)) {
    if (entry === '.jasper-agent-owner.lock') throw new Error('Deletion found an active or unrecovered ownership lock.');
    await assertTreeSafe(path.join(file, entry));
  }
}

const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const archiveName = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

// Old reset manifests are the only archive ownership evidence. Do not erase
// the archive root, unknown children, or paths injected outside that archive.
async function recognizedArchives(roots) {
  const archives = [];
  const rootStat = await statIfPresent(roots.archiveRoot);
  if (!rootStat) return archives;
  if (!rootStat.isDirectory()) throw new Error('The archive root is not a directory.');
  for (const entry of await fs.readdir(roots.archiveRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !archiveName.test(entry.name)) continue;
    const directory = path.join(roots.archiveRoot, entry.name);
    const manifestPath = path.join(directory, 'RESET_MANIFEST.json');
    const manifestStat = await statIfPresent(manifestPath);
    if (!manifestStat?.isFile() || manifestStat.size > 1024 * 1024) continue;
    let manifest, raw;
    try { raw = await fs.readFile(manifestPath, 'utf8'); manifest = JSON.parse(raw); } catch { continue; }
    if (!Array.isArray(manifest.archived) || !Array.isArray(manifest.selectedTargets)) continue;
    const files = [];
    let valid = true;
    for (const item of manifest.archived) {
      if (item.skipped && !item.archivedTo) continue;
      if (typeof item.archivedTo !== 'string' || !manifest.selectedTargets.includes(item.targetId)) { valid = false; break; }
      // Paths in older manifests may use a symlink alias for the archive root.
      const archiveMarker = `${path.sep}${entry.name}${path.sep}`;
      const markerIndex = item.archivedTo.indexOf(archiveMarker);
      if (markerIndex < 0 || await canonical(item.archivedTo.slice(0, markerIndex)) !== roots.archiveRoot) { valid = false; break; }
      const relative = item.archivedTo.slice(markerIndex + archiveMarker.length);
      const candidate = path.join(directory, relative);
      const storageOrRuntime = /^(storage|runtime)[/\\]/.test(relative);
      // PR71 also archives the one app config file. Accept that exact entry,
      // including older 'other/config.json' manifests, never arbitrary other/.
      const appConfig = item.targetId === 'app_configuration'
        && /^(configuration|other)[/\\]config(?:-\d+)?\.json$/.test(relative)
        && typeof item.path === 'string' && await canonical(item.path) === path.join(roots.configRoot, 'config.json');
      if ((!storageOrRuntime && !appConfig) || relative.split(/[/\\]/).includes('..') || !inside(directory, candidate) || candidate === directory) { valid = false; break; }
      files.push(candidate);
    }
    if (valid) archives.push({ manifestPath, digest: digest(raw), files });
  }
  return archives;
}

function selectedDefinitions(ids, roots) {
  const definitions = deletionTargets(roots);
  if (!Array.isArray(ids) || !ids.length || ids.some(id => !definitions.some(target => target.id === id))) throw new Error('Choose valid data groups to delete.');
  return definitions.filter(target => ids.includes(target.id));
}

async function planPaths(ids, roots, archives) {
  const definitions = selectedDefinitions(ids, roots);
  const entries = definitions.flatMap(target => target.paths.map(file => ({ file, root: inside(roots.storageRoot, file) ? roots.storageRoot : roots.runtimeRoot })));
  if (ids.includes('offboarding_archives')) {
    for (const archive of archives) for (const file of [...archive.files, archive.manifestPath]) entries.push({ file, root: roots.archiveRoot });
  }
  const protectedRoots = Object.values(roots);
  for (const { file, root } of entries) {
    await assertDeletionPath(root, file, protectedRoots);
    await assertTreeSafe(file);
  }
  // Selecting both Gmail and private records must not double-delete descendants.
  return entries.filter((entry, index) => !entries.some((other, otherIndex) => otherIndex !== index && inside(other.file, entry.file) && (other.file !== entry.file || otherIndex < index)));
}

export function createOffboardingDeletion({ roots, env = process.env, deleteProviderCredentials = async () => {} }) {
  let running = false;
  async function exclusive(operation) {
    if (running) throw new Error('Another offboarding change is in progress.');
    running = true;
    try { return await operation(); } finally { running = false; }
  }
  // Sync the atomic config replacement before crossing an irreversible boundary.
  async function persist(patch) {
    await saveAppConfig(patch, env);
    for (const file of [appConfigPath(env), path.dirname(appConfigPath(env))]) {
      const handle = await fs.open(file, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
    }
  }
  return {
    async preview() {
      const canonicalRoots = await identities(roots);
      const archives = await recognizedArchives(canonicalRoots);
      return deletionTargets(canonicalRoots).map(target => target.id === 'offboarding_archives'
        ? { ...target, archiveCount: archives.length, paths: archives.flatMap(archive => [...archive.files, archive.manifestPath]) }
        : target);
    },
    async status() {
      const config = await loadAppConfig(env);
      return { pending: config.pendingDataDeletion || null, lastResult: config.lastDataDeletion || null };
    },
    stage(args) {
      return exclusive(async () => {
        if (args.confirmed !== true || args.confirmationText !== DELETE_PHRASE) return { ok: false, status: 'confirmation_required', message: `Type ${DELETE_PHRASE} to request permanent deletion.` };
        const config = await loadAppConfig(env);
        if (config.pendingStorageSwitch) throw new Error('Finish or cancel the pending memory storage move before scheduling deletion.');
        if (config.pendingDataDeletion) throw new Error('A deletion is already pending. Cancel it before changing the selection.');
        const canonicalRoots = await identities(roots);
        const targets = selectedDefinitions(args.targets, canonicalRoots).map(target => target.id);
        const archives = targets.includes('offboarding_archives') ? await recognizedArchives(canonicalRoots) : [];
        await planPaths(targets, canonicalRoots, archives);
        const request = { version: 1, requestId: crypto.randomUUID(), requestedAt: new Date().toISOString(), roots: canonicalRoots, targets, archives };
        await saveAppConfig({ pendingDataDeletion: request }, env);
        return { ok: true, status: 'deletion_pending', restartRequired: true, deletionRequestId: request.requestId, message: 'Deletion is scheduled, not complete. Quit Jasper and restart its local agent, then reopen this panel to verify completion. Selected data written before that restart is included. You can cancel before restart.' };
      });
    },
    cancel(args) {
      return exclusive(async () => {
        const config = await loadAppConfig(env);
        if (config.pendingDataDeletion?.requestId !== args.requestId) throw new Error('The pending deletion changed. Refresh before cancelling.');
        const progress = config.pendingDataDeletion.progress || null;
        const message = progress
          ? 'Remaining deletion cancelled. Earlier steps may already have removed data or credentials; cancellation cannot restore them. Review the retained progress receipt before using the remaining data.'
          : 'Pending deletion cancelled. No data was deleted by this request.';
        await persist({ pendingDataDeletion: null, ...(progress ? { lastDataDeletion: { requestId: args.requestId, cancelledAt: new Date().toISOString(), progress, message } } : {}) });
        return { ok: true, status: 'deletion_cancelled', partiallyApplied: Boolean(progress), message };
      });
    },
    // Caller owns config, runtime and vault. Prevalidation failures permit only
    // inventory/cancellation recovery. Interrupted attempts expose cancel-only recovery and retain the progress receipt.
    async applyAtStartup({ claimArchive }) {
      const config = await loadAppConfig(env);
      const request = config.pendingDataDeletion;
      if (!request) return null;
      let progress = request.progress || null;
      try {
        if (progress) throw new Error('Deletion was interrupted after an irreversible step was scheduled. Inspect pendingDataDeletion.progress in the app configuration and restore or reconcile the remaining data before restarting.');
        if (config.pendingStorageSwitch) throw new Error('Pending deletion conflicts with a memory storage move. Cancel deletion before continuing.');
        const canonicalRoots = await identities(roots);
        if (request.version !== 1 || !request.requestId || JSON.stringify(canonicalRoots) !== JSON.stringify(request.roots)) throw new Error('Deletion roots changed. Startup stopped without applying this request.');
        selectedDefinitions(request.targets, canonicalRoots);
        if (!Array.isArray(request.archives) || (!request.targets.includes('offboarding_archives') && request.archives.length)) throw new Error('Invalid deletion archive selection.');
        if (request.targets.includes('offboarding_archives')) {
          // The archive lock stays for this agent lifetime, excluding another
          // cooperating Jasper instance from changing an archive during deletion.
          await claimArchive(canonicalRoots.archiveRoot);
          const known = await recognizedArchives(canonicalRoots);
          for (const archive of request.archives) {
            const match = known.find(item => item.manifestPath === archive.manifestPath && item.digest === archive.digest);
            if (!match || JSON.stringify(match.files) !== JSON.stringify(archive.files)) throw new Error('An approved archive changed or is no longer valid. Startup stopped.');
          }
        }
        const entries = await planPaths(request.targets, canonicalRoots, request.archives);
        async function step(label, operation) {
          progress = { startedAt: progress?.startedAt || new Date().toISOString(), completed: progress?.completed || [], attempting: label };
          await persist({ pendingDataDeletion: { ...request, progress } });
          await operation();
          progress = { ...progress, completed: [...progress.completed, label], attempting: null };
          await persist({ pendingDataDeletion: { ...request, progress } });
        }
        for (const { file, root } of entries) {
          await assertDeletionPath(root, file, Object.values(canonicalRoots));
          await assertTreeSafe(file);
          await step(file, () => fs.rm(file, { recursive: true, force: true }));
        }
        // Credential and connector configuration changes follow file removal;
        // all effects are preceded by a synced progress intent, including partial
        // Keychain loops and failures while saving the final receipt.
        if (request.targets.includes('provider_credentials')) await step('provider_credentials', deleteProviderCredentials);
        if (request.targets.some(id => ['memory_connectors', 'private_records'].includes(id))) {
          await step('memory_connectors', () => saveAppConfig({ memoryConnectors: [] }, env));
        }
        const result = { requestId: request.requestId, completedAt: new Date().toISOString(), targets: request.targets, deletedPaths: entries.map(entry => entry.file), message: 'Selected local data was permanently deleted. Shared vault files, exports, other apps, remote provider data and backups were not deleted. This is file deletion, not a secure disk erase.' };
        await persist({ pendingDataDeletion: null, lastDataDeletion: result });
        return result;
      } catch (error) {
        error.offboardingPartial = Boolean(progress);
        error.originalCode = error.code || null;
        error.code = progress ? 'OFFBOARDING_PARTIAL' : 'OFFBOARDING_PREVALIDATION';
        throw error;
      }
    },
  };
}
