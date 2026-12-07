import { expect, test, type Page } from '@playwright/test';

// Admin Controls must never show unknown saved permissions as the defaults, as
// "Mixed", or as editable: the local agent blocks ordinary actions until the
// permissions file is repaired, and a policy change from a guessed state could
// lift a revocation the user made.
const GROUPS = ['Terminal Actions', 'Self-Repair', 'Visual Capture', 'Background Capture', 'External Writes', 'Mac Control', 'Provider Data'];
const PERMISSIONS_FILE = '~/runtime/.jasper-autonomy/competitive-expansion/action-permissions.json';

type ActionResponse = { status?: number; json: unknown };

async function openAdmin(page: Page, baseURL: string | undefined, connectorsResponse: () => ActionResponse, respond?: (payload: any, headers: Record<string, string>) => ActionResponse | undefined) {
  const writes: string[] = [];
  await page.addInitScript(() => { (window as any).jasperDesktop = { dashboardAuthority: async () => 'synthetic-dashboard-key-000000000000000000' }; });
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/action') {
      const payload = request.postDataJSON();
      if (payload.action === 'set_action_permission') writes.push(...(payload.args.actions?.map((entry: { action: string }) => entry.action) ?? [payload.args.action]));
      const custom = respond?.(payload, request.headers());
      if (custom) return route.fulfill(custom);
      if (payload.action === 'list_connectors') return route.fulfill(connectorsResponse());
      return route.fulfill({ json: { ok: true, security: { score: 90 }, auditEvents: [] } });
    }
    if (url.origin === baseURL && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType())) return route.continue();
    return route.abort();
  });
  await page.goto('/tests/e2e/fixtures/ux-lifecycle.html');
  await page.getByRole('button', { name: 'Admin fixture', exact: true }).click();
  return writes;
}

const groupRow = (page: Page, label: string) => page.locator('div.grid').filter({ has: page.getByRole('heading', { name: label, exact: true }) }).last();

async function expectUnknownAndLocked(page: Page, writes: string[]) {
  for (const label of GROUPS) {
    const row = groupRow(page, label);
    await expect(row.locator('span.jx-chip')).toHaveText('Unknown');
    for (const policy of ['Off', 'Ask', 'On When Asked']) {
      const button = row.getByRole('button', { name: policy, exact: true });
      await expect(button).toBeDisabled();
      await expect(button).toHaveAttribute('aria-pressed', 'false');
    }
    await expect(row.getByRole('button', { name: 'Restore Secure Defaults', exact: true })).toBeDisabled();
    await expect(row).not.toContainText('system default');
  }
  await expect(page.getByText('Mixed', { exact: true })).toHaveCount(0);
  await groupRow(page, 'Visual Capture').getByRole('button', { name: 'On When Asked', exact: true }).click({ force: true });
  expect(writes).toEqual([]);
  await expect(page.getByRole('button', { name: 'Enable Kill Switch', exact: true }), 'the emergency stop stays available while permissions are unknown').toBeEnabled();
}

test('unreadable saved permissions show as unknown, name the file and lock policy changes', async ({ page, baseURL }) => {
  const writes = await openAdmin(page, baseURL, () => ({ json: {
    ok: true,
    message: `Found 1 connector. Connector permissions are unknown. Jasper could not read ${PERMISSIONS_FILE}. Restore or repair that file; Jasper will not overwrite it.`,
    unreadableFiles: [PERMISSIONS_FILE],
    policies: null,
    connectors: [{ id: 'openai', permissionsUnreadable: true, requiresConfirmation: null, actionPolicies: { openai_vision: 'unknown', ai_complete: 'unknown' } }],
  } }));
  const notice = page.getByRole('alert').filter({ hasText: 'permissions are unknown' });
  await expect(notice).toContainText(PERMISSIONS_FILE);
  await expect(notice).toContainText('Restore or repair');
  await expectUnknownAndLocked(page, writes);
});

test('permissions that could not be loaded are not shown as healthy defaults', async ({ page, baseURL }) => {
  const writes = await openAdmin(page, baseURL, () => ({ status: 503, json: {
    ok: false,
    status: 'action_permissions_unreadable',
    message: `list_connectors is blocked because Jasper could not read its saved action permissions (${PERMISSIONS_FILE}). Restore or repair that file to continue.`,
  } }));
  await expect(page.getByRole('alert').filter({ hasText: 'permissions are unknown' })).toContainText(PERMISSIONS_FILE);
  await expectUnknownAndLocked(page, writes);
});

test('readable permissions still show their defaults, explicit records and genuinely mixed groups', async ({ page, baseURL }) => {
  await openAdmin(page, baseURL, () => ({ json: {
    ok: true,
    connectors: [],
    policies: { capture_screens: { action: 'capture_screens', policy: 'disabled', updatedBy: 'local-admin', updatedAt: '2026-10-09T10:00:00.000Z' } },
  } }));
  await expect(groupRow(page, 'Terminal Actions').locator('span.jx-chip')).toHaveText('Ask');
  await expect(groupRow(page, 'Mac Control').locator('span.jx-chip')).toHaveText('On When Asked');
  const visual = groupRow(page, 'Visual Capture');
  await expect(visual.locator('span.jx-chip')).toHaveText('Mixed');
  await expect(visual).toContainText('local-admin');
  await expect(visual.getByRole('button', { name: 'Off', exact: true })).toBeEnabled();
  await expect(page.getByText('permissions are unknown')).toHaveCount(0);
});

test('the kill switch turns off only after an explicit confirmation sent with dashboard authority, and turning it on stays available', async ({ page, baseURL }) => {
  let killSwitch = true;
  const changes: string[] = [];
  await openAdmin(page, baseURL, () => ({ json: { ok: true, connectors: [], policies: {} } }), (payload, headers) => {
    if (payload.action === 'trust_center_status') return { json: { ok: true, security: { score: 0, killSwitch }, auditEvents: [] } };
    if (payload.action !== 'set_kill_switch') return undefined;
    changes.push(`${payload.args.enabled}:${headers['x-jasper-dashboard'] || 'no-dashboard-header'}`);
    killSwitch = payload.args.enabled;
    return { json: { ok: true, message: killSwitch ? 'Jasper kill switch is now active.' : 'Jasper kill switch is now off.', killSwitch } };
  });
  const disable = page.getByRole('button', { name: 'Disable Kill Switch', exact: true });
  await disable.click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Turn off the Jasper kill switch?');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(changes, 'cancelling the confirmation must not touch the kill switch').toEqual([]);
  await disable.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off kill switch', exact: true }).click();
  await expect.poll(() => changes).toEqual(['false:synthetic-dashboard-key-000000000000000000']);
  const enable = page.getByRole('button', { name: 'Enable Kill Switch', exact: true });
  await expect(enable).toBeEnabled();
  await enable.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Enable kill switch', exact: true }).click();
  await expect.poll(() => changes, 'turning it on never depends on dashboard authority').toEqual(['false:synthetic-dashboard-key-000000000000000000', 'true:no-dashboard-header']);
  await expect(page.getByRole('button', { name: 'Disable Kill Switch', exact: true })).toBeVisible();
});

test('revoking External Writes is one all-or-nothing change sent with dashboard authority', async ({ page, baseURL }) => {
  const externalWrites = ['send_message', 'teams_send_staged_reply', 'confirm_email_action', 'disconnect_email_account', 'create_macos_calendar_event', 'wave_api_update_session', 'wave_api_update_action_items', 'wave_api_create_folder', 'ob1_capture', 'approve_staged_action'];
  const policies: Record<string, { action: string; policy: string }> = Object.fromEntries(externalWrites.map(action => [action, { action, policy: 'allowWhenUserInitiated' }]));
  const requests: Array<{ dashboard?: string; changes: string[] }> = [];
  await openAdmin(page, baseURL, () => ({ json: { ok: true, connectors: [], policies } }), (payload, headers) => {
    if (payload.action !== 'set_action_permission') return undefined;
    const entries: Array<{ action: string; policy: string }> = payload.args.actions ?? [{ action: payload.args.action, policy: payload.args.policy }];
    requests.push({ dashboard: headers['x-jasper-dashboard'], changes: entries.map(entry => `${entry.action}=${entry.policy}`) });
    for (const entry of entries) policies[entry.action] = { action: entry.action, policy: entry.policy };
    return { json: { ok: true, message: 'Permissions saved.' } };
  });
  const row = groupRow(page, 'External Writes');
  await expect(row.locator('span.jx-chip')).toHaveText('On When Asked');
  await row.getByRole('button', { name: 'Off', exact: true }).click();
  await expect(row.locator('span.jx-chip')).toHaveText('Off');
  expect(requests).toEqual([{ dashboard: 'synthetic-dashboard-key-000000000000000000', changes: externalWrites.map(action => `${action}=disabled`) }]);
});
