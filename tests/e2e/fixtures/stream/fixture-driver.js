(() => {
  const youtube = location.hostname === 'www.youtube.com';
  const list = document.querySelector(youtube ? '#items' : '[data-e2e="chat-list"]');
  let next = 0;
  const fixture = window.fixture = { sends: [], inputEvents: [], echo: true };
  fixture.append = ({ id = `msg-${++next}`, author = `Viewer ${next}`, authorId = null, text = 'What game is next?', role = '', recycle = false, self = false } = {}) => {
    const row = recycle && list.lastElementChild ? list.lastElementChild : document.createElement(youtube ? (role === 'paid' ? 'yt-live-chat-paid-message-renderer' : 'yt-live-chat-text-message-renderer') : 'div');
    row.replaceChildren();
    if (youtube) row.id = id || ''; else { row.dataset.e2e = 'chat-message'; if (id) row.dataset.messageId = id; else delete row.dataset.messageId; }
    row.setAttribute('author-type', role);
    row.toggleAttribute('is-self', self);
    if (authorId) row.dataset.authorId = authorId; else delete row.dataset.authorId;
    for (const [name, value] of [['author', author], ['text', text]]) {
      const span = document.createElement('span');
      if (youtube) span.id = name === 'author' ? 'author-name' : 'message'; else span.dataset.e2e = name === 'author' ? 'message-owner-name' : 'chat-message-text';
      span.textContent = value;
      row.append(span);
    }
    if (!row.isConnected) list.append(row);
  };
  fixture.account = label => { document.querySelector(youtube ? 'yt-live-chat-message-input-renderer #author-name' : '[data-e2e="chat-input-account"]').textContent = label; };
  fixture.navigate = () => { history.pushState({}, '', youtube ? '/live_chat?v=other-fixture' : '/@other-fixture/live'); dispatchEvent(new PopStateEvent('popstate')); };
  fixture.removeComposer = () => document.querySelector(youtube ? '#input' : 'textarea').remove();
  fixture.block = () => { const node = document.createElement('div'); node.id = 'captcha'; node.dataset.e2e = 'captcha'; node.textContent = 'Verification required'; document.body.append(node); };
  fixture.unsupported = () => { list.remove(); fixture.removeComposer(); };
  document.addEventListener('input', event => fixture.inputEvents.push(event.target.value ?? event.target.textContent));
  document.querySelector('button').onclick = () => {
    const input = document.querySelector(youtube ? '#input' : 'textarea');
    const text = input.value ?? input.textContent;
    fixture.sends.push(text);
    document.querySelector('#send-count').textContent = String(fixture.sends.length);
    if (fixture.echo) fixture.append({ id: `own-${fixture.sends.length}`, author: document.querySelector(youtube ? 'yt-live-chat-message-input-renderer #author-name' : '[data-e2e="chat-input-account"]').textContent, text, self: true });
    if ('value' in input) input.value = ''; else input.textContent = '';
  };
})();
