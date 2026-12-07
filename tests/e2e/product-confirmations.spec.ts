import { expect, test } from '@playwright/test';

test('vault, lifelog, and closure controls pass only explicit approval to the agent', async ({ page, baseURL }) => {
  const writes: { action: string; args: Record<string, unknown> }[] = [];
  const limitedExportMessage = 'Exported 50 of 75 matching memory vault records. Limit: 50. Export a narrower selection or raise the limit (up to 200) to include more records.';
  const protectedActions = new Set([
    'delete_memory_record', 'export_memory_records', 'confirm_closure_action',
    'delete_lifelog_session', 'export_lifelog_session',
  ]);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(baseURL || 'http://127.0.0.1:3000').origin) return route.continue();
    return route.abort();
  });
  await page.route('**/action', async route => {
    const { action, args } = route.request().postDataJSON();
    if (protectedActions.has(action)) {
      writes.push({ action, args });
      await route.fulfill({ status: args.confirmed === true ? 200 : 409, json: {
        ok: args.confirmed === true, message: args.confirmed === true ? (action === 'delete_memory_record' ? 'Indexed memory deleted. Legacy exports and user-authored copies may remain.' : action === 'export_memory_records' ? limitedExportMessage : 'Approved') : 'Confirmation required',
      } });
      return;
    }
    await route.fulfill({ json: {
      ok: true,
      ...(action === 'list_memory_records' ? { records: [{ id: 'mem-fixture', kind: 'memory', title: 'Fixture memory', content: 'Saved fact' }] } : {}),
      ...(action === 'list_lifelog_sessions' ? { lifelogSessions: [{ id: 'log-fixture', title: 'Fixture log', status: 'stopped' }] } : {}),
      ...(action === 'build_closure_queue' ? { closureItems: [{ id: 'closure-fixture', title: 'Fixture closure', status: 'staged', proposedAction: { action: 'complete_todo', args: { id: 'todo-fixture' }, label: 'Mark todo complete when done' } }] } : {}),
    } });
  });
  await page.goto('/tests/e2e/fixtures/product-expansion.html');
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await expect(page.getByText('Fixture memory', { exact: true })).toBeVisible();

  async function approveControl(label: string, action: string, expectedArgs: Record<string, unknown>) {
    const control = page.getByRole('button', { name: label, exact: true });
    const before = writes.length;
    await control.click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    if (action === 'delete_memory_record') { await expect(dialog).toContainText('Legacy exports'); await expect(dialog).toContainText('does not erase all copies'); }
    if (action === 'export_memory_records') { await expect(dialog).toContainText('at most 50 matching memory vault records'); await expect(dialog).toContainText('discloses any omitted records'); }
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(control).toBeVisible();
    expect(writes).toHaveLength(before);
    await control.click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: label, exact: true }).click();
    await expect.poll(() => writes.length).toBe(before + 1);
    expect(writes.at(-1)).toMatchObject({ action, args: { ...expectedArgs, confirmed: true } });
    await expect(control).toBeVisible();
  }

  await approveControl('Delete', 'delete_memory_record', { id: 'mem-fixture', kind: 'memory' });
  await expect(page.getByText('Indexed memory deleted. Legacy exports and user-authored copies may remain.')).toBeVisible();
  await approveControl('Export', 'export_memory_records', { limit: 50 });
  await expect(page.getByText(limitedExportMessage, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Workflows', exact: true }).click();
  await expect(page.getByText('stopped: Fixture log', { exact: true })).toBeVisible();
  await approveControl('Export', 'export_lifelog_session', { sessionId: 'log-fixture' });
  await approveControl('Delete', 'delete_lifelog_session', { sessionId: 'log-fixture' });
  await page.getByRole('button', { name: 'Find loose ends', exact: true }).click();
  await expect(page.getByText('Fixture closure', { exact: true })).toBeVisible();
  await expect(page.getByText('Suggested: Mark todo complete when done', { exact: true })).toBeVisible();
  const tasksChanged = page.evaluate(() => new Promise<boolean>(resolve => window.addEventListener('jasper:tasks-changed', () => resolve(true), { once: true })));
  await approveControl('Mark done', 'confirm_closure_action', { id: 'closure-fixture' });
  // The Tasks list is told to refresh once the step has run.
  expect(await tasksChanged).toBe(true);
  await expect(page.getByText('Done: Fixture closure.', { exact: true })).toBeVisible();
});

test('connector dialogs preserve cancel, disclosure, and explicit approval', async ({ page, baseURL }) => {
  const writes: { action: string; args: Record<string, unknown> }[] = [];
  type ConsentOperation = { operation: 'prepare'; action: string; args: Record<string, unknown> }
    | { operation: 'cancel' | 'commit'; token: string };
  const consentOperations: ConsentOperation[] = [];
  const pendingTokens = new Set<string>();
  let nextToken = 0;
  const protectedActions = new Set(['set_memory_storage_root', 'add_memory_connector', 'remove_memory_connector']);
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await page.route('**/action', async route => {
    const { action, args } = route.request().postDataJSON();
    if (protectedActions.has(action)) writes.push({ action, args });
    if (action === 'add_memory_connector') return route.fulfill({ status: 409, json: { ok: false, message: 'Dashboard consent required.' } });
    await route.fulfill({ json: {
      ok: true,
      ...(action === 'get_memory_storage_config' ? {
        storage: { root: '/temporary/current', envOverride: false },
        connectors: [{ id: 'connector-fixture', name: 'Fixture connector', syncMode: 'mirror', enabled: true }],
      } : {}),
    } });
  });
  await page.route('**/memory-connectors/consent', route => {
    const operation = route.request().postDataJSON() as ConsentOperation;
    consentOperations.push(operation);
    expect(route.request().headers()['x-jasper-memory-consent']).toBe('dashboard');
    if (operation.operation === 'prepare') {
      const token = `synthetic-one-use-${++nextToken}`;
      pendingTokens.add(token);
      return route.fulfill({ json: { ok: true, token, preview: {
        name: 'Reviewed Sample connector', url: 'https://memory.example.test/mcp',
        syncMode: 'mirror', enabled: true, hasAccessKey: true,
      } } });
    }
    const valid = pendingTokens.delete(operation.token);
    return route.fulfill({ status: valid ? 200 : 409, json: {
      ok: valid, message: !valid ? 'Consent is missing or already consumed.'
        : operation.operation === 'commit' ? 'Fixture connector saved.' : 'Cancelled.',
    } });
  });
  await page.goto('/tests/e2e/fixtures/product-expansion.html');
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await expect(page.getByText('/temporary/current', { exact: true })).toBeVisible();

  async function approve(controlName: string, confirmName: string, disclosure: string, action: string, expected: Record<string, unknown>) {
    const control = page.getByRole('button', { name: controlName, exact: true });
    const before = writes.length;
    await control.click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText(disclosure);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    expect(writes).toHaveLength(before);
    await control.click();
    await dialog.getByRole('button', { name: confirmName, exact: true }).click();
    await expect.poll(() => writes.length).toBe(before + 1);
    expect(writes.at(-1)).toMatchObject({ action, args: { ...expected, confirmed: true } });
    await expect(dialog).toBeHidden();
  }

  // Storage approval is covered by memory-connector-consent.spec.ts.
  await page.getByPlaceholder('name (e.g. Mem0)').fill('Sample connector');
  await page.getByPlaceholder('MCP server URL').fill('https://memory.example.test/mcp');
  await page.getByPlaceholder('access key', { exact: true }).fill('fixture-only-key');
  const add = page.getByRole('button', { name: 'Add', exact: true });
  const dialog = page.getByRole('alertdialog', { name: 'Confirm external memory connector', exact: true });
  await add.click();
  await expect(dialog).toContainText('Reviewed Sample connector');
  await expect(dialog).toContainText('Endpoint: https://memory.example.test/mcp');
  await expect(dialog).toContainText('Mode: mirror; enabled');
  await expect(dialog).toContainText('Memory titles, bodies and tags are sent to this service when mirroring or searching is enabled.');
  await expect(dialog).not.toContainText('fixture-only-key');
  const prepare: ConsentOperation = { operation: 'prepare', action: 'add_memory_connector', args: {
    name: 'Sample connector', url: 'https://memory.example.test/mcp', accessKey: 'fixture-only-key', syncMode: 'mirror',
  } };
  expect(consentOperations).toEqual([prepare]);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => consentOperations).toEqual([prepare, { operation: 'cancel', token: 'synthetic-one-use-1' }]);
  expect(pendingTokens.size).toBe(0);
  expect(writes.map(write => write.action)).toEqual([]);
  await add.click();
  await expect(dialog).toContainText('Reviewed Sample connector');
  await dialog.getByRole('button', { name: 'Apply change', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Fixture connector saved.', { exact: true })).toBeVisible();
  expect(consentOperations).toEqual([prepare, { operation: 'cancel', token: 'synthetic-one-use-1' },
    prepare, { operation: 'commit', token: 'synthetic-one-use-2' }]);
  expect(pendingTokens.size).toBe(0);
  await approve('Remove', 'Remove', 'No further memory content will be sent to it.', 'remove_memory_connector', { id: 'connector-fixture' });
  expect(writes.map(write => write.action)).toEqual(['remove_memory_connector']);
  expect(consentOperations.filter(operation => operation.operation === 'commit')).toEqual([{ operation: 'commit', token: 'synthetic-one-use-2' }]);
});
for (const failure of ['transport', 'server', 'non-json'] as const) {
  test(`a ${failure} failure does not diagnose vault corruption`, async ({ page, baseURL }) => {
    let listRequests = 0;
    await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
    await page.route('**/health', route => route.fulfill({ json: { ok: true } }));
    await page.route('**/action', route => {
      const { action } = route.request().postDataJSON();
      if (action !== 'list_memory_records') return route.fulfill({ json: { ok: true } });
      listRequests += 1;
      if (failure === 'transport') return route.abort('failed');
      if (failure === 'non-json') return route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Synthetic proxy failure</h1>' });
      return route.fulfill({ status: 503, json: { ok: false, message: 'Synthetic agent restarting.' } });
    });
    await page.goto('/tests/e2e/fixtures/product-expansion.html');
    await page.getByRole('button', { name: 'Memory', exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Could not load vault records from the local agent. Check the connection and try Sync again.');
    expect(listRequests).toBeGreaterThan(0);
    await expect(page.getByText(/repair the affected indexes/)).toBeHidden();
    await expect(page.getByText('No memory vault records loaded')).toBeHidden();
  });
}


test('a damaged vault kind shows an explicit warning while readable kinds remain usable', async ({ page, baseURL }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await page.route('**/action', route => {
    const { action, args } = route.request().postDataJSON();
    if (action !== 'list_memory_records') return route.fulfill({ json: { ok: true } });
    if (args.kind === 'meetings') return route.fulfill({ status: 500, json: { ok: false, message: 'Synthetic meetings index unavailable', unavailableKinds: ['meetings'] } });
    const partial = args.kind.includes(',');
    return route.fulfill({ json: { ok: true, partial, records: [{ id: 'readable-memory', kind: 'memory', title: 'Readable memory', content: 'Intact synthetic record' }], unavailableKinds: partial ? ['meetings'] : [] } });
  });
  await page.goto('/tests/e2e/fixtures/product-expansion.html');
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await expect(page.getByText('Readable memory', { exact: true })).toBeVisible();
  const memoryKind = page.getByRole('combobox').filter({ has: page.getByRole('option', { name: 'Meetings', exact: true }) });
  await memoryKind.selectOption('memories,todos,reminders,meetings');
  await expect(page.getByRole('status')).toHaveText('Some records are unavailable: meetings. Showing readable kinds only.');
  await expect(page.getByText('Readable memory', { exact: true })).toBeVisible();
  await memoryKind.selectOption('meetings');
  await expect(page.getByRole('status')).toHaveText('The selected vault indexes could not be read. Select other kinds or repair the affected indexes.');
  await expect(page.getByText('Readable memory', { exact: true })).toBeHidden();
  await expect(page.getByText('No memory vault records loaded')).toBeHidden();
  await memoryKind.selectOption('memories');
  await expect(page.getByText('Readable memory', { exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toBeHidden();
});

test('connector cards show unknown permissions as unknown, not as their connection status', async ({ page, baseURL }) => {
  const permissionsFile = '~/runtime/.jasper-autonomy/competitive-expansion/action-permissions.json';
  const unknownSummary = { totalActions: 2, disabled: 0, askEveryTime: 0, allowWhenUserInitiated: 0, disabledActions: [], writeActionsRequiringConfirmation: [] };
  const connectorActions: string[] = [];
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await page.route('**/action', route => {
    const { action } = route.request().postDataJSON();
    if (['revoke_connector', 'restore_connector'].includes(action)) connectorActions.push(action);
    if (action !== 'list_connectors') return route.fulfill({ json: { ok: true } });
    return route.fulfill({ json: {
      ok: true,
      message: `Found 1 connector. Connector permissions are unknown. Jasper could not read ${permissionsFile}. Restore or repair that file; Jasper will not overwrite it.`,
      unreadableFiles: [permissionsFile],
      policies: null,
      connectors: [{
        id: 'google-calendar', name: 'Google Calendar', category: 'calendar', status: 'unknown', setupState: 'unknown', configured: 'browser-managed',
        readActions: ['list_calendar_events'], writeActions: ['create_calendar_event'], riskLevel: 'medium', setupHint: 'Approve access in the browser.',
        permissionsUnreadable: true, requiresConfirmation: null, actionPolicies: { list_calendar_events: 'unknown', create_calendar_event: 'unknown' },
        disabledActions: [], policySummary: unknownSummary,
      }],
    } });
  });
  await page.goto('/tests/e2e/fixtures/product-expansion.html');
  await page.getByRole('button', { name: 'Trust', exact: true }).click();
  const card = page.locator('div.rounded-lg.p-3').filter({ has: page.getByText('Google Calendar', { exact: true }) });
  await expect(card).toContainText('Permissions unknown');
  await expect(card).not.toContainText('disabled');
  await expect(card).not.toContainText('browser-managed');
  await expect(card.getByRole('button', { name: 'Revoke', exact: true })).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Restore', exact: true })).toHaveCount(0);
  const notice = page.getByRole('alert').filter({ hasText: 'Connector permissions are unknown' });
  await expect(notice).toContainText(permissionsFile);
  await expect(notice).toContainText('Restore or repair');
  expect(connectorActions).toEqual([]);
});

test('loose ends confirmed before their step ran stay actionable, finished ones stay quiet', async ({ page, baseURL }) => {
  const todo = (id: string) => ({ action: 'complete_todo', args: { id }, label: 'Mark todo complete when done' });
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL || 'http://127.0.0.1:3000').origin ? route.continue() : route.abort());
  await page.route('**/action', async route => {
    const { action } = route.request().postDataJSON();
    await route.fulfill({ json: {
      ok: true,
      ...(action === 'build_closure_queue' ? { closureItems: [
        // Confirmed by an older Jasper before Confirm ran its step: the todo is still open.
        { id: 'legacy', title: 'Legacy confirmed todo', status: 'confirmed', executedAt: '', proposedAction: todo('todo-legacy') },
        { id: 'done', title: 'Finished todo', status: 'confirmed', executedAt: '2026-12-01T00:00:00.000Z', executedAction: 'complete_todo', proposedAction: todo('todo-done') },
        { id: 'ignored', title: 'Ignored todo', status: 'dismissed', proposedAction: todo('todo-ignored') },
      ] } : {}),
    } });
  });
  await page.goto('/tests/e2e/fixtures/product-expansion.html');
  await page.getByRole('button', { name: 'Workflows', exact: true }).click();
  await page.getByRole('button', { name: 'Find loose ends', exact: true }).click();
  const card = (title: string) => page.locator('section[aria-labelledby="loose-ends-title"] div.rounded-md', { hasText: title }).first();
  await expect(card('Legacy confirmed todo')).toContainText('Not done yet');
  await expect(card('Legacy confirmed todo').getByRole('button', { name: 'Mark done', exact: true })).toBeVisible();
  await expect(card('Legacy confirmed todo').getByRole('button', { name: 'Ignore', exact: true })).toBeVisible();
  await expect(card('Finished todo')).toContainText('Done');
  await expect(card('Finished todo').getByRole('button')).toHaveCount(0);
  await expect(card('Ignored todo')).toContainText('Ignored');
  await expect(card('Ignored todo').getByRole('button')).toHaveCount(0);
});
