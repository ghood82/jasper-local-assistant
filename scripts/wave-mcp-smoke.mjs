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
  getWaveAdapterStatus,
  waveListSessions,
  waveSearchSessions,
} = await import('../server/orchestration/waveClient.mjs');

const status = getWaveAdapterStatus();

assert.equal(status.mode, 'remote_mcp', 'Wave should be registered as a remote MCP adapter.');
assert.equal(status.url, 'https://mcp.wave.co/', 'Wave MCP should default to the official endpoint.');
assert(status.allowedTools.includes('search_sessions'), 'Wave search_sessions should be exposed.');
assert(status.allowedTools.includes('get_transcript'), 'Wave get_transcript should be exposed.');

if (!status.ready) {
  const missingResult = await waveSearchSessions({ query: 'test meeting', limit: 1 });
  assert.equal(missingResult.ok, false, 'Wave search should fail closed without credentials.');
  assert.match(missingResult.message, /WAVE_MCP_ACCESS_TOKEN/, 'Missing-token guidance should name the env var.');
} else if (process.env.JASPER_WAVE_SMOKE_SKIP_LIVE === '1') {
  console.log('Wave MCP token is configured; live network check explicitly skipped by JASPER_WAVE_SMOKE_SKIP_LIVE=1.');
} else {
  const liveResult = await waveListSessions({ limit: 1 });
  assert.equal(liveResult.ok, true, `Live Wave MCP list should succeed: ${liveResult.message}`);
}

console.log('Wave MCP smoke checks passed.');
