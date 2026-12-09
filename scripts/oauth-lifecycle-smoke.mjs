import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { createGmailEmailStore } from '../server/email/gmailConnector.mjs';
import { createMacMailReader } from '../server/email/macMailReader.mjs';
import { createOffboardingDeletion, deletionTargets, DELETE_PHRASE } from '../server/offboardingDeletion.mjs';
import { appConfigPath } from '../server/memory/storageConfig.mjs';
import { redact } from '../server/security/logRedact.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-oauth-lifecycle-'));
const scopes = ['gmail.readonly', 'gmail.modify', 'gmail.compose', 'gmail.send'].map(scope => `https://www.googleapis.com/auth/${scope}`);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const atomicWriteFile = async (file, data, options) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, data, options);
  await fs.rename(temporary, file);
};
const response = value => ({ ok: true, status: 200, json: async () => value, text: async () => JSON.stringify(value) });
const violations = [];
const callback = (state, code = 'test') => `/oauth/gmail/callback?state=${encodeURIComponent(state)}&code=${code}`;
let sequence = 0;
function harness(overrides = {}) {
  const dir = path.join(root, String(++sequence));
  let nextId = 0;
  const log = [], diagnostics = [];
  const settings = {
    email: 'tester@example.invalid', token: { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', scope: scopes.join(' '), expires_in: 3600 },
    beforeToken: async () => {}, beforeProfile: async () => {}, beforeData: async () => {}, profileOk: true,
    data: url => url.endsWith('/drafts') ? { id: 'synthetic-draft' } : { id: 'synthetic-result', threads: [] },
  };
  const store = createGmailEmailStore({
    storageDir: dir, atomicWriteFile, log: message => diagnostics.push(message), env: { GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com' },
    // Production injects IDs with a random suffix; keep separate synthetic
    // approvals distinct even when this fast fixture stages both in one ms.
    createId: prefix => `${prefix}_fixture_${++nextId}`,
    ...overrides,
    fetchImpl: async (url, options) => {
      if (!['https://oauth2.googleapis.com/token', 'https://gmail.googleapis.com/gmail/v1/users/me/profile'].includes(String(url)) && !/^https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/(?:drafts|threads)(?:[/?]|$)/.test(String(url))) {
        violations.push(String(url)); throw new Error('Unexpected mocked endpoint');
      }
      log.push({ url: String(url), signal: options.signal, headers: options.headers, body: options.body });
      if (String(url).endsWith('/token')) { await settings.beforeToken(options); return response(settings.token); }
      if (!String(url).endsWith('/profile')) { await settings.beforeData(String(url), options); return response(settings.data(String(url), options)); }
      await settings.beforeProfile(options);
      return { ...response({ emailAddress: settings.profileEmail ? settings.profileEmail() : settings.email }), ok: settings.profileOk, status: settings.profileOk ? 200 : 503 };
    },
  });
  return { store, settings, log, diagnostics, dir };
}
let cases = 0;
async function test(name, operation) { await operation(); assert.deepEqual(violations, [], 'Mock violations must never be swallowed by expected failures'); cases += 1; console.log(`PASS ${name}`); }
try {
  for (const firstConnection of [false, true]) {
    await test(`disconnect cancels ${firstConnection ? 'first connection' : 'reconnect'} without waiting for network`, async () => {
      const { store, settings, log } = harness();
      if (!firstConnection) { const initial = await store.startOAuth(); assert.equal((await store.completeOAuthCallback(callback(initial.state))).ok, true); }
      const started = deferred(); const release = deferred();
      settings.beforeToken = async () => { started.resolve(); await release.promise; };
      const reconnect = await store.startOAuth();
      const pending = store.completeOAuthCallback(callback(reconnect.state));
      await started.promise;
      assert.equal((await store.disconnectAccount({ all: true })).ok, true);
      const cancelled = await pending; assert.equal(cancelled.ok, false); assert.match(cancelled.message, /cancelled/);
      assert.equal(log.at(-1).signal.aborted, true);
      release.resolve();
      await new Promise(resolve => setImmediate(resolve));
      assert.equal((await store.status()).ready, false);
      assert.match((await store.completeOAuthCallback(callback(reconnect.state))).message, /not found/);
    });
  }
  await test('concurrent starts retain all states and callbacks retain both accounts', async () => {
    const { store, dir, settings } = harness();
    const attempts = await Promise.all(Array.from({ length: 8 }, () => store.startOAuth()));
    assert.equal(new Set(attempts.map(item => item.state)).size, 8);
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'email/oauth-states.json'), 'utf8')).length, 8);
    let profileCall = 0;
    settings.profileEmail = () => `tester${++profileCall}@example.invalid`;
    const results = await Promise.all(attempts.slice(0, 2).map(attempt => store.completeOAuthCallback(callback(attempt.state))));
    assert.equal(results.every(item => item.ok), true);
    assert.equal((await store.status()).accounts.length, 2);
    assert.equal(JSON.parse(await fs.readFile(path.join(dir, 'email/oauth-states.json'), 'utf8')).length, 6);
  });
  await test('disconnect during profile verification prevents credential persistence', async () => {
    const { store, settings } = harness(); const started = deferred(); const release = deferred();
    settings.beforeProfile = async () => { started.resolve(); await release.promise; };
    const attempt = await store.startOAuth(); const pending = store.completeOAuthCallback(callback(attempt.state));
    await started.promise; await store.disconnectAccount({ all: true });
    assert.match((await pending).message, /cancelled/); release.resolve();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await store.status()).ready, false);
  });
  await test('one callback claim permits exactly one token exchange', async () => {
    const { store, log } = harness(); const attempt = await store.startOAuth();
    const results = await Promise.all([store.completeOAuthCallback(callback(attempt.state)), store.completeOAuthCallback(callback(attempt.state))]);
    assert.equal(results.filter(item => item.ok).length, 1);
    assert.match(results.find(item => !item.ok).message, /not found/);
    assert.equal(log.filter(item => item.url.endsWith('/token')).length, 1);
  });
  await test('denied, expired, malformed and unknown states never exchange tokens', async () => {
    const { store, dir, log } = harness();
    const denied = await store.startOAuth();
    assert.match((await store.completeOAuthCallback(`/oauth/gmail/callback?state=${denied.state}&error=access_denied`)).message, /access_denied/);
    assert.match((await store.completeOAuthCallback(callback(denied.state))).message, /not found/);
    for (const expiry of ['invalid date', new Date(0).toISOString()]) {
      const attempt = await store.startOAuth(); const file = path.join(dir, 'email/oauth-states.json');
      const states = JSON.parse(await fs.readFile(file, 'utf8')); states[0].expiresAt = expiry; await atomicWriteFile(file, JSON.stringify(states), { mode: 0o600 });
      assert.match((await store.completeOAuthCallback(callback(attempt.state))).message, /expired/);
    }
    assert.match((await store.completeOAuthCallback(callback('not-a-state'))).message, /not found/);
    assert.equal(log.length, 0);
  });
  await test('OAuth timeout consumes the attempt and aborts the request', async () => {
    const { store, settings, log } = harness({ oauthRequestTimeoutMs: 15 });
    settings.beforeToken = () => new Promise(() => {});
    const attempt = await store.startOAuth();
    const result = await store.completeOAuthCallback(callback(attempt.state));
    assert.equal(result.ok, false); assert.match(result.message, /timed out/);
    assert.equal(log[0].signal.aborted, true);
    assert.match((await store.completeOAuthCallback(callback(attempt.state))).message, /not found/);
    assert.equal((await store.status()).ready, false);
  });
  await test('profile failure or missing offline access never saves an account', async () => {
    const { store, settings } = harness();
    settings.profileOk = false;
    let attempt = await store.startOAuth(); assert.match((await store.completeOAuthCallback(callback(attempt.state))).message, /503/);
    settings.profileOk = true; settings.token.refresh_token = '';
    attempt = await store.startOAuth(); assert.match((await store.completeOAuthCallback(callback(attempt.state))).message, /offline Gmail access/);
    assert.equal((await store.status()).ready, false);
  });
  await test('account hint cannot reuse a different Google identity or client token', async () => {
    const { store, settings } = harness();
    let attempt = await store.startOAuth({ accountId: 'saved-account' }); assert.equal((await store.completeOAuthCallback(callback(attempt.state))).ok, true);
    settings.token.refresh_token = ''; settings.email = 'different@example.invalid';
    attempt = await store.startOAuth({ accountId: 'saved-account' }); assert.match((await store.completeOAuthCallback(callback(attempt.state))).message, /different Gmail account/);
    settings.email = 'tester@example.invalid';
    attempt = await store.startOAuth({ clientId: 'different-client.apps.googleusercontent.com' }); assert.match((await store.completeOAuthCallback(callback(attempt.state))).message, /offline Gmail access/);
    assert.equal((await store.status()).accounts[0].emailAddress, 'tester@example.invalid');
  });
  await test('corrupt private state and account files are preserved', async () => {
    const { store, dir } = harness(); await store.startOAuth();
    const statePath = path.join(dir, 'email/oauth-states.json'); await fs.writeFile(statePath, '{broken');
    await assert.rejects(store.startOAuth(), /private connection data/);
    assert.equal(await fs.readFile(statePath, 'utf8'), '{broken');
    const accountPath = path.join(dir, 'email/gmail-accounts.json'); await fs.writeFile(accountPath, '{broken');
    await assert.rejects(store.disconnectAccount({ all: true }), /private connection data/);
    assert.equal(await fs.readFile(accountPath, 'utf8'), '{broken');
  });
  const connect = async (h, id) => {
    h.settings.email = `${id}@example.invalid`;
    const attempt = await h.store.startOAuth({ accountId: id });
    const result = await h.store.completeOAuthCallback(callback(attempt.state));
    assert.equal(result.ok, true, result.message);
    return result.account;
  };
  const stage = (h, accountId, type = 'archive') => h.store.stageAction({ type, accountId, threadId: `thread-${accountId}`, to: 'recipient@example.invalid', body: 'Synthetic email only.', subject: 'Fixture' });
  for (const damaged of ['{broken', '[null]']) await test('pending cancellation preserves unreadable accounts while account removal fails closed', async () => {
    const h = harness(); const attempt = await h.store.startOAuth();
    const accountsPath = path.join(h.dir, 'email/gmail-accounts.json');
    const statesPath = path.join(h.dir, 'email/oauth-states.json');
    await fs.writeFile(accountsPath, damaged);
    const statesBefore = await fs.readFile(statesPath, 'utf8');
    await assert.rejects(h.store.disconnectAccount({ all: true }), /private/);
    assert.equal(await fs.readFile(statesPath, 'utf8'), statesBefore);
    const result = await h.store.disconnectAccount({ cancelPendingOnly: true });
    assert.equal(result.ok, true); assert.equal(result.removed, 0); assert.equal(result.pendingCancelled, 1);
    assert.equal(result.accountsInspected, false); assert.equal(result.connectedBefore, null); assert.equal(result.connectedAfter, null);
    assert.equal(await fs.readFile(accountsPath, 'utf8'), damaged);
    assert.deepEqual(JSON.parse(await fs.readFile(statesPath, 'utf8')), []);
    assert.match((await h.store.completeOAuthCallback(callback(attempt.state))).message, /not found/);
    assert.equal(h.log.length, 0);
  });
  for (const cancelPendingOnly of [true, false]) for (const damaged of ['{broken', '{}']) await test(`unreadable OAuth state does not block ${cancelPendingOnly ? 'pending cancellation' : 'token removal'}`, async () => {
    const h = harness(); await connect(h, 'account-a'); await stage(h, 'account-a'); await h.store.startOAuth();
    const accountsPath = path.join(h.dir, 'email/gmail-accounts.json');
    const stagedPath = path.join(h.dir, 'email/staged-actions.json');
    const statesPath = path.join(h.dir, 'email/oauth-states.json');
    const accountsBefore = await fs.readFile(accountsPath, 'utf8'); const stagedBefore = await fs.readFile(stagedPath, 'utf8');
    await fs.writeFile(statesPath, damaged); h.log.length = 0;
    const result = await h.store.disconnectAccount(cancelPendingOnly ? { cancelPendingOnly: true } : { all: true });
    assert.equal(result.ok, true); assert.equal(result.pendingCancelled, null);
    assert.deepEqual(result.cleanupSkipped, [{ file: 'oauth-states.json', status: 'private-data-unreadable' }]);
    assert.match(result.message, /count could not be read/);
    assert.doesNotMatch(result.message, /No pending.*needed|triage cache cleanup/);
    assert.deepEqual(JSON.parse(await fs.readFile(statesPath, 'utf8')), []);
    if (cancelPendingOnly) {
      assert.equal(await fs.readFile(accountsPath, 'utf8'), accountsBefore); assert.equal(await fs.readFile(stagedPath, 'utf8'), stagedBefore);
    } else {
      assert.equal(result.removed, 1); assert.deepEqual(JSON.parse(await fs.readFile(accountsPath, 'utf8')), []);
      assert.deepEqual(JSON.parse(await fs.readFile(stagedPath, 'utf8')), []);
    }
    assert.equal(h.log.length, 0);
    assert(h.diagnostics.some(message => message.includes('private-data-unreadable')));
    assert(h.diagnostics.every(message => !message.includes(h.dir) && !message.includes(damaged)));
  });
  for (const damaged of ['{broken', '{}', '[null]']) await test('staging preserves unreadable authoritative approval bytes', async () => {
    const h = harness(); await connect(h, 'account-a');
    const file = path.join(h.dir, 'email/staged-actions.json'); await fs.writeFile(file, damaged); h.log.length = 0;
    await assert.rejects(stage(h, 'account-a'), /private/);
    assert.equal(await fs.readFile(file, 'utf8'), damaged);
    await assert.rejects(h.store.disconnectAccount({ all: true }), /private/);
    assert.equal(await fs.readFile(file, 'utf8'), damaged); assert.equal(h.log.length, 0);
  });
  await test('pending-state I/O failure reports an unknown count after a successful clear', async () => {
    const h = harness(); await h.store.startOAuth();
    const statePath = path.join(h.dir, 'email/oauth-states.json');
    const originalRead = fs.readFile;
    try {
      fs.readFile = async (file, ...args) => {
        if (file === statePath) throw Object.assign(new Error(`PRIVATE_PATH ${statePath}`), { code: 'EACCES', path: statePath });
        return originalRead(file, ...args);
      };
      const result = await h.store.disconnectAccount({ cancelPendingOnly: true });
      assert.equal(result.ok, true); assert.equal(result.pendingCancelled, null);
      assert.deepEqual(result.cleanupSkipped, [{ file: 'oauth-states.json', status: 'status-unavailable' }]);
      assert.deepEqual(JSON.parse(await originalRead(statePath, 'utf8')), []);
      assert(h.diagnostics.every(message => !message.includes(statePath) && !message.includes('PRIVATE_PATH')));
    } finally { fs.readFile = originalRead; }
  });
  await test('failed pending-state clear cannot report successful cancellation', async () => {
    let blockWrite = false;
    const h = harness({ atomicWriteFile: async (file, data, options) => {
      if (blockWrite && file.endsWith('oauth-states.json')) throw Object.assign(new Error('Synthetic state write denied'), { code: 'EACCES' });
      return atomicWriteFile(file, data, options);
    } });
    await h.store.startOAuth();
    const statePath = path.join(h.dir, 'email/oauth-states.json'); const before = await fs.readFile(statePath, 'utf8');
    blockWrite = true;
    await assert.rejects(h.store.disconnectAccount({ cancelPendingOnly: true }), /Synthetic state write denied/);
    assert.equal(await fs.readFile(statePath, 'utf8'), before); assert.equal(h.log.length, 0);
  });
  await test('pending cancellation with damaged files aborts a claimed late callback without changing accounts', async () => {
    const h = harness(); const started = deferred(); const release = deferred();
    h.settings.beforeToken = async () => { started.resolve(); await release.promise; };
    const attempt = await h.store.startOAuth(); const callbackResult = h.store.completeOAuthCallback(callback(attempt.state));
    await started.promise;
    const accountsPath = path.join(h.dir, 'email/gmail-accounts.json'); const statesPath = path.join(h.dir, 'email/oauth-states.json');
    await fs.writeFile(accountsPath, '{broken-accounts'); await fs.writeFile(statesPath, '{broken-states');
    const cancelled = await h.store.disconnectAccount({ cancelPendingOnly: true });
    assert.equal(cancelled.ok, true); assert.equal(cancelled.pendingCancelled, null);
    assert.match((await callbackResult).message, /cancelled/); assert.equal(h.log[0].signal.aborted, true);
    release.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(await fs.readFile(accountsPath, 'utf8'), '{broken-accounts');
    assert.deepEqual(JSON.parse(await fs.readFile(statesPath, 'utf8')), []);
  });
  await test('pending status survives another store and cancellation preserves connected accounts', async () => {
    const h = harness();
    await connect(h, 'account-a');
    const attempt = await h.store.startOAuth();
    assert.equal((await h.store.status()).pendingAuthorizationCount, 1);
    const reloaded = createGmailEmailStore({ storageDir: h.dir, atomicWriteFile, env: { GOOGLE_CLIENT_ID: 'fixture-client' }, fetchImpl: async () => { violations.push('Unexpected reload network'); throw new Error('No network'); } });
    assert.equal((await reloaded.status()).pendingAuthorization, true);
    const cancelled = await h.store.disconnectAccount({ cancelPendingOnly: true });
    assert.equal(cancelled.removed, 0);
    assert.equal(cancelled.pendingCancelled, 1);
    assert.equal((await h.store.status()).ready, true);
    assert.equal((await reloaded.status()).pendingAuthorization, false);
    assert.match((await h.store.completeOAuthCallback(callback(attempt.state))).message, /not found/);
  });
  await test('single-account disconnect cancels all unverified authorizations', async () => {
    const h = harness(); await connect(h, 'account-a'); await connect(h, 'account-b');
    const attempt = await h.store.startOAuth({ accountId: 'account-b' });
    const started = deferred(); const release = deferred();
    h.settings.beforeToken = async () => { started.resolve(); await release.promise; };
    const pending = h.store.completeOAuthCallback(callback(attempt.state));
    await started.promise;
    assert.equal((await h.store.status()).pendingAuthorization, true, 'Claimed in-flight authorization remains visible');
    const disconnected = await h.store.disconnectAccount({ accountId: 'account-a' });
    assert.equal(disconnected.pendingCancelled, 1);
    assert.match((await pending).message, /cancelled/);
    release.resolve();
    assert.equal((await h.store.status()).accounts[0].accountId, 'account-b');
  });
  await test('disconnect with no accounts or pending work reports a truthful no-op', async () => {
    const h = harness(); const result = await h.store.disconnectAccount({ all: true });
    assert.equal(result.removed, 0); assert.equal(result.pendingCancelled, 0);
    assert.match(result.message, /No Gmail accounts were connected/);
    assert.doesNotMatch(result.message, /sign-ins were cancelled/);
  });
  await test('disconnect invalidates only the removed account approvals/cache and never falls back', async () => {
    const h = harness(); await connect(h, 'account-a'); await connect(h, 'account-b');
    await atomicWriteFile(path.join(h.dir, 'email/triage-cache.json'), JSON.stringify({ items: ['account-a', 'account-b'].map(id => ({ id, accountId: id, threadId: `thread-${id}` })) }));
    const a = await stage(h, 'account-a'); const b = await stage(h, 'account-b');
    assert.equal(a.ok, true); assert.equal(b.ok, true);
    assert.notEqual(a.stagedAction.id, b.stagedAction.id);
    assert.equal(a.stagedAction.emailAddress, 'account-a@example.invalid');
    h.log.length = 0;
    await h.store.disconnectAccount({ accountId: 'account-a' });
    assert.match((await h.store.confirmAction({ stagedActionId: a.stagedAction.id, confirmed: true })).message, /not found|cancelled/);
    const stagedFile = path.join(h.dir, 'email/staged-actions.json');
    const remaining = JSON.parse(await fs.readFile(stagedFile, 'utf8'));
    assert.deepEqual(remaining.map(item => item.accountId), ['account-b']);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(h.dir, 'email/triage-cache.json'), 'utf8')).items.map(item => item.accountId), ['account-b']);
    // Exercise a legacy/stale approval that survived an older disconnect implementation.
    await atomicWriteFile(stagedFile, JSON.stringify([...remaining, a.stagedAction]));
    assert.match((await h.store.confirmAction({ stagedActionId: a.stagedAction.id, confirmed: true })).message, /approved for this action is no longer connected/);
    assert.equal(h.log.length, 0);
    assert.equal((await stage(h, 'account-a')).ok, false);
  });
  await test('one approval dispatches once and cannot be confirmed without approval', async () => {
    const h = harness(); await connect(h, 'account-a'); const staged = await stage(h, 'account-a');
    h.log.length = 0;
    assert.equal((await h.store.confirmAction({ stagedActionId: staged.stagedAction.id })).status, 'confirmation-required');
    assert.equal(h.log.length, 0);
    const started = deferred(); const release = deferred();
    h.settings.beforeData = async () => { started.resolve(); await release.promise; };
    const first = h.store.confirmAction({ stagedActionId: staged.stagedAction.id, confirmed: true });
    await started.promise;
    assert.match((await h.store.confirmAction({ stagedActionId: staged.stagedAction.id, confirmed: true })).message, /not found/);
    release.resolve(); assert.equal((await first).ok, true);
    assert.equal(h.log.filter(item => item.url.includes('/modify')).length, 1);
  });
  await test('disconnect during draft creation prevents send and preserves newer other-account approvals', async () => {
    const h = harness(); await connect(h, 'account-a'); await connect(h, 'account-b');
    const staged = await stage(h, 'account-a', 'send_reply'); h.log.length = 0;
    const started = deferred(); const release = deferred();
    h.settings.beforeData = async () => { started.resolve(); await release.promise; };
    const pending = h.store.confirmAction({ stagedActionId: staged.stagedAction.id, confirmed: true });
    await started.promise;
    const b = await stage(h, 'account-b'); assert.equal(b.ok, true);
    await h.store.disconnectAccount({ accountId: 'account-a' });
    const result = await pending;
    assert.equal(result.status, 'email-action-incomplete'); assert.match(result.message, /cancelled|disconnected/);
    release.resolve(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.log.filter(item => item.url.endsWith('/send')).length, 0);
    assert.equal(h.log.find(item => item.url.endsWith('/drafts')).signal.aborted, true);
    assert.deepEqual(JSON.parse(await fs.readFile(path.join(h.dir, 'email/staged-actions.json'), 'utf8')).map(item => item.id), [b.stagedAction.id]);
  });
  await test('disconnect queued during approval claim wins before any Gmail request', async () => {
    let pauseClaim = false; const claimed = deferred(); const release = deferred();
    const h = harness({ atomicWriteFile: async (file, data, options) => {
      await atomicWriteFile(file, data, options);
      if (pauseClaim && file.endsWith('staged-actions.json') && JSON.parse(data).length === 0) { pauseClaim = false; claimed.resolve(); await release.promise; }
    } });
    await connect(h, 'account-a'); const staged = await stage(h, 'account-a'); h.log.length = 0; pauseClaim = true;
    const pending = h.store.confirmAction({ stagedActionId: staged.stagedAction.id, confirmed: true });
    await claimed.promise;
    const disconnect = h.store.disconnectAccount({ accountId: 'account-a' });
    release.resolve(); await disconnect;
    const result = await pending; assert.equal(result.ok, false); assert.match(result.message, /disconnected|no longer connected/);
    assert.equal(h.log.length, 0);
  });
  for (const phase of ['refresh', 'data']) await test(`hung Gmail ${phase} is bounded without retrying an approval`, async () => {
    const h = harness({ gmailRequestTimeoutMs: 15 }); await connect(h, 'account-a');
    const staged = await stage(h, 'account-a'); h.log.length = 0;
    if (phase === 'refresh') h.settings.beforeToken = () => new Promise(() => {});
    else h.settings.beforeData = () => new Promise(() => {});
    const result = await h.store.confirmAction({ stagedActionId: staged.stagedAction.id, confirmed: true });
    assert.equal(result.status, 'email-action-incomplete'); assert.match(result.message, /timed out/);
    assert.equal(h.log.at(-1).signal.aborted, true);
    assert.match((await h.store.confirmAction({ stagedActionId: staged.stagedAction.id, confirmed: true })).message, /not found/);
  });
  await test('status reports unreadable private data without destroying it', async () => {
    const h = harness(); await h.store.startOAuth();
    for (const filename of ['oauth-states.json', 'gmail-accounts.json']) {
      const file = path.join(h.dir, 'email', filename); await fs.writeFile(file, '{broken');
      const result = await h.store.status(); assert.equal(result.ok, false); assert.equal(result.status, 'private-data-unreadable'); assert.match(result.message, /could not be read/);
      assert.equal(await fs.readFile(file, 'utf8'), '{broken'); await fs.writeFile(file, '[]');
    }
  });
  await test('local inventory retains structured Gmail failures without starting the agent', async () => {
    const source = await fs.readFile(new URL('../server/localAgent.mjs', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('localAgent.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declarations = ['localDataInventory', 'summarizePath', 'combinePathSummaries', 'pathInside'].map(name => {
      const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
      assert(declaration, `Locate actual ${name} inventory function`);
      return declaration.getText(ast);
    });
    const h = harness(); await h.store.startOAuth();
    const damagedAccounts = path.join(h.dir, 'email/gmail-accounts.json');
    await fs.writeFile(damagedAccounts, '{broken');
    const gmailFailure = await h.store.status();
    assert.equal(gmailFailure.status, 'private-data-unreadable');
    const inventoryRoot = path.join(root, 'inventory');
    const offboardingRoots = Object.fromEntries(['storageRoot', 'runtimeRoot', 'configRoot', 'archiveRoot']
      .map(key => [key, path.join(inventoryRoot, key)]));
    const configEnv = { JASPER_APP_CONFIG_DIR: offboardingRoots.configRoot };
    const manager = createOffboardingDeletion({ roots: offboardingRoots, env: configEnv });
    const indexDir = path.join(offboardingRoots.storageRoot, '.jasper');
    const sharedRecords = path.join(offboardingRoots.storageRoot, 'Memories');
    const context = vm.createContext({
      fs, path, redact, deletionTargets, DELETE_PHRASE, offboardingRoots, offboardingDeletion: manager,
      appConfigPath: () => appConfigPath(configEnv),
      // Non-OAuth archive/provider inventory is an explicit synthetic boundary.
      // Actual deletion preview/status and path summaries read disposable roots only.
      localDataResetTargetDefinitions: () => [{ id: 'local_records', paths: [indexDir, sharedRecords] }],
      localIndexCounts: async () => ({}), providerCredentialsStatus: async () => ({ providers: [], store: {} }),
      providerCredentialStoreInfo: () => ({}), emailStore: h.store,
      LOCAL_DATA_RESET_CONFIRMATION: 'RESET JASPER', OFFBOARDING_ARCHIVES_DIR: offboardingRoots.archiveRoot,
      STORAGE_ROOT: offboardingRoots.storageRoot, RUNTIME_ROOT: offboardingRoots.runtimeRoot, PROJECT_ROOT: inventoryRoot,
      INDEX_DIR: indexDir, AUTONOMY_DIR: path.join(offboardingRoots.runtimeRoot, '.jasper-autonomy'),
      GENERATED_APPS_DIR: path.join(offboardingRoots.runtimeRoot, 'generated-apps'), EMAIL_STORAGE_DIR: h.dir,
      MACOS_CALENDAR_HELPER_APP: path.join(inventoryRoot, 'Synthetic Calendar Helper.app'),
    });
    vm.runInContext(declarations.join('\n'), context);
    const result = await context.localDataInventory();
    assert.equal(result.gmail.status, 'private-data-unreadable');
    assert.equal(result.gmail.message, gmailFailure.message);
    assert.equal(result.gmail.ready, false);
    assert.equal(result.deletion.pending, null);
    assert(result.deletionTargets.some(target => target.id === 'gmail_tokens'));
    assert(result.retainedSharedPaths.includes(sharedRecords));
    assert.equal(result.paths.appConfigFile, appConfigPath(configEnv));
    context.emailStore = { status: async () => { throw new Error('synthetic unreadable state'); } };
    assert.equal((await context.localDataInventory()).gmail.status, 'status-unavailable');
    assert.equal(await fs.readFile(damagedAccounts, 'utf8'), '{broken');
    assert.equal(h.log.length, 0, 'Inventory must not contact the mocked Google endpoints');
  });
  for (const damaged of ['{broken', '{"items":null}', '{"items":[null]}']) await test('damaged derived triage cannot block cancellation or token removal', async () => {
    const h = harness(); await connect(h, 'account-a'); const staged = await stage(h, 'account-a');
    await h.store.startOAuth(); const file = path.join(h.dir, 'email/triage-cache.json'); await fs.writeFile(file, damaged);
    const cancelled = await h.store.disconnectAccount({ cancelPendingOnly: true });
    assert.equal(cancelled.ok, true); assert.equal(cancelled.removed, 0); assert.equal(cancelled.pendingCancelled, 1);
    assert.equal(await fs.readFile(file, 'utf8'), damaged); assert.equal((await h.store.status()).ready, true);
    const disconnected = await h.store.disconnectAccount({ all: true }); assert.equal(disconnected.ok, true); assert.equal(disconnected.removed, 1);
    assert.deepEqual(disconnected.cleanupSkipped, [{ file: 'triage-cache.json', status: 'private-data-unreadable' }]);
    assert.match(disconnected.message, /cache cleanup did not complete/); assert.equal(await fs.readFile(file, 'utf8'), damaged);
    assert.equal((await h.store.status()).ready, false); assert.match((await h.store.confirmAction({ stagedActionId: staged.stagedAction.id, confirmed: true })).message, /not found/);
  });
  await test('pending cancellation ignores damaged staged approvals while removal preserves their authority', async () => {
    const h = harness(); await connect(h, 'account-a'); await h.store.startOAuth();
    const file = path.join(h.dir, 'email/staged-actions.json'); await fs.writeFile(file, '{broken');
    assert.equal((await h.store.disconnectAccount({ cancelPendingOnly: true })).ok, true);
    assert.equal(await fs.readFile(file, 'utf8'), '{broken'); assert.equal((await h.store.status()).ready, true);
    await assert.rejects(h.store.disconnectAccount({ all: true }), /private connection data/);
    assert.equal((await h.store.status()).ready, true);
  });
  await test('I/O status is unavailable and account shape corruption is distinct without logging private bytes', async () => {
    const h = harness(); await h.store.startOAuth(); const file = path.join(h.dir, 'email/gmail-accounts.json');
    await fs.mkdir(file); const io = await h.store.status();
    assert.equal(io.status, 'status-unavailable'); assert.doesNotMatch(io.message, /Restore|repair|corrupt/i);
    assert(h.diagnostics.some(message => message.includes('EISDIR'))); assert(!h.diagnostics.some(message => message.includes(h.dir)));
    await fs.rmdir(file); await fs.writeFile(file, '[null]');
    assert.equal((await h.store.status()).status, 'private-data-unreadable');
    await fs.writeFile(file, '{"secret":"PRIVATE_SYNTAX_SENTINEL",');
    assert.equal((await h.store.status()).status, 'private-data-unreadable'); assert(!h.diagnostics.some(message => message.includes('PRIVATE_SYNTAX_SENTINEL')));
    const badRoot = path.join(root, `not-directory-${++sequence}`); await fs.writeFile(badRoot, 'keep');
    const blocked = createGmailEmailStore({ storageDir: badRoot, atomicWriteFile, log: () => {}, env: {}, fetchImpl: async () => { violations.push('Unexpected I/O test fetch'); } });
    assert.equal((await blocked.status()).status, 'status-unavailable'); assert.equal(await fs.readFile(badRoot, 'utf8'), 'keep');
  });
  await test('thread and draft account selection never substitutes a different mailbox', async () => {
    const h = harness(); await connect(h, 'account-a');
    h.settings.data = () => ({ id: 'thread-a', messages: [] });
    for (const method of ['getThread', 'draftReply']) {
      h.log.length = 0;
      for (const accountId of ['missing', '', null, 0, false]) {
        const unknown = await h.store[method]({ accountId, threadId: 'thread-a' });
        assert.equal(unknown.ok, false); assert.match(unknown.message, /exact connected Gmail account/); assert.equal(h.log.length, 0);
      }
      await h.store[method]({ threadId: 'thread-a' }); assert(h.log.some(item => item.url.includes('/threads/')), 'One connected account allows omission');
    }
    await connect(h, 'account-b'); h.log.length = 0;
    for (const method of ['getThread', 'draftReply']) { assert.equal((await h.store[method]({ threadId: 'thread-a' })).ok, false); assert.equal(h.log.length, 0); }
    await h.store.disconnectAccount({ accountId: 'account-a' }); h.log.length = 0;
    for (const method of ['getThread', 'draftReply']) { assert.equal((await h.store[method]({ accountId: 'account-a', threadId: 'thread-a' })).ok, false); assert.equal(h.log.length, 0); }
  });
  await test('Gmail digests scope live reads, counts, searches and the shared inbox cache', async () => {
    const accounts = ['account-a', 'account-b'].map(accountId => ({
      accountId, emailAddress: `${accountId}@example.invalid`, accessToken: accountId, scopes,
    }));
    const h = harness({ env: { JASPER_GMAIL_ACCOUNTS_JSON: JSON.stringify(accounts) } });
    h.settings.data = (url, options) => {
      const account = options.headers.Authorization.split(' ')[1];
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/threads')) {
        const query = searchParams.get('q');
        const ids = query === 'subject:special' ? ['special'] : ['one', 'two'];
        return { threads: ids.slice(0, Number(searchParams.get('maxResults'))).map(id => ({ id: `${account}-${id}` })) };
      }
      return { id: pathname.split('/').at(-1), messages: [] };
    };
    const ids = result => result.items.map(item => item.threadId).sort();
    const both = ['account-a-one', 'account-a-two', 'account-b-one', 'account-b-two'];
    const cache = path.join(h.dir, 'email/triage-cache.json');
    for (const method of ['readDigest', 'classifyEmails']) {
      h.log.length = 0;
      assert.deepEqual(ids(await h.store[method]({ accountId: 'account-b' })), ['account-b-one', 'account-b-two']);
      assert.ok(h.log.length > 0 && h.log.every(entry => entry.headers.Authorization === 'Bearer account-b'));
    }
    await assert.rejects(fs.access(cache), { code: 'ENOENT' });
    const firstDraft = await h.store.draftReply({ accountId: 'account-b', threadId: 'account-b-one' });
    assert.equal(firstDraft.ok, true);
    const onePerAccount = await h.store.readDigest({ limit: 1 });
    assert.equal(onePerAccount.counts.total, 2);
    const full = await h.store.readDigest();
    assert.deepEqual(ids(full), both);
    assert.equal(full.items.find(item => item.threadId === 'account-b-one').draftReply, firstDraft.draftReply);
    const snapshot = await fs.readFile(cache, 'utf8');
    for (const method of ['readDigest', 'classifyEmails']) {
      const result = await h.store[method]({ accountId: ' account-a ', query: 'subject:special' });
      assert.deepEqual(ids(result), ['account-a-special']);
      assert.equal(result.counts.total, 1);
      assert.deepEqual(ids(await h.store[method]({ query: 'subject:special' })), ['account-a-special', 'account-b-special']);
      h.log.length = 0;
      for (const accountId of ['', null, false, 'missing']) {
        assert.equal((await h.store[method]({ accountId })).ok, false);
      }
      assert.equal(h.log.length, 0);
    }
    h.log.length = 0;
    await h.store.readDigest({ lookbackDays: 2 });
    assert.ok(h.log.some(entry => new URL(entry.url).searchParams.get('q') === 'in:inbox newer_than:2d'));
    assert.equal(await fs.readFile(cache, 'utf8'), snapshot);
    h.log.length = 0;
    assert.deepEqual(ids(await h.store.readDigest()), both);
    assert.equal(h.log.length, 0, 'the original full-inbox result is still reusable');
  });
  await test('legacy digest filters disconnected account records before returning cached content', async () => {
    const h = harness(); await connect(h, 'account-b'); h.log.length = 0;
    await fs.writeFile(path.join(h.dir, 'email/triage-cache.json'), JSON.stringify({ items: [
      { id: 'old', accountId: 'account-a', subject: 'PRIVATE_OLD_ACCOUNT', priority: 5 },
      { id: 'current', accountId: 'account-b', subject: 'Current fixture', priority: 1 },
    ] }));
    const result = await h.store.readDigest(); assert.deepEqual(result.items.map(item => item.id), ['current']); assert.equal(result.counts.total, 1); assert.equal(h.log.length, 0);
  });
  await test('Gmail setup diagnostic preserves status failures without offering OAuth configuration', async () => {
    const source = await fs.readFile(new URL('../server/localAgent.mjs', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('localAgent.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declarations = ast.statements.filter(node => ts.isFunctionDeclaration(node) && ['gmailSetupDiagnostic', 'setupDiagnosticRecord'].includes(node.name?.text)); assert.equal(declarations.length, 2);
    let failure = 'private-data-unreadable'; const context = vm.createContext({ emailStore: { status: async () => ({ ok: false, status: failure, message: 'Synthetic status unavailable' }) } });
    vm.runInContext(declarations.map(node => node.getText(ast)).join('\n'), context);
    for (failure of ['private-data-unreadable', 'status-unavailable']) {
      const result = await context.gmailSetupDiagnostic(); assert.equal(result.status, 'needs-attention'); assert.equal(result.details, failure); assert.equal(result.localAction, null);
      assert.equal(result.message, 'Synthetic status unavailable'); assert.equal(result.ok, false);
    }
    context.emailStore.status = async () => { throw new Error('Synthetic I/O'); };
    assert.equal((await context.gmailSetupDiagnostic()).details, 'status-unavailable');
    const guidance = await fs.readFile(new URL('../services/jarvisService.ts', import.meta.url), 'utf8');
    assert.match(guidance, /Required for stage_email_action even when only one account is connected/);
    assert.match(guidance, /If missing, list accounts first/);
  });
  await test('agent-built Gmail store keeps connection data that iCloud cannot download', async () => {
    const source = await fs.readFile(new URL('../server/localAgent.mjs', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('localAgent.mjs', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declaration = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'buildEmailStore'); assert(declaration, 'Locate the agent Gmail store factory');
    const dir = path.join(root, `agent-store-${++sequence}`); const accountPath = path.join(dir, 'email/gmail-accounts.json');
    await fs.mkdir(path.dirname(accountPath), { recursive: true }); await fs.writeFile(accountPath, '[]');
    const checked = [];
    const context = vm.createContext({
      createGmailEmailStore, createMacMailReader, EMAIL_STORAGE_DIR: dir, process: { env: {} }, createId: prefix => `${prefix}_agent`, notificationCenter: null, LOCAL_AGENT_BASE_URL: 'http://127.0.0.1:8787',
      atomicWriteFile: async () => { violations.push('Unavailable connection data must not be replaced'); },
      // An evicted iCloud placeholder whose download fails.
      isDatalessFile: async file => { checked.push(path.basename(file)); return true; },
      downloadDatalessFile: async () => false,
    });
    vm.runInContext(declaration.getText(ast), context);
    const status = await context.buildEmailStore().status();
    assert(checked.includes('gmail-accounts.json'), 'Gmail connection reads must check for iCloud placeholders');
    assert.equal(status.ok, false); assert.equal(status.status, 'status-unavailable');
    assert.equal(await fs.readFile(accountPath, 'utf8'), '[]');
  });
  console.log(`OAuth lifecycle smoke passed (${cases} cases).`);
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
