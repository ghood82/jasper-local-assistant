import type { FrameLocator, Page, Route } from '@playwright/test';
import { expect, test } from './fixtures/networkGuard';

// Jasper works the Work Brain on screen: "select Marcus", "show the
// dashboard", "switch to rings". The first test goes through the real app:
// typed into Ask Jasper, answered by the brain (simulated here) with workBrain
// control calls, carried into the map page in its frame, and answered back
// with what the map did. The second drives the map page's own control entry
// point. The map is the real page with its example data; only its two 3D
// libraries are stand-ins, so nothing is drawn but every panel and list works.

const GEMINI_HOST = 'generativelanguage.googleapis.com';
const CDN_HOST = 'cdn.jsdelivr.net';
// The app and the map page load web fonts and the Google sign-in script; the guard keeps them aborted.
const PAGE_ASSET_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'accounts.google.com'];

// Every property is a function that returns the same stand-in, so the map's
// own script runs start to finish without WebGL.
const STAND_IN = `
(function () {
  function make() {
    var target = function () {};
    var proxy = new Proxy(target, {
      get: function (t, key) {
        if (key === Symbol.toPrimitive) return function () { return 0; };
        if (key === Symbol.iterator) return function* () {};
        if (key === 'then') return undefined;
        if (key === 'length') return 0;
        return key in t ? t[key] : proxy;
      },
      set: function (t, key, value) { t[key] = value; return true; },
      apply: function () { return proxy; },
      construct: function () { return make(); },
    });
    return proxy;
  }
  window.__standIn3d = make;
})();`;
const THREE_STAND_IN = `${STAND_IN}window.THREE = window.__standIn3d();`;
const GRAPH_STAND_IN = `${STAND_IN}
window.ForceGraph3D = function () {
  var data = { nodes: [], links: [] }, graph = window.__standIn3d();
  graph.graphData = function (next) { if (next === undefined) return data; data = next; return graph; };
  return graph;
};`;

type Control = { command: string; target?: string; value?: string };
type Harness = { brainRequests: any[]; next: Control[] | null; brainRpc: string[] };

const parts = (request: any) => (request?.contents || []).flatMap((content: any) => content?.parts || []);
const toolResults = (request: any) => parts(request).filter((part: any) => part.functionResponse).map((part: any) => String(part.functionResponse.response?.result ?? ''));

async function standInFor3d(page: Page) {
  await page.route(`https://${CDN_HOST}/**`, (route: Route) => {
    const url = route.request().url();
    if (url.includes('/three@')) return route.fulfill({ contentType: 'text/javascript', body: THREE_STAND_IN });
    if (url.includes('/3d-force-graph@')) return route.fulfill({ contentType: 'text/javascript', body: GRAPH_STAND_IN });
    return route.abort();
  });
}

/** Opens Jasper with a brain that answers with whatever control calls the test hands it next. */
async function openJasper(page: Page): Promise<Harness> {
  const harness: Harness = { brainRequests: [], next: null, brainRpc: [] };

  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper-voice-provider-mode', 'gemini-live-35-elevenlabs');
    localStorage.setItem('jasper-ai-runtime-mode', 'google');
    if (window.speechSynthesis) window.speechSynthesis.speak = () => {};
  });

  await page.route(`https://${GEMINI_HOST}/**`, async (route: Route) => {
    const request = route.request().postDataJSON() || {};
    harness.brainRequests.push(request);
    // The brain waits for the test's next batch of calls (see runCalls); an empty batch is its closing words.
    while (!harness.next) await new Promise(resolve => setTimeout(resolve, 50));
    const calls = harness.next;
    harness.next = null;
    const content = calls.length
      ? { role: 'model', parts: calls.map(call => ({ functionCall: { name: 'workBrain', args: { action: 'control', ...call } } })) }
      : { role: 'model', parts: [{ text: 'Done.' }] };
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ candidates: [{ content, finishReason: 'STOP' }] }) });
  });

  await page.route('http://127.0.0.1:8787/**', async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/health') return route.fulfill({ json: { ok: true } });
    if (url.pathname === '/work-brain/rpc') {
      const { op } = route.request().postDataJSON() || {};
      harness.brainRpc.push(String(op));
      // An empty saved map: the page shows its example map.
      return route.fulfill({ json: op === 'db.list' ? { ok: true, docs: [] } : op === 'db.get' ? { ok: true, exists: false } : { ok: true } });
    }
    if (url.pathname !== '/action') return route.fulfill({ status: 404, json: { ok: false } });
    const { action, args } = route.request().postDataJSON() || {};
    if (action === 'get_provider_client_config' && args?.provider === 'gemini') return route.fulfill({ json: { ok: true, apiKey: 'fixture-gemini-key' } });
    return route.fulfill({ json: { ok: true } });
  });

  await standInFor3d(page);
  await page.goto('/?ui=classic');
  return harness;
}

// One typed request starts the turn. Ask Jasper cannot be opened while the
// Work Brain covers the screen (voice is the way in then), so the rest of the
// test's calls ride on this one turn, a batch at a time.
async function askJasper(page: Page) {
  await page.keyboard.press('ControlOrMeta+j');
  const input = page.getByRole('textbox', { name: 'Ask Jasper, or tell your Mac what to do' });
  await input.fill('Work the Work Brain for me');
  await page.getByRole('option', { name: new RegExp('^Ask Jasper “') }).click();
}

/** Has the brain make `calls` now, and returns what the map told Jasper for each, in order. */
async function runCalls(harness: Harness, calls: Control[]): Promise<string[]> {
  const before = harness.brainRequests.length;
  harness.next = calls;
  await expect.poll(() => harness.brainRequests.length, { timeout: 60_000 }).toBe(before + 1);
  return toolResults(harness.brainRequests.at(-1)).slice(-calls.length);
}

const mapOf = (page: Page): FrameLocator => page.frameLocator('iframe[title="Work Brain"]');

test.beforeEach(({ networkGuard }) => {
  networkGuard.intercept(GEMINI_HOST, CDN_HOST, ...PAGE_ASSET_HOSTS);
});

test('Jasper selects, shows, filters and closes things in the Work Brain and says what the map did', async ({ page }) => {
  test.setTimeout(120_000);
  const harness = await openJasper(page);
  const overlay = page.getByRole('dialog', { name: 'Work Brain' });
  const map = mapOf(page);

  await askJasper(page);
  await expect.poll(() => harness.brainRequests.length).toBe(1);
  const said = await runCalls(harness, [
    // Nothing is open yet, so there is nothing to close and the map is not opened for it.
    { command: 'close' },
    // Selecting opens the Work Brain, waits for the map, and lands on the neuron.
    { command: 'select', target: 'marcus' },
    { command: 'select', target: 'zebra crossing' },
    { command: 'select', target: 'the patient portal project' },
    // Panels.
    { command: 'show', target: 'dashboard' },
    { command: 'show', target: 'to-dos', value: 'Marcus' },
    { command: 'show', target: 'gaps' },
    { command: 'state' },
    { command: 'close' },
    // Follow the path holds an idea being typed, so nothing closes it to make room.
    { command: 'show', target: 'follow the path' },
    { command: 'select', target: 'marcus' },
    { command: 'close' },
    // The map itself.
    { command: 'layout', target: 'rings' },
    { command: 'filter', target: 'projects', value: 'only' },
    { command: 'isolate', target: 'patient portal', value: '1' },
    { command: 'clear' },
    { command: 'search', target: 'risk' },
    // Not a control: refused before it reaches the map.
    { command: 'delete', target: 'Marcus Lee' },
  ]);
  expect(said).toEqual([
    'The Work Brain is not open.',
    'Selected "Marcus Lee", a person, with 6 connections and 1 open to-do.',
    'Nothing on the map is called "zebra crossing".',
    'Selected "Patient Portal Refresh", a project, with 11 connections and 4 open to-dos.',
    'Showing the Dashboard.',
    'Showing to-dos for "Marcus Lee": 1 on the list.',
    'Showing Insights: Gaps.',
    expect.stringContaining('The Work Brain is showing Insights: Gaps (the example map): 20 neurons.'),
    'Closed Insights: Gaps.',
    'Showing Follow the path.',
    'The Follow the path box is open on the map with something in progress. Close it first, then ask again.',
    'Closed Follow the path.',
    'Layout set to rings.',
    'Showing only projects. 4 neurons on screen.',
    'Showing only what connects to "Patient Portal Refresh" within 1 step: 3 neurons.',
    'Showing everything: 20 neurons.',
    '1 neuron matches "risk": "Security Risk Assessment".',
    expect.stringContaining('Use command select'),
  ]);

  // What Jasper said is what the map shows.
  await expect(overlay).toBeVisible();
  expect(harness.brainRpc).toContain('db.list');
  await expect(map.locator('#detail #dName')).toHaveValue('Patient Portal Refresh');
  await expect(map.locator('#segLayout [data-layout="rings"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(map.locator('#q')).toHaveValue('risk');
  await expect(map.locator('#dash')).toBeHidden();
  await expect(map.locator('dialog[open]')).toHaveCount(0);
  await expect(map.locator('#stats')).toContainText('20 neurons');

  // A box that only shows things is closed to get to the neuron.
  expect(await runCalls(harness, [{ command: 'show', target: 'today' }, { command: 'select', target: 'Elena Ruis' }])).toEqual([
    'Showing Today.',
    'Selected "Elena Ruiz", a person, with 4 connections and 1 open to-do.',
  ]);
  await expect(map.locator('#dlgToday')).toBeHidden();
  await expect(map.locator('#detail #dName')).toHaveValue('Elena Ruiz');

  // Leaving.
  expect(await runCalls(harness, [{ command: 'show', target: 'notes' }, { command: 'exit' }, { command: 'state' }])).toEqual([
    'Showing Notes.',
    'Work Brain closed.',
    'The Work Brain is not open.',
  ]);
  await expect(overlay).toBeHidden();
  harness.next = [];
});

test('the map\'s controls only look and navigate, and leave a box in progress alone', async ({ page }) => {
  await standInFor3d(page);
  await page.goto('/work-brain/index.html');
  const run = (command: { do: string; target?: string; value?: string }) =>
    page.evaluate(c => (window as any).__wbControl(c), command) as Promise<Record<string, any>>;
  const counts = () => page.evaluate(() => `${document.querySelector('#stats')?.textContent} / ${document.querySelector('#btnTodos')?.textContent}`);

  // The controls are exactly the ones Jasper's voice tool offers ("exit" is Jasper's own).
  expect(await page.evaluate(() => (window as any).__wbControl.commands.slice().sort()))
    .toEqual(['clear', 'close', 'deselect', 'filter', 'fit', 'highlight', 'isolate', 'layout', 'list', 'search', 'select', 'show', 'state']);
  expect(await run({ do: 'erase' })).toEqual({ ok: false, code: 'bad_command' });
  expect(await run({ do: 'constructor' })).toEqual({ ok: false, code: 'bad_command' });
  const before = await counts();
  expect(before).toContain('20 neurons');

  // Two neurons start with the same word: Jasper is given both instead of a guess,
  // and the kind, said with the name or passed beside it, settles it.
  expect(await run({ do: 'select', target: 'patient' })).toEqual({
    ok: false, code: 'ambiguous', query: 'patient', count: 2,
    names: [{ label: 'Patient Portal Refresh', type: 'Project' }, { label: 'Patient FAQ Chatbot', type: 'Idea' }],
  });
  await expect(page.locator('#detail')).toBeHidden();
  expect(await run({ do: 'select', target: 'the patient idea' })).toMatchObject({ ok: true, did: 'select', label: 'Patient FAQ Chatbot', type: 'Idea' });
  expect(await run({ do: 'select', target: 'patient', value: 'project' })).toMatchObject({ ok: true, did: 'select', label: 'Patient Portal Refresh', type: 'Project' });
  await expect(page.locator('#detail #dName')).toHaveValue('Patient Portal Refresh');

  // A half-typed form is never closed to make room for a command.
  await page.locator('#btnAdd').click();
  await page.locator('#btnNode').click();
  await page.locator('#nName').fill('Half typed');
  for (const command of [
    { do: 'select', target: 'elena' }, { do: 'show', target: 'dashboard' }, { do: 'show', target: 'today' }, { do: 'layout', target: 'rings' },
    { do: 'filter', target: 'sources', value: 'hide' }, { do: 'isolate', target: 'elena' }, { do: 'search', target: 'risk' }, { do: 'clear' }, { do: 'fit' },
  ]) {
    expect(await run(command), JSON.stringify(command)).toEqual({ ok: false, code: 'form_open', box: 'Add a neuron' });
  }
  await expect(page.locator('#nName')).toHaveValue('Half typed');
  await expect(page.locator('#dlgNode')).toBeVisible();
  // "Close that" is the user's own word for it, so it does close.
  expect(await run({ do: 'close' })).toEqual({ ok: true, did: 'close', what: 'Add a neuron' });
  await expect(page.locator('#dlgNode')).toBeHidden();

  // The duplicate question decides an import: it is never answered or closed by a command.
  await page.evaluate(() => (document.querySelector('#dlgDup') as HTMLDialogElement).showModal());
  expect(await run({ do: 'close' })).toEqual({ ok: false, code: 'needs_answer', box: 'Duplicate question' });
  await expect(page.locator('#dlgDup')).toBeVisible();
  await page.evaluate(() => (document.querySelector('#dlgDup') as HTMLDialogElement).close());

  // Every control, one after another: the view changes, the map's contents do not.
  for (const command of [
    { do: 'state' }, { do: 'list', target: 'projects' }, { do: 'select', target: 'elena' }, { do: 'isolate', target: 'it', value: '2' }, { do: 'isolate', target: 'off' },
    ...['map', 'today', 'dashboard', 'ask', 'to-dos', 'notes', 'insights', 'what if', 'what changed', 'gaps', 'who knows', 'relationships', 'ideas', 'tidy up', 'agents', 'guide', 'filters', 'neuron list', 'links']
      .map(target => ({ do: 'show', target })),
    { do: 'show', target: 'map' }, { do: 'layout', target: 'by type' }, { do: 'layout', target: 'organic' },
    { do: 'highlight', target: 'guesses' }, { do: 'highlight', target: 'by hand' }, { do: 'highlight', target: 'off' },
    { do: 'filter', target: 'people', value: 'only' }, { do: 'filter', target: 'sources', value: 'hide' }, { do: 'filter', target: 'org chart lines', value: 'show' },
    { do: 'filter', target: 'labels', value: 'hide' }, { do: 'filter', target: 'labels', value: 'show' }, { do: 'filter', target: 'unconnected', value: 'only' },
    { do: 'filter', target: 'frontline', value: 'hide' }, { do: 'filter', target: 'everything', value: 'show' },
    { do: 'search', target: 'portal' }, { do: 'search', target: '' }, { do: 'fit' }, { do: 'clear' }, { do: 'deselect' }, { do: 'close' }, { do: 'close' }, { do: 'close' },
  ]) {
    expect(await run(command), JSON.stringify(command)).toMatchObject({ ok: true });
  }
  expect(await run({ do: 'state' })).toMatchObject({ neurons: 20, shown: 20, open: '', selected: null, hidden: [], isolate: null, unconnected: false, search: '', highlight: '' });
  expect(await counts()).toBe(before);
});

test('Home shows inline Today’s headlines without a floating HUD and opens the Work Brain Dashboard directly', async ({ page }) => {
  test.setTimeout(90_000);
  await openJasper(page);

  const headlinesCard = page.getByRole('region', { name: "Today's headlines" });
  await expect(headlinesCard).toBeVisible();
  await expect(page.locator('.jasper-floating-hud')).toHaveCount(0);

  await page.route('**/hud/headlines*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      topic: 'ai',
      refreshedAt: '2026-12-09T17:00:00.000Z',
      nextRefreshAt: '2026-12-09T17:05:00.000Z',
      stale: false,
      stories: [
        {
          id: 'story-1',
          title: 'Local models hit new latency milestone',
          source: 'AI Daily',
          url: 'https://example.com/ai-latency',
          publishedAt: '2026-12-09T16:45:00.000Z',
          summary: 'Benchmarks show faster on-device inference.',
        },
        {
          id: 'story-2',
          title: 'Healthcare AI assistants expand clinical pilots',
          source: 'MedTech Wire',
          url: 'https://example.com/health-ai',
          publishedAt: '2026-12-09T16:30:00.000Z',
          summary: 'Hospitals report lower documentation load.',
        },
      ],
    }),
  }));
  await headlinesCard.getByRole('button', { name: 'Refresh AI headlines' }).click();

  const primaryLink = headlinesCard.getByRole('link', { name: /Local models hit new latency milestone/ });
  await expect(primaryLink).toBeVisible();
  await expect(primaryLink).toHaveAttribute('href', 'https://example.com/ai-latency');
  await expect(headlinesCard.getByRole('button', { name: /Healthcare AI assistants expand clinical pilots/ })).toBeVisible();
  await expect(headlinesCard.getByRole('button', { name: /Local models hit new latency milestone/ })).toHaveCount(0);

  await headlinesCard.getByRole('button', { name: 'Next headline' }).click();
  await expect(headlinesCard.getByRole('link', { name: /Healthcare AI assistants expand clinical pilots/ })).toBeVisible();

  await page.getByRole('button', { name: 'Open Dashboard', exact: true }).click();
  const overlay = page.getByRole('dialog', { name: 'Work Brain' });
  const map = mapOf(page);
  await expect(overlay).toBeVisible();
  await expect(map.locator('#dash')).toBeVisible({ timeout: 20_000 });
});
