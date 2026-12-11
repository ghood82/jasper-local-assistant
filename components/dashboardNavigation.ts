// Pure navigation data for the Classic dashboard: the sidebar, the one Settings
// home and the search bar's page matching. Kept free of React so smoke tests
// can import it directly.
import type { DashboardViewId } from './JasperDashboardShell';
import type { CapabilityViewId } from './CapabilityControlCenter';

// The sidebar holds the things people use every day. Everything that changes
// how Jasper works lives once, under Settings (see SETTINGS_SECTIONS).
export const NAV_GROUPS: { label: string; items: { id: DashboardViewId; label: string; description: string }[]; collapsible?: boolean }[] = [
  {
    label: 'Start',
    items: [{ id: 'overview', label: 'Home', description: 'Your whole day at a glance' }],
  },
  {
    label: 'Daily work',
    items: [
      { id: 'calendar', label: 'Calendar', description: 'See what is on your schedule' },
      { id: 'tasks', label: 'Tasks', description: 'Your todos and reminders in one list' },
      { id: 'inbox', label: 'Inbox', description: 'Important email, sorted for you' },
      { id: 'display', label: 'Screen', description: 'What Jasper is showing right now' },
      { id: 'recorder', label: 'Meetings', description: 'Record meetings and get summaries' },
      { id: 'calls', label: 'Calls', description: 'Live help while you are on a call' },
    ],
  },
  {
    label: 'Jasper',
    items: [
      { id: 'settings', label: 'Settings', description: 'Voice, AI, connections, privacy and more, in one place' },
      { id: 'activity', label: 'Activity', description: 'Everything Jasper has done, in order' },
    ],
  },
];

export type SettingsSectionId = CapabilityViewId;

/**
 * The one Settings home. Each section is one of the pages that used to sit in
 * the sidebar, and each panel appears in exactly one section. The old view ids
 * still work: routing to 'voice' opens Settings > Voice, and so on.
 */
export const SETTINGS_SECTIONS: { id: SettingsSectionId; label: string; description: string }[] = [
  { id: 'voice', label: 'Voice', description: 'How Jasper sounds and listens' },
  { id: 'brain', label: 'AI & keys', description: 'Choose the AI, add your keys, and pick a model for each part of Jasper' },
  { id: 'connectors', label: 'Connections', description: 'Connectors & plugins, apps and accounts Jasper can use' },
  { id: 'memory', label: 'Memory', description: 'What Jasper remembers about you' },
  { id: 'search', label: 'Search', description: 'How Jasper looks things up on the web' },
  { id: 'vision', label: 'Vision', description: 'Camera and screen sharing' },
  { id: 'tools', label: 'Mac control', description: 'What Jasper is allowed to do on this Mac' },
  { id: 'trust', label: 'Privacy & permissions', description: 'Approvals, privacy, and the kill switch' },
  { id: 'costs', label: 'Costs', description: 'Track spend and set budgets' },
  { id: 'runtime', label: 'Health', description: 'Is everything running? Check and restart here.' },
  { id: 'advanced', label: 'Advanced', description: 'Diagnostics, release checks, and removing Jasper' },
];

/** Old "settings#anchor" links go to the section that now holds that panel. */
export const SETTINGS_ANCHOR_SECTIONS: Record<string, SettingsSectionId> = {
  'ai-models': 'brain',
  'model-access': 'brain',
  'connect-ai': 'brain',
  'mac-control': 'tools',
  connectors: 'connectors',
};

export const isSettingsView = (value: DashboardViewId): boolean =>
  value === 'settings' || SETTINGS_SECTIONS.some(section => section.id === value);

const viewSearchTerms: Record<DashboardViewId, string[]> = {
  overview: ['overview', 'home', 'summary', 'dashboard'],
  calendar: ['calendar', 'schedule', 'agenda', 'event', 'meeting'],
  tasks: ['habit coach', 'habits', 'task', 'todo', 'to-do', 'reminder'],
  inbox: ['inbox', 'email', 'mail', 'gmail'],
  display: ['display', 'viewport', 'screen', 'map', 'memory', 'image', 'youtube'],
  vision: ['vision', 'camera', 'photo', 'snapshot'],
  recorder: ['record', 'recorder', 'meeting', 'transcript'],
  calls: ['call', 'phone', 'reply'],
  agents: ['agent', 'workflow', 'runtime', 'ops'],
  expansion: ['expansion', 'connector', 'trust', 'memory', 'product'],
  activity: ['activity', 'log', 'terminal', 'system'],
  settings: ['settings', 'setting', 'preferences', 'preference', 'options', 'setup', 'configure'],
  voice: ['talk', 'voice', 'speak', 'microphone', 'mic', 'audio', 'provider', 'personalize', 'change jasper'],
  brain: ['brain', 'ai & keys', 'ai keys', 'api key', 'api keys', 'ai models', 'llm', 'model', 'reasoning', 'openai', 'gemini', 'claude', 'ollama', 'llama', 'lm studio', 'local model', 'model access', 'connect ai'],
  tools: ['tool', 'tools', 'mac control', 'actions', 'terminal', 'messages', 'calendar writes', 'code agents'],
  runtime: ['runtime', 'health', 'local agent', 'helper', 'startup', 'workflow', 'supervisor', 'cloud'],
  search: ['search', 'web', 'research', 'fresh', 'current facts', 'engine'],
  memory: ['memory', 'remember', 'recall', 'vault', 'obsidian', 'semantic'],
  connectors: ['connections', 'connectors', 'plugins', 'connectors & plugins', 'mcp', 'gmail', 'teams', 'wave', 'calendar', 'services'],
  trust: ['trust', 'privacy', 'permission', 'permissions', 'risk', 'admin', 'audit', 'kill switch', 'safety', 'safety and spend'],
  costs: ['cost', 'costs', 'token', 'tokens', 'spend', 'budget', 'billing', 'safety and spend'],
  advanced: ['advanced', 'power user', 'troubleshooting', 'base url', 'model id', 'local endpoint', 'diagnostics', 'reset', 'uninstall'],
};


type SearchableView = { id: DashboardViewId; label: string };

// Order matters for loose matches: daily pages first, then Settings sections,
// then the Settings home itself, so "voice settings" opens Voice, not the home.
const SEARCHABLE_VIEWS: SearchableView[] = [
  ...NAV_GROUPS.flatMap(group => group.items).filter(item => item.id !== 'settings' && item.id !== 'activity'),
  ...SETTINGS_SECTIONS,
  { id: 'activity', label: 'Activity' },
  { id: 'settings', label: 'Settings' },
];

const searchTermsFor = (item: SearchableView) => [item.label.toLowerCase(), ...(viewSearchTerms[item.id] || [])];

/** Finds the page or Settings section the search bar text points at, exact names first. */
export const findSearchableView = (rawQuery: string): SearchableView | null => {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return null;
  return SEARCHABLE_VIEWS.find(item => item.label.toLowerCase() === query)
    || SEARCHABLE_VIEWS.find(item => searchTermsFor(item).includes(query))
    || SEARCHABLE_VIEWS.find(item => searchTermsFor(item).some(term => term.includes(query) || query.includes(term)))
    || null;
};

