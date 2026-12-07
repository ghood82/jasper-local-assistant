import assert from 'node:assert/strict';
import { Duplex } from 'node:stream';
import { createHostApprovalSession } from '../server/security/hostApprovalSession.mjs';

function fixture(options = {}) {
  const a = new Duplex({ read() {}, write(chunk, _encoding, next) { b.push(chunk); next(); } });
  const b = new Duplex({ read() {}, write(chunk, _encoding, next) { a.push(chunk); next(); } });
  const requests = [];
  const send = message => b.write(`${JSON.stringify(message)}\n`);
  b.on('data', chunk => {
    for (const line of String(chunk).trim().split('\n')) {
      const message = JSON.parse(line);
      if (message.type === 'hello') send({ type: 'ready', session: message.session });
      if (message.type === 'review') requests.push(message);
    }
  });
  const session = createHostApprovalSession({ pipe: a, ...options });
  return { session, requests, send, reply(request, extra = {}) { send({ type: 'result', session: request.session, id: request.id, binding: request.binding, decision: 'approved', ...extra }); }, close() { session.close(); b.destroy(); } };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const f = fixture();
await tick();
let executions = 0;
const args = { command: 'pwd', confirmed: true };
const result = f.session.approve('terminal_command', args, async (action, snapshot) => {
  assert.equal(action, 'terminal_command');
  assert.equal(snapshot.command, 'pwd');
  executions += 1;
  return { ok: true };
});
await tick();
args.command = 'tampered after request';
assert.equal(executions, 0, 'request is not authorization');
assert.equal((await f.session.approve('terminal_command', {}, () => { executions++; })).status, 'host_approval_pending');
f.reply(f.requests[0]);
f.reply(f.requests[0]);
assert.equal((await result).ok, true);
assert.equal(executions, 1, 'duplicate concurrent results atomically consume only once');
const replay = f.session.approve('terminal_command', { command: 'pwd' }, () => { executions++; });
await tick();
f.reply(f.requests[0]);
assert.equal((await replay).ok, false, 'an old approval cannot authorize another identical request');
assert.equal(executions, 1);
f.close();

for (const change of [{ session: 'wrong-session' }, { id: 'wrong-request' }, { binding: 'wrong-arguments-or-action' }, { decision: 'rejected' }, { decision: 'unavailable' }]) {
  const f = fixture(); await tick();
  const pending = f.session.approve('terminal_command', { command: 'pwd' }, () => { throw new Error('Rejected approval executed'); });
  await tick(); f.reply(f.requests[0], change);
  assert.equal((await pending).ok, false);
  f.close();
}
let clock = 1000;
const expired = fixture({ now: () => clock }); await tick();
const expiry = expired.session.approve('terminal_command', {}, () => { throw new Error('Expired approval executed'); });
await tick(); clock += 60_000; expired.reply(expired.requests[0]);
assert.equal((await expiry).status, 'host_approval_expired'); expired.close();
const disconnected = fixture(); await tick();
const disconnect = disconnected.session.approve('terminal_command', {}, () => { throw new Error('Disconnected approval executed'); });
disconnected.close(); assert.equal((await disconnect).ok, false);
assert.equal((await createHostApprovalSession().approve('terminal_command', {}, () => {})).status, 'host_approval_unavailable');
console.log('Native session: exact immutable binding, atomic consume, replay/concurrency/tamper/expiry/rejection/disconnect and unavailable checks passed.');
