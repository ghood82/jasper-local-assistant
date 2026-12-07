globalThis.startJasperChatReader = platform => {
  const selectors = JasperChatSelectors[platform];
  const port = chrome.runtime.connect({ name: 'jasper-chat' });
  let active = false, observer, lastIdentity, pending, generation = 0, sendEpoch = null;
  const seen = new Set();
  const sentDrafts = new Set();
  const clean = (value, max = 500) => String(value || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  const text = (root, selector, max) => clean(root.querySelector(selector)?.textContent, max);
  const rowStamp = row => JSON.stringify([row.id, row.getAttribute('data-message-id'), row.textContent]);
  const destination = () => {
    const url = new URL(location.href);
    if (platform === 'youtube') return url.origin === 'https://www.youtube.com' && url.pathname === '/live_chat' && url.searchParams.get('v') ? `www.youtube.com/live_chat?v=${url.searchParams.get('v')}` : null;
    return url.origin === 'https://www.tiktok.com' && /^\/@[^/]+\/live\/?$/.test(url.pathname) ? `www.tiktok.com${url.pathname.replace(/\/$/, '')}` : null;
  };
  function identity() {
    const composer = document.querySelector(selectors.composer);
    const button = document.querySelector(selectors.send);
    const account = text(document, selectors.account, 80) || null;
    const fingerprint = destination();
    const missing = [];
    if (!document.querySelector(selectors.list)) missing.push('message_list');
    if (!composer || composer.disabled || composer.getAttribute('aria-disabled') === 'true' || !button || button.disabled) missing.push('composer');
    if (!account) missing.push('account');
    if (!fingerprint) missing.push('destination');
    if (document.querySelector(selectors.blocking)) missing.push('blocking_element');
    return { platform, destination: fingerprint, account, capabilities: { status: missing.length ? 'unsupported' : 'ok', missing }, selectorsVersion: JasperChatSelectors.version };
  }
  const post = frame => { try { port.postMessage(frame); } catch { active = false; observer?.disconnect(); } };
  function finish(outcome, reason) {
    if (!pending) return;
    const { draftId, timer } = pending;
    clearTimeout(timer);
    pending = null;
    post({ type: 'send_result', draftId, outcome, ...(reason ? { reason } : {}) });
  }
  function stop(epoch = null) { sendEpoch = epoch; generation += 1; finish('unconfirmed', 'stopped'); }
  function inspectIdentity() {
    const next = identity();
    if (lastIdentity) {
      if (next.destination !== lastIdentity.destination) { stop(); post({ type: 'destination_changed', destination: next.destination }); }
      if (next.account !== lastIdentity.account) { stop(); post({ type: 'account', label: next.account }); }
      if (JSON.stringify(next.capabilities) !== JSON.stringify(lastIdentity.capabilities)) {
        if (next.capabilities.status !== 'ok') stop();
        post({ type: 'capabilities', ...next.capabilities });
      }
    }
    lastIdentity = next;
    return next;
  }
  async function readRows(backfill = false) {
    if (!active) return;
    const current = inspectIdentity();
    const list = document.querySelector(selectors.list);
    if (!list || !current.destination) return;
    const thisGeneration = generation;
    for (const row of list.querySelectorAll(selectors.row)) {
      const displayName = text(row, selectors.author, 80);
      const message = text(row, selectors.text);
      if (!displayName || !message) continue;
      const authorId = clean(row.getAttribute('data-author-id'), 160) || `name:${displayName}`;
      const nativeId = clean(row.getAttribute('data-message-id') || row.id, 150);
      const time = row.querySelector(selectors.time);
      const platformTime = clean(time?.getAttribute('datetime') || time?.textContent, 64);
      const self = row.hasAttribute('is-self');
      const roles = ['host', 'moderator', 'member', 'paid'].filter(role => row.getAttribute('author-type') === role || row.hasAttribute(`is-${role}`));
      if (row.tagName === 'YT-LIVE-CHAT-PAID-MESSAGE-RENDERER' && !roles.includes('paid')) roles.push('paid');
      if (self) roles.push('self');
      const signature = JSON.stringify([platform, authorId, message, platformTime]);
      let id = `${platform}:${nativeId}`;
      if (!nativeId) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signature));
        id = `${platform}:fb:${Array.from(new Uint8Array(digest)).map(n => n.toString(16).padStart(2, '0')).join('').slice(0, 24)}`;
      }
      if (!active || generation !== thisGeneration) return;
      const key = `${current.destination}|${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (pending && pending.priorRows.get(row) !== rowStamp(row) && self && message === pending.text && current.account === pending.account && current.destination === pending.destination) finish('confirmed');
      if (seen.size > 2000) seen.delete(seen.values().next().value);
      post({ type: 'event', event: { v: 1, seq: 0, platform, streamId: `${platform}:${current.destination}`, id, idKind: nativeId ? 'native' : 'fallback', authorId, displayName, text: message, observedAt: new Date().toISOString(), ...(platformTime ? { platformTime } : {}), roles, self, backfill } });
    }
  }
  function send(command) {
    if (!active) return;
    const current = inspectIdentity();
    const fail = reason => post({ type: 'send_result', draftId: command.draftId, outcome: 'failed', reason });
    if (!sendEpoch || command.sendEpoch !== sendEpoch) return fail('stale_send');
    if (sentDrafts.has(command.draftId)) return fail('already_attempted');
    sentDrafts.add(command.draftId);
    if (pending) return fail('sender_busy');
    if (current.destination !== command.expectedDestination) return fail('destination_mismatch');
    if (current.account !== command.expectedAccount) return fail('account_mismatch');
    if (current.capabilities.missing.includes('blocking_element')) return fail('blocking_element');
    if (current.capabilities.status !== 'ok') return fail('composer_missing');
    if (typeof command.text !== 'string' || !command.text || command.text.length > 500) return fail('invalid_text');
    const composer = document.querySelector(selectors.composer);
    composer.focus();
    if (composer instanceof HTMLTextAreaElement) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(composer, command.text);
    } else composer.textContent = command.text;
    composer.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: command.text }));
    const finalCheck = identity();
    if (!sendEpoch || command.sendEpoch !== sendEpoch) return fail('stale_send');
    if (finalCheck.destination !== command.expectedDestination) return fail('destination_mismatch');
    if (finalCheck.account !== command.expectedAccount) return fail('account_mismatch');
    if (finalCheck.capabilities.status !== 'ok') return fail('composer_missing');
    pending = { draftId: command.draftId, text: command.text, account: current.account, destination: current.destination, priorRows: new Map([...document.querySelectorAll(selectors.row)].map(row => [row, rowStamp(row)])), timer: setTimeout(() => finish('unconfirmed', 'ack_timeout'), 8000) };
    document.querySelector(selectors.send).click();
  }
  port.onMessage.addListener(command => {
    if (command.type === 'attach') {
      stop();
      observer?.disconnect();
      active = true;
      lastIdentity = identity();
      post({ type: 'hello', hello: lastIdentity });
      readRows(true);
      observer = new MutationObserver(() => readRows());
      observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
    } else if (command.type === 'stop') stop(typeof command.sendEpoch === 'string' ? command.sendEpoch : null);
    else if (command.type === 'send') send(command);
  });
  addEventListener('popstate', () => { if (active) readRows(); });
  addEventListener('hashchange', () => { if (active) readRows(); });
  port.onDisconnect.addListener(() => { active = false; stop(); observer?.disconnect(); });
};
