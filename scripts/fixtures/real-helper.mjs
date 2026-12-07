// Starts the real helper (server/localAgent.mjs) on a free port, with a scratch
// home and the test dashboard key, for checks that need its actual routes.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DASHBOARD_KEY = 'synthetic-dashboard-key-000000000000000000'; // set by ./dashboard-authority.mjs

export async function createRealHelper({ tempRoot, instanceId }) {
  const port = await openPort();
  const origin = `http://127.0.0.1:${await openPort()}`;
  const runtimeRoot = path.join(tempRoot, 'runtime');
  const storageRoot = path.join(tempRoot, 'storage');
  let child = null;
  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: tempRoot,
    TMPDIR: os.tmpdir(),
    USER: process.env.USER || 'jasper',
    LOGNAME: process.env.LOGNAME || process.env.USER || 'jasper',
    NODE_ENV: 'test',
    JASPER_AGENT_PORT: String(port),
    JASPER_DESKTOP_INSTANCE_ID: instanceId,
    JASPER_ALLOWED_ORIGINS: origin,
    JASPER_APP_ROOT: projectRoot,
    JASPER_RUNTIME_ROOT: runtimeRoot,
    JASPER_APP_CONFIG_DIR: path.join(tempRoot, 'app-config'),
    JASPER_HOME_INTERCOM_PORT: '0',
    JASPER_OBSIDIAN_VAULT: storageRoot,
    JASPER_OFFBOARDING_ARCHIVES_DIR: path.join(tempRoot, 'offboarding'),
    JASPER_SKIP_LOCAL_ENV: '1',
    JASPER_SKIP_GENERATED_APP_RESTORE: '1',
    JASPER_CODE_SENTINEL_AUTOSTART: '0',
    JASPER_AUTOSTART_UI: '0',
    JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
    OPENAI_API_KEY: '', GEMINI_API_KEY: '', API_KEY: '', ELEVENLABS_API_KEY: '', GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '', JASPER_GMAIL_ACCOUNTS_JSON: '',
  };
  return {
    port,
    origin,
    runtimeRoot,
    storageRoot,
    baseUrl: `http://127.0.0.1:${port}`,
    // What the dashboard sends: its own origin and this launch's key.
    dashboard: { origin, 'X-Jasper-Dashboard': DASHBOARD_KEY },
    async start() {
      child = spawn(process.execPath, ['--import', './scripts/fixtures/dashboard-authority.mjs', 'server/localAgent.mjs'], { cwd: projectRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
      await waitForListening(child, port, 20000);
    },
    async stop() {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      child.kill('SIGTERM');
      await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 10000))]);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    },
  };
}

function openPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port: free } = server.address(); server.close(() => resolve(free)); });
  });
}

function waitForListening(childProcess, expectedPort, timeoutMs) {
  const marker = `JASPER Local Agent listening on http://127.0.0.1:${expectedPort}`;
  return new Promise((resolve, reject) => {
    let output = '';
    const done = error => {
      clearTimeout(timeout);
      childProcess.stdout.off('data', onData);
      childProcess.stderr.off('data', onData);
      childProcess.off('exit', onExit);
      error ? reject(error) : resolve();
    };
    const timeout = setTimeout(() => done(new Error(`the helper did not start on port ${expectedPort}. Output:\n${output}`)), timeoutMs);
    const onData = chunk => { output += String(chunk); if (output.includes(marker)) done(); };
    const onExit = (code, signal) => done(new Error(`the helper exited before it was ready (code=${code}, signal=${signal}). Output:\n${output}`));
    childProcess.stdout.on('data', onData);
    childProcess.stderr.on('data', onData);
    childProcess.once('exit', onExit);
  });
}
