import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOffboardingDeletion, assertDeletionPath, DELETE_PHRASE } from '../server/offboardingDeletion.mjs';
import { loadAppConfig, saveAppConfig } from '../server/memory/storageConfig.mjs';

const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-delete-safety-')));
let count = 0;
async function fixture(test, options = {}) {
  const root = path.join(temp, String(++count));
  const roots = Object.fromEntries(['storageRoot', 'runtimeRoot', 'configRoot', 'archiveRoot'].map(key => [key, path.join(root, key)]));
  for (const directory of Object.values(roots)) await fs.mkdir(directory, { recursive: true });
  const env = { JASPER_APP_CONFIG_DIR: roots.configRoot };
  await saveAppConfig({ storageRoot: roots.storageRoot, unrelatedSetting: 'KEEP' }, env);
  const manager = createOffboardingDeletion({ roots, env, ...options });
  const privateFile = path.join(roots.storageRoot, '.jasper', 'todos.json');
  await fs.mkdir(path.dirname(privateFile));
  await fs.writeFile(privateFile, 'PRIVATE_SENTINEL');
  const stage = targets => manager.stage({ targets, confirmed: true, confirmationText: DELETE_PHRASE });
  await test({ root, roots, env, manager, privateFile, stage });
}
const apply = manager => manager.applyAtStartup({ claimArchive: async () => {} });
try {
  await fixture(async ({ manager, privateFile, stage }) => {
    assert.equal((await manager.stage({ confirmed: true, confirmationText: 'DELETE', targets: ['private_records'] })).ok, false);
    for (const targets of [[], ['../'], ['private_records', '/Users'], null]) await assert.rejects(() => stage(targets), /valid data/);
    assert.equal(await fs.readFile(privateFile, 'utf8'), 'PRIVATE_SENTINEL');
    const pending = await stage(['private_records']);
    await assert.rejects(() => manager.cancel({ requestId: 'stale' }), /changed/);
    await manager.cancel({ requestId: pending.deletionRequestId });
    assert.equal(await apply(manager), null);
    assert.equal(await fs.readFile(privateFile, 'utf8'), 'PRIVATE_SENTINEL');
  });
  await fixture(async ({ roots, manager, stage }) => {
    const runtime = path.join(roots.runtimeRoot, '.jasper-autonomy');
    await fs.mkdir(runtime);
    const history = path.join(runtime, 'proactive-watch.json');
    const coach = path.join(runtime, 'habit-coach.json');
    await fs.writeFile(coach, '{}');
    await fs.writeFile(history, JSON.stringify({ enabled: false }));
    await stage(['runtime_state']);
    await apply(manager);
    await assert.rejects(fs.access(history), { code: 'ENOENT' });
    await assert.rejects(fs.access(coach), { code: 'ENOENT' });
  });
  await fixture(async ({ roots, env, manager, privateFile, stage }) => {
    await saveAppConfig({ pendingStorageSwitch: { root: '/not-used' } }, env);
    await assert.rejects(() => stage(['private_records']), /storage move/);
    await saveAppConfig({ pendingStorageSwitch: null }, env);
    await stage(['private_records']);
    await saveAppConfig({ pendingStorageSwitch: { root: '/not-used' } }, env);
    await assert.rejects(() => apply(manager), /conflicts/);
    assert.equal(await fs.readFile(privateFile, 'utf8'), 'PRIVATE_SENTINEL');
    await saveAppConfig({ pendingStorageSwitch: null }, env);
    const drifted = createOffboardingDeletion({ env, roots: { ...roots, runtimeRoot: path.dirname(roots.runtimeRoot) } });
    await assert.rejects(() => apply(drifted), /roots changed/);
    assert.equal(await fs.readFile(privateFile, 'utf8'), 'PRIVATE_SENTINEL');
  });
  await fixture(async ({ roots, privateFile, stage }) => {
    const outside = path.join(roots.runtimeRoot, 'unrelated');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'keep'), 'UNRELATED');
    await fs.symlink(outside, path.join(roots.storageRoot, '.jasper', 'escape'));
    await assert.rejects(() => stage(['private_records']), /symlink/);
    assert.equal(await fs.readFile(privateFile, 'utf8'), 'PRIVATE_SENTINEL');
    assert.equal(await fs.readFile(path.join(outside, 'keep'), 'utf8'), 'UNRELATED');
    await assert.rejects(() => assertDeletionPath(roots.storageRoot, `${roots.storageRoot}-sibling/file`), /outside/);
    await assert.rejects(() => assertDeletionPath(roots.storageRoot, roots.storageRoot), /outside/);
  });
  await fixture(async ({ roots, privateFile, stage, manager }) => {
    await stage(['private_records']);
    await fs.mkdir(path.join(roots.storageRoot, '.jasper', '.jasper-agent-owner.lock'));
    await assert.rejects(() => apply(manager), /ownership lock/);
    assert.equal(await fs.readFile(privateFile, 'utf8'), 'PRIVATE_SENTINEL');
  });
  await fixture(async ({ roots, env }) => {
    const nestedConfig = path.join(roots.storageRoot, '.jasper', 'config');
    await fs.mkdir(nestedConfig);
    const nestedEnv = { ...env, JASPER_APP_CONFIG_DIR: nestedConfig };
    await saveAppConfig({}, nestedEnv);
    const manager = createOffboardingDeletion({ roots: { ...roots, configRoot: nestedConfig }, env: nestedEnv });
    await assert.rejects(() => manager.stage({ confirmed: true, confirmationText: DELETE_PHRASE, targets: ['private_records'] }), /configured root/);
  });
  await fixture(async ({ roots, privateFile, stage, manager }) => {
    await stage(['private_records']);
    const original = path.join(roots.storageRoot, 'old-private');
    await fs.rename(path.dirname(privateFile), original);
    await fs.symlink(original, path.dirname(privateFile));
    await assert.rejects(() => apply(manager), /symlink/);
    assert.equal(await fs.readFile(path.join(original, 'todos.json'), 'utf8'), 'PRIVATE_SENTINEL');
  });
  await fixture(async ({ privateFile, manager, stage }) => {
    await stage(['private_records', 'provider_credentials']);
    await assert.rejects(() => apply(manager), /KEYCHAIN_BLOCKED/);
    await assert.rejects(() => fs.access(privateFile), { code: 'ENOENT' });
    const pending = (await manager.status()).pending;
    assert.equal(pending.progress.attempting, 'provider_credentials');
    assert(pending.progress.completed.includes(path.dirname(privateFile)));
    await assert.rejects(() => apply(manager), /interrupted/);
    const cancelled = await manager.cancel({ requestId: pending.requestId });
    assert.equal(cancelled.partiallyApplied, true);
    assert.match(cancelled.message, /cannot restore/);
    assert.doesNotMatch(cancelled.message, /No data was deleted/);
    assert.equal((await manager.status()).lastResult.progress.attempting, 'provider_credentials');
  }, { deleteProviderCredentials: async () => { throw new Error('KEYCHAIN_BLOCKED'); } });
  await fixture(async ({ roots, env, manager, stage }) => {
    const email = path.join(roots.storageRoot, '.jasper', 'email-command-center');
    await fs.mkdir(email);
    await fs.writeFile(path.join(email, 'token'), 'TOKEN');
    await fs.writeFile(path.join(roots.storageRoot, '.jasper', 'connector-mirror-queue.json'), 'QUEUED_PRIVATE');
    await saveAppConfig({ memoryConnectors: [{ accessKey: 'CONNECTOR_KEY', enabled: true }] }, env);
    await stage(['private_records', 'gmail_tokens', 'memory_connectors']);
    const result = await apply(manager);
    assert.equal(result.deletedPaths.length, 1, 'overlapping target groups delete their common ancestor once');
    assert.deepEqual((await loadAppConfig(env)).memoryConnectors, []);
    assert.equal((await loadAppConfig(env)).unrelatedSetting, 'KEEP');
    assert.equal((await manager.status()).pending, null);
  });
  await fixture(async ({ roots, stage, manager }) => {
    const directory = path.join(roots.archiveRoot, '2026-09-07T00-00-00-000Z');
    await fs.mkdir(directory);
    const unrelated = path.join(roots.runtimeRoot, 'keep');
    await fs.writeFile(unrelated, 'KEEP');
    await fs.writeFile(path.join(directory, 'RESET_MANIFEST.json'), JSON.stringify({ selectedTargets: ['runtime_state'], archived: [{ targetId: 'runtime_state', archivedTo: unrelated }] }));
    await stage(['offboarding_archives']);
    const result = await apply(manager);
    assert.equal(result.deletedPaths.length, 0, 'unrecognized or escaping archive manifests must be retained');
    assert.equal(await fs.readFile(unrelated, 'utf8'), 'KEEP');
  });
  await fixture(async ({ roots, manager, stage }) => {
    const directory = path.join(roots.archiveRoot, '2026-09-07T00-00-00-000Z');
    const file = path.join(directory, 'storage', '.jasper', 'token.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'TOKEN');
    const manifest = path.join(directory, 'RESET_MANIFEST.json');
    await fs.writeFile(manifest, JSON.stringify({ selectedTargets: ['gmail_tokens'], archived: [{ targetId: 'gmail_tokens', archivedTo: file }] }));
    await stage(['offboarding_archives']);
    const preview = await manager.preview();
    const archiveTarget = preview.find(target => target.id === 'offboarding_archives');
    assert.equal(archiveTarget.archiveCount, 1);
    assert.deepEqual(archiveTarget.paths, [file, manifest]);
    await fs.appendFile(manifest, ' ');
    await assert.rejects(() => apply(manager), /archive changed/);
    assert.equal(await fs.readFile(file, 'utf8'), 'TOKEN');
  });
  for (const folder of ['configuration', 'other']) {
    await fixture(async ({ roots, manager, stage }) => {
      const directory = path.join(roots.archiveRoot, '2026-09-07T00-00-00-000Z');
      const file = path.join(directory, folder, 'config.json');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, 'SYNTHETIC_ARCHIVED_CONFIG');
      const manifest = path.join(directory, 'RESET_MANIFEST.json');
      await fs.writeFile(manifest, JSON.stringify({ selectedTargets: ['app_configuration'], archived: [{ targetId: 'app_configuration', path: path.join(roots.configRoot, 'config.json'), archivedTo: file }] }));
      await stage(['offboarding_archives']);
      assert.equal((await apply(manager)).deletedPaths.length, 2);
      await assert.rejects(fs.stat(file), { code: 'ENOENT' });
    });
  }
  await fixture(async ({ roots, manager, stage }) => {
    const directory = path.join(roots.archiveRoot, '2026-09-07T00-00-00-000Z');
    const file = path.join(directory, 'other', 'personal.json');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'KEEP');
    await fs.writeFile(path.join(directory, 'RESET_MANIFEST.json'), JSON.stringify({ selectedTargets: ['app_configuration'], archived: [{ targetId: 'app_configuration', path: path.join(roots.configRoot, 'config.json'), archivedTo: file }] }));
    await stage(['offboarding_archives']);
    assert.equal((await apply(manager)).deletedPaths.length, 0);
    assert.equal(await fs.readFile(file, 'utf8'), 'KEEP');
  });
  console.log(`Offboarding deletion safety: ${count} disposable cases passed.`);
} finally { await fs.rm(temp, { recursive: true, force: true }); }
