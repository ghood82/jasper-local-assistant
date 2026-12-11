import { MacAccessPanel } from './MacAccessPanel';
import { MacPermissionGuide } from './MacPermissionGuide';
import { MEDIA_PERMISSIONS, macPermissionBridge, requestMacAccess, useMacPermissions } from '../utils/macPermissions';
import { CLI_CHECKED_EVENT } from '../utils/setupCliConsent';
import { useModalFocus } from '../hooks/useModalFocus';
import { useOwnedConfirmation } from './Notifications';
import { applyVerifiedCliPreset, confirmSetupCliCheck, type VoiceAccess } from '../utils/setupCliConsent';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import type { DashboardViewId } from './JasperDashboardShell';

type SetupActionResult = void | string | { message?: string };
type SetupAction = () => SetupActionResult | Promise<SetupActionResult>;
type AiSetupMode = 'cli' | 'openai' | 'gemini' | 'compatible';
type CostPresetId = 'openai' | 'gemini' | 'custom';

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
  routerProviderId?: string;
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
  };
};

interface FirstRunSetupWizardProps {
  open: boolean;
  voiceProviderLabel: string;
  aiRuntimeLabel: string;
  connectionLabel: string;
  isWakeListening: boolean;
  isVisionActive: boolean;
  hasRecentScreenFrame: boolean;
  terminalApprovalMode: string;
  onClose: () => void;
  onComplete: () => void;
  onOpenView: (view: DashboardViewId) => void;
  onUseOpenAI: (options?: { preserveVoice?: boolean }) => SetupActionResult | Promise<SetupActionResult>;
  onUseGoogle: SetupAction;
  onUseCliVoice: (access: VoiceAccess) => SetupActionResult | Promise<SetupActionResult>;
  onStartVoice: SetupAction;
  onStartWake: SetupAction;
  onStartCamera: SetupAction;
  onPreviewScreen: SetupAction;
  onConnectGmail: SetupAction;
  onConnectMacCalendar: SetupAction;
  onSetSafeTerminalMode: SetupAction;
  onCollectDiagnostics: SetupAction;
}

type SetupReadiness = {
  loading: boolean;
  error: string;
  updatedAt: string;
  checkedAtMs: number;
  checkedOnce: boolean;
  localAgentReady: boolean;
  aiReady: boolean;
  openaiReady: boolean;
  geminiReady: boolean;
  cliBrainReady: boolean;
  cliBrainProvider: string;
  cliBrainLabel: string;
  elevenLabsReady: boolean;
  gmailReady: boolean;
  gmailConfigured: boolean;
  emailFromMacMail: boolean;
  killSwitchOn: boolean;
  trustReady: boolean;
  permissionMatrix: any[];
  accessRegistry: ProviderAccessRegistry | null;
  openAIBaseUrl: string;
  pendingProviderSetup: string[];
};

type WizardStep = {
  id: string;
  title: string;
  eyebrow: string;
  required: boolean;
  complete: boolean;
  attention?: boolean;
  status: string;
  description: string;
  detail: string;
  actions?: React.ReactNode;
};

const initialReadiness: SetupReadiness = {
  loading: false,
  error: '',
  updatedAt: '',
  checkedAtMs: 0,
  checkedOnce: false,
  localAgentReady: false,
  aiReady: false,
  openaiReady: false,
  geminiReady: false,
  cliBrainReady: false,
  cliBrainProvider: '',
  cliBrainLabel: '',
  elevenLabsReady: false,
  gmailReady: false,
  gmailConfigured: false,
  emailFromMacMail: false,
  killSwitchOn: false,
  trustReady: false,
  permissionMatrix: [],
  accessRegistry: null,
  openAIBaseUrl: '',
  pendingProviderSetup: [],
};

const PROVIDER_CHOICES = [
  {
    id: 'openai' as const,
    label: 'OpenAI',
    blurb: 'OpenAI Realtime live voice, image generation, and tools via API key.',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'google' as const,
    label: 'Google Gemini',
    blurb: 'Google Live voice, fast vision, and search grounding via API key.',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
];

const SAFE_TERMINAL_MODES = ['always_ask', 'read_only_auto'];

const COST_PRESETS: Record<CostPresetId, {
  label: string;
  inputRate: number;
  outputRate: number;
  note: string;
}> = {
  openai: {
    label: 'OpenAI GPT-5.2 text estimate',
    inputRate: 1.75,
    outputRate: 14,
    note: 'Example GPT-5.2 text rates checked 2026-09-05. Voice, images, cached input, and provider discounts are separate.',
  },
  gemini: {
    label: 'Gemini 2.5 Flash text estimate',
    inputRate: 0.30,
    outputRate: 2.50,
    note: 'Example Gemini 2.5 Flash text rates checked 2026-09-05. Live audio and grounding are separate.',
  },
  custom: {
    label: 'Custom provider estimate',
    inputRate: 1,
    outputRate: 5,
    note: 'Use this for OpenAI-compatible providers or negotiated rates.',
  },
};

const parsePositiveNumber = (value: string, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
};

const money = (value: number) => `$${value.toFixed(value >= 100 ? 0 : value >= 10 ? 2 : 3)}`;

const localSessionRoute = (provider?: ProviderAccessRecord) => (
  provider?.routes?.find(route => route.type === 'local-session')
);

const MAC_ACCESS_STEP = 1;

const toneClass = (complete: boolean, attention = false) => {
  if (complete) return 'jx-chip jx-chip-green';
  if (attention) return 'jx-chip jx-chip-orange';
  return 'jx-chip';
};

const permissionSummary = (permissions: any[]) => {
  if (!permissions.length) return 'macOS asks for Microphone, Camera, or Calendar only when you use them.';
  return permissions
    .slice(0, 4)
    .map(item => `${item.permission}: ${item.status}`)
    .join(' / ');
};

const progressFor = (steps: WizardStep[]) => {
  const complete = steps.filter(step => step.complete).length;
  return {
    complete,
    total: steps.length,
    pct: Math.round((complete / Math.max(1, steps.length)) * 100),
  };
};

const aiModeButtonClass = (active: boolean) => (
  active
    ? 'bg-[var(--jx-surface-raised)] text-[color:var(--jx-label)] shadow-[0_1px_3px_rgba(0,0,0,0.16)]'
    : 'text-[color:var(--jx-label-secondary)] hover:text-[color:var(--jx-label)]'
);

export const FirstRunSetupWizard: React.FC<FirstRunSetupWizardProps> = ({
  open,
  voiceProviderLabel,
  aiRuntimeLabel,
  connectionLabel,
  isWakeListening,
  isVisionActive,
  hasRecentScreenFrame,
  terminalApprovalMode,
  onClose,
  onComplete,
  onOpenView,
  onUseOpenAI,
  onUseGoogle,
  onUseCliVoice,
  onStartVoice,
  onStartWake,
  onStartCamera,
  onPreviewScreen,
  onConnectGmail,
  onConnectMacCalendar,
  onSetSafeTerminalMode,
  onCollectDiagnostics,
}) => {
  const { confirm: confirmDialog, perform: performConfirmedAction } = useOwnedConfirmation(open);
  const checkCli = () => confirmSetupCliCheck(message => confirmDialog({ title: 'Check CLI login', message, confirmLabel: 'Run check' }), performConfirmedAction);
  const [readiness, setReadiness] = useState<SetupReadiness>(initialReadiness);
  const macAccess = useMacPermissions();
  const [busyAction, setBusyAction] = useState('');
  const [actionError, setActionError] = useState('');
  const [stage, setStage] = useState<'loading' | 'welcome' | 'steps'>('loading');
  const [safeDefaultsApplied, setSafeDefaultsApplied] = useState(false);
  const [microphoneTested, setMicrophoneTested] = useState(false);
  const [slowCheck, setSlowCheck] = useState(false);
  const [checkTimedOut, setCheckTimedOut] = useState(false);
  const autoSafeRef = useRef(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null);
  useModalFocus(dialogRef, open, onClose);

  useEffect(() => {
    if (!open || stage !== 'loading') return;
    setSlowCheck(false);
    setCheckTimedOut(false);
    const detailsTimer = window.setTimeout(() => setSlowCheck(true), 3000);
    const timeoutTimer = window.setTimeout(() => setCheckTimedOut(true), 12000);
    return () => { window.clearTimeout(detailsTimer); window.clearTimeout(timeoutTimer); };
  }, [open, stage]);

  const [actionNotice, setActionNotice] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [aiSetupMode, setAiSetupMode] = useState<AiSetupMode>('cli');
  const [openAISetupKey, setOpenAISetupKey] = useState('');
  const [geminiSetupKey, setGeminiSetupKey] = useState('');
  const [compatibleSetupKey, setCompatibleSetupKey] = useState('');
  const [compatibleBaseUrl, setCompatibleBaseUrl] = useState('');
  const [compatibleTextModel, setCompatibleTextModel] = useState('');
  const [costPreset, setCostPreset] = useState<CostPresetId>('openai');
  const [dailyRequests, setDailyRequests] = useState('25');
  const [avgInputTokens, setAvgInputTokens] = useState('2000');
  const [avgOutputTokens, setAvgOutputTokens] = useState('700');
  const [activeDaysPerMonth, setActiveDaysPerMonth] = useState('22');
  const [customInputRate, setCustomInputRate] = useState('1.00');
  const [customOutputRate, setCustomOutputRate] = useState('5.00');
  const [optionalCodeRuns, setOptionalCodeRuns] = useState('0');
  const [optionalCodeBudget, setOptionalCodeBudget] = useState('1.50');

  const refreshSequence = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    setReadiness(current => ({ ...current, loading: true, error: '' }));
    try {
      const [runtimeResult, emailResult, nativeResult, trustResult, providerResult] = await Promise.allSettled([
        executeLocalAgentAction('runtime_status', {}, 12000),
        executeLocalAgentAction('email_status', {}, 7000),
        executeLocalAgentAction('native_context_status', {}, 7000),
        executeLocalAgentAction('trust_center_status', {}, 12000),
        executeLocalAgentAction('provider_credentials_status', {}, 12000),
      ]);

      if (sequence !== refreshSequence.current) return;
      const runtime = runtimeResult.status === 'fulfilled' ? runtimeResult.value.runtime || {} : {};
      const providers = runtime.providers || {};
      const email = emailResult.status === 'fulfilled' ? emailResult.value || {} : {};
      const nativeContext = nativeResult.status === 'fulfilled' ? nativeResult.value.nativeContext || {} : {};
      const trust = trustResult.status === 'fulfilled' ? trustResult.value || {} : {};
      const providerStatus = providerResult.status === 'fulfilled' ? providerResult.value || {} : {};
      const openaiReady = Boolean(providers.openaiConfigured);
      const geminiReady = Boolean(providers.geminiConfigured);
      const cliBrainReady = Boolean(providers.cliBrainConfigured || providerStatus.routedBrain?.configured);
      const cliBrainProvider = String(providers.cliBrainProvider || providerStatus.routedBrain?.provider || '');
      const cliBrainLabel = String(providers.cliBrainLabel || providerStatus.routedBrain?.label || '');
      const elevenLabsReady = Boolean(providers.elevenLabsConfigured);

      const next: SetupReadiness = {
        loading: false,
        error: '',
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        checkedOnce: true,
        checkedAtMs: Date.now(),
        localAgentReady: runtimeResult.status === 'fulfilled' && Boolean(runtime.localAgent?.baseUrl),
        aiReady: openaiReady || geminiReady || cliBrainReady,
        openaiReady,
        geminiReady,
        cliBrainReady,
        cliBrainProvider,
        cliBrainLabel,
        elevenLabsReady,
        gmailReady: Boolean(email.ready || (Array.isArray(email.accounts) && email.accounts.some((account: any) => account?.connected))),
        gmailConfigured: Boolean(email.configured || email.setup?.clientIdConfigured || email.ready),
        emailFromMacMail: email.provider === 'mac-mail' && Boolean(email.ready),
        killSwitchOn: Boolean(trust.security?.killSwitch),
        trustReady: trustResult.status === 'fulfilled' && typeof trust.security?.killSwitch === 'boolean',
        permissionMatrix: Array.isArray(nativeContext.permissionMatrix) ? nativeContext.permissionMatrix : [],
        accessRegistry: providerStatus.accessRegistry || null,
        openAIBaseUrl: typeof providers.openaiBaseUrl === 'string' ? providers.openaiBaseUrl : providerStatus.providers?.find((item: any) => item.id === 'openai')?.settings?.baseUrl || '',
        pendingProviderSetup: (providerStatus.providers || []).filter((item: any) => item.setupPending).map((item: any) => item.label || item.id),
      };
      setReadiness(next);
      return next;
    } catch (error: any) {
      setReadiness(current => ({
        ...current,
        loading: false,
        error: error?.message || 'Setup status is unavailable.',
        updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        checkedOnce: true,
        checkedAtMs: Date.now(),
      }));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refresh();
    window.addEventListener(CLI_CHECKED_EVENT, refresh);
    return () => { refreshSequence.current++; window.removeEventListener(CLI_CHECKED_EVENT, refresh); };
  }, [open, refresh]);

  useEffect(() => {
    if (!open || stage !== 'loading' || !readiness.checkedOnce) return;
    setStage(readiness.aiReady ? 'steps' : 'welcome');
  }, [open, stage, readiness.checkedOnce, readiness.aiReady]);

  useEffect(() => {
    if (!open || readiness.localAgentReady || !readiness.checkedOnce) return;
    const timer = window.setTimeout(() => {
      refresh();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [open, readiness.localAgentReady, readiness.checkedOnce, readiness.checkedAtMs, refresh]);

  useEffect(() => {
    if (!open || autoSafeRef.current) return;
    if (!terminalApprovalMode || SAFE_TERMINAL_MODES.includes(terminalApprovalMode)) return;
    autoSafeRef.current = true;
    Promise.resolve(onSetSafeTerminalMode()).then(() => {
      setSafeDefaultsApplied(true);
    }).catch(() => {
      autoSafeRef.current = false;
    });
  }, [open, terminalApprovalMode, onSetSafeTerminalMode]);

  const runAction = async (id: string, action: SetupAction, fallbackNotice = '', pendingNotice = '') => {
    setBusyAction(id);
    setActionError('');
    setActionNotice(pendingNotice);
    try {
      const result = await action();
      if (id === 'voice') setMicrophoneTested(true);
      const resultNotice = typeof result === 'string'
        ? result
        : result && typeof result === 'object'
          ? result.message || ''
          : '';
      const notice = resultNotice || fallbackNotice;
      if (notice) setActionNotice(notice);
      window.setTimeout(() => {
        refresh();
      }, 450);
    } catch (error: any) {
      setActionError(error?.message || 'Jasper could not finish that setup action. Check the helper status and try again.');
    } finally {
      setBusyAction('');
    }
  };

  const saveAiAccess = async (mode: Exclude<AiSetupMode, 'cli'>) => {
    const provider = mode === 'gemini' ? 'gemini' : 'openai';
    const providerLabel = mode === 'gemini'
      ? 'Gemini'
      : mode === 'compatible'
        ? 'OpenAI-compatible'
        : 'OpenAI';
    const apiKey = (
      mode === 'gemini'
        ? geminiSetupKey
        : mode === 'compatible'
          ? compatibleSetupKey
          : openAISetupKey
    ).trim();
    const settings = mode === 'compatible'
      ? {
          baseUrl: compatibleBaseUrl.trim(),
          textModel: compatibleTextModel.trim(),
        }
      : mode === 'openai' ? { baseUrl: '', textModel: '', imageModel: '', realtimeModel: '', realtimeReasoningEffort: '' } : {};

    if (!apiKey) {
      setActionError(`${providerLabel} API key is required before saving.`);
      return;
    }
    if (mode === 'compatible' && (!settings.baseUrl || !settings.textModel)) {
      setActionError('OpenAI-compatible setup needs a base URL and text model.');
      return;
    }

    setBusyAction(`save-ai:${mode}`);
    setActionError('');
    setActionNotice(`Saving ${providerLabel} access locally...`);
    try {
      const result = await executeLocalAgentAction('save_provider_credential', {
        provider,
        apiKey,
        settings,
      }, 20000);
      await (provider === 'gemini' ? onUseGoogle() : onUseOpenAI({ preserveVoice: mode === 'compatible' }));
      if (mode === 'gemini') setGeminiSetupKey('');
      if (mode === 'openai') setOpenAISetupKey('');
      if (mode === 'compatible') setCompatibleSetupKey('');
      setActionNotice(result.message || `${providerLabel} access saved locally. You can test voice next.`);
      await refresh();
    } catch (error: any) {
      setActionError(error?.message || `Could not save ${providerLabel} access.`);
    } finally {
      setBusyAction('');
    }
  };

  const applyCliLogin = async (routerProvider: string, label: string) => {
    setBusyAction(`cli:${routerProvider}`);
    setActionError('');
    setActionNotice(`Applying ${label} across Jasper...`);
    try {
      const applied = await applyVerifiedCliPreset(routerProvider, checkCli);
      if (!applied) {
        setActionNotice('CLI login check cancelled.');
        return;
      }
      await onUseCliVoice(applied.voiceAccess);
      setActionNotice(applied.saved.message || `${label} is selected for your model routes.`);
      await refresh();
    } catch (error: any) {
      setActionError(error?.message || `Could not apply ${label}.`);
    } finally {
      setBusyAction('');
    }
  };

  const openViewAndClose = (view: DashboardViewId) => {
    onOpenView(view);
    onClose();
  };

  useEffect(() => {
    setActionError('');
    setActionNotice('');
  }, [activeIndex]);

  const chooseProvider = (choice: 'cli' | 'openai' | 'google' | 'compatible') => {
    setAiSetupMode(choice === 'google' ? 'gemini' : choice);
    setActiveIndex(0);
    setStage('steps');
  };

  const accessProviders = Array.isArray(readiness.accessRegistry?.providers) ? readiness.accessRegistry.providers : [];
  const codexProvider = accessProviders.find(provider => provider.id === 'codex-cli');
  const claudeProvider = accessProviders.find(provider => provider.id === 'claude-code');
  const geminiCliProvider = accessProviders.find(provider => provider.id === 'gemini-cli');
  const codexRoute = localSessionRoute(codexProvider);
  const claudeRoute = localSessionRoute(claudeProvider);
  const geminiCliRoute = localSessionRoute(geminiCliProvider);

  const costPresetConfig = COST_PRESETS[costPreset];
  const inputRate = costPreset === 'custom' ? parsePositiveNumber(customInputRate, costPresetConfig.inputRate) : costPresetConfig.inputRate;
  const outputRate = costPreset === 'custom' ? parsePositiveNumber(customOutputRate, costPresetConfig.outputRate) : costPresetConfig.outputRate;
  const monthlyRequests = parsePositiveNumber(dailyRequests, 0) * parsePositiveNumber(activeDaysPerMonth, 0);
  const monthlyInputTokens = monthlyRequests * parsePositiveNumber(avgInputTokens, 0);
  const monthlyOutputTokens = monthlyRequests * parsePositiveNumber(avgOutputTokens, 0);
  const monthlyTextCost = ((monthlyInputTokens / 1_000_000) * inputRate) + ((monthlyOutputTokens / 1_000_000) * outputRate);
  const optionalCodeCost = parsePositiveNumber(optionalCodeRuns, 0) * parsePositiveNumber(optionalCodeBudget, 0);
  const estimatedMonthlyCost = monthlyTextCost + optionalCodeCost;

  const hasSafeSetup = (status: SetupReadiness) =>
    status.trustReady && !status.killSwitchOn && (SAFE_TERMINAL_MODES.includes(terminalApprovalMode) || safeDefaultsApplied);
  const safetyReady = hasSafeSetup(readiness);
  const canFinish = !busyAction && readiness.localAgentReady && readiness.aiReady && safetyReady;
  const finishSetup = async () => {
    setBusyAction('finish');
    setActionError('');
    try {
      // A previously verified login can expire while the wizard remains open.
      const latest = await refresh();
      if (latest?.localAgentReady && latest.aiReady && hasSafeSetup(latest)) onComplete();
      else setActionError('Setup status changed. Check AI access and helper status before finishing.');
    } finally {
      setBusyAction('');
    }
  };
  const voiceReady = microphoneTested || connectionLabel === 'Voice online' || isWakeListening;
  const permissionTested = isVisionActive || hasRecentScreenFrame;
  const hasMacBridge = Boolean(macPermissionBridge());
  const macAllowedCount = MEDIA_PERMISSIONS.filter(({ kind }) => macAccess.statuses[kind] === 'granted' && macAccess.results[kind]?.next !== 'relaunch').length;
  const macAccessReady = hasMacBridge && macAllowedCount === MEDIA_PERMISSIONS.length;
  const macAccessAttention = hasMacBridge && MEDIA_PERMISSIONS.some(({ kind }) => ['denied', 'restricted'].includes(macAccess.statuses[kind] || '') || macAccess.results[kind]?.next === 'relaunch');
  // Test camera and Test screen run the same Allow flow first. If macOS still
  // needs the user, Setup moves to the Mac access step, whose row explains why.
  const testWithMacAccess = (kind: 'camera' | 'screen', action: SetupAction) => runAction(kind, async () => {
    const access = await requestMacAccess(kind);
    if (access && !access.ok) {
      setActiveIndex(MAC_ACCESS_STEP);
      return;
    }
    return action();
  });

  const steps: WizardStep[] = useMemo(() => [
    {
      id: 'ai-access',
      title: 'Connect AI access',
      eyebrow: 'Step 1 of 4',
      required: true,
      complete: readiness.aiReady && readiness.localAgentReady && safetyReady,
      attention: !readiness.localAgentReady || readiness.killSwitchOn,
      status: readiness.aiReady ? 'Ready' : 'Required',
      description: readiness.aiReady
        ? `Connected${readiness.cliBrainReady && readiness.cliBrainLabel ? ` via ${readiness.cliBrainLabel}` : ''}. Voice: ${voiceProviderLabel}.`
        : 'Choose a CLI login on this Mac or enter an API key.',
      detail: 'A CLI login powers answers, vision, meeting notes, and memory. Mac Voice uses speech recognition where available. Cloud voice streaming and image generation require a provider API key.',
      actions: (
        <div className="w-full space-y-4">
          {(!readiness.localAgentReady || !safetyReady) && (
            <div className="rounded-[12px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] p-3.5 text-[13px] leading-5 text-[color:var(--jx-label)]">
              {!readiness.localAgentReady ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>Starting Jasper’s local helper on this Mac…</span>
                  <button type="button" disabled={readiness.loading} onClick={refresh} className="jasper-setup-button secondary">
                    {readiness.loading ? 'Checking' : 'Check helper'}
                  </button>
                </div>
              ) : readiness.killSwitchOn ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>The kill switch is currently on, so local actions are paused.</span>
                  <button type="button" onClick={() => openViewAndClose('settings')} className="jasper-setup-button secondary">
                    Open controls
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>Confirming safe defaults on this Mac…</span>
                  <button
                    type="button"
                    onClick={() => runAction('terminal-safe', onSetSafeTerminalMode, 'Safe terminal mode is active. Jasper will ask before risky terminal actions.')}
                    className="jasper-setup-button secondary"
                  >
                    Use safe terminal mode
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="grid gap-2.5 sm:grid-cols-4">
            <StatusLine label="CLI Brain" ready={readiness.cliBrainReady} optional />
            <StatusLine label="OpenAI" ready={readiness.openaiReady} optional />
            <StatusLine label="Gemini" ready={readiness.geminiReady} optional />
            <StatusLine label="AI access" ready={readiness.aiReady} />
          </div>

          <div role="group" aria-label="AI provider" className="inline-flex max-w-full flex-wrap gap-0.5 rounded-[9px] bg-[var(--jx-fill)] p-0.5">
            <button
              type="button"
              onClick={() => setAiSetupMode('cli')}
              aria-pressed={aiSetupMode === 'cli'}
              className={`rounded-[7px] px-3.5 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px] ${aiModeButtonClass(aiSetupMode === 'cli')}`}
            >
              CLI Login (no key)
            </button>
            <button
              type="button"
              onClick={() => setAiSetupMode('openai')}
              aria-pressed={aiSetupMode === 'openai'}
              className={`rounded-[7px] px-3.5 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px] ${aiModeButtonClass(aiSetupMode === 'openai')}`}
            >
              OpenAI
            </button>
            <button
              type="button"
              onClick={() => setAiSetupMode('gemini')}
              aria-pressed={aiSetupMode === 'gemini'}
              className={`rounded-[7px] px-3.5 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px] ${aiModeButtonClass(aiSetupMode === 'gemini')}`}
            >
              Gemini
            </button>
            <button
              type="button"
              onClick={() => setAiSetupMode('compatible')}
              aria-pressed={aiSetupMode === 'compatible'}
              className={`rounded-[7px] px-3.5 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px] ${aiModeButtonClass(aiSetupMode === 'compatible')}`}
            >
              Compatible API
            </button>
          </div>

          {aiSetupMode === 'cli' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-[var(--jx-accent-soft)] px-4 py-3 text-[13px] leading-5 text-[color:var(--jx-label)]">
                <div>
                  Choose the account Jasper should use for its seven model routes.
                </div>
                <button
                  type="button"
                  disabled={Boolean(busyAction) || readiness.killSwitchOn}
                  className="jasper-setup-button secondary"
                  onClick={() => {
                    void runAction('cli-auth', checkCli, 'CLI login check finished.');
                  }}
                >
                  Check CLI login
                </button>
              </div>

              <div className="grid gap-3 lg:grid-cols-3">
                <LocalSessionCard
                  provider={claudeProvider}
                  route={claudeRoute}
                  active={readiness.cliBrainProvider === 'claude-subscription'}
                  disabled={Boolean(busyAction) || !safetyReady || !readiness.localAgentReady}
                  busy={busyAction === 'cli:claude-subscription'}
                  label="Use existing Claude login"
                  setupCommand="claude auth login"
                  onUse={() => void applyCliLogin('claude-subscription', 'Claude CLI')}
                />
                <LocalSessionCard
                  provider={codexProvider}
                  route={codexRoute}
                  active={readiness.cliBrainProvider === 'chatgpt-subscription'}
                  disabled={Boolean(busyAction) || !safetyReady || !readiness.localAgentReady}
                  busy={busyAction === 'cli:chatgpt-subscription'}
                  label="Use existing Codex login"
                  setupCommand="codex login"
                  onUse={() => void applyCliLogin('chatgpt-subscription', 'OpenAI Codex CLI')}
                />
                <LocalSessionCard
                  provider={geminiCliProvider}
                  route={geminiCliRoute}
                  active={readiness.cliBrainProvider === 'gemini-subscription'}
                  disabled={Boolean(busyAction) || !safetyReady || !readiness.localAgentReady}
                  busy={busyAction === 'cli:gemini-subscription'}
                  label="Use existing Gemini login"
                  setupCommand="gemini"
                  onUse={() => void applyCliLogin('gemini-subscription', 'Google Gemini CLI')}
                />
              </div>
              <p className="text-[12px] leading-4 text-[color:var(--jx-label-secondary)]">
                Jasper detects installed CLIs automatically. Allow automatic login checks once, or check manually here.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="rounded-[12px] bg-[var(--jx-fill)] p-4">
                {aiSetupMode === 'openai' && (
                  <div className="grid gap-3">
                    <div>
                      <div className="text-[15px] font-semibold text-[color:var(--jx-label)]">Connect OpenAI</div>
                      <p className="mt-1 text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">Unlocks OpenAI Realtime live voice, image generation, summaries, and tools.</p>
                    </div>
                    <label className="block">
                      <span className="text-[13px] font-medium text-[color:var(--jx-label)]">OpenAI API key</span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={openAISetupKey}
                        onChange={event => setOpenAISetupKey(event.target.value)}
                        placeholder="sk-..."
                        className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                      />
                    </label>
                  </div>
                )}

                {aiSetupMode === 'gemini' && (
                  <div className="grid gap-3">
                    <div>
                      <div className="text-[15px] font-semibold text-[color:var(--jx-label)]">Connect Gemini</div>
                      <p className="mt-1 text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">Unlocks Google Live voice, Gemini reasoning, image generation, and search grounding.</p>
                    </div>
                    <label className="block">
                      <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Gemini API key</span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={geminiSetupKey}
                        onChange={event => setGeminiSetupKey(event.target.value)}
                        placeholder="AIza..."
                        className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                      />
                    </label>
                  </div>
                )}

                {aiSetupMode === 'compatible' && (
                  <div className="grid gap-3">
                    <div>
                      <div className="text-[15px] font-semibold text-[color:var(--jx-label)]">Connect OpenAI-Compatible API</div>
                      <p className="mt-1 text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">Text routing for Ollama, LM Studio, or another compatible endpoint. Voice selection stays unchanged.</p>
                    </div>
                    <label className="block">
                      <span className="text-[13px] font-medium text-[color:var(--jx-label)]">API key</span>
                      <input
                        type="password"
                        autoComplete="off"
                        value={compatibleSetupKey}
                        onChange={event => setCompatibleSetupKey(event.target.value)}
                        placeholder="Provider API key"
                        className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                      />
                    </label>
                    <div className="grid gap-3 md:grid-cols-2">
                      <label className="block">
                        <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Base URL</span>
                        <input
                          type="url"
                          value={compatibleBaseUrl}
                          onChange={event => setCompatibleBaseUrl(event.target.value)}
                          placeholder="https://provider.example/v1"
                          className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Text model</span>
                        <input
                          type="text"
                          value={compatibleTextModel}
                          onChange={event => setCompatibleTextModel(event.target.value)}
                          placeholder="provider-text-model"
                          className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-surface-solid)] !text-[14px]"
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>

              {readiness.pendingProviderSetup.length > 0 && (
                <p role="status" className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] px-3 py-2 text-[13px] leading-5 text-[color:var(--jx-label)]">
                  Saved replacement incomplete for {readiness.pendingProviderSetup.join(', ')}. Existing runtime access may still be in use. Save the key again, or open full Model Access and remove the saved setup. Environment-managed access is separate.
                </p>
              )}
              <p className="text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
                Current OpenAI route: {readiness.openAIBaseUrl || 'https://api.openai.com/v1'}. Keys stay in your Mac Keychain.
              </p>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => saveAiAccess(aiSetupMode)}
                  disabled={Boolean(busyAction)}
                  className="jasper-setup-button primary"
                >
                  {busyAction === `save-ai:${aiSetupMode}` ? 'Saving access' : `Save ${aiSetupMode === 'gemini' ? 'Gemini' : aiSetupMode === 'compatible' ? 'compatible API' : 'OpenAI'} access`}
                </button>
                <button
                  type="button"
                  disabled={Boolean(busyAction) || readiness.killSwitchOn}
                  className="jasper-setup-button secondary"
                  onClick={() => {
                    void runAction('cli-auth', checkCli, 'CLI login check finished.');
                  }}
                >
                  Check CLI login
                </button>
                <button
                  type="button"
                  onClick={() => openViewAndClose('brain')}
                  className="jasper-setup-button secondary"
                >
                  Open full Model Access
                </button>
              </div>
            </div>
          )}

          <details className="rounded-[12px] bg-[var(--jx-fill)] p-3.5">
            <summary className="cursor-pointer text-[13px] font-medium text-[color:var(--jx-label-secondary)] hover:text-[color:var(--jx-label)]">
              Optional: API cost calculator & advanced settings
            </summary>
            <div className="mt-3 space-y-3">
              <div className="rounded-[10px] bg-[var(--jx-surface-solid)] px-3.5 py-2.5 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
                <strong className="text-[color:var(--jx-label)]">Provider charges</strong> follow your account’s limits and billing settings. API-key usage is billed by your provider.
              </div>
              <CostCalculator
                preset={costPreset}
                presetConfig={costPresetConfig}
                inputRate={inputRate}
                outputRate={outputRate}
                dailyRequests={dailyRequests}
                avgInputTokens={avgInputTokens}
                avgOutputTokens={avgOutputTokens}
                activeDaysPerMonth={activeDaysPerMonth}
                customInputRate={customInputRate}
                customOutputRate={customOutputRate}
                optionalCodeRuns={optionalCodeRuns}
                optionalCodeBudget={optionalCodeBudget}
                monthlyRequests={monthlyRequests}
                monthlyInputTokens={monthlyInputTokens}
                monthlyOutputTokens={monthlyOutputTokens}
                monthlyTextCost={monthlyTextCost}
                optionalCodeCost={optionalCodeCost}
                estimatedMonthlyCost={estimatedMonthlyCost}
                onPresetChange={setCostPreset}
                onDailyRequestsChange={setDailyRequests}
                onAvgInputTokensChange={setAvgInputTokens}
                onAvgOutputTokensChange={setAvgOutputTokens}
                onActiveDaysPerMonthChange={setActiveDaysPerMonth}
                onCustomInputRateChange={setCustomInputRate}
                onCustomOutputRateChange={setCustomOutputRate}
                onOptionalCodeRunsChange={setOptionalCodeRuns}
                onOptionalCodeBudgetChange={setOptionalCodeBudget}
              />
              <div className="flex flex-wrap gap-2">
                <button type="button" onClick={refresh} disabled={readiness.loading} className="jasper-setup-button secondary">
                  {readiness.loading ? 'Refreshing status' : 'Refresh AI status'}
                </button>
                <button type="button" onClick={() => openViewAndClose('brain')} className="jasper-setup-button secondary">
                  Open full Model Access
                </button>
                <button type="button" onClick={() => openViewAndClose('settings')} className="jasper-setup-button secondary">
                  Open controls
                </button>
              </div>
            </div>
          </details>
        </div>
      ),
    },
    {
      id: 'mac-access',
      title: 'Allow Mac access',
      eyebrow: 'Step 2 of 4',
      required: false,
      complete: macAccessReady,
      attention: macAccessAttention,
      status: !hasMacBridge ? 'Mac app only' : macAccessReady ? 'All allowed' : `${macAllowedCount} of ${MEDIA_PERMISSIONS.length} allowed`,
      description: hasMacBridge
        ? 'Jasper uses the microphone to hear you, the camera when you ask it to look, and Screen Recording when you ask about your screen. Click Allow and macOS asks you.'
        : 'Microphone, Camera and Screen Recording are allowed from the Jasper Mac app.',
      detail: hasMacBridge
        ? 'If you said no before, Allow clears that old answer for Jasper only, then macOS asks again. Screen Recording takes effect after Jasper quits and reopens. Statuses refresh when you come back to this window.'
        : 'This window shows guidance only. You can skip this step and come back from Mac permissions in Settings.',
      actions: <div className="w-full"><MacPermissionGuide /></div>,
    },
    {
      id: 'voice',
      title: 'Test voice',
      eyebrow: 'Step 3 of 4',
      required: false,
      complete: voiceReady,
      attention: !readiness.aiReady,
      status: voiceReady ? 'Tested' : readiness.aiReady ? connectionLabel : 'Connect AI first',
      description: readiness.aiReady
        ? `Voice is set to ${voiceProviderLabel} (${aiRuntimeLabel}). Click Start voice to say hello, or press ⌘J anytime to type.`
        : 'Connect a CLI login or API key in Step 1 before testing voice.',
      detail: readiness.aiReady
        ? `${permissionSummary(readiness.permissionMatrix)}. macOS will ask for Microphone (and Camera or Screen if you test vision below) the first time you use them.`
        : 'Choose your Claude, Codex, or Gemini CLI login (or save an OpenAI, Gemini, or compatible API key) in Step 1 before testing voice.',
      actions: (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!readiness.aiReady} onClick={() => runAction('voice', onStartVoice)} className="jasper-setup-button primary">
            {busyAction === 'voice' ? 'Starting' : 'Start voice'}
          </button>
          <button type="button" disabled={!readiness.aiReady} onClick={() => runAction('wake', onStartWake)} className="jasper-setup-button secondary">
            {busyAction === 'wake' ? 'Arming' : 'Arm wake (“Hey Jasper”)'}
          </button>
          <button type="button" onClick={() => testWithMacAccess('camera', onStartCamera)} className="jasper-setup-button secondary">
            {busyAction === 'camera' ? 'Opening' : 'Test camera'}
          </button>
          <button type="button" onClick={() => testWithMacAccess('screen', onPreviewScreen)} className="jasper-setup-button secondary">
            {busyAction === 'screen' ? 'Checking' : 'Test screen'}
          </button>
        </div>
      ),
    },
    {
      id: 'connectors',
      title: 'Connect optional services',
      eyebrow: 'Step 4 of 4',
      required: false,
      complete: readiness.gmailReady || readiness.emailFromMacMail,
      attention: readiness.gmailConfigured && !readiness.gmailReady,
      status: readiness.emailFromMacMail ? 'Email ready' : readiness.gmailReady ? 'Gmail ready' : 'Optional',
      description: readiness.emailFromMacMail
        ? "Jasper already reads your inbox from your Mac's Mail app — no extra email setup needed."
        : readiness.gmailReady
        ? 'Gmail is connected.'
        : 'Calendar, Apple Mail, Gmail, and other connectors are completely optional — connect only what you want.',
      detail: 'Click Check Calendar to connect Apple Calendar on this Mac. Diagnostics create a local file to review; nothing is uploaded.',
      actions: (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              void runAction(
                'calendar',
                onConnectMacCalendar,
                'Calendar check finished. Open Calendar from the sidebar to review loaded events and permission status.',
                'Checking Mac Calendar now. If macOS asks for Calendar access, approve it. This can take up to 30 seconds.',
              );
            }}
            className="jasper-setup-button primary"
          >
            {busyAction === 'calendar' ? 'Checking' : 'Check Calendar'}
          </button>
          <button type="button" disabled={readiness.emailFromMacMail || (!readiness.gmailConfigured && !readiness.gmailReady)} onClick={() => runAction('gmail', onConnectGmail)} className="jasper-setup-button secondary">
            {busyAction === 'gmail' ? 'Opening' : 'Connect Gmail'}
          </button>
          <button type="button" onClick={() => openViewAndClose('expansion')} className="jasper-setup-button secondary">
            Connector Center
          </button>
          <button type="button" onClick={() => runAction('diagnostics', onCollectDiagnostics)} className="jasper-setup-button secondary">
            {busyAction === 'diagnostics' ? 'Creating' : 'Create local diagnostics'}
          </button>
        </div>
      ),
    },
  ], [
    aiSetupMode,
    aiRuntimeLabel,
    activeDaysPerMonth,
    avgInputTokens,
    avgOutputTokens,
    busyAction,
    claudeProvider,
    claudeRoute,
    codexProvider,
    codexRoute,
    compatibleBaseUrl,
    compatibleSetupKey,
    compatibleTextModel,
    connectionLabel,
    costPreset,
    costPresetConfig,
    customInputRate,
    customOutputRate,
    dailyRequests,
    estimatedMonthlyCost,
    geminiCliProvider,
    geminiCliRoute,
    geminiSetupKey,
    hasRecentScreenFrame,
    inputRate,
    isVisionActive,
    isWakeListening,
    hasMacBridge,
    macAccessAttention,
    macAccessReady,
    macAllowedCount,
    monthlyInputTokens,
    monthlyOutputTokens,
    monthlyRequests,
    monthlyTextCost,
    onCollectDiagnostics,
    onConnectGmail,
    onConnectMacCalendar,
    onOpenView,
    onClose,
    onPreviewScreen,
    onSetSafeTerminalMode,
    onStartCamera,
    onStartVoice,
    onStartWake,
    onUseCliVoice,
    onUseGoogle,
    onUseOpenAI,
    openAISetupKey,
    optionalCodeBudget,
    optionalCodeCost,
    optionalCodeRuns,
    outputRate,
    permissionTested,
    readiness,
    refresh,
    safetyReady,
    voiceProviderLabel,
    voiceReady,
  ]);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(index => Math.min(index, steps.length - 1));
  }, [open, steps.length]);

  useEffect(() => {
    if (!open || stage !== 'steps') return;
    stepHeadingRef.current?.focus({ preventScroll: true });
    stepHeadingRef.current?.scrollIntoView({ block: 'nearest' });
  }, [open, stage, activeIndex]);

  if (!open) return null;

  if (stage === 'welcome' || stage === 'loading') {
    return (
      <div className="jx-backdrop fixed inset-0 z-[120] flex items-center justify-center bg-black/30 px-4 py-6">
        <section
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-labelledby="jasper-welcome-title"
          className="jx jx-pop-in custom-scrollbar max-h-[92dvh] w-full max-w-[620px] overflow-y-auto rounded-[22px] border-[0.5px] border-[color:var(--jx-separator)] bg-[var(--jx-surface-solid)] text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)] focus:outline-none"
        >
          <div className="flex flex-col items-center px-8 pb-5 pt-10 text-center">
            <span aria-hidden="true" className="relative grid h-[68px] w-[68px] place-items-center">
              <span className="absolute inset-0 rounded-full bg-[radial-gradient(circle_at_50%_50%,var(--jx-accent-soft),transparent_70%)] motion-safe:animate-[jx-breathe_4s_ease-in-out_infinite]" />
              <span className="relative grid h-14 w-14 place-items-center rounded-full bg-[radial-gradient(circle_at_35%_30%,#7dd3fc,var(--jx-accent)_55%,#0040dd)] shadow-[0_8px_24px_rgba(0,122,255,0.35)]">
                <span className="h-4 w-4 rounded-full bg-white/90 shadow-[0_0_12px_rgba(255,255,255,0.7)]" />
              </span>
            </span>
            <h2 id="jasper-welcome-title" className="mt-5 text-[28px] font-bold leading-tight tracking-[-0.02em] text-[color:var(--jx-label)]">
              I'm Jasper.
            </h2>
            {stage === 'loading' ? (
              <div className="mt-2 max-w-md text-[15px] leading-6 text-[color:var(--jx-label-secondary)]" aria-live="polite">
                <p>Checking what's already set up on this Mac…</p>
                {slowCheck && <p className="mt-2 text-[13px] leading-5">Checking the local helper, CLI logins, and AI providers.</p>}
                {checkTimedOut && <div className="mt-5 rounded-[14px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] p-4 text-[13px] text-[color:var(--jx-label)]"><p className="font-semibold">Taking longer than expected.</p><div className="mt-3 flex flex-wrap justify-center gap-2"><button type="button" onClick={refresh} className="jx-button jx-button-secondary max-sm:!min-h-11">Retry</button><button type="button" onClick={() => openViewAndClose('runtime')} className="jx-button jx-button-secondary max-sm:!min-h-11">Open Health</button><button type="button" onClick={() => setStage('steps')} className="jx-button max-sm:!min-h-11">Continue in limited mode</button></div></div>}
              </div>
            ) : (
              <p className="mt-2 max-w-md text-[15px] leading-6 text-[color:var(--jx-label-secondary)]">
                Use an AI login already on this Mac or enter an API key.
              </p>
            )}
          </div>

          {stage === 'welcome' && (
            <>
              <div className="px-8 pb-3">
                <button
                  type="button"
                  onClick={() => chooseProvider('cli')}
                  aria-label="Use my CLI login"
                  className="group flex w-full items-center justify-between gap-4 rounded-[16px] bg-[var(--jx-accent-soft)] p-5 text-left ring-1 ring-inset ring-[color:var(--jx-accent)]/30 transition-[background-color,box-shadow,transform] duration-200 hover:ring-2 hover:ring-[color:var(--jx-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] active:scale-[0.99]"
                >
                  <div>
                    <div className="inline-flex items-center gap-2">
                      <span className="text-[17px] font-semibold text-[color:var(--jx-label)]">Use my CLI login (Claude, Codex, or Gemini)</span>
                      <span className="jx-chip jx-chip-green !text-[11px]">No API key</span>
                    </div>
                    <p className="mt-1 text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">
                      Use Claude Code, Codex, or Gemini CLI for Code Assist Standard or Enterprise accounts. You can use Mac Voice without an API key.
                    </p>
                  </div>
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5 shrink-0 text-[color:var(--jx-accent)] transition-transform group-hover:translate-x-0.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
                </button>
              </div>

              <div className="grid gap-3 px-8 sm:grid-cols-2">
                {PROVIDER_CHOICES.map(choice => (
                  <div key={choice.id} className="flex flex-col items-stretch">
                    <button
                      type="button"
                      onClick={() => chooseProvider(choice.id)}
                      aria-label={`Use ${choice.label}`}
                      aria-describedby={`jasper-welcome-${choice.id}-blurb`}
                      className="group flex min-h-[128px] flex-1 flex-col rounded-[16px] bg-[var(--jx-fill)] p-4 text-left ring-inset transition-[background-color,box-shadow,transform] duration-200 hover:bg-[var(--jx-accent-soft)] hover:ring-2 hover:ring-[color:var(--jx-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] active:scale-[0.98]"
                    >
                      <span className="flex items-center justify-between gap-2">
                        <span
                          aria-hidden="true"
                          className="grid h-9 w-9 place-items-center rounded-[10px] text-white shadow-sm"
                          style={{ background: choice.id === 'openai' ? 'linear-gradient(135deg,#1d1d1f,#3a3a3c)' : 'linear-gradient(135deg,#4285f4,#9b72cb 60%,#d96570)' }}
                        >
                          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor"><path d="M12 2.5c.5 4.6 2.9 7 7.5 7.5v.1c-4.6.5-7 2.9-7.5 7.5h-.1c-.5-4.6-2.9-7-7.5-7.5V10c4.6-.5 7-2.9 7.5-7.5Z" /></svg>
                        </span>
                        <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 text-[color:var(--jx-label-tertiary)] transition-transform group-hover:translate-x-0.5 group-hover:text-[color:var(--jx-accent)]" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m9 6 6 6-6 6" /></svg>
                      </span>
                      <span className="mt-3 block text-[16px] font-semibold text-[color:var(--jx-label)]">{choice.label} API key</span>
                      <span id={`jasper-welcome-${choice.id}-blurb`} className="mt-1 block text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">{choice.blurb}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => window.open(choice.keyUrl, '_blank', 'noopener')}
                      className="mt-1 self-center rounded-full px-3 py-1 text-[12px] font-medium text-[color:var(--jx-accent)] transition-colors hover:bg-[var(--jx-accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px]"
                    >
                      Get an API key →
                    </button>
                  </div>
                ))}
              </div>
              <div className="mt-2 flex flex-col items-center gap-1 border-t-[0.5px] border-[color:var(--jx-separator)] px-8 pb-5 pt-3.5 text-[13px]">
                <button
                  type="button"
                  onClick={() => chooseProvider('compatible')}
                  className="rounded-full px-3 py-1.5 font-medium text-[color:var(--jx-accent)] transition-colors hover:bg-[var(--jx-accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px]"
                >
                  Local Ollama / LM Studio / custom endpoint
                </button>
                <button type="button" onClick={onClose} className="rounded-full px-3 py-1.5 text-[color:var(--jx-label-secondary)] transition-colors hover:bg-[var(--jx-fill)] hover:text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] max-sm:min-h-[44px]">
                  Not now
                </button>
              </div>
            </>
          )}
        </section>
      </div>
    );
  }

  const progress = progressFor(steps);
  const activeStep = steps[activeIndex] || steps[0];
  const firstUnfinishedRequired = steps.findIndex(step => step.required && !step.complete);
  const unfinishedRequiredCount = steps.filter(step => step.required && !step.complete).length;
  const canGoBack = activeIndex > 0;
  const canGoNext = activeIndex < steps.length - 1;

  const goToNext = () => {
    if (canGoNext) setActiveIndex(index => Math.min(index + 1, steps.length - 1));
  };

  return (
    <div className="jx-backdrop fixed inset-0 z-[120] flex items-center justify-center bg-black/30 px-4 py-6">
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="jasper-setup-product jasper-first-run-title"
        className="jx jx-pop-in custom-scrollbar max-h-[92dvh] w-full max-w-5xl overflow-y-auto rounded-[18px] border-[0.5px] border-[color:var(--jx-separator)] bg-[var(--jx-surface-solid)] text-[color:var(--jx-label)] shadow-[var(--jx-shadow-float)] focus:outline-none"
      >
        <style>{`
          .jasper-setup-button {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            min-height: 34px;
            padding: 0 16px;
            border-radius: 999px;
            font-size: 13px;
            font-weight: 600;
            transition: transform 160ms var(--jx-spring), filter 160ms ease, background-color 160ms ease;
          }
          .jasper-setup-button:active { transform: scale(0.97); }
          .jasper-setup-button:focus-visible {
            outline: none;
            box-shadow: 0 0 0 1px var(--jx-accent), 0 0 0 4px var(--jx-accent-soft);
          }
          .jasper-setup-button.primary {
            background: var(--jx-accent);
            color: #ffffff;
          }
          .jasper-setup-button.primary:hover { filter: brightness(1.08); }
          .jasper-setup-button.secondary {
            background: var(--jx-fill);
            color: var(--jx-label);
          }
          .jasper-setup-button.secondary:hover { background: var(--jx-fill-strong); }
          .jasper-setup-button:disabled {
            cursor: not-allowed;
            opacity: 0.4;
            transform: none;
            filter: none;
          }
          @media (max-width: 640px) {
            .jasper-setup-button { min-height: 44px; }
          }
        `}</style>
        <header className="border-b-[0.5px] border-[color:var(--jx-separator)] px-6 py-5">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="min-w-0">
              <div id="jasper-setup-product" className="text-[13px] font-semibold text-[color:var(--jx-accent)]">Jasper Setup</div>
              <h2 id="jasper-first-run-title" className="mt-1 text-[24px] font-bold leading-tight tracking-[-0.02em] text-[color:var(--jx-label)] outline-none">
                Quick setup in 4 steps
              </h2>
              <p className="mt-1 max-w-2xl text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">
                Step 1 gets Jasper working; Mac access, testing voice and connecting Calendar or Mail are optional.
              </p>
            </div>
            <div className="w-full rounded-[12px] bg-[var(--jx-fill)] px-4 py-3 lg:w-60">
              <div className="flex items-center justify-between text-[12px] font-semibold text-[color:var(--jx-label-secondary)]">
                <span>Setup progress</span>
                <span>{progress.complete}/{progress.total}</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--jx-fill-strong)]" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.complete}>
                <div className="h-full rounded-full bg-[var(--jx-accent)] transition-all motion-reduce:transition-none" style={{ width: `${progress.pct}%` }} />
              </div>
              <div className="mt-2 text-[12px] text-[color:var(--jx-label-secondary)]">
                {readiness.updatedAt ? `Checked ${readiness.updatedAt}` : 'Checking…'}
              </div>
            </div>
          </div>
        </header>

        {readiness.error && (
          <div aria-live="polite" className="mx-6 mt-5 rounded-[12px] bg-[color-mix(in_srgb,var(--jx-red)_14%,transparent)] px-4 py-3 text-[13px] leading-5 text-[color:var(--jx-label)]">
            {readiness.error}
          </div>
        )}

        {actionError && (
          <div aria-live="polite" className="mx-6 mt-5 rounded-[12px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] px-4 py-3 text-[13px] leading-5 text-[color:var(--jx-label)]">
            {actionError}
          </div>
        )}

        {actionNotice && (
          <div aria-live="polite" className="mx-6 mt-5 rounded-[12px] bg-[var(--jx-accent-soft)] px-4 py-3 text-[13px] leading-5 text-[color:var(--jx-label)]">
            {actionNotice}
          </div>
        )}

        <div className="grid gap-6 px-6 py-5 lg:grid-cols-[260px_minmax(0,1fr)]">
          <div className="order-2 lg:order-1">
            <SetupRail steps={steps} activeIndex={activeIndex} onSelect={setActiveIndex} />
          </div>

          <main className="order-1 min-w-0 lg:order-2 lg:pt-1">
            <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[color:var(--jx-accent)]">{activeStep.eyebrow}</div>
                <h3 ref={stepHeadingRef} tabIndex={-1} className="mt-1 text-[24px] font-bold leading-tight tracking-[-0.02em] text-[color:var(--jx-label)] outline-none">{activeStep.title}</h3>
                <div className="mt-3 flex flex-wrap gap-2">
                  <span className={`${toneClass(activeStep.complete, activeStep.attention)} !text-[12px]`}>
                    {activeStep.status}
                  </span>
                  <span className="jx-chip !text-[12px]">
                    {activeStep.required ? 'Required' : 'Optional'}
                  </span>
                </div>
              </div>
              {firstUnfinishedRequired >= 0 && firstUnfinishedRequired !== activeIndex && (
                <button type="button" onClick={() => setActiveIndex(firstUnfinishedRequired)} className="jasper-setup-button secondary">
                  Go to required step
                </button>
              )}
            </div>

            <p className="mt-4 text-[15px] leading-6 text-[color:var(--jx-label)]">{activeStep.description}</p>
            <div className="mt-3 rounded-[12px] bg-[var(--jx-fill)] p-4 text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">
              {activeStep.detail}
            </div>

            <div className="mt-5 flex flex-wrap gap-2">
              {activeStep.actions}
              <details className="mt-4"><summary className="cursor-pointer">Mac permissions and CLI checks</summary><MacAccessPanel /></details>
            </div>
          </main>
        </div>

        <footer className="flex flex-col gap-3 border-t-[0.5px] border-[color:var(--jx-separator)] px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-[13px] text-[color:var(--jx-label-secondary)]">
            {canFinish
              ? 'Jasper is ready! Click Finish setup now, or test voice and Calendar first.'
              : unfinishedRequiredCount
                ? 'Connect a CLI login or API key in Step 1 to start using Jasper.'
                : 'Waiting for the local helper check on this Mac.'}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onClose} className="jasper-setup-button secondary">
              Close for now
            </button>
            {canGoBack && (
              <button type="button" onClick={() => setActiveIndex(index => Math.max(0, index - 1))} className="jasper-setup-button secondary">
                Back
              </button>
            )}
            {canGoNext && (
              <button type="button" onClick={goToNext} className="jasper-setup-button secondary">
                Next
              </button>
            )}
            <button type="button" disabled={!canFinish} onClick={() => void finishSetup()} className="jasper-setup-button primary">
              Finish setup
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
};

const SetupRail: React.FC<{
  steps: WizardStep[];
  activeIndex: number;
  onSelect: (index: number) => void;
}> = ({ steps, activeIndex, onSelect }) => (
  <nav aria-label="Setup steps" className="rounded-[12px] bg-[var(--jx-fill)] p-1.5">
    <div className="mb-1 px-2.5 pt-1.5 text-[12px] font-semibold text-[color:var(--jx-label-secondary)]">4-Step Setup</div>
    <div className="space-y-0.5">
      {steps.map((step, index) => {
        const active = index === activeIndex;
        return (
          <button
            key={step.id}
            type="button"
            onClick={() => onSelect(index)}
            aria-current={active ? 'step' : undefined}
            className={`flex w-full items-start gap-3 rounded-[8px] px-2.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] ${
              active ? 'bg-[var(--jx-accent-soft)]' : 'hover:bg-[var(--jx-fill)]'
            }`}
          >
            <span className={`mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] font-semibold tabular-nums ${
              step.complete ? 'bg-[var(--jx-green)] text-white' : active ? 'bg-[var(--jx-accent)] text-white' : 'bg-[var(--jx-fill-strong)] text-[color:var(--jx-label-secondary)]'
            }`}>
              {index + 1}
            </span>
            <span className="min-w-0">
              <span className="block text-[13px] font-semibold text-[color:var(--jx-label)]">{step.title}</span>
              <span className="mt-1 flex flex-wrap gap-1">
                <span className={`${toneClass(step.complete, step.attention)} !text-[12px]`}>
                  {step.status}
                </span>
                {step.required && (
                  <span className="jx-chip !text-[12px]">
                    Required
                  </span>
                )}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  </nav>
);

const StatusLine: React.FC<{ label: string; ready: boolean; optional?: boolean }> = ({ label, ready, optional = false }) => (
  <div className="flex items-center justify-between gap-3 rounded-[10px] bg-[var(--jx-fill)] px-3 py-2">
    <span className="text-[13px] text-[color:var(--jx-label)]">{label}</span>
    <span className={`jx-chip !text-[12px] ${ready ? 'jx-chip-green' : optional ? '' : 'jx-chip-orange'}`}>
      {ready ? 'Ready' : optional ? 'Optional' : 'Needed'}
    </span>
  </div>
);

const LocalSessionCard: React.FC<{
  provider?: ProviderAccessRecord;
  route?: ProviderAccessRoute;
  active?: boolean;
  busy?: boolean;
  disabled?: boolean;
  label: string;
  setupCommand: string;
  onUse: () => void;
}> = ({ provider, route, active = false, busy = false, disabled = false, label, setupCommand, onUse }) => {
  const installed = Boolean(provider?.installed || route?.installed);
  const signedIn = Boolean(provider?.signedIn || route?.signedIn || route?.configured);
  const statusChecked = provider?.statusChecked !== false;
  const googleLogin = provider?.id === 'gemini-cli';
  const badge = active && signedIn
    ? 'Selected'
    : signedIn
      ? googleLogin ? 'Cached login' : 'Signed in'
      : installed
        ? statusChecked ? 'Sign in needed' : 'Installed'
        : 'Install needed';
  const badgeClass = signedIn
    ? 'jx-chip-green'
    : installed
      ? 'jx-chip-orange'
      : '';

  return (
    <div className={`flex flex-col justify-between rounded-[12px] bg-[var(--jx-fill)] p-4 ${active ? 'ring-2 ring-[color:var(--jx-accent)]' : ''}`}>
      <div>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="text-[14px] font-semibold text-[color:var(--jx-label)]">{provider?.label || label}</div>
          <span className={`jx-chip shrink-0 !text-[11px] ${badgeClass}`}>{badge}</span>
        </div>
        <p className="mt-1.5 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
          {signedIn ? (googleLogin ? 'Cached Google login found. Code Assist access is checked when you first use it.' : 'Login verified on this Mac.') : route?.userAction || `Install the CLI and sign in with ${setupCommand} in Terminal.`}
          {installed && provider?.id === 'gemini-cli' && ' Requires Gemini CLI 0.72.1 or a later 0.72 patch with Code Assist Standard or Enterprise.'}
          {installed && provider?.id === 'codex-cli' && ' Requires Codex CLI 0.174.0 with a ChatGPT login. Use the default model or gpt-6.2-sol.'}
        </p>
      </div>
      <button
        type="button"
        disabled={disabled || !installed || busy}
        onClick={onUse}
        className={`jasper-setup-button mt-3 w-full ${active ? 'secondary' : 'primary'}`}
      >
        {busy ? 'Applying…' : active && signedIn ? `Using ${provider?.label || 'CLI'}` : label}
      </button>
    </div>
  );
};

const CostCalculator: React.FC<{
  preset: CostPresetId;
  presetConfig: (typeof COST_PRESETS)[CostPresetId];
  inputRate: number;
  outputRate: number;
  dailyRequests: string;
  avgInputTokens: string;
  avgOutputTokens: string;
  activeDaysPerMonth: string;
  customInputRate: string;
  customOutputRate: string;
  optionalCodeRuns: string;
  optionalCodeBudget: string;
  monthlyRequests: number;
  monthlyInputTokens: number;
  monthlyOutputTokens: number;
  monthlyTextCost: number;
  optionalCodeCost: number;
  estimatedMonthlyCost: number;
  onPresetChange: (value: CostPresetId) => void;
  onDailyRequestsChange: (value: string) => void;
  onAvgInputTokensChange: (value: string) => void;
  onAvgOutputTokensChange: (value: string) => void;
  onActiveDaysPerMonthChange: (value: string) => void;
  onCustomInputRateChange: (value: string) => void;
  onCustomOutputRateChange: (value: string) => void;
  onOptionalCodeRunsChange: (value: string) => void;
  onOptionalCodeBudgetChange: (value: string) => void;
}> = ({
  preset,
  presetConfig,
  inputRate,
  outputRate,
  dailyRequests,
  avgInputTokens,
  avgOutputTokens,
  activeDaysPerMonth,
  customInputRate,
  customOutputRate,
  optionalCodeRuns,
  optionalCodeBudget,
  monthlyRequests,
  monthlyInputTokens,
  monthlyOutputTokens,
  monthlyTextCost,
  optionalCodeCost,
  estimatedMonthlyCost,
  onPresetChange,
  onDailyRequestsChange,
  onAvgInputTokensChange,
  onAvgOutputTokensChange,
  onActiveDaysPerMonthChange,
  onCustomInputRateChange,
  onCustomOutputRateChange,
  onOptionalCodeRunsChange,
  onOptionalCodeBudgetChange,
}) => (
  <div className="rounded-[12px] bg-[var(--jx-surface-solid)] p-4">
    <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
      <div>
        <div className="text-[15px] font-semibold text-[color:var(--jx-label)]">API cost calculator</div>
        <p className="mt-1 text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">
          This estimate covers pay-per-use API keys. Check your CLI account for usage limits or additional charges.
        </p>
      </div>
      <div className="rounded-[10px] bg-[var(--jx-accent-soft)] px-3 py-2 text-right">
        <div className="text-[12px] font-medium text-[color:var(--jx-accent)]">Estimated monthly</div>
        <div className="text-[22px] font-bold tabular-nums text-[color:var(--jx-label)]">{money(estimatedMonthlyCost)}</div>
      </div>
    </div>

    <div className="mt-4 grid gap-3 md:grid-cols-4">
      <label className="block md:col-span-2">
        <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Pricing preset</span>
        <select
          value={preset}
          onChange={event => onPresetChange(event.target.value as CostPresetId)}
          className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-fill)] !text-[14px]"
        >
          <option value="openai">OpenAI GPT-5.2 text estimate</option>
          <option value="gemini">Gemini 2.5 Flash text estimate</option>
          <option value="custom">Custom provider rates</option>
        </select>
      </label>
      <NumberField label="Requests / day" value={dailyRequests} onChange={onDailyRequestsChange} />
      <NumberField label="Days / month" value={activeDaysPerMonth} onChange={onActiveDaysPerMonthChange} />
      <NumberField label="Avg input tokens" value={avgInputTokens} onChange={onAvgInputTokensChange} />
      <NumberField label="Avg output tokens" value={avgOutputTokens} onChange={onAvgOutputTokensChange} />
      {preset === 'custom' && (
        <>
          <NumberField label="Input $ / 1M" value={customInputRate} onChange={onCustomInputRateChange} step="0.01" />
          <NumberField label="Output $ / 1M" value={customOutputRate} onChange={onCustomOutputRateChange} step="0.01" />
        </>
      )}
      <NumberField label="Optional code runs" value={optionalCodeRuns} onChange={onOptionalCodeRunsChange} />
      <NumberField label="Budget / code run" value={optionalCodeBudget} onChange={onOptionalCodeBudgetChange} step="0.01" />
    </div>

    <div className="mt-4 grid gap-2 text-[12px] leading-5 text-[color:var(--jx-label-secondary)] md:grid-cols-3">
      <div className="rounded-[10px] bg-[var(--jx-fill)] px-3 py-2">
        {monthlyRequests.toLocaleString()} requests/month
      </div>
      <div className="rounded-[10px] bg-[var(--jx-fill)] px-3 py-2">
        {(monthlyInputTokens / 1_000_000).toFixed(2)}M input tokens + {(monthlyOutputTokens / 1_000_000).toFixed(2)}M output tokens
      </div>
      <div className="rounded-[10px] bg-[var(--jx-fill)] px-3 py-2">
        API {money(monthlyTextCost)} + optional code allowance {money(optionalCodeCost)}
      </div>
    </div>
    <p className="mt-3 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
      {presetConfig.note} Estimate rates: input {money(inputRate)} / 1M tokens, output {money(outputRate)} / 1M tokens.
    </p>
  </div>
);

const NumberField: React.FC<{
  label: string;
  value: string;
  onChange: (value: string) => void;
  step?: string;
}> = ({ label, value, onChange, step = '1' }) => (
  <label className="block">
    <span className="text-[13px] font-medium text-[color:var(--jx-label)]">{label}</span>
    <input
      type="number"
      min="0"
      step={step}
      value={value}
      onChange={event => onChange(event.target.value)}
      className="jx-input mt-1.5 !min-h-[36px] !bg-[var(--jx-fill)] !text-[14px]"
    />
  </label>
);
