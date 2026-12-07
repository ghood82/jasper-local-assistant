import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const repoRoot = process.cwd();
const fixtureRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-memory-search-')));
const memoryRoot = path.join(fixtureRoot, 'vault');
const fixtureHome = path.join(fixtureRoot, 'home');

try {
  await Promise.all([fs.mkdir(memoryRoot), fs.mkdir(fixtureHome)]);
  const { stdout } = await execFileAsync(process.execPath, ['server/localAgent.mjs'], {
    cwd: repoRoot,
    timeout: 20000,
    maxBuffer: 1024 * 1024,
    env: {
      PATH: process.env.PATH, HOME: fixtureHome,
      JASPER_AGENT_PORT: '0',
      JASPER_APP_CONFIG_DIR: path.join(fixtureRoot, 'app-config'),
      JASPER_SKIP_LOCAL_ENV: '1',
      JASPER_RUNTIME_ROOT: path.join(fixtureRoot, 'runtime'),
      JASPER_MEMORY_ROOT: memoryRoot,
      JASPER_OBSIDIAN_VAULT: memoryRoot,
      JASPER_OB1_MIRROR_MODE: 'off',
      OB1_MCP_URL: '',
      OB1_MCP_ACCESS_KEY: '',
      JASPER_LOCAL_AGENT_SELF_TEST: 'memory-search',
      JASPER_CODE_SENTINEL_AUTOSTART: '0',
      JASPER_AUTOSTART_UI: '0',
    },
  });

  const payload = JSON.parse(stdout.slice(stdout.indexOf('{')));
  assert.equal(payload.saved?.ok, true, 'memory save should succeed');
  assert.equal(payload.search?.ok, true, 'memory search should succeed');
  assert.ok(
    payload.search.memories?.some((record) => /jasperites/i.test(`${record.title || ''} ${record.content || ''}`)),
    'natural-language fan-name query should find the Jasperites memory'
  );
  assert.equal(payload.fallbackSearch?.ok, true, 'stale-index fallback search should succeed');
  assert.ok(
    payload.fallbackSearch.memories?.some((record) => /jasperites/i.test(`${record.title || ''} ${record.content || ''}`)),
    'stale-index fallback should find the Markdown-backed Jasperites memory'
  );
  assert.ok(
    Number(payload.fallbackSearch.fallbackRecovered || 0) > 0,
    'stale-index fallback should report recovered Markdown records'
  );

  console.log('Memory search smoke checks passed.');
} finally {
  await fs.rm(fixtureRoot, { recursive: true, force: true });
}
