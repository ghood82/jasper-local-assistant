import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/networkGuard';

// Devices are stubbed: enumerateDevices lists them, setSinkId records which
// output an element plays to, and the "virtual" input hands back exactly what
// was played to its paired output. Every other input is Chromium's fake
// microphone. This proves the route-check logic and fail-closed states, not a
// real mixer, StreamYard or TikTok.
test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] },
});

const VIRTUAL = [
  { kind: 'audiooutput', deviceId: 'default', groupId: 'g-speakers', label: 'Default - Speakers' },
  { kind: 'audiooutput', deviceId: 'speakers', groupId: 'g-speakers', label: 'Speakers' },
  { kind: 'audioinput', deviceId: 'mic', groupId: 'g-mic', label: 'Built-in Microphone' },
  { kind: 'audiooutput', deviceId: 'virtual-out', groupId: 'g-virtual', label: 'Virtual Cable' },
  { kind: 'audioinput', deviceId: 'virtual-in', groupId: 'g-virtual', label: 'Virtual Cable', loopbackOf: 'virtual-out' },
];
const HEADSET = [
  { kind: 'audiooutput', deviceId: 'headset-out', groupId: 'g-headset', label: 'Headset' },
  { kind: 'audioinput', deviceId: 'headset-in', groupId: 'g-headset', label: 'Headset' },
];
const SPEAKERS_ONLY = VIRTUAL.slice(0, 3);

const HARNESS = `<!doctype html><html lang="en"><body>
<p aria-label="Route label" id="label"></p><p aria-label="Route notice" id="notice"></p><ol aria-label="Setup steps" id="steps"></ol>
<button id="broadcast">Broadcast</button><button id="check">Check route</button><button id="private">Private</button>
<script type="module">
import { createAudioRouter } from '/utils/audioRouting.ts';
import { createStreamAnswerSpeaker } from '/services/streamAnswerSpeaker.ts';
const router = createAudioRouter();
const plays = [];
const adapter = {
  canTargetSink: true,
  play(text, { signal, sinkId }) {
    const play = { text, sinkId, aborted: false };
    plays.push(play);
    return new Promise(resolve => {
      play.finish = resolve;
      signal.addEventListener('abort', () => { play.aborted = true; resolve(); });
    });
  },
  async close() {},
};
const idle = () => false;
const speaker = createStreamAnswerSpeaker({
  adapter, pollMs: 50, isKillSwitchActive: idle, output: () => router.speechOutput(),
  isBusy: { hostSpeaking: idle, jasperSpeaking: idle, callAssistActive: idle, meetingRecording: idle },
});
const render = status => {
  document.getElementById('label').textContent = status.label;
  document.getElementById('notice').textContent = status.notice || '';
  document.getElementById('steps').replaceChildren(...status.steps.map(step => Object.assign(document.createElement('li'), { textContent: step })));
};
router.subscribe(render);
render(router.status());
document.getElementById('broadcast').onclick = () => router.chooseBroadcast();
document.getElementById('check').onclick = () => router.checkRoute();
document.getElementById('private').onclick = () => router.choosePrivate();
Object.assign(window, { router, speaker, plays, harnessReady: true });
</script></body></html>`;

async function openHarness(page: Page, devices: object[], { sinkSupported = true, initiallySuspended = false } = {}) {
  await page.addInitScript(({ devices, sinkSupported, initiallySuspended }) => {
    const fixture = {
      devices,
      sinkCalls: [] as string[],
      measurements: [] as object[],
      contexts: [] as AudioContext[],
      elements: new Map<string, HTMLMediaElement>(),
      micPermission: Object.assign(new EventTarget(), { state: 'granted' }),
    };
    (window as any).audioFixture = fixture;
    const NativeContext = window.AudioContext;
    window.AudioContext = class extends NativeContext {
      constructor(options?: AudioContextOptions) { super(options); fixture.contexts.push(this); if (initiallySuspended) void this.suspend(); }
      createAnalyser() {
        const analyser = super.createAnalyser();
        const read = analyser.getFloatFrequencyData.bind(analyser);
        analyser.getFloatFrequencyData = bins => {
          read(bins);
          const levels = Array.from(bins, value => Number.isFinite(value) ? value : -200);
          const bin = Math.round(1000 / (this.sampleRate / analyser.fftSize));
          fixture.measurements.push({ state: this.state, time: this.currentTime, sampleRate: this.sampleRate,
            tone: Math.max(...levels.slice(bin - 2, bin + 3)), median: levels.sort((a, b) => a - b)[levels.length >> 1] });
        };
        return analyser;
      }
    };
    navigator.mediaDevices.enumerateDevices = async () => fixture.devices.map(device => ({ ...device, toJSON: () => device })) as any;
    const proto = HTMLMediaElement.prototype as any;
    if (!sinkSupported) delete proto.setSinkId;
    else proto.setSinkId = async function setSinkId(this: HTMLMediaElement, id: string) {
      if (!fixture.devices.some((device: any) => device.kind === 'audiooutput' && device.deviceId === id)) throw new DOMException('No such output', 'NotFoundError');
      fixture.sinkCalls.push(id);
      fixture.elements.set(id, this);
    };
    const fakeMicrophone = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints: any) => {
      const wanted = constraints?.audio?.deviceId?.exact;
      const input: any = fixture.devices.find((device: any) => device.kind === 'audioinput' && device.deviceId === wanted);
      if (!input) throw new DOMException('No such input', 'NotFoundError');
      const element = input.loopbackOf ? fixture.elements.get(input.loopbackOf) : undefined;
      if (!input.loopbackOf) return fakeMicrophone({ audio: true });
      const played = element && !element.paused ? (element.srcObject as MediaStream | null) : null;
      if (played) return new MediaStream(played.getAudioTracks().map(track => track.clone()));
      const context = new AudioContext();
      return context.createMediaStreamDestination().stream;
    };
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = async (descriptor: PermissionDescriptor) => (
      descriptor.name === ('microphone' as PermissionName) ? fixture.micPermission as unknown as PermissionStatus : query(descriptor)
    );
  }, { devices, sinkSupported, initiallySuspended });
  await page.route('**/__stream-audio-routing', route => route.fulfill({ contentType: 'text/html', body: HARNESS }));
  await page.goto('/__stream-audio-routing');
  await page.waitForFunction(() => (window as any).harnessReady === true);
}

test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  const diagnostics = await page.evaluate(() => {
    const fixture = (window as any).audioFixture;
    return fixture ? { route: (window as any).router.status(), measurements: fixture.measurements.slice(-5),
      contexts: fixture.contexts.map((context: AudioContext) => ({ state: context.state, time: context.currentTime })),
      elements: [...fixture.elements.values()].map((element: HTMLMediaElement) => ({ paused: element.paused, ready: element.readyState,
        tracks: (element.srcObject as MediaStream | null)?.getTracks().map(track => ({ enabled: track.enabled, ready: track.readyState })) })) } : null;
  }).catch(() => null);
  console.log('Synthetic routing diagnostics:', JSON.stringify(diagnostics));
});

const label = (page: Page) => page.getByLabel('Route label');
const notice = (page: Page) => page.getByLabel('Route notice');
const state = (page: Page) => page.evaluate(() => (window as any).router.status().state);
const plays = (page: Page) => page.evaluate(() => (window as any).plays.map(({ text, sinkId, aborted }: any) => ({ text, sinkId, aborted })));
const speak = (page: Page, id: string) => page.evaluate(id => {
  void (window as any).speaker.speak({ id, text: `answer ${id}`, priority: 'normal', expiresAt: Date.now() + 30_000 });
}, id);
const neverBroadcastActive = async (page: Page) => expect(await page.locator('body').innerText()).not.toMatch(/broadcast active/i);

test('a cold suspended audio context is resumed before the route tone waits for playback', async ({ page }) => {
  await openHarness(page, VIRTUAL, { initiallySuspended: true });
  await page.getByRole('button', { name: 'Broadcast' }).click();
  await page.getByRole('button', { name: 'Check route' }).click();
  await expect.poll(() => state(page), { timeout: 5_000 }).toBe('broadcast-route-ready');
  const measurements = await page.evaluate(() => (window as any).audioFixture.measurements);
  expect(measurements.at(-1)).toMatchObject({ state: 'running' });
  expect(measurements.at(-1).tone).toBeGreaterThan(-70);
});

test('a route audio context that never resumes fails closed and releases audio within the readiness bound', async ({ page }) => {
  await openHarness(page, VIRTUAL, { initiallySuspended: true });
  await page.evaluate(() => { AudioContext.prototype.resume = () => new Promise<void>(() => {}); });
  await page.getByRole('button', { name: 'Broadcast' }).click();
  await page.getByRole('button', { name: 'Check route' }).click();
  await expect(notice(page)).toContainText('could not start', { timeout: 4_000 });
  expect(await state(page)).toBe('broadcast-unverified');
  expect(await page.evaluate(() => (window as any).audioFixture.sinkCalls)).toEqual([]);
  expect(await page.evaluate(() => (window as any).audioFixture.contexts.map((context: AudioContext) => context.state))).toEqual(['closed']);
});

test('Broadcast starts Private, needs a host click and a passing tone check, and is never restored on reload', async ({ page }) => {
  await openHarness(page, VIRTUAL);
  expect(await state(page)).toBe('private');
  await expect(label(page)).toContainText('Private (active)');
  expect(await page.evaluate(() => (window as any).router.speechOutput())).toEqual({ sinkId: null });

  await page.getByRole('button', { name: 'Broadcast' }).click();
  await expect.poll(() => state(page)).toBe('broadcast-unverified');
  await expect(notice(page)).toContainText('Virtual Cable');
  await speak(page, 'held');
  await page.waitForTimeout(300);
  expect(await plays(page), 'nothing plays before the route is verified').toEqual([]);

  await page.getByRole('button', { name: 'Check route' }).click();
  await expect.poll(() => state(page), { timeout: 10_000 }).toBe('broadcast-route-ready');
  await expect(notice(page)).toContainText("Set StreamYard's or TikTok's microphone to it yourself");
  expect(await page.evaluate(() => (window as any).audioFixture.sinkCalls)).toContain('virtual-out');
  await expect.poll(() => plays(page)).toEqual([{ text: 'answer held', sinkId: 'virtual-out', aborted: false }]);
  await neverBroadcastActive(page);

  await page.reload();
  await page.waitForFunction(() => (window as any).harnessReady === true);
  expect(await state(page), 'Broadcast is never restored automatically').toBe('private');
  expect(await page.evaluate(() => Object.keys(localStorage).length + Object.keys(sessionStorage).length)).toBe(0);
});

test('a capture side that does not carry the tone leaves Broadcast unverified and silent', async ({ page }) => {
  await openHarness(page, [...SPEAKERS_ONLY, ...HEADSET]);
  await page.getByRole('button', { name: 'Broadcast' }).click();
  await expect.poll(() => state(page)).toBe('broadcast-unverified');
  await page.getByRole('button', { name: 'Check route' }).click();
  await expect(notice(page)).toContainText('did not reach', { timeout: 10_000 });
  expect(await state(page)).toBe('broadcast-unverified');
  await speak(page, 'blocked');
  await page.waitForTimeout(300);
  expect(await plays(page)).toEqual([]);
  await neverBroadcastActive(page);
});

test('without output selection or a virtual device Broadcast is unavailable and shows the setup steps', async ({ page }) => {
  await openHarness(page, VIRTUAL, { sinkSupported: false });
  await page.getByRole('button', { name: 'Broadcast' }).click();
  await expect.poll(() => state(page)).toBe('broadcast-unavailable');
  await expect(notice(page)).toContainText('cannot send audio to a chosen output');
  await expect(page.getByLabel('Setup steps')).toContainText('set the microphone to the same virtual device yourself');
  expect(await page.evaluate(() => (window as any).router.speechOutput())).toHaveProperty('blocked');

  await page.evaluate(devices => { (window as any).audioFixture.devices = devices; }, SPEAKERS_ONLY);
  await page.evaluate(() => (window as any).router.choosePrivate());
  await page.evaluate(() => { HTMLMediaElement.prototype.setSinkId = async () => undefined; });
  await page.getByRole('button', { name: 'Broadcast' }).click();
  await expect(notice(page)).toContainText('No output device with a matching input');
  expect(await state(page)).toBe('broadcast-unavailable');
  await neverBroadcastActive(page);
});

test('losing the device or microphone permission pauses answers and never falls back to the speakers', async ({ page }) => {
  await openHarness(page, VIRTUAL);
  const readyBroadcast = async () => {
    await page.getByRole('button', { name: 'Broadcast' }).click();
    await page.getByRole('button', { name: 'Check route' }).click();
    await expect.poll(() => state(page), { timeout: 10_000 }).toBe('broadcast-route-ready');
  };
  await readyBroadcast();
  await speak(page, 'one');
  await expect.poll(() => plays(page)).toEqual([{ text: 'answer one', sinkId: 'virtual-out', aborted: false }]);

  await page.evaluate(devices => {
    (window as any).audioFixture.devices = devices;
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
  }, SPEAKERS_ONLY);
  await expect.poll(() => state(page)).toBe('broadcast-unavailable');
  await expect(notice(page)).toContainText('Answers are paused');
  await expect.poll(() => plays(page)).toEqual([{ text: 'answer one', sinkId: 'virtual-out', aborted: true }]);
  await speak(page, 'two');
  await page.waitForTimeout(400);
  expect((await plays(page)).filter((play: { sinkId: string | null }) => play.sinkId === null), 'no silent fallback to the speakers').toEqual([]);

  await page.getByRole('button', { name: 'Private' }).click();
  await expect.poll(async () => (await plays(page)).filter((play: { sinkId: string | null }) => play.sinkId === null).length).toBeGreaterThan(0);

  await page.evaluate(() => (window as any).speaker.cancel());
  await page.evaluate(devices => { (window as any).audioFixture.devices = devices; }, VIRTUAL);
  await readyBroadcast();
  await page.evaluate(() => {
    const permission = (window as any).audioFixture.micPermission;
    permission.state = 'denied';
    permission.dispatchEvent(new Event('change'));
  });
  await expect.poll(() => state(page)).toBe('broadcast-unavailable');
  await expect(notice(page)).toContainText('permission');
  expect(await page.evaluate(() => (window as any).router.speechOutput())).toHaveProperty('blocked');
  await neverBroadcastActive(page);
});

test('choosing Private while Broadcast is still listing devices wins, and a pass is worded as a route check, not a verified virtual device', async ({ page }) => {
  await openHarness(page, VIRTUAL);
  await page.evaluate(() => {
    const list = navigator.mediaDevices.enumerateDevices;
    (window as any).listDevicesNow = list;
    navigator.mediaDevices.enumerateDevices = () => new Promise(resolve => {
      (window as any).releaseDeviceList = () => resolve(list.call(navigator.mediaDevices));
    });
  });
  await page.getByRole('button', { name: 'Broadcast' }).click();
  await page.getByRole('button', { name: 'Private' }).click();
  await page.evaluate(() => (window as any).releaseDeviceList());
  await page.waitForTimeout(200);
  expect(await state(page), 'the later Private click is not overwritten by the slower Broadcast lookup').toBe('private');
  expect(await page.evaluate(() => (window as any).router.speechOutput())).toEqual({ sinkId: null });

  await page.evaluate(() => { navigator.mediaDevices.enumerateDevices = (window as any).listDevicesNow; });
  await page.getByRole('button', { name: 'Broadcast' }).click();
  await page.getByRole('button', { name: 'Check route' }).click();
  await expect.poll(() => state(page), { timeout: 10_000 }).toBe('broadcast-route-ready');
  await expect(notice(page)).toContainText('Route check passed on Virtual Cable');
  expect(await page.locator('body').innerText()).not.toMatch(/virtual device (is )?verified|verified virtual/i);
});

test('changing the chosen output holds a playing answer before a delayed device listing resolves', async ({ page }) => {
  await openHarness(page, [...VIRTUAL, ...HEADSET]);
  await page.getByRole('button', { name: 'Broadcast' }).click();
  await page.getByRole('button', { name: 'Check route' }).click();
  await expect.poll(() => state(page), { timeout: 5_000 }).toBe('broadcast-route-ready');
  await speak(page, 'switching');
  await expect.poll(() => plays(page)).toEqual([{ text: 'answer switching', sinkId: 'virtual-out', aborted: false }]);
  await page.evaluate(() => {
    const list = navigator.mediaDevices.enumerateDevices;
    navigator.mediaDevices.enumerateDevices = () => new Promise(resolve => { (window as any).finishList = () => resolve(list.call(navigator.mediaDevices)); });
    void (window as any).router.chooseBroadcast('headset-out');
  });
  await expect.poll(() => plays(page)).toEqual([{ text: 'answer switching', sinkId: 'virtual-out', aborted: true }]);
  expect(await page.evaluate(() => (window as any).router.speechOutput())).toHaveProperty('blocked');
  await page.evaluate(() => (window as any).finishList());
  await expect(notice(page)).toContainText('Headset');
  expect(await state(page)).toBe('broadcast-unverified');
});
