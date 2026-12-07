import { desktopTestGitEnv } from '../../scripts/desktop-test-env.cjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
import { _electron as electron, expect, test } from '@playwright/test';

// While Electron's main process is busy starting up, it can drop a read's
// result before replying ("Resulting promise was garbage collected"). That is
// a hiccup in the test connection, not in Jasper, so polls just read again.
async function readMain<T>(read: () => Promise<T>, whileBusy: T): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (String((error as Error)?.message).includes('garbage collected')) return whileBusy;
    throw error;
  }
}

for (const decision of ['retry', 'quit']) {
  test(`desktop helper failure offers ${decision} without rerunning prepared startup`, async () => {
    test.setTimeout(90000);
    const root = await mkdtemp(path.join(os.tmpdir(), 'jasper-helper-retry-'));
    const inherited = Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'LANG', 'LC_ALL', 'USER', 'SHELL', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []));
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      app = await electron.launch({ executablePath: process.env.JASPER_ELECTRON_EXECUTABLE || process.env.JASPER_E2E_ELECTRON_PATH, args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'tests/e2e/fixtures/setup-helper-main.cjs'], cwd: process.cwd(), env: desktopTestGitEnv({
        ...inherited, HOME: root, TMPDIR: root, JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_ALPHA_USER_DATA_DIR: path.join(root, 'profile'), JASPER_ALPHA_LOGS_DIR: path.join(root, 'logs'), JASPER_AGENT_PORT: '0', JASPER_ALPHA_UI_PORT: '0', JASPER_SETUP_MIN_VISIBLE_MS: '0',
      }) });
      expect(await app.evaluate(() => process.versions.electron)).toBe(require('electron/package.json').version);
      expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(path.join(root, 'profile'));
      await app.context().route('**/*', route => {
        const request = route.request();
        const ownAsset = new URL(request.url()).hostname === '127.0.0.1' && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType());
        return ownAsset ? route.continue() : route.fulfill({ json: { ok: false, message: 'Fixture blocks actions and external requests.' } });
      });
      await app.context().addInitScript(() => {
        if (navigator.serviceWorker) navigator.serviceWorker.register = async () => { throw new DOMException('Service workers disabled in fixture', 'NotAllowedError'); };
        if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('No fixture media', 'NotAllowedError'); };
        localStorage.setItem('jasper-first-run-setup-v1', 'complete');
      });
      await expect.poll(() => readMain(() => app!.evaluate(() => (globalThis as any).__setupDialogs.length), -1), { timeout: 45000 }).toBe(1);
      const prompt = await app.evaluate(() => (globalThis as any).__setupDialogs[0]);
      expect(prompt.buttons).toEqual(['Retry', 'Quit']);
      expect(prompt.detail).toContain('Retry restarts the owned helper');
      const setup = app.windows().find(page => page.url().startsWith('data:'))!;
      await expect(setup.locator('.step.failed')).toContainText('Local helper');
      if (decision === 'quit') {
        const closed = new Promise<void>(resolve => app!.once('close', () => resolve()));
        await app.evaluate(() => (globalThis as any).__chooseSetupDialog(1));
        await closed;
      } else {
        await app.evaluate(() => (globalThis as any).__chooseSetupDialog(0));
        await expect.poll(async () => ({
          ...await readMain(() => app!.evaluate(() => ({ children: (globalThis as any).__setupHelperPids.length, prompts: (globalThis as any).__setupDialogs.length })), { children: -1, prompts: -1 }),
          dashboard: app!.windows().some(page => !page.isClosed() && page.url().startsWith('http://127.0.0.1:')),
        }), { timeout: 15000 }).toEqual({ children: 2, prompts: 1, dashboard: true });
        expect(await app.evaluate(() => (globalThis as any).__setupDialogs.length)).toBe(1);
        const children = await app.evaluate(() => ({ pids: (globalThis as any).__setupHelperPids, exits: (globalThis as any).__setupHelperExits }));
        expect(children.pids).toHaveLength(2);
        expect(children.exits).toContain(children.pids[0]);
        expect(children.pids[1]).not.toBe(children.pids[0]);
      }
    } catch (error) {
      const state = await app?.evaluate(({ BrowserWindow }) => ({
        pids: (globalThis as any).__setupHelperPids, exits: (globalThis as any).__setupHelperExits,
        prompts: (globalThis as any).__setupDialogs,
        windows: BrowserWindow.getAllWindows().map(window => ({ title: window.getTitle(), visible: window.isVisible() })),
      })).catch(() => ({ unavailable: true }));
      await test.info().attach('synthetic-helper-state', { body: JSON.stringify(state ?? { unavailable: true }, null, 2), contentType: 'application/json' });
      throw error;
    } finally {
      if (app) {
        await app.evaluate(({ app }) => app.quit()).catch(() => undefined);
        await app.close().catch(() => undefined);
      }
      // Save only this fixture's diagnostics before deleting its disposable profile.
      for (const name of ['app.log', 'local-agent.log', 'helper-readiness.json']) {
        const body = await readFile(path.join(root, 'logs', name)).catch(() => Buffer.from('Not written by fixture.'));
        await test.info().attach(`synthetic-${name}`, { body, contentType: 'text/plain' });
      }
      await rm(root, { recursive: true, force: true });
    }
  });
}
