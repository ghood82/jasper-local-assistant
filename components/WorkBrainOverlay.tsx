import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LOCAL_AGENT_URL, dashboardAuthorityHeaders } from '../utils/computerAgent';

// The Work Brain: the Neural Work Map, running inside Jasper.
// The map page lives in public/work-brain and talks to this component through
// postMessage (public/work-brain/bridge.js). This component is the only thing
// that holds the dashboard key; it forwards each request to the local agent's
// /work-brain/rpc route and posts the answer back to the page.

export const WORK_BRAIN_OPEN_EVENT = 'jasper-work-brain-open';
/** Fired after Jasper's voice changes the Work Brain, so an open map reloads. */
export const WORK_BRAIN_CHANGED_EVENT = 'jasper-work-brain-changed';
/** Fired when the Work Brain closes, so Home can reload to-dos ticked off in it. */
export const WORK_BRAIN_CLOSED_EVENT = 'jasper-work-brain-closed';

/** Opens the Work Brain, optionally flying to the neuron that best matches `query`. */
export function openWorkBrain(query?: string) {
  window.dispatchEvent(new CustomEvent(WORK_BRAIN_OPEN_EVENT, { detail: { query: typeof query === 'string' ? query.slice(0, 200) : '' } }));
}

// ---------------------------------------------------------- on-screen controls
// Jasper's voice runs one command at a time on the open map ("select Maya",
// "show the dashboard"). The command goes to the page, the page answers with
// what it did, and that answer is what Jasper says. The commands themselves
// are in work-brain/jasper/controls.js.

export type WorkBrainCommand = { do: string; target?: string; value?: string };
export type WorkBrainControlResult = { ok: boolean; code?: string; [key: string]: unknown };

const WORK_BRAIN_CONTROL_EVENT = 'jasper-work-brain-control';
const WORK_BRAIN_CLOSE_EVENT = 'jasper-work-brain-close';
// Long enough for the map to open and load before it answers.
const CONTROL_TIMEOUT_MS = 20000;

type ControlRequest = { cid: number; command: WorkBrainCommand; taken: boolean };

const pendingControls = new Map<number, (result: WorkBrainControlResult) => void>();
let controlSeq = 0;
// Set the moment the Work Brain is asked to open or close, not a render later,
// so a command that follows "close the Work Brain" sees it closed.
let overlayOpen = false;

function settleControl(cid: number, result: WorkBrainControlResult) {
  pendingControls.get(cid)?.(result);
}

/** True while the Work Brain is on screen. */
export function isWorkBrainOpen() {
  return overlayOpen;
}

/** Closes the Work Brain. */
export function closeWorkBrain() {
  overlayOpen = false;
  window.dispatchEvent(new CustomEvent(WORK_BRAIN_CLOSE_EVENT));
}

/**
 * Runs one on-screen command in the Work Brain, opening it first if needed,
 * and resolves to what the map did. It never rejects: a map that is missing,
 * closed or silent answers `{ ok: false, code }`.
 */
export function controlWorkBrain(command: WorkBrainCommand, timeoutMs = CONTROL_TIMEOUT_MS): Promise<WorkBrainControlResult> {
  return new Promise(resolve => {
    const cid = ++controlSeq;
    let timer = 0;
    const finish = (result: WorkBrainControlResult) => {
      window.clearTimeout(timer);
      pendingControls.delete(cid);
      resolve(result);
    };
    pendingControls.set(cid, finish);
    const request: ControlRequest = { cid, command, taken: false };
    window.dispatchEvent(new CustomEvent(WORK_BRAIN_CONTROL_EVENT, { detail: request }));
    if (!request.taken) { finish({ ok: false, code: 'not_available' }); return; }
    timer = window.setTimeout(() => finish({ ok: false, code: 'timeout' }), timeoutMs);
  });
}

const ALLOWED_OPS = new Set(['db.get', 'db.set', 'db.update', 'db.delete', 'db.list', 'sample', 'mcp', 'save', 'status']);

type BrainMessage = { source: 'work-brain'; id: number; op: string; args?: Record<string, unknown> };

function isBrainMessage(value: unknown): value is BrainMessage {
  const m = value as BrainMessage;
  return Boolean(m && m.source === 'work-brain' && typeof m.id === 'number' && typeof m.op === 'string');
}

type SyncStatus = { available?: boolean; configured: boolean; last: number; err: string; pending: number; remoteAt: number; busy: boolean };

function agoText(t: number) {
  const minutes = Math.round((Date.now() - t) / 60000);
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
}

async function callBrain(op: string, args: Record<string, unknown>) {
  const response = await fetch(`${LOCAL_AGENT_URL}/work-brain/rpc`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Jasper-Work-Brain': 'dashboard',
      ...(await dashboardAuthorityHeaders()),
    },
    body: JSON.stringify({ op, args }),
  });
  let body: Record<string, unknown> = {};
  try { body = await response.json(); } catch { /* handled below */ }
  if (!response.ok && body.ok !== false) {
    return { ok: false, code: response.status === 403 ? 'not_granted' : 'server_unavailable', message: 'Jasper could not reach the Work Brain. Make sure Jasper is running.' };
  }
  return body;
}

export default function WorkBrainOverlay() {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState('');
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const pendingFocus = useRef('');
  const queuedControls = useRef<Array<{ cid: number; command: WorkBrainCommand }>>([]);
  const loadedRef = useRef(false);
  const wasOpenRef = useRef(false);

  const tellMap = useCallback((message: Record<string, unknown>) => {
    frameRef.current?.contentWindow?.postMessage({ source: 'work-brain-host', ...message }, window.location.origin);
  }, []);

  useEffect(() => {
    const show = (event: Event) => {
      const query = String((event as CustomEvent).detail?.query || '').trim();
      setOpen(true);
      if (!query) return;
      if (loadedRef.current) tellMap({ event: 'focus', query });
      else pendingFocus.current = query;
    };
    const changed = () => { if (loadedRef.current) tellMap({ event: 'reload' }); };
    // A command for the map: open it, then send the command now or once the map has loaded.
    const control = (event: Event) => {
      const request = (event as CustomEvent<ControlRequest>).detail;
      if (!request || typeof request.cid !== 'number' || request.taken) return;
      request.taken = true;
      overlayOpen = true;
      setOpen(true);
      if (loadedRef.current) tellMap({ event: 'control', cid: request.cid, command: request.command });
      else queuedControls.current.push({ cid: request.cid, command: request.command });
    };
    const close = () => setOpen(false);
    window.addEventListener(WORK_BRAIN_OPEN_EVENT, show);
    window.addEventListener(WORK_BRAIN_CHANGED_EVENT, changed);
    window.addEventListener(WORK_BRAIN_CONTROL_EVENT, control);
    window.addEventListener(WORK_BRAIN_CLOSE_EVENT, close);
    return () => {
      window.removeEventListener(WORK_BRAIN_OPEN_EVENT, show);
      window.removeEventListener(WORK_BRAIN_CHANGED_EVENT, changed);
      window.removeEventListener(WORK_BRAIN_CONTROL_EVENT, control);
      window.removeEventListener(WORK_BRAIN_CLOSE_EVENT, close);
    };
  }, [tellMap]);

  useEffect(() => {
    overlayOpen = open;
    if (open) {
      wasOpenRef.current = true;
      return () => { overlayOpen = false; };
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      window.dispatchEvent(new CustomEvent(WORK_BRAIN_CLOSED_EVENT));
    }
    loadedRef.current = false; setLoaded(false);
    // The map is gone: a command still waiting for it gets a plain answer.
    for (const { cid } of queuedControls.current.splice(0)) settleControl(cid, { ok: false, code: 'closed' });
    for (const cid of [...pendingControls.keys()]) settleControl(cid, { ok: false, code: 'closed' });
    return undefined;
  }, [open]);

  // ---------------------------------------------------------------- live sync
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMsg, setSyncMsg] = useState('');
  const [token, setToken] = useState('');
  const loadedAt = useRef(0);

  const refreshSync = useCallback(async () => {
    try {
      const r = await callBrain('sync.status', {});
      if (r.ok) setSync(r as unknown as SyncStatus);
    } catch { /* the helper is offline; the header says nothing */ }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    refreshSync();
    const timer = window.setInterval(refreshSync, 20000);
    return () => window.clearInterval(timer);
  }, [open, refreshSync]);

  const syncAction = useCallback(async (op: 'sync.connect' | 'sync.now' | 'sync.disconnect', args: Record<string, unknown> = {}) => {
    setSyncBusy(true); setSyncMsg('');
    try {
      const r = await callBrain(op, args);
      if (!r.ok) { setSyncMsg(String(r.message || 'That did not work.')); return; }
      if (op === 'sync.connect') { setToken(''); setSyncMsg(r.warning ? `Connected, but the first sync stopped: ${r.warning}` : 'Connected. Your Work Brain is syncing with your Claude map.'); }
      if (op === 'sync.now') setSyncMsg(Number(r.applied) ? `Synced. ${r.applied} change${Number(r.applied) === 1 ? '' : 's'} came in.` : 'Synced.');
      if (op === 'sync.disconnect') setSyncMsg('Disconnected. Nothing is shared until you connect again.');
      if (Number(r.applied) && loadedRef.current) tellMap({ event: 'reload' });
    } catch {
      setSyncMsg('Jasper could not reach the Work Brain. Make sure Jasper is running.');
    } finally {
      setSyncBusy(false);
      refreshSync();
    }
  }, [refreshSync, tellMap]);

  const remoteWaiting = Boolean(sync?.remoteAt && loadedAt.current && sync.remoteAt > loadedAt.current);
  const syncLabel = !sync || !sync.available ? '' : !sync.configured ? 'Sync: off' : sync.err ? 'Sync: problem' : sync.busy ? 'Sync: syncing…' : sync.last ? `Sync: ${agoText(sync.last)}` : 'Sync: on';

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && document.activeElement !== frameRef.current) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (!notice) return undefined;
    const timer = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const onMessage = useCallback(async (event: MessageEvent) => {
    const frame = frameRef.current;
    if (!frame || event.source !== frame.contentWindow || event.origin !== window.location.origin) return;
    if (!isBrainMessage(event.data)) return;
    const { id, op } = event.data;
    const args = event.data.args && typeof event.data.args === 'object' ? event.data.args : {};
    if (op === 'notice') { setNotice(String(args.text || '').slice(0, 200)); return; }
    if (op === 'control.result') {
      const result = args.result && typeof args.result === 'object' ? args.result as Record<string, unknown> : {};
      settleControl(Number(args.cid), { ...result, ok: result.ok === true });
      return;
    }
    const reply = (payload: Record<string, unknown>) => {
      frame.contentWindow?.postMessage({ source: 'work-brain-host', id, ...payload }, window.location.origin);
    };
    if (!ALLOWED_OPS.has(op)) { reply({ ok: false, code: 'bad_request', message: 'Unknown Work Brain request.' }); return; }
    try {
      reply(await callBrain(op, args));
    } catch {
      reply({ ok: false, code: 'server_unavailable', message: 'Jasper could not reach the Work Brain. Make sure Jasper is running.' });
    }
  }, []);

  useEffect(() => {
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onMessage]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Work Brain"
      className="fixed inset-0 z-[85] flex flex-col bg-[#0E0F13]"
    >
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-white/10 px-4 text-[13px] text-white/80">
        <span className="font-semibold text-white">Work Brain</span>
        <span className="hidden text-white/50 sm:inline">Your people, projects and tools. Stored in Documents › JASPER › Work Brain.</span>
        <span className="ml-auto text-white/70" aria-live="polite">{notice}</span>
        {remoteWaiting && (
          <button
            type="button"
            onClick={() => { tellMap({ event: 'reload' }); loadedAt.current = Date.now(); }}
            className="rounded-md border border-white/20 px-3 py-1 text-white hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            title="Changes came in from your Claude map"
          >
            New changes · Reload
          </button>
        )}
        {syncLabel && (
          <button
            type="button"
            onClick={() => setSyncOpen(v => !v)}
            aria-expanded={syncOpen}
            className="rounded-md px-3 py-1 text-white/80 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
            title="Live sync with your Neural Work Map in Claude"
          >
            {syncLabel}
          </button>
        )}
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-md px-3 py-1 text-white/80 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40"
          title="Close the Work Brain (Esc)"
        >
          Close
        </button>
      </div>
      {syncOpen && (
        <div className="absolute right-4 top-12 z-10 w-[380px] rounded-lg border border-white/15 bg-[#16181F] p-4 text-[13px] text-white/80 shadow-xl">
          <div className="mb-1 font-semibold text-white">Live sync with your Claude map</div>
          {sync?.configured ? (
            <>
              <p className="mb-3">
                {sync.err ? `Last try failed: ${sync.err}` : sync.last ? `Last synced ${agoText(sync.last)}.` : 'Waiting for the first sync.'}
                {sync.pending ? ` ${sync.pending} change${sync.pending === 1 ? '' : 's'} waiting to go out.` : ''}
              </p>
              <div className="flex gap-2">
                <button type="button" disabled={syncBusy} onClick={() => syncAction('sync.now')} className="rounded-md bg-white/10 px-3 py-1.5 text-white hover:bg-white/20 disabled:opacity-50">Sync now</button>
                <button type="button" disabled={syncBusy} onClick={() => syncAction('sync.disconnect')} className="rounded-md px-3 py-1.5 text-white/70 hover:bg-white/10 disabled:opacity-50">Disconnect</button>
              </div>
            </>
          ) : (
            <form onSubmit={event => { event.preventDefault(); syncAction('sync.connect', { token }); }}>
              <p className="mb-2">Changes you make here and in the Neural Work Map in Claude are shared through a small database in your own Cloudflare account. Jasper needs a Cloudflare API token to reach it:</p>
              <ol className="mb-3 list-decimal space-y-0.5 pl-5 text-white/70">
                <li>In Cloudflare, open My Profile › API Tokens › Create Token › Custom token.</li>
                <li>Add the permission Account › D1 › Edit, then create it.</li>
                <li>Paste the token below. It is kept in your Mac's Keychain.</li>
              </ol>
              <input
                type="password"
                value={token}
                onChange={event => setToken(event.target.value)}
                placeholder="Cloudflare API token"
                autoComplete="off"
                className="mb-2 w-full rounded-md border border-white/15 bg-black/30 px-2 py-1.5 text-white outline-none focus:border-white/40"
              />
              <button type="submit" disabled={syncBusy || token.trim().length < 30} className="rounded-md bg-white/10 px-3 py-1.5 text-white hover:bg-white/20 disabled:opacity-50">Connect</button>
            </form>
          )}
          {syncMsg && <p className="mt-2 text-white/90" aria-live="polite">{syncMsg}</p>}
        </div>
      )}
      {!loaded && (
        <div className="absolute inset-x-0 top-11 grid h-[calc(100%-2.75rem)] place-items-center text-white/70" aria-live="polite">Opening your Work Brain…</div>
      )}
      <iframe
        ref={frameRef}
        title="Work Brain"
        src="/work-brain/index.html"
        className="h-full w-full flex-1 border-0"
        allow="clipboard-write; microphone"
        onLoad={() => {
          loadedRef.current = true;
          loadedAt.current = Date.now();
          setLoaded(true);
          if (pendingFocus.current) { tellMap({ event: 'focus', query: pendingFocus.current }); pendingFocus.current = ''; }
          for (const queued of queuedControls.current.splice(0)) tellMap({ event: 'control', ...queued });
        }}
      />
    </div>
  );
}
