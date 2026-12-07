import assert from 'node:assert/strict';
import { resolveUiShellVersion, sectionForDashboardView, SECTION_ROUTES } from '../components/experience/presenceModel.ts';

assert.equal(resolveUiShellVersion({ search: '?ui=presence', stored: 'classic', runtimeDefault: 'classic' }), 'presence');
assert.equal(resolveUiShellVersion({ search: '?ui=bad', stored: 'presence', runtimeDefault: 'classic' }), 'presence');
assert.equal(resolveUiShellVersion({ stored: 'bad', runtimeDefault: 'presence' }), 'presence');
assert.equal(resolveUiShellVersion({ stored: 'bad', runtimeDefault: 'bad' }), 'classic');

const expected = {
  overview: 'today', calendar: 'today', tasks: 'work', inbox: 'work', recorder: 'work', calls: 'work', activity: 'work',
  memory: 'memory', search: 'memory', display: 'memory', vision: 'memory', agents: 'automations', expansion: 'automations',
  tools: 'automations', connectors: 'automations', voice: 'settings', brain: 'settings', runtime: 'settings', trust: 'settings',
  costs: 'settings', advanced: 'settings', settings: 'settings',
};
for (const [view, section] of Object.entries(expected)) assert.equal(sectionForDashboardView(view), section, view);
assert.deepEqual([...new Set(Object.values(SECTION_ROUTES).flat())].sort(), Object.keys(expected).sort());
console.log('Presence shell contract checks passed.');
