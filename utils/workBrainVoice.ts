import { LOCAL_AGENT_URL, dashboardAuthorityHeaders } from './computerAgent';
import { closeWorkBrain, controlWorkBrain, isWorkBrainOpen, openWorkBrain, WORK_BRAIN_CHANGED_EVENT } from '../components/WorkBrainOverlay';
import { describeControlResult, normalizeControlCommand, WORK_BRAIN_OPEN_ONLY_COMMANDS } from './workBrainControl';

type LogFunction = (msg: string, source: 'SYSTEM' | 'JARVIS' | 'USER') => void;

// Voice tool: workBrain. Jasper's voice asks the Work Brain (the 3D work map)
// through the dashboard, which holds this launch's key. Results come back as
// short text for Jasper to speak. "control" works the map on screen instead:
// it selects, shows, filters and closes things, and changes nothing in the map.

const ACTIONS = new Set(['ask', 'remember', 'todos', 'prep', 'open', 'control']);

/** One on-screen command: "select Maya", "show the dashboard", "close that". */
async function controlOnScreen(args: any): Promise<string> {
  const command = normalizeControlCommand(args);
  if ('error' in command) return command.error;
  if (!isWorkBrainOpen() && WORK_BRAIN_OPEN_ONLY_COMMANDS.includes(command.do)) return 'The Work Brain is not open.';
  if (command.do === 'exit') { closeWorkBrain(); return 'Work Brain closed.'; }
  return describeControlResult(command, await controlWorkBrain(command));
}

async function brainCall(op: string, args: Record<string, unknown>, timeoutMs: number) {
  const response = await fetch(`${LOCAL_AGENT_URL}/work-brain/rpc`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Jasper-Work-Brain': 'dashboard', ...(await dashboardAuthorityHeaders()) },
    body: JSON.stringify({ op, args }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.json().catch(() => ({ ok: false, message: `The Jasper helper answered HTTP ${response.status}.` }));
  return body as Record<string, any>;
}

const str = (value: unknown, max = 2000) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const list = (value: unknown) => (Array.isArray(value) ? value.map(v => str(v, 120)).filter(Boolean) : str(value, 1000).split(/[,;\n]/).map(v => v.trim()).filter(Boolean));

export type WorkBrainTodo = { text: string; owner: string; due: string; overdue: boolean };
export type WorkBrainTodoList = { ok: true; total: number; todos: WorkBrainTodo[] } | { ok: false; message: string };

/**
 * Open work to-dos for the Home To-dos card, overdue first. This is the same
 * Work Brain call the voice tool's "todos" action makes, so Home and voice
 * always agree. It never throws: a helper that is down or a Work Brain that
 * cannot answer comes back as `{ ok: false }`.
 */
export async function fetchWorkBrainTodos(limit = 5): Promise<WorkBrainTodoList> {
  try {
    const r = await brainCall('voice.todos', { limit }, 20000);
    if (!r.ok) return { ok: false, message: String(r.message || 'The Work Brain could not list to-dos.') };
    const todos = (Array.isArray(r.todos) ? r.todos : [])
      .map((t: any) => ({ text: str(t?.text, 200), owner: str(t?.owner, 120), due: str(t?.due, 10), overdue: t?.overdue === true }))
      .filter((t: WorkBrainTodo) => t.text)
      .slice(0, limit);
    return { ok: true, total: Math.max(todos.length, Number(r.total) || 0), todos };
  } catch {
    return { ok: false, message: 'Jasper could not reach the Work Brain.' };
  }
}

function spokenDate(ymd: string) {
  const d = new Date(`${ymd}T12:00:00`);
  return Number.isNaN(d.getTime()) ? ymd : d.toLocaleDateString(undefined, { month: 'long', day: 'numeric' });
}

function sayTodos(r: Record<string, any>) {
  const items: any[] = Array.isArray(r.todos) ? r.todos : [];
  const scope = [r.person ? `for ${r.person}` : '', r.about ? `on ${r.about}` : ''].filter(Boolean).join(' ');
  if (!items.length) return `No open work to-dos${scope ? ` ${scope}` : ''} in the Work Brain.`;
  const lines = items.map(t => `${t.text}${t.owner && !r.person ? ` (${t.owner})` : ''}${t.overdue ? ` — overdue since ${spokenDate(t.due)}` : t.due ? ` — due ${spokenDate(t.due)}` : ''}`);
  const head = `${r.total} open work to-do${r.total === 1 ? '' : 's'}${scope ? ` ${scope}` : ''}${r.overdue ? `, ${r.overdue} overdue` : ''}.`;
  return `${head}${r.total > items.length ? ` The first ${items.length}:` : ''}\n${lines.map(l => `- ${l}`).join('\n')}`;
}

export async function executeWorkBrainTool(args: any, addLog?: LogFunction): Promise<string> {
  const action = str(args?.action, 20).toLowerCase() || 'ask';
  if (!ACTIONS.has(action)) return 'Use action ask, remember, todos, prep, open or control.';
  addLog?.(`Work Brain: ${action}`, 'SYSTEM');
  try {
    if (action === 'control') return await controlOnScreen(args);
    if (action === 'open') {
      const query = str(args?.query, 200);
      if (!query) { openWorkBrain(); return 'Work Brain opened.'; }
      // Open on a neuron and say what was actually found, not just what was asked for.
      const command = { do: 'select', target: query, value: '' };
      const said = describeControlResult(command, await controlWorkBrain(command));
      return isWorkBrainOpen() ? `Work Brain opened. ${said}` : said;
    }
    if (action === 'ask') {
      const question = str(args?.question) || str(args?.query);
      if (!question) return 'What should I look up in the Work Brain?';
      const r = await brainCall('voice.ask', { question }, 60000);
      return r.ok ? String(r.answer || 'The Work Brain had no answer.') : String(r.message || 'The Work Brain could not answer.');
    }
    if (action === 'todos') {
      const r = await brainCall('voice.todos', { person: str(args?.person, 120), about: str(args?.about, 120) || str(args?.query, 120), limit: Number(args?.limit) || 8 }, 20000);
      return r.ok ? sayTodos(r) : String(r.message || 'The Work Brain could not list to-dos.');
    }
    if (action === 'prep') {
      const r = await brainCall('voice.prep', { meeting: str(args?.meeting, 300) || str(args?.query, 300), attendees: list(args?.attendees), notes: str(args?.notes, 1000) }, 60000);
      return r.ok ? String(r.brief || 'Nothing in the Work Brain for that meeting yet.') : String(r.message || 'The Work Brain could not prepare that.');
    }
    const text = str(args?.text) || str(args?.content);
    if (!text) return 'What should I remember in the Work Brain?';
    const r = await brainCall('voice.remember', { text }, 60000);
    if (r.ok && r.changed) window.dispatchEvent(new CustomEvent(WORK_BRAIN_CHANGED_EVENT));
    return r.ok ? String(r.summary || 'Saved to your Work Brain.') : String(r.message || 'The Work Brain could not save that.');
  } catch (error) {
    const name = (error as Error)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') return 'The Work Brain took too long to answer.';
    return 'Jasper could not reach the Work Brain. Make sure the Jasper helper is running.';
  }
}
