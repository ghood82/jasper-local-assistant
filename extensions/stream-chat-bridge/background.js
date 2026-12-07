const PROTOCOL = 'jasper-stream-bridge.v1';
let socket, selected, reconnect;
let sequence = Date.now() * 1000;
let lastAck = 0;
let buffer = [];
let connectionStatus = 'Not paired';
const ports = new Map();
const ready = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const isOptions = sender => sender.url === chrome.runtime.getURL('options.html');
const platformFor = url => {
  const parsed = new URL(url);
  if (parsed.origin === 'https://www.youtube.com' && parsed.pathname === '/live_chat') return 'youtube';
  if (parsed.origin === 'https://www.tiktok.com' && /^\/@[^/]+\/live\/?$/.test(parsed.pathname)) return 'tiktok';
  return null;
};
const send = frame => {
  const data = JSON.stringify(frame);
  if (new TextEncoder().encode(data).length > 2048) return false;
  if (socket?.readyState === WebSocket.OPEN) socket.send(data);
  return true;
};
function disconnect(reason = 'Tab not selected') {
  clearTimeout(reconnect);
  selected?.port.postMessage({ type: 'stop' });
  selected = null;
  buffer = [];
  const previous = socket;
  socket = null;
  previous?.close();
  connectionStatus = reason;
}
async function connect() {
  if (!selected) return;
  await ready;
  const { token, agentUrl } = await chrome.storage.local.get(['token', 'agentUrl']);
  if (!token || !agentUrl) return disconnect('Not paired');
  const ws = new WebSocket(`${agentUrl.replace('http:', 'ws:')}/stream/bridge`, [PROTOCOL, `token.${token}`]);
  socket = ws;
  ws.onopen = () => {
    if (socket !== ws || !selected) return ws.close();
    connectionStatus = 'Connected (experimental; permission unverified)';
    send({ type: 'hello', extensionId: chrome.runtime.id, ...selected.hello, lastAckSeq: lastAck });
    for (const frame of buffer) send(frame);
  };
  ws.onmessage = event => {
    if (socket !== ws || !selected) return;
    let frame;
    try { frame = JSON.parse(event.data); } catch { return disconnect('Invalid bridge response'); }
    if (frame.type === 'ack' && Number.isSafeInteger(frame.seq)) {
      lastAck = Math.max(lastAck, frame.seq);
      sequence = Math.max(sequence, lastAck);
      buffer = buffer.filter(item => item.event.seq > lastAck);
    } else if (frame.type === 'send' || frame.type === 'stop') selected.port.postMessage(frame);
    else disconnect('Invalid bridge command');
  };
  ws.onclose = event => {
    if (socket !== ws || !selected) return;
    selected.port.postMessage({ type: 'stop' });
    connectionStatus = 'Agent offline; outputs stopped';
    if ([1003, 1007, 1008, 1009, 4001, 4003].includes(event.code)) return disconnect('Bridge revoked or refused; pair/select again');
    reconnect = setTimeout(connect, 1000);
  };
  ws.onerror = () => { connectionStatus = 'Agent unavailable'; };
}
chrome.runtime.onConnect.addListener(port => {
  const sender = port.sender;
  if (port.name !== 'jasper-chat' || !sender?.tab || sender.frameId !== 0 || !platformFor(sender.url)) return port.disconnect();
  ports.set(sender.tab.id, port);
  port.onDisconnect.addListener(() => {
    if (ports.get(sender.tab.id) === port) ports.delete(sender.tab.id);
    if (selected?.port === port) disconnect('Selected tab closed or navigated; select it again');
  });
  port.onMessage.addListener(frame => {
    if (selected?.port !== port) return;
    if (frame.type === 'hello') {
      selected.hello = frame.hello;
      connect();
    } else if (frame.type === 'event') {
      const outgoing = { type: 'event', event: { ...frame.event, seq: ++sequence } };
      if (buffer.length >= 500 || !send(outgoing)) return disconnect('Chat buffer full or message too large; select again');
      buffer.push(outgoing);
    } else if (['capabilities', 'destination_changed', 'account', 'send_result'].includes(frame.type)) {
      if (frame.type === 'destination_changed') selected.hello.destination = frame.destination;
      if (frame.type === 'account') selected.hello.account = frame.label;
      if (frame.type === 'capabilities') selected.hello.capabilities = { status: frame.status, missing: frame.missing };
      send(frame);
    }
  });
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (!isOptions(sender)) return;
  (async () => {
    await ready;
    if (message.action === 'status') {
      const tabs = await chrome.tabs.query({ url: ['https://www.youtube.com/live_chat*', 'https://www.tiktok.com/@*/live*'] });
      return { ok: true, status: connectionStatus, selectedTab: selected?.tabId, tabs: tabs.filter(tab => ports.has(tab.id)).map(tab => ({ id: tab.id, title: tab.title, url: tab.url })) };
    }
    if (message.action === 'pair') {
      const url = new URL(message.agentUrl);
      if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Use an http://127.0.0.1:port agent address');
      const response = await fetch(`${url.origin}/stream/bridge/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: message.code }) });
      const paired = await response.json();
      if (!paired.ok) throw new Error(paired.error || 'Pairing failed');
      disconnect('Paired; select a dedicated chat tab');
      await chrome.storage.local.set({ token: paired.token, agentUrl: url.origin });
      return { ok: true };
    }
    if (message.action === 'select') {
      if (message.riskAck !== true) throw new Error('Acknowledge experimental, permission-unverified operation first');
      const port = ports.get(message.tabId);
      if (!port) throw new Error('Open a supported dedicated chat tab first');
      disconnect();
      selected = { port, tabId: message.tabId };
      port.postMessage({ type: 'attach' });
      return { ok: true };
    }
    if (message.action === 'disconnect') { disconnect(); return { ok: true }; }
    throw new Error('Unknown operation');
  })().then(respond, error => respond({ ok: false, error: error.message }));
  return true;
});
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
