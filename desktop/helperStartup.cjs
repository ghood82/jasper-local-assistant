const { shutdownBudget } = require('../server/shutdownBudget.cjs');
// Retry only helper readiness; previously prepared storage/UI remain intact.
async function ensureHelperWithRetry({ ensure, onWaiting, onFailure, choose }) {
  let attempt = 0;
  while (true) {
    onWaiting();
    let healthy = false;
    try { healthy = await ensure(attempt); } catch { /* same recoverable readiness failure */ }
    if (healthy) return true;
    onFailure();
    const decision = await choose(attempt + 1);
    if (decision !== 'retry') return false;
    attempt++;
  }
}
// Called only for this shell's owned startup child, before another spawn. Give
// accepted startup/persistence work the same grace as the helper shutdown lane.
async function stopOwnedStartupHelper(child, { graceMs = shutdownBudget().supervisorMs, killWaitMs = 5000 } = {}) {
  // spawn() returns no pid when no process was created. Its owner still handles
  // the asynchronous 'error'; there can be no exit receipt or process to signal.
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode != null) return;
  await new Promise((resolve, reject) => {
    let timer;
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      child.removeListener('exit', onExit); child.removeListener('close', onExit); child.removeListener('error', onError);
      if (error) reject(error); else resolve();
    };
    const onExit = () => finish();
    // Errors from a live child (for example a failed signal) are not exit proof.
    const onError = error => finish(child.pid === undefined ? undefined : error);
    child.once('exit', onExit);
    child.once('close', onExit);
    child.once('error', onError);
    timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode != null) { finish(); return; }
      try { child.kill('SIGKILL'); } catch (error) { finish(error); return; }
      if (!settled) timer = setTimeout(() => finish(new Error('Owned helper did not stop; quit Jasper and inspect its log.')), killWaitMs);
    }, graceMs);
    try { if (!child.killed) child.kill('SIGTERM'); } catch (error) { finish(error); }
  });
}
module.exports = { ensureHelperWithRetry, stopOwnedStartupHelper };
