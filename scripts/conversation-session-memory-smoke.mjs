import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const repoRoot = process.cwd();
const fixtureRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-conversation-memory-')));
const memoryRoot = path.join(fixtureRoot, 'vault');
const fixtureHome = path.join(fixtureRoot, 'home');

try {
  await Promise.all([fs.mkdir(memoryRoot), fs.mkdir(fixtureHome)]);
  const { stdout } = await execFileAsync(process.execPath, ['server/localAgent.mjs'], {
    cwd: repoRoot,
    timeout: 20000,
    maxBuffer: 1024 * 1024,
    env: {
      PATH: process.env.PATH, HOME: fixtureHome, NODE_ENV: 'test',
      JASPER_RUNTIME_ROOT: path.join(fixtureRoot, 'runtime'),
      JASPER_APP_CONFIG_DIR: path.join(fixtureRoot, 'config'),
      JASPER_SKIP_LOCAL_ENV: '1', JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
      JASPER_AGENT_PORT: '0',
      JASPER_MEMORY_ROOT: memoryRoot,
      JASPER_OBSIDIAN_VAULT: memoryRoot,
      JASPER_OB1_MIRROR_MODE: 'off',
      JASPER_CONVERSATION_MEMORY_SUMMARY_MODE: 'deterministic',
      JASPER_LOCAL_AGENT_SELF_TEST: 'conversation-session-memory',
      JASPER_CODE_SENTINEL_AUTOSTART: '0',
      JASPER_AUTOSTART_UI: '0',
    },
  });

  const payload = JSON.parse(stdout.slice(stdout.indexOf('{')));
  assert.equal(payload.saved, true);
  assert.ok(payload.rawTranscriptPath?.includes('self-test'), 'raw transcript path should include the session id');
  assert.ok(payload.memory?.id, 'session memory should be created');

  const memoriesJson = JSON.parse(await fs.readFile(path.join(memoryRoot, '.jasper', 'memories.json'), 'utf8'));
  const memory = memoriesJson.find(record => String(record.sourceSessionId || '').startsWith('self-test-'));
  assert.ok(memory, 'memories index should contain the session memory');
  assert.equal(memory.category, 'conversation');
  assert.ok(String(memory.content || '').includes('Source transcript:'), 'memory should link to the raw transcript');

  const transcript = await fs.readFile(payload.rawTranscriptPath, 'utf8');
  assert.ok(transcript.includes('memory neural map'), 'raw transcript should include the sample conversation');

  console.log('Conversation session memory smoke checks passed.');
} finally {
  await fs.rm(fixtureRoot, { recursive: true, force: true });
}
