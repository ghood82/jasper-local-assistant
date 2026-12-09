import { requireClientKey, requiresLaunchClientKey } from './security/dashboardAuthority.mjs';
import { sendMisdirectedRequest } from './security/hostPolicy.mjs';

// A failed preflight must not start stores or providers merely to expose Cancel.
// This handler replaces only the startup 503 handler while module startup waits.
export async function awaitDeletionCancellation({ server, startupUnavailable, allowedOrigins, hostPolicy, security, manager, inventory, reason, resumeAfterCancel = true, readiness = null }) {
  return new Promise(resolve => {
    const send = (req, res, status, payload) => {
      res.writeHead(status, {
        'Content-Type': 'application/json', 'Cache-Control': 'no-store',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-Jasper-Request-Id, X-Jasper-Client, X-Jasper-Dashboard',
        ...(allowedOrigins.has(req.headers.origin) ? { 'Access-Control-Allow-Origin': req.headers.origin, Vary: 'Origin' } : {}),
      });
      res.end(JSON.stringify(payload));
    };
    const handle = async (req, res) => {
      // Same DNS-rebinding defence as the running agent, before any data or Cancel.
      if (!hostPolicy.allowsRequest(req)) return sendMisdirectedRequest(res);
      if (req.headers.origin && !allowedOrigins.has(req.headers.origin)) return send(req, res, 403, { ok: false, message: 'Origin not allowed.' });
      if (req.method === 'OPTIONS') return send(req, res, 204, {});
      if (req.method === 'GET' && String(req.url || '').split('?')[0] === '/ready') {
        // Identify the owned helper so the desktop can show the recovery UI.
        // This is readiness for recovery only; ordinary actions remain disabled.
        const identity = typeof readiness === 'function' ? readiness(req.headers.origin) : null;
        return send(req, res, identity?.ok ? 200 : 503, { ...identity, ok: identity?.ok === true, recovery: true, status: 'deletion_recovery' });
      }
      if (req.method === 'GET' && req.url === '/health') return send(req, res, 200, {
        ok: true, service: 'JASPER Local Agent', recovery: true, clientKeyRequired: requiresLaunchClientKey(),
        capabilities: ['local_data_inventory', 'cancel_local_data_deletion', 'security_status'],
        security: security.publicSummary(),
      });
      if (req.method !== 'POST' || req.url !== '/action') return send(req, res, 503, { ok: false, status: 'deletion_recovery', message: 'Open local data settings to cancel the blocked deletion.' });
      if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return send(req, res, 415, { ok: false });
      try {
        const body = await new Promise((resolveBody, reject) => {
          let body = '';
          const timer = setTimeout(() => { reject(new Error('Recovery request timed out.')); req.destroy(); }, 10000);
          req.on('data', chunk => {
            body += chunk;
            if (Buffer.byteLength(body) > 64 * 1024) { clearTimeout(timer); reject(new Error('Recovery request is too large.')); req.destroy(); }
          });
          req.once('end', () => { clearTimeout(timer); resolveBody(body); });
          req.once('error', error => { clearTimeout(timer); reject(error); });
          req.once('aborted', () => { clearTimeout(timer); reject(new Error('Recovery request ended.')); });
        });
        const { action, args = {} } = JSON.parse(body);
        if (!['local_data_inventory', 'cancel_local_data_deletion', 'security_status'].includes(action)) return send(req, res, 503, { ok: false, status: 'deletion_recovery', message: 'Providers and actions remain stopped. Cancel the blocked deletion in local data settings.' });
        const client = requireClientKey(req, action, args);
        if (!client.allowed) return send(req, res, client.httpStatus, { ok: false, status: client.status, message: client.message });
        const decision = security.beforeAction(action, args);
        if (!decision.allowed) return send(req, res, decision.httpStatus || 403, { ok: false, status: decision.status, message: decision.message });
        if (action === 'security_status') return send(req, res, 200, { ok: true, security: security.status() });
        if (action === 'local_data_inventory') return send(req, res, 200, { ...await inventory(), recoveryReason: reason });
        const result = await manager.cancel(args);
        if (!resumeAfterCancel) {
          send(req, res, 200, { ...result, restartRequired: true, message: `${result.message} Providers remain stopped. Inspect the receipt and remaining files before quitting and reopening Jasper.` });
          return;
        }
        // Keep the endpoint in startup mode until the normal handler is ready.
        server.removeListener('request', handle);
        server.on('request', startupUnavailable);
        send(req, res, 200, { ...result, message: `${result.message} Jasper is resuming startup; refresh local data settings shortly.` });
        resolve();
      } catch (error) {
        if (!res.destroyed) send(req, res, 400, { ok: false, message: error.message || 'Recovery request failed.' });
      }
    };
    server.removeListener('request', startupUnavailable);
    server.on('request', handle);
    console.warn('Jasper is in deletion recovery mode. Open local data settings to inspect and cancel the blocked request.');
  });
}
