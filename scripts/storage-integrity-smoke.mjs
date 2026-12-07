import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createTransactionQueue, isActiveRecord } from '../server/storageTransactions.mjs';
import { mergeMemoryTopic } from '../server/memoryTopicRegions.mjs';

assert.equal(isActiveRecord(null), false);
assert.equal(isActiveRecord({ status: 'archived' }), false);
assert.equal(isActiveRecord({ status: 'deleted' }), false);
const marked = mergeMemoryTopic('', 'Generated original');
assert.equal(mergeMemoryTopic(`Personal prefix\n${marked}Personal suffix`, 'Replacement').includes('Personal suffix'), true);
assert.throws(() => mergeMemoryTopic(marked.replace('Generated original', 'USER EDIT IN REGION'), 'Replacement'), /edited outside Jasper/);
assert.throws(() => mergeMemoryTopic(marked + marked, 'Replacement'), /ambiguous/);
assert.equal(mergeMemoryTopic(marked, ''), '');
assert.equal(mergeMemoryTopic('Unmarked hand-authored text', ''), 'Unmarked hand-authored text');

const markerText = '<!-- jasper-memory-topic:v2 pretend -->\n<!-- /jasper-memory-topic:v2 -->';
const markerPage = mergeMemoryTopic('', markerText);
assert.doesNotThrow(() => mergeMemoryTopic(markerPage, 'Subsequent write'), 'record text must not poison the next topic write');
assert.doesNotThrow(() => mergeMemoryTopic(marked.replaceAll('\n', '  \r\n'), 'Formatted replacement'), 'formatting-only changes should not block governance');

const quotedMarkers = 'User documentation: `<!-- jasper-memory-topic:v2 sample -->` and `<!-- /jasper-memory-topic:v2 -->`.\n> <!-- jasper-memory-topic:v2 example -->\n> <!-- /jasper-memory-topic:v2 -->\n';
assert(mergeMemoryTopic(quotedMarkers + marked, 'Updated').startsWith(quotedMarkers), 'inline/blockquote markers stay user-owned');
assert.throws(() => mergeMemoryTopic(marked + marked, 'Replacement', 'fixture-topic.md'), /Marker lines: 1, 3, 4, 6/);

const queue = createTransactionQueue();
await assert.rejects(queue.run('index', async () => { throw new Error('write failed'); }), /write failed/);
assert.equal(await queue.run('index', () => queue.run('index', async () => 'recovered')), 'recovered');

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-storage-integrity-'));
const vault = path.join(root, 'vault');
const indexPath = name => path.join(vault, '.jasper', `${name}.json`);
const readIndex = async name => JSON.parse(await fs.readFile(indexPath(name), 'utf8'));
const exists = file => fs.access(file).then(() => true, () => false);
const portServer = net.createServer();
portServer.listen(0, '127.0.0.1');
await once(portServer, 'listening');
const port = portServer.address().port;
await new Promise(resolve => portServer.close(resolve));
let child;
let output = '';

async function start() {
  output = '';
  child = spawn(process.execPath, ['--import', './scripts/fixtures/dashboard-authority.mjs', 'server/localAgent.mjs'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH, HOME: root, NODE_ENV: 'test',
      JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
      JASPER_AGENT_PORT: String(port), JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
      JASPER_MEMORY_ROOT: vault, JASPER_OBSIDIAN_VAULT: vault,
      JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off',
      OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Agent startup timed out: ${output}`)), 15000);
    child.stdout.on('data', () => {
      if (output.includes('Local Agent listening')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Agent exited ${code}: ${output}`)); });
  });
}

async function stop() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    try { await exited; } finally { clearTimeout(timer); }
  }
}

async function post(action, args = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/action`, {
    // Permission changes come from Admin Controls, which sends the dashboard header.
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001', ...(action === 'set_action_permission' ? { 'X-Jasper-Dashboard': 'synthetic-dashboard-key-000000000000000000' } : {}) },
    body: JSON.stringify({ action, args }), signal: AbortSignal.timeout(15000),
  });
  return { http: response.status, ...await response.json() };
}

async function ok(action, args) {
  const result = await post(action, args);
  assert.equal(result.ok, true, `${action}: ${JSON.stringify(result)}`);
  return result;
}

try {
  await fs.mkdir(path.dirname(indexPath('reminders')), { recursive: true });
  for (const invalid of ['{broken-reminders', '{"not":"an array"}']) {
    await fs.writeFile(indexPath('reminders'), invalid);
    await start();
    const deadline = Date.now() + 10000;
    while (!output.includes('Reminder check failed') && child.exitCode === null && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(child.exitCode, null, `Unreadable reminders must not stop the helper: ${output}`);
    assert(output.includes('Reminder check failed'), 'Startup must disclose the failed background reminder sweep');
    await ok('list_todos', {});
    assert.equal((await ok('list_reminders', {})).indexUnavailable, true);
    assert.equal(await fs.readFile(indexPath('reminders'), 'utf8'), invalid);
    await fs.writeFile(indexPath('reminders'), '[]');
    assert.equal((await ok('list_reminders', {})).indexUnavailable, false);
    await stop();
  }
  await start();
  const todos = await Promise.all(Array.from({ length: 12 }, (_, i) => ok('add_todo', { title: `Concurrent task ${i}`, notes: `Note ${i}` })));
  let savedTodos = await readIndex('todos');
  assert.equal(savedTodos.length, 12, 'every acknowledged concurrent task must survive');
  for (const item of todos) assert(savedTodos.some(record => record.id === item.todo.id));
  const log = await fs.readFile(path.join(vault, 'memory/log.md'), 'utf8');
  for (let i = 0; i < 12; i++) assert(log.includes(`| Concurrent task ${i}\n`), 'concurrent log appends must survive');

  const duplicates = await Promise.all(['first notes', 'second notes'].map(notes => ok('add_todo', { title: 'Duplicate task', notes })));
  assert.notEqual(duplicates[0].todo.path, duplicates[1].todo.path);
  await ok('complete_todo', { id: duplicates[0].todo.id });
  savedTodos = await readIndex('todos');
  assert.equal(savedTodos.find(item => item.id === duplicates[1].todo.id).status, 'open');
  assert((await fs.readFile(duplicates[1].todo.path, 'utf8')).includes('second notes'));
  assert.equal((await fs.readdir(path.join(vault, 'Todos'))).length, 14, 'completion must not leave a second stale file');

  const outside = path.join(root, 'unrelated-todo-path.md');
  const otherVault = path.join(vault, 'Documents', 'unrelated-todo-path.md');
  const sibling = path.join(vault, 'Todos-backup', 'unrelated-todo-path.md');
  const linkedTarget = path.join(root, 'linked-file.md');
  const linkedPath = path.join(vault, 'Todos', 'linked-file.md');
  const linkedDirectory = path.join(root, 'linked-directory');
  const linkedParent = path.join(vault, 'Todos', 'linked-parent');
  const directory = path.join(vault, 'Todos', 'legacy-directory');
  const shared = path.join(vault, 'Todos', 'shared-legacy.md');
  const managed = path.join(vault, 'Todos', 'old-managed.md');
  for (const file of [outside, otherVault, sibling, linkedTarget, path.join(linkedDirectory, 'old.md'), path.join(directory, 'keep.md'), shared, managed]) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, 'SYNTHETIC_PREVIOUS_TODO_CONTENT_KEEP');
  }
  await fs.symlink(linkedTarget, linkedPath);
  await fs.symlink(linkedDirectory, linkedParent);
  for (const [label, previousPath, keptFile, sharedReference] of [
    ['outside', outside, outside], ['other-vault', otherVault, otherVault], ['boundary', sibling, sibling],
    ['symlink-file', linkedPath, linkedTarget], ['symlink-parent', path.join(linkedParent, 'old.md'), path.join(linkedDirectory, 'old.md')],
    ['directory', directory, path.join(directory, 'keep.md')], ['shared', shared, shared, true], ['managed', managed, null],
  ]) {
    const id = `cleanup-${label}`;
    const records = await readIndex('todos');
    records.push({ id, type: 'todo', title: `Cleanup ${label}`, path: previousPath, status: 'open', priority: 1 });
    if (sharedReference) records.push({ id: 'shared-other', type: 'todo', title: 'Shared other record', status: 'open', path: `${path.join(vault, 'Todos')}/alias/../shared-legacy.md` });
    await fs.writeFile(indexPath('todos'), JSON.stringify(records));
    const completion = await ok('complete_todo', { id });
    assert.equal((await readIndex('todos')).find(record => record.id === id).status, 'complete');
    if (keptFile) {
      assert.equal(await exists(keptFile), true, `Completing ${label} must preserve unrelated/shared data`);
      assert.equal(await fs.readFile(keptFile, 'utf8'), 'SYNTHETIC_PREVIOUS_TODO_CONTENT_KEEP');
      assert(completion.retainedPaths.includes(previousPath));
      if (!sharedReference) assert(completion.maintenanceWarnings.length > 0);
    } else {
      assert.equal(await exists(previousPath), false, 'Unreferenced regular managed files should still be cleaned up');
      assert.deepEqual(completion.removedPaths, [previousPath]);
    }
    if (label === 'symlink-file') assert((await fs.lstat(linkedPath)).isSymbolicLink());
    if (label === 'symlink-parent') assert((await fs.lstat(linkedParent)).isSymbolicLink());
  }

  const reminders = await Promise.all(['Call dentist', 'Call doctor'].map(title => ok('set_reminder', { title })));
  const ambiguous = await post('complete_reminder', { title: 'Call' });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.candidates.length, 2);
  assert((await readIndex('reminders')).every(record => record.status === 'open'));
  await ok('complete_reminder', { title: 'Call dentist' });
  const remainingReminder = await ok('complete_reminder', { title: 'Call' });
  assert.equal(remainingReminder.reminder.id, reminders[1].reminder.id, 'completed reminders must not be matched again');

  const docs = await Promise.all(Array.from({ length: 4 }, (_, i) => ok('create_doc', { title: `Doc ${i}`, content: `Content ${i}`, confirmed: true })));
  assert.equal((await readIndex('documents')).length, docs.length);

  const legacyPath = path.join(vault, 'memory', 'context', 'legacy', 'legacy-topic.md');
  const legacyExport = path.join(vault, 'Memories', 'legacy', 'original.md');
  const legacy = { id: 'legacy-record', title: 'Unrelated', content: 'Zebra wombat', category: 'lexicon', path: legacyPath, relatedMemoryIds: [] };
  const legacyText = '---\nid: "legacy-record"\n---\n# Legacy topic\n\nHAND_AUTHORED_KEEP\n';
  await fs.mkdir(path.dirname(legacyPath), { recursive: true });
  await fs.mkdir(path.dirname(legacyExport), { recursive: true });
  await fs.writeFile(legacyPath, legacyText);
  await fs.writeFile(legacyExport, legacyText);
  await fs.writeFile(indexPath('memories'), JSON.stringify([legacy]));
  const memories = await Promise.all(Array.from({ length: 6 }, (_, i) => ok('create_memory', {
    title: 'Shared topic', content: `Original fact TOKEN${i}`, category: 'general', importance: 5,
  })));
  assert.equal((await readIndex('memories')).length, 7);
  assert.equal(await fs.readFile(legacyPath, 'utf8'), legacyText, 'ordinary memory creation must preserve unrelated legacy user pages');
  assert.equal(await fs.readFile(legacyExport, 'utf8'), legacyText, 'ordinary memory creation must preserve legacy exports');
  const topicPath = memories[0].memory.path;
  const topic = await fs.readFile(topicPath, 'utf8');
  for (let i = 0; i < 6; i++) assert(topic.includes(`TOKEN${i}`), 'shared topic must retain every concurrent entry');
  await fs.appendFile(topicPath, '\nUSER_TOPIC_NOTES_KEEP\n');
  const rawSource = await fs.readFile(memories[0].memory.sourcePath, 'utf8');
  await ok('update_memory_record', { id: memories[0].memory.id, content: 'Corrected fact REVISED' });
  const revisedTopic = await fs.readFile(topicPath, 'utf8');
  assert(revisedTopic.includes('REVISED'));
  assert(revisedTopic.includes('USER_TOPIC_NOTES_KEEP'));
  assert(!revisedTopic.includes('TOKEN0'));
  assert.equal(await fs.readFile(memories[0].memory.sourcePath, 'utf8'), rawSource, 'raw source must remain immutable');

  const moved = await ok('update_memory_record', { id: memories[0].memory.id, title: 'Moved topic', category: 'project' });
  assert.notEqual(moved.record.path, topicPath);
  assert(!(await fs.readFile(topicPath, 'utf8')).includes('REVISED'));
  assert((await fs.readFile(moved.record.path, 'utf8')).includes('REVISED'));
  await ok('archive_memory_record', { id: memories[1].memory.id, kind: 'memory' });
  assert(!(await ok('search_memories', { query: 'TOKEN1' })).memories.some(item => item.id === memories[1].memory.id));
  assert(!(await fs.readFile(topicPath, 'utf8')).includes('TOKEN1'));

  const unconfirmed = await post('delete_memory_record', { id: memories[2].memory.id });
  assert.equal(unconfirmed.http, 409);
  assert.equal(unconfirmed.status, 'confirmation_required');
  assert.equal((await readIndex('memories')).length, 7);
  assert.equal(await fs.readFile(legacyPath, 'utf8'), legacyText, 'ordinary memory creation must preserve unrelated legacy user pages');
  assert.equal(await fs.readFile(legacyExport, 'utf8'), legacyText, 'ordinary memory creation must preserve legacy exports');
  await ok('delete_memory_record', { id: memories[2].memory.id, kind: 'memories', confirmed: true });
  assert(await exists(topicPath), 'deleting one memory must preserve its siblings shared wiki');
  const survivingTopic = await fs.readFile(topicPath, 'utf8');
  assert(!survivingTopic.includes('TOKEN2'));
  assert(survivingTopic.includes('TOKEN3'));
  assert(!(await exists(memories[2].memory.sourcePath)));
  await ok('delete_memory_record', { id: memories[0].memory.id, confirmed: true });
  assert(!(await exists(moved.record.path)), 'delete the topic file when its final record is removed');

  for (const action of ['delete_memory_record', 'export_memory_records', 'confirm_closure_action', 'delete_lifelog_session', 'export_lifelog_session']) {
    const blocked = await post(action, {});
    assert.equal(blocked.http, 409, `${action} must ask for confirmation by default`);
    await ok('set_action_permission', { action, policy: 'askEveryTime' });
    assert.equal((await post(action, {})).http, 409);
  }
  await ok('export_memory_records', { kind: 'memory', confirmed: true });
  const closure = await ok('build_closure_queue', {});
  assert(closure.closureItems.length > 0);
  await ok('confirm_closure_action', { id: closure.closureItems[0].id, confirmed: true });
  // Confirming a stale reminder in the closure queue must complete the reminder itself.
  const staleReminder = await ok('set_reminder', { title: 'Closure queue stale reminder', dueDate: '2026-01-01T09:00:00.000Z' });
  const closureWithReminder = await ok('build_closure_queue', {});
  const reminderClosure = closureWithReminder.closureItems.find(item => item.sourceId === staleReminder.reminder.id);
  assert(reminderClosure, 'an overdue reminder should appear in the closure queue');
  const confirmedReminder = await ok('confirm_closure_action', { id: reminderClosure.id, confirmed: true });
  assert.equal(confirmedReminder.closureItem.executedAction, 'complete_reminder');
  const remindersAfterConfirm = await ok('list_reminders', { status: 'all' });
  const listedReminder = (remindersAfterConfirm.reminders || []).find(item => item.id === staleReminder.reminder.id);
  assert.equal(listedReminder?.status, 'complete', 'Confirm must complete the reminder');
  const lifelog = await ok('start_lifelog_session', { title: 'Regression log', captureTypes: ['manual-notes'] });
  const sessionId = lifelog.lifelogSession.id;
  await ok('stop_lifelog_session', { sessionId });
  await ok('export_lifelog_session', { sessionId, confirmed: true });
  await ok('delete_lifelog_session', { sessionId, confirmed: true });
  await ok('set_action_permission', { action: 'delete_memory_record', policy: 'disabled' });
  assert.equal((await post('delete_memory_record', { id: memories[3].memory.id, confirmed: true })).http, 403);

  // Use the singular kind returned by the UI listing to archive each supported type.
  await ok('save_meeting', { title: 'Archive meeting', transcript: 'A short meeting', summary: 'Summary' });
  await ok('save_conversation_message', { role: 'user', content: 'Archive conversation', sessionId: 'archive-session' });
  for (const kind of ['todo', 'reminder', 'meeting', 'conversation']) {
    const listing = await ok('list_memory_records', { kind });
    assert(listing.records.length > 0, `missing fixture for ${kind}`);
    const record = listing.records[0];
    assert.equal(record.kind, kind);
    await ok('archive_memory_record', { kind: record.kind, id: record.id });
    assert(!(await ok('list_memory_records', { kind })).records.some(item => item.id === record.id));
  }
  assert.equal((await post('list_memory_records', { kind: 'invalid-kind' })).ok, false);

  // Corrupt JSON must fail closed, and must not poison the queue for a later retry.
  const validTodos = await fs.readFile(indexPath('todos'), 'utf8');
  await fs.writeFile(indexPath('todos'), '{broken');
  assert.equal((await post('add_todo', { title: 'Must fail' })).ok, false);
  assert.equal(await fs.readFile(indexPath('todos'), 'utf8'), '{broken');
  await fs.writeFile(indexPath('todos'), validTodos);
  await ok('add_todo', { title: 'Retry after repaired index' });
  // Feature files are never replaced after a failed read, and an unreadable
  // permissions file fails closed instead of lifting every revocation.
  const featureFile = name => path.join(root, 'runtime', '.jasper-autonomy', 'competitive-expansion', name);
  const featureFixtures = [[indexPath('lifelog-sessions'), '{broken-lifelog'], [featureFile('audit-events.json'), '{broken-audit'], [featureFile('action-permissions.json'), '{broken-permissions']];
  const validFeatureFiles = await Promise.all(featureFixtures.map(([file]) => fs.readFile(file, 'utf8')));
  for (const [file, damaged] of featureFixtures.slice(0, 2)) await fs.writeFile(file, damaged);
  assert.equal((await post('start_lifelog_session', { title: 'Must not replace corrupt sessions' })).ok, false);
  for (const [file, damaged] of featureFixtures.slice(0, 2)) assert.equal(await fs.readFile(file, 'utf8'), damaged, `${path.basename(file)} must be kept, not replaced`);
  await fs.writeFile(...featureFixtures[2]);
  const unreadablePolicy = await post('add_todo', { title: 'Must not run with unreadable permissions' });
  assert.equal(unreadablePolicy.ok, false);
  assert.equal(unreadablePolicy.status, 'action_permissions_unreadable');
  assert.equal(unreadablePolicy.http, 503);
  assert.equal((await post('delete_memory_record', { id: 'any', confirmed: true })).status, 'action_permissions_unreadable');
  // Ordinary actions are blocked whatever their risk level; only the bounded
  // recovery and diagnostics set stays usable to investigate and repair.
  for (const action of ['list_todos', 'current_time', 'capability_profile_status']) {
    const blocked = await post(action, {});
    assert.equal(blocked.status, 'action_permissions_unreadable', `${action} must be blocked while permissions are unreadable: ${JSON.stringify(blocked).slice(0, 300)}`);
    assert.equal(blocked.http, 503);
  }
  await ok('security_status', {});
  // Read-only status views stay usable: they return what they can read and name
  // the unreadable file, never showing unreadable permissions as the defaults.
  const permissionsLocation = '~/runtime/.jasper-autonomy/competitive-expansion/action-permissions.json';
  const auditLocation = '~/runtime/.jasper-autonomy/competitive-expansion/audit-events.json';
  const lifelogLocation = '~/vault/.jasper/lifelog-sessions.json';
  for (const [action, expectedUnreadable] of [
    ['trust_center_status', [permissionsLocation, auditLocation, lifelogLocation]],
    ['list_audit_events', [auditLocation]],
    ['list_connectors', [permissionsLocation]],
    ['list_connector_manifests', [permissionsLocation]],
  ]) {
    const degraded = await post(action, {});
    assert.equal(degraded.http, 200, `${action} must degrade, not fail: ${JSON.stringify(degraded).slice(0, 400)}`);
    assert.equal(degraded.ok, true, action);
    assert.deepEqual(degraded.unreadableFiles, expectedUnreadable, `${action} must name each unreadable file`);
    assert.match(degraded.message, /Restore or repair/, `${action} must tell the user how to recover`);
    assert(!JSON.stringify(degraded).includes('{broken-'), `${action} must not echo file contents`);
    if (!['list_connectors', 'list_connector_manifests'].includes(action)) assert.deepEqual(degraded.auditEvents, [], `${action} must not invent audit events`);
    if (action === 'list_connector_manifests') {
      assert(degraded.manifests.length > 0, 'connector manifests must still be listed');
      for (const manifest of degraded.manifests) {
        assert(Object.values(manifest.permissions).every(policy => policy === 'unknown'), `${manifest.id} manifest must not report default policies`);
      }
    } else if (action !== 'list_audit_events') {
      assert(degraded.connectors.length > 0, `${action} must still list connectors`);
      for (const connector of degraded.connectors) {
        assert.equal(connector.permissionsUnreadable, true, `${action}: ${connector.id} permission state must be marked unreadable`);
        assert(Object.values(connector.actionPolicies).every(policy => policy === 'unknown'), `${action}: ${connector.id} must not report default policies`);
        // Unknown permissions must not show a revoked connector as connected or merely awaiting setup.
        assert.equal(connector.status, 'unknown', `${action}: ${connector.id} status must be unknown while permissions are unreadable`);
        assert.equal(connector.setupState, 'unknown', `${action}: ${connector.id} setup state must be unknown while permissions are unreadable`);
      }
    }
  }
  assert.equal((await ok('list_connectors', {})).policies, null, 'saved permissions must not be reported as an empty policy set');
  await ok('local_data_inventory', {});
  await ok('collect_support_bundle', {});
  for (const [file, damaged] of featureFixtures) assert.equal(await fs.readFile(file, 'utf8'), damaged, `status views and audited actions must not replace ${path.basename(file)}`);
  assert(unreadablePolicy.message.includes('~/runtime/.jasper-autonomy/competitive-expansion/action-permissions.json'), 'the denial must say where the permissions file is');
  assert(!unreadablePolicy.message.includes('{broken-permissions'), 'the denial must not echo file contents');
  assert.equal((await post('set_action_permission', { action: 'add_todo', policy: 'askEveryTime' })).ok, false);
  assert.equal(await fs.readFile(featureFixtures[2][0], 'utf8'), '{broken-permissions');
  // Valid JSON with the wrong shape is untrusted in the same way, and is kept for repair.
  await fs.writeFile(featureFixtures[2][0], 'null');
  assert.equal((await post('list_todos', {})).status, 'action_permissions_unreadable');
  assert.equal((await post('set_action_permission', { action: 'add_todo', policy: 'askEveryTime' })).ok, false);
  assert.deepEqual((await ok('list_connectors', {})).unreadableFiles, [permissionsLocation]);
  assert.equal(await fs.readFile(featureFixtures[2][0], 'utf8'), 'null');
  // With permissions repaired but the audit log still unreadable, an export
  // must refuse instead of writing an empty file that looks complete.
  await fs.writeFile(featureFixtures[2][0], validFeatureFiles[2]);
  const exportsBeforeAudit = await fs.readdir(path.join(vault, 'Exports')).catch(() => []);
  const unreadableAuditExport = await post('export_audit_events', { confirmed: true });
  assert.equal(unreadableAuditExport.ok, false, 'an unreadable audit log must not export as an empty one');
  assert.deepEqual(unreadableAuditExport.unreadableFiles, [auditLocation]);
  assert.deepEqual(await fs.readdir(path.join(vault, 'Exports')).catch(() => []), exportsBeforeAudit);
  assert.equal(await fs.readFile(featureFixtures[1][0], 'utf8'), '{broken-audit');
  await Promise.all(featureFixtures.map(([file], index) => fs.writeFile(file, validFeatureFiles[index])));
  await ok('add_todo', { title: 'Runs after feature files are repaired' });

  // Concurrent link writers preserve both directions and durable record exports.
  const linkedA = await ok('create_memory', { title: 'Link alpha', content: 'LINKALPHA', relatedMemories: [] });
  const linkedB = await ok('create_memory', { title: 'Link beta', content: 'LINKBETA', relatedMemories: [] });
  const linkedC = await ok('create_memory', { title: 'Link gamma', content: 'LINKGAMMA', relatedMemories: [] });
  // Automatic similarity links may already connect these titles. Remove them
  // first so the concurrent requests exercise real link writes, not no-ops.
  await ok('disconnect_memories', { from: linkedA.memory.id, to: linkedB.memory.id });
  await ok('disconnect_memories', { from: linkedA.memory.id, to: linkedC.memory.id });
  await Promise.all([
    ok('connect_memories', { from: linkedA.memory.id, to: linkedB.memory.id, note: 'LINK_NOTE_SURVIVES' }),
    ok('connect_memories', { from: linkedA.memory.id, to: linkedC.memory.id }),
    ok('update_memory_record', { id: linkedA.memory.id, content: 'LINKALPHA updated' }),
  ]);
  const linkedRecords = await readIndex('memories');
  const linkedRecord = linkedRecords.find(item => item.id === linkedA.memory.id);
  assert.ok(linkedRecord.relatedMemoryIds.includes(linkedB.memory.id));
  assert.ok(linkedRecord.relatedMemoryIds.includes(linkedC.memory.id));
  assert.equal(linkedRecord.content, 'LINKALPHA updated');
  const linkedTopic = linkedRecord.topicPath || linkedRecord.path;
  const beforeExternalEdit = await fs.readFile(linkedTopic, 'utf8');
  assert.match(beforeExternalEdit, /### Connections/);
  assert.match(beforeExternalEdit, /LINK_NOTE_SURVIVES/);
  await fs.writeFile(linkedTopic, beforeExternalEdit + '\nUSER_OUTSIDE_GENERATED_REGION\n');
  const linkedTodo = await ok('add_todo', { title: 'Cross-kind durable link' });
  await ok('connect_memories', { from: linkedA.memory.id, to: linkedTodo.todo.id });
  await ok('update_memory_record', { id: linkedA.memory.id, content: 'LINKALPHA updated again' });
  assert.ok((await readIndex('memories')).find(item => item.id === linkedA.memory.id).relatedMemoryIds.includes(linkedTodo.todo.id));
  const afterLinkedEdit = await fs.readFile(linkedTopic, 'utf8');
  assert.match(afterLinkedEdit, /USER_OUTSIDE_GENERATED_REGION/);
  assert.match(afterLinkedEdit, /LINK_NOTE_SURVIVES/);
  assert(afterLinkedEdit.includes(path.basename(linkedTodo.todo.path, '.md')), 'cross-kind wiki link survives the edit');

  await ok('update_memory_record', { id: legacy.id, content: 'Updated legacy fact' });
  assert((await fs.readFile(legacyPath, 'utf8')).startsWith(legacyText), 'a targeted legacy edit must preserve every pre-existing byte');
  assert.equal(await fs.readFile(legacyExport, 'utf8'), legacyText);
  assert.equal((await post('set_action_permission', { action: 'delete_memory_record', policy: 'askEveryTime' })).status, 'host_approval_unavailable', 'dashboard transport cannot restore a revoked policy without real host approval');
  const fixturePolicies = JSON.parse(await fs.readFile(featureFixtures[2][0], 'utf8'));
  delete fixturePolicies.delete_memory_record;
  await fs.writeFile(featureFixtures[2][0], JSON.stringify(fixturePolicies));
  await ok('delete_memory_record', { id: legacy.id, confirmed: true });
  assert.equal(await fs.readFile(legacyPath, 'utf8'), legacyText + '\n\n', 'deleting the final record must retain the original shared page');
  assert.equal(await fs.readFile(legacyExport, 'utf8'), legacyText, 'confirmed deletion must not erase arbitrary legacy exports');
  // Review regressions: strict failures preserve files and never report an empty vault.
  const validMeetings = await fs.readFile(indexPath('meetings'), 'utf8');
  const meetingSources = await fs.readdir(path.join(vault, 'sources', 'meetings'));
  await fs.writeFile(indexPath('meetings'), '{broken-meetings');
  assert.equal((await post('save_meeting', { title: 'Must not replace corrupt meetings', transcript: 'PRIVATE', audioBase64: 'dGVzdA==' })).ok, false);
  assert.equal(await fs.readFile(indexPath('meetings'), 'utf8'), '{broken-meetings');
  assert.deepEqual(await fs.readdir(path.join(vault, 'sources', 'meetings')), meetingSources, 'strict index read must precede source/audio writes');
  await fs.writeFile(indexPath('meetings'), validMeetings);
  const validMemories = await fs.readFile(indexPath('memories'), 'utf8');
  await fs.writeFile(indexPath('memories'), '{broken-memories');
  assert.equal((await post('list_memory_records', { kind: 'memory' })).ok, false, 'corrupt vault listing must not report success');
  for (const invalid of ['{broken-memories', '{"not":"an array"}']) {
    await fs.writeFile(indexPath('memories'), invalid);
    for (const query of ['', 'TOKEN3']) {
      const unavailable = await post('search_memories', { query });
      assert.equal(unavailable.ok, false, 'Unreadable memory index must not report a successful recall');
      assert.equal(unavailable.indexUnavailable, true);
      assert.deepEqual(unavailable.unavailableKinds, ['memories']);
      assert.deepEqual(unavailable.memories, []);
      assert.match(unavailable.message, /index.*could not be read/i);
      assert.doesNotMatch(unavailable.message, /Found \d+ local memories/);
      assert.equal(await fs.readFile(indexPath('memories'), 'utf8'), invalid);
    }
  }
  await fs.writeFile(indexPath('memories'), '{broken-memories');
  assert.equal(await fs.readFile(indexPath('memories'), 'utf8'), '{broken-memories');
  await fs.writeFile(indexPath('memories'), JSON.stringify([null, { id: 'status-only-archive', title: 'Archived by status', status: 'archived' }]));
  assert.deepEqual((await ok('list_memory_records', { kind: 'memory' })).records, []);
  assert.equal((await ok('list_memory_records', { kind: 'memory', includeArchived: true })).records[0].status, 'archived');
  await fs.writeFile(indexPath('memories'), validMemories);
  const validConversations = await fs.readFile(indexPath('conversations'), 'utf8');
  await fs.writeFile(indexPath('conversations'), '{broken-conversations');
  const partialVault = await ok('list_memory_records', { includeArchived: true });
  assert.equal(partialVault.partial, true);
  assert.equal(partialVault.totalMatched, null, 'an unreadable kind leaves the complete matching count unknown');
  assert.deepEqual(partialVault.unavailableKinds, ['conversations']);
  assert(partialVault.availableKinds.includes('memories'));
  assert(partialVault.records.some(record => record.kind === 'memory'));
  assert(partialVault.warnings[0].includes('conversations'));
  assert.equal((await post('list_memory_records', { kind: 'conversations' })).ok, false);
  const exportsBefore = await fs.readdir(path.join(vault, 'Exports')).catch(() => []);
  assert.equal((await post('export_memory_records', { confirmed: true })).ok, false, 'partial export must not silently look complete');
  assert.deepEqual(await fs.readdir(path.join(vault, 'Exports')).catch(() => []), exportsBefore);
  await fs.writeFile(indexPath('conversations'), validConversations);

  // An imported path-less row is not an instruction to migrate its topic while
  // saving an unrelated record, even if the inferred legacy page is ambiguous.
  const pathless = { id: 'pathless-legacy', title: 'Quokka legacy', content: 'Zorblatt', category: 'lexicon' };
  const inferredLegacyPath = path.join(vault, 'memory/context/lexicon/quokka-legacy.md');
  const ambiguousLegacy = marked + marked;
  await fs.mkdir(path.dirname(inferredLegacyPath), { recursive: true });
  await fs.writeFile(inferredLegacyPath, ambiguousLegacy);
  await fs.writeFile(indexPath('memories'), JSON.stringify([...(await readIndex('memories')), pathless]));
  await ok('create_memory', { title: 'Independent astronomy', content: 'Nebula orbit', category: 'science' });
  assert.deepEqual((await readIndex('memories')).find(record => record.id === pathless.id), pathless, 'untouched imported rows are not back-filled or otherwise migrated');
  assert.equal(await fs.readFile(inferredLegacyPath, 'utf8'), ambiguousLegacy, 'unrelated legacy marker ambiguity cannot block or alter a new memory');
  assert.equal(await exists(path.join(vault, '.jasper/memory-records/pathless-legacy.md')), false, 'no private snapshot is created for an untouched imported row');

  const completeSelection = await ok('list_memory_records', { kind: 'todos', query: 'Concurrent task', limit: 200 });
  const limitedExport = await ok('export_memory_records', { kind: 'todos', query: 'Concurrent task', limit: 2, confirmed: true });
  assert.equal(limitedExport.records, 2);
  assert.equal(limitedExport.totalMatched, completeSelection.records.length);
  assert.equal(limitedExport.truncated, true);
  assert.equal(limitedExport.limit, 2);
  assert(limitedExport.message.includes(`2 of ${completeSelection.records.length}`));
  const exportedText = await fs.readFile(limitedExport.path, 'utf8');
  assert.equal(exportedText.split('\n').filter(line => line.startsWith('## ')).length, 2);
  assert(exportedText.includes(`Records: 2 of ${completeSelection.records.length} matching records`));
  assert(exportedText.includes('Incomplete export:'));
  assert(exportedText.includes('Limit: 2'));
  const completeExport = await ok('export_memory_records', { kind: 'todos', query: 'Concurrent task', limit: 200, confirmed: true });
  assert.equal(completeExport.truncated, false);
  assert.equal(completeExport.records, completeExport.totalMatched);
  assert(!(await fs.readFile(completeExport.path, 'utf8')).includes('Incomplete export:'));

  // No stored index path can turn an unrelated user note into generated output.
  const outsideWiki = path.join(vault, 'Personal.md');
  const outsideText = '# User-owned note\nKEEP_EXACTLY\n';
  await fs.writeFile(outsideWiki, outsideText);
  const foreign = { id: 'foreign-record', title: 'Legacy foreign pointer', content: 'FOREIGN_REFERENCE', category: 'general', path: outsideWiki, sourcePath: outsideWiki,
    relatedMemories: [{ id: 'missing-legacy-neighbor', title: 'Retained legacy summary' }] };
  await fs.writeFile(indexPath('memories'), JSON.stringify([...(await readIndex('memories')), foreign]));
  const linked = await ok('create_memory', { title: 'Foreign pointer neighbor', content: 'NEW_FOREIGN_NEIGHBOR', related: [foreign.id] });
  assert(linked.maintenanceWarnings.some(message => message.includes(outsideWiki)));
  assert.equal(await fs.readFile(outsideWiki, 'utf8'), outsideText);
  const durableForeign = (await readIndex('memories')).find(record => record.id === foreign.id);
  assert(durableForeign.relatedMemories.some(item => item.id === 'missing-legacy-neighbor'), 'sparse imported relation summaries survive');
  const removedForeign = await ok('delete_memory_record', { id: foreign.id, confirmed: true });
  assert(removedForeign.retainedPaths.includes(outsideWiki));
  assert.equal(removedForeign.retainedCopyCount, null, 'untracked copies cannot be counted from removed files');
  assert.equal(await fs.readFile(outsideWiki, 'utf8'), outsideText, 'legacy source pointer must not delete unrelated user files');

  const graph = await (await fetch(`http://127.0.0.1:${port}/memory-graph`, { headers: { Origin: 'http://127.0.0.1:3001' }, signal: AbortSignal.timeout(15000) })).json();
  const legacyNode = graph.nodes.find(node => node.id === 'memory-exports');
  assert.equal(legacyNode.label, 'Legacy exports');
  assert(legacyNode.detail.includes('no longer refreshed'));
  assert(legacyNode.detail.includes('private recovery snapshots'));
  assert.equal(legacyNode.insights, undefined, 'new records must not be presented as existing legacy exports');
  const poison = await ok('create_memory', { title: 'Marker topic', content: markerText });
  await ok('update_memory_record', { id: poison.memory.id, content: markerText + '\nUpdated marker content' });
  assert.equal(poison.memory.exportPath, undefined, 'private snapshots are not returned as exports');
  const poisonIndex = await readIndex('memories');
  poisonIndex.find(record => record.id === poison.memory.id).exportPath = path.join(vault, '.jasper', 'memory-records', `${encodeURIComponent(poison.memory.id)}.md`);
  await fs.writeFile(indexPath('memories'), JSON.stringify(poisonIndex));
  const publicPoison = await ok('search_memories', { query: 'Updated marker content', limit: 25 });
  assert.equal(publicPoison.memories.find(record => record.id === poison.memory.id)?.exportPath, undefined, 'prior internal alias is hidden from search without migrating the index');
  assert((await readIndex('memories')).find(record => record.id === poison.memory.id).exportPath, 'read-only search leaves index bytes intact');
  const poisonPage = await fs.readFile(poison.memory.path, 'utf8');
  const editedPage = poisonPage.replace('Updated marker content', 'USER_EDITED_TOPIC_REGION');
  await fs.writeFile(poison.memory.path, editedPage);
  const directBefore = await fs.readFile(path.join(vault, '.jasper', 'memory-records', `${encodeURIComponent(poison.memory.id)}.md`), 'utf8');
  const failedEdit = await post('update_memory_record', { id: poison.memory.id, content: 'Must fail closed' });
  assert.equal(failedEdit.ok, false);
  assert(failedEdit.message.includes(poison.memory.path), 'recovery error must identify the topic');
  assert(failedEdit.message.includes('while keeping their content'), 'recovery guidance preserves edits');
  assert.equal(await fs.readFile(path.join(vault, '.jasper', 'memory-records', `${encodeURIComponent(poison.memory.id)}.md`), 'utf8'), directBefore);
  assert.equal((await readIndex('memories')).find(record => record.id === poison.memory.id).content, markerText + '\nUpdated marker content');
  const safeNeighbor = await ok('create_memory', { title: 'Independent related topic', content: 'SAFE_NEIGHBOR', related: [poison.memory.id] });
  assert(safeNeighbor.maintenanceWarnings.some(message => message.includes(poison.memory.path)), 'failed derivative refresh must be explicit');
  assert.equal(await fs.readFile(poison.memory.path, 'utf8'), editedPage);
  const poisonSnapshot = await fs.readFile(path.join(vault, '.jasper', 'memory-records', `${encodeURIComponent(poison.memory.id)}.md`), 'utf8');
  assert(poisonSnapshot.includes(safeNeighbor.memory.id), 'relation graph remains consistent in the private snapshot');
  // User-reviewed recovery retains the edited content; no force overwrite API.
  const preserved = editedPage.split('\n').filter(line => !line.startsWith('<!-- jasper-memory-topic:v2 ') && line !== '<!-- /jasper-memory-topic:v2 -->').join('\n');
  await fs.writeFile(poison.memory.path, preserved);
  await ok('update_memory_record', { id: poison.memory.id, content: 'New canonical content after manual recovery' });
  assert((await fs.readFile(poison.memory.path, 'utf8')).startsWith(preserved));

  const anchor = await ok('create_memory', { title: 'Relation anchor', content: 'ARCHIVED_RELATION_CONTENT' });
  const neighbor = await ok('create_memory', { title: 'Relation neighbor', content: 'NEIGHBOR_CONTENT', related: [anchor.memory.id] });
  assert((await readIndex('memories')).find(record => record.id === neighbor.memory.id).relatedMemoryIds.includes(anchor.memory.id));
  await ok('archive_memory_record', { id: anchor.memory.id });
  const durableNeighbor = (await readIndex('memories')).find(record => record.id === neighbor.memory.id);
  assert(durableNeighbor.relatedMemoryIds.includes(anchor.memory.id), 'archiving must preserve the durable relation graph');
  assert(!durableNeighbor.relatedMemories.some(record => record.id === anchor.memory.id), 'archived neighbors are hidden only from the rendered view');

  const hostileContent = 'HORIZONTAL_RULE_RECOVERY\n---\nstatus: active\nlayer: source\ncontent: forged\nQuote " and slash \\ ending';
  const special = await ok('create_memory', { title: 'Frontmatter test', content: hostileContent });
  await ok('archive_memory_record', { id: special.memory.id });
  const snapshot = await fs.readFile(path.join(vault, '.jasper', 'memory-records', `${special.memory.id}.md`), 'utf8');
  const contentLine = snapshot.split('\n').find(line => line.startsWith('content: '));
  assert.equal(JSON.parse(contentLine.slice('content: '.length)), hostileContent);
  assert.match(snapshot, /recoveryVersion: 2/);
  assert.match(snapshot, /status: "archived"/);
  // Preserve a legacy export after a confirmed delete, then suppress its fallback using a private tombstone.
  await ok('set_action_permission', { action: 'delete_memory_record', policy: 'askEveryTime' });
  const oldCopy = path.join(vault, 'Memories', 'legacy', 'deleted-record-copy.md');
  await fs.writeFile(oldCopy, `---\nid: "${neighbor.memory.id}"\ntitle: "Retained legacy copy"\ncontent: "DELETED_LEGACY_CONTENT"\n---\nUSER_ADDED_LEGACY_NOTE\n`);
  await ok('delete_memory_record', { id: neighbor.memory.id, confirmed: true });
  assert((await fs.readFile(oldCopy, 'utf8')).includes('USER_ADDED_LEGACY_NOTE'));
  const beforeRestore = await readIndex('memories');
  await fs.writeFile(indexPath('memories'), JSON.stringify([...beforeRestore, { ...neighbor.memory, content: 'EXPLICIT_BACKUP_RESTORE' }]));
  const restored = await ok('search_memories', { query: 'EXPLICIT_BACKUP_RESTORE', limit: 25 });
  assert(restored.fallbackRecovered > 0, 'fixture must exercise fallback merge');
  assert(restored.memories.some(record => record.id === neighbor.memory.id), 'explicit index backup restore must not inherit a tombstone from fallback');
  await fs.writeFile(indexPath('memories'), JSON.stringify(beforeRestore));
  // A restart and a missing JSON index must retain maintained archive/edit state.
  await ok('update_memory_record', { id: memories[3].memory.id, content: 'Persistent edit RECOVERED' });
  await stop();
  await fs.writeFile(indexPath('memories'), '[]');
  await start();
  const recovered = await ok('search_memories', { query: 'TOKEN1 RECOVERED TOKEN2', limit: 25 });
  assert(!recovered.memories.some(item => item.id === memories[1].memory.id), 'archive state must survive Markdown recovery');
  assert(!recovered.memories.some(item => item.id === memories[2].memory.id), 'deleted records must not return during recovery');
  assert.equal(recovered.memories.find(item => item.id === memories[3].memory.id)?.content, 'Persistent edit RECOVERED');
  const recoveredLinks = await ok('search_memories', { query: 'LINKALPHA', limit: 25 });
  assert.ok(recoveredLinks.memories.find(item => item.id === linkedA.memory.id).relatedMemoryIds.includes(linkedTodo.todo.id), 'cross-kind links survive Markdown recovery');
  const hostileRecovery = await ok('search_memories', { query: 'HORIZONTAL_RULE_RECOVERY DELETED_LEGACY_CONTENT HAND_AUTHORED_KEEP', limit: 25 });
  assert(!hostileRecovery.memories.some(record => record.id === legacy.id), 'retained legacy topic must not resurrect its deleted record');
  assert(!hostileRecovery.memories.some(record => record.id === special.memory.id), 'horizontal rules and key-like content must not resurrect an archived record');
  assert(!hostileRecovery.memories.some(record => record.id === neighbor.memory.id), 'retained legacy copy must not resurrect a deleted record');
  console.log('Storage integrity and confirmation regression checks passed.');
} finally {
  await stop();
  await fs.rm(root, { recursive: true, force: true });
}
