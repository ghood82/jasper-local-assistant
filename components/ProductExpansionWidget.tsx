import { memoryConnectorConsent } from '../utils/memoryConnectorConsent';
import React, { useEffect, useMemo, useState } from 'react';
import { AuditEvent, ClosureItem, ConnectorRegistryEntry, JasperCapabilityStatus, JasperProfileSetupGuide, JasperProfileSetupStep, JasperProfileStatus, LifelogSession, MemoryVaultRecord, VisionFrameMeta, VisionSession, WorkflowTemplate } from '../types';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { useSemiHeadlessMode } from '../hooks/useSemiHeadlessMode';
import { useOwnedConfirmation } from './Notifications';

interface ProductExpansionWidgetProps {
  isVisionActive: boolean;
  lastVisionFrame?: VisionFrameMeta | null;
  lastScreenFrame?: VisionFrameMeta | null;
  onStartCamera: () => Promise<boolean>;
  onStopCamera: () => void;
  onPreviewScreen: () => Promise<void>;
}

type FeatureState = {
  loading: boolean;
  error: string;
  nativeContext: any | null;
  connectors: ConnectorRegistryEntry[];
  connectorsWarning: string;
  visionSessions: VisionSession[];
  workflowTemplates: WorkflowTemplate[];
  lifelogSessions: LifelogSession[];
  closureItems: ClosureItem[];
  memoryRecords: MemoryVaultRecord[];
  memoryWarning: string;
  auditEvents: AuditEvent[];
  trust: any | null;
  runtimeStatus: any | null;
  capabilityProfiles: JasperProfileStatus[];
  capabilityStatuses: JasperCapabilityStatus[];
  capabilitySummary: any | null;
  setupGuide: JasperProfileSetupGuide | null;
  setupDiagnostics: Record<string, any>;
  waveMemory: any | null;
  connectorManifests: any[];
  docs: any[];
  mobilePairings: any[];
  memoryStorage: any | null;
  memoryConnectors: any[];
  updatedAt: string;
  notice: string;
};

const emptyState: FeatureState = {
  loading: true,
  error: '',
  nativeContext: null,
  connectors: [],
  connectorsWarning: '',
  visionSessions: [],
  workflowTemplates: [],
  lifelogSessions: [],
  closureItems: [],
  memoryRecords: [],
  memoryWarning: '',
  auditEvents: [],
  trust: null,
  runtimeStatus: null,
  capabilityProfiles: [],
  capabilityStatuses: [],
  capabilitySummary: null,
  setupGuide: null,
  setupDiagnostics: {},
  waveMemory: null,
  connectorManifests: [],
  docs: [],
  mobilePairings: [],
  memoryStorage: null,
  memoryConnectors: [],
  updatedAt: '',
  notice: '',
};

const statusDot = (status: string) => {
  const value = String(status || '').toLowerCase();
  if (['connected', 'available', 'active', 'complete', 'ok'].includes(value)) return 'bg-emerald-300';
  if (['browser-managed', 'permission-required', 'staged', 'suggested'].includes(value)) return 'bg-amber-300';
  if (['disabled', 'failed', 'kill-switch-active'].includes(value)) return 'bg-rose-400';
  return 'bg-slate-400';
};

const riskClass = (risk: string) => {
  if (risk === 'high') return 'border-rose-400/40 text-rose-100';
  if (risk === 'medium') return 'border-amber-300/35 text-amber-100';
  return 'border-cyan-600/40 text-cyan-200';
};

const GMAIL_APP_SETUP_MESSAGE = "Gmail is waiting on Jasper's Google app setup. Once that is configured, the user only needs to approve access in Google.";
const GMAIL_APPROVAL_STARTED_MESSAGE = 'Google sign-in opened. Approve access there, then return to Jasper.';
const isGmailAppSetupError = (message: string) => /Google OAuth app setup|GOOGLE_CLIENT_ID|Google OAuth Client ID|Gmail setup|missing OAuth Client ID|redirect_uri_mismatch|redirect URI/i.test(message);

const formatTime = (value?: string) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const productExpansionTabs = ['profiles', 'trust', 'ops', 'wave', 'vision', 'memory', 'docs', 'workflows', 'mobile'] as const;
const productExpansionTabLabels: Record<typeof productExpansionTabs[number], string> = {
  profiles: 'Profiles',
  trust: 'Trust',
  ops: 'Ops',
  wave: 'Wave',
  vision: 'Vision',
  memory: 'Memory',
  docs: 'Docs',
  workflows: 'Workflows',
  mobile: 'Mobile',
};

export const ProductExpansionWidget: React.FC<ProductExpansionWidgetProps> = ({
  isVisionActive,
  lastVisionFrame,
  lastScreenFrame,
  onStartCamera,
  onStopCamera,
  onPreviewScreen,
}) => {
  const { confirm: confirmDialog, perform: performConfirmedAction } = useOwnedConfirmation();
  const [state, setState] = useState<FeatureState>(emptyState);
  const [busy, setBusy] = useState('');
  const [activeTab, setActiveTab] = useState<'profiles' | 'trust' | 'ops' | 'wave' | 'vision' | 'memory' | 'docs' | 'workflows' | 'mobile'>('profiles');
  const [memoryKind, setMemoryKind] = useState('memories,todos,reminders,meetings');
  const [memoryQuery, setMemoryQuery] = useState('');
  // Debounced copy that drives the refresh effect: refresh() issues 14 agent
  // calls, so firing it on every keystroke floods the local agent.
  const [debouncedMemoryQuery, setDebouncedMemoryQuery] = useState('');
  const [lifelogNote, setLifelogNote] = useState('');
  const { requestedDashboardView, requestSeq } = useSemiHeadlessMode();
  const [linkSource, setLinkSource] = useState<MemoryVaultRecord | null>(null);
  const [linkTarget, setLinkTarget] = useState('');
  const [newStorageRoot, setNewStorageRoot] = useState('');
  const [storageMode, setStorageMode] = useState('adopt');
  const [connectorForm, setConnectorForm] = useState({ name: '', url: '', accessKey: '', syncMode: 'mirror' });

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedMemoryQuery(memoryQuery), 300);
    return () => window.clearTimeout(timer);
  }, [memoryQuery]);

  const refresh = async () => {
    setState(current => ({ ...current, loading: true, error: '' }));
    // allSettled so one failing status call does not blank the 13 that worked.
    const settled = await Promise.allSettled([
      executeLocalAgentAction('native_context_status', {}, 7000),
      executeLocalAgentAction('list_connectors', {}, 9000),
      executeLocalAgentAction('list_connector_manifests', {}, 9000),
      executeLocalAgentAction('capability_profile_status', {}, 9000),
      executeLocalAgentAction('runtime_status', {}, 12000),
      executeLocalAgentAction('wave_memory_status', {}, 9000),
      executeLocalAgentAction('list_vision_sessions', { limit: 8 }, 7000),
      executeLocalAgentAction('list_workflow_templates', { limit: 6 }, 7000),
      executeLocalAgentAction('list_lifelog_sessions', { limit: 6 }, 7000),
      executeLocalAgentAction('list_memory_records', { kind: memoryKind, query: memoryQuery, limit: 8 }, 9000),
      executeLocalAgentAction('list_docs', { limit: 8 }, 9000),
      executeLocalAgentAction('mobile_pairing_status', {}, 7000),
      executeLocalAgentAction('trust_center_status', {}, 12000),
      executeLocalAgentAction('list_audit_events', { limit: 8 }, 7000),
      executeLocalAgentAction('get_memory_storage_config', {}, 9000),
    ]);
    const valueOf = (index: number): any => (
      settled[index].status === 'fulfilled' ? (settled[index] as PromiseFulfilledResult<any>).value : {}
    );
    const firstFailure = settled.find(result => result.status === 'rejected') as PromiseRejectedResult | undefined;
    const allFailed = settled.every(result => result.status === 'rejected');
    const memoryFailure = settled[9].status === 'rejected' ? settled[9].reason : undefined;
    const [nativeStatus, connectors, manifests, profiles, runtime, waveMemory, sessions, templates, lifelog, memories, docs, mobile, trust, audit, memoryStorageConfig] =
      settled.map((_, index) => valueOf(index));
    setState(current => ({
      ...current,
      loading: false,
      error: allFailed
        ? (firstFailure?.reason?.message || 'Product expansion status unavailable.')
        : '',
      notice: current.notice,
      nativeContext: nativeStatus.nativeContext || current.nativeContext || null,
      connectors: Array.isArray(connectors.connectors) ? connectors.connectors : current.connectors,
      // The agent's message names the unreadable file (never its contents) and how to recover.
      connectorsWarning: Array.isArray(connectors.connectors)
        ? (Array.isArray(connectors.unreadableFiles) && connectors.unreadableFiles.length ? String(connectors.message || '') : '')
        : current.connectorsWarning,
      connectorManifests: Array.isArray(manifests.manifests) ? manifests.manifests : current.connectorManifests,
      capabilityProfiles: Array.isArray(profiles.profiles) ? profiles.profiles : current.capabilityProfiles,
      capabilityStatuses: Array.isArray(profiles.capabilities) ? profiles.capabilities : current.capabilityStatuses,
      capabilitySummary: profiles.summary || current.capabilitySummary || null,
      runtimeStatus: runtime.runtime || current.runtimeStatus || null,
      waveMemory: settled[5].status === 'fulfilled' ? waveMemory : current.waveMemory,
      visionSessions: Array.isArray(sessions.visionSessions) ? sessions.visionSessions : current.visionSessions,
      workflowTemplates: Array.isArray(templates.workflowTemplates) ? templates.workflowTemplates : current.workflowTemplates,
      lifelogSessions: Array.isArray(lifelog.lifelogSessions) ? lifelog.lifelogSessions : current.lifelogSessions,
      memoryRecords: Array.isArray(memories.records) ? memories.records : [],
      memoryWarning: settled[9].status === 'rejected'
        ? Array.isArray(memoryFailure?.unavailableKinds) && memoryFailure.unavailableKinds.length
          ? 'The selected vault indexes could not be read. Select other kinds or repair the affected indexes.'
          : 'Could not load vault records from the local agent. Check the connection and try Sync again.'
        : Array.isArray(memories.unavailableKinds) && memories.unavailableKinds.length
          ? `Some records are unavailable: ${memories.unavailableKinds.join(', ')}. Showing readable kinds only.` : '',
      docs: Array.isArray(docs.docs) ? docs.docs : current.docs,
      mobilePairings: Array.isArray(mobile.pairings) ? mobile.pairings : current.mobilePairings,
      memoryStorage: memoryStorageConfig.storage || current.memoryStorage,
      memoryConnectors: Array.isArray(memoryStorageConfig.connectors) ? memoryStorageConfig.connectors : current.memoryConnectors,
      trust: settled[12].status === 'fulfilled' ? trust : current.trust,
      auditEvents: Array.isArray(audit.auditEvents) ? audit.auditEvents : current.auditEvents,
      updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    }));
  };

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 45000);
    return () => window.clearInterval(timer);
  }, [memoryKind, debouncedMemoryQuery]);

  useEffect(() => {
    if (requestedDashboardView !== 'memory') return;
    setActiveTab('memory');
    void refresh();
  }, [requestedDashboardView, requestSeq]);

  useEffect(() => {
    const onGmailOAuthMessage = (event: MessageEvent) => {
      if (event.data?.source !== 'jasper-gmail-oauth') return;
      setState(current => ({
        ...current,
        notice: event.data?.ok
          ? 'Gmail connected. Refreshing Jasper setup state.'
          : 'Gmail setup did not complete. Check the Google sign-in tab.',
      }));
      refresh();
    };
    window.addEventListener('message', onGmailOAuthMessage);
    return () => window.removeEventListener('message', onGmailOAuthMessage);
  }, [memoryKind, memoryQuery]);

  const connectedCount = useMemo(() => (
    state.connectors.filter(connector => connector.configured === true || connector.status === 'connected' || connector.status === 'available').length
  ), [state.connectors]);
  const activeVision = state.visionSessions.filter(session => session.status === 'active');
  const activeLifelog = state.lifelogSessions.find(session => session.status === 'active');
  const sensitiveAudit = state.auditEvents.filter(event => event.riskLevel !== 'low').length;
  const providerReadyCount = ['openaiConfigured', 'geminiConfigured', 'elevenLabsConfigured']
    .filter(key => state.runtimeStatus?.providers?.[key]).length;
  const readyProfileCount = state.capabilityProfiles.filter(profile => profile.status === 'ready').length;

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setState(current => ({ ...current, error: '', notice: '' }));
    try {
      await fn();
      await refresh();
    } catch (error: any) {
      setState(current => ({ ...current, error: error?.message || `${label} failed.` }));
    } finally {
      setBusy('');
    }
  };

  const refreshTrustState = async (notice = '') => {
    const [trust, audit] = await Promise.all([
      executeLocalAgentAction('trust_center_status', {}, 12000),
      executeLocalAgentAction('list_audit_events', { limit: 8 }, 7000),
    ]);
    setState(current => ({
      ...current,
      loading: false,
      error: '',
      notice: notice || current.notice,
      trust,
      auditEvents: Array.isArray(audit.auditEvents) ? audit.auditEvents : current.auditEvents,
      updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    }));
  };

  const loadProfileSetupGuide = (profile: JasperProfileStatus) => runAction(`setup-${profile.id}`, async () => {
    const result = await executeLocalAgentAction('profile_setup_guide', { profileId: profile.id }, 9000);
    setState(current => ({
      ...current,
      setupGuide: result as JasperProfileSetupGuide,
      notice: result.message || `${profile.name} setup guide loaded.`,
    }));
  });

  const runProfileSetupStep = (step: JasperProfileSetupStep) => runAction(`setup-step-${step.id}`, async () => {
    if (!step.localAction) return;
    const actionArgs = {
      ...(step.localAction.args || {}),
      ...(step.localAction.requiresConfirmation ? { confirmed: true } : {}),
    };
    let result: any;
    try {
      result = await executeLocalAgentAction(step.localAction.action, actionArgs, 12000);
    } catch (error: any) {
      if (step.localAction.action !== 'start_email_oauth' || !isGmailAppSetupError(String(error?.message || ''))) {
        throw error;
      }
      result = {
        ok: false,
        status: 'needs-app-setup',
        message: GMAIL_APP_SETUP_MESSAGE,
        userActionRequired: false,
        ownerActionRequired: true,
      };
    }
    if (result.authUrl) {
      const popup = window.open(result.authUrl, 'jasper-gmail-oauth', 'width=720,height=820');
      if (!popup) throw new Error('Google sign-in could not open. Allow pop-ups for Jasper, then try again.');
      result = { ...result, message: GMAIL_APPROVAL_STARTED_MESSAGE };
    }
    const guide = await executeLocalAgentAction('profile_setup_guide', { profileId: step.profileId }, 9000);
    setState(current => ({
      ...current,
      setupGuide: guide as JasperProfileSetupGuide,
      setupDiagnostics: {
        ...current.setupDiagnostics,
        [step.id]: Array.isArray(result.diagnostics) && result.diagnostics.length === 1 ? result.diagnostics[0] : result,
      },
      notice: result.message || step.localAction?.expectedResult || `${step.connectorName} setup action finished.`,
    }));
  });

  const captureNativeContext = () => runAction('native', async () => {
    const result = await executeLocalAgentAction('capture_native_context', { includeClipboard: false }, 7000);
    setState(current => ({ ...current, nativeContext: result.nativeContext || current.nativeContext }));
  });

  const checkConnector = (connector: ConnectorRegistryEntry) => runAction(`check-${connector.id}`, async () => {
    const result = await executeLocalAgentAction('check_connector', { connectorId: connector.id }, 9000);
    setState(current => ({ ...current, notice: result.message || `${connector.name} checked.` }));
  });

  const revokeConnector = async (connector: ConnectorRegistryEntry) => {
    if (!(await confirmDialog({ title: `Disable all Jasper actions for ${connector.name}?`, message: 'Provider-side access still has to be revoked using the listed steps.', confirmLabel: 'Disable', tone: 'danger' }))) return;
    runAction(`revoke-${connector.id}`, async () => {
      const result = await performConfirmedAction(() => executeLocalAgentAction('revoke_connector', { connectorId: connector.id }, 9000), `${connector.name} disabled.`);
      setState(current => ({ ...current, notice: result.message || `${connector.name} disabled.` }));
    });
  };

  const restoreConnector = (connector: ConnectorRegistryEntry) => runAction(`restore-${connector.id}`, async () => {
    const result = await executeLocalAgentAction('restore_connector', { connectorId: connector.id }, 9000, { dashboard: true });
    setState(current => ({ ...current, notice: result.message || `${connector.name} defaults restored.` }));
  });

  const toggleKillSwitch = async () => {
    const isActive = Boolean(state.trust?.security?.killSwitch);
    const enableKillSwitch = !isActive;
    const confirmed = enableKillSwitch
      ? await confirmDialog({ title: 'Enable the Jasper kill switch?', message: 'This immediately blocks local-agent actions until you disable it again. It stays on if Jasper restarts.', confirmLabel: 'Enable kill switch', tone: 'danger' })
      : await confirmDialog({ title: 'Turn off the Jasper kill switch?', message: 'Local-agent actions will run again under your saved permissions. Jasper cannot turn the kill switch off by itself.', confirmLabel: 'Turn off kill switch', tone: 'danger' });
    if (!confirmed) return;

    setBusy('kill-switch');
    setState(current => ({ ...current, error: '', notice: '' }));
    try {
      const result = await performConfirmedAction(() => executeLocalAgentAction('set_kill_switch', { enabled: enableKillSwitch }, 7000, { dashboard: !enableKillSwitch }), enableKillSwitch ? 'Kill switch enabled.' : 'Kill switch disabled.');
      if (enableKillSwitch) {
        await refreshTrustState(result.message || 'Jasper kill switch enabled.');
      } else {
        await refresh();
        setState(current => ({ ...current, notice: result.message || 'Jasper kill switch disabled.' }));
      }
    } catch (error: any) {
      setState(current => ({ ...current, error: error?.message || 'kill-switch failed.' }));
    } finally {
      setBusy('');
    }
  };

  const exportAudit = () => runAction('export-audit', async () => {
    const result = await executeLocalAgentAction('export_audit_events', { limit: 200 }, 9000);
    setState(current => ({ ...current, notice: result.message || 'Audit events exported.' }));
  });

  const startScreenSession = () => runAction('screen', async () => {
    await executeLocalAgentAction('start_vision_session', { source: 'screen', scope: 'all-displays', analysisMode: 'general' }, 7000);
    await onPreviewScreen();
  });

  const startCameraSession = () => runAction('camera', async () => {
    await executeLocalAgentAction('start_vision_session', { source: 'camera', scope: 'camera', analysisMode: 'general' }, 7000);
    await onStartCamera();
  });

  const stopVisionSession = () => runAction('stop-vision', async () => {
    await executeLocalAgentAction('stop_vision_session', {}, 7000);
    onStopCamera();
  });

  const seedOrRunWorkflow = () => runAction('workflow', async () => {
    if (!state.workflowTemplates.length) {
      await executeLocalAgentAction('start_workflow_recording', {
        name: 'Prep my day',
        description: 'Read calendar, todos, reminders, and latest meeting actions, then draft a daily plan.',
        triggerPhrases: ['prep my day', 'prepare my day'],
      }, 7000);
      await executeLocalAgentAction('stop_workflow_recording', { seedPrepDay: true }, 7000);
      return;
    }
    await executeLocalAgentAction('run_workflow_template', { templateId: state.workflowTemplates[0].id }, 9000);
  });

  const toggleLifelog = () => runAction('lifelog', async () => {
    if (activeLifelog) {
      await executeLocalAgentAction('stop_lifelog_session', { sessionId: activeLifelog.id }, 9000);
    } else {
      await executeLocalAgentAction('start_lifelog_session', {
        sessionType: 'focus',
        title: 'Focus session',
        captureTypes: ['manual-notes'],
      }, 7000);
    }
  });

  const appendLifelogNote = () => runAction('lifelog-note', async () => {
    if (!activeLifelog || !lifelogNote.trim()) return;
    await executeLocalAgentAction('append_lifelog_event', {
      sessionId: activeLifelog.id,
      content: lifelogNote.trim(),
      source: 'manual-widget',
    }, 7000);
    setLifelogNote('');
  });

  const exportLifelog = (session: LifelogSession) => runAction(`export-log-${session.id}`, async () => {
    if (!(await confirmDialog({ title: `Export lifelog "${session.title}"?`, message: 'This saves the session to a local file.', confirmLabel: 'Export' }))) return;
    const result = await executeLocalAgentAction('export_lifelog_session', { sessionId: session.id, confirmed: true }, 9000);
    setState(current => ({ ...current, notice: result.message || 'Lifelog exported.' }));
  });

  const deleteLifelog = async (session: LifelogSession) => {
    if (!(await confirmDialog({ title: `Delete lifelog "${session.title}"?`, message: 'This deletes the session and its tracked local artifact.', confirmLabel: 'Delete', tone: 'danger' }))) return;
    runAction(`delete-log-${session.id}`, async () => {
      await performConfirmedAction(() => executeLocalAgentAction('delete_lifelog_session', { sessionId: session.id, confirmed: true }, 9000), 'Lifelog deleted.');
    });
  };

  const buildClosureQueue = () => runAction('closure', async () => {
    const result = await executeLocalAgentAction('build_closure_queue', {}, 10000);
    setState(current => ({
      ...current,
      closureItems: Array.isArray(result.closureItems) ? result.closureItems : current.closureItems,
    }));
  });

  const stageClosure = (item: ClosureItem) => runAction(`stage-${item.id}`, async () => {
    await executeLocalAgentAction('stage_closure_action', { id: item.id }, 7000);
    const result = await executeLocalAgentAction('build_closure_queue', {}, 10000);
    setState(current => ({ ...current, closureItems: Array.isArray(result.closureItems) ? result.closureItems : current.closureItems }));
  });

  const confirmClosure = (item: ClosureItem) => runAction(`confirm-${item.id}`, async () => {
    const step = closureStep(item);
    if (!(await confirmDialog({ title: `${step.label}: "${item.title}"?`, message: step.detail, confirmLabel: step.label }))) return;
    await executeLocalAgentAction('confirm_closure_action', { id: item.id, confirmed: true }, 7000);
    // The step can complete or add a todo or reminder; let the Tasks list catch up.
    window.dispatchEvent(new Event(TASKS_CHANGED_EVENT));
    const result = await executeLocalAgentAction('build_closure_queue', {}, 10000);
    setState(current => ({
      ...current,
      notice: `Done: ${item.title}.`,
      closureItems: Array.isArray(result.closureItems) ? result.closureItems : current.closureItems,
    }));
  });

  const dismissClosure = (item: ClosureItem) => runAction(`dismiss-${item.id}`, async () => {
    await executeLocalAgentAction('dismiss_closure_item', { id: item.id, reason: 'Ignored from the loose ends list.' }, 7000);
    const result = await executeLocalAgentAction('build_closure_queue', {}, 10000);
    setState(current => ({ ...current, closureItems: Array.isArray(result.closureItems) ? result.closureItems : current.closureItems }));
  });

  const archiveMemory = (record: MemoryVaultRecord) => runAction(`archive-${record.id}`, async () => {
    const result = await executeLocalAgentAction('archive_memory_record', { id: record.id, kind: record.kind || 'memory' }, 9000);
    setState(current => ({ ...current, notice: result.message || 'Memory record archived.' }));
  });

  const connectMemories = () => {
    if (!linkSource || !linkTarget.trim()) return;
    runAction('connect-memories', async () => {
      const result = await executeLocalAgentAction('connect_memories', { fromId: linkSource.id, to: linkTarget.trim() }, 9000);
      const candidates = Array.isArray(result.candidates) && result.candidates.length
        ? ` Candidates: ${result.candidates.map((item: any) => `${item.title} (${item.kind}, id: ${item.id})`).join(', ')}.`
        : '';
      setState(current => ({ ...current, notice: `${result.message || 'Memory link updated.'}${candidates}` }));
      if (result.ok && !result.candidates) {
        setLinkSource(null);
        setLinkTarget('');
      }
    });
  };

  const disconnectMemories = (record: MemoryVaultRecord, relatedId: string) => runAction(`unlink-${record.id}-${relatedId}`, async () => {
    const result = await executeLocalAgentAction('disconnect_memories', { fromId: record.id, toId: relatedId }, 9000);
    setState(current => ({ ...current, notice: result.message || 'Memories disconnected.' }));
  });

  const changeStorageRoot = (cancelPending = false) => {
    const root = newStorageRoot.trim();
    if (!cancelPending && !root) return;
    runAction('storage-root', async () => {
      const prepared = await memoryConnectorConsent({ operation: 'prepare', action: 'set_memory_storage_root', args: cancelPending ? { cancelPending: true } : { root, mode: storageMode } });
      const preview = prepared.preview;
      const approved = await confirmDialog({ title: preview.mode === 'cancel' ? 'Cancel pending memory change?' : 'Confirm memory storage change?', message: `Current vault: ${preview.currentRoot}\nDestination: ${preview.root}\nMode: ${preview.mode}\n${preview.message}`, confirmLabel: preview.mode === 'cancel' ? 'Cancel pending change' : 'Schedule change' });
      if (!approved) { await memoryConnectorConsent({ operation: 'cancel', token: prepared.token }); return; }
      const result = await memoryConnectorConsent({ operation: 'commit', token: prepared.token });
      setState(current => ({ ...current, notice: result.message || 'Memory storage change updated.' }));
      if (result.ok && !cancelPending) setNewStorageRoot('');
    });
  };

  const applyConnectorChange = async (action: string, args: Record<string, unknown>) => {
    const prepared = await memoryConnectorConsent({ operation: 'prepare', action, args });
    const preview = prepared.preview;
    const approved = await confirmDialog({ title: 'Confirm external memory connector', message: `Confirm external memory connector "${preview.name}"?\nEndpoint: ${preview.url}\nMode: ${preview.syncMode}; ${preview.enabled ? 'enabled' : 'disabled'}\nCredential: ${preview.accessKeyEnv || 'the entered saved key'}\nMemory titles, bodies and tags are sent to this service when mirroring or searching is enabled.`, confirmLabel: 'Apply change' });
    if (!approved) { await memoryConnectorConsent({ operation: 'cancel', token: prepared.token }); return null; }
    return performConfirmedAction(() => memoryConnectorConsent({ operation: 'commit', token: prepared.token }), 'Memory connector settings saved.');
  };

  const addMemoryConnector = () => {
    const { name, url, accessKey, syncMode } = connectorForm;
    if (!url.trim() || !accessKey.trim()) return;
    runAction('add-memory-connector', async () => {
      const result = await applyConnectorChange('add_memory_connector', { name: name.trim() || 'External memory', url: url.trim(), accessKey: accessKey.trim(), syncMode });
      if (!result) return;
      setState(current => ({ ...current, notice: result.message || 'Memory connector added.' }));
      if (result.ok) setConnectorForm({ name: '', url: '', accessKey: '', syncMode: 'mirror' });
    });
  };
  const toggleMemoryConnector = (connector: any) => runAction(`toggle-memconn-${connector.id}`, async () => {
    const result = await applyConnectorChange('update_memory_connector', { id: connector.id, enabled: !connector.enabled });
    if (result) setState(current => ({ ...current, notice: result.message || 'Memory connector updated.' }));
  });

  const removeMemoryConnector = async (connector: any) => {
    if (!(await confirmDialog({ title: `Remove external memory connector "${connector.name}"?`, message: 'No further memory content will be sent to it.', confirmLabel: 'Remove', tone: 'danger' }))) return;
    runAction(`remove-memconn-${connector.id}`, async () => {
      const result = await executeLocalAgentAction('remove_memory_connector', { id: connector.id, confirmed: true }, 9000);
      setState(current => ({ ...current, notice: result.message || 'Memory connector removed.' }));
    });
  };

  const checkMemoryConnector = (connector: any) => runAction(`check-memconn-${connector.id}`, async () => {
    const result = await executeLocalAgentAction('check_connector', { connectorId: connector.id }, 15000);
    setState(current => ({ ...current, notice: result.message || `${connector.name} checked.` }));
  });

  const deleteMemory = async (record: MemoryVaultRecord) => {
    if (!(await confirmDialog({ title: `Delete memory "${record.title}"?`, message: 'This removes the index entry and, where managed by Jasper, its generated topic region and unshared source note. Legacy exports, user-authored pages and other copies remain and can still be found by vault search. This does not erase all copies.', confirmLabel: 'Delete', tone: 'danger' }))) return;
    runAction(`delete-${record.id}`, async () => {
      await performConfirmedAction(() => executeLocalAgentAction('delete_memory_record', { id: record.id, kind: 'memory', confirmed: true }, 9000), 'Indexed memory deleted. Legacy exports and user-authored copies may remain.');
    });
  };

  const syncWaveMemory = () => runAction('wave-sync', async () => {
    const result = await executeLocalAgentAction('sync_wave_sessions', { limit: 5, folder: 'work', confirmed: true }, 30000);
    setState(current => ({ ...current, notice: result.message || 'Wave memory sync finished.' }));
  });

  const createDraftDoc = () => runAction('doc-create', async () => {
    const result = await executeLocalAgentAction('create_doc', {
      title: 'Jasper Draft',
      content: '# Jasper Draft\n\nStart writing here.',
      tags: ['jasper-docs'],
      confirmed: true,
    }, 9000);
    setState(current => ({ ...current, notice: result.message || 'Document created.' }));
  });

  const exportFirstDoc = () => runAction('doc-export', async () => {
    const doc = state.docs[0];
    if (!doc?.id) return;
    const result = await executeLocalAgentAction('export_docx', { docId: doc.id, confirmed: true }, 12000);
    setState(current => ({ ...current, notice: result.message || 'Document exported.' }));
  });

  const createMobilePairing = () => runAction('mobile-pair', async () => {
    const result = await executeLocalAgentAction('create_mobile_pairing_code', { deviceName: 'Jasper Mobile', ttlMinutes: 10, confirmed: true }, 9000);
    setState(current => ({ ...current, notice: result.code ? `Pairing code ${result.code}` : result.message || 'Pairing code created.' }));
  });

  return (
    <div className="jasper-overview-panel relative shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-blue-400/60 to-transparent" />
      <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-950">Extras</h3>
          <div className="mt-0.5 text-xs text-slate-500">
            Profiles, memory, workflows, and phone pairing · {state.loading ? 'updating…' : state.updatedAt ? `updated ${state.updatedAt}` : 'not updated yet'}
          </div>
        </div>
        <button
          type="button"
          onClick={refresh}
          className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 transition hover:border-blue-300 hover:text-slate-950 hover:shadow-sm"
        >
          Refresh
        </button>
      </div>

      {state.error && (
        <div className="mx-5 mt-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {state.error}
        </div>
      )}
      {state.notice && (
        <div className="mx-5 mt-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
          {state.notice}
        </div>
      )}

      <div className="grid gap-3 p-5 sm:grid-cols-2 xl:grid-cols-4">
        <Metric label="Connected" value={connectedCount} />
        <Metric label="Profiles ready" value={readyProfileCount} tone={readyProfileCount ? 'cyan' : 'amber'} />
        <Metric label="Wave imports" value={Number(state.waveMemory?.importedCount || 0)} />
        <Metric label="Memories" value={state.memoryRecords.length} />
      </div>

      <div className="flex gap-2 overflow-x-auto border-y border-slate-200 bg-slate-50 px-5 py-3">
        {productExpansionTabs.map(tab => (
          <button
            key={tab}
            type="button"
            onClick={() => setActiveTab(tab)}
            className={`shrink-0 rounded-md border px-3 py-2 text-sm font-semibold transition ${
              activeTab === tab
                ? 'border-blue-600 bg-blue-600 text-white shadow-sm'
                : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-slate-950'
            }`}
          >
            {productExpansionTabLabels[tab]}
          </button>
        ))}
      </div>

      {activeTab === 'profiles' && (
        <div className="space-y-4 p-5">
          <div className="grid gap-2 sm:grid-cols-2">
            <ActionButton label="Refresh Profiles" busy={busy === 'profiles'} onClick={() => runAction('profiles', async () => {
              const result = await executeLocalAgentAction('capability_profile_status', {}, 9000);
              setState(current => ({
                ...current,
                capabilityProfiles: Array.isArray(result.profiles) ? result.profiles : current.capabilityProfiles,
                capabilityStatuses: Array.isArray(result.capabilities) ? result.capabilities : current.capabilityStatuses,
                capabilitySummary: result.summary || current.capabilitySummary,
                notice: result.message || 'Profiles refreshed.',
              }));
            })} />
            <ActionButton label="Trust View" busy={false} onClick={() => setActiveTab('trust')} tone="amber" />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Metric label="Ready" value={readyProfileCount} />
            <Metric label="Caps" value={Number(state.capabilitySummary?.capabilities || state.capabilityStatuses.length)} />
            <Metric label="External" value={Number(state.capabilitySummary?.externalCapabilities || 0)} tone="amber" />
          </div>
          <div className="custom-scrollbar max-h-[540px] space-y-3 overflow-y-auto pr-1">
            {state.capabilityProfiles.map(profile => (
              <div key={profile.id} className={`rounded-lg border bg-white p-4 shadow-sm ${profile.status === 'ready' ? 'border-emerald-200' : profile.status === 'blocked' ? 'border-rose-200' : 'border-amber-200'}`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-950">{profile.name}</div>
                    <div className="mt-1 line-clamp-2 text-sm text-slate-500">{profile.description}</div>
                  </div>
                  <ProfileBadge status={profile.status} score={profile.readinessScore} />
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2 text-xs font-medium text-slate-500">
                  <div>{profile.readyCount}/{profile.totalCount} ready</div>
                  <div>{profile.externalCapabilityCount} external</div>
                  <div>{profile.disabledCount} disabled</div>
                </div>
                <div className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm leading-6 text-amber-800">
                  {profile.recommendedNextStep}
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <ActionButton
                    label="Setup Guide"
                    busy={busy === `setup-${profile.id}`}
                    onClick={() => loadProfileSetupGuide(profile)}
                    tone={profile.status === 'ready' ? 'cyan' : 'amber'}
                  />
                  {state.setupGuide?.profileId === profile.id && (
                    <span className="text-xs font-medium text-slate-500">
                      {state.setupGuide.setupSteps.length} item{state.setupGuide.setupSteps.length === 1 ? '' : 's'}
                    </span>
                  )}
                </div>
                {state.setupGuide?.profileId === profile.id && (
                  <SetupGuidePanel guide={state.setupGuide} busy={busy} diagnostics={state.setupDiagnostics} onRunStep={runProfileSetupStep} />
                )}
                <details className="mt-3 text-sm text-slate-500">
                  <summary className="cursor-pointer font-semibold text-blue-700">Capabilities</summary>
                  <div className="mt-2 grid grid-cols-2 gap-1.5">
                    {profile.capabilities.map(capability => (
                      <div key={capability.id} className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-slate-700">{capability.name}</span>
                          <span className={capability.status === 'ready' || capability.status === 'local-ready' ? 'text-emerald-700' : 'text-amber-700'}>
                            {Math.round(Number(capability.readinessScore || 0) * 100)}%
                          </span>
                        </div>
                        <div className="mt-1 text-xs text-slate-500">{capability.status}{capability.leavesMachine ? ' / external' : ''}</div>
                      </div>
                    ))}
                  </div>
                </details>
                {!!profile.missing.length && (
                  <details className="mt-3 text-sm text-slate-500">
                    <summary className="cursor-pointer font-semibold text-amber-700">Setup Gaps</summary>
                    <div className="mt-2 space-y-1 leading-6 text-amber-800">
                      {profile.missing.slice(0, 4).map(item => <div key={item}>- {item}</div>)}
                    </div>
                  </details>
                )}
              </div>
            ))}
            {!state.capabilityProfiles.length && <EmptyLine text="No Jasper profiles loaded" />}
          </div>
        </div>
      )}

      {activeTab === 'trust' && (
        <div className="space-y-4 p-5">
          <div className="grid gap-2 sm:grid-cols-2">
            <ActionButton
              label={state.trust?.security?.killSwitch ? 'Disable Kill Switch' : 'Enable Kill Switch'}
              busy={busy === 'kill-switch'}
              onClick={toggleKillSwitch}
              tone={state.trust?.security?.killSwitch ? 'amber' : 'rose'}
            />
            <ActionButton label="Export Audit" busy={busy === 'export-audit'} onClick={exportAudit} />
          </div>
          <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-600">
            Sensitive events: {sensitiveAudit} / manifests: {state.connectorManifests.length}
          </div>
          {state.trust?.commercialReadiness && (
            <details className="border border-cyan-950/70 bg-black/25 px-2 py-2 font-mono text-[8px] uppercase text-cyan-700">
              <summary className="cursor-pointer text-cyan-300">Trust Center Readiness</summary>
              <div className="mt-2 space-y-1 leading-relaxed">
                <div>Local: {state.trust.commercialReadiness.localFirst?.[0]}</div>
                <div>External: {state.trust.commercialReadiness.leavesMachine?.[0]}</div>
                <div>Revoke: {state.trust.commercialReadiness.revokeAccess?.[0]}</div>
              </div>
            </details>
          )}
          {state.connectorsWarning && <p role="alert" className="text-sm text-amber-300">{state.connectorsWarning}</p>}
          <div className="grid gap-3 md:grid-cols-2">
            {state.connectors.map(connector => {
              // Unknown saved permissions may hide a revocation: show no policy
              // counts and offer no Revoke or Restore until the file is repaired.
              const permissionsUnknown = connector.permissionsUnreadable === true;
              const status = permissionsUnknown ? 'unknown' : connector.status;
              return (
              <div key={connector.id} className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
                <div className="flex items-center justify-between gap-2 font-mono text-[8px] uppercase">
                  <span className="truncate text-cyan-300">{connector.name}</span>
                  <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${statusDot(status)}`} />
                </div>
                <div className="mt-1 truncate font-mono text-[8px] uppercase text-cyan-800">{status}</div>
                <div className="mt-1 font-mono text-[8px] uppercase text-cyan-700">
                  {permissionsUnknown
                    ? 'Permissions unknown'
                    : `${connector.policySummary?.askEveryTime || 0} ask / ${connector.policySummary?.disabled || 0} disabled`}
                </div>
                <div className="mt-2 flex gap-2 font-mono text-[8px] uppercase">
                  <button type="button" onClick={() => checkConnector(connector)} className="text-cyan-300 hover:text-cyan-50">
                    Check
                  </button>
                  {!permissionsUnknown && !!connector.disabledActions?.length && (
                    <button type="button" onClick={() => restoreConnector(connector)} className="text-emerald-300 hover:text-emerald-100">
                      Restore
                    </button>
                  )}
                  {!permissionsUnknown && (
                    <button type="button" onClick={() => revokeConnector(connector)} className="text-rose-300 hover:text-rose-100">
                      Revoke
                    </button>
                  )}
                </div>
                <details className="mt-1 font-mono text-[8px] uppercase text-cyan-800">
                  <summary className="cursor-pointer text-cyan-600">Setup</summary>
                  <div className="mt-1 space-y-1 normal-case leading-relaxed text-cyan-700">
                    <div>{connector.setupHint}</div>
                    {(connector.setupSteps || []).slice(0, 2).map(step => <div key={step}>- {step}</div>)}
                    {(connector.revokeSteps || []).slice(0, 2).map(step => <div key={step} className="text-rose-300/70">- {step}</div>)}
                  </div>
                </details>
              </div>
              );
            })}
          </div>
          <div className="space-y-1">
            {state.auditEvents.slice(0, 4).map(event => (
              <div key={event.id} className={`border bg-black/25 px-2 py-1.5 font-mono text-[8px] uppercase ${riskClass(event.riskLevel)}`}>
                <div className="flex justify-between gap-2">
                  <span className="truncate">{event.action}</span>
                  <span>{formatTime(event.timestamp)}</span>
                </div>
                <div className="mt-1 line-clamp-1 text-cyan-700">{event.redactedSummary}</div>
              </div>
            ))}
            {!state.auditEvents.length && <EmptyLine text="No sensitive audit events" />}
          </div>
        </div>
      )}

      {activeTab === 'ops' && (
        <div className="space-y-4 p-5">
          <div className="grid gap-2 sm:grid-cols-2">
            <ActionButton label="Refresh Ops" busy={busy === 'ops'} onClick={() => runAction('ops', async () => {
              const result = await executeLocalAgentAction('runtime_status', {}, 12000);
              setState(current => ({ ...current, runtimeStatus: result.runtime || current.runtimeStatus }));
            })} />
            <ActionButton label="Manifests" busy={busy === 'manifests'} onClick={() => runAction('manifests', async () => {
              const result = await executeLocalAgentAction('list_connector_manifests', {}, 9000);
              setState(current => ({ ...current, connectorManifests: Array.isArray(result.manifests) ? result.manifests : current.connectorManifests }));
            })} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <RuntimeTile label="OpenAI" ready={state.runtimeStatus?.providers?.openaiConfigured} />
            <RuntimeTile label="Gemini" ready={state.runtimeStatus?.providers?.geminiConfigured} />
            <RuntimeTile label="Wave" ready={state.runtimeStatus?.wave?.ready || state.runtimeStatus?.waveApi?.ready} />
            <RuntimeTile label="OB1" ready={state.runtimeStatus?.ob1?.ready} />
          </div>
          <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-3 text-sm leading-6 text-slate-600">
            <div>Agent: {state.runtimeStatus?.localAgent?.baseUrl || 'unknown'}</div>
            <div>UI: {state.runtimeStatus?.ui?.url || 'unknown'}</div>
            <div>Jobs: {state.runtimeStatus?.workflowJobs?.length || 0}</div>
            <div>Notifications: {state.runtimeStatus?.notifications?.pending || 0} pending</div>
          </div>
        </div>
      )}

      {activeTab === 'wave' && (
        <div className="space-y-4 p-5">
          <div className="grid grid-cols-2 gap-2">
            <ActionButton label="Sync Wave" busy={busy === 'wave-sync'} onClick={syncWaveMemory} />
            <ActionButton label="Status" busy={busy === 'wave-status'} onClick={() => runAction('wave-status', async () => {
              const result = await executeLocalAgentAction('wave_memory_status', {}, 9000);
              setState(current => ({ ...current, waveMemory: result }));
            })} />
          </div>
          <div className="border border-cyan-950/70 bg-black/25 px-2 py-2 font-mono text-[9px] uppercase leading-relaxed text-cyan-700">
            <div>Imported: {state.waveMemory?.importedCount || 0}</div>
            <div>Wave MCP: {state.waveMemory?.configured?.waveMcp?.ready ? 'ready' : 'not ready'}</div>
            <div>Wave API: {state.waveMemory?.configured?.waveApi?.ready ? 'ready' : 'not ready'}</div>
            <div>Wave connection: {state.waveMemory?.configured?.waveConnection?.message || (state.waveMemory?.configured?.waveConnection?.ready ? 'ready' : 'not checked')}</div>
          </div>
          <div className="custom-scrollbar max-h-36 space-y-1.5 overflow-y-auto pr-1">
            {(state.waveMemory?.imports || []).slice(0, 5).map((item: any) => (
              <div key={item.id || item.waveSessionId} className="border border-cyan-950/70 bg-black/25 px-2 py-2 font-mono text-[9px] uppercase text-cyan-300">
                <div className="truncate">{item.title || item.waveSessionId}</div>
                <div className="mt-1 text-cyan-800">{formatTime(item.importedAt)} / {item.transcriptLineCount || 0} lines</div>
              </div>
            ))}
            {!(state.waveMemory?.imports || []).length && <EmptyLine text="No Wave sessions imported" />}
          </div>
        </div>
      )}

      {activeTab === 'vision' && (
        <div className="space-y-4 p-5">
          <div className="grid grid-cols-3 gap-2">
            <ActionButton label="Screen" busy={busy === 'screen'} onClick={startScreenSession} />
            <ActionButton label="Camera" busy={busy === 'camera'} onClick={startCameraSession} />
            <ActionButton label="Stop" busy={busy === 'stop-vision'} onClick={stopVisionSession} tone="rose" />
          </div>
          <div className="border border-cyan-950/70 bg-black/25 px-2 py-2 font-mono text-[9px] uppercase leading-relaxed text-cyan-700">
            <div>Camera: {isVisionActive ? 'active' : 'off'}</div>
            <div>{lastVisionFrame ? `Last camera ${lastVisionFrame.width}x${lastVisionFrame.height} ${formatTime(lastVisionFrame.capturedAt)}` : 'No camera frame'}</div>
            <div>{lastScreenFrame ? `Last screen ${lastScreenFrame.label || ''} ${formatTime(lastScreenFrame.capturedAt)}` : 'No screen frame'}</div>
          </div>
          {activeVision.map(session => (
            <div key={session.id} className="border border-emerald-500/25 bg-emerald-950/10 px-2 py-2 font-mono text-[9px] uppercase text-emerald-100">
              <div className="truncate">{session.scopeLabel}</div>
              <div className="mt-1 text-emerald-500">expires {formatTime(session.expiresAt)} / {session.analysisMode}</div>
              <div className="mt-1 text-emerald-700">{session.userVisibleIndicator ? 'visible indicator on' : 'indicator missing'}</div>
            </div>
          ))}
          {!activeVision.length && <EmptyLine text="No active vision session" />}
        </div>
      )}

      {activeTab === 'memory' && (
        <div className="space-y-4 p-5">
          <div className="border border-cyan-950/70 bg-black/25 px-2 py-2 font-mono text-[9px] uppercase">
            <div className="flex items-center justify-between gap-2">
              <span className="text-cyan-500">Memory Storage</span>
              {state.memoryStorage?.isObsidianVault && (
                <span className="border border-violet-400/40 px-1.5 py-0.5 text-violet-200">Obsidian vault</span>
              )}
            </div>
            <div className="mt-1 truncate normal-case text-cyan-300" title={state.memoryStorage?.root || ''}>
              {state.memoryStorage?.root || 'unknown'}
            </div>
            {state.memoryStorage?.restartRequired && (
              <div className="mt-1 normal-case text-amber-300">
                Restart the local agent to apply the pending change to {state.memoryStorage.pendingStorageSwitch?.root}.
                <button type="button" onClick={() => changeStorageRoot(true)} disabled={busy === 'storage-root'} className="ml-2 underline">Cancel pending move</button>
              </div>
            )}
            {state.memoryStorage?.startupError && (
              <div className="mt-1 normal-case text-rose-300">Move could not be applied: {state.memoryStorage.startupError}</div>
            )}
            {state.memoryStorage?.envOverride ? (
              <div className="mt-1 text-amber-300">Locked by {String(state.memoryStorage.source || '').replace('env:', '')} environment variable</div>
            ) : (
              <div className="mt-2 grid grid-cols-[1fr_auto_auto] gap-2">
                <input
                  value={newStorageRoot}
                  onChange={event => setNewStorageRoot(event.target.value)}
                  placeholder="new folder, Obsidian or retained Jasper vault path"
                  aria-label="Memory storage folder"
                  className="min-w-0 border border-cyan-900/70 bg-black/60 px-2 py-1.5 text-cyan-200 outline-none placeholder:text-cyan-900"
                />
                <select
                  value={storageMode}
                  aria-label="Memory storage mode"
                  onChange={event => setStorageMode(event.target.value)}
                  className="border border-cyan-900/70 bg-black/60 px-2 py-1.5 text-cyan-200 outline-none"
                >
                  <option value="adopt">Adopt</option>
                  <option value="reattach">Reattach</option>
                  <option value="migrate">Migrate</option>
                  <option value="fresh">Fresh</option>
                </select>
                <button
                  type="button"
                  onClick={() => changeStorageRoot()}
                  disabled={busy === 'storage-root' || !newStorageRoot.trim()}
                  className="border border-cyan-500/40 bg-cyan-950/20 px-2 py-1.5 text-cyan-100 disabled:opacity-40"
                >
                  Review change
                </button>
              </div>
            )}
          </div>

          <div className="border border-cyan-950/70 bg-black/25 px-2 py-2 font-mono text-[9px] uppercase">
            <div className="text-cyan-500">External Memory</div>
            <div className="mt-1.5 space-y-1">
              {state.memoryConnectors.map(connector => (
                <div key={connector.id} className="flex items-center justify-between gap-2">
                  <div className="min-w-0 truncate text-cyan-300">
                    {connector.name}
                    <span className="ml-1 text-cyan-700">{connector.builtIn ? `(${connector.syncMode})` : `(${connector.enabled ? connector.syncMode : 'disabled'})`}</span>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <button type="button" onClick={() => checkMemoryConnector(connector)} className="text-cyan-400 hover:text-cyan-100">Check</button>
                    {!connector.builtIn && (
                      <>
                        <button type="button" onClick={() => toggleMemoryConnector(connector)} className="text-amber-200 hover:text-amber-50">
                          {connector.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <button type="button" onClick={() => removeMemoryConnector(connector)} className="text-rose-300 hover:text-rose-100">Remove</button>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {!state.memoryConnectors.length && <div className="text-cyan-800">No memory connectors reported</div>}
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <input
                value={connectorForm.name}
                onChange={event => setConnectorForm(form => ({ ...form, name: event.target.value }))}
                placeholder="name (e.g. Mem0)"
                className="min-w-0 border border-cyan-900/70 bg-black/60 px-2 py-1.5 text-cyan-200 outline-none placeholder:text-cyan-900"
              />
              <select
                value={connectorForm.syncMode}
                onChange={event => setConnectorForm(form => ({ ...form, syncMode: event.target.value }))}
                className="border border-cyan-900/70 bg-black/60 px-2 py-1.5 text-cyan-200 outline-none"
              >
                <option value="mirror">Mirror</option>
                <option value="mirror+search">Mirror + Search</option>
                <option value="off">Off</option>
              </select>
              <input
                value={connectorForm.url}
                onChange={event => setConnectorForm(form => ({ ...form, url: event.target.value }))}
                placeholder="MCP server URL"
                className="min-w-0 border border-cyan-900/70 bg-black/60 px-2 py-1.5 text-cyan-200 outline-none placeholder:text-cyan-900"
              />
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <input
                  type="password"
                  value={connectorForm.accessKey}
                  onChange={event => setConnectorForm(form => ({ ...form, accessKey: event.target.value }))}
                  placeholder="access key"
                  className="min-w-0 border border-cyan-900/70 bg-black/60 px-2 py-1.5 text-cyan-200 outline-none placeholder:text-cyan-900"
                />
                <button
                  type="button"
                  onClick={addMemoryConnector}
                  disabled={busy === 'add-memory-connector' || !connectorForm.url.trim() || !connectorForm.accessKey.trim()}
                  className="border border-cyan-500/40 bg-cyan-950/20 px-2 py-1.5 text-cyan-100 disabled:opacity-40"
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          {linkSource && (
            <div className="grid grid-cols-[auto_1fr_auto_auto] items-center gap-2 border border-violet-500/40 bg-violet-950/20 px-2 py-2 font-mono text-[9px] uppercase">
              <span className="max-w-[30%] truncate text-violet-200">Link: {linkSource.title}</span>
              <input
                value={linkTarget}
                onChange={event => setLinkTarget(event.target.value)}
                placeholder="other memory title, phrase, or id"
                className="min-w-0 border border-violet-700/50 bg-black/60 px-2 py-1.5 text-violet-100 outline-none placeholder:text-violet-900"
              />
              <button
                type="button"
                onClick={connectMemories}
                disabled={busy === 'connect-memories' || !linkTarget.trim()}
                className="border border-violet-400/40 bg-violet-950/30 px-2 py-1.5 text-violet-100 disabled:opacity-40"
              >
                Connect
              </button>
              <button type="button" onClick={() => { setLinkSource(null); setLinkTarget(''); }} className="text-violet-400 hover:text-violet-100">
                Cancel
              </button>
            </div>
          )}

          <div className="grid grid-cols-[0.9fr_1.1fr] gap-2">
            <select
              value={memoryKind}
              onChange={event => setMemoryKind(event.target.value)}
              className="border border-cyan-900/70 bg-black/60 px-2 py-1.5 font-mono text-[9px] uppercase text-cyan-200 outline-none"
            >
              <option value="memories">Memories</option>
              <option value="todos,reminders">Tasks</option>
              <option value="meetings">Meetings</option>
              <option value="memories,todos,reminders,meetings">All</option>
            </select>
            <input
              value={memoryQuery}
              onChange={event => setMemoryQuery(event.target.value)}
              placeholder="filter"
              className="border border-cyan-900/70 bg-black/60 px-2 py-1.5 font-mono text-[9px] uppercase text-cyan-200 outline-none placeholder:text-cyan-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <ActionButton label="Native Context" busy={busy === 'native'} onClick={captureNativeContext} />
            <ActionButton label="Export" busy={busy === 'export-memory'} onClick={() => runAction('export-memory', async () => {
              if (!(await confirmDialog({ title: 'Export selected memory vault records?', message: 'Export at most 50 matching memory vault records to a local file? The export discloses any omitted records.', confirmLabel: 'Export' }))) return;
              const result = await executeLocalAgentAction('export_memory_records', { kind: memoryKind, query: memoryQuery, limit: 50, confirmed: true }, 9000);
              setState(current => ({ ...current, notice: result.message || 'Memory export saved.' }));
            })} />
          </div>
          {state.nativeContext && (
            <div className="border border-cyan-950/70 bg-black/25 px-2 py-2 font-mono text-[9px] uppercase text-cyan-700">
              <div className="truncate text-cyan-300">{state.nativeContext.appName || 'No app'} / {state.nativeContext.windowTitle || 'No window title'}</div>
              <div className="mt-1">Clipboard: {state.nativeContext.clipboardIncluded ? 'included' : 'off'}</div>
            </div>
          )}
          {state.memoryWarning && <p role="status" className="text-sm text-amber-300">{state.memoryWarning}</p>}
          <div className="custom-scrollbar max-h-44 space-y-1.5 overflow-y-auto pr-1">
            {state.memoryRecords.map(record => (
              <div key={record.id} className="border border-cyan-950/70 bg-black/25 px-2 py-2">
                <div className="line-clamp-1 font-hud text-[10px] uppercase tracking-wider text-cyan-200">{record.title}</div>
                <div className="mt-1 line-clamp-2 font-mono text-[8px] uppercase leading-relaxed text-cyan-700">{record.content || record.category}</div>
                <details className="mt-2 font-mono text-[8px] uppercase text-cyan-800">
                  <summary className="cursor-pointer text-cyan-500">Provenance</summary>
                  <div className="mt-1 space-y-1 normal-case leading-relaxed">
                    <div>Source: {record.provenance?.source || record.source || 'local'}</div>
                    <div>Created: {record.createdAt || 'unknown'}</div>
                    <div>Last used: {record.provenance?.lastUsedAt || 'not tracked'}</div>
                    <div>Mirrored: {Array.isArray(record.mirroredTo) && record.mirroredTo.length ? record.mirroredTo.join(', ') : 'local only'}</div>
                  </div>
                </details>
                {Array.isArray(record.relatedMemories) && record.relatedMemories.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1 font-mono text-[8px] uppercase">
                    {record.relatedMemories.slice(0, 4).map((related: any) => (
                      <span key={related.id} className="inline-flex items-center gap-1 border border-violet-700/40 bg-violet-950/20 px-1 py-0.5 text-violet-200">
                        <span className="max-w-24 truncate" title={related.title}>{related.title}</span>
                        <button
                          type="button"
                          onClick={() => disconnectMemories(record, related.id)}
                          title="Disconnect"
                          className="text-violet-400 hover:text-rose-300"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                <div className="mt-2 flex gap-2 font-mono text-[8px] uppercase">
                  <button type="button" onClick={() => { setLinkSource(record); setLinkTarget(''); }} className="text-violet-300 hover:text-violet-100">Connect…</button>
                  <button type="button" onClick={() => archiveMemory(record)} className="text-amber-200 hover:text-amber-50">Archive</button>
                  <button type="button" onClick={() => deleteMemory(record)} className="text-rose-300 hover:text-rose-100">Delete</button>
                </div>
              </div>
            ))}
            {!state.memoryRecords.length && !state.memoryWarning && <EmptyLine text="No memory vault records loaded" />}
          </div>
        </div>
      )}

      {activeTab === 'docs' && (
        <div className="space-y-4 p-5">
          <div className="grid grid-cols-2 gap-2">
            <ActionButton label="New Draft" busy={busy === 'doc-create'} onClick={createDraftDoc} />
            <ActionButton label="Export DOCX" busy={busy === 'doc-export'} onClick={exportFirstDoc} tone={state.docs.length ? 'cyan' : 'amber'} />
          </div>
          <div className="custom-scrollbar max-h-44 space-y-1.5 overflow-y-auto pr-1">
            {state.docs.map(doc => (
              <div key={doc.id} className="border border-cyan-950/70 bg-black/25 px-2 py-2">
                <div className="line-clamp-1 font-hud text-[10px] uppercase tracking-wider text-cyan-200">{doc.title}</div>
                <div className="mt-1 line-clamp-2 font-mono text-[8px] uppercase leading-relaxed text-cyan-700">{doc.excerpt || doc.status}</div>
                <div className="mt-2 font-mono text-[8px] uppercase text-cyan-800">
                  {doc.wordExportedAt ? `DOCX ${formatTime(doc.wordExportedAt)}` : 'not exported'} / {doc.status || 'draft'}
                </div>
              </div>
            ))}
            {!state.docs.length && <EmptyLine text="No Jasper documents" />}
          </div>
        </div>
      )}

      {activeTab === 'workflows' && (
        <div className="space-y-5 p-5">
          <section aria-labelledby="workflow-tools-title" className="space-y-3">
            <h4 id="workflow-tools-title" className="text-sm font-semibold text-slate-950">Workflows and life log</h4>
            <div className="grid grid-cols-2 gap-2">
              <ActionButton label={state.workflowTemplates.length ? 'Run workflow' : 'Add starter workflow'} busy={busy === 'workflow'} onClick={seedOrRunWorkflow} />
              <ActionButton label={activeLifelog ? 'Stop life log' : 'Start life log'} busy={busy === 'lifelog'} onClick={toggleLifelog} tone={activeLifelog ? 'amber' : 'cyan'} />
            </div>
            {activeLifelog && (
              <div className="grid grid-cols-[1fr_auto] gap-2">
                <input
                  value={lifelogNote}
                  onChange={event => setLifelogNote(event.target.value)}
                  placeholder="Add a note to your life log"
                  aria-label="Life log note"
                  className="min-w-0 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-950 outline-none placeholder:text-slate-400 focus:border-blue-400"
                />
                <button
                  type="button"
                  onClick={appendLifelogNote}
                  disabled={busy === 'lifelog-note' || !lifelogNote.trim()}
                  className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:border-blue-300 disabled:opacity-40"
                >
                  Add
                </button>
              </div>
            )}
            {state.workflowTemplates.slice(0, 3).map(template => (
              <div key={template.id} className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm">
                <div className="truncate font-semibold text-slate-950">{template.name}</div>
                <div className="mt-0.5 text-[13px] text-slate-600">{template.steps?.length || 0} steps · {template.riskLevel} risk</div>
                <div className="mt-0.5 truncate text-[13px] text-slate-500">Say: {template.triggerPhrases?.join(', ') || 'start it here'}</div>
              </div>
            ))}
            {state.lifelogSessions.slice(0, 3).map(session => (
              <div key={session.id} className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm">
                <div className="truncate font-semibold text-slate-950">{session.status}: {session.title}</div>
                <div className="mt-0.5 text-[13px] text-slate-600">{session.captureTypes?.join(', ') || 'manual-notes'}</div>
                <div className="mt-2 flex gap-2">
                  <button type="button" onClick={() => exportLifelog(session)} className="rounded-md px-2 py-1 text-[13px] font-semibold text-blue-700 hover:bg-blue-50">Export</button>
                  <button type="button" onClick={() => deleteLifelog(session)} className="rounded-md px-2 py-1 text-[13px] font-semibold text-rose-700 hover:bg-rose-50">Delete</button>
                </div>
              </div>
            ))}
          </section>

          <section aria-labelledby="loose-ends-title" className="space-y-3 border-t border-slate-200 pt-5">
            <div>
              <h4 id="loose-ends-title" className="text-sm font-semibold text-slate-950">Loose ends</h4>
              <p className="mt-0.5 text-[13px] text-slate-600">
                Open todos, overdue reminders, and meeting follow-ups that still need closing. Jasper suggests a next step for each, and only does it when you say so.
              </p>
            </div>
            <ActionButton label="Find loose ends" busy={busy === 'closure'} onClick={buildClosureQueue} />
            {state.closureItems.slice(0, 4).map(item => {
              const step = closureStep(item);
              // Items confirmed before Confirm ran its step have no executedAt, and the
              // server still runs their step: keep them open until it has.
              const unfinished = item.status === 'confirmed' && !item.executedAt && CLOSURE_RUNNABLE_ACTIONS.has(item.proposedAction?.action || '');
              const status = unfinished ? 'Not done yet' : CLOSURE_STATUS_LABELS[item.status] ?? item.status;
              const finished = !unfinished && (item.status === 'confirmed' || item.status === 'dismissed');
              return (
                <div key={item.id} className="rounded-md border border-amber-200 bg-amber-50/60 px-3 py-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 text-sm font-semibold text-slate-950">{item.title}</div>
                    {status && <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-xs font-medium text-amber-800">{status}</span>}
                  </div>
                  {item.reason && <div className="mt-1 text-[13px] text-slate-600">{item.reason}</div>}
                  {item.proposedAction?.label && <div className="mt-1 text-[13px] text-slate-700">Suggested: {item.proposedAction.label}</div>}
                  {item.lastError && <div className="mt-1 text-[13px] text-rose-700">Last try didn't work: {item.lastError}</div>}
                  {!finished && (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      <button type="button" onClick={() => confirmClosure(item)} className="rounded-md bg-blue-600 px-3 py-1.5 text-[13px] font-semibold text-white hover:bg-blue-700">{step.label}</button>
                      {item.status !== 'staged' && (
                        <button type="button" onClick={() => stageClosure(item)} title="Keep it on the list for later" className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-[13px] font-semibold text-slate-700 hover:border-blue-300">Later</button>
                      )}
                      <button type="button" onClick={() => dismissClosure(item)} title="Remove it from this list" className="rounded-md px-3 py-1.5 text-[13px] font-semibold text-slate-500 hover:bg-white hover:text-slate-800">Ignore</button>
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        </div>
      )}

      {activeTab === 'mobile' && (
        <div className="space-y-4 p-5">
          <div className="grid grid-cols-2 gap-2">
            <ActionButton label="Pair Code" busy={busy === 'mobile-pair'} onClick={createMobilePairing} />
            <ActionButton label="Refresh" busy={busy === 'mobile-status'} onClick={() => runAction('mobile-status', async () => {
              const result = await executeLocalAgentAction('mobile_pairing_status', {}, 7000);
              setState(current => ({ ...current, mobilePairings: Array.isArray(result.pairings) ? result.pairings : current.mobilePairings }));
            })} />
          </div>
          <div className="custom-scrollbar max-h-44 space-y-1.5 overflow-y-auto pr-1">
            {state.mobilePairings.map(pairing => (
              <div key={pairing.id} className="border border-cyan-950/70 bg-black/25 px-2 py-2 font-mono text-[9px] uppercase text-cyan-300">
                <div className="truncate">{pairing.deviceName || pairing.id}</div>
                <div className="mt-1 text-cyan-800">{pairing.status} / expires {formatTime(pairing.expiresAt)}</div>
                {pairing.codePreview && <div className="mt-1 text-emerald-300">{pairing.codePreview}</div>}
              </div>
            ))}
            {!state.mobilePairings.length && <EmptyLine text="No active mobile pairings" />}
          </div>
        </div>
      )}
    </div>
  );
};

const RuntimeTile: React.FC<{ label: string; ready?: boolean }> = ({ label, ready = false }) => (
  <div className={`rounded-lg border px-3 py-3 text-sm shadow-sm ${ready ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-amber-200 bg-amber-50 text-amber-800'}`}>
    <div className="flex items-center justify-between gap-2">
      <span className="font-semibold">{label}</span>
      <span className={`h-1.5 w-1.5 rounded-full ${ready ? 'bg-emerald-300' : 'bg-amber-300'}`} />
    </div>
    <div className="mt-1 text-xs opacity-80">{ready ? 'Ready' : 'Setup needed'}</div>
  </div>
);

const ProfileBadge: React.FC<{ status: string; score: number }> = ({ status, score }) => {
  const ready = status === 'ready';
  const blocked = status === 'blocked';
  const toneClass = ready
    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
    : blocked
      ? 'border-rose-200 bg-rose-50 text-rose-700'
      : 'border-amber-200 bg-amber-50 text-amber-700';
  return (
    <div className={`shrink-0 rounded-md border px-2.5 py-1.5 text-right text-xs font-semibold ${toneClass}`}>
      <div>{status}</div>
      <div className="mt-0.5 opacity-70">{Math.round(Number(score || 0) * 100)}%</div>
    </div>
  );
};

const SetupGuidePanel: React.FC<{
  guide: JasperProfileSetupGuide;
  busy: string;
  diagnostics: Record<string, any>;
  onRunStep: (step: JasperProfileSetupStep) => void;
}> = ({ guide, busy, diagnostics, onRunStep }) => (
  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <div className="truncate font-semibold text-slate-950">{guide.profileName} setup</div>
        <div className="mt-0.5 text-xs text-amber-700">{Math.round(Number(guide.readinessScore || 0) * 100)}% ready / {guide.status}</div>
      </div>
      <div className="shrink-0 text-right text-xs font-semibold text-amber-700">
        {guide.riskSummary.runnableSetupItems} runnable
      </div>
    </div>
    <div className="mt-2 line-clamp-3 leading-6 text-amber-800">{guide.nextStep}</div>
    <div className="mt-2 space-y-1.5">
      {guide.setupSteps.map(step => {
        const diagnostic = diagnostics[step.id];
        return (
          <div key={step.id} className="rounded-md border border-amber-200 bg-white px-3 py-2">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate font-semibold text-slate-950">{step.connectorName}</div>
                <div className="mt-0.5 text-xs text-slate-500">{step.capabilityName} / {step.status}</div>
              </div>
              {step.localAction && (
                <button
                  type="button"
                  disabled={busy === `setup-step-${step.id}`}
                  onClick={() => onRunStep(step)}
                  className="shrink-0 rounded-md border border-blue-600 bg-blue-600 px-3 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-wait disabled:opacity-45"
                >
                  {busy === `setup-step-${step.id}` ? 'Working' : step.localAction.label}
                </button>
              )}
            </div>
            <div className="mt-2 leading-6 text-slate-600">{step.recommendedAction}</div>
            {diagnostic && (
              <div className="mt-2 rounded-md border border-blue-100 bg-blue-50 px-3 py-2 leading-6 text-blue-800">
                <div className="text-xs font-semibold uppercase tracking-[0.08em] text-blue-600">Diagnostic: {diagnostic.status || (diagnostic.ok ? 'ready' : 'needs-attention')}</div>
                <div>{diagnostic.message || 'Diagnostic completed.'}</div>
                {Array.isArray(diagnostic.checks) && diagnostic.checks.length > 0 && (
                  <div className="mt-1 space-y-0.5 text-sm text-blue-700">
                    {diagnostic.checks.slice(0, 3).map((check: any) => (
                      <div key={`${check.label}:${check.status}`}>- {check.label}: {check.status}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <details className="mt-2 text-sm text-slate-500">
              <summary className="cursor-pointer font-semibold text-blue-700">Steps</summary>
              <div className="mt-1 space-y-1 leading-6 text-slate-600">
                {step.setupSteps.slice(0, 3).map(item => <div key={item}>- {item}</div>)}
              </div>
            </details>
            <details className="mt-2 text-sm text-slate-500">
              <summary className="cursor-pointer font-semibold text-blue-700">Health</summary>
              <div className="mt-1 space-y-1 leading-6 text-slate-600">
                {step.healthChecks.slice(0, 3).map(item => <div key={item}>- {item}</div>)}
              </div>
            </details>
            {!!step.leavesMachineNotes.length && (
              <div className="mt-2 leading-6 text-amber-700">
                {step.leavesMachineNotes[0]}
              </div>
            )}
          </div>
        );
      })}
      {!guide.setupSteps.length && <EmptyLine text="No setup gaps for this profile" />}
    </div>
  </div>
);

/** Fired when something outside the Tasks list adds, completes, or changes todos or reminders. */
export const TASKS_CHANGED_EVENT = 'jasper:tasks-changed';

const CLOSURE_STATUS_LABELS: Record<string, string> = {
  suggested: '',
  staged: 'Saved for later',
  confirmed: 'Done',
  dismissed: 'Ignored',
};

/** Steps Confirm runs from the queue; matches CLOSURE_RUNNABLE_ACTIONS in server/competitiveExpansion.mjs. */
const CLOSURE_RUNNABLE_ACTIONS = new Set(['complete_todo', 'complete_reminder', 'add_todo']);

/** The button and dialog wording for a loose end's suggested step. */
function closureStep(item: ClosureItem): { label: string; detail: string } {
  switch (item.proposedAction?.action) {
    case 'complete_todo':
      return { label: 'Mark done', detail: 'Jasper marks this todo complete.' };
    case 'complete_reminder':
      return { label: 'Mark done', detail: 'Jasper marks this reminder complete.' };
    case 'add_todo':
      return { label: 'Add todo', detail: 'Jasper adds this follow-up to your todos.' };
    default:
      return { label: 'Mark handled', detail: 'Jasper takes it off your loose ends. Nothing else changes.' };
  }
}

const Metric: React.FC<{ label: string; value: number; tone?: 'cyan' | 'amber' }> = ({ label, value, tone = 'cyan' }) => (
  <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
    <div className={`inline-flex rounded-md px-2 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] ${tone === 'amber' ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'}`}>{label}</div>
    <div className="mt-3 text-3xl font-semibold tracking-tight text-slate-950">{value}</div>
  </div>
);

const ActionButton: React.FC<{ label: string; busy?: boolean; tone?: 'cyan' | 'amber' | 'rose'; onClick: () => void }> = ({
  label,
  busy = false,
  tone = 'cyan',
  onClick,
}) => {
  const toneClass = tone === 'rose'
    ? 'border-rose-200 bg-white text-rose-700 hover:border-rose-300 hover:bg-rose-50'
    : tone === 'amber'
      ? 'border-amber-200 bg-white text-amber-700 hover:border-amber-300 hover:bg-amber-50'
      : 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700';
  return (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className={`rounded-md border px-3 py-2 text-sm font-semibold transition disabled:cursor-wait disabled:opacity-45 ${toneClass}`}
    >
      {busy ? 'Working' : label}
    </button>
  );
};

const EmptyLine: React.FC<{ text: string }> = ({ text }) => (
  <div className="rounded-md border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-center text-sm text-slate-500">
    {text}
  </div>
);
