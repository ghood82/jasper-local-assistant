import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

const projectRoot = path.resolve(import.meta.dirname, '..');
const source = await fs.readFile(new URL('./camera-local-attempt.mjs', import.meta.url), 'utf8');
const start = source.indexOf('server = await createServer({');
const end = source.indexOf('\n  const appOrigin =', start);
assert.ok(start >= 0 && end > start, 'exercise the camera harness actual Vite startup');
const startServer = new Function('createServer', 'react', 'path', 'root', 'temporary', `return (async () => { let server; ${source.slice(start, end)} return server; })();`);
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-camera-env-fixture-'));
let server;
try {
  const root = path.join(temporary, 'fixture');
  await fs.mkdir(root);
  await fs.symlink(path.join(projectRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  await fs.writeFile(path.join(root, 'vite.config.ts'), 'throw new Error("fixture-config-was-loaded"); export default {};\n');
  await fs.writeFile(path.join(root, '.env'), 'VITE_CAMERA_FIXTURE_SECRET=fixture-env-must-not-load\n');
  await fs.writeFile(path.join(root, 'index.html'), '<script type="module" src="/probe.js"></script>');
  await fs.writeFile(path.join(root, 'probe.js'), 'globalThis.cameraEnvProbe = [import.meta.env.VITE_CAMERA_FIXTURE_SECRET, process.env.VITE_CAMERA_FIXTURE_SECRET];');
  await assert.doesNotReject(async () => { server = await startServer(createServer, react, path, root, temporary); }, 'camera harness must not load even a fixture project configuration');
  const response = await fetch(`http://127.0.0.1:${server.httpServer.address().port}/probe.js`);
  assert.equal(response.status, 200);
  const code = await response.text();
  assert.doesNotMatch(code, /fixture-env-must-not-load/, 'fixture .env is never exposed to the browser');
  assert.equal(server.config.env.VITE_CAMERA_FIXTURE_SECRET, undefined, 'fixture .env is not loaded at all');
  assert.equal(server.config.configFile, undefined);
  console.log('Camera local-attempt isolation smoke passed: config trap untouched, fixture env absent, loopback module served; no browser or media used.');
} finally {
  await server?.close();
  await fs.rm(temporary, { recursive: true, force: true });
}
