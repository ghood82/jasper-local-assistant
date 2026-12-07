import crypto from 'node:crypto';

export const CHAT_EVENT_VERSION = 1;
export const MAX_COMMENT_CHARS = 500;
export const PLATFORMS = Object.freeze(['youtube', 'tiktok', 'fixture']);
export const ROLES = Object.freeze(['host', 'moderator', 'member', 'paid', 'self']);

const MAX_ID_CHARS = 200;
const MAX_DISPLAY_NAME_CHARS = 80;
const MAX_PLATFORM_TIME_CHARS = 64;
const REQUIRED_FIELDS = ['v', 'seq', 'streamId', 'platform', 'id', 'idKind', 'authorId', 'displayName', 'text', 'observedAt', 'roles', 'self', 'backfill'];
const ALLOWED_FIELDS = new Set([...REQUIRED_FIELDS, 'platformTime']);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/g;

export function boundText(value, maxChars) {
  const cleaned = String(value ?? '').replace(CONTROL_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();
  const points = Array.from(cleaned);
  return points.length > maxChars ? points.slice(0, maxChars).join('').trimEnd() : cleaned;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function boundedString(value, maxChars) {
  return typeof value === 'string' && value.length > 0 && value.length <= maxChars;
}

export function validateChatEvent(input) {
  const problems = [];
  if (!isPlainObject(input)) return { ok: false, error: 'invalid_event', problems: ['not_an_object'] };
  for (const key of Object.keys(input)) if (!ALLOWED_FIELDS.has(key)) problems.push(`unknown_field:${key}`);
  for (const key of REQUIRED_FIELDS) if (!(key in input)) problems.push(`missing:${key}`);
  if (problems.length) return { ok: false, error: 'invalid_event', problems };

  const { platform } = input;
  if (input.v !== CHAT_EVENT_VERSION) problems.push('v');
  if (!Number.isSafeInteger(input.seq) || input.seq < 0) problems.push('seq');
  if (!PLATFORMS.includes(platform)) problems.push('platform');
  if (!boundedString(input.streamId, MAX_ID_CHARS) || !input.streamId.startsWith(`${platform}:`) || input.streamId.length <= platform.length + 1) problems.push('streamId');
  if (!['native', 'fallback'].includes(input.idKind)) problems.push('idKind');
  if (!boundedString(input.id, MAX_ID_CHARS) || !input.id.startsWith(`${platform}:`) || input.id.length <= platform.length + 1) problems.push('id');
  else if ((input.idKind === 'fallback') !== input.id.startsWith(`${platform}:fb:`)) problems.push('idKind');
  if (!boundedString(input.authorId, MAX_ID_CHARS)) problems.push('authorId');
  if (typeof input.displayName !== 'string') problems.push('displayName');
  if (typeof input.text !== 'string') problems.push('text');
  if (typeof input.observedAt !== 'string' || !Number.isFinite(Date.parse(input.observedAt))) problems.push('observedAt');
  if ('platformTime' in input && !boundedString(input.platformTime, MAX_PLATFORM_TIME_CHARS)) problems.push('platformTime');
  if (!Array.isArray(input.roles) || input.roles.length > ROLES.length || input.roles.some(role => !ROLES.includes(role))) problems.push('roles');
  if (typeof input.self !== 'boolean') problems.push('self');
  if (typeof input.backfill !== 'boolean') problems.push('backfill');
  if (problems.length) return { ok: false, error: 'invalid_event', problems };

  const event = {
    v: CHAT_EVENT_VERSION,
    seq: input.seq,
    streamId: input.streamId,
    platform,
    id: input.id,
    idKind: input.idKind,
    authorId: input.authorId,
    displayName: boundText(input.displayName, MAX_DISPLAY_NAME_CHARS),
    text: boundText(input.text, MAX_COMMENT_CHARS),
    observedAt: input.observedAt,
    roles: [...new Set(input.roles)],
    self: input.self,
    backfill: input.backfill,
  };
  if ('platformTime' in input) event.platformTime = input.platformTime;
  return { ok: true, event };
}

export function fallbackEventId({ platform, authorId, text, platformTime = '' }) {
  const digest = crypto.createHash('sha256')
    .update(JSON.stringify([platform, authorId, boundText(text, MAX_COMMENT_CHARS), platformTime]))
    .digest('hex');
  return `${platform}:fb:${digest.slice(0, 24)}`;
}

export function dedupeKey(event) {
  return `${event.streamId}|${event.id}`;
}
