import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { validateChatEvent } from './chatEvent.mjs';

export const STREAM_BRIDGE_EXTENSION_ID = 'kbnhbfddjdkjjdmdnlkdoahdfchggdod';
export const STREAM_BRIDGE_PATH = '/stream/bridge';
export const STREAM_BRIDGE_PAIR_PATH = '/stream/bridge/pair';
export const STREAM_BRIDGE_PROTOCOL = 'jasper-stream-bridge.v1';
export const MAX_FRAME_BYTES = 2048;
export const PAIRING_TTL_MS = 5 * 60_000;
export const BRIDGE_PLATFORMS = Object.freeze(['youtube', 'tiktok']);

const MAX_PAIR_ATTEMPTS = 5;
const MAX_PAIR_BODY_BYTES = 512;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const TOKEN_PROTOCOL_PREFIX = 'token.';
const CLOSE = Object.freeze({ unsupported: 1003, invalid: 1007, policy: 1008, tooBig: 1009, replaced: 4001, revoked: 4003 });

const hash = value => crypto.createHash('sha256').update(String(value)).digest();
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const hasExactKeys = (value, required, optional = []) => isPlainObject(value)
  && required.every(key => key in value)
  && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const shortString = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const nullableString = (value, max) => value === null || shortString(value, max);
const validCapabilities = value => hasExactKeys(value, ['status', 'missing'])
  && (value.status === 'ok' || value.status === 'unsupported')
  && Array.isArray(value.missing) && value.missing.length <= 20 && value.missing.every(item => shortString(item, 60));

const FRAME_SCHEMAS = {
  hello: frame => hasExactKeys(frame, ['type', 'extensionId', 'platform', 'destination', 'capabilities', 'lastAckSeq', 'account', 'selectorsVersion'])
    && shortString(frame.extensionId, 64) && BRIDGE_PLATFORMS.includes(frame.platform) && nullableString(frame.destination, 200)
    && validCapabilities(frame.capabilities) && Number.isSafeInteger(frame.lastAckSeq) && frame.lastAckSeq >= 0
    && nullableString(frame.account, 200) && shortString(frame.selectorsVersion, 40),
  event: frame => hasExactKeys(frame, ['type', 'event']) && isPlainObject(frame.event),
  capabilities: frame => hasExactKeys(frame, ['type', 'status', 'missing']) && validCapabilities({ status: frame.status, missing: frame.missing }),
  destination_changed: frame => hasExactKeys(frame, ['type', 'destination']) && nullableString(frame.destination, 200),
  account: frame => hasExactKeys(frame, ['type', 'label']) && nullableString(frame.label, 200),
  send_result: frame => hasExactKeys(frame, ['type', 'draftId', 'outcome'], ['reason'])
    && shortString(frame.draftId, 64) && ['confirmed', 'unconfirmed', 'failed'].includes(frame.outcome)
    && (frame.reason === undefined || /^[a-z_]{1,40}$/.test(frame.reason)),
};

function loadState(statePath) {
  const empty = { tokenHash: null, extensionId: null, platformAcks: { youtube: false, tiktok: false } };
  if (!statePath) return empty;
  try {
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const acks = isPlainObject(saved?.platformAcks) ? saved.platformAcks : {};
    return {
      tokenHash: typeof saved?.tokenHash === 'string' && /^[0-9a-f]{64}$/.test(saved.tokenHash) ? saved.tokenHash : null,
      extensionId: typeof saved?.extensionId === 'string' ? saved.extensionId : null,
      platformAcks: { youtube: acks.youtube === true, tiktok: acks.tiktok === true },
    };
  } catch {
    return empty;
  }
}

async function writeStateAtomic(statePath, state) {
  await fsp.mkdir(path.dirname(statePath), { recursive: true, mode: 0o700 });
  const temp = `${statePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(temp, `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`, { mode: 0o600 });
    await fsp.rename(temp, statePath);
  } catch (error) {
    await fsp.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

function randomCode() {
  let code = '';
  for (let index = 0; index < 8; index += 1) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

const normalizeCode = value => (typeof value === 'string' ? value.toUpperCase().replace(/[\s-]/g, '') : '');

function offeredToken(req) {
  const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map(item => item.trim());
  if (!offered.includes(STREAM_BRIDGE_PROTOCOL)) return null;
  const tokens = offered.filter(item => item.startsWith(TOKEN_PROTOCOL_PREFIX));
  return tokens.length === 1 ? tokens[0].slice(TOKEN_PROTOCOL_PREFIX.length) : null;
}

function refuseUpgrade(socket, status, text) {
  try {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } finally {
    socket.destroy();
  }
}

function readSmallBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('too_large'), { code: 'too_large' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createStreamBridge({ extensionId = STREAM_BRIDGE_EXTENSION_ID, statePath = '', hostPolicy, now = Date.now, writeState = writeStateAtomic } = {}) {
  const extensionOrigin = `chrome-extension://${extensionId}`;
  const saved = loadState(statePath);
  const state = {
    tokenHash: saved.extensionId === extensionId ? saved.tokenHash : null,
    platformAcks: saved.platformAcks,
  };
  let pairing = null;
  let current = null;
  let tab = null;
  let confirmed = null;
  let lastSeq = 0;
  let lastCapabilities = '';
  let cohost = null;
  let closed = false;
  const counts = { unconfirmedEvents: 0, wrongStreamEvents: 0, replayedEvents: 0 };
  const listeners = new Set();
  let persistQueue = Promise.resolve();
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
    handleProtocols: protocols => (protocols.has(STREAM_BRIDGE_PROTOCOL) ? STREAM_BRIDGE_PROTOCOL : false),
  });

  const changed = reason => {
    for (const listener of [...listeners]) {
      try {
        listener(reason);
      } catch {
        continue;
      }
    }
  };

  function persist() {
    if (!statePath) return Promise.resolve(true);
    const snapshot = { tokenHash: state.tokenHash, extensionId: state.tokenHash ? extensionId : null, platformAcks: { ...state.platformAcks } };
    const next = persistQueue.then(() => writeState(statePath, snapshot)).then(() => true, () => false);
    persistQueue = next;
    return next;
  }

  function activePairing() {
    if (pairing && now() >= pairing.expiresAt) pairing = null;
    return pairing;
  }

  function sendFrame(connection, frame) {
    const text = JSON.stringify(frame);
    if (Buffer.byteLength(text) > MAX_FRAME_BYTES) throw new Error('frame_too_large');
    connection.ws.send(text);
  }

  function closeConnection(connection, code, reason) {
    if (connection.closing) return;
    connection.closing = true;
    try {
      connection.ws.close(code, reason);
    } catch {
      connection.ws.terminate();
    }
  }

  function dropCurrent(connection) {
    if (current !== connection) return;
    current = null;
    cohost?.detach({ reason: 'bridge_disconnected' });
    changed('disconnected');
  }

  function handleHello(connection, frame) {
    if (frame.extensionId !== extensionId) return closeConnection(connection, CLOSE.policy, 'wrong extension');
    connection.helloed = true;
    if (frame.lastAckSeq > lastSeq) lastSeq = frame.lastAckSeq;
    tab = { platform: frame.platform, fingerprint: frame.destination, selectorsVersion: frame.selectorsVersion };
    if (!confirmed || confirmed.platform !== frame.platform || confirmed.fingerprint !== frame.destination) confirmed = null;
    lastCapabilities = JSON.stringify(frame.capabilities);
    cohost?.attach({ platform: frame.platform, destination: frame.destination, account: frame.account, capabilities: frame.capabilities });
    connection.sendEpoch = crypto.randomUUID();
    sendFrame(connection, { type: 'stop', sendEpoch: connection.sendEpoch });
    sendFrame(connection, { type: 'ack', seq: lastSeq });
    changed('hello');
  }

  function handleEvent(connection, frame) {
    const checked = validateChatEvent(frame.event);
    if (!checked.ok) return closeConnection(connection, CLOSE.invalid, 'invalid event');
    const seq = checked.event.seq;
    if (seq <= lastSeq) {
      counts.replayedEvents += 1;
      return sendFrame(connection, { type: 'ack', seq: lastSeq });
    }
    lastSeq = seq;
    const { event } = checked;
    if (!tab || event.platform !== tab.platform || event.streamId !== `${tab.platform}:${tab.fingerprint}`) counts.wrongStreamEvents += 1;
    else if (!confirmed) counts.unconfirmedEvents += 1;
    else cohost?.ingest(event);
    sendFrame(connection, { type: 'ack', seq: lastSeq });
  }

  const handlers = {
    hello: handleHello,
    event: handleEvent,
    capabilities(connection, frame) {
      const next = JSON.stringify({ status: frame.status, missing: frame.missing });
      if (next === lastCapabilities) return;
      lastCapabilities = next;
      cohost?.capabilitiesChanged({ status: frame.status, missing: frame.missing });
      changed('capabilities');
    },
    destination_changed(connection, frame) {
      if (tab && tab.fingerprint === frame.destination) return;
      tab = { ...tab, fingerprint: frame.destination };
      confirmed = null;
      cohost?.destinationChanged({ destination: frame.destination });
      changed('destination');
    },
    account(connection, frame) {
      cohost?.accountChanged({ label: frame.label });
    },
    send_result(connection, frame) {
      cohost?.sendResult({ draftId: frame.draftId, outcome: frame.outcome, reason: frame.reason });
    },
  };

  function handleFrame(connection, data, isBinary) {
    if (connection.closing || current !== connection) return;
    if (isBinary) return closeConnection(connection, CLOSE.unsupported, 'text frames only');
    if (data.length > MAX_FRAME_BYTES) return closeConnection(connection, CLOSE.tooBig, 'frame too large');
    let frame;
    try {
      frame = JSON.parse(data.toString('utf8'));
    } catch {
      return closeConnection(connection, CLOSE.invalid, 'invalid json');
    }
    const type = isPlainObject(frame) && typeof frame.type === 'string' ? frame.type : '';
    if (!Object.hasOwn(FRAME_SCHEMAS, type)) return closeConnection(connection, CLOSE.policy, 'unknown command');
    if (!FRAME_SCHEMAS[type](frame)) return closeConnection(connection, CLOSE.invalid, 'invalid frame');
    if ((type === 'hello') === connection.helloed) return closeConnection(connection, CLOSE.policy, 'hello must come first, once');
    try {
      handlers[type](connection, frame);
    } catch {
      closeConnection(connection, CLOSE.policy, 'bridge error');
    }
  }

  function tokenMatches(token) {
    if (!state.tokenHash || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
    return crypto.timingSafeEqual(hash(token), Buffer.from(state.tokenHash, 'hex'));
  }

  const transport = Object.freeze({
    send(command) {
      const connection = current;
      if (!connection?.helloed || connection.closing) throw new Error('extension_not_connected');
      if (command?.type === 'stop') {
        connection.sendEpoch = crypto.randomUUID();
        return sendFrame(connection, { type: 'stop', sendEpoch: connection.sendEpoch });
      }
      if (command?.type !== 'send') throw new Error('command_not_allowed');
      const { draftId, text, expectedDestination, expectedAccount } = command;
      return sendFrame(connection, { type: 'send', draftId, text, expectedDestination, expectedAccount, sendEpoch: connection.sendEpoch });
    },
  });

  return Object.freeze({
    transport,
    bindCohost(instance) {
      cohost = instance;
    },

    ownsUpgrade(req) {
      return String(req.url || '').split('?')[0] === STREAM_BRIDGE_PATH;
    },

    handleUpgrade(req, socket, head) {
      if (String(req.url || '').split('?')[0] !== STREAM_BRIDGE_PATH) return false;
      if (closed) {
        socket.destroy();
        return true;
      }
      if (hostPolicy && !hostPolicy.allowsRequest(req)) {
        refuseUpgrade(socket, 421, 'Misdirected Request');
        return true;
      }
      if (req.headers.origin !== extensionOrigin) {
        refuseUpgrade(socket, 403, 'Forbidden');
        return true;
      }
      if (!tokenMatches(offeredToken(req))) {
        refuseUpgrade(socket, 401, 'Unauthorized');
        return true;
      }
      wss.handleUpgrade(req, socket, head, ws => {
        const previous = current;
        if (previous) dropCurrent(previous);
        const connection = { ws, helloed: false, closing: false };
        current = connection;
        if (previous) closeConnection(previous, CLOSE.replaced, 'replaced');
        ws.on('message', (data, isBinary) => handleFrame(connection, data, isBinary));
        ws.on('error', () => closeConnection(connection, CLOSE.tooBig, 'frame too large'));
        ws.on('close', () => dropCurrent(connection));
      });
      return true;
    },

    async handlePair(req, res) {
      const reply = (status, payload) => {
        res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(payload));
      };
      if (req.method !== 'POST') return reply(405, { ok: false, error: 'method_not_allowed' });
      if (req.headers.origin !== extensionOrigin) return reply(403, { ok: false, error: 'origin_not_allowed' });
      let body;
      try {
        body = JSON.parse(await readSmallBody(req, MAX_PAIR_BODY_BYTES));
      } catch {
        return reply(400, { ok: false, error: 'invalid_request' });
      }
      const active = activePairing();
      if (!active) return reply(400, { ok: false, error: 'pairing_invalid' });
      const code = normalizeCode(body?.code);
      if (!/^[A-Z2-9]{8}$/.test(code) || !crypto.timingSafeEqual(hash(code), active.codeHash)) {
        active.attempts += 1;
        if (active.attempts >= MAX_PAIR_ATTEMPTS) pairing = null;
        changed('pairing');
        return reply(400, { ok: false, error: 'pairing_invalid' });
      }
      pairing = null;
      const token = crypto.randomBytes(32).toString('base64url');
      state.tokenHash = hash(token).toString('hex');
      if (current) closeConnection(current, CLOSE.replaced, 'paired again');
      const persisted = await persist();
      changed('paired');
      return reply(200, { ok: true, token, persisted });
    },

    createPairingCode() {
      const code = randomCode();
      pairing = { codeHash: hash(normalizeCode(code)), expiresAt: now() + PAIRING_TTL_MS, attempts: 0 };
      changed('pairing');
      return { ok: true, code, expiresAt: pairing.expiresAt };
    },

    async revoke() {
      pairing = null;
      state.tokenHash = null;
      confirmed = null;
      tab = null;
      if (current) {
        const connection = current;
        closeConnection(connection, CLOSE.revoked, 'revoked');
        dropCurrent(connection);
      }
      let persisted = await persist();
      if (!persisted && statePath) {
        persisted = await fsp.rm(statePath, { force: true }).then(() => true, () => false);
      }
      changed('revoked');
      return persisted ? { ok: true, persisted } : { ok: false, error: 'revocation_not_persisted', persisted };
    },

    confirmDestination(fingerprint) {
      if (!current?.helloed || !tab) return { ok: false, error: 'extension_not_connected' };
      if (typeof fingerprint !== 'string' || fingerprint !== tab.fingerprint) return { ok: false, error: 'destination_mismatch' };
      if (!state.platformAcks[tab.platform]) return { ok: false, error: 'platform_ack_required' };
      confirmed = { platform: tab.platform, fingerprint };
      changed('confirmed');
      return { ok: true };
    },

    async acknowledgePlatform(platform) {
      if (!BRIDGE_PLATFORMS.includes(platform)) return { ok: false, error: 'invalid_platform' };
      state.platformAcks[platform] = true;
      const persisted = await persist();
      changed('acknowledged');
      return { ok: true, platformAcks: { ...state.platformAcks }, persisted };
    },

    destinationConfirmed() {
      return Boolean(confirmed && current?.helloed && tab && confirmed.fingerprint === tab.fingerprint && confirmed.platform === tab.platform);
    },

    status() {
      const active = activePairing();
      return {
        extensionId,
        paired: Boolean(state.tokenHash),
        pairing: active ? { expiresAt: active.expiresAt } : null,
        extensionConnected: Boolean(current?.helloed),
        destination: tab ? { platform: tab.platform, fingerprint: tab.fingerprint, confirmed: Boolean(confirmed && confirmed.platform === tab.platform && confirmed.fingerprint === tab.fingerprint) } : null,
        selectorsVersion: tab?.selectorsVersion ?? null,
        platformAcks: { ...state.platformAcks },
        connector: { experimental: true, permission: 'unverified' },
        counts: { ...counts },
      };
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close() {
      closed = true;
      if (current) closeConnection(current, 1001, 'agent stopping');
      for (const client of wss.clients) client.terminate();
      wss.close();
    },
  });
}
