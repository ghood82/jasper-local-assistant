// Markers of the owner's private details that must never ship in a release
// build or the public source copy: personal and work email addresses, work
// domains, a Mapbox account name and the home-folder name of the build Mac.
//
// Only salted SHA-256 hashes are kept here, so the source can be public without
// spelling the details out. The scan hashes every email address, domain and
// word in a text and compares the hashes.

import crypto from 'node:crypto';

const SALT = 'jasper-private-marker:';

export const markerHash = value => crypto.createHash('sha256').update(SALT + String(value).toLowerCase()).digest('hex');

export const PRIVATE_RELEASE_MARKERS = {
  email: [
    '659d71509231fba52d70ecd2f7dc08dc3b61f009767f37650719d7601786c6a6',
    'a44e1aaf40a6b435d83994aa933668bc410418139d720572be91874f1350d187',
    '048b07ecc7337a77b994c33907c15b8429d105aa0537f27da311b4fb7d537ad0',
    '7a4d3abb26b8d026ca1eb58b4919641d45e057afdbdd5f404ff06ab3f7a73208',
    'ab503aec1f1e09d1f0f74a88b52724bd8f8e28b897c533ecb9b83924005506c8',
  ],
  domain: [
    '485480de4190b2364d4a58671e0a8d26aa60a8a2077602f9ca0a48ab26a667ab',
    '68be025c6e9979806ec52873da70216f3328678fe2d86b2da71bbe417555ae5b',
  ],
  // A Mapbox account name and the build Mac's home-folder name.
  word: [
    '6b721438b151d8ebbf278a3fa76f61c3b78c0c3777dd2d1f346755510a4022d7',
    '8be9eed7be2cc03aed9a0eb8ef981b979534c4650f9d1b670c6b848197d686d7',
  ],
};

const KIND_LABELS = {
  email: 'personal email marker',
  domain: 'personal domain marker',
  word: 'personal account or machine marker',
  mapboxToken: 'personal Mapbox token marker',
};

// One character class per pattern, so scanning stays linear: release files
// include long unbroken runs (minified code, encoded data).
const TOKEN_PATTERN = /[a-z0-9._%+@-]+/g;
const WORD_PATTERN = /[a-z0-9]+/g;
const MAPBOX_TOKEN_PATTERN = /pk\.(eyJ[A-Za-z0-9_-]+)/g;

// A domain and its parent domains, up to five labels.
const domainSuffixes = domain => {
  const parts = domain.split('.').filter(Boolean);
  const suffixes = [];
  for (let i = Math.max(0, parts.length - 5); i < parts.length - 1; i += 1) suffixes.push(parts.slice(i).join('.'));
  return suffixes;
};

const emailsAndDomains = text => {
  const emails = new Set();
  const domains = new Set();
  for (const token of new Set(text.match(TOKEN_PATTERN) || [])) {
    const atParts = token.split('@');
    for (let i = 1; i < atParts.length; i += 1) {
      const host = atParts[i].match(/^[a-z0-9.-]*/)[0].split('.').filter(Boolean).join('.');
      if (atParts[i - 1] && host.includes('.')) emails.add(`${atParts[i - 1]}@${host}`);
    }
    for (const piece of token.split(/[_%+@]+/)) {
      if (piece.includes('.')) for (const suffix of domainSuffixes(piece)) domains.add(suffix);
    }
  }
  return { emails, domains };
};

// Release files repeat the same words constantly; hash each one once.
const hashCache = new Map();
const cachedHash = value => {
  let hash = hashCache.get(value);
  if (!hash) {
    if (hashCache.size >= 500000) hashCache.clear();
    hash = markerHash(value);
    hashCache.set(value, hash);
  }
  return hash;
};

const mapboxAccounts = text => {
  const accounts = new Set();
  for (const [, payload] of text.matchAll(MAPBOX_TOKEN_PATTERN)) {
    try {
      const account = Buffer.from(payload, 'base64url').toString('utf8').match(/"u"\s*:\s*"([^"]+)"/)?.[1];
      if (account) accounts.add(account);
    } catch {
      // Not a decodable token; nothing to compare.
    }
  }
  return accounts;
};

// Returns the labels of the private markers found in `text`, empty if none.
export function findPrivateMarkers(text, markers = PRIVATE_RELEASE_MARKERS) {
  const source = String(text || '');
  const lower = source.toLowerCase();
  const sets = Object.fromEntries(Object.entries(markers).map(([kind, hashes]) => [kind, new Set(hashes)]));
  const found = new Set();
  const check = (kind, values, label = KIND_LABELS[kind]) => {
    if (!sets[kind]?.size) return;
    for (const value of values) {
      if (sets[kind].has(cachedHash(value))) {
        found.add(label);
        return;
      }
    }
  };

  const { emails, domains } = emailsAndDomains(lower);
  check('email', emails);
  check('domain', domains);
  check('word', new Set(lower.match(WORD_PATTERN) || []));
  check('word', mapboxAccounts(source), KIND_LABELS.mapboxToken);
  return [...found];
}
