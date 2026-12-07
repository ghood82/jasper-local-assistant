import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === baseURL && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType())) return route.continue();
    if (['127.0.0.1', 'localhost'].includes(url.hostname) && url.pathname === '/action') {
      const payload = request.postDataJSON();
      return route.fulfill({ json: payload.action === 'save_provider_credential'
        ? { ok: true, message: 'Fixture credential saved.' }
        : { ok: true, providers: [], settings: {} } });
    }
    return route.abort();
  });
  await page.goto('/tests/e2e/fixtures/ux-lifecycle.html');
});

test('unmount cancels owned confirmation without starting its action', async ({ page }) => {
  await page.getByRole('button', { name: 'Delete owned fixture' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.evaluate(() => window.fixture.unmount());
  await expect(page.getByRole('alertdialog')).toBeHidden();
  await expect(page.getByLabel('Action calls')).toHaveText('0');
});

test('approval followed by unmount in the same event cannot start an action', async ({ page }) => {
  await page.getByRole('button', { name: 'Delete owned fixture' }).click();
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')).find(element => element.textContent?.trim() === 'Confirm');
    button!.click();
    window.fixture.unmount();
  });
  await expect(page.getByRole('alertdialog')).toBeHidden();
  await expect(page.getByLabel('Action calls')).toHaveText('0');
});

for (const success of [true, false]) test(`an in-flight action retains its ${success ? 'success' : 'failure'} after owner unmount`, async ({ page }) => {
  await page.getByRole('button', { name: 'Delete owned fixture' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByLabel('Action calls')).toHaveText('1');
  await page.evaluate(ok => { window.fixture.unmount(); window.fixture.complete(ok); }, success);
  await expect(page.getByText(success ? 'Fixture deleted.' : 'Jasper could not confirm the result. The action may still be running or partly applied. Check the original view before trying again.')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('private-diagnostic');
  await page.clock.install(); await page.clock.fastForward(60_000);
  await expect(page.getByText(success ? 'Fixture deleted.' : 'Jasper could not confirm the result. The action may still be running or partly applied. Check the original view before trying again.')).toBeVisible();
});

test('captions include short and meeting turns and clear across every session boundary', async ({ page }) => {
  await page.getByRole('button', { name: 'Connect session', exact: true }).click();
  await page.getByRole('button', { name: 'Short turn' }).click();
  await expect(page.getByLabel('Captions')).toHaveText('OK');
  await page.getByRole('button', { name: 'Meeting turn' }).click();
  await expect(page.getByLabel('Captions')).toContainText('Current meeting turn');
  for (const boundary of ['Wake mode', 'Disconnect session', 'Toggle orb']) {
    await page.getByRole('button', { name: boundary, exact: true }).click();
    await page.evaluate(() => window.fixture.caption('Late old-session text'));
    await expect(page.getByLabel('Captions')).toBeEmpty();
    if (boundary === 'Toggle orb') await page.getByRole('button', { name: boundary }).click();
    await page.getByRole('button', { name: 'Connect session', exact: true }).click();
    await expect(page.getByLabel('Captions')).toBeEmpty();
    await page.getByRole('button', { name: 'Short turn' }).click();
    await expect(page.getByLabel('Captions')).toHaveText('OK');
  }
  await page.clock.install();
  await page.clock.fastForward(21_000);
  await expect(page.getByLabel('Captions')).toBeEmpty();
});

test('Client ID modal traps/restores focus and drops cancelled input', async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Client ID setup' });
  await opener.click();
  const modal = page.getByRole('dialog');
  await expect(modal.getByRole('textbox')).toBeFocused();
  await modal.getByRole('textbox').fill('discarded.apps.googleusercontent.com');
  await page.keyboard.press('Shift+Tab');
  await expect(modal.getByRole('button', { name: 'Connect', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(modal.getByRole('textbox')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(page.getByRole('textbox')).toHaveValue('');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(opener).toBeFocused();
});

test('keyboard focus preserves circular shape and cyan outline', async ({ page }) => {
  await page.getByTestId('round-control').focus();
  await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
  await expect(page.getByTestId('round-control')).toBeFocused();
  const style = await page.getByTestId('round-control').evaluate(node => ({ radius: getComputedStyle(node).borderRadius, outline: getComputedStyle(node).outlineColor }));
  expect(style.radius).toBe('9999px'); expect(style.outline).toBe('rgb(34, 211, 238)');
});

for (const kind of ['success', 'denied', 'closed', 'throw', 'missing', 'timeout']) test(`Calendar ${kind} resolves progress with truthful feedback`, async ({ page }) => {
  await page.clock.install();
  await page.getByRole('button', { name: `Calendar ${kind}`, exact: true }).click();
  if (kind === 'timeout') await page.clock.fastForward(60_000);
  await expect(page.getByText('Connecting to Google Calendar…')).toBeHidden();
  if (kind === 'success') {
    await expect(page.getByText('Google Calendar access granted.')).toBeVisible();
    await expect(page.getByLabel('Authorized')).toHaveText('true');
  } else if (kind === 'timeout') {
    await expect(page.getByText('Still waiting for Google. Finish in the sign-in window.')).toBeVisible();
    await expect(page.getByLabel('Authorized')).toHaveText('false');
  } else {
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByLabel('Authorized')).toHaveText('false');
  }
  await expect(page.locator('body')).not.toContainText('DISPOSABLE_CALENDAR_TOKEN');
  await expect(page.locator('body')).not.toContainText('private-error-must-not-appear');
});

test('unusual provider credentials reach the local save boundary without a prefix gate', async ({ page }) => {
  await page.getByRole('button', { name: 'Provider setup', exact: true }).click();
  const key = page.getByPlaceholder('sk-...');
  const attemptedSaves: string[] = [];
  page.on('request', request => { if (request.url().endsWith('/action') && request.postDataJSON()?.action === 'save_provider_credential') attemptedSaves.push(request.url()); });
  await key.fill('company route token');
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  await expect(page.getByText('That key contains spaces or line breaks. Paste only the key, with no extra characters.')).toBeVisible();
  expect(attemptedSaves).toHaveLength(0);
  await key.fill('company-route-token');
  const saved = page.waitForRequest(request => request.url().endsWith('/action') && request.postDataJSON()?.action === 'save_provider_credential');
  await page.getByRole('button', { name: 'Save', exact: true }).first().click();
  expect((await saved).postDataJSON().args.apiKey).toBe('company-route-token');
  await expect(page.getByText('Fixture credential saved.')).toBeVisible();
});

async function routeElevenLabsSetup(page: Page, stored: { voiceId: string; spamCallerVoiceId: string }, statusLoaded?: Promise<void>) {
  const saves: any[] = [];
  await page.route('**/action', async route => {
    const payload = route.request().postDataJSON();
    if (payload.action === 'save_provider_credential') {
      saves.push(payload.args);
      Object.assign(stored, payload.args.settings);
      return route.fulfill({ json: { ok: true, message: 'Fixture ElevenLabs setup saved.' } });
    }
    if (payload.action === 'provider_credentials_status') await statusLoaded;
    return route.fulfill({ json: { ok: true, providers: [{ id: 'elevenlabs', label: 'ElevenLabs', configured: true, settings: { ...stored } }] } });
  });
  await page.getByRole('button', { name: 'Provider setup', exact: true }).click();
  const card = page.locator('div').filter({ has: page.getByRole('heading', { name: 'ElevenLabs', exact: true }) }).filter({ has: page.getByLabel('Voice ID', { exact: true }) }).last();
  return {
    saves, card,
    key: card.locator('input[type="password"]'),
    voice: card.getByLabel('Voice ID', { exact: true }),
    spamVoice: card.getByLabel('Spam Voice ID', { exact: true }),
    save: card.getByRole('button', { name: 'Save', exact: true }),
  };
}

test('an ElevenLabs key saved before settings load does not wipe the stored voice IDs', async ({ page }) => {
  let loadSettings!: () => void;
  const stored = { voiceId: 'stored-voice', spamCallerVoiceId: 'stored-spam-voice' };
  const { saves, voice, spamVoice, key, save } = await routeElevenLabsSetup(page, stored, new Promise<void>(resolve => { loadSettings = resolve; }));
  await expect(voice).toHaveValue('');
  await voice.fill('typed-then-erased');
  await voice.fill('');
  await key.fill('fixture-elevenlabs-key');
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toEqual({ provider: 'elevenlabs', apiKey: 'fixture-elevenlabs-key', settings: {} });
  loadSettings();
  await expect(voice).toHaveValue('stored-voice');
  await expect(spamVoice).toHaveValue('stored-spam-voice');
  expect(stored).toEqual({ voiceId: 'stored-voice', spamCallerVoiceId: 'stored-spam-voice' });
});

test('clearing the only ElevenLabs voice ID saves an explicit clear and leaves untouched fields out', async ({ page }) => {
  const stored = { voiceId: 'stored-voice', spamCallerVoiceId: '' };
  const { saves, voice, spamVoice, key, save } = await routeElevenLabsSetup(page, stored);
  await expect(voice).toHaveValue('stored-voice');
  await voice.fill('');
  await save.click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toEqual({ provider: 'elevenlabs', apiKey: '', settings: { voiceId: '' } });
  await expect(page.getByText('Fixture ElevenLabs setup saved.')).toBeVisible();
  await expect(voice).toHaveValue('');
  await expect(spamVoice).toHaveValue('');
  await key.fill('fixture-elevenlabs-key');
  await save.click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1]).toEqual({ provider: 'elevenlabs', apiKey: 'fixture-elevenlabs-key', settings: {} });
  await expect(key).toHaveValue('');
  await save.click();
  await expect(page.getByText('Enter a key or supported provider setting before saving.')).toBeVisible();
  expect(saves).toHaveLength(2);
  expect(stored).toEqual({ voiceId: '', spamCallerVoiceId: '' });
});

test('clearing captions keeps an active session accepting new turns', async ({ page }) => {
  await page.getByRole('button', { name: 'Connect session', exact: true }).click();
  await page.getByRole('button', { name: 'Short turn' }).click();
  await page.getByRole('button', { name: 'Clear captions', exact: true }).click();
  await expect(page.getByLabel('Captions')).toBeEmpty();
  await page.getByRole('button', { name: 'Meeting turn' }).click();
  await expect(page.getByLabel('Captions')).toHaveText('Current meeting turn');
});

for (const cancel of [false, true]) test(`Calendar grant after waiting is ${cancel ? 'ignored after explicit cancellation' : 'accepted'}`, async ({ page }) => {
  await page.clock.install();
  await page.getByRole('button', { name: 'Calendar timeout', exact: true }).click();
  await page.clock.fastForward(75_000);
  await expect(page.getByText('Still waiting for Google. Finish in the sign-in window.')).toBeVisible();
  if (cancel) await page.evaluate(() => window.fixture.cancelCalendar());
  await page.evaluate(() => window.fixture.calendarRespond());
  await expect(page.getByLabel('Authorized')).toHaveText(String(!cancel));
  await expect(page.getByText('Still waiting for Google. Finish in the sign-in window.')).toBeHidden();
  await expect(page.locator('body')).not.toContainText('DISPOSABLE_CALENDAR_TOKEN');
});

test('invalid Client ID has distinct feedback', async ({ page }) => {
  await page.getByRole('button', { name: 'Calendar invalid', exact: true }).click();
  await expect(page.getByText('Google rejected that Client ID. Open Calendar setup to enter a valid Client ID.')).toBeVisible();
});

for (const lowerFirst of [false, true]) test(`stacked modal ${lowerFirst ? 'lower' : 'upper'} closes first without leaving inert background`, async ({ page }) => {
  const opener = page.getByRole('button', { name: 'Client ID setup' });
  await opener.click();
  await page.evaluate(() => window.fixture.confirm());
  await expect(page.getByRole('alertdialog')).toBeVisible();
  if (lowerFirst) await page.evaluate(() => window.fixture.closeClient());
  await expect(page.locator('main')).toHaveAttribute('inert', '');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog')).toBeHidden();
  if (!lowerFirst) {
    await expect(page.getByRole('dialog').getByRole('textbox')).toBeFocused();
    await page.keyboard.press('Escape');
  }
  await expect(page.locator('main')).not.toHaveAttribute('inert');
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('modal keeps manual notifications accessible and dismissible', async ({ page }) => {
  await page.evaluate(() => window.fixture.notify('Synthetic durable outcome', 0));
  await page.getByRole('button', { name: 'Client ID setup' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Synthetic durable outcome' })).toBeVisible();
  const dismiss = page.getByRole('button', { name: 'Dismiss notification' });
  await dismiss.focus(); await expect(dismiss).toBeFocused();
  await dismiss.click();
  await expect(page.getByText('Synthetic durable outcome')).toBeHidden();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('transient burst retains manual outcomes behind an explicit overflow control', async ({ page }) => {
  await page.evaluate(() => {
    window.fixture.notify('Retained first outcome', 0);
    for (let index = 0; index < 6; index++) window.fixture.notify(`Transient ${index}`, 60000);
  });
  await page.getByRole('button', { name: 'Show 1 earlier notifications' }).click();
  await expect(page.getByText('Retained first outcome')).toBeVisible();
});

test('long confirmation and Client ID panel remain within a small viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 400 });
  await page.evaluate(() => window.fixture.confirm('Long title '.repeat(300)));
  const dialog = page.getByRole('alertdialog');
  const box = (await dialog.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(400);
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  await expect(cancel).toBeInViewport(); await cancel.click();
  await page.getByRole('button', { name: 'Client ID setup' }).click();
  const setup = page.getByRole('dialog');
  const setupBox = (await setup.boundingBox())!;
  expect(setupBox.y).toBeGreaterThanOrEqual(0); expect(setupBox.y + setupBox.height).toBeLessThanOrEqual(400);
  await setup.getByRole('button', { name: 'Cancel' }).click();
  await expect(setup).toBeHidden();
});

for (const approve of [false, true]) test(`staged email body is reviewed before ${approve ? 'confirmed send' : 'cancel'}`, async ({ page }) => {
  const body = '<script>privateSyntheticCode()</script>\n' + 'A long draft line with context.\n'.repeat(100) + 'Final sentence';
  const sent: any[] = [];
  const item = { id: 'fixture-message', accountId: 'fixture-account', threadId: 'fixture-thread', sender: 'recipient@example.invalid', subject: 'Synthetic subject', needsReply: true, priority: 1 };
  await page.route('**/action', route => {
    const { action, args } = route.request().postDataJSON();
    if (action === 'confirm_email_action') sent.push(args);
    const payload: any = action === 'email_status' ? { ready: true }
      : action === 'read_email_digest' ? { items: [item], counts: { urgent: 1, needsReply: 1, draftsReady: 0, fyi: 0 } }
      : action === 'draft_email_reply' ? { draftReply: body }
      : action === 'stage_email_action' ? { stagedAction: { ...args, id: 'fixture-staged', expiresAt: new Date(Date.now() + 60000).toISOString() } }
      : {};
    return route.fulfill({ json: { ok: true, ...payload } });
  });
  await page.getByRole('button', { name: 'Email fixture' }).click();
  await page.getByRole('button', { name: 'Stage send', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.setViewportSize({ width: 360, height: 520 });
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('recipient@example.invalid'); await expect(dialog).toContainText('Synthetic subject');
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await expect(dialog.getByRole('region', { name: 'Message preview' })).toHaveText(body);
  await expect(dialog.getByRole('region', { name: 'Message preview' }).locator('script')).toHaveCount(0);
  expect(sent).toEqual([]);
  await expect(dialog.getByRole('button', { name: 'Send email' })).toBeInViewport();
  await dialog.getByRole('button', { name: approve ? 'Send email' : 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => sent.length).toBe(approve ? 1 : 0);
  if (approve) expect(sent[0]).toEqual({ stagedActionId: 'fixture-staged', confirmed: true });
});

for (const restore of [false, true]) for (const fail of [false, true]) test(`a permission ${restore ? 'restore' : 'change'} is one all-or-nothing group change${fail ? ' that, when refused, changes nothing and refreshes committed state' : ''}`, async ({ page }) => {
  const visualCapture = ['capture_screens', 'capture_native_context', 'start_vision_session'];
  const [before, after] = restore ? ['disabled', 'allowWhenUserInitiated'] : ['allowWhenUserInitiated', 'disabled'];
  const committed: Record<string, { action: string; policy: string }> = Object.fromEntries(visualCapture.map(action => [action, { action, policy: before }]));
  const requests: Array<{ dashboard?: string; actions: string[] }> = [];
  let refreshedAfterChange = false;
  await page.evaluate(() => { (window as any).jasperDesktop = { dashboardAuthority: async () => 'synthetic-dashboard-key-000000000000000000' }; });
  await page.route('**/action', route => {
    const request = route.request();
    const payload = request.postDataJSON();
    if (payload.action === 'set_action_permission') {
      const entries: Array<{ action: string; policy: string }> = payload.args.actions ?? [{ action: payload.args.action, policy: payload.args.policy }];
      requests.push({ dashboard: request.headers()['x-jasper-dashboard'], actions: entries.map(entry => entry.action) });
      // The agent applies each request whole or not at all.
      if (fail && entries.some(entry => entry.action === 'start_vision_session')) return route.fulfill({ status: 409, json: { ok: false, message: 'Synthetic permission change denied.' } });
      for (const entry of entries) committed[entry.action] = { action: entry.action, policy: entry.policy };
      return route.fulfill({ json: { ok: true, message: 'Permissions saved.' } });
    }
    if (payload.action === 'list_connectors' && requests.length) refreshedAfterChange = true;
    return route.fulfill({ json: { ok: true, security: {}, connectors: [], policies: committed } });
  });
  await page.getByRole('button', { name: 'Admin fixture', exact: true }).click();
  const group = page.locator('div.grid').filter({ has: page.getByRole('heading', { name: 'Visual Capture', exact: true }) }).last();
  const chip = group.locator('span.jx-chip');
  const label = { disabled: 'Off', allowWhenUserInitiated: 'On When Asked' } as const;
  await expect(chip).toHaveText(label[before]);
  if (restore) {
    await group.getByRole('button', { name: /Restore/ }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Restore defaults', exact: true }).click();
  } else await group.getByRole('button', { name: 'Off', exact: true }).click();
  await expect.poll(() => refreshedAfterChange).toBe(true);
  expect(requests, 'the whole group goes in one request with dashboard authority').toEqual([{ dashboard: 'synthetic-dashboard-key-000000000000000000', actions: visualCapture }]);
  if (fail) {
    await expect(page.getByText(/^Synthetic permission change denied\./)).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('may still be running or partly applied');
    await expect(chip, 'a refused change leaves no part of the group changed').toHaveText(label[before]);
  } else {
    await expect(chip, 'positive control: a saved change applies to every action in the group').toHaveText(label[after]);
  }
});
