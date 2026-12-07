const MODEL_PROVIDER_POLICY_NOTE = 'Jasper does not scrape consumer browser sessions or automate personal AI web accounts for model access.';
const OAUTH_DEVICE_SETUP_NOTE = 'OAuth/device-code login is a planned account route. Jasper does not yet exchange OpenAI/Codex auth codes or store OpenAI account refresh tokens for model access.';
const OPENAI_COMPATIBLE_SETUP_NOTE = 'OpenAI-compatible routing is available for advanced users as base URL + API key + model. Localhost HTTP is allowed for local model servers such as Ollama and LM Studio. Each provider must implement the OpenAI endpoints used by the selected Jasper feature.';

const API_KEY_PROVIDER_ROUTES = {
  openai: {
    label: 'OpenAI',
    helper: 'OpenAI Realtime voice, images, meeting summaries, and specialist tools.',
    apiKeyLabel: 'OpenAI API key',
    accountNote: 'OpenAI account sign-in is listed as a planned route, but it is not used for API-backed Jasper features in this alpha.',
  },
  gemini: {
    label: 'Gemini',
    helper: 'Google Live voice, Gemini reasoning, vision, and call reply drafting.',
    apiKeyLabel: 'Gemini API key',
    accountNote: 'Gemini account sign-in is not used for API-backed Jasper features in this alpha.',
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
    helper: 'Uses the user-signed-in local Codex CLI for code-project workflows when available.',
    actionLabel: 'Use local Codex session',
    setupNote: 'Install and sign in to Codex CLI outside Jasper, then rerun provider status.',
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    command: 'claude',
    helper: 'Uses the user-signed-in local Claude Code CLI for code-project review or repair workflows when available.',
    actionLabel: 'Use local Claude session',
    setupNote: 'Install and sign in to Claude Code outside Jasper, then rerun provider status.',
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
      userAction: 'Use API-key setup for this provider in the alpha.',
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
        userAction: 'Use API-key setup for OpenAI model access in this alpha.',
        policyNote: `${OAUTH_DEVICE_SETUP_NOTE} This is different from reusing a local Codex CLI session for code workflows.`,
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
  const installAction = definition.command === 'codex'
    ? 'Install Codex CLI, then run `codex login`.'
    : 'Install Claude Code, then run `claude auth login`.';
  const signInAction = definition.command === 'codex'
    ? 'Codex CLI is installed. Run `codex login` and then choose Check CLI login in Model Access.'
    : 'Claude Code is installed. Run `claude auth login` and then choose Check CLI login in Model Access.';
  const unavailableAction = definition.command === 'codex'
    ? 'Codex CLI is installed, but sign-in is not checked or the check is unavailable. Run `codex login status` or `codex login`, then choose Check CLI login.'
    : 'Claude Code is installed, but sign-in is not checked or the check is unavailable. Run `claude auth status` or `claude auth login`, then choose Check CLI login.';

  return {
    id: definition.id,
    label: definition.label,
    category: 'local-account-provider',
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
          ? 'Signed-in local CLI detected. Jasper can route code-project, review, and repair workflows through this provider when that workflow is selected.'
          : commandAvailable
            ? statusUnavailable
              ? unavailableAction
              : signInAction
            : installAction,
        policyNote: `${definition.label} uses the provider-supported local CLI/session for coding workflows only. It does not replace the required Jasper model API key. ${MODEL_PROVIDER_POLICY_NOTE}`,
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
        policyNote: `${definition.label} API-key setup is not exposed in Jasper alpha.`,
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
