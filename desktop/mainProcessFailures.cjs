const TRANSIENT_NETWORK_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'ENOTFOUND',
]);

function transientNetworkDetails(error) {
  const seen = new Set();
  for (let depth = 0; depth < 8 && error && typeof error === 'object' && !seen.has(error); depth++) {
    seen.add(error);
    try {
      const { code, syscall } = error;
      if (TRANSIENT_NETWORK_CODES.has(code) && (['read', 'write', 'connect', 'recv', 'send'].includes(syscall)
        || (code === 'ENOTFOUND' && syscall === 'getaddrinfo')
        || (syscall === undefined && ['ETIMEDOUT', 'ECONNRESET'].includes(code)))) return { code, syscall };
      // Only uncoded wrappers may delegate classification to their cause. A
      // storage syscall or unknown outer code must not hide behind a DNS cause.
      if (code !== undefined || syscall !== undefined) return null;
      error = error.cause;
    } catch { return null; }
  }
  return null;
}

function isTransientNetworkError(error) {
  return transientNetworkDetails(error) !== null;
}

function installMainProcessFailures({ process, isTransient, logTransient, logFatal, showError, shutdown, exit, timeoutMs = 5000 }) {
  let closing = false;
  const handle = (kind, error) => {
    if (isTransient(error)) { logTransient(error); return; }
    if (closing) return;
    closing = true;
    let exited = false;
    const terminate = () => { if (!exited) { exited = true; exit(1); } };
    const timer = setTimeout(terminate, timeoutMs);
    let code = 'UNKNOWN';
    try {
      const value = error?.code;
      if (typeof value === 'string' && /^[A-Z0-9_]{1,40}$/.test(value)) code = value;
    } catch { /* Unknown errors still reach the fatal drain and exit. */ }
    try { logFatal(kind, code); } catch {}
    let closingResult;
    try { closingResult = shutdown(); } catch {}
    // Dialog dismissal must never gate the owned drain or fatal deadline.
    try { Promise.resolve(showError()).catch(() => {}); } catch {}
    Promise.resolve(closingResult).catch(() => {}).finally(() => { clearTimeout(timer); terminate(); });
  };
  process.on('uncaughtException', error => handle('uncaughtException', error));
  process.on('unhandledRejection', error => handle('unhandledRejection', error));
}
module.exports = { installMainProcessFailures, isTransientNetworkError, transientNetworkDetails };
