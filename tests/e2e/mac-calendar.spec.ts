import { expect, test } from './fixtures/networkGuard';

// Jasper reads the Mac calendars on its own when it opens. It sends no calendar
// names, so the helper uses the calendars chosen for this Mac instead of only
// one called "iCloud".

const PAGE_ASSET_HOSTS = ['fonts.googleapis.com', 'accounts.google.com'];

test.beforeEach(async ({ networkGuard }) => {
  networkGuard.intercept(...PAGE_ASSET_HOSTS);
});

test('the Mac calendar loads by itself at start and asks the helper for its chosen calendars', async ({ page }) => {
  const reads: any[] = [];
  const start = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  start.setHours(10, 0, 0, 0);
  const end = new Date(start.getTime() + 60 * 60 * 1000);

  await page.route('http://127.0.0.1:49998/**', route => route.abort());
  await page.route('http://127.0.0.1:8787/**', async route => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' } });
      return;
    }
    const payload = request.method() === 'POST' ? request.postDataJSON() : {};
    const calendars = [{ id: '1', name: 'Work' }, { id: '2', name: 'Family' }];
    if (payload?.action === 'list_macos_calendars') {
      await route.fulfill({ json: { ok: true, calendars }, headers: { 'access-control-allow-origin': '*' } });
      return;
    }
    if (payload?.action === 'read_macos_calendar_events') {
      reads.push(payload.args);
      await route.fulfill({
        json: {
          ok: true,
          calendars,
          selectedCalendarCount: 2,
          defaultFiltered: true,
          events: [{ id: 'fixture-1', title: 'Fixture planning sync', startDate: start.toISOString(), endDate: end.toISOString(), isAllDay: false, location: '', calendarId: '1', calendarName: 'Work' }],
        },
        headers: { 'access-control-allow-origin': '*' },
      });
      return;
    }
    await route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper.orbMode', '0');
  });

  await page.goto('/?ui=classic');
  const sidebar = page.getByRole('navigation', { name: 'Dashboard sections' });
  await expect(sidebar).toBeVisible();

  // Nobody pressed Connect: the start-up load read the calendar.
  await expect.poll(() => reads.length).toBeGreaterThan(0);
  expect(reads[0]).toMatchObject({ calendarIds: [], calendarNames: [], lookAheadDays: 14 });

  // The sidebar's Calendar link carries the number of events loaded, so its
  // name reads "Calendar 1" once the start-up read has filled the dashboard.
  const calendarLink = sidebar.getByRole('button', { name: /^Calendar\s*1$/ });
  await expect(calendarLink).toBeVisible();
  await calendarLink.click();
  await expect(page.getByText('Fixture planning sync').first()).toBeVisible();
});

test('a failed Mac read is visible and can be retried even when Apple Calendar listed accounts', async ({ page }) => {
  let canRead = false;
  const calendars = [{ id: '1', name: 'Work' }];
  await page.route('http://127.0.0.1:49998/**', route => route.abort());
  await page.route('http://127.0.0.1:8787/**', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const action = route.request().method() === 'POST' ? route.request().postDataJSON()?.action : '';
    if (action === 'list_macos_calendars') return route.fulfill({ headers, json: { ok: true, calendars } });
    if (action === 'read_macos_calendar_events') {
      return route.fulfill({ headers, json: canRead
        ? { ok: true, calendars, events: [], selectedCalendarCount: 1 }
        : { ok: false, message: 'Calendar.app did not respond.' } });
    }
    return route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper.orbMode', '0');
  });
  await page.goto('/?ui=classic');
  await page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('button', { name: /^Calendar/ }).click();
  await expect(page.getByText('Mac Calendar sync failed. Calendar.app did not respond.')).toBeVisible();
  canRead = true;
  await page.getByTitle('Connect Mac Calendar', { exact: true }).click();
  await expect(page.getByTitle('1 Mac calendars connected')).toBeVisible();
  await expect(page.getByText(/Mac Calendar sync failed/)).toHaveCount(0);
});
