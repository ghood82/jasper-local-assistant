import { expect, test } from '@playwright/test';

test('the dashboard composer navigates offline, reports the current view, and hands exact drafts to Codex', async ({ page }) => {
  const actions: any[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
    localStorage.setItem('jasper.orbMode', '0');
  });
  await page.route('**/action', route => {
    const command = route.request().postDataJSON();
    actions.push(command);
    return route.fulfill({ json: { ok: true, message: 'Done.', path: command.action === 'read_file' ? command.args.path : undefined, events: [], todos: [], reminders: [], connectors: [], policies: {}, providers: [] } });
  });
  await page.goto('/?ui=presence');
  const composer = page.getByRole('textbox', { name: 'Ask Jasper', exact: true });
  const ask = async (text: string) => { await composer.fill(text); await composer.press('Enter'); };
  await ask('Go to settings');
  await expect(page.getByRole('navigation', { name: 'Primary', exact: true }).getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  await ask('Navigate to the home screen');
  await expect(page.getByRole('heading', { name: 'Your day, ready when you are' })).toBeVisible();
  await ask('What page am I on?');
  await expect(page.getByText(/You are on Home\./).first()).toBeVisible();
  await ask('Open Codex and type Review Q4 & QA');
  await expect.poll(() => actions.filter(item => item.action === 'mac_control').map(item => item.args)).toContainEqual({ command: 'codex_draft', text: 'Review Q4 & QA' });
  await ask('Open Downloads/Fixture.docx');
  await expect.poll(() => actions.filter(item => item.action === 'read_file').map(item => item.args)).toContainEqual({ openInApp: true, path: 'Downloads/Fixture.docx' });
  await ask('Change draft to ready in that Word document');
  await page.getByRole('button', { name: 'Save edit', exact: true }).click();
  await expect.poll(() => actions.filter(item => item.action === 'write_file').map(item => item.args)).toContainEqual({ path: 'Downloads/Fixture.docx', edit: true, confirmed: true, findText: 'draft', replacement: 'ready' });
});

test('a desktop startup asks once, the next launch refreshes logins, and Full Disk Access opens its own pane', async ({ page }) => {
  let mode = 'ask';
  const operations: string[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
    localStorage.setItem('jasper.orbMode', '0');
    (window as any).jasperDesktop = {
      dashboardAuthority: async () => 'fixture-dashboard-authority',
      macPermissions: async () => ({
        disk: 'review', screen: 'denied', accessibility: 'granted', hostReviewMode: 'local',
        hostReview: localStorage.getItem('fixture-local-mac-approvals') === '1' ? 'available' : 'unavailable',
      }),
      setLocalMacApprovals: async (enabled: boolean) => {
        localStorage.setItem('fixture-local-mac-approvals', enabled ? '1' : '0');
        return true;
      },
      openMacPermission: async (id: string) => { (window as any).reviewedSetting = id; },
      recoverHelper: async () => 'The installed helper is healthy.',
    };
  });
  await page.route('**/setup/cli-consent', route => {
    const { operation, remember } = route.request().postDataJSON();
    operations.push(operation);
    if (operation === 'prepare') expect(remember).toBe(true);
    if (operation === 'commit') mode = 'enabled';
    return route.fulfill({ json: { ok: true, preference: mode, token: 'one-check', preview: 'Check installed CLI logins automatically?' } });
  });
  await page.route('**/action', route => {
    const { action } = route.request().postDataJSON();
    return route.fulfill({ json: action === 'provider_credentials_status' ? { ok: true, cliAuthAllowed: true, accessRegistry: { providers: [{ installed: true, routerProviderId: 'chatgpt-subscription' }] } } :
      { ok: true, security: {}, events: [], todos: [], reminders: [], connectors: [], policies: {}, providers: [], activeVisionSessions: [], backgroundCapture: { activeLifelogs: 0, teaching: false }, repairMode: 'helper-recovery' } });
  });
  await page.goto('/?ui=presence');
  await page.getByRole('button', { name: 'Allow automatic checks' }).click();
  await expect.poll(() => mode).toBe('enabled');
  await page.reload();
  await expect.poll(() => operations).toContain('automatic');
  expect(operations.filter(op => op === 'prepare')).toHaveLength(1);
  const composer = page.getByRole('textbox', { name: 'Ask Jasper', exact: true });
  await composer.fill('Open admin settings');
  await composer.press('Enter');
  await page.getByRole('button', { name: 'Review Full Disk Access' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).reviewedSetting)).toBe('disk');
  await page.getByRole('button', { name: 'Enable local Mac approvals' }).click();
  await page.getByRole('button', { name: 'Turn off local Mac approvals' }).click();
  await expect(page.getByRole('button', { name: 'Enable local Mac approvals' })).toBeVisible();
  await expect(page.getByText('No background session is active.')).toBeVisible();
  await page.getByRole('button', { name: 'Check and recover helper' }).click();
  await expect(page.getByText('The installed helper is healthy.')).toBeVisible();
});
