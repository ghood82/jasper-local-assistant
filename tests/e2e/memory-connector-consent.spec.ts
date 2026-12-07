import { test, expect } from '@playwright/test';

test('connector setup displays exact server preview and cancellation never commits', async ({ page, baseURL }) => {
  const operations: any[] = [];
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await page.route('**/action', route => route.fulfill({ json: { ok: true, storage: { root: '/synthetic/vault' }, connectors: [] } }));
  await page.route('**/memory-connectors/consent', route => {
    const payload = route.request().postDataJSON(); operations.push(payload);
    expect(route.request().headers()['x-jasper-memory-consent']).toBe('dashboard');
    return route.fulfill({ json: payload.operation === 'prepare'
      ? { ok: true, token: 'synthetic-one-time-token', preview: { name: 'Reviewed server name', url: 'https://memory.example.test/mcp', syncMode: 'mirror', enabled: true, hasAccessKey: true } }
      : { ok: true, message: payload.operation === 'commit' ? 'Fixture connector saved.' : 'Cancelled.' } });
  });
  await page.goto('/tests/e2e/fixtures/product-expansion.html');
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.getByPlaceholder('name (e.g. Mem0)').fill('Requested name');
  await page.getByPlaceholder('MCP server URL').fill('https://memory.example.test/mcp');
  await page.getByPlaceholder('access key', { exact: true }).fill('SYNTHETIC_SECRET');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const confirmation = page.getByRole('alertdialog', { name: 'Confirm external memory connector', exact: true });
  await expect(confirmation).toContainText('Reviewed server name');
  await expect(confirmation).toContainText('https://memory.example.test/mcp');
  await expect(confirmation).toContainText('Mode: mirror; enabled');
  await expect(confirmation).not.toContainText('SYNTHETIC_SECRET');
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => operations.map(item => item.operation)).toEqual(['prepare', 'cancel']);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await confirmation.getByRole('button', { name: 'Apply change', exact: true }).click();
  await expect.poll(() => operations.map(item => item.operation)).toEqual(['prepare', 'cancel', 'prepare', 'commit']);
  expect(operations.at(-1)).toEqual({ operation: 'commit', token: 'synthetic-one-time-token' });
  await expect(page.getByText('Fixture connector saved.', { exact: true })).toBeVisible();
});

test('storage recovery uses the reviewed server preview and token-only consent, with pending cancellation', async ({ page, baseURL }) => {
  const operations: any[] = [], previews: string[] = [], actions: string[] = [], headers: string[] = [];
  let pending: any = null;
  const proposals = new Map<string, any>();
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await page.route('**/action', route => {
    actions.push(route.request().postDataJSON().action);
    return route.fulfill({ json: { ok: true, storage: { root: '/synthetic/current', restartRequired: Boolean(pending), pendingStorageSwitch: pending }, connectors: [] } });
  });
  await page.route('**/memory-connectors/consent', route => {
    const payload = route.request().postDataJSON(); operations.push(payload); headers.push(route.request().headers()['x-jasper-memory-consent']);
    if (payload.operation === 'prepare') {
      const token = `proposal-${operations.length}`;
      const preview = payload.args.cancelPending
        ? { currentRoot: '/synthetic/current', root: pending.root, mode: 'cancel', message: 'Cancel the pending change. Preserve both vaults and locks.' }
        : { currentRoot: '/synthetic/current', root: '/synthetic/retained-canonical', mode: 'reattach', message: 'Use this existing managed vault in place; no copying or deletion. Apply on next start.' };
      proposals.set(token, preview);
      return route.fulfill({ json: { ok: true, token, preview } });
    }
    if (payload.operation === 'commit') pending = proposals.get(payload.token).mode === 'cancel' ? null : { root: '/synthetic/retained-canonical' };
    return route.fulfill({ json: { ok: true, message: pending ? 'Fixture storage change scheduled.' : 'Fixture pending change cancelled.' } });
  });
  await page.goto('/tests/e2e/fixtures/product-expansion.html');
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.getByLabel('Memory storage folder').fill('/synthetic/retained');
  await page.getByLabel('Memory storage mode').selectOption('reattach');
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toBeVisible();
  previews.push(await confirmation.innerText());
  await expect(confirmation.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => operations.map(item => item.operation)).toEqual(['prepare', 'cancel']);
  expect(previews[0]).toContain('/synthetic/retained-canonical');
  expect(previews[0]).toContain('/synthetic/current');
  expect(previews[0]).toContain('Mode: reattach');
  expect(previews[0]).toContain('no copying or deletion');
  expect(pending).toBeNull();
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  await expect(confirmation).toBeVisible();
  previews.push(await confirmation.innerText());
  await confirmation.getByRole('button', { name: 'Schedule change', exact: true }).click();
  await expect.poll(() => operations.map(item => item.operation)).toEqual(['prepare', 'cancel', 'prepare', 'commit']);
  expect(operations[3]).toEqual({ operation: 'commit', token: 'proposal-3' });
  await expect(page.getByRole('button', { name: 'Cancel pending move' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel pending move' }).click();
  await expect(confirmation).toBeVisible();
  previews.push(await confirmation.innerText());
  await confirmation.getByRole('button', { name: 'Cancel pending change', exact: true }).click();
  await expect.poll(() => operations.map(item => item.operation)).toEqual(['prepare', 'cancel', 'prepare', 'commit', 'prepare', 'commit']);
  expect(operations[4].args).toEqual({ cancelPending: true });
  expect(operations[5]).toEqual({ operation: 'commit', token: 'proposal-5' });
  expect(previews[2]).toContain('Cancel pending memory change?');
  expect(previews[2]).toContain('Preserve both vaults and locks');
  await expect(page.getByRole('button', { name: 'Cancel pending move' })).toHaveCount(0);
  expect(actions).not.toContain('set_memory_storage_root');
  expect(headers.every(value => value === 'dashboard')).toBe(true);
});

test('adopting existing notes displays managed-copy implications before any commit', async ({ page, baseURL }) => {
  const operations: string[] = [], dialogs: string[] = [];
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(baseURL!).origin ? route.continue() : route.abort());
  await page.route('**/action', route => route.fulfill({ json: { ok: true, storage: { root: '/synthetic/current' }, connectors: [] } }));
  await page.route('**/memory-connectors/consent', route => {
    const payload = route.request().postDataJSON(); operations.push(payload.operation);
    return route.fulfill({ json: payload.operation === 'prepare' ? { ok: true, token: 'adopt-token', preview: { currentRoot: '/synthetic/current', root: '/synthetic/notes', mode: 'adopt', message: 'Create up to three Jasper-managed copies per Markdown note (up to 500 notes / 1500 copies), plus indexes. Original notes remain untouched.' } } : { ok: true } });
  });
  await page.goto('/tests/e2e/fixtures/product-expansion.html');
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.getByLabel('Memory storage folder').fill('/synthetic/notes');
  await page.getByLabel('Memory storage mode').selectOption('adopt');
  await page.getByRole('button', { name: 'Review change', exact: true }).click();
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toBeVisible();
  dialogs.push(await confirmation.innerText());
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect.poll(() => operations).toEqual(['prepare', 'cancel']);
  expect(dialogs[0]).toContain('three Jasper-managed copies per Markdown note');
  expect(dialogs[0]).toContain('1500 copies');
  expect(dialogs[0]).toContain('Original notes remain untouched');
});
