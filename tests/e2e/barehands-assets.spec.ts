import { expect, test } from '@playwright/test';

test('evaluation model initializes locally and processes a synthetic canvas without device access', async ({ page, baseURL }) => {
  const external: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin) { external.push(url.origin); return route.abort(); }
    return route.continue();
  });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => { throw new Error('Device access forbidden in synthetic model test'); };
  });
  await page.goto('/tests/e2e/fixtures/barehands-model.html');
  await expect(page.locator('#status')).toHaveText('Synthetic frame detected 0 hands', { timeout: 45000 });
  expect(await page.evaluate(() => (window as any).fixtureModelClosed)).toBe(true);
  expect(external).toEqual([]);
});

test('actual evaluation stage waits for explicit camera action and stops after denial', async ({ page, baseURL }) => {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === new URL(baseURL!).origin ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    (window as any).cameraCalls = 0;
    (window as any).enumerations = 0;
    navigator.mediaDevices.getUserMedia = async () => { (window as any).cameraCalls++; throw new DOMException('Offline fixture permission denied', 'NotAllowedError'); };
    navigator.mediaDevices.enumerateDevices = async () => { (window as any).enumerations++; return []; };
  });
  await page.goto('/barehands/stage.html');
  await expect(page.getByRole('button', { name: 'Enable camera and hands' })).toBeVisible();
  expect(await page.evaluate(() => (window as any).cameraCalls)).toBe(0);
  await page.getByRole('button', { name: 'Enable camera and hands' }).click();
  await expect(page.locator('#boot')).toContainText('Offline fixture permission denied');
  expect(await page.evaluate(() => (window as any).cameraCalls)).toBe(1);
  expect(await page.evaluate(() => (window as any).enumerations)).toBe(0);
});
