export function createSlidingWindow({ now = Date.now, windowMs, max }) {
  const hits = [];
  const cap = Math.max(1, max) * 2;
  function prune() {
    const cutoff = now() - windowMs;
    while (hits.length && hits[0] <= cutoff) hits.shift();
  }
  return {
    check() {
      prune();
      return hits.length < max ? { ok: true } : { ok: false, retryAt: hits[hits.length - max] + windowMs };
    },
    record() {
      prune();
      hits.push(now());
      if (hits.length > cap) hits.splice(0, hits.length - cap);
    },
    count() {
      prune();
      return hits.length;
    },
  };
}

export function createAnswerBudget({ now = Date.now, maxPerMinute, maxPerHour, maxTotal, perAuthorCooldownMs }) {
  const minute = createSlidingWindow({ now, windowMs: 60_000, max: maxPerMinute });
  const hour = createSlidingWindow({ now, windowMs: 60 * 60_000, max: maxPerHour });
  const lastByAuthor = new Map();
  let used = 0;

  return {
    check(authorKey) {
      if (used >= maxTotal) return { ok: false, reason: 'total' };
      const hourly = hour.check();
      if (!hourly.ok) return { ok: false, reason: 'per_hour', retryAt: hourly.retryAt };
      const last = authorKey ? lastByAuthor.get(authorKey) : undefined;
      if (last !== undefined && now() - last < perAuthorCooldownMs) {
        return { ok: false, reason: 'author_cooldown', retryAt: last + perAuthorCooldownMs };
      }
      const perMinute = minute.check();
      if (!perMinute.ok) return { ok: false, reason: 'per_minute', retryAt: perMinute.retryAt };
      return { ok: true };
    },
    record(authorKey) {
      used += 1;
      minute.record();
      hour.record();
      if (authorKey) lastByAuthor.set(authorKey, now());
    },
    exhausted() {
      return used >= maxTotal || !hour.check().ok;
    },
    snapshot() {
      return { used, remaining: Math.max(0, maxTotal - used), lastMinute: minute.count(), lastHour: hour.count() };
    },
  };
}
