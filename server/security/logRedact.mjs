const DEFAULT_MAX_LENGTH = 500;

const SECRET_PATTERNS = [
  {
    name: 'authorization-bearer',
    pattern: /\b(Authorization\s*:\s*Bearer\s+)([A-Za-z0-9._~+/-]+=*)/gi,
    replacement: '$1<redacted>',
  },
  {
    name: 'openai-api-key',
    pattern: /\b(sk-(?:proj-)?[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9_-]{16,})\b/g,
    replacement: '<redacted-openai-key>',
  },
  {
    name: 'github-token',
    pattern: /\b(gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
    replacement: '<redacted-github-token>',
  },
  {
    name: 'google-api-key',
    pattern: /\b(AIza[0-9A-Za-z_-]{20,})\b/g,
    replacement: '<redacted-google-key>',
  },
  {
    name: 'jwt',
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: '<redacted-jwt>',
  },
  {
    name: 'database-url-password',
    pattern: /\b((?:postgres|postgresql|mysql|redis):\/\/[^:\s/@]+:)([^@\s]+)(@[^)\s'"]+)/gi,
    replacement: '$1<redacted>$3',
  },
];

export function redact(value, maxLength = DEFAULT_MAX_LENGTH) {
  let text = typeof value === 'string' ? value : safeStringify(value);

  for (const { pattern, replacement } of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }

  text = text.replace(/\b([A-Z0-9._%+-]{1,64})@([A-Z0-9.-]+\.[A-Z]{2,})\b/gi, (_match, local, domain) => {
    const prefix = String(local || '').slice(0, 1) || '*';
    return `${prefix}***@${domain}`;
  });

  if (Number.isFinite(maxLength) && maxLength >= 0 && text.length > maxLength) {
    return `${text.slice(0, maxLength)}...[truncated ${text.length - maxLength} chars]`;
  }

  return text;
}

export function safeStringify(value) {
  const seen = new WeakSet();

  try {
    return JSON.stringify(value, (_key, nestedValue) => {
      if (typeof nestedValue === 'bigint') return nestedValue.toString();
      if (typeof nestedValue === 'function') return '[Function]';
      if (!nestedValue || typeof nestedValue !== 'object') return nestedValue;
      if (seen.has(nestedValue)) return '[Circular]';
      seen.add(nestedValue);
      return nestedValue;
    });
  } catch (error) {
    return String(value);
  }
}

export function getRedactionCoverage() {
  return SECRET_PATTERNS.map(pattern => pattern.name);
}
