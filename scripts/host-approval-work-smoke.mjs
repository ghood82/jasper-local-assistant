import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createHostApprovalWork, assertHostWork, trackHostProcess } from '../server/security/hostApprovalWork.mjs';

const work = createHostApprovalWork();
let continueAction;
let lateExecuted = false;
let killed = false;
const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill() { killed = true; this.signalCode = 'SIGKILL'; this.emit('exit'); } });
const active = work.run('open_app', {}, async () => {
  trackHostProcess(child);
  await new Promise(resolve => { continueAction = resolve; });
  assertHostWork();
  lateExecuted = true;
});
const review = work.review(async () => {
  assert.equal(killed, true, 'tracked process is terminated before review');
  assert.equal(lateExecuted, false);
  assert.equal((await work.run('open_app', {}, () => { lateExecuted = true; })).status, 'host_approval_pending');
  return { ok: true };
});
continueAction();
assert.equal((await active).status, 'host_approval_cancelled');
assert.equal((await review).ok, true);
assert.equal(lateExecuted, false);
assert.equal((await work.run('open_app', {}, () => ({ ok: true }))).ok, true, 'ordinary dispatch resumes after review');
console.log('Native approval work barrier freezes dispatch, cancels and drains tracked active work before review.');

let resume;
let delayed;
await work.run('start_workflow', {}, async () => {
  delayed = new Promise(resolve => { resume = resolve; }).then(() => assertHostWork());
  return { ok: true };
});
await work.review(() => ({ ok: false }));
resume();
await assert.rejects(delayed, error => error.hostApprovalResult?.status === 'host_approval_cancelled', 'delayed background continuation cannot revive after review');

const busyWork = createHostApprovalWork({ drainMs: 1 });
let release;
const stalled = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill() { return false; } });
const busy = busyWork.run('open_app', {}, async () => {
  trackHostProcess(stalled);
  await new Promise(resolve => { release = resolve; });
});
assert.equal((await busyWork.review(() => { throw new Error('Must not authenticate until tracked work drains'); })).status, 'host_approval_busy');
stalled.exitCode = 0; stalled.emit('exit'); release();
assert.equal((await busy).status, 'host_approval_cancelled');
console.log('Delayed background continuations stay cancelled; undrainable work refuses native authentication.');
