import { expect, test } from './fixtures/networkGuard';

test('an idle Jasper speaks a proactive alert once, without starting a microphone or a voice session', async ({ page, networkGuard }) => {
  networkGuard.intercept('fonts.googleapis.com', 'accounts.google.com');
  const completed: string[] = [];
  let delivered = false;
  await page.route('http://127.0.0.1:8787/**', async route => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const payload = request.method() === 'POST' ? request.postDataJSON() : {};
    if (payload?.action === 'claim_notifications') {
      const notifications = delivered ? [] : [{ id: 'fixture-notice', source: 'proactive_watch', type: 'proactive.calendar.starting_soon', spokenText: 'Planning starts at noon.', priority: 'time_sensitive' }];
      delivered = true;
      return route.fulfill({ headers, json: { ok: true, notifications } });
    }
    if (payload?.action === 'complete_notification') {
      expect(payload.args.notificationId).toBe('fixture-notice');
      completed.push(payload.args.status);
      return route.fulfill({ headers, json: { ok: true } });
    }
    return route.abort();
  });
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper.orbMode', '0');
    const state = { spoken: [] as string[], micRequests: 0, finish: () => {} };
    Object.assign(window, { alertFixture: state });
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => {
      state.micRequests++;
      throw new Error('The idle announcement requested a microphone');
    };
    Object.defineProperty(window, 'speechSynthesis', { value: {
      getVoices: () => [], cancel: () => {}, speaking: false,
      speak: (utterance: SpeechSynthesisUtterance) => {
        state.spoken.push(utterance.text);
        state.finish = () => utterance.onend?.call(utterance, new Event('end') as SpeechSynthesisEvent);
      },
    }});
  });
  await page.goto('/?ui=classic');
  await expect.poll(() => page.evaluate(() => (window as any).alertFixture.spoken)).toEqual(['Planning starts at noon.']);
  expect(completed).toEqual([]);
  await page.evaluate(() => (window as any).alertFixture.finish());
  await expect.poll(() => completed).toEqual(['announced']);
  expect(await page.evaluate(() => (window as any).alertFixture.micRequests)).toBe(0);
});
