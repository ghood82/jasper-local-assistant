import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once, EventEmitter } from 'node:events';
import net from 'node:net';
import { WebSocket } from 'ws';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTransactionQueue } from '../server/storageTransactions.mjs';
import { trackManagedProcess, terminateManagedProcess } from '../server/managedProcess.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = process.cwd();
const agentEnv = (memoryRoot, extra = {}) => ({
  PATH: process.env.PATH, NODE_ENV: 'test', HOME: path.join(path.dirname(memoryRoot), `${path.basename(memoryRoot)}-home`),
  JASPER_RUNTIME_ROOT: path.join(memoryRoot, 'runtime'),
  JASPER_HOME_INTERCOM_PORT: '0', JASPER_AGENT_PORT: '0',
  JASPER_MEMORY_ROOT: memoryRoot, JASPER_OBSIDIAN_VAULT: memoryRoot,
  JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
  JASPER_SKIP_LOCAL_ENV: '1', JASPER_SKIP_GENERATED_APP_RESTORE: '1',
  JASPER_OB1_MIRROR_MODE: 'off', OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '',
  JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
  ...extra,
});
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-index-shutdown-'));
const agents = [];
function within(promise, ms, message) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })]).finally(() => clearTimeout(timer));
}
async function waitUntil(condition, message) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 15000) throw new Error(message());
    await new Promise(resolve => setTimeout(resolve, 15));
  }
}
function startAgent(label, extra = {}) {
  const memoryRoot = path.join(root, label);
  const child = spawn(process.execPath, ['--import', './scripts/fixtures/agent-shutdown-preload.mjs', 'server/localAgent.mjs'], {
    cwd: repoRoot, env: agentEnv(memoryRoot, extra), stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const state = { child, memoryRoot, output: '', events: [], exited: once(child, 'exit') };
  child.stdout.on('data', chunk => { state.output += chunk; });
  child.stderr.on('data', chunk => { state.output += chunk; });
  child.on('message', event => state.events.push(event.event));
  agents.push(state);
  return state;
}
async function exitResult(state) {
  const [code, signal] = await within(state.exited, 6000, `Agent did not exit: ${state.output}`);
  return { code, signal };
}

try {
  // Draining also waits for work enqueued on another key by an active write.
  const queue = createTransactionQueue();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let done = false;
  const write = queue.run('index', async () => { await gate; await queue.run('derived', async () => { done = true; }); });
  let drained = false;
  const drain = queue.drain().then(() => { drained = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false);
  release();
  await Promise.all([write, drain]);
  assert.equal(done, true);

  const { stdout } = await execFileAsync(process.execPath, ['server/localAgent.mjs'], {
    cwd: repoRoot, timeout: 30000, maxBuffer: 1024 * 1024,
    env: agentEnv(path.join(root, 'concurrency'), { JASPER_LOCAL_AGENT_SELF_TEST: 'index-concurrency' }),
  });
  const payload = JSON.parse(stdout.slice(stdout.indexOf('{')));
  assert.equal(payload.savedTodos, payload.expectedTodos);
  assert.equal(payload.savedReminders, payload.expectedReminders);
  assert.equal(payload.ok, true);

  const startup = startAgent('startup', { JASPER_SHUTDOWN_FIXTURE: 'startup', JASPER_SKIP_GENERATED_APP_RESTORE: '0' });
  await waitUntil(() => startup.events.includes('startup-await'), () => `Startup fixture did not pause: ${startup.output}`);
  assert.match(startup.output, /shutdown handlers armed/);
  startup.child.kill('SIGTERM');
  assert.deepEqual(await exitResult(startup), { code: 0, signal: null });
  assert.match(startup.output, /Storage transactions drained/);

  if (process.platform !== 'win32') {
    for (const mode of ['ui-startup', 'ui-leader-first']) {
      const ui = startAgent(mode, { JASPER_SHUTDOWN_FIXTURE: mode, JASPER_AUTOSTART_UI: '1', JASPER_UI_PORT: '3099' });
      let record;
      const start = Date.now();
      while (!record) {
        record = await fs.readFile(path.join(ui.memoryRoot, 'runtime', 'ui-fixture.json'), 'utf8').then(JSON.parse, () => null);
        if (Date.now() - start > 15000) throw new Error(`Managed UI fixture did not spawn: ${ui.output}`);
        if (!record) await new Promise(resolve => setTimeout(resolve, 15));
      }
      if (mode === 'ui-leader-first') {
        await within((async () => {
          while (await execFileAsync('ps', ['-p', String(record.pid), '-o', 'stat=']).then(value => Boolean(value.stdout.trim() && !value.stdout.trim().startsWith('Z')), () => false)) await new Promise(resolve => setTimeout(resolve, 25));
        })(), 3000, 'Managed leader must exit before shutdown');
        const probe = net.connect(record.port, '127.0.0.1');
        await once(probe, 'connect'); probe.destroy();
      }
      ui.child.kill('SIGTERM');
      assert.deepEqual(await exitResult(ui), { code: 0, signal: null }, ui.output);
      const status = await execFileAsync('ps', ['-p', String(record.descendant), '-o', 'stat=']).then(value => value.stdout.trim(), () => '');
      assert(!status || status.startsWith('Z'), 'Agent startup shutdown must terminate its managed UI descendant');
    }
  }

  const transaction = startAgent('transaction', { JASPER_SHUTDOWN_FIXTURE: 'transaction-websocket' });
  await waitUntil(() => /JASPER Local Agent listening on http:\/\/127.0.0.1:\d+/.test(transaction.output), () => transaction.output);
  const port = transaction.output.match(/JASPER Local Agent listening on http:\/\/127.0.0.1:(\d+)/)[1];
  const startGesture = await fetch(`http://127.0.0.1:${port}/action`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001' },
    body: JSON.stringify({ action: 'start_gesture_control', args: { mode: 'in_app', confirmed: true } }),
  }).then(response => response.json());
  assert.equal(startGesture.ok, true);
  await waitUntil(() => transaction.events.includes('gesture-promoted'), () => 'Fixture did not promote the owned synthetic gesture session');
  const ws = new WebSocket(`ws://127.0.0.1:${port}/gesture-pointer?sessionId=${startGesture.gestureControl.sessionId}`, { origin: 'http://127.0.0.1:3001' });
  await within(once(ws, 'open'), 5000, 'Synthetic gesture WebSocket did not open');
  const socketClosed = once(ws, 'close');
  const slowClient = net.connect(Number(port), '127.0.0.1');
  await once(slowClient, 'connect');
  slowClient.on('error', () => {});
  slowClient.write('POST /action HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{');
  const slowClosed = once(slowClient, 'close');
  const action = fetch(`http://127.0.0.1:${port}/action`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3001' },
    body: JSON.stringify({ action: 'add_todo', args: { title: 'Drain preserves the complete record' } }),
    signal: AbortSignal.timeout(10000),
  }).then(response => response.json());
  // Attach rejection handling immediately while waiting for the deliberate pause.
  const actionResult = action.then(value => ({ value }), error => ({ error }));
  await waitUntil(() => transaction.events.includes('transaction-await'), () => `Transaction did not pause: ${transaction.output}`);
  transaction.child.kill('SIGTERM');
  const result = await actionResult;
  // The slow client's connection grace can close this response too, but the
  // accepted handler and its derived write must still finish before exit.
  if (!result.error) assert.equal(result.value.ok, true);
  await within(socketClosed, 5000, 'Shutdown must terminate the upgraded gesture socket');
  await within(slowClosed, 5000, 'Shutdown must close a stalled request body');
  assert.deepEqual(await exitResult(transaction), { code: 0, signal: null }, transaction.output);
  const todos = JSON.parse(await fs.readFile(path.join(transaction.memoryRoot, '.jasper', 'todos.json'), 'utf8'));
  assert.equal(todos.length, 1);
  if (result.value) assert.equal(todos[0].id, result.value.todo.id);
  assert((await fs.readFile(todos[0].path, 'utf8')).includes('Drain preserves'));
  assert.equal((await fs.readdir(transaction.memoryRoot, { recursive: true })).filter(name => name.endsWith('.tmp')).length, 0);
  assert.match(transaction.output, /Storage transactions drained/);

  const blockedFlush = startAgent('blocked-flush', { JASPER_SHUTDOWN_FIXTURE: 'blocked-flush' });
  await waitUntil(() => blockedFlush.output.includes('Local Agent listening'), () => blockedFlush.output);
  const flushStarted = Date.now();
  blockedFlush.child.kill('SIGTERM');
  assert.deepEqual(await exitResult(blockedFlush), { code: 0, signal: null });
  assert(blockedFlush.events.includes('flush-blocked'));
  assert(Date.now() - flushStarted >= 1900);
  assert.doesNotMatch(blockedFlush.output, /drain timed out/);

  const stopRejected = startAgent('stop-reject', { JASPER_SHUTDOWN_FIXTURE: 'stop-reject' });
  await waitUntil(() => stopRejected.output.includes('Local Agent listening'), () => stopRejected.output);
  stopRejected.child.kill('SIGTERM');
  assert.deepEqual(await exitResult(stopRejected), { code: 75, signal: null }, stopRejected.output);
  assert.match(stopRejected.output, /Shutdown cleanup failed; exit 75/);

  const rejected = startAgent('rejection');
  await waitUntil(() => rejected.output.includes('Local Agent listening'), () => rejected.output);
  rejected.child.send({ event: 'reject' });
  assert.deepEqual(await exitResult(rejected), { code: 1, signal: null });
  assert.match(rejected.output, /shutting down \(unhandledRejection\)/);

  if (process.platform !== 'win32') {
    const wrapper = spawn(process.execPath, ['-e', "const {spawn}=require('node:child_process');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)"], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    trackManagedProcess(wrapper, { detached: true });
    let output = '';
    wrapper.stdout.on('data', value => { output += value; });
    const exited = once(wrapper, 'exit');
    try {
      await waitUntil(() => /^\d+/.test(output), () => 'Managed process fixture did not start');
      const descendantPid = Number(output.trim());
      await terminateManagedProcess(wrapper);
      await within(exited, 5000, 'Managed wrapper did not stop');
      let running = true;
      for (let attempt = 0; running && attempt < 30; attempt++) {
        const status = await execFileAsync('ps', ['-p', String(descendantPid), '-o', 'stat=']).then(value => value.stdout.trim(), () => '');
        running = Boolean(status && !status.startsWith('Z'));
        if (running) await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(running, false, 'Managed process-group teardown must also stop the Vite-like descendant');
    } finally { await terminateManagedProcess(wrapper); }
  }
  const staleChild = new EventEmitter();
  Object.assign(staleChild, { pid: process.pid, killed: false, exitCode: 0, signalCode: null, kill: () => { throw new Error('Must not signal an exited child'); } });
  trackManagedProcess(staleChild, { detached: true });
  const originalKill = process.kill;
  process.kill = () => { throw new Error('Must not signal a stale process group'); };
  try { await terminateManagedProcess(staleChild); } finally { process.kill = originalKill; }
  let signalled = 0;
  const attachedChild = Object.assign(new EventEmitter(), { pid: process.pid, killed: false, exitCode: null, signalCode: null, kill: signal => { signalled++; attachedChild.signalCode = signal; queueMicrotask(() => attachedChild.emit('exit', null, signal)); } });
  process.kill = () => { throw new Error('Untracked child must never signal a process group'); };
  try { const first = terminateManagedProcess(attachedChild); assert.equal(terminateManagedProcess(attachedChild), first); await first; } finally { process.kill = originalKill; }
  assert.equal(signalled, 1);

  console.log('Index concurrency, derived-write drain, startup signal, in-flight HTTP mutation, unhandled rejection and managed descendant shutdown passed.');
} finally {
  for (const state of agents) {
    if (state.child.exitCode === null && state.child.signalCode === null) {
      state.child.kill('SIGKILL');
      await within(state.exited, 5000, 'Fixture process cleanup timed out');
    }
  }
  await fs.rm(root, { recursive: true, force: true });
}
