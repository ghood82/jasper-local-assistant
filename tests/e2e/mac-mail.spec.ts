import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/networkGuard';

// With no Gmail connected to Jasper, the Inbox reads the Mac's own Mail app.
// Mail keeps sending and archiving; Jasper reads, drafts and opens the message
// in Mail.

const PAGE_ASSET_HOSTS = ['fonts.googleapis.com', 'accounts.google.com'];
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };

test.beforeEach(async ({ networkGuard }) => {
  networkGuard.intercept(...PAGE_ASSET_HOSTS);
});

async function openInbox(page: Page, answer: (action: string) => Record<string, unknown> | null) {
  await page.route('http://127.0.0.1:49998/**', route => route.abort());
  await page.route('http://127.0.0.1:8787/**', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const action = request.method() === 'POST' ? String(request.postDataJSON()?.action || '') : '';
    const body = answer(action);
    return body ? route.fulfill({ json: body, headers: cors }) : route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper.orbMode', '0');
  });
  await page.goto('/?ui=classic');
  const sidebar = page.getByRole('navigation', { name: 'Dashboard sections' });
  await sidebar.getByRole('button', { name: /^Inbox/ }).click();
}

test('the Inbox reads the Mac Mail app and leaves sending and archiving to Mail', async ({ page }) => {
  const actions: string[] = [];
  await openInbox(page, action => {
    actions.push(action);
    if (action === 'email_status') {
      return {
        ok: true,
        provider: 'mac-mail',
        ready: true,
        setupState: 'ready',
        message: "Reading your inbox from the Mac's Mail app (1 account).",
        accounts: [{ accountId: 'mail-aaaa', provider: 'mac-mail', emailAddress: 'me@example.com', connected: true, source: 'mac-mail' }],
        macMail: { available: true, reason: 'ready' },
      };
    }
    if (action === 'read_email_digest') {
      return {
        ok: true,
        message: '1 prioritized email ready.',
        counts: { total: 1, urgent: 1, needsReply: 1, draftsReady: 0, fyi: 0 },
        items: [{
          id: 'email_mail-aaaa_mail-c100', threadId: 'mail-c100', accountId: 'mail-aaaa', source: 'mac-mail',
          subject: 'Budget sign-off', sender: 'Pat Boss <pat@work.example>', receivedAt: new Date().toISOString(),
          priority: 5, needsReply: true, reason: 'Unread thread appears to ask for a response.',
          openUrl: 'message://%3Cbudget-1%40work.example%3E',
        }],
      };
    }
    return null;
  });

  await expect(page.getByText('From the Mac’s Mail app')).toBeVisible();
  await expect(page.getByText('Budget sign-off')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open in Mail' })).toHaveAttribute('href', 'message://%3Cbudget-1%40work.example%3E');
  await expect(page.getByRole('button', { name: 'Draft', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stage send' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Archive' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Disconnect' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: "Use the Mac's Mail app" })).toHaveCount(0);
  expect(actions).not.toContain('start_email_oauth');
});

test('when Mail cannot be read yet, the Inbox says how to fix it before any Google setup', async ({ page }) => {
  await openInbox(page, action => {
    if (action === 'email_status') {
      return {
        ok: true,
        provider: 'gmail',
        ready: false,
        setupState: 'needs-app-setup',
        accounts: [],
        macMail: {
          available: false,
          reason: 'no-access',
          message: "Jasper can't open the Mac's Mail data yet. Turn on Full Disk Access for Start Jasper in System Settings › Privacy & Security, then reopen Jasper.",
        },
        setup: { redirectUri: 'http://127.0.0.1:8787/oauth/gmail/callback' },
      };
    }
    return null;
  });

  const mailSetup = page.getByRole('group', { name: "Use the Mac's Mail app" });
  await expect(mailSetup).toBeVisible();
  await expect(mailSetup).toContainText('Internet Accounts');
  await expect(mailSetup).toContainText('Full Disk Access for Start Jasper');
  await expect(page.getByText('Email setup')).toBeVisible();
});
