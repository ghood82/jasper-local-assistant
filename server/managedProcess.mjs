const detachedChildren = new WeakMap();
const stoppingChildren = new WeakMap();
const exited = child => child.exitCode !== null || child.signalCode != null;

function ownedGroupAlive(child) {
  const owned = detachedChildren.get(child);
  if (!owned) return false;
  try { process.kill(-owned.pid, 0); return true; } catch (error) {
    if (error?.code !== 'ESRCH') return true; // Uncertain ownership is not permission to replace it.
    clearInterval(owned.poll);
    detachedChildren.delete(child);
    return false;
  }
}

export function isManagedProcessAlive(child) {
  return Boolean(child && (ownedGroupAlive(child) || !exited(child)));
}

export function trackManagedProcess(child, { detached = false } = {}) {
  // Ownership must be recorded while our spawn is live, never reconstructed
  // from an already-exited child or an arbitrary pid discovered on a port.
  if (detached && !exited(child) && process.platform !== 'win32' && Number.isInteger(child.pid) && child.pid > 0 && !detachedChildren.has(child)) {
    const owned = { pid: child.pid, poll: null };
    detachedChildren.set(child, owned);
    child.once('exit', () => {
      if (!ownedGroupAlive(child)) return;
      // A detached npm leader may exit while its Vite descendants still run.
      // Keep the group until ESRCH, then permanently forget this pid.
      owned.poll = setInterval(() => ownedGroupAlive(child), 100);
      owned.poll.unref();
    });
  }
  return child;
}

function signalOwnedProcess(child, name) {
  if (ownedGroupAlive(child)) {
    const owned = detachedChildren.get(child);
    try { process.kill(-owned.pid, name); return; } catch (error) {
      if (error?.code !== 'ESRCH') throw error;
      clearInterval(owned.poll);
      detachedChildren.delete(child);
    }
  }
  if (!exited(child)) child.kill(name);
}

export function terminateManagedProcess(child, { graceMs = 3000, killWaitMs = 1000 } = {}) {
  if (!child) return Promise.resolve();
  if (stoppingChildren.has(child)) return stoppingChildren.get(child);
  if (!isManagedProcessAlive(child)) return Promise.resolve();
  const pending = new Promise((resolve, reject) => {
    let timer; let poll; let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearInterval(poll); child.removeListener('exit', onExit);
      if (error) reject(error); else resolve();
    };
    const onExit = () => { if (!isManagedProcessAlive(child)) finish(); };
    child.once('exit', onExit);
    poll = setInterval(onExit, 25);
    timer = setTimeout(() => {
      try { signalOwnedProcess(child, 'SIGKILL'); } catch (error) { finish(error); return; }
      if (!isManagedProcessAlive(child)) finish();
      else timer = setTimeout(() => finish(new Error('Owned process or descendant group did not exit after SIGKILL.')), killWaitMs);
    }, graceMs);
    try { signalOwnedProcess(child, 'SIGTERM'); } catch (error) { finish(error); }
  });
  stoppingChildren.set(child, pending);
  return pending;
}

// Synchronous last resort. Detached ownership survives the leader, but is
// discarded as soon as its group is confirmed absent. Never discover ownership
// from a listening port or signal the caller's unowned process group.
export function forceTerminateManagedProcess(child) {
  if (!child || !isManagedProcessAlive(child)) return;
  try { signalOwnedProcess(child, 'SIGKILL'); } catch { /* best effort at process exit */ }
}
