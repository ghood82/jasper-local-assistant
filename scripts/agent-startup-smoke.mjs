import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-agent-startup-')));
const failures = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function check(name, run) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}: ${error.message.split('\n')[0]}`);
  }
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

function agentEnv(label, extra) {
  const vault = path.join(root, `${label}-vault`);
  return {
    PATH: process.env.PATH, NODE_ENV: 'test', HOME: path.join(root, `${label}-home`),
    JASPER_RUNTIME_ROOT: path.join(root, `${label}-runtime`), JASPER_HOME_INTERCOM_PORT: '0',
    JASPER_MEMORY_ROOT: vault, JASPER_OBSIDIAN_VAULT: vault, JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
    JASPER_SKIP_LOCAL_ENV: '1', JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off',
    OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '', JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
    ...extra,
  };
}

function startAgent(env) {
  const child = spawn(process.execPath, ['server/localAgent.mjs'], { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const state = { child, output: '', exited: once(child, 'exit') };
  child.stdout.on('data', chunk => { state.output += chunk; });
  child.stderr.on('data', chunk => { state.output += chunk; });
  return state;
}

async function stopAgent(state) {
  if (state.child.exitCode !== null || state.child.signalCode !== null) return;
  state.child.kill('SIGTERM');
  await Promise.race([state.exited, sleep(8000)]);
  if (state.child.exitCode === null && state.child.signalCode === null) state.child.kill('SIGKILL');
}

const portLines = output => output.split('\n').filter(line => /already in use/i.test(line));
const hasStackTrace = output => /^\s+at /m.test(output) || /Error: listen EADDRINUSE/.test(output);

await check('an occupied agent port gives one friendly line and exit 1 when unsupervised, leaving the other listener alone', async () => {
  const holder = net.createServer(socket => socket.end());
  const port = await listen(holder);
  try {
    const agent = startAgent(agentEnv('unsupervised', { JASPER_AGENT_PORT: String(port) }));
    const [code] = await Promise.race([agent.exited, sleep(20000).then(() => { throw new Error(`agent did not exit:\n${agent.output}`); })]);
    assert.equal(code, 1, `exit code (output: ${agent.output.trim()})`);
    assert.equal(portLines(agent.output).length, 1, `one port-in-use line:\n${agent.output}`);
    assert.match(portLines(agent.output)[0], new RegExp(`127\\.0\\.0\\.1:${port}`));
    assert.equal(hasStackTrace(agent.output), false, `no stack trace:\n${agent.output}`);
    assert.equal(holder.listening, true, 'the other listener is still serving');
  } finally { holder.close(); }
});

await check('a supervised agent waits for an occupied port instead of exiting into a restart loop', async () => {
  const holder = net.createServer(socket => socket.end());
  const port = await listen(holder);
  const agent = startAgent(agentEnv('supervised', { JASPER_AGENT_PORT: String(port), JASPER_AGENT_SUPERVISED: '1' }));
  try {
    const started = Date.now();
    while (!portLines(agent.output).length) {
      if (agent.child.exitCode !== null || Date.now() - started > 20000) throw new Error(`no port-in-use line:\n${agent.output}`);
      await sleep(50);
    }
    await sleep(2500);
    assert.equal(agent.child.exitCode, null, `still running while the port is taken:\n${agent.output}`);
    assert.equal(portLines(agent.output).length, 1, `logged once while retrying:\n${agent.output}`);
    assert.equal(hasStackTrace(agent.output), false);
    holder.close();
    const freed = Date.now();
    while (!agent.output.includes('Local Agent listening')) {
      if (agent.child.exitCode !== null || Date.now() - freed > 30000) throw new Error(`agent did not take the freed port:\n${agent.output}`);
      await sleep(100);
    }
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(health.status, 200);
  } finally {
    holder.close();
    await stopAgent(agent);
  }
});

const checkout = path.join(root, 'checkout');
const fakeBin = path.join(root, 'bin');
const invocations = path.join(root, 'invocations.log');
const wrapperEnv = extra => ({ PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`, HOME: path.join(root, 'wrapper-home'), ...extra });
await fs.mkdir(checkout, { recursive: true });
await fs.mkdir(fakeBin, { recursive: true });
await fs.writeFile(path.join(checkout, 'package.json'), '{"name":"fixture","version":"0.1.0"}\n');
const git = args => execFileSync('git', ['-C', checkout, ...args], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'ignore' });
git(['init', '-q']);
git(['add', 'package.json']);
git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'fixture']);
// Stand-ins record what the wrapper starts. npm lingers so a sibling agent spawn is recorded before the wrapper stops both.
await fs.writeFile(path.join(fakeBin, 'npm'), `#!/bin/sh\necho "npm $*" >> '${invocations}'\nsleep 0.5\n`, { mode: 0o755 });
await fs.writeFile(path.join(fakeBin, 'node'), `#!/bin/sh\necho "node $*" >> '${invocations}'\n`, { mode: 0o755 });
const checkoutBuild = JSON.parse(execFileSync(process.execPath, ['-e', `process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(repoRoot, 'desktop', 'releaseIdentity.cjs'))}).sourceIdentity(process.cwd())))`], {
  cwd: checkout, env: wrapperEnv({}), encoding: 'utf8',
}));
const staleBuild = { ...checkoutBuild, sourceCommit: 'b'.repeat(40), dirty: true };

const fakeAgent = { build: checkoutBuild, requests: [] };
const fakeAgentServer = http.createServer((req, res) => {
  fakeAgent.requests.push(`${req.method} ${req.url}`);
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'JASPER Local Agent', build: fakeAgent.build, clientKeyRequired: fakeAgent.clientKeyRequired }));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end('{"ok":false,"message":"Not found."}');
});
const fakePort = await listen(fakeAgentServer);

async function runWrapper(url, extra = {}) {
  await fs.rm(invocations, { force: true });
  fakeAgent.requests = [];
  const child = spawn(process.execPath, [path.join(repoRoot, 'scripts', 'dev-with-agent.mjs'), '--port', '5299'], {
    cwd: checkout, env: wrapperEnv({ JASPER_LOCAL_AGENT_URL: url, ...extra }), stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.end();
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const [code] = await Promise.race([once(child, 'exit'), sleep(20000).then(() => { child.kill('SIGKILL'); throw new Error(`wrapper hung:\n${output}`); })]);
  await sleep(100);
  const ran = (await fs.readFile(invocations, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
  return { code, output, ran, requests: [...fakeAgent.requests] };
}

try {
  await check('dev directs the user to the launcher that owns a keyed helper', async () => {
    fakeAgent.clientKeyRequired = true;
    const run = await runWrapper(`http://127.0.0.1:${fakePort}`, { JASPER_ACCEPT_RUNNING_AGENT: '1' });
    assert.equal(run.code, 2);
    assert.deepEqual(run.ran, []);
    assert.match(run.output, /belongs to another launch/);
    fakeAgent.clientKeyRequired = false;
  });
  for (const form of ['', '/', '/health', '/health/']) {
    await check(`dev reuses a matching agent when JASPER_LOCAL_AGENT_URL is the base${form ? ` with "${form}"` : ''}`, async () => {
      fakeAgent.build = checkoutBuild;
      const run = await runWrapper(`http://127.0.0.1:${fakePort}${form}`);
      assert.deepEqual(run.ran, ['npm run dev:vite -- --port 5299'], `only the UI starts:\n${run.output}`);
      assert.equal(run.code, 0, run.output);
      assert.deepEqual(run.requests, ['GET /health']);
    });
  }

  await check('dev starts its own agent when nothing answers (positive control for the spawn check)', async () => {
    const probe = net.createServer();
    const closedPort = await listen(probe);
    probe.close();
    await once(probe, 'close');
    const run = await runWrapper(`http://127.0.0.1:${closedPort}`);
    assert.ok(run.ran.includes('node server/localAgent.mjs'), `the agent is spawned:\n${run.ran.join('\n')}`);
  });

  await check('dev refuses a running agent from another build without a terminal and never touches it', async () => {
    fakeAgent.build = staleBuild;
    const run = await runWrapper(`http://127.0.0.1:${fakePort}`);
    assert.equal(run.code, 2, run.output);
    assert.deepEqual(run.ran, [], `neither the UI nor a second agent starts:\n${run.output}`);
    assert.match(run.output, /bbbbbbbbbbbb with local changes/, 'names the running build');
    assert.match(run.output, new RegExp(`${checkoutBuild.sourceCommit.slice(0, 12)}`), 'names the expected build');
    assert.match(run.output, /JASPER_ACCEPT_RUNNING_AGENT=1/);
    assert.match(run.output, /will not stop or restart it/);
    assert.deepEqual(run.requests, ['GET /health'], 'only the health check reached the running agent');
    assert.equal(fakeAgentServer.listening, true);
  });

  await check('dev refuses an answering service that reports no Jasper build', async () => {
    fakeAgent.build = null;
    const run = await runWrapper(`http://127.0.0.1:${fakePort}/health`);
    assert.equal(run.code, 2, run.output);
    assert.deepEqual(run.ran, []);
    assert.match(run.output, /unknown \(no build identity\)/);
  });

  await check('JASPER_ACCEPT_RUNNING_AGENT=1 starts only the UI against a different build', async () => {
    fakeAgent.build = staleBuild;
    const run = await runWrapper(`http://127.0.0.1:${fakePort}`, { JASPER_ACCEPT_RUNNING_AGENT: '1' });
    assert.equal(run.code, 0, run.output);
    assert.deepEqual(run.ran, ['npm run dev:vite -- --port 5299']);
    assert.match(run.output, /bbbbbbbbbbbb/);
  });
} finally {
  fakeAgentServer.close();
  await fs.rm(root, { recursive: true, force: true });
}

if (failures.length) {
  console.error(`Agent startup smoke failed: ${failures.length} check(s).`);
  process.exit(1);
}
console.log('Agent startup smoke passed: friendly port-in-use exit, supervised wait without a restart loop, agent URL forms normalized, build mismatch refused without touching the running agent.');
