import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { isLoopbackHostRequest } from './security/hostPolicy.mjs';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8791;
const PAIRING_TTL_MS = 30 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CONVERSATION_TTL_MS = 30 * 60 * 1000;
const MAX_MESSAGE_CHARS = 500;
const MAX_JSON_BYTES = 16 * 1024;
const MAX_AUDIO_BYTES = 6 * 1024 * 1024;
const PAIR_ATTEMPT_LIMIT = 5;
const PAIR_GLOBAL_ATTEMPT_LIMIT = 20;
const PAIR_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const MESSAGE_LIMIT = 12;
const MESSAGE_WINDOW_MS = 5 * 60 * 1000;
const SESSION_COOKIE = '__Host-jasper_home_intercom';
const APP_ICON_180 = fs.readFileSync(new URL('./assets/jasper-home-icon-180.png', import.meta.url));
const APP_ICON_192 = fs.readFileSync(new URL('./assets/jasper-home-icon-192.png', import.meta.url));
const APP_ICON_512 = fs.readFileSync(new URL('./assets/jasper-home-icon-512.png', import.meta.url));
const ACTIVE_STATUSES = new Set(['queued', 'speaking', 'listening']);
const AUDIO_TYPES = new Set([
  'audio/webm',
  'audio/webm;codecs=opus',
  'audio/mp4',
  'audio/ogg',
  'audio/ogg;codecs=opus',
]);

function nowIso(now) {
  return new Date(now()).toISOString();
}

function normalizeText(value, max = MAX_MESSAGE_CHARS) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function hash(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest();
}

function safeEqual(left, right) {
  const a = Buffer.isBuffer(left) ? left : hash(left);
  const b = Buffer.isBuffer(right) ? right : hash(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function randomPairingCode() {
  return String(crypto.randomInt(100000, 1000000));
}

function requestIp(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return forwarded || req.socket.remoteAddress || 'unknown';
}

function hasForwardedHeaders(req) {
  return Boolean(req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || req.headers['x-forwarded-proto']);
}

function parseCookies(req) {
  const result = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const separator = part.indexOf('=');
    if (separator < 1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key) result[key] = decodeURIComponent(value);
  }
  return result;
}

function securityHeaders(contentType) {
  return {
    'Cache-Control': 'no-store, max-age=0',
    'Content-Type': contentType,
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  };
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...securityHeaders('application/json; charset=utf-8'),
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, body, contentType, extraHeaders = {}) {
  res.writeHead(status, {
    ...securityHeaders(contentType),
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sendBuffer(res, status, body, contentType, extraHeaders = {}) {
  res.writeHead(status, {
    ...securityHeaders(contentType),
    'Content-Length': body.length,
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        const error = new Error('Request body is too large.');
        error.statusCode = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) {
    const error = new Error('Content-Type must be application/json.');
    error.statusCode = 415;
    throw error;
  }
  const body = await readBody(req, MAX_JSON_BYTES);
  try {
    return JSON.parse(body.toString('utf8') || '{}');
  } catch {
    const error = new Error('Request body must be valid JSON.');
    error.statusCode = 400;
    throw error;
  }
}

function publicConversation(record) {
  if (!record) return null;
  return {
    id: record.id,
    text: record.text,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    error: record.error || '',
    replyReady: Boolean(record.replyBuffer),
    replyMime: record.replyMime || '',
  };
}

function mobileHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="theme-color" content="#ffffff">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <meta name="apple-mobile-web-app-title" content="Jasper Home">
  <title>Home Voice</title>
  <link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
  <link rel="icon" href="/icon.svg" type="image/svg+xml">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">
  <style>
    :root{font-family:ui-rounded,"SF Pro Rounded","SF Pro Display",-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#0b2a5b;background:#fff;font-synthesis:none}
    *{box-sizing:border-box}body{margin:0;min-height:100vh;background:linear-gradient(180deg,#f7fbff 0,#fff 28%);padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}button,textarea,input{font:inherit}button{cursor:pointer}
    .shell{width:min(100%,520px);min-height:100vh;margin:0 auto;padding:26px 20px 34px;display:flex;flex-direction:column}.brand{display:flex;align-items:center;justify-content:space-between;gap:16px}.brand h1{font-size:32px;line-height:1.05;margin:0;letter-spacing:-.03em}.mark{width:42px;height:42px;border-radius:50%;background:#1769e0;display:grid;place-items:center;box-shadow:0 8px 24px rgba(23,105,224,.2)}.mark:after{content:"";width:15px;height:15px;border:3px solid #fff;border-radius:50%;box-shadow:0 0 0 5px rgba(255,255,255,.22)}
    .status{display:flex;align-items:center;gap:8px;color:#16784a;font-weight:700;margin-top:13px}.dot{width:10px;height:10px;border-radius:50%;background:#24b26b;box-shadow:0 0 0 5px rgba(36,178,107,.12)}
    .panel{margin-top:32px}.panel h2{font-size:23px;line-height:1.2;margin:0 0 14px;letter-spacing:-.02em}.hint{color:#59708f;line-height:1.5;margin:0 0 20px}.pair{padding:24px;border:1px solid #c9dcf5;border-radius:22px;background:#fff;box-shadow:0 18px 50px rgba(33,87,148,.1)}.pair input{width:100%;height:64px;border:1.5px solid #aac8ee;border-radius:16px;text-align:center;letter-spacing:.25em;font-size:28px;font-weight:800;color:#0b2a5b;outline:none}.pair input:focus,textarea:focus{border-color:#1769e0;box-shadow:0 0 0 4px rgba(23,105,224,.1)}
    textarea{width:100%;min-height:178px;resize:vertical;border:1.5px solid #aac8ee;border-radius:20px;padding:18px;font-size:18px;line-height:1.45;color:#142d52;outline:none;background:#fff}textarea::placeholder{color:#8a9ab0}.primary{width:100%;min-height:64px;border:0;border-radius:999px;margin-top:16px;padding:14px 22px;background:#ff624f;color:white;font-size:18px;font-weight:800;box-shadow:0 13px 28px rgba(255,98,79,.24);transition:transform .16s ease,opacity .16s ease}.primary:active{transform:scale(.985)}.primary:disabled{opacity:.48;cursor:not-allowed;box-shadow:none}
    .conversation{margin-top:38px}.conversation h3{font-size:18px;margin:0 0 14px}.bubble{border-radius:18px;padding:15px 17px;border:1px solid #c8def6;background:#edf7ff;color:#18375f;line-height:1.45}.bubble .meta{display:flex;justify-content:space-between;color:#1769e0;font-size:13px;font-weight:800;margin-bottom:7px}.reply{margin-top:12px;border-color:#ffd0c7;background:#fff8f5}.reply .meta{color:#e8523f}.reply audio{width:100%;height:42px}.waiting{display:flex;align-items:center;gap:10px;color:#59708f;font-weight:700}.pulse{width:12px;height:12px;border-radius:50%;background:#1769e0;animation:pulse 1.4s ease-out infinite}@keyframes pulse{0%{box-shadow:0 0 0 0 rgba(23,105,224,.35)}100%{box-shadow:0 0 0 13px rgba(23,105,224,0)}}
    .install{margin-top:24px;padding:18px;border:1px solid #c9dcf5;border-radius:18px;background:#edf7ff;color:#18375f}.install strong{display:block;font-size:17px;margin-bottom:5px}.install p{margin:0;color:#59708f;line-height:1.45}.install button{margin-top:13px;border:0;border-radius:999px;background:#1769e0;color:#fff;padding:11px 16px;font-size:15px;font-weight:800}.install-steps{margin-top:12px!important;color:#18375f!important;font-weight:650}.notice{min-height:24px;margin-top:12px;color:#b53b2c;font-weight:700}.privacy{margin-top:auto;padding-top:34px;text-align:center;color:#71849d;font-size:13px;line-height:1.45}.hidden{display:none!important}@media(display-mode:standalone){.install{display:none!important}}@media(max-width:380px){.shell{padding-left:16px;padding-right:16px}.brand h1{font-size:29px}.panel{margin-top:26px}}
    @media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}.pulse{animation:none}.primary{transition:none}}
  </style>
</head>
<body>
  <main class="shell">
    <header><div class="brand"><h1>Home Voice</h1><div class="mark" aria-hidden="true"></div></div><div class="status"><span class="dot"></span><span id="connection">Connecting to the Mac</span></div></header>
    <section id="installPrompt" class="install hidden" aria-labelledby="installTitle"><strong id="installTitle">Put Jasper on your Home Screen</strong><p>Open Home Voice like a normal phone app whenever you need Jasper to speak at home.</p><button id="installButton" type="button">Install on this phone</button><p id="installSteps" class="install-steps hidden" role="status">On iPhone, tap Safari's Share button, choose Add to Home Screen, then tap Add.</p></section>
    <section id="pairView" class="panel hidden"><div class="pair"><h2>Pair with Jasper</h2><p class="hint">Enter the six-digit code shown by Jasper on the Mac.</p><form id="pairForm"><label for="pairCode" class="hidden">Pairing code</label><input id="pairCode" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000"><button class="primary" type="submit">Connect to the Mac</button></form><div id="pairNotice" class="notice" role="status"></div></div></section>
    <section id="sendView" class="panel hidden"><h2>What would you like to say?</h2><form id="sendForm"><label for="message" class="hidden">Message for home</label><textarea id="message" maxlength="500" placeholder="Dinner is ready in five minutes..."></textarea><button id="sendButton" class="primary" type="submit">Speak on the Mac</button></form><div id="sendNotice" class="notice" role="status"></div><div id="conversation" class="conversation hidden"><h3>Recent conversation</h3><div class="bubble"><div class="meta"><span>You</span><span id="sentTime"></span></div><div id="sentText"></div></div><div class="bubble reply"><div class="meta"><span>Reply from home</span><span id="replyTime"></span></div><div id="replyContent" class="waiting"><span class="pulse"></span><span id="replyStatus">Waiting for Jasper</span></div></div></div></section>
    <p class="privacy">Private session. Messages and replies are removed automatically and are not added to Jasper memory.</p>
  </main>
  <script src="/app.js" defer></script>
</body>
</html>`;
}

function mobileScript() {
  return `(() => {
  const byId = id => document.getElementById(id);
  const pairView = byId('pairView');
  const sendView = byId('sendView');
  const pairForm = byId('pairForm');
  const sendForm = byId('sendForm');
  const sendButton = byId('sendButton');
  const conversation = byId('conversation');
  const installPrompt = byId('installPrompt');
  const installButton = byId('installButton');
  const installSteps = byId('installSteps');
  let currentId = '';
  let pollTimer = null;
  let deferredInstallPrompt = null;

  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

  function updateInstallPrompt() {
    installPrompt.classList.toggle('hidden', isStandalone());
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredInstallPrompt = event;
    updateInstallPrompt();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installPrompt.classList.add('hidden');
  });

  installButton.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      await deferredInstallPrompt.prompt();
      deferredInstallPrompt = null;
      return;
    }
    installSteps.classList.remove('hidden');
  });

  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'include',
      cache: 'no-store',
      ...options,
      headers: { 'X-Jasper-Intercom': '1', ...(options.headers || {}) },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.message || 'The Mac could not complete that request.');
    return payload;
  }

  function setPaired(paired) {
    pairView.classList.toggle('hidden', paired);
    sendView.classList.toggle('hidden', !paired);
    byId('connection').textContent = paired ? 'Connected to the Mac' : 'Pairing required';
  }

  function timeLabel(value) {
    if (!value) return '';
    return new Date(value).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function renderConversation(item) {
    if (!item) { conversation.classList.add('hidden'); currentId = ''; sendButton.disabled = false; return; }
    currentId = item.id;
    conversation.classList.remove('hidden');
    byId('sentText').textContent = item.text;
    byId('sentTime').textContent = timeLabel(item.createdAt);
    byId('replyTime').textContent = item.replyReady ? timeLabel(item.updatedAt) : '';
    const reply = byId('replyContent');
    sendButton.disabled = ['queued','speaking','listening'].includes(item.status);
    if (item.replyReady) {
      reply.className = '';
      reply.innerHTML = '';
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = '/api/reply/' + encodeURIComponent(item.id) + '?v=' + encodeURIComponent(item.updatedAt);
      reply.appendChild(audio);
      return;
    }
    reply.className = 'waiting';
    const labels = { queued: 'Waiting for Jasper', speaking: 'Jasper is speaking', listening: 'Listening for a reply', error: item.error || 'Reply was not captured' };
    reply.innerHTML = '<span class="pulse"></span><span></span>';
    reply.lastElementChild.textContent = labels[item.status] || 'Waiting for home';
    if (item.status === 'error') reply.firstElementChild.classList.add('hidden');
  }

  async function refresh() {
    try {
      const state = await api('/api/session');
      setPaired(state.paired);
      renderConversation(state.conversation);
      byId('sendNotice').textContent = '';
    } catch (error) {
      byId('connection').textContent = 'Mac temporarily unreachable';
      byId('sendNotice').textContent = error.message;
    }
  }

  pairForm.addEventListener('submit', async event => {
    event.preventDefault();
    byId('pairNotice').textContent = '';
    try {
      await api('/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: byId('pairCode').value }) });
      byId('pairCode').value = '';
      await refresh();
    } catch (error) { byId('pairNotice').textContent = error.message; }
  });

  sendForm.addEventListener('submit', async event => {
    event.preventDefault();
    const message = byId('message').value.trim();
    if (!message) { byId('sendNotice').textContent = 'Type or dictate a message first.'; return; }
    sendButton.disabled = true;
    byId('sendNotice').textContent = '';
    try {
      const result = await api('/api/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message, clientMessageId: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) }) });
      byId('message').value = '';
      renderConversation(result.conversation);
    } catch (error) { byId('sendNotice').textContent = error.message; sendButton.disabled = false; }
  });

  updateInstallPrompt();
  refresh();
  pollTimer = setInterval(refresh, 1400);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/service-worker.js').catch(() => {});
})();`;
}

function iconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" fill="#1769e0"/><circle cx="64" cy="64" r="22" fill="none" stroke="#fff" stroke-width="9"/><circle cx="64" cy="64" r="38" fill="none" stroke="#fff" stroke-opacity=".28" stroke-width="8"/></svg>`;
}

function serviceWorkerScript() {
  return `self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));`;
}

export function createHomeIntercomGateway({
  host = DEFAULT_HOST,
  port = Number(process.env.JASPER_HOME_INTERCOM_PORT || DEFAULT_PORT),
  allowedOrigins = [],
  now = () => Date.now(),
  onLog = () => {},
} = {}) {
  const browserOrigins = new Set(allowedOrigins.map(origin => String(origin || '').trim()).filter(Boolean));
  const sessions = new Map();
  const conversations = new Map();
  const dedupe = new Map();
  const rateBuckets = new Map();
  const listenerToken = randomToken(36);
  let pairingCode = randomPairingCode();
  let pairingCodeHash = hash(pairingCode);
  let pairingExpiresAt = now() + PAIRING_TTL_MS;
  let currentPort = port;
  let server = null;
  let stopping = false;
  let stopPromise = null;
  let cleanupTimer = null;

  const localBaseUrl = () => `http://${host}:${currentPort}`;

  function rotatePairingCode() {
    pairingCode = randomPairingCode();
    pairingCodeHash = hash(pairingCode);
    pairingExpiresAt = now() + PAIRING_TTL_MS;
    return pairingCode;
  }

  function ensureFreshPairingCode() {
    if (pairingExpiresAt <= now()) rotatePairingCode();
  }

  function hitRateLimit(key, limit, windowMs) {
    const current = now();
    const entries = (rateBuckets.get(key) || []).filter(value => current - value < windowMs);
    if (entries.length >= limit) {
      rateBuckets.set(key, entries);
      return true;
    }
    entries.push(current);
    rateBuckets.set(key, entries);
    return false;
  }

  function validOrigin(req) {
    const origin = String(req.headers.origin || '').trim();
    const hostHeader = String(req.headers['x-forwarded-host'] || req.headers.host || '').trim();
    if (!origin || !hostHeader) return false;
    try {
      return new URL(origin).host === hostHeader;
    } catch {
      return false;
    }
  }

  function authenticatedSession(req) {
    const token = parseCookies(req)[SESSION_COOKIE] || '';
    if (!token) return null;
    const tokenHash = hash(token);
    for (const session of sessions.values()) {
      if (session.expiresAt <= now()) continue;
      if (!safeEqual(session.tokenHash, tokenHash)) continue;
      session.lastSeenAt = now();
      return session;
    }
    return null;
  }

  function latestConversation(sessionId) {
    return [...conversations.values()]
      .filter(record => record.sessionId === sessionId)
      .sort((a, b) => b.createdAtMs - a.createdAtMs)[0] || null;
  }

  function updateConversation(id, updates) {
    const record = conversations.get(id);
    if (!record) return null;
    Object.assign(record, updates, { updatedAt: nowIso(now), updatedAtMs: now() });
    return record;
  }

  function internalAuthorized(req) {
    if (hasForwardedHeaders(req)) return false;
    const provided = String(req.headers['x-jasper-intercom-listener'] || '');
    return provided && safeEqual(provided, listenerToken);
  }

  function cleanup() {
    const current = now();
    for (const [id, session] of sessions) {
      if (session.expiresAt <= current) sessions.delete(id);
    }
    for (const [id, record] of conversations) {
      if (current - record.updatedAtMs > CONVERSATION_TTL_MS) conversations.delete(id);
    }
    for (const [key, id] of dedupe) {
      if (!conversations.has(id)) dedupe.delete(key);
    }
    for (const [key, entries] of rateBuckets) {
      const live = entries.filter(value => current - value < PAIR_ATTEMPT_WINDOW_MS);
      if (live.length) rateBuckets.set(key, live);
      else rateBuckets.delete(key);
    }
  }

  async function handleRequest(req, res) {
    const requestOrigin = String(req.headers.origin || '').trim();
    const originAllowed = !requestOrigin || browserOrigins.has(requestOrigin);
    const corsHeaders = requestOrigin && originAllowed
      ? { 'Access-Control-Allow-Origin': requestOrigin, Vary: 'Origin' }
      : {};
    if (stopping) { sendJson(res, 503, { ok: false, message: 'Jasper is restarting. Send the message again after it restarts.' }, corsHeaders); return; }
    const url = new URL(req.url || '/', localBaseUrl());
    const path = url.pathname;

    if (req.method === 'GET' && path === '/') {
      sendText(res, 200, mobileHtml(), 'text/html; charset=utf-8');
      return;
    }
    if (req.method === 'GET' && path === '/app.js') {
      sendText(res, 200, mobileScript(), 'text/javascript; charset=utf-8');
      return;
    }
    if (req.method === 'GET' && path === '/icon.svg') {
      sendText(res, 200, iconSvg(), 'image/svg+xml; charset=utf-8');
      return;
    }
    if (req.method === 'GET' && path === '/apple-touch-icon.png') {
      sendBuffer(res, 200, APP_ICON_180, 'image/png');
      return;
    }
    if (req.method === 'GET' && path === '/icons/jasper-home-192.png') {
      sendBuffer(res, 200, APP_ICON_192, 'image/png');
      return;
    }
    if (req.method === 'GET' && path === '/icons/jasper-home-512.png') {
      sendBuffer(res, 200, APP_ICON_512, 'image/png');
      return;
    }
    if (req.method === 'GET' && path === '/service-worker.js') {
      sendText(res, 200, serviceWorkerScript(), 'text/javascript; charset=utf-8', { 'Service-Worker-Allowed': '/' });
      return;
    }
    if (req.method === 'GET' && path === '/manifest.webmanifest') {
      sendText(res, 200, JSON.stringify({
        id: '/',
        name: 'Jasper Home',
        short_name: 'Jasper',
        description: 'Send a message from your phone for Jasper to speak on your Mac and hear the reply from home.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#ffffff',
        icons: [
          { src: '/icons/jasper-home-192.png', sizes: '192x192', type: 'image/png', purpose: 'any maskable' },
          { src: '/icons/jasper-home-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
        ],
      }), 'application/manifest+json; charset=utf-8');
      return;
    }
    if (req.method === 'GET' && path === '/health') {
      sendJson(res, 200, { ok: true, service: 'Jasper Home Intercom', pairedSessions: sessions.size });
      return;
    }
    if (req.method === 'GET' && path === '/local/status') {
      // Local only: tunnelled requests carry forwarded headers, and a
      // DNS-rebinding page carries its own host name instead of a loopback one.
      if (hasForwardedHeaders(req) || !isLoopbackHostRequest(req)) {
        sendJson(res, 404, { ok: false, message: 'Not found.' });
        return;
      }
      ensureFreshPairingCode();
      sendJson(res, 200, {
        ok: true,
        service: 'Jasper Home Intercom',
        localUrl: localBaseUrl(),
        pairingCode,
        pairingExpiresAt: new Date(pairingExpiresAt).toISOString(),
        sessions: sessions.size,
        conversations: conversations.size,
      });
      return;
    }
    if (req.method === 'GET' && path === '/api/session') {
      const session = authenticatedSession(req);
      sendJson(res, 200, {
        ok: true,
        paired: Boolean(session),
        conversation: session ? publicConversation(latestConversation(session.id)) : null,
      });
      return;
    }
    if (req.method === 'POST' && path === '/api/pair') {
      if (!validOrigin(req) || req.headers['x-jasper-intercom'] !== '1') {
        sendJson(res, 403, { ok: false, message: 'Pairing request was not accepted.' });
        return;
      }
      const ip = requestIp(req);
      const ipLimited = hitRateLimit(`pair:${ip}`, PAIR_ATTEMPT_LIMIT, PAIR_ATTEMPT_WINDOW_MS);
      const globallyLimited = hitRateLimit('pair:global', PAIR_GLOBAL_ATTEMPT_LIMIT, PAIR_ATTEMPT_WINDOW_MS);
      if (ipLimited || globallyLimited) {
        sendJson(res, 429, { ok: false, message: 'Too many pairing attempts. Wait fifteen minutes and try again.' }, { 'Retry-After': '900' });
        return;
      }
      ensureFreshPairingCode();
      const payload = await readJson(req);
      if (stopping) { sendJson(res, 503, { ok: false, message: 'Jasper is restarting. Nothing was queued.' }, corsHeaders); return; }
      const supplied = normalizeText(payload.code, 12).replace(/\D/g, '');
      if (pairingExpiresAt <= now() || !/^\d{6}$/.test(supplied) || !safeEqual(hash(supplied), pairingCodeHash)) {
        sendJson(res, 401, { ok: false, message: 'That pairing code is incorrect or expired.' });
        return;
      }
      const token = randomToken(36);
      const session = {
        id: `home_session_${randomToken(12)}`,
        tokenHash: hash(token),
        createdAt: now(),
        lastSeenAt: now(),
        expiresAt: now() + SESSION_TTL_MS,
      };
      sessions.set(session.id, session);
      rotatePairingCode();
      sendJson(res, 200, { ok: true, paired: true }, {
        'Set-Cookie': `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
      });
      return;
    }
    if (req.method === 'POST' && path === '/api/messages') {
      if (!validOrigin(req) || req.headers['x-jasper-intercom'] !== '1') {
        sendJson(res, 403, { ok: false, message: 'Message request was not accepted.' });
        return;
      }
      const session = authenticatedSession(req);
      if (!session) {
        sendJson(res, 401, { ok: false, message: 'Pair with Jasper again before sending a message.' });
        return;
      }
      if (hitRateLimit(`message:${session.id}`, MESSAGE_LIMIT, MESSAGE_WINDOW_MS)) {
        sendJson(res, 429, { ok: false, message: 'Too many messages were sent. Wait a few minutes and try again.' }, { 'Retry-After': '300' });
        return;
      }
      const payload = await readJson(req);
      if (stopping) { sendJson(res, 503, { ok: false, message: 'Jasper is restarting. Nothing was queued.' }, corsHeaders); return; }
      const text = normalizeText(payload.message);
      if (!text) {
        sendJson(res, 400, { ok: false, message: 'Type or dictate a message first.' });
        return;
      }
      if (String(payload.message || '').trim().length > MAX_MESSAGE_CHARS) {
        sendJson(res, 400, { ok: false, message: `Messages must be ${MAX_MESSAGE_CHARS} characters or fewer.` });
        return;
      }
      const clientMessageId = normalizeText(payload.clientMessageId, 100);
      const dedupeKey = clientMessageId ? `${session.id}:${clientMessageId}` : '';
      if (dedupeKey && dedupe.has(dedupeKey)) {
        const existing = conversations.get(dedupe.get(dedupeKey));
        sendJson(res, 200, { ok: true, deduped: true, conversation: publicConversation(existing) });
        return;
      }
      const active = [...conversations.values()].find(record => record.sessionId === session.id && ACTIVE_STATUSES.has(record.status));
      if (active) {
        sendJson(res, 409, { ok: false, message: 'Jasper is still handling the previous message.', conversation: publicConversation(active) });
        return;
      }
      const createdAtMs = now();
      const record = {
        id: `home_message_${randomToken(12)}`,
        sessionId: session.id,
        text,
        status: 'queued',
        error: '',
        replyBuffer: null,
        replyMime: '',
        createdAt: new Date(createdAtMs).toISOString(),
        createdAtMs,
        updatedAt: new Date(createdAtMs).toISOString(),
        updatedAtMs: createdAtMs,
      };
      conversations.set(record.id, record);
      if (dedupeKey) dedupe.set(dedupeKey, record.id);
      onLog(`Home Intercom: message ${record.id} queued.`, 'SYSTEM');
      sendJson(res, 201, { ok: true, deduped: false, conversation: publicConversation(record) });
      return;
    }
    if (req.method === 'GET' && path.startsWith('/api/reply/')) {
      const session = authenticatedSession(req);
      if (!session) {
        sendJson(res, 401, { ok: false, message: 'Pairing is required.' });
        return;
      }
      const id = decodeURIComponent(path.slice('/api/reply/'.length));
      const record = conversations.get(id);
      if (!record || record.sessionId !== session.id || !record.replyBuffer) {
        sendJson(res, 404, { ok: false, message: 'Reply audio was not found.' });
        return;
      }
      res.writeHead(200, {
        ...securityHeaders(record.replyMime || 'audio/webm'),
        'Content-Length': record.replyBuffer.length,
        'Content-Disposition': 'inline',
      });
      res.end(record.replyBuffer);
      return;
    }
    if (path.startsWith('/internal/')) {
      if (req.method === 'OPTIONS') {
        if (hasForwardedHeaders(req) || !requestOrigin || !originAllowed) {
          sendJson(res, 404, { ok: false, message: 'Not found.' });
          return;
        }
        res.writeHead(204, {
          ...securityHeaders('text/plain; charset=utf-8'),
          ...corsHeaders,
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'Content-Type, X-Jasper-Intercom-Listener',
          'Access-Control-Max-Age': '600',
        });
        res.end();
        return;
      }
      if (!originAllowed) {
        sendJson(res, 404, { ok: false, message: 'Not found.' });
        return;
      }
      if (!internalAuthorized(req)) {
        sendJson(res, 404, { ok: false, message: 'Not found.' }, corsHeaders);
        return;
      }
      const match = path.match(/^\/internal\/conversations\/([^/]+)\/(listening|reply|error)$/);
      if (!match || req.method !== 'POST') {
        sendJson(res, 404, { ok: false, message: 'Not found.' }, corsHeaders);
        return;
      }
      const [, id, action] = match;
      const record = conversations.get(id);
      if (!record) {
        sendJson(res, 404, { ok: false, message: 'Conversation was not found.' }, corsHeaders);
        return;
      }
      if (action === 'listening') {
        updateConversation(id, { status: 'listening', error: '' });
        sendJson(res, 200, { ok: true, conversation: publicConversation(record) }, corsHeaders);
        return;
      }
      if (action === 'error') {
        const payload = await readJson(req);
        if (stopping) { sendJson(res, 503, { ok: false, message: 'Jasper is restarting. Nothing was queued.' }, corsHeaders); return; }
        updateConversation(id, { status: 'error', error: normalizeText(payload.message, 180) || 'No reply was captured.' });
        sendJson(res, 200, { ok: true, conversation: publicConversation(record) }, corsHeaders);
        return;
      }
      const mime = normalizeText(req.headers['content-type'], 100).toLowerCase();
      if (!AUDIO_TYPES.has(mime)) {
        sendJson(res, 415, { ok: false, message: 'Unsupported reply audio format.' }, corsHeaders);
        return;
      }
      const audio = await readBody(req, MAX_AUDIO_BYTES);
      if (audio.length < 256) {
        sendJson(res, 400, { ok: false, message: 'Reply audio was empty.' }, corsHeaders);
        return;
      }
      updateConversation(id, { status: 'reply_ready', error: '', replyBuffer: audio, replyMime: mime });
      onLog(`Home Intercom: reply ${id} ready (${audio.length} bytes).`, 'SYSTEM');
      sendJson(res, 200, { ok: true, conversation: publicConversation(record) }, corsHeaders);
      return;
    }

    sendJson(res, 404, { ok: false, message: 'Not found.' });
  }

  function claimMessage() {
    const record = [...conversations.values()]
      .filter(item => item.status === 'queued')
      .sort((a, b) => a.createdAtMs - b.createdAtMs)[0];
    if (!record) return { ok: true, message: 'No Home Intercom messages are waiting.', notifications: [] };
    updateConversation(record.id, { status: 'speaking', error: '' });
    return {
      ok: true,
      message: 'Claimed one Home Intercom message.',
      notifications: [{
        id: record.id,
        type: 'home_intercom',
        source: 'home-intercom',
        title: 'Home Intercom',
        message: record.text,
        spokenText: `Message from your phone: ${record.text} You can reply now.`,
        priority: 'time_sensitive',
        status: 'announcing',
        metadata: {
          homeIntercomId: record.id,
          homeIntercomGatewayUrl: localBaseUrl(),
          homeIntercomListenerToken: listenerToken,
        },
      }],
    };
  }

  function publicStatus() {
    const counts = {};
    for (const record of conversations.values()) counts[record.status] = (counts[record.status] || 0) + 1;
    return {
      ok: Boolean(server?.listening),
      host,
      port: currentPort,
      localUrl: localBaseUrl(),
      sessions: sessions.size,
      conversations: conversations.size,
      counts,
    };
  }

  let startTask = null;
  function start() {
    if (stopping) return Promise.resolve(publicStatus());
    if (startTask) return startTask;
    startTask = startGateway().finally(() => { startTask = null; });
    return startTask;
  }
  async function startGateway() {
    if (stopping) return publicStatus();
    if (server?.listening) return publicStatus();
    const startingServer = http.createServer((req, res) => {
      handleRequest(req, res).catch(error => {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        sendJson(res, error?.statusCode || 500, { ok: false, message: error?.statusCode ? error.message : 'Home Intercom request failed.' });
      });
    });
    server = startingServer;
    await new Promise((resolve, reject) => {
      startingServer.once('error', reject);
      startingServer.listen(port, host, () => {
        startingServer.off('error', reject);
        const address = startingServer.address();
        if (address && typeof address === 'object') currentPort = address.port;
        resolve();
      });
    });
    if (stopping) {
      if (startingServer.listening) await new Promise(resolve => startingServer.close(resolve));
      if (server === startingServer) server = null;
      return publicStatus();
    }
    cleanupTimer = setInterval(cleanup, 60_000);
    cleanupTimer.unref?.();
    onLog(`Jasper Home Intercom listening on ${localBaseUrl()}.`, 'SYSTEM');
    return publicStatus();
  }

  function stop() {
    stopping = true;
    if (stopPromise) return stopPromise;
    // Closing during DNS/listen setup can cancel its callback. Let the captured
    // startup finish and close its own socket before completing the stop.
    stopPromise = (async () => {
      await startTask?.catch(() => undefined);
      if (cleanupTimer) clearInterval(cleanupTimer);
      cleanupTimer = null;
      const closingServer = server;
      if (closingServer) {
        const grace = setTimeout(() => closingServer.closeAllConnections?.(), 1000);
        try { await new Promise(resolve => closingServer.close(resolve)); } finally { clearTimeout(grace); }
        if (server === closingServer) server = null;
      }
      sessions.clear(); conversations.clear(); dedupe.clear(); rateBuckets.clear();
    })();
    return stopPromise;
  }

  return {
    start,
    stop,
    claimMessage,
    publicStatus,
    rotatePairingCode,
    getLocalPairing: () => {
      ensureFreshPairingCode();
      return { code: pairingCode, expiresAt: new Date(pairingExpiresAt).toISOString(), localUrl: localBaseUrl() };
    },
  };
}
