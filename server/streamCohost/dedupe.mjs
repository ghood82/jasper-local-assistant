import { dedupeKey } from './chatEvent.mjs';

export function createDedupe({ now = Date.now, ttlMs = 6 * 60 * 60 * 1000, maxEntries = 5000 } = {}) {
  const seen = new Map();

  function prune() {
    const cutoff = now() - ttlMs;
    for (const [key, at] of seen) {
      if (at > cutoff && seen.size <= maxEntries) break;
      seen.delete(key);
    }
  }

  return {
    admit(event) {
      prune();
      const key = dedupeKey(event);
      if (seen.has(key)) return false;
      seen.set(key, now());
      prune();
      return true;
    },
    size() {
      prune();
      return seen.size;
    },
  };
}
