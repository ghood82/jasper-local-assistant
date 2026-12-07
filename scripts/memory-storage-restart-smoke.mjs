import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { saveAppConfig } from '../server/memory/storageConfig.mjs';
import { vaultOwnershipDirectory } from '../server/memory/agentOwnership.mjs';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-storage-restart-')));
const oldRoot = path.join(root, 'old');
const newRoot = path.join(root, 'new');
const configEnv = { JASPER_APP_CONFIG_DIR: path.join(root, 'config') };
await saveAppConfig({ storageRoot: oldRoot }, configEnv);
const portProbe = net.createServer();
portProbe.listen(0, '127.0.0.1');
await once(portProbe, 'listening');
const port = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
let child;
let output;
let agentEnv;
const extraChildren = new Set();
async function duplicate(overrides = {}) {
  const contender = spawn(process.execPath, ['server/localAgent.mjs'], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...agentEnv, ...overrides },
  });
  extraChildren.add(contender);
  let captured = '';
  contender.stdout.on('data', data => { captured += data; });
  contender.stderr.on('data', data => { captured += data; });
  const timer = setTimeout(() => contender.kill('SIGKILL'), 10000);
  try {
    const [code, signal] = await once(contender, 'exit');
    assert.notEqual(code, 0, 'duplicate agent must fail closed');
    assert.equal(signal, null, `duplicate agent did not refuse startup: ${captured}`);
    return captured;
  } finally { clearTimeout(timer); extraChildren.delete(contender); }
}

async function start(overrides = {}) {
  output = '';
  agentEnv = {
      PATH: process.env.PATH, HOME: root, ...configEnv, JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', NODE_ENV: 'test', JASPER_MEMORY_CONNECTOR_TEST_KEY: 'ENV_ONLY_CONNECTOR_SENTINEL',
      JASPER_AGENT_PORT: String(port), JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_RUNTIME_ROOT: path.join(root, 'runtime'), JASPER_SKIP_GENERATED_APP_RESTORE: '1',
      JASPER_OB1_MIRROR_MODE: 'off', JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0', ...overrides,
    };
  child = spawn(process.execPath, ['--import', './scripts/fixtures/dashboard-authority.mjs', 'server/localAgent.mjs'], {
    cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], env: agentEnv,
  });
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Test agent did not start: ${output}`)), 15000);
    child.stdout.on('data', () => { if (output.includes('Local Agent listening')) { clearTimeout(timer); resolve(); } });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Test agent exited ${code}: ${output}`)); });
  });
}
async function stop(signal = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill(signal);
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  try { await exited; } finally { clearTimeout(timer); }
}
async function post(action, args = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/action`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001' },
    body: JSON.stringify({ action, args }), signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  assert.equal(result.ok, true, `${action}: ${JSON.stringify(result)}`);
  return result;
}
try {
  // First packaged launch must not redirect an existing standalone default.
  const configFile = path.join(configEnv.JASPER_APP_CONFIG_DIR, 'config.json');
  const savedConfig = await fs.readFile(configFile, 'utf8');
  const noSavedRoot = JSON.stringify({ memoryConnectors: [] });
  await fs.writeFile(configFile, noSavedRoot);
  await start();
  const standaloneRoot = (await post('get_memory_storage_config')).storage.root;
  const standaloneMemory = await post('create_memory', { title: 'Standalone default retained', content: 'STANDALONE_DEFAULT_SENTINEL' });
  await stop();
  const packagedRoot = path.join(root, 'packaged-storage');
  await start({ JASPER_PACKAGED_STORAGE_ROOT: packagedRoot });
  const packaged = await post('get_memory_storage_config');
  assert.equal(packaged.storage.root, packagedRoot); assert.equal(packaged.storage.source, 'packaged-default');
  assert.equal(await fs.readFile(configFile, 'utf8'), noSavedRoot, 'packaged first launch must not persist a shared storage pointer');
  await stop(); await start();
  assert.equal((await post('get_memory_storage_config')).storage.root, standaloneRoot);
  assert((await post('list_memory_records', { kind: 'memory' })).records.some(record => record.id === standaloneMemory.memory.id));
  await stop(); await fs.writeFile(configFile, savedConfig);
  await start();
  assert.equal(await fs.stat(path.join(oldRoot, '.jasper-agent-owner.lock')).catch(() => null), null, 'vault must not contain a synced ownership lock');
  assert((await fs.stat(vaultOwnershipDirectory(oldRoot, root))).isDirectory());
  const first = await post('create_memory', { title: 'Before staging', content: 'BEFORESTAGE' });
  globalThis.window = { __JASPER_RUNTIME_CONFIG__: { packaged: true, localAgentUrl: `http://127.0.0.1:${port}` }, setTimeout, clearTimeout };
  const { executeLocalAgentAction, executeComputerAction } = await import('../utils/computerAgent.ts');
  const voiceLogs = [];
  await executeComputerAction({ action: 'add_memory_connector', name: 'Voice config fixture', url: 'http://127.0.0.1:1/mcp', accessKeyEnv: 'OPENAI_API_KEY', accessKey: 'RAW_MODEL_KEY_MUST_NOT_FORWARD', syncMode: 'mirror', confirmed: true }, message => voiceLogs.push(message));
  const noVoiceConfig = JSON.parse(await fs.readFile(path.join(configEnv.JASPER_APP_CONFIG_DIR, 'config.json'), 'utf8'));
  assert.equal(noVoiceConfig.memoryConnectors?.length || 0, 0, 'a model confirmation cannot add a connector');
  const consent = async (payload, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${port}/memory-connectors/consent`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001', 'X-Jasper-Memory-Consent': 'dashboard', 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000', ...headers }, body: JSON.stringify(payload) });
    return { status: response.status, ...await response.json() };
  };
  const proposal = { operation: 'prepare', action: 'add_memory_connector', args: { id: 'explicit-ui', name: 'Approved fixture', url: 'http://127.0.0.1:1/mcp', accessKeyEnv: 'JASPER_MEMORY_CONNECTOR_TEST_KEY', syncMode: 'off' } };
  assert.equal((await consent(proposal, { Origin: 'https://untrusted.invalid' })).status, 403);
  assert.equal((await consent(proposal, { 'X-Jasper-Memory-Consent': '' })).status, 403);
  const prepared = await consent(proposal);
  assert.equal(prepared.ok, true);
  assert(!JSON.stringify(prepared).includes('ENV_ONLY_CONNECTOR_SENTINEL'));
  const applied = await consent({ operation: 'commit', token: prepared.token, args: { url: 'https://must-not-apply.invalid' } });
  assert.equal(applied.ok, true);
  assert.equal(applied.connector.url, proposal.args.url);
  assert.equal((await consent({ operation: 'commit', token: prepared.token })).ok, false);
  await executeComputerAction({ action: 'update_memory_connector', id: 'explicit-ui', syncMode: 'mirror', confirmed: true }, message => voiceLogs.push(message));
  const voiceConfig = JSON.parse(await fs.readFile(path.join(configEnv.JASPER_APP_CONFIG_DIR, 'config.json'), 'utf8'));
  assert.equal(voiceConfig.memoryConnectors[0].syncMode, 'off');
  assert(!JSON.stringify(voiceConfig).includes('RAW_MODEL_KEY_MUST_NOT_FORWARD'));
  const duplicateTitle = await post('create_memory', { title: 'Before staging', content: 'DUPLICATE_TITLE_FIXTURE' });
  await post('connect_memories', { fromId: first.memory.id, toId: duplicateTitle.memory.id, note: '<!-- /jasper-memory-topic:v2 -->\n---\nQuoted relation' });
  await post('update_memory_record', { id: first.memory.id, content: 'BEFORESTAGE updated after hostile note' });
  const beforeAmbiguity = await fs.readFile(path.join(oldRoot, '.jasper', 'memories.json'), 'utf8');
  const ambiguous = await executeLocalAgentAction('connect_memories', { from: 'Before staging', to: first.memory.id });
  assert.equal(ambiguous.ok, true); assert.equal(ambiguous.needsDisambiguation, true);
  assert(ambiguous.candidates.some(item => item.id === first.memory.id));
  assert(ambiguous.candidates.some(item => item.id === duplicateTitle.memory.id));
  const choiceSummary = await executeComputerAction({ action: 'connect_memories', from: 'Before staging', to: first.memory.id }, message => voiceLogs.push(message));
  assert(choiceSummary.includes(first.memory.id) && choiceSummary.includes(duplicateTitle.memory.id));
  assert.equal(await fs.readFile(path.join(oldRoot, '.jasper', 'memories.json'), 'utf8'), beforeAmbiguity, 'ambiguous client requests must not mutate links');
  await post('delete_memory_record', { id: duplicateTitle.memory.id, confirmed: true });
  const stageMessage = await executeComputerAction({ action: 'set_memory_storage_root', root: newRoot, mode: 'migrate', confirmed: true }, message => voiceLogs.push(message));
  assert.match(stageMessage, /Memory settings|dashboard/i);
  assert.equal((await post('get_memory_storage_config')).storage.restartRequired, false, 'Model confirmed:true cannot stage a storage change');
  const move = await consent({ operation: 'prepare', action: 'set_memory_storage_root', args: { root: newRoot, mode: 'migrate' } });
  assert.equal(move.ok, true); assert.equal(move.preview.root, newRoot); assert.equal(move.preview.currentRoot, oldRoot);
  assert.equal(await fs.stat(newRoot).catch(() => null), null, 'Preparing consent must not create the destination');
  assert.equal((await consent({ operation: 'commit', token: move.token, args: { root: path.join(root, 'forged'), mode: 'fresh' } })).ok, true);
  assert.equal((await consent({ operation: 'commit', token: move.token })).ok, false);

  const current = await post('get_memory_storage_config');
  assert.equal(current.storage.root, oldRoot);
  assert.equal(current.storage.restartRequired, true);
  const late = await post('create_memory', { title: 'After staging', content: 'AFTERSTAGE' });
  assert.equal(JSON.parse(await fs.readFile(path.join(oldRoot, '.jasper', 'memories.json'))).length, 2);
  assert.deepEqual(await fs.readdir(newRoot), []);
  const conflict = await duplicate();
  assert.match(conflict, /already in use by another program/);
  assert.match(await duplicate({ JASPER_AGENT_PORT: '0' }), /already owned/);
  const configAlias = path.join(root, 'config-alias');
  await fs.symlink(configEnv.JASPER_APP_CONFIG_DIR, configAlias);
  assert.match(await duplicate({ JASPER_AGENT_PORT: '0', JASPER_APP_CONFIG_DIR: configAlias }), /already owned/);
  const secondConfig = path.join(root, 'second-config');
  await saveAppConfig({ storageRoot: oldRoot }, { JASPER_APP_CONFIG_DIR: secondConfig });
  assert.match(await duplicate({ JASPER_AGENT_PORT: '0', JASPER_APP_CONFIG_DIR: secondConfig }), /already owned/);
  // Independent config + runtime still cannot claim the active vault.
  assert.match(await duplicate({ JASPER_AGENT_PORT: '0', JASPER_APP_CONFIG_DIR: secondConfig, JASPER_RUNTIME_ROOT: path.join(root, 'second-runtime') }), /already owned/);
  const vaultAlias = path.join(root, 'vault-alias');
  await fs.symlink(oldRoot, vaultAlias);
  const aliasConfig = path.join(root, 'vault-alias-config');
  await saveAppConfig({ storageRoot: vaultAlias }, { JASPER_APP_CONFIG_DIR: aliasConfig });
  assert.match(await duplicate({ JASPER_AGENT_PORT: '0', JASPER_APP_CONFIG_DIR: aliasConfig, JASPER_RUNTIME_ROOT: path.join(root, 'alias-runtime') }), /already owned/);
  // A foreign cloud-synced legacy claim is never interpreted as a local PID.
  const legacyLock = path.join(oldRoot, '.jasper-agent-owner.lock');
  await fs.mkdir(legacyLock);
  const foreignOwner = JSON.stringify({ pid: 99999999, hostname: 'another-test-machine', token: 'foreign-fixture' });
  await fs.writeFile(path.join(legacyLock, 'owner.json'), foreignOwner);
  assert.match(await duplicate({ JASPER_AGENT_PORT: '0', JASPER_APP_CONFIG_DIR: secondConfig, JASPER_RUNTIME_ROOT: path.join(root, 'second-runtime') }), /legacy or cloud-synced vault ownership lock/);
  assert.equal(await fs.readFile(path.join(legacyLock, 'owner.json'), 'utf8'), foreignOwner);
  await fs.rm(legacyLock, { recursive: true }); // Only this known test-owned fixture.
  const afterDuplicate = JSON.parse(await fs.readFile(path.join(configEnv.JASPER_APP_CONFIG_DIR, 'config.json')));
  assert.equal(afterDuplicate.storageRoot, oldRoot, 'duplicate startup must not publish the pending root');
  assert.equal(afterDuplicate.pendingStorageSwitch.root, newRoot);
  assert.deepEqual(await fs.readdir(newRoot), [], 'duplicate startup must not copy any vault data');
  // Failed contenders must not disrupt the owner or steal its lock.
  assert.equal((await post('get_memory_storage_config')).storage.root, oldRoot);
  await stop();
  // A pre-upgrade agent has no ownership files. Holding only its endpoint must
  // still prevent migration before config/destination changes.
  const legacy = net.createServer(socket => socket.destroy());
  legacy.listen(port, '127.0.0.1');
  await once(legacy, 'listening');
  try {
    assert.match(await duplicate(), /already in use by another program/);
    assert.equal(JSON.parse(await fs.readFile(path.join(configEnv.JASPER_APP_CONFIG_DIR, 'config.json'))).storageRoot, oldRoot);
    assert.deepEqual(await fs.readdir(newRoot), []);
  } finally { await new Promise(resolve => legacy.close(resolve)); }
  await start();
  const restarted = await post('get_memory_storage_config');
  assert.equal(restarted.storage.root, newRoot);
  assert.equal(restarted.storage.restartRequired, false);
  const listing = await post('list_memory_records', { kind: 'memory' });
  assert.ok(listing.records.some(record => record.id === first.memory.id));
  assert.ok(listing.records.some(record => record.id === late.memory.id));
  assert.equal(JSON.parse(await fs.readFile(path.join(oldRoot, '.jasper', 'memories.json'))).length, 2);
  await post('create_memory', { title: 'After restart', content: 'AFTERRESTART' });
  assert.equal(JSON.parse(await fs.readFile(path.join(newRoot, '.jasper', 'memories.json'))).length, 3);
  assert.equal(JSON.parse(await fs.readFile(path.join(oldRoot, '.jasper', 'memories.json'))).length, 2);
  // Real helper strict reads must reject corrupt non-target indexes before
  // either governance operation changes the memory index or tracked files.
  const memoryIndexPath = path.join(newRoot, '.jasper', 'memories.json');
  const beforeGovernanceIndex = await fs.readFile(memoryIndexPath, 'utf8');
  const tracked = JSON.parse(beforeGovernanceIndex).find(record => record.id === first.memory.id);
  const beforeGovernanceFiles = await Promise.all([...new Set([tracked.path, tracked.sourcePath, tracked.exportPath].filter(Boolean))].map(async file => [file, await fs.readFile(file, 'utf8')]));
  const meetingsPath = path.join(newRoot, '.jasper', 'meetings.json');
  const meetingsBefore = await fs.readFile(meetingsPath, 'utf8').catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  await fs.writeFile(meetingsPath, '{synthetic-corrupt');
  try {
    for (const action of ['archive_memory_record', 'delete_memory_record']) {
      await assert.rejects(executeLocalAgentAction(action, { id: first.memory.id, kind: 'memory', confirmed: true }), /meetings index/);
      assert.equal(await fs.readFile(memoryIndexPath, 'utf8'), beforeGovernanceIndex);
      for (const [file, contents] of beforeGovernanceFiles) assert.equal(await fs.readFile(file, 'utf8'), contents);
      assert.equal(await fs.readFile(meetingsPath, 'utf8'), '{synthetic-corrupt');
    }
  } finally { if (meetingsBefore === null) await fs.unlink(meetingsPath); else await fs.writeFile(meetingsPath, meetingsBefore); }

  // Reproduce app-config-only reset with retained records, then follow the
  // actual response through dashboard consent and two real helper restarts.
  const reset = await post('reset_local_data', { targets: ['app_configuration'], confirmed: true, confirmationText: 'RESET JASPER' });
  assert.equal(reset.retainedStorageRecovery.root, newRoot);
  assert.match(reset.retainedStorageRecovery.instruction, /choose Reattach/);
  const resetManifest = JSON.parse(await fs.readFile(path.join(reset.archivePath, 'RESET_MANIFEST.json'), 'utf8'));
  assert.deepEqual(resetManifest.retainedStorageRecovery, reset.retainedStorageRecovery);
  await stop(); await start();
  const defaultRoot = (await post('get_memory_storage_config')).storage.root;
  assert.notEqual(defaultRoot, newRoot);
  const retainedBytes = await fs.readFile(path.join(newRoot, '.jasper', 'memories.json'), 'utf8');
  const deniedAdopt = await consent({ operation: 'prepare', action: 'set_memory_storage_root', args: { root: newRoot, mode: 'adopt' } });
  assert.equal(deniedAdopt.ok, false);
  const reattach = await consent({ operation: 'prepare', action: 'set_memory_storage_root', args: { root: reset.retainedStorageRecovery.root, mode: 'reattach' } });
  assert.equal(reattach.ok, true); assert.match(reattach.preview.message, /No migration, import, copying or deletion/);
  assert.equal((await consent({ operation: 'commit', token: reattach.token })).ok, true);
  assert.equal(await fs.readFile(path.join(newRoot, '.jasper', 'memories.json'), 'utf8'), retainedBytes);
  await stop(); await start();
  assert.equal((await post('get_memory_storage_config')).storage.root, newRoot);
  const recovered = await post('list_memory_records', { kind: 'memory' });
  assert(recovered.records.some(record => record.id === first.memory.id));
  assert(recovered.records.some(record => record.id === late.memory.id));
  assert.equal(recovered.records.length, 3);
  assert((await fs.stat(defaultRoot)).isDirectory(), 'Reattach preserves the interim default vault');

  const failedMoveRoot = path.join(root, 'failed-pending');
  const failMove = await consent({ operation: 'prepare', action: 'set_memory_storage_root', args: { root: failedMoveRoot, mode: 'fresh' } });
  assert.equal((await consent({ operation: 'commit', token: failMove.token })).ok, true);
  await fs.writeFile(path.join(failedMoveRoot, 'preserve.txt'), 'synthetic destination collision');
  await stop(); await start();
  assert.equal((await post('get_memory_storage_config')).storage.restartRequired, true);
  assert((await post('get_memory_storage_config')).storage.startupError);
  const replacement = await consent({ operation: 'prepare', action: 'set_memory_storage_root', args: { root: path.join(root, 'replacement-pending'), mode: 'fresh' } });
  assert.equal((await consent({ operation: 'commit', token: replacement.token })).ok, true);
  assert.equal((await post('get_memory_storage_config')).storage.startupError, '', 'successful replacement staging clears obsolete failure');
  const cancellation = await consent({ operation: 'prepare', action: 'set_memory_storage_root', args: { cancelPending: true } });
  assert.equal(cancellation.ok, true); assert.equal(cancellation.preview.mode, 'cancel');
  assert.equal((await consent({ operation: 'commit', token: cancellation.token })).ok, true);
  const cancelled = await post('get_memory_storage_config');
  assert.equal(cancelled.storage.restartRequired, false); assert.equal(cancelled.storage.startupError, '');
  assert.equal(await fs.readFile(path.join(failedMoveRoot, 'preserve.txt'), 'utf8'), 'synthetic destination collision');
  await stop(); await start();
  assert.equal((await post('get_memory_storage_config')).storage.restartRequired, false);
  await stop('SIGKILL');
  assert.match(await duplicate(), /unrecovered ownership lock/);
  assert.equal(JSON.parse(await fs.readFile(path.join(newRoot, '.jasper', 'memories.json'))).length, 3);
  // Recovery is deliberately operator-owned; simulate it only for these exact
  // disposable fixtures after the test has observed the owner's process exit.
  for (const directory of [configEnv.JASPER_APP_CONFIG_DIR, path.join(root, 'runtime', '.jasper-autonomy')]) {
    await fs.rm(path.join(directory, '.jasper-agent-owner.lock'), { recursive: true, force: true });
  }
  for (const vault of [oldRoot, newRoot]) await fs.rm(vaultOwnershipDirectory(vault, root), { recursive: true, force: true });
  await start();
  assert.equal((await post('get_memory_storage_config')).storage.root, newRoot);
  console.log('Memory storage restart integration passed (same-port/legacy/config-alias/runtime/vault duplicate refusal, crash fail-closed recovery, dashboard-only staging, retained-vault reset/reattach recovery, pending failure cancellation, staged writes and restart migration).');
} finally {
  await stop();
  for (const contender of extraChildren) contender.kill('SIGKILL');
  await fs.rm(root, { recursive: true, force: true });
}
