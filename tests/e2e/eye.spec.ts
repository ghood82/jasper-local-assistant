import { expect, test as base, type Page } from '@playwright/test';

// SwiftShader state is process-wide. A fresh browser per case prevents prior
// graphics workloads from starving creation of a later isolated context.
const test = base.extend({
  context: async ({ playwright, browserName, launchOptions, contextOptions, baseURL, serviceWorkers }, use) => {
    const browser = await playwright[browserName].launch(launchOptions);
    try {
      const context = await browser.newContext({ ...contextOptions, baseURL, serviceWorkers });
      await use(context);
    } finally {
      // Close the owned process directly; a separate context.close protocol
      // round-trip can stall before process cleanup after software-GL work.
      await browser.close();
    }
  },
});

async function seedSavedOrbView(page: Page) {
  // Seed this tab once without allocating a throwaway WebGL renderer. The
  // session marker prevents reloads from restoring or repairing preferences.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('eye-preferences-seeded') === '1') return;
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper.orbMode', '1');
    sessionStorage.setItem('eye-preferences-seeded', '1');
  });
}

test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = async () => { throw new Error('Device access blocked in isolated Eye tests'); };
      navigator.mediaDevices.getDisplayMedia = async () => { throw new Error('Screen access blocked in isolated Eye tests'); };
    }
    window.speechSynthesis.speak = () => {};
  });
});

test('3D eye renders synthetic speech state and releases bloom buffers on unmount', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/tests/e2e/fixtures/eye.html');
  await expect(page.locator('canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).eyeRasterizedDraws())).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Toggle sample speech' }).click();
  await expect(page.getByLabel('Unavailable count')).toHaveText('0');
  await page.screenshot({ path: testInfo.outputPath('jasper-eye.png') });
  await page.getByRole('button', { name: 'Toggle eye', exact: true }).click();
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as Window & { eyeReleased?: unknown }).eyeReleased)).toMatchObject({ composer: 1, bloom: 1 });
  expect(errors).toEqual([]);
});

test('partial initialization releases its composer and reports fallback', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?failInit=1');
  await expect(page.getByLabel('Unavailable count')).toHaveText('1');
  await expect.poll(() => page.evaluate(() => (window as Window & { eyeReleased?: unknown }).eyeReleased)).toMatchObject({ composer: 1, bloom: 0 });
});

test('retina postprocessing buffers match the canvas before and after resizing', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'devicePixelRatio', { value: 2 }));
  await page.goto('/tests/e2e/fixtures/eye.html');
  const canvas = page.locator('canvas');
  await expect(canvas).toBeVisible();
  for (const size of [400, 600]) {
    await canvas.evaluate((element, size) => {
      element.parentElement!.style.width = `${size}px`;
      element.parentElement!.style.height = `${size}px`;
    }, size);
    await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.width)).toBe(size * 2);
    await expect.poll(() => page.evaluate(() => (window as any).eyeBufferSize)).toEqual({ width: size * 2, height: size * 2 });
  }
});

test('lost graphics context releases the eye and reports fallback', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html');
  await expect(page.locator('canvas')).toBeVisible();
  await page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
    canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext();
  });
  await expect(page.getByLabel('Unavailable count')).toHaveText('1');
  await expect.poll(() => page.evaluate(() => (window as Window & { eyeReleased?: unknown }).eyeReleased)).toMatchObject({ composer: 1, bloom: 1 });
});

test('saved Orb view restores and exiting it persists across a page reload', async ({ page }) => {
  await page.route('http://127.0.0.1:49998/**', route => route.abort());
  await page.route('http://127.0.0.1:8787/**', route => route.abort());
  await seedSavedOrbView(page);
  await page.goto('/?ui=classic');
  await expect(page.getByRole('button', { name: 'Exit orb mode', exact: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Exit orb mode', exact: true }).first().click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper.orbMode'))).toBe('0');
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Dashboard sections' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Exit orb mode', exact: true })).toHaveCount(0);
});


test('a geometry cleanup failure still releases composer, bloom and graphics context', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?failDispose=1');
  await expect(page.locator('canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Toggle eye', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).eyeReleased)).toMatchObject({ composer: 1, bloom: 1, contexts: 1 });
});

test('missing optional bloom internal preserves 3D rendering with a visible warning', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?missingBloomInternal=1');
  await expect(page.locator('p[role="status"]')).toHaveText('Glow effects unavailable. 3D visuals remain active.');
  await expect(page.getByLabel('Unavailable count')).toHaveText('0');
  await expect.poll(() => page.evaluate(() => (window as any).eyeDraws())).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => (window as any).eyeReleased.bloom)).toBe(1);
  const resizes = await page.evaluate(() => (window as any).eyeReleased.bloomResizes);
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.locator('canvas').evaluate(canvas => { canvas.parentElement!.style.width = '500px'; });
  await expect.poll(() => page.locator('canvas').evaluate(canvas => canvas.getBoundingClientRect().width)).toBe(500);
  expect(await page.evaluate(() => (window as any).eyeReleased.bloomResizes)).toBe(resizes);
  await page.getByRole('button', { name: 'Toggle eye', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).eyeReleased)).toMatchObject({ composer: 1, bloom: 1, contexts: 1 });
});

test('idle rendering is capped and reduced motion changes are honored during speech', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?manualFrames=1');
  await expect(page.locator('canvas')).toBeVisible();
  const idle = await page.evaluate(() => (window as any).advanceEyeFrames(60));
  expect(idle).toBeGreaterThan(0); expect(idle).toBeLessThanOrEqual(31);
  await page.getByRole('button', { name: 'Toggle sample speech' }).click();
  const active = await page.evaluate(() => (window as any).advanceEyeFrames(60));
  expect(active - idle).toBeGreaterThan(50);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Dispatch the same media event deterministically with the controlled rAF clock.
  await page.evaluate(() => { (window as any).eyeMotionQuery.dispatchEvent(new Event('change')); });
  await expect.poll(() => page.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  const reduced = await page.evaluate(() => (window as any).advanceEyeFrames(60));
  expect(reduced - active).toBeLessThanOrEqual(31);
  expect(await page.evaluate(() => (window as any).eyeRasterizedDraws())).toBe(0);
});

for (const route of ['Settings', 'Alerts']) test(`Orb ${route} exit persists the dashboard on reload`, async ({ page }) => {
  await seedSavedOrbView(page);
  await page.goto('/?ui=classic');
  await page.getByRole('button', { name: route, exact: true }).first().click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper.orbMode'))).toBe('0');
  await page.reload();
  await expect(page.getByRole('navigation', { name: 'Dashboard sections' })).toBeVisible();
});

test('simplified visuals is available without developer mode and survives reload', async ({ page }) => {
  await seedSavedOrbView(page);
  await page.goto('/?ui=classic');
  const control = page.getByRole('button', { name: 'Simplified visuals', exact: true });
  await control.waitFor({ state: 'visible' });
  await expect(control).toHaveAttribute('aria-pressed', 'false');
  await control.click();
  await expect(control).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await control.waitFor({ state: 'visible' });
  await expect(control).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => localStorage.getItem('jasper.simplifiedOrb'))).toBe('1');
});


test('repeated mount cycles release every graphics context', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?manualRasterFrames=1');
  for (let cycle = 1; cycle <= 5; cycle++) {
    await expect(page.locator('canvas')).toBeVisible();
    // Each fresh real context/composer rasterizes once; continuous software-GL
    // bloom work between driver actions is unrelated to the disposal contract.
    await page.evaluate(() => (window as any).advanceEyeFrames(1, 1000 / 30));
    expect(await page.evaluate(() => (window as any).eyeRasterizedDraws())).toBe(cycle);
    await page.getByRole('button', { name: 'Toggle eye', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).eyeReleased)).toMatchObject({ composer: cycle, bloom: cycle, contexts: cycle });
    if (cycle < 5) await page.getByRole('button', { name: 'Toggle eye', exact: true }).click();
  }
});


test('real Orb consumer caps armed but silent redraws', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?orbConsumer=1&wakeArmed=1&manualFrames=1');
  await expect(page.getByRole('button', { name: 'Simplified visuals', exact: true })).toHaveAttribute('aria-pressed', 'false');
  const draws = await page.evaluate(() => (window as any).advanceEyeFrames(120, 1000 / 120));
  expect(draws).toBeGreaterThan(0);
  expect(draws).toBeLessThanOrEqual(31);
});

test('no WebGL context gives an accurate disabled 2D control and recovery guidance', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?orbConsumer=1&noWebGL=1');
  const control = page.getByRole('button', { name: 'Simplified visuals', exact: true });
  await expect(control).toHaveAttribute('aria-pressed', 'true');
  await expect(control).toHaveText('2D');
  await expect(control).toBeDisabled();
  await expect(control).toHaveAttribute('aria-describedby', 'orb-graphics-fallback');
  await expect(page.locator('#orb-graphics-fallback')).toContainText('Exit and reopen Orb to retry');
  expect(await page.evaluate(() => localStorage.getItem('jasper.simplifiedOrb'))).toBeNull();
});

test('composer construction failure releases its not-yet-adopted render target', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?failComposer=1');
  await expect(page.getByLabel('Unavailable count')).toHaveText('1');
  await expect.poll(() => page.evaluate(() => (window as any).eyeReleased)).toMatchObject({ composer: 0, targets: 1, contexts: 1 });
});

for (const api of ['legacyMotion', 'staticMotion']) test(`${api} preference support preserves rendering`, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/tests/e2e/fixtures/eye.html?${api}=1&manualFrames=1`);
  await expect(page.getByLabel('Unavailable count')).toHaveText('0');
  await page.getByRole('button', { name: 'Toggle sample speech' }).click();
  const reduced = await page.evaluate(() => (window as any).advanceEyeFrames(60));
  expect(reduced).toBeGreaterThan(0); expect(reduced).toBeLessThanOrEqual(31);
  if (api === 'legacyMotion') {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => (window as any).eyeMotionQuery.dispatchEvent(new Event('change')));
    expect(await page.evaluate(() => (window as any).advanceEyeFrames(60)) - reduced).toBeGreaterThan(50);
  }
  await page.getByRole('button', { name: 'Toggle eye', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).eyeReleased)).toMatchObject({
    composer: 1, contexts: 1, legacyAdds: api === 'legacyMotion' ? 1 : 0, legacyRemoves: api === 'legacyMotion' ? 1 : 0,
  });
});

test('changing the unavailable callback keeps the live renderer and uses the latest callback', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?inlineCallback=1');
  await page.getByRole('button', { name: 'Toggle sample speech' }).click();
  expect(await page.evaluate(() => (window as any).eyeReleased.contexts)).toBe(0);
  await expect(page.getByLabel('Unavailable count')).toHaveText('0');
  await page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.getContext('webgl2')!.getExtension('WEBGL_lose_context')!.loseContext());
  await expect(page.getByLabel('Unavailable count')).toHaveText('1');
});


test('StrictMode replay creates a fresh canvas and ignores released-context events', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/eye.html?strictMode=1');
  await expect(page.locator('canvas')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => (window as any).eyeDraws())).toBeGreaterThan(1);
  await expect(page.getByLabel('Unavailable count')).toHaveText('0');
  await expect.poll(() => page.evaluate(() => (window as any).eyeReleased)).toMatchObject({ composer: 1, contexts: 1 });
  await page.getByRole('button', { name: 'Toggle eye', exact: true }).click();
  await expect(page.locator('canvas')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => (window as any).eyeReleased)).toMatchObject({ composer: 2, contexts: 2 });
});
