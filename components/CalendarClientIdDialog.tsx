import React, { useRef, useState } from 'react';
import { useModalFocus } from '../hooks/useModalFocus';

/** Developer Calendar setup only; the caller retains the public availability gate.
 * Input is local to this mounted dialog and is discarded on every dismissal. */
export function CalendarClientIdDialog({ onCancel, onSave }: { onCancel: () => void; onSave: (clientId: string) => boolean }) {
  const [tempClientId, setTempClientId] = useState('');
  const [clientIdError, setClientIdError] = useState('');
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus(dialogRef, true, onCancel);
  const handleSaveClientId = () => {
    const value = tempClientId.trim();
    if (!value || !value.endsWith('.apps.googleusercontent.com')) {
      setClientIdError('Enter a Client ID ending in .apps.googleusercontent.com.'); return;
    }
    if (!onSave(value)) setClientIdError('The Client ID could not be saved. Check browser storage and try again.');
  };
  return (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/45 px-4 py-6 backdrop-blur-sm"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              onCancel();
            }
          }}
        >
          <div
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-labelledby="jasper-client-id-title"
            className="max-h-[calc(100dvh-3rem)] w-full max-w-md overflow-y-auto overscroll-contain rounded-xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-blue-50 text-blue-600" aria-hidden="true">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d="M7 3v4M17 3v4M4 8h16M5 5h14v16H5z" /></svg>
              </span>
              <div className="min-w-0 flex-1">
                <h3 id="jasper-client-id-title" className="text-base font-semibold text-slate-900">Connect Google Calendar</h3>
                <p className="mt-1 text-sm leading-6 text-slate-600">
                  Paste the Google Calendar Client ID for this Mac. It ends in <span className="font-medium text-slate-700">.apps.googleusercontent.com</span>.
                </p>
              </div>
            </div>
            <label className="mt-5 block">
              <span className="text-xs font-semibold uppercase tracking-[0.12em] text-slate-500">Client ID</span>
              <input
                type="text"
                data-modal-autofocus
                value={tempClientId}
                onChange={(event) => { setTempClientId(event.target.value); if (clientIdError) setClientIdError(''); }}
                onKeyDown={(event) => { if (event.key === 'Enter') handleSaveClientId(); }}
                placeholder="1234567890-abc123.apps.googleusercontent.com"
                aria-invalid={Boolean(clientIdError)}
                aria-describedby={clientIdError ? 'jasper-client-id-error' : undefined}
                className={`mt-2 w-full rounded-md border bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:ring-2 ${clientIdError ? 'border-rose-300 focus:border-rose-500 focus:ring-rose-200' : 'border-slate-200 focus:border-blue-500 focus:ring-blue-200'}`}
              />
            </label>
            {clientIdError && (
              <p id="jasper-client-id-error" aria-live="polite" className="mt-2 text-sm text-rose-600">{clientIdError}</p>
            )}
            <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={onCancel}
                className="rounded-md border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveClientId}
                className="rounded-md bg-blue-600 px-5 py-2 text-sm font-semibold text-white transition hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
              >
                Connect
              </button>
            </div>
          </div>
        </div>
  );
}
