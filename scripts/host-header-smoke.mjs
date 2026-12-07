// DNS-rebinding defence for the local agent. A page on an attacker's domain
// that resolves to 127.0.0.1 is same-origin with itself, so Origin checks and
// CORS do not stop it reading responses; its requests still carry the
// attacker's name in Host. The agent listens on loopback only, so it must answer
// only loopback Host names and the agent URLs the user configured explicitly.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { awaitDeletionCancellation } from '../server/offboardingRecovery.mjs';
import { createHostPolicy } from '../server/security/hostPolicy.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-host-header-'));
const vault = path.join(root, 'vault');
let child;
let output = '';

async function openPort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function startAgent(port, extraEnv = {}) {
  output = '';
  child = spawn(process.execPath, ['server/localAgent.mjs'], {
    cwd: process.cwd(),
    env: {
      PATH: process.env.PATH, HOME: root, NODE_ENV: 'test',
      JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
      JASPER_AGENT_PORT: String(port), JASPER_HOME_INTERCOM_PORT: '0',
      JASPER_RUNTIME_ROOT: path.join(root, 'runtime'),
      JASPER_MEMORY_ROOT: vault, JASPER_OBSIDIAN_VAULT: vault,
      JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off',
      OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Agent startup timed out: ${output}`)), 20000);
    child.stdout.on('data', () => {
      if (output.includes('Local Agent listening')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Agent exited ${code}: ${output}`)); });
  });
}

async function stopAgent() {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    try { await exited; } finally { clearTimeout(timer); }
  }
}

// Raw HTTP so the Host header (or its absence) is exactly what a test sends.
async function raw(port, head, body = '') {
  const socket = net.connect(port, '127.0.0.1');
  await once(socket, 'connect');
  const chunks = [];
  socket.on('data', chunk => chunks.push(chunk));
  // Write without half-closing; every request asks the server to close.
  socket.write(`${head}\r\n\r\n${body}`);
  const timer = setTimeout(() => socket.destroy(new Error(`No response to ${head.split('\r\n')[0]}`)), 10000);
  await once(socket, 'close');
  clearTimeout(timer);
  const text = Buffer.concat(chunks).toString('utf8');
  const status = Number(/^HTTP\/1\.[01] (\d{3})/.exec(text)?.[1] || 0);
  return { status, text, body: text.slice(text.indexOf('\r\n\r\n') + 4) };
}

const get = (port, pathname, hostLines) => raw(port, [`GET ${pathname} HTTP/1.1`, ...hostLines, 'Connection: close'].join('\r\n'));
const postAction = (port, action, hostLines) => {
  const body = JSON.stringify({ action, args: {} });
  return raw(port, [
    'POST /action HTTP/1.1', ...hostLines, 'Content-Type: application/json',
    `Content-Length: ${Buffer.byteLength(body)}`, 'Connection: close',
  ].join('\r\n'), body);
};

function assertRefused(response, label, statuses = [421]) {
  assert(statuses.includes(response.status), `${label} must be refused with ${statuses.join(' or ')}: ${response.text.slice(0, 300)}`);
  assert.doesNotMatch(response.body, /storageRoot|"nodes"|"security"|"build"|"todos"|instanceId|capabilities/, `${label} must not expose agent data`);
}

const port = await openPort();
try {
  await fs.mkdir(path.join(vault, '.jasper'), { recursive: true });
  await startAgent(port, {
    VITE_JASPER_LOCAL_AGENT_URL: 'https://jasper-agent.example.test',
    JASPER_GMAIL_REDIRECT_URI: 'http://jasper-callback.example.test:8787/oauth/gmail/callback',
    JASPER_LOCAL_AGENT_URL: 'not a url',
  });

  // Requests that name the agent by a loopback address or an explicitly
  // configured agent URL are served as before.
  for (const host of [
    `127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`, `[::1]:${port}`, `[0:0:0:0:0:0:0:1]:${port}`, `127.8.9.10:${port}`,
    '127.0.0.1', 'localhost', 'jasper-agent.example.test', 'JASPER-AGENT.example.test:443', 'jasper-callback.example.test:8787',
  ]) {
    const memory = await get(port, '/memory-graph', [`Host: ${host}`]);
    assert.equal(memory.status, 200, `Host ${host} must reach the agent: ${memory.text.slice(0, 300)}`);
    assert.match(memory.body, /"nodes"/);
    assert.equal((await postAction(port, 'security_status', [`Host: ${host}`])).status, 200, `Host ${host} must run actions`);
  }

  // A rebinding page sends its own host name, with or without the agent port.
  for (const host of ['rebind.attacker.example', `rebind.attacker.example:${port}`, `127.0.0.1.attacker.example:${port}`, `localhost.attacker.example:${port}`]) {
    for (const pathname of ['/memory-graph', '/health', '/ready', '/security/status', '/news-manifest']) {
      assertRefused(await get(port, pathname, [`Host: ${host}`]), `GET ${pathname} with Host ${host}`);
    }
    assertRefused(await postAction(port, 'list_todos', [`Host: ${host}`]), `list_todos with Host ${host}`);
    assertRefused(await postAction(port, 'security_status', [`Host: ${host}`]), `security_status with Host ${host}`);
  }

  // Malformed or ambiguous Host headers are refused, never guessed at. Node
  // itself answers 400 for some of them; either way no data is returned.
  const lanAddress = Object.values(os.networkInterfaces()).flat().find(item => item?.family === 'IPv4' && !item.internal)?.address || '192.168.1.20';
  for (const [label, hostLines] of [
    ['empty Host', ['Host: ']],
    ['missing Host', []],
    ['userinfo', [`Host: user@127.0.0.1:${port}`]],
    ['two ports', [`Host: 127.0.0.1:${port}:${port}`]],
    ['empty port', ['Host: 127.0.0.1:']],
    ['out-of-range port', ['Host: 127.0.0.1:99999']],
    ['port zero', ['Host: 127.0.0.1:0']],
    ['non-numeric port', ['Host: localhost:http']],
    ['unclosed bracket', [`Host: [::1:${port}`]],
    ['unbracketed IPv6', ['Host: ::1']],
    ['text after bracket', [`Host: [::1]x:${port}`]],
    ['space inside', ['Host: 127.0.0.1 rebind.attacker.example']],
    ['path inside', [`Host: 127.0.0.1:${port}/x`]],
    ['trailing dot', [`Host: localhost.:${port}`]],
    ['all interfaces', [`Host: 0.0.0.0:${port}`]],
    ['LAN address (the agent has no LAN mode)', [`Host: ${lanAddress}:${port}`]],
    ['duplicate Host', [`Host: 127.0.0.1:${port}`, 'Host: rebind.attacker.example']],
  ]) {
    assertRefused(await get(port, '/memory-graph', hostLines), label, [400, 421]);
  }
  const http10 = await raw(port, 'GET /memory-graph HTTP/1.0');
  assertRefused(http10, 'HTTP/1.0 request without Host');

  // Host checking does not replace the Origin check.
  const crossOrigin = await get(port, '/memory-graph', [`Host: 127.0.0.1:${port}`, 'Origin: http://rebind.attacker.example']);
  assert.equal(crossOrigin.status, 403);

  // The gesture pointer WebSocket refuses a rebinding host before its session check.
  const upgrade = head => raw(port, ['GET /gesture-pointer?sessionId=none HTTP/1.1', head, 'Connection: Upgrade', 'Upgrade: websocket', 'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='].join('\r\n'));
  assert.match((await upgrade(`Host: rebind.attacker.example:${port}`)).text, /^HTTP\/1\.1 421 /);
  assert.match((await upgrade(`Host: 127.0.0.1:${port}`)).text, /^HTTP\/1\.1 401 /);
} finally {
  await stopAgent();
  await fs.rm(root, { recursive: true, force: true });
}

// The deletion-recovery handler that replaces the agent during a blocked
// startup deletion applies the same policy before readiness, inventory or Cancel.
const recoveryServer = http.createServer();
recoveryServer.listen(0, '127.0.0.1');
await once(recoveryServer, 'listening');
const recoveryPort = recoveryServer.address().port;
let cancels = 0;
const recovered = awaitDeletionCancellation({
  server: recoveryServer,
  startupUnavailable: (_req, res) => { res.writeHead(503); res.end('{}'); },
  allowedOrigins: new Set(['http://127.0.0.1:3001']),
  hostPolicy: createHostPolicy(),
  security: { beforeAction: () => ({ allowed: true }), status: () => ({ securityMarker: true }), publicSummary: () => ({}) },
  manager: { cancel: async () => { cancels += 1; return { ok: true, message: 'Cancelled.' }; } },
  inventory: async () => ({ ok: true, inventoryMarker: 'private inventory' }),
  reason: 'fixture',
  readiness: () => ({ ok: true, instanceId: 'fixture-instance' }),
});
try {
  const attacker = [`Host: rebind.attacker.example:${recoveryPort}`];
  for (const pathname of ['/ready', '/health']) {
    assertRefused(await get(recoveryPort, pathname, attacker), `recovery GET ${pathname} with a rebinding host`);
  }
  for (const action of ['local_data_inventory', 'security_status', 'cancel_local_data_deletion']) {
    const response = await postAction(recoveryPort, action, attacker);
    assertRefused(response, `recovery ${action} with a rebinding host`);
    assert.doesNotMatch(response.body, /inventoryMarker|securityMarker/);
  }
  assert.equal(cancels, 0, 'a rebinding host must not cancel the deletion');
  const loopback = [`Host: 127.0.0.1:${recoveryPort}`];
  assert.match((await get(recoveryPort, '/ready', loopback)).body, /fixture-instance/);
  assert.match((await postAction(recoveryPort, 'local_data_inventory', loopback)).body, /inventoryMarker/);
  assert.equal((await postAction(recoveryPort, 'cancel_local_data_deletion', [`Host: localhost:${recoveryPort}`])).status, 200);
  await recovered;
  assert.equal(cancels, 1);
} finally {
  recoveryServer.closeAllConnections();
  await new Promise(resolve => recoveryServer.close(resolve));
}

console.log('Host header checks passed.');
