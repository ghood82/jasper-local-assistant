import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareStorageSwitch, stageStorageSwitch } from '../server/memory/storageMigration.mjs';
import { saveAppConfig, loadAppConfig } from '../server/memory/storageConfig.mjs';
import { createMemoryConnectorConsent } from '../server/memory/connectorConsent.mjs';
import { resolveConnectorAccessKey, publicMemoryConnectorConfig } from '../server/memory/storageConfig.mjs';
import { redactUrlSecrets } from '../server/security/urlRedaction.mjs';
const env = { OPENAI_API_KEY: 'PROVIDER_SENTINEL', JASPER_MEMORY_CONNECTOR_CUSTOM_KEY: 'MEMORY_SENTINEL' };
assert.equal(resolveConnectorAccessKey({ accessKeyEnv: 'OPENAI_API_KEY' }, env), '');
assert.equal(resolveConnectorAccessKey({ accessKeyEnv: 'JASPER_MEMORY_CONNECTOR_CUSTOM_KEY' }, env), 'MEMORY_SENTINEL');
const url = 'https://example.test/mcp?key=URL_SECRET&region=west';
assert(!redactUrlSecrets(url).includes('URL_SECRET'));
assert(!JSON.stringify(publicMemoryConnectorConfig({ url, accessKey: 'LITERAL_SECRET' })).includes('SECRET'));
let now = 10, allowed = true, revision = 1;
const applied = [];
const manager = {
  prepareConnector: async (_action, args) => ({ ok: true, args: structuredClone(args), revision, preview: { name: args.name, hasAccessKey: true } }),
  addConnector: async (args, expected) => { if (expected !== revision) return { ok: false }; applied.push(args); return { ok: true }; },
};
const consent = createMemoryConnectorConsent({ manager, now: () => now, ttlMs: 1000, authorize: async () => ({ allowed }) });
const proposal = { operation: 'prepare', action: 'add_memory_connector', args: { name: 'Reviewed name', accessKey: 'LITERAL_SECRET' } };
const staged = await consent(proposal, 'http://127.0.0.1:3001');
assert(!JSON.stringify(staged).includes('LITERAL_SECRET'));
proposal.args.name = 'Mutated after review';
assert.equal((await consent({ operation: 'commit', token: staged.token }, 'http://127.0.0.1:3002')).ok, false);
assert.equal((await consent({ operation: 'commit', token: staged.token, args: { name: 'Forged' } }, 'http://127.0.0.1:3001')).ok, true);
assert.equal(applied[0].name, 'Reviewed name');
assert.equal((await consent({ operation: 'commit', token: staged.token }, 'http://127.0.0.1:3001')).ok, false);
for (const mode of ['expired', 'denied', 'stale', 'cancel']) {
  allowed = true;
  const grant = await consent(proposal, 'http://127.0.0.1:3001');
  if (mode === 'expired') now += 1001;
  if (mode === 'denied') allowed = false;
  if (mode === 'stale') revision++;
  if (mode === 'cancel') assert.equal((await consent({ operation: 'cancel', token: grant.token }, 'http://127.0.0.1:3001')).ok, true);
  assert.equal((await consent({ operation: 'commit', token: grant.token }, 'http://127.0.0.1:3001')).ok, false);
}
assert.equal(applied.length, 1);
console.log('Connector consent is exact, one-time, origin-bound, expiring, permission-checked and secret-free in its preview.');

const sandbox = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-storage-consent-')));
try {
  const configEnv = { JASPER_APP_CONFIG_DIR: path.join(sandbox, 'config') };
  const currentRoot = path.join(sandbox, 'current');
  await saveAppConfig({ storageRoot: currentRoot }, configEnv);
  let storageAllowed = true;
  const storageConsent = createMemoryConnectorConsent({ manager, now: () => now, ttlMs: 1000,
    authorize: async () => ({ allowed: storageAllowed }),
    storage: { prepare: args => prepareStorageSwitch(args, currentRoot, configEnv), apply: (args, revision) => stageStorageSwitch({ ...args, currentRoot, revision }, configEnv) } });
  const storageProposal = { operation: 'prepare', action: 'set_memory_storage_root', args: { root: path.join(sandbox, 'next'), mode: 'fresh' } };
  for (const mode of ['cancel', 'expired', 'denied', 'stale']) {
    storageAllowed = true;
    const prepared = await storageConsent(storageProposal, 'http://127.0.0.1:3001');
    assert.equal(prepared.ok, true);
    assert.equal(await fs.stat(storageProposal.args.root).catch(() => null), null);
    if (mode === 'cancel') assert.equal((await storageConsent({ operation: 'cancel', token: prepared.token }, 'http://127.0.0.1:3001')).ok, true);
    if (mode === 'expired') now += 1001;
    if (mode === 'denied') storageAllowed = false;
    if (mode === 'stale') await saveAppConfig({ changed: true }, configEnv);
    assert.equal((await storageConsent({ operation: 'commit', token: prepared.token }, 'http://127.0.0.1:3001')).ok, false);
    assert.equal((await loadAppConfig(configEnv)).pendingStorageSwitch, undefined);
  }
  storageAllowed = true;
  const grants = await Promise.all([storageConsent(storageProposal, 'http://127.0.0.1:3001'), storageConsent(storageProposal, 'http://127.0.0.1:3001')]);
  const commits = await Promise.all(grants.map(item => storageConsent({ operation: 'commit', token: item.token }, 'http://127.0.0.1:3001')));
  assert.equal(commits.filter(item => item.ok).length, 1, 'Only one proposal from an unchanged config revision may commit');
  assert.match(commits.find(item => !item.ok).message, /configuration changed/);
  assert.equal((await loadAppConfig(configEnv)).pendingStorageSwitch.root, storageProposal.args.root);
} finally { await fs.rm(sandbox, { recursive: true, force: true }); }
console.log('Storage consent cancels, expires, rechecks permissions/config and serializes competing approvals.');
