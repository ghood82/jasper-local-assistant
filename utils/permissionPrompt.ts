import { executeLocalAgentAction } from './computerAgent';
import { confirmDialog } from '../components/Notifications';

/** Re-offer only a request the helper explicitly refused pending consent. */
export async function runPermissionedAction(action: string, args: Record<string, unknown>, preview: string, timeout?: number) {
  try {
    return await executeLocalAgentAction(action, args, timeout);
  } catch (error: any) {
    if (error?.agentStatus !== 'confirmation_required' || args.confirmed === true) throw error;
    if (!await confirmDialog({ title: 'Allow this action?', message: preview, confirmLabel: 'Allow once' })) throw new Error('Action cancelled.');
    return executeLocalAgentAction(action, { ...args, confirmed: true }, timeout);
  }
}
