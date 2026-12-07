import { AsyncLocalStorage } from 'node:async_hooks';
import { approvalFailure } from './hostApprovalSession.mjs';
const contexts = new AsyncLocalStorage();
const frozen = new Set();
let generation = 0;
const revoked = current => current && (current.revoked || current.generation !== generation);
const pendingFailure = () => approvalFailure('host_approval_pending', 'Native action review is pending. Jasper has paused model-controlled work until the review finishes.');
const cancelledFailure = () => approvalFailure('host_approval_cancelled', 'This work was cancelled for native action review. Start a fresh request if it is still needed.');

export function assertHostWork() {
  const current = contexts.getStore();
  if (revoked(current) || (frozen.size && !current?.approved)) {
    throw Object.assign(new Error('Host approval paused this work.'), { hostApprovalResult: revoked(current) ? cancelledFailure() : pendingFailure() });
  }
}
export const hostWorkSignal = () => contexts.getStore()?.controller.signal;

// Only read-only waits may be abandoned; mutations/processes must actually drain.
export async function waitForHostRead(read) {
  assertHostWork();
  const signal = hostWorkSignal();
  let abort;
  try {
    const result = await (signal ? Promise.race([read(), new Promise((_, reject) => {
      abort = () => reject(Object.assign(new Error('Host work cancelled.'), { hostApprovalResult: cancelledFailure() }));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    })]) : read());
    assertHostWork();
    return result;
  } finally { if (abort) signal.removeEventListener('abort', abort); }
}

export function trackHostProcess(value, options = {}) {
  const current = contexts.getStore();
  const child = value?.child || (typeof value?.kill === 'function' ? value : null);
  if (!current || !child) return value;
  const record = { child, detached: options.detached === true };
  current.processes.add(record);
  current.retain();
  const release = () => { current.processes.delete(record); current.release(); };
  child.once('exit', release);
  child.once('error', () => { if (!child.pid) release(); });
  return value;
}
function terminate(record) {
  if (record.child.exitCode !== null || record.child.signalCode) return;
  try {
    if (record.detached && record.child.pid && process.platform !== 'win32') process.kill(-record.child.pid, 'SIGKILL');
    else record.child.kill('SIGKILL');
  } catch { /* Drain still refuses approval if a tracked child does not exit. */ }
}

export function createHostApprovalWork({ drainMs = 5000 } = {}) {
  const active = new Set();
  const owner = {};
  let reviewing = false;
  return {
    pending: () => reviewing,
    admit() {
      const admitted = generation;
      const blocked = reviewing;
      return () => blocked ? pendingFailure() : admitted === generation ? null : cancelledFailure();
    },
    async run(action, args, perform, approved = false, signal) {
      const parent = contexts.getStore();
      if (revoked(parent) && !approved) return cancelledFailure();
      if (reviewing && !approved) return pendingFailure();
      if (signal?.aborted) return cancelledFailure();
      const current = { controller: new AbortController(), processes: new Set(), approved, revoked: false, running: true, generation };
      const cancel = () => {
        current.revoked = true;
        current.controller.abort();
        for (const record of current.processes) terminate(record);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      current.retain = () => active.add(current);
      current.release = () => { if (!current.running && !current.processes.size) active.delete(current); };
      active.add(current);
      return contexts.run(current, async () => {
        try {
          const result = await perform();
          return revoked(current) ? cancelledFailure() : result;
        } catch (error) {
          if (revoked(current)) return cancelledFailure();
          if (error.hostApprovalResult) return error.hostApprovalResult;
          throw error;
        } finally {
          signal?.removeEventListener('abort', cancel);
          current.running = false;
          if (!current.processes.size) active.delete(current);
        }
      });
    },
    async review(perform) {
      if (reviewing) return pendingFailure();
      reviewing = true;
      frozen.add(owner);
      const requester = contexts.getStore();
      generation += 1;
      try {
        for (const current of active) {
          if (current === requester) continue;
          current.revoked = true;
          current.controller.abort();
          for (const record of current.processes) terminate(record);
        }
        const deadline = Date.now() + drainMs;
        while ([...active].some(current => current !== requester && (current.running || current.processes.size))) {
          if (Date.now() >= deadline) return approvalFailure('host_approval_busy', 'Tracked work has not stopped yet. No native authentication was started. Stop running workflows/processes and retry.');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        return await perform();
      } finally {
        for (const current of active) if (!current.running && !current.processes.size) active.delete(current);
        frozen.delete(owner);
        reviewing = false;
      }
    },
  };
}
