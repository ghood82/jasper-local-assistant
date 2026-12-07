import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => {
    const request = route.request();
    return new URL(request.url()).origin === baseURL && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType())
      ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Fixture denies devices', 'NotAllowedError'); };
      navigator.mediaDevices.getDisplayMedia = async () => { throw new DOMException('Fixture denies devices', 'NotAllowedError'); };
    }
    if (window.speechSynthesis) window.speechSynthesis.speak = () => {};
  });
  await page.goto('/tests/e2e/fixtures/notifications.html');
});

test('destructive confirmation defaults to cancel, traps focus, and restores its opener', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Delete sample' });
  await opener.click();
  const dialog = page.getByRole('alertdialog', { name: 'Delete sample memory?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Confirm', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByLabel('Result')).toHaveText('Cancelled');
  await expect(opener).toBeFocused();
});

test('only affirmative confirmation approves the action', async ({ page }) => {
  await page.getByRole('button', { name: 'Delete sample' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByLabel('Result')).toHaveText('Approved');
  await expect(page.getByRole('alertdialog')).toBeHidden();
});

test('toast feedback renders and can be dismissed', async ({ page }) => {
  await page.getByRole('button', { name: 'Show toast' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved sample' })).toBeVisible();
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(page.getByText('Saved sample')).toBeHidden();
});

test('Orb captions can be toggled without losing the existing Alerts action', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    // Not about the eye: the 2D eye keeps frame-waiting steps quick without a GPU.
    localStorage.setItem('jasper.simplifiedOrb', '1');
  });
  await page.route('http://127.0.0.1:8787/**', route => route.abort());
  await page.goto('/?ui=classic&orb=1');
  // Captions are off until the user turns them on.
  await expect(page.getByRole('button', { name: 'Show live captions' })).toBeVisible();
  await page.getByRole('button', { name: 'Show live captions' }).click();
  await expect(page.getByRole('button', { name: 'Hide live captions' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper.captionsEnabled'))).toBe('true');
  await page.getByRole('button', { name: 'Hide live captions' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper.captionsEnabled'))).toBe('false');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Show live captions' })).toBeVisible();
  await page.getByRole('button', { name: 'Alerts', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('button', { name: 'Activity' })).toHaveAttribute('aria-current', 'page');
});
