import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const shellSource = await fs.readFile(path.join(projectRoot, 'components', 'JasperDashboardShell.tsx'), 'utf8');
const controlCenterSource = await fs.readFile(path.join(projectRoot, 'components', 'CapabilityControlCenter.tsx'), 'utf8');
const providerSetupSource = await fs.readFile(path.join(projectRoot, 'components', 'AiProviderSetupPanel.tsx'), 'utf8');
const routingSource = await fs.readFile(path.join(projectRoot, 'utils', 'dashboardRouting.ts'), 'utf8');
const localAgentSource = await fs.readFile(path.join(projectRoot, 'server', 'localAgent.mjs'), 'utf8');

for (const label of ['Talk', 'Brain', 'Tools', 'Runtime', 'Search', 'Memory', 'Vision', 'Connections', 'Trust', 'Costs', 'Advanced']) {
  assert(
    shellSource.includes(`label: '${label}'`) || shellSource.includes(`${label}:`) || controlCenterSource.includes(`title: '${label}'`),
    `Left menu or control center should include simple capability label: ${label}`,
  );
}

for (const expected of ['Llama with Ollama', 'LM Studio', 'Local endpoint', 'OpenAI-compatible endpoints']) {
  assert.match(controlCenterSource, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), `Control center should mention ${expected}.`);
}

assert.match(providerSetupSource, /Custom local endpoint/i, 'Model Access should include the custom local endpoint preset.');

assert.match(controlCenterSource, /Ask first/i, 'Fallback default should be ask-first.');
assert.match(controlCenterSource, /Use fallback automatically/i, 'Fallback configuration should allow automatic fallback.');
assert.match(controlCenterSource, /Never switch automatically/i, 'Fallback configuration should allow no automatic fallback.');
assert.match(controlCenterSource, /Token And Cost Calculator/i, 'Cost page should expose the token calculator.');
assert.match(controlCenterSource, /daily/i, 'Cost calculator should include daily view.');
assert.match(controlCenterSource, /weekly/i, 'Cost calculator should include weekly view.');
assert.match(controlCenterSource, /monthly/i, 'Cost calculator should include monthly view.');
assert.match(routingSource, /ollama\|llama\|lm studio\|local model/i, 'Dashboard routing should recognize local LLM terms.');
assert.match(localAgentSource, /function applyProviderSettingEnvValue/i, 'Local agent should centralize saved provider setting env updates.');
assert.doesNotMatch(localAgentSource, /openAI\.baseUrl && !process\.env\.OPENAI_BASE_URL/i, 'Saved OpenAI-compatible base URLs should update the active runtime route.');

// "Choose a service" tiles must drive Jasper's real settings, not just save a pick.
const {
  CAPABILITY_TILE_BINDINGS,
  PREFERENCE_ONLY_NOTE,
  activeTileFromControls,
  resolveTileControl,
  tileNote,
} = await import('../utils/capabilityTileBindings.js');
const {
  TOOL_SCOPE_PRESETS,
  activeToolScope,
  planToolScope,
  readPermissionSnapshot,
} = await import('../utils/toolScope.ts');
const appSource = await fs.readFile(path.join(projectRoot, 'App.tsx'), 'utf8');
const optionIdsFor = capability => {
  const block = controlCenterSource.split(new RegExp(`\\n  ${capability}: \\{`))[1]?.split('\n  },\n')[0] || '';
  return [...block.matchAll(/\{ id: '([^']+)', label:/g)].map(match => match[1]);
};
for (const [capability, bindings] of Object.entries(CAPABILITY_TILE_BINDINGS)) {
  const optionIds = optionIdsFor(capability);
  for (const [optionId, binding] of Object.entries(bindings)) {
    assert(optionIds.includes(optionId), `${capability} binding ${optionId} should match a tile in the control center`);
    for (const controlId of binding.controlIds) {
      const real = binding.lane === 'toolScope'
        ? Object.hasOwn(TOOL_SCOPE_PRESETS, controlId)
        : appSource.includes(`id: '${controlId}'`);
      assert(real, `${capability}/${optionId} should point at a real ${binding.lane} control (${controlId})`);
    }
  }
}
const clicks = [];
const makeControls = (ids, activeId) => ids.map(id => ({ id, active: id === activeId, onClick: () => { clicks.push(id); } }));
const lanes = {
  provider: makeControls(['openai-realtime', 'openai-realtime-elevenlabs', 'gemini-live', 'gemini-live-31', 'gemini-live-35-elevenlabs'], 'gemini-live'),
  aiRuntime: makeControls(['openai', 'google'], 'openai'),
  terminal: makeControls(['always_ask', 'read_only_auto', 'project_safe_auto'], 'read_only_auto'),
  toolScope: makeControls(['local-plus-connectors', 'local-only-tools', 'connectors-only'], 'local-only-tools'),
};
assert.equal(activeTileFromControls('voice', optionIdsFor('voice'), lanes), 'google-live', 'Talk tiles should show the live voice provider');
assert.equal(activeTileFromControls('brain', optionIdsFor('brain'), lanes), 'openai', 'Brain tiles should show the live AI runtime');
assert.equal(activeTileFromControls('trust', optionIdsFor('trust'), lanes), 'read-only-auto', 'Trust tiles should show the live approval mode');
assert.equal(activeTileFromControls('tools', optionIdsFor('tools'), lanes), 'local-only-tools', 'Tools tiles should show the live Mac Control and External Writes state');
assert.equal(activeTileFromControls('memory', optionIdsFor('memory'), lanes), '', 'Unbound capabilities have no live tile');
await resolveTileControl('brain', 'gemini', lanes).onClick();
await resolveTileControl('trust', 'project-safe-auto', lanes).onClick();
await resolveTileControl('voice', 'openai-elevenlabs', lanes).onClick();
assert.deepEqual(clicks, ['google', 'project_safe_auto', 'openai-realtime-elevenlabs'], 'Picking a bound tile should switch the real setting');
assert.equal(resolveTileControl('voice', 'local-stt-tts', lanes), null);
assert.equal(tileNote('voice', 'local-stt-tts', lanes), PREFERENCE_ONLY_NOTE, 'Preference-only tiles should say so');
assert.match(tileNote('brain', 'ollama-llama', lanes), /Model Access/, 'Local model tiles should point to Model Access');
// Connections aren't either/or: every tile says where to set that service up.
for (const optionId of optionIdsFor('connectors')) {
  const note = tileNote('connectors', optionId, lanes);
  assert(note && note !== PREFERENCE_ONLY_NOTE, `Connections tile ${optionId} should say where to set it up`);
}
assert.notEqual(tileNote('tools', 'code-agents', lanes), PREFERENCE_ONLY_NOTE, 'The Code agents tile should say how to use code agents');
assert.match(tileNote('tools', 'local-only-tools', { ...lanes, toolScope: [] }), /Admin Controls/, 'Unreadable permissions should point to Admin Controls');
assert.equal(tileNote('tools', 'connectors-only', lanes), '', 'Bound Tools tiles need no note');

// Tools presets sit on top of the real Mac Control and External Writes permissions.
{
  const groups = [
    { id: 'mac-control', label: 'Mac Control', actions: ['mac_control'], defaultPolicies: { mac_control: 'allowWhenUserInitiated' } },
    { id: 'external-writes', label: 'External Writes', actions: ['send_message', 'wave_api_create_folder'], defaultPolicies: { send_message: 'askEveryTime', wave_api_create_folder: 'askEveryTime' } },
  ];
  const lookup = saved => action => saved[action];
  assert.equal(activeToolScope(groups, lookup({})), 'local-plus-connectors', 'Defaults are Local + connectors');
  assert.equal(activeToolScope(groups, lookup({ send_message: 'disabled', wave_api_create_folder: 'disabled' })), 'local-only-tools');
  assert.equal(activeToolScope(groups, lookup({ send_message: 'disabled' })), 'local-plus-connectors', 'A partly-on group still counts as on');
  assert.equal(activeToolScope(groups, lookup({ mac_control: 'disabled' })), 'connectors-only');
  assert.equal(activeToolScope(groups, lookup({ mac_control: 'disabled', send_message: 'disabled', wave_api_create_folder: 'disabled' })), '', 'Both off matches no tile');

  const offPlan = planToolScope('local-only-tools', groups, lookup({}));
  assert.deepEqual(offPlan.turnsOff, ['external-writes']);
  assert.deepEqual(offPlan.changes, [{ action: 'send_message', policy: 'disabled' }, { action: 'wave_api_create_folder', policy: 'disabled' }]);
  const onPlan = planToolScope('local-plus-connectors', groups, lookup({ send_message: 'disabled', wave_api_create_folder: 'disabled' }));
  assert.deepEqual(onPlan.turnsOn, ['external-writes']);
  assert.deepEqual(onPlan.changes.map(change => change.policy), ['askEveryTime', 'askEveryTime'], 'Turning a group on restores its secure defaults');
  const keepPlan = planToolScope('local-plus-connectors', groups, lookup({ mac_control: 'askEveryTime' }));
  assert.deepEqual(keepPlan.changes, [], 'A group that is already on keeps its finer choices');

  assert.equal(readPermissionSnapshot({ policies: null }).unknown, true, 'Unreadable permissions are unknown');
  assert.equal(readPermissionSnapshot({ policies: {}, unreadableFiles: ['permissions.json'] }).unknown, true);
  const snapshot = readPermissionSnapshot({ policies: { mac_control: { policy: 'disabled' } }, connectors: [{ actionPolicies: { send_message: 'askEveryTime' } }] });
  assert.equal(snapshot.unknown, false);
  assert.equal(snapshot.policyFor('mac_control'), 'disabled', 'Saved policies win');
  assert.equal(snapshot.policyFor('send_message'), 'askEveryTime', 'Connector policies fill gaps');
}
assert.equal(tileNote('brain', 'openai', lanes), '', 'Bound tiles need no note');
assert.match(controlCenterSource, /resolveTileControl\(activeCapability, optionId, lanes\)/, 'Tile clicks should run the bound control');
assert.match(controlCenterSource, /activeTileFromControls\(activeCapability/, 'Tiles should read the live setting');

console.log('Capability control center smoke checks passed.');
