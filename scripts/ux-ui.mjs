// Self-contained, loopback-only UX browser gate. No project .env is loaded.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-ux-ui-'));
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
    plugins: [react()], define: { 'process.env': '{}' },
    cacheDir: path.join(temporary, 'vite-cache'),
    optimizeDeps: { entries: ['tests/e2e/fixtures/ux-lifecycle.html', 'tests/e2e/fixtures/notifications.html', 'index.html'] },
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  if (interrupted) throw new Error('UX UI validation interrupted.');
  const address = server.httpServer.address();
  const config = path.join(temporary, 'playwright.config.cjs');
  await fs.writeFile(config, `module.exports=${JSON.stringify({
    testDir: path.join(root, 'tests/e2e'), timeout: 30000, workers: 1, forbidOnly: Boolean(process.env.CI),
    outputDir: path.join(root, 'test-results/ux-focused'),
    use: { baseURL: `http://127.0.0.1:${address.port}`, browserName: 'chromium', serviceWorkers: 'block', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  })};\n`);
  const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'CI'].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
  child = spawn(process.execPath, [path.join(root, 'node_modules/@playwright/test/cli.js'), 'test', 'ux-lifecycle.spec.ts', 'notifications.spec.ts', 'transcript-panel.spec.ts', 'admin-controls-permissions.spec.ts', 'desktop-controls.spec.ts', '--config', config], { cwd: root, env, stdio: 'inherit' });
  timer = setTimeout(() => { console.error('UX browser validation exceeded 600 seconds.'); child.kill('SIGKILL'); }, 600_000);
  process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)); });
} finally {
  clearTimeout(timer);
  stop();
  await server?.close();
  await fs.rm(temporary, { recursive: true, force: true });
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
