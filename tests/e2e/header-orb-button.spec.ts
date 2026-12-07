import { expect, test as base } from '@playwright/test';

// Orb mode renders a WebGL eye; a fresh browser per case keeps SwiftShader
// state from one case from starving the next (same pattern as eye.spec.ts).
const test = base.extend({
  context: async ({ playwright, browserName, launchOptions, contextOptions, baseURL, serviceWorkers }, use) => {
    const browser = await playwright[browserName].launch(launchOptions);
    try {
      const context = await browser.newContext({ ...contextOptions, baseURL, serviceWorkers });
      await use(context);
    } finally {
      await browser.close();
    }
  },
});

test('the top bar has an Orb mode button next to Work Brain that enters Orb mode', async ({ page }) => {
  await page.route('http://127.0.0.1:49998/**', route => route.abort());
  await page.route('http://127.0.0.1:8787/**', route => route.abort());
  await page.addInitScript(() => {
    if (sessionStorage.getItem('header-orb-seeded') === '1') return;
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper.orbMode', '0');
    sessionStorage.setItem('header-orb-seeded', '1');
  });
  await page.goto('/?ui=classic');

  const header = page.locator('header').first();
  const workBrain = header.getByRole('button', { name: 'Work Brain', exact: true });
  const orbButton = header.getByRole('button', { name: 'Orb mode', exact: true });
  await expect(workBrain).toBeVisible();
  await expect(orbButton).toBeVisible();

  // It sits immediately after Work Brain.
  const order = await header.getByRole('button').evaluateAll(buttons => buttons.map(button => button.textContent?.trim() ?? ''));
  expect(order.indexOf('Orb mode')).toBe(order.indexOf('Work Brain') + 1);

  await orbButton.click();
  await expect(page.getByRole('main', { name: 'Jasper voice-first orb mode' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper.orbMode'))).toBe('1');

  await page.getByRole('button', { name: 'Exit orb mode', exact: true }).first().click();
  await expect(page.getByRole('navigation', { name: 'Dashboard sections' })).toBeVisible();
  await expect(header.getByRole('button', { name: 'Orb mode', exact: true })).toBeVisible();
});
