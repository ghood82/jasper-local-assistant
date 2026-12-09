import { EventEmitter } from 'node:events';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {
  MODEL_COMPONENT_IDS,
  MODEL_PROVIDERS,
  createModelRouter,
  friendlyProviderError,
  normalizeBaseUrl,
  normalizeRoute,
  normalizeRoutes,
} from '../server/ai/modelRouter.mjs';

// Validation.
assert.equal(normalizeRoute({ provider: 'default' }), null);
assert.deepEqual(normalizeRoute({ provider: 'anthropic' }), { provider: 'anthropic', model: 'claude-opus-5' });
assert.throws(() => normalizeRoute({ provider: 'skynet', model: 'x' }), /Unknown AI provider/);
assert.throws(() => normalizeRoute({ provider: 'custom', model: 'x' }), /needs a base URL/);
assert.throws(() => normalizeRoute({ provider: 'openai', model: 'gpt 5' }), /characters/);
assert.equal(normalizeBaseUrl('http://127.0.0.1:11434/v1/'), 'http://127.0.0.1:11434/v1');
assert.throws(() => normalizeBaseUrl('http://example.com/v1'), /https/);
assert.throws(() => normalizeBaseUrl('https://user:pw@example.com'), /key field/);

let stored = {};
const keys = { openai: 'sk-openai', anthropic: 'sk-ant', gemini: 'g-key', groq: '', openrouter: 'or-key' };
const requests = [];
const fakeFetch = async (url, init) => {
  const body = JSON.parse(init.body);
  requests.push({ url, headers: init.headers, body });
  if (url.includes('generateContent')) return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'gemini says hi' }] } }] }) };
  return { ok: true, json: async () => ({ choices: [{ message: { content: 'chat says hi' } }] }) };
};
const anthropicCalls = [];
const fakeAnthropic = (options) => {
  const create = (kind) => async (request) => {
    anthropicCalls.push({ kind, options, request });
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'claude says hi' }] };
  };
  return { messages: { create: create('messages') }, beta: { messages: { create: create('beta') } } };
};

const router = createModelRouter({
  readRoutes: async () => stored,
  writeRoutes: async (routes) => { stored = routes; },
  getApiKey: async (id) => keys[id] || '',
  fetchImpl: fakeFetch,
  createAnthropicClient: fakeAnthropic,
});

// Nothing routed: callers keep their built-in path.
assert.equal(await router.completeIfRouted('memory', { prompt: 'x' }), null);
const status = await router.status();
assert.equal(status.components.length, MODEL_COMPONENT_IDS.length);
assert.equal(status.providers.find(p => p.id === 'groq').configured, false);
assert.equal(status.providers.find(p => p.id === 'ollama').configured, true, 'local providers need no key');

// Save routes for several components at once.
await router.save({ routes: {
  memory: { provider: 'ollama', model: 'llama3.1:8b' },
  vision: { provider: 'anthropic', model: 'claude-opus-5' },
  meetings: { provider: 'gemini', model: 'gemini-2.5-flash' },
  calls: { provider: 'openrouter', model: 'openai/gpt-5.5' },
} });
assert.equal(stored.memory.provider, 'ollama');

// OpenAI-compatible (Ollama, no key).
const memory = await router.completeIfRouted('memory', { prompt: 'summarize', system: 'be brief' });
assert.equal(memory.text, 'chat says hi');
let last = requests.at(-1);
assert.equal(last.url, 'http://127.0.0.1:11434/v1/chat/completions');
assert.equal(last.headers.Authorization, undefined);
assert.deepEqual(last.body.messages.map(m => m.role), ['system', 'user']);

// Claude with an image, using the official SDK shape plus refusal fallbacks.
const vision = await router.completeIfRouted('vision', { prompt: 'what is this', images: [{ mimeType: 'image/png', data: 'AAAA' }] });
assert.equal(vision.text, 'claude says hi');
const claude = anthropicCalls.at(-1);
assert.equal(claude.kind, 'beta');
assert.equal(claude.options.apiKey, 'sk-ant');
assert.equal(claude.request.fallbacks, 'default');
assert.deepEqual(claude.request.messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } });

// Gemini REST.
const meeting = await router.completeIfRouted('meetings', { prompt: 'notes' });
assert.equal(meeting.text, 'gemini says hi');
last = requests.at(-1);
assert.match(last.url, /models\/gemini-2\.5-flash:generateContent$/);
assert.equal(last.headers['x-goog-api-key'], 'g-key');

// OpenRouter adds its attribution headers.
await router.completeIfRouted('calls', { prompt: 'reply' });
last = requests.at(-1);
assert.equal(last.url, 'https://openrouter.ai/api/v1/chat/completions');
assert.equal(last.headers.Authorization, 'Bearer or-key');
assert.equal(last.headers['X-Title'], 'Jasper');

// Only native OpenAI reasoning models use max_completion_tokens.
await router.test({route: {provider: 'openai', model: 'gpt-5.5'}});
assert.equal(requests.at(-1).body.max_completion_tokens, 64);
assert.equal(requests.at(-1).body.max_tokens, undefined);
await router.test({route: {provider: 'openrouter', model: 'openai/gpt-5.5'}});
assert.equal(requests.at(-1).body.max_tokens, 64);
// A provider with a saved key never takes another address: the key would go
// with it. Nothing is sent, and one refused saved route does not hide the rest.
const beforeRedirect = requests.length;
const redirected = await router.test({route: {provider: 'openai', model: 'gpt-5.5', baseUrl: 'https://custom.example/v1'}}).catch(error => ({ ok: false, message: error.message }));
assert.equal(redirected.ok, false);
assert.match(redirected.message, /always uses its own address/);
assert.equal(requests.length, beforeRedirect, 'no request leaves for a redirected keyed provider');
for (const provider of ['anthropic', 'gemini', 'openrouter', 'groq']) {
  assert.throws(() => normalizeRoute({ provider, model: 'm', baseUrl: 'https://custom.example/v1' }), /always uses its own address/);
}
assert.equal(normalizeRoute({ provider: 'ollama', model: 'm', baseUrl: 'http://127.0.0.1:9999/v1' }).baseUrl, 'http://127.0.0.1:9999/v1');
assert.deepEqual(normalizeRoutes({
  brain: { provider: 'openai', model: 'gpt-5.5', baseUrl: 'https://custom.example/v1' },
  vision: { provider: 'gemini', model: 'gemini-3.8-flash' },
}), { vision: { provider: 'gemini', model: 'gemini-3.8-flash' } });
// A custom route pointed at the native OpenAI host is native OpenAI too. The
// host must match exactly, and other hosts and models keep max_tokens.
keys.openai_compatible = 'compat-key';
for (const [model, baseUrl, native] of [
  ['gpt-5.5', 'https://api.openai.com/v1', true],
  ['o3', 'https://API.OpenAI.com:443/v1', true],
  ['gpt-4.1-mini', 'https://api.openai.com/v1', false],
  ['gpt-5.5', 'https://api.openai.com.evil.example/v1', false],
  ['gpt-5.5', 'https://proxy.example/api.openai.com/v1', false],
  ['llama-local', 'https://custom.example/v1', false],
]) {
  const result = await router.test({route: {provider: 'custom', model, baseUrl}});
  assert.equal(result.ok, true, result.message);
  const sent = requests.at(-1);
  assert.equal(sent.url, `${normalizeBaseUrl(baseUrl)}/chat/completions`);
  assert.deepEqual([sent.body.max_completion_tokens, sent.body.max_tokens], native ? [64, undefined] : [undefined, 64], `custom ${model} at ${baseUrl}`);
}
assert.equal(claude.options.defaultHeaders, undefined, 'single-workspace keys need no explicit workspace');
for (const workspaceId of ['', 'wrkspc_TestFixture123', 'invalid-workspace']) {
  const scoped = createModelRouter({getApiKey: async () => 'fixture', createAnthropicClient: fakeAnthropic, getAnthropicWorkspaceId: () => workspaceId});
  const result = await scoped.test({provider: 'anthropic', model: 'claude-sonnet-5'});
  if (workspaceId === 'invalid-workspace') { assert.equal(result.ok, false); assert.match(result.message, /ANTHROPIC_WORKSPACE_ID/); }
  else { assert.equal(result.ok, true); assert.deepEqual(anthropicCalls.at(-1).options.defaultHeaders, workspaceId ? {'anthropic-workspace-id': workspaceId} : undefined); }
}
// HTTP success with no text is not readiness, including thinking-only output.
for (const provider of ['openai', 'gemini', 'anthropic']) {
  const empty = createModelRouter({
    getApiKey: async () => 'fixture', getAnthropicWorkspaceId: () => '',
    fetchImpl: async () => ({ok: true, json: async () => provider === 'gemini'
      ? {candidates: [{finishReason: 'MAX_TOKENS', content: {parts: []}}]}
      : {choices: [{finish_reason: 'length', message: {content: '  '}}]}}),
    createAnthropicClient: () => ({messages: {create: async () => ({stop_reason: 'max_tokens', content: [{type: 'thinking', thinking: 'fixture'}]})}}),
  });
  const result = await empty.test({provider, model: provider === 'anthropic' ? 'claude-sonnet-5' : undefined});
  assert.equal(result.ok, false); assert.match(result.message, /returned no text/); assert.equal(result.reply, undefined);
  assert.match(result.message, /MAX_TOKENS|length|max_tokens/);
}

// Missing key gives a plain-English next step.
await router.save({ component: 'brain', route: { provider: 'groq' } });
await assert.rejects(router.completeIfRouted('brain', { prompt: 'hi' }), /isn't set up yet/);
const failedTest = await router.test({ component: 'brain' });
assert.equal(failedTest.ok, false);

// Claude refusals surface as errors, not empty answers.
const refusing = createModelRouter({
  readRoutes: async () => ({ brain: { provider: 'anthropic', model: 'claude-sonnet-5' } }),
  writeRoutes: async () => {},
  getApiKey: async () => 'k',
  createAnthropicClient: () => ({ messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } }),
});
await assert.rejects(refusing.completeIfRouted('brain', { prompt: 'x' }), /declined/);

// Clearing a route returns the component to Jasper's default.
await router.save({ component: 'memory', route: { provider: 'default' } });
assert.equal(stored.memory, undefined);
assert.equal((await router.complete({ component: 'memory', prompt: 'x' })).status, 'not_routed');

// Provider errors become one plain sentence.
const unauthorized = createModelRouter({
  readRoutes: async () => ({ calls: { provider: 'openrouter', model: 'x/y' } }),
  writeRoutes: async () => {},
  getApiKey: async () => 'bad',
  fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: { message: 'No auth credentials found' } }) }),
});
await assert.rejects(unauthorized.completeIfRouted('calls', { prompt: 'x' }), /OpenRouter \(hundreds of models\) rejected the key/);
assert.match(friendlyProviderError({ status: 429 }, 'Groq'), /busy or out of credit/);
assert.match(friendlyProviderError({ status: 404 }, 'Groq'), /doesn't have that model/);

// Claude subscription runs through the local Claude Code CLI, never with an API key.
function fakeClaudeSpawn(reply, calls) {
  return (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    let input = '';
    child.stdin = { end: (text) => {
      input = text;
      calls.push({ command, args, env: options.env, input: JSON.parse(input) });
      const lines = [{ type: 'system', subtype: 'init' }, { type: 'assistant' }, reply].map(line => JSON.stringify(line)).join('\n');
      setImmediate(() => { child.stdout.emit('data', `${lines}\n`); child.emit('close', 0); });
    } };
    return child;
  };
}
process.env.ANTHROPIC_API_KEY = 'sk-placeholder-should-not-leak';
const cliCalls = [];
const subscription = createModelRouter({
  readRoutes: async () => ({ brain: { provider: 'claude-subscription', model: 'sonnet' }, vision: { provider: 'claude-subscription' } }),
  writeRoutes: async () => {},
  getApiKey: async () => '',
  spawnImpl: fakeClaudeSpawn({ type: 'result', is_error: false, result: 'subscription says hi' }, cliCalls),
});
const subAnswer = await subscription.completeIfRouted('brain', { system: 'Be brief.', prompt: 'hello' });
assert.equal(subAnswer.text, 'subscription says hi');
assert.equal(cliCalls[0].command, 'claude');
assert.deepEqual(cliCalls[0].input.message.content, [{ type: 'text', text: 'hello' }]);
assert(cliCalls[0].args.includes('stream-json'));
assert.equal(cliCalls[0].args[cliCalls[0].args.indexOf('--model') + 1], 'sonnet');
assert(cliCalls[0].args.includes('Be brief.'));
assert.equal(cliCalls[0].env.ANTHROPIC_API_KEY, undefined, 'API key must not be passed, or the subscription is bypassed');
assert.equal((await subscription.status()).providers.find(p => p.id === 'claude-subscription').configured, true);
// Eyes: images go to Claude Code as image blocks ahead of the question.
await subscription.completeIfRouted('vision', { prompt: 'what is this?', images: [{ mimeType: 'image/png', data: 'AA==' }] });
assert.deepEqual(cliCalls[1].input.message.content, [
  { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } },
  { type: 'text', text: 'what is this?' },
]);
assert.equal(cliCalls[1].args[cliCalls[1].args.indexOf('--model') + 1], 'opus');
assert.equal((await subscription.status()).providers.find(p => p.id === 'claude-subscription').vision, true);
const signedOut = createModelRouter({
  readRoutes: async () => ({ brain: { provider: 'claude-subscription', model: 'opus' } }),
  writeRoutes: async () => {},
  getApiKey: async () => '',
  spawnImpl: fakeClaudeSpawn({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }, []),
});
await assert.rejects(signedOut.completeIfRouted('brain', { prompt: 'x' }), /claude auth login/);
delete process.env.ANTHROPIC_API_KEY;

// ChatGPT subscription runs through the local Codex CLI signed in with ChatGPT.
// It reads the answer from a file, never sends an OpenAI key, and hands the
// job back to Jasper's built-in path if the plan can't answer.
function fakeCodexSpawn({ answer = '', code = 0, stderr = '' }, calls) {
  return (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child.stdin = { end: async (input) => {
      const answerPath = args[args.indexOf('--output-last-message') + 1];
      const imageAt = args.indexOf('--image');
      const images = imageAt >= 0 ? args.slice(imageAt + 1) : [];
      calls.push({ command, args, env: options.env, cwd: options.cwd, input, images: await Promise.all(images.map(file => fsp.readFile(file))) });
      if (answer) await fsp.writeFile(answerPath, `${answer}\n`);
      setImmediate(() => {
        if (stderr) child.stderr.emit('data', stderr);
        child.emit('close', code);
      });
    } };
    return child;
  };
}
process.env.OPENAI_API_KEY = 'sk-placeholder-should-not-leak';
const codexCalls = [];
const fallbacks = [];
const chatgpt = createModelRouter({
  readRoutes: async () => ({ memory: { provider: 'chatgpt-subscription' }, meetings: { provider: 'chatgpt-subscription', model: 'gpt-5.5' }, vision: { provider: 'chatgpt-subscription' } }),
  writeRoutes: async () => {},
  getApiKey: async () => '',
  spawnImpl: fakeCodexSpawn({ answer: 'plan says hi' }, codexCalls),
  onRouteFallback: info => fallbacks.push(info),
});
assert.deepEqual(normalizeRoute({ provider: 'chatgpt-subscription' }), { provider: 'chatgpt-subscription', model: 'default' });
const planAnswer = await chatgpt.completeIfRouted('memory', { system: 'Be brief.', prompt: 'summarize this' });
assert.equal(planAnswer.text, 'plan says hi');
assert.equal(codexCalls[0].command, 'codex');
const codexArgs = codexCalls[0].args;
assert.equal(codexArgs[0], 'exec');
for (const flag of ['--ephemeral', '--skip-git-repo-check', '--ignore-user-config']) assert(codexArgs.includes(flag), flag);
assert.equal(codexArgs[codexArgs.indexOf('--sandbox') + 1], 'read-only');
assert.equal(codexArgs[codexArgs.indexOf('-C') + 1], codexCalls[0].cwd, 'Codex works in its own empty folder');
assert(!codexArgs.includes('-m'), '"default" lets Codex pick the model');
assert.equal(codexArgs.at(-1), '-', 'the request goes in on stdin');
assert.match(codexCalls[0].input, /Do not run commands/);
assert.match(codexCalls[0].input, /Be brief\.\n\nsummarize this$/);
assert.equal(codexCalls[0].env.OPENAI_API_KEY, undefined, 'the OpenAI key must not be passed, or the plan is bypassed');
await assert.rejects(fsp.access(codexCalls[0].cwd), 'the folder is removed afterwards');
assert.equal((await chatgpt.status()).providers.find(p => p.id === 'chatgpt-subscription').configured, true);
await chatgpt.completeIfRouted('meetings', { prompt: 'notes' });
assert.equal(codexCalls[1].args[codexCalls[1].args.indexOf('-m') + 1], 'gpt-5.5');
// Eyes: images are files given after the request.
await chatgpt.completeIfRouted('vision', { prompt: 'what is this?', images: [{ mimeType: 'image/png', data: 'AA==' }] });
const visionArgs = codexCalls[2].args;
assert.equal(visionArgs[visionArgs.indexOf('--image') - 1], '-', '--image comes last, so it cannot swallow the stdin marker');
assert.match(visionArgs.at(-1), /image-1\.png$/);
assert.deepEqual([...codexCalls[2].images[0]], [0]);
assert.equal(fallbacks.length, 0);

// The plan can't answer: the caller falls back to its built-in path...
const limited = createModelRouter({
  readRoutes: async () => ({ memory: { provider: 'chatgpt-subscription' } }),
  writeRoutes: async () => {},
  getApiKey: async () => '',
  spawnImpl: fakeCodexSpawn({ code: 1, stderr: 'user\nsummarize this\nERROR: You\'ve hit your usage limit. Try again later.\n' }, []),
  onRouteFallback: info => fallbacks.push(info),
});
assert.equal(await limited.completeIfRouted('memory', { prompt: 'summarize this' }), null);
assert.equal(fallbacks[0].component, 'memory');
assert.equal(fallbacks[0].provider, 'chatgpt-subscription');
assert.match(fallbacks[0].reason, /usage limit/);
// ...while the Test button shows the real reason.
assert.match((await limited.test({ route: { provider: 'chatgpt-subscription' } })).message, /ChatGPT plan's usage limit/);
const signedOutPlan = createModelRouter({
  readRoutes: async () => ({}), writeRoutes: async () => {}, getApiKey: async () => '',
  spawnImpl: fakeCodexSpawn({ code: 1, stderr: 'ERROR: Not logged in. Run codex login.\n' }, []),
});
assert.match((await signedOutPlan.test({ route: { provider: 'chatgpt-subscription' } })).message, /codex login/);
// Words in the user's own text (echoed by Codex) must not read as a sign-in error.
const echoed = createModelRouter({
  readRoutes: async () => ({}), writeRoutes: async () => {}, getApiKey: async () => '',
  spawnImpl: fakeCodexSpawn({ code: 1, stderr: 'user\nplease sign in to the portal and check the rate limit\n' }, []),
});
assert.match((await echoed.test({ route: { provider: 'chatgpt-subscription' } })).message, /exited with code 1/);
const missing = createModelRouter({
  readRoutes: async () => ({}), writeRoutes: async () => {}, getApiKey: async () => '',
  spawnImpl: () => { const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => {}; child.stdin = { end: () => setImmediate(() => child.emit('error', Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }))) }; return child; },
});
assert.match((await missing.test({ route: { provider: 'chatgpt-subscription' } })).message, /Codex is not installed/);
delete process.env.OPENAI_API_KEY;

assert(Object.keys(MODEL_PROVIDERS).length >= 8);
// Exercise the same account command and stdin protocol the packaged helper uses.
const fixtureBin = await fsp.mkdtemp(path.join(os.tmpdir(), 'jasper-agy-fixture-'));
const previousPath = process.env.PATH;
const googleKeyNames = ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_GENAI_USE_VERTEXAI'];
const previousGoogleEnv = Object.fromEntries(googleKeyNames.map(name => [name, process.env[name]]));
try {
  for (const name of googleKeyNames) process.env[name] = 'synthetic-key-isolation-test';
  const executable = path.join(fixtureBin, 'agy');
  await fsp.writeFile(executable, `#!${process.execPath}
const fs = require('node:fs');
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
const turn = JSON.parse(fs.readFileSync(0, 'utf8'));
assert.equal(turn.event, 'user');
assert.equal(process.env.ANTHROPIC_API_KEY, undefined);
for (const name of ${JSON.stringify(googleKeyNames)}) assert.equal(process.env[name], undefined);
assert.deepEqual(fs.readdirSync('.'), []);
assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-neon-medium');
assert.ok(args.includes('--disable-slash-commands'));
assert.ok(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny.includes('mcp(*)'));
const fail = turn.message.content.includes('simulated logout');
const response = fail ? {status:'ERROR', error:'authentication required'} : {status:'SUCCESS', response:'Fixture Gemini reply'};
console.log(JSON.stringify({event:'result',result:response}));
process.exitCode = fail ? 1 : 0;
`, {mode: 0o700});
  process.env.PATH = fixtureBin;
  let accountRoutes = {};
  const google = createModelRouter({
    readRoutes: async () => accountRoutes,
    writeRoutes: async value => { accountRoutes = value; },
    getApiKey: async () => { throw new Error('The CLI route does not use a Jasper API key'); },
  });
  const account = { provider: 'gemini-account' };
  assert.throws(() => normalizeRoute({ ...account, model: 'claude-test' }), /Gemini model/);
  const saved = await google.save({ component: 'brain', route: account });
  const provider = saved.providers.find(p => p.id === account.provider);
  assert.equal(provider.configured, true);
  assert.equal(provider.vision, false);
  assert.equal((await google.complete({ component: 'brain', prompt: 'hello' })).text, 'Fixture Gemini reply');
  assert.match((await google.test({ route: account })).reply, /Fixture Gemini/);
  await assert.rejects(google.completeIfRouted('brain', {prompt:'simulated logout'}), /sign in with Google/);
  await assert.rejects(google.save({ component:'vision', route:account }), /image-capable/);
  await assert.rejects(google.completeIfRouted('brain', {prompt:'image',images:[{mimeType:'image/png',data:'QQ=='}]}), /accepts text/);
  await fsp.unlink(executable);
  assert.equal((await google.status()).providers.find(p => p.id === account.provider).configured, false);
  assert.match((await google.test({route:account})).message, /Install Google Antigravity CLI/);
} finally {
  process.env.PATH = previousPath;
  for (const [name, value] of Object.entries(previousGoogleEnv)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await fsp.rm(fixtureBin, {recursive:true,force:true});
}

console.log(`Model router smoke passed (${Object.keys(MODEL_PROVIDERS).length} providers, ${MODEL_COMPONENT_IDS.length} components).`);
