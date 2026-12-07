import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { saveAppConfig, loadAppConfig, resolveStorageRoot, validateStorageRootCandidate } from '../server/memory/storageConfig.mjs';
import { stageStorageSwitch, prepareStorageSwitch, applyPendingStorageSwitch, remapStoredPaths } from '../server/memory/storageMigration.mjs';

const sandbox = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-storage-migration-')));
const env = { JASPER_APP_CONFIG_DIR: path.join(sandbox, 'config') };
const oldRoot = path.join(sandbox, 'old');
const newRoot = path.join(sandbox, 'new');
try {
  await fs.mkdir(path.join(oldRoot, '.jasper'), { recursive: true });
  await fs.mkdir(path.join(oldRoot, 'Memories'), { recursive: true });
  const record = { id: 'memory-1', path: path.join(oldRoot, 'Memories', 'first.md'), content: `${oldRoot}/private note text`, relatedMemories: [{ path: `${oldRoot}-other/note.md` }] };
  await fs.writeFile(record.path, `---\nid: "memory-1"\npath: ${JSON.stringify(record.path)}\ncontent: ${JSON.stringify(record.content)}\n---\n${record.content}`);
  await fs.writeFile(path.join(oldRoot, '.jasper', 'memories.json'), JSON.stringify([record]));
  await saveAppConfig({ storageRoot: oldRoot }, env);
  assert.equal((await validateStorageRootCandidate('relative-folder', oldRoot)).ok, false);
  await fs.symlink(oldRoot, path.join(sandbox, 'alias'));
  assert.equal((await validateStorageRootCandidate(path.join(sandbox, 'alias', 'nested'), oldRoot)).ok, false);
  const staged = await stageStorageSwitch({ root: newRoot, mode: 'migrate' }, env);
  assert.equal(staged.restartRequired, true);
  assert.equal(resolveStorageRoot(await loadAppConfig(env), env).root, oldRoot);
  assert.deepEqual(await fs.readdir(newRoot), []);
  // The running agent continues writing the old vault after a move is staged.
  const latest = { id: 'memory-2', content: 'Written before restart', path: path.join(oldRoot, 'Memories', 'second.md') };
  await fs.writeFile(latest.path, 'second');
  await fs.writeFile(path.join(oldRoot, '.jasper', 'memories.json'), JSON.stringify([record, latest]));
  const applied = await applyPendingStorageSwitch(env);
  assert.equal(applied.applied, true);
  const migrated = JSON.parse(await fs.readFile(path.join(newRoot, '.jasper', 'memories.json'), 'utf8'));
  assert.equal(migrated.length, 2);
  assert.equal(migrated[0].path, path.join(newRoot, 'Memories', 'first.md'));
  assert.equal(migrated[0].content, record.content);
  assert.equal(migrated[0].relatedMemories[0].path, `${oldRoot}-other/note.md`);
  assert.match(await fs.readFile(path.join(newRoot, 'Memories', 'first.md'), 'utf8'), new RegExp(`path: "${newRoot}`));
  assert.ok((await fs.readFile(record.path, 'utf8')).includes(record.content));
  assert.equal((await loadAppConfig(env)).pendingStorageSwitch, null);
  assert.equal((await applyPendingStorageSwitch(env)).applied, false);

  const collision = path.join(sandbox, 'collision');
  await fs.mkdir(collision);
  await fs.writeFile(path.join(collision, 'keep.txt'), 'valuable');
  assert.equal((await stageStorageSwitch({ root: collision, mode: 'migrate' }, env)).ok, false);
  assert.equal((await stageStorageSwitch({ root: collision, mode: 'fresh' }, env)).ok, false);
  assert.equal(await fs.readFile(path.join(collision, 'keep.txt'), 'utf8'), 'valuable');
  const failedRoot = path.join(sandbox, 'failed');
  await stageStorageSwitch({ root: failedRoot, mode: 'migrate' }, env);
  await fs.writeFile(path.join(newRoot, '.jasper', 'memories.json'), '{broken');
  await assert.rejects(applyPendingStorageSwitch(env));
  assert.equal(resolveStorageRoot(await loadAppConfig(env), env).root, newRoot);
  assert.equal(await fs.readFile(path.join(newRoot, '.jasper', 'memories.json'), 'utf8'), '{broken');
  assert.deepEqual(await fs.readdir(failedRoot), []);
  // Env overrides cannot unexpectedly apply a pending move.
  assert.equal((await applyPendingStorageSwitch({ ...env, JASPER_MEMORY_ROOT: newRoot })).applied, false);

  const adoptedRoot = path.join(sandbox, 'obsidian');
  await fs.mkdir(path.join(adoptedRoot, '.obsidian'), { recursive: true });
  const original = '# Personal note\nA note that must remain untouched.';
  await fs.writeFile(path.join(adoptedRoot, 'personal.md'), original);
  assert.equal((await stageStorageSwitch({ root: adoptedRoot, mode: 'adopt' }, env)).ok, true);
  await applyPendingStorageSwitch(env);
  const adopted = JSON.parse(await fs.readFile(path.join(adoptedRoot, '.jasper', 'memories.json'), 'utf8'));
  assert.equal(adopted.length, 1);
  assert.equal(adopted[0].content, original);
  assert.notEqual(adopted[0].sourcePath, path.join(adoptedRoot, 'personal.md'));
  assert.equal(await fs.readFile(path.join(adoptedRoot, 'personal.md'), 'utf8'), original);
  assert.equal(remapStoredPaths({ content: oldRoot, path: oldRoot }, oldRoot, newRoot).content, oldRoot);
  // Reattach uses the original managed vault in place and preserves its bytes.
  const retainedIndex = await fs.readFile(path.join(oldRoot, '.jasper', 'memories.json'), 'utf8');
  assert.equal((await prepareStorageSwitch({ root: oldRoot, mode: 'adopt' }, adoptedRoot, env)).ok, false);
  const missingRetained = path.join(sandbox, 'missing-retained');
  assert.equal((await prepareStorageSwitch({ root: missingRetained, mode: 'reattach' }, adoptedRoot, env)).ok, false);
  assert.equal(await fs.stat(missingRetained).catch(() => null), null, 'Missing retained vault must not be created by preview');
  assert.equal((await stageStorageSwitch({ root: oldRoot, mode: 'reattach' }, env)).ok, true);
  await assert.rejects(applyPendingStorageSwitch(env, { claimDestination: () => { throw new Error('Synthetic destination is owned'); } }), /destination is owned/);
  assert.equal(resolveStorageRoot(await loadAppConfig(env), env).root, adoptedRoot);
  assert.equal(await fs.readFile(path.join(oldRoot, '.jasper', 'memories.json'), 'utf8'), retainedIndex);
  const claims = [];
  const reattached = await applyPendingStorageSwitch(env, { claimDestination: root => claims.push(root) });
  assert.equal(reattached.mode, 'reattach'); assert.deepEqual(claims, [oldRoot]);
  assert.equal(resolveStorageRoot(await loadAppConfig(env), env).root, oldRoot);
  assert.equal(await fs.readFile(path.join(oldRoot, '.jasper', 'memories.json'), 'utf8'), retainedIndex);
  assert.equal(await fs.readFile(path.join(adoptedRoot, 'personal.md'), 'utf8'), original);

  // Kill an actual migration after its first destination copy, using only
  // disposable files. Startup must diagnose the retained lock before collision.
  const interruptedRoot = path.join(sandbox, 'interrupted');
  const crashEnv = { JASPER_APP_CONFIG_DIR: path.join(sandbox, 'crash-config') };
  await saveAppConfig({ storageRoot: oldRoot }, crashEnv);
  await stageStorageSwitch({ root: interruptedRoot, mode: 'migrate' }, crashEnv);
  const migrationUrl = new URL('../server/memory/storageMigration.mjs', import.meta.url).href;
  const crashCode = `
    import fs from 'node:fs/promises';
    const originalCopy = fs.cp;
    fs.cp = async (source, target, options) => {
      await originalCopy(source, target, options);
      if (target.startsWith(process.env.FIXTURE_DESTINATION + '/')) {
        process.stdout.write('DESTINATION_COPIED\\n');
        await new Promise(() => setInterval(() => {}, 1000));
      }
    };
    const { applyPendingStorageSwitch } = await import(${JSON.stringify(migrationUrl)});
    await applyPendingStorageSwitch();
  `;
  const copying = spawn(process.execPath, ['--input-type=module', '-e', crashCode], {
    env: { PATH: process.env.PATH, HOME: sandbox, NODE_ENV: 'test', JASPER_SKIP_LOCAL_ENV: '1', ...crashEnv, FIXTURE_DESTINATION: interruptedRoot },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = once(copying, 'exit');
  let output = '';
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Migration fixture timed out: ${output}`)), 10000);
      copying.stdout.on('data', chunk => { output += chunk; if (output.includes('DESTINATION_COPIED')) { clearTimeout(timer); resolve(); } });
      copying.stderr.on('data', chunk => { output += chunk; });
      copying.once('exit', code => { clearTimeout(timer); reject(new Error(`Migration exited before copy: ${code}: ${output}`)); });
    });
  } finally { copying.kill('SIGKILL'); await exited; }
  const crashLock = path.join(crashEnv.JASPER_APP_CONFIG_DIR, 'storage-migration.lock');
  assert((await fs.stat(crashLock)).isFile());
  assert((await fs.readdir(interruptedRoot)).length > 0);
  const beforeRetry = await fs.readdir(interruptedRoot);
  await assert.rejects(applyPendingStorageSwitch(crashEnv), error => error.message.includes(crashLock) && /manually remove only this lock/.test(error.message));
  assert.deepEqual(await fs.readdir(interruptedRoot), beforeRetry);
  assert.equal((await loadAppConfig(crashEnv)).storageRoot, oldRoot);
  assert.equal(await fs.readFile(record.path, 'utf8'), `---\nid: "memory-1"\npath: ${JSON.stringify(record.path)}\ncontent: ${JSON.stringify(record.content)}\n---\n${record.content}`);
  console.log('Memory storage migration smoke passed (restart boundary, latest writes, collision refusal, corruption recovery, adoption, path-only remap, killed-copy lock recovery).');
} finally {
  await fs.rm(sandbox, { recursive: true, force: true });
}
