const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

async function launchBarehands({ appRoot, runtimeRoot, uiOrigin, shouldStop = () => false, onChild = () => {}, spawnChild = spawn, timeoutMs = 5000 }) {
  const helperRoot = path.join(appRoot, 'vendor', 'barehands');
  const python = '/usr/bin/python3';
  await fs.access(python, require('node:fs').constants.X_OK);
  const notesRoot = path.join(runtimeRoot, 'notes');
  await fs.mkdir(notesRoot, { recursive: true, mode: 0o700 });
  const token = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const configPath = path.join(runtimeRoot, 'config.json');
  await fs.writeFile(configPath, JSON.stringify({ name: 'Jasper evaluation', port: 0, orbs: [
    { title: 'Sample', path: path.join(helperRoot, 'sample-notes'), kind: 'notes' },
    { title: 'Evaluation notes', path: notesRoot, kind: 'notes' },
    { title: 'Props', path: 'media', kind: 'media' },
  ] }), { mode: 0o600 });
  if (shouldStop()) throw new Error('Jasper is shutting down');
  const child = spawnChild(python, ['-B', path.join(helperRoot, 'server.py')], {
    cwd: helperRoot,
    env: { PYTHONUNBUFFERED: '1', JASPER_BAREHANDS_CONFIG: configPath,
      JASPER_BAREHANDS_TOKEN: token, JASPER_BAREHANDS_READY_NONCE: nonce,
      JASPER_BAREHANDS_ORIGINS: uiOrigin, JASPER_BAREHANDS_STATE_ROOT: runtimeRoot },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  onChild(child);
  // Only the owned child pipe establishes identity/port. Never send the token
  // to a probe-and-release port or an unverified HTTP responder.
  return new Promise((resolve, reject) => {
    let buffer = ''; let settled = false;
    const finish = (error, runtime) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      child.stdout.removeListener('data', onData);
      child.stdout.resume();
      if (error) { if (!child.killed) child.kill('SIGTERM'); reject(error); }
      else resolve({ child, runtime, notesRoot });
    };
    const timer = setTimeout(() => finish(new Error('Barehands helper did not become ready')), timeoutMs);
    const onData = chunk => {
      buffer += chunk.toString();
      if (buffer.length > 8192) return finish(new Error('Invalid Barehands readiness report'));
      const end = buffer.indexOf('\n');
      if (end === -1) return;
      let report;
      try { report = JSON.parse(buffer.slice(0, end)); } catch { return finish(new Error('Invalid Barehands readiness report')); }
      if (report.type !== 'jasper-barehands-ready' || report.nonce !== nonce || !Number.isInteger(report.port) || report.port < 1 || report.port > 65535) return finish(new Error('Untrusted Barehands readiness report'));
      if (shouldStop() || child.exitCode !== null || child.killed) return finish(new Error('Jasper is shutting down'));
      finish(null, { apiUrl: `http://127.0.0.1:${report.port}`, token });
    };
    child.stdout.on('data', onData);
    // Drain without storing arbitrary helper output or credential-bearing URLs.
    child.stderr.on('data', () => {});
    child.once('error', () => finish(new Error('Barehands helper could not launch')));
    child.once('exit', () => finish(new Error('Barehands helper exited before readiness')));
  });
}
module.exports = { launchBarehands };
