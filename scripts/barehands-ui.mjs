// Self-contained, loopback-only Barehands browser gate. No project .env is loaded.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { barehandsAssets } from './barehands-vite.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const assets = process.argv.includes('--assets');
if (process.argv.slice(2).some(arg => arg !== '--assets')) throw new Error('Usage: barehands-ui.mjs [--assets]');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-barehands-ui-'));
let server;
let child;
let timer;
let interrupted = false;
const stop = () => { interrupted = true; child?.kill('SIGTERM'); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  server = await createServer({
    root, configFile: false, envFile: false,
    plugins: [react(), barehandsAssets({ enabled: assets, root })], define: { 'process.env': '{}' },
    cacheDir: path.join(temporary, 'vite-cache'),
    optimizeDeps: { entries: assets ? ['tests/e2e/fixtures/barehands-model.html'] : ['tests/e2e/fixtures/barehands.html', 'tests/e2e/fixtures/gesture-approval.html'] },
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  if (interrupted) throw new Error('Barehands UI validation interrupted.');
  const address = server.httpServer.address();
  const config = path.join(temporary, 'playwright.config.cjs');
  await fs.writeFile(config, `module.exports=${JSON.stringify({
    testDir: path.join(root, 'tests/e2e'), timeout: assets ? 60000 : 30000, workers: 1,
    outputDir: path.join(root, assets ? 'test-results/barehands-assets' : 'test-results/barehands-focused'),
    use: { baseURL: `http://127.0.0.1:${address.port}`, browserName: 'chromium', serviceWorkers: 'block', trace: 'off', screenshot: 'only-on-failure' },
  })};\n`);
  const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'CI'].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
  child = spawn(process.execPath, [path.join(root, 'node_modules/@playwright/test/cli.js'), 'test', assets ? 'barehands-assets.spec.ts' : 'barehands.spec.ts', '--config', config], { cwd: root, env, stdio: 'inherit' });
  timer = setTimeout(() => child.kill('SIGKILL'), 180_000);
  process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)); });
} finally {
  clearTimeout(timer);
  stop();
  await server?.close();
  await fs.rm(temporary, { recursive: true, force: true });
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
