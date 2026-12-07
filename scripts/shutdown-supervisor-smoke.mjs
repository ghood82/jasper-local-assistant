import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { shutdownBudget, supervisedTimeoutEnv } from '../server/shutdownBudget.cjs';
import { stopOwnedStartupHelper } from '../desktop/helperStartup.cjs';
import { trackManagedProcess, terminateManagedProcess, forceTerminateManagedProcess, isManagedProcessAlive } from '../server/managedProcess.mjs';
const run = promisify(execFile);
assert.equal(shutdownBudget({}).drainMs, 185000);
assert.equal(shutdownBudget({ JASPER_AUTONOMY_PROVIDER_TIMEOUT_MS: '270000' }).supervisorMs, 280000);
const frozen = supervisedTimeoutEnv({ JASPER_AUTONOMY_BUILD_TIMEOUT_MS: '350000' });
assert.equal(shutdownBudget(frozen).supervisorMs, 360000);
const { stdout } = await run(process.execPath, ['scripts/local-agent-launch-agent.mjs', 'render'], { env: { PATH: process.env.PATH, JASPER_AUTONOMY_BUILD_TIMEOUT_MS: '350000' } });
assert.match(stdout, /<key>ExitTimeOut<\/key>\s*<integer>360<\/integer>/);
assert.match(stdout, /<key>JASPER_AUTONOMY_BUILD_TIMEOUT_MS<\/key><string>350000<\/string>/);
for (const owned of [false, true]) {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await once(child.stdout, 'data');
    if (owned) trackManagedProcess(child);
    await (owned ? terminateManagedProcess(child, { graceMs: 30, killWaitMs: 1000 }) : stopOwnedStartupHelper(child, { graceMs: 30, killWaitMs: 1000 }));
    assert.equal(child.signalCode, 'SIGKILL');
  } finally { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); } }
}
console.log('Shared supervisor budgets, rendered launchd grace, and real child escalation passed. No supervisor was installed.');

if (process.platform !== 'win32') {
  // Once absence is observed, a subsequently reused pid is never reacquired.
  const child = Object.assign(new EventEmitter(), { pid: 99999999, exitCode: null, signalCode: null, kill: () => { throw new Error('Exited leader must not be signalled'); } });
  const kill = process.kill;
  const signals = [];
  let present = true;
  process.kill = (pid, signal) => {
    assert.equal(pid, -child.pid);
    if (signal !== 0) signals.push(signal);
    if (!present) throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    return true;
  };
  try {
    trackManagedProcess(child, { detached: true });
    child.exitCode = 0; child.emit('exit', 0, null);
    forceTerminateManagedProcess(child);
    assert.deepEqual(signals, ['SIGKILL']);
    present = false;
    assert.equal(isManagedProcessAlive(child), false);
    present = true;
    forceTerminateManagedProcess(child);
    await terminateManagedProcess(child);
    assert.deepEqual(signals, ['SIGKILL']);
  } finally { process.kill = kill; }
}
console.log('Leader-exited forced cleanup and permanent forgetting after group absence passed.');
