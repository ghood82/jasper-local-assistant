import React, { useCallback, useEffect, useState } from 'react';
import {
  BROWSER_CHANGED,
  CONNECTORS_CHANGED,
  approveHelperStep,
  denyHelperStep,
  SUB_AGENTS_CHANGED,
  fetchBrowserStatus,
  fetchConnectorChips,
  fetchSubAgents,
  manageSubAgent,
  runBrowserStep,
  type ChipState,
  type ConnectorChip,
  type SubAgentCard,
} from '../utils/assistantExtras';

// Reloads when a window event fires (voice tools send them), on focus, and on
// a slow timer. Errors keep the last good data.
function useLiveData<T>(load: () => Promise<T>, events: string[], intervalMs = 60000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      setData(await load());
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/\s*\((?:action|requestId)=[^)]*\)/g, '') : String(err));
    }
  }, [load]);
  useEffect(() => {
    void refresh();
    const handler = () => { void refresh(); };
    for (const name of [...events, 'focus']) window.addEventListener(name, handler);
    const timer = window.setInterval(handler, intervalMs);
    return () => {
      for (const name of [...events, 'focus']) window.removeEventListener(name, handler);
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh, intervalMs, events.join('|')]);
  return { data, error, refresh };
}

const CHIP_TONE: Record<ChipState, string> = {
  connected: 'var(--jx-green)',
  needs_setup: 'var(--jx-orange)',
  error: 'var(--jx-red)',
  off: 'var(--jx-label-tertiary)',
};
const CHIP_LABEL: Record<ChipState, string> = { connected: 'Connected', needs_setup: 'Needs setup', error: 'Problem', off: 'Off' };

// --- Connection chips --------------------------------------------------------

export const ConnectorChipRow: React.FC<{ onOpenConnections: () => void }> = ({ onOpenConnections }) => {
  const { data, error } = useLiveData(fetchConnectorChips, [CONNECTORS_CHANGED], 120000);
  const chips: ConnectorChip[] = data?.chips || [];
  if (!chips.length && !error) return null;
  const visible = chips.slice(0, 14);
  return (
    <section aria-label="Connections" className="jx-card px-5 py-4">
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <span className="jx-section-label">Connections</span>
        <button type="button" className="jx-caption hover:underline" onClick={onOpenConnections}>Manage</button>
      </div>
      {error && !chips.length ? (
        <div className="jx-caption">{error}</div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {visible.map(chip => (
            <button
              key={chip.id}
              type="button"
              onClick={onOpenConnections}
              title={`${chip.name}: ${CHIP_LABEL[chip.state]}${chip.detail ? ` — ${chip.detail}` : ''}`}
              className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium leading-none transition hover:opacity-80"
              style={{
                background: chip.state === 'off' ? 'var(--jx-fill)' : `color-mix(in srgb, ${CHIP_TONE[chip.state]} 14%, transparent)`,
                color: chip.state === 'off' ? 'var(--jx-label-secondary)' : 'var(--jx-label)',
              }}
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: CHIP_TONE[chip.state] }} aria-hidden="true" />
              {chip.name}
              <span className="sr-only">: {CHIP_LABEL[chip.state]}</span>
            </button>
          ))}
          {chips.length > visible.length && (
            <button type="button" onClick={onOpenConnections} className="jx-caption px-2 py-1">+{chips.length - visible.length} more</button>
          )}
        </div>
      )}
    </section>
  );
};

// --- Helper agents -------------------------------------------------------------

const STATUS_TEXT: Record<SubAgentCard['status'], string> = { draft: 'Waiting for your OK', setup: 'Setting up', ready: 'Ready' };

const HelperRow: React.FC<{ agent: SubAgentCard }> = ({ agent }) => {
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState('');
  const [note, setNote] = useState('');
  const [lastResult, setLastResult] = useState('');
  const act = async (operation: 'approve' | 'remove' | 'answer', extra: Record<string, unknown> = {}) => {
    setBusy(true);
    const result: any = await manageSubAgent(operation, agent.id, extra);
    setNote(result?.ok ? '' : result?.message || 'That did not work.');
    if (operation === 'answer' && result?.ok) setAnswer('');
    setBusy(false);
  };
  // A click is the user's own yes or no. The helper carries on afterwards; its
  // answer is shown here until the next change.
  const step = async (allow: boolean) => {
    if (!agent.pendingStep) return;
    setBusy(true);
    const text = allow
      ? await approveHelperStep(agent.id, agent.pendingStep.runId)
      : await denyHelperStep(agent.id, agent.pendingStep.runId);
    setNote('');
    setLastResult(text);
    setBusy(false);
  };
  return (
    <div className="jx-tile px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-[14px] font-semibold">{agent.name}</div>
          <div className="jx-caption">{agent.purpose}</div>
        </div>
        <span className="jx-caption shrink-0">{STATUS_TEXT[agent.status]}</span>
      </div>
      {agent.connectors.length > 0 && (
        <div className="jx-caption mt-2">Can use: {agent.connectors.join(', ')}</div>
      )}
      {agent.pendingStep && !agent.pendingStep.approved && (
        <div className="jx-notice jx-notice-orange mt-3 text-[13px]">
          <div>Wants to run <strong>{agent.pendingStep.toolId}</strong> ({agent.pendingStep.source}).</div>
          <div className="jx-caption mt-1 whitespace-pre-wrap break-all">{agent.pendingStep.argumentsJson}</div>
          {agent.pendingStep.why && <div className="jx-caption mt-1">Helper's reason: “{agent.pendingStep.why}”</div>}
          <div className="mt-2 flex gap-2">
            <button type="button" className="jx-button" disabled={busy} onClick={() => step(true)}>Allow</button>
            <button type="button" className="jx-button jx-button-secondary" disabled={busy} onClick={() => step(false)}>Don't allow</button>
          </div>
        </div>
      )}
      {agent.missingConnectors.length > 0 && (
        <div className="jx-caption mt-2" style={{ color: 'var(--jx-orange)' }}>
          Needs: {agent.missingConnectors.map(item => item.name).join(', ')} (not connected yet)
        </div>
      )}
      {agent.status === 'draft' && (
        <>
          <details className="mt-2">
            <summary className="jx-caption cursor-pointer">What it will be told</summary>
            <p className="jx-caption mt-1 whitespace-pre-wrap">{agent.instructions}</p>
          </details>
          <div className="mt-3 flex gap-2">
            <button type="button" className="jx-button" disabled={busy} onClick={() => act('approve')}>Approve</button>
            <button type="button" className="jx-button-secondary jx-button" disabled={busy} onClick={() => act('remove')}>Discard</button>
          </div>
        </>
      )}
      {agent.status === 'setup' && agent.nextQuestion && (
        <form
          className="mt-3"
          onSubmit={event => { event.preventDefault(); if (answer.trim()) void act('answer', { answer }); }}
        >
          <label className="jx-caption block">
            Question {agent.questionsAnswered + 1} of {agent.questionsTotal}: {agent.nextQuestion}
            <input className="jx-input mt-1.5 w-full" value={answer} onChange={event => setAnswer(event.target.value)} placeholder="Type, or just answer Jasper out loud" disabled={busy} />
          </label>
        </form>
      )}
      {agent.status === 'ready' && (
        <div className="jx-caption mt-2">Say “ask {agent.name} to …”. File: <span className="jx-mono">{agent.file}</span></div>
      )}
      {note && <div className="jx-caption mt-2" style={{ color: 'var(--jx-red)' }}>{note}</div>}
      {lastResult && <p className="jx-caption mt-2 whitespace-pre-wrap">{lastResult.replace(/\nrunId: \S+/, '')}</p>}
    </div>
  );
};

export const HelperAgentsCard: React.FC = () => {
  const { data } = useLiveData(fetchSubAgents, [SUB_AGENTS_CHANGED], 90000);
  const agents = data || [];
  if (!agents.length) return null;
  return (
    <section className="jx-card min-h-0 overflow-hidden">
      <div className="px-5 pb-2 pt-5">
        <h3 className="jx-headline">Helpers</h3>
        <div className="jx-caption mt-0.5">Agents you made by voice. Say “create a helper for …” to add one.</div>
      </div>
      <div className="space-y-2 px-4 pb-4 pt-2">
        {agents.map(agent => <HelperRow key={agent.id} agent={agent} />)}
      </div>
    </section>
  );
};

// --- Jasper's browser -----------------------------------------------------------

export const JasperBrowserCard: React.FC = () => {
  const { data, refresh } = useLiveData(fetchBrowserStatus, [BROWSER_CHANGED], 30000);
  const [shot, setShot] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data?.open) return null;
  const step = async (args: Record<string, unknown>) => {
    setBusy(true);
    const result: any = await runBrowserStep(args);
    if (args.operation === 'screenshot' && result?.imageBase64) setShot(`data:${result.mimeType || 'image/jpeg'};base64,${result.imageBase64}`);
    if (args.operation === 'close') setShot('');
    setBusy(false);
    void refresh();
  };
  return (
    <section className="jx-card min-h-0 overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-5">
        <div className="min-w-0">
          <h3 className="jx-headline">Jasper's browser</h3>
          <div className="jx-caption mt-0.5 truncate" title={data.url}>{data.title || data.url || 'Open'}</div>
        </div>
      </div>
      {data.pendingYes && (
        <div className="jx-notice jx-notice-orange mx-5 mb-2 text-[13px]">
          Waiting for your yes to {data.pendingYes.kind === 'press' ? `press ${data.pendingYes.key}` : `${data.pendingYes.kind} “${data.pendingYes.name || 'that control'}”`}. Say yes or no to Jasper.
        </div>
      )}
      {shot && <img src={shot} alt="What Jasper's browser shows" className="mx-5 mb-2 w-[calc(100%-2.5rem)] rounded-[8px]" style={{ border: '0.5px solid var(--jx-separator)' }} />}
      <div className="flex flex-wrap gap-2 px-5 pb-5">
        <button type="button" className="jx-button" disabled={busy} onClick={() => step({ operation: 'show' })}>Show window</button>
        <button type="button" className="jx-button jx-button-secondary" disabled={busy} onClick={() => step({ operation: 'screenshot' })}>Preview here</button>
        <button type="button" className="jx-button jx-button-secondary" disabled={busy} onClick={() => step({ operation: 'close' })}>Close</button>
      </div>
    </section>
  );
};
