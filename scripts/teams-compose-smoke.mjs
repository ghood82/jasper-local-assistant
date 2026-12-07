import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { escapeAppleScriptString, escapeAppleScriptIdentifier } from '../server/appleScriptStrings.mjs';
import { execFileSync } from 'node:child_process';
import { createCompetitiveFeatureStore } from '../server/competitiveExpansion.mjs';
import { classifyActionRisk } from '../server/security/actionSecurity.mjs';

const read = file => fs.readFileSync(path.resolve(file), 'utf8');

const localAgentSource = read('server/localAgent.mjs');
const jarvisServiceSource = read('services/jarvisService.ts');
const constantsSource = read('constants.ts');
const computerAgentSource = read('utils/computerAgent.ts');

// Exercise the production escaping helper without opening or messaging any app.
const multiline = 'First "quoted" line\\path\r\nSecond line\rThird line';
const escaped = escapeAppleScriptString(multiline);
assert(!/[\r\n]/.test(escaped), 'AppleScript string expression must escape line breaks');
assert.throws(() => escapeAppleScriptIdentifier('recipient\nother'), /single line/);
assert.throws(() => escapeAppleScriptIdentifier('recipient\rother'), /single line/);
assert.equal(escapeAppleScriptIdentifier('recipient "quoted"'), escapeAppleScriptString('recipient "quoted"'));
if (process.platform === 'darwin') {
  const result = execFileSync('osascript', ['-e', `return "${escaped}"`], { encoding: 'utf8' });
  assert.equal(result.trimEnd().replace(/\r/g, '\n'), multiline.replace(/\r\n?/g, '\n'));
}

for (const action of ['teams_status', 'teams_stage_reply', 'teams_send_staged_reply']) {
  assert(localAgentSource.includes(`action: '${action}'`), `${action} must be listed in local-agent capabilities.`);
  assert(localAgentSource.includes(`case '${action}':`), `${action} must be routed in handleAction.`);
  assert(jarvisServiceSource.includes(action), `${action} must be advertised to Jasper voice tools.`);
  assert(constantsSource.includes(action), `${action} must be included in Jasper system routing instructions.`);
}

for (const action of ['restart_local_agent']) {
  assert(localAgentSource.includes(`action: '${action}'`), `${action} must be listed in local-agent capabilities.`);
  assert(localAgentSource.includes(`case '${action}':`), `${action} must be routed in handleAction.`);
  assert(jarvisServiceSource.includes(action), `${action} must be advertised to Jasper voice tools.`);
  assert(constantsSource.includes(action), `${action} must be included in Jasper system routing instructions.`);
  assert(computerAgentSource.includes(action), `${action} must be summarized by the computer-agent client.`);
}

assert(localAgentSource.includes('pendingTeamsReply'), 'Teams sends must require a pending staged reply.');
assert(localAgentSource.includes('teamsTargetVerification'), 'Teams actions must report target-verification status.');
assert(computerAgentSource.includes("action === 'teams_stage_reply'"), 'Computer-agent summaries must describe Teams staged replies.');
assert.equal(classifyActionRisk('teams_send_staged_reply'), 'high');
assert.equal(classifyActionRisk('teams_stage_reply'), 'medium');
assert.equal(classifyActionRisk('restart_local_agent'), 'medium');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-teams-compose-'));
const store = createCompetitiveFeatureStore({
  projectRoot: root,
  storageRoot: path.join(root, 'vault'),
  indexDir: path.join(root, 'vault', '.jasper'),
  autonomyDir: path.join(root, 'autonomy'),
  localAgentBaseUrl: 'http://127.0.0.1:8787',
  env: {},
  createId: prefix => `${prefix}-smoke`,
  slugify: value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
  atomicWriteFile: async (filePath, contents) => {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    await fs.promises.writeFile(filePath, contents);
  },
  readIndex: async () => [],
  writeIndex: async () => {},
  appendMemoryLog: async () => {},
  refreshMemoryWikiIndex: async () => {},
  notificationCenter: { queueNotification: async payload => ({ ok: true, notification: payload }) },
  classifyActionRisk,
  getSecurityStatus: () => ({ killSwitch: false, score: 100 }),
  getOrchestrationStatus: async () => ({ adapters: {} }),
  getWaveAdapterStatus: () => ({ ready: false }),
  getWaveApiStatus: () => ({ ready: false }),
  getOB1AdapterStatus: () => ({ ready: false }),
});

const connectors = await store.listConnectors();
const teamsConnector = connectors.connectors.find(connector => connector.id === 'microsoft-teams');
assert(teamsConnector, 'Microsoft Teams connector must be listed.');
assert(teamsConnector.readActions.includes('teams_stage_reply'), 'Teams staging must be visible as connector capability.');
assert(teamsConnector.writeActions.includes('teams_send_staged_reply'), 'Teams sending must be a write action.');
assert.equal(teamsConnector.actionPolicies.teams_send_staged_reply, 'askEveryTime');

const localComputerConnector = connectors.connectors.find(connector => connector.id === 'local-computer');
assert(localComputerConnector, 'Local Computer connector must be listed.');
assert(localComputerConnector.writeActions.includes('restart_local_agent'), 'Local-agent restart must be visible as a governed local-computer action.');
assert.equal(localComputerConnector.actionPolicies.restart_local_agent, 'askEveryTime');
for (const action of ['open_app', 'open_url']) {
  assert(localComputerConnector.writeActions.includes(action), `${action} stays a governed local-computer action.`);
  assert.equal(localComputerConnector.actionPolicies[action], 'allowWhenUserInitiated', `${action} runs without asking by default.`);
  assert.equal((await store.beforeAction(action, {})).allowed, true, `${action} needs no spoken yes by default.`);
}
assert.equal(localComputerConnector.actionPolicies.run_shortcut, 'askEveryTime', 'Shortcuts still ask first.');

const sendWithoutConfirmation = await store.beforeAction('teams_send_staged_reply', {});
assert.equal(sendWithoutConfirmation.allowed, false);
assert.equal(sendWithoutConfirmation.status, 'confirmation_required');
assert.equal((await store.beforeAction('teams_send_staged_reply', { confirmed: true })).allowed, true);
assert.equal((await store.beforeAction('teams_stage_reply', {})).allowed, true);
const restartWithoutConfirmation = await store.beforeAction('restart_local_agent', {});
assert.equal(restartWithoutConfirmation.allowed, false);
assert.equal(restartWithoutConfirmation.status, 'confirmation_required');
assert.equal((await store.beforeAction('restart_local_agent', { confirmed: true })).allowed, true);
assert(computerAgentSource.includes('DEFAULT_LOCAL_AGENT_TIMEOUT_MS = 20000'), 'Browser local-agent timeout should be long enough for macOS app automation.');
assert(computerAgentSource.includes('teams_stage_reply: 25000'), 'Teams staging should have a Teams-specific timeout.');
assert(computerAgentSource.includes('waitForLocalAgentHealth'), 'Browser client should probe health before saying the local agent is down.');
assert(computerAgentSource.includes('localAgentReachable'), 'Browser client should distinguish unreachable from slow-but-running agents.');

// On a Mac, the Setup Gaps labels follow live checks instead of fixed text.
{
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  try {
    const statusFor = async (messages, teams, waveConnection) => {
      const macRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-setup-gaps-'));
      const macStore = createCompetitiveFeatureStore({
        projectRoot: macRoot, storageRoot: path.join(macRoot, 'vault'), indexDir: path.join(macRoot, 'vault', '.jasper'),
        autonomyDir: path.join(macRoot, 'autonomy'), localAgentBaseUrl: 'http://127.0.0.1:8787', env: {},
        createId: prefix => `${prefix}-smoke`, slugify: value => String(value || ''),
        atomicWriteFile: async (filePath, contents) => {
          await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
          await fs.promises.writeFile(filePath, contents);
        },
        readIndex: async () => [], writeIndex: async () => {}, appendMemoryLog: async () => {}, refreshMemoryWikiIndex: async () => {},
        notificationCenter: { queueNotification: async payload => ({ ok: true, notification: payload }) },
        classifyActionRisk, getSecurityStatus: () => ({ killSwitch: false, score: 100 }), getOrchestrationStatus: async () => ({ adapters: {} }),
        getWaveAdapterStatus: () => ({ ready: false }), getWaveApiStatus: () => ({ ready: false }), getOB1AdapterStatus: () => ({ ready: false }),
        ...(messages === undefined ? {} : { getMessagesAccess: async () => messages }),
        ...(teams === undefined ? {} : { getTeamsAccess: async () => teams }),
        ...(waveConnection === undefined ? {} : { getWaveConnection: async () => waveConnection }),
      });
      const rows = (await macStore.listConnectors()).connectors;
      fs.rmSync(macRoot, { recursive: true, force: true });
      return {
        messages: rows.find(row => row.id === 'mac-messages'),
        teams: rows.find(row => row.id === 'microsoft-teams'),
        wave: rows.find(row => row.id === 'wave'),
      };
    };
    const granted = await statusFor({ readable: true }, { accessibility: true });
    assert.equal(granted.messages.setupState, 'ready', 'Messages is ready once Jasper can read it');
    assert.equal(granted.teams.setupState, 'ready', 'Teams is ready once Accessibility is on');
    const notYet = await statusFor({ readable: false }, { accessibility: false });
    assert.equal(notYet.messages.setupState, 'needs-user-permission');
    assert.equal(notYet.teams.setupState, 'needs-user-permission');
    assert.match(notYet.teams.setupHint, /Alerts for new Teams activity already work/);
    const unknown = await statusFor(undefined, undefined);
    assert.equal(unknown.messages.setupState, 'needs-user-permission', 'without a live check, nothing is claimed ready');
    assert.equal(unknown.wave.setupState, 'needs-configuration');
    const viaConnection = await statusFor(undefined, undefined, { ready: true, name: 'Wave' });
    assert.equal(viaConnection.wave.setupState, 'ready', 'a working Wave connection in Settings counts');
    assert.match(viaConnection.wave.setupHint, /Connected through your "Wave" connection/);
    assert.equal((await statusFor(undefined, undefined, { ready: false })).wave.setupState, 'needs-configuration');
  } finally {
    Object.defineProperty(process, 'platform', realPlatform);
  }
}

console.log('Teams compose smoke checks passed.');
