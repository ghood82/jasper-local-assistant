import { dashboardAuthorityHeaders, LOCAL_AGENT_URL } from './computerAgent';

export type HabitSignal = 'calendar' | 'addTodo' | 'completeTodo';
type Outcome = 'accepted' | 'dismissed';
export type HabitCommand =
  | { op: 'status' }
  | { op: 'settings'; enabled?: boolean; quiet?: boolean; retentionDays?: number }
  | { op: 'observe'; key: HabitSignal }
  | { op: 'review'; key: HabitSignal; hour: number; outcome: Outcome }
  | { op: 'rule'; key: HabitSignal; enabled: boolean }
  | { op: 'feedback'; id: string; outcome: Outcome };
export type HabitPattern = { key: HabitSignal; label: string; kind: string; suggestion: string; hour: number;
  confidence: number; days: number; lastSeen: number | null; eligible: boolean; enabled: boolean | null };
export type HabitState = { enabled: boolean; quiet: boolean; retentionDays: number; timeZone: string;
  watchEnabled: boolean; actionsPaused: boolean; patterns: HabitPattern[];
  history: { id: string; label: string; message: string; type: 'proposal' | 'suggestion'; at: number;
    outcome: Outcome | 'pending' | 'ignored' | 'paused' }[] };

async function request(command: HabitCommand) {
  const url = new URL(LOCAL_AGENT_URL);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Habit Coach needs a helper on this device.');
  }
  const response = await fetch(new URL('/habit-coach', url), {
    method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...await dashboardAuthorityHeaders() },
    body: JSON.stringify(command), signal: AbortSignal.timeout(12_000),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error(result.message || 'Habit Coach could not save this change.');
  return result;
}

export function habitDashboard(command: Exclude<HabitCommand, { op: 'observe' }>): Promise<HabitState> {
  return request(command);
}

// Best effort: an unavailable coach never holds up a calendar or task action.
export function recordHabitSignal(key: HabitSignal) {
  void request({ op: 'observe', key }).then(() => window.dispatchEvent(new Event('jasper-habit-observed'))).catch(() => {});
}
