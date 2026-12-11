import type { Page, Route } from '@playwright/test';
import { expect, test } from './fixtures/networkGuard';

// Vision now lives under the one Settings home: Settings > Vision.
async function openSettingsSection(page: Page, section: string) {
  await page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: section, exact: true }).click();
}

// Search and camera questions go through the real app: typed into Ask Jasper,
// answered by the Gemini 3.5 brain (simulated here), which calls the search or
// camera tool. Gemini and the local agent are answered by these routes; nothing
// reaches a provider. Chromium's fake camera stands in for a real one.

test.use({
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  permissions: ['camera', 'microphone'],
});

const GEMINI_HOST = 'generativelanguage.googleapis.com';
// The app's index page loads web fonts and the Google sign-in script; the guard keeps them aborted.
const PAGE_ASSET_HOSTS = ['fonts.googleapis.com', 'accounts.google.com'];

const unexpectedGeminiRequests = new WeakMap<Page, string[]>();
type BrainCall = { name: string; args: Record<string, unknown> };
type GeminiReply = { status?: number; json: unknown };
type Harness = {
  brainRequests: any[];
  searchRequests: any[];
  visionRequests: any[];
  agentActions: { action: string; args: any }[];
  brain: (request: any, round: number) => BrainCall | string;
  search: (request: any) => GeminiReply;
  vision: (request: any) => GeminiReply;
  agent: (action: string, args: any) => unknown;
  agentFailure?: 'offline' | 'http-error';
};

const geminiText = (text: string, extra: Record<string, unknown> = {}) => ({
  json: { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP', ...extra }] },
});
const geminiError = (status: number, statusText: string, message: string) => ({
  status,
  json: { error: { code: status, message, status: statusText } },
});
const grounded = (...pages: [string, string][]) => ({
  groundingMetadata: { groundingChunks: pages.map(([uri, title]) => ({ web: { uri, title } })) },
});

const parts = (request: any) => (request?.contents || []).flatMap((content: any) => content?.parts || []);
const toolResults = (request: any) => parts(request).filter((part: any) => part.functionResponse).map((part: any) => part.functionResponse);

async function openJasper(page: Page, overrides: Partial<Harness> = {}, { camera = 'fake', runtime = 'google', appLifecycle = false, voiceProvider = 'gemini-live-35-elevenlabs' }: { camera?: 'fake' | 'deferred' | 'NotAllowedError' | 'NotFoundError'; runtime?: 'google' | 'openai'; appLifecycle?: boolean; voiceProvider?: 'gemini-live-35-elevenlabs' | 'openai-realtime' } = {}) {
  const harness: Harness = {
    brainRequests: [],
    searchRequests: [],
    visionRequests: [],
    agentActions: [],
    brain: () => 'Done.',
    search: () => geminiError(500, 'INTERNAL', 'No search fixture for this test.'),
    vision: () => geminiError(500, 'INTERNAL', 'No vision fixture for this test.'),
    agent: () => ({ ok: true }),
    ...overrides,
  };

  await page.addInitScript(({ cameraMode, runtime, voiceProvider }) => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper-voice-provider-mode', voiceProvider);
    localStorage.setItem('jasper-ai-runtime-mode', runtime);
    if (window.speechSynthesis) window.speechSynthesis.speak = () => {};
    const media = { calls: 0, encodings: 0, attachments: 0, streams: [] as MediaStream[], errors: [] as string[], cameraMode, releases: [] as (() => void)[] };
    (window as any).__media = media;
    const srcObject = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject')!;
    Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
      ...srcObject,
      set(value) {
        if (value instanceof MediaStream && value.getVideoTracks().some(track => track.readyState === 'live')) media.attachments += 1;
        srcObject.set!.call(this, value);
      },
    });
    const encode = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (...args) {
      if (args[0] === 'image/jpeg') media.encodings += 1;
      return encode.apply(this, args);
    };
    const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      if (voiceProvider === 'openai-realtime' && !constraints?.video) {
        (window as any).__voiceMicPending = true;
        await new Promise(() => {});
      }
      media.calls += 1;
      if (media.cameraMode === 'deferred') await new Promise<void>(resolve => media.releases.push(resolve));
      if (media.cameraMode !== 'fake' && media.cameraMode !== 'deferred' && constraints?.video) {
        media.errors.push(media.cameraMode);
        throw new DOMException('Fixture camera failure', media.cameraMode);
      }
      const stream = await original(constraints);
      media.streams.push(stream);
      return stream;
    };
  }, { cameraMode: camera, runtime, voiceProvider });

  await page.route(`https://${GEMINI_HOST}/**`, async (route: Route) => {
    const request = route.request().postDataJSON() || {};
    const tools = JSON.stringify(request.tools || []);
    let reply: GeminiReply;
    if (tools.includes('functionDeclarations')) {
      harness.brainRequests.push(request);
      const next = harness.brain(request, harness.brainRequests.length);
      reply = typeof next === 'string'
        ? geminiText(next)
        : { json: { candidates: [{ content: { role: 'model', parts: [{ functionCall: next }] }, finishReason: 'STOP' }] } };
    } else if (tools.includes('googleSearch')) {
      harness.searchRequests.push(request);
      reply = harness.search(request);
    } else if (parts(request).some((part: any) => part.inlineData)) {
      harness.visionRequests.push(request);
      reply = harness.vision(request);
    } else {
      unexpectedGeminiRequests.get(page)!.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      reply = geminiError(400, 'INVALID_ARGUMENT', 'Unexpected Gemini request in this fixture.');
    }
    await route.fulfill({ status: reply.status || 200, contentType: 'application/json', body: JSON.stringify(reply.json) });
  });

  await page.route('http://127.0.0.1:8787/**', async (route: Route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/health') return harness.agentFailure === 'offline' ? route.abort('connectionrefused') : route.fulfill({ json: { ok: true } });
    if (url.pathname !== '/action') return route.fulfill({ status: 404, json: { ok: false } });
    const { action, args } = route.request().postDataJSON() || {};
    harness.agentActions.push({ action, args });
    if (action === 'get_provider_client_config' && args?.provider === 'gemini') {
      return route.fulfill({ json: { ok: true, apiKey: 'fixture-gemini-key' } });
    }
    if (action === 'openai_web_search' || action === 'openai_vision') {
      if (harness.agentFailure === 'offline') return route.abort('connectionrefused');
      if (harness.agentFailure === 'http-error') return route.fulfill({ status: 503, json: { ok: false, message: 'Fixture agent HTTP 503.' } });
    }
    return route.fulfill({ json: await harness.agent(action, args) });
  });

  await page.goto(appLifecycle ? '/tests/e2e/fixtures/app-camera-lifecycle.html?ui=classic' : '/?ui=classic');
  return harness;
}

async function askJasper(page: Page, question: string) {
  await page.keyboard.press('ControlOrMeta+j');
  const input = page.getByRole('textbox', { name: 'Ask Jasper, or tell your Mac what to do' });
  await input.fill(question);
  await page.getByRole('option', { name: new RegExp(`^Ask Jasper “`) }).click();
  await expect(input).toBeHidden();
}

const toolThenAnswer = (call: BrainCall, answer = 'Here you go.') => (_request: any, round: number) => (round === 1 ? call : answer);
const lastToolResult = (harness: Harness) => String(toolResults(harness.brainRequests.at(-1))[0]?.response?.result ?? '');

const jpegInfo = (base64: string) => {
  const bytes = Buffer.from(base64, 'base64');
  let width = 0;
  let height = 0;
  for (let offset = 2; offset + 9 < bytes.length;) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker >= 0xc0 && marker <= 0xc2) {
      height = bytes.readUInt16BE(offset + 5);
      width = bytes.readUInt16BE(offset + 7);
      break;
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  return { isJpeg: bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff, bytes: bytes.length, width, height };
};

const videoTrackStates = (page: Page) => page.evaluate(() => ((window as any).__media.streams as MediaStream[])
  .flatMap(stream => stream.getVideoTracks().map(track => track.readyState)));
const mediaCalls = (page: Page) => page.evaluate(() => (window as any).__media.calls as number);
const actionsNamed = (harness: Harness, name: string) => harness.agentActions.filter(entry => entry.action === name);

test.beforeEach(async ({ page, context, networkGuard }) => {
  networkGuard.intercept(GEMINI_HOST, ...PAGE_ASSET_HOSTS);
  unexpectedGeminiRequests.set(page, []);
  await context.routeWebSocket(url => url.hostname === GEMINI_HOST, socket => {
    unexpectedGeminiRequests.get(page)!.push(`WS ${new URL(socket.url()).pathname}`);
    socket.close({ code: 1008, reason: 'No Gemini socket is expected in text/image fixtures.' });
  });
});

test.afterEach(({ page }) => {
  expect(unexpectedGeminiRequests.get(page), 'unexpected requests to the simulated Gemini endpoint').toEqual([]);
});

test.describe('web search', () => {
  for (const { destination, label, approved } of [
    { destination: 'openai', label: 'OpenAI', approved: true },
    { destination: 'gemini-subscription', label: 'English Wikipedia and Gemini', approved: true },
    { destination: 'openai', label: 'OpenAI', approved: false },
  ]) {
    test(`a gated web search with ${label} ${approved ? 'runs once after approval' : 'stops on cancel'}`, async ({ page }) => {
      const query = 'history of the public library';
      const harness = await openJasper(page, {
        brain: toolThenAnswer({ name: 'performGoogleSearch', args: { query, confirmed: true } }),
        search: () => geminiError(503, 'UNAVAILABLE', 'Model is overloaded'),
        agent: (action, args) => action !== 'openai_web_search' ? { ok: true }
          : args.confirmed ? { ok: true, provider: destination, text: 'The library opened in 1890.', sources: [{ url: 'https://library.example/history', title: 'Library history' }] }
          : { ok: false, status: 'confirmation_required', searchDestination: destination, message: 'Web search needs your permission.' },
      });
      await askJasper(page, 'Tell me the history of the public library');
      const dialog = page.getByRole('alertdialog', { name: `Search the web with ${label}?` });
      await expect(dialog.getByRole('region')).toHaveText(query);
      const attempts = () => actionsNamed(harness, 'openai_web_search').map(entry => entry.args);
      expect(attempts()).toEqual([{ query }]);
      await dialog.getByRole('button', { name: approved ? 'Search once' : 'Cancel' }).click();
      await expect.poll(() => harness.brainRequests.length).toBe(2);
      expect(attempts()).toEqual(approved ? [{ query }, { query, confirmed: true, searchDestination: destination }] : [{ query }]);
      if (approved) {
        expect(lastToolResult(harness)).toContain('The library opened in 1890.');
        expect(lastToolResult(harness)).toContain(destination === 'openai' ? 'OpenAI ran this search' : 'Google Gemini subscription ran this search');
        await expect(page.getByRole('link', { name: /Library history/ })).toBeVisible();
      } else {
        expect(lastToolResult(harness)).toBe('Web search canceled.');
      }
    });
  }

  test('a grounded answer shows the cited pages and returns the answer to Jasper', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'performGoogleSearch', args: { query: 'latest comet sighting' } }),
      search: () => geminiText(
        'The comet was seen on Tuesday. ___JSON_START___{"type":"list","results":[{"title":"Made up","snippet":"invented"}]}___JSON_END___',
        grounded(['https://sky.example/comet', 'Comet seen'], ['https://news.example/space', 'Space news']),
      ),
    });
    await askJasper(page, 'Search for the latest comet sighting');
    await expect(page.getByText('Search results: 2')).toBeVisible();
    await expect(page.getByRole('link', { name: /Comet seen/ })).toHaveAttribute('href', 'https://sky.example/comet');
    await expect(page.getByRole('link', { name: /Space news/ })).toHaveAttribute('href', 'https://news.example/space');
    await expect(page.getByText('Made up')).toHaveCount(0);
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(toolResults(harness.brainRequests[1])).toEqual([
      expect.objectContaining({ name: 'performGoogleSearch', response: { result: 'The comet was seen on Tuesday.' } }),
    ]);
    expect(harness.searchRequests).toHaveLength(1);
    expect(JSON.stringify(harness.searchRequests[0].contents)).toContain('User Query: latest comet sighting');
    expect(actionsNamed(harness, 'openai_web_search')).toHaveLength(0);
  });

  test('an info answer keeps its cited source links beside the summary', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'performGoogleSearch', args: { query: 'latest comet sighting' } }),
      search: () => geminiText(
        'The comet was seen on Tuesday. ___JSON_START___{"type":"info","info":{"title":"Comet update","description":"Seen on Tuesday."},"results":[{"title":"Made up","link":"https://made-up.example/"}]}___JSON_END___',
        grounded(['https://sky.example/comet', 'Comet seen']),
      ),
    });
    await askJasper(page, 'Search for the latest comet sighting');
    await expect(page.getByRole('heading', { name: 'Comet update' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Comet seen' })).toHaveAttribute('href', 'https://sky.example/comet');
    await expect(page.getByRole('link', { name: 'Made up' })).toHaveCount(0);
    await expect.poll(() => harness.brainRequests.length).toBe(2);
  });

  test('an answer with no cited page shows no results and is marked unverified', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'performGoogleSearch', args: { query: 'who won the final' } }),
      search: () => geminiText('City won. ___JSON_START___{"type":"list","results":[{"title":"Made up result","snippet":"invented","link":"https://made-up.example/"}]}___JSON_END___'),
    });
    await askJasper(page, 'Who won the final?');
    await expect(page.getByText('No sources found')).toBeVisible();
    await expect(page.getByText('Made up result')).toHaveCount(0);
    await expect(page.locator('a[href="https://made-up.example/"]')).toHaveCount(0);
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toBe('City won. (No web sources were returned for this answer, so it is unverified.)');
  });

  test('a search the provider rejects says it is unavailable and shows no results', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'performGoogleSearch', args: { query: 'something' } }),
      search: () => geminiError(400, 'INVALID_ARGUMENT', 'Request contains an invalid argument.'),
    });
    await askJasper(page, 'Search for something');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toBe('Search unavailable. Gemini could not complete this search.');
    await expect(page.getByText(/Search results:/)).toHaveCount(0);
    expect(actionsNamed(harness, 'openai_web_search')).toHaveLength(0);
  });

  test('when no provider can search, the answer is an explicit failure and never a made-up result', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'performGoogleSearch', args: { query: 'something' } }),
      search: () => geminiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.'),
      agent: action => (action === 'openai_web_search' ? { ok: false, message: 'OpenAI is not set up.' } : { ok: true }),
    });
    await askJasper(page, 'Search for something');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toMatch(/^Search unavailable\. /);
    await expect(page.getByText(/Search results:/)).toHaveCount(0);
    await expect(page.getByText('No sources found')).toHaveCount(0);
  });
});

test.describe('camera', () => {
  test('unmounting a standalone viewport releases a camera that arrives after it closes', async ({ page }) => {
    await page.addInitScript(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = constraints => new Promise(resolve => {
        (window as any).__releaseCamera = async () => {
          const stream = await original(constraints);
          (window as any).__lateStream = stream;
          resolve(stream);
        };
      });
    });
    await page.goto('/tests/e2e/fixtures/camera-lifecycle.html');
    await expect.poll(() => page.evaluate(() => typeof (window as any).__releaseCamera)).toBe('function');
    await page.getByRole('button', { name: 'Close camera' }).click();
    await expect(page.locator('video')).toHaveCount(0);
    await page.evaluate(() => (window as any).__releaseCamera());
    await expect.poll(() => page.evaluate(() => (window as any).__lateStream.getTracks().map((track: MediaStreamTrack) => track.readyState))).toEqual(['ended']);
  });

  test('an explicit camera question captures one frame, sends only that JPEG to the simulated provider and answers', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What am I holding?' } }),
      vision: () => geminiText('A red mug.'),
    });
    expect(await mediaCalls(page)).toBe(0);
    await askJasper(page, 'What am I holding? Use the camera.');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toBe('A red mug.');
    expect(await mediaCalls(page)).toBe(1);
    expect(await videoTrackStates(page)).toEqual(['live']);

    expect(harness.visionRequests).toHaveLength(1);
    const images = parts(harness.visionRequests[0]).filter((part: any) => part.inlineData).map((part: any) => part.inlineData);
    expect(images).toHaveLength(1);
    expect(images[0].mimeType).toBe('image/jpeg');
    const frame = jpegInfo(images[0].data);
    expect(frame.isJpeg).toBe(true);
    expect(frame.width).toBeGreaterThan(0);
    expect(frame.width).toBeLessThanOrEqual(1280);
    expect(frame.height).toBeGreaterThan(0);
    expect(frame.bytes).toBeLessThan(2 * 1024 * 1024);
    expect(JSON.stringify(parts(harness.visionRequests[0]))).toContain('User question: What am I holding?');
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);

    const encodings = await page.evaluate(() => (window as any).__media.encodings);
    expect(encodings).toBeGreaterThan(0);
    await page.waitForTimeout(4000);
    expect(await page.evaluate(() => (window as any).__media.encodings)).toBe(encodings);
    expect(await videoTrackStates(page)).toEqual(['live']);
    expect(harness.visionRequests).toHaveLength(1);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
    expect(await mediaCalls(page)).toBe(1);
  });

  test('a question that does not ask about the camera never opens it', async ({ page }) => {
    const harness = await openJasper(page, { brain: () => 'It is a quarter past three.' });
    await askJasper(page, 'What time is it?');
    await expect.poll(() => harness.brainRequests.length).toBe(1);
    await page.waitForTimeout(1500);
    expect(await mediaCalls(page)).toBe(0);
    expect(harness.visionRequests).toHaveLength(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
  });

  test('a second question reuses the open camera, and turning it off ends every track', async ({ page }) => {
    let question = 0;
    const harness = await openJasper(page, {
      brain: (_request, round) => {
        if (round === 1 || round === 3) return { name: 'analyzeCameraFrame', args: { question: `Question ${++question}` } };
        if (round === 5) return { name: 'disableCamera', args: {} };
        return 'Okay.';
      },
      vision: () => geminiText('A desk.'),
    });
    await askJasper(page, 'What is in front of the camera?');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    await askJasper(page, 'And now?');
    await expect.poll(() => harness.brainRequests.length).toBe(4);
    expect(harness.visionRequests).toHaveLength(2);
    expect(await mediaCalls(page)).toBe(1);
    expect(await videoTrackStates(page)).toEqual(['live']);

    await askJasper(page, 'Turn off the camera');
    await expect.poll(() => harness.brainRequests.length).toBe(6);
    expect(lastToolResult(harness)).toBe('Camera off.');
    expect(await videoTrackStates(page)).toEqual(['ended']);
    expect(await page.evaluate(() => [...document.querySelectorAll('video')].filter(video => video.srcObject).length)).toBe(0);
  });

  test('closing the camera view releases the camera', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What do you see?' } }),
      vision: () => geminiText('A window.'),
    });
    await askJasper(page, 'What do you see on the camera?');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(await videoTrackStates(page)).toEqual(['live']);
    await page.getByRole('button', { name: 'Close display' }).first().click();
    await expect.poll(() => videoTrackStates(page)).toEqual(['ended']);
  });

  test('closing App camera acquisition releases its late stream without reopening the display or capturing', async ({ page }) => {
    const harness = await openJasper(page, {}, { camera: 'deferred' });
    await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
    await expect.poll(() => mediaCalls(page)).toBe(1);
    await page.getByRole('button', { name: 'Close display' }).first().click();
    await expect(page.getByRole('button', { name: 'Close display' })).toHaveCount(0);
    await page.evaluate(() => (window as any).__media.releases[0]());
    await expect.poll(() => videoTrackStates(page)).toEqual(['ended']);
    await expect(page.getByRole('button', { name: 'Close display' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Camera Unavailable' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    expect(await page.evaluate(() => [...document.querySelectorAll('video')].filter(video => video.srcObject).length)).toBe(0);
    expect(await page.evaluate(() => (window as any).__media.encodings)).toBe(0);
    expect(harness.brainRequests).toHaveLength(0);
    expect(harness.visionRequests).toHaveLength(0);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
  });

  test('the disableCamera tool cancels pending App acquisition and reports already off only after cancellation', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: (_request, round) => round % 2 === 1 ? { name: 'disableCamera', args: {} } : 'Okay.',
    }, { camera: 'deferred' });
    await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
    await expect.poll(() => mediaCalls(page)).toBe(1);
    await askJasper(page, 'Turn off the camera');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    await page.evaluate(() => (window as any).__media.releases[0]());
    await expect.poll(() => videoTrackStates(page)).toEqual(['ended']);
    expect(lastToolResult(harness)).toBe('Camera off.');
    await expect(page.getByRole('button', { name: 'Close display' })).toHaveCount(0);
    await expect(page.getByText(/Optical Feed Live/)).toHaveCount(0);
    expect(await page.evaluate(() => [...document.querySelectorAll('video')].filter(video => video.srcObject).length)).toBe(0);
    expect(await page.evaluate(() => (window as any).__media.attachments)).toBe(0);
    expect(await page.evaluate(() => (window as any).__media.encodings)).toBe(0);
    expect(harness.visionRequests).toHaveLength(0);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
    await askJasper(page, 'Turn off the camera again');
    await expect.poll(() => harness.brainRequests.length).toBe(4);
    expect(lastToolResult(harness)).toBe('Camera is already off.');
    expect(await mediaCalls(page)).toBe(1);
  });

  test('disconnecting voice cancels pending App camera acquisition before its late stream can attach', async ({ page }) => {
    const harness = await openJasper(page, {}, { camera: 'deferred', voiceProvider: 'openai-realtime' });
    await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
    await expect.poll(() => mediaCalls(page)).toBe(1);
    await page.setViewportSize({ width: 600, height: 900 });
    await page.getByRole('button', { name: 'Start Jasper voice', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__voiceMicPending)).toBe(true);
    await page.getByRole('button', { name: 'Disconnect Jasper voice', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Start Jasper voice', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => (window as any).__media.releases[0]());
    await expect.poll(() => videoTrackStates(page)).toEqual(['ended']);
    await expect(page.getByText(/Optical Feed Live/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Close display' })).toHaveCount(0);
    expect(await page.evaluate(() => [...document.querySelectorAll('video')].filter(video => video.srcObject).length)).toBe(0);
    expect(await page.evaluate(() => (window as any).__media.encodings)).toBe(0);
    expect(await page.evaluate(() => (window as any).__media.attachments)).toBe(0);
    expect(harness.brainRequests).toHaveLength(0);
    expect(harness.visionRequests).toHaveLength(0);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
    expect(await mediaCalls(page)).toBe(1);
  });

  test('the camera toggle cancels pending acquisition without awaiting the agent and a late stop cannot kill a retry', async ({ page }) => {
    let releaseStop!: () => void;
    let sessions = 0;
    // Like the real helper, each start returns a session id; the app stops that session by id.
    const started = () => ({ ok: true, visionSession: { id: `vision-fixture-${++sessions}`, expiresAt: new Date(Date.now() + 600_000).toISOString() } });
    const harness = await openJasper(page, {
      agent: action => action === 'stop_vision_session'
        ? new Promise(resolve => { releaseStop = () => resolve({ ok: true }); })
        : action === 'start_vision_session' ? started() : { ok: true },
    }, { camera: 'deferred' });
    await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
    await expect.poll(() => mediaCalls(page)).toBe(1);
    await page.getByTitle('Toggle local camera preview; Jasper will use it after voice connects', { exact: true }).filter({ visible: true }).click();
    await expect.poll(() => actionsNamed(harness, 'stop_vision_session').length).toBe(1);
    expect(actionsNamed(harness, 'stop_vision_session')[0].args).toEqual({ sessionId: 'vision-fixture-1' });
    await page.evaluate(() => (window as any).__media.releases[0]());
    await expect.poll(() => videoTrackStates(page)).toEqual(['ended']);
    expect(await mediaCalls(page)).toBe(1);
    expect(await page.evaluate(() => (window as any).__media.attachments)).toBe(0);
    await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
    await expect.poll(() => mediaCalls(page)).toBe(2);
    await page.evaluate(() => (window as any).__media.releases[1]());
    await expect(page.getByText(/Optical Feed Live/)).toBeVisible();
    const stopAcknowledged = page.waitForResponse(response => response.request().postDataJSON()?.action === 'stop_vision_session');
    releaseStop();
    await (await stopAcknowledged).finished();
    await expect(page.getByText(/Optical Feed Live/)).toBeVisible();
    expect(await videoTrackStates(page)).toEqual(['ended', 'live']);
    expect(harness.visionRequests).toHaveLength(0);
    expect(await page.evaluate(() => (window as any).__media.encodings)).toBe(0);
    await page.getByRole('button', { name: 'Close display' }).first().click();
    await expect.poll(() => videoTrackStates(page)).toEqual(['ended', 'ended']);
  });

  test('unmounting App releases its pending camera without attaching a late video or capturing', async ({ page }) => {
    const harness = await openJasper(page, {}, { camera: 'deferred', appLifecycle: true });
    await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
    await expect.poll(() => mediaCalls(page)).toBe(1);
    await page.getByRole('button', { name: 'Unmount Jasper' }).click();
    await expect(page.locator('#root')).toBeEmpty();
    await page.evaluate(() => (window as any).__media.releases[0]());
    await expect.poll(() => videoTrackStates(page)).toEqual(['ended']);
    await expect(page.locator('video')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).__media.encodings)).toBe(0);
    expect(harness.brainRequests).toHaveLength(0);
    expect(harness.visionRequests).toHaveLength(0);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
  });

  test('closing a pending App camera question never captures or sends its late frame', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What do you see?' } }),
      vision: () => geminiText('This must never be used.'),
    }, { camera: 'deferred' });
    await askJasper(page, 'What do you see on the camera?');
    await expect.poll(() => mediaCalls(page)).toBe(1);
    await page.getByRole('button', { name: 'Close display' }).first().click();
    await page.evaluate(() => (window as any).__media.releases[0]());
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(await videoTrackStates(page)).toEqual(['ended']);
    expect(await page.evaluate(() => (window as any).__media.encodings)).toBe(0);
    expect(harness.visionRequests).toHaveLength(0);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
    await expect(page.getByRole('button', { name: 'Close display' })).toHaveCount(0);
    expect(lastToolResult(harness)).not.toContain('This must never be used.');
  });

  for (const obsoleteResult of ['stream', 'denial'] as const) {
    test(`a fresh App camera retry survives an obsolete ${obsoleteResult} and still answers a follow-up`, async ({ page }) => {
      const harness = await openJasper(page, {
        brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What do you see?' } }),
        vision: () => geminiText('A desk.'),
      }, { camera: 'deferred' });
      await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
      await expect.poll(() => mediaCalls(page)).toBe(1);
      await page.getByRole('button', { name: 'Close display' }).first().click();
      await page.getByRole('button', { name: 'Camera', exact: true }).first().click();
      await expect.poll(() => mediaCalls(page)).toBe(2);
      await page.evaluate(() => (window as any).__media.releases[1]());
      await expect(page.getByText(/Optical Feed Live/)).toBeVisible();
      expect(await videoTrackStates(page)).toEqual(['live']);
      await page.evaluate(result => {
        const media = (window as any).__media;
        if (result === 'denial') media.cameraMode = 'NotAllowedError';
        media.releases[0]();
      }, obsoleteResult);
      if (obsoleteResult === 'denial') {
        await expect.poll(() => page.evaluate(() => (window as any).__media.errors)).toEqual(['NotAllowedError']);
      } else {
        await expect.poll(() => videoTrackStates(page)).toEqual(['live', 'ended']);
      }
      await expect(page.getByText(/Optical Feed Live/)).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Camera Unavailable' })).toHaveCount(0);
      expect(await page.evaluate(() => (window as any).__media.encodings)).toBe(0);
      await askJasper(page, 'What do you see on the camera?');
      await expect.poll(() => harness.brainRequests.length).toBe(2);
      expect(lastToolResult(harness)).toBe('A desk.');
      expect(await mediaCalls(page)).toBe(2);
      expect(harness.visionRequests).toHaveLength(1);
      await page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('button', { name: 'Screen', exact: true }).click();
      await page.getByRole('button', { name: 'Close display' }).first().click();
      await expect.poll(() => videoTrackStates(page)).toEqual(obsoleteResult === 'stream' ? ['ended', 'ended'] : ['ended']);
    });
  }

  test('losing the camera clears the live view, reports a failed retry truthfully, and allows a fresh camera request', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: (_request, round) => {
        if (round === 1 || round === 5) return { name: 'analyzeCameraFrame', args: { question: 'What do you see?' } };
        if (round === 3) return { name: 'enableCamera', args: {} };
        return 'Okay.';
      },
      vision: () => geminiText('A desk.'),
    });
    await askJasper(page, 'What do you see on the camera?');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    await expect(page.getByText(/Optical Feed Live/)).toBeVisible();
    await page.evaluate(() => {
      const media = (window as any).__media;
      const track = media.streams[0].getVideoTracks()[0];
      track.stop();
      track.dispatchEvent(new Event('ended'));
      media.cameraMode = 'NotFoundError';
    });
    await expect(page.getByText('Camera unavailable: the camera stopped (device disconnected or taken by another app).')).toBeVisible();
    await expect(page.getByText(/Optical Feed Live/)).toHaveCount(0);
    expect(await videoTrackStates(page)).toEqual(['ended']);

    await askJasper(page, 'Enable the camera');
    await expect.poll(() => harness.brainRequests.length).toBe(4);
    expect(lastToolResult(harness)).toBe('Camera unavailable: no camera was found.');
    expect(await mediaCalls(page)).toBe(2);
    expect(harness.visionRequests).toHaveLength(1);

    await page.evaluate(() => { (window as any).__media.cameraMode = 'fake'; });
    await askJasper(page, 'Try the camera again. What do you see?');
    await expect.poll(() => harness.brainRequests.length).toBe(6);
    expect(lastToolResult(harness)).toBe('A desk.');
    expect(await mediaCalls(page)).toBe(3);
    expect(await videoTrackStates(page)).toEqual(['ended', 'live']);
    expect(harness.visionRequests).toHaveLength(2);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
  });

  test('Enable checks the actual stream and a late ended event from its predecessor cannot stop the replacement', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: (_request, round) => round % 2 === 1 ? { name: 'enableCamera', args: {} } : 'Okay.',
    });
    await askJasper(page, 'Enable the camera');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    await page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('button', { name: 'Screen', exact: true }).click();
    await expect(page.getByText(/Optical Feed Live/)).toBeVisible();
    await page.evaluate(() => (window as any).__media.streams[0].getVideoTracks()[0].stop());
    await askJasper(page, 'Enable the camera again');
    await expect.poll(() => harness.brainRequests.length).toBe(4);
    expect(lastToolResult(harness)).toBe('Camera on.');
    expect(await mediaCalls(page)).toBe(2);
    expect(await videoTrackStates(page)).toEqual(['ended', 'live']);
    await page.getByRole('navigation', { name: 'Dashboard sections' }).getByRole('button', { name: 'Screen', exact: true }).click();
    await expect(page.getByText(/Optical Feed Live/)).toBeVisible();
    await page.evaluate(() => (window as any).__media.streams[0].getVideoTracks()[0].dispatchEvent(new Event('ended')));
    await expect(page.getByText(/Optical Feed Live/)).toBeVisible();
    expect(await videoTrackStates(page)).toEqual(['ended', 'live']);
    await expect(page.getByRole('heading', { name: 'Camera Unavailable' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Close display' }).first().click();
    await expect.poll(() => videoTrackStates(page)).toEqual(['ended', 'ended']);
  });

  test('a denied camera sends nothing and does not claim an answer', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What do you see?' } }),
      vision: () => geminiText('This must never be used.'),
    }, { camera: 'NotAllowedError' });
    await askJasper(page, 'What do you see on the camera?');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(await page.evaluate(() => (window as any).__media.errors)).toEqual(['NotAllowedError']);
    expect(lastToolResult(harness)).not.toContain('This must never be used.');
    expect(harness.visionRequests).toHaveLength(0);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    await expect(page.getByText('This must never be used.')).toHaveCount(0);
  });
});

test.describe('provider fallback and unavailable camera', () => {
  for (const agentFailure of ['offline', 'http-error'] as const) {
    for (const kind of ['search', 'vision'] as const) {
      test(`${kind} fallback reports an ${agentFailure} local agent without inventing an answer`, async ({ page }) => {
        const name = kind === 'search' ? 'performGoogleSearch' : 'analyzeCameraFrame';
        const harness = await openJasper(page, {
          brain: toolThenAnswer({ name, args: kind === 'search' ? { query: 'comet update' } : { question: 'What is this?' } }),
          search: () => geminiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.'),
          vision: () => geminiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.'),
          agentFailure,
        });
        await askJasper(page, kind === 'search' ? 'Search for a comet update' : 'What is this? Use the camera.');
        await expect.poll(() => harness.brainRequests.length).toBe(2);
        expect(lastToolResult(harness)).toMatch(kind === 'search' ? /^Search unavailable\./ : /^I could not analyze the camera frame:/);
        expect(lastToolResult(harness)).toContain('also failed:');
        expect(lastToolResult(harness)).toContain(agentFailure === 'offline' ? 'Local Agent is starting or temporarily unavailable' : 'Fixture agent HTTP 503.');
        expect(actionsNamed(harness, kind === 'search' ? 'openai_web_search' : 'openai_vision')).toHaveLength(1);
        await expect(page.getByText(/Search results:|No sources found|Answered by OpenAI/)).toHaveCount(0);
        if (kind === 'vision') await expect(page.getByRole('heading', { name: 'Vision Snapshot Failed' })).toBeVisible();
        expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
      });
    }
  }

  test('Gemini over quota: the local agent\'s OpenAI web search answers with its citations and the user is told', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'performGoogleSearch', args: { query: 'latest comet sighting' } }),
      search: () => geminiError(429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota, please check your plan and billing details.'),
      agent: action => (action === 'openai_web_search'
        ? { ok: true, text: 'The comet was seen on Tuesday.', sources: [{ title: 'Comet seen', url: 'https://sky.example/comet' }], model: 'gpt-fixture', provider: 'openai' }
        : { ok: true }),
    });
    await askJasper(page, 'Search for the latest comet sighting');
    await expect(page.getByText('Search results: 1')).toBeVisible();
    await expect(page.getByRole('link', { name: /Comet seen/ })).toHaveAttribute('href', 'https://sky.example/comet');
    await expect(page.getByText('Answered by OpenAI')).toBeVisible();
    await expect(page.getByText('Gemini is over quota, so this search was sent to OpenAI (gpt-fixture) through the local agent instead.')).toBeVisible();
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toBe('The comet was seen on Tuesday.\n\n(Note for Jasper: Gemini is over quota, so OpenAI ran this search instead. Say so in a few words.)');
    expect(actionsNamed(harness, 'openai_web_search').map(entry => entry.args)).toEqual([{ query: 'latest comet sighting' }]);
    expect(harness.searchRequests).toHaveLength(1);
  });

  test('Provider Data off: the backup search is refused and Jasper is told where to change it', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'performGoogleSearch', args: { query: 'something' } }),
      search: () => geminiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.'),
      agent: action => (action === 'openai_web_search' ? { ok: false, message: 'openai_web_search is disabled in Jasper Connections.' } : { ok: true }),
    });
    await askJasper(page, 'Search for something');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toBe('Search unavailable. Gemini could not run this search, and the backup web search is switched off. To allow it, change Provider Data in Admin Controls.');
    expect(actionsNamed(harness, 'openai_web_search')).toHaveLength(1);
    await expect(page.getByText(/Search results:/)).toHaveCount(0);
  });

  test('Gemini overloaded: the same camera frame goes to the local agent\'s vision action and the answer names who answered', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What am I holding?' } }),
      vision: () => geminiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.'),
      agent: action => (action === 'openai_vision' ? { ok: true, text: 'A red mug.', model: 'gpt-fixture' } : { ok: true }),
    });
    await askJasper(page, 'What am I holding? Use the camera.');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toBe('A red mug.\n\n(Note for Jasper: Gemini is overloaded, so OpenAI analysed this snapshot instead. Say so in a few words.)');
    await expect(page.getByText('Gemini is overloaded, so this camera snapshot was sent to OpenAI (gpt-fixture) through the local agent instead.')).toBeVisible();
    const sent = actionsNamed(harness, 'openai_vision');
    expect(sent).toHaveLength(1);
    expect(sent[0].args).toMatchObject({ question: 'What am I holding?', mimeType: 'image/jpeg' });
    const geminiFrame = parts(harness.visionRequests[0]).find((part: any) => part.inlineData).inlineData.data;
    expect(sent[0].args.imageBase64).toBe(geminiFrame);
    expect(jpegInfo(sent[0].args.imageBase64).isJpeg).toBe(true);
    expect(harness.visionRequests).toHaveLength(1);
  });

  test('a frame Gemini refused is not sent anywhere else', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What is this?' } }),
      vision: () => geminiError(400, 'INVALID_ARGUMENT', 'Unable to process input image.'),
      agent: action => (action === 'openai_vision' ? { ok: true, text: 'This must never be used.' } : { ok: true }),
    });
    await askJasper(page, 'What is this? Use the camera.');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toMatch(/^I could not analyze the camera frame: /);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
  });

  test('when neither provider can analyse the frame, the answer is an explicit failure', async ({ page }) => {
    const harness = await openJasper(page, {
      brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What is this?' } }),
      vision: () => geminiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.'),
      agent: action => (action === 'openai_vision' ? { ok: false, message: 'OpenAI is not set up.' } : { ok: true }),
    });
    await askJasper(page, 'What is this? Use the camera.');
    await expect.poll(() => harness.brainRequests.length).toBe(2);
    expect(lastToolResult(harness)).toMatch(/^I could not analyze the camera frame: Gemini is overloaded, and the fallback vision request through the local agent also failed: OpenAI is not set up\./);
    await expect(page.getByText('Vision Snapshot Failed')).toBeVisible();
  });

  for (const [errorName, words] of [
    ['NotAllowedError', 'Camera unavailable: camera access was denied. Allow camera access for Jasper, then ask again.'],
    ['NotFoundError', 'Camera unavailable: no camera was found.'],
  ] as const) {
    test(`${errorName}: the camera is reported unavailable with the reason and nothing is sent`, async ({ page }) => {
      const harness = await openJasper(page, {
        brain: toolThenAnswer({ name: 'analyzeCameraFrame', args: { question: 'What do you see?' } }),
        vision: () => geminiText('This must never be used.'),
      }, { camera: errorName });
      await askJasper(page, 'What do you see on the camera?');
      await expect.poll(() => harness.brainRequests.length).toBe(2);
      expect(lastToolResult(harness)).toBe(words);
      await expect(page.getByRole('heading', { name: 'Camera Unavailable' })).toBeVisible();
      await expect(page.getByText(words)).toBeVisible();
      expect(harness.visionRequests).toHaveLength(0);
      expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    });
  }
});

test.describe('uploaded image analysis', () => {
  for (const succeeds of [true, false]) {
    test(`explicit CLI vision route ${succeeds ? 'answers' : 'fails'} without a saved Google key being billed`, async ({ page }) => {
      const harness = await openJasper(page, {
        agent: action => {
          if (action === 'model_routes_status') return { ok: true, components: [{ id: 'vision', route: { provider: 'chatgpt-subscription' } }] };
          if (action === 'ai_complete') return succeeds
            ? { ok: true, text: 'A small green square.', provider: 'chatgpt-subscription', model: 'fixture' }
            : { ok: false, message: 'Fixture CLI login expired.' };
          return { ok: true };
        },
      });
      await openSettingsSection(page, 'Vision');
      const panel = page.getByRole('region', { name: 'Analyze an image' });
      const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
      await panel.getByLabel('Image file').setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: image });
      await panel.getByRole('button', { name: 'Analyze selected image' }).click();
      await expect(panel.getByRole(succeeds ? 'status' : 'alert')).toContainText(succeeds ? 'A small green square.' : 'Fixture CLI login expired.');
      expect(actionsNamed(harness, 'ai_complete').map(call => call.args)).toEqual([{
        component: 'vision', prompt: 'Describe this image.', images: [{ data: image.toString('base64'), mimeType: 'image/png' }],
      }]);
      expect(harness.visionRequests).toHaveLength(0);
      expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    });
  }

  test('the selected OpenAI runtime analyses an upload through the local agent without sending it to Gemini', async ({ page }) => {
    const harness = await openJasper(page, {
      vision: () => geminiText('Wrong provider.'),
      agent: action => action === 'openai_vision' ? { ok: true, text: 'A small green square.', provider: 'openai', model: 'gpt-fixture' } : { ok: true },
    }, { runtime: 'openai' });
    await openSettingsSection(page, 'Vision');
    const panel = page.getByRole('region', { name: 'Analyze an image' });
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    await panel.getByLabel('Image file').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: image });
    await panel.getByRole('button', { name: 'Analyze selected image' }).click();
    await expect(panel.getByRole('status')).toContainText('Answered by OpenAI');
    await expect(panel.getByText(/sent through the local agent only when you choose Analyze/)).toBeVisible();
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(1);
    expect(harness.visionRequests).toHaveLength(0);
    expect(await mediaCalls(page)).toBe(0);
  });

  for (const failure of ['refused', 'empty', 'empty-fallback', 'offline', 'http-error', 'disabled'] as const) {
    test(`uploaded image ${failure} shows an explicit error rather than a fabricated analysis`, async ({ page }) => {
      const harness = await openJasper(page, {
        vision: () => failure === 'refused' ? geminiError(400, 'INVALID_ARGUMENT', 'Fixture image refused.')
          : failure === 'empty' ? geminiText('') : geminiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.'),
        agentFailure: failure === 'offline' || failure === 'http-error' ? failure : undefined,
        agent: action => action === 'openai_vision'
          ? failure === 'empty-fallback' ? { ok: true, text: '', model: 'gpt-fixture' } : { ok: false, message: 'openai_vision is disabled in Jasper Connections. Change Provider Data in Admin Controls.' }
          : { ok: true },
      });
      await openSettingsSection(page, 'Vision');
      const panel = page.getByRole('region', { name: 'Analyze an image' });
      const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
      await panel.getByLabel('Image file').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: image });
      await panel.getByRole('button', { name: 'Analyze selected image' }).click();
      const reason = failure === 'refused' ? 'Fixture image refused.'
        : failure.startsWith('empty') ? 'No visual analysis was returned.'
          : failure === 'offline' ? 'Local Agent is starting or temporarily unavailable'
            : failure === 'http-error' ? 'Fixture agent HTTP 503.' : 'Provider Data in Admin Controls';
      await expect(panel.getByRole('alert')).toContainText(`Image analysis unavailable:`);
      await expect(panel.getByRole('alert')).toContainText(reason);
      await expect(panel.getByRole('status')).toHaveCount(0);
      await expect(page.getByText(/Answered by/)).toHaveCount(0);
      expect(harness.visionRequests).toHaveLength(1);
      expect(actionsNamed(harness, 'openai_vision')).toHaveLength(failure === 'refused' || failure === 'empty' ? 0 : 1);
      expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
      expect(await mediaCalls(page)).toBe(0);
    });
  }

  test('an uploaded image falls back only after a Gemini outage and labels the actual provider', async ({ page }) => {
    const harness = await openJasper(page, {
      vision: () => geminiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand.'),
      agent: action => action === 'openai_vision' ? { ok: true, text: 'A small green square.', provider: 'openai', model: 'gpt-fixture' } : { ok: true },
    });
    await openSettingsSection(page, 'Vision');
    const panel = page.getByRole('region', { name: 'Analyze an image' });
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    await panel.getByLabel('Image file').setInputFiles({ name: 'synthetic.jpg', mimeType: 'image/jpeg', buffer: image });
    await panel.getByRole('button', { name: 'Analyze selected image' }).click();
    await expect(panel.getByRole('status')).toContainText('Answered by OpenAI');
    await expect(panel.getByRole('status')).toContainText('A small green square.');
    await expect(page.getByText('Gemini is overloaded, so this uploaded image was sent to OpenAI (gpt-fixture) through the local agent instead.')).toBeVisible();
    expect(actionsNamed(harness, 'openai_vision').map(entry => entry.args)).toEqual([{ imageBase64: image.toString('base64'), mimeType: 'image/png', question: 'Describe this image.' }]);
    expect(harness.visionRequests).toHaveLength(1);
    expect(await mediaCalls(page)).toBe(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
  });

  test('invalid image bytes and oversized files are refused before any provider request', async ({ page }) => {
    const harness = await openJasper(page, { vision: () => geminiText('This must never be used.') });
    await openSettingsSection(page, 'Vision');
    const panel = page.getByRole('region', { name: 'Analyze an image' });
    for (const [buffer, reason] of [[Buffer.from('not an image'), 'not a JPEG, PNG or WebP image'], [Buffer.alloc(8 * 1024 * 1024 + 1), 'limit is 8 MB']] as const) {
      await panel.getByLabel('Image file').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer });
      await panel.getByRole('button', { name: 'Analyze selected image' }).click();
      await expect(panel.getByRole('alert')).toContainText(reason);
      await expect(panel.getByRole('status')).toHaveCount(0);
      expect(harness.visionRequests).toHaveLength(0);
      expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    }
    expect(await mediaCalls(page)).toBe(0);
  });

  for (const question of ['', '  Describe this image.\nKeep "green" literal, please.  ']) test(`selecting an image stays local until Analyze sends only that image (${question ? 'unchanged question' : 'optional question left empty'})`, async ({ page }) => {
    const harness = await openJasper(page, { vision: () => geminiText('A small green square.') });
    await openSettingsSection(page, 'Vision');
    const panel = page.getByRole('region', { name: 'Analyze an image' });
    await expect(panel).toBeVisible();
    await expect(panel.getByText(/sent to Gemini only when you choose Analyze/)).toBeVisible();
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    await panel.getByLabel('Image file').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: image });
    await panel.getByLabel('Question about the image').fill(question);
    expect(harness.visionRequests).toHaveLength(0);
    expect(actionsNamed(harness, 'openai_vision')).toHaveLength(0);
    await panel.getByRole('button', { name: 'Analyze selected image' }).click();
    await expect(panel.getByRole('status')).toContainText('A small green square.');
    await expect(panel.getByRole('status')).toContainText('Answered by Gemini');
    expect(harness.visionRequests).toHaveLength(1);
    expect(parts(harness.visionRequests[0]).filter((part: any) => part.inlineData)).toEqual([{ inlineData: { mimeType: 'image/png', data: image.toString('base64') } }]);
    expect(parts(harness.visionRequests[0])[0].text).toBe(`Analyze this uploaded image. Do not invent details that are not visible. State uncertainty plainly.\nUser question: ${question || 'Describe this image.'}`);
    expect(harness.brainRequests).toHaveLength(0);
    expect(await mediaCalls(page)).toBe(0);
    expect(actionsNamed(harness, 'capture_screens')).toHaveLength(0);
  });
});
