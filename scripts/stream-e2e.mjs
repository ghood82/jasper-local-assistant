import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.JASPER_STREAM_FIXTURE_PRELOAD === '1') {
  const fetchOriginal = globalThis.fetch;
  if (process.env.JASPER_STREAM_FIXTURE_MUTATION === 'filter') registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (!url.endsWith('/server/streamCohost/filter.mjs')) return loaded;
      const source = String(loaded.source);
      const target = 'const { hold, flags } = contentFlags(event.text);';
      assert(source.includes(target), 'filter mutation target exists');
      return { ...loaded, source: source.replace(target, 'const hold = null, flags = [];') };
    },
  });
  globalThis.fetch = (input, options) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input);
    if (url.hostname !== '127.0.0.1') {
      process.send?.({ type: 'external', url: url.origin });
      throw new Error('Fixture blocks external provider traffic');
    }
    return fetchOriginal(input, options);
  };
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const value = args[0];
    const options = Array.isArray(value) ? value[0] : value;
    const host = typeof options === 'object' ? options.host : args[1];
    if (host && host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
      process.send?.({ type: 'external', url: String(host) });
      throw new Error('Fixture blocks external sockets');
    }
    return connect.apply(this, args);
  };
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (event, ...args) {
    if (event === 'request' && args[0].url === '/action') process.send?.({ type: 'tool_request' });
    return emit.call(this, event, ...args);
  };
  const now = Date.now.bind(Date);
  let offset = 0;
  Date.now = () => now() + offset;
  process.on('message', message => {
    if (message.type === 'advance') { offset += message.ms; process.send?.({ type: 'advanced' }); }
  });
}

// `dashboardOrigins` admits a test dashboard page, which then needs `dashboardKey`, as the desktop app's own dashboard would.
export async function startStreamFixtureAgent({ dashboardOrigins = [] } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-stream-e2e-'));
  const modelCalls = [], external = [];
  let toolRequests = 0, holdModel = false;
  const pending = [];
  const model = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    modelCalls.push(body);
    const judge = body.messages[0]?.content.startsWith('You check one live stream chat comment');
    const answer = () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: judge ? 'SAFE' : 'The next round starts soon. Thanks for joining!' }, finish_reason: 'stop' }] }));
    };
    if (holdModel) pending.push(answer); else answer();
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const dashboardKey = crypto.randomBytes(32).toString('base64url');
  const authoritySource = await fs.readFile('server/security/dashboardAuthority.mjs', 'utf8');
  assert.match(authoritySource, /export function readDashboardCapabilityFromLauncher/);
  const child = spawn(process.execPath, ['--import', fileURLToPath(import.meta.url), 'server/localAgent.mjs'], {
    cwd: process.cwd(), env: {
      PATH: process.env.PATH, HOME: root, NODE_ENV: 'test', JASPER_STREAM_FIXTURE_PRELOAD: '1',
      JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_AGENT_PORT: '0',
      JASPER_STREAM_FIXTURE_MUTATION: process.env.JASPER_STREAM_FIXTURE_MUTATION || '',
      JASPER_HOME_INTERCOM_PORT: '0', JASPER_APP_CONFIG_DIR: path.join(root, 'config'),
      JASPER_RUNTIME_ROOT: path.join(root, 'runtime'), JASPER_MEMORY_ROOT: path.join(root, 'vault'),
      JASPER_OBSIDIAN_VAULT: path.join(root, 'vault'), JASPER_SKIP_GENERATED_APP_RESTORE: '1',
      JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
      JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0', JASPER_DASHBOARD_CAPABILITY_FD: '3',
      JASPER_ALLOWED_ORIGINS: dashboardOrigins.join(','),
    }, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'ipc'],
  });
  child.stdio[3].end(dashboardKey);
  child.on('message', message => {
    if (message.type === 'tool_request') toolRequests += 1;
    if (message.type === 'external') external.push(message.url);
  });
  let proxy;
  const sockets = new Set();
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const close = async () => {
    for (const answer of pending.splice(0)) answer();
    for (const socket of sockets) socket.destroy();
    if (proxy) await new Promise(resolve => proxy.close(resolve));
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited.finally(() => clearTimeout(timer));
    }
    model.closeAllConnections();
    await new Promise(resolve => model.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  };
  try {
    const deadline = Date.now() + 25000;
    while (!/Local Agent listening on http:\/\/127\.0\.0\.1:\d+/.test(output)) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Fixture agent startup failed: ${output.slice(-2000)}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const url = output.match(/Local Agent listening on (http:\/\/127\.0\.0\.1:\d+)/)[1];
    proxy = net.createServer(socket => {
      const upstream = net.connect(Number(new URL(url).port), '127.0.0.1');
      sockets.add(socket); sockets.add(upstream);
      socket.on('error', () => upstream.destroy()); upstream.on('error', () => socket.destroy());
      socket.on('close', () => { sockets.delete(socket); upstream.destroy(); });
      upstream.on('close', () => { sockets.delete(upstream); socket.destroy(); });
      socket.pipe(upstream).pipe(socket);
    });
    await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const headers = { Origin: 'http://127.0.0.1:3001', 'Content-Type': 'application/json', 'X-Jasper-Dashboard': dashboardKey };
    async function post(route, body) {
      const response = await fetch(`${url}${route}`, { method: 'POST', headers, body: JSON.stringify(body) });
      return { http: response.status, ...await response.json() };
    }
    const routesPath = path.join(root, 'runtime', '.jasper-autonomy', 'model-routes.json');
    await fs.writeFile(routesPath, JSON.stringify({ routes: { streamChat: { provider: 'ollama', model: 'fixture', baseUrl: `http://127.0.0.1:${model.address().port}/v1` } } }));
    return {
      url, root, modelCalls, external, close, dashboardKey,
      bridgeUrl: `http://127.0.0.1:${proxy.address().port}`,
      dropBridge: () => { for (const socket of sockets) socket.destroy(); },
      status: async () => (await fetch(`${url}/stream/status`)).json(),
      control: (action, args = {}) => post('/stream/control', { action, ...args }),
      action: (action, args = {}) => post('/action', { action, args }),
      toolRequests: () => toolRequests,
      holdModel: value => { holdModel = value; if (!value) for (const answer of pending.splice(0)) answer(); },
      advance: ms => new Promise(resolve => {
        const listener = message => { if (message.type === 'advanced') { child.off('message', listener); resolve(); } };
        child.on('message', listener); child.send({ type: 'advance', ms });
      }),
    };
  } catch (error) { await close(); throw error; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const agent = await startStreamFixtureAgent();
  try { assert.equal((await agent.status()).ok, true, 'real agent mounts stream status'); console.log('Real stream agent harness passed (simulated loopback model only)'); }
  finally { await agent.close(); }
}
