import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
  });
});

test('Presence renders the user-first shell and command palette', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/?ui=presence');
  await expect(page.getByRole('heading', { level: 1, name: 'Your day, ready when you are' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start my briefing' })).toBeVisible();
  await expect(page.getByLabel('Ask Jasper')).toBeVisible();
  await page.keyboard.press('Meta+k');
  await expect(page.getByRole('dialog', { name: 'Search Jasper' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Search Jasper' })).toBeHidden();
  await page.screenshot({ path: 'test-results/presence-1440.png', fullPage: true });
  expect(pageErrors).toEqual([]);
});

test('Presence does not steal focus and restores the command palette opener', async ({ page }) => {
  await page.goto('/?ui=presence');
  await expect(page.locator(':focus')).toHaveCount(0);

  const opener = page.getByRole('button', { name: 'Search Jasper' });
  await opener.focus();
  await opener.click();
  await expect(page.getByLabel('Search destinations and actions')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
});

test('Presence General settings retains the full settings panels', async ({ page }) => {
  await page.goto('/?ui=presence');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'General' })).toBeVisible();
  await expect(page.getByText('Connect AI', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Admin Controls', { exact: true }).first()).toBeVisible();
});

test('Presence stays usable at 375px and can return to classic', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/?ui=presence');
  await expect(page.getByRole('navigation', { name: 'Mobile primary' })).toBeVisible();
  await expect(page.getByLabel('Ask Jasper')).toBeVisible();
  await page.getByRole('button', { name: 'Work', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
  await page.getByRole('button', { name: 'Use classic UI' }).click();
  await expect(page.getByLabel('Primary')).toBeHidden();
  await page.screenshot({ path: 'test-results/classic-fallback-375.png', fullPage: true });
});

for (const width of [320, 768, 1280, 1440]) {
  test(`Presence keeps the primary action usable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/?ui=presence');
    await expect(page.getByLabel('Ask Jasper')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start my briefing' })).toBeVisible();
  });
}

test('Presence survives 200% zoom without covering the command dock', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/?ui=presence');
  await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
  await expect(page.getByLabel('Ask Jasper')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
});

test('Presence exposes a stop action while a voice session is connecting', async ({ page, baseURL }) => {
  // Hold the real microphone-await boundary: a missing device/permission must
  // not race the connecting state out of the DOM before Stop can be exercised.
  await page.addInitScript(() => {
    localStorage.setItem('jasper-voice-provider-mode', 'openai-realtime');
    if (navigator.serviceWorker) navigator.serviceWorker.register = async () => { throw new DOMException('Service workers disabled in fixture', 'NotAllowedError'); };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: () => {
      (window as any).__presenceMicRequested = true;
      return new Promise((_resolve, reject) => { (window as any).__rejectPresenceMic = reject; });
    } });
  });
  await page.route('**/*', route => {
    const request = route.request();
    const fixtureAsset = new URL(request.url()).origin === new URL(baseURL!).origin
      && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType());
    return fixtureAsset ? route.continue() : route.abort();
  });
  await page.goto('/?ui=presence');
  await page.getByRole('button', { name: 'Start voice session' }).click();
  const stopVoice = page.getByRole('button', { name: 'Stop voice session' });
  await expect.poll(() => page.evaluate(() => (window as any).__presenceMicRequested === true)).toBe(true);
  await expect(stopVoice).toBeVisible();
  await stopVoice.click();
  await expect(page.getByRole('button', { name: 'Start voice session' })).toBeVisible();
});

test('Presence Voice exposes and persists Realtime model preferences', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    if (navigator.serviceWorker) navigator.serviceWorker.register = async () => { throw new DOMException('Service workers disabled in fixture', 'NotAllowedError'); };
  });
  await page.route('**/*', route => {
    const request = route.request();
    const fixtureAsset = new URL(request.url()).origin === new URL(baseURL!).origin
      && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType());
    return fixtureAsset ? route.continue() : route.abort();
  });
  await page.goto('/?ui=presence');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Voice', exact: true }).click();

  const model = page.getByRole('combobox', { name: 'Realtime model' });
  const effort = page.getByRole('combobox', { name: 'Realtime reasoning effort' });
  await expect(model).toHaveValue('gpt-realtime-2.1');
  await expect(page.getByRole('button', { name: 'Turn hands-free listening on' })).toBeVisible();
  await expect(page.getByText("A bare wake phrase opens listening silently. Jasper only starts the briefing when you ask for it.")).toBeVisible();
  await model.selectOption('gpt-realtime-2');
  await effort.selectOption('medium');
  // Scope to the preferences section: the app also mounts a persistent
  // role="status" live region for model-fallback announcements.
  const preferences = page.getByRole('region', { name: 'OpenAI Realtime' });
  await expect(preferences.getByRole('status')).toContainText('increase response time and usage cost');
  await expect.poll(() => page.evaluate(() => ({
    model: localStorage.getItem('jasper-openai-realtime-model-v1'),
    effort: localStorage.getItem('jasper-openai-realtime-reasoning-v1'),
  }))).toEqual({ model: 'gpt-realtime-2', effort: 'medium' });
});

test('Setup traps focus, reports core readiness separately, and restores focus', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('jasper-first-run-setup-v1', 'dismissed'));
  await page.goto('/?ui=presence');
  const opener = page.getByRole('button', { name: 'Finish core setup' });
  await opener.focus();
  await opener.click();
  const dialog = page.getByRole('dialog', { name: /Jasper Setup|I'm Jasper|almost talking to Jasper/ });
  await expect(dialog).toBeVisible();
  await expect(page.getByText("You're live.")).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});
