import React, { useState } from 'react';
import {
  MEDIA_PERMISSIONS,
  macPermissionBridge,
  openMacPermissionSettings,
  relaunchJasper,
  requestMacAccess,
  useMacPermissions,
  type MediaPermissionKind,
} from '../utils/macPermissions';

const statusLabels: Record<string, string> = {
  granted: 'Allowed',
  denied: 'Off',
  'not-determined': 'Not asked yet',
  restricted: 'Restricted',
  unknown: 'Status unavailable',
};

// One row per permission with a single "Allow" button. Allow asks macOS
// directly, resets a stale earlier "Don't Allow" for Jasper only, and falls
// back to the exact System Settings pane when it cannot.
export function MacPermissionGuide() {
  const { checked, statuses, results, busy } = useMacPermissions();
  const [error, setError] = useState('');
  const bridge = macPermissionBridge();

  if (!bridge) {
    return (
      <div role="note" aria-label="Mac access guidance" className="space-y-2 text-[13px] leading-5">
        <p>This window cannot change Mac permissions. Open the Jasper Mac app to allow them from Setup, or turn them on yourself in System Settings › Privacy &amp; Security.</p>
        <ul className="list-disc space-y-1 pl-5">
          {MEDIA_PERMISSIONS.map(({ kind, label, description }) => (
            <li key={kind}><strong>{kind === 'screen' ? 'Screen & System Audio Recording' : label}</strong>: {description}</li>
          ))}
        </ul>
        <p className="jx-caption">Your browser asks for the microphone and camera itself the first time Jasper uses them.</p>
      </div>
    );
  }

  const act = (action: () => Promise<unknown>) => {
    setError('');
    void action().catch(failure => setError(failure instanceof Error
      ? failure.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
      : 'That did not finish. Try again.'));
  };
  const allow = (kind: MediaPermissionKind) => act(() => requestMacAccess(kind));

  return (
    <div aria-label="Allow Mac access" role="group" className="space-y-2">
      {MEDIA_PERMISSIONS.map(({ kind, label, description }) => {
        const status = statuses[kind] || '';
        const result = results[kind];
        const relaunch = result?.next === 'relaunch';
        const allowed = status === 'granted' && !relaunch;
        const chip = allowed ? 'jx-chip jx-chip-green' : status === 'denied' || status === 'restricted' || relaunch ? 'jx-chip jx-chip-orange' : 'jx-chip';
        return (
          <div key={kind} role="group" aria-label={label} className="flex flex-wrap items-start justify-between gap-3 rounded-[10px] bg-[var(--jx-fill)] px-3 py-2">
            <div className="min-w-0 flex-1">
              <strong className="text-[13px] text-[color:var(--jx-label)]">{label}</strong>
              <p className="jx-caption">{description}</p>
              {result?.message && <p role="status" className="mt-1 text-[13px] leading-5 text-[color:var(--jx-label)]">{result.message}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className={`${chip} !text-[12px]`}>{relaunch ? 'Needs reopen' : statusLabels[status] || (checked ? 'Status unavailable' : 'Checking…')}</span>
              {relaunch && (
                <button type="button" className="jx-button" onClick={() => act(relaunchJasper)}>Quit &amp; Reopen Jasper</button>
              )}
              {!relaunch && !allowed && (
                <button type="button" aria-label={'Allow ' + label} disabled={Boolean(busy)} className="jx-button" onClick={() => allow(kind)}>
                  {busy === kind ? 'Asking macOS…' : 'Allow'}
                </button>
              )}
              {!allowed && !relaunch && result?.next === 'settings' && (
                <button type="button" aria-label={'Open System Settings for ' + label} disabled={Boolean(busy)} className="jx-button jx-button-secondary" onClick={() => act(() => openMacPermissionSettings(kind))}>
                  Open System Settings
                </button>
              )}
            </div>
          </div>
        );
      })}
      {error && <p role="alert" className="text-[13px] leading-5 text-[color:var(--jx-label)]">{error}</p>}
    </div>
  );
}
