import { expect, test, type Locator, type Page } from '@playwright/test';

// The transcript panel is opt-in. These tests cover: hidden by default, a clear
// toggle, docking on the left without overlapping the eye, the docked viewport,
// the bottom controls or the Activity card, resizing, keyboard order and focus,
// and reduced motion.

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop', width: 1280, height: 720 },
  { name: 'tablet landscape', width: 1024, height: 768 },
  { name: 'tablet portrait', width: 800, height: 1000 },
  { name: 'phone', width: 390, height: 844 },
];

// Orb mode must never throw while the panel opens, closes or the window resizes:
// an uncaught error is what used to bounce people out of it.
const pageErrors = new WeakMap<Page, Error[]>();

test.afterEach(async ({ page }) => {
  expect(pageErrors.get(page) || [], 'uncaught page errors').toEqual([]);
});

test.beforeEach(async ({ page, baseURL }) => {
  const errors: Error[] = [];
  pageErrors.set(page, errors);
  page.on('pageerror', error => errors.push(error));
  await page.route('**/*', route => {
    const request = route.request();
    return new URL(request.url()).origin === baseURL && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType())
      ? route.continue() : route.abort();
  });
  await page.route('http://127.0.0.1:8787/**', route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Fixture denies devices', 'NotAllowedError'); };
    }
    if (window.speechSynthesis) window.speechSynthesis.speak = () => {};
  });
});

type Box = { x: number; y: number; width: number; height: number };

// The eye is a circle of radius 0.42 x the stage's shorter side (see EYE_FRAME);
// 0.43 covers the outer ring with a little margin.
const eyeCircle = (stage: Box) => ({
  cx: stage.x + stage.width / 2,
  cy: stage.y + stage.height / 2,
  r: Math.min(stage.width, stage.height) * 0.43,
});

const circleOverlapsRect = (circle: { cx: number; cy: number; r: number }, rect: Box) => {
  const nearestX = Math.max(rect.x, Math.min(circle.cx, rect.x + rect.width));
  const nearestY = Math.max(rect.y, Math.min(circle.cy, rect.y + rect.height));
  return Math.hypot(circle.cx - nearestX, circle.cy - nearestY) < circle.r;
};

const box = async (locator: Locator): Promise<Box> => {
  const found = await locator.boundingBox();
  if (!found) throw new Error('Expected the element to be visible.');
  return found;
};

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// Without a graphics card (the hosted runner), Chromium holds the page still
// while each frame of the 3D eye is drawn: the page waits on the GPU process
// (GLES2::ReadPixels in a browser trace). The first frames are the slowest
// because the shaders are still being built. Measured here on one core: 0.5 s
// when idle, close to 5 s when the machine is busy. A page that is held cannot
// answer "is Orb mode on screen?", even though it already is, so this first
// look gets longer than the default 5 s.
const ORB_FIRST_FRAMES_TIMEOUT_MS = 20_000;

const openOrb = async (page: Page, size = SIZES[0]) => {
  await page.setViewportSize({ width: size.width, height: size.height });
  await page.goto('/?ui=classic&orb=1');
  await expect(page.getByRole('main', { name: 'Jasper voice-first orb mode' })).toBeVisible({ timeout: ORB_FIRST_FRAMES_TIMEOUT_MS });
};

// On the hosted Linux runner every step that waits on a frame (actionability
// checks, clicks, polling expects) took seconds, so a test with a reload and two
// clicks could spend its whole 30 s budget just waiting. The full-screen shader
// and bloom of the 3D eye is the likely cost (inferred, not measured). A test
// that is not about the eye's geometry uses the app's own simplified-visuals
// preference instead.
const useSimplifiedEye = (page: Page) => page.addInitScript(() => {
  localStorage.setItem('jasper.simplifiedOrb', '1');
});

// Whichever toggle is visible at this width.
const showToggle = (page: Page) => page.locator('#voice-captions-toggle:visible, #voice-captions-pill:visible').first();

// The panel slides in and the eye stage moves over to make room. The stage's
// move is a layout transition that only advances as the page renders frames,
// and the 3D eye keeps the page busy, so a slow runner can still be mid-move
// long after any fixed delay. Wait for the real animations to finish instead.
const settleOrbLayout = (page: Page) => page.evaluate(async () => {
  const targets = [
    document.querySelector('[data-testid="voice-eye-stage"]'),
    document.querySelector('[data-voice-captions-panel]'),
  ];
  // Let a pending style change (a resize, the toggle) create its transitions.
  await new Promise(resolve => requestAnimationFrame(resolve));
  for (;;) {
    const running = targets.flatMap(target => (target ? target.getAnimations() : []))
      .filter(animation => animation.pending || animation.playState === 'running');
    if (!running.length) return;
    await Promise.allSettled(running.map(animation => animation.finished));
  }
});

const openPanel = async (page: Page) => {
  await showToggle(page).click();
  await expect(page.getByTestId('voice-captions-panel')).toBeVisible();
  // Let the slide-in and the eye's move finish before measuring.
  await settleOrbLayout(page);
};

test.describe('Orb mode transcript panel', () => {
  test('is hidden by default and the toggle is clearly labelled', async ({ page }) => {
    await openOrb(page);
    await expect(page.getByTestId('voice-captions-panel')).toHaveCount(0);
    const toggle = page.getByRole('button', { name: 'Show live captions' });
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    // No empty box, no layout reserved: the eye fills the screen.
    const stage = await box(page.getByTestId('voice-eye-stage'));
    expect(stage.x).toBe(0);
    expect(stage.width).toBe(1440);
  });

  test('toggles on and off, remembers the choice, and returns focus', async ({ page }) => {
    await useSimplifiedEye(page);
    await openOrb(page);
    await page.getByRole('button', { name: 'Show live captions' }).click();
    const panel = page.getByRole('complementary', { name: 'Live transcript' });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('log', { name: 'Conversation transcript' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hide live captions' })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper.captionsEnabled'))).toBe('true');

    await page.reload();
    await expect(page.getByTestId('voice-captions-panel')).toBeVisible();

    await panel.getByRole('button', { name: 'Close transcript panel' }).click();
    await expect(page.getByTestId('voice-captions-panel')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Show live captions' })).toBeFocused();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('jasper.captionsEnabled'))).toBe('false');
  });

  for (const size of SIZES) {
    test(`docks left and never overlaps anything at ${size.name} (${size.width}x${size.height})`, async ({ page }) => {
      await openOrb(page, size);
      await openPanel(page);
      const panel = await box(page.getByTestId('voice-captions-panel'));
      const stage = await box(page.getByTestId('voice-eye-stage'));
      const mic = await box(page.getByRole('button', { name: 'Start Jasper voice' }));
      const controls = await box(page.getByRole('button', { name: 'Start Jasper voice' }).locator('xpath=..'));

      // Docked on the left edge (a top strip on phones) and fully on screen.
      expect(panel.x).toBeLessThan(24);
      expect(panel.x + panel.width).toBeLessThanOrEqual(size.width);
      expect(panel.y + panel.height).toBeLessThanOrEqual(size.height);

      // The eye's area, the mic and the whole bottom control stack sit clear of it.
      expect(overlaps(panel, stage), 'eye stage').toBe(false);
      expect(circleOverlapsRect(eyeCircle(stage), panel), 'eye').toBe(false);
      expect(overlaps(panel, mic), 'mic button').toBe(false);
      expect(overlaps(panel, controls), 'bottom controls').toBe(false);

      // Header buttons stay reachable on top.
      const header = page.getByRole('button', { name: 'Exit orb mode' }).first();
      expect(overlaps(panel, await box(header)), 'exit button').toBe(false);

      // The Activity card, when it is on screen, is on the opposite side and the
      // eye keeps to the space between the two.
      const activity = page.locator('aside.voice-panel');
      if (await activity.first().isVisible().catch(() => false)) {
        const card = await box(activity.first());
        expect(overlaps(panel, card), 'activity card vs transcript').toBe(false);
        if (size.width >= 768) expect(circleOverlapsRect(eyeCircle(stage), card), 'eye vs activity card').toBe(false);
      }
    });
  }

  test('stays clear of the docked viewport', async ({ page }) => {
    await openOrb(page, SIZES[0]);
    await openPanel(page);
    // A docked viewport only exists for camera inspection; assert the rule that
    // positions it instead of waiting on a real camera.
    const clearance = await page.evaluate(() => {
      const main = document.querySelector('main')!;
      const probe = document.createElement('section');
      probe.className = 'voice-visual absolute';
      probe.style.cssText = 'top:76px;bottom:128px;right:12px;';
      main.appendChild(probe);
      const left = probe.getBoundingClientRect().left;
      probe.remove();
      return { left, panelRight: document.querySelector('[data-voice-captions-panel]')!.getBoundingClientRect().right };
    });
    expect(clearance.left).toBeGreaterThan(clearance.panelRight);
  });

  test('keeps clear of the controls while the window is resized', async ({ page }) => {
    await openOrb(page, SIZES[0]);
    await openPanel(page);
    for (const size of [SIZES[2], SIZES[4], SIZES[1], SIZES[0]]) {
      await page.setViewportSize({ width: size.width, height: size.height });
      await settleOrbLayout(page);
      const panel = await box(page.getByTestId('voice-captions-panel'));
      const stage = await box(page.getByTestId('voice-eye-stage'));
      const controls = await box(page.getByRole('button', { name: 'Start Jasper voice' }).locator('xpath=..'));
      expect(overlaps(panel, stage), `eye area at ${size.width}`).toBe(false);
      expect(overlaps(panel, controls), `controls at ${size.width}`).toBe(false);
    }
  });

  test('has a sensible keyboard order and readable text', async ({ page }) => {
    await openOrb(page);
    await showToggle(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('voice-captions-panel')).toBeVisible();

    // Reading order: header controls, then the transcript, then the mic.
    const order = await page.evaluate(() => {
      const toggle = document.getElementById('voice-captions-toggle')!;
      const panel = document.querySelector('[data-voice-captions-panel]')!;
      const mic = document.querySelector('button[aria-label="Start Jasper voice"]')!;
      const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return { toggleBeforePanel: before(toggle, panel), panelBeforeMic: before(panel, mic) };
    });
    expect(order).toEqual({ toggleBeforePanel: true, panelBeforeMic: true });

    // The log is keyboard-scrollable and the focus ring is visible.
    const log = page.getByRole('log', { name: 'Conversation transcript' });
    await expect(log).toHaveAttribute('tabindex', '0');
    await expect(log).toHaveAttribute('aria-live', 'polite');

    // Body text meets the AA contrast ratio against the darkest possible backdrop.
    const colour = await page.evaluate(() => {
      const text = document.querySelector('[data-voice-captions-panel] [role="log"] p')!;
      // Blend any transparency over black, the worst-case backdrop.
      const parse = (value: string) => {
        const [r, g, b, a = 1] = (value.match(/[\d.]+/g) || []).map(Number);
        return [r * a, g * a, b * a];
      };
      const luminance = ([r, g, b]: number[]) => {
        const channel = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      };
      const fg = luminance(parse(getComputedStyle(text).color));
      return (fg + 0.05) / 0.05;
    });
    // WCAG AA for body text.
    expect(colour).toBeGreaterThanOrEqual(4.5);
  });

  test('does not animate for people who prefer reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openOrb(page);
    await showToggle(page).click();
    const durations = await page.evaluate(() => {
      const stage = getComputedStyle(document.querySelector('[data-testid="voice-eye-stage"]')!);
      const panel = getComputedStyle(document.querySelector('[data-voice-captions-panel]')!);
      return { stage: stage.transitionDuration, panelAnimation: panel.animationName };
    });
    expect(durations.stage).toBe('0s');
    expect(durations.panelAnimation).toBe('none');
  });
});

test.describe('Dashboard display transcripts', () => {
  const openDisplay = async (page: Page, size = SIZES[0]) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.goto('/?ui=classic');
    await page.getByRole('button', { name: 'Screen', exact: true }).first().click();
    await expect(page.getByTestId('display-viewport')).toBeVisible();
  };

  test('hides transcripts by default and shows them from a clear toggle', async ({ page }) => {
    await openDisplay(page);
    await expect(page.getByTestId('display-transcript-dock')).toHaveCount(0);
    const toggle = page.getByRole('button', { name: 'Show transcripts' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    // The viewport has the whole width until asked otherwise.
    const wide = await box(page.getByTestId('display-viewport'));

    await toggle.click();
    await expect(page.getByRole('region', { name: 'Transcripts' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hide transcripts' })).toHaveAttribute('aria-pressed', 'true');
    const narrow = await box(page.getByTestId('display-viewport'));
    expect(narrow.width).toBeLessThan(wide.width);

    await page.reload();
    await page.getByRole('button', { name: 'Screen', exact: true }).first().click();
    await expect(page.getByRole('region', { name: 'Transcripts' })).toBeVisible();
    await page.getByRole('button', { name: 'Hide transcripts' }).click();
    await expect(page.getByTestId('display-transcript-dock')).toHaveCount(0);
  });

  for (const size of [SIZES[0], SIZES[1], SIZES[2], SIZES[3]]) {
    test(`docks without overlapping the viewport at ${size.width}x${size.height}`, async ({ page }) => {
      await openDisplay(page, size);
      await page.getByRole('button', { name: 'Show transcripts' }).click();
      const dock = await box(page.getByTestId('display-transcript-dock'));
      const viewport = await box(page.getByTestId('display-viewport'));
      expect(overlaps(dock, viewport)).toBe(false);
      if (size.width >= 1280) {
        // Wide screens dock on the left of the viewport.
        expect(dock.x + dock.width).toBeLessThanOrEqual(viewport.x + 1);
      } else {
        // Narrow screens stack the dock below the viewport instead.
        expect(dock.y).toBeGreaterThanOrEqual(viewport.y + viewport.height - 1);
      }
      // Floating HUD cards (headlines etc.) stay off the viewport on wide screens.
      if (size.width >= 1280) {
        const hudBoxes = await page.locator('.jasper-floating-hud > *').evaluateAll(nodes => nodes
          .map(node => node.getBoundingClientRect())
          .filter(rect => rect.width > 8 && rect.height > 8)
          .map(rect => ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height })));
        for (const hud of hudBoxes) expect(overlaps(hud, viewport), 'floating HUD vs viewport').toBe(false);
      }
      // No sideways scrolling.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    });
  }
});
