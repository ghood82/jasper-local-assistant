/**
 * Who pays for each part of Jasper.
 *
 * Some parts run on a plan the user already has (a signed-in CLI
 * account on this Mac) and follow its usage limits. Others go
 * through a saved API key and are charged per use. The cost calculator uses
 * this to price only the second kind.
 *
 * Everything here is worked out from the setup the helper reports; nothing is
 * measured. Plain JavaScript so the smoke tests can import it without a
 * TypeScript step.
 */

/**
 * @typedef {'plan' | 'key' | 'free' | 'off'} PaidBy
 *   plan: a Claude or ChatGPT plan, no extra charge.
 *   key:  an API key, charged per use.
 *   free: runs on this Mac.
 *   off:  not set up, so it is not used.
 * @typedef {'voice' | 'text' | 'images' | 'jobs'} CostKind
 * @typedef {{ id: string, label: string, kind: CostKind, paidBy: PaidBy, via: string, note?: string }} CostCoverageRow
 * @typedef {{ rows: CostCoverageRow[], billed: { text: boolean, voice: boolean, images: boolean } }} CostCoverage
 */

const KEY_NAMES = {
  openai: 'OpenAI key',
  gemini: 'Google Gemini key',
  elevenlabs: 'ElevenLabs key',
  anthropic: 'Claude (Anthropic) key',
  openrouter: 'OpenRouter key',
  groq: 'Groq key',
  openai_compatible: 'Custom endpoint key',
};

/**
 * What each part in Settings > AI Models uses when nothing is chosen for it.
 *   key:         that saved key (`without` says what happens with no key)
 *   toolModeKey: the OpenAI key in OpenAI mode, the Gemini key in Google mode
 *   none:        off until a model is chosen
 * Every part in the helper's MODEL_COMPONENTS needs a line here; the smoke
 * test fails when one is missing.
 */
export const COMPONENT_DEFAULTS = {
  brain: { use: 'none' },
  vision: { use: 'toolModeKey' },
  meetings: { use: 'key', key: 'openai' },
  calls: { use: 'toolModeKey' },
  memory: { use: 'key', key: 'openai', without: 'A simple summary on this Mac' },
  workBrain: { use: 'key', key: 'anthropic' },
  streamChat: { use: 'none' },
};

/** How a provider in Settings > AI Models is paid for. Every provider the helper offers needs a line here. */
export const PROVIDER_PAID_BY = {
  openai: 'key',
  'chatgpt-subscription': 'plan',
  anthropic: 'key',
  'claude-subscription': 'plan',
  gemini: 'key',
  'gemini-subscription': 'plan',
  openrouter: 'key',
  groq: 'key',
  ollama: 'free',
  lmstudio: 'free',
  custom: 'key',
};

/** What a plan-paid provider is called on the Costs page. */
const PLAN_NAMES = {
  'claude-subscription': 'Your Claude plan',
  'chatgpt-subscription': 'Your ChatGPT plan',
  'gemini-subscription': 'Your eligible Gemini Code Assist account',
};

const list = value => (Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : []);
const text = (value, max = 80) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function onThisMac(baseUrl) {
  try {
    const host = new URL(String(baseUrl || '')).hostname;
    return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) || host.endsWith('.localhost');
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   components?: Array<{ id: string, label?: string, route?: { provider?: string, model?: string, baseUrl?: string } | null }>,
 *   modelProviders?: Array<{ id: string, label?: string, configured?: boolean, keyProvider?: string | null }>,
 *   keyProviders?: Array<{ id: string, configured?: boolean }>,
 *   accounts?: Array<{ id: string, installed?: boolean }>,
 *   voiceProvider?: string,
 *   toolMode?: string,
 *   imageProvider?: string,
 * }} setup
 *   components, modelProviders: the helper's `model_routes_status`.
 *   keyProviders, accounts: the helper's `provider_credentials_status`
 *   (`providers` and `accessRegistry.providers`).
 *   voiceProvider: the live voice choice, such as "openai-realtime-elevenlabs".
 *   toolMode: "openai" or "google".
 *   imageProvider: who makes pictures: "openai", "gemini", or "auto" (follows toolMode).
 * @returns {CostCoverage}
 */
export function describeCostCoverage(setup = {}) {
  const modelProviders = list(setup.modelProviders);
  const keyProviders = list(setup.keyProviders);
  const accounts = list(setup.accounts);
  const voiceProvider = text(setup.voiceProvider);
  const toolKey = setup.toolMode === 'google' ? 'gemini' : 'openai';

  const hasKey = id => keyProviders.some(provider => provider.id === id && provider.configured === true)
    || modelProviders.some(provider => provider.keyProvider === id && provider.configured === true);
  const cliReference = list(setup.components).find(component => component.id === 'brain')?.route;
  const referencePlan = !cliReference?.needsSetup && PLAN_NAMES[cliReference?.provider];
  const installed = id => accounts.some(account => account.id === id && account.installed === true);
  const keyed = id => (hasKey(id)
    ? { paidBy: 'key', via: KEY_NAMES[id] }
    : { paidBy: 'off', via: `No ${KEY_NAMES[id]} saved` });

  /** @type {CostCoverageRow[]} */
  const rows = [];

  // Live voice. Cloud speech streaming needs a key; Mac voice uses local speech + your chosen brain.
  if (voiceProvider) {
    if (voiceProvider === 'cli-voice') {
      rows.push({ id: 'talk', label: 'Mac speech input and playback', kind: 'voice', paidBy: 'free', via: 'No Jasper voice API key',
        note: 'Mac Voice uses system audio. Spoken questions use the model chosen for Quick answers, with its own usage limits or key charges.' });
    } else {
      const google = voiceProvider.startsWith('gemini-live');
      rows.push({ id: 'talk', label: 'Talking with Jasper', kind: 'voice', ...keyed(google ? 'gemini' : 'openai') });
      if (voiceProvider.endsWith('-elevenlabs')) rows.push({ id: 'speech', label: "Jasper's speaking voice", kind: 'voice', ...keyed('elevenlabs') });
    }
  }

  // The parts in Settings > AI Models.
  for (const component of list(setup.components)) {
    const id = text(component.id, 40);
    if (!id) continue;
    const base = { id, label: text(component.label) || id, kind: /** @type {CostKind} */ ('text') };
    const route = component.route && typeof component.route === 'object' ? component.route : null;
    if (route?.needsSetup) {
      rows.push({ ...base, paidBy: 'off', via: 'Select this login again in AI Models' });
      continue;
    }
    if (route?.provider) {
      const provider = modelProviders.find(item => item.id === route.provider);
      const name = text(provider?.label) || text(route.provider, 40);
      const model = text(route.model, 60);
      const paidBy = route.provider === 'custom' && onThisMac(route.baseUrl) ? 'free' : PROVIDER_PAID_BY[route.provider] || 'key';
      if (paidBy === 'plan') {
        const shownModel = model && model !== 'default' ? ` (${model})` : '';
        rows.push({ ...base, paidBy, via: `${PLAN_NAMES[route.provider] || `${name} plan`}${shownModel}` });
      }
      else if (paidBy === 'free') rows.push({ ...base, paidBy, via: `${name}${model ? `, ${model}` : ''}` });
      else rows.push({ ...base, paidBy: 'key', via: `${KEY_NAMES[provider?.keyProvider] || `${name} key`}${model ? ` (${model})` : ''}` });
      continue;
    }
    const fallback = COMPONENT_DEFAULTS[id] || { use: 'none' };
    if (fallback.use === 'none') { rows.push({ ...base, paidBy: 'off', via: 'No model chosen' }); continue; }
    const key = fallback.use === 'toolModeKey' ? toolKey : fallback.key;
    if (!hasKey(key) && fallback.without) rows.push({ ...base, paidBy: 'free', via: fallback.without });
    else rows.push({ ...base, ...keyed(key) });
  }

  // Web search: a saved Google key answers first; with none, the Claude
  // sign-in on this Mac does. A saved OpenAI key or a CLI-backed reference lookup is the backup.
  const search = { id: 'search', label: 'Web search', kind: /** @type {CostKind} */ ('text') };
  if (hasKey('gemini')) rows.push({ ...search, ...keyed('gemini') });
  else if (installed('claude-code')) {
    rows.push({ ...search, paidBy: 'plan', via: 'Your Claude plan', ...(hasKey('openai') ? { note: 'If the Claude sign-in stops working, search uses your OpenAI key instead.' } : referencePlan ? { note: `English Wikipedia reference lookup is available through ${referencePlan} if Claude search fails.` } : {}) });
  } else if (hasKey('openai')) rows.push({ ...search, ...keyed('openai') });
  else if (referencePlan) rows.push({ ...search, paidBy: 'plan', via: referencePlan, note: 'Reference search sends the question to English Wikipedia and summarizes matching articles with your chosen CLI login. Coverage is limited to encyclopedia articles.' });
  else rows.push({ ...search, paidBy: 'off', via: 'Needs a signed-in search provider or a selected CLI login' });

  const imageKey = setup.imageProvider === 'openai' ? 'openai' : setup.imageProvider === 'gemini' ? 'gemini' : toolKey;
  rows.push({ id: 'images', label: 'Making pictures', kind: 'images', ...keyed(imageKey) });

  // Build and code jobs run through the coding tools signed in on this Mac.
  const codex = installed('codex-cli');
  const claudeCode = installed('claude-code');
  const jobsVia = codex && claudeCode ? 'Your ChatGPT and Claude plans' : codex ? 'Your ChatGPT plan (Codex)' : claudeCode ? 'Your Claude plan (Claude Code)' : '';
  rows.push({
    id: 'jobs', label: 'Build and code jobs', kind: 'jobs',
    ...(jobsVia ? { paidBy: 'plan', via: jobsVia } : { paidBy: 'off', via: 'Needs Codex or Claude Code on this Mac' }),
  });

  const billedKind = kind => rows.some(row => row.kind === kind && row.paidBy === 'key');
  return { rows, billed: { text: billedKind('text'), voice: billedKind('voice'), images: billedKind('images') } };
}

/**
 * The estimate for one period. Usage of a kind that no part pays a key for
 * costs nothing. With no `billed` (the setup could not be read), everything
 * is priced, as before.
 *
 * @param {{ inputTokens?: number, outputTokens?: number, voiceMinutes?: number, imageCount?: number, inputRate?: number, outputRate?: number, voiceRate?: number, imageRate?: number }} inputs
 * @param {{ text: boolean, voice: boolean, images: boolean } | null} [billed]
 * @returns {{ text: number, voice: number, images: number, total: number }}
 */
export function estimateKeySpend(inputs = {}, billed = null) {
  const number = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
  const on = billed || { text: true, voice: true, images: true };
  const text = on.text ? (number(inputs.inputTokens) / 1000000) * number(inputs.inputRate) + (number(inputs.outputTokens) / 1000000) * number(inputs.outputRate) : 0;
  const voice = on.voice ? number(inputs.voiceMinutes) * number(inputs.voiceRate) : 0;
  const images = on.images ? number(inputs.imageCount) * number(inputs.imageRate) : 0;
  return { text, voice, images, total: text + voice + images };
}
