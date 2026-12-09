import { desktopTestGitEnv } from '../../scripts/desktop-test-env.cjs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron, expect, test } from '@playwright/test';
import { createOffboardingDeletion, DELETE_PHRASE } from '../../server/offboardingDeletion.mjs';
import { loadAppConfig, saveAppConfig } from '../../server/memory/storageConfig.mjs';

const require = createRequire(import.meta.url);
const releaseIdentity = require('../../desktop/releaseIdentity.cjs');

test('real Electron opens restricted offboarding recovery and cancels without starting providers', async () => {
  test.setTimeout(90000);
  const appRoot = process.cwd();
  // This test intentionally refuses a stale build. Build after the last source
  // edit/commit; a passing development build is not signed packaged acceptance.
  const built = releaseIdentity.assertFreshBuild(appRoot);
  const expected = releaseIdentity.sourceIdentity(appRoot);
  const lockedElectron = JSON.parse(await readFile(path.join(appRoot, 'package-lock.json'), 'utf8')).packages['node_modules/electron'].version;
  const root = await mkdtemp(path.join(os.tmpdir(), 'jasper-electron-offboarding-'));
  const profile = path.join(root, 'profile');
  const roots = { storageRoot: path.join(profile, 'storage'), runtimeRoot: path.join(profile, 'runtime'),
    configRoot: path.join(root, 'config'), archiveRoot: path.join(root, 'archives') };
  const configEnv = { JASPER_APP_CONFIG_DIR: roots.configRoot };
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all(Object.values(roots).map(directory => mkdir(directory, { recursive: true })));
    await mkdir(path.join(roots.storageRoot, '.jasper'), { recursive: true });
    await mkdir(path.join(roots.runtimeRoot, '.jasper-autonomy'), { recursive: true });
    const preservedPath = path.join(roots.storageRoot, '.jasper/preserved-fixture.txt');
    const credentialPath = path.join(roots.runtimeRoot, '.jasper-autonomy/provider-credentials.json');
    await writeFile(preservedPath, 'Synthetic remaining data; cancellation must preserve it.');
    await writeFile(credentialPath, JSON.stringify({ openai: 'synthetic-unused-credential' }), { mode: 0o600 });
    await saveAppConfig({ storageRoot: roots.storageRoot }, configEnv);
    const manager = createOffboardingDeletion({ roots, env: configEnv });
    const staged = await manager.stage({ confirmed: true, confirmationText: DELETE_PHRASE, targets: ['private_records'] });
    expect(staged.ok).toBe(true);
    const pending = (await loadAppConfig(configEnv)).pendingDataDeletion;
    // Simulate an interrupted persisted intent without performing any deletion.
    // The real startup manager must enter its partial-recovery branch, and Cancel
    // must retain that receipt and keep providers stopped until a later restart.
    await saveAppConfig({ pendingDataDeletion: { ...pending, progress: {
      startedAt: new Date().toISOString(), completed: [], attempting: 'synthetic-interrupted-boundary',
    } } }, configEnv);
    const inherited = Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR']
      .flatMap(key => process.env[key] ? [[key, process.env[key]!]] : []));
    app = await electron.launch({
      executablePath: process.env.JASPER_ELECTRON_EXECUTABLE || undefined,
      args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), 'tests/e2e/fixtures/electron-offboarding-recovery-main.cjs'],
      cwd: appRoot, env: desktopTestGitEnv({ ...inherited, HOME: root, TMPDIR: root, NODE_ENV: 'test', JASPER_RECOVERY_TEST_ROOT: root,
        JASPER_ALPHA_USER_DATA_DIR: profile, JASPER_ALPHA_LOGS_DIR: path.join(root, 'logs'),
        JASPER_APP_CONFIG_DIR: roots.configRoot, JASPER_OFFBOARDING_ARCHIVES_DIR: roots.archiveRoot,
        JASPER_AGENT_PORT: '0', JASPER_ALPHA_UI_PORT: '0', JASPER_SETUP_MIN_VISIBLE_MS: '0',
        JASPER_SKIP_LOCAL_ENV: '1', JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file' }),
    });
    expect(await app.evaluate(() => process.versions.electron)).toBe(lockedElectron);
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(profile);
    await app.context().addInitScript(() => {
      localStorage.setItem('jasper-first-run-setup-v1', 'complete');
      localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
      localStorage.setItem('jasper-orb-mode', 'false');
      if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Fixture denies media', 'NotAllowedError'); };
    });
    const dashboard = () => app!.windows().find(page => !page.isClosed() && page.url().startsWith('http://127.0.0.1:'));
    await expect.poll(() => Boolean(dashboard()), { timeout: 30000 }).toBe(true);
    const page = dashboard()!;
    const runtime = await app.evaluate(() => (globalThis as any).__recoveryFixture);
    expect(runtime.hardErrors).toEqual([]); expect(runtime.children).toHaveLength(1);
    const child = runtime.children[0];
    expect(child.script).toBe(path.join(appRoot, 'server/localAgent.mjs'));
    const agentUrl = `http://127.0.0.1:${child.port}`;
    const readyResponse = await fetch(`${agentUrl}/ready`);
    expect(readyResponse.status).toBe(200);
    const ready = await readyResponse.json();
    expect(ready.recovery).toBe(true); expect(ready.status).toBe('deletion_recovery');
    expect(releaseIdentity.readyPayloadMatches(ready, expected, child.instanceId)).toBe(true);
    expect(ready.build.sourceCommit).toBe(built.sourceCommit);
    const publicReady = await (await fetch(`${agentUrl}/ready`, { headers: { Origin: child.uiUrl } })).json();
    expect(publicReady).not.toHaveProperty('instanceId');
    await expect.poll(async () => JSON.parse(await readFile(path.join(root, 'logs/helper-readiness.json'), 'utf8'))).toBeNull();
    const directStatus = await fetch(`${agentUrl}/action`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'security_status' }),
    });
    expect(directStatus.status).toBe(403);
    expect((await directStatus.json()).status).toBe('client_key_required');
    const health = await (await fetch(`${agentUrl}/health`)).json();
    expect(health.recovery).toBe(true);
    expect(health.capabilities).toEqual(['local_data_inventory', 'cancel_local_data_deletion', 'security_status']);
    await page.getByRole('navigation', { name: 'Primary', exact: true }).getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByText('Deletion interrupted — earlier steps may have removed data.', { exact: true })).toBeVisible();
    const cancel = page.getByRole('button', { name: 'Cancel pending deletion', exact: true });
    await expect(cancel).toBeEnabled();
    const cancellationResponse = page.waitForResponse(response => response.url() === `${agentUrl}/action`
      && response.request().postDataJSON()?.action === 'cancel_local_data_deletion');
    await cancel.click();
    const cancelled = await (await cancellationResponse).json();
    expect(cancelled.ok).toBe(true); expect(cancelled.partiallyApplied).toBe(true); expect(cancelled.restartRequired).toBe(true);
    await expect(page.getByText(cancelled.message, { exact: true })).toBeVisible();
    await expect(cancel).toHaveCount(0);
    const after = await loadAppConfig(configEnv);
    expect(after.pendingDataDeletion).toBeNull(); expect(after.lastDataDeletion.requestId).toBe(staged.deletionRequestId);
    expect(after.lastDataDeletion.progress.attempting).toBe('synthetic-interrupted-boundary');
    expect(await readFile(preservedPath, 'utf8')).toBe('Synthetic remaining data; cancellation must preserve it.');
    expect(await readFile(credentialPath, 'utf8')).toBe(JSON.stringify({ openai: 'synthetic-unused-credential' }));
    for (const action of ['provider_credentials_status', 'capture_screen']) {
      const response = await fetch(`${agentUrl}/action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: child.uiUrl }, body: JSON.stringify({ action, args: {} }) });
      expect(response.status).toBe(503); expect((await response.json()).status).toBe('deletion_recovery');
    }
    expect((await (await fetch(`${agentUrl}/ready`)).json()).status).toBe('deletion_recovery');
    const audit = (await readFile(path.join(root, 'helper-audit.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(audit.filter(entry => entry.type === 'guard-ready')).toEqual([{ type: 'guard-ready', actualAgent: true }]);
    expect(audit.filter(entry => ['blocked', 'credential-read'].includes(entry.type))).toEqual([]);
    expect(audit.some(entry => entry.action === 'local_data_inventory' && entry.status === 200)).toBe(true);
    expect(audit.filter(entry => entry.action === 'cancel_local_data_deletion' && entry.status === 200)).toHaveLength(1);
    expect(audit.filter(entry => entry.type === 'request' && entry.path === '/action' && entry.status === 200)
      .every(entry => ['local_data_inventory', 'cancel_local_data_deletion', 'security_status'].includes(entry.action))).toBe(true);
    await test.info().attach('recovery-build-evidence', { body: JSON.stringify({ electron: lockedElectron, build: built,
      helperSourceCommit: ready.build.sourceCommit, recovery: true, cancelled: true, providerCredentialReads: 0, helperOutboundAttempts: 0 }), contentType: 'application/json' });
  } finally {
    await app?.evaluate(({ app }) => app.quit()).catch(() => undefined);
    await app?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
