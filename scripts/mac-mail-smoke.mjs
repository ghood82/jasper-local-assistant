// Jasper reads email from the Mac's own Mail app when no Gmail account is
// connected to it directly. This builds a small Mail index like the one Mail
// keeps on a Mac (with Node's built-in SQLite standing in for the sqlite3
// command) and checks the reader and the email store end to end.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createMacMailReader, emlxPartition, parseEmlx, parseMailboxUrl, parseMailQuery } from '../server/email/macMailReader.mjs';
import { createGmailEmailStore } from '../server/email/gmailConnector.mjs';

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(`ok - ${name}`);
  } catch (error) {
    console.error(`not ok - ${name}`);
    throw error;
  }
}

async function atomicWriteFile(filePath, contents, options = {}) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(tempPath, contents, options.mode ? { mode: options.mode } : undefined);
  await fs.rename(tempPath, filePath);
}

const NOW = Date.UTC(2026, 11, 7, 18, 0, 0);
const seconds = hoursAgo => Math.floor((NOW - hoursAgo * 3600 * 1000) / 1000);
const GMAIL = 'AAAA1111-2222-3333-4444-555566667777';
const ICLOUD = 'BBBB1111-2222-3333-4444-555566667777';

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-mac-mail-'));
const home = path.join(tmp, 'home');
const versionDir = path.join(home, 'Library', 'Mail', 'V10');
const indexPath = path.join(versionDir, 'MailData', 'Envelope Index');
await fs.mkdir(path.dirname(indexPath), { recursive: true });
// An older, empty Mail folder must not be picked over the newest one.
await fs.mkdir(path.join(home, 'Library', 'Mail', 'V9', 'MailData'), { recursive: true });

const db = new DatabaseSync(indexPath);
db.exec(`
  CREATE TABLE subjects (ROWID INTEGER PRIMARY KEY, subject TEXT);
  CREATE TABLE addresses (ROWID INTEGER PRIMARY KEY, address TEXT, comment TEXT);
  CREATE TABLE summaries (ROWID INTEGER PRIMARY KEY, summary TEXT);
  CREATE TABLE mailboxes (ROWID INTEGER PRIMARY KEY, url TEXT);
  CREATE TABLE recipients (ROWID INTEGER PRIMARY KEY, message INTEGER, address INTEGER, type INTEGER, position INTEGER);
  CREATE TABLE messages (ROWID INTEGER PRIMARY KEY, sender INTEGER, subject_prefix TEXT, subject INTEGER, summary INTEGER,
    date_received INTEGER, mailbox INTEGER, read INTEGER, flagged INTEGER, deleted INTEGER, conversation_id INTEGER,
    list_id_hash INTEGER, unsubscribe_type INTEGER);
`);
const insert = (table, row) => {
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(key => row[key]));
};
for (const [ROWID, url] of [
  [1, `imap://${GMAIL}/INBOX`],
  [2, `imap://${GMAIL}/%5BGmail%5D/Sent%20Mail`],
  [3, `imap://${GMAIL}/%5BGmail%5D/All%20Mail`],
  [4, `imap://${ICLOUD}/INBOX`],
  [5, 'local:///Drafts'],
]) insert('mailboxes', { ROWID, url });
for (const [ROWID, address, comment] of [
  [1, 'me@gmail.example', 'Me'],
  [2, 'pat@work.example', 'Pat Boss'],
  [3, 'client@clients.example', 'Casey Client'],
  [4, 'news@letters.example', 'Weekly Letter'],
  [5, 'friend@friends.example', 'Sam Friend'],
  [6, 'me@icloud.example', ''],
  [7, 'mum@family.example', 'Mum'],
]) insert('addresses', { ROWID, address, comment });
for (const [ROWID, subject] of [
  [1, 'Budget sign-off'], [2, 'Proposal'], [3, 'This week in letters'], [4, 'Thursday'], [5, 'Old thing'], [6, 'Removed'], [7, 'Sunday lunch'],
]) insert('subjects', { ROWID, subject });
for (const [ROWID, summary] of [
  [1, 'Could you approve the Q1 budget? We are blocked until then.'],
  [2, 'Here is the proposal we talked about.'],
  [3, 'Let me know what you think.'],
  [4, 'Ten links you will like. Unsubscribe any time.'],
  [5, 'Something from long ago.'],
  [7, 'Are you coming on Sunday?'],
]) insert('summaries', { ROWID, summary });
const message = row => insert('messages', { subject_prefix: '', read: 1, flagged: 0, deleted: 0, list_id_hash: 0, unsubscribe_type: 0, ...row });
message({ ROWID: 10, sender: 2, subject: 1, summary: 1, date_received: seconds(2), mailbox: 1, read: 0, conversation_id: 100 });
message({ ROWID: 20, sender: 3, subject: 2, summary: 2, date_received: seconds(5), mailbox: 1, conversation_id: 200 });
message({ ROWID: 21, sender: 1, subject_prefix: 'Re: ', subject: 2, summary: 3, date_received: seconds(3), mailbox: 2, conversation_id: 200 });
message({ ROWID: 30, sender: 4, subject: 3, summary: 4, date_received: seconds(6), mailbox: 1, conversation_id: 300, list_id_hash: 98765 });
// No preview line: the text comes from the message's own file.
message({ ROWID: 1234, sender: 5, subject: 4, summary: null, date_received: seconds(1), mailbox: 1, read: 0, conversation_id: 400 });
message({ ROWID: 40, sender: 2, subject: 5, summary: 5, date_received: seconds(24 * 10), mailbox: 1, conversation_id: 500 });
message({ ROWID: 41, sender: 2, subject: 6, summary: 5, date_received: seconds(4), mailbox: 1, deleted: 1, conversation_id: 600 });
message({ ROWID: 50, sender: 7, subject: 7, summary: 7, date_received: seconds(8), mailbox: 4, read: 0, conversation_id: 700 });
insert('recipients', { message: 50, address: 6, type: 0, position: 0 });
db.close();

const emlxBody = [
  'From: Sam Friend <friend@friends.example>',
  'Subject: Thursday',
  'Message-ID: <thursday-123@friends.example>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/alternative; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/plain; charset="utf-8"',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'Are you free Thursday for a call? Caf=C3=A9 at 3=',
  ' works too.',
  '--b1',
  'Content-Type: text/html; charset="utf-8"',
  '',
  '<p>Are you free Thursday?</p>',
  '--b1--',
  '',
].join('\r\n');
const emlx = `${Buffer.byteLength(emlxBody, 'latin1')}\n${emlxBody}<?xml version="1.0"?><plist><dict/></plist>`;
const emlxDir = path.join(versionDir, GMAIL, 'INBOX.mbox', 'STORE-UUID', 'Data', '1', 'Messages');
await fs.mkdir(emlxDir, { recursive: true });
await fs.writeFile(path.join(emlxDir, '1234.emlx'), emlx, 'latin1');

const query = async (dbPath, sql) => {
  const handle = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return handle.prepare(sql).all().map(row => ({ ...row }));
  } finally {
    handle.close();
  }
};
const reader = (overrides = {}) => createMacMailReader({ homeDir: home, platform: 'darwin', query, now: () => NOW, ...overrides });

await test('small helpers read Mail URLs, Gmail-style queries and message files', async () => {
  assert.deepEqual(parseMailboxUrl(`imap://${GMAIL}/%5BGmail%5D/Sent%20Mail`), { scheme: 'imap', account: GMAIL, folders: ['[Gmail]', 'Sent Mail'] });
  assert.deepEqual(parseMailQuery('in:inbox newer_than:1d'), { lookbackHours: 24, unreadOnly: false, words: [] });
  assert.deepEqual(parseMailQuery('is:unread budget'), { lookbackHours: null, unreadOnly: true, words: ['budget'] });
  assert.equal(emlxPartition(123456), '3/2/1');
  assert.equal(emlxPartition(1234), '1');
  assert.equal(emlxPartition(999), '');
  const parsed = parseEmlx(Buffer.from(emlx, 'latin1'));
  assert.equal(parsed.messageId, 'thursday-123@friends.example');
  assert.equal(parsed.text, 'Are you free Thursday for a call? Café at 3 works too.');
  const base64Html = parseEmlx(Buffer.from('From: a@b.example\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' + Buffer.from('<div>Hello <b>there</b></div><style>p{}</style>').toString('base64')));
  assert.equal(base64Html.text, 'Hello there');
});

await test('status finds both Mail inboxes and the address each one belongs to', async () => {
  const status = await reader().status();
  assert.equal(status.available, true, status.message);
  assert.match(status.message, /Mac's Mail app \(2 accounts\)/);
  const byEmail = Object.fromEntries(status.accounts.map(account => [account.emailAddress, account.accountId]));
  assert.ok(byEmail['me@gmail.example'], 'the Gmail account is named by what it sends from');
  assert.ok(byEmail['me@icloud.example'], 'an account with no Sent folder is named by who its mail is to');
  assert.match(byEmail['me@gmail.example'], /^mail-aaaa1111/);
});

await test('threads: recent inbox mail, your sent replies joined in, file text, nothing deleted or old', async () => {
  const listing = await reader().listThreads({});
  assert.equal(listing.ok, true, listing.message);
  const byId = Object.fromEntries(listing.threads.map(thread => [thread.threadId, thread]));
  assert.deepEqual(Object.keys(byId).sort(), ['mail-c100', 'mail-c200', 'mail-c300', 'mail-c400', 'mail-c700']);
  assert.equal(listing.threads[0].threadId, 'mail-c400', 'newest first');
  const proposal = byId['mail-c200'];
  assert.equal(proposal.messages.length, 2);
  assert.equal(proposal.messages.at(-1).sent, true);
  assert.equal(proposal.messages.at(-1).from, 'me@gmail.example');
  assert.equal(proposal.messages.at(-1).subject, 'Re: Proposal');
  const thursday = byId['mail-c400'];
  assert.equal(thursday.messages[0].body, 'Are you free Thursday for a call? Café at 3 works too.');
  assert.equal(thursday.messages[0].messageIdHeader, 'thursday-123@friends.example');
  assert.equal(thursday.unread, true);
  assert.equal(byId['mail-c300'].listMail, true);
  assert.equal(byId['mail-c100'].messages[0].from, 'Pat Boss <pat@work.example>');
});

await test("the watch's own query reads only the last day, and words narrow it", async () => {
  const day = await reader().listThreads({ query: 'in:inbox newer_than:1d', limit: 15 });
  assert.deepEqual(day.threads.map(thread => thread.threadId).sort(), ['mail-c100', 'mail-c200', 'mail-c300', 'mail-c400', 'mail-c700']);
  const recent = await reader().listThreads({ query: 'newer_than:3h' });
  assert.deepEqual(recent.threads.map(thread => thread.threadId).sort(), ['mail-c100', 'mail-c400']);
  const budget = await reader().listThreads({ query: 'budget' });
  assert.deepEqual(budget.threads.map(thread => thread.threadId), ['mail-c100']);
  const unread = await reader().listThreads({ query: 'is:unread' });
  assert.deepEqual(unread.threads.map(thread => thread.threadId).sort(), ['mail-c100', 'mail-c400', 'mail-c700']);
});

await test('a single thread opens by its id', async () => {
  const thread = await reader().getThread({ threadId: 'mail-c200' });
  assert.equal(thread.threadId, 'mail-c200');
  assert.equal(thread.messages.length, 2);
  assert.equal(await reader().getThread({ threadId: 'not-a-mail-id' }), null);
});

await test('each reason Mail cannot be read gets its own plain fix', async () => {
  const denied = Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
  const noAccess = await reader({ fsImpl: { ...fs, readdir: async () => { throw denied; } } }).status();
  assert.equal(noAccess.reason, 'no-access');
  assert.match(noAccess.message, /Full Disk Access for Start Jasper/);
  const noMail = await createMacMailReader({ homeDir: path.join(tmp, 'nobody'), platform: 'darwin', query }).status();
  assert.equal(noMail.reason, 'no-mail');
  assert.match(noMail.message, /Internet Accounts/);
  assert.equal((await reader({ platform: 'linux' }).status()).reason, 'not-mac');
  assert.equal((await reader({ enabled: false }).status()).reason, 'off');
  const oldSchema = await reader({ query: async (dbPath, sql) => (sql.includes('pragma_table_info') ? [{ tbl: 'messages', col: 'ROWID' }] : query(dbPath, sql)) }).status();
  assert.equal(oldSchema.reason, 'unreadable');
  assert.match(oldSchema.message, /missing messages\.sender/);
  const failing = await reader({ query: async () => { throw Object.assign(new Error('sqlite3: unable to open database file'), { code: 1 }); } }).status();
  assert.equal(failing.reason, 'no-access', 'sqlite cannot open the index without Full Disk Access');
});

await test('the email store uses Mail when no Gmail account is connected', async () => {
  const store = createGmailEmailStore({ storageDir: path.join(tmp, 'store'), atomicWriteFile, env: {}, macMail: reader() });
  const status = await store.status();
  assert.equal(status.ready, true);
  assert.equal(status.provider, 'mac-mail');
  assert.equal(status.setupState, 'ready');
  assert.equal(status.accounts.length, 2);
  assert.ok(status.accounts.every(account => account.connected && account.provider === 'mac-mail'));

  const watch = await store.classifyEmails({ query: 'in:inbox newer_than:1d', limit: 15, persist: false });
  assert.equal(watch.ok, true, watch.message);
  await assert.rejects(fs.access(path.join(tmp, 'store', 'email', 'triage-cache.json')), 'the watch does not replace the saved list');
  const byThread = Object.fromEntries(watch.items.map(item => [item.threadId, item]));
  assert.equal(byThread['mail-c100'].category, 'needs_reply');
  assert.equal(byThread['mail-c100'].needsReply, true);
  assert.equal(byThread['mail-c200'].category, 'waiting_on_someone', 'your own reply was the last word');
  assert.equal(byThread['mail-c300'].category, 'newsletter_bulk');
  assert.equal(byThread['mail-c400'].category, 'scheduling');
  assert.equal(byThread['mail-c400'].openUrl, 'message://%3Cthursday-123%40friends.example%3E');
  assert.ok(watch.items.every(item => item.source === 'mac-mail'));

  const digest = await store.readDigest({ refresh: true, limit: 5 });
  assert.equal(digest.ok, true);
  assert.equal(digest.items.length, 5);
  assert.equal(digest.counts.needsReply >= 1, true);
  await fs.access(path.join(tmp, 'store', 'email', 'triage-cache.json'));

  const thread = await store.getThread({ threadId: 'mail-c400', accountId: byThread['mail-c400'].accountId });
  assert.equal(thread.ok, true);
  assert.equal(thread.thread.messages[0].body, undefined, 'whole bodies stay in the helper');
  assert.match(thread.thread.messages[0].bodyExcerpt, /free Thursday/);

  const draft = await store.draftReply({ threadId: 'mail-c100', accountId: byThread['mail-c100'].accountId });
  assert.equal(draft.ok, true, draft.message);
  assert.ok(draft.draftReply.length > 10);

  const staged = await store.stageAction({ type: 'send_reply', accountId: byThread['mail-c100'].accountId, threadId: 'mail-c100', to: 'pat@work.example', body: 'Yes' });
  assert.equal(staged.ok, false);
  assert.match(staged.message, /Mac's Mail app/);
});

await test('a shared conversation stays inside each Mail account', async () => {
  const fixture = new DatabaseSync(indexPath);
  try {
    fixture.prepare('UPDATE messages SET conversation_id = 200 WHERE ROWID = 50').run();
  } finally { fixture.close(); }
  const mail = reader();
  const homeId = `mail-${ICLOUD.toLowerCase()}`;
  const workId = `mail-${GMAIL.toLowerCase()}`;
  const all = await mail.listThreads();
  const copies = all.threads.filter(thread => thread.threadId === 'mail-c200');
  assert.equal(copies.length, 2);
  const msgs = thread => thread.messages.map(m => m.rowId);
  assert.deepEqual(msgs(copies.find(thread => thread.accountId === workId)), [20, 21]);
  assert.deepEqual(msgs(copies.find(thread => thread.accountId === homeId)), [50]);
  const homeOnly = await mail.listThreads({ accountId: homeId });
  assert.deepEqual(homeOnly.accounts.map(a => a.accountId), [homeId]);
  assert.deepEqual(msgs(homeOnly.threads[0]), [50]);
  assert.deepEqual(msgs(await mail.getThread({ threadId: 'mail-c200', accountId: homeId })), [50]);
  assert.equal(await mail.getThread({ threadId: 'mail-c200' }), null);
  const store = createGmailEmailStore({ storageDir: path.join(tmp, 'shared-conversation'), atomicWriteFile, env: {}, macMail: mail });
  const cache = path.join(tmp, 'shared-conversation', 'email', 'triage-cache.json');
  const scoped = await store.readDigest({ accountId: homeId });
  assert.deepEqual(scoped.items.map(item => item.accountId), [homeId]);
  await assert.rejects(fs.access(cache), { code: 'ENOENT' });
  const cached = { source: 'mac-mail', items: [{ accountId: homeId, threadId: 'mail-c200', snippet: 'Old mixed-account preview' }] };
  await atomicWriteFile(cache, JSON.stringify(cached));
  const digest = await store.readDigest({});
  const personal = digest.items.find(item => item.accountId === homeId && item.threadId === 'mail-c200');
  assert.match(personal.snippet, /Sunday/);
  assert.equal(digest.counts.total, all.threads.length);
  const snapshot = await fs.readFile(cache, 'utf8');
  for (const method of ['readDigest', 'classifyEmails']) {
    const selected = await store[method]({ accountId: homeId });
    assert.deepEqual(selected.items.map(item => item.accountId), [homeId]);
    assert.equal(selected.counts.total, 1);
    const search = await store[method]({ accountId: workId, query: 'budget' });
    assert.deepEqual(search.items.map(item => item.threadId), ['mail-c100']);
    const other = await store[method]({ accountId: homeId, query: 'budget' });
    assert.equal(other.counts.total, 0);
    assert.equal((await store[method]({ query: 'budget' })).counts.total, 1);
    assert.equal((await store[method]({ accountId: 'unknown' })).ok, false);
  }
  for (const accountId of ['', null, false]) {
    assert.equal((await mail.listThreads({ accountId })).ok, false);
    assert.equal(await mail.getThread({ accountId, threadId: 'mail-c100' }), null);
    assert.equal((await store.readDigest({ accountId })).ok, false);
  }
  assert.equal(await fs.readFile(cache, 'utf8'), snapshot);
  assert.equal((await store.readDigest({})).counts.total, all.threads.length);
  assert.equal((await store.getThread({ threadId: 'mail-c200' })).ok, false);
});

await test('a Gmail account connected here still comes first', async () => {
  let asked = 0;
  const store = createGmailEmailStore({
    storageDir: path.join(tmp, 'store-gmail'),
    atomicWriteFile,
    env: {},
    fixtures: { accounts: [{ accountId: 'gmail-1', emailAddress: 'owner@example.com', accessToken: 'fixture-token' }], threads: [] },
    macMail: { status: async () => { asked += 1; return { available: true, accounts: [] }; } },
  });
  const status = await store.status();
  assert.equal(status.provider, 'gmail');
  assert.equal(asked, 0);
});

await test('with no Gmail and no Mail inbox, the store says how to add one', async () => {
  const store = createGmailEmailStore({
    storageDir: path.join(tmp, 'store-none'),
    atomicWriteFile,
    env: {},
    macMail: createMacMailReader({ homeDir: path.join(tmp, 'nobody'), platform: 'darwin', query }),
  });
  const status = await store.status();
  assert.equal(status.ready, false);
  assert.equal(status.macMail.available, false);
  assert.match(status.macMail.message, /Internet Accounts/);
  const digest = await store.readDigest({});
  assert.equal(digest.setupRequired, true);
  assert.match(digest.message, /Internet Accounts/);
  const classified = await store.classifyEmails({ query: 'in:inbox newer_than:1d', persist: false });
  assert.equal(classified.ok, false);
  assert.match(classified.message, /Internet Accounts/);
});

await fs.rm(tmp, { recursive: true, force: true });
console.log(results.join('\n'));
console.log(`mac-mail smoke: ${results.length} passed`);
