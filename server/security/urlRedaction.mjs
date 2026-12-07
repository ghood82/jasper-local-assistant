const sensitive = /key|token|secret|password|authorization|credential|signature/i;
export function redactUrlSecrets(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return value;
    if (url.username) url.username = '[redacted]';
    if (url.password) url.password = '[redacted]';
    for (const key of [...url.searchParams.keys()]) if (sensitive.test(key)) url.searchParams.set(key, '[redacted]');
    if (url.hash) url.hash = '[redacted]';
    return url.href;
  } catch { return value; }
}
export function hasUrlSecrets(value) {
  try {
    const url = new URL(value);
    return Boolean(url.username || url.password || url.hash || [...url.searchParams.keys()].some(key => sensitive.test(key)));
  } catch { return false; }
}
