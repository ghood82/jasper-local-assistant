// Reads the inbox that the Mac's own Mail app keeps, so Jasper can triage email
// from any account added to Mail (System Settings › Internet Accounts) with no
// Google Cloud setup. It only reads: Mail's local index (Envelope Index) for
// the list of messages, and a message's own file (.emlx) for its text when
// Mail has no preview line for it. Both need Full Disk Access for the process
// that runs Jasper's helper, which reading texts already asks for.
//
// Mail's index is not a public format, so the reader looks at which tables and
// columns exist before it asks for anything and says plainly what is missing.

import { execFile } from 'node:child_process';
import nodeFs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DAY_SECONDS = 24 * 60 * 60;
const MAX_BODY_CHARS = 24000;
const MAX_EMLX_BYTES = 256 * 1024;
const STATUS_TTL_MS = 30_000;
const SENT_LOOKBACK_EXTRA_DAYS = 30;

const REQUIRED = {
  messages: ['ROWID', 'sender', 'subject', 'date_received', 'mailbox'],
  subjects: ['ROWID', 'subject'],
  addresses: ['ROWID', 'address'],
  mailboxes: ['ROWID', 'url'],
};

const SENT_PATH = /(^|\/)sent( messages| mail| items)?$/i;

function clamp(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(number)));
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// "imap://8F1C…/INBOX" → { account: "8F1C…", scheme: "imap", folders: ["INBOX"] }
export function parseMailboxUrl(url = '') {
  const match = String(url || '').match(/^([a-z][a-z0-9+.-]*):\/\/([^/]*)\/?(.*)$/i);
  if (!match) return null;
  const folders = match[3] ? match[3].split('/').filter(Boolean).map(safeDecode) : [];
  return { scheme: match[1].toLowerCase(), account: match[2], folders };
}

function isInbox(parsed) {
  return Boolean(parsed?.account) && parsed.folders.length === 1 && parsed.folders[0].toLowerCase() === 'inbox';
}

function isSent(parsed) {
  return Boolean(parsed?.account) && SENT_PATH.test(parsed.folders.join('/'));
}

function accountIdFor(accountKey) {
  return `mail-${String(accountKey).toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 64) || 'account'}`;
}

function formatFrom(address = '', name = '') {
  const cleanAddress = String(address || '').trim();
  const cleanName = String(name || '').replace(/["<>]/g, '').trim();
  if (cleanName && cleanAddress) return `${cleanName} <${cleanAddress}>`;
  return cleanAddress || cleanName;
}

function stripHtml(value = '') {
  return String(value || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

function splitHeaders(text) {
  const match = text.match(/\r?\n\r?\n/);
  const headerText = match ? text.slice(0, match.index) : text;
  const body = match ? text.slice(match.index + match[0].length) : '';
  const headers = new Map();
  for (const line of headerText.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!headers.has(name)) headers.set(name, line.slice(colon + 1).trim());
  }
  return { headers, body };
}

function headerParam(value = '', name) {
  const match = String(value || '').match(new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i'));
  return match ? (match[1] ?? match[2] ?? '') : '';
}

function decodeTransfer(body, encoding = '') {
  const kind = String(encoding || '').trim().toLowerCase();
  if (kind === 'base64') return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
  if (kind === 'quoted-printable') {
    const unfolded = body.replace(/=\r?\n/g, '');
    const bytes = [];
    for (let index = 0; index < unfolded.length; index += 1) {
      const char = unfolded[index];
      const hex = unfolded.slice(index + 1, index + 3);
      if (char === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        index += 2;
      } else {
        bytes.push(unfolded.charCodeAt(index) & 0xff);
      }
    }
    return Buffer.from(bytes);
  }
  return Buffer.from(body, 'latin1');
}

function decodeCharset(buffer, charset = '') {
  const label = String(charset || 'utf-8').trim().toLowerCase() || 'utf-8';
  try {
    return new TextDecoder(label, { fatal: false }).decode(buffer);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(buffer);
  }
}

// The readable text of one MIME part: plain text first, else HTML made plain.
function partText(raw, depth = 0) {
  if (depth > 6) return { plain: '', html: '' };
  const { headers, body } = splitHeaders(raw);
  const contentType = headers.get('content-type') || 'text/plain';
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (mime.startsWith('multipart/')) {
    const boundary = headerParam(contentType, 'boundary');
    if (!boundary) return { plain: '', html: '' };
    const segments = body.split(`--${boundary}`).slice(1);
    let plain = '';
    let html = '';
    for (const segment of segments) {
      if (segment.startsWith('--')) break;
      const inner = partText(segment.replace(/^\r?\n/, ''), depth + 1);
      if (!plain && inner.plain) plain = inner.plain;
      if (!html && inner.html) html = inner.html;
      if (plain) break;
    }
    return { plain, html };
  }
  const disposition = (headers.get('content-disposition') || '').toLowerCase();
  if (disposition.startsWith('attachment')) return { plain: '', html: '' };
  if (mime !== 'text/plain' && mime !== 'text/html') return { plain: '', html: '' };
  const text = decodeCharset(decodeTransfer(body, headers.get('content-transfer-encoding')), headerParam(contentType, 'charset'));
  return mime === 'text/html' ? { plain: '', html: stripHtml(text) } : { plain: text.trim(), html: '' };
}

// An .emlx file is a byte count on its first line, the message itself, then
// Mail's own notes about it. Returns the message's text and Message-ID.
export function parseEmlx(buffer) {
  const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer || ''), 'latin1');
  const newline = raw.indexOf(0x0a);
  const declared = newline > 0 ? Number(raw.subarray(0, newline).toString('latin1').trim()) : NaN;
  const start = newline > 0 && Number.isFinite(declared) ? newline + 1 : 0;
  const end = Number.isFinite(declared) && declared > 0 ? Math.min(raw.length, start + declared) : raw.length;
  const message = raw.subarray(start, end).toString('latin1');
  const { headers } = splitHeaders(message);
  const { plain, html } = partText(message);
  return {
    text: (plain || html || '').replace(/\r\n/g, '\n').trim().slice(0, MAX_BODY_CHARS),
    messageId: String(headers.get('message-id') || '').trim().replace(/^<|>$/g, ''),
  };
}

// Mail keeps message 123456 at Data/3/2/1/Messages/123456.emlx: the digits of
// 123456 ÷ 1000, last digit first. Messages below 1000 sit in Data/Messages.
export function emlxPartition(rowId) {
  const thousands = Math.floor(Number(rowId) / 1000);
  return thousands > 0 ? String(thousands).split('').reverse().join('/') : '';
}

async function defaultQuery(dbPath, sql) {
  const run = () => execFileAsync('sqlite3', ['-readonly', '-json', dbPath, sql], { timeout: 12000, maxBuffer: 16 * 1024 * 1024 });
  let result;
  try {
    result = await run();
  } catch (error) {
    if (!/locked|busy/i.test(String(error?.stderr || error?.message || ''))) throw error;
    await new Promise(resolve => setTimeout(resolve, 400));
    result = await run();
  }
  const text = String(result.stdout || '').trim();
  return text ? JSON.parse(text) : [];
}

function accessReason(error) {
  const code = error?.code || '';
  const text = String(error?.stderr || error?.message || '');
  if (code === 'EPERM' || code === 'EACCES' || /operation not permitted|authorization denied|unable to open database/i.test(text)) return 'no-access';
  if (code === 'ENOENT') return 'no-mail';
  return 'unreadable';
}

const REASON_MESSAGES = {
  'no-access': "Jasper can't open the Mac's Mail data yet. Turn on Full Disk Access for Start Jasper in System Settings › Privacy & Security, then reopen Jasper.",
  'no-mail': "The Mac's Mail app has no mail on this Mac yet. Add your Gmail in System Settings › Internet Accounts and turn on Mail.",
  'no-inbox': "The Mac's Mail app has no inbox yet. Add your Gmail in System Settings › Internet Accounts and turn on Mail.",
  'not-mac': "The Mac's Mail app is only available on a Mac.",
  'off': 'Reading email from the Mac\'s Mail app is turned off.',
  'unreadable': "Jasper couldn't read the Mac's Mail data.",
};

// Gmail-style words Jasper's own checks use ("in:inbox newer_than:1d"), plus
// plain words that must all appear in the subject, sender or preview.
export function parseMailQuery(query = '') {
  const result = { lookbackHours: null, unreadOnly: false, words: [] };
  const hoursPer = { h: 1, d: 24, m: 24 * 30, y: 24 * 365 };
  for (const token of String(query || '').toLowerCase().split(/\s+/).filter(Boolean)) {
    const newer = token.match(/^newer_than:(\d+)([hdmy])$/);
    if (newer) {
      result.lookbackHours = Number(newer[1]) * hoursPer[newer[2]];
      continue;
    }
    if (token === 'is:unread') { result.unreadOnly = true; continue; }
    if (/^(in|is|label|category):/.test(token)) continue;
    result.words.push(token);
  }
  return result;
}

export function createMacMailReader({
  homeDir = os.homedir(),
  platform = process.platform,
  enabled = true,
  fsImpl = nodeFs,
  query = defaultQuery,
  now = () => Date.now(),
  statusTtlMs = STATUS_TTL_MS,
} = {}) {
  const mailRoot = path.join(homeDir, 'Library', 'Mail');
  let cachedStatus = null;
  let cachedAt = 0;
  let cachedSchema = null;

  async function locateIndex() {
    const entries = await fsImpl.readdir(mailRoot);
    const versions = entries
      .map(name => ({ name, version: Number((String(name).match(/^V(\d+)$/) || [])[1]) }))
      .filter(item => Number.isFinite(item.version))
      .sort((a, b) => b.version - a.version);
    for (const { name } of versions) {
      const indexPath = path.join(mailRoot, name, 'MailData', 'Envelope Index');
      try {
        await fsImpl.access(indexPath);
        return { versionDir: path.join(mailRoot, name), indexPath };
      } catch (error) {
        if (accessReason(error) === 'no-access') throw error;
      }
    }
    const missing = new Error('No Mail index found.');
    missing.code = 'ENOENT';
    throw missing;
  }

  async function readSchema(indexPath) {
    if (cachedSchema?.indexPath === indexPath) return cachedSchema.columns;
    const rows = await query(indexPath, "SELECT m.name AS tbl, p.name AS col FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type = 'table' AND m.name IN ('messages','subjects','addresses','summaries','mailboxes','recipients');");
    const columns = {};
    for (const row of rows) {
      (columns[row.tbl] ||= new Set()).add(String(row.col));
    }
    const missing = [];
    for (const [table, names] of Object.entries(REQUIRED)) {
      for (const name of names) {
        if (!columns[table]?.has(name)) missing.push(`${table}.${name}`);
      }
    }
    if (missing.length) {
      const error = new Error(`This version of Mail keeps its index differently (missing ${missing.join(', ')}).`);
      error.code = 'MAIL_SCHEMA';
      throw error;
    }
    cachedSchema = { indexPath, columns };
    return columns;
  }

  const has = (columns, table, column) => Boolean(columns[table]?.has(column));

  async function senderOfSent(indexPath, sentIds) {
    if (!sentIds.length) return '';
    const rows = await query(indexPath, `SELECT a.address AS address, COUNT(*) AS n FROM messages m JOIN addresses a ON a.ROWID = m.sender WHERE m.mailbox IN (${sentIds.join(',')}) GROUP BY a.address ORDER BY n DESC LIMIT 1;`);
    return String(rows[0]?.address || '').trim().toLowerCase();
  }

  async function commonRecipient(indexPath, columns, inboxIds, sinceSeconds) {
    if (!inboxIds.length || !has(columns, 'recipients', 'message') || !has(columns, 'recipients', 'address')) return '';
    const typeFilter = has(columns, 'recipients', 'type') ? 'AND r.type = 0' : '';
    const rows = await query(indexPath, `SELECT a.address AS address, COUNT(*) AS n FROM recipients r JOIN messages m ON m.ROWID = r.message JOIN addresses a ON a.ROWID = r.address WHERE m.mailbox IN (${inboxIds.join(',')}) AND m.date_received >= ${sinceSeconds} ${typeFilter} GROUP BY a.address ORDER BY n DESC LIMIT 1;`);
    return String(rows[0]?.address || '').trim().toLowerCase();
  }

  async function loadAccounts(indexPath, columns) {
    const mailboxes = await query(indexPath, 'SELECT ROWID AS id, url AS url FROM mailboxes;');
    const accounts = new Map();
    for (const row of mailboxes) {
      const parsed = parseMailboxUrl(row.url);
      if (!parsed?.account) continue;
      const entry = accounts.get(parsed.account) || { key: parsed.account, scheme: parsed.scheme, inboxIds: [], sentIds: [], mailboxes: new Map() };
      const id = Number(row.id);
      if (!Number.isInteger(id)) continue;
      entry.mailboxes.set(id, parsed);
      if (isInbox(parsed)) entry.inboxIds.push(id);
      else if (isSent(parsed)) entry.sentIds.push(id);
      accounts.set(parsed.account, entry);
    }
    const withInbox = [...accounts.values()].filter(entry => entry.inboxIds.length);
    const sinceSeconds = Math.floor(now() / 1000) - 90 * DAY_SECONDS;
    for (const entry of withInbox) {
      entry.emailAddress = await senderOfSent(indexPath, entry.sentIds).catch(() => '')
        || await commonRecipient(indexPath, columns, entry.inboxIds, sinceSeconds).catch(() => '');
      entry.accountId = accountIdFor(entry.key);
    }
    return withInbox;
  }

  async function snapshot({ fresh = false } = {}) {
    if (!enabled) return { available: false, reason: 'off' };
    if (platform !== 'darwin') return { available: false, reason: 'not-mac' };
    if (!fresh && cachedStatus && now() - cachedAt < statusTtlMs) return cachedStatus;
    let next;
    try {
      const { versionDir, indexPath } = await locateIndex();
      const columns = await readSchema(indexPath);
      const accounts = await loadAccounts(indexPath, columns);
      next = accounts.length
        ? { available: true, versionDir, indexPath, columns, accounts }
        : { available: false, reason: 'no-inbox' };
    } catch (error) {
      next = error?.code === 'MAIL_SCHEMA'
        ? { available: false, reason: 'unreadable', detail: error.message }
        : { available: false, reason: accessReason(error) };
    }
    cachedStatus = next;
    cachedAt = now();
    return next;
  }

  function publicAccount(entry) {
    return {
      accountId: entry.accountId,
      emailAddress: entry.emailAddress || '',
      displayName: entry.emailAddress || 'Mail account',
    };
  }

  async function status(options = {}) {
    const state = await snapshot(options);
    if (!state.available) {
      return {
        available: false,
        reason: state.reason,
        message: state.detail ? `${REASON_MESSAGES.unreadable} ${state.detail}` : REASON_MESSAGES[state.reason] || REASON_MESSAGES.unreadable,
        accounts: [],
      };
    }
    const count = state.accounts.length;
    return {
      available: true,
      reason: 'ready',
      message: `Reading your inbox from the Mac's Mail app (${count} account${count === 1 ? '' : 's'}).`,
      accounts: state.accounts.map(publicAccount),
    };
  }

  function selectColumns(columns) {
    const optional = (table, column, alias, fallback = 'NULL') => (has(columns, table, column) ? `${table === 'messages' ? 'm' : table === 'summaries' ? 'su' : table}.${column} AS ${alias}` : `${fallback} AS ${alias}`);
    const summaryJoin = has(columns, 'messages', 'summary') && has(columns, 'summaries', 'summary') && has(columns, 'summaries', 'ROWID');
    return {
      select: [
        'm.ROWID AS id',
        'm.date_received AS received',
        'm.mailbox AS mailbox',
        's.subject AS subject',
        'a.address AS fromAddress',
        has(columns, 'addresses', 'comment') ? 'a.comment AS fromName' : 'NULL AS fromName',
        optional('messages', 'subject_prefix', 'subjectPrefix'),
        optional('messages', 'read', 'isRead', '1'),
        optional('messages', 'flagged', 'flagged', '0'),
        optional('messages', 'conversation_id', 'conversation'),
        optional('messages', 'list_id_hash', 'listId'),
        optional('messages', 'unsubscribe_type', 'unsubscribe'),
        summaryJoin ? 'su.summary AS summary' : 'NULL AS summary',
      ].join(', '),
      joins: [
        'LEFT JOIN subjects s ON s.ROWID = m.subject',
        'LEFT JOIN addresses a ON a.ROWID = m.sender',
        summaryJoin ? 'LEFT JOIN summaries su ON su.ROWID = m.summary' : '',
      ].filter(Boolean).join(' '),
      notDeleted: has(columns, 'messages', 'deleted') ? 'AND m.deleted = 0' : '',
    };
  }

  function mailboxFolder(state, entry, mailboxId) {
    const parsed = entry.mailboxes.get(Number(mailboxId));
    if (!parsed) return '';
    return path.join(state.versionDir, entry.key, ...parsed.folders.map(folder => `${folder}.mbox`));
  }

  async function readEmlx(state, entry, row) {
    const folder = mailboxFolder(state, entry, row.mailbox);
    if (!folder) return null;
    const rowId = Number(row.id);
    const partition = emlxPartition(rowId);
    const names = [`${rowId}.emlx`, `${rowId}.partial.emlx`];
    const candidates = [];
    let stores = [];
    try {
      stores = (await fsImpl.readdir(folder, { withFileTypes: true }))
        .filter(item => item.isDirectory() && !/^(Messages|Attachments)$/.test(item.name))
        .map(item => item.name);
    } catch {
      return null;
    }
    for (const store of stores) {
      for (const name of names) candidates.push(path.join(folder, store, 'Data', ...(partition ? partition.split('/') : []), 'Messages', name));
    }
    for (const name of names) candidates.push(path.join(folder, 'Messages', name));
    for (const candidate of candidates) {
      let handle;
      try {
        handle = await fsImpl.open(candidate, 'r');
        const buffer = Buffer.alloc(MAX_EMLX_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, MAX_EMLX_BYTES, 0);
        return parseEmlx(buffer.subarray(0, bytesRead));
      } catch {
        // try the next place Mail may keep it
      } finally {
        await handle?.close().catch(() => {});
      }
    }
    return null;
  }

  function messageFromRow(row, entry, { sent = false } = {}) {
    const subject = `${row.subjectPrefix || ''}${row.subject || ''}`.trim() || '(no subject)';
    const receivedMs = Number(row.received) * 1000;
    const iso = Number.isFinite(receivedMs) && receivedMs > 0 ? new Date(receivedMs).toISOString() : '';
    const summary = String(row.summary || '').replace(/\s+/g, ' ').trim();
    const listMail = Boolean(Number(row.listId)) || Number(row.unsubscribe) > 0;
    return {
      rowId: Number(row.id),
      id: `mail-msg-${row.id}`,
      mailbox: Number(row.mailbox),
      from: sent ? (entry.emailAddress || formatFrom(row.fromAddress, row.fromName)) : formatFrom(row.fromAddress, row.fromName),
      to: sent ? '' : entry.emailAddress || '',
      subject,
      internalDate: iso,
      date: iso,
      snippet: summary.slice(0, 240),
      body: summary,
      unread: !sent && Number(row.isRead) === 0,
      flagged: Number(row.flagged) === 1,
      listMail,
      sent,
      conversation: row.conversation === null || row.conversation === undefined ? null : Number(row.conversation),
    };
  }

  function threadIdFor(message) {
    return Number.isFinite(message.conversation) && message.conversation !== null && message.conversation !== 0
      ? `mail-c${message.conversation}`
      : `mail-m${message.rowId}`;
  }

  function buildThreads(inboxMessages, sentMessages, entryByMailbox) {
    const threads = new Map();
    for (const message of [...inboxMessages, ...sentMessages]) {
      const entry = entryByMailbox.get(message.mailbox);
      if (!entry) continue;
      const threadId = threadIdFor(message);
      const key = `${entry.accountId}:${threadId}`;
      const thread = threads.get(key) || { threadId, accountId: entry.accountId, entry, messages: [] };
      thread.messages.push(message);
      threads.set(key, thread);
    }
    const result = [];
    for (const thread of threads.values()) {
      thread.messages.sort((a, b) => String(a.internalDate).localeCompare(String(b.internalDate)));
      const inbox = thread.messages.filter(message => !message.sent);
      if (!inbox.length) continue;
      const latest = thread.messages[thread.messages.length - 1];
      result.push({
        threadId: thread.threadId,
        accountId: thread.accountId,
        accountEmail: thread.entry.emailAddress || '',
        subject: inbox[inbox.length - 1].subject,
        receivedAt: latest.internalDate,
        unread: inbox.some(message => message.unread),
        flagged: thread.messages.some(message => message.flagged),
        listMail: inbox.some(message => message.listMail),
        messages: thread.messages,
      });
    }
    return result.sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
  }

  async function fillBodies(state, threads, limit) {
    let budget = limit;
    for (const thread of threads) {
      const latestInbox = [...thread.messages].reverse().find(message => !message.sent);
      if (!latestInbox || budget <= 0) continue;
      budget -= 1;
      const entry = state.accounts.find(item => item.accountId === thread.accountId);
      const parsed = entry ? await readEmlx(state, entry, { id: latestInbox.rowId, mailbox: latestInbox.mailbox }) : null;
      if (parsed?.text && parsed.text.length > latestInbox.body.length) latestInbox.body = parsed.text;
      if (parsed?.messageId) latestInbox.messageIdHeader = parsed.messageId;
      if (!latestInbox.snippet && latestInbox.body) latestInbox.snippet = latestInbox.body.replace(/\s+/g, ' ').slice(0, 240);
    }
  }

  async function sentFor(state, accounts, inboxMessages, sinceSeconds) {
    const columns = state.columns;
    const sentIds = accounts.flatMap(entry => entry.sentIds);
    const conversations = [...new Set(inboxMessages.map(message => message.conversation).filter(value => Number.isInteger(value) && value !== 0))];
    if (!sentIds.length || !conversations.length || !has(columns, 'messages', 'conversation_id')) return [];
    const { select, joins, notDeleted } = selectColumns(columns);
    return query(state.indexPath, `SELECT ${select} FROM messages m ${joins} WHERE m.mailbox IN (${sentIds.join(',')}) ${notDeleted} AND m.conversation_id IN (${conversations.slice(0, 200).join(',')}) AND m.date_received >= ${sinceSeconds - SENT_LOOKBACK_EXTRA_DAYS * DAY_SECONDS} ORDER BY m.date_received DESC LIMIT 400;`);
  }

  async function listThreads(args = {}) {
    const state = await snapshot();
    if (!state.available) {
      const described = await status();
      return { ok: false, message: described.message, threads: [], errors: [], accounts: [] };
    }
    const parsedQuery = parseMailQuery(args.query);
    const askedDays = Number(args.lookbackDays ?? args.days);
    const lookbackHours = clamp(parsedQuery.lookbackHours ?? (Number.isFinite(askedDays) ? askedDays * 24 : NaN), 1, 30 * 24, 7 * 24);
    const limit = clamp(args.limit, 1, 50, 25);
    const sinceSeconds = Math.floor(now() / 1000) - lookbackHours * 3600;
    const accounts = args.accountId === undefined ? state.accounts
      : state.accounts.filter(entry => typeof args.accountId === 'string' && entry.accountId === args.accountId.trim());
    const inboxIds = accounts.flatMap(entry => entry.inboxIds);
    if (!inboxIds.length) return { ok: false, message: 'That Mail account is not on this Mac.', threads: [], errors: [], accounts: [] };
    const { select, joins, notDeleted } = selectColumns(state.columns);
    const unreadFilter = parsedQuery.unreadOnly && has(state.columns, 'messages', 'read') ? 'AND m.read = 0' : '';
    const rows = await query(state.indexPath, `SELECT ${select} FROM messages m ${joins} WHERE m.mailbox IN (${inboxIds.join(',')}) ${notDeleted} ${unreadFilter} AND m.date_received >= ${sinceSeconds} ORDER BY m.date_received DESC LIMIT ${Math.min(400, limit * 6)};`);
    const entryByMailbox = new Map();
    for (const entry of state.accounts) for (const id of entry.mailboxes.keys()) entryByMailbox.set(id, entry);
    let inboxMessages = rows.map(row => messageFromRow(row, entryByMailbox.get(Number(row.mailbox)) || {}));
    if (parsedQuery.words.length) {
      inboxMessages = inboxMessages.filter(message => {
        const text = `${message.subject}\n${message.from}\n${message.body}`.toLowerCase();
        return parsedQuery.words.every(word => text.includes(word));
      });
    }
    const sentRows = await sentFor(state, accounts, inboxMessages, sinceSeconds).catch(() => []);
    const sentMessages = sentRows.map(row => messageFromRow(row, entryByMailbox.get(Number(row.mailbox)) || {}, { sent: true }));
    const threads = buildThreads(inboxMessages, sentMessages, entryByMailbox).slice(0, limit);
    await fillBodies(state, threads, limit);
    return {
      ok: true,
      message: `Loaded ${threads.length} email thread${threads.length === 1 ? '' : 's'} from the Mac's Mail app.`,
      threads,
      errors: [],
      accounts: accounts.map(publicAccount),
    };
  }

  async function getThread({ threadId, accountId } = {}) {
    const state = await snapshot();
    if (!state.available) return null;
    const id = String(threadId || '');
    const conversation = id.match(/^mail-c(-?\d+)$/);
    const single = id.match(/^mail-m(\d+)$/);
    if (!conversation && !single) return null;
    const { select, joins, notDeleted } = selectColumns(state.columns);
    const where = conversation && has(state.columns, 'messages', 'conversation_id')
      ? `m.conversation_id = ${Number(conversation[1])}`
      : `m.ROWID = ${Number(single?.[1] || 0)}`;
    let entries = accountId === undefined ? state.accounts
      : state.accounts.filter(entry => typeof accountId === 'string' && entry.accountId === accountId.trim());
    if (entries.length > 1) {
      // An unqualified lookup from an older client works only when exactly
      // one account owns a matching inbox thread.
      const inboxIds = entries.flatMap(entry => entry.inboxIds);
      const matches = await query(state.indexPath, `SELECT DISTINCT m.mailbox FROM messages m WHERE m.mailbox IN (${inboxIds.join(',')}) ${notDeleted} AND ${where};`);
      const matchedIds = new Set(matches.map(row => Number(row.mailbox)));
      entries = entries.filter(entry => entry.inboxIds.some(mailbox => matchedIds.has(mailbox)));
    }
    if (entries.length !== 1) return null;
    const mailboxIds = [...entries[0].inboxIds, ...entries[0].sentIds];
    const rows = await query(state.indexPath, `SELECT ${select} FROM messages m ${joins} WHERE m.mailbox IN (${mailboxIds.join(',')}) ${notDeleted} AND ${where} ORDER BY m.date_received DESC LIMIT 20;`);
    const entryByMailbox = new Map();
    for (const entry of state.accounts) for (const mailboxId of entry.mailboxes.keys()) entryByMailbox.set(mailboxId, entry);
    const messages = rows.map(row => {
      const entry = entryByMailbox.get(Number(row.mailbox)) || {};
      return messageFromRow(row, entry, { sent: Boolean(entry.sentIds?.includes(Number(row.mailbox))) });
    });
    const threads = buildThreads(messages.filter(message => !message.sent), messages.filter(message => message.sent), entryByMailbox);
    const thread = threads.find(item => item.threadId === id) || threads[0] || null;
    if (thread) await fillBodies(state, [thread], 1);
    return thread;
  }

  return { status, listThreads, getThread };
}
