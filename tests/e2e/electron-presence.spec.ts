import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { desktopTestGitEnv } from '../../scripts/desktop-test-env.cjs';

test('Electron launches Presence and can return to the classic shell', async () => {
  test.setTimeout(90_000);
  if (process.platform === 'linux' && !process.env.DISPLAY) throw new Error('Electron Presence requires DISPLAY. Run under xvfb-run in Linux CI.');
  const fixtureRoot = await mkdtemp(path.join(os.tmpdir(), 'jasper-electron-presence-'));
  const inherited = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'USER', 'SHELL', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []));
  let electronApp: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    electronApp = await electron.launch({
      executablePath: process.env.JASPER_ELECTRON_EXECUTABLE || undefined,
      args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'tests/e2e/fixtures/electron-presence-main.cjs'],
      cwd: process.cwd(),
      env: desktopTestGitEnv({
        ...inherited,
        HOME: fixtureRoot, TMPDIR: fixtureRoot,
        JASPER_ALPHA_USER_DATA_DIR: path.join(fixtureRoot, 'profile'),
        JASPER_ALPHA_LOGS_DIR: path.join(fixtureRoot, 'logs'),
        JASPER_TEST_EXIT_RECEIPT: path.join(fixtureRoot, 'helper-exit.json'),
        JASPER_AGENT_PORT: '0',
        JASPER_ALPHA_UI_PORT: '0',
        JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
      }),
    });

    const lockedElectron = JSON.parse(await readFile('package-lock.json', 'utf8')).packages['node_modules/electron'].version;
    expect(await electronApp.evaluate(() => process.versions.electron)).toBe(lockedElectron);

    expect(await electronApp.evaluate(({ app }) => app.getPath('userData'))).toBe(path.join(fixtureRoot, 'profile'));
    await electronApp.context().route('**/*', route => {
      const request = route.request();
      const localAsset = new URL(request.url()).hostname === '127.0.0.1' && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType());
      return localAsset ? route.continue() : route.fulfill({ json: { ok: false, message: 'Electron fixture blocks external and agent actions.' } });
    });
    await electronApp.context().addInitScript(() => {
      // Fresh profile: stop registration so routing remains authoritative.
      if (navigator.serviceWorker) navigator.serviceWorker.register = async () => { throw new DOMException('Service workers disabled in fixture', 'NotAllowedError'); };
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Device access disabled in fixture', 'NotAllowedError'); };
      localStorage.setItem('jasper-first-run-setup-v1', 'complete');
      localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
    });
    // First install can show a data-URL setup window before the dashboard.
    const dashboardWindow = () => electronApp!.windows().find(page => !page.isClosed() && page.url().startsWith('http://127.0.0.1:'));
    await expect.poll(() => Boolean(dashboardWindow()), { timeout: 15000 }).toBe(true);
    const window = dashboardWindow()!;
    await expect.poll(async () => JSON.parse(await readFile(path.join(fixtureRoot, 'logs/helper-readiness.json'), 'utf8'))).toBeNull();

    await expect(window.getByRole('heading', { level: 1, name: 'Your day, ready when you are' })).toBeVisible();
    await expect(window.getByRole('navigation', { name: 'Primary' })).toBeVisible();
    await expect(window.getByRole('button', { name: 'Start voice session' })).toBeVisible();

    await window.getByRole('button', { name: 'Work', exact: true }).click();
    await expect(window.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
    await window.getByRole('button', { name: 'Use classic UI' }).click();
    await expect(window.getByRole('navigation', { name: 'Primary' })).toBeHidden();
    await expect(window.getByText('Jasper voice', { exact: true })).toBeVisible();
    const quitStarted = Date.now();
    const closed = new Promise<void>(resolve => electronApp!.once('close', () => resolve()));
    const processExit = new Promise(resolve => electronApp!.process().once('exit', (code, signal) => resolve({ code, signal })));
    await electronApp.evaluate(({ app }) => app.quit());
    // Startup may retain a data-URL window while its dashboard becomes ready.
    const shutdownPage = () => electronApp!.windows().find(page => !page.isClosed()
      && page.url().startsWith('data:') && decodeURIComponent(page.url()).includes('<title>Stopping Jasper…</title>'));
    await expect.poll(() => Boolean(shutdownPage())).toBe(true);
    const stoppingWindow = shutdownPage()!;
    await expect(stoppingWindow.getByRole('heading', { name: 'Stopping Jasper…' })).toBeVisible();
    await closed;
    expect(await processExit).toEqual({ code: 0, signal: null });
    electronApp = undefined;
    const receipt = JSON.parse(await readFile(path.join(fixtureRoot, 'helper-exit.json'), 'utf8'));
    expect(receipt.signal).toBe('SIGTERM');
    expect(Date.now() - quitStarted).toBeGreaterThanOrEqual(1400);
  } finally {
    if (electronApp) {
      const child = electronApp.process();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await electronApp.close().catch(() => undefined);
    }
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});
