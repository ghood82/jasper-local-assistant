import assert from 'node:assert/strict';
import { buildProviderAccessRegistry } from '../server/providerAccessRegistry.mjs';

const registry = await buildProviderAccessRegistry({
  providerStatuses: [
    {
      id: 'openai',
      configured: true,
      settings: {
        baseUrl: 'https://provider.example/v1',
        baseUrlConfigured: true,
        textModel: 'provider-text-model',
        textModelConfigured: true,
        compatibleRoutingConfigured: true,
      },
    },
    { id: 'gemini', configured: false },
    { id: 'elevenlabs', configured: false },
  ],
  commandExists: async command => command === 'codex',
  localAccountStatuses: {
    'codex-cli': {
      installed: true,
      signedIn: true,
      statusChecked: true,
    },
    'claude-code': {
      installed: true,
      signedIn: false,
      statusChecked: true,
    },
  },
});

assert.equal(registry.version, 1);
assert.equal(registry.summary.total, 6);
assert.equal(registry.summary.apiKeySupported, 3);
assert.equal(registry.summary.accountSupported, 3);
assert.equal(registry.summary.unsupportedAccountRoutes, 3);
assert.equal(registry.summary.oauthDeviceRoutes, 1);
assert.equal(registry.summary.openAiCompatibleRoutes, 1);
assert.match(registry.policyNote, /does not scrape/i);

const openai = registry.providers.find(provider => provider.id === 'openai');
assert(openai, 'OpenAI route should be present');
assert.equal(openai.configured, true);
assert.equal(openai.routes.find(route => route.type === 'api-key')?.status, 'ready');
const openAiAccount = openai.routes.find(route => route.type === 'account');
assert.equal(openAiAccount?.supported, false);
assert.equal(openAiAccount?.status, 'not-supported-yet');
assert.match(openAiAccount?.policyNote || '', /does not scrape/i);
const openAiCompatible = openai.routes.find(route => route.type === 'compatible-api');
assert.equal(openAiCompatible?.supported, true);
assert.equal(openAiCompatible?.status, 'ready');
assert.match(openAiCompatible?.policyNote || '', /Ollama|LM Studio|localhost/i);
const openAiOAuth = openai.routes.find(route => route.type === 'oauth-device');
assert(openAiOAuth, 'OpenAI OAuth/device-code route should be shown as a planned setup option');
assert.equal(openAiOAuth.supported, false);
assert.match(openAiOAuth.policyNote || '', /does not yet exchange OpenAI\/Codex auth codes/i);
const compatibleRoute = openai.routes.find(route => route.type === 'compatible-api');
assert(compatibleRoute, 'OpenAI-compatible endpoint route should be shown as an advanced setup option');
assert.equal(compatibleRoute.supported, true);
assert.equal(compatibleRoute.status, 'ready');
assert.match(compatibleRoute.policyNote || '', /base URL \+ API key \+ model/i);
assert.match(compatibleRoute.userAction || '', /saved locally/i);

const gemini = registry.providers.find(provider => provider.id === 'gemini');
assert(gemini, 'Gemini route should be present');
assert.equal(gemini.routes.find(route => route.type === 'api-key')?.status, 'needs-setup');

const codex = registry.providers.find(provider => provider.id === 'codex-cli');
assert(codex, 'Codex CLI route should be present');
assert.equal(codex.configured, true);
assert.equal(codex.installed, true);
assert.equal(codex.signedIn, true);
assert.equal(codex.routes.find(route => route.type === 'local-session')?.status, 'available');
assert.match(codex.routes.find(route => route.type === 'local-session')?.label || '', /First-party CLI credential reuse/i);
assert.match(codex.routes.find(route => route.type === 'local-session')?.userAction || '', /answers, vision, and summaries/i);
assert.equal(codex.routes.find(route => route.type === 'api-key')?.supported, false);

const claude = registry.providers.find(provider => provider.id === 'claude-code');
assert(claude, 'Claude Code route should be present');
assert.equal(claude.configured, false);
assert.equal(claude.installed, true);
assert.equal(claude.signedIn, false);
assert.equal(claude.routes.find(route => route.type === 'local-session')?.status, 'needs-setup');
assert.match(claude.routes.find(route => route.type === 'local-session')?.userAction || '', /claude auth login/i);
assert.match(claude.routes.find(route => route.type === 'local-session')?.policyNote || '', /tool-free mode/i);

const geminiCli = registry.providers.find(provider => provider.id === 'gemini-cli');
assert(geminiCli, 'Gemini CLI route should be present');
assert.equal(geminiCli.routerProviderId, 'gemini-subscription');
assert.equal(geminiCli.routes.find(route => route.type === 'local-session')?.status, 'needs-setup');
assert.match(geminiCli.routes.find(route => route.type === 'local-session')?.userAction || '', /@google\/gemini-cli/i);

console.log('Provider access smoke checks passed.');
