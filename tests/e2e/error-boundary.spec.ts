import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page, baseURL }) => {
  const fixtureOrigin = new URL(baseURL!).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === fixtureOrigin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Recovery fixture disables devices', 'NotAllowedError'); };
  });
});

test('a feature render failure shows recovery and reload restores the interface', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/error-boundary.html');
  await page.getByRole('button', { name: 'Simulate feature error' }).click();
  await expect(page.getByRole('alert')).toContainText('JASPER hit an unexpected error');
  await expect(page.getByRole('alert')).toContainText('Unsaved changes may need to be entered again');
  await page.getByRole('button', { name: 'Reload JASPER' }).click();
  await expect(page.getByRole('button', { name: 'Simulate feature error' })).toBeVisible();
  await expect(page.getByRole('alert')).toBeHidden();
});

test('WebRTC teardown removes listeners and stale peers do not close the current peer', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/error-boundary.html');
  await expect(page.getByRole('button', { name: 'Simulate feature error' })).toBeVisible();
  const result = await page.evaluate(() => (window as any).checkPeerCleanup());
  expect(result).toEqual({ first: 'closed', current: 'stable', late: 'closed', final: 'closed', listenerRemoved: true });
});
