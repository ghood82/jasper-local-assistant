import { randomUUID } from 'node:crypto';

export const CLI_PROBE_PREVIEW = 'Check the Codex, Claude Code, and Gemini CLI logins on this Mac? Codex and Claude may contact their providers. For Gemini, Jasper checks for a cached Google login.';
export const isSetupConsentRequest = (req, allowedOrigins) => allowedOrigins.has(req.headers.origin)
  && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.origin || '')
  && req.headers['x-jasper-setup-consent'] === 'dashboard';

// Protects the dashboard/model-tool boundary, not arbitrary same-account code.
export function createSetupCliConsent({ authorize, probe, readPreference = async () => "ask", savePreference = async () => {}, now = Date.now, ttlMs = 300000 }) {
  const pending = new Map();
  const remove = token => { const entry = pending.get(token); if (entry) clearTimeout(entry.timer); pending.delete(token); return entry; };
  let preferenceGeneration = 0;
  let inFlight;
  let lastProbeAt = -Infinity;
  async function runProbe(automatic) {
    const decision = await authorize(!automatic);
    if (!decision.allowed) return { ok: false, message: decision.message || 'CLI checks are blocked by local permissions.' };
    const execution = decision.recheck?.();
    if (execution && !execution.allowed) return { ok: false, ...execution };
    const result = await probe();
    if (result?.ok === false) return result;
    lastProbeAt = now();
    return { ok: true, refreshed: true, message: 'CLI login check finished. Results are cached for up to five minutes.' };
  }
  return async (payload, origin) => {
    if (payload.operation === 'preference') return { ok: true, preference: await readPreference() };
    if (payload.operation === 'disable') {
      ++preferenceGeneration;
      await savePreference('manual');
      return { ok: true, preference: 'manual' };
    }
    if (payload.operation === 'automatic') {
      if (await readPreference() !== 'enabled') return { ok: false, message: 'Automatic CLI login checks are off.' };
      if (now() - lastProbeAt < ttlMs - 5000) return { ok: true, refreshed: false };
      if (!inFlight) inFlight = runProbe(true).finally(() => { inFlight = undefined; });
      return inFlight;
    }
    if (payload.operation === 'prepare') {
      if (pending.size >= 32) return { ok: false, message: 'Too many pending checks. Wait five minutes.' };
      const token = randomUUID();
      const timer = setTimeout(() => remove(token), ttlMs); timer.unref?.();
      const remember = payload.remember === true;
      pending.set(token, { origin, remember, generation: preferenceGeneration, expires: now() + ttlMs, timer });
      return { ok: true, token, preview: remember ? 'Let Jasper check installed CLI logins when you open Jasper and refresh them while it is in use? Codex and Claude may contact their providers. You can turn this off in Mac permissions.' : CLI_PROBE_PREVIEW };
    }
    const entry = pending.get(payload.token);
    if (!entry || entry.origin !== origin || !['commit', 'cancel'].includes(payload.operation)) return { ok: false, message: 'Review the CLI check again in setup.' };
    remove(payload.token);
    if (payload.operation === 'cancel') return { ok: true, message: 'CLI login check cancelled.' };
    if (entry.expires <= now()) return { ok: false, message: 'CLI approval expired. Review the check again.' };
    const result = await runProbe(false);
    if (result.ok && entry.remember && entry.generation === preferenceGeneration) await savePreference('enabled');
    return result;
  };
}

export async function readSetupConsentBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => { finish(new Error('Setup confirmation timed out.')); req.destroy(); }, 10000);
    req.on('data', chunk => { size += chunk.length; if (size > 4096) { finish(new Error('Setup confirmation is too large.')); req.destroy(); } else chunks.push(chunk); });
    req.once('end', () => { try { finish(null, JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { finish(new Error('Invalid setup confirmation.')); } });
    req.once('error', error => finish(error));
    req.once('aborted', () => finish(new Error('Setup confirmation ended.')));
  });
}
