import { expect, test } from '@playwright/test';

test.use({ ...(process.env.JASPER_E2E_BASE_URL ? { baseURL: process.env.JASPER_E2E_BASE_URL } : {}), serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  const ownOrigin = new URL(String(test.info().project.use.baseURL)).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === ownOrigin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Fixture blocks media', 'NotAllowedError'); };
    (window as any).__JASPER_RUNTIME_CONFIG__ = { packaged: true, localAgentUrl: 'http://127.0.0.1:14267' };
  });
});
const mockHeaders = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type,x-jasper-request-id,x-jasper-setup-consent', 'access-control-allow-methods': 'GET,POST,OPTIONS' };

test('guided setup retains welcome and focus, saves AI access inline, and finishes with optional steps skipped', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const errors: string[] = [];
  const saved: any[] = [];
  let configured = false;
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://127.0.0.1:14267/**', async route => {
    const request = route.request();
    const headers = mockHeaders;
    if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers }); return; }
    const action = request.method() === 'POST' ? request.postDataJSON()?.action : '';
    if (action === 'save_provider_credential') {
      saved.push(request.postDataJSON());
      configured = true;
    }
    const body = {
      ok: true,
      runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: { openaiConfigured: configured } },
      providers: [{ id: 'openai', configured }],
      security: { killSwitch: false },
      nativeContext: { permissionMatrix: [] },
      accounts: [], items: [], todos: [], reminders: [], memories: [], documents: [],
      message: action === 'save_provider_credential' ? 'Test provider access saved.' : 'Test helper ready.',
    };
    await route.fulfill({ json: body, headers });
  });
  await page.goto('/?ui=presence');
  const welcome = page.getByRole('dialog', { name: "I'm Jasper." });
  await expect(welcome).toBeVisible();
  await expect(welcome.getByRole('button', { name: 'Use OpenAI', exact: true })).toBeVisible();
  await welcome.getByRole('button', { name: 'Use OpenAI', exact: true }).click();
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await expect(wizard).toBeVisible();
  await expect(wizard.getByRole('heading', { name: 'Connect AI access', exact: true })).toBeVisible();
  const save = wizard.getByRole('button', { name: 'Save OpenAI access', exact: true });
  await save.click();
  await expect(wizard.getByText('OpenAI API key is required before saving.')).toBeVisible();
  expect(saved).toHaveLength(0);
  await wizard.getByLabel('OpenAI API key', { exact: true }).fill('setup-test-key');
  await save.click();
  await expect(wizard.getByText('Test provider access saved.')).toBeVisible();
  await expect(wizard.getByLabel('OpenAI API key', { exact: true })).toHaveValue('');
  expect(saved).toHaveLength(1);
  expect(saved[0].args).toMatchObject({ provider: 'openai', apiKey: 'setup-test-key' });
  const finish = wizard.getByRole('button', { name: 'Finish setup', exact: true }).last();
  await expect(finish).toBeEnabled();
  await finish.focus();
  await page.keyboard.press('Tab');
  expect(await wizard.evaluate(element => element.contains(document.activeElement))).toBe(true);
  await page.screenshot({ path: test.info().outputPath('setup-review-1440.png'), fullPage: true });
  await finish.click();
  await expect(wizard).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('jasper-first-run-setup-v1'))).toBe('complete');
  expect(errors).toEqual([]);
});

test('1-click CLI login finishes setup with zero API keys and selects Mac Voice', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const routeSaves: any[] = [];
  let cliReady = false;
  await page.route('http://127.0.0.1:14267/**', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: mockHeaders }); return; }
    const payload = request.method() === 'POST' ? request.postDataJSON() : {};
    if (payload.action === 'save_model_routes') {
      routeSaves.push(payload.args);
      cliReady = true;
    }
    await route.fulfill({
      headers: mockHeaders,
      json: {
        ok: true,
        runtime: {
          localAgent: { baseUrl: 'http://127.0.0.1:14267' },
          providers: {
            openaiConfigured: false,
            geminiConfigured: false,
            cliBrainConfigured: cliReady,
            cliBrainProvider: cliReady ? 'claude-subscription' : '',
            cliBrainLabel: cliReady ? 'Claude (your Claude subscription)' : '',
          },
        },
        components: cliReady ? [{ id: 'brain', route: { provider: 'claude-subscription' } }] : [],
        accessRegistry: {
          providers: [
            { id: 'claude-code', routerProviderId: 'claude-subscription', label: 'Claude Code', category: 'local-account-provider', installed: true, signedIn: true, configured: true, routes: [{ id: 'claude-code:local-session', type: 'local-session', supported: true, configured: true, installed: true, signedIn: true, status: 'available' }] },
            { id: 'codex-cli', routerProviderId: 'chatgpt-subscription', label: 'Codex CLI', category: 'local-account-provider', installed: true, signedIn: true, configured: true, routes: [{ id: 'codex-cli:local-session', type: 'local-session', supported: true, configured: true, installed: true, signedIn: true, status: 'available' }] },
            { id: 'gemini-cli', routerProviderId: 'gemini-subscription', label: 'Gemini CLI', category: 'local-account-provider', installed: false, signedIn: false, configured: false, routes: [{ id: 'gemini-cli:local-session', type: 'local-session', supported: true, configured: false, installed: false, signedIn: false, status: 'needs-setup' }] },
          ],
        },
        security: { killSwitch: false },
        nativeContext: { permissionMatrix: [] },
        accounts: [], items: [], todos: [], reminders: [], memories: [], documents: [],
        message: payload.action === 'save_model_routes' ? 'Claude CLI applied to all Jasper features.' : 'Ready.',
      },
    });
  });
  await page.goto('/?ui=presence');
  const welcome = page.getByRole('dialog', { name: "I'm Jasper." });
  await expect(welcome).toBeVisible();
  await welcome.getByRole('button', { name: 'Use my CLI login', exact: true }).click();
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  const finish = wizard.getByRole('button', { name: 'Finish setup', exact: true });
  await expect(finish).toBeDisabled();
  await expect(wizard.getByRole('button', { name: 'Use existing Gemini login', exact: true })).toBeDisabled();
  await wizard.getByRole('button', { name: 'Use existing Claude login', exact: true }).click();
  await expect(wizard.getByText('Claude CLI applied to all Jasper features.')).toBeVisible();
  expect(routeSaves).toEqual([{ allComponents: true, route: { provider: 'claude-subscription' } }]);
  expect(await page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe('cli-voice');
  await expect(finish).toBeEnabled();
  await finish.click();
  await expect(wizard).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('jasper-first-run-setup-v1'))).toBe('complete');
});

test('setup remains usable on a narrow screen and does not finish with an unavailable helper', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('http://127.0.0.1:14267/**', route => route.fulfill({
    json: { ok: true, runtime: { providers: { openaiConfigured: true } }, security: { killSwitch: false } },
    headers: mockHeaders,
  }));
  await page.goto('/?ui=presence');
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await expect(wizard).toBeVisible();
  await wizard.getByRole('button', { name: 'OpenAI', exact: true }).click();
  await expect(wizard.getByLabel('OpenAI API key', { exact: true })).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Finish setup', exact: true }).last()).toBeDisabled();
  const dimensions = await wizard.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth }));
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1);
  await page.screenshot({ path: test.info().outputPath('setup-review-390.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await expect(wizard).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('jasper-first-run-setup-v1'))).toBe('dismissed');
});


test('setup requires a known safety status before marking core setup complete', async ({ page }) => {
  await page.route('http://127.0.0.1:14267/**', route => route.fulfill({
    json: { ok: true, runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: { openaiConfigured: true } } },
    headers: mockHeaders,
  }));
  await page.goto('/?ui=presence');
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await expect(wizard).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Finish setup', exact: true }).last()).toBeDisabled();
});


test('failed saves preserve runtime and voice, compatible text saves preserve voice and cloud saves reset routing', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jasper-ai-runtime-mode', 'google');
    localStorage.setItem('jasper-voice-provider-mode', 'gemini-live');
  });
  const saves: any[] = [];
  let failSave = true;
  await page.route('http://127.0.0.1:14267/**', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: mockHeaders }); return; }
    const payload = request.method() === 'POST' ? request.postDataJSON() : {};
    if (payload.action === 'save_provider_credential') {
      saves.push(payload.args);
      await route.fulfill({ json: { ok: !failSave, message: failSave ? 'Synthetic credential save rejected.' : 'Synthetic credential saved.' }, headers: mockHeaders });
      return;
    }
    await route.fulfill({ json: { ok: true, runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: { openaiConfigured: false, openaiCompatibleEndpoint: true, openaiBaseUrl: 'https://compatible.example/v1' } }, security: { killSwitch: false } }, headers: mockHeaders });
  });
  const preferences = () => page.evaluate(() => [localStorage.getItem('jasper-ai-runtime-mode'), localStorage.getItem('jasper-voice-provider-mode')]);
  await page.goto('/?ui=presence');
  await page.getByRole('dialog').getByRole('button', { name: 'Use OpenAI', exact: true }).click();
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  expect(await preferences()).toEqual(['google', 'gemini-live']);
  await expect(wizard.getByText(/Current OpenAI route: https:\/\/compatible.example\/v1/)).toBeVisible();
  await wizard.getByLabel('OpenAI API key', { exact: true }).fill('synthetic-cloud-key');
  await wizard.getByRole('button', { name: 'Save OpenAI access', exact: true }).click();
  await expect(wizard.getByText(/Synthetic credential save rejected/)).toBeVisible();
  expect(await preferences()).toEqual(['google', 'gemini-live']);
  expect(saves[0].settings).toEqual({ baseUrl: '', textModel: '', imageModel: '', realtimeModel: '', realtimeReasoningEffort: '' });
  failSave = false;
  await wizard.getByRole('button', { name: 'Compatible API', exact: true }).click();
  await wizard.getByLabel('API key', { exact: true }).fill('synthetic-compatible-key');
  await wizard.getByLabel('Base URL', { exact: true }).fill('https://compatible.example/v1');
  await wizard.getByLabel('Text model', { exact: true }).fill('fixture-text');
  await wizard.getByRole('button', { name: 'Save compatible API access', exact: true }).click();
  await expect(wizard.getByText('Synthetic credential saved.')).toBeVisible();
  expect(await preferences()).toEqual(['openai', 'gemini-live']);
  expect(saves[1].settings).toMatchObject({ baseUrl: 'https://compatible.example/v1', textModel: 'fixture-text' });
});

test('Calendar errors stay errors and CLI probes require an explicit accepted dialog', async ({ page }) => {
  const calls: any[] = [];
  await page.route('http://127.0.0.1:14267/**', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: mockHeaders }); return; }
    const payload = request.method() === 'POST' ? request.postDataJSON() : {};
    calls.push(payload);
    if (new URL(request.url()).pathname === '/setup/cli-consent') {
      expect(request.headers()['x-jasper-setup-consent']).toBe('dashboard');
      return route.fulfill({ json: { ok: true, token: 'fixture-token', preview: 'Check CLI login?', message: 'Fixture CLI result.' }, headers: mockHeaders });
    }
    const calendar = payload.action === 'list_macos_calendars';
    await route.fulfill({ json: { ok: !calendar, message: calendar ? 'Synthetic Calendar permission denied.' : 'Fixture ready.', runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: { openaiConfigured: true } }, security: { killSwitch: false } }, headers: mockHeaders });
  });
  await page.goto('/?ui=presence');
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await wizard.getByRole('button', { name: /Connect optional services/ }).click();
  await wizard.getByRole('button', { name: 'Check Calendar', exact: true }).click();
  await expect(wizard.getByText(/Synthetic Calendar permission denied/)).toBeVisible();
  await expect(wizard.getByText(/Calendar checked\. 0 upcoming/)).toHaveCount(0);
  await wizard.getByRole('button', { name: /Connect AI access/ }).click();
  expect(calls.filter(call => call.action === 'check_local_account_auth')).toHaveLength(0);
  await wizard.getByRole('button', { name: 'Check CLI login', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Check CLI login', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => calls.filter(call => call.operation).map(call => call.operation)).toEqual(['prepare', 'cancel']);
  await wizard.getByRole('button', { name: 'Check CLI login', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Check CLI login', exact: true }).getByRole('button', { name: 'Run check', exact: true }).click();
  await expect.poll(() => calls.filter(call => call.operation).map(call => call.operation)).toEqual(['prepare', 'cancel', 'prepare', 'commit']);
  expect(calls.find(call => call.operation === 'commit')).toEqual({ operation: 'commit', token: 'fixture-token' });
  expect(calls.filter(call => call.action === 'check_local_account_auth')).toHaveLength(0);
});


test('environment-managed route and incomplete stored replacement remain explicit', async ({ page }) => {
  await page.route('http://127.0.0.1:14267/**', async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: mockHeaders }); return; }
    await route.fulfill({ headers: mockHeaders, json: {
      ok: true, runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: {
        openaiCompatibleEndpoint: true, openaiBaseUrl: 'https://managed.example/v1', openaiConfigured: true,
      } }, providers: [{ id: 'openai', label: 'OpenAI', configured: true, setupPending: true, settings: {} }],
      security: { killSwitch: false },
    } });
  });
  await page.goto('/?ui=presence');
  await page.getByRole('dialog').getByRole('button', { name: /Connect AI access/ }).click();
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await wizard.getByRole('button', { name: 'OpenAI', exact: true }).click();
  await expect(wizard.getByText(/Current OpenAI route: https:\/\/managed.example\/v1/)).toBeVisible();
  await expect(wizard.getByText(/Saved replacement incomplete for OpenAI/)).toBeVisible();
  await expect(wizard.getByText(/Existing runtime access may still be in use/)).toBeVisible();
});

test('Model Access preserves an unsaved base URL across CLI status refresh', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper.connectAiAdvancedOpen', '1');
  });
  let statusReads = 0;
  await page.route('http://127.0.0.1:14267/**', async route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: mockHeaders });
    const payload = req.method() === 'POST' ? req.postDataJSON() : {};
    if (payload.action === 'provider_credentials_status') statusReads++;
    return route.fulfill({ headers: mockHeaders, json: {
      ok: true, token: 'fixture-token', preview: 'Check CLI login?', message: 'Fixture status refreshed.', cliAuthAllowed: true,
      providers: [{ id: 'openai', configured: true, settings: { baseUrl: '', textModel: 'saved-cloud-model' } }],
      accessRegistry: { providers: [{ id: 'codex-cli', routerProviderId: 'chatgpt-subscription', label: 'Codex CLI', category: 'local-account-provider', installed: true, configured: false, routes: [] }] },
      runtime: { providers: { openaiConfigured: true } }, security: { killSwitch: false },
    } });
  });
  await page.goto('/?ui=presence');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const field = page.getByPlaceholder('http://127.0.0.1:11434/v1');
  await expect(field).toHaveValue('');
  await field.fill('https://unsaved.example.test/v1');
  const before = statusReads;
  await page.getByRole('button', { name: 'Check CLI login', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Check CLI login', exact: true }).getByRole('button', { name: 'Run check', exact: true }).click();
  await expect.poll(() => statusReads).toBeGreaterThan(before);
  await expect(field).toHaveValue('https://unsaved.example.test/v1');
  await page.getByRole('button', { name: /Llama with Ollama/ }).click();
  await expect(field).toHaveValue('http://127.0.0.1:11434/v1');
  await expect(page.getByLabel('Text Model', { exact: true })).toHaveValue('llama3.1:8b');
  const beforePresetRefresh = statusReads;
  await page.getByRole('button', { name: 'Check CLI login', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Check CLI login', exact: true }).getByRole('button', { name: 'Run check', exact: true }).click();
  await expect.poll(() => statusReads).toBeGreaterThan(beforePresetRefresh);
  await expect(field).toHaveValue('http://127.0.0.1:11434/v1');
  await expect(page.getByLabel('Text Model', { exact: true })).toHaveValue('llama3.1:8b');
});

test('closing setup while approval is prepared cancels the late proposal', async ({ page }) => {
  let release: (() => void) | undefined;
  const operations: string[] = [];
  await page.route('http://127.0.0.1:14267/**', async route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: mockHeaders });
    const payload = req.method() === 'POST' ? req.postDataJSON() : {};
    if (new URL(req.url()).pathname === '/setup/cli-consent') {
      operations.push(payload.operation);
      if (payload.operation === 'prepare') await new Promise<void>(resolve => { release = resolve; });
      return route.fulfill({ headers: mockHeaders, json: { ok: true, token: 'late-fixture-token', preview: 'Check CLI login?' } });
    }
    return route.fulfill({ headers: mockHeaders, json: { ok: true, runtime: { providers: { openaiConfigured: true } }, security: { killSwitch: false } } });
  });
  await page.goto('/?ui=presence');
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await wizard.getByRole('button', { name: /Connect AI access/ }).click();
  await wizard.getByRole('button', { name: 'Check CLI login', exact: true }).click();
  await expect.poll(() => operations).toEqual(['prepare']);
  await page.keyboard.press('Escape');
  await expect(wizard).toBeHidden();
  release!();
  await expect.poll(() => operations).toEqual(['prepare', 'cancel']);
  await expect(page.getByRole('alertdialog', { name: 'Check CLI login', exact: true })).toHaveCount(0);
});

test('Settings verifies a CLI login before replacing model routes and selecting Mac Voice', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-voice-provider-mode', 'gemini-live-31');
  });
  let verified = false;
  let saved = false;
  const approvals: string[] = [];
  await page.route('http://127.0.0.1:14267/**', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: mockHeaders });
    const payload = request.method() === 'POST' ? request.postDataJSON() : {};
    if (new URL(request.url()).pathname === '/setup/cli-consent') {
      approvals.push(payload.operation);
      if (payload.operation === 'commit') verified = true;
      return route.fulfill({ headers: mockHeaders, json: {
        ok: true, token: 'fixture-token', preview: 'Verify your local CLI login?',
      } });
    }
    if (payload.action === 'save_model_routes') {
      expect(verified).toBe(true);
      expect(payload.args).toEqual({ allComponents: true, route: { provider: 'chatgpt-subscription' } });
      saved = true;
    }
    const account = { id: 'codex-cli', label: 'Codex CLI', category: 'local-account-provider',
      routerProviderId: 'chatgpt-subscription', installed: true, signedIn: verified, configured: verified, routes: [] };
    return route.fulfill({ headers: mockHeaders, json: {
      ok: true, cliAuthAllowed: true, accessRegistry: { providers: [account] },
      providers: [{ id: 'chatgpt-subscription', label: 'Codex CLI', defaultModel: 'default', suggestions: [] }],
      components: [{ id: 'brain', label: 'Quick answers', route: saved ? { provider: 'chatgpt-subscription', model: 'default' } : null }],
      runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: {} }, security: { killSwitch: false },
    } });
  });
  await page.goto('/?ui=presence');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const preset = page.getByRole('button', { name: 'Use OpenAI Codex CLI for all' });
  await preset.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => approvals).toEqual(['prepare', 'cancel']);
  expect(saved).toBe(false);
  expect(await page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe('gemini-live-31');
  await preset.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Run check', exact: true }).click();
  await expect.poll(() => approvals).toEqual(['prepare', 'cancel', 'prepare', 'commit']);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper-voice-provider-mode'))).toBe('cli-voice');
  expect(saved).toBe(true);
});

test('Finish setup rechecks a CLI login that expired while the wizard was open', async ({ page }) => {
  let verified = true;
  await page.route('http://127.0.0.1:14267/**', route => route.fulfill({ headers: mockHeaders, json: {
    ok: true, runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: {
      cliBrainConfigured: verified, cliBrainProvider: 'chatgpt-subscription',
    } }, accessRegistry: { providers: [{ id: 'gemini-cli', label: 'Gemini CLI (Code Assist)',
      category: 'local-account-provider', installed: true, signedIn: true, configured: true, routes: [] }] },
    security: { killSwitch: false },
  } }));
  await page.goto('/?ui=presence');
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  const finish = wizard.getByRole('button', { name: 'Finish setup' });
  await expect(finish).toBeEnabled();
  await expect(wizard.getByText(/Cached Google login found/)).toBeVisible();
  verified = false;
  await finish.click();
  await expect(wizard.getByText('Setup status changed.', { exact: false })).toBeVisible();
  await expect(finish).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('jasper-first-run-setup-v1'))).not.toBe('complete');
});

test('Allow Mac access asks macOS, falls back to the exact pane, and offers Quit & Reopen once Screen Recording is on', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route('http://127.0.0.1:14267/**', async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: mockHeaders }); return; }
    await route.fulfill({ headers: mockHeaders, json: {
      ok: true, runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: { openaiConfigured: true } },
      security: { killSwitch: false }, nativeContext: { permissionMatrix: [] },
    } });
  });
  await page.addInitScript(() => {
    const mac: any = { statuses: { microphone: 'not-determined', camera: 'denied', screen: 'denied' }, requests: [], opened: [], relaunched: 0 };
    (window as any).fixtureMac = mac;
    const answers: Record<string, () => any> = {
      microphone: () => { mac.statuses.microphone = 'granted'; return { status: 'granted', ok: true, next: 'done', message: 'Microphone is allowed.' }; },
      // In the real app a failed reset opens the exact pane and says one sentence.
      camera: () => ({ status: 'denied', ok: false, next: 'settings', openedSettings: true,
        message: 'Jasper could not reset Camera by itself, so System Settings is open: turn on Jasper Alpha there, then come back.' }),
      screen: () => ({ status: 'denied', ok: false, next: 'settings', reset: true,
        message: 'In System Settings, turn on Jasper Alpha under Screen & System Audio Recording, then choose Quit & Reopen.' }),
    };
    (window as any).jasperDesktop = {
      macPermissions: async () => ({ ...mac.statuses, accessibility: 'granted', disk: 'review', hostReviewMode: 'team', hostReview: 'available' }),
      requestMacPermission: async (kind: string) => { mac.requests.push(kind); return { kind, ...answers[kind]() }; },
      openMacPermission: async (id: string) => { mac.opened.push(id); },
      relaunch: async () => { mac.relaunched++; },
      recoverHelper: async () => 'The installed helper is healthy.',
      setLocalMacApprovals: async () => true,
    };
  });
  const fixture = () => page.evaluate(() => (window as any).fixtureMac);
  const comeBack = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.goto('/?ui=presence');
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await expect(wizard.getByText('Quick setup in 4 steps')).toBeVisible();
  await wizard.getByRole('button', { name: /Allow Mac access/ }).click();
  await expect(wizard.getByRole('heading', { name: 'Allow Mac access', exact: true })).toBeVisible();
  await expect(wizard.getByText('Step 2 of 4')).toBeVisible();
  const step = wizard.getByRole('group', { name: 'Allow Mac access' });
  const row = (name: string) => step.getByRole('group', { name, exact: true });
  await expect(row('Microphone').getByText('Not asked yet')).toBeVisible();
  await expect(row('Camera').getByText('Off', { exact: true })).toBeVisible();
  await expect(row('Screen Recording').getByText('Off', { exact: true })).toBeVisible();
  await expect(wizard.getByText('0 of 3 allowed').first()).toBeVisible();

  await row('Microphone').getByRole('button', { name: 'Allow Microphone' }).click();
  await expect(row('Microphone').getByText('Allowed', { exact: true })).toBeVisible();
  await expect(row('Microphone').getByRole('button', { name: 'Allow Microphone' })).toHaveCount(0);

  await row('Camera').getByRole('button', { name: 'Allow Camera' }).click();
  await expect(row('Camera').getByText(/could not reset Camera by itself/)).toBeVisible();
  await row('Camera').getByRole('button', { name: 'Open System Settings for Camera' }).click();
  await expect.poll(async () => (await fixture()).opened).toEqual(['camera']);
  await page.evaluate(() => { (window as any).fixtureMac.statuses.camera = 'granted'; });
  await comeBack();
  await expect(row('Camera').getByText('Allowed', { exact: true })).toBeVisible();
  await expect(row('Camera').getByRole('button', { name: 'Open System Settings for Camera' })).toHaveCount(0);

  await row('Screen Recording').getByRole('button', { name: 'Allow Screen Recording' }).click();
  await expect(row('Screen Recording').getByText(/turn on Jasper Alpha under Screen & System Audio Recording/)).toBeVisible();
  await expect(row('Screen Recording').getByRole('button', { name: 'Quit & Reopen Jasper' })).toHaveCount(0);
  await page.evaluate(() => { (window as any).fixtureMac.statuses.screen = 'granted'; });
  await comeBack();
  const reopen = row('Screen Recording').getByRole('button', { name: 'Quit & Reopen Jasper' });
  await expect(reopen).toBeVisible();
  await expect(wizard.getByText('2 of 3 allowed').first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('setup-mac-access.png'), fullPage: true });
  await reopen.click();
  await expect.poll(async () => (await fixture()).relaunched).toBe(1);

  // Test camera runs the same flow first and comes back here while macOS still needs the user.
  await page.evaluate(() => { (window as any).fixtureMac.statuses.camera = 'denied'; });
  await wizard.getByRole('button', { name: /Test voice/ }).click();
  await wizard.getByRole('button', { name: 'Test camera', exact: true }).click();
  await expect(wizard.getByRole('heading', { name: 'Allow Mac access', exact: true })).toBeVisible();
  await expect(row('Camera').getByText(/could not reset Camera by itself/)).toBeVisible();
  expect((await fixture()).requests).toEqual(['microphone', 'camera', 'screen', 'camera']);
});

test('Allow Mac access shows guidance only without the desktop bridge', async ({ page }) => {
  await page.route('http://127.0.0.1:14267/**', async route => {
    if (route.request().method() === 'OPTIONS') { await route.fulfill({ status: 204, headers: mockHeaders }); return; }
    await route.fulfill({ headers: mockHeaders, json: {
      ok: true, runtime: { localAgent: { baseUrl: 'http://127.0.0.1:14267' }, providers: { openaiConfigured: true } }, security: { killSwitch: false },
    } });
  });
  await page.goto('/?ui=presence');
  const wizard = page.getByRole('dialog', { name: /Jasper Setup/ });
  await wizard.getByRole('button', { name: /Allow Mac access/ }).click();
  await expect(wizard.getByText('Mac app only').first()).toBeVisible();
  await expect(wizard.getByRole('note', { name: 'Mac access guidance' })).toContainText('This window cannot change Mac permissions');
  await expect(wizard.getByRole('button', { name: /^Allow (Microphone|Camera|Screen Recording)$/ })).toHaveCount(0);
});
