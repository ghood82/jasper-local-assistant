const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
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

// Decide how the app and its approval helper are sealed, from `codesign
// --display --verbose=4` output. A shared Developer ID team uses team approval.
// Otherwise both must be ad hoc, or both signed by the same local certificate
// with no team (a stable local identity keeps macOS privacy grants across
// rebuilds). Local approval is bound to this exact build's code hashes.
function classifyMacApprovalSeal(appSignature, helperSignature) {
  const team = data => /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(data)?.[1];
  if (team(appSignature) && team(appSignature) === team(helperSignature)) return { kind: 'team' };
  const adhoc = data => /^Signature=adhoc$/m.test(data);
  const authority = data => /^Authority=(.+)$/m.exec(data)?.[1];
  const bothAdhoc = adhoc(appSignature) && adhoc(helperSignature);
  const sameLocalIdentity = !team(appSignature) && !team(helperSignature) && !adhoc(appSignature) && !adhoc(helperSignature)
    && Boolean(authority(appSignature)) && authority(appSignature) === authority(helperSignature);
  if (!bothAdhoc && !sameLocalIdentity) throw new Error('The app and helper have different signing modes.');
  const signatureHash = data => /^CandidateCDHashFull sha256=([a-f0-9]{64})$/m.exec(data)?.[1];
  const appHash = signatureHash(appSignature), helperHash = signatureHash(helperSignature);
  if (!appHash || !helperHash) throw new Error('A full SHA-256 code directory hash was missing.');
  return { kind: 'local', fingerprint: appHash + ':' + helperHash };
}

async function inspectMacApprovalBundle(options, signal = new AbortController().signal) {
  const { appRoot } = options;
  if (!appRoot || !nativeAuthenticationEnabled(options) || signal.aborted) return null;
  const helper = path.join(appRoot, 'desktop', 'native', 'jasper-host-approval');
  const bundle = path.resolve(appRoot, '../../..');
  let phase = 'approval helper';
  try {
    const stat = await fs.lstat(helper);
    if (!stat.isFile() || (stat.mode & 0o022)) throw new Error('The approval helper is writable by other accounts or is not a regular file.');
    const runOptions = { timeout: 8000, maxBuffer: 64 * 1024, env: { PATH: '/usr/bin:/bin' }, signal };
    phase = 'app seal';
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], runOptions);
    phase = 'approval helper seal';
    await run('/usr/bin/codesign', ['--verify', '--strict', helper], runOptions);
    const readSignature = async target => (await run('/usr/bin/codesign', ['--display', '--verbose=4', target], runOptions)).stderr;
    phase = 'signing metadata';
    const [appSignature, helperSignature] = await Promise.all([readSignature(bundle), readSignature(helper)]);
    if (signal.aborted) return null;
    return { helper, ...classifyMacApprovalSeal(appSignature, helperSignature) };
  } catch (error) {
    if (!signal.aborted) options.log?.('Could not verify Mac approvals.', {
      phase, detail: String(error.stderr || error.message).trim().slice(0, 1000),
    });
    return null;
  }
}

async function macApprovalStatus(options, signal) {
  const seal = await inspectMacApprovalBundle(options, signal);
  if (!seal) return { hostReview: 'unavailable' };
  if (seal.kind === 'team') return { hostReview: 'available', hostReviewMode: 'team' };
  if (!options.localConsent) return { hostReview: 'unavailable' };
  const trusted = await options.localConsent.matches(seal.fingerprint);
  return { hostReview: trusted ? 'available' : 'unavailable', hostReviewMode: 'local' };
}

// This grants access to the native approval prompt. It does not grant any
// action, policy change or keystroke. Each request still uses the owned pipe.
async function enrollLocalMacApproval(options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIFETIME_MS);
  try {
    const seal = await inspectMacApprovalBundle(options, controller.signal);
    if (seal?.kind !== 'local' || !options.localConsent) throw new Error('This Jasper build cannot enable local Mac approvals.');
    const request = { type: 'review', session: randomUUID(), id: randomUUID(), action: 'enable_local_mac_approvals',
      args: { scope: 'This Jasper build on this Mac. Sensitive requests still require your approval.' }, expiresAt: Date.now() + LIFETIME_MS };
    request.binding = bindingFor(request);
    const decision = await launchNativeReview(seal.helper, request, controller.signal);
    if (decision === 'rejected') return false;
    if (decision !== 'approved') throw new Error('macOS could not authenticate you. Unlock your Mac and try again.');
    const current = await inspectMacApprovalBundle(options, controller.signal);
    if (current?.fingerprint !== seal.fingerprint || controller.signal.aborted) throw new Error('The app changed or the request expired. Try again.');
    await options.localConsent.save(seal.fingerprint);
    return true;
  } finally { clearTimeout(timer); }
}

function createNativeAuthenticator(options) {
  return async (request, signal) => {
    const seal = await inspectMacApprovalBundle(options, signal);
    const locallyApproved = () => options.localConsent?.matches(seal.fingerprint);
    if (!seal || (seal.kind === 'local' && !await locallyApproved())) return 'unavailable';
    const result = await launchNativeReview(seal.helper, request, signal);
    if (result === 'approved' && seal.kind === 'local') {
      const current = await inspectMacApprovalBundle(options, signal);
      if (current?.fingerprint !== seal.fingerprint || !await locallyApproved()) return 'rejected';
    }
    return result;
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
module.exports = { classifyMacApprovalSeal, macApprovalStatus, enrollLocalMacApproval, nativeAuthenticationEnabled, attachHostApprovalBridge, createNativeAuthenticator, launchNativeReview };
