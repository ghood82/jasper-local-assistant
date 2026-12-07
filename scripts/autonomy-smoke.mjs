import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  isAllowedAutonomyCommand,
  isProtectedProjectPath,
  isSafeProjectPath,
  sanitizeDashboardSection,
  validateDashboardSectionsPayload,
} from '../server/autonomyCore.mjs';

const projectRoot = process.cwd();

const section = sanitizeDashboardSection({
  title: 'System Health',
  placement: 'center',
  widgetType: 'metrics',
  dataSource: 'system',
  options: { summary: 'Local status', items: ['Build gate', 'Rollback'], tone: 'emerald' },
});

assert.equal(section.id, 'system-health');
assert.equal(section.placement, 'center');
assert.equal(section.widgetType, 'metrics');
assert.equal(section.dataSource, 'system');
assert.deepEqual(section.options.items, ['Build gate', 'Rollback']);

const dashboardPath = path.join(projectRoot, 'public', 'dashboard-sections.json');
const rawDashboard = JSON.parse(await fs.readFile(dashboardPath, 'utf8'));
const validated = validateDashboardSectionsPayload(rawDashboard);
assert.ok(validated.sections.length >= 1);

assert.equal(isSafeProjectPath(projectRoot, path.join(projectRoot, 'App.tsx')), true);
assert.equal(isSafeProjectPath(projectRoot, path.join(projectRoot, '..', 'outside.ts')), false);
assert.equal(isProtectedProjectPath('App.tsx'), false);
assert.equal(isProtectedProjectPath('.env.local'), true);
assert.equal(isProtectedProjectPath('node_modules/react/index.js'), true);
assert.equal(isProtectedProjectPath('dist/assets/index.js'), true);

assert.equal(isAllowedAutonomyCommand('npm', ['run', 'build']), true);
assert.equal(isAllowedAutonomyCommand('rm', ['-rf', '.']), false);
assert.equal(isAllowedAutonomyCommand('git', ['reset', '--hard']), false);

console.log('Autonomy smoke checks passed.');
