import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { desktopTestGitEnv } from '../../scripts/desktop-test-env.cjs';

test('Electron diagnoses helper build mismatch without opening the dashboard', async () => {
  if (process.platform === 'linux' && !process.env.DISPLAY) throw new Error('Electron readiness requires DISPLAY. Run under xvfb-run in Linux CI.');
  const root = await mkdtemp(path.join(os.tmpdir(), 'jasper-readiness-ui-'));
  const inherited = Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR']
    .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []));
  let instance: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    instance = await electron.launch({
      executablePath: process.env.JASPER_ELECTRON_EXECUTABLE || undefined,
      args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'tests/e2e/fixtures/electron-presence-main.cjs'], cwd: process.cwd(),
      env: desktopTestGitEnv({ ...inherited, PATH: process.env.PATH || '/usr/bin:/bin', HOME: root, TMPDIR: root,
        JASPER_ALPHA_USER_DATA_DIR: path.join(root, 'profile'), JASPER_ALPHA_LOGS_DIR: path.join(root, 'logs'),
        JASPER_APP_CONFIG_DIR: path.join(root, 'config'), JASPER_AGENT_PORT: '0', JASPER_ALPHA_UI_PORT: '0',
        JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_FIXTURE_BUILD_MISMATCH: '1',
      }),
    });

    const lockedElectron = JSON.parse(await readFile('package-lock.json', 'utf8')).packages['node_modules/electron'].version;
    expect(await instance.evaluate(() => process.versions.electron)).toBe(lockedElectron);
    const setup = await instance.firstWindow();
    await expect(setup.getByText('The app and helper source or build differ. Quit Jasper, rebuild if using source, then reopen the same app.', { exact: true }).first()).toBeVisible({ timeout: 15000 });
    expect(instance.windows().every(page => page.url().startsWith('data:'))).toBe(true);
    const diagnostic = JSON.parse(await readFile(path.join(root, 'logs', 'helper-readiness.json'), 'utf8'));
    expect(diagnostic.reason).toBe('build_mismatch');
    expect(diagnostic.mismatchedFields).toContain('sourceDigest');
    expect(JSON.stringify(diagnostic)).not.toContain('instanceId');
    await expect.poll(async () => (await readFile(path.join(root, 'logs', 'app.log'), 'utf8')).split('\n')
      .filter(line => line.includes('Local helper readiness rejected.') && line.includes('"reason":"build_mismatch"')).length).toBe(1);
  } finally {
    await instance?.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await instance?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
