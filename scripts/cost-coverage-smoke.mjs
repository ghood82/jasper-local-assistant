// Smoke checks for the cost calculator's "who pays for what":
//   - work on a Claude or ChatGPT plan is never priced;
//   - only parts that go through a saved API key are;
//   - every part and provider the helper offers is classified.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { MODEL_COMPONENTS, MODEL_COMPONENT_IDS, MODEL_PROVIDERS } from '../server/ai/modelRouter.mjs';
import { COMPONENT_DEFAULTS, PROVIDER_PAID_BY, describeCostCoverage, estimateKeySpend } from '../utils/costCoverage.js';

const read = file => fs.readFile(new URL(`../${file}`, import.meta.url), 'utf8');

// --- nothing the helper offers is left unclassified ---------------------------
for (const id of MODEL_COMPONENT_IDS) assert.ok(COMPONENT_DEFAULTS[id], `utils/costCoverage.js says what "${id}" uses by default`);
for (const [id, provider] of Object.entries(MODEL_PROVIDERS)) {
  assert.ok(PROVIDER_PAID_BY[id], `utils/costCoverage.js says how "${id}" is paid for`);
  // A provider that needs a key is charged per use; one that runs a local tool is not.
  if (provider.keyProvider && !provider.local) assert.equal(PROVIDER_PAID_BY[id], 'key', `${id} is charged to a key`);
  if (['claude-cli', 'codex-cli', 'gemini-cli'].includes(provider.kind)) assert.equal(PROVIDER_PAID_BY[id], 'plan', `${id} runs on the user's plan`);
  if (provider.local && !['claude-cli', 'codex-cli', 'gemini-cli'].includes(provider.kind)) assert.equal(PROVIDER_PAID_BY[id], 'free', `${id} runs on this Mac`);
}

// --- helpers to build the helper's two status answers --------------------------
const components = (routes = {}) => MODEL_COMPONENT_IDS.map(id => ({ id, label: MODEL_COMPONENTS[id].label, route: routes[id] || null }));
const modelProviders = (keys = []) => Object.values(MODEL_PROVIDERS).map(provider => ({
  id: provider.id, label: provider.label, keyProvider: provider.keyProvider,
  configured: Boolean(provider.local || provider.id === 'custom' || keys.includes(provider.keyProvider)),
}));
const keyProviders = (keys = []) => ['openai', 'gemini', 'elevenlabs'].map(id => ({ id, configured: keys.includes(id) }));
const accounts = (installed = []) => ['codex-cli', 'claude-code', 'gemini-cli'].map(id => ({ id, installed: installed.includes(id), signedIn: false, statusChecked: false }));
const setup = ({ routes = {}, keys = [], tools = [], voiceProvider = '', toolMode = 'openai', imageProvider } = {}) => ({
  components: components(routes), modelProviders: modelProviders(keys), keyProviders: keyProviders(keys), accounts: accounts(tools), voiceProvider, toolMode, imageProvider,
});
const byId = coverage => Object.fromEntries(coverage.rows.map(row => [row.id, row]));
const paid = coverage => Object.fromEntries(coverage.rows.map(row => [row.id, row.paidBy]));

// --- a Mac with a Claude plan, a ChatGPT plan, and OpenAI + ElevenLabs keys ---
{
  const coverage = describeCostCoverage(setup({
    routes: { workBrain: { provider: 'claude-subscription', model: 'opus' } },
    keys: ['openai', 'elevenlabs'], tools: ['codex-cli', 'claude-code'], voiceProvider: 'openai-realtime-elevenlabs',
  }));
  const rows = byId(coverage);
  assert.deepEqual(paid(coverage), {
    talk: 'key', speech: 'key',
    brain: 'off', vision: 'key', meetings: 'key', calls: 'key', memory: 'key', workBrain: 'plan', streamChat: 'off',
    search: 'plan', images: 'key', jobs: 'plan',
  });
  assert.equal(rows.talk.via, 'OpenAI key');
  assert.equal(rows.speech.via, 'ElevenLabs key');
  assert.equal(rows.workBrain.via, 'Your Claude plan (opus)');
  assert.equal(rows.workBrain.label, 'Work brain');
  assert.equal(rows.search.via, 'Your Claude plan');
  assert.match(rows.search.note, /uses your OpenAI key instead/);
  assert.equal(rows.jobs.via, 'Your ChatGPT and Claude plans');
  assert.equal(rows.brain.via, 'No model chosen');
  assert.deepEqual(coverage.billed, { text: true, voice: true, images: true });

  // Plan work never adds to the estimate: the same inputs, the same total,
  // whatever the Work Brain does.
  const inputs = { inputTokens: 250000, outputTokens: 80000, voiceMinutes: 120, imageCount: 12, inputRate: 1.25, outputRate: 10, voiceRate: 0.08, imageRate: 0.04 };
  const spend = estimateKeySpend(inputs, coverage.billed);
  assert.equal(spend.text.toFixed(4), '1.1125');
  assert.equal(spend.voice.toFixed(2), '9.60');
  assert.equal(spend.images.toFixed(2), '0.48');
  assert.equal(spend.total.toFixed(4), '11.1925');
}

// ChatGPT and Gemini CLI model routes count as plan-covered (zero key cost), and Mac voice is free.
{
  const routes = {
    memory: { provider: 'chatgpt-subscription', model: 'default' },
    brain: { provider: 'gemini-subscription', model: 'gemini-2.5-pro' },
  };
  for (const keys of [[], ['openai']]) {
    const saved = byId(describeCostCoverage(setup({ routes, keys, tools: ['codex-cli'], voiceProvider: 'cli-voice' })));
    assert.equal(saved.memory.paidBy, 'plan');
    assert.match(saved.memory.via, /Your ChatGPT plan/);
    assert.equal(saved.brain.paidBy, 'plan');
    assert.match(saved.brain.via, /eligible Gemini Code Assist account/);
    assert.equal(saved.search.paidBy, keys.length ? 'key' : 'plan');
    if (!keys.length) assert.match(saved.search.note, /English Wikipedia/);
    assert.match(saved.talk.note, /Quick answers/);
    assert.equal(saved.talk.paidBy, 'free');
    assert.equal(saved.jobs.paidBy, 'plan');
  }
}

{
  const retired = byId(describeCostCoverage(setup({ routes: { brain: { provider: 'chatgpt-subscription', needsSetup: true } } })));
  assert.equal(retired.brain.paidBy, 'off');
  assert.equal(retired.search.paidBy, 'off');
}

// Mac speech has no voice API charge even when the chosen answer model is billed by key.
{
  const coverage = describeCostCoverage(setup({ keys: ['openai'], routes: { brain: { provider: 'openai' } }, voiceProvider: 'cli-voice' }));
  assert.equal(coverage.billed.voice, false);
  assert.equal(coverage.billed.text, true);
  const rows = byId(coverage);
  assert.equal(rows.talk.paidBy, 'free');
  assert.equal(rows.brain.paidBy, 'key');
}

// --- Settings › AI Models › Making pictures decides which key pictures use ------
{
  const images = (imageProvider, keys, toolMode = 'openai') => byId(describeCostCoverage(setup({ keys, toolMode, imageProvider }))).images;
  assert.deepEqual([images('auto', ['openai']).paidBy, images('auto', ['openai']).via], ['key', 'OpenAI key']);
  assert.equal(images('auto', ['openai'], 'google').paidBy, 'off', 'Google mode with no Gemini key can’t make pictures');
  assert.equal(images('openai', ['openai'], 'google').via, 'OpenAI key', 'choosing OpenAI overrides the AI mode');
  assert.equal(images('gemini', ['openai']).paidBy, 'off');
  assert.equal(images('gemini', ['gemini']).via, 'Google Gemini key');
  assert.equal(describeCostCoverage(setup({ keys: ['openai'], imageProvider: 'gemini' })).billed.images, false);
}

// --- every text part moved to the plan or to this Mac: text costs nothing ----
{
  const coverage = describeCostCoverage(setup({
    routes: {
      brain: { provider: 'claude-subscription', model: 'haiku' },
      vision: { provider: 'claude-subscription', model: 'sonnet' },
      meetings: { provider: 'ollama', model: 'llama3.1:8b' },
      calls: { provider: 'claude-subscription', model: 'sonnet' },
      memory: { provider: 'lmstudio', model: 'local-model' },
      workBrain: { provider: 'claude-subscription', model: 'opus' },
    },
    keys: ['openai', 'elevenlabs'], tools: ['claude-code'], voiceProvider: 'openai-realtime',
  }));
  const rows = byId(coverage);
  assert.deepEqual(paid(coverage), {
    talk: 'key',
    brain: 'plan', vision: 'plan', meetings: 'free', calls: 'plan', memory: 'free', workBrain: 'plan', streamChat: 'off',
    search: 'plan', images: 'key', jobs: 'plan',
  });
  assert.equal(rows.speech, undefined, 'OpenAI speaks for itself in this voice mode');
  assert.equal(rows.meetings.via, 'Ollama (on this Mac), llama3.1:8b');
  assert.equal(rows.jobs.via, 'Your Claude plan (Claude Code)');
  assert.deepEqual(coverage.billed, { text: false, voice: true, images: true });
  const spend = estimateKeySpend({ inputTokens: 9000000, outputTokens: 9000000, inputRate: 5, outputRate: 20, voiceMinutes: 10, voiceRate: 0.1 }, coverage.billed);
  assert.equal(spend.text, 0, 'tokens on the plan are not priced');
  assert.equal(spend.total.toFixed(2), '1.00');
}

// --- Google mode with only a Gemini key --------------------------------------
{
  const coverage = describeCostCoverage(setup({ keys: ['gemini'], voiceProvider: 'gemini-live-31', toolMode: 'google' }));
  const rows = byId(coverage);
  assert.deepEqual(paid(coverage), {
    talk: 'key',
    brain: 'off', vision: 'key', meetings: 'off', calls: 'key', memory: 'free', workBrain: 'off', streamChat: 'off',
    search: 'key', images: 'key', jobs: 'off',
  });
  assert.equal(rows.talk.via, 'Google Gemini key');
  assert.equal(rows.vision.via, 'Google Gemini key');
  assert.equal(rows.meetings.via, 'No OpenAI key saved');
  assert.equal(rows.memory.via, 'A simple summary on this Mac');
  assert.equal(rows.search.via, 'Google Gemini key', 'a saved Google key answers searches first');
  assert.equal(rows.workBrain.via, 'No Claude (Anthropic) key saved');
  assert.equal(rows.jobs.via, 'Needs Codex or Claude Code on this Mac');
}

// --- a paid Claude key is pay per use; the Claude plan is not ---------------
{
  const coverage = describeCostCoverage(setup({
    routes: { workBrain: { provider: 'anthropic', model: 'claude-opus-5' }, memory: { provider: 'openrouter', model: 'openai/gpt-5.5' } },
    keys: ['anthropic', 'openrouter'],
  }));
  const rows = byId(coverage);
  assert.equal(rows.workBrain.paidBy, 'key');
  assert.equal(rows.workBrain.via, 'Claude (Anthropic) key (claude-opus-5)');
  assert.equal(rows.memory.via, 'OpenRouter key (openai/gpt-5.5)');
  assert.equal(rows.talk, undefined, 'no voice choice, no voice row');
  assert.equal(rows.search.paidBy, 'off');
  assert.deepEqual(coverage.billed, { text: true, voice: false, images: false });
}

// --- a custom endpoint: on this Mac is free, anywhere else is a key ----------
{
  const local = byId(describeCostCoverage(setup({ routes: { memory: { provider: 'custom', model: 'qwen', baseUrl: 'http://127.0.0.1:8080/v1' } } })));
  assert.equal(local.memory.paidBy, 'free');
  const remote = byId(describeCostCoverage(setup({ routes: { memory: { provider: 'custom', model: 'qwen', baseUrl: 'https://models.example.com/v1' } } })));
  assert.equal(remote.memory.paidBy, 'key');
  assert.equal(remote.memory.via, 'Custom endpoint key (qwen)');
}

// --- odd input never throws ----------------------------------------------------
{
  const empty = describeCostCoverage();
  assert.deepEqual(empty.rows.map(row => row.id), ['search', 'images', 'jobs']);
  assert.deepEqual(empty.billed, { text: false, voice: false, images: false });
  assert.doesNotThrow(() => describeCostCoverage({ components: [null, 'x', { id: '' }, { id: 'future', route: { provider: 'unheard-of', model: 'm' } }], modelProviders: 'no', keyProviders: null, accounts: 7 }));
  // A provider this file has never heard of is priced, not assumed free.
  assert.equal(byId(describeCostCoverage({ components: [{ id: 'future', route: { provider: 'unheard-of', model: 'm' } }] })).future.paidBy, 'key');
  assert.deepEqual(estimateKeySpend(), { text: 0, voice: 0, images: 0, total: 0 });
  assert.equal(estimateKeySpend({ inputTokens: -5, inputRate: 'abc', voiceMinutes: NaN, voiceRate: 1, imageCount: 2, imageRate: 0.5 }).total, 1);
  // With no setup to go on, everything is priced, as the calculator did before.
  assert.equal(estimateKeySpend({ inputTokens: 1000000, inputRate: 2, voiceMinutes: 1, voiceRate: 1 }, null).total, 3);
}

// --- the calculator and the helper are wired together -------------------------
{
  const [screen, helper] = await Promise.all([read('components/CapabilityControlCenter.tsx'), read('server/localAgent.mjs')]);
  for (const action of ['model_routes_status', 'provider_credentials_status']) {
    assert.ok(screen.includes(`executeLocalAgentAction('${action}'`), `the calculator reads ${action}`);
    assert.ok(helper.includes(`case '${action}':`), `the helper answers ${action}`);
  }
  assert.ok(screen.includes('describeCostCoverage(') && screen.includes('estimateKeySpend('), 'the calculator prices through utils/costCoverage.js');
  for (const words of ['Covered by your plans', 'Pay per use', 'On your plans']) assert.ok(screen.includes(words), `the calculator shows "${words}"`);
  // The two ids the screen looks up for plan sign-ins are the helper's own.
  const registry = await read('server/providerAccessRegistry.mjs');
  for (const id of ['codex-cli', 'claude-code']) assert.ok(registry.includes(`id: '${id}'`), `the helper reports ${id}`);
}

console.log('cost coverage smoke: ok');
