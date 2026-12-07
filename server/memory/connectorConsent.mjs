import { randomUUID } from 'node:crypto';

// This is a dashboard/tool boundary, not protection from an independently
// authorized shell or another local process with full access to this account.
export function createMemoryConnectorConsent({ manager, storage, authorize, onApplied, runAction = (_action, perform) => perform(), now = Date.now, ttlMs = 300000 }) {
  const pending = new Map();
  const remove = token => { const entry = pending.get(token); if (entry) clearTimeout(entry.timer); pending.delete(token); return entry; };
  return async function consent(payload, origin) {
    if (payload.operation === 'prepare') {
      if (pending.size >= 32) return { ok: false, message: 'Too many pending memory changes. Cancel a dialog or wait five minutes.' };
      const prepared = payload.action === 'set_memory_storage_root' && storage
        ? await storage.prepare(payload.args) : await manager.prepareConnector(payload.action, payload.args);
      if (!prepared.ok) return prepared;
      const token = randomUUID();
      const timer = setTimeout(() => remove(token), ttlMs); timer.unref?.();
      pending.set(token, { ...prepared, action: payload.action, origin, expires: now() + ttlMs, timer });
      return { ok: true, token, preview: prepared.preview };
    }
    if (!['commit', 'cancel'].includes(payload.operation)) return { ok: false, message: 'Unsupported connector consent operation.' };
    const entry = pending.get(payload.token);
    if (!entry || entry.origin !== origin) return { ok: false, message: 'Memory approval is unavailable. Review the settings again.' };
    remove(payload.token);
    if (payload.operation === 'cancel') return { ok: true, message: 'Memory change cancelled.' };
    if (entry.expires <= now()) return { ok: false, message: 'Memory approval expired. Review the settings again.' };
    return runAction(entry.action, async () => {
      const decision = await authorize(entry.action, { ...entry.args, confirmed: true });
      if (!decision.allowed) return { ok: false, message: decision.message || 'Memory change is blocked by local permissions.' };
      const result = await (entry.action === 'set_memory_storage_root' && storage
        ? storage.apply(entry.args, entry.revision)
        : entry.action === 'add_memory_connector'
        ? manager.addConnector(entry.args, entry.revision)
        : manager.updateConnector(entry.args, entry.revision));
      await onApplied?.(entry.action, entry.args, result);
      return result;
    });
  };
}

export async function readConnectorConsentBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { finish(new Error('Connector confirmation timed out.')); req.destroy(); }, 10000);
    req.on('data', chunk => { size += chunk.length; if (size > 16384) { finish(new Error('Connector settings are too large.')); req.destroy(); } else chunks.push(chunk); });
    req.once('end', () => { try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { finish(new Error('Invalid connector settings.')); } });
    req.once('error', error => finish(error));
    req.once('aborted', () => finish(new Error('Connector confirmation ended.')));
  });
}
