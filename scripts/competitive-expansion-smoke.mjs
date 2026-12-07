import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCompetitiveFeatureStore } from '../server/competitiveExpansion.mjs';
import { OFFBOARDING_RECOVERY_ACTIONS, classifyActionRisk, createLocalAgentSecurity } from '../server/security/actionSecurity.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-competitive-expansion-'));
const storageRoot = path.join(root, 'vault');
const indexDir = path.join(storageRoot, '.jasper');
const autonomyDir = path.join(root, 'autonomy');
const indexes = {
  memories: [
    {
      id: 'mem-1',
      title: 'Important buyer preference',
      content: 'The product must stay local-first.',
      category: 'product',
      importance: 9,
      tags: ['product'],
      createdAt: '2026-05-19T12:00:00.000Z',
    },
  ],
  todos: [
    { id: 'todo-1', title: 'Send follow-up', status: 'open', priority: 3, createdAt: '2026-05-19T12:00:00.000Z' },
  ],
  reminders: [
    { id: 'rem-1', title: 'Review action list', status: 'open', dueDate: '2026-01-01T12:00:00.000Z' },
  ],
  meetings: [
    {
      id: 'meeting-1',
      title: 'Launch call',
      createdAt: '2026-05-19T12:00:00.000Z',
      actionItems: [{ title: 'Draft launch checklist' }],
    },
  ],
  conversations: [],
};

async function atomicWriteFile(filePath, contents) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, contents);
}

const notifications = [];
const storeOptions = {
  projectRoot: root,
  storageRoot,
  indexDir,
  autonomyDir,
  localAgentBaseUrl: 'http://127.0.0.1:8787',
  env: {},
  createId: prefix => `${prefix}-${Math.random().toString(36).slice(2, 8)}`,
  slugify: value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
  atomicWriteFile,
  readIndex: async name => indexes[name] || [],
  writeIndex: async (name, records) => {
    indexes[name] = records;
  },
  appendMemoryLog: async () => {},
  refreshMemoryWikiIndex: async () => {},
  notificationCenter: {
    queueNotification: async payload => {
      notifications.push(payload);
      return { ok: true, notification: payload };
    },
  },
  classifyActionRisk,
  getSecurityStatus: () => ({ killSwitch: false, score: 100 }),
  getOrchestrationStatus: async () => ({ adapters: {} }),
  getWaveAdapterStatus: () => ({ ready: false }),
  getWaveApiStatus: () => ({ ready: false }),
  getOB1AdapterStatus: () => ({ ready: false }),
};
const store = createCompetitiveFeatureStore(storeOptions);

const vision = await store.startVisionSession({ source: 'screen', scope: 'all-displays', ttlMs: 60000 });
assert.equal(vision.ok, true);
assert.equal(vision.visionSession.status, 'active');
assert.equal((await store.listVisionSessions()).active.length, 1);
assert.equal((await store.stopVisionSession({ id: vision.visionSession.id })).ok, true);

const defaultDocWrite = await store.beforeAction('create_doc', {});
assert.equal(defaultDocWrite.allowed, false);
assert.equal(defaultDocWrite.status, 'confirmation_required');
assert.equal((await store.beforeAction('create_doc', { confirmed: true })).allowed, true);
assert.equal((await store.beforeAction('disconnect_email_account', { cancelPendingOnly: true })).status, 'confirmation_required');
assert.equal((await store.beforeAction('disconnect_email_account', { cancelPendingOnly: true, confirmed: true })).allowed, true);
const defaultConnectorWrite = await store.beforeAction('ob1_capture', {});
assert.equal(defaultConnectorWrite.allowed, false);
assert.equal(defaultConnectorWrite.status, 'confirmation_required');

const permission = await store.setActionPermission({ action: 'send_message', policy: 'disabled' });
assert.equal(permission.ok, true);
const blocked = await store.beforeAction('send_message', {});
assert.equal(blocked.allowed, false);
assert.equal(blocked.status, 'action_disabled');
for (const action of ['cancel_local_data_deletion', 'local_data_inventory']) {
  await store.setActionPermission({ action, policy: 'disabled' });
  assert.equal((await store.beforeAction(action, {})).allowed, action === 'cancel_local_data_deletion', `${action} respects ordinary permissions except cancellation`);
}

const askPermission = await store.setActionPermission({ action: 'ob1_capture', policy: 'askEveryTime' });
assert.equal(askPermission.ok, true);
const needsConfirmation = await store.beforeAction('ob1_capture', {});
assert.equal(needsConfirmation.allowed, false);
assert.equal(needsConfirmation.status, 'confirmation_required');
assert.equal((await store.beforeAction('ob1_capture', { confirmed: true })).allowed, true);

const connectors = await store.listConnectors();
assert(connectors.connectors.some(connector => connector.id === 'mac-calendar'));
assert(connectors.connectors.some(connector => connector.actionPolicies.send_message === 'disabled'));
assert(connectors.connectors.every(connector => Array.isArray(connector.setupSteps)));

// Overlapping permission changes must all persist: an acknowledged "disabled"
// that is later lost leaves the action runnable (fail-open).
const concurrentStore = createCompetitiveFeatureStore({ ...storeOptions, autonomyDir: path.join(root, 'autonomy-concurrency'), indexDir: path.join(root, 'concurrency-index') });
const racedActions = ['create_doc', 'add_todo', 'set_reminder', 'create_memory', 'save_meeting'];
const racedChanges = await Promise.all([
  ...racedActions.map(action => concurrentStore.setActionPermission({ action, policy: 'disabled' })),
  concurrentStore.revokeConnector({ connectorId: 'openai', reason: 'concurrent revoke' }),
]);
assert(racedChanges.every(result => result.ok));
for (const action of [...racedActions, 'openai_vision']) {
  assert.equal((await concurrentStore.beforeAction(action, { confirmed: true })).status, 'action_disabled', `${action} must stay disabled after concurrent permission changes`);
}
// Every acknowledged concurrent lifelog and audit write must survive.
const concurrentSessions = await Promise.all(Array.from({ length: 10 }, (_, i) => concurrentStore.startLifelogSession({ title: `Concurrent session ${i}` })));
assert.equal((await concurrentStore.listLifelogSessions({ limit: 50 })).lifelogSessions.length, 10, 'every started lifelog session must persist');
const appendTarget = concurrentSessions[0].lifelogSession.id;
await Promise.all(Array.from({ length: 10 }, (_, i) => concurrentStore.appendLifelogEvent({ sessionId: appendTarget, content: `Concurrent event ${i}` })));
assert.equal((await concurrentStore.listLifelogSessions({ limit: 50 })).lifelogSessions.find(session => session.id === appendTarget).events.length, 10, 'every appended lifelog event must persist');
await Promise.all(Array.from({ length: 10 }, (_, i) => concurrentStore.recordAuditEvent({ action: 'delete_memory_record', args: { id: `mem-${i}` }, result: { ok: true, message: 'Deleted memory.' } })));
assert.equal((await concurrentStore.listAuditEvents({ limit: 50 })).auditEvents.length, 10, 'every audit event must persist');

// A permissions file that parses but has the wrong shape, or an entry with an
// unknown policy, must fail closed exactly like unreadable JSON: it can neither
// lift a revocation nor be overwritten by the next permission change.
const schemaStore = createCompetitiveFeatureStore({ ...storeOptions, autonomyDir: path.join(root, 'autonomy-permission-schema'), indexDir: path.join(root, 'permission-schema-index') });
const schemaPermissionsFile = path.join(root, 'autonomy-permission-schema', 'competitive-expansion', 'action-permissions.json');
assert.equal((await schemaStore.setActionPermission({ action: 'create_doc', policy: 'disabled' })).ok, true);
assert.equal((await schemaStore.beforeAction('create_doc', { confirmed: true })).status, 'action_disabled');
assert.equal((await schemaStore.revokeConnector({ connectorId: 'openai', reason: 'schema smoke revoke' })).ok, true);
assert.equal((await schemaStore.listConnectors()).connectors.find(connector => connector.id === 'openai').status, 'disabled');
for (const invalid of [
  'null', '[]', '[{"action":"create_doc","policy":"disabled"}]', '42', '"disabled"', 'true',
  '{"create_doc":"disabled"}', '{"create_doc":null}', '{"create_doc":["disabled"]}', '{"create_doc":{}}',
  '{"create_doc":{"policy":"deny"}}', '{"create_doc":{"policy":"Disabled"}}', '{"create_doc":{"policy":true}}',
  '{"send_message":{"action":"send_message","policy":"disabled"},"create_doc":{"action":"create_doc","policy":"never"}}',
]) {
  await fs.writeFile(schemaPermissionsFile, invalid);
  const decision = await schemaStore.beforeAction('create_doc', { confirmed: true });
  assert.equal(decision.allowed, false, `create_doc must not run with permissions ${invalid}`);
  assert.equal(decision.status, 'action_permissions_unreadable', `permissions ${invalid}: ${JSON.stringify(decision)}`);
  assert.equal(decision.httpStatus, 503);
  await assert.rejects(schemaStore.setActionPermission({ action: 'create_doc', policy: 'askEveryTime' }), { code: 'JASPER_FEATURE_DATA_UNREADABLE' }, `permissions ${invalid} must not be replaced`);
  const listing = await schemaStore.listConnectors();
  assert.equal(listing.ok, true);
  assert.equal(listing.policies, null, `permissions ${invalid} must not be reported as a policy set`);
  assert.equal(listing.unreadableFiles?.length, 1, `permissions ${invalid} must be reported as unreadable`);
  assert(listing.connectors.every(connector => connector.permissionsUnreadable === true));
  // A revoked connector must read as unknown, never as its raw connection status.
  for (const connector of listing.connectors) {
    assert.deepEqual([connector.status, connector.setupState], ['unknown', 'unknown'], `permissions ${invalid}: ${connector.id} must not show a known status`);
  }
  assert.equal(await fs.readFile(schemaPermissionsFile, 'utf8'), invalid, `permissions ${invalid} must be kept for repair`);
}
// While permissions cannot be trusted, only the bounded recovery and
// diagnostics actions run, whatever an ordinary action's risk level.
await fs.writeFile(schemaPermissionsFile, '{broken-permissions');
for (const action of ['list_todos', 'current_time', 'capability_profile_status', 'self_modify_status', 'export_audit_events', 'add_todo']) {
  const decision = await schemaStore.beforeAction(action, { confirmed: true });
  assert.equal(decision.status, 'action_permissions_unreadable', `${action} must be blocked while permissions are unreadable: ${JSON.stringify(decision)}`);
}
for (const action of [
  'local_data_inventory', 'cancel_local_data_deletion', 'restart_local_agent', 'security_status', 'set_kill_switch',
  'collect_support_bundle', 'trust_center_status', 'list_audit_events', 'list_connectors', 'list_connector_manifests',
  'reset_local_data', 'permanently_delete_local_data',
]) {
  assert.equal((await schemaStore.beforeAction(action, { confirmed: true })).allowed, true, `${action} must stay available for recovery`);
}
// The same set is what stays usable while a local data deletion is pending.
for (const action of OFFBOARDING_RECOVERY_ACTIONS) {
  assert.equal((await schemaStore.beforeAction(action, { confirmed: true })).allowed, true, `${action} must stay available for recovery`);
}
await fs.writeFile(schemaPermissionsFile, '{"create_doc":{"action":"create_doc","policy":"disabled"}}');
assert.equal((await schemaStore.beforeAction('create_doc', { confirmed: true })).status, 'action_disabled', 'a repaired file applies its revocations again');
assert.equal((await schemaStore.beforeAction('list_todos', {})).allowed, true, 'a repaired file restores ordinary actions');

// A group change from Admin Controls is one all-or-nothing permission batch:
// it can never stop half way and leave some of the group more permissive.
const EXTERNAL_WRITES = ['send_message', 'teams_send_staged_reply', 'confirm_email_action', 'disconnect_email_account', 'create_macos_calendar_event', 'wave_api_update_session', 'wave_api_update_action_items', 'wave_api_create_folder', 'ob1_capture', 'approve_staged_action'];
const groupBatch = (actions, policy) => ({ actions: actions.map(action => ({ action, policy })), reason: 'External Writes set from Admin Controls', updatedBy: 'local-admin' });
let failPermissionWrites = false;
const batchAutonomyDir = path.join(root, 'autonomy-permission-batch');
const batchPermissionsFile = path.join(batchAutonomyDir, 'competitive-expansion', 'action-permissions.json');
const batchStore = createCompetitiveFeatureStore({
  ...storeOptions,
  autonomyDir: batchAutonomyDir,
  atomicWriteFile: async (filePath, contents) => {
    if (failPermissionWrites && filePath === batchPermissionsFile) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
    return atomicWriteFile(filePath, contents);
  },
});
let clock = 5_000_000;
const batchSecurity = createLocalAgentSecurity({ env: {}, now: () => clock });
async function changePermissions(args) {
  const gate = batchSecurity.beforeAction('set_action_permission', args);
  if (!gate.allowed) return { status: gate.status };
  clock += 500;
  return batchStore.setActionPermission(args);
}
for (let i = 0; i < 30; i += 1) {
  const relaxed = await changePermissions({ action: EXTERNAL_WRITES[i % EXTERNAL_WRITES.length], policy: 'allowWhenUserInitiated' });
  assert.equal(relaxed.ok, true, `relaxing change ${i + 1} is within the cap`);
}
assert.equal((await changePermissions({ action: 'send_message', policy: 'allowWhenUserInitiated' })).status, 'rate_limited', 'positive control: relaxing changes are still capped');
const revoked = await changePermissions(groupBatch(EXTERNAL_WRITES, 'disabled'));
assert.equal(revoked.ok, true, `revoking a whole group after the cap is spent must succeed: ${JSON.stringify(revoked)}`);
const savedAfterRevoke = JSON.parse(await fs.readFile(batchPermissionsFile, 'utf8'));
assert.deepEqual(EXTERNAL_WRITES.map(action => savedAfterRevoke[action]?.policy), EXTERNAL_WRITES.map(() => 'disabled'), 'every action in the group is revoked');
assert.equal(new Set(EXTERNAL_WRITES.map(action => savedAfterRevoke[action].updatedAt)).size, 1, 'the group is written as one change');
for (const action of EXTERNAL_WRITES) assert.equal((await batchStore.beforeAction(action, { confirmed: true })).status, 'action_disabled');
assert.match(revoked.message, /10 actions/);
assert(revoked.message.includes('approve_staged_action=disabled'), 'the result (and so the audit summary) names the changed actions');
assert.equal((await changePermissions(groupBatch(EXTERNAL_WRITES, 'askEveryTime'))).status, 'rate_limited', 'disabled to askEveryTime is loosening and must be capped');
assert.equal(await fs.readFile(batchPermissionsFile, 'utf8'), JSON.stringify(savedAfterRevoke, null, 2) + '\n', 'capped loosening preserves the entire revoked batch');
// Invalid entries reject the whole batch and leave the saved file untouched.
const beforeInvalid = await fs.readFile(batchPermissionsFile, 'utf8');
for (const invalid of [
  { actions: [{ action: 'send_message', policy: 'disabled' }, { action: 'not an action!', policy: 'disabled' }] },
  { actions: [{ action: 'send_message', policy: 'disabled' }, { action: 'ob1_capture', policy: 'never' }] },
  { actions: [{ action: 'send_message', policy: 'disabled' }, {}] },
  { actions: [] },
  { actions: Array.from({ length: 65 }, (_, i) => ({ action: `fixture_action_${i}`, policy: 'disabled' })) },
]) {
  const rejected = await batchStore.setActionPermission(invalid);
  assert.equal(rejected.ok, false, `invalid batch must be refused: ${JSON.stringify(invalid).slice(0, 120)}`);
  assert.equal(rejected.status, 'invalid_permission_change');
  assert.equal(await fs.readFile(batchPermissionsFile, 'utf8'), beforeInvalid, 'a refused batch must not change any policy');
}
// A failed write leaves the previous policies in place.
failPermissionWrites = true;
await assert.rejects(batchStore.setActionPermission(groupBatch(EXTERNAL_WRITES, 'allowWhenUserInitiated')), { code: 'ENOSPC' });
failPermissionWrites = false;
assert.equal(await fs.readFile(batchPermissionsFile, 'utf8'), beforeInvalid, 'a failed write must leave the previous policies');
// Overlapping batches are serialized: both groups are saved.
const capture = ['capture_screens', 'capture_native_context', 'start_vision_session'];
const background = ['start_lifelog_session', 'append_lifelog_event', 'start_workflow_recording', 'record_workflow_step'];
const overlapping = await Promise.all([batchStore.setActionPermission(groupBatch(capture, 'disabled')), batchStore.setActionPermission(groupBatch(background, 'disabled'))]);
assert(overlapping.every(result => result.ok));
const savedAfterOverlap = JSON.parse(await fs.readFile(batchPermissionsFile, 'utf8'));
for (const action of [...capture, ...background, ...EXTERNAL_WRITES]) assert(savedAfterOverlap[action], `${action} must survive overlapping batches`);

const gmailReadyStore = createCompetitiveFeatureStore({
  ...storeOptions,
  autonomyDir: path.join(root, 'autonomy-gmail-ready'),
  getGmailStatus: async () => ({
    ready: true,
    configured: true,
    accounts: [{ connected: true }],
  }),
});
const gmailCheck = await gmailReadyStore.checkConnector({ connectorId: 'gmail' });
assert.equal(gmailCheck.ready, true);
assert.equal(gmailCheck.connector.setupState, 'ready');

const unreadableGmail = createCompetitiveFeatureStore({ ...storeOptions, getGmailStatus: async () => ({ ok: false, status: 'private-data-unreadable', message: 'Gmail private connection data could not be read.', ready: false, accounts: [] }) });
const unavailableGmailCheck = await unreadableGmail.checkConnector({ connectorId: 'gmail' });
assert.equal(unavailableGmailCheck.ready, false);
assert.equal(unavailableGmailCheck.connector.status, 'private-data-unreadable');
assert.equal(unavailableGmailCheck.connector.setupState, 'private-data-unreadable');
assert.match(unavailableGmailCheck.connector.setupHint, /could not be read/);

const policyDisabledGmail = createCompetitiveFeatureStore({ ...storeOptions, autonomyDir: path.join(root, 'disabled-gmail'), getGmailStatus: async () => ({ ok: false, status: 'status-unavailable', ready: false, accounts: [] }) });
for (const action of [...unavailableGmailCheck.connector.readActions, ...unavailableGmailCheck.connector.writeActions]) await policyDisabledGmail.setActionPermission({ action, policy: 'disabled' });
const disabledRow = (await policyDisabledGmail.checkConnector({ connectorId: 'gmail' })).connector;
assert.equal(disabledRow.status, 'disabled'); assert.equal(disabledRow.setupState, 'disabled');

const profiles = await store.capabilityProfileStatus();
assert.equal(profiles.ok, true);
assert(profiles.capabilities.some(capability => capability.id === 'live-voice'));
assert(profiles.profiles.some(profile => profile.id === 'core'));
const privacyProfile = profiles.profiles.find(profile => profile.id === 'privacy-first');
assert.equal(privacyProfile.status, 'ready');
assert.equal(privacyProfile.externalCapabilityCount, 0);
const creatorProfile = profiles.profiles.find(profile => profile.id === 'creator');
assert(creatorProfile.recommendedNextStep, 'Creator profile should include setup guidance');

const operatorGuide = await store.profileSetupGuide({ profileId: 'operator' });
assert.equal(operatorGuide.ok, true);
assert.equal(operatorGuide.profileId, 'operator');
assert(operatorGuide.setupSteps.length >= 1);
assert(operatorGuide.setupSteps.some(step => step.connectorId === 'gmail'));
const gmailSetupStep = operatorGuide.setupSteps.find(step => step.connectorId === 'gmail');
assert(gmailSetupStep, 'Operator setup guide should include Gmail setup');
assert(gmailSetupStep.localAction, 'Gmail setup should expose a local setup action');
assert.equal(gmailSetupStep.localAction.action, 'start_email_oauth');
const messagesSetupStep = operatorGuide.setupSteps.find(step => step.connectorId === 'mac-messages');
assert(messagesSetupStep, 'Operator setup guide should include Mac Messages setup');
assert.equal(messagesSetupStep.localAction.action, 'profile_setup_diagnostics');
const teamsSetupStep = operatorGuide.setupSteps.find(step => step.connectorId === 'microsoft-teams');
assert(teamsSetupStep, 'Operator setup guide should include Microsoft Teams setup');
assert.equal(teamsSetupStep.localAction.action, 'profile_setup_diagnostics');
assert(operatorGuide.riskSummary.runnableSetupItems >= 3);
assert(operatorGuide.nextStep, 'Operator setup guide should include a next step');

const nativeStatus = await store.nativeContextStatus();
assert.equal(nativeStatus.ok, true);
assert.equal(nativeStatus.nativeContext.quickPanelUrl, 'http://127.0.0.1:3001/');

const connectorCheck = await store.checkConnector({ connectorId: 'wave' });
assert.equal(connectorCheck.ok, true);
assert.equal(connectorCheck.connector.id, 'wave');
assert(Array.isArray(connectorCheck.checks));

const revokedConnector = await store.revokeConnector({ connectorId: 'openai', reason: 'smoke test revoke' });
assert.equal(revokedConnector.ok, true);
assert(revokedConnector.disabledActions.includes('openai_vision'));
const revokedRead = await store.beforeAction('openai_vision', {});
assert.equal(revokedRead.allowed, false);
assert.equal(revokedRead.status, 'action_disabled');
const restoredConnector = await store.restoreConnector({ connectorId: 'openai' });
assert.equal(restoredConnector.ok, true);
assert.equal((await store.beforeAction('openai_vision', {})).allowed, true);

assert.equal((await store.startWorkflowRecording({ name: 'Prep my day' })).ok, true);
const templateResult = await store.stopWorkflowRecording({ seedPrepDay: true, triggerPhrases: ['prep my day'] });
assert.equal(templateResult.ok, true);
const jobResult = await store.runWorkflowTemplateJob({ templateId: templateResult.template.id });
assert.equal(jobResult.ok, true);
assert.equal(jobResult.workflow, 'workflow_template');

const lifelog = await store.startLifelogSession({ title: 'Focus block', captureTypes: ['manual-notes'] });
await store.appendLifelogEvent({ sessionId: lifelog.lifelogSession.id, content: 'Decision: keep the assistant local-first.' });
const stopped = await store.stopLifelogSession({ sessionId: lifelog.lifelogSession.id });
assert.equal(stopped.ok, true);
assert.equal(await fs.stat(stopped.lifelogSession.artifactPath).then(() => true), true);
const exportedLifelog = await store.exportLifelogSession({ sessionId: stopped.lifelogSession.id });
assert.equal(exportedLifelog.ok, true);
assert.equal(await fs.stat(exportedLifelog.path).then(() => true), true);

const closure = await store.buildClosureQueue();
assert.equal(closure.ok, true);
assert(closure.closureItems.length >= 3);
const closureItemBySource = source => closure.closureItems.find(item => item.source === source);
const staged = await store.stageClosureAction({ id: closureItemBySource('memory').id });
assert.equal(staged.closureItem.status, 'staged');
// Without a way to run steps, Confirm must not mark a runnable step done.
const unrunnable = await store.confirmClosureAction({ id: closureItemBySource('reminder').id });
assert.equal(unrunnable.ok, false);
assert.equal(indexes.reminders[0].status, 'open');
// A review-only item has no step to run, so Confirm just records it.
const confirmed = await store.confirmClosureAction({ id: closureItemBySource('memory').id });
assert.equal(confirmed.closureItem.status, 'confirmed');
assert.equal(confirmed.closureItem.executedAt, '');
const rebuiltClosure = await store.buildClosureQueue();
assert.equal(rebuiltClosure.closureItems.find(item => item.id === closureItemBySource('memory').id)?.status, 'confirmed');
const dismissed = await store.dismissClosureItem({ id: closureItemBySource('todo').id });
assert.equal(dismissed.closureItem.status, 'dismissed');
const rebuiltAfterDismiss = await store.buildClosureQueue();
assert.equal(rebuiltAfterDismiss.closureItems.some(item => item.id === closureItemBySource('todo').id), false);
assert.equal((await store.confirmClosureAction({ id: closureItemBySource('todo').id })).ok, false, 'a dismissed item cannot be confirmed');

// Confirm carries out the proposed step: the reminder is completed, the
// meeting action item becomes a todo, and both leave the queue.
const ranClosureActions = [];
const runClosureAction = async (action, args) => {
  ranClosureActions.push({ action, args });
  if (action === 'complete_reminder') {
    const reminder = indexes.reminders.find(item => item.id === args.id);
    if (!reminder) return { ok: false, message: 'Reminder not found.' };
    reminder.status = 'complete';
    return { ok: true, message: `Completed reminder "${reminder.title}".` };
  }
  if (action === 'add_todo') {
    indexes.todos.push({ id: 'todo-from-meeting', title: args.title, source: args.source, status: 'open', createdAt: '2026-05-20T12:00:00.000Z' });
    return { ok: true, message: `Added todo "${args.title}".` };
  }
  if (action === 'complete_todo') {
    const todo = indexes.todos.find(item => item.id === args.id);
    if (!todo) return { ok: false, message: 'Todo not found.' };
    todo.status = 'complete';
    return { ok: true, message: `Completed todo "${todo.title}".` };
  }
  return { ok: false, message: 'unexpected action' };
};
const runningStore = createCompetitiveFeatureStore({ ...storeOptions, runClosureAction });
const runningQueue = await runningStore.buildClosureQueue();
const reminderItem = runningQueue.closureItems.find(item => item.source === 'reminder');
const meetingItem = runningQueue.closureItems.find(item => item.source === 'meeting');
const confirmedReminder = await runningStore.confirmClosureAction({ id: reminderItem.id, confirmed: true });
assert.equal(confirmedReminder.ok, true);
assert.equal(confirmedReminder.closureItem.status, 'confirmed');
assert.equal(confirmedReminder.closureItem.executedAction, 'complete_reminder');
assert(confirmedReminder.closureItem.executedAt);
assert.equal(indexes.reminders[0].status, 'complete', 'confirming a stale reminder must complete it');
assert.match(confirmedReminder.message, /Completed reminder/);
const confirmedMeeting = await runningStore.confirmClosureAction({ id: meetingItem.id, confirmed: true });
assert.equal(confirmedMeeting.ok, true);
assert(indexes.todos.some(todo => todo.title === 'Draft launch checklist' && todo.source === 'meeting:meeting-1'));
// Confirming again is a no-op and does not run the step twice.
const runsBefore = ranClosureActions.length;
assert.equal((await runningStore.confirmClosureAction({ id: reminderItem.id, confirmed: true })).alreadyConfirmed, true);
assert.equal(ranClosureActions.length, runsBefore);
const afterRun = await runningStore.buildClosureQueue();
assert.equal(afterRun.closureItems.some(item => item.id === reminderItem.id), false, 'a completed reminder leaves the queue');
assert.equal(afterRun.closureItems.some(item => item.id === meetingItem.id), false, 'a meeting action item that became a todo leaves the queue');
// A step that fails keeps the item open and says why.
indexes.todos.push({ id: 'todo-gone', title: 'Vanishing todo', status: 'open', createdAt: '2026-05-21T12:00:00.000Z' });
const vanishingQueue = await runningStore.buildClosureQueue();
const vanishingItem = vanishingQueue.closureItems.find(item => item.sourceId === 'todo-gone');
indexes.todos = indexes.todos.filter(todo => todo.id !== 'todo-gone');
const failedConfirm = await runningStore.confirmClosureAction({ id: vanishingItem.id, confirmed: true });
assert.equal(failedConfirm.ok, false);
assert.notEqual(failedConfirm.closureItem.status, 'confirmed');
assert.match(failedConfirm.closureItem.lastError, /Todo not found/);
// An item confirmed before Confirm ran its step can still run it.
indexes.todos.push({ id: 'todo-legacy', title: 'Legacy confirmed todo', status: 'open', createdAt: '2026-05-22T12:00:00.000Z' });
const legacyQueue = await runningStore.buildClosureQueue();
const legacyItem = legacyQueue.closureItems.find(item => item.sourceId === 'todo-legacy');
const closureQueueFile = path.join(autonomyDir, 'competitive-expansion', 'closure-queue.json');
const storedQueue = JSON.parse(await fs.readFile(closureQueueFile, 'utf8'));
storedQueue.find(item => item.id === legacyItem.id).status = 'confirmed';
await fs.writeFile(closureQueueFile, JSON.stringify(storedQueue));
const legacyConfirm = await runningStore.confirmClosureAction({ id: legacyItem.id, confirmed: true });
assert.equal(legacyConfirm.ok, true);
assert.equal(legacyConfirm.alreadyConfirmed, undefined);
assert.equal(indexes.todos.find(todo => todo.id === 'todo-legacy').status, 'complete');

const listed = await store.listMemoryRecords({ kind: 'memories' });
assert.equal(listed.records.length, 1);
assert.equal(listed.records[0].provenance.mirroredToOB1, false);
const updated = await store.updateMemoryRecord({ id: 'mem-1', title: 'Updated buyer preference', importance: 8 });
assert.equal(updated.ok, true);
assert.equal(indexes.memories[0].title, 'Updated buyer preference');
const archived = await store.archiveMemoryRecord({ id: 'mem-1' });
assert.equal(archived.ok, true);
assert(indexes.memories[0].archivedAt);

await store.recordAuditEvent({
  action: 'delete_memory_record',
  args: { id: 'mem-1' },
  result: { ok: true, message: 'Deleted memory.' },
});
const audit = await store.listAuditEvents();
assert.equal(audit.auditEvents.length, 1);
assert.equal(audit.auditEvents[0].action, 'delete_memory_record');

// Each tool step a helper runs by itself must reach the audit log.
assert.notEqual(classifyActionRisk('helper_tool_step'), 'low', 'low-risk actions are not recorded');
const helperStep = await store.recordAuditEvent({ action: 'helper_tool_step', args: { helper: 'agent-1', toolId: 'github/search_issues', arguments: '{"q":"login"}' }, result: { ok: true, message: '' }, origin: 'helper-agent' });
assert.notEqual(helperStep.skipped, true, 'helper steps are recorded');
const afterHelper = await store.listAuditEvents();
assert.equal(afterHelper.auditEvents[0].action, 'helper_tool_step');
assert.equal(afterHelper.auditEvents[0].origin, 'helper-agent');

const trust = await store.trustCenterStatus();
assert.equal(trust.ok, true);
assert(Array.isArray(trust.commercialReadiness.localFirst));
assert(Array.isArray(trust.manualValidation.security));

const deletedLifelog = await store.deleteLifelogSession({ sessionId: stopped.lifelogSession.id });
assert.equal(deletedLifelog.ok, true);

// Permission changes and turning the kill switch off are the user's decisions:
// the voice model's computerAction tool must not offer them.
const jarvisSource = await fs.readFile(new URL('../services/jarvisService.ts', import.meta.url), 'utf8');
const computerActionTool = jarvisSource.slice(jarvisSource.indexOf('const computerActionTool'), jarvisSource.indexOf('\n};', jarvisSource.indexOf('const computerActionTool')));
const offeredActions = computerActionTool.match(/description: 'One of: (.*?)\. Use start_email_oauth/s)[1].split(',').map(action => action.trim());
assert(offeredActions.includes('set_kill_switch'), 'Jasper can still turn the kill switch on');
for (const action of ['set_action_permission', 'restore_connector']) assert(!offeredActions.includes(action), `${action} must not be offered to the model`);
assert(!/\n      policy: \{/.test(computerActionTool), 'the tool must not take a permission policy');
const enabledDescription = computerActionTool.match(/\n      enabled: \{[\s\S]*?description: '([^']*)'/)[1];
assert.doesNotMatch(enabledDescription, /false turns it off/, 'the tool must not offer turning the kill switch off');
assert.match(enabledDescription, /only the user/i);

console.log('Competitive expansion smoke checks passed.');
