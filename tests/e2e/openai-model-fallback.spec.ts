import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import fs from 'node:fs/promises';
import path from 'node:path';

// No app initialization, dev server, provider, microphone or HTTP requests.
// Actual App caller/routing wiring is covered by openai-realtime-callers-smoke.
let script: string, styles: string;
test.beforeAll(async () => {
  const fixture = path.resolve('tests/e2e/fixtures/openai-model-fallback.tsx');
  script = (await build({ entryPoints: [fixture], bundle: true, write: false, format: 'iife', define: { 'process.env.NODE_ENV': '"test"' } })).outputFiles[0].text;
  const content = await Promise.all([fixture, path.resolve('components/OpenAIModelFallbackNotice.tsx')].map(file => fs.readFile(file, 'utf8')));
  styles = (await postcss([tailwindcss({ content: content.map(raw => ({ raw, extension: 'tsx' })), corePlugins: { preflight: true } })]).process('@tailwind base; @tailwind utilities;', { from: undefined })).css;
});
for (const width of [320, 1280]) for (const mode of ['active', 'wake', 'call assist']) {
  test(`${mode} model notice is visible and dismissible at ${width}px`, async ({ page }) => {
    const errors: string[] = [], requests: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => { requests.push(route.request().url()); await route.abort(); });
    await page.setViewportSize({ width, height: 900 });
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>');
    await page.addStyleTag({ content: styles });
    await page.addScriptTag({ content: script });
    const notice = page.getByRole('complementary', { name: 'OpenAI voice model notice' });
    await expect(notice).toHaveCount(0);
    const liveRegion = page.getByRole('status', { name: 'OpenAI voice model updates' });
    await expect(liveRegion).toHaveCount(1);
    await expect(liveRegion).toHaveText('');
    await liveRegion.evaluate(node => { (window as any).__noticeRegion = node; });
    const trigger = page.getByRole('button', { name: `Simulate ${mode} fallback` });
    await trigger.focus(); await page.keyboard.press('Enter');
    await expect(trigger).toBeFocused();
    await expect(notice).toBeVisible();
    await expect(liveRegion).toContainText('gpt-realtime-2-fixture');
    expect(await liveRegion.evaluate(node => node === (window as any).__noticeRegion)).toBe(true);
    await expect(notice).toContainText('gpt-realtime-2.1 could not start this session.');
    await expect(liveRegion).toContainText('gpt-realtime-2.1 could not start this session.');
    await expect(notice).not.toContainText('account');
    await expect(liveRegion).not.toContainText('account');
    await expect(notice).toContainText('Your saved model choice is unchanged.');
    const box = await notice.boundingBox(); expect(box).not.toBeNull(); expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await page.getByRole('button', { name: 'Change shell' }).click();
    await expect(page.getByRole('heading', { name: 'Orb fixture' })).toBeVisible();
    await expect(notice).toBeVisible();
    const dismiss = page.getByRole('button', { name: 'Dismiss model notice' });
    await dismiss.focus(); await expect(dismiss).toBeFocused(); await page.keyboard.press('Enter');
    await expect(notice).toHaveCount(0);
    await expect(liveRegion).toHaveText('');
    expect(await liveRegion.evaluate(node => node === (window as any).__noticeRegion)).toBe(true);
    expect(errors).toEqual([]); expect(requests).toEqual([]);
  });
}
