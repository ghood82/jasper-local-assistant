import { dashboardAuthorityHeaders, executeLocalAgentAction, LOCAL_AGENT_URL } from './computerAgent';

async function request(payload: Record<string, unknown>) {
  const response = await fetch(`${LOCAL_AGENT_URL}/setup/cli-consent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Jasper-Setup-Consent': 'dashboard', ...await dashboardAuthorityHeaders() },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.message || 'CLI check could not be approved.');
  return result;
}

export async function confirmSetupCliCheck(confirm: (message: string) => Promise<boolean>, perform: <T extends { ok?: boolean; message?: string }>(operation: () => Promise<T>, message: string) => Promise<T>, remember = false) {
  const prepared = await request({ operation: 'prepare', remember });
  const accepted = await confirm(prepared.preview);
  if (!accepted) return { ...await request({ operation: 'cancel', token: prepared.token }), cancelled: true };
  return perform(() => request({ operation: 'commit', token: prepared.token }), 'CLI login check finished.');
}

export const cliCheckPreference = () => request({ operation: 'preference' });
export const disableAutoCliChecks = () => request({ operation: 'disable' });
export const CLI_CHECKED_EVENT = 'jasper-cli-logins-checked';
export async function refreshAutomaticCliChecks() {
  const result = await request({ operation: 'automatic' });
  if (result.refreshed) window.dispatchEvent(new Event(CLI_CHECKED_EVENT));
}

export type VoiceAccess = { openai: boolean; gemini: boolean; elevenlabs: boolean };

export async function applyVerifiedCliPreset(provider: string, checkLogin: () => Promise<{ cancelled?: boolean }>) {
  const readStatus = () => executeLocalAgentAction('provider_credentials_status');
  const findAccount = (status: any) => status.accessRegistry?.providers?.find(
    (account: any) => account.routerProviderId === provider,
  );
  let status = await readStatus();
  let account = findAccount(status);
  if (status.cliAuthAllowed === false) throw new Error('CLI access is blocked by the local helper.');
  if (!account?.installed) throw new Error('Install this CLI on your Mac, sign in, and check its login.');
  if (!account.configured) {
    const check = await checkLogin();
    if (check.cancelled) return null;
    status = await readStatus();
    account = findAccount(status);
  }
  if (status.cliAuthAllowed === false || !account?.configured || !account.signedIn) {
    throw new Error('Jasper could not verify this CLI login. Sign in using an eligible account and check again.');
  }
  const saved = await executeLocalAgentAction('save_model_routes', {
    allComponents: true, route: { provider },
  }, 20000, { dashboard: true });
  if (!Array.isArray(saved.components) || !saved.components.length ||
      saved.components.some((component: any) => component.route?.provider !== provider)) {
    throw new Error('The helper did not confirm the new model routes. Update or restart the Jasper helper and try again.');
  }
  const configured = (id: string) => status.providers?.find((entry: any) => entry.id === id && entry.configured);
  const openai = configured('openai');
  const apiBase = String(openai?.settings?.baseUrl || '').replace(/\/+$/, '');
  return { saved, voiceAccess: {
    openai: Boolean(openai) && (!apiBase || apiBase === 'https://api.openai.com/v1'),
    gemini: Boolean(configured('gemini')),
    elevenlabs: Boolean(configured('elevenlabs')),
  } };
}
