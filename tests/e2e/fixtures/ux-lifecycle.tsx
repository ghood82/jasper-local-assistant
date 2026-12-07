import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { NotificationHost, useOwnedConfirmation, confirmDialog, notify } from '../../../components/Notifications';
import { EmailPriorityWidget } from '../../../components/Widgets';
import { CalendarClientIdDialog } from '../../../components/CalendarClientIdDialog';
import { AdminControlsPanel } from '../../../components/AdminControlsPanel';
import { AiProviderSetupPanel } from '../../../components/AiProviderSetupPanel';
import { CAPTION_MAX_AGE_MS, useLiveCaptions } from '../../../hooks/useLiveCaptions';
import { beginCalendarConnect } from '../../../services/calendarConnectFeedback';
import '../../../index.css';

declare global { interface Window { fixture: { unmount: () => void; complete: (ok: boolean) => void; caption: (text: string) => void; ttl: number; calendarRespond: () => void; cancelCalendar: () => void; closeClient: () => void; confirm: (title?: string) => void; notify: (message: string, duration: number) => void } } }
let calendarCallback: ((response: any) => void) | undefined;
let calendarCancel: (() => void) | undefined;
let settleAction: ((result: { ok: boolean; message: string }) => void) | null = null;
function Owner({ started }: { started: () => void }) {
  const { confirm, perform } = useOwnedConfirmation();
  const run = async () => {
    if (!(await confirm({ title: 'Delete owned fixture?', tone: 'danger' }))) return;
    try {
      await perform(() => { started(); return new Promise<{ ok: boolean; message: string }>(resolve => { settleAction = resolve; }); }, 'Fixture deleted.');
    } catch { /* The shared reporter retains the outcome after unmount. */ }
  };
  return <button onClick={run}>Delete owned fixture</button>;
}
function Fixture() {
  const [owner, setOwner] = useState(true);
  const [calls, setCalls] = useState(0);
  const [connected, setConnected] = useState(false);
  const [orb, setOrb] = useState(true);
  const [clientOpen, setClientOpen] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [providerOpen, setProviderOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const { captions, clear, stop, append } = useLiveCaptions(connected && orb);
  window.fixture = { unmount: () => flushSync(() => setOwner(false)), complete: ok => settleAction?.({ ok, message: ok ? 'Fixture deletion completed.' : 'private-diagnostic /Users/synthetic/private-memory.md requestId=fixture-only' }), caption: text => append('assistant', text), ttl: CAPTION_MAX_AGE_MS,
    calendarRespond: () => calendarCallback?.({ access_token: 'DISPOSABLE_CALENDAR_TOKEN' }), cancelCalendar: () => calendarCancel?.(),
    closeClient: () => flushSync(() => setClientOpen(false)),
    confirm: (title = 'Upper confirmation') => { void confirmDialog({ title, message: 'Fixture only', tone: 'danger' }); },
    notify: (message, duration) => { notify({ message, duration }); },
  };
  const calendar = (kind: string) => { calendarCancel?.(); calendarCancel = beginCalendarConnect({ clientId: 'fixture.apps.googleusercontent.com',
    oauth2: kind === 'missing' ? undefined : { initTokenClient(options) { calendarCallback = options.callback; return { requestAccessToken() {
      if (kind === 'success') options.callback({ access_token: 'DISPOSABLE_CALENDAR_TOKEN' });
      else if (kind === 'invalid') options.callback({ error: 'invalid_client' });
      else if (kind === 'denied') options.callback({ error: 'access_denied' });
      else if (kind === 'closed') options.error_callback();
      else if (kind === 'throw') throw new Error('private-error-must-not-appear');
    } }; } }, onAuthorized: async () => { setAuthorized(true); }, onInvalidClient() {},
  }); };
  return <>
    <main style={{ height: '100vh', overflow: 'auto', background: '#fff', color: '#111', padding: 20 }}>
      {owner && <Owner started={() => setCalls(value => value + 1)} />}
      <output aria-label="Action calls">{calls}</output>
      <button onClick={() => setConnected(true)}>Connect session</button>
      <button onClick={() => setConnected(false)}>Disconnect session</button>
      <button onClick={() => { stop(); setConnected(false); }}>Wake mode</button>
      <button onClick={() => setOrb(value => !value)}>Toggle orb</button>
      <button onClick={clear}>Clear captions</button>
      <button onClick={() => append('user', 'OK')}>Short turn</button>
      <button onClick={() => append('assistant', 'Current meeting turn')}>Meeting turn</button>
      <div aria-label="Captions">{captions.map(line => <p key={line.id}>{line.text}</p>)}</div>
      <button onClick={() => setClientOpen(true)}>Client ID setup</button>
      <button className="rounded-full bg-slate-950 text-white" data-testid="round-control">Round control</button>
      {['success', 'denied', 'closed', 'throw', 'missing', 'timeout', 'invalid'].map(kind => <button key={kind} onClick={() => calendar(kind)}>Calendar {kind}</button>)}
      <output aria-label="Authorized">{String(authorized)}</output>
      <button onClick={() => setProviderOpen(true)}>Provider setup</button>
      {providerOpen && <AiProviderSetupPanel />}
      <button onClick={() => setAdminOpen(true)}>Admin fixture</button>
      {adminOpen && <AdminControlsPanel />}
      <button onClick={() => setEmailOpen(true)}>Email fixture</button>
      {emailOpen && <EmailPriorityWidget className="h-[600px]" />}
    </main>
    {clientOpen && <CalendarClientIdDialog onCancel={() => setClientOpen(false)} onSave={() => { setClientOpen(false); return true; }} />}
    <NotificationHost />
  </>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><Fixture /></React.StrictMode>);
