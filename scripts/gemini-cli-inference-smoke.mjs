import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { callGeminiCli, readGeminiCliLogin } from '../server/ai/geminiCli.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-google-test-'));
const source = { PATH: process.env.PATH, GEMINI_CLI_HOME: root, HOME: '/unused', GEMINI_API_KEY: 'fixture' };
const original = path.join(root, '.gemini');
const settings = path.join(original, 'settings.json');
const oauth = path.join(original, 'oauth_creds.json');
const requests = path.join(root, 'requests');
const prompt = 'Please summarize the literal text @account-notes and /help.';
const image = { mimeType: 'image/png', data: Buffer.from('image fixture').toString('base64') };
const calls = [];
let version = '0.72.1';
let outcome = 'ok';
const fsImpl = {
  ...fs,
  async readFile(file, ...options) {
    assert.notEqual(file, oauth, 'Only Gemini can open the account cache.');
    return fs.readFile(file, ...options);
  },
  async stat(file) {
    // Supply a known unmanaged host independently of the developer machine.
    if (!file.startsWith(root)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return fs.stat(file);
  },
};
const spawnImpl = (command, args, options) => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = () => setImmediate(() => child.emit('close', null));
  calls.push({ command, args, options: { ...options, env: { ...options.env } } });
  if (args[0] === '--version') {
    assert.equal(options.env.GOOGLE_APPLICATION_CREDENTIALS, undefined);
    setImmediate(() => {
      child.stdout.end(version);
      child.emit('close', 0);
    });
    return child;
  }
  const { cwd, env } = options;
  const reply = obj => child.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
  child.stdin.on('data', async buffer => {
    const { id, method, params } = JSON.parse(buffer.toString('utf8'));
    if (method === 'initialize') {
      assert.deepEqual(params.clientCapabilities, {});
      assert.equal(env.GOOGLE_APPLICATION_CREDENTIALS, oauth);
      assert.equal(env.GEMINI_API_KEY, undefined);
      assert.equal(env.NO_BROWSER, '1');
      assert.deepEqual(await fs.readdir(cwd), ['.env']);
      const config = JSON.parse(await fs.readFile(path.join(env.GEMINI_CLI_HOME, '.gemini/settings.json'), 'utf8'));
      assert.equal(config.security.auth.enforcedType, 'oauth-personal');
      assert.equal(config.billing.overageStrategy, 'never');
      assert.deepEqual(config.tools.core, []);
      assert.equal(config.hooksConfig.enabled, false);
      assert.match(await fs.readFile(args[args.indexOf('--policy') + 1], 'utf8'), /toolName = "\*"\ndecision = "deny"/);
      assert.equal(args[args.indexOf('--extensions') + 1], 'none');
      assert.match(args[args.indexOf('--allowed-mcp-server-names') + 1], /^jasper-disabled-/);
      assert(!args.join(' ').includes(prompt));
      return reply({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } });
    }
    if (method === 'session/new') {
      assert.deepEqual(params, { cwd, mcpServers: [] });
      return reply({ id, result: { sessionId: 'fixture-session' } });
    }
    assert.equal(method, 'session/prompt');
    assert.equal(params.sessionId, 'fixture-session');
    assert.deepEqual(params.prompt, [
      { type: 'text', text: 'Answer the following request.\n\nSummarize.\n\n' + prompt },
      { type: 'image', ...image },
    ]);
    if (outcome === 'error') return reply({ id, error: { message: 'quota exceeded' } });
    if (outcome === 'permission') return reply({ id: 'fixture', method: 'session/request_permission', params: {} });
    if (outcome === 'ok') {
      reply({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fixture answer' } } } });
    }
    reply({ id, result: { stopReason: 'end_turn' } });
  });
  return child;
};
const run = () => callGeminiCli({
  route: { model: 'default' }, prompt, system: 'Summarize.', images: [image],
  source, spawnImpl, fsImpl, tmpDir: () => requests,
});

try {
  await fs.mkdir(original);
  await fs.mkdir(requests);
  await fs.writeFile(oauth, '{}');
  await fs.writeFile(settings, '{"security":{"auth":{"selectedType":"gemini-api-key"}}}');
  assert.equal(await readGeminiCliLogin(source, fsImpl), false);
  await assert.rejects(run, /Code Assist/);
  assert.equal(calls.length, 0);
  await fs.writeFile(settings, '{ /* existing account */ "security":{"auth":{"selectedType":"oauth-personal"}}}');
  assert.equal(await readGeminiCliLogin(source, fsImpl), true);
  assert.equal(await run(), 'fixture answer');
  outcome = 'empty';
  await assert.rejects(run, /no complete answer/);
  outcome = 'permission';
  await assert.rejects(run, /requested an action/);
  outcome = 'error';
  await assert.rejects(run, /quota/);
  version = '0.71.0';
  const count = calls.length;
  await assert.rejects(run, /supports the answer-only/);
  assert.equal(calls.length, count + 1, 'Unsupported versions receive no account or request.');
  assert.deepEqual(await fs.readdir(requests), []);
  console.log('Gemini CLI cached login, account isolation, text/vision input, errors, version guard, and cleanup passed.');
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
