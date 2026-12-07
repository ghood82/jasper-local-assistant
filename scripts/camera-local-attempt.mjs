// Real local camera attempt with simulated AI only.
//
// Starts the Jasper UI on a loopback port, opens it in a throwaway Chromium
// profile WITHOUT fake-media flags, clicks the Camera control (an explicit
// in-app start), asks one camera question through Ask Jasper and then turns
// the camera off again. Every request that is not for the app is answered by
// the simulated routes below or aborted: the "Gemini" brain and vision replies
// and the "local agent" are fixtures, so no frame, audio or question reaches a
// provider or the shared helper. Only metadata is recorded (track state, frame
// size, request type and size); no image bytes are written anywhere, and the
// profile is deleted afterwards.
//
// The browser's own camera permission is granted for the app origin only,
// standing in for the in-browser Allow click (use --ask-in-browser with
// --headed to click it yourself). The operating system's camera permission is
// never touched: if macOS or Chromium refuses, or there is no camera, the
// result is "unavailable" with the error name.
//
// Exit codes: 0 frame captured from a real camera; 3 camera unavailable
// (reported, not a pass); 10 fake-device self-test of this harness (not a
// camera result); 1 the harness itself failed.
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from '@playwright/test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const args = new Set(process.argv.slice(2));
const headed = args.has('--headed');
const askInBrowser = args.has('--ask-in-browser');
const selfTest = args.has('--self-test-fake-media');
const root = path.resolve(import.meta.dirname, '..');
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-camera-attempt-'));
const AGENT_ORIGIN = 'http://127.0.0.1:8787';
const GEMINI_HOST = 'generativelanguage.googleapis.com';
const SIMULATED_ANSWER = 'Simulated answer: a frame was received. No AI saw it.';
// The app's index page loads web fonts and the Google sign-in script; they stay aborted.
const PAGE_ASSET_HOSTS = new Set(['fonts.googleapis.com', 'accounts.google.com']);

const isLoopback = hostname => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(hostname) || /^127\./.test(hostname);
const hostOf = url => { try { return new URL(url).hostname; } catch { return ''; } };

const jpegSize = base64 => {
  const bytes = Buffer.from(base64, 'base64');
  const info = { jpeg: bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff, bytes: bytes.length, width: 0, height: 0 };
  for (let offset = 2; offset + 9 < bytes.length && bytes[offset] === 0xff;) {
    const marker = bytes[offset + 1];
    if (marker >= 0xc0 && marker <= 0xc2) {
      info.height = bytes.readUInt16BE(offset + 5);
      info.width = bytes.readUInt16BE(offset + 7);
      break;
    }
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  bytes.fill(0);
  return info;
};

const report = {
  label: selfTest ? 'harness self-test with a fake device: NOT a camera result' : 'local camera, simulated AI',
  outcome: 'not-run',
  browser: { headless: !headed, fakeMediaFlags: selfTest, browserPermission: askInBrowser ? 'left to the in-browser prompt' : 'granted by this script for the app origin only' },
  camera: { getUserMediaCalls: 0, errorName: '', trackStatesWhileOn: [], settings: null, trackStatesAfterStop: [], uxText: '' },
  frame: null,
  simulated: { brainRequests: 0, visionRequests: 0, agentActions: {} },
  network: { unexpectedExternalAttempts: [], abortedPageAssets: 0, blockedLoopback: 0 },
};

let server;
let context;
try {
  server = await createServer({
    root,
    configFile: false,
    envFile: false,
    plugins: [react()],
    define: { 'process.env': '{}', 'import.meta.env.JASPER_BAREHANDS_EVALUATION': 'false' },
    optimizeDeps: { entries: ['index.html'], include: ['@google/genai', 'motion/react', '@openai/agents/realtime', 'three'] },
    cacheDir: path.join(temporary, 'vite-cache'),
    logLevel: 'warn',
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false },
  });
  await new Promise((resolve, reject) => {
    server.httpServer.once('error', reject);
    server.httpServer.listen(0, '127.0.0.1', resolve);
  });
  const appOrigin = `http://127.0.0.1:${server.httpServer.address().port}`;

  context = await chromium.launchPersistentContext(path.join(temporary, 'profile'), {
    headless: !headed,
    args: selfTest ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] : [],
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 900 },
  });
  if (!askInBrowser) await context.grantPermissions(['camera'], { origin: appOrigin });

  context.on('request', request => {
    const host = hostOf(request.url());
    if (!/^https?:/.test(request.url()) || isLoopback(host) || host === GEMINI_HOST) return;
    if (PAGE_ASSET_HOSTS.has(host)) report.network.abortedPageAssets += 1;
    else report.network.unexpectedExternalAttempts.push(`${request.method()} ${host}`);
  });
  const appHost = new URL(appOrigin).host;
  await context.routeWebSocket(url => url.host !== appHost, socket => {
    const host = hostOf(socket.url());
    if (isLoopback(host)) report.network.blockedLoopback += 1;
    else report.network.unexpectedExternalAttempts.push(`WS ${host}`);
    return socket.close({ code: 1008, reason: 'Blocked: simulated AI only.' });
  });

  let round = 0;
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === appOrigin) return route.continue();
    if (url.origin === AGENT_ORIGIN) {
      if (url.pathname === '/health') return route.fulfill({ json: { ok: true } });
      if (url.pathname !== '/action') return route.fulfill({ status: 404, json: { ok: false } });
      const { action, args: actionArgs } = request.postDataJSON() || {};
      report.simulated.agentActions[action] = (report.simulated.agentActions[action] || 0) + 1;
      if (action === 'get_provider_client_config' && actionArgs?.provider === 'gemini') return route.fulfill({ json: { ok: true, apiKey: 'simulated-key' } });
      if (action === 'openai_vision') return route.fulfill({ json: { ok: false, message: 'Simulated agent: no vision fallback in this attempt.' } });
      return route.fulfill({ json: { ok: true } });
    }
    if (url.hostname === GEMINI_HOST) {
      const body = request.postDataJSON() || {};
      const parts = (body.contents || []).flatMap(content => content?.parts || []);
      const image = parts.find(part => part?.inlineData)?.inlineData;
      let reply;
      if (JSON.stringify(body.tools || []).includes('functionDeclarations')) {
        report.simulated.brainRequests += 1;
        round += 1;
        reply = round === 1
          ? { functionCall: { name: 'analyzeCameraFrame', args: { question: 'What is in front of the camera?' } } }
          : { text: 'Done.' };
      } else if (image) {
        report.simulated.visionRequests += 1;
        report.frame = { mimeType: image.mimeType, base64Length: String(image.data || '').length, ...jpegSize(String(image.data || '')) };
        reply = { text: SIMULATED_ANSWER };
      } else {
        return route.fulfill({ status: 400, json: { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Simulated provider: unexpected request.' } } });
      }
      return route.fulfill({ json: { candidates: [{ content: { role: 'model', parts: [reply] }, finishReason: 'STOP' }] } });
    }
    if (isLoopback(url.hostname)) report.network.blockedLoopback += 1;
    return route.abort('blockedbyclient');
  });

  await context.addInitScript(() => {
    localStorage.setItem('jasper-first-run-setup-v1', 'complete');
    localStorage.setItem('jasper-ui-shell-version-v1', 'classic');
    localStorage.setItem('jasper-voice-provider-mode', 'gemini-live-35-elevenlabs');
    localStorage.setItem('jasper-ai-runtime-mode', 'google');
    const media = { calls: 0, errorName: '', streams: [] };
    window.__cameraAttempt = media;
    const original = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices);
    if (!original) return;
    navigator.mediaDevices.getUserMedia = async constraints => {
      media.calls += 1;
      try {
        const stream = await original(constraints);
        media.streams.push(stream);
        return stream;
      } catch (error) {
        media.errorName = String(error?.name || 'Error');
        throw error;
      }
    };
  });
  const page = context.pages()[0] || await context.newPage();
  const cameraState = () => page.evaluate(() => {
    const media = window.__cameraAttempt;
    const tracks = media.streams.flatMap(stream => stream.getVideoTracks());
    const live = tracks.find(track => track.readyState === 'live');
    const settings = live ? live.getSettings() : null;
    return {
      calls: media.calls,
      errorName: media.errorName,
      states: tracks.map(track => track.readyState),
      settings: settings ? { width: settings.width, height: settings.height, frameRate: Math.round(settings.frameRate || 0) } : null,
    };
  });

  await page.goto(`${appOrigin}/?ui=classic`);
  const cameraControl = page.getByRole('button', { name: 'Camera', exact: true }).first();
  await cameraControl.click({ timeout: 20000 });
  await page.waitForFunction(() => {
    const media = window.__cameraAttempt;
    return media.errorName || media.streams.some(stream => stream.getVideoTracks().some(track => track.readyState === 'live'));
  }, null, { timeout: askInBrowser ? 120000 : 20000 }).catch(() => undefined);

  let state = await cameraState();
  report.camera.getUserMediaCalls = state.calls;
  report.camera.errorName = state.errorName;
  report.camera.trackStatesWhileOn = state.states;
  report.camera.settings = state.settings;

  if (!state.states.includes('live')) {
    report.outcome = 'unavailable';
    report.camera.errorName = state.errorName || (state.calls ? 'NoLiveTrack' : 'NotRequested');
    report.camera.uxText = (await page.getByRole('heading', { name: /Camera/ }).first().textContent({ timeout: 3000 }).catch(() => '')) || '';
    const description = await page.getByText(/^Camera unavailable/).first().textContent({ timeout: 2000 }).catch(() => '');
    if (description) report.camera.uxText = `${report.camera.uxText} | ${description}`.replace(/^ \| /, '');
  } else {
    await page.keyboard.press('ControlOrMeta+j');
    await page.getByRole('textbox', { name: 'Ask Jasper, or tell your Mac what to do' }).fill('What is in front of the camera?');
    await page.getByRole('option', { name: /^Ask Jasper “/ }).click();
    const deadline = Date.now() + 30000;
    while (!report.frame && Date.now() < deadline) await page.waitForTimeout(250);
    await page.waitForTimeout(500);
    await cameraControl.click();
    await page.waitForFunction(() => window.__cameraAttempt.streams.every(stream => stream.getVideoTracks().every(track => track.readyState === 'ended')), null, { timeout: 10000 }).catch(() => undefined);
    state = await cameraState();
    report.camera.trackStatesAfterStop = state.states;
    report.camera.getUserMediaCalls = state.calls;
    report.outcome = report.frame ? 'captured' : 'camera-on-but-no-frame-sent';
  }
} catch (error) {
  report.outcome = 'harness-error';
  report.error = String(error?.message || error).split('\n')[0].slice(0, 300);
} finally {
  await context?.close().catch(() => undefined);
  await server?.close().catch(() => undefined);
  await fs.rm(temporary, { recursive: true, force: true });
}

console.log(JSON.stringify(report, null, 2));
if (selfTest && report.outcome !== 'harness-error') process.exitCode = 10;
else process.exitCode = report.outcome === 'captured' && report.camera.trackStatesAfterStop.every(stateName => stateName === 'ended') && !report.network.unexpectedExternalAttempts.length ? 0
  : report.outcome === 'unavailable' ? 3 : 1;
