import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const desktopMainPath = path.join(projectRoot, 'desktop', 'main.cjs');
const source = await fs.readFile(desktopMainPath, 'utf8');

assert.match(source, /STARTUP_SETUP_SCHEMA = 'jasper\.startupSetup\.v1'/);
assert.match(source, /Setting up Jasper/);
assert.match(source, /Cancel install/);
assert.match(source, /JASPER_FORCE_SETUP_WINDOW/);
assert.match(source, /JASPER_SKIP_SETUP_WINDOW/);
assert.match(source, /JASPER_SETUP_MIN_VISIBLE_MS/);
assert.match(source, /jasper-startup-setup:\/\/cancel/);
assert.match(source, /startup-setup\.json/);
assert.match(source, /createSetupWindowIfNeeded/);
assert.match(source, /transitionFromSetupToMainWindow/);
assert.match(source, /markStartupSetupComplete/);
assert.match(source, /buttons: \['Retry', 'Quit'\]/);
assert.match(source, /Future launches will open the dashboard directly/);

const requiredStepIds = [
  'prerequisites',
  'app_bundle',
  'local_storage',
  'static_ui',
  'runtime_config',
  'local_helper',
  'first_run_setup',
  'complete',
];

for (const stepId of requiredStepIds) {
  assert.match(source, new RegExp(`id: '${stepId}'`), `missing startup setup step ${stepId}`);
}

const { ensureHelperWithRetry, stopOwnedStartupHelper } = (await import('../desktop/helperStartup.cjs')).default;
for (const outcome of ['retry', 'quit']) {
  const calls = [];
  let attempts = 0;
  const result = await ensureHelperWithRetry({
    ensure: async attempt => { assert.equal(attempt, attempts); calls.push('ensure'); return ++attempts > 1; },
    onWaiting: () => calls.push('waiting'),
    onFailure: () => calls.push('failed'),
    choose: async () => { calls.push('choose'); return outcome; },
  });
  assert.equal(result, outcome === 'retry');
  assert.deepEqual(calls, outcome === 'retry' ? ['waiting', 'ensure', 'failed', 'choose', 'waiting', 'ensure'] : ['waiting', 'ensure', 'failed', 'choose']);
}
let failures = 0;
assert.equal(await ensureHelperWithRetry({ ensure: async () => { throw new Error('spawn failed'); }, onWaiting() {}, onFailure: () => failures++, choose: async () => 'quit' }), false);
assert.equal(failures, 1);

console.log(JSON.stringify({
  ok: true,
  desktopMainPath,
  stepCount: requiredStepIds.length,
}, null, 2));

for (const graceful of [true, false]) {
  const child = new EventEmitter(); child.pid = 101; child.exitCode = null; child.signalCode = null; child.killed = false;
  const signals = [];
  child.kill = signal => {
    signals.push(signal); child.killed = true;
    if (graceful || signal === 'SIGKILL') { child.signalCode = signal; child.emit('exit'); }
  };
  await stopOwnedStartupHelper(child, { graceMs: 10, killWaitMs: 100 });
  assert.deepEqual(signals, graceful ? ['SIGTERM'] : ['SIGTERM', 'SIGKILL']);
  assert.equal(child.listenerCount('exit'), 0);
  await stopOwnedStartupHelper(child);
  assert.equal(signals.length, graceful ? 1 : 2, 'Never signal an exited/reused child');
}
assert.match(source, /attempt > 0 && ownsLocalAgent && localAgent/);
assert.match(source, /await stopOwnedStartupHelper\(previous\)/);
assert.match(source, /if \(localAgent === child\)/);
console.log('Owned startup retry stops the unhealthy process, escalates boundedly and ignores exited handles.');
