import { runPermissionedAction } from './permissionPrompt';

export { MAC_COMMAND_IDS, matchDirectMacCommand, matchQuickMacCommand } from './macQuickCommands';
export type { MacCommandId, QuickMacCommand } from './macQuickCommands';

type LogFunction = (message: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;

// Plain arguments the voice model may pass; anything else is dropped.
const ALLOWED_ARG_KEYS = ['level', 'step', 'steps', 'action', 'app', 'appName', 'side', 'text', 'keys', 'enabled', 'direction', 'mode', 'pane', 'path', 'query', 'title', 'message', 'confirmed'];

// Turns local-agent errors into one plain sentence for people.
export function friendlyAgentError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  if (/Failed to fetch|temporarily unavailable|ECONNREFUSED|NetworkError/i.test(raw)) {
    return 'Jasper’s helper isn’t running. Open the Jasper app (or run npm run dev) and try again.';
  }
  return raw.replace(/\s*\((?:action|requestId)=[^)]*\)/g, '').trim() || 'Something went wrong.';
}

export async function executeMacControl(args: any, addLog?: LogFunction): Promise<string> {
  const command = String(args?.command || '').trim();
  if (!command) return 'No Mac command was provided.';
  const payload: Record<string, unknown> = { command };
  for (const key of ALLOWED_ARG_KEYS) {
    if (args?.[key] !== undefined && args?.[key] !== null && args?.[key] !== '') payload[key] = args[key];
  }
  addLog?.(`Mac: ${command}`, 'SYSTEM');
  try {
    const details = Object.entries(payload).filter(([key]) => key !== 'command' && key !== 'confirmed').map(([, value]) => String(value)).join(' · ');
    const result = await runPermissionedAction('mac_control', payload, command.replaceAll('_', ' ') + (details ? ' — ' + details : ''));
    const output = typeof result?.output === 'string' && result.output && result.output !== result.message ? `\n${result.output}` : '';
    return `${result?.message || 'Done.'}${output}`;
  } catch (error) {
    return friendlyAgentError(error);
  }
}
