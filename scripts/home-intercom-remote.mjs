import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const command = String(process.argv[2] || 'start').toLowerCase();
const localPort = Math.max(1024, Number(process.env.JASPER_HOME_INTERCOM_PORT || 8791));
const runtimeDir = path.join(os.homedir(), '.jasper');
const runtimePath = path.join(runtimeDir, 'home-intercom-tunnel.json');
const logPath = path.join(runtimeDir, 'home-intercom-ngrok.log');
const endpointName = 'jasper-home-intercom';

async function resolveNgrokBinary() {
  const candidates = [
    process.env.JASPER_NGROK_BIN,
    path.join(os.homedir(), '.local', 'bin', 'ngrok'),
    'ngrok',
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await execFileAsync(candidate, ['version']);
      return candidate;
    } catch {}
  }
  throw new Error('ngrok is not installed. Install and authenticate ngrok before starting Home Intercom.');
}

async function readRuntime() {
  try {
    return JSON.parse(await fs.readFile(runtimePath, 'utf8'));
  } catch {
    return null;
  }
}

function processExists(pid) {
  if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch {
    return false;
  }
}

async function isExpectedNgrokProcess(pid) {
  if (!processExists(pid)) return false;
  try {
    const { stdout } = await execFileAsync('/bin/ps', ['-p', String(pid), '-o', 'command=']);
    return /\bngrok\b.*\bhttp\b/i.test(stdout) && stdout.includes(endpointName);
  } catch {
    return false;
  }
}

async function localStatus() {
  const response = await fetch(`http://127.0.0.1:${localPort}/local/status`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) throw new Error(`Home Intercom gateway returned HTTP ${response.status}.`);
  return response.json();
}

async function tunnelFromAgentApi() {
  const response = await fetch('http://127.0.0.1:4040/api/tunnels', {
    cache: 'no-store',
    signal: AbortSignal.timeout(1500),
  });
  if (!response.ok) return null;
  const payload = await response.json();
  const tunnels = Array.isArray(payload.tunnels) ? payload.tunnels : [];
  return tunnels.find(item => item.name === endpointName)
    || tunnels.find(item => String(item.config?.addr || '').endsWith(`:${localPort}`))
    || null;
}

async function waitForTunnel(pid) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (!processExists(pid)) break;
    const tunnel = await tunnelFromAgentApi().catch(() => null);
    if (tunnel?.public_url) return tunnel;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  const log = await fs.readFile(logPath, 'utf8').catch(() => '');
  const tail = log.split('\n').filter(Boolean).slice(-5).join('\n').replace(/authtoken[^\s]*/gi, 'authtoken=[redacted]');
  throw new Error(`ngrok did not create the Home Intercom endpoint.${tail ? `\n${tail}` : ''}`);
}

async function start() {
  const ngrokBinary = await resolveNgrokBinary();
  const gateway = await localStatus().catch(error => {
    throw new Error(`Jasper Home Intercom is not running. Start or restart Jasper first. ${error.message}`);
  });
  const existing = await readRuntime();
  if (existing && await isExpectedNgrokProcess(existing.pid)) {
    if (Number(existing.localPort) !== localPort) {
      throw new Error(`Home Intercom tunnel is already running for port ${existing.localPort}. Stop it before starting port ${localPort}.`);
    }
    const tunnel = await tunnelFromAgentApi().catch(() => null);
    console.log(JSON.stringify({
      ok: true,
      status: 'already_running',
      url: tunnel?.public_url || existing.url,
      authentication: 'Google OAuth plus Jasper pairing code',
      pairingCode: gateway.pairingCode,
      pairingExpiresAt: gateway.pairingExpiresAt,
      pid: existing.pid,
    }, null, 2));
    return;
  }

  await fs.mkdir(runtimeDir, { recursive: true, mode: 0o700 });
  await fs.writeFile(logPath, '', { mode: 0o600 });
  const logHandle = await fs.open(logPath, 'a', 0o600);
  const { spawn } = await import('node:child_process');
  const child = spawn(ngrokBinary, [
    'http',
    '--oauth=google',
    '--inspect=false',
    `--name=${endpointName}`,
    '--log=stdout',
    '--log-format=json',
    String(localPort),
  ], {
    detached: true,
    stdio: ['ignore', logHandle.fd, logHandle.fd],
  });
  child.unref();
  await logHandle.close();

  const tunnel = await waitForTunnel(child.pid);
  const runtime = {
    pid: child.pid,
    url: tunnel.public_url,
    localPort,
    authentication: 'google-oauth',
    startedAt: new Date().toISOString(),
  };
  await fs.writeFile(runtimePath, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(runtimePath, 0o600);
  console.log(JSON.stringify({
    ok: true,
    status: 'started',
    url: runtime.url,
    authentication: 'Google OAuth plus Jasper pairing code',
    pairingCode: gateway.pairingCode,
    pairingExpiresAt: gateway.pairingExpiresAt,
    pid: child.pid,
    privacy: 'ngrok request inspection is disabled; messages and audio remain in memory only.',
  }, null, 2));
}

async function status() {
  const runtime = await readRuntime();
  const gateway = await localStatus().catch(() => null);
  const running = runtime ? await isExpectedNgrokProcess(runtime.pid) : false;
  const tunnel = running ? await tunnelFromAgentApi().catch(() => null) : null;
  console.log(JSON.stringify({
    ok: Boolean(gateway && running && (tunnel?.public_url || runtime?.url)),
    gateway: gateway ? 'running' : 'offline',
    tunnel: running ? 'running' : 'offline',
    url: tunnel?.public_url || (running ? runtime?.url : ''),
    pairingCode: gateway?.pairingCode || '',
    pairingExpiresAt: gateway?.pairingExpiresAt || '',
    pid: running ? runtime.pid : null,
  }, null, 2));
}

async function stop() {
  const runtime = await readRuntime();
  if (!runtime || !await isExpectedNgrokProcess(runtime.pid)) {
    await fs.rm(runtimePath, { force: true });
    console.log(JSON.stringify({ ok: true, status: 'already_stopped' }, null, 2));
    return;
  }
  process.kill(runtime.pid, 'SIGTERM');
  for (let attempt = 0; attempt < 20 && processExists(runtime.pid); attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  await fs.rm(runtimePath, { force: true });
  console.log(JSON.stringify({ ok: true, status: processExists(runtime.pid) ? 'stopping' : 'stopped' }, null, 2));
}

if (command === 'start') await start();
else if (command === 'status') await status();
else if (command === 'stop') await stop();
else throw new Error('Usage: node scripts/home-intercom-remote.mjs [start|status|stop]');
