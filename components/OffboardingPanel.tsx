import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { useOwnedConfirmation } from './Notifications';

type OffboardingPanelProps = {
  onLog?: (message: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;
};

type LocalDataTarget = {
  id: string;
  label: string;
  description?: string;
  paths?: string[];
  defaultSelected?: boolean;
  summary?: {
    exists?: boolean;
    files?: number;
    directories?: number;
    bytes?: number;
    truncated?: boolean;
    symlinks?: number;
  };
  providerCredentials?: Array<{
    id: string;
    label: string;
    configured?: boolean;
    sourceLabel?: string;
  }>;
};

type LocalDataInventory = {
  recovery?: boolean;
  recoveryReason?: string;
  archivePreviewError?: string;
  resetPhrase: string;
  archiveRoot: string;
  deletePhrase?: string;
  deletionTargets?: LocalDataTarget[];
  retainedSharedPaths?: string[];
  retainedPermissionGuidance?: string;
  deletion?: { pending?: { requestId: string; targets: string[]; progress?: { attempting?: string; completed?: string[] } } | null; lastResult?: { message: string; completedAt?: string; cancelledAt?: string; deletedPaths?: string[]; progress?: { attempting?: string; completed?: string[] } } | null };
  targets: LocalDataTarget[];
  gmail?: {
    status?: string;
    message?: string;
    connectedCount?: number;
    accountCount?: number;
  };
  providers?: Array<{
    id: string;
    label: string;
    configured?: boolean;
    sourceLabel?: string;
  }>;
};

const formatBytes = (bytes?: number) => {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(1)} GB`;
};

const formatTargetSummary = (target: LocalDataTarget) => {
  const summary = target.summary || {};

  const parts = [
    `${Number(summary.files || 0)} files`,
    `${Number(summary.directories || 0)} folders`,
    formatBytes(summary.bytes),
  ];
  if (summary.symlinks) parts.push(`${summary.symlinks} symbolic link(s); linked data is not counted. Remove or relocate links before deletion.`);
  if (summary.truncated) parts.push('partial scan');
  return summary.exists ? parts.join(' / ') : 'No local data found';
};

const providerStatusLine = (target: LocalDataTarget) => {
  const providers = target.providerCredentials || [];
  if (!providers.length) return '';
  const configured = providers.filter(provider => provider.configured);
  return `${configured.length}/${providers.length} providers configured`;
};

export const OffboardingPanel: React.FC<OffboardingPanelProps> = ({ onLog }) => {
  const { confirm: confirmDialog, perform: performConfirmedAction } = useOwnedConfirmation();
  const [inventory, setInventory] = useState<LocalDataInventory | null>(null);
  const [inventoryStale, setInventoryStale] = useState(false);
  const [selectedTargets, setSelectedTargets] = useState<Set<string>>(new Set());
  const [confirmationText, setConfirmationText] = useState('');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [archivePath, setArchivePath] = useState('');
  const [mode, setMode] = useState<'keep' | 'archive' | 'delete'>('keep');

  const resetPhrase = mode === 'delete' ? inventory?.deletePhrase || 'PERMANENTLY DELETE JASPER DATA' : inventory?.resetPhrase || 'RESET JASPER';
  const targets = (mode === 'delete' ? inventory?.deletionTargets : inventory?.targets) || [];
  const pending = inventory?.deletion?.pending;
  const selectedCount = selectedTargets.size;
  const canReset = mode !== 'keep' && !inventoryStale && !inventory?.recovery && !pending && selectedCount > 0 && confirmationText === resetPhrase && !busy;

  const totals = useMemo(() => targets.reduce((acc, target) => {
    if (!selectedTargets.has(target.id)) return acc;
    const summary = target.summary || {};
    acc.files += Number(summary.files || 0);
    acc.directories += Number(summary.directories || 0);
    acc.bytes += Number(summary.bytes || 0);
    return acc;
  }, { files: 0, directories: 0, bytes: 0 }), [selectedTargets, targets]);

  const refresh = useCallback(async () => {
    setBusy(current => current || 'refresh');
    setError('');
    try {
      const result = await executeLocalAgentAction('local_data_inventory', {}, 15000);
      const nextInventory: LocalDataInventory = {
        recovery: result.recovery === true,
        retainedPermissionGuidance: result.retainedPermissionGuidance,
        recoveryReason: result.recoveryReason,
        archivePreviewError: result.archivePreviewError,
        resetPhrase: result.resetPhrase || 'RESET JASPER',
        archiveRoot: result.archiveRoot || '',
        deletePhrase: result.deletePhrase,
        deletionTargets: Array.isArray(result.deletionTargets) ? result.deletionTargets : [],
        retainedSharedPaths: Array.isArray(result.retainedSharedPaths) ? result.retainedSharedPaths : [],
        deletion: result.deletion || {},
        targets: Array.isArray(result.targets) ? result.targets : [],
        gmail: result.gmail || {},
        providers: Array.isArray(result.providers) ? result.providers : [],
      };
      setInventory(nextInventory);
      setInventoryStale(false);
      setSelectedTargets(new Set());
      return nextInventory;
    } catch (refreshError: any) {
      setInventoryStale(true);
      setError(refreshError?.message || 'Could not load local data inventory.');
      return null;
    } finally {
      setBusy(current => (current === 'refresh' ? '' : current));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const toggleTarget = (targetId: string) => {
    setSelectedTargets(current => {
      const next = new Set(current);
      if (next.has(targetId)) next.delete(targetId);
      else next.add(targetId);
      return next;
    });
  };

  const reconcileFailure = async (failure: any, operation: 'schedule' | 'cancel' | 'archive') => {
    const latest = await refresh();
    const unknownResponse = failure && (Object.prototype.hasOwnProperty.call(failure, 'localAgentReachable') || typeof failure.timeoutMs === 'number');
    const cause = unknownResponse
      ? operation === 'cancel' ? 'Cancellation was not confirmed.' : operation === 'archive' ? 'The archive result was not confirmed. Check the local archive before retrying.' : 'The scheduling response was not confirmed.'
      : failure?.message || 'Jasper could not complete this request.';
    const state = !latest
      ? 'Could not refresh the local data inventory.'
      : latest.deletion?.pending
        ? 'Latest check shows a pending deletion. Cancel it before restarting Jasper.'
        : 'Latest check shows no pending deletion.';
    setError(`${cause} ${state}`);
  };

  const resetSelectedData = async () => {
    if (!canReset) return;
    if (!(await confirmDialog({
      title: `${mode === 'delete' ? 'Permanently delete' : 'Archive'} ${selectedCount} Jasper data group${selectedCount === 1 ? '' : 's'}?`,
      message: mode === 'delete' ? 'The selected data will be permanently deleted when the local agent next starts. This includes data written before that restart. No recovery archive is created. Shared vault files, external accounts and backups remain. ' + targets.filter(target => selectedTargets.has(target.id)).map(target => target.description || '').join(' ') : 'The selected data will be moved to a local archive on this Mac. Archiving retains a copy, including Gmail tokens.',
      confirmLabel: mode === 'delete' ? 'Schedule permanent deletion' : 'Archive data',
      tone: 'danger',
    }))) return;
    setBusy('reset');
    setMessage('');
    setError('');
    setArchivePath('');
    try {
      const result = await performConfirmedAction(() => executeLocalAgentAction(mode === 'delete' ? 'permanently_delete_local_data' : 'reset_local_data', {
        targets: Array.from(selectedTargets),
        confirmed: true,
        confirmationText: resetPhrase,
      }, 45000), mode === 'delete' ? 'Permanent deletion is scheduled for restart.' : 'Selected Jasper data was archived.');
      setArchivePath(result.archivePath || '');
      setMessage(result.message || (mode === 'delete' ? 'Permanent deletion is scheduled for restart.' : 'Selected Jasper data was archived.'));
      onLog?.(mode === 'delete' ? 'Uninstall & Data: permanent deletion is pending an agent restart.' : 'Uninstall & Data: selected local Jasper data was archived.', 'SYSTEM');
      setConfirmationText('');
      await refresh();
    } catch (resetError: any) {
      await reconcileFailure(resetError, mode === 'delete' ? 'schedule' : 'archive');
    } finally {
      setBusy('');
    }
  };

  const cancelDeletion = async () => {
    if (!pending || busy) return;
    setBusy('cancel');
    setError('');
    try {
      const result = await executeLocalAgentAction('cancel_local_data_deletion', { confirmed: true, requestId: pending.requestId });
      setMessage(result.message);
      await refresh();
    } catch (cancelError: any) { await reconcileFailure(cancelError, 'cancel'); }
    finally { setBusy(''); }
  };

  return (
    <section className="jx jx-card overflow-hidden">
      <div className="px-5 pb-4 pt-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
          <div>
            <div className="jx-title">Uninstall & Data</div>
            <div className="jx-caption mt-1">
              Keep local data, retain an archive, or permanently delete selected data before uninstalling.
            </div>
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={Boolean(busy)}
            className="jx-button jx-button-secondary shrink-0 self-start max-sm:!min-h-11"
          >
            {busy === 'refresh' ? 'Checking' : 'Refresh'}
          </button>
        </div>
        <div className="mt-4 grid overflow-hidden rounded-[14px] bg-[var(--jx-fill)] md:grid-cols-3 max-md:divide-y-[0.5px] md:divide-x-[0.5px] divide-[color:var(--jx-separator)]">
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Selected</div>
            <div className="mt-0.5 text-[20px] font-bold tabular-nums text-[color:var(--jx-label)]">{selectedCount}</div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Selected Size</div>
            <div className="mt-0.5 text-[20px] font-bold tabular-nums text-[color:var(--jx-label)]">{formatBytes(totals.bytes)}</div>
          </div>
          <div className="px-4 py-3">
            <div className="text-[12px] font-medium text-[color:var(--jx-label-secondary)]">Gmail</div>
            <div className="mt-0.5 text-[20px] font-bold tabular-nums text-[color:var(--jx-label)]">
              {['private-data-unreadable', 'status-unavailable'].includes(inventory?.gmail?.status || '') ? 'Status unavailable' : `${inventory?.gmail?.connectedCount ?? 0}/${inventory?.gmail?.accountCount ?? 0}`}
            </div>
            {['private-data-unreadable', 'status-unavailable'].includes(inventory?.gmail?.status || '') && (
              <p className="mt-1 text-[12px] font-normal text-[color:var(--jx-label-secondary)]">{inventory?.gmail?.message}</p>
            )}
          </div>
        </div>
      </div>

      <fieldset className="mx-5 mb-4 overflow-hidden rounded-[14px] bg-[var(--jx-fill)]">
        <legend className="sr-only">What should happen to local data?</legend>
        {([['keep', 'Keep my data'], ['archive', 'Archive selected data'], ['delete', 'Permanently delete selected data']] as const).map(([value, label]) => (
          <label key={value} className="jx-row min-h-11 cursor-pointer text-[13px] text-[color:var(--jx-label)] hover:bg-[var(--jx-fill)]">
            <input type="radio" className="h-4 w-4 shrink-0 accent-[var(--jx-accent)]" name="offboarding-mode" value={value} checked={mode === value} disabled={Boolean(busy)} onChange={() => { setMode(value); setSelectedTargets(new Set()); setConfirmationText(''); }} />{label}
          </label>
        ))}
        <p className="border-t-[0.5px] border-[color:var(--jx-separator)] px-4 py-2.5 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">{mode === 'keep' ? 'No local data changes. Deleting the app alone retains its local data.' : mode === 'archive' ? 'An archive retains your data on this Mac; it is not permanent deletion.' : 'Deletion happens before stores and background jobs start on the next agent launch. No new recovery archive is created. It is file deletion, not a secure disk erase.'}</p>
        {mode === 'delete' && <details className="px-4 pb-3 text-[12px] leading-5 text-[color:var(--jx-label-secondary)]"><summary className="cursor-pointer rounded-[6px] font-medium text-[color:var(--jx-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]">Retained locations to review</summary><p>Shared files and exports remain. The configuration file retains unrelated settings and the deletion receipt; archive cleanup removes only recognized manifest contents.</p>{inventory?.retainedPermissionGuidance && <p>{inventory.retainedPermissionGuidance}</p>}<ul>{inventory?.retainedSharedPaths?.map(file => <li key={file} className="break-all font-mono">{file}</li>)}</ul></details>}
      </fieldset>

      {inventoryStale && <p id="offboarding-stale" role="alert" className="mx-5 mb-3 rounded-[10px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] px-3 py-2 text-[13px] leading-5 text-[color:var(--jx-label)]">The displayed information is stale. New archives and deletion requests are disabled. Do not restart Jasper until status can be checked. Refresh the inventory when the local agent is available.</p>}
      {inventory?.archivePreviewError && <p role="alert" className="mx-5 mb-3 rounded-[10px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] px-3 py-2 text-[13px] leading-5 text-[color:var(--jx-label)]">Archive preview unavailable: {inventory.archivePreviewError}</p>}
      {inventory?.recoveryReason && <p role="alert" className="mx-5 mb-3 rounded-[10px] bg-[color-mix(in_srgb,var(--jx-orange)_14%,transparent)] px-3 py-2 text-[13px] leading-5 text-[color:var(--jx-label)]">{inventory.recoveryReason}</p>}
      {pending && <div className="mx-5 mb-4 space-y-2 rounded-[14px] bg-[color-mix(in_srgb,var(--jx-orange)_12%,transparent)] p-4" role="status">
        <p className="text-[13px] font-semibold text-[color:var(--jx-label)]">{pending.progress ? 'Deletion interrupted — earlier steps may have removed data.' : inventory?.recovery ? 'Deletion blocked — no data was deleted.' : 'Deletion pending — data has not been deleted.'}</p>
        <p className="text-[13px] leading-5 text-[color:var(--jx-label-secondary)]">{inventoryStale ? 'Last checked deletion state; refresh before following restart instructions.' : pending.progress ? 'Cancel the remaining deletion, inspect the retained progress receipt and remaining files, then quit and reopen Jasper when ready. Providers stay stopped during this recovery.' : inventory?.recovery ? 'Jasper is in restricted recovery mode. Cancel this request to resume startup, then resolve the folder or archive problem before scheduling a new deletion.' : 'Quit Jasper and restart its local agent, then return here to verify completion. For the packaged app, quit and reopen it. If a separate helper keeps running, restart that helper too. Selected data written before restart is included.'}</p>
        <button type="button" onClick={cancelDeletion} disabled={Boolean(busy)} className="jx-button jx-button-secondary max-sm:!min-h-11">Cancel pending deletion</button>
      </div>}
      {!pending && inventory?.deletion?.lastResult && <div className="mx-5 mb-4 space-y-1 rounded-[14px] bg-[var(--jx-fill)] p-4 text-[13px] leading-5 text-[color:var(--jx-label-secondary)] [&_summary]:cursor-pointer [&_summary]:font-medium [&_summary]:text-[color:var(--jx-accent)]" role="status">
        <p>{inventory.deletion.lastResult.message}</p>
        <p>{inventory.deletion.lastResult.cancelledAt ? `Cancelled: ${inventory.deletion.lastResult.cancelledAt}` : `Completed: ${inventory.deletion.lastResult.completedAt}`}</p>
        {inventory.deletion.lastResult.progress && <details><summary>Retained deletion progress</summary><p>Last attempted step (may be partial): {inventory.deletion.lastResult.progress.attempting || 'none'}</p><ul>{inventory.deletion.lastResult.progress.completed?.map(step => <li key={step} className="break-all font-mono text-xs">{step}</li>)}</ul></details>}
        <details><summary>Paths covered by this deletion request</summary><ul>{inventory.deletion.lastResult.deletedPaths?.map(file => <li key={file} className="break-all font-mono text-xs">{file}</li>)}</ul></details>
      </div>}

      {(message || error || archivePath) && (
        <div className="space-y-2 px-5 pb-4" aria-live="polite">
          {message && <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-green)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">{message}</div>}
          {archivePath && (
            <div className="rounded-[10px] bg-[var(--jx-accent-soft)] px-3 py-2 text-[12px] leading-5 text-[color:var(--jx-label)]">
              <span className="font-semibold">Archive:</span> <span className="font-mono break-all">{archivePath}</span>
            </div>
          )}
          {error && <div className="rounded-[10px] bg-[color-mix(in_srgb,var(--jx-red)_14%,transparent)] px-3 py-2 text-[13px] text-[color:var(--jx-label)]">{error}</div>}
        </div>
      )}

      {mode !== 'keep' && <div className="mx-5 mb-4 divide-y-[0.5px] divide-[color:var(--jx-separator)] overflow-hidden rounded-[14px] bg-[var(--jx-fill)]">
        {targets.map(target => {
          const selected = selectedTargets.has(target.id);
          const providerLine = providerStatusLine(target);
          return (
            <label key={target.id} className="grid cursor-pointer gap-3 px-4 py-3 transition-colors hover:bg-[var(--jx-fill)] md:grid-cols-[minmax(0,1fr)_220px]">
              <div className="flex min-w-0 gap-3">
                <input
                  type="checkbox"
                  checked={selected}
                  disabled={Boolean(busy) || Boolean(pending)}
                  onChange={() => toggleTarget(target.id)}
                  className="mt-0.5 h-4 w-4 shrink-0 rounded accent-[var(--jx-accent)]"
                />
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold text-[color:var(--jx-label)]">{target.label}</span>
                  {target.description && <span className="mt-0.5 block text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">{target.description}</span>}
                  {mode === 'delete' && target.paths?.map(file => <span key={file} className="mt-1 block break-all font-mono text-[12px] text-[color:var(--jx-label-tertiary)]">{file}</span>)}
                  {providerLine && <span className="mt-1.5 block text-[12px] font-medium text-[color:var(--jx-label-tertiary)]">{providerLine}</span>}
                </span>
              </div>
              <div className="self-start rounded-[8px] bg-[var(--jx-surface-solid)] px-3 py-2 text-[12px] leading-5 text-[color:var(--jx-label-secondary)] tabular-nums">
                {mode === 'delete' && target.id === 'offboarding_archives' ? `${formatTargetSummary(target)}; recognized manifests only` : formatTargetSummary(target)}
              </div>
            </label>
          );
        })}
        {!targets.length && (
          <div className="px-4 py-6 text-center text-[13px] text-[color:var(--jx-label-secondary)]">
            {busy === 'refresh' ? 'Loading local data inventory.' : 'No local inventory available.'}
          </div>
        )}
      </div>}

      {mode !== 'keep' && <div className="border-t-[0.5px] border-[color:var(--jx-separator)] px-5 py-5">
        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_220px]">
          <label className="block">
            <span className="text-[13px] font-medium text-[color:var(--jx-label)]">Confirmation Phrase</span>
            <input
              type="text"
              value={confirmationText}
              onChange={event => setConfirmationText(event.target.value)}
              placeholder={resetPhrase}
              className="jx-input mt-1.5 !min-h-[36px] !text-[14px]"
            />
            <span className="mt-1.5 block text-[12px] leading-5 text-[color:var(--jx-label-secondary)]">
              {mode === 'delete' ? 'Type the exact phrase above. This authorizes deletion on the next agent start; cancellation is available until then.' : <>Data is moved to <span className="font-mono break-all">{inventory?.archiveRoot || 'the local offboarding archive'}</span>.</>}
            </span>
          </label>
          <button
            type="button"
            onClick={resetSelectedData}
            disabled={!canReset}
            aria-describedby={inventoryStale ? 'offboarding-stale' : undefined}
            className="jx-button self-end !min-h-[36px] max-sm:!min-h-11"
            style={{ background: 'var(--jx-red)' }}
          >
            {busy === 'reset' ? 'Working' : mode === 'delete' ? 'Schedule permanent deletion' : 'Archive selected data'}
          </button>
        </div>
        <div className="jx-caption mt-3">
          Selected: {totals.files} files / {totals.directories} folders / {formatBytes(totals.bytes)}. Counts may overlap between groups. Shared vault Markdown, documents, exports, browser/app profile storage, external accounts, environment keys, unrecognized archives and backups remain. Revoke remote access in each provider account and review those remaining locations before handing off the Mac.
        </div>
      </div>}
    </section>
  );
};
