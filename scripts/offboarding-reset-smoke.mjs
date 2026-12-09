import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-offboarding-reset-smoke-'));
const runtimeRoot = path.join(tempRoot, 'runtime');
const storageRoot = path.join(tempRoot, 'storage');
const offboardingRoot = path.join(tempRoot, 'offboarding');
const indexDir = path.join(storageRoot, '.jasper');
const emailStorageDir = path.join(indexDir, 'email-command-center');
const autonomyDir = path.join(runtimeRoot, '.jasper-autonomy');
const generatedAppsDir = path.join(runtimeRoot, 'generated-apps');
const port = await openPort();
const origin = `http://127.0.0.1:${await openPort()}`;
const localAgentUrl = `http://127.0.0.1:${port}`;

const sentinels = {
  providerKey: 'OFFBOARDING_SMOKE_PROVIDER_VALUE',
  gmailToken: 'OFFBOARDING_SMOKE_GMAIL_TOKEN',
  memoryBody: 'OFFBOARDING_SMOKE_MEMORY_BODY',
  generatedApp: 'OFFBOARDING_SMOKE_GENERATED_APP',
  exportBody: 'OFFBOARDING_SMOKE_EXPORT_BODY',
  connectorKey: 'OFFBOARDING_CONNECTOR_SECRET_SENTINEL',
  apiSecret: 'OFFBOARDING_API_SECRET_SENTINEL',
};

let child = null;

try {
  const seeded = await seedLocalData();

  child = spawn(process.execPath, ['--import', './scripts/fixtures/dashboard-authority.mjs', 'server/localAgent.mjs'], {
    cwd: projectRoot,
    env: childEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const output = await waitForListening(child, port, 15000);

  const prepareResponse = await fetch(`${localAgentUrl}/memory-connectors/consent`, { method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'X-Jasper-Memory-Consent': 'dashboard', 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000' }, body: JSON.stringify({ operation: 'prepare', action: 'add_memory_connector', args: { id: 'literal-key-fixture', name: 'Offline fixture', url: 'http://127.0.0.1:1/mcp', accessKey: sentinels.connectorKey, apiSecret: sentinels.apiSecret, access_key: sentinels.connectorKey, syncMode: 'off', confirmed: true } }) });
  const prepared = await prepareResponse.json(); assert.equal(prepared.ok, true);
  const commitResponse = await fetch(`${localAgentUrl}/memory-connectors/consent`, { method: 'POST', headers: { origin, 'Content-Type': 'application/json', 'X-Jasper-Memory-Consent': 'dashboard', 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000' }, body: JSON.stringify({ operation: 'commit', token: prepared.token }) });
  assert.equal((await commitResponse.json()).ok, true);
  // A pre-upgrade event may already contain a leaked key. Both read paths
  // sanitize it, and subsequent audited writes persist the sanitized version.
  const auditPath = path.join(autonomyDir, 'competitive-expansion', 'audit-events.json');
  const legacyEvents = JSON.parse(await fs.readFile(auditPath, 'utf8'));
  legacyEvents.push({ id: 'legacy-key-fixture', action: 'add_memory_connector', args: { accessKey: sentinels.connectorKey, apiSecret: sentinels.apiSecret, url: `https://example.test/mcp?key=${sentinels.connectorKey}` } });
  await fs.writeFile(auditPath, JSON.stringify(legacyEvents));
  const audit = await postAction('list_audit_events');
  const auditExport = await postAction('export_audit_events');
  for (const text of [JSON.stringify(audit), await fs.readFile(path.join(autonomyDir, 'competitive-expansion', 'audit-events.json'), 'utf8'), await fs.readFile(auditExport.path, 'utf8')]) {
    assert(!text.includes(sentinels.connectorKey), 'literal connector key must not reach stored, listed or exported audit events');
    assert(!text.includes(sentinels.apiSecret), 'apiSecret must not reach audit events');
  }
  const configPath = path.join(tempRoot, 'app-config', 'config.json');
  const ownerPath = path.join(tempRoot, 'app-config', '.jasper-agent-owner.lock', 'owner.json');
  const configOwner = await fs.readFile(ownerPath, 'utf8');
  const inventory = await postAction('local_data_inventory');
  assert.equal(inventory.paths.appConfigFile, configPath);
  assert.equal(inventory.targets.find(target => target.id === 'app_configuration').defaultSelected, true);

  assert.equal(inventory.ok, true, `local_data_inventory failed: ${inventory.message || JSON.stringify(inventory)}`);
  assert.equal(inventory.resetPhrase, 'RESET JASPER', 'inventory returned an unexpected reset phrase');
  assert.equal(inventory.archiveRoot, offboardingRoot, 'inventory did not use the isolated offboarding root');

  const targetsById = new Map((inventory.targets || []).map(target => [target.id, target]));
  for (const targetId of ['provider_credentials', 'app_configuration', 'gmail_tokens', 'local_records', 'runtime_state', 'generated_apps', 'exports']) {
    assert(targetsById.has(targetId), `inventory missing reset target ${targetId}`);
    assert.equal(targetsById.get(targetId).summary.exists, true, `inventory did not see seeded data for ${targetId}`);
  }
  assert(inventory.providers.some(provider => provider.id === 'openai' && provider.configured), 'inventory did not report the seeded OpenAI provider credential');
  assert.equal(inventory.gmail.accountCount, 1, 'inventory did not report the seeded Gmail account file');
  assert.equal(inventory.indexCounts.todos, 1, 'inventory did not count the seeded todo record');

  const missingConfirmation = await requestAction('reset_local_data', {});
  assert.equal(missingConfirmation.status, 409, 'reset without confirmation should require explicit confirmation');
  assert.equal(missingConfirmation.payload.status, 'confirmation_required', 'reset without confirmation returned the wrong status');

  const wrongPhrase = await requestAction('reset_local_data', {
    confirmed: true,
    confirmationText: 'RESET',
    targets: [...targetsById.keys()],
  });
  assert.equal(wrongPhrase.status, 400, 'reset with the wrong phrase should fail');
  assert.equal(wrongPhrase.payload.status, 'confirmation_required', 'wrong reset phrase returned the wrong status');

  const reset = await postAction('reset_local_data', {
    confirmed: true,
    confirmationText: 'RESET JASPER',
    targets: [...targetsById.keys()],
  });
  assert.equal(reset.ok, true, `reset_local_data failed: ${reset.message || JSON.stringify(reset)}`);
  assert.equal(reset.status, 'reset_complete', 'reset did not report reset_complete');
  assert.equal(reset.restartRecommended, true, 'reset should recommend restart after clearing local state');
  assert(reset.archivePath?.startsWith(offboardingRoot), 'reset archive was not written under the isolated offboarding root');

  assert.equal(await pathExists(configPath), false, 'reset removes the active connector config and storage pointer');
  assert.equal(await fs.readFile(ownerPath, 'utf8'), configOwner, 'reset must not release active app-config ownership');
  assert(!(await postAction('list_memory_connectors')).connectors.some(item => !item.builtIn));

  const manifestPath = path.join(reset.archivePath, 'RESET_MANIFEST.json');
  const manifestText = await fs.readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText);
  for (const targetId of ['provider_credentials', 'app_configuration', 'gmail_tokens', 'local_records', 'runtime_state', 'generated_apps', 'exports']) {
    assert(manifest.selectedTargets.includes(targetId), `reset manifest missing selected target ${targetId}`);
    assert(reset.selectedTargets.some(target => target.id === targetId), `reset response missing selected target ${targetId}`);
  }
  assert(manifest.archived.some(item => item.targetId === 'provider_credentials' && item.archivedTo), 'provider credentials were not archived');
  assert(manifest.archived.some(item => item.targetId === 'gmail_tokens' && item.archivedTo), 'Gmail token storage was not archived');
  assert(manifest.archived.some(item => item.targetId === 'local_records' && item.archivedTo), 'local records were not archived');
  assert(manifest.archived.some(item => item.targetId === 'runtime_state' && item.archivedTo), 'runtime state was not archived');
  assert(manifest.archived.some(item => item.targetId === 'generated_apps' && item.archivedTo), 'generated apps were not archived');
  assert(manifest.archived.some(item => item.targetId === 'exports' && item.archivedTo), 'exports were not archived');
  assert.deepEqual([...new Set(reset.removedCredentials)].sort(), ['anthropic', 'elevenlabs', 'gemini', 'groq', 'openai', 'openai_compatible', 'openrouter'], 'provider credential cleanup did not cover all providers');

  for (const filePath of seeded.filesExpectedGone) {
    assert.equal(await pathExists(filePath), false, `reset left seeded file in place: ${filePath}`);
  }

  assert(manifest.archived.some(item => item.path === path.join(indexDir, 'memory-records') && item.archivedTo), 'reset manifest must disclose moved private snapshots and tombstones');
  const recovered = await postAction('search_memories', { query: sentinels.memoryBody });
  assert.deepEqual(recovered.memories, [], 'reset must not resurrect memory through private recovery snapshots');
  const archiveFiles = await listFiles(reset.archivePath);
  const archiveText = await readTextFiles(archiveFiles);
  assert(archiveText.includes(sentinels.gmailToken), 'offboarding archive did not include moved Gmail token fixture');
  assert(archiveText.includes(sentinels.memoryBody), 'offboarding archive did not include moved memory fixture');
  assert(archiveText.includes(sentinels.generatedApp), 'offboarding archive did not include moved generated app fixture');
  assert(archiveText.includes(sentinels.exportBody), 'offboarding archive did not include moved export fixture');
  assert(!archiveText.includes(sentinels.connectorKey), 'connector keys must be erased before config is archived');
  assert(!archiveText.includes(sentinels.apiSecret), 'audit archives must not retain apiSecret');
  assert(!archiveText.includes(sentinels.providerKey), 'offboarding archive should not retain provider API key material after credential cleanup');

  const after = await postAction('local_data_inventory');
  assert.equal(after.ok, true, 'post-reset inventory failed');
  assert.equal(after.providers.some(provider => provider.id === 'openai' && provider.configured), false, 'post-reset inventory still reported the OpenAI provider as configured');
  assert.equal(after.gmail.accountCount, 0, 'post-reset inventory still reported Gmail account files');
  assert.equal(after.indexCounts.todos, 0, 'post-reset inventory still reported the seeded todo');

  await stopChild(child);
  child = spawn(process.execPath, ['server/localAgent.mjs'], { cwd: projectRoot, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  await waitForListening(child, port, 15000);
  assert(!(await postAction('list_memory_connectors')).connectors.some(item => !item.builtIn), 'connector mirroring must remain unconfigured after restart');
  // Permanent deletion is distinct from reset and never runs in a live writer.
  await seedLocalData();
  // A live in-process app server blocks staging instead of continuing to serve
  // the selected files after deletion is scheduled.
  await postAction('serve_code_project', { projectId: 'seed-app', confirmed: true, port: await freeGeneratedPort() });
  const busy = await requestAction('permanently_delete_local_data', { confirmed: true, confirmationText: after.deletePhrase, targets: ['generated_apps'] });
  assert.equal(busy.payload.status, 'busy');
  assert.equal((await postAction('local_data_inventory')).deletion.pending, null);
  await postAction('stop_code_project', { projectId: 'seed-app', confirmed: true });

  const configFile = path.join(tempRoot, 'app-config', 'config.json');
  for (const failure of ['archive', 'roots', 'symlink', 'storage-conflict']) {
    const targets = failure === 'archive' ? ['offboarding_archives'] : ['private_records'];
    const staged = await postAction('permanently_delete_local_data', { confirmed: true, confirmationText: after.deletePhrase, targets });
    const expectedTodos = await fs.readFile(path.join(indexDir, 'todos.json'), 'utf8');
    await stopChild(child);
    const savedConfig = JSON.parse(await fs.readFile(configFile, 'utf8'));
    if (failure === 'archive') await fs.appendFile(manifestPath, ' ');
    if (failure === 'roots') {
      savedConfig.pendingDataDeletion.roots.runtimeRoot += '-changed';
      await writeJson(configFile, savedConfig);
    }
    if (failure === 'symlink') await fs.symlink(path.join(storageRoot, 'memory'), path.join(indexDir, 'recovery-link'));
    if (failure === 'storage-conflict') {
      savedConfig.pendingStorageSwitch = { root: path.join(tempRoot, 'must-not-move'), mode: 'fresh' };
      await writeJson(configFile, savedConfig);
    }
    child = spawn(process.execPath, ['server/localAgent.mjs'], { cwd: projectRoot, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    await waitForListening(child, port, 15000, 'Jasper is in deletion recovery mode.');
    const preflight = await fetch(`${localAgentUrl}/action`, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-jasper-request-id' } });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.match(preflight.headers.get('access-control-allow-headers'), /x-jasper-request-id/i);
    const recoveryReady = await (await fetch(`${localAgentUrl}/ready`)).json();
    assert.equal(recoveryReady.ok, true);
    assert.equal(recoveryReady.recovery, true);
    assert.equal(recoveryReady.instanceId, 'synthetic-offboarding-instance');
    const { default: releaseIdentity } = await import('../desktop/releaseIdentity.cjs');
    assert.equal(releaseIdentity.readyPayloadMatches(recoveryReady, releaseIdentity.sourceIdentity(projectRoot), recoveryReady.instanceId), true);
    assert.equal((await (await fetch(`${localAgentUrl}/ready`, { headers: { origin } })).json()).instanceId, undefined, 'renderer does not get the owned-helper nonce');
    const blockedInventory = await postAction('local_data_inventory');
    assert.equal(blockedInventory.recovery, true, failure);
    assert.equal(blockedInventory.deletion.pending.requestId, staged.deletionRequestId);
    assert.equal(blockedInventory.deletion.pending.progress, undefined);
    assert(blockedInventory.recoveryReason);
    if (failure === 'symlink') assert.equal(blockedInventory.deletionTargets.find(target => target.id === 'private_records').summary.symlinks, 1);
    assert.equal((await requestAction('get_provider_client_config', { providerId: 'openai' })).status, 503);
    assert.equal((await requestAction('add_todo', { title: 'blocked during recovery' })).status, 503);
    assert.equal((await postAction('security_status')).ok, true);
    assert.equal((await fetch(`${localAgentUrl}/action`, { method: 'POST', headers: { origin: 'https://untrusted.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'cancel_local_data_deletion', args: { requestId: staged.deletionRequestId } }) })).status, 403);
    assert.equal(await fs.readFile(path.join(indexDir, 'todos.json'), 'utf8'), expectedTodos, 'preflight recovery preserved private data');
    // Cancellation must work while the preflight error remains present.
    const ready = waitForListening(child, port, 15000);
    const cancelled = await postAction('cancel_local_data_deletion', { requestId: staged.deletionRequestId });
    assert.match(cancelled.message, /No data was deleted/);
    await ready;
    if (failure === 'symlink') await fs.unlink(path.join(indexDir, 'recovery-link'));
    if (failure === 'storage-conflict') {
      const current = JSON.parse(await fs.readFile(configFile, 'utf8'));
      assert(current.pendingStorageSwitch, 'recovery did not silently apply the conflicting storage move');
      current.pendingStorageSwitch = null;
      await writeJson(configFile, current);
      assert.equal(await pathExists(path.join(tempRoot, 'must-not-move')), false);
    }
    assert.equal((await postAction('local_data_inventory')).deletion.pending, null);
  }

  if (process.platform === 'darwin') {
    const partial = await postAction('permanently_delete_local_data', { confirmed: true, confirmationText: after.deletePhrase, targets: ['provider_credentials'] });
    await stopChild(child);
    child = spawn(process.execPath, ['--import', './scripts/fixtures/offboarding-keychain-denied.mjs', 'server/localAgent.mjs'], {
      cwd: projectRoot, env: { ...childEnv(), JASPER_PROVIDER_CREDENTIAL_STORE: 'macos-keychain' }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    await waitForListening(child, port, 15000, 'Jasper is in deletion recovery mode.');
    const interrupted = await postAction('local_data_inventory');
    assert.equal(interrupted.recovery, true);
    assert.equal(interrupted.deletion.pending.progress.attempting, 'provider_credentials');
    const cancelArgs = { requestId: partial.deletionRequestId };
    let cancelled;
    if (process.env.JASPER_OFFBOARDING_BROWSER === '1') {
      const { chromium } = await import('@playwright/test');
      const ui = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<!doctype html><title>Isolated recovery CORS</title>'); });
      await new Promise(resolve => ui.listen(Number(new URL(origin).port), '127.0.0.1', resolve));
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ serviceWorkers: 'block' });
        await page.goto(origin);
        cancelled = await page.evaluate(async ({ url, args }) => {
          const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Jasper-Request-Id': 'synthetic-recovery-cancel' }, body: JSON.stringify({ action: 'cancel_local_data_deletion', args }) });
          if (!response.ok) throw new Error(`Cancellation HTTP ${response.status}`);
          return response.json();
        }, { url: `${localAgentUrl}/action`, args: cancelArgs });
      } finally { await browser.close(); await new Promise(resolve => ui.close(resolve)); }
    } else cancelled = await postAction('cancel_local_data_deletion', cancelArgs);
    assert.equal(cancelled.partiallyApplied, true);
    assert.match(cancelled.message, /Providers remain stopped/);
    const recovered = await postAction('local_data_inventory');
    assert.equal(recovered.deletion.pending, null);
    assert.equal(recovered.deletion.lastResult.progress.attempting, 'provider_credentials');
    assert.equal((await requestAction('get_provider_client_config', { providerId: 'openai' })).status, 503);
    await stopChild(child);
    child = spawn(process.execPath, ['server/localAgent.mjs'], { cwd: projectRoot, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    await waitForListening(child, port, 15000);
    await seedLocalData();
  }

  const deletionTargets = after.deletionTargets.map(target => target.id);
  const archiveInventory = (await postAction('local_data_inventory')).deletionTargets.find(target => target.id === 'offboarding_archives');
  assert(archiveInventory.paths.includes(await fs.realpath(manifestPath)));
  assert(archiveInventory.summary.files > 0);
  const phrase = after.deletePhrase;
  const missingDeleteConfirmation = await requestAction('permanently_delete_local_data', { targets: deletionTargets });
  assert.equal(missingDeleteConfirmation.status, 409);
  const wrongDeletePhrase = await requestAction('permanently_delete_local_data', { confirmed: true, confirmationText: 'DELETE', targets: deletionTargets });
  assert.equal(wrongDeletePhrase.payload.ok, false);
  await postAction('set_action_permission', { action: 'cancel_local_data_deletion', policy: 'disabled', confirmed: true });
  const deletion = await postAction('permanently_delete_local_data', { confirmed: true, confirmationText: phrase, targets: deletionTargets });
  assert.equal(deletion.status, 'deletion_pending');
  assert.equal(await pathExists(path.join(autonomyDir, 'provider-credentials.json')), true, 'staging must not delete live data');
  assert.equal((await requestAction('set_memory_storage_root', { confirmed: true, root: path.join(tempRoot, 'other-vault'), mode: 'migrate' })).payload.ok, false);
  assert.equal((await requestAction('reset_local_data', { confirmed: true, confirmationText: 'RESET JASPER', targets: ['runtime_state'] })).payload.ok, false);
  await postAction('cancel_local_data_deletion', { confirmed: true, requestId: deletion.deletionRequestId });
  assert.equal((await postAction('local_data_inventory')).deletion.pending, null);
  assert.equal(await pathExists(path.join(autonomyDir, 'provider-credentials.json')), true, 'cancel must retain data');
  await postAction('permanently_delete_local_data', { confirmed: true, confirmationText: phrase, targets: deletionTargets });
  assert.equal((await requestAction('add_todo', { title: 'Must not start during deletion' })).payload.status, 'deletion_pending');
  const contender = spawn(process.execPath, ['server/localAgent.mjs'], { cwd: projectRoot, env: { ...childEnv(), JASPER_AGENT_PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let contenderOutput = '';
  contender.stdout.on('data', data => { contenderOutput += data; });
  contender.stderr.on('data', data => { contenderOutput += data; });
  const contenderTimeout = setTimeout(() => contender.kill('SIGKILL'), 5000);
  try {
    const [exitCode, signal] = await once(contender, 'exit');
    assert.notEqual(exitCode, 0);
    assert.equal(signal, null);
    assert.match(contenderOutput, /already owned/);
    assert.equal(await pathExists(path.join(autonomyDir, 'provider-credentials.json')), true, 'competing startup must not delete an active agent’s credentials');
  } finally { clearTimeout(contenderTimeout); if (contender.exitCode === null && contender.signalCode === null) { contender.kill('SIGKILL'); await once(contender, 'exit'); } }
  // Simulates a late runtime writer while the first agent still owns the stores.
  await writeText(path.join(autonomyDir, 'logs', 'late-write.txt'), 'LATE_PRIVATE_WRITE');
  const unrelatedPath = path.join(runtimeRoot, 'user-project', 'keep.txt');
  await writeText(unrelatedPath, 'UNRELATED_KEEP');
  const sharedVaultPath = path.join(storageRoot, 'Documents', 'personal.md');
  await writeText(sharedVaultPath, 'SHARED_DOCUMENT_KEEP');
  const unknownArchive = path.join(offboardingRoot, 'user-backup', 'keep.txt');
  await writeText(unknownArchive, 'UNKNOWN_ARCHIVE_KEEP');
  await stopChild(child);
  child = spawn(process.execPath, ['server/localAgent.mjs'], { cwd: projectRoot, env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  await waitForListening(child, port, 15000);
  const deleted = await postAction('local_data_inventory');
  assert.equal(deleted.deletion.pending, null);
  assert.equal(deleted.deletion.lastResult.requestId.length > 0, true);
  assert.match(deleted.deletion.lastResult.message, /Shared vault files/);
  assert.equal(await pathExists(path.join(autonomyDir, 'logs', 'late-write.txt')), false, 'late write must be deleted at restart');
  assert.equal(deleted.providers.some(provider => provider.id === 'openai' && provider.configured), false);
  assert.equal(deleted.gmail.accountCount, 0);
  assert.equal(deleted.indexCounts.todos, 0);
  assert.equal(await pathExists(path.join(autonomyDir, 'openai-realtime-safety-id')), false);
  assert.equal(await pathExists(manifestPath), false, 'recognized reset archive manifest must be removed');
  const privateText = await readTextFiles(await listFiles(autonomyDir));
  assert.equal(privateText.includes(sentinels.providerKey), false);
  assert.equal((await readTextFiles(await listFiles(offboardingRoot))).includes(sentinels.gmailToken), false, 'archived Gmail token must be removed');
  assert.equal(await fs.readFile(unrelatedPath, 'utf8'), 'UNRELATED_KEEP');
  assert.equal(await fs.readFile(sharedVaultPath, 'utf8'), 'SHARED_DOCUMENT_KEEP');
  assert.equal(await fs.readFile(unknownArchive, 'utf8'), 'UNKNOWN_ARCHIVE_KEEP');
  assert.equal(await pathExists(path.join(storageRoot, 'Exports', 'seed-export.json')), true, 'shared exports are explicitly retained');
  assert.equal(await pathExists(path.join(storageRoot, 'memory', 'projects', 'private-offboarding.md')), true, 'unprovenanced Markdown is explicitly retained');

  console.log(JSON.stringify({
    ok: true,
    localAgentUrl,
    archivePath: reset.archivePath,
    selectedTargets: manifest.selectedTargets,
    archivedCount: manifest.archived.filter(item => item.archivedTo).length,
    removedCredentials: reset.removedCredentials,
    outputPreview: output.split(/\r?\n/).find(line => line.includes('listening')) || '',
  }, null, 2));
} finally {
  await stopChild(child);
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function seedLocalData() {
  const providerCredentialsPath = path.join(autonomyDir, 'provider-credentials.json');
  const providerSettingsPath = path.join(autonomyDir, 'provider-settings.json');
  const gmailAccountsPath = path.join(emailStorageDir, 'email', 'gmail-accounts.json');
  const todosPath = path.join(indexDir, 'todos.json');
  const memoriesPath = path.join(indexDir, 'memories.json');
  const memoryWikiPath = path.join(storageRoot, 'memory', 'projects', 'private-offboarding.md');
  const safetyIdPath = path.join(autonomyDir, 'openai-realtime-safety-id');
  await writeText(safetyIdPath, 'SYNTHETIC_SAFETY_ID');
  const snapshotPath = path.join(indexDir, 'memory-records', 'memory-offboarding-smoke.md');
  const tombstonePath = path.join(indexDir, 'memory-records', 'deleted-memory.md');
  await writeText(snapshotPath, `---\njasperFrontmatterVersion: 2\nid: "memory-offboarding-smoke"\ntitle: "Offboarding recovery fixture"\ncontent: "${sentinels.memoryBody}"\nlayer: "record"\nrecoveryVersion: 2\n---\n${sentinels.memoryBody}\n`);
  await writeText(tombstonePath, '---\njasperFrontmatterVersion: 2\nid: "deleted-memory"\ntitle: "Deleted memory"\nstatus: "deleted"\nlayer: "record"\nrecoveryVersion: 2\n---\n');
  const proactiveWatchPath = path.join(autonomyDir, 'proactive-watch.json');
  await writeJson(proactiveWatchPath, { enabled: false, calendar: { snapshot: { 'fixture-event': {} } } });
  const runtimeLogPath = path.join(autonomyDir, 'logs', 'support-bundles', 'seed-log.json');
  const actionPolicyPath = path.join(autonomyDir, 'competitive-expansion', 'action-permissions.json');
  const generatedAppPath = path.join(generatedAppsDir, 'seed-app', 'index.html');
  const exportPath = path.join(storageRoot, 'Exports', 'seed-export.json');

  await writeJson(providerCredentialsPath, {
    version: 1,
    updatedAt: new Date().toISOString(),
    credentials: {
      openai: { apiKey: sentinels.providerKey },
    },
  });
  await writeJson(providerSettingsPath, {
    version: 1,
    updatedAt: new Date().toISOString(),
    providers: {
      elevenlabs: { voiceId: 'offboarding-smoke-voice' },
    },
  });
  await writeJson(gmailAccountsPath, [
    {
      accountId: 'offboarding-smoke',
      emailAddress: 'offboarding-smoke@example.invalid',
      connected: true,
      accessToken: sentinels.gmailToken,
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    },
  ]);
  await writeJson(todosPath, [
    {
      id: 'todo-offboarding-smoke',
      title: 'Remove offboarding smoke data',
      status: 'open',
    },
  ]);
  await writeJson(memoriesPath, [
    {
      id: 'memory-offboarding-smoke',
      title: 'Offboarding fixture',
      body: sentinels.memoryBody,
    },
  ]);
  await writeText(memoryWikiPath, `# Offboarding fixture\n\n${sentinels.memoryBody}\n`);
  await writeJson(runtimeLogPath, { fixture: 'runtime-state' });
  await writeJson(actionPolicyPath, {});
  await writeText(generatedAppPath, `<main>${sentinels.generatedApp}</main>\n`);
  await writeJson(exportPath, { fixture: sentinels.exportBody });

  return {
    filesExpectedGone: [
      providerCredentialsPath,
      providerSettingsPath,
      gmailAccountsPath,
      todosPath,
      memoriesPath,
      memoryWikiPath,
      snapshotPath,
      tombstonePath,
      runtimeLogPath,
      proactiveWatchPath,
      generatedAppPath,
      exportPath,
    ],
  };
}

function childEnv() {
  return {
    PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: tempRoot,
    TMPDIR: os.tmpdir(),
    USER: process.env.USER || 'jasper',
    LOGNAME: process.env.LOGNAME || process.env.USER || 'jasper',
    NODE_ENV: 'test',
    NODE_OPTIONS: '--import=./scripts/fixtures/dashboard-authority.mjs',
    JASPER_AGENT_PORT: String(port),
    JASPER_DESKTOP_INSTANCE_ID: 'synthetic-offboarding-instance',
    JASPER_ALLOWED_ORIGINS: origin,
    JASPER_APP_ROOT: projectRoot,
    JASPER_RUNTIME_ROOT: runtimeRoot,
    JASPER_APP_CONFIG_DIR: path.join(tempRoot, 'app-config'),
    JASPER_HOME_INTERCOM_PORT: '0',
    JASPER_OBSIDIAN_VAULT: storageRoot,
    JASPER_OFFBOARDING_ARCHIVES_DIR: offboardingRoot,
    JASPER_SKIP_LOCAL_ENV: '1',
    JASPER_SKIP_GENERATED_APP_RESTORE: '1',
    JASPER_CODE_SENTINEL_AUTOSTART: '0',
    JASPER_AUTOSTART_UI: '0',
    JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
    OPENAI_API_KEY: '',
    GEMINI_API_KEY: '',
    API_KEY: '',
    ELEVENLABS_API_KEY: '',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    JASPER_GMAIL_ACCOUNTS_JSON: '',
  };
}

async function postAction(action, args = {}) {
  const result = await requestAction(action, args);
  assert(result.response.ok, `${action} returned HTTP ${result.status}: ${result.payload.message || result.response.statusText}`);
  return result.payload;
}

async function requestAction(action, args = {}) {
  const response = await fetch(`${localAgentUrl}/action`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
      ...(action === 'set_action_permission' ? { 'x-jasper-dashboard': 'synthetic-dashboard-key-000000000000000000' } : {}),
    },
    body: JSON.stringify({
      action,
      args,
      requestId: `offboarding_reset_smoke_${action}`,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  return {
    response,
    status: response.status,
    payload,
  };
}

async function writeJson(filePath, value) {
  await writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

async function writeText(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, value, 'utf8');
}

async function readTextFiles(files) {
  const parts = [];
  for (const filePath of files) {
    if (!/\.(json|md|html|txt)$/i.test(filePath)) continue;
    parts.push(await fs.readFile(filePath, 'utf8'));
  }
  return parts.join('\n');
}

async function listFiles(root) {
  const out = [];
  async function visit(current) {
    let entries = [];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const next = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await visit(next);
      } else if (entry.isFile()) {
        out.push(next);
      }
    }
  }
  await visit(root);
  return out;
}

async function pathExists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function freeGeneratedPort() {
  for (let candidate = 4100; candidate <= 4199; candidate++) {
    try { return await openPort(candidate); } catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
  }
  throw new Error('No isolated generated-app test port is free.');
}

function openPort(requestedPort = 0) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(requestedPort, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function waitForListening(childProcess, expectedPort, timeoutMs, marker = `JASPER Local Agent listening on http://127.0.0.1:${expectedPort}`) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`local agent did not start on port ${expectedPort}. Output:\n${chunks.join('')}`));
    }, timeoutMs);

    const onData = chunk => {
      chunks.push(String(chunk));
      const output = chunks.join('');
      if (output.includes(marker)) {
        cleanup();
        resolve(output);
      }
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(new Error(`local agent exited before readiness (code=${code}, signal=${signal}). Output:\n${chunks.join('')}`));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      childProcess.stdout?.off('data', onData);
      childProcess.stderr?.off('data', onData);
      childProcess.off('exit', onExit);
    };

    childProcess.stdout?.on('data', onData);
    childProcess.stderr?.on('data', onData);
    childProcess.once('exit', onExit);
  });
}

async function stopChild(childProcess) {
  if (!childProcess || childProcess.exitCode !== null || childProcess.signalCode !== null) return;
  childProcess.kill('SIGTERM');
  await waitForExit(childProcess, 5000).catch(() => undefined);
  if (childProcess.exitCode !== null || childProcess.signalCode !== null) return;
  childProcess.kill('SIGKILL');
  await waitForExit(childProcess, 5000).catch(() => undefined);
}

function waitForExit(childProcess, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (childProcess.exitCode !== null || childProcess.signalCode !== null) {
      resolve();
      return;
    }
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('timed out waiting for local agent to stop'));
    }, timeoutMs);
    const onExit = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      clearTimeout(timeout);
      childProcess.off('exit', onExit);
    };
    childProcess.once('exit', onExit);
  });
}
