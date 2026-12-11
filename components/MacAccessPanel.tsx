import React, { useCallback, useEffect, useState } from 'react';
import { confirmDialog, notifyError } from './Notifications';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { cliCheckPreference, CLI_CHECKED_EVENT, confirmSetupCliCheck, disableAutoCliChecks, refreshAutomaticCliChecks } from '../utils/setupCliConsent';
import { MacPermissionGuide } from './MacPermissionGuide';

const permissions = [
  ['accessibility', 'Accessibility', 'Control windows and keyboard shortcuts.'],
  ['automation', 'Automation', 'Let Jasper control the apps you choose.'],
  ['calendars', 'Calendars', 'Allow full calendar access for Jasper or Jasper Calendar Helper to read the iCloud and work calendars on this Mac.'],
  ['files', 'Files and Folders', 'Open documents in Desktop, Downloads and Documents. Use the picker for another file.'],
  ['disk', 'Full Disk Access', 'Optional. To grant access, turn on Jasper Alpha. Use + to add it from Applications if needed.'],
] as const;

type DesktopAccess = {
  macPermissions: () => Promise<Record<string, string> | null>;
  setLocalMacApprovals: (enabled: boolean) => Promise<boolean>;
  openMacPermission: (id: string) => Promise<void>;
  recoverHelper: () => Promise<string>;
};
const desktop = (): DesktopAccess | undefined => (window as any).jasperDesktop?.macPermissions ? (window as any).jasperDesktop : undefined;
const statusLabels: Record<string, string> = { granted: 'Allowed', denied: 'Denied', restricted: 'Restricted', 'not-determined': 'Not requested yet', 'needs-access': 'Needs permission', review: 'Review in System Settings' };

async function chooseAutoChecks() {
  const result = await confirmSetupCliCheck(
    message => confirmDialog({ title: 'Check CLI logins automatically?', message, confirmLabel: 'Allow automatic checks', cancelLabel: 'Keep manual' }),
    operation => operation(), true,
  );
  if (result.cancelled) await disableAutoCliChecks();
  window.dispatchEvent(new Event(CLI_CHECKED_EVENT));
}

let checking: Promise<void> | undefined;
async function checkAtLaunch() {
  if (!desktop() || document.hidden) return;
  const { preference } = await cliCheckPreference();
  if (preference === 'enabled') return refreshAutomaticCliChecks();
  if (preference !== 'ask') return;
  const status = await executeLocalAgentAction('provider_credentials_status');
  if (status.cliAuthAllowed && status.accessRegistry?.providers?.some((p: any) => p.installed && p.routerProviderId)) await chooseAutoChecks();
}

export function useAutomaticCliDiscovery() {
  useEffect(() => {
    if (!desktop()) return;
    const check = () => {
      if (!checking) checking = checkAtLaunch().catch(() => {}).finally(() => { checking = undefined; });
    };
    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, 300000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
}

export function MacAccessPanel({ onHostReview }: { onHostReview?: (status: string) => void } = {}) {
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [mode, setMode] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const bridge = desktop();
  const refresh = useCallback(async () => {
    const current = desktop();
    if (!current) return;
    await Promise.all([
      current.macPermissions().then(value => { setStatuses(value || {}); onHostReview?.(value?.hostReview || 'unknown'); }).catch(() => { setStatuses({}); onHostReview?.('unknown'); }),
      cliCheckPreference().then(value => setMode(value.preference)).catch(() => setMode('')),
    ]);
  }, [onHostReview]);
  useEffect(() => {
    void refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener(CLI_CHECKED_EVENT, refresh);
    return () => { window.removeEventListener('focus', refresh); window.removeEventListener(CLI_CHECKED_EVENT, refresh); };
  }, [refresh]);
  if (!bridge) return null;
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try { await action(); await refresh(); }
    catch (error) { notifyError(error instanceof Error ? error.message : 'This check could not finish.'); }
    finally { setBusy(false); }
  };
  const localApprovalsEnabled = statuses.hostReview === 'available';
  return (
    <section id="mac-permissions" aria-label="Mac permissions" className="jx-card space-y-3 p-4">
      <h3 className="jx-headline">Mac permissions</h3>
      <p className="jx-caption">Choose a setting below. After changing access in System Settings, return here to see the latest status.</p>
      {statuses.hostReviewMode === 'local' && <div className="space-y-2 border-b border-[color:var(--jx-separator)] pb-3">
        <strong>Local Mac approvals</strong>
        <p className="jx-caption">{localApprovalsEnabled ? 'This build can now ask you to approve sensitive actions.' : 'Enable this build to ask before it types in other apps, runs Codex jobs, or increases Admin permissions. A new private build asks you to enable it again.'}</p>
        <button type="button" disabled={busy} className="jx-button jx-button-secondary" onClick={() => void run(async () => {
          const changed = await bridge.setLocalMacApprovals(!localApprovalsEnabled);
          if (changed) setMessage(localApprovalsEnabled ? 'Local Mac approvals are off.' : 'Local Mac approvals are enabled for this build.');
        })}>{localApprovalsEnabled ? 'Turn off local Mac approvals' : 'Enable local Mac approvals'}</button>
      </div>}
      {statuses.hostReview === 'unavailable' && statuses.hostReviewMode !== 'local' && <p role="note" className="jx-caption">Mac approval is unavailable. Open a verified Jasper installer to use sensitive Mac controls.</p>}
      <div className="space-y-2 border-b border-[color:var(--jx-separator)] pb-3">
        <strong>Microphone, Camera and Screen Recording</strong>
        <p className="jx-caption">Allow asks macOS for you. If you said no before, Jasper clears that old answer so macOS can ask again.</p>
        <MacPermissionGuide />
      </div>
      {permissions.map(([id, label, description]) => (
        <div key={id} className="flex items-center justify-between gap-3 border-b border-[color:var(--jx-separator)] pb-2">
          <div><strong>{label}</strong><p className="jx-caption">{description}</p><span className="jx-caption">{statusLabels[statuses[id]] || 'Status unavailable'}</span></div>
          <button type="button" aria-label={'Review ' + label} disabled={busy} className="jx-button jx-button-secondary" onClick={() => void run(() => bridge.openMacPermission(id))}>Review</button>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={busy || !mode} className="jx-button jx-button-secondary" onClick={() => void run(async () => {
          if (mode === 'enabled') await disableAutoCliChecks();
          else await chooseAutoChecks();
        })}>{mode === 'enabled' ? 'Turn off automatic CLI checks' : 'Enable automatic CLI checks'}</button>
        <button type="button" disabled={busy} className="jx-button jx-button-secondary" onClick={() => void run(async () => { setMessage(await bridge.recoverHelper()); })}>Check and recover helper</button>
        <button type="button" disabled={busy} className="jx-button jx-button-secondary" onClick={() => void run(refresh)}>Refresh status</button>
      </div>
      {message && <p role="status" className="jx-caption">{message}</p>}
    </section>
  );
}
