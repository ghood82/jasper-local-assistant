import { expect, test } from '@playwright/test';
const agentOrigin = 'http://127.0.0.1:14631';
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-jasper-request-id', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({ page, baseURL }) => {
  const ownOrigin = new URL(baseURL || 'http://127.0.0.1:3000').origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === ownOrigin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    (window as any).__JASPER_RUNTIME_CONFIG__ = { packaged: true, localAgentUrl: 'http://127.0.0.1:14631' };
    window.open = (() => ({ closed: false })) as any;
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Fixture blocks media', 'NotAllowedError'); };
  });
});

test('first Gmail sign-in can be cancelled after reload or remount without disconnecting accounts', async ({ page }) => {
  let pending = false;
  const calls: any[] = [];
  await page.route(`${agentOrigin}/**`, async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const payload = route.request().postDataJSON(); calls.push(payload);
    if (payload.action === 'start_email_oauth') { pending = true; await route.fulfill({ headers, json: { ok: true, authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?fixture=true' } }); return; }
    if (payload.action === 'disconnect_email_account') pending = false;
    await route.fulfill({ headers, json: { ok: true, ready: false, pendingAuthorization: pending, accounts: [], message: pending ? 'Pending Gmail sign-in.' : 'No pending Gmail sign-ins.' } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
  await page.getByRole('button', { name: 'Connect Gmail', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Remount fixture' }).click();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText('Existing connected accounts remain connected');
  await confirmation.getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toHaveCount(0);
  expect(calls.filter(call => call.action === 'disconnect_email_account').map(call => call.args)).toEqual([{ cancelPendingOnly: true, confirmed: true }]);
});

test('unreadable Gmail state is visible in Inbox and the local data inventory', async ({ page }) => {
  const message = 'Gmail private connection data could not be read. Restore or repair it before changing accounts.';
  await page.route(`${agentOrigin}/**`, async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const action = route.request().postDataJSON()?.action;
    await route.fulfill({ headers, json: action === 'local_data_inventory'
      ? { ok: true, gmail: { status: 'private-data-unreadable', message, connectedCount: 0, accountCount: 0 }, targets: [] }
      : { ok: false, status: 'private-data-unreadable', message } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
  await expect(page.getByText(/Gmail private connection data could not be read/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Gmail', exact: true })).toBeDisabled();
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html?surface=offboarding');
  await expect(page.getByText('Status unavailable', { exact: true })).toBeVisible();
  await expect(page.getByText(message, { exact: true })).toBeVisible();
});

for (const failure of ['private-data-unreadable', 'status-unavailable']) {
  test(`pending sign-in recovery remains available when status is ${failure}`, async ({ page }) => {
    const calls: any[] = [];
    const message = 'Saved Gmail accounts were left unchanged. Pending Gmail sign-ins were cancelled; the previous pending count could not be read.';
    await page.route(`${agentOrigin}/**`, async route => {
      if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
      const payload = route.request().postDataJSON(); calls.push(payload);
      await route.fulfill({ headers, json: payload.action === 'disconnect_email_account'
        ? { ok: true, pendingCancelled: null, message }
        : { ok: false, status: failure, message: 'Synthetic Gmail status unavailable.' } });
    });
    await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
    await expect(page.getByRole('button', { name: 'Connect Gmail', exact: true })).toBeDisabled();
    await expect(page.getByText('Gmail connection status is unavailable. You can still cancel pending sign-ins without changing saved accounts.', { exact: true })).toBeVisible();
    const cancel = page.getByRole('button', { name: 'Cancel sign-in', exact: true });
    await expect(cancel).toBeEnabled(); await cancel.click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText('Unreadable pending sign-in state will be cleared; its count may be unknown.');
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(calls.filter(call => call.action === 'disconnect_email_account')).toHaveLength(0);
    await cancel.click();
    await confirmation.getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
    await expect(page.getByText(message, { exact: true })).toBeVisible();
    expect(calls.filter(call => call.action === 'disconnect_email_account').map(call => call.args)).toEqual([{ cancelPendingOnly: true, confirmed: true }]);
    expect(calls.some(call => ['start_email_oauth', 'read_email_digest'].includes(call.action))).toBe(false);
    await expect(page.getByRole('button', { name: 'Connect Gmail', exact: true })).toBeDisabled();
  });
}

test('failed recovery cancellation releases loading while a background status request remains pending', async ({ page }) => {
  const frozen = Date.UTC(2030, 0, 2);
  await page.clock.install({ time: frozen - 60000 }); await page.clock.pauseAt(frozen);
  let statusCalls = 0, releaseOld: (() => Promise<void>) | undefined;
  await page.route(`${agentOrigin}/**`, async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const action = route.request().postDataJSON()?.action;
    if (action === 'email_status' && ++statusCalls > 1) {
      releaseOld = () => route.fulfill({ headers, json: { ok: true, ready: false, pendingAuthorization: true, accounts: [] } });
      return;
    }
    await route.fulfill({ headers, json: { ok: false, status: 'status-unavailable', message: action === 'disconnect_email_account' ? 'Synthetic cancellation write denied.' : 'Synthetic status unavailable.' } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await expect(refresh).toBeEnabled();
  await page.clock.fastForward(60000); await expect.poll(() => Boolean(releaseOld)).toBe(true);
  await expect(refresh).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
  await expect(page.getByText(/Synthetic cancellation write denied/)).toBeVisible();
  await expect(refresh).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toBeEnabled();
  await releaseOld!();
  await expect(page.getByRole('button', { name: 'Connect Gmail', exact: true })).toBeDisabled();
});

test('cancellation ignores a stale digest response', async ({ page }) => {
  // Freeze browser request deadlines so slow test machines cannot abort the
  // deliberately held request before this test releases its stale response.
  const frozen = Date.UTC(2030, 0, 2);
  await page.clock.install({ time: frozen - 60000 }); await page.clock.pauseAt(frozen);
  let pending = true;
  let firstDigest = true;
  let releaseOld: (() => Promise<void>) | undefined;
  await page.route(`${agentOrigin}/**`, async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const action = route.request().postDataJSON()?.action;
    if (action === 'disconnect_email_account') pending = false;
    if (action === 'read_email_digest' && firstDigest) {
      firstDigest = false;
      releaseOld = () => route.fulfill({ headers, json: { ok: true, items: [{ id: 'old', subject: 'STALE MAILBOX CONTENT', priority: 1 }], counts: { total: 1 } } });
      return;
    }
    await route.fulfill({ headers, json: { ok: true, ready: true, pendingAuthorization: pending, accounts: [{ connected: true }], items: [], counts: { total: 0, urgent: 0, needsReply: 0, draftsReady: 0, fyi: 0 } } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
  await expect.poll(() => Boolean(releaseOld)).toBe(true);
  await page.getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => Date.now())).toBe(frozen);
  await releaseOld!();
  await expect(page.getByText('STALE MAILBOX CONTENT', { exact: true })).toHaveCount(0);
});

test('a mailbox failure preserves known connection and cancellation controls', async ({ page }) => {
  await page.route(`${agentOrigin}/**`, async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const action = route.request().postDataJSON()?.action;
    await route.fulfill({ headers, json: action === 'read_email_digest'
      ? { ok: false, message: 'Mailbox request timed out.' }
      : { ok: true, ready: true, pendingAuthorization: true, accounts: [{ connected: true }] } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
  await expect(page.getByText(/Mailbox request timed out\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Gmail', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toBeVisible();
});


test('blocked Google popup can reopen the same pending sign-in without consuming another start', async ({ page }) => {
  let pending = false, starts = 0;
  await page.route(`${agentOrigin}/**`, async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const action = route.request().postDataJSON()?.action;
    if (action === 'start_email_oauth') { starts++; pending = true; await route.fulfill({ headers, json: { ok: true, authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?fixture=retry' } }); return; }
    await route.fulfill({ headers, json: { ok: true, ready: false, accounts: [], pendingAuthorization: pending } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
  await page.evaluate(() => { let opened = 0; window.open = (() => ++opened === 1 ? null : { closed: false }) as any; });
  await page.getByRole('button', { name: 'Connect Gmail', exact: true }).click();
  await expect(page.getByText(/Allow pop-ups for Jasper/)).toBeVisible();
  const retry = page.getByRole('button', { name: 'Reopen Google sign-in', exact: true });
  await expect(retry).toBeEnabled(); await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  await retry.click(); await expect(page.getByText('Google sign-in opened. Approve access there, then return to Jasper.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toBeVisible(); expect(starts).toBe(1);
});

test('starting sign-in settles loading while a stale initial status remains pending', async ({ page }) => {
  const frozen = Date.UTC(2030, 0, 2);
  await page.clock.install({ time: frozen - 60000 }); await page.clock.pauseAt(frozen);
  let first = true, pending = false, digestCalls = 0, releaseOld: (() => Promise<void>) | undefined;
  await page.route(`${agentOrigin}/**`, async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const action = route.request().postDataJSON()?.action;
    if (action === 'email_status' && first) { first = false; releaseOld = () => route.fulfill({ headers, json: { ok: true, ready: true, accounts: [{ connected: true }] } }); return; }
    if (action === 'read_email_digest') digestCalls++;
    if (action === 'start_email_oauth') { pending = true; await route.fulfill({ headers, json: { ok: true, authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?fixture=loading' } }); return; }
    await route.fulfill({ headers, json: { ok: true, ready: false, accounts: [], pendingAuthorization: pending } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html'); await expect.poll(() => Boolean(releaseOld)).toBe(true);
  await page.getByRole('button', { name: 'Connect Gmail', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
  expect(await page.evaluate(() => Date.now())).toBe(frozen); await releaseOld!();
  await expect(page.getByRole('button', { name: 'Cancel sign-in', exact: true })).toBeVisible(); expect(digestCalls).toBe(0);
});

// A copy of Jasper run from source has no Google sign-in of its own, so its
// owner hands it theirs. The packaged app (every test above) never asks.
const ownClientHeaders = { ...headers, 'access-control-allow-headers': 'content-type,x-jasper-request-id,x-jasper-dashboard' };
const signInFile = JSON.stringify({ web: { client_id: 'fixture.apps.googleusercontent.com', client_secret: 'fixture-secret', redirect_uris: ['http://127.0.0.1:8787/oauth/gmail/callback'] } });

test('a copy run from source takes its owner\'s Google sign-in file before Gmail can connect', async ({ page }) => {
  let saved = false;
  const fileRequests: any[] = [], actions: string[] = [];
  await page.addInitScript(() => { (window as any).__JASPER_RUNTIME_CONFIG__ = { localAgentUrl: 'http://127.0.0.1:14631' }; });
  await page.route(`${agentOrigin}/**`, async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: ownClientHeaders }); return; }
    const payload = request.postDataJSON();
    if (new URL(request.url()).pathname === '/gmail-oauth-client') {
      fileRequests.push(payload);
      saved = payload.remove !== true;
      await route.fulfill({ headers: ownClientHeaders, json: { ok: true, message: saved ? 'Google sign-in file saved on this Mac. Connect Gmail is ready.' : 'Google sign-in file removed from this Mac.' } });
      return;
    }
    actions.push(payload.action);
    if (payload.action === 'start_email_oauth') { await route.fulfill({ headers: ownClientHeaders, json: { ok: true, authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?fixture=own' } }); return; }
    await route.fulfill({ headers: ownClientHeaders, json: {
      ok: true, ready: false, accounts: [], pendingAuthorization: actions.includes('start_email_oauth'),
      setupState: saved ? 'approval-needed' : 'needs-app-setup',
      message: saved ? 'Gmail is ready for user approval.' : "Gmail is waiting on Jasper's Google OAuth app setup. Users should not create a Google Cloud app.",
      setup: { redirectUri: 'http://127.0.0.1:8787/oauth/gmail/callback', oauthClientSource: saved ? 'saved' : 'none' },
    } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
  const box = page.getByRole('group', { name: 'Google sign-in file' });
  const connect = page.getByRole('button', { name: 'Connect Gmail', exact: true });
  await expect(box).toContainText('Gmail needs your Google sign-in file');
  await expect(box.locator('code')).toHaveText('http://127.0.0.1:8787/oauth/gmail/callback');
  await expect(connect).toBeDisabled();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(box).toBeVisible();
  await expect(page.getByText(/Users should not create a Google Cloud app/)).toHaveCount(0);

  // A file far too large to be Google's never leaves the page.
  await box.locator('input[type=file]').setInputFiles({ name: 'big.json', mimeType: 'application/json', buffer: Buffer.alloc(70_000, 'x') });
  await expect(page.getByText('That file is too large to be a Google sign-in file.')).toBeVisible();
  expect(fileRequests).toEqual([]);

  await box.locator('input[type=file]').setInputFiles({ name: 'client_secret.json', mimeType: 'application/json', buffer: Buffer.from(signInFile) });
  await expect(page.getByText('Google sign-in file saved on this Mac. Connect Gmail is ready.')).toBeVisible();
  expect(fileRequests).toEqual([{ clientConfigJson: signInFile }]);
  await expect(box).toContainText('Your Google sign-in file is saved on this Mac.');
  await expect(page.locator('body')).not.toContainText('fixture-secret');
  await expect(connect).toBeEnabled();

  // Removing it asks first, then Gmail waits for a file again.
  await box.getByRole('button', { name: 'Remove file', exact: true }).click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toContainText('Accounts that are already connected stay connected');
  await confirmation.getByRole('button', { name: 'Remove file', exact: true }).click();
  await expect(box).toContainText('Gmail needs your Google sign-in file');
  expect(fileRequests[1]).toEqual({ remove: true });
  await expect(connect).toBeDisabled();

  // With a file saved, Connect Gmail opens Google as usual.
  await box.locator('input[type=file]').setInputFiles({ name: 'client_secret.json', mimeType: 'application/json', buffer: Buffer.from(signInFile) });
  await expect(connect).toBeEnabled();
  await connect.click();
  await expect(page.getByText('Google sign-in opened. Approve access there, then return to Jasper.', { exact: true })).toBeVisible();
  expect(actions.filter(action => action === 'start_email_oauth')).toHaveLength(1);
});

test('the packaged app never asks for a Google sign-in file', async ({ page }) => {
  const requests: string[] = [];
  await page.route(`${agentOrigin}/**`, async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    requests.push(new URL(route.request().url()).pathname);
    await route.fulfill({ headers, json: { ok: true, ready: false, accounts: [], setupState: 'needs-app-setup', setup: { redirectUri: 'http://127.0.0.1:8787/oauth/gmail/callback', oauthClientSource: 'none' } } });
  });
  await page.goto('/tests/e2e/fixtures/gmail-lifecycle.html');
  await expect(page.getByText(/No Google Cloud setup is needed here/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Gmail', exact: true })).toBeEnabled();
  await expect(page.getByRole('group', { name: 'Google sign-in file' })).toHaveCount(0);
  await expect(page.locator('input[type=file]')).toHaveCount(0);
  expect(requests.every(pathname => pathname === '/action')).toBe(true);
});
