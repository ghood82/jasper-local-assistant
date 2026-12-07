import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once, EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { launchBarehands } = require('../desktop/barehandsLauncher.cjs');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-helper-launch-'));
let owned;
try {
  await fs.mkdir(path.join(root, 'vendor/barehands'), { recursive: true });
  await fs.copyFile('vendor/barehands/server.py', path.join(root, 'vendor/barehands/server.py'));
  const runtimeRoot = path.join(root, 'profile/barehands-evaluation');
  const launch = await launchBarehands({ appRoot: root, runtimeRoot, uiOrigin: 'http://127.0.0.1:43194', onChild: child => { owned = child; } });
  assert(launch.runtime.apiUrl.startsWith('http://127.0.0.1:'));
  const config = JSON.parse(await fs.readFile(path.join(runtimeRoot, 'config.json')));
  assert.equal(config.port, 0, 'child binds its own ephemeral port');
  assert.equal(config.orbs[1].path, path.join(runtimeRoot, 'notes'));
  assert(!config.orbs.some(orb => orb.path === path.join(root, 'profile/storage')));
  assert.equal((await fetch(launch.runtime.apiUrl + '/state')).status, 403);
  assert.equal((await fetch(launch.runtime.apiUrl + '/state', { headers: { Authorization: 'Bearer ' + launch.runtime.token } })).status, 200);
  const exited = once(owned, 'exit'); owned.kill('SIGTERM'); await exited; owned = null;
  await assert.rejects(launchBarehands({ appRoot: root, runtimeRoot, uiOrigin: 'http://127.0.0.1:43194', shouldStop: () => true }), /shutting down/);
  for (const scenario of ['wrongNonce', 'timeout', 'exit', 'quit']) {
    let fake; let quitting = false;
    const spawnChild = (binary, args, options) => {
      assert.equal(binary, '/usr/bin/python3'); assert.equal(options.env.PATH, undefined);
      fake = new EventEmitter(); Object.assign(fake, { exitCode: null, killed: false, stdout: new PassThrough(), stderr: new PassThrough() });
      fake.kill = () => { fake.killed = true; fake.exitCode = 0; fake.emit('exit'); };
      queueMicrotask(() => {
        if (scenario === 'timeout') return;
        if (scenario === 'exit') { fake.exitCode = 1; fake.emit('exit'); return; }
        if (scenario === 'quit') quitting = true;
        fake.stdout.write(JSON.stringify({ type: 'jasper-barehands-ready', port: 43199, nonce: scenario === 'wrongNonce' ? 'wrong' : options.env.JASPER_BAREHANDS_READY_NONCE }) + '\n');
      });
      return fake;
    };
    await assert.rejects(launchBarehands({ appRoot: root, runtimeRoot, uiOrigin: 'http://127.0.0.1:43194', spawnChild, timeoutMs: 20, shouldStop: () => quitting }));
    assert(fake.killed || fake.exitCode !== null, 'failed or late-quit launch releases owned child');
  }
} finally {
  if (owned?.exitCode === null) { const exited = once(owned, 'exit'); owned.kill('SIGTERM'); await exited; }
  await fs.rm(root, { recursive: true, force: true });
}
console.log('Barehands actual disposable helper bind/nonce/auth and synthetic launch failures passed.');
