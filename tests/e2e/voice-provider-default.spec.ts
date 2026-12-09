import { expect, test, type Page } from '@playwright/test';

const labels: Record<string, string> = {
  'gemini-live': 'Google Live 2.5',
  'gemini-live-31': 'Google Live 3.8',
  'gemini-live-35-elevenlabs': 'Gemini 3.5 + ElevenLabs',
  'openai-realtime': 'OpenAI Realtime',
  'openai-realtime-elevenlabs': 'OpenAI + ElevenLabs',
  'cli-voice': 'Mac Voice + CLI',
};
const configuredDefault = (page: Page) => page.evaluate(async () => {
  // Use the actual Vite build configuration, including any local override.
  const modulePath = '/constants.ts';
  return (await import(modulePath)).DEFAULT_VOICE_PROVIDER as string;
});

for (const stored of [null, 'gemini-live', 'openai-realtime', 'cli-voice', 'invalid-provider'] as const) {
  test(`voice default preserves profile ${stored ?? 'new'}`, async ({ page }) => {
    const fixtureOrigin = new URL(String(test.info().project.use.baseURL)).origin;
    await page.route('**/*', route => new URL(route.request().url()).origin === fixtureOrigin ? route.continue() : route.abort());
    await page.addInitScript(value => {
      localStorage.setItem('jasper-first-run-setup-v1', 'complete');
      localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
      if (!sessionStorage.getItem('jasper-voice-fixture-seeded')) {
        if (value !== null) localStorage.setItem('jasper-voice-provider-mode', value);
        else localStorage.removeItem('jasper-voice-provider-mode');
        sessionStorage.setItem('jasper-voice-fixture-seeded', 'yes');
      }
    }, stored);
    await page.goto('/?ui=presence');
    const expected = labels[stored && labels[stored] ? stored : await configuredDefault(page)];
    expect(expected).toBeTruthy();
    await expect(page.locator('p[aria-live="polite"]').filter({ hasText: expected })).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe(stored);
    await page.reload();
    await expect(page.locator('p[aria-live="polite"]').filter({ hasText: expected })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe(stored);
  });
}

test('settings restored after startup close setup and switch the voice in the current window', async ({ page }) => {
  const origin = new URL(String(test.info().project.use.baseURL)).origin;
  let available = false;
  await page.addInitScript(() => {
    (window as any).jasperDesktop = { dashboardAuthority: async () => 'synthetic-test-dashboard' };
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.hostname === '127.0.0.1' && url.pathname === '/ui-settings' && available) {
      return route.fulfill({ json: {
        ok: true,
        values: { 'jasper-first-run-setup-v1': 'complete', 'jasper-voice-provider-mode': 'openai-realtime' },
      } });
    }
    return route.abort();
  });
  await page.goto('/?ui=presence');
  const wizard = page.getByRole('dialog');
  await expect(wizard).toBeVisible();
  available = true;
  await expect(wizard).toBeHidden({ timeout: 12000 });
  await expect(page.locator('p[aria-live="polite"]').filter({ hasText: 'OpenAI Realtime' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('jasper-first-run-setup-v1'))).toBe('complete');
});

test('first-run Google choice uses the configured Gemini default', async ({ page }) => {
  const fixtureOrigin = new URL(String(test.info().project.use.baseURL)).origin;
  let saved = false;
  await page.addInitScript(() => {
    (window as any).__JASPER_RUNTIME_CONFIG__ = { packaged: true, localAgentUrl: location.origin + '/__fixture-agent' };
    navigator.mediaDevices.getUserMedia = async () => { throw new Error('Fixture blocks media'); };
  });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === fixtureOrigin && url.pathname.startsWith('/__fixture-agent/')) {
      const action = route.request().method() === 'POST' ? route.request().postDataJSON()?.action : '';
      if (action === 'save_provider_credential') saved = true;
      await route.fulfill({ json: { ok: true, runtime: { providers: { geminiConfigured: saved } },
        providers: [{ id: 'gemini', configured: saved }], security: { killSwitch: false },
        accounts: [], items: [], todos: [], reminders: [], memories: [], documents: [], message: 'Synthetic helper ready.' } });
    } else if (url.origin === fixtureOrigin) await route.continue();
    else await route.abort();
  });
  await page.goto('/?ui=presence');
  expect(await page.evaluate(() => localStorage.getItem('jasper-first-run-setup-v1'))).toBeNull();
  const configured = await configuredDefault(page);
  const expected = configured.startsWith('gemini-live') ? configured : 'gemini-live-31';
  await page.getByRole('button', { name: 'Use Google Gemini', exact: true }).click();
  expect(await page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBeNull();
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await wizard.getByLabel('Gemini API key', { exact: true }).fill('synthetic-gemini-key');
  await wizard.getByRole('button', { name: 'Save Gemini access', exact: true }).click();
  await expect.poll(() => saved).toBe(true);
  await expect(wizard).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe(expected);
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe(expected);
});

async function installRefusalFixture(page: Page) {
  const fixtureOrigin = new URL(String(test.info().project.use.baseURL)).origin;
  const notifications: any[] = []; const completions: any[] = [];
  await page.clock.install(); // Own timers before React loads or schedules auto-arm.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === fixtureOrigin && url.pathname === '/services/jarvisService.ts') {
      // Only the provider boundary is replaced. App/lazy adapter and React
      // recovery controls run; no SDK, microphone or provider account is used.
      await route.fulfill({ contentType: 'text/javascript', body: `
        export class JarvisService {
          setInputMuted() {} setInputGated() {} setOutputMuted() {} stopVideoStream() {}
          isAssistantAudioActive() { return false; }
          async disconnect() {}
          async connect(...args) {
            window.__voiceFixtureAttempts = (window.__voiceFixtureAttempts || 0) + 1;
            window.__voiceFixtureProvider = args[9]?.voiceProviderMode;
            if (window.__voiceFixtureResult === 'success') { args[9]?.onReady?.(); return; }
            if (window.__voiceFixtureResult === 'network') throw new Error('Synthetic network failure');
            throw new Error('models/gemini-3.8-live is not found for this API version');
          }
        }
      ` });
    } else if (url.origin === fixtureOrigin && url.pathname.startsWith('/__fixture-agent/')) {
      const request = url.pathname.endsWith('/action') ? route.request().postDataJSON() : {};
      if (request.action === 'get_provider_client_config') await route.fulfill({ json: { ok: true, apiKey: 'synthetic-google-key' } });
      else if (request.action === 'claim_notifications') await route.fulfill({ json: { ok: true, notifications: notifications.splice(0, 1) } });
      else if (request.action === 'claim_home_intercom_message') await route.fulfill({ json: { ok: true, notifications: [] } });
      else if (request.action === 'complete_notification') { completions.push(request.args); await route.fulfill({ json: { ok: true } }); }
      else await route.fulfill({ status: 503, json: { ok: false, message: 'Synthetic fixture: unavailable' } });
    } else if (url.origin === fixtureOrigin) await route.continue();
    else await route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
    localStorage.setItem('jasper-voice-provider-mode', 'gemini-live-31');
    (window as any).__JASPER_RUNTIME_CONFIG__ = { packaged: true, localAgentUrl: location.origin + '/__fixture-agent' };
    (window as any).__voiceFixtureMediaRequests = 0;
    navigator.mediaDevices.getUserMedia = async () => { (window as any).__voiceFixtureMediaRequests++; throw new Error('Unexpected real media request'); };
  });
  await page.goto('/?orb=1');
  // Wait for the lazy shell and mocked provider boundary separately: cold CI
  // module loading is not part of the refusal notice's render deadline.
  await expect(page.getByRole('main', { name: 'Jasper voice-first orb mode' })).toBeVisible();
  // The orb's WebGL eye compiles its shaders on the first frame, which on CI's
  // software GPU can hold the main thread for a few seconds before auto-start.
  await expect.poll(() => page.evaluate(() => (window as any).__voiceFixtureAttempts || 0), { timeout: 15_000 }).toBe(1);
  await expect(page.getByRole('alert', { name: 'Google Live model unavailable' })).toBeVisible();
  return { notifications, completions,
    attempts: () => page.evaluate(() => (window as any).__voiceFixtureAttempts as number),
    noMedia: async () => expect(await page.evaluate(() => (window as any).__voiceFixtureMediaRequests)).toBe(0),
  };
}

test('Orb refusal blocks automatic and notification retries while manual controls remain usable', async ({ page }) => {
  const fixture = await installRefusalFixture(page);
  const handsFree = page.getByRole('button', { name: 'Hands-free: OFF', exact: true });
  await expect(handsFree).toBeEnabled(); expect(await fixture.attempts()).toBe(1);
  fixture.notifications.push({ id: 'synthetic-reminder', type: 'reminder', source: 'fixture', spokenText: 'Synthetic local reminder.', metadata: {} });
  await page.clock.fastForward(10_000);
  await expect.poll(() => page.evaluate(() => ((window as any).__JASPER_DIAGNOSTICS__ || []).filter((entry: any) => entry.event === 'voice:model_refusal_blocked').length)).toBeGreaterThan(0);
  await expect.poll(() => fixture.completions.length).toBe(1);
  expect(fixture.completions[0].error).toMatch(/Google Live could not use the selected model/);
  expect(await fixture.attempts()).toBe(1);
  await handsFree.click(); await expect.poll(fixture.attempts).toBe(2);
  await expect(handsFree).toBeEnabled();
  await page.getByRole('button', { name: 'Start Jasper voice', exact: true }).click();
  await expect.poll(fixture.attempts).toBe(3); await expect(handsFree).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe('gemini-live-31');
  await fixture.noMedia();
});

test('successful Hands-free recovery clears refusal guidance', async ({ page }) => {
  const fixture = await installRefusalFixture(page);
  await page.evaluate(() => { (window as any).__voiceFixtureResult = 'success'; });
  await page.getByRole('button', { name: 'Hands-free: OFF', exact: true }).click();
  await expect.poll(fixture.attempts).toBe(2);
  await expect(page.getByRole('button', { name: 'Hands-free: ON', exact: true })).toBeVisible();
  await expect(page.getByRole('alert', { name: 'Google Live model unavailable' })).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe('gemini-live-31');
  await fixture.noMedia();
});

test('an unrelated explicit retry failure clears stale model guidance', async ({ page }) => {
  const fixture = await installRefusalFixture(page);
  await page.evaluate(() => { (window as any).__voiceFixtureResult = 'network'; });
  await page.getByRole('button', { name: 'Start Jasper voice', exact: true }).click();
  await expect.poll(fixture.attempts).toBe(2);
  await expect(page.getByRole('alert', { name: 'Google Live model unavailable' })).toBeHidden();
  await expect.poll(() => page.evaluate(() => ((window as any).__JASPER_DIAGNOSTICS__ || []).filter((entry: any) => entry.event === 'voice:model_refusal_checked').at(-1)?.details.modelRefused)).toBe(false);
  await fixture.noMedia();
});

test('refusal survives another visual and explicit different-provider selection recovers', async ({ page }) => {
  const fixture = await installRefusalFixture(page);
  await page.getByRole('button', { name: 'Memory neural map', exact: true }).click();
  await expect.poll(() => page.evaluate(() => ((window as any).__JASPER_DIAGNOSTICS__ || []).some((entry: any) => entry.event === 'memory_map:open_requested'))).toBe(true);
  await expect(page.getByRole('alert', { name: 'Google Live model unavailable' })).toBeVisible();
  await page.getByRole('button', { name: 'Open Model Settings', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  await expect(page.getByRole('alert', { name: 'Google Live model unavailable' })).toBeVisible();
  await page.evaluate(() => { (window as any).__voiceFixtureResult = 'success'; });
  await page.getByRole('button', { name: 'Live 2.5', exact: true }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe('gemini-live');
  await expect(page.getByRole('alert', { name: 'Google Live model unavailable' })).toBeHidden();
  expect(await fixture.attempts()).toBe(1);
  await page.getByRole('button', { name: 'Start voice session', exact: true }).click();
  await expect.poll(fixture.attempts).toBe(2);
  expect(await page.evaluate(() => (window as any).__voiceFixtureProvider)).toBe('gemini-live');
  await expect(page.getByRole('button', { name: 'Stop voice session', exact: true })).toBeVisible();
  await fixture.noMedia();
});

test('classic shell retains refusal guidance until explicit model selection', async ({ page }) => {
  const fixture = await installRefusalFixture(page);
  await page.getByRole('button', { name: 'Open Model Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Use classic UI', exact: true }).click();
  await expect(page.getByText('Jasper voice', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert', { name: 'Google Live model unavailable' })).toBeVisible();
  await page.getByRole('button', { name: 'Live 2.5', exact: true }).click();
  await expect(page.getByRole('alert', { name: 'Google Live model unavailable' })).toBeHidden();
  expect(await fixture.attempts()).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe('gemini-live');
  await fixture.noMedia();
});
