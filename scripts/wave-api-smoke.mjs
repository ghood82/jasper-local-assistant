import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

async function loadLocalEnv() {
  const envPath = path.join(process.cwd(), '.env.local');
  const contents = await fs.readFile(envPath, 'utf8').catch(() => '');
  for (const line of contents.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) continue;
    const [key, ...valueParts] = trimmed.split('=');
    if (!process.env[key]) process.env[key] = valueParts.join('=');
  }
}

await loadLocalEnv();

const {
  getWaveApiStatus,
  waveApiAccount,
  waveApiListSessions,
  waveApiSearchSessions,
  waveApiUpdateSession,
} = await import('../server/orchestration/waveApiClient.mjs');

const status = getWaveApiStatus();

assert.equal(status.mode, 'rest_api', 'Wave API should be registered as a REST API adapter.');
assert.equal(status.baseUrl, 'https://api.wave.co/v1', 'Wave API should default to the official v1 endpoint.');
assert(status.supportedScopes.includes('sessions:read'), 'Wave API sessions:read should be documented.');
assert(status.supportedScopes.includes('sessions:write'), 'Wave API sessions:write should be documented.');
assert.equal(status.writeConfirmationRequired, true, 'Wave API writes should require confirmation.');

if (!status.ready) {
  const missingResult = await waveApiSearchSessions({ query: 'test meeting', limit: 1 });
  assert.equal(missingResult.ok, false, 'Wave API search should fail closed without credentials.');
  assert.match(missingResult.message, /WAVE_API_TOKEN/, 'Missing-token guidance should name the env var.');
} else {
  const staged = await waveApiUpdateSession({
    sessionId: 'sess_smoke_test',
    tags: ['smoke-test'],
    confirmed: false,
  });
  assert.equal(staged.ok, true, 'Unconfirmed Wave API write should stage, not fail.');
  assert.equal(staged.staged, true, 'Unconfirmed Wave API write should be marked staged.');
  assert.equal(staged.requiresConfirmation, true, 'Unconfirmed Wave API write should require confirmation.');

  if (process.env.JASPER_WAVE_API_SMOKE_SKIP_LIVE === '1') {
    console.log('Wave API token is configured; live network check explicitly skipped by JASPER_WAVE_API_SMOKE_SKIP_LIVE=1.');
  } else {
    const account = await waveApiAccount();
    assert.equal(account.ok, true, `Live Wave API account check should succeed: ${account.message}`);
    const sessions = await waveApiListSessions({ limit: 1 });
    assert.equal(sessions.ok, true, `Live Wave API session list should succeed: ${sessions.message}`);
  }
}

console.log('Wave API smoke checks passed.');
