import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const appSource = await fs.readFile('App.tsx', 'utf8');

const extractConstFunction = (name) => {
  const start = appSource.indexOf(`const ${name}`);
  assert.notEqual(start, -1, `${name} should exist`);
  const nextConst = appSource.indexOf('\n\t  const ', start + 1);
  assert.notEqual(nextConst, -1, `${name} should have a bounded body`);
  return appSource.slice(start, nextConst);
};

const activeIdleRuntimeBlockers = extractConstFunction('activeIdleRuntimeBlockers');
assert.match(
  activeIdleRuntimeBlockers,
  /isProcessingRef\.current\)\s+blockers\.push\('processing'\)/,
  'active idle return should be blocked while Jasper is processing a turn',
);

const scheduleActiveIdleTimeout = extractConstFunction('scheduleActiveIdleTimeout');
assert.match(
  scheduleActiveIdleTimeout,
  /isProcessingRef\.current/,
  'active idle timer should not arm while processing is already active',
);

const handleUserSpeechActivity = extractConstFunction('handleUserSpeechActivity');
assert.match(
  handleUserSpeechActivity,
  /clearActiveIdleTimeout\(\)/,
  'user speech should clear an existing active idle timer',
);
assert.doesNotMatch(
  handleUserSpeechActivity,
  /scheduleActiveIdleTimeout\('user speech activity'\)/,
  'user speech should not start the sleep countdown before Jasper answers',
);

console.log('active idle smoke checks passed.');
