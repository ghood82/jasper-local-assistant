const MODEL_PROVIDER_POLICY_NOTE = 'Jasper does not scrape consumer browser sessions or automate personal AI web accounts for model access.';
const OAUTH_DEVICE_SETUP_NOTE = 'OAuth/device-code login is a planned account route. Jasper does not yet exchange OpenAI/Codex auth codes or store OpenAI account refresh tokens for model access.';
const OPENAI_COMPATIBLE_SETUP_NOTE = 'OpenAI-compatible routing is available for advanced users as base URL + API key + model. Localhost HTTP is allowed for local model servers such as Ollama and LM Studio. Each provider must implement the OpenAI endpoints used by the selected Jasper feature.';

const API_KEY_PROVIDER_ROUTES = {
  openai: {
    label: 'OpenAI',
    helper: 'OpenAI Realtime voice, images, meeting summaries, and specialist tools.',
    apiKeyLabel: 'OpenAI API key',
    accountNote: 'OpenAI browser-account sign-in is not used; use your local Codex CLI login or an OpenAI API key.',
  },
  gemini: {
    label: 'Gemini',
    helper: 'Google Live voice, Gemini reasoning, vision, and call reply drafting.',
    apiKeyLabel: 'Gemini API key',
    accountNote: 'Google browser-account sign-in is not scraped; use your local Gemini CLI login or a Gemini API key.',
  },
  elevenlabs: {
    label: 'ElevenLabs',
    helper: 'Optional custom voice output for hybrid voice modes.',
    apiKeyLabel: 'ElevenLabs API key',
    accountNote: 'ElevenLabs account sign-in is not used for API-backed Jasper voice in this alpha.',
  },
};

const LOCAL_ACCOUNT_PROVIDER_ROUTES = [
  {
    id: 'codex-cli',
    label: 'Codex CLI',
    command: 'codex',
    routerProviderId: 'chatgpt-subscription',
    helper: 'Uses your signed-in OpenAI Codex CLI for Jasper quick answers, vision, summaries, memory, Work Brain, Mac voice, and code projects.',
    actionLabel: 'Use local Codex session',
    installAction: 'Install Codex CLI 0.174.0, then run `codex login` with your ChatGPT plan.',
    signInAction: 'Codex CLI is installed. Run `codex login` and then choose Check CLI login in Model Access.',
    unavailableAction: 'Codex CLI is installed, but sign-in is not checked or the check is unavailable. Run `codex login status` or `codex login`, then choose Check CLI login.',
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    command: 'claude',
    routerProviderId: 'claude-subscription',
    helper: 'Uses your signed-in Claude Code CLI for Jasper quick answers, vision, summaries, memory, Work Brain, Mac voice, and code review/repair.',
    actionLabel: 'Use local Claude session',
    installAction: 'Install Claude Code, then run `claude auth login`.',
    signInAction: 'Claude Code is installed. Run `claude auth login` and then choose Check CLI login in Model Access.',
    unavailableAction: 'Claude Code is installed, but sign-in is not checked or the check is unavailable. Run `claude auth status` or `claude auth login`, then choose Check CLI login.',
  },
  {
    id: 'gemini-cli',
    label: 'Gemini CLI (Code Assist)',
    command: 'gemini',
    routerProviderId: 'gemini-subscription',
    helper: 'Uses an eligible Google Code Assist Standard or Enterprise login in Gemini CLI for Jasper quick answers, vision, summaries, memory, Work Brain, and Mac voice.',
    actionLabel: 'Use local Gemini session',
    installAction: 'Install a supported Gemini CLI (`npm i -g @google/gemini-cli@0.72.1`) and sign in with an eligible Code Assist Standard or Enterprise account.',
    signInAction: 'Gemini CLI is installed. Run `gemini` in Terminal to sign in with Google, then choose Check CLI login.',
    unavailableAction: 'Gemini CLI is installed, but sign-in is not checked yet. Run `gemini` to confirm your Google login, then choose Check CLI login.',
  },
];

function providerStatus(providerStatuses, providerId) {
  return providerStatuses.find(provider => provider.id === providerId) || {};
}

function apiKeyProviderRecord(providerId, definition, provider = {}) {
  const configured = Boolean(provider.configured);
  const settings = provider.settings || {};
  const routes = [
    {
      id: `${providerId}:api-key`,
      type: 'api-key',
      label: 'Add API key',
      actionLabel: definition.apiKeyLabel,
      supported: true,
      configured,
      status: configured ? 'ready' : 'needs-setup',
      userAction: 'Paste a user-owned provider API key in Settings > Model Access.',
      policyNote: 'The key stays local to this Mac and should not be bundled into the app.',
    },
    {
      id: `${providerId}:account`,
      type: 'account',
      label: 'Connect account',
      actionLabel: 'Connect account',
      supported: false,
      configured: false,
      status: 'not-supported-yet',
      userAction: 'Use a local CLI login or API-key setup for this provider.',
      policyNote: `${definition.accountNote} ${MODEL_PROVIDER_POLICY_NOTE}`,
    },
  ];

  if (providerId === 'openai') {
    const compatibleConfigured = Boolean(settings.compatibleRoutingConfigured);
    routes.push(
      {
        id: 'openai:oauth-device',
        type: 'oauth-device',
        label: 'OAuth / device-code login',
        actionLabel: 'Connect OpenAI or Codex account',
        supported: false,
        configured: false,
        status: 'not-supported-yet',
        userAction: 'Use your Codex CLI login or an OpenAI API key in this alpha.',
        policyNote: `${OAUTH_DEVICE_SETUP_NOTE} Reusing your local Codex CLI session is already supported.`,
      },
      {
        id: 'openai:compatible-api',
        type: 'compatible-api',
        label: 'OpenAI-compatible endpoint',
        actionLabel: 'Add base URL + key + model',
        supported: true,
        configured: compatibleConfigured,
        status: compatibleConfigured ? 'ready' : 'needs-setup',
        userAction: compatibleConfigured
          ? 'Compatible endpoint and model settings are saved locally.'
          : 'Save an API key or local endpoint plus a text model in Settings > Model Access.',
        policyNote: OPENAI_COMPATIBLE_SETUP_NOTE,
      },
    );
  }

  return {
    id: providerId,
    label: definition.label,
    category: 'model-provider',
    helper: definition.helper,
    configured,
    routes,
  };
}

async function localAccountProviderRecord(definition, { commandExists, localAccountStatuses }) {
  const rawStatus = localAccountStatuses[definition.id] || localAccountStatuses[definition.command] || {};
  const statusKnown = Object.prototype.hasOwnProperty.call(localAccountStatuses, definition.id)
    || Object.prototype.hasOwnProperty.call(localAccountStatuses, definition.command);
  const commandAvailable = statusKnown
    ? Boolean(rawStatus.installed || rawStatus.commandAvailable || rawStatus.commandDetected)
    : await commandExists(definition.command).catch(() => false);
  const signedIn = Boolean(rawStatus.signedIn || rawStatus.authenticated || rawStatus.ready);
  const statusUnavailable = Boolean(rawStatus.statusUnavailable || rawStatus.statusChecked === false);
  const configured = commandAvailable && signedIn;

  return {
    id: definition.id,
    label: definition.label,
    category: 'local-account-provider',
    routerProviderId: definition.routerProviderId,
    helper: definition.helper,
    configured,
    installed: commandAvailable,
    signedIn,
    statusChecked: statusKnown && !statusUnavailable,
    routes: [
      {
        id: `${definition.id}:local-session`,
        type: 'local-session',
        label: 'First-party CLI credential reuse',
        actionLabel: definition.actionLabel,
        supported: true,
        configured,
        installed: commandAvailable,
        signedIn,
        status: configured ? 'available' : 'needs-setup',
        userAction: configured
          ? 'Local login detected. Jasper can use this route for answers, vision, and summaries.'
          : commandAvailable
            ? statusUnavailable
              ? definition.unavailableAction
              : definition.signInAction
            : definition.installAction,
        policyNote: `${definition.label} uses your signed-in local CLI session in a tool-free mode for Jasper features. Cloud Realtime/Live streaming voice and picture making still require an OpenAI or Gemini API key. ${MODEL_PROVIDER_POLICY_NOTE}`,
      },
      {
        id: `${definition.id}:api-key`,
        type: 'api-key',
        label: 'Add API key',
        actionLabel: 'Add API key',
        supported: false,
        configured: false,
        status: 'not-supported-yet',
        userAction: 'Use the provider-supported local CLI/session route for this provider.',
        policyNote: `${definition.label} uses its own CLI sign-in rather than a separate Jasper key.`,
      },
    ],
  };
}

export async function buildProviderAccessRegistry({
  providerStatuses = [],
  commandExists = async () => false,
  localAccountStatuses = {},
} = {}) {
  const apiKeyProviders = Object.entries(API_KEY_PROVIDER_ROUTES).map(([providerId, definition]) => (
    apiKeyProviderRecord(providerId, definition, providerStatus(providerStatuses, providerId))
  ));
  const localProviders = [];
  for (const definition of LOCAL_ACCOUNT_PROVIDER_ROUTES) {
    localProviders.push(await localAccountProviderRecord(definition, { commandExists, localAccountStatuses }));
  }

  const providers = [...apiKeyProviders, ...localProviders];
  return {
    version: 1,
    policyNote: MODEL_PROVIDER_POLICY_NOTE,
    providers,
    summary: {
      total: providers.length,
      apiKeySupported: providers.filter(provider => provider.routes.some(route => route.type === 'api-key' && route.supported)).length,
      accountSupported: providers.filter(provider => provider.routes.some(route => ['account', 'local-session'].includes(route.type) && route.supported)).length,
      configured: providers.filter(provider => provider.configured).length,
      unsupportedAccountRoutes: providers.flatMap(provider => provider.routes).filter(route => route.type === 'account' && !route.supported).length,
      oauthDeviceRoutes: providers.flatMap(provider => provider.routes).filter(route => route.type === 'oauth-device').length,
      openAiCompatibleRoutes: providers.flatMap(provider => provider.routes).filter(route => route.type === 'compatible-api').length,
    },
  };
}
