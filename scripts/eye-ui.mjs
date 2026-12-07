// Self-contained Eye browser gate. Explicit software GL applies only to this
// disposable Chromium test profile, never the desktop app. No .env is loaded.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-eye-ui-'));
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
    cacheDir: path.join(temporary, 'node_modules', '.vite'),
    optimizeDeps: { entries: ['tests/e2e/fixtures/eye.html', 'index.html'], include: ['three', 'three/examples/jsm/postprocessing/EffectComposer.js', 'three/examples/jsm/postprocessing/RenderPass.js', 'three/examples/jsm/postprocessing/UnrealBloomPass.js'] },
    server: { host: '127.0.0.1', port: 0 },
  });
  await server.listen();
  if (interrupted) throw new Error('Eye UI validation interrupted.');
  const address = server.httpServer.address();
  const config = path.join(temporary, 'playwright.config.cjs');
  await fs.writeFile(config, `module.exports=${JSON.stringify({
    // Fresh per-case software-GL processes add measured launch/shader overhead.
    // Bound the whole harness separately; each case still has 30 seconds.
    testDir: path.join(root, 'tests/e2e'), timeout: 30000, globalTimeout: 300000, workers: 1, reporter: 'line',
    outputDir: path.join(root, 'test-results/eye-focused'),
    use: { baseURL: `http://127.0.0.1:${address.port}`, browserName: 'chromium', launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] }, serviceWorkers: 'block', trace: 'off', screenshot: 'only-on-failure' },
  })};\n`);
  const env = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'CI'].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
  child = spawn(process.execPath, [path.join(root, 'node_modules/@playwright/test/cli.js'), 'test', 'eye.spec.ts', '--config', config], { cwd: root, env, stdio: 'inherit' });
  // Let Playwright report its own bounded failure before enforcing the outer
  // process ceiling; the prior simultaneous kill hid the failing case details.
  timer = setTimeout(() => child.kill('SIGKILL'), 330_000);
  process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)); });
} finally {
  clearTimeout(timer);
  stop();
  await server?.close();
  await fs.rm(temporary, { recursive: true, force: true });
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
