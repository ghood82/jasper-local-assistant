import React from 'react';
import type { VisionFrameMeta } from '../types';
import { activeTileFromControls, getTileBinding, resolveTileControl, tileNote } from '../utils/capabilityTileBindings.js';
import { useToolScopeControls } from '../hooks/useToolScopeControls';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { describeCostCoverage, estimateKeySpend } from '../utils/costCoverage.js';
import { IMAGE_PREFERENCES_EVENT, getImageProvider, type ImageProvider } from '../utils/imagePreferences';

export type CapabilityViewId =
  | 'voice'
  | 'brain'
  | 'tools'
  | 'runtime'
  | 'search'
  | 'memory'
  | 'vision'
  | 'connectors'
  | 'trust'
  | 'costs'
  | 'advanced';

export type CapabilityModeControl = {
  id: string;
  label: string;
  active: boolean;
  title?: string;
  tone?: 'blue' | 'green' | 'amber' | 'neutral';
  onClick: () => void | Promise<void>;
};

export type CapabilityActionControl = {
  id: string;
  label: string;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  tone?: 'blue' | 'green' | 'amber' | 'red' | 'teal' | 'neutral';
  onClick: () => void | Promise<void>;
};

type SelectOption = {
  value: string;
  label: string;
};

type ProviderOption = {
  id: string;
  label: string;
  summary: string;
  bestFor: string;
  cost: string;
  privacy: string;
  setup: string;
  recommended?: boolean;
};

type CapabilityDefinition = {
  id: CapabilityViewId;
  title: string;
  eyebrow: string;
  subtitle: string;
  recommendation: string;
  dataAccess: string;
  costImpact: string;
  test: string;
  options: ProviderOption[];
};

type FallbackMode = 'ask' | 'auto' | 'never';
type UsagePeriod = 'daily' | 'weekly' | 'monthly';

type CostInputs = {
  inputTokens: number;
  outputTokens: number;
  voiceMinutes: number;
  imageCount: number;
  inputRate: number;
  outputRate: number;
  voiceRate: number;
  imageRate: number;
  budget: number;
};

type CapabilityPreferences = {
  selections: Partial<Record<CapabilityViewId, string>>;
  fallbackMode: FallbackMode;
  costPeriod: UsagePeriod;
  costInputs: CostInputs;
};

type CapabilityControlCenterProps = {
  activeCapability: CapabilityViewId;
  providerControls: CapabilityModeControl[];
  aiRuntimeControls: CapabilityModeControl[];
  terminalControls: CapabilityModeControl[];
  assistantControls: CapabilityActionControl[];
  voiceProfileOptions: SelectOption[];
  voiceOptions: SelectOption[];
  selectedVoiceProfileId: string;
  selectedVoiceProfileLabel: string;
  selectedVoice: string;
  selectedVoiceLabel: string;
  voiceProviderLabel: string;
  imageSize: '1K' | '2K' | '4K';
  isVisionActive: boolean;
  lastVisionFrame: VisionFrameMeta | null;
  lastScreenFrame: VisionFrameMeta | null;
  visualLabel: string;
  providerSetupPanel?: React.ReactNode;
  adminControlsPanel?: React.ReactNode;
  productExpansionPanel?: React.ReactNode;
  agentOpsPanel?: React.ReactNode;
  terminalPanel?: React.ReactNode;
  visionPanel?: React.ReactNode;
  cleanInstallEvidencePanel?: React.ReactNode;
  offboardingPanel?: React.ReactNode;
  /** Shown right under the page header, before the service tiles. Settings uses it for the real panel of a section. */
  leadPanel?: React.ReactNode;
  onVoiceProfileChange: (profileId: string) => void;
  onVoiceModuleChange: (voiceName: string) => void;
  onImageSizeChange: (size: '1K' | '2K' | '4K') => void;
};

// What the helper reported about the setup, for the cost calculator.
type CostSetup =
  | { state: 'loading' }
  | { state: 'unknown' }
  | { state: 'ready'; routes: { components: any[]; providers?: any[] }; credentials: { providers: any[]; accessRegistry?: { providers?: any[] } } };

const STORAGE_KEY = 'jasper.capabilityControl.v1';

const defaultCostInputs: CostInputs = {
  inputTokens: 250000,
  outputTokens: 80000,
  voiceMinutes: 120,
  imageCount: 12,
  inputRate: 1.25,
  outputRate: 10,
  voiceRate: 0.08,
  imageRate: 0.04,
  budget: 50,
};

const defaultPreferences: CapabilityPreferences = {
  selections: {},
  fallbackMode: 'ask',
  costPeriod: 'monthly',
  costInputs: defaultCostInputs,
};

const CAPABILITIES: Record<CapabilityViewId, CapabilityDefinition> = {
  voice: {
    id: 'voice',
    title: 'Talk',
    eyebrow: 'Voice',
    subtitle: 'Choose how Jasper listens, speaks, and handles live conversation.',
    recommendation: 'OpenAI Realtime for natural conversation. Use Google Live if that account is stronger for you.',
    dataAccess: 'Microphone audio, selected voice profile, and optional custom voice provider.',
    costImpact: 'Live voice can be one of the highest recurring costs because it runs by the minute.',
    test: 'Start a short voice session and confirm wake, interruption, and spoken response quality.',
    options: [
      { id: 'openai-realtime', label: 'OpenAI Realtime', summary: 'Best default for natural live conversation.', bestFor: 'Conversation', cost: 'Paid cloud', privacy: 'Audio leaves Mac', setup: 'OpenAI key', recommended: true },
      { id: 'openai-elevenlabs', label: 'OpenAI + ElevenLabs', summary: 'OpenAI listens and reasons, ElevenLabs speaks.', bestFor: 'Custom voice', cost: 'Two paid services', privacy: 'Audio and text leave Mac', setup: 'OpenAI and ElevenLabs keys' },
      { id: 'google-live', label: 'Google Live', summary: 'Google/Gemini live voice route.', bestFor: 'Gemini accounts', cost: 'Paid cloud', privacy: 'Audio leaves Mac', setup: 'Gemini key' },
      { id: 'local-stt-tts', label: 'Local speech stack', summary: 'Future local STT/TTS route for lower cost.', bestFor: 'Privacy experiments', cost: 'Local compute', privacy: 'Can stay local', setup: 'Advanced local services' },
    ],
  },
  brain: {
    id: 'brain',
    title: 'Brain',
    eyebrow: 'LLM',
    subtitle: 'Pick the model Jasper uses for reasoning, writing, planning, and everyday answers.',
    recommendation: 'Use OpenAI or Gemini for the full assistant path, then add a local model for low-cost text jobs.',
    dataAccess: 'Prompts, task context, selected memory snippets, and tool results needed for the request.',
    costImpact: 'Text models are usually cheaper than voice and vision, but long context and agent loops add up.',
    test: 'Ask one factual question, one writing task, and one tool-planning request.',
    options: [
      { id: 'openai', label: 'OpenAI', summary: 'Strong general reasoning and current Jasper defaults.', bestFor: 'Quality', cost: 'Paid cloud', privacy: 'Prompts leave Mac', setup: 'OpenAI key', recommended: true },
      { id: 'gemini', label: 'Gemini', summary: 'Google model route for reasoning and multimodal work.', bestFor: 'Google stack', cost: 'Paid cloud', privacy: 'Prompts leave Mac', setup: 'Gemini key' },
      { id: 'ollama-llama', label: 'Llama with Ollama', summary: 'Run Llama locally through Ollama OpenAI-compatible endpoints.', bestFor: 'Low cost local text', cost: 'Local compute', privacy: 'Can stay local', setup: 'Ollama running locally' },
      { id: 'lm-studio', label: 'LM Studio', summary: 'Use LM Studio local server for OpenAI-compatible chat.', bestFor: 'Local model testing', cost: 'Local compute', privacy: 'Can stay local', setup: 'LM Studio server' },
      { id: 'local-compatible', label: 'Local endpoint', summary: 'Any local OpenAI-compatible endpoint with a model id.', bestFor: 'Power users', cost: 'Depends on hardware', privacy: 'Can stay local', setup: 'Base URL and model' },
    ],
  },
  tools: {
    id: 'tools',
    title: 'Tools',
    eyebrow: 'Actions',
    subtitle: 'Choose how Jasper acts across local Mac tools, external connectors, and coding agents.',
    recommendation: 'Use local Mac tools for personal actions, connector tools for cloud services, and ask before risky actions.',
    dataAccess: 'Tool inputs can include calendar events, messages, files, browser targets, code projects, and connector records.',
    costImpact: 'Local tools are usually free. Connector and agent tools can trigger model, API, or workflow costs.',
    test: 'Run one read-only local action and one connector status check before enabling writes.',
    options: [
      { id: 'local-plus-connectors', label: 'Local + connectors', summary: 'Use both Mac actions and approved external services.', bestFor: 'Full Jasper', cost: 'Mixed', privacy: 'Depends on tool', setup: 'Permissions and connectors', recommended: true },
      { id: 'local-only-tools', label: 'Local tools only', summary: 'Keep actions on this Mac unless you manually open a connector.', bestFor: 'Privacy', cost: 'Low', privacy: 'Mostly local', setup: 'macOS permissions' },
      { id: 'connectors-only', label: 'Connectors only', summary: 'Use Gmail, Teams, Wave, and other services, but avoid direct Mac control.', bestFor: 'Cloud workflows', cost: 'Provider/API cost', privacy: 'Leaves Mac by service', setup: 'Connector approvals' },
      { id: 'code-agents', label: 'Code agents', summary: 'Route build, repair, and review jobs through Codex or Claude CLI sessions.', bestFor: 'Development', cost: 'Agent/model usage', privacy: 'Project data may leave Mac', setup: 'Local CLI sign-in' },
    ],
  },
  runtime: {
    id: 'runtime',
    title: 'Runtime',
    eyebrow: 'Where Jasper runs',
    subtitle: 'Control the local helper, background startup, workflows, and cloud-control-plane dependency.',
    recommendation: 'Keep Jasper local-first: Mac app plus local agent, with cloud only for account, updates, and support.',
    dataAccess: 'Runtime status, local logs, workflow jobs, helper health, and update state.',
    costImpact: 'Local runtime is free except local compute. Cloud/control-plane usage depends on future subscription terms.',
    test: 'Check local-agent health, startup status, and one workflow status action.',
    options: [
      { id: 'local-first', label: 'Local first', summary: 'Run core Jasper on the Mac and use cloud only when needed.', bestFor: 'Commercial default', cost: 'Low baseline', privacy: 'Local by default', setup: 'Local helper', recommended: true },
      { id: 'local-only', label: 'Local only', summary: 'Avoid cloud control-plane features when possible.', bestFor: 'Privacy', cost: 'Lowest cloud cost', privacy: 'Most local', setup: 'Local credentials' },
      { id: 'hybrid', label: 'Hybrid', summary: 'Use Jasper Cloud for account, updates, flags, and diagnostics.', bestFor: 'Paid beta', cost: 'Subscription-ready', privacy: 'Diagnostics by consent', setup: 'Jasper account' },
    ],
  },
  search: {
    id: 'search',
    title: 'Search',
    eyebrow: 'Fresh information',
    subtitle: 'Pick where Jasper gets current facts, web results, news, and research context.',
    recommendation: 'Use Jasper default search for normal users, and add a dedicated search API for heavy research.',
    dataAccess: 'Search queries, location words in the query, and result snippets returned to the model.',
    costImpact: 'Search APIs can charge per query. Repeated agent research can multiply those calls.',
    test: 'Ask for one current fact and confirm Jasper answers without asking whether it should search.',
    options: [
      { id: 'jasper-default-search', label: 'Jasper default search', summary: 'Use the search route already configured in Jasper.', bestFor: 'Most users', cost: 'Provider/API cost', privacy: 'Queries leave Mac', setup: 'Existing provider', recommended: true },
      { id: 'google-gemini-search', label: 'Google/Gemini', summary: 'Use Gemini-backed fresh information routes when available.', bestFor: 'Google stack', cost: 'Gemini usage', privacy: 'Queries leave Mac', setup: 'Gemini key' },
      { id: 'openai-search', label: 'OpenAI', summary: 'Use OpenAI-backed search or browsing-capable routes when available.', bestFor: 'OpenAI stack', cost: 'OpenAI usage', privacy: 'Queries leave Mac', setup: 'OpenAI key' },
      { id: 'dedicated-search-api', label: 'Search API', summary: 'Reserve a provider such as Tavily, Brave, or Perplexity for search.', bestFor: 'Research volume', cost: 'Per-query API', privacy: 'Queries leave Mac', setup: 'Search provider key' },
    ],
  },
  memory: {
    id: 'memory',
    title: 'Memory',
    eyebrow: 'What Jasper remembers',
    subtitle: 'Choose where Jasper saves long-term memories, meetings, todos, reminders, and useful context.',
    recommendation: 'Use local memory as the source of truth, then add optional semantic or cloud sync later.',
    dataAccess: 'Saved memories, conversations, todos, reminders, meetings, documents, and selected source links.',
    costImpact: 'Local memory is low cost. Semantic search or cloud sync can add model/API costs.',
    test: 'Save a simple memory, search for it with different wording, then export or delete it.',
    options: [
      { id: 'local-markdown-json', label: 'Local memory', summary: 'Markdown and JSON records on this Mac.', bestFor: 'Default privacy', cost: 'Local storage', privacy: 'Stays local', setup: 'None', recommended: true },
      { id: 'obsidian-vault', label: 'Obsidian vault', summary: 'Use a local vault as a readable memory library.', bestFor: 'Power users', cost: 'Local storage', privacy: 'Stays local', setup: 'Vault path' },
      { id: 'semantic-memory', label: 'Semantic search', summary: 'Add embedding or semantic recall on top of local records.', bestFor: 'Recall quality', cost: 'Model/API cost', privacy: 'Depends on provider', setup: 'Embedding route' },
      { id: 'cloud-sync', label: 'Encrypted sync', summary: 'Future optional backup/sync for selected memories.', bestFor: 'Multiple devices', cost: 'Cloud/storage', privacy: 'Encrypted cloud', setup: 'Jasper account' },
    ],
  },
  vision: {
    id: 'vision',
    title: 'Vision',
    eyebrow: 'Camera and screen',
    subtitle: 'Pick how Jasper sees camera frames, screenshots, images, and visual context.',
    recommendation: 'Use Gemini or OpenAI vision for best quality. Use local vision only when your local model supports it.',
    dataAccess: 'Camera frames, screen snapshots, generated images, and visual prompts only when enabled.',
    costImpact: 'Vision and image generation can be expensive. Larger images and repeated retries increase cost.',
    test: 'Capture one camera frame and one screen snapshot, then ask a simple visual question.',
    options: [
      { id: 'gemini-vision', label: 'Gemini vision', summary: 'Strong multimodal route for camera and screen context.', bestFor: 'Visual understanding', cost: 'Paid cloud', privacy: 'Images leave Mac', setup: 'Gemini key', recommended: true },
      { id: 'openai-vision', label: 'OpenAI vision', summary: 'OpenAI route for image understanding and image workflows.', bestFor: 'OpenAI stack', cost: 'Paid cloud', privacy: 'Images leave Mac', setup: 'OpenAI key' },
      { id: 'local-vision-model', label: 'Local vision model', summary: 'Use a local multimodal model if your endpoint supports vision.', bestFor: 'Privacy tests', cost: 'Local compute', privacy: 'Can stay local', setup: 'Local vision endpoint' },
    ],
  },
  connectors: {
    id: 'connectors',
    title: 'Connections',
    eyebrow: 'Apps and services',
    subtitle: 'Manage Gmail, Calendar, Messages, Teams, Wave, OB1, documents, and other connected services.',
    recommendation: 'Connect only what you need, and keep connector health tied to real token-backed status.',
    dataAccess: 'Each connector has its own account, scopes, local token state, and revoke path.',
    costImpact: 'Most connectors are free to call, but summaries and agent actions can trigger model usage.',
    test: 'Run a read-only connector status check and one summary-only action before enabling writes.',
    options: [
      { id: 'google-workspace', label: 'Google Workspace', summary: 'Gmail and Google Calendar routes.', bestFor: 'Inbox and schedule', cost: 'Model summaries extra', privacy: 'Google tokens local', setup: 'OAuth approval', recommended: true },
      { id: 'mac-apps', label: 'Mac apps', summary: 'Messages, Calendar, files, and local app actions.', bestFor: 'Personal Mac', cost: 'Free local actions', privacy: 'Local permissions', setup: 'macOS approval' },
      { id: 'teams-wave', label: 'Teams and Wave', summary: 'Team messages, meetings, transcripts, and ambient memory.', bestFor: 'Work comms', cost: 'Provider/API cost', privacy: 'Service data leaves Mac', setup: 'Connector tokens' },
      { id: 'docs-exports', label: 'Docs and exports', summary: 'Jasper-owned documents, DOCX exports, and local files.', bestFor: 'Outputs', cost: 'Usually local', privacy: 'Local unless exported', setup: 'Folder access' },
    ],
  },
  trust: {
    id: 'trust',
    title: 'Trust',
    eyebrow: 'Permissions',
    subtitle: 'Keep risky powers separate: terminal, self-repair, screen capture, background capture, and external writes.',
    recommendation: 'Ask first for risky actions until the user explicitly changes that rule.',
    dataAccess: 'Permission states, action policies, audit events, kill switch, and confirmation rules.',
    costImpact: 'Trust controls do not cost money directly, but they govern actions that can trigger provider calls.',
    test: 'Review policy status, confirm the kill switch is visible, and test one staged write action.',
    options: [
      { id: 'ask-before-risk', label: 'Ask before risky actions', summary: 'Stage terminal, external writes, and high-risk actions.', bestFor: 'Commercial default', cost: 'No direct cost', privacy: 'User controlled', setup: 'Admin controls', recommended: true },
      { id: 'read-only-auto', label: 'Auto read-only', summary: 'Allow safe inspection while staging writes.', bestFor: 'Power users', cost: 'Low', privacy: 'Audit logged', setup: 'Policy review' },
      { id: 'project-safe-auto', label: 'Project-safe auto', summary: 'Allow selected project-safe commands and actions.', bestFor: 'Builders', cost: 'Can trigger agents', privacy: 'Audit logged', setup: 'Advanced policy' },
    ],
  },
  costs: {
    id: 'costs',
    title: 'Costs',
    eyebrow: 'Spend',
    subtitle: 'Estimate tokens, voice minutes, image calls, budgets, and warning thresholds by day, week, or month.',
    recommendation: 'Start with ask-before-fallback and local models for cheap text work.',
    dataAccess: 'Local estimates only unless a provider billing integration is added.',
    costImpact: 'This page exists to make spend visible before it surprises the user.',
    test: 'Compare the estimate with the provider billing dashboard before relying on it.',
    options: [
      { id: 'ask-and-warn', label: 'Ask and warn', summary: 'Ask before fallbacks and warn near budget.', bestFor: 'Default control', cost: 'Predictable', privacy: 'Local estimate', setup: 'Budget entry', recommended: true },
      { id: 'prefer-cheap', label: 'Prefer cheaper routes', summary: 'Use local or lower-cost models when quality allows.', bestFor: 'Cost savings', cost: 'Lower', privacy: 'More local when possible', setup: 'Fallback rules' },
      { id: 'premium-first', label: 'Premium first', summary: 'Use best quality first, then fall back if it fails.', bestFor: 'Quality', cost: 'Higher', privacy: 'More cloud use', setup: 'Budget alerts' },
    ],
  },
  advanced: {
    id: 'advanced',
    title: 'Advanced',
    eyebrow: 'Power user',
    subtitle: 'Raw provider setup, local endpoints, model ids, diagnostics, reset tools, and release-test panels.',
    recommendation: 'Keep this out of the required setup path unless the user needs local models or debugging.',
    dataAccess: 'Provider settings, diagnostics, local data inventory, reset flows, and debug panels.',
    costImpact: 'Advanced routing can reduce cost with local models or increase cost with premium defaults.',
    test: 'Save a provider setting, refresh status, then run one focused smoke test.',
    options: [
      { id: 'custom-routing', label: 'Custom routing', summary: 'Set base URLs, model ids, API keys, and local sessions.', bestFor: 'Power users', cost: 'User controlled', privacy: 'User controlled', setup: 'Advanced setup', recommended: true },
      { id: 'developer-mode', label: 'Developer mode', summary: 'Expose diagnostics, clean install evidence, and offboarding panels.', bestFor: 'Release testing', cost: 'No direct cost', privacy: 'Redacted diagnostics', setup: 'Explicit action' },
    ],
  },
};

const readPreferences = (): CapabilityPreferences => {
  if (typeof window === 'undefined') return defaultPreferences;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || '{}');
    return {
      ...defaultPreferences,
      ...parsed,
      selections: { ...defaultPreferences.selections, ...(parsed.selections || {}) },
      costInputs: { ...defaultCostInputs, ...(parsed.costInputs || {}) },
    };
  } catch {
    return defaultPreferences;
  }
};

const writePreferences = (preferences: CapabilityPreferences) => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Control-center preferences are convenience state; storage failures should not break Jasper.
  }
};

// Map legacy control tones onto macOS system colors.
const toneColor = (tone?: string) => {
  if (tone === 'green') return 'var(--jx-green)';
  if (tone === 'amber') return 'var(--jx-orange)';
  if (tone === 'red') return 'var(--jx-red)';
  return 'var(--jx-accent)';
};

const PanelFrame: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className = '' }) => (
  <section className={`jx jx-card overflow-hidden ${className}`}>
    {children}
  </section>
);

const PanelHeader: React.FC<{ title: string; subtitle?: React.ReactNode }> = ({ title, subtitle }) => (
  <div className="px-6 pb-1 pt-6">
    <h3 className="jx-headline">{title}</h3>
    {subtitle && <p className="jx-caption mt-1">{subtitle}</p>}
  </div>
);

const FieldLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="jx-section-label">{children}</span>
);

const ModeButtons: React.FC<{ label: string; controls: CapabilityModeControl[] }> = ({ label, controls }) => (
  <div>
    <FieldLabel>{label}</FieldLabel>
    <div className="mt-2">
      <div className="jx-segmented" role="group" aria-label={label}>
        {controls.map(control => (
          <button
            key={control.id}
            type="button"
            onClick={control.onClick}
            title={control.title}
            aria-pressed={control.active}
            className="jx-segment"
          >
            {control.label}
          </button>
        ))}
      </div>
    </div>
  </div>
);

const NumberInput: React.FC<{
  label: string;
  value: number;
  min?: number;
  step?: number;
  onChange: (value: number) => void;
}> = ({ label, value, min = 0, step = 1, onChange }) => (
  <label className="block">
    <FieldLabel>{label}</FieldLabel>
    <input
      type="number"
      min={min}
      step={step}
      value={Number.isFinite(value) ? value : 0}
      onChange={event => onChange(Number(event.target.value) || 0)}
      className="jx-input mt-2 tabular-nums"
    />
  </label>
);

const CheckIcon = () => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
);

const fallbackLabels: Record<FallbackMode, string> = {
  ask: 'Ask first',
  auto: 'Use fallback automatically',
  never: 'Never switch automatically',
};

const periodLabels: Record<UsagePeriod, string> = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
};

export const CapabilityControlCenter: React.FC<CapabilityControlCenterProps> = ({
  activeCapability,
  providerControls,
  aiRuntimeControls,
  terminalControls,
  assistantControls,
  voiceProfileOptions,
  voiceOptions,
  selectedVoiceProfileId,
  selectedVoiceProfileLabel,
  selectedVoice,
  selectedVoiceLabel,
  voiceProviderLabel,
  imageSize,
  isVisionActive,
  lastVisionFrame,
  lastScreenFrame,
  visualLabel,
  providerSetupPanel,
  adminControlsPanel,
  productExpansionPanel,
  agentOpsPanel,
  terminalPanel,
  visionPanel,
  cleanInstallEvidencePanel,
  offboardingPanel,
  leadPanel,
  onVoiceProfileChange,
  onVoiceModuleChange,
  onImageSizeChange,
}) => {
  const [preferences, setPreferences] = React.useState<CapabilityPreferences>(readPreferences);
  const capability = CAPABILITIES[activeCapability];
  // Tools tiles switch Mac Control and External Writes; only loaded on that page.
  const toolScope = useToolScopeControls(activeCapability === 'tools');
  const lanes = { provider: providerControls, aiRuntime: aiRuntimeControls, terminal: terminalControls, toolScope: toolScope.controls };
  // A tile tied to a real setting shows the live setting. A saved pick of a
  // preference-only tile still shows, so the pick isn't lost.
  const storedOptionId = preferences.selections[activeCapability] || '';
  const liveOptionId = activeTileFromControls(activeCapability, capability.options.map(option => option.id), lanes);
  const storedIsPreferenceOnly = Boolean(storedOptionId) && !getTileBinding(activeCapability, storedOptionId);
  // Tools tiles mirror live permissions. With Mac Control and External Writes
  // both off no tile matches, so none shows as selected rather than falling
  // back to a saved pick or the recommendation.
  const noLiveToolScope = activeCapability === 'tools' && toolScope.ready && !liveOptionId;
  const selectedOptionId = noLiveToolScope
    ? (storedIsPreferenceOnly ? storedOptionId : '')
    : (storedIsPreferenceOnly ? storedOptionId : liveOptionId)
      || storedOptionId
      || capability.options.find(option => option.recommended)?.id
      || capability.options[0]?.id
      || '';
  const selectedOption = capability.options.find(option => option.id === selectedOptionId) || (noLiveToolScope ? undefined : capability.options[0]);
  const noSelectionLabel = noLiveToolScope ? 'Mac Control and External Writes are off' : 'Jasper recommendation';
  const noSelectionSummary = noLiveToolScope
    ? 'Pick a tile to turn one back on, or set them in Settings › Privacy & permissions › Admin Controls.'
    : capability.recommendation;

  React.useEffect(() => {
    writePreferences(preferences);
  }, [preferences]);

  const setSelectedOption = (optionId: string) => {
    const control = resolveTileControl(activeCapability, optionId, lanes);
    if (control && !control.active) void Promise.resolve(control.onClick()).catch(() => undefined);
    setPreferences(current => ({
      ...current,
      selections: {
        ...current.selections,
        [activeCapability]: optionId,
      },
    }));
  };

  const setFallbackMode = (fallbackMode: FallbackMode) => {
    setPreferences(current => ({ ...current, fallbackMode }));
  };

  const setCostPeriod = (costPeriod: UsagePeriod) => {
    setPreferences(current => ({ ...current, costPeriod }));
  };

  const setCostInput = (key: keyof CostInputs, value: number) => {
    setPreferences(current => ({
      ...current,
      costInputs: {
        ...current.costInputs,
        [key]: value,
      },
    }));
  };

  const costInputs = preferences.costInputs;
  const wakeControl = assistantControls.find(control => /wake|hands-free/i.test(`${control.id} ${control.label}`));

  // The calculator prices only what goes through an API key. Which parts those
  // are comes from the setup the helper reports, read when the page opens.
  const [costSetup, setCostSetup] = React.useState<CostSetup>({ state: 'loading' });
  const [imageProvider, setImageProviderState] = React.useState<ImageProvider>(() => getImageProvider());
  React.useEffect(() => {
    const sync = () => setImageProviderState(getImageProvider());
    window.addEventListener(IMAGE_PREFERENCES_EVENT, sync);
    return () => window.removeEventListener(IMAGE_PREFERENCES_EVENT, sync);
  }, []);
  React.useEffect(() => {
    if (activeCapability !== 'costs') return undefined;
    let cancelled = false;
    setCostSetup({ state: 'loading' });
    Promise.all([executeLocalAgentAction('model_routes_status', {}), executeLocalAgentAction('provider_credentials_status', {})])
      .then(([routes, credentials]) => {
        if (cancelled) return;
        // An older helper may answer without these lists; price everything then.
        if (!Array.isArray(routes?.components) || !Array.isArray(credentials?.providers)) { setCostSetup({ state: 'unknown' }); return; }
        setCostSetup({ state: 'ready', routes, credentials });
      })
      .catch(() => { if (!cancelled) setCostSetup({ state: 'unknown' }); });
    return () => { cancelled = true; };
  }, [activeCapability]);
  const activeVoiceProvider = providerControls.find(control => control.active)?.id || '';
  const activeToolMode = aiRuntimeControls.find(control => control.active)?.id || 'openai';
  const costCoverage = React.useMemo(() => (costSetup.state === 'ready'
    ? describeCostCoverage({
      components: costSetup.routes.components,
      modelProviders: costSetup.routes.providers,
      keyProviders: costSetup.credentials.providers,
      accounts: costSetup.credentials.accessRegistry?.providers,
      voiceProvider: activeVoiceProvider,
      toolMode: activeToolMode,
      imageProvider,
    })
    : null), [costSetup, activeVoiceProvider, activeToolMode, imageProvider]);
  const spend = estimateKeySpend(costInputs, costCoverage?.billed);
  const estimatedCost = spend.total;
  const money = (amount: number, billed?: boolean) => (billed === false ? 'No key in use' : `$${amount.toFixed(2)}`);
  const costBreakdown = [
    { name: 'Text', amount: money(spend.text, costCoverage?.billed.text) },
    { name: 'Voice', amount: money(spend.voice, costCoverage?.billed.voice) },
    { name: 'Pictures', amount: money(spend.images, costCoverage?.billed.images) },
    ...(costCoverage ? [{ name: 'On your plans', amount: '$0.00' }] : []),
  ];
  const budgetPercent = costInputs.budget > 0 ? Math.min(999, Math.round((estimatedCost / costInputs.budget) * 100)) : 0;
  const budgetTone = budgetPercent >= 100 ? 'var(--jx-red)' : budgetPercent >= 80 ? 'var(--jx-orange)' : 'var(--jx-green)';

  const renderProviderTiles = () => (
    <PanelFrame>
      <PanelHeader title="Choose a service" subtitle={capability.recommendation} />
      <div className="grid gap-3 p-5 pt-4 lg:grid-cols-2">
        {capability.options.map(option => {
          const active = option.id === selectedOptionId;
          const note = active ? tileNote(activeCapability, option.id, lanes) : '';
          return (
            <button
              key={option.id}
              type="button"
              aria-pressed={active}
              onClick={() => setSelectedOption(option.id)}
              className="jx-tile min-h-[168px] p-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="grid h-5 w-5 shrink-0 place-items-center rounded-full text-white"
                  style={active ? { background: 'var(--jx-accent)' } : { boxShadow: 'inset 0 0 0 1.5px var(--jx-label-tertiary)' }}
                  aria-hidden="true"
                >
                  {active && <CheckIcon />}
                </span>
                <span className="text-[15px] font-semibold">{option.label}</span>
                {option.recommended && <span className="jx-chip jx-chip-green jx-chip-md">Jasper recommends</span>}
              </div>
              <p className="jx-body jx-secondary mt-3">{option.summary}</p>
              <dl className="mt-4 grid gap-x-4 gap-y-2 text-[12px] sm:grid-cols-2">
                <div><dt className="font-semibold">Best for</dt><dd className="jx-secondary">{option.bestFor}</dd></div>
                <div><dt className="font-semibold">Cost</dt><dd className="jx-secondary">{option.cost}</dd></div>
                <div><dt className="font-semibold">Data</dt><dd className="jx-secondary">{option.privacy}</dd></div>
                <div><dt className="font-semibold">Setup</dt><dd className="jx-secondary">{option.setup}</dd></div>
              </dl>
              {note && <p className="jx-caption mt-3">{note}</p>}
            </button>
          );
        })}
      </div>
    </PanelFrame>
  );

  const renderFallbackPanel = () => (
    <PanelFrame>
      <PanelHeader title="Fallback rule" subtitle="Default: ask before switching. Set it once and Jasper uses it everywhere." />
      <div className="p-5 pt-4">
        <div className="jx-inset overflow-hidden" role="group" aria-label="Fallback rule">
          {(Object.keys(fallbackLabels) as FallbackMode[]).map(mode => {
            const selected = preferences.fallbackMode === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={selected}
                onClick={() => setFallbackMode(mode)}
                className="jx-row w-full text-left text-[14px] transition hover:bg-[var(--jx-fill)]"
              >
                <span className="min-w-0 flex-1 font-medium">{fallbackLabels[mode]}</span>
                {selected && <span style={{ color: 'var(--jx-accent)' }}><CheckIcon /></span>}
              </button>
            );
          })}
        </div>
        <p className="jx-caption mt-3">
          Current choice: {selectedOption?.label || noSelectionLabel}. Fallback behavior: {fallbackLabels[preferences.fallbackMode]}.
        </p>
      </div>
    </PanelFrame>
  );

  const renderTradeoffs = () => (
    <PanelFrame>
      <div className="grid md:grid-cols-3">
        {([
          ['Data access', capability.dataAccess],
          ['Cost impact', capability.costImpact],
          ['How to test', capability.test],
        ] as const).map(([label, text], index) => (
          <div
            key={label}
            className={`p-6 ${index > 0 ? 'border-t-[0.5px] border-[color:var(--jx-separator)] md:border-l-[0.5px] md:border-t-0' : ''}`}
          >
            <FieldLabel>{label}</FieldLabel>
            <p className="jx-body mt-2">{text}</p>
          </div>
        ))}
      </div>
    </PanelFrame>
  );

  const renderVoiceControls = () => (
    <PanelFrame>
      <PanelHeader title="Talk settings" subtitle={`${voiceProviderLabel} · ${selectedVoiceProfileLabel}`} />
      <div className="grid gap-5 p-6 pt-4 lg:grid-cols-2">
        <label className="block">
          <FieldLabel>Personality</FieldLabel>
          <select value={selectedVoiceProfileId} onChange={event => onVoiceProfileChange(event.target.value)} className="jx-select mt-2">
            {voiceProfileOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="block">
          <FieldLabel>Voice</FieldLabel>
          <select value={selectedVoice} onChange={event => onVoiceModuleChange(event.target.value)} className="jx-select mt-2">
            {voiceOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <div className="lg:col-span-2">
          <ModeButtons label="Voice provider" controls={providerControls} />
        </div>
        {wakeControl && (
          <div className="jx-inset p-4 lg:col-span-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="max-w-xl">
                <FieldLabel>Hands-free</FieldLabel>
                <p className="mt-1 text-[15px] font-semibold">
                  {wakeControl.active ? "Listening for 'Hey Jasper'" : 'Wake-word listening is off'}
                </p>
                <p className="jx-caption mt-1">
                  A bare wake phrase opens listening silently. Jasper only starts the briefing when you ask for it.
                </p>
              </div>
              <button
                type="button"
                onClick={wakeControl.onClick}
                disabled={wakeControl.disabled}
                title={wakeControl.title}
                aria-pressed={Boolean(wakeControl.active)}
                aria-label={wakeControl.active ? 'Turn hands-free listening off' : 'Turn hands-free listening on'}
                className={`jx-button ${wakeControl.active ? 'jx-button-secondary' : ''}`}
                style={{ minHeight: 36, padding: '0 18px' }}
              >
                {wakeControl.active ? 'Turn off' : 'Turn on'}
              </button>
            </div>
            {wakeControl.disabled && <p className="jx-caption mt-3" style={{ color: 'var(--jx-orange)' }}>{wakeControl.title}</p>}
          </div>
        )}
      </div>
    </PanelFrame>
  );

  const renderToolControls = () => (
    <PanelFrame>
      <PanelHeader title="Tool controls" subtitle="Local actions and external-service actions share this tool lane." />
      <div className="space-y-6 p-6 pt-4">
        <ModeButtons label="Terminal approval" controls={terminalControls} />
        <div>
          <FieldLabel>Quick tools</FieldLabel>
          <div className="mt-2 flex flex-wrap gap-2">
            {assistantControls.map(control => (
              <button
                key={control.id}
                type="button"
                onClick={control.onClick}
                disabled={control.disabled}
                title={control.title}
                data-active={control.active ? 'true' : undefined}
                style={{ '--jx-pill-tone': toneColor(control.tone) } as React.CSSProperties}
                className="jx-pill"
              >
                <span className="jx-dot" style={{ background: control.active ? toneColor(control.tone) : 'var(--jx-label-tertiary)' }} aria-hidden="true" />
                <span className="truncate">{control.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </PanelFrame>
  );

  const renderVisionControls = () => (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div>{visionPanel}</div>
      <PanelFrame>
        <PanelHeader title="Vision status" subtitle={`Current display: ${visualLabel}`} />
        <div className="space-y-5 p-6 pt-4">
          <div className="jx-inset overflow-hidden text-[13px]">
            <div className="jx-row"><span className="flex-1 jx-secondary">Camera</span><span className="font-medium">{isVisionActive ? 'Live' : 'Offline'}</span></div>
            <div className="jx-row"><span className="flex-1 jx-secondary">Last camera frame</span><span className="font-medium">{lastVisionFrame ? `${lastVisionFrame.width}×${lastVisionFrame.height} ${lastVisionFrame.mode}` : 'None'}</span></div>
            <div className="jx-row"><span className="flex-1 jx-secondary">Last screen frame</span><span className="font-medium">{lastScreenFrame ? `${lastScreenFrame.width}×${lastScreenFrame.height} ${lastScreenFrame.label || 'monitor'}` : 'None'}</span></div>
          </div>
          <label className="block">
            <FieldLabel>Image size</FieldLabel>
            <select value={imageSize} onChange={event => onImageSizeChange(event.target.value as '1K' | '2K' | '4K')} className="jx-select mt-2">
              <option value="1K">1K</option>
              <option value="2K">2K</option>
              <option value="4K">4K</option>
            </select>
          </label>
        </div>
      </PanelFrame>
    </div>
  );

  // Who pays for each part: a plan the user already has, or a key charged per use.
  const renderCostCoverage = () => {
    if (costSetup.state === 'loading') return <p className="jx-caption px-6 pt-4">Checking how each part of Jasper is paid for…</p>;
    if (!costCoverage) {
      return <p className="jx-notice mx-6 mt-4">Jasper couldn’t read your setup from its helper, so this prices everything as pay per use.</p>;
    }
    const group = (paidBy: 'plan' | 'key') => costCoverage.rows.filter(row => row.paidBy === paidBy);
    const rest = costCoverage.rows.filter(row => row.paidBy === 'free' || row.paidBy === 'off');
    const card = (title: string, tag: string, rows: typeof costCoverage.rows, empty: string) => (
      <div className="jx-inset overflow-hidden text-[13px]">
        <div className="jx-row"><span className="flex-1 font-semibold">{title}</span><span className="jx-secondary">{tag}</span></div>
        {rows.length === 0 && <div className="jx-row"><span className="jx-secondary">{empty}</span></div>}
        {rows.map(row => (
          <div key={row.id} className="jx-row">
            <span className="flex-1 jx-secondary" style={{ minWidth: '45%' }}>{row.label}</span>
            <span className="text-right font-medium">{row.via}</span>
          </div>
        ))}
      </div>
    );
    const notes = [...new Set(costCoverage.rows.map(row => row.note).filter(Boolean))];
    return (
      <div className="space-y-3 px-6 pt-4" data-testid="cost-coverage">
        <div className="grid gap-4 lg:grid-cols-2">
          {card('Covered by your plans', 'No extra charge', group('plan'), 'Nothing is set to use a plan yet.')}
          {card('Pay per use', 'Charged to your keys', group('key'), 'Nothing is using a paid key.')}
        </div>
        {rest.length > 0 && (
          <p className="jx-caption">
            No charge: {rest.map(row => `${row.label} (${row.paidBy === 'free' ? row.via : 'not set up'})`).join(', ')}.
          </p>
        )}
        {notes.map(note => <p key={note} className="jx-caption">{note}</p>)}
      </div>
    );
  };

  const renderCostCalculator = () => (
    <PanelFrame>
      <PanelHeader
        title="Token and cost calculator"
        subtitle="Estimate only. It prices what goes through your API keys; work on your Claude or ChatGPT plan adds nothing. Provider billing dashboards remain the source of truth."
      />
      {renderCostCoverage()}
      <div className="grid gap-6 p-6 pt-4 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="space-y-5">
          <div>
            <FieldLabel>Period</FieldLabel>
            <div className="mt-2">
              <div className="jx-segmented" role="group" aria-label="Period">
                {(['daily', 'weekly', 'monthly'] as UsagePeriod[]).map(period => (
                  <button
                    key={period}
                    type="button"
                    aria-pressed={preferences.costPeriod === period}
                    onClick={() => setCostPeriod(period)}
                    className="jx-segment"
                  >
                    {periodLabels[period]}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <p className="jx-caption">Enter only what goes through your keys. Work on your plans is not counted.</p>
          <div className="grid gap-4 md:grid-cols-2">
            <NumberInput label="Input tokens" value={costInputs.inputTokens} onChange={value => setCostInput('inputTokens', value)} step={1000} />
            <NumberInput label="Output tokens" value={costInputs.outputTokens} onChange={value => setCostInput('outputTokens', value)} step={1000} />
            <NumberInput label="Voice minutes" value={costInputs.voiceMinutes} onChange={value => setCostInput('voiceMinutes', value)} />
            <NumberInput label="Image calls" value={costInputs.imageCount} onChange={value => setCostInput('imageCount', value)} />
            <NumberInput label="Input $ / 1M" value={costInputs.inputRate} onChange={value => setCostInput('inputRate', value)} step={0.01} />
            <NumberInput label="Output $ / 1M" value={costInputs.outputRate} onChange={value => setCostInput('outputRate', value)} step={0.01} />
            <NumberInput label="Voice $ / min" value={costInputs.voiceRate} onChange={value => setCostInput('voiceRate', value)} step={0.01} />
            <NumberInput label="Image $ / call" value={costInputs.imageRate} onChange={value => setCostInput('imageRate', value)} step={0.01} />
          </div>
        </div>
        <div className="jx-inset p-5">
          <FieldLabel>Estimated {preferences.costPeriod} spend on keys</FieldLabel>
          <div className="jx-stat mt-2" style={{ fontSize: 34 }}>${estimatedCost.toFixed(2)}</div>
          <div className="mt-3 text-[13px]" data-testid="cost-breakdown">
            {costBreakdown.map(line => (
              <div key={line.name} className="flex justify-between py-0.5">
                <span className="jx-secondary">{line.name}</span>
                <span className="font-medium">{line.amount}</span>
              </div>
            ))}
          </div>
          <div className="mt-4">
            <NumberInput label="Budget" value={costInputs.budget} onChange={value => setCostInput('budget', value)} step={5} />
          </div>
          <div className="jx-progress mt-4" role="progressbar" aria-label="Budget used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, budgetPercent)}>
            <div className="h-full rounded-full" style={{ width: `${Math.min(100, budgetPercent)}%`, background: budgetTone }} />
          </div>
          <div className="mt-2 text-[13px] font-semibold">{budgetPercent}% of budget</div>
          <p className="jx-caption mt-3">Suggested alerts: 50%, 80%, and 100%. To lower this, move a pay-per-use part to your Claude plan or a model on this Mac in AI Models. Live voice always needs a key.</p>
        </div>
      </div>
    </PanelFrame>
  );

  const renderCapabilitySpecificContent = () => {
    if (activeCapability === 'voice') return renderVoiceControls();
    if (activeCapability === 'brain') {
      return (
        <div className="space-y-5">
          <PanelFrame>
            <div className="space-y-4 p-6">
              <ModeButtons label="Reasoning and tool runtime" controls={aiRuntimeControls} />
              <p className="jx-notice">
                Local LLM support uses OpenAI-compatible endpoints. Ollama, LM Studio, and custom localhost endpoints can be saved in Model Access.
              </p>
            </div>
          </PanelFrame>
          {providerSetupPanel}
        </div>
      );
    }
    if (activeCapability === 'tools') return renderToolControls();
    if (activeCapability === 'runtime') {
      return <div className="grid gap-5 xl:grid-cols-[380px_minmax(0,1fr)]"><div>{agentOpsPanel}</div><div>{terminalPanel}</div></div>;
    }
    if (activeCapability === 'vision') return renderVisionControls();
    if (activeCapability === 'connectors' || activeCapability === 'memory' || activeCapability === 'search') return <div>{productExpansionPanel}</div>;
    if (activeCapability === 'trust') return <div>{adminControlsPanel}</div>;
    if (activeCapability === 'costs') return renderCostCalculator();
    if (activeCapability === 'advanced') {
      return (
        <div className="space-y-5">
          {providerSetupPanel}
          {adminControlsPanel}
          {cleanInstallEvidencePanel}
          {offboardingPanel}
        </div>
      );
    }
    return null;
  };

  return (
    <div className="jx space-y-5">
      <PanelFrame>
        <div className="flex flex-wrap items-start justify-between gap-5 p-6 md:p-7">
          <div className="min-w-0 max-w-3xl">
            <div className="jx-section-label">{capability.eyebrow}</div>
            <h2 className="jx-large-title mt-1">{capability.title}</h2>
            <p className="jx-body jx-secondary mt-2">{capability.subtitle}</p>
          </div>
          <div className="jx-inset w-full max-w-sm p-4">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold" style={{ color: 'var(--jx-green)' }}>
              <CheckIcon />
              <span>Selected</span>
            </div>
            <div className="mt-1 text-[17px] font-semibold tracking-[-0.01em]">{selectedOption?.label || noSelectionLabel}</div>
            <div className="jx-caption mt-1">{selectedOption?.summary || noSelectionSummary}</div>
          </div>
        </div>
      </PanelFrame>
      {leadPanel}
      {renderProviderTiles()}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
        {renderTradeoffs()}
        {renderFallbackPanel()}
      </div>
      {renderCapabilitySpecificContent()}
    </div>
  );
};
