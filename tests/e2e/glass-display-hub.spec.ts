import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({ page, baseURL }) => {
  const ownOrigin = new URL(baseURL!).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === ownOrigin ? route.continue() : route.abort());
  await page.addInitScript(() => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('No fixture media', 'NotAllowedError'); };
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('minimized stateful content stays mounted and preserves its state', async ({ page }) => {
  let loads = 0;
  await page.route('**/glass-state.html', route => { loads++; return route.fulfill({ contentType: 'text/html', body: '<label>Frame state <input value="initial"></label>' }); });
  await page.goto('/tests/e2e/fixtures/glass.html');
  await page.getByRole('button', { name: 'Show stateful frame' }).click();
  const frame = page.frameLocator('iframe[title="Stateful fixture"]');
  await frame.getByRole('textbox', { name: 'Frame state' }).fill('preserved');
  await page.getByRole('button', { name: 'Minimize display hub' }).click();
  await expect(page.locator('iframe[title="Stateful fixture"]')).toBeHidden();
  await expect(page.locator('iframe[title="Stateful fixture"]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Expand display hub' }).click();
  await expect(frame.getByRole('textbox', { name: 'Frame state' })).toHaveValue('preserved');
  expect(loads).toBe(1);
});

test('keyboard resizing works and descendant Escape does not minimize', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/tests/e2e/fixtures/glass.html');
  const initial = (await hub(page).boundingBox())!;
  const resize = page.getByRole('button', { name: 'Resize display hub', exact: true });
  await resize.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  const resized = (await hub(page).boundingBox())!;
  expect(resized.width).toBe(initial.width + 16);
  expect(resized.height).toBe(initial.height + 16);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Minimize display hub' })).toBeVisible();
  await hub(page).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Expand display hub' })).toBeVisible();
});

test('opening focuses and announces the hub, closing restores its opener', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/glass.html');
  await expect(hub(page)).toBeFocused();
  await expect(page.getByRole('status')).toContainText('Briefing display open: Sample briefing');
  await page.getByRole('button', { name: 'Close display', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start Jasper voice', exact: true })).toBeFocused();
  const opener = page.getByRole('button', { name: 'Show another briefing' });
  await opener.click();
  await expect(hub(page)).toBeFocused();
  await expect(page.getByRole('status')).toContainText('Updated briefing');
  await page.getByRole('button', { name: 'Close display', exact: true }).click();
  await expect(opener).toBeFocused();
});

test('header dragging focuses the hub and enables arrow nudging', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/glass.html');
  await page.getByRole('button', { name: 'Start Jasper voice' }).focus();
  const initial = (await hub(page).boundingBox())!;
  await page.mouse.click(initial.x + 50, initial.y + 25);
  await expect(hub(page)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  expect((await hub(page).boundingBox())!.x).toBe(initial.x + 16);
});

test('closing falls back to the voice anchor when the opener is hidden', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/glass.html');
  await page.getByRole('button', { name: 'Close display', exact: true }).click();
  const opener = page.getByRole('button', { name: 'Show another briefing' });
  await opener.click();
  await opener.evaluate(element => { element.style.display = 'none'; });
  await page.getByRole('button', { name: 'Close display', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start Jasper voice', exact: true })).toBeFocused();
});

test('viewport clamping and minimize do not overwrite requested saved geometry', async ({ page }) => {
  const saved = { x: 50, y: 100, width: 680, height: 540 };
  await page.addInitScript(value => localStorage.setItem('jasper-glass-display-hub-layout:v1', JSON.stringify(value)), saved);
  await page.setViewportSize({ width: 320, height: 600 });
  await page.goto('/tests/e2e/fixtures/glass.html');
  expect((await hub(page).boundingBox())!.width).toBe(296);
  await page.getByRole('button', { name: 'Minimize display hub' }).click();
  await page.getByRole('button', { name: 'Expand display hub' }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect.poll(async () => (await hub(page).boundingBox())!.width).toBe(680);
  await expect.poll(async () => (await hub(page).boundingBox())!.height).toBe(540);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('jasper-glass-display-hub-layout:v1')!))).toEqual(saved);
});

test('drag frames stay in memory and one completion write preserves saved dimensions', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('jasper-glass-display-hub-layout:v1', JSON.stringify({ x: 24, y: 88, width: 680, height: 540 }));
    (window as any).__layoutWrites = 0;
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) { if (key === 'jasper-glass-display-hub-layout:v1') (window as any).__layoutWrites++; return original.call(this, key, value); };
  });
  await page.setViewportSize({ width: 500, height: 600 });
  await page.goto('/tests/e2e/fixtures/glass.html');
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  const initial = (await hub(page).boundingBox())!;
  await page.mouse.move(initial.x + 50, initial.y + 20);
  await page.mouse.down();
  await page.mouse.move(initial.x + 80, initial.y + 50, { steps: 12 });
  expect(await page.evaluate(() => (window as any).__layoutWrites)).toBe(0);
  await page.mouse.up();
  expect(await page.evaluate(() => (window as any).__layoutWrites)).toBe(1);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('jasper-glass-display-hub-layout:v1')!).width)).toBe(680);
});

for (const end of ['up', 'lost', 'stop']) test(`gesture drag moves the actual hub and ${end} ends the interaction`, async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/glass.html');
  const initial = (await hub(page).boundingBox())!;
  await page.evaluate(({ x, y }) => {
    (window as any).__glassGesture({ type: 'down', x: x + 20, y: y + 20 });
    (window as any).__glassGesture({ type: 'move', x: x + 80, y: y + 50 });
  }, initial);
  await expect.poll(async () => (await hub(page).boundingBox())!.x).toBe(initial.x + 60);
  const moved = (await hub(page).boundingBox())!;
  await page.evaluate(({ end, x, y }) => {
    (window as any).__glassGesture({ type: end, x, y });
    (window as any).__glassGesture({ type: 'move', x: x + 100, y: y + 100 });
  }, { end, ...moved });
  expect((await hub(page).boundingBox())!.x).toBe(moved.x);
  await page.getByRole('button', { name: 'Close display', exact: true }).click();
  expect(await page.evaluate(() => (window as any).__glassGestureRegistered())).toBe(false);
});

test('out-of-hub gesture cannot start dragging and short-window controls clear the dock', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 400 });
  await page.goto('/tests/e2e/fixtures/glass.html');
  const initial = (await hub(page).boundingBox())!;
  await page.evaluate(() => {
    (window as any).__glassGesture({ type: 'down', x: 0, y: 0 });
    (window as any).__glassGesture({ type: 'move', x: 200, y: 200 });
  });
  expect((await hub(page).boundingBox())!.x).toBe(initial.x);
  await hub(page).focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowDown');
  const bounds = (await hub(page).boundingBox())!;
  const dock = (await page.getByTestId('fixture-dock').boundingBox())!;
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(dock.y);
  await page.getByTestId('fixture-dock').evaluate(element => { element.style.height = '200px'; });
  await expect.poll(async () => {
    const current = (await hub(page).boundingBox())!;
    return current.y + current.height;
  }).toBeLessThanOrEqual((await page.getByTestId('fixture-dock').boundingBox())!.y);
  await page.getByRole('button', { name: 'Close display', exact: true }).click();
  await expect(hub(page)).toHaveCount(0);
});

const hub = (page: import('@playwright/test').Page) => page.getByRole('region', { name: /^Floating display hub/ });

test('display and close button remain within a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 });
  await page.goto('/tests/e2e/fixtures/glass.html');
  const bounds = await hub(page).boundingBox();
  expect(bounds).not.toBeNull();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: 'Close display', exact: true }).click();
  await expect(hub(page)).toBeHidden();
});

test('minimize and expand preserve the expanded window size', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/glass.html');
  const initial = await hub(page).boundingBox();
  await page.getByRole('button', { name: 'Minimize display hub' }).click();
  await expect(hub(page)).toHaveCSS('height', '48px');
  await page.getByRole('button', { name: 'Expand display hub' }).click();
  await expect.poll(async () => (await hub(page).boundingBox())!.height).toBe(initial!.height);
});

test('new content of the same type reopens a minimized window', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/glass.html');
  await page.getByRole('button', { name: 'Minimize display hub' }).click();
  await page.getByRole('button', { name: 'Show another briefing' }).click();
  await expect(page.getByRole('heading', { name: 'Updated briefing', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Minimize display hub' })).toBeVisible();
});

test('invalid persisted geometry cannot hide or break a newly opened display', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('jasper-glass-display-hub-layout:v1', JSON.stringify({ x: 'bad', y: null, width: 'bad', height: {}, minimized: true })));
  await page.goto('/tests/e2e/fixtures/glass.html');
  // Scoped to the heading: the hub's sr-only live region also carries the
  // title ("Briefing display open: Sample briefing."), so a bare text
  // locator matches two elements and trips strict mode.
  await expect(page.getByRole('heading', { name: 'Sample briefing', exact: true })).toBeVisible();
  const bounds = await hub(page).boundingBox();
  expect(bounds!.width).toBeGreaterThan(0);
  expect(bounds!.height).toBeGreaterThan(48);
  await page.getByRole('button', { name: 'Close display', exact: true }).click();
  await expect(hub(page)).toBeHidden();
});

test('cancelled pointer dragging stops moving the display', async ({ page }) => {
  await page.goto('/tests/e2e/fixtures/glass.html');
  await expect(hub(page)).toBeVisible();
  const initial = await hub(page).boundingBox();
  await page.mouse.move(initial!.x + 50, initial!.y + 25);
  await page.mouse.down();
  await page.mouse.move(initial!.x + 100, initial!.y + 40);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 })));
  const cancelled = await hub(page).boundingBox();
  await page.mouse.move(initial!.x + 200, initial!.y + 100);
  await page.mouse.up();
  await expect.poll(async () => (await hub(page).boundingBox())!.x).toBe(cancelled!.x);
});


test('hub controls receive real clicks above the activity rail while captions stay visible', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto('/tests/e2e/fixtures/glass.html');
  await hub(page).focus();
  for (let index = 0; index < 40; index++) await page.keyboard.press('ArrowRight');
  const close = page.getByRole('button', { name: 'Close display', exact: true });
  const button = (await close.boundingBox())!;
  const rail = (await page.getByTestId('fixture-rail').boundingBox())!;
  expect(button.x).toBeGreaterThan(rail.x);
  expect(button.y).toBeGreaterThan(rail.y);
  expect(await close.evaluate(element => {
    const box = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await page.getByRole('button', { name: 'Minimize display hub' }).click();
  await page.getByRole('button', { name: 'Expand display hub' }).click();
  const bounds = (await hub(page).boundingBox())!;
  const captions = (await page.getByTestId('fixture-captions').boundingBox())!;
  const point = { x: Math.max(bounds.x, captions.x) + 20, y: Math.max(bounds.y, captions.y) + 10 };
  expect(point.x).toBeLessThan(bounds.x + bounds.width);
  expect(point.y).toBeLessThan(bounds.y + bounds.height);
  expect(await page.evaluate(({ x, y }) => document.elementsFromPoint(x, y).find(element => element.closest('.glass-hub-window')) !== undefined, point)).toBe(true);
  const stacking = await hub(page).evaluate(element => Number(getComputedStyle(element.parentElement!).zIndex));
  expect(stacking).toBeGreaterThan(45);
  expect(stacking).toBeLessThan(48);
  expect(await page.getByTestId('fixture-captions').evaluate(element => getComputedStyle(element).pointerEvents)).toBe('none');
  // Pointer-transparent captions do not participate in elementFromPoint. Enable
  // hit-testing for this synchronous paint-order probe, then restore transparency.
  expect(await page.getByTestId('fixture-captions').evaluate((element, point) => {
    const captions = element as HTMLElement;
    const previous = captions.style.pointerEvents;
    try {
      captions.style.pointerEvents = 'auto';
      return captions.contains(document.elementFromPoint(point.x, point.y));
    } finally { captions.style.pointerEvents = previous; }
  }, point)).toBe(true);
  await page.getByTestId('fixture-exit').click();
  await close.click();
  await expect(hub(page)).toHaveCount(0);
});

for (const request of ['new video', 'play existing'] as const) test(`a ${request} request while minimized opens and plays once`, async ({ page }) => {
  await page.addInitScript(() => {
    const state = { play: 0, pause: 0, created: 0 };
    (window as any).__media = state;
    (window as any).YT = { Player: class {
      constructor(host: HTMLElement, options: any) {
        state.created++;
        const frame = document.createElement('iframe'); frame.title = 'Synthetic requested player'; frame.srcdoc = '<p>Offline requested media</p>';
        host.replaceWith(frame);
        const player = { playVideo: () => { state.play++; }, pauseVideo: () => { state.pause++; }, destroy: () => frame.remove() };
        queueMicrotask(() => options.events.onReady({ target: player }));
        return player;
      }
    } };
  });
  await page.goto('/tests/e2e/fixtures/glass.html');
  if (request === 'play existing') {
    await page.getByRole('button', { name: 'Show synthetic video' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__media.play)).toBe(1);
  }
  await page.getByRole('button', { name: 'Minimize display hub' }).click();
  const before = await page.evaluate(() => ({ ...(window as any).__media }));
  if (request === 'new video') await page.getByRole('button', { name: 'Show synthetic video' }).click();
  else await page.evaluate(() => (window as any).__glassPlay());
  await expect(page.getByRole('button', { name: 'Minimize display hub' })).toBeVisible();
  await expect(page.locator('iframe[title="Synthetic requested player"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__media.play)).toBe(before.play + 1);
  expect(await page.evaluate(() => (window as any).__media.pause)).toBe(before.pause);
  expect(await page.evaluate(() => (window as any).__media.created)).toBe(1);
});

for (const delayedReady of [false, true]) test(`minimize pauses the same synthetic YouTube player (delayed ready=${delayedReady})`, async ({ page }) => {
  await page.addInitScript(delay => {
    const state = { play: 0, pause: 0, created: 0, destroyed: 0, ready: () => {}, latePlay: () => {} };
    (window as any).__media = state;
    (window as any).YT = { Player: class {
      constructor(host: HTMLElement, options: any) {
        state.created++;
        const frame = document.createElement('iframe'); frame.title = 'Synthetic API player'; frame.srcdoc = '<p>Offline media frame</p>';
        host.replaceWith(frame);
        const player = { playVideo: () => { state.play++; }, pauseVideo: () => { state.pause++; }, destroy: () => { state.destroyed++; frame.remove(); } };
        state.ready = () => options.events.onReady({ target: player });
        state.latePlay = () => options.events.onStateChange({ data: 1, target: player });
        if (!delay) queueMicrotask(state.ready);
        return player;
      }
    } };
  }, delayedReady);
  await page.goto('/tests/e2e/fixtures/glass.html');
  await page.getByRole('button', { name: 'Show synthetic video' }).click();
  const frame = page.locator('iframe[title="Synthetic API player"]');
  await expect(frame).toHaveCount(1);
  await frame.evaluate(element => { (element as any).__preserved = true; });
  await page.getByRole('button', { name: 'Minimize display hub' }).click();
  if (delayedReady) await page.evaluate(() => (window as any).__media.ready());
  await expect.poll(() => page.evaluate(() => (window as any).__media.pause)).toBeGreaterThan(0);
  const before = await page.evaluate(() => ({ play: (window as any).__media.play, pause: (window as any).__media.pause }));
  await page.evaluate(() => (window as any).__media.latePlay());
  expect(await page.evaluate(() => (window as any).__media.pause)).toBeGreaterThan(before.pause);
  await expect(frame).toBeHidden();
  await page.getByRole('button', { name: 'Expand display hub' }).click();
  await expect(frame).toBeVisible();
  expect(await frame.evaluate(element => (element as any).__preserved)).toBe(true);
  const after = await page.evaluate(() => (window as any).__media);
  expect(after.play).toBe(before.play); expect(after.created).toBe(1); expect(after.destroyed).toBe(0);
});

test('minimize pauses a retained channel iframe through its existing command channel', async ({ page }) => {
  let loads = 0;
  await page.route('https://www.youtube.com/embed/live_stream?**', route => {
    loads++;
    return route.fulfill({ contentType: 'text/html', body: `<script>window.commands=[];addEventListener('message',e=>{try{const c=JSON.parse(e.data);if(c.event==='command')commands.push(c.func)}catch{}})</script><p>Offline channel player</p>` });
  });
  await page.goto('/tests/e2e/fixtures/glass.html');
  await page.getByRole('button', { name: 'Show synthetic channel' }).click();
  const iframe = page.locator('iframe[title="Synthetic channel"]');
  await expect(iframe).toBeVisible();
  const frame = page.frames().find(value => value.url().includes('/embed/live_stream'))!;
  await page.getByRole('button', { name: 'Minimize display hub' }).click();
  await expect.poll(() => frame.evaluate(() => (window as any).commands.includes('pauseVideo'))).toBe(true);
  await page.getByRole('button', { name: 'Expand display hub' }).click();
  await expect(iframe).toBeVisible();
  expect(await frame.evaluate(() => (window as any).commands.includes('playVideo'))).toBe(false);
  expect(loads).toBe(1);
});
