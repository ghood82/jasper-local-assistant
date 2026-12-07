import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadLocalEnv, localEnvValue } from '../server/localEnv.mjs';
import { loadConfigFromFile, loadEnv } from 'vite';
import { createGmailEmailStore } from '../server/email/gmailConnector.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-local-env-'));
try {
  await fs.writeFile(path.join(root, '.env.local'), [
    '# Template credentials must not mask Keychain access',
    'GEMINI_API_KEY=your_gemini_api_key_here',
    'OPENAI_API_KEY=your_openai_api_key_here',
    'ELEVENLABS_API_KEY=your_elevenlabs_api_key_here',
    'ELEVENLABS_VOICE_ID=your_elevenlabs_voice_id_here',
    'WAVE_API_TOKEN=your_wave_api_token_here',
    'OPENAI_TEXT_MODEL=gpt-5.5',
    'ACTUAL_KEY=synthetic-fixture=value',
  ].join('\n'));
  const env = { OPENAI_TEXT_MODEL: 'existing-model' };
  await loadLocalEnv(env, root);
  for (const key of ['GEMINI_API_KEY', 'OPENAI_API_KEY', 'ELEVENLABS_API_KEY', 'ELEVENLABS_VOICE_ID', 'WAVE_API_TOKEN']) {
    assert.equal(env[key], undefined, `${key} must not be loaded from an example placeholder`);
  }
  assert.equal(env.OPENAI_TEXT_MODEL, 'existing-model');
  assert.equal(env.ACTUAL_KEY, 'synthetic-fixture=value');
  assert.equal(localEnvValue('your_openai_api_key_here'), '');
  assert.equal(localEnvValue('synthetic-fixture'), 'synthetic-fixture');
  const existing = { GEMINI_API_KEY: 'existing-synthetic-key' };
  await loadLocalEnv(existing, root);
  assert.equal(existing.GEMINI_API_KEY, 'existing-synthetic-key');
  const skipped = { JASPER_SKIP_LOCAL_ENV: '1' };
  await loadLocalEnv(skipped, root);
  assert.equal(skipped.ACTUAL_KEY, undefined);
  await loadLocalEnv({}, path.join(root, 'missing'));
  console.log('Local environment placeholders, existing overrides and missing-file checks passed.');
  // The agent and the Vite dashboard must read the same .env.local the same way.
  const parityRoot = path.join(root, 'parity');
  await fs.mkdir(parityRoot);
  const fixtureLines = {
    JF_DOUBLE: 'JF_DOUBLE="sk-double"',
    JF_SINGLE: "JF_SINGLE='sk-single'",
    JF_BACKTICK: 'JF_BACKTICK=`sk-backtick`',
    JF_EXPORT: 'export JF_EXPORT=sk-export',
    JF_INLINE: 'JF_INLINE=sk-inline # trailing note',
    JF_HASH_QUOTED: 'JF_HASH_QUOTED="sk-hash # kept"',
    JF_SPACED: 'JF_SPACED = sk-spaced',
    JF_ESCAPED: 'JF_ESCAPED="line1\\nline2"',
    JF_MULTI: 'JF_MULTI="first\nsecond"',
    JF_QUOTED_PLACEHOLDER: 'JF_QUOTED_PLACEHOLDER="your_openai_api_key_here"',
    JF_COMMENTED_PLACEHOLDER: 'JF_COMMENTED_PLACEHOLDER=your_gemini_api_key_here # replace me',
    JF_DUP: 'JF_DUP=first\nJF_DUP=second',
    JF_DUP_EXISTING: 'JF_DUP_EXISTING=first\nJF_DUP_EXISTING=second',
    JF_WAVE_MCP: 'JF_WAVE_MCP=wave_mcp_your_token_here',
    JF_WAVE_API: "JF_WAVE_API='wave_api_your_token_here'",
  };
  await fs.writeFile(path.join(parityRoot, '.env.local'), ['# parity fixture', ...Object.values(fixtureLines)].join('\n'));
  const parity = { JF_DUP_EXISTING: 'existing-real' };
  await loadLocalEnv(parity, parityRoot);
  const vite = loadEnv('development', parityRoot, 'JF_');
  for (const key of Object.keys(fixtureLines)) {
    if (key === 'JF_DUP_EXISTING') continue;
    assert.equal(parity[key], localEnvValue(vite[key]) || undefined, `${key} must load the same value Vite sees`);
  }
  assert.equal(parity.JF_DOUBLE, 'sk-double');
  assert.equal(parity.JF_SINGLE, 'sk-single');
  assert.equal(parity.JF_BACKTICK, 'sk-backtick');
  assert.equal(parity.JF_EXPORT, 'sk-export');
  assert.equal(parity['export JF_EXPORT'], undefined);
  assert.equal(parity.JF_INLINE, 'sk-inline');
  assert.equal(parity.JF_HASH_QUOTED, 'sk-hash # kept');
  assert.equal(parity.JF_MULTI, 'first\nsecond');
  assert.equal(parity.JF_QUOTED_PLACEHOLDER, undefined);
  assert.equal(parity.JF_COMMENTED_PLACEHOLDER, undefined);
  assert.equal(parity.JF_DUP, 'second', 'later duplicate lines win, as in Vite');
  assert.equal(parity.JF_DUP_EXISTING, 'existing-real', 'duplicates never override a real process value');
  assert.equal(parity.JF_WAVE_MCP, undefined, 'documented Wave MCP placeholder is not a credential');
  assert.equal(parity.JF_WAVE_API, undefined, 'documented Wave API placeholder is not a credential');
  assert.equal(localEnvValue('wave_mcp_your_token_here'), '');
  assert.equal(localEnvValue('wave_api_your_token_here'), '');
  assert.equal(localEnvValue('wave_mcp_7f3a9c2e41d8b6'), 'wave_mcp_7f3a9c2e41d8b6');
  assert.equal(localEnvValue('sk-proj-your_team_key'), 'sk-proj-your_team_key');
  // Documented placeholders are at most 30 characters. A long crafted value
  // must not make the placeholder check quadratic (about 1 s at 100 KB), and
  // long real values are kept as they are.
  const crafted = 'your_'.repeat(20_000) + 'x';
  const checkStarted = performance.now();
  assert.equal(localEnvValue(crafted), crafted);
  const checkMs = performance.now() - checkStarted;
  assert(checkMs < 100, `a 100 KB value must be checked in linear time, took ${checkMs.toFixed(0)} ms`);
  assert.equal(localEnvValue(`sk-proj-${'a1'.repeat(200)}`), `sk-proj-${'a1'.repeat(200)}`);
  assert.equal(localEnvValue('your_spam_caller_voice_id_here'), '');
  console.log('Local environment parsing matches Vite for quotes, export, comments, duplicates and placeholders.');
  // Evaluate the real Vite config without opening a server or reading credentials.
  const setupKeys = ['ELEVENLABS_VOICE_ID', 'ELEVENLABS_SPAM_CALLER_VOICE_ID', 'ELEVENLABS_API_KEY', 'JASPER_EXPOSE_CLIENT_PROVIDER_KEYS'];
  const originalValues = Object.fromEntries(setupKeys.map(key => [key, process.env[key]]));
  try {
    process.env.JASPER_EXPOSE_CLIENT_PROVIDER_KEYS = '1';
    process.env.ELEVENLABS_VOICE_ID = 'your_elevenlabs_voice_id_here';
    process.env.ELEVENLABS_SPAM_CALLER_VOICE_ID = 'your_spam_caller_voice_id_here';
    process.env.ELEVENLABS_API_KEY = 'your_elevenlabs_api_key_here';
    const placeholder = await loadConfigFromFile({command: 'serve', mode: 'development'}, undefined, process.cwd(), 'silent');
    for (const key of setupKeys.slice(0, 3)) assert.equal(placeholder.config.define[`process.env.${key}`], JSON.stringify(''));
    process.env.ELEVENLABS_VOICE_ID = 'synthetic-voice-id';
    const realVoice = await loadConfigFromFile({command: 'serve', mode: 'development'}, undefined, process.cwd(), 'silent');
    assert.equal(realVoice.config.define['process.env.ELEVENLABS_VOICE_ID'], JSON.stringify('synthetic-voice-id'));
    delete process.env.JASPER_EXPOSE_CLIENT_PROVIDER_KEYS;
    const guarded = await loadConfigFromFile({command: 'serve', mode: 'development'}, undefined, process.cwd(), 'silent');
    assert.equal(guarded.config.define['process.env.ELEVENLABS_VOICE_ID'], JSON.stringify(''));
    console.log('Vite placeholder voice validation and default client-exposure guard passed.');
  } finally {
    for (const [key, value] of Object.entries(originalValues)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  const gmailRoot = path.join(root, 'gmail');
  const prepared = [];
  const store = createGmailEmailStore({
    storageDir: gmailRoot, env: {}, log: () => {},
    atomicWriteFile: (filePath, contents) => fs.writeFile(filePath, contents),
    prepareRead: async filePath => {
      prepared.push(path.basename(filePath));
      await fs.writeFile(filePath, '[]');
    },
  });
  assert.equal((await store.status()).ok, true);
  assert.deepEqual(prepared, ['gmail-accounts.json', 'oauth-states.json', 'google-oauth-client.json']);
  const accountPath = path.join(gmailRoot, 'email', 'gmail-accounts.json');
  const before = await fs.readFile(accountPath);
  const unavailable = createGmailEmailStore({
    storageDir: gmailRoot, env: {}, log: () => {},
    atomicWriteFile: () => { throw new Error('Recovery must never replace connection data'); },
    prepareRead: async () => {
      const error = new Error('Cloud download unavailable');
      error.code = 'JASPER_DATALESS_FILE_UNAVAILABLE';
      throw error;
    },
  });
  const status = await unavailable.status();
  assert.equal(status.ok, false);
  assert.equal(status.status, 'status-unavailable');
  assert.deepEqual(await fs.readFile(accountPath), before);
  console.log('Gmail cloud preparation and fail-closed preservation checks passed.');
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
