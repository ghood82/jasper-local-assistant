// Reproducible loopback-only Gmail UI gate; never load project config or .env.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-gmail-ui-'));
let server, child, timer;
let interrupted = false;
const stop = () => { interrupted = true; child?.kill('SIGTERM'); };
process.once('SIGINT', stop); process.once('SIGTERM', stop);
try {
  const reservation = net.createServer();
  await new Promise((resolve, reject) => { reservation.once('error', reject); reservation.listen(0, '127.0.0.1', resolve); });
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  server = await createServer({
    root, configFile: false, envFile: false, plugins: [react()], define: { 'process.env': '{}' },
    cacheDir: path.join(temporary, 'vite-cache'), optimizeDeps: { entries: ['tests/e2e/fixtures/gmail-lifecycle.html'] },
    server: { host: '127.0.0.1', port, strictPort: true },
  });
  await server.listen();
  if (interrupted) throw new Error('Gmail UI validation interrupted.');
  const config = path.join(temporary, 'playwright.config.cjs');
  await fs.writeFile(config, `module.exports=${JSON.stringify({
    testDir: path.join(root, 'tests/e2e'), timeout: 30000, workers: 1,
    outputDir: path.join(root, 'test-results/gmail-lifecycle'),
    use: { baseURL: `http://127.0.0.1:${port}`, browserName: 'chromium', serviceWorkers: 'block', screenshot: 'only-on-failure' },
  })};\n`);
  const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'CI'].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
  child = spawn(process.execPath, [path.join(root, 'node_modules/@playwright/test/cli.js'), 'test', 'gmail-lifecycle.spec.ts', '--config', config], { cwd: root, env, stdio: 'inherit' });
  timer = setTimeout(() => child.kill('SIGKILL'), 180000);
  process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)); });
} finally {
  clearTimeout(timer); stop(); await server?.close();
  await fs.rm(temporary, { recursive: true, force: true });
  process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
}
