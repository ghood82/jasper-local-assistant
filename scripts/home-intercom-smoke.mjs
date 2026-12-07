import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHomeIntercomGateway } from '../server/homeIntercomGateway.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appSource = await fs.readFile(path.join(__dirname, '..', 'App.tsx'), 'utf8');

assert.match(appSource, /allowBuiltInVoiceFallback\?: boolean/, 'intercom voice startup should expose an explicit fallback gate');
assert.match(appSource, /allowBuiltInVoiceFallback: isHomeIntercomNotification\(notification\)/, 'only home intercom notifications should opt into the built-in voice fallback');
assert.match(appSource, /home_intercom:voice_fallback/, 'intercom fallback use should be recorded in diagnostics');
assert.match(appSource, /await disconnectJarvis\('home intercom notification complete'\)/, 'intercom completion should await voice cleanup before another message is claimed');
assert.match(appSource, /HOME_INTERCOM_WAKE_REARM_DELAY_MS/, 'intercom cleanup should delay hands-free rearming long enough for an immediate retry');
assert.match(appSource, /new SpeechSynthesisUtterance\(text\)/, 'intercom announcements should use the Mac local speech engine first');
assert.match(appSource, /await captureHomeIntercomReply\(notification\)/, 'local intercom speech should still transition into reply capture');

const logs = [];
const browserOrigin = 'http://127.0.0.1:3001';
const gateway = createHomeIntercomGateway({
  port: 0,
  allowedOrigins: [browserOrigin],
  onLog: message => logs.push(message),
});

const started = await gateway.start();
const baseUrl = started.localUrl;
const origin = baseUrl;

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  const contentType = response.headers.get('content-type') || '';
  const body = contentType.includes('application/json')
    ? await response.json()
    : await response.arrayBuffer();
  return { response, body };
}

// fetch cannot set Host; DNS-rebinding and tunnel checks need to.
function requestAs(host, path, { method = 'GET', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    // agent: false, so no pooled keep-alive socket outlives the check.
    const req = http.request(`${baseUrl}${path}`, { method, agent: false, headers: { ...headers, Host: host } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.once('error', reject);
    req.end(body);
  });
}

try {
  assert.equal(started.ok, true);
  assert.equal(started.host, '127.0.0.1');
  assert(started.port > 0);

  const health = await request('/health');
  assert.equal(health.response.status, 200);
  assert.match(health.response.headers.get('content-security-policy') || '', /frame-ancestors 'none'/);
  assert.match(health.response.headers.get('permissions-policy') || '', /microphone=\(\)/);
  assert.equal(health.response.headers.get('cache-control'), 'no-store, max-age=0');

  const page = await request('/');
  assert.equal(page.response.status, 200);
  const pageHtml = Buffer.from(page.body).toString('utf8');
  assert.match(pageHtml, /Home Voice/);
  assert.match(pageHtml, /rel="manifest" href="\/manifest\.webmanifest" crossorigin="use-credentials"/);
  assert.match(pageHtml, /rel="apple-touch-icon" sizes="180x180" href="\/apple-touch-icon\.png"/);
  assert.match(pageHtml, /Put Jasper on your Home Screen/);

  const manifest = await request('/manifest.webmanifest');
  assert.equal(manifest.response.status, 200);
  assert.match(manifest.response.headers.get('content-type') || '', /^application\/manifest\+json/);
  const manifestPayload = JSON.parse(Buffer.from(manifest.body).toString('utf8'));
  assert.equal(manifestPayload.name, 'Jasper Home');
  assert.equal(manifestPayload.display, 'standalone');
  assert.deepEqual(manifestPayload.icons.map(icon => icon.sizes), ['192x192', '512x512']);

  for (const iconPath of ['/apple-touch-icon.png', '/icons/jasper-home-192.png', '/icons/jasper-home-512.png']) {
    const icon = await request(iconPath);
    assert.equal(icon.response.status, 200);
    assert.equal(icon.response.headers.get('content-type'), 'image/png');
    assert.deepEqual([...Buffer.from(icon.body).subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  }

  const serviceWorker = await request('/service-worker.js');
  assert.equal(serviceWorker.response.status, 200);
  assert.equal(serviceWorker.response.headers.get('service-worker-allowed'), '/');
  const serviceWorkerSource = Buffer.from(serviceWorker.body).toString('utf8');
  assert.match(serviceWorkerSource, /skipWaiting/);
  assert.doesNotMatch(serviceWorkerSource, /caches\./, 'private intercom data must not be cached for offline use');

  const local = await request('/local/status');
  assert.equal(local.response.status, 200);
  assert.match(local.body.pairingCode, /^\d{6}$/);
  const pairingCode = local.body.pairingCode;

  const forwardedLocal = await request('/local/status', { headers: { 'X-Forwarded-For': '203.0.113.5' } });
  assert.equal(forwardedLocal.response.status, 404);

  // /local/status is for this Mac only. A DNS-rebinding page sends its own
  // host name and must not read the pairing code; loopback names still can.
  for (const host of ['rebind.attacker.example', `rebind.attacker.example:${started.port}`, 'jasper-home.ngrok-free.app']) {
    const rebound = await requestAs(host, '/local/status');
    assert.equal(rebound.status, 404, `Host ${host} must not read the local pairing status`);
    assert(!rebound.text.includes(pairingCode), `Host ${host} must not see the pairing code`);
  }
  for (const host of [`localhost:${started.port}`, `[::1]:${started.port}`, `127.0.0.1:${started.port}`]) {
    const loopbackStatus = await requestAs(host, '/local/status');
    assert.equal(loopbackStatus.status, 200, `Host ${host} is this Mac`);
    assert.equal(JSON.parse(loopbackStatus.text).pairingCode, pairingCode);
  }
  // The tunnelled phone pages keep answering for the tunnel's own host name.
  // (Pairing is not tried here: it would spend an attempt counted by the rate-limit checks below.)
  const tunnelHeaders = { 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Host': 'jasper-home.ngrok-free.app', 'X-Forwarded-Proto': 'https' };
  assert.equal((await requestAs('jasper-home.ngrok-free.app', '/', { headers: tunnelHeaders })).status, 200);
  assert.equal(JSON.parse((await requestAs('jasper-home.ngrok-free.app', '/api/session', { headers: tunnelHeaders })).text).paired, false);

  const unpaired = await request('/api/session');
  assert.equal(unpaired.body.paired, false);

  const badPair = await request('/api/pair', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Jasper-Intercom': '1' },
    body: JSON.stringify({ code: '000000' }),
  });
  assert.equal(badPair.response.status, 401);

  const crossOriginPair = await request('/api/pair', {
    method: 'POST',
    headers: { Origin: 'https://attacker.invalid', 'Content-Type': 'application/json', 'X-Jasper-Intercom': '1' },
    body: JSON.stringify({ code: pairingCode }),
  });
  assert.equal(crossOriginPair.response.status, 403);

  const paired = await request('/api/pair', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Jasper-Intercom': '1' },
    body: JSON.stringify({ code: pairingCode }),
  });
  assert.equal(paired.response.status, 200);
  const cookie = paired.response.headers.get('set-cookie') || '';
  assert.match(cookie, /^__Host-jasper_home_intercom=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);

  const pairedState = await request('/api/session', { headers: { Cookie: cookie } });
  assert.equal(pairedState.body.paired, true);
  assert.equal(pairedState.body.conversation, null);

  const empty = await request('/api/messages', {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Jasper-Intercom': '1' },
    body: JSON.stringify({ message: '  ' }),
  });
  assert.equal(empty.response.status, 400);

  const clientMessageId = 'smoke-message-1';
  const sent = await request('/api/messages', {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Jasper-Intercom': '1' },
    body: JSON.stringify({ message: 'Please come to the computer and reply.', clientMessageId }),
  });
  assert.equal(sent.response.status, 201);
  assert.equal(sent.body.conversation.status, 'queued');
  const conversationId = sent.body.conversation.id;

  const duplicate = await request('/api/messages', {
    method: 'POST',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Jasper-Intercom': '1' },
    body: JSON.stringify({ message: 'Please come to the computer and reply.', clientMessageId }),
  });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.body.deduped, true);
  assert.equal(duplicate.body.conversation.id, conversationId);

  const claimed = gateway.claimMessage();
  assert.equal(claimed.notifications.length, 1);
  assert.equal(claimed.notifications[0].source, 'home-intercom');
  assert.equal(claimed.notifications[0].metadata.homeIntercomId, conversationId);
  assert.match(claimed.notifications[0].spokenText, /You can reply now/);
  const listenerToken = claimed.notifications[0].metadata.homeIntercomListenerToken;

  const claimAgain = gateway.claimMessage();
  assert.equal(claimAgain.notifications.length, 0);

  const internalPreflight = await request(`/internal/conversations/${conversationId}/listening`, {
    method: 'OPTIONS',
    headers: {
      Origin: browserOrigin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type,x-jasper-intercom-listener',
    },
  });
  assert.equal(internalPreflight.response.status, 204);
  assert.equal(internalPreflight.response.headers.get('access-control-allow-origin'), browserOrigin);

  const wrongOriginPreflight = await request(`/internal/conversations/${conversationId}/listening`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://127.0.0.1:3999' },
  });
  assert.equal(wrongOriginPreflight.response.status, 404);

  const forwardedInternal = await request(`/internal/conversations/${conversationId}/listening`, {
    method: 'POST',
    headers: { 'X-Jasper-Intercom-Listener': listenerToken, 'X-Forwarded-For': '203.0.113.9' },
  });
  assert.equal(forwardedInternal.response.status, 404);

  const listening = await request(`/internal/conversations/${conversationId}/listening`, {
    method: 'POST',
    headers: { Origin: browserOrigin, 'X-Jasper-Intercom-Listener': listenerToken },
  });
  assert.equal(listening.response.status, 200);
  assert.equal(listening.response.headers.get('access-control-allow-origin'), browserOrigin);
  assert.equal(listening.body.conversation.status, 'listening');

  const invalidAudio = await request(`/internal/conversations/${conversationId}/reply`, {
    method: 'POST',
    headers: { 'X-Jasper-Intercom-Listener': listenerToken, 'Content-Type': 'text/plain' },
    body: Buffer.alloc(512, 1),
  });
  assert.equal(invalidAudio.response.status, 415);

  const audio = Buffer.alloc(2048, 7);
  const reply = await request(`/internal/conversations/${conversationId}/reply`, {
    method: 'POST',
    headers: { 'X-Jasper-Intercom-Listener': listenerToken, 'Content-Type': 'audio/webm' },
    body: audio,
  });
  assert.equal(reply.response.status, 200);
  assert.equal(reply.body.conversation.status, 'reply_ready');
  assert.equal(reply.body.conversation.replyReady, true);

  const readyState = await request('/api/session', { headers: { Cookie: cookie } });
  assert.equal(readyState.body.conversation.status, 'reply_ready');

  const downloaded = await request(`/api/reply/${conversationId}`, { headers: { Cookie: cookie } });
  assert.equal(downloaded.response.status, 200);
  assert.equal(downloaded.response.headers.get('content-type'), 'audio/webm');
  assert.deepEqual(Buffer.from(downloaded.body), audio);

  for (let attempt = 0; attempt < 6; attempt += 1) {
    const limited = await request('/api/pair', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Jasper-Intercom': '1',
        'X-Forwarded-For': '198.51.100.77',
      },
      body: JSON.stringify({ code: '111111' }),
    });
    if (attempt < 5) assert.equal(limited.response.status, 401);
    else assert.equal(limited.response.status, 429);
  }

  for (let attempt = 0; attempt < 13; attempt += 1) {
    const globallyLimited = await request('/api/pair', {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        'X-Jasper-Intercom': '1',
        'X-Forwarded-For': `203.0.113.${attempt + 10}`,
      },
      body: JSON.stringify({ code: '222222' }),
    });
    if (attempt < 12) assert.equal(globallyLimited.response.status, 401);
    else assert.equal(globallyLimited.response.status, 429);
  }

  assert(logs.some(line => /message .* queued/.test(line)));
  assert(logs.some(line => /reply .* ready/.test(line)));
  // A body accepted before stop must not be queued after admission closes.
  const queuedBeforeStop = logs.filter(line => /message .* queued/.test(line)).length;
  const postBody = JSON.stringify({ message: 'Must not queue while restarting', clientMessageId: 'shutdown-fixture' });
  let slowRequest;
  const response = new Promise((resolve, reject) => {
    slowRequest = http.request(new URL('/api/messages', baseUrl), { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json', 'X-Jasper-Intercom': '1', 'Content-Length': Buffer.byteLength(postBody) } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString()) }));
    });
    slowRequest.on('error', reject);
  });
  const socket = await new Promise(resolve => slowRequest.once('socket', resolve));
  if (socket.connecting) await once(socket, 'connect');
  slowRequest.write(postBody.slice(0, 1));
  // Let the in-process server parse the request headers first: server.close()
  // drops connections that have not delivered a request yet, which made this
  // check fail at random (ECONNRESET) instead of exercising the in-flight 503.
  await new Promise(resolve => setTimeout(resolve, 100));
  const stopping = gateway.stop();
  slowRequest.end(postBody.slice(1));
  const stoppedReply = await response;
  assert.equal(stoppedReply.status, 503);
  assert.equal(stoppedReply.body.ok, false);
  await stopping;
  assert.equal(logs.filter(line => /message .* queued/.test(line)).length, queuedBeforeStop, 'shutdown cannot report acceptance for a discarded message');
  console.log(JSON.stringify({
    ok: true,
    gateway: started,
    checks: 76,
    privacy: 'messages and audio remained in process memory',
  }, null, 2));
} finally {
  await gateway.stop();
}

// A stop during hostname resolution must settle both start and stop without a socket leak.
const racing = createHomeIntercomGateway({ port: 0, host: 'localhost' });
let raceTimeout;
try {
  await Promise.race([Promise.all([racing.start(), racing.stop()]), new Promise((_, reject) => { raceTimeout = setTimeout(() => reject(new Error('Intercom start/stop race timed out')), 2000); })]);
  assert.equal(racing.publicStatus().ok, false);
} finally { clearTimeout(raceTimeout); await racing.stop(); }
