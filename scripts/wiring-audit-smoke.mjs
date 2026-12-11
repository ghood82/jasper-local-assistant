// Checks that Jasper's pieces are wired together: every local-agent action
// the UI or voice tools call exists in the agent's dispatcher, every voice
// tool has a handler, every command-bar destination is a real dashboard view,
// and every file path mentioned in the docs exists.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const walk = (dir) => readdirSync(path.join(root, dir)).flatMap((name) => {
  const rel = path.join(dir, name);
  return statSync(path.join(root, rel)).isDirectory() ? walk(rel) : [rel];
});

// 1. Agent dispatcher actions.
const agent = read('server/localAgent.mjs');
const dispatch = agent.slice(agent.indexOf('async function dispatchAction'));
const agentActions = new Set([...dispatch.matchAll(/^\s+case '([a-z0-9_]+)'/gm)].map((m) => m[1]));
assert(agentActions.size > 150, 'dispatcher should expose the full action set');

// 2. Every executeLocalAgentAction('x') in the browser code targets a real action.
const uiFiles = ['App.tsx', ...['components', 'hooks', 'utils', 'services'].flatMap(walk)].filter((f) => /\.(tsx?|js)$/.test(f));
const missing = [];
for (const file of uiFiles) {
  for (const m of read(file).matchAll(/executeLocalAgentAction\(\s*'([a-z0-9_]+)'/g)) {
    if (!agentActions.has(m[1])) missing.push(`${file}: ${m[1]}`);
  }
}
assert.deepEqual(missing, [], `UI calls actions the local agent does not handle:\n${missing.join('\n')}`);

// 3. Every action the voice model is told about in computerAction exists.
const jarvis = read('services/jarvisService.ts');
const listed = jarvis.match(/description: 'One of: (.*?)\. Use start_email_oauth/s);
assert(listed, 'computerAction action list not found');
const toolActions = listed[1].split(',').map((a) => a.trim());
const unknownToolActions = toolActions.filter((a) => !agentActions.has(a));
assert.deepEqual(unknownToolActions, [], `computerAction lists unknown actions: ${unknownToolActions.join(', ')}`);

// 4. Every ToolName is declared for the voice models and handled in App.tsx.
const types = read('types.ts');
const enumBody = types.slice(types.indexOf('export enum ToolName'), types.indexOf('}', types.indexOf('export enum ToolName')));
const toolNames = [...enumBody.matchAll(/^\s+([A-Z_]+) = '/gm)].map((m) => m[1]);
const app = read('App.tsx');
for (const name of toolNames) {
  assert(jarvis.includes(`name: ToolName.${name}`), `ToolName.${name} has no function declaration`);
  assert(app.includes(`case ToolName.${name}`) || app.includes(`name === ToolName.${name}`), `ToolName.${name} is not handled in App.tsx`);
}

// 5. New actions are registered with security caps and the capability list.
const security = read('server/security/actionSecurity.mjs');
for (const action of ['mac_control', 'save_model_routes', 'test_model_route', 'ai_complete', 'list_files', 'read_file', 'write_file']) {
  assert(security.includes(`  ${action}: { limit:`), `${action} needs a rate cap`);
  assert(agent.includes(`action: '${action}'`), `${action} should be listed in list_capabilities`);
}

// 6. Command-bar destinations are real dashboard views, and anchors exist.
const commandBar = read('components/experience/CommandBar.tsx');
const destinations = [...commandBar.slice(commandBar.indexOf('const DESTINATIONS'), commandBar.indexOf('const STARTERS')).matchAll(/id: '([a-z#-]+)'/g)].map((m) => m[1]);
const routing = read('utils/dashboardRouting.ts');
const labels = routing.slice(routing.indexOf('DASHBOARD_VIEW_LABELS'), routing.indexOf('};'));
const panels = read('components/AiModelsPanel.tsx') + read('components/MacControlPanel.tsx') + read('components/ConnectorsPanel.tsx') + read('components/HabitCoachPanel.tsx') + read('components/MacAccessPanel.tsx');
// Overlay destinations open a full-screen screen instead of a dashboard view;
// App.tsx must handle each one before the view check.
const overlays = { 'work-brain': "destination === 'work-brain'" };
for (const destination of destinations) {
  const [view, anchor] = destination.split('#');
  if (overlays[view]) { assert(app.includes(overlays[view]), `command bar overlay "${view}" is not handled in App.tsx`); continue; }
  assert(new RegExp(`^\\s+${view}: '`, 'm').test(labels), `command bar destination "${view}" is not a dashboard view`);
  if (anchor) assert(panels.includes(`id="${anchor}"`), `command bar anchor "#${anchor}" has no element`);
}

// 7. Connections list covers the new providers and Mac Control, without
// making mac_control "ask every time" by listing it as a write action.
const expansion = read('server/competitiveExpansion.mjs');
for (const id of ['anthropic', 'openrouter', 'groq', 'local-models', 'mac-control']) {
  assert(expansion.includes(`id: '${id}',`), `connector ${id} is missing`);
}
assert(!/writeActions: \[[^\]]*'mac_control'/.test(expansion), 'mac_control must not be a connector write action (it would require confirmation for every command)');

// 8. File paths named in the docs exist.
for (const doc of ['docs/CODEBASE_MAP.md', 'README.md']) {
  for (const m of read(doc).matchAll(/`((?:server|components|utils|services|scripts|docs|desktop|hooks)\/[A-Za-z0-9_./-]+\.(?:mjs|cjs|tsx?|md|css))`/g)) {
    assert(existsSync(path.join(root, m[1])), `${doc} mentions missing file ${m[1]}`);
  }
}

console.log(`Wiring audit passed: ${agentActions.size} agent actions, ${toolActions.length} voice actions, ${toolNames.length} voice tools, ${destinations.length} command-bar destinations.`);
