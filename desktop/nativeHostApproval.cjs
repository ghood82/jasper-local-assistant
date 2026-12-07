const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const { LIFETIME_MS, bindingFor, readMessages, sendMessage } = require('../server/security/hostApprovalProtocol.cjs');
const run = promisify(execFile);

function nativeAuthenticationEnabled({ packaged, platform = process.platform, env = process.env }) {
  return packaged === true && platform === 'darwin' && env.NODE_ENV !== 'test'
    && env.JASPER_NATIVE_AUTH_DISABLED !== '1' && !env.JASPER_UI_DEV_URL;
}

function attachHostApprovalBridge(pipe, { authenticate, now = Date.now }) {
  let session = '';
  let pending = null;
  let closed = false;
  const close = () => {
    closed = true;
    pending?.controller.abort();
    pending = null;
    pipe.destroy();
  };
  readMessages(pipe, message => {
    if (message.type === 'hello' && !session && typeof message.session === 'string') {
      session = message.session;
      sendMessage(pipe, { type: 'ready', session });
      return;
    }
    if (!session || message.session !== session) return close();
    if (message.type === 'cancel' && message.id === pending?.request.id) { pending.controller.abort(); return; }
    if (message.type !== 'review') return close();
    if (pending || typeof message.id !== 'string' || typeof message.action !== 'string'
      || !message.args || typeof message.args !== 'object' || !Number.isFinite(message.expiresAt)
      || message.expiresAt <= now() || message.expiresAt > now() + LIFETIME_MS
      || message.binding !== bindingFor(message)) return close();
    const current = { request: message, controller: new AbortController() };
    pending = current;
    const timer = setTimeout(() => current.controller.abort(), message.expiresAt - now());
    Promise.resolve().then(() => authenticate(message, current.controller.signal)).catch(() => 'unavailable').then(decision => {
      clearTimeout(timer);
      if (closed || pending !== current) return;
      pending = null;
      sendMessage(pipe, { type: 'result', session, id: message.id, binding: message.binding,
        decision: !current.controller.signal.aborted && now() < message.expiresAt && decision === 'approved'
          ? 'approved' : decision === 'unavailable' ? 'unavailable' : 'rejected' });
    });
  }, close);
  return { close };
}

function createNativeAuthenticator({ appRoot, packaged, env = process.env, platform = process.platform }) {
  const helper = path.join(appRoot, 'desktop', 'native', 'jasper-host-approval');
  const bundle = path.resolve(appRoot, '../../..');
  return async (request, signal) => {
    if (!nativeAuthenticationEnabled({ packaged, platform, env }) || signal.aborted) return 'unavailable';
    try {
      const stat = await fs.lstat(helper);
      if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o022)) return 'unavailable';
      const options = { timeout: 5000, maxBuffer: 64 * 1024, env: { PATH: '/usr/bin:/bin' }, signal };
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], options);
      await run('/usr/bin/codesign', ['--verify', '--strict', helper], options);
      const identity = async target => {
        const result = await run('/usr/bin/codesign', ['--display', '--verbose=4', target], options);
        return /TeamIdentifier=([A-Z0-9]{10})\b/.exec(result.stderr)?.[1];
      };
      const team = await identity(bundle);
      if (!team || team !== await identity(helper) || signal.aborted) return 'unavailable';
    } catch { return 'unavailable'; }
    return launchNativeReview(helper, request, signal);
  };
}

function launchNativeReview(helper, request, signal, launch = spawn) {
  return new Promise(resolve => {
    let finished = false;
    const child = launch(helper, [], { env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'ignore', 'ignore', 'pipe'] });
    const finish = decision => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', abort);
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      resolve(decision);
    };
    const abort = () => finish('rejected');
    signal.addEventListener('abort', abort, { once: true });
    child.on('error', () => finish('unavailable'));
    child.on('exit', () => finish('rejected'));
    child.stdin.on('error', () => finish('unavailable'));
    readMessages(child.stdio[3], result => {
      const bound = result.type === 'result' && result.session === request.session && result.id === request.id
        && result.binding === request.binding && !signal.aborted && Date.now() < request.expiresAt;
      finish(bound && result.decision === 'approved' ? 'approved'
        : bound && result.decision === 'unavailable' ? 'unavailable' : 'rejected');
    }, () => finish('rejected'));
    if (signal.aborted) return abort();
    child.stdin.end(JSON.stringify(request));
  });
}
module.exports = { nativeAuthenticationEnabled, attachHostApprovalBridge, createNativeAuthenticator, launchNativeReview };
