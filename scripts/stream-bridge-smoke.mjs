import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import * as dashboardAuthority from '../server/security/dashboardAuthority.mjs';
import { createHostPolicy } from '../server/security/hostPolicy.mjs';
import { MODEL_COMPONENT_IDS } from '../server/ai/modelRouter.mjs';
import {
  createStreamBridge, MAX_FRAME_BYTES, PAIRING_TTL_MS, STREAM_BRIDGE_EXTENSION_ID, STREAM_BRIDGE_PAIR_PATH, STREAM_BRIDGE_PROTOCOL,
} from '../server/streamCohost/bridge.mjs';
import { createStreamCohostService, STREAM_CHAT_COMPONENT } from '../server/streamCohost/routes.mjs';

const failures = [];
let checks = 0;
async function check(name, run) {
  checks += 1;
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}: ${String(error?.message || error).split('\n')[0]}`);
  }
}

const EXTENSION_ORIGIN = `chrome-extension://${STREAM_BRIDGE_EXTENSION_ID}`;
const DASHBOARD_ORIGIN = 'http://127.0.0.1:3001';
const FINGERPRINT = 'www.youtube.com/live_chat?v=fixture01';
const STREAM_ID = `youtube:${FINGERPRINT}`;
const dashboardSecret = crypto.randomBytes(32).toString('base64url');
dashboardAuthority.setDashboardCapability(dashboardSecret);
const DASHBOARD_HEADER = dashboardSecret;
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-stream-bridge-'));
const statePath = path.join(root, 'stream-cohost', 'bridge.json');
const waitFor = async (predicate, label, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

const modelCalls = [];
let kill = false;
function startService() {
  const service = createStreamCohostService({
    killSwitch: { isActive: () => kill },
    completeText: async request => {
      modelCalls.push(request);
      if (request.system.startsWith('You check one live stream chat comment')) return { text: 'SAFE' };
      return { text: 'Great question! The next game starts after this round.' };
    },
    statePath,
    hostPolicy: createHostPolicy(),
    allowedOrigins: new Set([DASHBOARD_ORIGIN]),
    isDashboardRequest: dashboardAuthority.isDashboardRequest,
  });
  const server = http.createServer(async (req, res) => {
    if (!(await service.handleRequest(req, res))) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"ok":false}');
    }
  });
  server.on('upgrade', (req, socket, head) => {
    if (!service.handleUpgrade(req, socket, head)) socket.destroy();
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ service, server, port: server.address().port })));
}

let { service, server, port } = await startService();

async function request(method, pathname, { body, headers = {} } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method, headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { http: response.status, ...(text ? JSON.parse(text) : {}) };
}
const control = (action, args = {}, headers = { Origin: DASHBOARD_ORIGIN, 'X-Jasper-Dashboard': DASHBOARD_HEADER }) => request('POST', '/stream/control', { body: { action, ...args }, headers });
const pair = (code, origin = EXTENSION_ORIGIN) => request('POST', '/stream/bridge/pair', { body: { code }, headers: { Origin: origin } });

function openSocket(protocols, { origin = EXTENSION_ORIGIN, headers } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/stream/bridge`, protocols, { origin, headers });
  const frames = [];
  const closedEvent = new Promise(resolve => ws.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
  const closed = () => Promise.race([closedEvent, new Promise(resolve => setTimeout(() => resolve({ code: 'still open after 3s' }), 3000).unref())]);
  const opened = new Promise(resolve => {
    ws.once('open', () => resolve({ ok: true }));
    ws.once('unexpected-response', (_req, res) => resolve({ ok: false, status: res.statusCode }));
    ws.once('error', error => resolve({ ok: false, error: error.message }));
  });
  ws.on('message', data => frames.push(JSON.parse(data.toString())));
  return { ws, frames, closed, opened, send: frame => ws.send(typeof frame === 'string' ? frame : JSON.stringify(frame)) };
}
const hello = (overrides = {}) => ({
  type: 'hello', extensionId: STREAM_BRIDGE_EXTENSION_ID, platform: 'youtube', destination: FINGERPRINT,
  capabilities: { status: 'ok', missing: [] }, lastAckSeq: 0, account: 'Host Channel', selectorsVersion: 'test-1', ...overrides,
});
const chatEvent = (seq, n, text = `What game is next, number ${n}?`) => ({
  v: 1, seq, streamId: STREAM_ID, platform: 'youtube', id: `youtube:msg-${n}`, idKind: 'native', authorId: `name:viewer${n}`,
  displayName: `Viewer ${n}`, text, observedAt: new Date().toISOString(), roles: [], self: false, backfill: false,
});
async function connectExtension(token, helloFrame = hello()) {
  const client = openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token}`]);
  assert.deepEqual(await client.opened, { ok: true }, 'the paired extension can open the bridge');
  client.send(helloFrame);
  await waitFor(() => client.frames.some(frame => frame.type === 'ack'), 'hello ack');
  return client;
}
const status = async () => (await request('GET', '/stream/status'));

let token = '';

await check('the bridge refuses every connection before pairing and the pairing code is one-time, pinned to the extension origin', async () => {
  assert.equal((await status()).bridge.paired, false);
  assert.equal((await openSocket([STREAM_BRIDGE_PROTOCOL, `token.${'a'.repeat(43)}`]).opened).status, 401, 'unpaired: no token is valid');
  assert.equal((await pair('AAAA-AAAA')).error, 'pairing_invalid', 'no code exists yet');
  const issued = await control('pair');
  assert.equal(issued.http, 200);
  assert.match(issued.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
  assert.ok(issued.expiresAt - Date.now() <= PAIRING_TTL_MS && issued.expiresAt - Date.now() > PAIRING_TTL_MS - 5000, 'the code lasts five minutes');
  assert.equal(JSON.stringify(await status()).includes(issued.code), false, 'status never shows the code');
  assert.equal(issued.bridge.pairing.expiresAt, issued.expiresAt);
  assert.equal((await pair(issued.code, DASHBOARD_ORIGIN)).http, 403, 'the dashboard origin cannot redeem the code');
  assert.equal((await pair(issued.code, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop')).http, 403, 'another extension cannot redeem the code');
  const paired = await pair(issued.code.toLowerCase().replace('-', ' '));
  assert.equal(paired.http, 200, JSON.stringify(paired));
  assert.match(paired.token, /^[A-Za-z0-9_-]{43}$/);
  token = paired.token;
  assert.equal((await pair(issued.code)).error, 'pairing_invalid', 'the code works once');
  const saved = JSON.parse(await fs.readFile(statePath, 'utf8'));
  assert.equal(saved.extensionId, STREAM_BRIDGE_EXTENSION_ID);
  assert.equal(JSON.stringify(saved).includes(token), false, 'only a hash of the token is stored');
  assert.equal(saved.tokenHash, crypto.createHash('sha256').update(token).digest('hex'));
});

await check('five wrong codes burn the pairing code, and an expired code never pairs', async () => {
  const issued = await control('pair');
  for (let attempt = 0; attempt < 5; attempt += 1) assert.equal((await pair('ZZZZ-ZZZZ')).error, 'pairing_invalid');
  assert.equal((await pair(issued.code)).error, 'pairing_invalid', 'the right code is dead after five misses');
  assert.equal((await status()).bridge.pairing, null);

  let at = Date.now();
  const bridge = createStreamBridge({ now: () => at });
  const pairServer = http.createServer((req, res) => bridge.handlePair(req, res));
  await new Promise(resolve => pairServer.listen(0, '127.0.0.1', resolve));
  const redeem = async code => (await fetch(`http://127.0.0.1:${pairServer.address().port}${STREAM_BRIDGE_PAIR_PATH}`, {
    method: 'POST', headers: { Origin: EXTENSION_ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ code }),
  })).json();
  try {
    const late = bridge.createPairingCode();
    at += PAIRING_TTL_MS;
    assert.equal((await redeem(late.code)).error, 'pairing_invalid', 'five minutes later the code is gone');
    assert.equal(bridge.status().pairing, null);
    const fresh = bridge.createPairingCode();
    at += PAIRING_TTL_MS - 1;
    assert.equal((await redeem(fresh.code)).ok, true, 'positive control: just inside five minutes it pairs');
  } finally {
    bridge.close();
    await new Promise(resolve => pairServer.close(resolve));
  }
});

await check('the token opens only the bridge route, only from the pinned extension origin and a loopback Host', async () => {
  const wrongOrigin = await openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token}`], { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' }).opened;
  assert.equal(wrongOrigin.status, 403);
  assert.equal((await openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token}`], { origin: DASHBOARD_ORIGIN }).opened).status, 403);
  assert.equal((await openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token[0] === 'A' ? 'B' : 'A'}${token.slice(1)}`]).opened).status, 401);
  assert.equal((await openSocket([STREAM_BRIDGE_PROTOCOL]).opened).status, 401, 'no token');
  assert.equal((await openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token}`], { headers: { Host: 'rebind.example:80' } }).opened).status, 421);
  for (const headers of [
    { Origin: EXTENSION_ORIGIN, Authorization: `Bearer ${token}` },
    { Origin: DASHBOARD_ORIGIN, Authorization: `Bearer ${token}`, 'Sec-WebSocket-Protocol': `token.${token}` },
  ]) {
    assert.equal((await control('stop_all', {}, headers)).http, 403, 'the bridge token is not a dashboard credential');
  }
  const positive = await openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token}`]).opened;
  assert.deepEqual(positive, { ok: true }, 'positive control: the right token and origin connect');
});

let client;
await check('hello attaches the stream, but no chat event is ingested until the host acknowledges the platform and confirms the destination', async () => {
  await waitFor(async () => !(await status()).bridge.extensionConnected, 'previous socket to close');
  client = await connectExtension(token);
  let snapshot = await status();
  assert.equal(snapshot.bridge.extensionConnected, true);
  assert.deepEqual(snapshot.bridge.destination, { platform: 'youtube', fingerprint: FINGERPRINT, confirmed: false });
  assert.deepEqual(snapshot.bridge.connector, { experimental: true, permission: 'unverified' });
  assert.equal(snapshot.status.connector.account, 'Host Channel');
  client.send({ type: 'event', event: chatEvent(1, 1) });
  await waitFor(() => client.frames.some(frame => frame.type === 'ack' && frame.seq === 1), 'ack 1');
  snapshot = await status();
  assert.equal(snapshot.status.counts.received, 0, 'unconfirmed destination: nothing ingested');
  assert.equal(snapshot.bridge.counts.unconfirmedEvents, 1);
  assert.equal((await control('text_mode', { mode: 'approve' })).error, 'destination_unconfirmed');
  assert.equal((await control('prepare_consent', { settings: {} })).error, 'destination_unconfirmed');
  assert.equal((await control('confirm_destination', { fingerprint: FINGERPRINT })).error, 'platform_ack_required');
  assert.equal((await control('acknowledge_platform', { platform: 'youtube' })).platformAcks.youtube, true);
  assert.equal((await control('confirm_destination', { fingerprint: 'www.youtube.com/live_chat?v=other' })).error, 'destination_mismatch');
  const confirmed = await control('confirm_destination', { fingerprint: FINGERPRINT });
  assert.equal(confirmed.bridge.destination.confirmed, true);
  client.send({ type: 'event', event: chatEvent(2, 2) });
  await waitFor(async () => (await status()).status.counts.received === 1, 'event 2 ingested (positive control)');
});

await check('the extension cannot drive anything but the closed command set; the agent sends only ack, send and stop', async () => {
  const { transport } = service.bridge;
  for (const command of [{ type: 'eval', code: '1' }, { type: 'navigate', url: 'https://example.com' }, { type: 'script' }, { type: 'open_url' }]) {
    assert.throws(() => transport.send(command), /command_not_allowed/);
  }
  transport.send({ type: 'stop' });
  await waitFor(() => client.frames.some(frame => frame.type === 'stop'), 'stop frame');
  assert.deepEqual([...new Set(client.frames.map(frame => frame.type))].sort(), ['ack', 'stop']);
});

for (const [label, frame, code] of [
  ['an oversized frame', JSON.stringify({ type: 'account', label: 'x'.repeat(MAX_FRAME_BYTES) }), 1009],
  ['an unknown command', { type: 'eval', code: 'alert(1)' }, 1008],
  ['a navigation command', { type: 'navigate', url: 'https://example.com' }, 1008],
  ['a frame failing the schema', { type: 'account', label: 7 }, 1007],
  ['an extra field', { type: 'account', label: 'Host Channel', script: 'x' }, 1007],
  ['an event failing chat event validation', { type: 'event', event: { ...chatEvent(50, 50), id: 'tiktok:wrong' } }, 1007],
  ['an invalid replayed event', { type: 'event', event: { ...chatEvent(1, 1), id: 'tiktok:wrong' } }, 1007],
  ['a second hello', hello(), 1008],
  ['invalid JSON', '{"type":', 1007],
]) {
  await check(`${label} closes the bridge connection and detaches the stream`, async () => {
    if (!client || client.ws.readyState !== WebSocket.OPEN) client = await connectExtension(token, hello({ lastAckSeq: 0 }));
    const before = await status();
    assert.equal(before.bridge.extensionConnected, true, 'positive control: connected before the bad frame');
    client.send(frame);
    const closed = await client.closed();
    assert.equal(closed.code, code);
    await waitFor(async () => !(await status()).bridge.extensionConnected, 'disconnect');
    assert.equal((await status()).status.connector.connected, false);
  });
}

await check('binary frames, events before hello and a hello for another extension id close the connection', async () => {
  for (const [send, code] of [
    [socket => socket.ws.send(Buffer.from('{"type":"account","label":"x"}')), 1003],
    [socket => socket.send({ type: 'event', event: chatEvent(60, 60) }), 1008],
    [socket => socket.send(hello({ extensionId: 'abcdefghijklmnopabcdefghijklmnop' })), 1008],
  ]) {
    const socket = openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token}`]);
    assert.deepEqual(await socket.opened, { ok: true });
    send(socket);
    assert.equal((await socket.closed()).code, code);
  }
});

await check('replay by sequence: after a reconnect, already-processed events are acknowledged and not ingested again', async () => {
  client = await connectExtension(token, hello({ lastAckSeq: 0 }));
  const ack = client.frames.find(frame => frame.type === 'ack');
  assert.ok(ack.seq >= 2, 'hello is answered with the last processed sequence');
  const received = (await status()).status.counts.received;
  client.send({ type: 'event', event: chatEvent(ack.seq + 1, 3) });
  client.send({ type: 'event', event: chatEvent(ack.seq + 2, 4) });
  await waitFor(async () => (await status()).status.counts.received === received + 2, 'two new events');
  client.ws.terminate();
  await waitFor(async () => !(await status()).bridge.extensionConnected, 'drop');
  client = await connectExtension(token, hello({ lastAckSeq: ack.seq + 1 }));
  assert.equal(client.frames.find(frame => frame.type === 'ack').seq, ack.seq + 2, 'the agent tells the extension what it already has');
  client.send({ type: 'event', event: chatEvent(ack.seq + 2, 4) });
  client.send({ type: 'event', event: chatEvent(ack.seq + 3, 5) });
  await waitFor(() => client.frames.some(frame => frame.type === 'ack' && frame.seq === ack.seq + 3), 'ack after replay');
  const snapshot = await status();
  assert.equal(snapshot.status.counts.received, received + 3, 'the replayed event is not ingested twice');
  assert.equal(snapshot.bridge.counts.replayedEvents, 1);
  assert.equal(snapshot.bridge.destination.confirmed, true, 'reconnecting to the same destination keeps the confirmation');
});

await check('/stream/control needs the dashboard origin and header; status and events are read-only', async () => {
  for (const headers of [{}, { Origin: DASHBOARD_ORIGIN }, { 'X-Jasper-Dashboard': DASHBOARD_HEADER }, { Origin: 'http://127.0.0.1:9999', 'X-Jasper-Dashboard': DASHBOARD_HEADER }]) {
    const refused = await control('speech', { on: true }, headers);
    assert.ok([403].includes(refused.http), `refused: ${JSON.stringify(headers)} -> ${refused.http}`);
  }
  assert.equal((await status()).status.speech.on, false);
  assert.equal((await request('POST', '/stream/status', { body: {}, headers: { Origin: DASHBOARD_ORIGIN } })).http, 405);
  assert.equal((await request('GET', '/stream/status', { headers: { Origin: 'http://evil.example' } })).http, 403);
  assert.equal((await control('launch_rocket')).error, 'unknown_action');
  assert.equal((await control('speech', { on: 'yes' })).error, 'invalid_request');
  assert.equal((await control('speech', { on: true, eval: 'x' })).error, 'invalid_request');
  const on = await control('speech', { on: true });
  assert.equal(on.http, 200);
  assert.equal(on.status.speech.on, true, 'positive control: the dashboard can change it');
  assert.equal((await control('speech', { on: false })).status.speech.on, false);
});

await check('Automatic is only reachable through prepare then commit consent from the dashboard', async () => {
  assert.equal((await control('text_mode', { mode: 'automatic' })).error, 'automatic_requires_consent');
  assert.equal((await control('text_mode', { mode: 'approve' })).status.textMode, 'approve');
  const prepared = await control('prepare_consent', { settings: { scope: 'text' } });
  assert.equal(prepared.http, 200, JSON.stringify(prepared.error));
  assert.equal(prepared.preview.destinationFingerprint, FINGERPRINT);
  assert.equal(prepared.preview.accountLabel, 'Host Channel');
  assert.equal((await control('commit_consent', { token: 'forged' })).error, 'consent_invalid');
  const committed = await control('commit_consent', { token: prepared.token });
  assert.equal(committed.status.textMode, 'automatic');
  await waitFor(() => client.frames.some(frame => frame.type === 'send'), 'an automatic send');
  const automatic = client.frames.find(frame => frame.type === 'send');
  assert.equal((await control('text_mode', { mode: 'approve' })).status.textMode, 'approve');
  client.send({ type: 'send_result', draftId: automatic.draftId, outcome: 'confirmed' });
  await waitFor(async () => (await status()).status.counts.sent === 1, 'automatic send confirmed');
});

await check('a host-selected comment is judged and drafted by the streamChat model with no tools, and the approved answer reaches the extension as a send', async () => {
  assert.ok(MODEL_COMPONENT_IDS.includes(STREAM_CHAT_COMPONENT), 'streamChat is a routable model component');
  const comment = (await status()).status.comments.find(item => item.status === 'candidate');
  modelCalls.length = 0;
  const selected = await control('select', { commentId: comment.id });
  assert.equal(selected.http, 200, selected.error);
  await waitFor(async () => (await status()).status.drafts.find(draft => draft.id === selected.draftId)?.state === 'awaiting_host', 'draft');
  assert.equal(modelCalls.length, 2);
  for (const call of modelCalls) {
    assert.deepEqual(Object.keys(call).sort(), ['maxTokens', 'prompt', 'system'], 'the routed call carries no tools and no images');
    assert.ok(call.prompt.includes(JSON.stringify(comment.text)), 'the comment is passed as quoted data');
  }
  assert.equal((await control('approve', { draftId: selected.draftId })).http, 200);
  await waitFor(() => client.frames.some(frame => frame.type === 'send' && frame.draftId === selected.draftId), 'send frame');
  const send = client.frames.find(frame => frame.type === 'send' && frame.draftId === selected.draftId);
  assert.deepEqual(Object.keys(send).sort(), ['draftId', 'expectedAccount', 'expectedDestination', 'sendEpoch', 'text', 'type']);
  assert.equal(send.sendEpoch, client.frames.filter(frame => frame.type === 'stop').at(-1).sendEpoch);
  assert.match(send.sendEpoch, /^[0-9a-f-]{36}$/);
  assert.equal(send.expectedDestination, FINGERPRINT);
  client.send({ type: 'send_result', draftId: selected.draftId, outcome: 'confirmed' });
  await waitFor(async () => (await status()).status.counts.sent === 2, 'sent');
});

await check('every snapshot is stamped with this runtime epoch and a revision that rises across status, control replies and events', async () => {
  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${port}/stream/events`, { headers: { Origin: DASHBOARD_ORIGIN }, signal: controller.signal });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const events = () => [...text.matchAll(/event: status\ndata: (.*)\n\n/g)].map(match => JSON.parse(match[1]));
  const readUntil = async predicate => {
    while (!events().some(predicate)) text += decoder.decode((await reader.read()).value, { stream: true });
    return events().find(predicate);
  };
  const opened = await readUntil(() => true);
  const before = await status();
  const changed = await control('speech', { on: true });
  assert.equal(changed.http, 200);
  const pushed = await readUntil(event => event.status.speech.on === true);
  const after = await status();
  controller.abort();
  assert.equal((await control('speech', { on: false })).status.speech.on, false);
  assert.match(opened.epoch, /^[0-9a-f-]{36}$/);
  const taken = [opened, before, changed, pushed, after];
  assert.deepEqual(taken.map(item => item.epoch), taken.map(() => opened.epoch), 'one runtime, one epoch');
  for (let index = 1; index < taken.length; index += 1) {
    assert.ok(Number.isSafeInteger(taken[index].revision) && taken[index].revision > taken[index - 1].revision, `revisions rise in the order snapshots were taken: ${taken.map(item => item.revision)}`);
  }
});

await check('server-sent events carry status updates and spoken answers, never raw comments', async () => {
  const controller = new AbortController();
  const response = await fetch(`http://127.0.0.1:${port}/stream/events`, { headers: { Origin: DASHBOARD_ORIGIN }, signal: controller.signal });
  assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  assert.equal(response.headers.get('access-control-allow-origin'), DASHBOARD_ORIGIN);
  const reader = response.body.getReader();
  let text = '';
  const readUntil = async pattern => {
    while (!pattern.test(text)) text += new TextDecoder().decode((await reader.read()).value);
  };
  await readUntil(/^event: status\ndata: /m);
  await control('speech', { on: true });
  client.send({ type: 'event', event: chatEvent(500, 500, 'How long is the stream tonight?') });
  await waitFor(async () => (await status()).status.comments.some(item => item.eventId === 'youtube:msg-500'), 'comment 500');
  const comment = (await status()).status.comments.find(item => item.eventId === 'youtube:msg-500');
  const selected = await control('select', { commentId: comment.id });
  await waitFor(async () => (await status()).status.drafts.find(draft => draft.id === selected.draftId)?.state === 'awaiting_host', 'draft');
  await control('text_mode', { mode: 'off' });
  await control('approve', { draftId: selected.draftId });
  await readUntil(/event: speak\ndata: .*\n\n/);
  const speak = JSON.parse(text.match(/event: speak\ndata: (.*)\n\n/)[1]);
  assert.equal(speak.item.text, 'Great question! The next game starts after this round.');
  assert.equal(JSON.stringify(speak).includes('How long is the stream'), false, 'the comment itself is never in a speech item');
  await control('stop_all');
  await readUntil(/event: speech_cancel\n/);
  controller.abort();
});

await check('the kill switch forces the stream off within a second and sends stop to the extension', async () => {
  await control('text_mode', { mode: 'approve' });
  await control('speech', { on: true });
  const stopsBefore = client.frames.filter(frame => frame.type === 'stop').length;
  kill = true;
  await waitFor(() => client.frames.filter(frame => frame.type === 'stop').length > stopsBefore, 'stop after kill switch', 2000);
  const snapshot = await status();
  assert.equal(snapshot.status.killSwitch, true);
  assert.equal(snapshot.status.textMode, 'off');
  assert.equal(snapshot.status.speech.on, false);
  assert.equal((await control('text_mode', { mode: 'approve' })).error, 'kill_switch_active');
  kill = false;
  assert.equal((await control('text_mode', { mode: 'approve' })).status.textMode, 'approve', 'positive control: after the switch is off the host can re-enable');
});

await check('a replacement socket also revokes Automatic even before the previous socket closes', async () => {
  const prepared = await control('prepare_consent', { settings: {} });
  assert.equal((await control('commit_consent', { token: prepared.token })).status.autopilot.active, true);
  client = await connectExtension(token, hello({ lastAckSeq: 500 }));
  assert.equal((await status()).status.autopilot.active, false, 'replacing a connection must stop the existing grant');
});

await check('pairing and platform acknowledgements survive an agent restart; a corrupt state file means unpaired', async () => {
  const old = await status();
  client.ws.terminate();
  service.close();
  await new Promise(resolve => server.close(resolve));
  ({ service, server, port } = await startService());
  const snapshot = await status();
  assert.notEqual(snapshot.epoch, old.epoch, 'a restarted agent is a new snapshot epoch');
  assert.ok(snapshot.revision < old.revision, 'and numbers its snapshots afresh');
  assert.equal(snapshot.bridge.paired, true);
  assert.equal(snapshot.bridge.platformAcks.youtube, true);
  assert.equal(snapshot.status.textMode, 'off', 'modes and grants are never restored');
  client = await connectExtension(token);
  assert.equal((await status()).bridge.destination.confirmed, false, 'a restarted agent asks for the destination again');
  client.ws.terminate();
  service.close();
  await new Promise(resolve => server.close(resolve));
  await fs.writeFile(statePath, '{not json');
  ({ service, server, port } = await startService());
  assert.equal((await status()).bridge.paired, false);
  assert.equal((await openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token}`]).opened).status, 401);
});

await check('revoking closes the live connection and the old token never connects again', async () => {
  const issued = await control('pair');
  token = (await pair(issued.code)).token;
  client = await connectExtension(token);
  const revoked = await control('revoke');
  assert.equal(revoked.bridge.paired, false);
  assert.equal((await client.closed()).code, 4003);
  assert.equal(revoked.status.connector.connected, false);
  assert.equal((await openSocket([STREAM_BRIDGE_PROTOCOL, `token.${token}`]).opened).status, 401);
});

await check('revocation invalidates the persisted credential even when atomic state replacement fails', async () => {
  await fs.writeFile(statePath, JSON.stringify({ tokenHash: crypto.createHash('sha256').update(token).digest('hex'), extensionId: STREAM_BRIDGE_EXTENSION_ID }));
  const broken = createStreamBridge({ statePath, writeState: async () => { throw new Error('rename failed'); } });
  assert.equal(broken.status().paired, true, 'positive control: the saved token loaded');
  await broken.revoke();
  broken.close();
  const restarted = createStreamBridge({ statePath });
  assert.equal(restarted.status().paired, false, 'the revoked token must not return on restart');
  restarted.close();
});

service.close();
await new Promise(resolve => server.close(resolve));
await fs.rm(root, { recursive: true, force: true });
console.log(`${checks - failures.length}/${checks} stream bridge checks passed`);
if (failures.length) process.exit(1);
process.exit(0);
