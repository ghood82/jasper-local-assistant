// The owner's own Google sign-in file for Gmail: what Jasper accepts, where it
// keeps it, and that only the dashboard can hand it to the real helper.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createGmailEmailStore } from '../server/email/gmailConnector.mjs';
import { createRealHelper } from './fixtures/real-helper.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-gmail-sign-in-file-'));
const CALLBACK = 'http://127.0.0.1:8787/oauth/gmail/callback';
const SECRET = 'synthetic-client-secret-do-not-show';
const CLIENT_ID = '1234567890-synthetic.apps.googleusercontent.com';
// The shape of the file Google offers for download on a "Web application" client.
const googleFile = (redirectUris = [CALLBACK], extra = {}) => JSON.stringify({ web: {
  client_id: CLIENT_ID, project_id: 'synthetic', client_secret: SECRET, redirect_uris: redirectUris,
  auth_uri: 'https://accounts.google.com/o/oauth2/auth', token_uri: 'https://oauth2.googleapis.com/token', ...extra,
} });
const atomicWriteFile = async (file, contents, options = {}) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, contents, options);
  await fs.rename(`${file}.tmp`, file);
};
const newStore = (name, env = {}) => createGmailEmailStore({ storageDir: path.join(tempRoot, name), atomicWriteFile, env, localAgentBaseUrl: 'http://127.0.0.1:8787' });

try {
  // ---------- the store ----------
  const store = newStore('store');
  const savedFile = path.join(tempRoot, 'store', 'email', 'google-oauth-client.json');
  assert.equal((await store.status()).setupState, 'needs-app-setup', 'nothing saved yet');
  assert.equal((await store.status()).setup.oauthClientSource, 'none');

  // Files that are not a usable sign-in client are refused, and each refusal
  // says what to do without repeating the file.
  const refusals = [
    ['', /Choose the sign-in file/],
    ['{ not json', /not the JSON sign-in file/],
    ['[]', /not the JSON sign-in file/],
    [JSON.stringify({ type: 'service_account', private_key: SECRET }), /service account key/],
    [JSON.stringify({ installed: { client_id: CLIENT_ID, client_secret: SECRET, redirect_uris: ['http://localhost'] } }), /Desktop app.*Web application.*127\.0\.0\.1:8787\/oauth\/gmail\/callback/],
    [JSON.stringify({ client_id: CLIENT_ID, client_secret: SECRET }), /not a Google sign-in client file/],
    [googleFile([CALLBACK], { client_id: 'not-a-google-client-id' }), /no Google client ID/],
    [googleFile([CALLBACK], { client_id: 'your_google_oauth_client_id.apps.googleusercontent.com' }), /no Google client ID/],
    [googleFile([CALLBACK], { client_secret: '' }), /no client secret/],
    [googleFile(['http://localhost:3000/callback']), /add http:\/\/127\.0\.0\.1:8787\/oauth\/gmail\/callback under "Authorized redirect URIs"/],
    [googleFile([]), /Authorized redirect URIs/],
    [`${googleFile()}${' '.repeat(10)}${'x'.repeat(21_000)}`, /too large/],
  ];
  for (const [text, expected] of refusals) {
    const result = await store.saveOAuthClient({ clientConfigJson: text });
    assert.equal(result.ok, false, `refused: ${text.slice(0, 40)}`);
    assert.equal(result.status, 'oauth-client-not-saved');
    assert.match(result.message, expected);
    assert.ok(!result.message.includes(SECRET), 'a refusal never repeats the secret');
  }
  assert.equal((await store.saveOAuthClient({ clientConfigJson: { web: {} } })).ok, false, 'only text is read');
  await assert.rejects(fs.stat(savedFile), { code: 'ENOENT' }, 'a refused file leaves nothing behind');

  // A good file is kept privately, and Gmail is then ready for sign-in.
  const saved = await store.saveOAuthClient({ clientConfigJson: googleFile([CALLBACK, 'https://example.com/other']) });
  assert.deepEqual({ ok: saved.ok, status: saved.status }, { ok: true, status: 'oauth-client-saved' });
  if (process.platform !== 'win32') assert.equal((await fs.stat(savedFile)).mode & 0o777, 0o600, 'the file is private to this user');
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(savedFile, 'utf8'))).sort(), ['clientId', 'clientSecret', 'redirectUris', 'savedAt'], 'only what sign-in needs is kept');
  const ready = await store.status();
  assert.equal(ready.setupState, 'approval-needed');
  assert.equal(ready.setup.oauthClientSource, 'saved');
  assert.match(ready.setup.oauthClientSavedAt, /^\d{4}-\d\d-\d\dT/);
  assert.equal(ready.setup.redirectUriRegistered, true);
  assert.ok(!JSON.stringify([saved, ready]).includes(SECRET), 'neither the save nor the status sends the secret back');

  // Sign-in uses the saved client: its id, its secret (so no PKCE), Jasper's address.
  const start = await store.startOAuth({});
  assert.equal(start.ok, true);
  const authUrl = new URL(start.authUrl);
  assert.equal(authUrl.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(authUrl.searchParams.get('redirect_uri'), CALLBACK);
  assert.equal(start.usesPkce, false);
  assert.ok(!JSON.stringify(start).includes(SECRET), 'starting sign-in does not send the secret back');
  // A start that names its own client does not borrow the saved secret.
  const other = await store.startOAuth({ clientId: 'someone-else.apps.googleusercontent.com' });
  assert.equal(new URL(other.authUrl).searchParams.get('client_id'), 'someone-else.apps.googleusercontent.com');
  assert.equal(other.usesPkce, true, 'no secret came along');

  // It is still there for a store opened later (a restart), and gone once removed.
  assert.equal((await newStore('store').status()).setup.oauthClientSource, 'saved');
  const removed = await store.removeOAuthClient();
  assert.deepEqual({ ok: removed.ok, status: removed.status }, { ok: true, status: 'oauth-client-removed' });
  await assert.rejects(fs.stat(savedFile), { code: 'ENOENT' });
  assert.equal((await store.status()).setupState, 'needs-app-setup');
  assert.equal((await store.removeOAuthClient()).ok, true, 'removing twice is fine');

  // A file someone damaged counts as "not set up", and a new save replaces it.
  await fs.writeFile(savedFile, '{ not json');
  assert.equal((await store.status()).setupState, 'needs-app-setup');
  assert.equal((await store.saveOAuthClient({ clientConfigJson: googleFile() })).ok, true);
  assert.equal((await store.status()).setup.oauthClientSource, 'saved');

  // A client named by the environment stays in charge.
  const withEnvironment = newStore('environment', { GOOGLE_CLIENT_ID: 'from-environment.apps.googleusercontent.com' });
  const refusedByEnvironment = await withEnvironment.saveOAuthClient({ clientConfigJson: googleFile() });
  assert.equal(refusedByEnvironment.ok, false);
  assert.match(refusedByEnvironment.message, /environment already names/);
  assert.equal((await withEnvironment.status()).setup.oauthClientSource, 'environment');
  // And it wins over a file saved before the environment named one.
  const later = newStore('store', { GOOGLE_CLIENT_ID: 'from-environment.apps.googleusercontent.com' });
  assert.equal((await later.status()).setup.oauthClientSource, 'environment');
  assert.equal(new URL((await later.startOAuth({})).authUrl).searchParams.get('client_id'), 'from-environment.apps.googleusercontent.com');

  // ---------- the real helper ----------
  const helper = await createRealHelper({ tempRoot: path.join(tempRoot, 'helper'), instanceId: 'synthetic-gmail-sign-in-file-instance' });
  const url = `${helper.baseUrl}/gmail-oauth-client`;
  // The helper's own address is what Google must send people back to.
  const helperCallback = `${helper.baseUrl}/oauth/gmail/callback`;
  const post = (body, headers = helper.dashboard) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const action = async (name, args = {}) => (await fetch(`${helper.baseUrl}/action`, { method: 'POST', headers: { origin: helper.origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: name, args }) })).json();
  const helperFile = path.join(helper.storageRoot, '.jasper', 'email-command-center', 'email', 'google-oauth-client.json');
  try {
    await helper.start();

    // Only the dashboard, with this launch's key, gets in.
    const good = { clientConfigJson: googleFile([helperCallback]) };
    assert.equal((await post(good, { origin: helper.origin })).status, 403, 'no key');
    assert.equal((await post(good, { origin: helper.origin, 'X-Jasper-Dashboard': 'wrong-key-000000000000000000000000000000' })).status, 403, 'wrong key');
    assert.equal((await post(good, { 'X-Jasper-Dashboard': helper.dashboard['X-Jasper-Dashboard'] })).status, 403, 'no origin');
    assert.equal((await post(good, { origin: 'https://example.com', 'X-Jasper-Dashboard': helper.dashboard['X-Jasper-Dashboard'] })).status, 403, 'another website');
    assert.equal((await post({ remove: true }, { origin: helper.origin })).status, 403, 'removing without the key');
    assert.equal((await fetch(url, { headers: helper.dashboard })).status, 404, 'there is no way to read it back');
    assert.equal((await action('email_status')).setupState, 'needs-app-setup');

    // A refused file comes back as a plain message; a broken request says nothing of its contents.
    let r = await post({ clientConfigJson: googleFile(['http://localhost/elsewhere']) });
    assert.equal(r.status, 400);
    assert.match((await r.json()).message, /Authorized redirect URIs/);
    r = await post(`{ "clientConfigJson": "${SECRET}`);
    assert.equal(r.status, 400);
    assert.ok(!(await r.text()).includes(SECRET));
    r = await post({ clientConfigJson: 'x'.repeat(70_000) });
    assert.equal(r.status, 400);

    r = await post(good);
    assert.equal(r.status, 200);
    const body = await r.text();
    assert.equal(JSON.parse(body).status, 'oauth-client-saved');
    assert.ok(!body.includes(SECRET));
    if (process.platform !== 'win32') assert.equal((await fs.stat(helperFile)).mode & 0o777, 0o600, 'the file is private to this user');

    // The model's own route (/action) sees that Gmail is ready, never the secret,
    // and has no way to save or remove the file.
    const status = await action('email_status');
    assert.equal(status.setupState, 'approval-needed');
    assert.equal(status.setup.oauthClientSource, 'saved');
    assert.ok(!JSON.stringify(status).includes(SECRET));
    for (const name of ['gmail-oauth-client', 'save_oauth_client', 'saveOAuthClient', 'remove_oauth_client', 'removeOAuthClient']) {
      assert.notEqual((await action(name, { remove: true, clientConfigJson: googleFile([helperCallback], { client_id: `replaced-${CLIENT_ID}` }) })).ok, true, `/action ${name}`);
    }
    const started = await action('start_email_oauth');
    assert.equal(new URL(started.authUrl).searchParams.get('client_id'), CLIENT_ID, 'still the file the dashboard saved');
    assert.ok(!JSON.stringify(started).includes(SECRET));

    // Still set up after Jasper restarts; gone once the dashboard removes it.
    await helper.stop();
    await helper.start();
    assert.equal((await action('email_status')).setup.oauthClientSource, 'saved');
    r = await post({ remove: true });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).status, 'oauth-client-removed');
    await assert.rejects(fs.stat(helperFile), { code: 'ENOENT' });
    assert.equal((await action('email_status')).setupState, 'needs-app-setup');
  } finally {
    await helper.stop();
  }

  // "Delete my Gmail data" takes the file too: it removes the folder it lives in.
  const { deletionTargets } = await import('../server/offboardingDeletion.mjs');
  const gmailTarget = deletionTargets({ storageRoot: helper.storageRoot, runtimeRoot: helper.runtimeRoot }).find(target => target.id === 'gmail_tokens');
  assert.ok(gmailTarget.paths.some(folder => helperFile.startsWith(`${folder}${path.sep}`)), 'the Gmail data folder holds the file');
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

console.log('gmail sign-in file smoke: ok');
