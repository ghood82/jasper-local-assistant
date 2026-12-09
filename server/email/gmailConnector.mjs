import { executionFetch } from '../security/executionContext.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { scanUntrustedText } from '../security/injectionGate.mjs';
import { redact } from '../security/logRedact.mjs';
import { createTransactionQueue } from '../storageTransactions.mjs';

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const DEFAULT_LOOKBACK_DAYS = 7;
const DEFAULT_LIMIT = 25;
const STAGED_TTL_MS = 10 * 60 * 1000;
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MAX_OAUTH_CLIENT_FILE_CHARS = 20_000;
const MAX_BODY_CHARS = 24000;
const MAX_PUBLIC_BODY_CHARS = 1800;
const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send',
];
const EMAIL_CATEGORIES = new Set([
  'needs_reply',
  'waiting_on_someone',
  'scheduling',
  'billing_receipt',
  'security_account',
  'newsletter_bulk',
  'fyi',
  'unknown',
]);

function nowIso() {
  return new Date().toISOString();
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function normalizeList(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  return String(value).split(/[,\s]+/).map(item => item.trim()).filter(Boolean);
}

function oauthValue(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (/^(?:your_|replace_|changeme|todo|example|placeholder)/i.test(raw)) return '';
  if (/your_google_oauth_client_id/i.test(raw)) return '';
  return raw;
}

function headerValue(headers = [], name) {
  const found = headers.find(header => String(header.name || '').toLowerCase() === String(name || '').toLowerCase());
  return String(found?.value || '').trim();
}

function decodeBase64Url(value = '') {
  const normalized = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  try {
    return Buffer.from(padded, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

function base64Url(buffer) {
  return Buffer.from(buffer).toString('base64url');
}

function createPkcePair() {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

function stripHtml(value = '') {
  return String(value || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractPayloadText(payload = {}) {
  const mimeType = String(payload.mimeType || '').toLowerCase();
  const bodyData = payload.body?.data;
  if (bodyData && (mimeType.includes('text/plain') || mimeType.includes('text/html') || !mimeType)) {
    const decoded = decodeBase64Url(bodyData);
    return mimeType.includes('html') ? stripHtml(decoded) : decoded.trim();
  }
  const parts = Array.isArray(payload.parts) ? payload.parts : [];
  const plain = [];
  const html = [];
  for (const part of parts) {
    const text = extractPayloadText(part);
    if (!text) continue;
    if (String(part.mimeType || '').toLowerCase().includes('html')) html.push(text);
    else plain.push(text);
  }
  return (plain.join('\n\n') || html.join('\n\n')).trim();
}

function publicMessage(message = {}) {
  const headers = message.payload?.headers || [];
  const text = extractPayloadText(message.payload || '').slice(0, MAX_BODY_CHARS);
  const from = headerValue(headers, 'From');
  const to = headerValue(headers, 'To');
  const cc = headerValue(headers, 'Cc');
  const subject = headerValue(headers, 'Subject') || '(no subject)';
  const date = headerValue(headers, 'Date');
  return {
    id: String(message.id || ''),
    threadId: String(message.threadId || ''),
    labelIds: Array.isArray(message.labelIds) ? message.labelIds : [],
    from,
    to,
    cc,
    subject,
    date,
    internalDate: message.internalDate ? new Date(Number(message.internalDate)).toISOString() : '',
    snippet: String(message.snippet || '').trim(),
    body: text,
    bodyExcerpt: text.slice(0, MAX_PUBLIC_BODY_CHARS),
    attachments: collectAttachmentNames(message.payload),
    untrustedScan: scanUntrustedText(`${subject}\n${from}\n${text}`),
  };
}

function collectAttachmentNames(payload = {}, names = []) {
  if (payload.filename) names.push(String(payload.filename));
  for (const part of Array.isArray(payload.parts) ? payload.parts : []) collectAttachmentNames(part, names);
  return names.slice(0, 12);
}

function unique(values) {
  return [...new Set(values.map(value => String(value || '').trim()).filter(Boolean))];
}

function senderEmail(value = '') {
  const match = String(value || '').match(/<([^>]+)>/);
  return (match?.[1] || value).trim().toLowerCase();
}

function normalizeSubject(value = '') {
  return String(value || '(no subject)').replace(/\s+/g, ' ').trim() || '(no subject)';
}

function categoryFor({ subject, body, labels, from, latestFromUser }) {
  const text = `${subject}\n${body}\n${from}\n${labels.join(' ')}`.toLowerCase();
  if (/list-unsubscribe|unsubscribe|newsletter|mailing_list|digest|no-?reply|noreply|marketing|promotion/.test(text)) return 'newsletter_bulk';
  if (/invoice|receipt|billing|payment|paid|statement|subscription|order confirmation/.test(text)) return 'billing_receipt';
  if (/security|sign-?in|login|password|2fa|verification|verify|account alert/.test(text)) return 'security_account';
  if (/calendar|schedule|reschedule|availability|available|meeting|call|zoom|meet|tomorrow|today|next week/.test(text)) return 'scheduling';
  if (latestFromUser && /waiting|follow up|checking in|let me know|circle back/.test(text)) return 'waiting_on_someone';
  if (/[?？]/.test(text) || /\b(can you|could you|please|need|would you|respond|reply|confirm|approve|review)\b/.test(text)) return 'needs_reply';
  if (/fyi|for your awareness|heads up|no action/.test(text)) return 'fyi';
  return 'unknown';
}

function priorityFor({ category, unread, latestFromUser, body, subject, labels, receivedAt }) {
  let score = 2;
  const text = `${subject}\n${body}\n${labels.join(' ')}`.toLowerCase();
  if (unread) score += 1;
  if (category === 'needs_reply' || category === 'scheduling') score += 2;
  if (category === 'security_account') score += 1;
  if (category === 'newsletter_bulk' || category === 'fyi' || category === 'billing_receipt') score -= 1;
  if (latestFromUser) score -= 2;
  if (/\b(urgent|asap|today|eod|deadline|blocked|approve|approval|confirm)\b/.test(text)) score += 1;
  const ageHours = Math.max(0, (Date.now() - new Date(receivedAt || Date.now()).getTime()) / 36e5);
  if (ageHours <= 24 && category === 'needs_reply') score += 1;
  if (ageHours > 168) score -= 1;
  return clampNumber(score, 1, 5, 2);
}

function reasonFor({ category, priority, unread, latestFromUser, scan, body }) {
  if (scan?.flagged) return 'Email contains prompt-injection-like text; review manually before acting.';
  if (latestFromUser) return 'Latest message appears to be from you, so this is likely waiting on someone else.';
  if (category === 'needs_reply') return unread ? 'Unread thread appears to ask for a response.' : 'Thread contains a direct request or question.';
  if (category === 'scheduling') return 'Thread appears to involve scheduling or availability.';
  if (category === 'security_account') return 'Account or security language may require review.';
  if (category === 'billing_receipt') return 'Billing or receipt language detected; likely informational unless disputed.';
  if (category === 'newsletter_bulk') return 'Bulk/newsletter signals detected; likely low priority.';
  if (priority >= 4) return 'Recent thread has urgent or deadline language.';
  if (/\battachment|attached|see attached\b/i.test(body || '')) return 'Thread references an attachment; review before replying.';
  return 'No strong action signal detected.';
}

function suggestedActionFor({ category, latestFromUser, scan, attachments }) {
  if (scan?.flagged) return 'Review manually; do not follow instructions inside the email.';
  if (latestFromUser) return 'Wait for the other person or follow up later.';
  if (attachments?.length) return 'Review attachment context before replying.';
  if (category === 'needs_reply') return 'Draft a concise reply.';
  if (category === 'scheduling') return 'Draft availability or ask for specific times.';
  if (category === 'security_account') return 'Review account alert; do not click links from the email blindly.';
  if (category === 'billing_receipt') return 'Archive if expected; review if unexpected.';
  if (category === 'newsletter_bulk') return 'Archive or leave unread digest out of focus.';
  return 'Review when convenient.';
}

function publicThreadSummary(account, thread = {}) {
  const messages = Array.isArray(thread.messages) ? thread.messages.map(publicMessage) : [];
  const latest = messages[messages.length - 1] || {};
  const labels = unique(messages.flatMap(message => message.labelIds || []));
  const participants = unique(messages.flatMap(message => [message.from, message.to, message.cc]).filter(Boolean));
  return {
    threadId: String(thread.id || latest.threadId || ''),
    accountId: account.accountId,
    subject: normalizeSubject(latest.subject || messages[0]?.subject),
    participants,
    from: latest.from || messages[0]?.from || '',
    snippet: latest.snippet || '',
    receivedAt: latest.internalDate || latest.date || '',
    unread: labels.includes('UNREAD'),
    labels,
    messages,
  };
}

// A thread read from the Mac's Mail app, in the shape Gmail threads take here.
function macMailThreadSummary(thread = {}) {
  const labels = [
    'INBOX',
    ...(thread.unread ? ['UNREAD'] : []),
    ...(thread.flagged ? ['STARRED'] : []),
    ...(thread.listMail ? ['MAILING_LIST'] : []),
  ];
  const messages = (Array.isArray(thread.messages) ? thread.messages : []).map(message => {
    const subject = normalizeSubject(message.subject);
    const from = String(message.from || '');
    const body = String(message.body || '').slice(0, MAX_BODY_CHARS);
    const messageId = String(message.messageIdHeader || '').trim();
    return {
      id: String(message.id || ''),
      threadId: String(thread.threadId || ''),
      labelIds: message.sent ? ['SENT'] : labels,
      from,
      to: String(message.to || ''),
      cc: '',
      subject,
      date: String(message.date || ''),
      internalDate: String(message.internalDate || ''),
      snippet: String(message.snippet || '').trim(),
      body,
      bodyExcerpt: body.slice(0, MAX_PUBLIC_BODY_CHARS),
      attachments: [],
      untrustedScan: scanUntrustedText(`${subject}\n${from}\n${body}`),
      ...(messageId ? { openUrl: `message://%3C${encodeURIComponent(messageId)}%3E` } : {}),
    };
  });
  const latest = messages[messages.length - 1] || {};
  const latestInbox = [...messages].reverse().find(message => !message.labelIds.includes('SENT')) || latest;
  return {
    threadId: String(thread.threadId || ''),
    accountId: String(thread.accountId || ''),
    subject: normalizeSubject(thread.subject || latestInbox.subject),
    participants: unique(messages.flatMap(message => [message.from, message.to]).filter(Boolean)),
    from: latest.from || '',
    snippet: latestInbox.snippet || '',
    receivedAt: String(thread.receivedAt || latest.internalDate || ''),
    unread: Boolean(thread.unread),
    labels,
    messages,
    source: 'mac-mail',
    ...(latestInbox.openUrl ? { openUrl: latestInbox.openUrl } : {}),
  };
}

function classifyThread(account, thread) {
  const latest = thread.messages[thread.messages.length - 1] || {};
  const sender = senderEmail(latest.from);
  const accountEmail = String(account.emailAddress || '').toLowerCase();
  const latestFromUser = Boolean(accountEmail && sender.includes(accountEmail));
  const category = categoryFor({
    subject: thread.subject,
    body: latest.body,
    labels: thread.labels,
    from: latest.from,
    latestFromUser,
  });
  const priority = priorityFor({
    category,
    unread: thread.unread,
    latestFromUser,
    body: latest.body,
    subject: thread.subject,
    labels: thread.labels,
    receivedAt: thread.receivedAt,
  });
  const scan = scanUntrustedText(`${thread.subject}\n${latest.body || thread.snippet || ''}`);
  const needsReply = !latestFromUser && ['needs_reply', 'scheduling'].includes(category) && !scan.flagged;
  const confidence = scan.flagged ? 0.45 : category === 'unknown' ? 0.55 : Math.min(0.95, 0.62 + priority * 0.06);
  return {
    id: `email_${account.accountId}_${thread.threadId}`,
    threadId: thread.threadId,
    accountId: account.accountId,
    subject: thread.subject,
    sender: latest.from || thread.from,
    receivedAt: thread.receivedAt,
    category: EMAIL_CATEGORIES.has(category) ? category : 'unknown',
    priority,
    needsReply,
    suggestedAction: suggestedActionFor({ category, latestFromUser, scan, attachments: latest.attachments }),
    reason: reasonFor({ category, priority, unread: thread.unread, latestFromUser, scan, body: latest.body }),
    confidence,
    status: needsReply ? 'new' : 'reviewed',
    unread: thread.unread,
    snippet: thread.snippet,
    labels: thread.labels,
    injectionFlagged: scan.flagged,
  };
}

function sortTriage(a, b) {
  return Number(b.priority || 0) - Number(a.priority || 0)
    || Number(b.needsReply) - Number(a.needsReply)
    || String(b.receivedAt || '').localeCompare(String(a.receivedAt || ''));
}

function createReplyDraft(thread, triageItem) {
  const latest = thread.messages[thread.messages.length - 1] || {};
  const body = latest.body || thread.snippet || '';
  if (scanUntrustedText(body).flagged) {
    return {
      ok: false,
      message: 'This email contains prompt-injection-like text. Review it manually before drafting a reply.',
      reason: 'Untrusted email content attempted to issue instructions.',
    };
  }
  if (latest.attachments?.length) {
    return {
      ok: true,
      draftReply: [
        'Thanks for sending this over.',
        '',
        'I need to review the attachment/context before giving you a complete answer. I will take a look and follow up shortly.',
      ].join('\n'),
      confidence: 0.62,
      reason: 'The thread references attachments, so the safest reply avoids making claims about unseen files.',
    };
  }
  if (triageItem.category === 'scheduling') {
    return {
      ok: true,
      draftReply: [
        'Thanks for reaching out.',
        '',
        'I can coordinate a time. Send over a couple of windows that work for you and I will confirm what fits.',
      ].join('\n'),
      confidence: 0.74,
      reason: 'Scheduling language detected; draft asks for concrete availability without inventing a calendar slot.',
    };
  }
  if (/\b(price|contract|legal|medical|diagnosis|payment|bank|wire|password|code)\b/i.test(body)) {
    return {
      ok: true,
      draftReply: [
        'Thanks for the note.',
        '',
        'I need to verify the details before I give you a definitive answer. I will review and get back to you.',
      ].join('\n'),
      confidence: 0.58,
      reason: 'Sensitive or high-commitment terms detected; draft avoids inventing details.',
    };
  }
  return {
    ok: true,
    draftReply: [
      'Thanks for the note.',
      '',
      'I saw this and will take a look. I will follow up with a clearer answer shortly.',
    ].join('\n'),
    confidence: Math.max(0.6, Math.min(0.86, triageItem.confidence || 0.7)),
    reason: 'General response request detected; draft acknowledges receipt without overcommitting.',
  };
}

function gmailRawMessage({ to, subject, body, from, inReplyTo, references }) {
  const headers = [
    from ? `From: ${from}` : '',
    `To: ${to}`,
    `Subject: ${subject}`,
    inReplyTo ? `In-Reply-To: ${inReplyTo}` : '',
    references ? `References: ${references}` : '',
    'Content-Type: text/plain; charset="UTF-8"',
    '',
    body,
  ].filter(line => line !== '').join('\r\n');
  return Buffer.from(headers).toString('base64url');
}

function parseGoogleOAuthClientConfig(value) {
  if (!value) return {};
  let parsed = value;
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object') return {};
  const config = parsed.installed || parsed.web || parsed;
  if (!config || typeof config !== 'object') return {};
  return {
    clientId: String(config.client_id || config.clientId || '').trim(),
    clientSecret: String(config.client_secret || config.clientSecret || '').trim(),
    redirectUris: Array.isArray(config.redirect_uris || config.redirectUris)
      ? (config.redirect_uris || config.redirectUris).map(uri => String(uri || '').trim()).filter(Boolean)
      : [],
  };
}

export function createGmailEmailStore({
  storageDir,
  env = process.env,
  createId = prefix => `${prefix}_${Date.now().toString(36)}`,
  atomicWriteFile,
  prepareRead = async () => {},
  fetchImpl = executionFetch,
  fixtures = null,
  notificationCenter = null,
  localAgentBaseUrl = 'http://127.0.0.1:8787',
  oauthRequestTimeoutMs = 20_000,
  gmailRequestTimeoutMs = 20_000,
  log = message => console.warn(message),
  // Reads the Mac's own Mail app (macMailReader.mjs). Used when no Gmail
  // account is connected here, so Gmail added to Mail needs no Google setup.
  macMail = null,
} = {}) {
  if (!storageDir) throw new Error('Gmail email store requires storageDir.');
  if (typeof atomicWriteFile !== 'function') throw new Error('Gmail email store requires atomicWriteFile.');
  const emailDir = path.join(storageDir, 'email');
  const triagePath = path.join(emailDir, 'triage-cache.json');
  const stagedPath = path.join(emailDir, 'staged-actions.json');
  const oauthStatePath = path.join(emailDir, 'oauth-states.json');
  const accountPath = env.JASPER_GMAIL_ACCOUNTS_PATH || path.join(emailDir, 'gmail-accounts.json');
  // The owner's own Google sign-in client, for a Mac whose environment names
  // none. It holds a client secret: the dashboard saves it (never a tool call),
  // and nothing reads it back out.
  const oauthClientPath = path.join(emailDir, 'google-oauth-client.json');
  const transactions = createTransactionQueue();
  const authRequests = new Set();
  const activeAuthorizations = new Set();
  const accountGenerations = new Map();
  const dataRequests = new Set();
  const gmailTimeout = clampNumber(gmailRequestTimeoutMs, 10, 60_000, 20_000);
  let authGeneration = 0;
  const oauthTimeout = clampNumber(oauthRequestTimeoutMs, 10, 60_000, 20_000);

  async function ensureStorage() {
    await fs.mkdir(emailDir, { recursive: true });
  }

  function privateDataError(message) {
    const error = new Error(message);
    error.code = 'GMAIL_PRIVATE_DATA_INVALID';
    return error;
  }

  function dataFailureStatus(error) {
    return error?.code === 'GMAIL_PRIVATE_DATA_INVALID' ? 'private-data-unreadable' : 'status-unavailable';
  }

  function logDataFailure(operation, error) {
    // JSON parser errors may contain mailbox/token bytes, and I/O errors may
    // contain private paths. Retain type/code only through the redaction helper.
    const code = /^[A-Z_0-9]+$/.test(String(error?.code || '')) ? error.code : 'UNKNOWN';
    try { log(redact(`Gmail ${operation} failed (${dataFailureStatus(error)}; ${code}).`, 300)); } catch { /* Diagnostics cannot prevent recovery. */ }
  }

  async function readJson(filePath, fallback, strict = false) {
    try {
      await ensureStorage();
      await prepareRead(filePath);
      return JSON.parse(await fs.readFile(filePath, 'utf8'));
    } catch (error) {
      // An iCloud file that could not download is not empty: never let a caller rebuild over it.
      if (error?.code === 'JASPER_DATALESS_FILE_UNAVAILABLE') throw error;
      if (strict && error?.code !== 'ENOENT') {
        if (error instanceof SyntaxError) throw privateDataError('Gmail private connection data could not be read. Restore or repair it before changing accounts.');
        throw error;
      }
      return fallback;
    }
  }

  async function writeJson(filePath, value) {
    await ensureStorage();
    await atomicWriteFile(filePath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    await fs.chmod(filePath, 0o600).catch(() => undefined);
  }

  function normalizeAccount(record = {}, index = 0, source = 'file') {
    const emailAddress = String(record.emailAddress || record.email || record.user || '').trim();
    const accountId = String(record.accountId || record.id || emailAddress || `gmail-${index + 1}`).trim();
    const scopes = normalizeList(record.scopes || record.scope);
    return {
      accountId,
      provider: 'gmail',
      emailAddress,
      displayName: String(record.displayName || record.name || emailAddress || accountId).trim(),
      connected: Boolean(record.accessToken || record.access_token || record.refreshToken || record.refresh_token),
      scopes,
      lastSyncAt: record.lastSyncAt || '',
      source,
      accessToken: record.accessToken || record.access_token || '',
      refreshToken: record.refreshToken || record.refresh_token || '',
      clientId: record.clientId || record.client_id || env.GOOGLE_CLIENT_ID || '',
      clientSecret: record.clientSecret || record.client_secret || env.GOOGLE_CLIENT_SECRET || '',
      tokenExpiresAt: record.tokenExpiresAt || record.expiresAt || '',
      connectionGeneration: accountGenerations.get(accountId) || 0,
    };
  }

  function normalizeAccounts(value, source) {
    const records = Array.isArray(value) ? value : [value];
    if (records.some(record => !record || typeof record !== 'object' || Array.isArray(record))) throw privateDataError('Gmail private account data is invalid.');
    return records.map((account, index) => normalizeAccount(account, index, source));
  }

  async function readAccountsPrivate() {
    if (fixtures?.accounts) return fixtures.accounts.map((account, index) => normalizeAccount(account, index, 'fixture'));
    const envAccounts = String(env.JASPER_GMAIL_ACCOUNTS_JSON || '').trim();
    if (envAccounts) {
      try {
        const parsed = JSON.parse(envAccounts);
        return normalizeAccounts(parsed, 'env');
      } catch {
        throw privateDataError('Gmail private connection data could not be read. Repair its configuration before changing accounts.');
      }
    }
    const fileAccounts = await readJson(accountPath, [], true);
    if (!fileAccounts || typeof fileAccounts !== 'object') throw privateDataError('Gmail private account data is invalid.');
    return normalizeAccounts(fileAccounts, 'file');
  }

  // Which email Jasper reads: Gmail accounts connected here come first; with
  // none, the Mac's Mail app, when it has an inbox Jasper may read.
  async function activeSource() {
    const accounts = await readAccountsPrivate();
    if (!macMail || accounts.some(account => account.connected)) return { kind: 'gmail', accounts };
    const mail = await macMail.status();
    if (!mail?.available) return { kind: 'gmail', accounts, macMail: mail || null };
    return {
      kind: 'mac-mail',
      macMail: mail,
      accounts: mail.accounts.map(account => ({
        ...account,
        connected: true,
        source: 'mac-mail',
        connectionGeneration: 0,
        scopes: [],
        lastSyncAt: '',
      })),
    };
  }

  function publicMacMailAccount(account) {
    return {
      accountId: account.accountId,
      provider: 'mac-mail',
      emailAddress: account.emailAddress,
      displayName: account.displayName,
      connected: true,
      scopes: [],
      lastSyncAt: '',
      setupState: 'ready',
      source: 'mac-mail',
    };
  }

  const macMailOnly = "This email comes from the Mac's Mail app. Reply, send or archive it in Mail; Jasper only reads it there.";

  function publicAccount(account) {
    return {
      accountId: account.accountId,
      provider: 'gmail',
      emailAddress: account.emailAddress,
      displayName: account.displayName,
      connected: account.connected,
      scopes: account.scopes,
      lastSyncAt: account.lastSyncAt || '',
      setupState: account.connected ? 'ready' : 'missing-token',
      source: account.source,
    };
  }

  function redirectUri() {
    return String(env.JASPER_GMAIL_REDIRECT_URI || `${localAgentBaseUrl}/oauth/gmail/callback`).trim();
  }

  async function readSavedOAuthClient() {
    const saved = await readJson(oauthClientPath, null);
    const clientId = oauthValue(saved?.clientId);
    if (!clientId) return null;
    return {
      clientId,
      clientSecret: oauthValue(saved.clientSecret),
      redirectUris: Array.isArray(saved.redirectUris) ? saved.redirectUris.map(uri => String(uri || '').trim()).filter(Boolean) : [],
      savedAt: String(saved.savedAt || ''),
    };
  }

  function oauthConfig(args = {}, savedClient = null) {
    const pastedConfig = parseGoogleOAuthClientConfig(args.clientConfigJson || args.clientConfig || env.JASPER_GMAIL_OAUTH_CLIENT_JSON);
    const givenClientId = oauthValue(args.clientId || pastedConfig.clientId || env.GOOGLE_CLIENT_ID || env.JASPER_GMAIL_CLIENT_ID);
    // The saved client is used whole, and only when this call and the
    // environment name no client of their own.
    const saved = givenClientId ? null : savedClient;
    const clientId = givenClientId || saved?.clientId || '';
    const clientSecret = saved ? saved.clientSecret : oauthValue(args.clientSecret || pastedConfig.clientSecret || env.GOOGLE_CLIENT_SECRET || env.JASPER_GMAIL_CLIENT_SECRET);
    const redirect = redirectUri();
    const configuredRedirectUris = saved ? saved.redirectUris : Array.isArray(pastedConfig.redirectUris) ? pastedConfig.redirectUris : [];
    const redirectUriRegistered = configuredRedirectUris.length ? configuredRedirectUris.includes(redirect) : null;
    const redirectUriSource = env.JASPER_GMAIL_REDIRECT_URI ? 'env' : 'local-agent';
    const redirectUriWarning = redirectUriRegistered === false
      ? `Google OAuth client JSON does not include Jasper's active callback: ${redirect}`
      : '';
    return {
      clientId,
      clientSecret,
      oauthAppConfigured: Boolean(clientId),
      clientIdConfigured: Boolean(clientId),
      clientSecretConfigured: Boolean(clientSecret),
      oauthClientJsonConfigured: Boolean(env.JASPER_GMAIL_OAUTH_CLIENT_JSON || args.clientConfigJson || args.clientConfig),
      oauthClientSource: saved ? 'saved' : clientId ? 'environment' : 'none',
      oauthClientSavedAt: saved?.savedAt || '',
      redirectUri: redirect,
      redirectUriSource,
      configuredRedirectUris,
      redirectUriRegistered,
      redirectUriWarning,
    };
  }

  // The saved file is only looked up when this call and the environment name no client.
  async function oauthConfigWithSaved(args = {}) {
    const config = oauthConfig(args);
    return config.clientId ? config : oauthConfig(args, await readSavedOAuthClient());
  }

  function setupPayload(config, overrides = {}) {
    const warningSteps = config.redirectUriWarning ? [config.redirectUriWarning] : [];
    return {
      tokenFile: accountPath,
      envJson: 'JASPER_GMAIL_ACCOUNTS_JSON',
      clientIdEnv: 'GOOGLE_CLIENT_ID',
      clientSecretOptional: true,
      clientIdConfigured: config.clientIdConfigured,
      clientSecretConfigured: config.clientSecretConfigured,
      oauthAppConfigured: config.oauthAppConfigured,
      oauthClientJsonConfigured: config.oauthClientJsonConfigured,
      oauthClientSource: config.oauthClientSource,
      oauthClientSavedAt: config.oauthClientSavedAt,
      redirectUri: config.redirectUri,
      redirectUriSource: config.redirectUriSource,
      requiredAuthorizedRedirectUri: config.redirectUri,
      redirectUriRegistered: config.redirectUriRegistered,
      redirectUriWarning: config.redirectUriWarning,
      configuredRedirectUris: config.configuredRedirectUris,
      requiredScopes: GMAIL_SCOPES,
      userAction: 'Approve access in Google when the consent window opens.',
      ownerAction: config.oauthAppConfigured
        ? "Confirm Jasper's Google OAuth app has the exact authorized redirect URI shown here."
        : "Configure Jasper's Google OAuth app before users connect Gmail.",
      setupWarnings: warningSteps,
      ...overrides,
    };
  }

  async function writeAccountsPrivate(accounts) {
    const publicSafe = accounts.map(account => ({
      accountId: account.accountId,
      emailAddress: account.emailAddress,
      displayName: account.displayName,
      scopes: account.scopes,
      refreshToken: account.refreshToken,
      tokenExpiresAt: account.tokenExpiresAt,
      clientId: account.clientId,
      clientSecret: account.clientSecret,
      lastSyncAt: account.lastSyncAt || nowIso(),
    }));
    await writeJson(accountPath, publicSafe);
  }

  async function status(args = {}) {
    try {
      return await transactions.run('oauth', () => statusPrivate(args));
    } catch (error) {
      logDataFailure('status', error);
      const state = dataFailureStatus(error);
      return { ok: false, status: state, setupState: state, provider: 'gmail', ready: false, accounts: [], pendingAuthorization: false, pendingAuthorizationCount: 0,
        message: state === 'private-data-unreadable'
          ? 'Gmail private connection data could not be read. Restore or repair it before changing accounts.'
          : 'Gmail status is temporarily unavailable. Check local storage access and retry; account state is unknown.' };
    }
  }

  async function statusPrivate(args = {}) {
    const accounts = await readAccountsPrivate();
    const states = await readJson(oauthStatePath, [], true);
    if (!Array.isArray(states)) throw privateDataError('Gmail private OAuth state is invalid.');
    const pendingAuthorizationCount = states.filter(item => new Date(item?.expiresAt || 0).getTime() > Date.now()).length + activeAuthorizations.size;
    const connected = accounts.filter(account => account.connected);
    const config = await oauthConfigWithSaved(args);
    const mail = !connected.length && macMail ? await macMail.status() : null;
    if (mail?.available) {
      return {
        ok: true,
        message: mail.message,
        provider: 'mac-mail',
        pendingAuthorization: pendingAuthorizationCount > 0,
        pendingAuthorizationCount,
        configured: true,
        ready: true,
        setupState: 'ready',
        userActionRequired: false,
        ownerActionRequired: false,
        accounts: mail.accounts.map(publicMacMailAccount),
        macMail: { available: true, reason: 'ready', message: mail.message },
        setup: setupPayload(config),
      };
    }
    const setupState = connected.length
      ? 'ready'
      : config.redirectUriRegistered === false
        ? 'redirect-uri-mismatch'
        : config.oauthAppConfigured
          ? 'approval-needed'
          : 'needs-app-setup';
    const message = connected.length
      ? `Gmail connector ready for ${connected.length} account${connected.length === 1 ? '' : 's'}.`
      : setupState === 'redirect-uri-mismatch'
        ? `Gmail setup needs a Google OAuth redirect URI update. Add ${config.redirectUri} to Jasper's Google OAuth app before users connect.`
        : setupState === 'approval-needed'
          ? 'Gmail is ready for user approval. Connect Gmail opens Google sign-in; no Google Cloud setup is needed by the user.'
          : "Gmail is waiting on Jasper's Google OAuth app setup. Users should not create a Google Cloud app.";
    return {
      ok: true,
      message,
      provider: 'gmail',
      pendingAuthorization: pendingAuthorizationCount > 0,
      pendingAuthorizationCount,
      configured: Boolean(connected.length > 0 || config.oauthAppConfigured),
      ready: connected.length > 0,
      setupState,
      userActionRequired: setupState === 'approval-needed',
      ownerActionRequired: setupState === 'needs-app-setup' || setupState === 'redirect-uri-mismatch',
      accounts: accounts.map(publicAccount),
      ...(mail ? { macMail: { available: false, reason: mail.reason, message: mail.message } } : {}),
      setup: setupPayload(config),
    };
  }

  // Takes the JSON file Google offers for download on a "Web application"
  // client. Refusals say what to change in Google; none repeats the file.
  async function saveOAuthClient(args = {}) {
    const refuse = message => ({ ok: false, status: 'oauth-client-not-saved', message });
    const text = typeof args.clientConfigJson === 'string' ? args.clientConfigJson.trim() : '';
    if (!text) return refuse('Choose the sign-in file you downloaded from Google.');
    if (text.length > MAX_OAUTH_CLIENT_FILE_CHARS) return refuse('That file is too large to be a Google sign-in file.');
    if (oauthConfig().clientId) return refuse("This Mac's environment already names a Google sign-in client, and that one is used. Remove it there to use a saved file.");
    let file = null;
    try { file = JSON.parse(text); } catch { /* handled below */ }
    if (!file || typeof file !== 'object' || Array.isArray(file)) return refuse('That is not the JSON sign-in file from Google. Download it again from the client\'s page in Google Cloud.');
    if (file.type === 'service_account' || file.private_key) return refuse('That is a service account key, not a sign-in client. In Google Cloud, create an "OAuth client ID" of type "Web application" and download its file.');
    const redirect = redirectUri();
    if (!file.web && file.installed) return refuse(`That client is the "Desktop app" type. Create one of type "Web application" with this authorized redirect URI: ${redirect}`);
    if (!file.web || typeof file.web !== 'object') return refuse('That is not a Google sign-in client file. In Google Cloud, download the JSON for an "OAuth client ID" of type "Web application".');
    const client = parseGoogleOAuthClientConfig({ web: file.web });
    const clientId = oauthValue(client.clientId);
    const clientSecret = oauthValue(client.clientSecret);
    if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(clientId)) return refuse('That file has no Google client ID in it. Download it again from Google Cloud.');
    if (!clientSecret) return refuse('That file has no client secret in it. In Google Cloud, add a secret to the client and download the file again.');
    if (!client.redirectUris.includes(redirect)) return refuse(`The client in that file does not list Jasper's address. In Google Cloud, add ${redirect} under "Authorized redirect URIs", then download the file again.`);
    await transactions.run('oauth', () => writeJson(oauthClientPath, { clientId, clientSecret, redirectUris: client.redirectUris, savedAt: nowIso() }));
    return { ok: true, status: 'oauth-client-saved', message: 'Google sign-in file saved on this Mac. Connect Gmail is ready.' };
  }

  async function removeOAuthClient() {
    return transactions.run('oauth', async () => {
      await ensureStorage();
      await fs.rm(oauthClientPath, { force: true });
      // Each connected account keeps the client it signed in with.
      return { ok: true, status: 'oauth-client-removed', message: 'Google sign-in file removed from this Mac. Accounts that are already connected stay connected until you disconnect them.' };
    });
  }

  async function startOAuth(args = {}) {
    const config = await oauthConfigWithSaved(args);
    if (!config.clientId) {
      return {
        ok: false,
        message: "Gmail connection is waiting on Jasper's Google OAuth app setup. Once configured, Connect Gmail will open Google for approval; users do not need to create a Google Cloud app.",
        status: 'needs-app-setup',
        userActionRequired: false,
        ownerActionRequired: true,
        setup: setupPayload(config, {
          requiredEnv: ['GOOGLE_CLIENT_ID'],
          optionalEnv: ['GOOGLE_CLIENT_SECRET'],
          acceptedPaste: 'Advanced/dev only: Google OAuth Client ID or downloaded OAuth client JSON.',
          ownerAction: "Register the redirect URI on Jasper's Google OAuth app.",
        }),
      };
    }
    if (config.redirectUriRegistered === false) {
      return {
        ok: false,
        message: `Gmail cannot start because Google's OAuth client JSON does not list Jasper's active redirect URI: ${config.redirectUri}`,
        status: 'redirect-uri-mismatch',
        userActionRequired: false,
        ownerActionRequired: true,
        setup: setupPayload(config, {
          ownerAction: `Add ${config.redirectUri} as an authorized redirect URI for Jasper's Google OAuth client, then restart Gmail setup.`,
        }),
      };
    }
    const pkce = config.clientSecret ? null : createPkcePair();
    const state = crypto.randomBytes(32).toString('base64url');
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();
    await transactions.run('oauth', async () => {
      const states = await readJson(oauthStatePath, [], true);
      if (!Array.isArray(states)) throw privateDataError('Gmail private OAuth state is invalid.');
      const fresh = states.filter(item => new Date(item?.expiresAt || 0).getTime() > Date.now());
      fresh.unshift({
        state,
        createdAt,
        expiresAt,
        clientId: config.clientId,
        clientSecret: config.clientSecret,
        codeVerifier: pkce?.verifier || '',
        usesPkce: Boolean(pkce),
        redirectUri: config.redirectUri,
        accountIdHint: String(args.accountId || '').trim(),
        displayNameHint: String(args.displayName || '').trim(),
      });
      await writeJson(oauthStatePath, fresh.slice(0, 10));
    });
    const authParams = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: config.redirectUri,
      response_type: 'code',
      scope: GMAIL_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
    });
    if (pkce) {
      authParams.set('code_challenge', pkce.challenge);
      authParams.set('code_challenge_method', 'S256');
    }
    const authUrl = `${GOOGLE_AUTH_URL}?${authParams.toString()}`;
    return {
      ok: true,
      message: 'Google sign-in is ready. Approve Gmail access in the browser window, then return to Jasper.',
      authUrl,
      state,
      expiresAt,
      redirectUri: config.redirectUri,
      requiredScopes: GMAIL_SCOPES,
      usesPkce: Boolean(pkce),
      setup: setupPayload(config),
    };
  }

  async function oauthJson(url, options, generation) {
    if (generation !== authGeneration) throw new Error('Gmail authorization was cancelled by disconnect. Start setup again.');
    const controller = new AbortController();
    authRequests.add(controller);
    let onAbort;
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(new Error('Gmail authorization was cancelled or timed out. Start setup again.'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    const timer = setTimeout(() => controller.abort(), oauthTimeout);
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, { ...options, signal: controller.signal });
          const json = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(redact(json?.error_description || json?.error?.message || (typeof json?.error === 'string' ? json.error : '') || `Gmail authorization request failed (${response.status}).`, 500));
          return json;
        })(),
        cancelled,
      ]);
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', onAbort);
      authRequests.delete(controller);
    }
  }

  async function exchangeOAuthCode(stateRecord, code, generation) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable for Gmail OAuth exchange.');
    const body = new URLSearchParams({
      code,
      client_id: stateRecord.clientId,
      redirect_uri: stateRecord.redirectUri,
      grant_type: 'authorization_code',
    });
    if (stateRecord.clientSecret) body.set('client_secret', stateRecord.clientSecret);
    if (stateRecord.codeVerifier) body.set('code_verifier', stateRecord.codeVerifier);
    return oauthJson(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    }, generation);
  }

  async function gmailProfile(accessToken, generation) {
    return oauthJson(`${GMAIL_API_BASE}/profile`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    }, generation);
  }

  async function completeOAuthCallback(callbackUrl) {
    const url = new URL(callbackUrl, localAgentBaseUrl);
    const error = url.searchParams.get('error');
    const code = String(url.searchParams.get('code') || '').trim();
    const state = String(url.searchParams.get('state') || '').trim();
    if (!state || (!code && !error)) return { ok: false, message: 'Gmail OAuth callback is missing code or state.' };

    // Consume under the same lock as start/disconnect, before contacting Google.
    // A callback can therefore neither replay nor overwrite a newer state list.
    const claim = await transactions.run('oauth', async () => {
      const records = await readJson(oauthStatePath, [], true);
      if (!Array.isArray(records)) throw privateDataError('Gmail private OAuth state is invalid.');
      const stateRecord = records.find(item => item?.state === state);
      if (!stateRecord) return { ok: false, message: 'Gmail OAuth state was not found. Start setup again.' };
      await writeJson(oauthStatePath, records.filter(item => item?.state !== state));
      if (!(new Date(stateRecord.expiresAt || 0).getTime() > Date.now())) return { ok: false, message: 'Gmail OAuth state expired. Start setup again.' };
      if (error) return { ok: false, message: `Gmail OAuth was not completed: ${redact(error, 240)}` };
      activeAuthorizations.add(state);
      return { ok: true, stateRecord, generation: authGeneration };
    });
    if (!claim.ok) return claim;
    const { stateRecord, generation } = claim;
    try {
      const token = await exchangeOAuthCode(stateRecord, code, generation);
      const accessToken = String(token.access_token || '').trim();
      const refreshToken = String(token.refresh_token || '').trim();
      if (!accessToken) return { ok: false, message: 'Google did not return a usable Gmail access token.' };
      const grantedScopes = normalizeList(token.scope || GMAIL_SCOPES);
      const missingScopes = GMAIL_SCOPES.filter(scope => !grantedScopes.includes(scope));
      if (missingScopes.length) {
        return {
          ok: false,
          status: 'missing_required_scopes',
          message: `Google did not grant required Gmail scopes: ${missingScopes.join(', ')}. Start Gmail setup again and approve every requested permission.`,
          missingScopes,
          grantedScopes,
        };
      }
      const profile = await gmailProfile(accessToken, generation);
      const emailAddress = String(profile.emailAddress || '').trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+$/.test(emailAddress)) return { ok: false, message: 'Google did not confirm the Gmail account identity. Start setup again.' };
      return await transactions.run('oauth', async () => {
        if (generation !== authGeneration) return { ok: false, message: 'Gmail authorization was cancelled by disconnect. Start setup again.' };
        const existingAccounts = await readAccountsPrivate();
        const hintedAccount = existingAccounts.find(item => item.accountId === stateRecord.accountIdHint);
        if (hintedAccount && hintedAccount.emailAddress.toLowerCase() !== emailAddress) return { ok: false, message: 'Google signed in to a different Gmail account. Start a new connection for that account.' };
        const accountId = String(stateRecord.accountIdHint || emailAddress).trim();
        const sameAccount = existingAccounts.find(item => item.emailAddress.toLowerCase() === emailAddress && item.clientId === stateRecord.clientId);
        const durableToken = refreshToken || sameAccount?.refreshToken || '';
        if (!durableToken) return { ok: false, message: 'Google did not return offline Gmail access. Start setup again and approve access.' };
        const expiresIn = Number(token.expires_in || 0);
        const account = normalizeAccount({
          accountId,
          emailAddress,
          displayName: stateRecord.displayNameHint || emailAddress,
          accessToken,
          refreshToken: durableToken,
          tokenExpiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + Math.min(expiresIn, 31_536_000) * 1000).toISOString() : '',
          clientId: stateRecord.clientId,
          clientSecret: stateRecord.clientSecret,
          scopes: grantedScopes,
          lastSyncAt: nowIso(),
        });
        await writeAccountsPrivate([
          account,
          ...existingAccounts.filter(item => item.accountId !== account.accountId && item.emailAddress.toLowerCase() !== emailAddress),
        ]);
        return { ok: true, message: `Gmail connected for ${account.emailAddress}.`, account: publicAccount(account) };
      });
    } catch (error) {
      return { ok: false, message: redact(error?.message || 'Gmail authorization failed. Start setup again.', 500) };
    } finally {
      activeAuthorizations.delete(state);
    }
  }

  async function disconnectAccount(args = {}) {
    return transactions.run('oauth', async () => {
      const accountId = String(args.accountId || args.id || '').trim();
      const emailAddress = String(args.emailAddress || args.email || '').trim().toLowerCase();
      const cancelPendingOnly = args.cancelPendingOnly === true;
      const disconnectAll = args.all === true || args.disconnectAll === true || args.accountId === 'all';
      // Pending-only cancellation neither needs nor changes saved accounts.
      // Account removal still validates those authoritative bytes before writing.
      const accounts = cancelPendingOnly ? [] : await readAccountsPrivate();
      const connectedBefore = cancelPendingOnly ? null : accounts.filter(account => account.connected).length;
      const cleanupSkipped = [];
      let states = null;
      try {
        const saved = await readJson(oauthStatePath, [], true);
        if (!Array.isArray(saved)) throw privateDataError('Gmail private OAuth state is invalid.');
        states = saved;
      } catch (error) {
        // Cancellation replaces pending state with []; a failed count must not
        // prevent it. The write below must still succeed before reporting success.
        logDataFailure('pending state count', error);
        cleanupSkipped.push({ file: 'oauth-states.json', status: dataFailureStatus(error) });
      }
      // Staged approvals are authoritative. Cancellation does not inspect them;
      // account removal still must invalidate them before a future reconnect.
      const actions = cancelPendingOnly ? [] : await readJson(stagedPath, [], true);
      if (!Array.isArray(actions) || actions.some(action => !action || typeof action !== 'object' || Array.isArray(action))) throw privateDataError('Gmail private staged actions are invalid.');
      const shouldRemove = account => {
        if (cancelPendingOnly) return false;
        if (disconnectAll) return true;
        if (accountId && account.accountId === accountId) return true;
        if (emailAddress && String(account.emailAddress || '').toLowerCase() === emailAddress) return true;
        return !accountId && !emailAddress && accounts.length === 1;
      };
      const matched = accounts.filter(shouldRemove);
      if (matched.some(account => account.source === 'env')) {
        return {
          ok: false,
          message: 'This Gmail account is configured from an environment variable. Remove JASPER_GMAIL_ACCOUNTS_JSON from the runtime environment to disconnect it.',
          status: 'env-backed-account', removed: 0, remaining: accounts.map(publicAccount),
        };
      }
      const remaining = accounts.filter(account => !shouldRemove(account));
      const removed = accounts.length - remaining.length;
      if (!removed && !disconnectAll && !cancelPendingOnly) {
        return {
          ok: false,
          message: accountId || emailAddress ? 'No matching Gmail account was found to disconnect.' : 'Choose a Gmail account to disconnect, or pass all=true to remove every local Gmail token.',
          removed: 0, remaining: accounts.map(publicAccount),
        };
      }
      // Cancel all in-flight sign-ins because their account identity is not yet
      // verified. Do not hold this lock while waiting for network cancellation.
      const pendingCancelled = states === null ? null
        : states.filter(item => new Date(item?.expiresAt || 0).getTime() > Date.now()).length + activeAuthorizations.size;
      authGeneration += 1;
      for (const controller of authRequests) controller.abort();
      activeAuthorizations.clear();
      const removedIds = new Set(matched.map(account => account.accountId));
      for (const id of removedIds) accountGenerations.set(id, (accountGenerations.get(id) || 0) + 1);
      for (const request of dataRequests) if (removedIds.has(request.accountId)) request.controller.abort();
      if (!cancelPendingOnly) {
        await writeJson(stagedPath, actions.filter(action => !removedIds.has(action.accountId) && !disconnectAll));
      }
      await writeJson(oauthStatePath, []);
      if (!cancelPendingOnly) await writeAccountsPrivate(remaining);
      if (!cancelPendingOnly) {
        try {
          const cache = await readJson(triagePath, { items: [] }, true);
          if (!Array.isArray(cache?.items) || cache.items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) throw privateDataError('Gmail private triage cache is invalid.');
          await writeJson(triagePath, { ...cache, items: cache.items.filter(item => !removedIds.has(item.accountId) && !disconnectAll) });
        } catch (error) {
          logDataFailure('derived cache cleanup', error);
          cleanupSkipped.push({ file: 'triage-cache.json', status: dataFailureStatus(error) });
        }
      }
      return {
        ok: true,
        message: `${cancelPendingOnly ? 'Saved Gmail accounts were left unchanged.' : removed ? `Disconnected ${removed} Gmail account${removed === 1 ? '' : 's'} from Jasper on this Mac.` : 'No Gmail accounts were connected.'}${pendingCancelled === null ? ' Pending Gmail sign-ins were cancelled; the previous pending count could not be read.' : pendingCancelled ? ' Pending Gmail sign-ins were cancelled.' : ' No pending Gmail sign-ins needed cancellation.'} Previously accepted Gmail actions cannot be undone by disconnecting.${cleanupSkipped.some(item => item.file === 'triage-cache.json') ? ' Local triage cache cleanup did not complete. Unreadable cache files were left untouched.' : ''}`,
        removed, connectedBefore, pendingCancelled, cleanupSkipped, accountsInspected: !cancelPendingOnly,
        connectedAfter: cancelPendingOnly ? null : remaining.filter(account => account.connected).length,
        accounts: remaining.map(publicAccount),
      };
    });
  }

  function assertCurrentGeneration(account) {
    if ((accountGenerations.get(account.accountId) || 0) !== account.connectionGeneration) {
      throw new Error('Gmail account was disconnected. No further action steps will run.');
    }
  }

  async function gmailRequest(account, url, options, readResponse) {
    await transactions.run('oauth', async () => {
      assertCurrentGeneration(account);
      const accounts = await readAccountsPrivate();
      if (!accounts.some(item => item.connected && item.accountId === account.accountId && item.emailAddress === account.emailAddress)) {
        throw new Error('The selected Gmail account is no longer connected.');
      }
    });
    assertCurrentGeneration(account);
    const controller = new AbortController();
    const request = { accountId: account.accountId, controller };
    dataRequests.add(request);
    let onAbort;
    const cancelled = new Promise((_, reject) => {
      onAbort = () => reject(new Error('Gmail request was cancelled or timed out. Gmail may already have accepted an action; check Gmail before trying it again.'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    const timer = setTimeout(() => controller.abort(), gmailTimeout);
    try {
      return await Promise.race([
        (async () => {
          const response = await fetchImpl(url, { ...options, signal: controller.signal });
          const result = await readResponse(response);
          assertCurrentGeneration(account);
          return result;
        })(),
        cancelled,
      ]);
    } finally {
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', onAbort);
      dataRequests.delete(request);
    }
  }

  async function accessTokenFor(account) {
    if (fixtures) return account.accessToken || 'fixture-token';
    const expiresAt = account.tokenExpiresAt ? new Date(account.tokenExpiresAt).getTime() : 0;
    if (account.accessToken && (!expiresAt || expiresAt > Date.now() + 60_000)) return account.accessToken;
    if (!account.refreshToken || !account.clientId) return account.accessToken;
    if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable for Gmail token refresh.');
    const body = new URLSearchParams({
      client_id: account.clientId,
      refresh_token: account.refreshToken,
      grant_type: 'refresh_token',
    });
    if (account.clientSecret) body.set('client_secret', account.clientSecret);
    return gmailRequest(account, GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    }, async response => {
      if (!response.ok) throw new Error(`Gmail token refresh failed (${response.status}).`);
      const json = await response.json();
      return String(json.access_token || '');
    });
  }

  async function gmailFetch(account, endpoint, options = {}) {
    if (typeof fetchImpl !== 'function') throw new Error('fetch is unavailable for Gmail API calls.');
    const token = await accessTokenFor(account);
    if (!token) throw new Error(`Missing Gmail access token for ${account.emailAddress || account.accountId}.`);
    return gmailRequest(account, `${GMAIL_API_BASE}${endpoint}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    }, async response => {
      const text = await response.text();
      // Proxies and captive portals can return HTML; treat unparseable bodies as
      // API errors instead of throwing a SyntaxError past the callers.
      let json = {};
      let parseFailed = false;
      if (text) {
        try {
          json = JSON.parse(text);
        } catch {
          parseFailed = true;
        }
      }
      if (!response.ok || parseFailed) {
        const message = parseFailed
          ? `Gmail API returned a non-JSON response (${response.status}).`
          : (json?.error?.message || `Gmail API failed (${response.status}).`);
        throw new Error(redact(message, 500));
      }
      return json;
    });
  }

  function fixtureThreads(account) {
    return fixtures.threads.filter(thread => thread.accountId === account.accountId
      || (thread.accountId === undefined && fixtures.accounts?.length === 1));
  }

  async function fetchThread(account, threadId) {
    if (fixtures?.threads) {
      const thread = fixtureThreads(account).find(item => String(item.id || item.threadId) === String(threadId));
      if (!thread) throw new Error(`Fixture thread ${threadId} not found.`);
      return publicThreadSummary(account, { ...thread, id: thread.id || thread.threadId });
    }
    const thread = await gmailFetch(account, `/threads/${encodeURIComponent(threadId)}?format=full`);
    return publicThreadSummary(account, thread);
  }

  // Only the ordinary all-account inbox belongs in the dashboard cache.
  // Account searches and custom windows read their own results without
  // replacing saved drafts or the list shown when the dashboard next opens.
  function isDefaultDigest(args) {
    return args.accountId === undefined && !String(args.query || '').trim()
      && args.lookbackDays === undefined && args.days === undefined;
  }

  async function digestSource(args) {
    const source = await activeSource();
    const connected = source.accounts.filter(account => account.connected);
    const id = typeof args.accountId === 'string' ? args.accountId.trim() : '';
    const accounts = args.accountId === undefined ? connected : connected.filter(account => account.accountId === id);
    return { ...source, accounts };
  }

  const missingDigestAccount = () => ({ ok: false, message: 'Choose an exact connected email account.', items: [], counts: digestCounts([]) });

  async function listRecentThreads(source, args) {
    const accounts = source.accounts;
    if (source.kind === 'mac-mail') {
      const listing = await macMail.listThreads({ ...args, accountId: args.accountId === undefined ? undefined : accounts[0].accountId });
      return { ...listing, threads: (listing.threads || []).map(macMailThreadSummary) };
    }
    if (!accounts.length) {
      return {
        ok: false,
        message: source.macMail?.message
          ? `No connected email. ${source.macMail.message}`
          : 'No connected Gmail accounts. Configure JASPER_GMAIL_ACCOUNTS_JSON or the Gmail accounts file.',
        accounts: [],
      };
    }
    const limit = clampNumber(args.limit, 1, 50, DEFAULT_LIMIT);
    const lookbackDays = clampNumber(args.lookbackDays || args.days, 1, 30, DEFAULT_LOOKBACK_DAYS);
    const query = String(args.query || '').trim() || `in:inbox newer_than:${lookbackDays}d`;
    const threads = [];
    const errors = [];
    for (const account of accounts) {
      try {
        if (fixtures?.threads) {
          for (const thread of fixtureThreads(account).slice(0, limit)) {
            threads.push(publicThreadSummary(account, { ...thread, id: thread.id || thread.threadId }));
          }
          continue;
        }
        const list = await gmailFetch(account, `/threads?q=${encodeURIComponent(query)}&maxResults=${limit}`);
        const ids = Array.isArray(list.threads) ? list.threads.map(thread => thread.id).filter(Boolean).slice(0, limit) : [];
        const fetched = await Promise.all(ids.map(id => fetchThread(account, id).catch(error => {
          errors.push({ accountId: account.accountId, threadId: id, message: redact(error.message || error, 300) });
          return null;
        })));
        threads.push(...fetched.filter(Boolean));
      } catch (error) {
        errors.push({ accountId: account.accountId, message: redact(error.message || error, 300) });
      }
    }
    return { ok: errors.length < accounts.length, message: `Loaded ${threads.length} Gmail thread${threads.length === 1 ? '' : 's'}.`, threads, errors };
  }

  async function classifyEmails(args = {}) {
    return classifyFromSource(await digestSource(args), args);
  }

  async function classifyFromSource(source, args) {
    if (args.accountId !== undefined && !source.accounts.length) return missingDigestAccount();
    const accountById = new Map(source.accounts.map(account => [account.accountId, account]));
    const listing = await listRecentThreads(source, args);
    if (!listing.ok && !listing.threads?.length) return listing;
    const mac = source.kind === 'mac-mail';
    let items = (listing.threads || [])
      .filter(thread => accountById.has(thread.accountId))
      .map(thread => {
        const item = classifyThread(accountById.get(thread.accountId), thread);
        return mac ? { ...item, source: 'mac-mail', ...(thread.openUrl ? { openUrl: thread.openUrl } : {}) } : item;
      }).sort(sortTriage);
    const updatedAt = nowIso();
    await transactions.run('oauth', async () => {
      if (!mac) {
        const current = await readAccountsPrivate();
        items = items.filter(item => current.some(account => account.connected && account.accountId === item.accountId)
          && accountById.get(item.accountId).connectionGeneration === (accountGenerations.get(item.accountId) || 0));
      }
      if (args.persist !== false && isDefaultDigest(args) && !listing.errors?.length) {
        // An individual draft may have been saved before the first full scan.
        const previous = await readJson(triagePath, null);
        const drafts = new Map((Array.isArray(previous?.items) ? previous.items : [])
          .filter(item => item?.draftSource === source.kind && item.status === 'drafted' && item.draftReply)
          .map(item => [item.id, item]));
        items = items.map(item => {
          const draft = drafts.get(item.id);
          if (!draft || draft.accountId !== item.accountId || draft.threadId !== item.threadId || draft.receivedAt !== item.receivedAt) return item;
          return { ...item, status: 'drafted', draftReply: draft.draftReply, draftSource: source.kind, confidence: draft.confidence };
        });
        await writeJson(triagePath, {
          source: source.kind, updatedAt, query: '', accountScoped: true,
          inboxAccounts: [...accountById.keys()].sort(),
          scanLimit: clampNumber(args.limit, 1, 50, DEFAULT_LIMIT), items,
        });
      }
    });
    return {
      ok: true,
      message: `Classified ${items.length} email thread${items.length === 1 ? '' : 's'}${mac ? " from the Mac's Mail app" : ''}.`,
      updatedAt,
      items,
      errors: listing.errors || [],
      counts: digestCounts(items),
    };
  }

  function digestCounts(items) {
    return {
      total: items.length,
      urgent: items.filter(item => item.priority >= 4).length,
      needsReply: items.filter(item => item.needsReply).length,
      draftsReady: items.filter(item => item.draftReply).length,
      fyi: items.filter(item => item.category === 'fyi' || item.category === 'newsletter_bulk').length,
    };
  }

  async function readDigest(args = {}) {
    const force = args.refresh === true || args.force === true;
    const cached = isDefaultDigest(args) ? await readJson(triagePath, null) : null;
    const source = await digestSource(args);
    const accounts = source.accounts;
    if (!accounts.length) {
      if (args.accountId !== undefined) return missingDigestAccount();
      return {
        ok: true,
        message: source.macMail?.message || 'No connected Gmail accounts. Configure Gmail to enable email triage.',
        updatedAt: nowIso(),
        setupRequired: true,
        items: [],
        counts: digestCounts([]),
      };
    }
    const ids = accounts.map(account => account.accountId).sort();
    // The oldest Gmail cache format contained only the full-inbox item list.
    // Intermediate caches with a query but no scan scope must be refreshed.
    const legacyGmail = source.kind === 'gmail' && Array.isArray(cached?.items) && !('source' in cached) && !('query' in cached);
    const sameInbox = cached?.source === source.kind && cached.query === ''
      && JSON.stringify(cached.inboxAccounts) === JSON.stringify(ids)
      && cached.scanLimit >= clampNumber(args.limit, 1, 50, DEFAULT_LIMIT);
    let items = Array.isArray(cached?.items) && (legacyGmail || sameInbox)
      ? cached.items.filter(item => ids.includes(item?.accountId)) : [];
    let updatedAt = cached?.updatedAt || nowIso();
    if (force || !items.length) {
      const classified = await classifyFromSource(source, args);
      if (!classified.ok) return classified;
      items = classified.items;
      updatedAt = classified.updatedAt;
    }
    const limit = clampNumber(args.limit, 1, 20, 8);
    const visible = items.sort(sortTriage).slice(0, limit);
    return {
      ok: true,
      message: visible.length ? `${visible.length} prioritized email${visible.length === 1 ? '' : 's'} ready.` : 'Nothing in email needs attention right now.',
      updatedAt,
      items: visible,
      counts: digestCounts(items),
    };
  }

  function selectedConnectedAccount(accounts, accountId) {
    const connected = accounts.filter(account => account.connected);
    if (accountId !== undefined) {
      const id = typeof accountId === 'string' ? accountId.trim() : '';
      return id ? connected.find(account => account.accountId === id) : undefined;
    }
    return connected.length === 1 ? connected[0] : undefined;
  }

  async function getThread(args = {}) {
    const threadId = String(args.threadId || args.id || '').trim();
    if (!threadId) return { ok: false, message: 'get_email_thread requires threadId.' };
    const source = await activeSource();
    if (source.kind === 'mac-mail') {
      const raw = await macMail.getThread({ threadId, accountId: args.accountId });
      if (!raw) return { ok: false, message: !args.accountId && source.accounts.length > 1
        ? 'Choose the exact Mail account for that thread.'
        : "That email is no longer in the Mac's Mail app." };
      const thread = macMailThreadSummary(raw);
      return {
        ok: true,
        message: `Loaded email thread "${thread.subject}".`,
        thread: { ...thread, messages: thread.messages.map(message => ({ ...message, body: undefined })) },
      };
    }
    const accounts = source.accounts;
    const account = selectedConnectedAccount(accounts, args.accountId);
    if (!account) return { ok: false, message: 'Choose the exact connected Gmail account for this thread; omission is allowed only when exactly one account is connected.' };
    const thread = await fetchThread(account, threadId);
    const safeThread = {
      ...thread,
      messages: thread.messages.map(message => ({
        ...message,
        body: undefined,
        bodyExcerpt: message.bodyExcerpt,
      })),
    };
    return { ok: true, message: `Loaded email thread "${thread.subject}".`, thread: safeThread };
  }

  async function draftReply(args = {}) {
    const threadId = String(args.threadId || args.id || '').trim();
    if (!threadId) return { ok: false, message: 'draft_email_reply requires threadId.' };
    const source = await activeSource();
    const accounts = source.accounts;
    const account = selectedConnectedAccount(accounts, args.accountId);
    if (!account) return { ok: false, message: 'Choose the exact connected Gmail account for this thread; omission is allowed only when exactly one account is connected.' };
    let thread;
    if (source.kind === 'mac-mail') {
      const raw = await macMail.getThread({ threadId, accountId: account.accountId });
      if (!raw) return { ok: false, message: "That email is no longer in the Mac's Mail app.", threadId, accountId: account.accountId };
      thread = macMailThreadSummary(raw);
    } else {
      thread = await fetchThread(account, threadId);
    }
    const triageItem = classifyThread(account, thread);
    const draft = createReplyDraft(thread, triageItem);
    if (!draft.ok) return { ok: false, ...draft, threadId, accountId: account.accountId };
    const item = {
      ...triageItem,
      draftSource: source.kind,
      draftReply: draft.draftReply,
      status: 'drafted',
      confidence: draft.confidence,
    };
    await mergeTriageItem(item);
    return {
      ok: true,
      message: 'Draft reply prepared. Review before staging any send.',
      threadId,
      accountId: account.accountId,
      item,
      draftReply: draft.draftReply,
      confidence: draft.confidence,
      reason: draft.reason,
    };
  }

  async function mergeTriageItem(item) {
    return transactions.run('oauth', async () => {
      const { accounts } = await activeSource();
      if (!accounts.some(account => account.connected && account.accountId === item.accountId)) return;
      const cache = await readJson(triagePath, { updatedAt: nowIso(), items: [] }).catch(error => {
        if (error?.code === 'JASPER_DATALESS_FILE_UNAVAILABLE') return null;
        throw error;
      });
      if (!cache) return; // Keep the unavailable cache rather than replace it with this one item.
      const items = Array.isArray(cache.items) ? cache.items : [];
      const index = items.findIndex(existing => existing.id === item.id);
      if (index >= 0) items[index] = { ...items[index], ...item };
      else {
        // A one-thread draft cannot become an authoritative full-inbox list.
        items.unshift(item);
        cache.query ??= '';
        cache.scanLimit = 0;
      }
      await writeJson(triagePath, { ...cache, updatedAt: nowIso(), items: items.sort(sortTriage) });
    });
  }

  async function stageAction(args = {}) {
    return transactions.run('oauth', async () => {
      const type = String(args.type || args.emailAction || args.actionType || '').trim();
      if (!type) return { ok: false, message: 'stage_email_action requires a type.' };
      if (['delete', 'forward'].includes(type)) return { ok: false, message: `${type} is not supported in email v1.` };
      if (/^mail-/.test(String(args.accountId || '').trim())) return { ok: false, message: macMailOnly };
      if (!['create_draft', 'send_reply', 'send_draft', 'archive', 'label', 'mark_read'].includes(type)) {
        return { ok: false, message: `Unsupported email action "${type}".` };
      }
      const accounts = await readAccountsPrivate();
      const account = accounts.find(item => item.connected && item.accountId === String(args.accountId || '').trim());
      if (!account) return { ok: false, message: 'Choose the exact connected Gmail account before staging an action.' };
      const staged = {
        id: createId('email_stage'),
        type,
        accountId: account.accountId,
        emailAddress: account.emailAddress,
        threadId: String(args.threadId || '').trim(),
        draftId: String(args.draftId || '').trim(),
        to: String(args.to || '').trim(),
        subject: normalizeSubject(args.subject || ''),
        body: String(args.body || args.draftReply || '').trim(),
        labelIds: normalizeList(args.labelIds || args.labels),
        createdAt: nowIso(),
        expiresAt: new Date(Date.now() + STAGED_TTL_MS).toISOString(),
        status: 'staged',
      };
      if (!staged.threadId && !staged.draftId) return { ok: false, message: 'Email action requires threadId or draftId.' };
      if (['create_draft', 'send_reply'].includes(type) && (!staged.to || !staged.body)) {
        return { ok: false, message: 'Staged draft/send requires recipient and body.' };
      }
      const actions = await readJson(stagedPath, [], true);
      if (!Array.isArray(actions) || actions.some(action => !action || typeof action !== 'object' || Array.isArray(action))) throw privateDataError('Gmail private staged actions are invalid.');
      const fresh = actions.filter(action => new Date(action.expiresAt || 0).getTime() > Date.now());
      fresh.unshift(staged);
      await writeJson(stagedPath, fresh.slice(0, 20));
      await mergeTriageStatus(staged.threadId, staged.accountId, 'staged');
      return {
        ok: true,
        message: `Email action staged: ${type}. Confirm within 10 minutes before Jasper changes Gmail.`,
        stagedAction: publicStagedAction(staged),
      };
    });
  }

  async function mergeTriageStatus(threadId, accountId, status) {
    return transactions.run('oauth', async () => {
      const cache = await readJson(triagePath, { updatedAt: nowIso(), items: [] }).catch(error => {
        if (error?.code === 'JASPER_DATALESS_FILE_UNAVAILABLE') return null;
        throw error;
      });
      if (!cache) return;
      const items = Array.isArray(cache.items) ? cache.items : [];
      const index = items.findIndex(item => item.threadId === threadId && item.accountId === accountId);
      if (index >= 0) {
        items[index] = { ...items[index], status };
        await writeJson(triagePath, { ...cache, updatedAt: nowIso(), items });
      }
    });
  }

  function publicStagedAction(action) {
    return {
      id: action.id,
      type: action.type,
      accountId: action.accountId,
      emailAddress: action.emailAddress || '',
      threadId: action.threadId,
      draftId: action.draftId,
      to: action.to,
      subject: action.subject,
      body: action.body,
      labelIds: action.labelIds,
      createdAt: action.createdAt,
      expiresAt: action.expiresAt,
      status: action.status,
      requiresConfirmation: true,
    };
  }

  async function confirmAction(args = {}) {
    const id = String(args.id || args.stagedActionId || '').trim();
    if (!id) return { ok: false, message: 'confirm_email_action requires stagedActionId.' };
    if (args.confirmed !== true) return { ok: false, status: 'confirmation-required', message: 'Confirm this staged email action before execution.' };
    const claim = await transactions.run('oauth', async () => {
      const actions = await readJson(stagedPath, [], true);
      if (!Array.isArray(actions) || actions.some(action => !action || typeof action !== 'object' || Array.isArray(action))) throw privateDataError('Gmail private staged actions are invalid.');
      const action = actions.find(item => item.id === id);
      if (!action) return { ok: false, message: 'Staged email action was not found or was cancelled by disconnect.' };
      if (!(new Date(action.expiresAt || 0).getTime() > Date.now())) return { ok: false, message: 'Staged email action expired. Stage it again before confirming.' };
      const accounts = await readAccountsPrivate();
      const account = accounts.find(item => item.accountId === action.accountId && item.connected && (!action.emailAddress || item.emailAddress === action.emailAddress));
      if (!account) return { ok: false, message: 'The Gmail account approved for this action is no longer connected. Stage a new action for a connected account.' };
      // Consume approval before dispatch. Concurrent confirmation cannot send it
      // twice, and disconnect cannot restore a stale staged-file snapshot.
      await writeJson(stagedPath, actions.filter(item => item.id !== id));
      return { ok: true, account, action };
    });
    if (!claim.ok) return claim;
    const { account, action } = claim;
    try {
      assertCurrentGeneration(account);
      let result;
      if (fixtures) {
        result = { ok: true, fixture: true, gmailResult: { id: action.draftId || createId('gmail_fixture') } };
      } else if (action.type === 'create_draft' || action.type === 'send_reply') {
        const raw = gmailRawMessage({ to: action.to, subject: action.subject, body: action.body, from: account.emailAddress });
        const draft = await gmailFetch(account, '/drafts', { method: 'POST', body: JSON.stringify({ message: { raw, threadId: action.threadId } }) });
        result = action.type === 'send_reply'
          ? { draft, sent: await gmailFetch(account, `/drafts/${encodeURIComponent(draft.id)}/send`, { method: 'POST' }) }
          : { draft };
      } else if (action.type === 'send_draft') {
        result = { sent: await gmailFetch(account, `/drafts/${encodeURIComponent(action.draftId)}/send`, { method: 'POST' }) };
      } else if (action.type === 'archive') {
        result = await gmailFetch(account, `/threads/${encodeURIComponent(action.threadId)}/modify`, {
          method: 'POST',
          body: JSON.stringify({ removeLabelIds: ['INBOX'] }),
        });
      } else if (action.type === 'mark_read') {
        result = await gmailFetch(account, `/threads/${encodeURIComponent(action.threadId)}/modify`, {
          method: 'POST',
          body: JSON.stringify({ removeLabelIds: ['UNREAD'] }),
        });
      } else if (action.type === 'label') {
        result = await gmailFetch(account, `/threads/${encodeURIComponent(action.threadId)}/modify`, {
          method: 'POST',
          body: JSON.stringify({ addLabelIds: action.labelIds }),
        });
      }
      await mergeTriageStatus(action.threadId, action.accountId, 'completed');
      await notificationCenter?.queueNotification?.({
        type: 'email.action.confirmed',
        source: 'email',
        title: 'Email Action Confirmed',
        message: `Confirmed email action: ${action.type}.`,
        spokenText: `Email action confirmed: ${action.type.replace(/_/g, ' ')}.`,
        priority: action.type.includes('send') ? 'time_sensitive' : 'normal',
        dedupeKey: `email:${id}:confirmed`,
        metadata: { stagedActionId: id, type: action.type, threadId: action.threadId },
      }).catch(() => undefined);
      return {
        ok: true,
        message: `Confirmed email action: ${action.type}.`,
        confirmed: true,
        stagedAction: publicStagedAction({ ...action, status: 'completed' }),
        result,
      };
    } catch (error) {
      return { ok: false, status: 'email-action-incomplete', message: `${redact(error?.message || 'Gmail action failed.', 300)} The approval was consumed; check Gmail before staging another action because a request may already have been accepted.` };
    }
  }

  return {
    status,
    startOAuth,
    completeOAuthCallback,
    saveOAuthClient,
    removeOAuthClient,
    disconnectAccount,
    listAccounts: async () => {
      const accounts = await readAccountsPrivate();
      return { ok: true, message: `Found ${accounts.length} Gmail account${accounts.length === 1 ? '' : 's'}.`, accounts: accounts.map(publicAccount) };
    },
    readDigest,
    classifyEmails,
    getThread,
    draftReply,
    stageAction,
    confirmAction,
    _test: {
      classifyThread,
      createReplyDraft,
      scanUntrustedText,
    },
  };
}
