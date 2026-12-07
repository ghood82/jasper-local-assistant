import { dashboardAuthorityHeaders, LOCAL_AGENT_URL } from './computerAgent';

export async function memoryConnectorConsent(payload: Record<string, unknown>) {
  const response = await fetch(`${LOCAL_AGENT_URL}/memory-connectors/consent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Jasper-Memory-Consent': 'dashboard', ...await dashboardAuthorityHeaders() },
    body: JSON.stringify(payload), signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.message || 'Connector confirmation failed.');
  return result;
}
