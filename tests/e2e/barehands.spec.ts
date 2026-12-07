import { expect, test } from '@playwright/test';

const fixture = '/tests/e2e/fixtures/barehands.html';
test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(baseURL!).origin) return route.abort();
    return route.continue();
  });
  await page.addInitScript(() => {
    (window as any).cameraRequests = 0;
    (window as any).workerRequests = 0;
    (window as any).Worker = class { constructor() { (window as any).workerRequests++; throw new Error("Worker start blocked by offline fixture"); } };
    navigator.mediaDevices.getUserMedia = async () => { (window as any).cameraRequests++; throw new Error('Device access blocked by offline fixture'); };
    navigator.mediaDevices.getDisplayMedia = async () => { throw new Error('Screen access blocked by offline fixture'); };
    speechSynthesis.speak = () => {};
  });
});

test('default-off evaluation ignores a saved enabled preference', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('jasper.semiHeadlessMode.v2', 'true'));
  await page.goto(fixture);
  await expect(page.getByLabel('Evaluation active')).toHaveText('false');
  await page.getByRole('button', { name: 'Toggle evaluation' }).click();
  await expect(page.getByLabel('Evaluation active')).toHaveText('false');
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).cameraRequests)).toBe(0);
});

test('explicit camera activation waits for helper, delivers queued cards and unmounts', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__JASPER_RUNTIME_CONFIG__ = { barehandsEvaluation: true };
    (window as any).helperCalls = 0;
    (window as any).jasperDesktop = { barehandsConfig: async () => {
      (window as any).helperCalls++;
      return { apiUrl: 'http://127.0.0.1:43196', token: 'offline-fixture-token-'.repeat(3) };
    } };
  });
  await page.route('**/barehands/stage.html?**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><script>window.commands=[];addEventListener("message",e=>{if(e.data.type==="jasper-cmd")window.commands.push(...e.data.cmds)})</script>' }));
  await page.goto(fixture);
  await page.getByRole('button', { name: 'Toggle evaluation' }).click();
  await expect(page.getByRole('button', { name: 'Enable camera and hands' })).toBeVisible();
  expect(await page.evaluate(() => (window as any).helperCalls)).toBe(0);
  await page.getByRole('button', { name: 'Queue fixture card' }).click();
  await page.getByRole('button', { name: 'Enable camera and hands' }).click();
  await expect(page.getByTitle('Jasper glass board')).toBeVisible();
  await expect.poll(() => page.frames().find(frame => frame.url().includes('/barehands/stage.html'))?.evaluate(() => (window as any).commands)).toContainEqual({ a: 'add_card', title: 'Queued fixture' });
  expect(await page.evaluate(() => (window as any).helperCalls)).toBe(1);
  await page.getByRole('button', { name: 'Unmount overlay' }).click();
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).cameraRequests)).toBe(0);
});

test('late helper response after dismissal cannot mount a camera frame', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__JASPER_RUNTIME_CONFIG__ = { barehandsEvaluation: true };
    (window as any).jasperDesktop = { barehandsConfig: () => new Promise(resolve => { (window as any).resolveHelper = resolve; }) };
  });
  await page.goto(fixture);
  await page.getByRole('button', { name: 'Toggle evaluation' }).click();
  await page.getByRole('button', { name: 'Enable camera and hands' }).click();
  await expect(page.getByText('Opening local glass helper…')).toBeVisible();
  await page.getByRole('button', { name: 'Unmount overlay' }).click();
  await page.evaluate(() => (window as any).resolveHelper({ apiUrl: 'http://127.0.0.1:43196', token: 'offline-fixture-token-'.repeat(3) }));
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).cameraRequests)).toBe(0);
});


for (const denial of [403, 429, 200]) test(`governed gesture denial HTTP ${denial} cannot start camera or commands`, async ({ page }) => {
  await page.route('**/action', route => route.fulfill({ status: denial, json: { ok: false, message: 'Synthetic governed gesture denial' } }));
  await page.goto('/tests/e2e/fixtures/gesture-approval.html');
  await page.getByRole('button', { name: 'Jasper', exact: true }).click();
  await expect(page.getByText(/Synthetic governed gesture denial/).first()).toBeVisible();
  await expect(page.getByLabel('Camera attempts')).toHaveText('0');
  await expect(page.getByLabel('Gesture commands')).toHaveText('0');
  expect(await page.evaluate(() => (window as any).workerRequests)).toBe(0);
});

test('missing session acknowledgement also keeps gesture camera off', async ({ page }) => {
  await page.route('**/action', route => route.fulfill({ json: { ok: true, gestureControl: {} } }));
  await page.goto('/tests/e2e/fixtures/gesture-approval.html');
  await page.getByRole('button', { name: 'Jasper', exact: true }).click();
  await expect(page.getByText('The local agent did not acknowledge a gesture session.')).toBeVisible();
  await expect(page.getByLabel('Camera attempts')).toHaveText('0');
});

for (const succeeds of [false, true]) test(`board reports save result only after ${succeeds ? 'acknowledgement' : 'denial'}`, async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__JASPER_RUNTIME_CONFIG__ = { barehandsEvaluation: true };
    (window as any).jasperDesktop = { barehandsConfig: async () => ({ apiUrl: 'http://127.0.0.1:43196', token: 'synthetic-test-token-'.repeat(3) }) };
  });
  await page.route('**/barehands/stage.html?**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><script>window.results=[];addEventListener("message",e=>{if(e.data.type==="jasper-remember-result")window.results.push(e.data)})</script>' }));
  let received = false;
  let respond: () => void = () => {};
  await page.route('**/action', async route => {
    received = true;
    await new Promise<void>(resolve => { respond = resolve; });
    await route.fulfill({ status: succeeds ? 200 : 403, json: succeeds ? { ok: true, memory: { id: 'acknowledged-memory' } } : { ok: false, message: 'Synthetic save denied' } });
  });
  await page.goto(fixture);
  await page.getByRole('button', { name: 'Toggle evaluation' }).click();
  await page.getByRole('button', { name: 'Enable camera and hands' }).click();
  await expect(page.getByTitle('Jasper glass board')).toBeVisible();
  const frame = page.frames().find(frame => frame.url().includes('/barehands/stage.html'))!;
  await frame.evaluate(() => parent.postMessage({ type: 'jasper-barehands', event: 'flick', direction: 'right', requestId: 'isolated-request', title: 'Synthetic card', body: 'Synthetic content', kind: 'note' }, location.origin));
  await expect.poll(() => received).toBe(true);
  expect(await frame.evaluate(() => (window as any).results)).toEqual([]);
  respond();
  await expect.poll(() => frame.evaluate(() => (window as any).results)).toContainEqual(expect.objectContaining({ type: 'jasper-remember-result', requestId: 'isolated-request', ok: succeeds }));
  expect(await page.evaluate(() => (window as any).cameraRequests)).toBe(0);
});
