import { AsyncLocalStorage } from 'node:async_hooks';

// Serialize the complete read/mutate/write operation, including its derived files.
// Nested operations on the same index reuse the active transaction.
export function createTransactionQueue() {
  const tails = new Map();
  const context = new AsyncLocalStorage();

  async function run(key, operation) {
    if (context.getStore()?.get(key)?.active) return operation();
    const previous = tails.get(key) || Promise.resolve();
    const token = { active: true };
    const result = previous.catch(() => undefined).then(() => {
      const scope = new Map(context.getStore());
      scope.set(key, token);
      return context.run(scope, operation);
    });
    const settled = result.then(() => undefined, () => undefined);
    tails.set(key, settled);
    try {
      return await result;
    } finally {
      token.active = false;
      if (tails.get(key) === settled) tails.delete(key);
    }
  }

  async function drain() {
    // A transaction may enqueue work on another key while it completes.
    // Re-snapshot until both the original and any derived writes settle.
    while (tails.size) await Promise.all([...tails.values()]);
  }

  return { run, drain };
}

export function isActiveRecord(record) {
  return Boolean(record && typeof record === 'object' && !record.archivedAt && !record.deletedAt && record.status !== 'archived' && record.status !== 'deleted');
}
