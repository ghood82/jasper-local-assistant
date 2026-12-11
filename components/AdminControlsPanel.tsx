import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { MacAccessPanel } from './MacAccessPanel';
import { useOwnedConfirmation } from './Notifications';

export type PolicyValue = 'disabled' | 'askEveryTime' | 'allowWhenUserInitiated';
// 'unknown': saved permissions are unreadable or could not be loaded, so the
// real policies (including revocations) cannot be shown or safely changed.
type GroupPolicy = PolicyValue | 'mixed' | 'unknown';

type ActionPermissionRecord = {
  action: string;
  policy: PolicyValue;
  reason?: string;
  updatedAt?: string;
  updatedBy?: string;
};

export type RiskGroup = {
  id: string;
  label: string;
  description: string;
  blastRadius: string;
  actions: string[];
  defaultPolicies: Record<string, PolicyValue>;
};

type AdminControlsPanelProps = {
  onLog?: (message: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;
};

export const RISK_GROUPS: RiskGroup[] = [
  {
    id: 'terminal',
    label: 'Terminal Actions',
    description: 'Controls whether Jasper can run project Terminal commands through the local agent.',
    blastRadius: 'Can inspect the project and run allowlisted commands from the Jasper folder.',
    actions: ['terminal_command'],
    defaultPolicies: { terminal_command: 'askEveryTime' },
  },
  {
    id: 'self-repair',
    label: 'Self-Repair',
    description: 'Controls Jasper repair runs that can ask a coding agent to edit this local app.',
    blastRadius: 'Can snapshot local files, edit Jasper, run checks, and roll back protected or broken changes.',
    actions: ['heal_jasper_failure'],
    defaultPolicies: { heal_jasper_failure: 'askEveryTime' },
  },
  {
    id: 'visual-capture',
    label: 'Visual Capture',
    description: 'Controls screen, camera, and native-context capture requests.',
    blastRadius: 'Can inspect visible screen/app context after macOS or browser permissions are granted.',
    actions: ['capture_screens', 'capture_native_context', 'start_vision_session'],
    defaultPolicies: {
      capture_screens: 'allowWhenUserInitiated',
      capture_native_context: 'allowWhenUserInitiated',
      start_vision_session: 'allowWhenUserInitiated',
    },
  },
  {
    id: 'background-capture',
    label: 'Background Capture',
    description: 'Controls when Jasper can start a lifelog or record the steps you teach it. A policy change alone does not start a session.',
    blastRadius: 'Can record local workflow or lifelog events until stopped or expired.',
    actions: ['start_lifelog_session', 'append_lifelog_event', 'start_workflow_recording', 'record_workflow_step'],
    defaultPolicies: {
      start_lifelog_session: 'askEveryTime',
      append_lifelog_event: 'askEveryTime',
      start_workflow_recording: 'askEveryTime',
      record_workflow_step: 'askEveryTime',
    },
  },
  {
    id: 'external-writes',
    label: 'External Writes',
    description: 'Controls sends, calendar writes, email confirmations, Wave writeback, and staged approvals.',
    blastRadius: 'Can affect external accounts or other apps when the matching connector is configured.',
    actions: [
      'send_message',
      'teams_send_staged_reply',
      'confirm_email_action',
      'disconnect_email_account',
      'create_macos_calendar_event',
      'wave_api_update_session',
      'wave_api_update_action_items',
      'wave_api_create_folder',
      'ob1_capture',
      'approve_staged_action',
    ],
    defaultPolicies: {
      send_message: 'askEveryTime',
      teams_send_staged_reply: 'askEveryTime',
      confirm_email_action: 'askEveryTime',
      disconnect_email_account: 'askEveryTime',
      create_macos_calendar_event: 'askEveryTime',
      wave_api_update_session: 'askEveryTime',
      wave_api_update_action_items: 'askEveryTime',
      wave_api_create_folder: 'askEveryTime',
      ob1_capture: 'askEveryTime',
      approve_staged_action: 'askEveryTime',
    },
  },
  {
    id: 'mac-control',
    label: 'Mac Control',
    description: 'Controls whether Jasper can change your Mac: volume, apps, windows, typing, keyboard shortcuts, dark mode, Wi-Fi, files, and power.',
    blastRadius: 'Can quit apps, type into the focused window, and press shortcuts. Sleep, restart, shut down, log out, and emptying the Trash always need a spoken yes.',
    actions: ['mac_control'],
    defaultPolicies: { mac_control: 'allowWhenUserInitiated' },
  },
  {
    id: 'user-files',
    label: 'Your Files',
    description: 'Controls finding, reading, opening, editing and saving documents. The file picker can grant access to an individual document elsewhere on your Mac.',
    blastRadius: 'Can read documents in those folders and send their text to your AI model. Saving asks first, never replaces a file unless you say so, and backs up what it replaces.',
    actions: ['list_files', 'read_file', 'write_file'],
    defaultPolicies: {
      list_files: 'allowWhenUserInitiated',
      read_file: 'allowWhenUserInitiated',
      write_file: 'askEveryTime',
    },
  },
  {
    id: 'provider-data',
    label: 'Provider Data',
    description: 'Controls model-backed analysis and generation actions that can send task context to AI providers.',
    blastRadius: 'Can send prompts, transcripts, images, or selected screen/camera frames to configured model providers.',
    actions: ['openai_vision', 'openai_web_search', 'claude_web_search', 'openai_meeting_summary', 'openai_call_reply', 'openai_generate_image', 'get_provider_client_config', 'ai_complete', 'test_model_route'],
    defaultPolicies: {
      ai_complete: 'allowWhenUserInitiated',
      test_model_route: 'allowWhenUserInitiated',
      openai_vision: 'allowWhenUserInitiated',
      openai_web_search: 'allowWhenUserInitiated',
      claude_web_search: 'allowWhenUserInitiated',
      openai_meeting_summary: 'allowWhenUserInitiated',
      openai_call_reply: 'allowWhenUserInitiated',
      openai_generate_image: 'askEveryTime',
      get_provider_client_config: 'allowWhenUserInitiated',
    },
  },
];

const policyRank: Record<PolicyValue, number> = { disabled: 0, askEveryTime: 1, allowWhenUserInitiated: 2 };

const policyLabel = (policy: GroupPolicy) => {
  if (policy === 'disabled') return 'Off';
  if (policy === 'askEveryTime') return 'Ask';
  if (policy === 'allowWhenUserInitiated') return 'On When Asked';
  if (policy === 'unknown') return 'Unknown';
  return 'Mixed';
};

const policyClass = (policy: GroupPolicy) => {
  if (policy === 'disabled') return '';
  if (policy === 'askEveryTime') return 'jx-chip-orange';
  if (policy === 'allowWhenUserInitiated') return 'jx-chip-green';
  if (policy === 'unknown') return 'jx-chip-red';
  return 'jx-chip-blue';
};

const buttonClass = (active: boolean, policy: PolicyValue) => {
  if (active) {
    // Selected segment: raised white thumb, tinted label for the policy's meaning.
    if (policy === 'disabled') return 'bg-[var(--jx-surface-raised)] text-[color:var(--jx-label)] shadow-[0_1px_3px_rgba(0,0,0,0.16)]';
    if (policy === 'askEveryTime') return 'bg-[var(--jx-surface-raised)] text-[color:var(--jx-orange)] shadow-[0_1px_3px_rgba(0,0,0,0.16)]';
    return 'bg-[var(--jx-surface-raised)] text-[color:var(--jx-green)] shadow-[0_1px_3px_rgba(0,0,0,0.16)]';
  }
  return 'text-[color:var(--jx-label-secondary)] hover:text-[color:var(--jx-label)]';
};

const formatTimestamp = (value?: string) => {
  if (!value) return 'Default';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export const AdminControlsPanel: React.FC<AdminControlsPanelProps> = ({ onLog }) => {
  const { confirm: confirmDialog, perform: performConfirmedAction } = useOwnedConfirmation();
  const [security, setSecurity] = useState<any>({});
  const [policies, setPolicies] = useState<Record<string, ActionPermissionRecord>>({});
  const [connectorPolicies, setConnectorPolicies] = useState<Record<string, PolicyValue>>({});
  const [activity, setActivity] = useState<{ background: string; writes: string; visual: string }>({
    background: 'Checking sessions…', writes: 'Checking connections…', visual: 'Checking sessions…',
  });
  const [auditEvents, setAuditEvents] = useState<any[]>([]);
  const [selfModifyStatus, setSelfModifyStatus] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  // Non-empty when saved permissions are unreadable or could not be loaded.
  const [permissionsUnknown, setPermissionsUnknown] = useState('');
  const [hostReview, setHostReview] = useState('');
  const requiresUnavailableApproval = (group: RiskGroup, next: PolicyValue) => hostReview === 'unavailable'
    && group.actions.some(action => policyRank[next] > policyRank[policyForAction(group, action)]);

  const refresh = useCallback(async () => {
    setBusy(current => current || 'refresh');
    setError('');
    try {
      const [trustResult, connectorsResult, selfModifyResult] = await Promise.allSettled([
        executeLocalAgentAction('trust_center_status', {}, 15000),
        executeLocalAgentAction('list_connectors', {}, 15000),
        executeLocalAgentAction('self_modify_status', {}, 12000),
      ]);
      const trust = trustResult.status === 'fulfilled' ? trustResult.value : {};
      const connectors = connectorsResult.status === 'fulfilled' ? connectorsResult.value : {};
      // Never fall back to the defaults when the saved permissions are unknown:
      // they may hold revocations the user made.
      const unreadableFiles: string[] = Array.isArray(connectors.unreadableFiles) ? connectors.unreadableFiles : [];
      const permissionsUnreadable = connectors.policies === null
        || unreadableFiles.length > 0
        || (connectors.connectors || []).some((connector: any) => connector?.permissionsUnreadable);
      const unknownDetail = connectorsResult.status === 'rejected'
        ? String(connectorsResult.reason?.message || 'The local agent did not return them.')
        : permissionsUnreadable
          ? `Jasper could not read ${unreadableFiles.join(', ') || 'the saved permissions file'}. Restore or repair it; Jasper will not overwrite it.`
          : '';
      setPermissionsUnknown(unknownDetail && `Saved action permissions are unknown, so these policy controls are locked. ${unknownDetail}`);
      const actionPolicyMap: Record<string, PolicyValue> = {};
      for (const connector of connectors.connectors || trust.connectors || []) {
        for (const [action, policy] of Object.entries(connector.actionPolicies || {})) {
          actionPolicyMap[action] = policy as PolicyValue;
        }
      }
      const sessionsKnown = trustResult.status === 'fulfilled' && !trust.unreadableFiles?.length;
      const background = trust.backgroundCapture;
      const connectedWrites = (connectors.connectors || []).filter((connector: any) =>
        connector.writeActions?.some((action: string) => RISK_GROUPS.find(group => group.id === 'external-writes')?.actions.includes(action)
          && connector.actionPolicies?.[action] !== 'disabled') && ['connected', 'available', 'ready', 'configured'].includes(connector.status));
      setActivity({
        background: sessionsKnown && background ? (background.activeLifelogs || background.teaching
          ? [background.activeLifelogs ? background.activeLifelogs + ' active lifelog session(s)' : '', background.teaching ? 'Teach Jasper is recording steps' : ''].filter(Boolean).join(' · ')
          : 'No background session is active.') : 'Background session status unavailable.',
        visual: sessionsKnown && Array.isArray(trust.activeVisionSessions) ? (trust.activeVisionSessions.length ? 'An explicit sharing session is active.' : 'No ongoing sharing session.') : 'Sharing status unavailable.',
        writes: unknownDetail ? 'Connection status unavailable.' : connectedWrites.length ? 'Available connections: ' + connectedWrites.map((connector: any) => connector.name || connector.id).join(', ') : 'No available write connection reported.',
      });
      setSecurity(trust.security || {});
      setAuditEvents(Array.isArray(trust.auditEvents) ? trust.auditEvents : []);
      setPolicies(connectors.policies || {});
      setConnectorPolicies(actionPolicyMap);
      setSelfModifyStatus(selfModifyResult.status === 'fulfilled' ? selfModifyResult.value : null);
    } catch (refreshError: any) {
      setError(refreshError?.message || 'Admin controls are unavailable.');
    } finally {
      setBusy(current => (current === 'refresh' ? '' : current));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const policyForAction = useCallback((group: RiskGroup, action: string): PolicyValue => {
    return policies[action]?.policy || connectorPolicies[action] || group.defaultPolicies[action] || 'allowWhenUserInitiated';
  }, [connectorPolicies, policies]);

  const groupSummaries = useMemo(() => RISK_GROUPS.map(group => {
    if (permissionsUnknown) return { group, policy: 'unknown' as GroupPolicy, latest: undefined, owner: 'unknown' };
    const actionPolicies = group.actions.map(action => policyForAction(group, action));
    const uniquePolicies = [...new Set(actionPolicies)];
    const groupPolicy = uniquePolicies.length === 1 ? uniquePolicies[0] : 'mixed';
    const explicitRecords = group.actions.map(action => policies[action]).filter(Boolean);
    const latest = explicitRecords
      .map(record => record.updatedAt || '')
      .filter(Boolean)
      .sort()
      .at(-1);
    const owner = explicitRecords.find(record => record.updatedBy)?.updatedBy || 'system default';
    return { group, policy: groupPolicy as GroupPolicy, latest, owner };
  }), [permissionsUnknown, policies, policyForAction]);

  const setGroupPolicy = async (group: RiskGroup, policy: PolicyValue) => {
    const currentPolicy = groupSummaries.find(summary => summary.group.id === group.id)?.policy;
    const isIncrease = policy === 'askEveryTime' && currentPolicy === 'disabled';
    if (isIncrease && !(await confirmDialog({ title: `Turn on ${group.label}?`, message: group.blastRadius, confirmLabel: 'Turn on', tone: 'danger' }))) return;
    if (policy === 'allowWhenUserInitiated' && !(await confirmDialog({ title: `Allow ${group.label} when Jasper believes you initiated it?`, message: group.blastRadius, confirmLabel: 'Allow', tone: 'danger' }))) return;

    setBusy(`policy:${group.id}:${policy}`);
    setMessage('');
    setError('');
    try {
      await performConfirmedAction(() => executeLocalAgentAction('set_action_permission', {
        actions: group.actions.map(action => ({ action, policy })),
        reason: `${group.label} set from Admin Controls`,
        updatedBy: 'local-admin',
      }, 12000, { dashboard: true }), 'Action permissions updated.');
      if (group.id === 'visual-capture' && policy === 'disabled') window.dispatchEvent(new Event('jasper-stop-visual-capture'));
      setMessage(`${group.label} set to ${policyLabel(policy)}.`);
      onLog?.(`Admin Controls: ${group.label} set to ${policyLabel(policy)}.`, 'SYSTEM');
      await refresh();
    } catch (policyError: any) {
      await refresh();
      setError(policyError?.message || `Could not update ${group.label}.`);
    } finally {
      setBusy('');
    }
  };

  const restoreGroupDefaults = async (group: RiskGroup) => {
    if (!(await confirmDialog({ title: `Restore secure defaults for ${group.label}?`, message: 'This resets the actions in this group to their conservative defaults.', confirmLabel: 'Restore defaults' }))) return;
    setBusy(`defaults:${group.id}`);
    setMessage('');
    setError('');
    try {
      await performConfirmedAction(() => executeLocalAgentAction('set_action_permission', {
        actions: group.actions.map(action => ({ action, policy: group.defaultPolicies[action] || 'allowWhenUserInitiated' })),
        reason: `${group.label} restored to secure defaults`,
        updatedBy: 'local-admin',
      }, 12000, { dashboard: true }), 'Secure defaults restored.');
      setMessage(`${group.label} restored to secure defaults.`);
      onLog?.(`Admin Controls: ${group.label} restored to secure defaults.`, 'SYSTEM');
      await refresh();
    } catch (defaultError: any) {
      await refresh();
      setError(defaultError?.message || `Could not restore ${group.label}.`);
    } finally {
      setBusy('');
    }
  };

  const toggleKillSwitch = async () => {
    const next = !security.killSwitch;
    const confirmed = next
      ? await confirmDialog({ title: 'Enable the Jasper kill switch?', message: 'This blocks non-trust local-agent actions until you turn it off here. It stays on if Jasper restarts.', confirmLabel: 'Enable kill switch', tone: 'danger' })
      : await confirmDialog({ title: 'Turn off the Jasper kill switch?', message: 'Local-agent actions will run again under your saved permissions. Jasper cannot turn the kill switch off by itself.', confirmLabel: 'Turn off kill switch', tone: 'danger' });
    if (!confirmed) return;
    setBusy('kill-switch');
    setMessage('');
    setError('');
    try {
      const result = await performConfirmedAction(() => executeLocalAgentAction('set_kill_switch', { enabled: next }, 12000, { dashboard: !next }), next ? 'Kill switch enabled.' : 'Kill switch disabled.');
      setMessage(result.message || (next ? 'Kill switch enabled.' : 'Kill switch disabled.'));
      if (next) window.dispatchEvent(new Event('jasper-stop-visual-capture'));
      onLog?.(`Admin Controls: kill switch ${next ? 'enabled' : 'disabled'}.`, 'SYSTEM');
      await refresh();
    } catch (killError: any) {
      setError(killError?.message || 'Could not update kill switch.');
    } finally {
      setBusy('');
    }
  };

  const exportAudit = async () => {
    setBusy('export-audit');
    setMessage('');
    setError('');
    try {
      const result = await executeLocalAgentAction('export_audit_events', { limit: 200 }, 15000);
      setMessage(result.message || 'Audit export created.');
      if (result.artifactUrl) window.open(result.artifactUrl, '_blank', 'noopener,noreferrer');
    } catch (auditError: any) {
      setError(auditError?.message || 'Could not export audit events.');
    } finally {
      setBusy('');
    }
  };

  const createDiagnostics = async () => {
    setBusy('diagnostics');
    setMessage('');
    setError('');
    try {
      const result = await executeLocalAgentAction('collect_support_bundle', { setupDiagnostics: false }, 25000);
      setMessage(result.message || 'Support diagnostics created.');
      if (result.artifactUrl) window.open(result.artifactUrl, '_blank', 'noopener,noreferrer');
    } catch (diagnosticError: any) {
      setError(diagnosticError?.message || 'Could not create diagnostics.');
    } finally {
      setBusy('');
    }
  };

  const latestSelfRepair = selfModifyStatus?.latestJob;

  return (
    <section className="jx jx-card overflow-hidden">
      <div className="px-5 pb-4 pt-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="jx-title">Admin Controls</div>
            <div className="jx-caption mt-1">
              Manage local risk toggles, action policies, audit export, and support diagnostics from inside Jasper.
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={refresh}
              disabled={busy === 'refresh'}
              className="jx-button jx-button-secondary max-sm:!min-h-11"
            >
              {busy === 'refresh' ? 'Checking' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={toggleKillSwitch}
              disabled={busy === 'kill-switch' || (hostReview === 'unavailable' && security.killSwitch)}
              aria-pressed={Boolean(security.killSwitch)}
              className={`jx-button max-sm:!min-h-11 ${security.killSwitch ? '' : 'jx-button-danger'}`}
              style={security.killSwitch ? { background: 'var(--jx-orange)', color: '#fff' } : undefined}
            >
              {busy === 'kill-switch' ? 'Saving' : security.killSwitch ? 'Disable Kill Switch' : 'Enable Kill Switch'}
            </button>
          </div>
        </div>
        <div className="mt-4 grid overflow-hidden rounded-[14px] bg-[var(--jx-fill)] md:grid-cols-3 max-md:divide-y-[0.5px] md:divide-x-[0.5px] divide-[color:var(--jx-separator)]">
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Security Score</div>
            <div className="mt-0.5 text-[20px] font-bold tabular-nums text-[color:var(--jx-label)]">{security.score ?? 'Unknown'}</div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Sensitive Events</div>
            <div className="mt-0.5 text-[20px] font-bold tabular-nums text-[color:var(--jx-label)]">{auditEvents.length}</div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Self-Repair</div>
            <div className="mt-1 truncate text-[15px] font-semibold text-[color:var(--jx-label)]">{selfModifyStatus?.repairMode === 'helper-recovery' ? 'Helper recovery' : latestSelfRepair?.status || 'No runs yet'}</div>
          </div>
        </div>
      </div>

      <div className="mx-5 mb-4"><MacAccessPanel onHostReview={setHostReview} /></div>
      {(message || error) && (
        <div className="space-y-2 px-5 pb-4" aria-live="polite">
          {message && <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-green)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">{message}</div>}
          {error && <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-red)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">{error}</div>}
        </div>
      )}

      {permissionsUnknown && (
        <div role="alert" className="mx-5 mb-4 rounded-[10px] bg-[color-mix(in_srgb,var(--jx-red)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">
          {permissionsUnknown}
        </div>
      )}

      <div className="mx-5 mb-5 divide-y-[0.5px] divide-[color:var(--jx-separator)] overflow-hidden rounded-[14px] bg-[var(--jx-fill)]">
        {groupSummaries.map(({ group, policy, latest, owner }) => (
          <div key={group.id} className="grid gap-4 px-4 py-4 xl:grid-cols-[minmax(0,1fr)_400px]">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="jx-headline">{group.label}</h3>
                <span className={`jx-chip !text-[12px] ${policyClass(policy)}`}>{group.id === 'self-repair' && selfModifyStatus?.repairMode === 'helper-recovery' ? 'Development only' : policyLabel(policy)}</span>
              </div>
              <p className="mt-1 text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">{group.id === 'self-repair' && selfModifyStatus?.repairMode === 'helper-recovery' ? 'This installed build can check and recover its helper. Source-code repair requires a development checkout.' : group.description}</p>
              {group.id === 'background-capture' && <p className="jx-caption">{activity.background}</p>}
              {group.id === 'visual-capture' && <p className="jx-caption">{activity.visual} Review Camera and Screen Recording above.</p>}
              {group.id === 'external-writes' && <p className="jx-caption">{activity.writes}</p>}
              <div className="mt-2 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
                {group.id === 'self-repair' && selfModifyStatus?.repairMode === 'helper-recovery' ? 'Use Check and recover helper above.' : group.blastRadius}
              </div>
              <details className="mt-2 text-[12px] text-[color:var(--jx-label-secondary)]">
                <summary className="cursor-pointer rounded-[6px] font-medium text-[color:var(--jx-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]">Technical actions</summary>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {group.actions.map(action => (
                    <span key={action} className="rounded-[6px] bg-[var(--jx-surface-solid)] px-2 py-1 font-mono text-[12px] text-[color:var(--jx-label-secondary)]">{action}</span>
                  ))}
                </div>
              </details>
            </div>
            <div className="space-y-3">
              <div role="group" aria-label={`${group.label} policy`} className="grid grid-cols-3 gap-0.5 rounded-[9px] bg-[var(--jx-fill)] p-0.5">
                {(['disabled', 'askEveryTime', 'allowWhenUserInitiated'] as PolicyValue[]).map(nextPolicy => (
                  <button
                    key={nextPolicy}
                    type="button"
                    onClick={() => setGroupPolicy(group, nextPolicy)}
                    title={requiresUnavailableApproval(group, nextPolicy) ? 'Increasing this permission requires an Apple team-signed Jasper build.' : undefined}
                    disabled={requiresUnavailableApproval(group, nextPolicy) || (group.id === 'self-repair' && selfModifyStatus?.repairMode === 'helper-recovery') || policy === 'unknown' || busy.startsWith(`policy:${group.id}`)}
                    aria-pressed={policy === nextPolicy}
                    className={`min-h-8 rounded-[7px] px-2 py-1.5 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] disabled:cursor-not-allowed disabled:opacity-50 max-sm:min-h-11 ${buttonClass(policy === nextPolicy, nextPolicy)}`}
                  >
                    {policyLabel(nextPolicy)}
                  </button>
                ))}
              </div>
              <div className="grid gap-x-4 gap-y-1 px-1 text-[12px] text-[color:var(--jx-label-secondary)] sm:grid-cols-2">
                <div>
                  <span className="font-semibold text-[color:var(--jx-label)]">Owner:</span> {owner}
                </div>
                <div>
                  <span className="font-semibold text-[color:var(--jx-label)]">Changed:</span> {policy === 'unknown' ? 'Unknown' : formatTimestamp(latest)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => restoreGroupDefaults(group)}
                disabled={(group.id === 'self-repair' && selfModifyStatus?.repairMode === 'helper-recovery') || policy === 'unknown' || busy === `defaults:${group.id}`}
                className="jx-button jx-button-secondary w-full max-sm:!min-h-11"
              >
                {busy === `defaults:${group.id}` ? 'Restoring' : 'Restore Secure Defaults'}
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 px-5 pb-2">
        <button
          type="button"
          onClick={exportAudit}
          disabled={busy === 'export-audit'}
          className="jx-button jx-button-secondary max-sm:!min-h-11"
        >
          {busy === 'export-audit' ? 'Exporting Audit' : 'Export Audit'}
        </button>
        <button
          type="button"
          onClick={createDiagnostics}
          disabled={busy === 'diagnostics'}
          className="jx-button jx-button-secondary max-sm:!min-h-11"
        >
          {busy === 'diagnostics' ? 'Creating Diagnostics' : 'Create local diagnostics'}
        </button>
      </div>
      <p className="jx-caption px-5 pb-5">Diagnostics open as a local file for review. Nothing is uploaded. Check for private details before manually sharing with support; connection setup probes (Messages, Teams and Gmail) are skipped.</p>
    </section>
  );
};
