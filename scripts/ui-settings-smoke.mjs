// Jasper's copy of the dashboard settings: the store's rules, and the real
// helper keeping them across a restart.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createUiSettingsStore, isUiSettingKey, UI_SETTINGS_FILE, UI_SETTINGS_LIMITS } from '../server/uiSettingsStore.mjs';
import { createRealHelper, DASHBOARD_KEY } from './fixtures/real-helper.mjs';
import { findLoadTimeStorageReads } from './load-time-storage-scan.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-ui-settings-smoke-'));

// ---------- nothing reads browser storage while the page's files load ----------
// index.tsx restores saved settings before the first render, but after every
// file it imports has loaded. A value read during load would be the one from
// before the restore. Read it when it is first needed instead.
{
  const scan = findLoadTimeStorageReads(projectRoot);
  assert.ok(scan.files > 20, `the scan followed the page's imports (${scan.files} files)`);
  assert.deepEqual(
    scan.findings.filter(finding => !/^index\.tsx:\d+\s+restoreUiSettings\(\)$/.test(finding)),
    [],
    'these lines use browser storage while their file loads; read it on first use instead',
  );
  assert.equal(scan.findings.length, 1, 'index.tsx starts the restore, and nothing else touches storage at load');

  // The scan itself: the shapes it must catch, and what it must leave alone.
  const fixture = path.join(tempRoot, 'scan-fixture');
  await fs.mkdir(fixture, { recursive: true });
  const write = (name, text) => fs.writeFile(path.join(fixture, name), text);
  await write('index.tsx', "import './direct';\nimport './viaLocal';\nimport './viaImport';\nimport './onTheSpot';\nimport './viaObject';\nimport './viaClass';\nimport './fine';\n");
  await write('direct.ts', "export const saved = window.localStorage.getItem('jasper.x');\n");
  await write('viaLocal.ts', "const read = () => localStorage.getItem('jasper.x');\nconst load = () => read();\nexport let value = load();\n");
  await write('store.ts', "export function readSaved() { return sessionStorage.getItem('jasper.x'); }\nexport const box = { get: () => localStorage.getItem('jasper.x') };\nexport class Remembered { value = localStorage.getItem('jasper.x'); }\n");
  await write('viaImport.ts', "import { readSaved } from './store';\nexport const value = readSaved();\n");
  await write('onTheSpot.ts', "export const value = (() => localStorage.getItem('jasper.x'))();\n");
  await write('viaObject.ts', "import { box } from './store';\nexport const value = box.get();\n");
  await write('viaClass.ts', "import { Remembered } from './store';\nexport const remembered = new Remembered();\n");
  await write('fine.ts', "import { readSaved, box } from './store';\nlet cached: string | null | undefined;\nexport const value = () => (cached ??= readSaved());\nexport function later() { return box.get() || localStorage.getItem('jasper.y'); }\nexport const settings = { localStorage: 'a label, not the storage' };\nexport const available = typeof localStorage !== 'undefined';\n");
  const found = findLoadTimeStorageReads(fixture).findings.map(finding => finding.split(':')[0]);
  assert.deepEqual([...new Set(found)].sort(), ['direct.ts', 'onTheSpot.ts', 'viaClass.ts', 'viaImport.ts', 'viaLocal.ts', 'viaObject.ts']);
}

// ---------- the store ----------
assert.equal(isUiSettingKey('jasper-first-run-setup-v1'), true);
assert.equal(isUiSettingKey('jasper.orbMode'), true);
assert.equal(isUiSettingKey('jasper_recent_morning_greetings'), true);
assert.equal(isUiSettingKey('jarvis_google_client_id'), true);
assert.equal(isUiSettingKey('nwm.layout'), true);
assert.equal(isUiSettingKey('jasper-diagnostics-log'), false, 'the diagnostics log is not a setting');
assert.equal(isUiSettingKey('jasper-active-voice-session-lock'), false, 'the live voice session marker is not a setting');
assert.equal(isUiSettingKey('nwm.graph.v1'), false, 'the offline map copy is not a setting');
assert.equal(isUiSettingKey('__proto__'), false);
assert.equal(isUiSettingKey('someone-elses-key'), false);
assert.equal(isUiSettingKey(7), false);

{
  const filePath = path.join(tempRoot, 'store', UI_SETTINGS_FILE);
  const writes = [];
  const writeFile = async (file, contents, options) => {
    writes.push(options);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents, options);
  };
  const store = createUiSettingsStore({ filePath, writeFile });
  assert.deepEqual(await store.read(), {}, 'nothing saved yet');

  let r = await store.apply({ set: { 'jasper-first-run-setup-v1': 'complete', 'jasper.orbMode': '1', 'not-a-setting': 'x', 'jasper.bad': 5 } });
  assert.deepEqual(r, { saved: 2, changed: true, skipped: ['not-a-setting', 'jasper.bad'] });
  assert.deepEqual(writes[0], { mode: 0o600 }, 'the file is private to this user');
  assert.deepEqual(await store.read(), { 'jasper-first-run-setup-v1': 'complete', 'jasper.orbMode': '1' });

  // The same values again write nothing.
  r = await store.apply({ set: { 'jasper.orbMode': '1' } });
  assert.equal(r.changed, false);
  assert.equal(writes.length, 1);

  // A second store on the same file reads what the first saved.
  assert.deepEqual(await createUiSettingsStore({ filePath, writeFile }).read(), { 'jasper-first-run-setup-v1': 'complete', 'jasper.orbMode': '1' });

  r = await store.apply({ remove: ['jasper.orbMode', 'never-there'], set: { 'jasper-voice-provider-mode': 'openai-realtime' } });
  assert.equal(r.changed, true);
  assert.deepEqual(await store.read(), { 'jasper-first-run-setup-v1': 'complete', 'jasper-voice-provider-mode': 'openai-realtime' });

  // Too long is skipped; the rest of the same change is still saved.
  r = await store.apply({ set: { 'jasper.big': 'x'.repeat(UI_SETTINGS_LIMITS.valueChars + 1), 'jasper.small': 'ok' } });
  assert.deepEqual(r.skipped, ['jasper.big']);
  assert.equal((await store.read())['jasper.small'], 'ok');

  // Changes made at the same moment all land.
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.apply({ set: { [`jasper.many.${i}`]: String(i) } })));
  assert.equal(Object.keys(await store.read()).filter(key => key.startsWith('jasper.many.')).length, 20);

  // A data reset removes the file while Jasper runs: nothing is remembered from before.
  await fs.rm(filePath);
  assert.deepEqual(await store.read(), {});
  await store.apply({ set: { 'jasper.orbMode': '1' } });
  assert.deepEqual(await store.read(), { 'jasper.orbMode': '1' });

  // A file that is not JSON counts as empty and is replaced by the next save.
  const broken = path.join(tempRoot, 'broken', UI_SETTINGS_FILE);
  await fs.mkdir(path.dirname(broken), { recursive: true });
  await fs.writeFile(broken, '{ not json');
  const recovered = createUiSettingsStore({ filePath: broken, writeFile });
  assert.deepEqual(await recovered.read(), {});
  await recovered.apply({ set: { 'jasper.orbMode': '0' } });
  assert.deepEqual(JSON.parse(await fs.readFile(broken, 'utf8')).values, { 'jasper.orbMode': '0' });

  // Only strings with a setting's name are read back from a file someone edited.
  await fs.writeFile(broken, JSON.stringify({ values: { 'jasper.orbMode': '1', 'evil': 'x', 'jasper.count': 3, '__proto__': 'y' } }));
  assert.deepEqual(await createUiSettingsStore({ filePath: broken, writeFile }).read(), { 'jasper.orbMode': '1' });
}

// ---------- the real helper ----------
const helper = await createRealHelper({ tempRoot, instanceId: 'synthetic-ui-settings-instance' });
const { port, origin, dashboard } = helper;
const url = `${helper.baseUrl}/ui-settings`;
const settingsFile = path.join(helper.runtimeRoot, '.jasper-autonomy', UI_SETTINGS_FILE);
const get = headers => fetch(url, { headers });
const post = (body, headers = dashboard) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

try {
  await helper.start();

  // Only the dashboard, with this launch's key, gets in.
  assert.equal((await get({ origin })).status, 403, 'no key');
  assert.equal((await get({ origin, 'X-Jasper-Dashboard': 'wrong-key-000000000000000000000000000000' })).status, 403, 'wrong key');
  assert.equal((await get({ 'X-Jasper-Dashboard': DASHBOARD_KEY })).status, 403, 'no origin');
  assert.equal((await get({ origin: 'https://example.com', 'X-Jasper-Dashboard': DASHBOARD_KEY })).status, 403, 'another website');
  assert.equal((await post({ set: { 'jasper.orbMode': '1' } }, { origin })).status, 403, 'saving without the key');

  let r = await get(dashboard);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, values: {} });

  r = await post({ set: { 'jasper-first-run-setup-v1': 'complete', 'jasper-voice-provider-mode': 'openai-realtime', 'not-a-setting': 'x' } });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, saved: 2, changed: true, skipped: ['not-a-setting'] });
  assert.equal((await fs.stat(settingsFile)).mode & 0o777, 0o600, 'the file is private to this user');
  assert.equal((await post('not an object')).status, 200, 'a strange body changes nothing');
  r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...dashboard }, body: '{ not json' });
  assert.equal(r.status, 400);

  // The point of it all: the settings are still there after Jasper restarts.
  await helper.stop();
  await helper.start();
  r = await get(dashboard);
  assert.deepEqual((await r.json()).values, { 'jasper-first-run-setup-v1': 'complete', 'jasper-voice-provider-mode': 'openai-realtime' });

  r = await post({ remove: ['jasper-voice-provider-mode'] });
  assert.equal((await r.json()).changed, true);
  assert.deepEqual((await (await get(dashboard)).json()).values, { 'jasper-first-run-setup-v1': 'complete' });

  // The model's own route (/action) has no way to these settings.
  r = await fetch(`http://127.0.0.1:${port}/action`, { method: 'POST', headers: { origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'ui-settings', args: { set: { 'jasper-terminal-approval-mode': 'project_safe_auto' } } }) });
  assert.notEqual((await r.json()).ok, true);
  assert.deepEqual((await (await get(dashboard)).json()).values, { 'jasper-first-run-setup-v1': 'complete' });
} finally {
  await helper.stop();
  await fs.rm(tempRoot, { recursive: true, force: true });
}

// Both data-removal lists include the file, so "delete my data" takes it too.
const agentSource = await fs.readFile(path.join(projectRoot, 'server/localAgent.mjs'), 'utf8');
assert.match(agentSource, /paths: \[PROVIDER_CREDENTIALS_FILE, PROVIDER_SETTINGS_FILE, MODEL_ROUTES_FILE, UI_SETTINGS_PATH\]/);
const { deletionTargets } = await import('../server/offboardingDeletion.mjs');
const credentialTarget = deletionTargets({ storageRoot: '/s', runtimeRoot: '/r' }).find(target => target.id === 'provider_credentials');
assert.ok(credentialTarget.paths.includes(path.join('/r', '.jasper-autonomy', UI_SETTINGS_FILE)));

console.log('ui-settings smoke: ok');
