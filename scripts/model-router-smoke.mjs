import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  CODEX_DISABLED_TOOL_FEATURES,
  MODEL_COMPONENT_IDS,
  MODEL_PROVIDERS,
  codexCliEnv,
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
    child.stdin = new EventEmitter();
    child.stdin.end = (text) => {
      input = text;
      calls.push({ command, args, env: options.env, input: JSON.parse(input) });
      const lines = [{ type: 'system', subtype: 'init' }, { type: 'assistant' }, reply].map(line => JSON.stringify(line)).join('\n');
      setImmediate(() => { child.stdout.emit('data', `${lines}\n`); child.emit('close', 0); });
    };
    return child;
  };
}
process.env.ANTHROPIC_API_KEY = 'sk-placeholder-should-not-leak';
const mockPlanStatus = async (_command, args) => {
  if (args.includes('--version')) return { stdout: 'codex-cli 0.174.0' };
  if (args.includes('--bundled')) return { stdout: JSON.stringify({ models: [{ slug: 'gpt-6.2-sol', visibility: 'list' }] }) };
  if (args.includes('login')) return { stderr: 'Logged in using ChatGPT' };
  return { stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' };
};
const cliCalls = [];
const subscription = createModelRouter({
  readCliAccounts: async () => ({ 'claude-code': { signedIn: true } }),
  readRoutes: async () => ({ brain: { provider: 'claude-subscription', model: 'sonnet' }, vision: { provider: 'claude-subscription' } }),
  writeRoutes: async () => {},
  getApiKey: async () => '',
  runCliMetadata: mockPlanStatus,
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
  runCliMetadata: mockPlanStatus,
  spawnImpl: fakeClaudeSpawn({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' }, []),
});
await assert.rejects(signedOut.completeIfRouted('brain', { prompt: 'x' }), /claude auth login/);
delete process.env.ANTHROPIC_API_KEY;

// OpenAI Codex CLI subscription runs in a tool-disabled read-only temp directory without OPENAI_API_KEY.
{
  const env = codexCliEnv({ PATH: '/bin', HOME: '/Users/x', CODEX_HOME: '/Users/x/.codex', OPENAI_API_KEY: 'sk-placeholder-secret' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/Users/x', CODEX_HOME: '/Users/x/.codex' });
  const codexCalls = [];
  const codexRouter = createModelRouter({
    readRoutes: async () => ({ memory: { provider: 'chatgpt-subscription', cliRouteVersion: 1, model: 'default' }, vision: { provider: 'chatgpt-subscription', cliRouteVersion: 1, model: 'gpt-6.2-sol' } }),
    writeRoutes: async () => {},
    getApiKey: async () => '',
    runCliMetadata: mockPlanStatus,
    spawnImpl: (command, args, options) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.stdin = new EventEmitter();
      child.stdin.end = async (input) => {
        const answerPath = args[args.indexOf('--output-last-message') + 1];
        await fs.writeFile(answerPath, 'codex plan says hi\n', 'utf8');
        codexCalls.push({ command, args, cwd: options.cwd, env: options.env, input });
        child.emit('close', 0);
      };
      return child;
    },
  });
  const codexReply = await codexRouter.completeIfRouted('memory', { system: 'Summarize.', prompt: 'notes' });
  assert.equal(codexReply.text, 'codex plan says hi');
  assert.equal(codexCalls[0].command, process.platform === 'darwin' ? '/usr/bin/sandbox-exec' : 'codex');
  if (process.platform === 'darwin') assert(codexCalls[0].args.includes('codex'));
  for (const feature of CODEX_DISABLED_TOOL_FEATURES) {
    const idx = codexCalls[0].args.indexOf(feature);
    assert(idx > 0 && codexCalls[0].args[idx - 1] === '--disable', `codex disables ${feature}`);
  }
  assert(codexCalls[0].args.includes('--ignore-user-config'));
  assert(codexCalls[0].args.includes('--ignore-rules'));
  assert(codexCalls[0].args.includes('mcp_servers={}'));
  assert.equal(codexCalls[0].args[codexCalls[0].args.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(codexCalls[0].env.OPENAI_API_KEY, undefined);

  const codexVision = await codexRouter.completeIfRouted('vision', { prompt: 'describe', images: [{ mimeType: 'image/png', data: 'AA==' }] });
  assert.equal(codexVision.text, 'codex plan says hi');
  assert(codexCalls[1].args.includes('--image'));
  assert.equal(codexCalls[1].args[codexCalls[1].args.indexOf('-m') + 1], 'gpt-6.2-sol');
}

// A disabled route from a previous release must never resume sending user data implicitly.
const legacy = createModelRouter({ readRoutes: async () => ({ brain: { provider: 'chatgpt-subscription', baseUrl: 'https://legacy.example/v1' } }) });
await assert.rejects(legacy.completeIfRouted('brain', { prompt: 'notes' }), /Select the Codex login again/);
const morningComponents = ['brain', 'workBrain'];
assert.equal(await legacy.firstCliRouteFor(morningComponents), null);
const separateKey = createModelRouter({ readRoutes: async () => ({ workBrain: { provider: 'openrouter' } }) });
assert.equal(await separateKey.firstCliRouteFor(morningComponents), null, 'never use a paid Work Brain key for background briefings');
const mixed = createModelRouter({ readRoutes: async () => ({ brain: { provider: 'openai' }, workBrain: { provider: 'claude-subscription' } }) });
assert.equal((await mixed.firstCliRouteFor(morningComponents)).provider, 'claude-subscription');
const billedLogin = createModelRouter({
  readRoutes: async () => ({ brain: normalizeRoute({ provider: 'chatgpt-subscription' }) }),
  runCliMetadata: async (cmd, args) => args.includes('--version')
    ? { stdout: 'codex-cli 0.174.0' } : { stderr: 'Logged in using an API key' },
  spawnImpl: () => assert.fail('Never submit a subscription request with a billed key'),
});
await assert.rejects(billedLogin.completeIfRouted('brain', { prompt: 'notes' }), /subscription login/);

// 1-click apply routes all components at once, and reset clears them.
{
  let allStored = {};
  const allRouter = createModelRouter({
    readRoutes: async () => allStored,
    writeRoutes: async next => { allStored = next; },
    getApiKey: async () => '',
  });
  const applied = await allRouter.save({ allComponents: true, route: { provider: 'claude-subscription' } });
  for (const id of MODEL_COMPONENT_IDS) {
    assert.equal(allStored[id]?.provider, 'claude-subscription', `${id} routed in 1 click`);
  }
  assert.match(applied.message, /set for all Jasper features/);
  await allRouter.save({ allComponents: true, route: { provider: 'default' } });
  assert.deepEqual(allStored, {});
}

// If the supported CLI closes stdin early, the router reports its exit.
const earlyExit = createModelRouter({
  readRoutes: async () => ({ memory: { provider: 'claude-subscription' } }),
  runCliMetadata: mockPlanStatus,
  spawnImpl: () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.end = () => setImmediate(() => {
      child.stdin.emit('error', Object.assign(new Error('closed pipe'), { code: 'EPIPE' }));
      child.emit('close', 1);
    });
    return child;
  },
});
await assert.rejects(earlyExit.completeIfRouted('memory', { prompt: 'notes' }), /Claude Code exited with code 1/);

assert(Object.keys(MODEL_PROVIDERS).length >= 8);
console.log(`Model router smoke passed (${Object.keys(MODEL_PROVIDERS).length} providers, ${MODEL_COMPONENT_IDS.length} components).`);
