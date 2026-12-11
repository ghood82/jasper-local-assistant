import type { DashboardViewId } from '../components/JasperDashboardShell';
import { normalizeVoiceCommand } from './wakePhrases.js';

export const DASHBOARD_VIEW_LABELS: Record<DashboardViewId, string> = {
  overview: 'Home',
  calendar: 'Calendar',
  tasks: 'Tasks',
  inbox: 'Inbox',
  display: 'Display',
  vision: 'Vision',
  recorder: 'Recorder',
  calls: 'Calls',
  agents: 'Agent Ops',
  expansion: 'Product Expansion',
  activity: 'Activity',
  settings: 'Settings',
  voice: 'Talk',
  brain: 'Brain',
  tools: 'Tools',
  runtime: 'Runtime',
  search: 'Search',
  memory: 'Memory',
  connectors: 'Connections',
  trust: 'Trust',
  costs: 'Costs',
  advanced: 'Advanced',
};

const pageAliases: Record<string, DashboardViewId> = {
  home: 'overview', dashboard: 'overview', main: 'overview', 'home screen': 'overview',
  'mac control': 'tools', 'admin settings': 'trust', permissions: 'trust',
  'privacy and permissions': 'trust', 'ai and keys': 'brain', health: 'runtime',
  screen: 'display', meetings: 'recorder', schedule: 'calendar', 'task list': 'tasks',
};

export function dashboardPage(value: unknown): DashboardViewId | null {
  const target = normalizeVoiceCommand(String(value ?? '')).replace(/^the /, '');
  if (Object.hasOwn(pageAliases, target)) return pageAliases[target];
  return (Object.keys(DASHBOARD_VIEW_LABELS) as DashboardViewId[])
    .find(id => target === id || target === DASHBOARD_VIEW_LABELS[id].toLowerCase()) || null;
}

export function dashboardCommand(input: string): { operation: 'state' | 'navigate'; view?: DashboardViewId } | null {
  const text = normalizeVoiceCommand(input).replace(/'/g, '').replace(/^(?:hey )?jasper\s+/, '').replace(/^please\s+/, '').replace(/\s+please$/, '');
  if (/^(?:where am i(?: in jasper)?|what (?:page|screen|view) (?:am i on|is open)|what(?: s|s| is) (?:on|open (?:in|on)) (?:my |the |your |jasper s? )?dashboard)$/.test(text)) return { operation: 'state' };
  const match = text.match(/^(?:navigate to|go(?: back)? to|return to|take me(?: back)? to|switch to|show me|show|open|pull up|bring up|go(?= home$)) (?:the |my |your |jasper s? )?(.+?)(?: (?:in|on) (?:the |my |your )?(?:jasper )?dashboard)?$/);
  if (!match) return null;
  const view = dashboardPage(match[1]) || dashboardPage(match[1].replace(/ (?:page|screen|tab|view|section)$/, ''));
  return view ? { operation: 'navigate', view } : null;
}

export const dashboardViewFromUserText = (text: string): DashboardViewId | null => {
  const normalized = normalizeVoiceCommand(text);
  if (!normalized) return null;
  const explicit = dashboardCommand(text);
  if (explicit) return explicit.view || null;

  if (/\boverview\b|\btoday(?:'s)? overview\b|\bdaily overview\b/.test(normalized)) return 'overview';
  // Recorder must be checked before calendar: "meeting recorder" / "record this
  // meeting" would otherwise be captured by the calendar branch's \bmeetings?\b.
  if (/\b(record(?:er|ing)?|meeting recorder|transcript)\b/.test(normalized)) return 'recorder';
  if (/\b(calendar|schedule|agenda|events?|meetings?|next meeting|day planner)\b/.test(normalized)) return 'calendar';
  if (/\b(habit coach|habits|tasks?|to dos?|todos?|task list|reminders?)\b/.test(normalized)) return 'tasks';
  if (/\b(inbox|emails?|e-mail|mail|gmail|priority email)\b/.test(normalized)) return 'inbox';
  if (/\b(talk|voice|voice settings|microphone|mic|speech|speaker)\b/.test(normalized)) return 'voice';
  if (/\b(brain|llm|model|models|reasoning|openai|gemini|ollama|llama|lm studio|local model)\b/.test(normalized)) return 'brain';
  if (/\b(tools?|actions?|terminal approval|local actions?|code agents?)\b/.test(normalized)) return 'tools';
  if (/\b(runtime|local agent|helper|supervisor|startup|workflows?)\b/.test(normalized)) return 'runtime';
  if (/\b(search|search engine|web search|research|fresh information|current facts)\b/.test(normalized)) return 'search';
  // "memory map" is a main-viewport visual (handled by the display fallback
  // below), not the memory settings view.
  if (/\b(memory(?!\s+map)|remember|recall|memory vault|obsidian)\b/.test(normalized)) return 'memory';
  if (/\b(vision|camera|screen context|snapshot|photo inspection|visual inspection)\b/.test(normalized)) return 'vision';
  if (/\b(connections?|connectors?|gmail|teams|wave|services?)\b/.test(normalized)) return 'connectors';
  if (/\b(trust|privacy|permissions?|admin controls?|audit|kill switch|risky)\b/.test(normalized)) return 'trust';
  if (/\b(costs?|tokens?|spend|budget|billing|usage)\b/.test(normalized)) return 'costs';
  if (/\b(advanced|power user|base url|local endpoint|model id|diagnostics|reset)\b/.test(normalized)) return 'advanced';
  if (/\b(calls?|call assist|phone)\b/.test(normalized)) return 'calls';
  if (/\b(agent ops|agents?|runtime|workflow|workflows|local agent|supervisor)\b/.test(normalized)) return 'agents';
  if (/\b(product expansion|expansion|connectors?|trust center|memory vault)\b/.test(normalized)) return 'expansion';
  if (/\b(activity|logs?|system log|terminal)\b/.test(normalized)) return 'activity';
  if (/\b(settings?|preferences)\b/.test(normalized)) return 'settings';
  if (/\bprovider\b/.test(normalized)) return 'brain';
  if (/\bapproval mode\b/.test(normalized)) return 'tools';

  const asksForMainDisplay = /\b(display|show|show me|pull up|bring up|open|put|render|main viewport|main view|viewport)\b/.test(normalized);
  const displaySubject = /\b(map|weather|forecast|search|results?|image|picture|photo|file|youtube|video|memory map|viewport|display)\b/.test(normalized);
  return asksForMainDisplay && displaySubject ? 'display' : null;
};

export const dashboardViewFromToolCall = (name: string, args: any): DashboardViewId | null => {
  switch (name) {
    case 'readCalendarEvents':
    case 'addCalendarEvent':
      return 'calendar';
    case 'listTodos':
      return 'tasks';
    case 'meetingRecorder':
      return 'recorder';
    case 'openMemoryMap':
    case 'performGoogleSearch':
    case 'generateImage':
    case 'showMapLocation':
    case 'openYouTubeVideo':
    case 'createFile':
    case 'saveCurrentAsset':
      return 'display';
    case 'enableCamera':
    case 'analyzeCameraFrame':
    case 'analyzeScreenFrame':
      return 'vision';
    case 'computerAction': {
      const action = String(args?.action || '').toLowerCase();
      if (/calendar/.test(action)) return 'calendar';
      if (/email|gmail|inbox/.test(action)) return 'inbox';
      if (/todo|reminder/.test(action)) return 'tasks';
      if (/call/.test(action)) return 'calls';
      if (/workflow|supervisor|runtime|agent|orchestration|specialist/.test(action)) return 'runtime';
      if (/connector/.test(action)) return 'connectors';
      if (/trust|audit|permission|kill_switch|capabilities/.test(action)) return 'trust';
      if (/memory_record|memory/.test(action)) return 'memory';
      return null;
    }
    // Widgets, new helpers and Jasper's browser all show up on Home.
    case 'showWidget':
      return /^(list)$/i.test(String(args?.operation || 'show').trim()) ? null : 'overview';
    case 'subAgent':
      return /^(draft|approve)$/i.test(String(args?.operation || '').trim()) ? 'overview' : null;
    case 'browser':
      return String(args?.operation || '').trim().toLowerCase() === 'open' ? 'overview' : null;
    case 'memoryAction': {
      const action = String(args?.action || '').toLowerCase();
      if (/todo|reminder/.test(action)) return 'tasks';
      if (/meeting/.test(action)) return 'recorder';
      return null;
    }
    default:
      return null;
  }
};
