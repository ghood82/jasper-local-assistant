import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/networkGuard';

// The Classic sidebar holds daily pages plus one Settings link. Every page that
// used to sit in the sidebar is a section of the Settings home.

// The app's index page loads web fonts and the Google sign-in script; the guard keeps them aborted.
const PAGE_ASSET_HOSTS = ['fonts.googleapis.com', 'accounts.google.com'];

test.beforeEach(async ({ networkGuard }) => {
  networkGuard.intercept(...PAGE_ASSET_HOSTS);
});

async function openClassicDashboard(page: Page, prepare?: (page: Page) => Promise<void>) {
  await page.route('http://127.0.0.1:49998/**', route => route.abort());
  await page.route('http://127.0.0.1:8787/**', route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper.orbMode', '0');
  });
  await prepare?.(page);
  await page.goto('/?ui=classic');
  const sidebar = page.getByRole('navigation', { name: 'Dashboard sections' });
  await expect(sidebar).toBeVisible();
  return sidebar;
}

test('the sidebar is down to nine links with one Settings home', async ({ page }) => {
  const sidebar = await openClassicDashboard(page);
  await expect(sidebar.getByRole('button')).toHaveText(['Home', 'Calendar', 'Tasks', 'Inbox', 'Screen', 'Meetings', 'Calls', 'Settings', /^Activity\d*$/]);
  // Activity may carry an unread count badge, so its text can end in a number.

  await sidebar.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(sidebar.getByRole('button', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'page');
  const sections = page.getByRole('navigation', { name: 'Settings sections' });
  await expect(sections.getByRole('button')).toHaveText([
    'All settings', 'Voice', 'AI & keys', 'Connections', 'Memory', 'Search', 'Vision', 'Mac control', 'Privacy & permissions', 'Costs', 'Health', 'Advanced',
  ]);

  // Panels that used to be reachable only through the setup wizard or ⌘J.
  await sections.getByRole('button', { name: 'AI & keys', exact: true }).click();
  await expect(page.locator('#ai-models')).toBeVisible();
  await sections.getByRole('button', { name: 'Connections', exact: true }).click();
  await expect(page.locator('#connectors')).toBeVisible();
  await sections.getByRole('button', { name: 'Mac control', exact: true }).click();
  await expect(page.locator('#mac-control')).toBeVisible();
  // A Settings section keeps the sidebar's Settings link lit.
  await expect(sidebar.getByRole('button', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('typing "settings" in the search bar opens Settings instead of asking the AI', async ({ page }) => {
  await openClassicDashboard(page);
  const search = page.getByRole('textbox', { name: 'Go to a section or ask Jasper' });
  await search.fill('settings');
  await search.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'All settings' })).toHaveAttribute('aria-current', 'page');

  await search.fill('privacy');
  await search.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Privacy & permissions' })).toHaveAttribute('aria-current', 'page');
});

// The Presence layout has no Settings home; the ⌘J shortcuts must still land on
// a page that holds the panel they name.
test('in Presence, the ⌘J shortcuts open pages that hold their panels', async ({ page }) => {
  await page.route('http://127.0.0.1:49998/**', route => route.abort());
  await page.route('http://127.0.0.1:8787/**', route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'presence');
    localStorage.setItem('jasper.orbMode', '0');
  });
  await page.goto('/?ui=presence');
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();
  for (const [query, anchor, label] of [['AI Models', '#ai-models', /^AI Models — /], ['Mac Control', '#mac-control', /^Mac Control — /], ['Connectors & plugins', '#connectors', /^Connectors & plugins/]] as const) {
    await page.keyboard.press('Control+j');
    const input = page.getByRole('combobox', { name: 'Ask Jasper, or tell your Mac what to do' }).or(page.getByRole('textbox', { name: 'Ask Jasper, or tell your Mac what to do' }));
    await input.fill(query);
    await page.getByRole('listbox', { name: 'Suggestions' }).getByRole('option', { name: label }).click();
    await expect(page.locator(anchor)).toBeVisible();
  }
});

// The cost calculator prices only what goes through an API key. What the
// helper reports as running on a Claude or ChatGPT plan is listed as covered
// and adds nothing to the estimate.
test('the Costs page lists what the plans cover and prices only the keys', async ({ page }) => {
  const setup = {
    workBrain: { provider: 'claude-subscription', model: 'opus' } as { provider: string; model: string } | null,
    helperUp: true,
  };
  const part = (id: string, label: string, route: { provider: string; model: string } | null = null) => ({ id, label, route });
  const sidebar = await openClassicDashboard(page, async prepared => {
    await prepared.addInitScript(() => {
      localStorage.setItem('jasper-voice-provider-mode', 'openai-realtime-elevenlabs');
      localStorage.setItem('jasper-ai-runtime-mode', 'openai');
    });
    await prepared.route('http://127.0.0.1:8787/action', async route => {
      const action = route.request().postDataJSON()?.action;
      if (!setup.helperUp) return route.abort();
      if (action === 'model_routes_status') {
        return route.fulfill({ json: {
          ok: true,
          providers: [
            { id: 'openai', label: 'OpenAI', keyProvider: 'openai', configured: true },
            { id: 'claude-subscription', label: 'Claude (your Claude subscription)', keyProvider: null, configured: true },
          ],
          components: [part('vision', 'Eyes'), part('memory', 'Memory'), part('workBrain', 'Work brain', setup.workBrain)],
        } });
      }
      if (action === 'provider_credentials_status') {
        return route.fulfill({ json: {
          ok: true,
          providers: [{ id: 'openai', configured: true }, { id: 'gemini', configured: false }, { id: 'elevenlabs', configured: true }],
          accessRegistry: { providers: [{ id: 'codex-cli', installed: true }, { id: 'claude-code', installed: true }] },
        } });
      }
      return route.abort();
    });
  });
  await sidebar.getByRole('button', { name: 'Settings', exact: true }).click();
  const sections = page.getByRole('navigation', { name: 'Settings sections' });
  const openCosts = async () => {
    await sections.getByRole('button', { name: 'All settings', exact: true }).click();
    await sections.getByRole('button', { name: 'Costs', exact: true }).click();
  };

  await openCosts();
  const coverage = page.getByTestId('cost-coverage');
  const plans = coverage.locator('.jx-inset').filter({ hasText: 'Covered by your plans' });
  const keys = coverage.locator('.jx-inset').filter({ hasText: 'Pay per use' });
  await expect(plans).toContainText('Work brain');
  await expect(plans).toContainText('Your Claude plan (opus)');
  await expect(plans).toContainText('Web search');
  await expect(plans).toContainText('Build and code jobs');
  await expect(plans).not.toContainText('OpenAI key');
  await expect(keys).toContainText('Talking with Jasper');
  await expect(keys).toContainText("Jasper's speaking voice");
  await expect(keys).toContainText('ElevenLabs key');
  await expect(keys).toContainText('Eyes');
  await expect(keys).not.toContainText('Work brain');
  await expect(coverage).toContainText('If the Claude sign-in stops working, search uses your OpenAI key instead.');

  // The starting numbers: text 1.11 + voice 9.60 + pictures 0.48.
  const breakdown = page.getByTestId('cost-breakdown');
  await expect(breakdown).toHaveText(/Text\$1\.11Voice\$9\.60Pictures\$0\.48On your plans\$0\.00/);
  await expect(page.getByText('$11.19', { exact: true })).toBeVisible();

  // The Work Brain moved to a paid Claude key: it leaves the plans list.
  setup.workBrain = { provider: 'anthropic', model: 'claude-opus-5' };
  await openCosts();
  await expect(keys).toContainText('Work brain');
  await expect(plans).not.toContainText('Work brain');

  // With the helper unreachable Jasper says so and prices everything.
  setup.helperUp = false;
  await openCosts();
  await expect(page.getByText('Jasper couldn’t read your setup from its helper, so this prices everything as pay per use.')).toBeVisible();
  await expect(coverage).toHaveCount(0);
  await expect(breakdown).toHaveText(/Text\$1\.11Voice\$9\.60Pictures\$0\.48$/);
});

test('AI Models offers the ChatGPT plan and a Making pictures box that saves its choices', async ({ page }) => {
  let imagePolicy = 'askEveryTime';
  let memoryRoute: { provider: string; model: string } | null = null;
  const permissionChanges: any[] = [];
  const sidebar = await openClassicDashboard(page, async prepared => {
    await prepared.addInitScript(() => { localStorage.setItem('jasper-ai-runtime-mode', 'openai'); });
    await prepared.route('http://127.0.0.1:8787/action', async route => {
      const body = route.request().postDataJSON() || {};
      if (body.action === 'test_model_route' && body.args.route.provider === 'gemini-account') {
        return route.fulfill({ json: { ok: true, message: 'Google CLI answered.', reply: 'Jasper is online.' } });
      }
      if (body.action === 'model_routes_status' || body.action === 'save_model_routes') {
        if (body.action === 'save_model_routes') memoryRoute = body.args.route;
        return route.fulfill({ json: {
          ok: true,
          providers: [
            { id: 'openai', label: 'OpenAI', keyProvider: 'openai', configured: true, local: false, vision: true, defaultModel: 'gpt-5.5', suggestions: [] },
            { id: 'chatgpt-subscription', label: 'ChatGPT (your ChatGPT subscription)', keyProvider: null, configured: true, local: true, vision: true, defaultModel: 'default', suggestions: ['default'] },
            { id: 'gemini-account', label: 'Gemini (your Google CLI login)', keyProvider: null, configured: true, local: true, vision: false, defaultModel: 'gemini-4-neon-medium', suggestions: [] },
            { id: 'gemini', label: 'Google Gemini', keyProvider: 'gemini', configured: false, local: false, vision: true, defaultModel: 'gemini-3.8-flash', suggestions: [] },
          ],
          components: [{ id: 'memory', label: 'Memory', description: 'Summarizes conversations into long-term memory.', default: 'OpenAI text model', needsVision: false, route: memoryRoute }],
        } });
      }
      if (body.action === 'list_connectors') {
        return route.fulfill({ json: { ok: true, policies: { openai_generate_image: { policy: imagePolicy } }, connectors: [] } });
      }
      if (body.action === 'set_action_permission') {
        permissionChanges.push(body.args);
        imagePolicy = body.args.actions[0].policy;
        return route.fulfill({ json: { ok: true, message: 'Saved.' } });
      }
      return route.abort();
    });
  });
  await sidebar.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'AI & keys', exact: true }).click();
  await expect(page.locator('#ai-models')).toBeVisible();

  // The ChatGPT plan is a choice for each part, with no key needed.
  await expect(page.getByLabel('Memory provider').locator('option', { hasText: 'ChatGPT (your ChatGPT subscription)' })).toHaveText('ChatGPT (your ChatGPT subscription)');
  await page.getByLabel('Memory provider').selectOption('gemini-account');
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
  expect(memoryRoute).toEqual({ provider: 'gemini-account', model: 'gemini-4-neon-medium' });
  await page.locator('#ai-models').getByRole('button', { name: 'Test', exact: true }).click();
  await expect(page.getByText(/Google CLI answered.*Jasper is online/)).toBeVisible();


  const box = page.getByTestId('making-pictures');
  await expect(box).toBeVisible();
  const madeBy = box.getByLabel('Who makes pictures');
  await expect(madeBy).toHaveValue('auto');
  await expect(madeBy.locator('option[value="auto"]')).toHaveText('Follow AI mode (now OpenAI)');
  await expect(madeBy.locator('option[value="gemini"]')).toHaveText('Google Gemini (your Gemini key) — needs a key');
  const approval = box.getByLabel('Before making a picture');
  await expect(approval).toHaveValue('askEveryTime');

  await madeBy.selectOption('gemini');
  await expect(box).toContainText('No Gemini key is saved, so pictures won’t work.');
  expect(await page.evaluate(() => localStorage.getItem('jasper-image-provider'))).toBe('gemini');
  await madeBy.selectOption('openai');
  await expect(box).not.toContainText('No Gemini key is saved');

  await box.getByLabel('Picture size').selectOption('2K');
  expect(await page.evaluate(() => localStorage.getItem('jasper-image-size'))).toBe('2K');

  await approval.selectOption('disabled');
  await expect(approval).toHaveValue('disabled');
  expect(permissionChanges).toHaveLength(1);
  expect(permissionChanges[0].actions).toEqual([{ action: 'openai_generate_image', policy: 'disabled' }]);

  // The camera page shows the same size.
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Vision', exact: true }).click();
  await expect(page.getByRole('combobox', { name: 'Image size', exact: true })).toHaveValue('2K');
});
