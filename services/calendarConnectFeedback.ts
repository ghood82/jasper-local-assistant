import { dismissToast, notify, notifyError, notifySuccess } from '../components/Notifications';

interface CalendarConnectOptions {
  oauth2: { initTokenClient: (options: { client_id: string; scope: string; callback: (response: any) => void; error_callback: () => void }) => { requestAccessToken: () => void } } | undefined;
  clientId: string;
  onAuthorized: (token: string) => Promise<void>;
  onInvalidClient: () => void;
}

/** No credential is logged or put into notifications; callbacks alone own tokens. */
export function beginCalendarConnect({ oauth2, clientId, onAuthorized, onInvalidClient }: CalendarConnectOptions) {
  if (!oauth2?.initTokenClient) { notifyError('Google Calendar sign-in is unavailable. Reload Jasper and try again.'); return () => {}; }
  const progress = notify({ message: 'Connecting to Google Calendar…', duration: 0 });
  let settled = false;
  let waiting: number | undefined;
  const finish = () => { if (settled) return false; settled = true; window.clearTimeout(timer); dismissToast(progress); if (waiting !== undefined) dismissToast(waiting); return true; };
  const failure = (message: string) => { if (finish()) notifyError(message, 'Calendar connection failed'); };
  const timer = window.setTimeout(() => {
    if (settled) return;
    dismissToast(progress);
    waiting = notify({ kind: 'warning', message: 'Still waiting for Google. Finish in the sign-in window.', duration: 0 });
  }, 60_000);
  try {
    const client = oauth2.initTokenClient({
      client_id: clientId,
      scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly',
      callback: async response => {
        if (settled) return;
        if (typeof response?.access_token === 'string' && response.access_token) {
          if (!finish()) return;
          notifySuccess('Google Calendar access granted.');
          try { await onAuthorized(response.access_token); }
          catch { notifyError('Calendar access was granted, but the calendar view could not refresh. Try Refresh Calendar.'); }
        } else {
          if (response?.error === 'invalid_request' || response?.error === 'invalid_client') {
            try { onInvalidClient(); } catch {}
            failure('Google rejected that Client ID. Open Calendar setup to enter a valid Client ID.');
            return;
          }
          failure('Google Calendar access was not granted. Check the sign-in window and try again.');
        }
      },
      error_callback: () => failure('Google sign-in was closed or could not open. Try again and allow the sign-in window.'),
    });
    client.requestAccessToken();
  } catch { failure('Google Calendar sign-in could not start. Reload Jasper and try again.'); }
  return () => { finish(); };
}
