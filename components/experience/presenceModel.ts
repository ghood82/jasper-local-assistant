import type { DashboardViewId } from '../JasperDashboardShell';

export type UiShellVersion = 'classic' | 'presence';
export type JasperSection = 'today' | 'work' | 'memory' | 'automations' | 'settings';
export type JasperActivityState = 'heard' | 'planning' | 'needs_approval' | 'working' | 'done' | 'failed' | 'cancelled' | 'undone';

export const UI_SHELL_STORAGE_KEY = 'jasper-ui-shell-version-v1';

export const SECTION_ROUTES: Record<JasperSection, readonly DashboardViewId[]> = {
  today: ['overview', 'calendar'],
  work: ['tasks', 'inbox', 'recorder', 'calls', 'activity'],
  memory: ['memory', 'search', 'display', 'vision'],
  automations: ['agents', 'expansion', 'tools', 'connectors'],
  settings: ['voice', 'brain', 'runtime', 'trust', 'costs', 'advanced', 'settings'],
};

export const SECTION_DEFAULT_VIEW: Record<JasperSection, DashboardViewId> = {
  today: 'overview',
  work: 'tasks',
  memory: 'memory',
  automations: 'expansion',
  settings: 'settings',
};

export const sectionForDashboardView = (view: DashboardViewId): JasperSection =>
  (Object.keys(SECTION_ROUTES) as JasperSection[]).find(section => SECTION_ROUTES[section].includes(view)) || 'today';

const validShell = (value: unknown): value is UiShellVersion => value === 'classic' || value === 'presence';

export const resolveUiShellVersion = ({
  search = '',
  stored,
  runtimeDefault,
}: {
  search?: string;
  stored?: unknown;
  runtimeDefault?: unknown;
}): UiShellVersion => {
  const query = new URLSearchParams(search).get('ui');
  if (validShell(query)) return query;
  if (validShell(stored)) return stored;
  if (validShell(runtimeDefault)) return runtimeDefault;
  return 'classic';
};

export const clearUiShellQueryOverride = () => {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  url.searchParams.delete('ui');
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
};
