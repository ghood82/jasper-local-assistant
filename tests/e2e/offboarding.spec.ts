import { expect, test } from '@playwright/test';

test('lost archive response preserves uncertainty after a failed reconciliation', async ({ page, baseURL }) => {
  let mutations = 0;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(baseURL!).origin) return route.continue();
    if (url.hostname !== '127.0.0.1' || url.port !== '8787' || url.pathname !== '/action') return route.abort();
    const { action } = route.request().postDataJSON();
    if (action === 'local_data_inventory') return mutations
      ? route.fulfill({ status: 503, json: { ok: false, message: 'Synthetic inventory unavailable.' } })
      : route.fulfill({ json: { ok: true, targets: [{ id: 'local_records', label: 'Archive fixture', paths: [] }], deletion: {} } });
    expect(action).toBe('reset_local_data'); mutations++;
    return route.abort('failed');
  });
  await page.goto('/tests/e2e/fixtures/offboarding.html');
  await page.getByRole('radio', { name: 'Archive selected data' }).check();
  await page.getByRole('checkbox', { name: /Archive fixture/ }).check();
  await page.getByRole('textbox', { name: 'Confirmation Phrase' }).fill('RESET JASPER');
  await page.getByRole('button', { name: 'Archive selected data', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Archive data', exact: true }).click();
  await expect(page.getByText(/The archive result was not confirmed/)).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Do not restart Jasper until status can be checked' })).toBeVisible();
  await expect(page.getByText(/Close and reopen Jasper, then try Sync again/)).toHaveCount(0);
  expect(mutations).toBe(1);
});

test('keep, archive and confirmed pending deletion remain distinct; cancellation is available', async ({ page, baseURL }) => {
  let pending: { requestId: string; targets: string[] } | null = null;
  const requests: string[] = [];
  const target = { id: 'private_records', label: 'Private records fixture', description: 'Shared Markdown remains.', paths: ['/disposable/vault/.jasper'], summary: { exists: true, files: 1, bytes: 40 } };
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(baseURL!).origin) return route.continue();
    if (url.hostname !== '127.0.0.1' || url.port !== '8787' || url.pathname !== '/action') return route.abort();
    const payload = route.request().postDataJSON();
    requests.push(payload.action);
    let response: Record<string, unknown> = { ok: true };
    if (payload.action === 'local_data_inventory') response = { ...response, resetPhrase: 'RESET JASPER', deletePhrase: 'PERMANENTLY DELETE JASPER DATA', archiveRoot: '/disposable/archive', targets: [{ ...target, id: 'local_records' }], deletionTargets: [target], deletion: { pending }, retainedSharedPaths: ['/disposable/vault/Documents'] };
    else if (payload.action === 'permanently_delete_local_data') {
      expect(payload.args.confirmed).toBe(true);
      expect(payload.args.confirmationText).toBe('PERMANENTLY DELETE JASPER DATA');
      pending = { requestId: 'fixture-deletion-id', targets: payload.args.targets };
      response = { ...response, status: 'deletion_pending', message: 'Deletion is scheduled, not complete.' };
    } else if (payload.action === 'cancel_local_data_deletion') {
      expect(payload.args.requestId).toBe('fixture-deletion-id');
      expect(payload.args.confirmed).toBe(true);
      pending = null;
      response = { ...response, message: 'Pending deletion cancelled.' };
    } else throw new Error(`Unexpected action ${payload.action}`);
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(response), headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto('/tests/e2e/fixtures/offboarding.html');
  await expect(page.getByRole('radio', { name: 'Keep my data' })).toBeChecked();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.getByRole('radio', { name: 'Archive selected data' }).check();
  await expect(page.getByText('An archive retains your data on this Mac; it is not permanent deletion.')).toBeVisible();
  await page.getByRole('radio', { name: 'Permanently delete selected data' }).check();
  const schedule = page.getByRole('button', { name: 'Schedule permanent deletion', exact: true });
  await expect(schedule).toBeDisabled();
  await page.getByRole('checkbox', { name: /Private records fixture/ }).check();
  await page.getByRole('textbox', { name: 'Confirmation Phrase' }).fill('RESET JASPER');
  await expect(schedule).toBeDisabled();
  await page.getByRole('textbox', { name: 'Confirmation Phrase' }).fill('PERMANENTLY DELETE JASPER DATA');
  await schedule.click();
  await expect(page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  expect(requests).not.toContain('permanently_delete_local_data');
  await schedule.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Schedule permanent deletion' }).click();
  await expect(page.getByText('Deletion pending — data has not been deleted.')).toBeVisible();
  await expect(schedule).toBeDisabled();
  await page.getByRole('button', { name: 'Cancel pending deletion' }).click();
  await expect(page.getByText('Pending deletion cancelled.')).toBeVisible();
  await expect(page.getByText('Deletion pending — data has not been deleted.')).toBeHidden();
  expect(requests.filter(action => action === 'permanently_delete_local_data')).toHaveLength(1);
});

for (const partial of [false, true]) {
  test(`recovery exposes cancellation and truthful ${partial ? 'partial' : 'unstarted'} deletion state`, async ({ page, baseURL }) => {
    let cancelled = false;
    const target = { id: 'private_records', label: 'Recovery fixture', paths: ['/disposable/vault/.jasper'], summary: { exists: true, symlinks: 1, files: 0 } };
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === new URL(baseURL!).origin) return route.continue();
      if (url.hostname !== '127.0.0.1' || url.port !== '8787' || url.pathname !== '/action') return route.abort();
      const payload = route.request().postDataJSON();
      const response = payload.action === 'local_data_inventory'
        ? { ok: true, recovery: true, recoveryReason: 'An approved archive changed.', targets: [], deletionTargets: [target], deletion: { pending: cancelled ? null : { requestId: 'blocked-fixture', targets: ['private_records'], ...(partial ? { progress: { completed: ['one-file'], attempting: 'provider_credentials' } } : {}) }, ...(cancelled && partial ? { lastResult: { message: 'Partial cancellation receipt retained.', cancelledAt: '2026-09-07', progress: { completed: ['one-file'], attempting: 'provider_credentials' } } } : {}) } }
        : { ok: true, message: partial ? 'Remaining deletion cancelled. Cancellation cannot restore removed data.' : 'Pending deletion cancelled. No data was deleted.' };
      if (payload.action === 'cancel_local_data_deletion') {
        expect(payload.args.requestId).toBe('blocked-fixture');
        cancelled = true;
      } else expect(payload.action).toBe('local_data_inventory');
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(response) });
    });
    await page.goto('/tests/e2e/fixtures/offboarding.html');
    await expect(page.getByText(partial ? 'Deletion interrupted — earlier steps may have removed data.' : 'Deletion blocked — no data was deleted.')).toBeVisible();
    await expect(page.getByText('An approved archive changed.')).toBeVisible();
    await page.getByRole('radio', { name: 'Permanently delete selected data' }).check();
    await expect(page.getByText(/symbolic link.*linked data is not counted/)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel pending deletion' }).click();
    await expect(page.getByText(partial ? 'Remaining deletion cancelled. Cancellation cannot restore removed data.' : 'Pending deletion cancelled. No data was deleted.')).toBeVisible();
    if (partial) {
      await expect(page.getByText(/No data was deleted/)).toHaveCount(0);
      await expect(page.getByText('Cancelled: 2026-09-07')).toBeVisible();
      await page.getByText('Retained deletion progress', { exact: true }).click();
      await expect(page.getByText('Last attempted step (may be partial): provider_credentials')).toBeVisible();
      await expect(page.getByText('one-file', { exact: true })).toBeVisible();
    }
  });
}

for (const lostResponse of ['schedule', 'cancel'] as const) {
  test(`lost ${lostResponse} response reconciles pending deletion without retrying the mutation`, async ({ page, baseURL }) => {
    let pending: any = lostResponse === 'cancel' ? { requestId: 'uncertain-id', targets: ['private_records'] } : null;
    let mutations = 0;
    const description = 'Also remove saved external memory connections and their access keys from the retained configuration file.';
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === new URL(baseURL!).origin) return route.continue();
      if (url.hostname !== '127.0.0.1' || url.port !== '8787' || url.pathname !== '/action') return route.abort();
      const payload = route.request().postDataJSON();
      if (payload.action === 'local_data_inventory') return route.fulfill({ json: { ok: true, deletionTargets: [{ id: 'private_records', label: 'Private records fixture', description, paths: [] }], deletion: { pending } } });
      mutations++;
      expect(payload.args.confirmed).toBe(true);
      expect(payload.action).toBe(lostResponse === 'schedule' ? 'permanently_delete_local_data' : 'cancel_local_data_deletion');
      pending = lostResponse === 'schedule' ? { requestId: 'uncertain-id', targets: ['private_records'] } : null;
      return route.abort('failed');
    });
    await page.goto('/tests/e2e/fixtures/offboarding.html');
    if (lostResponse === 'schedule') {
      await page.getByRole('radio', { name: 'Permanently delete selected data' }).check();
      await page.getByRole('checkbox', { name: /Private records fixture/ }).check();
      await page.getByRole('textbox', { name: 'Confirmation Phrase' }).fill('PERMANENTLY DELETE JASPER DATA');
      await page.getByRole('button', { name: 'Schedule permanent deletion', exact: true }).click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText(description);
      await dialog.getByRole('button', { name: 'Schedule permanent deletion', exact: true }).click();
      await expect(page.getByText(/The scheduling response was not confirmed/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Cancel pending deletion' })).toBeVisible();
    } else {
      await page.getByRole('button', { name: 'Cancel pending deletion' }).click();
      await expect(page.getByText(/Cancellation was not confirmed/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Cancel pending deletion' })).toHaveCount(0);
    }
    expect(mutations).toBe(1);
  });
}

for (const unavailable of [false, true]) test(`rejected deletion preserves guidance and ${unavailable ? 'marks stale status' : 'reports checked status'}`, async ({ page, baseURL }) => {
  let attempted = false;
  const target = { id: 'private_records', label: 'Private records fixture', description: 'Fixture only.', paths: [] };
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === new URL(baseURL!).origin) return route.continue();
    if (url.hostname !== '127.0.0.1' || url.port !== '8787' || url.pathname !== '/action') return route.abort();
    const { action } = route.request().postDataJSON();
    if (action === 'local_data_inventory') return attempted && unavailable
      ? route.fulfill({ status: 503, json: { ok: false, message: 'Synthetic inventory unavailable.' } })
      : route.fulfill({ json: { ok: true, deletionTargets: [target], deletion: { pending: null } } });
    expect(action).toBe('permanently_delete_local_data'); attempted = true;
    return route.fulfill({ status: 400, json: { ok: false, message: 'Remove the symbolic link before scheduling deletion.' } });
  });
  await page.goto('/tests/e2e/fixtures/offboarding.html');
  await page.getByRole('radio', { name: 'Permanently delete selected data' }).check();
  await page.getByRole('checkbox', { name: /Private records fixture/ }).check();
  await page.getByRole('textbox', { name: 'Confirmation Phrase' }).fill('PERMANENTLY DELETE JASPER DATA');
  await page.getByRole('button', { name: 'Schedule permanent deletion', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Schedule permanent deletion', exact: true }).click();
  await expect(page.getByText(/Remove the symbolic link before scheduling deletion/)).toBeVisible();
  await expect(page.getByText(unavailable ? /displayed information is stale/ : /Latest check shows no pending deletion/)).toBeVisible();
  await expect(page.getByText(/The scheduling response was not confirmed/)).toHaveCount(0);
  if (unavailable) {
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Do not restart Jasper until status can be checked' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Schedule permanent deletion', exact: true })).toHaveAttribute('aria-describedby', 'offboarding-stale');
  }
  await expect(page.getByRole('button', { name: 'Schedule permanent deletion', exact: true })).toBeDisabled();
});
