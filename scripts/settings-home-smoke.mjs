import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  NAV_GROUPS,
  SETTINGS_ANCHOR_SECTIONS,
  SETTINGS_SECTIONS,
  findSearchableView,
  isSettingsView,
} from '../components/dashboardNavigation.ts';
import { dashboardViewFromUserText } from '../utils/dashboardRouting.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = file => fs.readFile(path.join(root, file), 'utf8');

// 1. The sidebar keeps only daily things plus one Settings link: 9 links.
const sidebar = NAV_GROUPS.flatMap(group => group.items.map(item => item.label));
assert.deepEqual(sidebar, ['Home', 'Calendar', 'Tasks', 'Inbox', 'Screen', 'Meetings', 'Calls', 'Settings', 'Activity']);

// 2. Every page that left the sidebar is a Settings section, once.
const sectionIds = SETTINGS_SECTIONS.map(section => section.id);
const movedPages = ['voice', 'brain', 'tools', 'runtime', 'search', 'memory', 'vision', 'connectors', 'trust', 'costs', 'advanced'];
assert.deepEqual([...sectionIds].sort(), [...movedPages].sort(), 'Settings sections should cover every page that left the sidebar');
assert.equal(new Set(sectionIds).size, sectionIds.length, 'No Settings section should appear twice');
for (const id of [...movedPages, 'settings']) assert(isSettingsView(id), `${id} should open inside Settings`);
for (const id of ['overview', 'calendar', 'tasks', 'inbox', 'display', 'recorder', 'calls', 'activity']) assert(!isSettingsView(id), `${id} should stay outside Settings`);

// 3. The search bar finds Settings and its sections instead of sending them to the AI.
const searchCases = [
  ['settings', 'settings'],
  ['Settings', 'settings'],
  ['preferences', 'settings'],
  ['voice settings', 'voice'],
  ['api key', 'brain'],
  ['ai models', 'brain'],
  ['plugins', 'connectors'],
  ['mac control', 'tools'],
  ['privacy', 'trust'],
  ['memory', 'memory'],
  ['kill switch', 'trust'],
  ['costs', 'costs'],
  ['health', 'runtime'],
  ['advanced', 'advanced'],
  // Daily pages keep winning their own words.
  ['mail', 'inbox'],
  ['calendar', 'calendar'],
  ['screen', 'display'],
];
for (const [query, expected] of searchCases) {
  assert.equal(findSearchableView(query)?.id, expected, `search "${query}"`);
}
assert.equal(findSearchableView('   '), null);

// 4. Old "settings#panel" links land in the section that holds that panel, and
// each named panel is actually rendered in that section.
assert.equal(SETTINGS_ANCHOR_SECTIONS['ai-models'], 'brain');
assert.equal(SETTINGS_ANCHOR_SECTIONS['mac-control'], 'tools');
assert.equal(SETTINGS_ANCHOR_SECTIONS.connectors, 'connectors');
const shell = await read('components/JasperDashboardShell.tsx');
assert.match(shell, /section === 'brain'[\s\S]*?aiModelsPanel/, 'AI Models should render under AI & keys');
assert.match(shell, /section === 'connectors'\) return renderCapabilityPage\('connectors', \{ leadPanel: connectorsPanel \}\)/, 'Connectors & plugins should render under Connections');
assert.match(shell, /section === 'tools'\) return renderCapabilityPage\('tools', \{ leadPanel: macControlPanel \}\)/, 'Mac Control should render under Mac control');
assert.match(shell, /section === 'advanced'\) return renderCapabilityPage\('advanced', \{ hideSharedPanels: true \}\)/, 'Advanced should not repeat Model Access or Admin Controls');
const app = await read('App.tsx');
assert.match(app, /SETTINGS_ANCHOR_SECTIONS\[anchor\]/, 'Command bar should map old settings anchors to sections');

// 5. Saying "open settings" opens the Settings home.
assert.equal(dashboardViewFromUserText('open settings'), 'settings');

console.log(`Settings home smoke passed: ${sidebar.length} sidebar links, ${sectionIds.length} Settings sections, ${searchCases.length} search cases.`);
