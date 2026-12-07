import { dashboardAuthorityHeaders, LOCAL_AGENT_URL } from './computerAgent';

async function request(payload: Record<string, unknown>) {
  const response = await fetch(`${LOCAL_AGENT_URL}/setup/cli-consent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Jasper-Setup-Consent': 'dashboard', ...await dashboardAuthorityHeaders() },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.message || 'CLI check could not be approved.');
  return result;
}

export async function confirmSetupCliCheck(confirm: (message: string) => Promise<boolean>, perform: <T extends { ok?: boolean; message?: string }>(operation: () => Promise<T>, message: string) => Promise<T>) {
  const prepared = await request({ operation: 'prepare' });
  const accepted = await confirm(prepared.preview);
  if (!accepted) return request({ operation: 'cancel', token: prepared.token });
  return perform(() => request({ operation: 'commit', token: prepared.token }), 'CLI login check finished.');
}
