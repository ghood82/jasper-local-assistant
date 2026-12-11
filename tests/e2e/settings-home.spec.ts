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

test('Jasper explains capabilities while asleep from the search bar and command bar', async ({ page }) => {
  await openClassicDashboard(page, async p => {
    await p.addInitScript(() => {
      localStorage.setItem('jasper-voice-provider-mode', 'gemini-live-35-elevenlabs');
    });
  });
  const search = page.getByRole('textbox', { name: 'Go to a section or ask Jasper' });
  await search.fill('Hey Jasper, what can you do?');
  await search.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Ask Jasper' });
  const answer = dialog.getByRole('status');
  await expect(answer).toContainText('Proactive Watch');
  await expect(answer).toContainText('Habit Coach');
  const input = dialog.getByLabel('Ask Jasper, or tell your Mac what to do');
  for (const question of ['List all your capabilities', 'What are all your capabilities?', 'Give me a list of your capabilities']) {
    await input.fill('What can you do?');
    await input.press('Enter');
    await expect(answer).toContainText('Ask for the full list');
    await input.fill(question);
    await input.press('Enter');
    await expect(answer).toContainText('Stream Cohost');
  }
  await expect(answer).toContainText('HomeKit');
  await input.fill('How does Habit Coach work?');
  await input.press('Enter');
  await expect(answer).toContainText('You approve each routine');
});

// --- Home To-dos card ---------------------------------------------------------
// One card holds Jasper's open tasks and reminders ("Priority") and, under them,
// the Work Brain's work to-dos ("Work"). A board card made by voice from the same
// Work Brain list is left off Home, but stays saved exactly as it was.

type WorkBrainAnswer = { total: number; todos: object[] } | 'down' | 'error';
// Read on every request, so a test can change what the helper answers next.
type HomeFixture = { todos?: object[]; reminders?: object[]; work: WorkBrainAnswer; board?: object[] };

const openItem = (id: string, title: string, dueDate = '') => ({ id, title, priority: 1, dueDate, status: 'open' });
const workTodo = (text: string, owner = '', due = '', overdue = false) => ({ text, owner, due, overdue, done: false, about: [], jira: '' });

const SAVED_WORK_TODOS_CARD = {
  id: 'work-to-dos', type: 'list', title: 'Work to-dos', source: 'workBrain.todos', updatedAt: '2026-12-01T09:00:00.000Z',
  items: [{ label: 'Old saved to-do' }],
  refresh: { toolId: 'workbrain/todos', argumentsJson: '{}', map: { labelKey: 'text' }, everyMinutes: 15 },
};
const SAVED_DEALS_CARD = {
  id: 'open-deals', type: 'stat', title: 'Open deals', source: 'crm/count_deals', value: 4, updatedAt: '2026-12-01T09:00:00.000Z',
  refresh: { toolId: 'crm/count_deals', argumentsJson: '{}', map: {}, everyMinutes: 15 },
};

async function openHome(page: Page, fixture: HomeFixture) {
  const seen = { brainOps: [] as string[], widgetRefreshes: [] as string[] };
  const sidebar = await openClassicDashboard(page, async prepared => {
    if (fixture.board) await prepared.addInitScript(board => localStorage.setItem('jasper.widgetBoard.v1', JSON.stringify(board)), fixture.board);
    await prepared.route('http://127.0.0.1:8787/action', async route => {
      const { action, args } = route.request().postDataJSON() || {};
      if (action === 'list_todos') return route.fulfill({ json: { ok: true, todos: fixture.todos || [] } });
      if (action === 'list_reminders') return route.fulfill({ json: { ok: true, reminders: fixture.reminders || [] } });
      if (action === 'widget_data') seen.widgetRefreshes.push(String(args?.toolId));
      return route.abort();
    });
    await prepared.route('http://127.0.0.1:8787/work-brain/rpc', async route => {
      const { op, args } = route.request().postDataJSON() || {};
      seen.brainOps.push(`${op} ${JSON.stringify(args)}`);
      if (fixture.work === 'down') return route.abort();
      if (fixture.work === 'error') return route.fulfill({ status: 503, json: { ok: false, message: 'The Work Brain is paused for local data deletion.' } });
      if (op === 'voice.todos') return route.fulfill({ json: { ok: true, overdue: 0, person: '', about: '', ...fixture.work } });
      return route.abort();
    });
  });
  const card = page.getByRole('region', { name: 'To-dos' });
  await expect(card).toBeVisible();
  return { sidebar, card, priority: card.getByRole('group', { name: 'Priority' }), work: card.getByRole('group', { name: 'Work' }), seen };
}

test('Home shows one To-dos card with Priority and Work sections, and leaves the Work Brain board card off Home', async ({ page, networkGuard }) => {
  // The Work Brain page loads web fonts and its 3D libraries when it opens; the guard keeps them aborted.
  networkGuard.intercept('fonts.gstatic.com', 'cdn.jsdelivr.net');
  const fixture: HomeFixture = {
    todos: [openItem('t1', 'Renew passport', '2026-12-12'), openItem('t2', 'Book dentist'), openItem('t3', 'Pay council tax'), openItem('t4', 'Call the plumber')],
    reminders: [openItem('r1', 'Water the plants', '2026-12-11')],
    work: {
      total: 7,
      todos: [
        workTodo('Send Maya the risk notes', 'Maya', '2026-12-01', true),
        workTodo('Review the HDP rollout plan', 'Alex', '2026-12-15'),
        workTodo('Draft the Q1 roadmap'),
        workTodo('Close the vendor contract', 'Sam'),
        workTodo('Update the risk register', 'Alex'),
      ],
    },
    board: [SAVED_WORK_TODOS_CARD, SAVED_DEALS_CARD],
  };
  const { sidebar, card, priority, work, seen } = await openHome(page, fixture);

  // The old card is gone; the new one keeps its place beside Up next and System.
  await expect(card.getByRole('heading', { name: 'To-dos', exact: true })).toBeVisible();
  await expect(page.getByText('Priority work')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Up next' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'System' })).toBeVisible();

  // Priority: the first three open tasks and reminders, then a line to Tasks.
  await expect(priority.getByRole('button')).toHaveText([/^Renew passport/, /^Book dentist/, /^Pay council tax/, '+2 more in Tasks']);
  await expect(priority.getByRole('button', { name: /Renew passport/ })).toContainText('2026-12-12');

  // Work: five Work Brain to-dos, overdue first, then a line to the Work Brain.
  await expect(work.getByRole('button')).toHaveText([
    /^Send Maya the risk notes/, /^Review the HDP rollout plan/, /^Draft the Q1 roadmap/, /^Close the vendor contract/, /^Update the risk register/, '+2 more in Work Brain',
  ]);
  await expect(work.getByRole('button', { name: /Send Maya the risk notes/ })).toContainText(/Maya · Overdue since/);
  await expect(work.getByRole('button', { name: /Draft the Q1 roadmap/ })).toContainText('No due date');
  expect(seen.brainOps).toContain('voice.todos {"limit":5}');

  // The board keeps its other cards but not the Work Brain to-do list.
  const board = page.getByRole('region', { name: 'Widgets from Jasper' });
  await expect(board).toContainText('Open deals');
  await expect(board).not.toContainText('Work to-dos');
  await expect(page.getByText('Old saved to-do')).toHaveCount(0);
  // Visible cards still refresh themselves; the hidden one is not touched.
  await expect.poll(() => seen.widgetRefreshes).toContain('crm/count_deals');
  expect(seen.widgetRefreshes).not.toContain('workbrain/todos');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('jasper.widgetBoard.v1') || '[]'));
  expect(saved.find((widget: { id: string }) => widget.id === 'work-to-dos')).toEqual(SAVED_WORK_TODOS_CARD);

  // "+N more" opens the place that holds the rest. To-dos ticked off in the
  // Work Brain leave the Work list once it closes.
  await work.getByRole('button', { name: '+2 more in Work Brain' }).click();
  const brain = page.getByRole('dialog', { name: 'Work Brain' });
  await expect(brain).toBeVisible();
  fixture.work = { total: 1, todos: [workTodo('Review the HDP rollout plan', 'Alex', '2026-12-15')] };
  await brain.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(brain).toBeHidden();
  await expect(work.getByRole('button')).toHaveText([/^Review the HDP rollout plan/]);
  await priority.getByRole('button', { name: '+2 more in Tasks' }).click();
  await expect(sidebar.getByRole('button', { name: /^Tasks/ })).toHaveAttribute('aria-current', 'page');
});

test('each To-dos section has its own empty line', async ({ page }) => {
  const { card, priority, work } = await openHome(page, { work: { total: 0, todos: [] }, board: [SAVED_WORK_TODOS_CARD] });
  await expect(priority).toContainText('No open tasks or reminders.');
  await expect(work).toContainText('No open work to-dos.');
  await expect(card.getByText(/more in/)).toHaveCount(0);
  // With only the Work Brain to-do card saved, Home shows no board at all.
  await expect(page.getByRole('region', { name: 'Widgets from Jasper' })).toHaveCount(0);
});

for (const [failure, why] of [['down', 'the helper cannot be reached'], ['error', 'the Work Brain answers with an error']] as const) {
  test(`the Work section says Work Brain to-dos are unavailable when ${why}, and Priority still works`, async ({ page }) => {
    const { priority, work } = await openHome(page, { todos: [openItem('t1', 'Renew passport')], work: failure });
    await expect(work).toContainText('Work Brain to-dos aren’t available right now.');
    await expect(work.getByRole('button')).toHaveCount(0);
    await expect(priority.getByRole('button')).toHaveText([/^Renew passport/]);
  });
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

test('AI Models offers the Claude plan and a Making pictures box that saves its choices', async ({ page }) => {
  let imagePolicy = 'askEveryTime';
  const permissionChanges: any[] = [];
  const sidebar = await openClassicDashboard(page, async prepared => {
    await prepared.addInitScript(() => { localStorage.setItem('jasper-ai-runtime-mode', 'openai'); });
    await prepared.route('http://127.0.0.1:8787/action', async route => {
      const body = route.request().postDataJSON() || {};
      if (body.action === 'model_routes_status') {
        return route.fulfill({ json: {
          ok: true,
          providers: [
            { id: 'openai', label: 'OpenAI', keyProvider: 'openai', configured: true, local: false, vision: true, defaultModel: 'gpt-5.5', suggestions: [] },
            { id: 'claude-subscription', label: 'Claude (your Claude subscription)', keyProvider: null, configured: true, local: true, vision: true, defaultModel: 'opus', suggestions: ['opus'] },
            { id: 'gemini', label: 'Google Gemini', keyProvider: 'gemini', configured: false, local: false, vision: true, defaultModel: 'gemini-3.8-flash', suggestions: [] },
          ],
          components: [{ id: 'memory', label: 'Memory', description: 'Summarizes conversations into long-term memory.', default: 'OpenAI text model', needsVision: false, route: { provider: 'chatgpt-subscription', model: 'default' }, routeUnavailableReason: 'Choose another provider to resume this feature.' }],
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

  await expect(page.getByLabel('Memory provider').locator('option[value="claude-subscription"]')).toHaveText('Claude (your Claude subscription)');

  await expect(page.getByLabel('Memory provider')).toHaveValue('chatgpt-subscription');
  await expect(page.getByLabel('Memory provider').locator('option[value="chatgpt-subscription"]')).toBeDisabled();
  await expect(page.getByText('Choose another provider to resume this feature.')).toBeVisible();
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
