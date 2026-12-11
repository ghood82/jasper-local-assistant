import { CLI_CHECKED_EVENT } from '../utils/setupCliConsent';
import { useOwnedConfirmation } from './Notifications';
import { confirmSetupCliCheck } from '../utils/setupCliConsent';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import {
  normalizeOpenAIRealtimeModel,
  normalizeOpenAIRealtimeReasoningEffort,
  persistOpenAIRealtimePreferences,
  selectedOpenAIRealtimeModel,
  selectedOpenAIRealtimeReasoningEffort,
  type OpenAIRealtimeModel,
  type OpenAIRealtimeReasoningEffort,
} from '../services/openAIRealtimePreferences';

type ProviderId = 'openai' | 'gemini' | 'elevenlabs';

type ProviderStatus = {
  id: ProviderId;
  label: string;
  configured: boolean;
  sourceLabel?: string;
  requiredFor?: string[];
  settings?: {
    voiceId?: string;
    spamCallerVoiceId?: string;
    voiceIdConfigured?: boolean;
    spamCallerVoiceIdConfigured?: boolean;
    baseUrl?: string;
    baseUrlConfigured?: boolean;
    textModel?: string;
    textModelConfigured?: boolean;
    imageModel?: string;
    imageModelConfigured?: boolean;
    realtimeModel?: string;
    realtimeModelConfigured?: boolean;
    realtimeReasoningEffort?: string;
    realtimeReasoningEffortConfigured?: boolean;
    compatibleRoutingConfigured?: boolean;
  };
};

type ProviderStatusResponse = {
  cliAuthAllowed?: boolean;
  store?: {
    label?: string;
    secure?: boolean;
  };
  providers?: ProviderStatus[];
  accessRegistry?: ProviderAccessRegistry;
};

type AiProviderSetupPanelProps = {
  onLog?: (message: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;
};

type ProviderAccessRoute = {
  id: string;
  type: 'api-key' | 'account' | 'local-session' | 'oauth-device' | 'compatible-api';
  label: string;
  actionLabel: string;
  supported: boolean;
  configured: boolean;
  installed?: boolean;
  signedIn?: boolean;
  status: 'ready' | 'available' | 'needs-setup' | 'not-supported-yet';
  userAction?: string;
  policyNote?: string;
};

type ProviderAccessRecord = {
  id: string;
  label: string;
  category: 'model-provider' | 'local-account-provider';
  helper: string;
  configured: boolean;
  installed?: boolean;
  signedIn?: boolean;
  statusChecked?: boolean;
  routes: ProviderAccessRoute[];
};

type ProviderAccessRegistry = {
  version: number;
  policyNote?: string;
  providers?: ProviderAccessRecord[];
  summary?: {
    total?: number;
    apiKeySupported?: number;
    accountSupported?: number;
    configured?: number;
    unsupportedAccountRoutes?: number;
    oauthDeviceRoutes?: number;
    openAiCompatibleRoutes?: number;
  };
};

const PROVIDERS: {
  id: ProviderId;
  label: string;
  keyLabel: string;
  placeholder: string;
  helper: string;
  keyHint: string;
  signupUrl: string;
  optional: boolean;
  tone: 'green' | 'blue' | 'teal';
}[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    keyLabel: 'OpenAI API key',
    placeholder: 'sk-...',
    helper: 'Realtime voice, image generation, meeting summaries, and specialist tools.',
    keyHint: 'Paste the full provider key. Key formats can vary.',
    signupUrl: 'https://platform.openai.com/api-keys',
    optional: false,
    tone: 'green',
  },
  {
    id: 'gemini',
    label: 'Gemini',
    keyLabel: 'Gemini API key',
    placeholder: 'AIza...',
    helper: 'Google Live voice, Gemini reasoning, vision, and call reply drafting.',
    keyHint: 'Paste the full provider key. Key formats can vary.',
    signupUrl: 'https://aistudio.google.com/apikey',
    optional: false,
    tone: 'blue',
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    keyLabel: 'ElevenLabs API key',
    placeholder: 'sk_...',
    helper: 'Optional: gives Jasper a premium custom voice. Everything works without it.',
    keyHint: 'Paste the whole key — it starts with sk_',
    signupUrl: 'https://elevenlabs.io/app/settings/api-keys',
    optional: true,
    tone: 'teal',
  },
];

const emptyKeys: Record<ProviderId, string> = {
  openai: '',
  gemini: '',
  elevenlabs: '',
};

/** Provider formats can change; only clearly malformed paste input blocks saving. */
export const validateProviderKey = (apiKey: string): string => /\s/.test(apiKey)
  ? 'That key contains spaces or line breaks. Paste only the key, with no extra characters.' : '';

const LOCAL_MODEL_PRESETS = [
  {
    id: 'ollama-llama',
    label: 'Llama with Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    textModel: 'llama3.1:8b',
    helper: 'Use Ollama local models through an OpenAI-compatible localhost endpoint.',
  },
  {
    id: 'lm-studio',
    label: 'LM Studio',
    baseUrl: 'http://127.0.0.1:1234/v1',
    textModel: 'local-model',
    helper: 'Use the LM Studio local server. Replace the model id with the loaded model name.',
  },
  {
    id: 'custom-local',
    label: 'Custom local endpoint',
    baseUrl: 'http://127.0.0.1:8080/v1',
    textModel: 'llama-local',
    helper: 'Use any local OpenAI-compatible server that exposes /v1 chat endpoints.',
  },
];

const badgeClass = (configured: boolean) => (
  configured
    ? 'jx-chip-green'
    : 'jx-chip-orange'
);

const toneDotClass = (tone: 'green' | 'blue' | 'teal') => (
  tone === 'green'
    ? 'bg-[var(--jx-green)]'
    : tone === 'teal'
      ? 'bg-[var(--jx-purple)]'
      : 'bg-[var(--jx-accent)]'
);

const routeBadgeClass = (route: ProviderAccessRoute) => {
  if (!route.supported) return '';
  if (route.status === 'ready') return 'jx-chip-green';
  if (route.status === 'available') return 'jx-chip-blue';
  return 'jx-chip-orange';
};

const routeStatusLabel = (route: ProviderAccessRoute) => {
  if (!route.supported) return 'Not supported yet';
  if (route.status === 'ready') return 'Ready';
  if (route.status === 'available') return 'Available';
  return 'Needs setup';
};

const accessProviderBadgeLabel = (provider: ProviderAccessRecord) => {
  if (provider.category !== 'local-account-provider') return provider.configured ? 'Ready' : 'Not ready';
  if (provider.signedIn || provider.configured) return 'Signed in';
  if (provider.installed) return provider.statusChecked === false ? 'Not checked / unavailable' : 'Sign in needed';
  return 'Install needed';
};

export const AiProviderSetupPanel: React.FC<AiProviderSetupPanelProps> = ({ onLog }) => {
  const { confirm: confirmDialog, perform: performConfirmedAction } = useOwnedConfirmation();
  const checkCli = () => confirmSetupCliCheck(message => confirmDialog({ title: 'Check CLI login', message, confirmLabel: 'Run check' }), performConfirmedAction);
  const [status, setStatus] = useState<ProviderStatusResponse>({});
  const [keys, setKeys] = useState<Record<ProviderId, string>>(emptyKeys);
  const [openAIBaseUrl, setOpenAIBaseUrl] = useState('');
  const openAIBaseUrlDirty = useRef(false);
  const openAITextModelDirty = useRef(false);
  const [openAITextModel, setOpenAITextModel] = useState('');
  const [openAIImageModel, setOpenAIImageModel] = useState('');
  const [openAIRealtimeModel, setOpenAIRealtimeModel] = useState<OpenAIRealtimeModel>(() => selectedOpenAIRealtimeModel());
  const [openAIRealtimeReasoningEffort, setOpenAIRealtimeReasoningEffort] = useState<OpenAIRealtimeReasoningEffort>(() => selectedOpenAIRealtimeReasoningEffort());
  const [elevenLabsVoiceId, setElevenLabsVoiceId] = useState('');
  const [elevenLabsSpamVoiceId, setElevenLabsSpamVoiceId] = useState('');
  // Voice IDs are sent only after the user edits them. An empty edit is sent
  // as a clear only when the field had shown a stored ID, so an untouched or
  // not-yet-loaded field can never wipe the IDs saved on this Mac.
  const elevenLabsFields = useRef({ voiceId: { dirty: false, loaded: '' }, spamCallerVoiceId: { dirty: false, loaded: '' } });
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(() => {
    try { return localStorage.getItem('jasper.connectAiAdvancedOpen') === '1'; } catch { return false; }
  });

  const refresh = useCallback(async () => {
    setBusy(current => current || 'refresh');
    setError('');
    try {
      const result = await executeLocalAgentAction('provider_credentials_status', {}, 15000);
      const nextStatus = {
        store: result.store,
        cliAuthAllowed: result.cliAuthAllowed === true,
        providers: Array.isArray(result.providers) ? result.providers : [],
        accessRegistry: result.accessRegistry,
      };
      setStatus(nextStatus);
      const openAI = nextStatus.providers.find(provider => provider.id === 'openai');
      if (!openAIBaseUrlDirty.current) setOpenAIBaseUrl(openAI?.settings?.baseUrl || '');
      if (!openAITextModelDirty.current && openAI?.settings?.textModel) setOpenAITextModel(openAI.settings.textModel);
      if (openAI?.settings?.imageModel) setOpenAIImageModel(openAI.settings.imageModel);
      if (openAI?.settings?.realtimeModel) setOpenAIRealtimeModel(normalizeOpenAIRealtimeModel(openAI.settings.realtimeModel));
      if (openAI?.settings?.realtimeReasoningEffort) setOpenAIRealtimeReasoningEffort(normalizeOpenAIRealtimeReasoningEffort(openAI.settings.realtimeReasoningEffort));
      const elevenLabs = nextStatus.providers.find(provider => provider.id === 'elevenlabs');
      for (const [field, setValue] of [['voiceId', setElevenLabsVoiceId], ['spamCallerVoiceId', setElevenLabsSpamVoiceId]] as const) {
        const state = elevenLabsFields.current[field];
        if (state.dirty) continue;
        state.loaded = elevenLabs?.settings?.[field] || '';
        setValue(state.loaded);
      }
    } catch (refreshError: any) {
      setError(refreshError?.message || 'Provider setup status is unavailable.');
    } finally {
      setBusy(current => (current === 'refresh' ? '' : current));
    }
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener(CLI_CHECKED_EVENT, refresh);
    return () => window.removeEventListener(CLI_CHECKED_EVENT, refresh);
  }, [refresh]);

  const providerById = useMemo(() => {
    const map = new Map<ProviderId, ProviderStatus>();
    for (const provider of status.providers || []) map.set(provider.id, provider);
    return map;
  }, [status.providers]);

  const saveProvider = async (providerId: ProviderId) => {
    const apiKey = keys[providerId].trim();
    const settings: Record<string, string> = providerId === 'openai'
      ? {
          baseUrl: openAIBaseUrl.trim(),
          textModel: openAITextModel.trim(),
          imageModel: openAIImageModel.trim(),
          realtimeModel: openAIRealtimeModel.trim(),
          realtimeReasoningEffort: openAIRealtimeReasoningEffort,
        }
      : {};
    if (providerId === 'elevenlabs') {
      for (const [field, value] of [['voiceId', elevenLabsVoiceId.trim()], ['spamCallerVoiceId', elevenLabsSpamVoiceId.trim()]] as const) {
        const state = elevenLabsFields.current[field];
        if (state.dirty && (value || state.loaded)) settings[field] = value;
      }
    }
    // An explicit clear ('') counts as a setting to save.
    if (!apiKey && !Object.keys(settings).length) {
      setError('Enter a key or supported provider setting before saving.');
      return;
    }
    const validationError = validateProviderKey(apiKey);
    if (validationError) {
      setError(validationError);
      return;
    }
    setBusy(`save:${providerId}`);
    setError('');
    setMessage('');
    try {
      const result = await executeLocalAgentAction('save_provider_credential', {
        provider: providerId,
        apiKey,
        settings,
      }, 20000);
      if (providerId === 'openai') { openAIBaseUrlDirty.current = false; openAITextModelDirty.current = false; }
      if (providerId === 'elevenlabs') elevenLabsFields.current.voiceId.dirty = elevenLabsFields.current.spamCallerVoiceId.dirty = false;
      if (providerId === 'openai') persistOpenAIRealtimePreferences(openAIRealtimeModel, openAIRealtimeReasoningEffort);
      setKeys(current => ({ ...current, [providerId]: '' }));
      setMessage(result.message || 'Provider setup saved locally.');
      onLog?.(`${providerId} provider setup saved locally.`, 'SYSTEM');
      await refresh();
    } catch (saveError: any) {
      setError(saveError?.message || 'Could not save provider setup.');
    } finally {
      setBusy('');
    }
  };

  const removeProvider = async (providerId: ProviderId) => {
    setBusy(`remove:${providerId}`);
    setError('');
    setMessage('');
    try {
      const result = await executeLocalAgentAction('delete_provider_credential', {
        provider: providerId,
        clearSettings: true,
      }, 20000);
      if (providerId === 'elevenlabs') {
        elevenLabsFields.current.voiceId.dirty = elevenLabsFields.current.spamCallerVoiceId.dirty = false;
        setElevenLabsVoiceId('');
        setElevenLabsSpamVoiceId('');
      }
      if (providerId === 'openai') {
        openAIBaseUrlDirty.current = false;
        openAITextModelDirty.current = false;
        setOpenAIBaseUrl('');
        setOpenAITextModel('');
        setOpenAIImageModel('');
        setOpenAIRealtimeModel('gpt-realtime-2.1');
        setOpenAIRealtimeReasoningEffort('low');
      }
      setMessage(result.message || 'Local provider setup removed.');
      onLog?.(`${providerId} provider setup removed locally.`, 'SYSTEM');
      await refresh();
    } catch (removeError: any) {
      setError(removeError?.message || 'Could not remove local provider setup.');
    } finally {
      setBusy('');
    }
  };

  const storeLabel = status.store?.label || 'local secure storage';
  const accessProviders = Array.isArray(status.accessRegistry?.providers) ? status.accessRegistry.providers : [];

  return (
    <section className="jx jx-card overflow-hidden">
      <div className="px-5 pb-4 pt-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <div className="jx-title">Connect AI</div>
            <div className="jx-caption mt-1">
              Use a signed-in CLI in AI Models for answers without an API key. Add an OpenAI or Gemini key here for streaming voice. ElevenLabs is optional.
            </div>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={busy === 'refresh'}
            className="jx-button jx-button-secondary shrink-0 self-start max-sm:!min-h-11"
          >
            {busy === 'refresh' ? 'Checking' : 'Refresh'}
          </button>
        </div>
        <div className="mt-3 flex items-center gap-2 rounded-[10px] bg-[var(--jx-fill)] px-3 py-2 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
          Your key is stored only on this Mac ({storeLabel}) and never shared.
        </div>
      </div>

      {(message || error) && (
        <div className="space-y-2 px-5 pb-4" aria-live="polite">
          {message && <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-green)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">{message}</div>}
          {error && <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-red)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">{error}</div>}
        </div>
      )}

      <div className="mx-5 mb-5 divide-y-[0.5px] divide-[color:var(--jx-separator)] overflow-hidden rounded-[14px] bg-[var(--jx-fill)]">
        {PROVIDERS.map(provider => {
          const current = providerById.get(provider.id);
          const configured = Boolean(current?.configured);
          const saving = busy === `save:${provider.id}`;
          const removing = busy === `remove:${provider.id}`;
          return (
            <div key={provider.id} className="grid gap-4 px-4 py-4 lg:grid-cols-[minmax(0,1fr)_minmax(260px,360px)]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span aria-hidden="true" className={`h-2.5 w-2.5 rounded-full ${toneDotClass(provider.tone)}`} />
                  <h3 className="jx-headline">{provider.label}</h3>
                  <span className={`jx-chip !text-[12px] ${configured ? badgeClass(true) : provider.optional ? '' : badgeClass(false)}`}>
                    {configured ? 'Connected' : provider.optional ? 'Optional' : 'Not connected'}
                  </span>
                </div>
                <p className="mt-1 text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">{provider.helper}</p>
                {!configured && (
                  <button
                    type="button"
                    onClick={() => window.open(provider.signupUrl, '_blank', 'noopener')}
                    className="mt-2 inline-flex items-center gap-1 rounded-full py-1 text-[13px] font-medium text-[color:var(--jx-accent)] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-11"
                  >
                    Get your {provider.label} key →
                  </button>
                )}
                <div className="mt-1 text-[12px] text-[color:var(--jx-label-tertiary)]">
                  Source: {current?.sourceLabel || 'not configured'}
                </div>
              </div>

              <div className="space-y-3">
                <label className="block">
                  <span className="text-[13px] font-medium text-[color:var(--jx-label)]">{provider.keyLabel}</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={keys[provider.id]}
                    onChange={event => setKeys(current => ({ ...current, [provider.id]: event.target.value }))}
                    placeholder={configured ? 'Leave blank to keep existing key' : provider.placeholder}
                    className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                  />
                  {!configured && (
                    <span className="mt-1 block text-[12px] text-[color:var(--jx-label-tertiary)]">{provider.keyHint}</span>
                  )}
                </label>

                {provider.id === 'openai' && (
                  <details
                    className="rounded-[12px] bg-[var(--jx-surface-solid)] p-3"
                    open={advancedOpen}
                    onToggle={event => {
                      const isOpen = (event.target as HTMLDetailsElement).open;
                      setAdvancedOpen(isOpen);
                      try { localStorage.setItem('jasper.connectAiAdvancedOpen', isOpen ? '1' : '0'); } catch {}
                    }}
                  >
                    <summary className="cursor-pointer rounded-[6px] text-[13px] font-medium text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]">
                      Advanced — local models (Ollama, LM Studio, custom)
                    </summary>
                    <p className="mt-1 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
                      Use these presets for Llama/Ollama, LM Studio, or another local OpenAI-compatible endpoint. Cloud OpenAI remains the default when base URL is blank.
                      Connect user-owned AI access before model-backed Jasper features run. Existing environment variables still work for advanced users.
                      Jasper does not include a shared model account, and it does not automate consumer AI web sessions for model access.
                      OpenAI-compatible base URL + key + model routing is available for endpoints that implement the APIs Jasper calls.
                      When multiple providers are connected, Jasper routes each workflow through its selected provider.
                    </p>
                    <div className="mt-3 grid gap-2">
                      {LOCAL_MODEL_PRESETS.map(preset => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            openAIBaseUrlDirty.current = true;
                            openAITextModelDirty.current = true;
                            setOpenAIBaseUrl(preset.baseUrl);
                            setOpenAITextModel(preset.textModel);
                          }}
                          className="rounded-[10px] bg-[var(--jx-fill)] px-3 py-2 text-left transition-colors hover:bg-[var(--jx-accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
                        >
                          <span className="block text-[13px] font-semibold text-[color:var(--jx-label)]">{preset.label}</span>
                          <span className="mt-0.5 block text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">{preset.helper}</span>
                        </button>
                      ))}
                    </div>
                    <div className="mt-3 grid gap-3">
                      <label className="block">
                        <span title="For developers running AI locally (Ollama, LM Studio). Leave blank to use cloud OpenAI." className="text-[13px] font-medium text-[color:var(--jx-label)]">Base URL</span>
                        <input
                          type="url"
                          value={openAIBaseUrl}
                          onChange={event => { openAIBaseUrlDirty.current = true; setOpenAIBaseUrl(event.target.value); }}
                          placeholder="http://127.0.0.1:11434/v1"
                          className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                        />
                      </label>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block">
                          <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Text Model</span>
                          <input
                            type="text"
                            value={openAITextModel}
                            onChange={event => { openAITextModelDirty.current = true; setOpenAITextModel(event.target.value); }}
                            placeholder="llama3.1:8b"
                            className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                          />
                        </label>
                        <label className="block">
                          <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Image Model</span>
                          <input
                            type="text"
                            value={openAIImageModel}
                            onChange={event => setOpenAIImageModel(event.target.value)}
                            placeholder="optional"
                            className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                          />
                        </label>
                      </div>
                    </div>
                  </details>
                )}

                {provider.id === 'openai' && (
                  <div className="rounded-[12px] bg-[var(--jx-surface-solid)] p-3">
                    <div className="text-[13px] font-semibold text-[color:var(--jx-label)]">Realtime voice</div>
                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Model</span>
                        <select
                          value={openAIRealtimeModel}
                          onChange={event => setOpenAIRealtimeModel(normalizeOpenAIRealtimeModel(event.target.value))}
                          className="jx-select mt-1.5 !min-h-11 !bg-[var(--jx-surface-solid)] !text-[14px]"
                        >
                          <option value="gpt-realtime-2.1">GPT-Realtime-2.1 (default)</option>
                          <option value="gpt-realtime-2">GPT-Realtime-2 (rollback)</option>
                        </select>
                      </label>
                      <label className="block">
                        <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Reasoning effort</span>
                        <select
                          value={openAIRealtimeReasoningEffort}
                          onChange={event => setOpenAIRealtimeReasoningEffort(normalizeOpenAIRealtimeReasoningEffort(event.target.value))}
                          className="jx-select mt-1.5 !min-h-11 !bg-[var(--jx-surface-solid)] !text-[14px]"
                        >
                          <option value="minimal">Minimal — fastest</option>
                          <option value="low">Low — Jasper default</option>
                          <option value="medium">Medium — more deliberate</option>
                          <option value="high">High — complex tasks</option>
                          <option value="xhigh">XHigh — maximum reasoning</option>
                        </select>
                      </label>
                    </div>
                    {['medium', 'high', 'xhigh'].includes(openAIRealtimeReasoningEffort) && (
                      <p role="status" className="mt-3 rounded-[8px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] px-2.5 py-1.5 text-[12px] leading-5 text-[color:var(--jx-label)]">
                        This level can increase voice latency and cost. The change applies to new conversations.
                      </p>
                    )}
                    <p className="mt-2 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
                      Wake-only and transcription-only listening always use Minimal. Jasper never switches to the rollback model silently.
                    </p>
                  </div>
                )}

                {provider.id === 'elevenlabs' && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span title="The voice Jasper speaks with. Find IDs in your ElevenLabs voice library." className="text-[13px] font-medium text-[color:var(--jx-label)]">Voice ID</span>
                      <input
                        type="text"
                        value={elevenLabsVoiceId}
                        onChange={event => { elevenLabsFields.current.voiceId.dirty = true; setElevenLabsVoiceId(event.target.value); }}
                        placeholder="ElevenLabs voice ID"
                        className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Spam Voice ID</span>
                      <input
                        type="text"
                        value={elevenLabsSpamVoiceId}
                        onChange={event => { elevenLabsFields.current.spamCallerVoiceId.dirty = true; setElevenLabsSpamVoiceId(event.target.value); }}
                        placeholder="Optional"
                        className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                      />
                    </label>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => saveProvider(provider.id)}
                    disabled={saving || removing}
                    className="jx-button max-sm:!min-h-11"
                  >
                    {saving ? 'Saving' : 'Save'}
                  </button>
                  <button
                    type="button"
                    onClick={() => removeProvider(provider.id)}
                    disabled={saving || removing || !configured}
                    className="jx-button jx-button-danger max-sm:!min-h-11"
                  >
                    {removing ? 'Removing' : 'Remove local'}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {accessProviders.length > 0 && (
        <div className="border-t-[0.5px] border-[color:var(--jx-separator)] px-5 py-5">
          <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <div className="jx-headline">Provider Access Routes</div>
              <div className="mt-1 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
                Check which API keys, local CLI logins, and OpenAI-compatible endpoints are available. Choose a login in AI Models to use it for answers, vision, and summaries. Streaming cloud voice and picture generation require their own provider access.
              </div>
            </div>
            {status.accessRegistry?.summary && (
              <div className="jx-chip !text-[12px] shrink-0 tabular-nums">
                {status.accessRegistry.summary.configured || 0}/{status.accessRegistry.summary.total || accessProviders.length} ready
              </div>
            )}
          </div>
          <button type="button" className="jx-button jx-button-secondary mt-3 max-sm:!min-h-11" disabled={Boolean(busy) || !status.cliAuthAllowed} onClick={async () => {
            setBusy('cli-auth'); setError('');
            try {
              const result = await checkCli();
              setMessage(result.message);
              await refresh();
            } catch (checkError: any) { setError(checkError?.message || 'CLI login check unavailable.'); }
            finally { setBusy(''); }
          }}>Check CLI login</button>
          <p className="jx-caption mt-1.5">Ordinary refresh never runs these CLIs. Checks are blocked while the kill switch is on.</p>
          <div className="mt-4 grid gap-3 lg:grid-cols-2">
            {accessProviders.map(provider => (
              <div key={provider.id} className="rounded-[14px] bg-[var(--jx-fill)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[color:var(--jx-label)]">{provider.label}</div>
                    <div className="mt-1 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">{provider.helper}</div>
                  </div>
                  <span className={`jx-chip !text-[12px] ${badgeClass(provider.configured)}`}>
                    {accessProviderBadgeLabel(provider)}
                  </span>
                </div>
                <div className="mt-3 space-y-2">
                  {provider.routes.map(route => (
                    <div key={route.id} className="rounded-[10px] bg-[var(--jx-surface-solid)] px-3 py-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[12px] font-semibold text-[color:var(--jx-label)]">{route.label}</div>
                        <span className={`jx-chip !text-[12px] ${routeBadgeClass(route)}`}>
                          {routeStatusLabel(route)}
                        </span>
                      </div>
                      <div className="mt-1 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">{route.userAction}</div>
                      {route.policyNote && (
                        <div className="mt-1 text-[12px] leading-5 text-[color:var(--jx-label-tertiary)]">{route.policyNote}</div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {status.accessRegistry?.policyNote && (
            <div className="mt-3 rounded-[10px] bg-[var(--jx-fill)] px-3 py-2 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
              {status.accessRegistry.policyNote}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
