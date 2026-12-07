const fs = require('node:fs');
const path = require('node:path');
const identity = require('./releaseIdentity.cjs');
const FILE_NAME = 'helper-readiness.json';
const REASONS = new Set(['child_not_running', 'missing_instance', 'expected_identity_unavailable', 'source_identity_unavailable',
  'connection_error', 'timeout', 'http_status', 'oversized_response', 'invalid_json', 'invalid_service', 'instance_mismatch',
  'helper_identity_unavailable', 'build_mismatch', 'child_changed', 'identity_read_unavailable']);
function recovery(reason, { packaged = false } = {}) {
  if (reason === 'identity_read_unavailable') return 'Jasper could not read its source or app files. Try again shortly. If this continues, quit Jasper and check that the app files are readable.';
  if (packaged && ['build_mismatch', 'source_identity_unavailable', 'expected_identity_unavailable', 'helper_identity_unavailable'].includes(reason)) return 'The installed app or helper identity could not be verified. Quit Jasper and reinstall the same trusted Jasper release, then reopen it.';
  if (reason === 'build_mismatch') return 'The app and helper source or build differ. Quit Jasper, rebuild if using source, then reopen the same app.';
  if (reason === 'source_identity_unavailable' || reason === 'expected_identity_unavailable') return 'Source identity could not be read. Restore a readable Git checkout and Git, then rebuild and reopen Jasper; or reinstall a packaged app.';
  return 'Quit and reopen Jasper. If this repeats, share helper-readiness.json from the Jasper logs folder with support.';
}
function createReporter({ report = () => {}, now = () => new Date().toISOString(), packaged = false } = {}) {
  const seen = new Set();
  let last = null;
  return {
    reject(reason, expected, received) {
      if (!REASONS.has(reason)) throw new Error('Unknown helper readiness diagnostic');
      if (last?.reason === reason) return last;
      const first = !seen.has(reason);
      seen.add(reason);
      const fields = reason === 'build_mismatch'
        ? [...identity.SOURCE_FIELDS, 'bundleDigest'].filter(key => expected?.[key] !== received?.[key]) : [];
      last = { schema: 'jasper.helperReadiness.v1', reason, observedAt: now(), recovery: recovery(reason, { packaged }), mismatchedFields: fields,
        ...(reason === 'build_mismatch' ? { expected: identity.identitySummary(expected), received: identity.identitySummary(received) } : {}) };
      report(last, { first });
      return last;
    },
    reset() { seen.clear(); last = null; },
    resolve() {
      if (!last) return;
      last = null;
      report(null, { first: false, resolved: true });
    },
    last() { return last; },
  };
}
function writeDiagnostic(logsDir, value) {
  const file = path.join(logsDir, FILE_NAME);
  const temp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' }); fs.renameSync(temp, file); }
  finally { try { fs.unlinkSync(temp); } catch {} }
}
function readDiagnostic(file, { packaged = false } = {}) {
  if (!file) return null;
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 8192) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (value?.schema !== 'jasper.helperReadiness.v1' || !REASONS.has(value.reason) ||
        typeof value.observedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.observedAt)) return null;
    // Never forward arbitrary log text, paths, nonces, or response payloads.
    return { schema: value.schema, reason: value.reason, observedAt: value.observedAt, recovery: recovery(value.reason, { packaged }),
      mismatchedFields: [...identity.SOURCE_FIELDS, 'bundleDigest'].filter(key => Array.isArray(value.mismatchedFields) && value.mismatchedFields.includes(key)) };
  } catch { return null; }
}
module.exports = { FILE_NAME, recovery, createReporter, writeDiagnostic, readDiagnostic };
