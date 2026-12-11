import { CLI_CHECKED_EVENT } from '../utils/setupCliConsent';
import React, { useCallback, useEffect, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { friendlyAgentError } from '../utils/macControl';
import { playEarcon } from '../utils/earcons';
import { applyVerifiedCliPreset, confirmSetupCliCheck, type VoiceAccess } from '../utils/setupCliConsent';
import { useOwnedConfirmation } from './Notifications';
import { MakingPicturesSettings } from './MakingPicturesSettings';

type Provider = {
  id: string;
  label: string;
  defaultModel: string;
  suggestions: string[];
  vision: boolean;
  local: boolean;
  configured: boolean;
  keyProvider: string | null;
};

type Route = { provider: string; model: string; baseUrl?: string };

type Component = {
  id: string;
  label: string;
  description: string;
  default: string;
  needsVision: boolean;
  route: Route | null;
  routeUnavailableReason?: string;
};

type Status = { providers: Provider[]; components: Component[] };

// Keys for OpenAI, Gemini, and ElevenLabs live in Model Access above; these are
// the extra providers the router adds.
const KEY_PROVIDERS = [
  { id: 'anthropic', label: 'Claude (Anthropic)', placeholder: 'sk-ant-…', url: 'https://console.anthropic.com/settings/keys' },
  { id: 'openrouter', label: 'OpenRouter', placeholder: 'sk-or-…', url: 'https://openrouter.ai/keys' },
  { id: 'groq', label: 'Groq', placeholder: 'gsk_…', url: 'https://console.groq.com/keys' },
  { id: 'openai_compatible', label: 'Custom endpoint key (optional)', placeholder: 'Key for your custom endpoint', url: '' },
];

const CLI_QUICK_PRESETS = [
  { id: 'claude-subscription', label: 'Use Claude CLI for all', hint: 'Uses `claude auth login`' },
  { id: 'chatgpt-subscription', label: 'Use OpenAI Codex CLI for all', hint: 'Codex CLI 0.174.0 with a ChatGPT login. Use the default model or gpt-6.2-sol.' },
  { id: 'gemini-subscription', label: 'Use Google Gemini CLI for all', hint: 'Gemini CLI 0.72.1 or a later 0.72 patch with Code Assist Standard or Enterprise' },
];

const cleanError = friendlyAgentError;

// Older helpers (or anything unexpected) may answer without these lists; never
// let a bad reply take down the Settings screen.
function normalizeStatus(raw: any): Status | null {
  if (!raw || !Array.isArray(raw.components) || !Array.isArray(raw.providers)) return null;
  return {
    providers: raw.providers
      .filter((provider: any) => provider && typeof provider.id === 'string')
      .map((provider: any) => ({ ...provider, label: String(provider.label || provider.id), suggestions: Array.isArray(provider.suggestions) ? provider.suggestions : [] })),
    components: raw.components.filter((component: any) => component && typeof component.id === 'string'),
  };
}

const OUTDATED_HELPER = 'Update or restart the Jasper helper to choose AI models.';

export function AiModelsPanel({ onUseCliVoice }: { onUseCliVoice: (access: VoiceAccess) => Promise<string> }) {
  const { confirm, perform } = useOwnedConfirmation();
  const checkCli = () => confirmSetupCliCheck(message => confirm({ title: 'Check CLI login', message, confirmLabel: 'Run check' }), perform);
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState('');
  const [drafts, setDrafts] = useState<Record<string, Route>>({});
  const [notes, setNotes] = useState<Record<string, { tone: 'green' | 'orange' | 'blue'; text: string }>>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string>('');

  const load = useCallback(async () => {
    try {
      const next = normalizeStatus(await executeLocalAgentAction('model_routes_status', {}));
      if (!next) {
        setStatus(null);
        setLoadError(OUTDATED_HELPER);
        return;
      }
      setStatus(next);
      setLoadError('');
      const nextDrafts: Record<string, Route> = {};
      for (const component of next.components) {
        nextDrafts[component.id] = component.route || { provider: 'default', model: '' };
      }
      setDrafts(nextDrafts);
    } catch (error) {
      setLoadError(cleanError(error));
    }
  }, []);

  useEffect(() => { void load(); window.addEventListener(CLI_CHECKED_EVENT, load); return () => window.removeEventListener(CLI_CHECKED_EVENT, load); }, [load]);

  const providerById = (id: string) => status?.providers.find(provider => provider.id === id);

  const save = async (componentId: string, route: Route) => {
    setBusy(componentId);
    try {
      const next = normalizeStatus(await executeLocalAgentAction('save_model_routes', { component: componentId, route }, undefined, { dashboard: true }));
      if (!next) throw new Error(OUTDATED_HELPER);
      setStatus(next);
      setNotes(current => ({ ...current, [componentId]: { tone: 'green', text: route.provider === 'default' ? 'Using Jasper’s default.' : 'Saved.' } }));
      playEarcon('success', 0.04);
    } catch (error) {
      setNotes(current => ({ ...current, [componentId]: { tone: 'orange', text: cleanError(error) } }));
      playEarcon('attention', 0.05);
    } finally {
      setBusy('');
    }
  };

  const applyAll = async (providerId: string) => {
    setBusy(`all-${providerId}`);
    try {
      const definition = providerById(providerId);
      let raw;
      if (providerId === 'default') {
        raw = await executeLocalAgentAction('save_model_routes', {
          allComponents: true, route: { provider: 'default' },
        }, undefined, { dashboard: true });
      } else {
        const applied = await applyVerifiedCliPreset(providerId, checkCli);
        if (!applied) return;
        raw = applied.saved;
        await onUseCliVoice(applied.voiceAccess);
      }
      const next = normalizeStatus(raw);
      if (!next) throw new Error(OUTDATED_HELPER);
      setStatus(next);
      const nextDrafts: Record<string, Route> = {};
      for (const component of next.components) {
        nextDrafts[component.id] = component.route || { provider: 'default', model: '' };
      }
      setDrafts(nextDrafts);
      setNotes({ __all__: { tone: 'green', text: providerId === 'default' ? 'All features reset to Jasper defaults.' : `${definition?.label || providerId} applied to all seven model routes.` } });
      playEarcon('success', 0.04);
    } catch (error) {
      setNotes({ __all__: { tone: 'orange', text: cleanError(error) } });
      playEarcon('attention', 0.05);
    } finally {
      setBusy('');
    }
  };

  const test = async (componentId: string) => {
    setBusy(componentId);
    setNotes(current => ({ ...current, [componentId]: { tone: 'blue', text: 'Testing…' } }));
    try {
      const result = await executeLocalAgentAction('test_model_route', { route: drafts[componentId] }, undefined, { dashboard: true });
      setNotes(current => ({ ...current, [componentId]: { tone: 'green', text: `${result.message} “${String(result.reply || '').slice(0, 60)}”` } }));
      playEarcon('success', 0.04);
    } catch (error) {
      setNotes(current => ({ ...current, [componentId]: { tone: 'orange', text: cleanError(error) } }));
      playEarcon('attention', 0.05);
    } finally {
      setBusy('');
    }
  };

  const saveKey = async (providerId: string) => {
    const apiKey = String(keys[providerId] || '').trim();
    if (!apiKey) return;
    setBusy(`key-${providerId}`);
    try {
      await executeLocalAgentAction('save_provider_credential', { provider: providerId, apiKey });
      setKeys(current => ({ ...current, [providerId]: '' }));
      setNotes(current => ({ ...current, [`key-${providerId}`]: { tone: 'green', text: 'Saved on this Mac.' } }));
      playEarcon('success', 0.04);
      await load();
    } catch (error) {
      setNotes(current => ({ ...current, [`key-${providerId}`]: { tone: 'orange', text: cleanError(error) } }));
    } finally {
      setBusy('');
    }
  };

  const updateDraft = (componentId: string, patch: Partial<Route>) => {
    setDrafts(current => ({ ...current, [componentId]: { ...(current[componentId] || { provider: 'default', model: '' }), ...patch } }));
  };

  return (
    <section id="ai-models" className="jx jx-card overflow-hidden" aria-labelledby="ai-models-title">
      <header className="px-5 pb-3 pt-5">
        <h2 id="ai-models-title" className="jx-title">AI Models</h2>
        <p className="jx-caption mt-1">
          Pick any AI for each part of Jasper — Claude, OpenAI, Gemini, OpenRouter, Groq, or a model running on this Mac with Ollama or LM Studio.
          Leave a part on “Jasper default” to keep things as they are. Live voice is chosen under Voice.
        </p>
      </header>

      {!status && !loadError && (
        <p role="status" className="jx-caption mx-5 mb-5 animate-pulse">Loading your AI models…</p>
      )}

      {loadError && (
        <div className="mx-5 mb-4 rounded-[12px] px-4 py-3 jx-body" style={{ background: 'color-mix(in srgb, var(--jx-orange) 14%, transparent)' }}>
          {loadError}
          <button type="button" className="jx-button jx-button-secondary ml-3" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {status && (
        <>
          <div className="mx-5 mb-4 rounded-[14px] p-4" style={{ background: 'var(--jx-fill)' }}>
            <div className="jx-headline">Use one login for all model routes</div>
            <p className="jx-caption mt-0.5">
              Choose Claude Code, Codex, or Gemini CLI with a Code Assist Standard or Enterprise account. Jasper checks the login before applying it to answers, vision, notes, and the other model routes.
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {CLI_QUICK_PRESETS.map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  className="jx-button jx-button-secondary"
                  disabled={Boolean(busy)}
                  title={preset.hint}
                  onClick={() => void applyAll(preset.id)}
                >
                  {busy === `all-${preset.id}` ? 'Applying…' : preset.label}
                </button>
              ))}
              <button
                type="button"
                className="jx-button jx-button-secondary"
                disabled={Boolean(busy)}
                onClick={() => void applyAll('default')}
              >
                Reset all to defaults
              </button>
            </div>
            {notes.__all__ && (
              <div className="mt-2">
                <span role="status" className={`jx-chip jx-chip-${notes.__all__.tone}`} style={{ whiteSpace: 'normal' }}>{notes.__all__.text}</span>
              </div>
            )}
          </div>

          <div className="mx-5 mb-5 overflow-hidden rounded-[14px]" style={{ background: 'var(--jx-fill)' }}>
            {status.components.map(component => {
              const draft = drafts[component.id] || { provider: 'default', model: '' };
              const provider = providerById(draft.provider);
              const note = notes[component.id];
              const listId = `ai-models-${component.id}-suggestions`;
              const visionWarning = component.needsVision && provider && !provider.vision;
              return (
                <div key={component.id} className="jx-row flex-wrap" style={{ alignItems: 'flex-start' }}>
                  <div className="min-w-[180px] flex-1">
                    <div className="jx-headline">{component.label}</div>
                    <div className="jx-caption">{component.description}</div>
                    <div className="jx-caption mt-0.5" style={{ color: 'var(--jx-label-tertiary)' }}>Default: {component.default}</div>
                  </div>
                  <div className="flex w-full flex-col gap-2 sm:w-[320px]">
                    <select
                      className="jx-select"
                      aria-label={`${component.label} provider`}
                      value={draft.provider}
                      disabled={Boolean(busy)}
                      onChange={event => {
                        const nextProvider = event.target.value;
                        const definition = providerById(nextProvider);
                        const route = { provider: nextProvider, model: definition?.defaultModel || '', ...(nextProvider === 'custom' ? { baseUrl: draft.baseUrl || '' } : {}) };
                        updateDraft(component.id, route);
                        if (nextProvider !== 'custom') void save(component.id, route);
                      }}
                    >
                      <option value="default">Jasper default</option>
                      {component.routeUnavailableReason && component.route?.provider === draft.provider && (
                        <option value={draft.provider} disabled>Previous model unavailable</option>
                      )}
                      {status.providers.map(option => (
                        <option key={option.id} value={option.id}>
                          {option.label}{option.configured ? '' : CLI_QUICK_PRESETS.some(preset => preset.id === option.id) ? ' — check CLI login' : ' — needs a key'}
                        </option>
                      ))}
                    </select>
                    {component.routeUnavailableReason && component.route?.provider === draft.provider && (
                      <span className="jx-chip jx-chip-orange">{component.routeUnavailableReason}</span>
                    )}
                    {draft.provider !== 'default' && provider && (
                      <>
                        <input
                          className="jx-input"
                          aria-label={`${component.label} model`}
                          list={listId}
                          value={draft.model}
                          placeholder="Model name"
                          onChange={event => updateDraft(component.id, { model: event.target.value })}
                          onBlur={() => { if (draft.provider !== 'custom') void save(component.id, draft); }}
                          onKeyDown={event => { if (event.key === 'Enter') void save(component.id, draft); }}
                        />
                        <datalist id={listId}>
                          {(provider?.suggestions || []).map(model => <option key={model} value={model} />)}
                        </datalist>
                        {draft.provider === 'custom' && (
                          <input
                            className="jx-input"
                            aria-label={`${component.label} base URL`}
                            value={draft.baseUrl || ''}
                            placeholder="https://… /v1  or  http://localhost:8080/v1"
                            onChange={event => updateDraft(component.id, { baseUrl: event.target.value })}
                          />
                        )}
                        <div className="flex gap-2">
                          {draft.provider === 'custom' && (
                            <button type="button" className="jx-button" disabled={Boolean(busy)} onClick={() => void save(component.id, draft)}>Save</button>
                          )}
                          <button type="button" className="jx-button jx-button-secondary" disabled={Boolean(busy)} onClick={() => void test(component.id)}>Test</button>
                        </div>
                      </>
                    )}
                    {visionWarning && <span className="jx-chip jx-chip-orange">This provider can’t see images</span>}
                    {note && <span role="status" className={`jx-chip jx-chip-${note.tone}`} style={{ whiteSpace: 'normal' }}>{note.text}</span>}
                  </div>
                </div>
              );
            })}
          </div>

          <MakingPicturesSettings
            hasOpenAIKey={status.providers.some(provider => provider.keyProvider === 'openai' && provider.configured)}
            hasGeminiKey={status.providers.some(provider => provider.keyProvider === 'gemini' && provider.configured)}
          />

          <div className="px-5 pb-5">
            <h3 className="jx-headline mb-2">More provider keys</h3>
            <p className="jx-caption mb-3">Keys are stored in your Mac’s Keychain and never shown again. OpenAI, Gemini, and ElevenLabs keys are in Model Access.</p>
            <div className="overflow-hidden rounded-[14px]" style={{ background: 'var(--jx-fill)' }}>
              {KEY_PROVIDERS.map(item => {
                const provider = status.providers.find(entry => entry.keyProvider === item.id);
                const note = notes[`key-${item.id}`];
                return (
                  <div key={item.id} className="jx-row flex-wrap">
                    <div className="min-w-[160px] flex-1">
                      <div className="jx-headline">{item.label}</div>
                      {item.url && <a className="jx-caption underline" href={item.url} target="_blank" rel="noreferrer">Get a key</a>}
                    </div>
                    <span className={`jx-chip ${provider?.configured ? 'jx-chip-green' : ''}`}>{provider?.configured ? 'Connected' : 'Not set'}</span>
                    <input
                      type="password"
                      className="jx-input sm:w-[220px]"
                      aria-label={`${item.label} key`}
                      placeholder={item.placeholder}
                      value={keys[item.id] || ''}
                      onChange={event => setKeys(current => ({ ...current, [item.id]: event.target.value }))}
                      onKeyDown={event => { if (event.key === 'Enter') void saveKey(item.id); }}
                      autoComplete="off"
                    />
                    <button type="button" className="jx-button" disabled={!keys[item.id] || Boolean(busy)} onClick={() => void saveKey(item.id)}>Save</button>
                    {note && <span role="status" className={`jx-chip jx-chip-${note.tone}`}>{note.text}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
