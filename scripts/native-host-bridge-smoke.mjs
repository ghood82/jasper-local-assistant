import assert from 'node:assert/strict';
import { Duplex, PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { createHostApprovalSession } from '../server/security/hostApprovalSession.mjs';
import { attachHostApprovalBridge, classifyMacApprovalSeal, nativeAuthenticationEnabled, launchNativeReview, createNativeAuthenticator } from '../desktop/nativeHostApproval.cjs';

assert.equal(nativeAuthenticationEnabled({ packaged: false, platform: 'darwin', env: {} }), false, 'development never launches real authentication');
assert.equal(nativeAuthenticationEnabled({ packaged: true, platform: 'darwin', env: { JASPER_NATIVE_AUTH_DISABLED: '1' } }), false);
assert.equal(nativeAuthenticationEnabled({ packaged: true, platform: 'darwin', env: { NODE_ENV: 'test' } }), false);
assert.equal(nativeAuthenticationEnabled({ packaged: true, platform: 'darwin', env: {} }), true);

// Approval seals: ad hoc, one local certificate, or one Developer ID team.
{
  const hash = c => 'CandidateCDHashFull sha256=' + c.repeat(64);
  const adhoc = c => `Signature=adhoc\nTeamIdentifier=not set\n${hash(c)}`;
  const local = (c, name = 'Jasper Local Signing') => `Authority=${name}\nSignature size=1234\nTeamIdentifier=not set\n${hash(c)}`;
  const teamed = (c, id = 'ABCDE12345') => `Authority=Developer ID Application: Fixture (${id})\nTeamIdentifier=${id}\n${hash(c)}`;
  assert.deepEqual(classifyMacApprovalSeal(adhoc('a'), adhoc('b')), { kind: 'local', fingerprint: 'a'.repeat(64) + ':' + 'b'.repeat(64) });
  assert.deepEqual(classifyMacApprovalSeal(local('a'), local('b')), { kind: 'local', fingerprint: 'a'.repeat(64) + ':' + 'b'.repeat(64) });
  assert.deepEqual(classifyMacApprovalSeal(teamed('a'), teamed('b')), { kind: 'team' });
  for (const [app, helper] of [[adhoc('a'), local('b')], [local('a'), local('b', 'Someone Else')], [teamed('a'), teamed('b', 'ZZZZZ99999')], [local('a'), teamed('b')], ['Signature=adhoc', 'Signature=adhoc']]) {
    assert.throws(() => classifyMacApprovalSeal(app, helper), /different signing modes|code directory hash/);
  }
}
const a = new Duplex({ read() {}, write(chunk, _encoding, next) { b.push(chunk); next(); } });
const b = new Duplex({ read() {}, write(chunk, _encoding, next) { a.push(chunk); next(); } });
let reviewed;
let finish;
const bridge = attachHostApprovalBridge(b, { authenticate: async (request, signal) => {
  reviewed = request;
  return new Promise(resolve => { finish = resolve; signal.addEventListener('abort', () => resolve('rejected'), { once: true }); });
} });
const session = createHostApprovalSession({ pipe: a });
await new Promise(resolve => setImmediate(resolve));
let executed = 0;
const result = session.approve('terminal_command', { command: 'pwd' }, () => ({ ok: ++executed === 1 }));
await new Promise(resolve => setImmediate(resolve));
assert.equal(reviewed.action, 'terminal_command');
assert.equal(executed, 0);
finish('approved');
assert.equal((await result).ok, true);
assert.equal(executed, 1);
const rejected = session.approve('terminal_command', { command: 'pwd' }, () => { throw new Error('Cancelled review executed'); });
await new Promise(resolve => setImmediate(resolve));
session.cancel();
assert.equal((await rejected).status, 'host_approval_cancelled');
session.close(); bridge.close();
console.log('Electron private bridge simulated authentication succeeds only on matching pending request; cancellation/dev/test gates passed.');

for (const mode of ['approved', 'wrong-pipe', 'tampered', 'disconnected', 'cancelled']) {
  const controller = new AbortController();
  const response = { type: 'result', id: reviewed.id, session: reviewed.session, binding: reviewed.binding, decision: 'approved' };
  let killed = false;
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, stdin: new PassThrough(), stdout: new PassThrough(), stdio: [null, null, null, new PassThrough()], kill() { killed = true; this.signalCode = 'SIGTERM'; return true; } });
  const pending = launchNativeReview('injected-helper-only', reviewed, controller.signal, (_file, _args, options) => {
    assert.deepEqual(options.stdio, ['pipe', 'ignore', 'ignore', 'pipe'], 'helper result has a private inherited descriptor, not stdout');
    return child;
  });
  if (mode === 'approved') child.stdio[3].write(`${JSON.stringify(response)}\n`);
  if (mode === 'tampered') child.stdio[3].write(`${JSON.stringify({ ...response, binding: 'wrong' })}\n`);
  if (mode === 'wrong-pipe') { child.stdout.write(`${JSON.stringify(response)}\n`); child.emit('exit', 0); }
  if (mode === 'disconnected') child.stdio[3].end();
  if (mode === 'cancelled') controller.abort();
  assert.equal(await pending, mode === 'approved' ? 'approved' : 'rejected');
  assert(killed, 'helper is terminated on completion or cancellation');
  child.stdin.destroy(); child.stdout.destroy(); child.stdio[3].destroy();
}
assert.equal(await createNativeAuthenticator({ appRoot: 'missing-native-auth-fixture', packaged: true, platform: 'darwin', env: {} })({}, new AbortController().signal), 'unavailable', 'missing helper fails before any authentication launch');
console.log('Simulated native child: only exact private-pipe result accepted; stdout, tamper, disconnect, cancellation and missing-helper refused.');
