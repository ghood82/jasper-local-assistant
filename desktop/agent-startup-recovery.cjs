// A definite ownership refusal needs manual investigation. Repeated unknown
// failures also stop the watchdog; none of these paths reclaim a lock.
function createAgentStartupRecovery({ now = Date.now, onBlocked = () => {} } = {}) {
  let failures = 0;
  let nextAttemptAt = 0;
  let blockedReason = '';
  let stderr = '';
  const block = reason => {
    if (blockedReason) return;
    blockedReason = reason;
    onBlocked(reason);
  };
  return {
    canAttempt: () => !blockedReason && now() >= nextAttemptAt,
    isBlocked: () => Boolean(blockedReason),
    beginAttempt() { stderr = ''; },
    observeStderr(chunk) {
      stderr = `${stderr}${String(chunk)}`.slice(-12000);
      const match = stderr.match(/^Error: ((?:Jasper (?:storage is already owned|found a legacy).*ownership lock|Memory migration has an unrecovered lock:).*)$/m);
      if (match) block(`${match[1]}\n\nAutomatic restart has stopped. Quit Jasper and stop every helper or supervisor using these stores. Verify no writer remains before manually removing only the reported lock, then reopen Jasper. For a synced legacy lock, check every synced machine. Do not delete the vault or config.`);
    },
    exited() {
      failures += 1;
      if (failures >= 3) block('The local helper exited repeatedly. Automatic restart has stopped. Quit Jasper and inspect the helper log before reopening. If it reports an ownership or migration lock, follow the exact manual recovery instructions; never delete data or reclaim a lock automatically.');
      else nextAttemptAt = now() + 1000 * (2 ** failures);
    },
    healthy() { failures = 0; nextAttemptAt = 0; stderr = ''; },
  };
}

module.exports = { createAgentStartupRecovery };
