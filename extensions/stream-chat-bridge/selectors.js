globalThis.JasperChatSelectors = Object.freeze({
  version: '2026-10-09.experimental.1',
  youtube: {
    list: 'yt-live-chat-item-list-renderer #items',
    row: 'yt-live-chat-text-message-renderer, yt-live-chat-paid-message-renderer',
    author: '#author-name', text: '#message', time: '#timestamp',
    account: 'yt-live-chat-message-input-renderer #author-name',
    composer: 'yt-live-chat-message-input-renderer #input[contenteditable], yt-live-chat-message-input-renderer textarea',
    send: 'yt-live-chat-message-input-renderer #send-button button',
    blocking: 'yt-live-chat-restricted-participation-renderer, #captcha, [data-chat-disabled], [data-rate-limit]',
  },
  tiktok: {
    list: '[data-e2e="chat-list"]', row: '[data-e2e="chat-message"]',
    author: '[data-e2e="message-owner-name"]', text: '[data-e2e="chat-message-text"]', time: 'time',
    account: '[data-e2e="chat-input-account"]',
    composer: '[data-e2e="chat-message-input"][contenteditable], textarea[data-e2e="chat-message-input"]',
    send: 'button[data-e2e="chat-message-send"]',
    blocking: '[data-e2e="captcha"], [data-e2e="chat-disabled"], [data-e2e="rate-limit"]',
  },
});
