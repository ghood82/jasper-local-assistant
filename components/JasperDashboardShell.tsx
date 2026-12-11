import React from 'react';
import { PersonalSettingsPanel } from './PersonalSettingsPanel';
import { builtInCapabilityAnswer } from '../knowledge/jasperCapabilities';
import { openCommandBar } from './experience/CommandBar';
import { controlWorkBrain, openWorkBrain, WORK_BRAIN_CHANGED_EVENT, WORK_BRAIN_CLOSED_EVENT } from './WorkBrainOverlay';
import { ConnectionState, CalendarEvent, ReminderItem, SystemLog, TodoItem, VisualData, VisionFrameMeta } from '../types';
import { CapabilityControlCenter, type CapabilityViewId } from './CapabilityControlCenter';
import { JarvisOrb, RealisticEyeCSS, type JarvisOrbActivity, type RealisticEyeState } from './JarvisOrb';
import { Badge } from './ui/Badge';
import { useSemiHeadlessMode } from '../hooks/useSemiHeadlessMode';
import { findSearchableView, isSettingsView, NAV_GROUPS, SETTINGS_SECTIONS, type SettingsSectionId } from './dashboardNavigation';
import { GenerativeWidgetBoard } from './GenerativeWidgets';
import { ConnectorChipRow, HelperAgentsCard, JasperBrowserCard } from './AssistantExtrasPanels';
import { TodayHeadlinesCard } from './TodayHeadlinesCard';
import { isWorkBrainTodoWidget } from '../utils/widgetBoard';
import { fetchWorkBrainTodos, type WorkBrainTodo } from '../utils/workBrainVoice';

export type DashboardViewId =
  | 'overview'
  | 'calendar'
  | 'tasks'
  | 'inbox'
  | 'display'
  | 'vision'
  | 'recorder'
  | 'calls'
  | 'agents'
  | 'expansion'
  | 'activity'
  | 'settings'
  | CapabilityViewId;

export type DashboardControl = {
  id: string;
  label: string;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  tone?: 'blue' | 'green' | 'amber' | 'red' | 'teal' | 'neutral';
  onClick: () => void | Promise<void>;
};

export type DashboardSelectOption = {
  value: string;
  label: string;
};

export type DashboardModeControl = {
  id: string;
  label: string;
  active: boolean;
  title?: string;
  tone?: 'blue' | 'green' | 'amber' | 'neutral';
  onClick: () => void | Promise<void>;
};

export type DashboardPanels = {
  calendar: React.ReactNode;
  tasks: React.ReactNode;
  email: React.ReactNode;
  vision: React.ReactNode;
  recorder: React.ReactNode;
  callAssist: React.ReactNode;
  productExpansion: React.ReactNode;
  agentOps: React.ReactNode;
  terminal: React.ReactNode;
  visualDisplay: React.ReactNode;
};

export interface JasperDashboardShellProps {
  view: DashboardViewId;
  onViewChange: (view: DashboardViewId) => void;
  events: CalendarEvent[];
  todos: TodoItem[];
  reminders: ReminderItem[];
  logs: SystemLog[];
  panels: DashboardPanels;
  visualData: VisualData;
  voiceNotice?: React.ReactNode;
  connectionState: ConnectionState;
  voiceDockStateLabel: string;
  voiceDockConnectionLabel: string;
  voiceProviderLabel: string;
  selectedVoiceLabel: string;
  selectedVoiceProfileId: string;
  selectedVoiceProfileLabel: string;
  selectedVoice: string;
  voiceProfileOptions: DashboardSelectOption[];
  voiceOptions: DashboardSelectOption[];
  providerControls: DashboardModeControl[];
  aiRuntimeControls: DashboardModeControl[];
  terminalControls: DashboardModeControl[];
  assistantControls: DashboardControl[];
  gestureControlPanel?: React.ReactNode;
  providerSetupPanel?: React.ReactNode;
  aiModelsPanel?: React.ReactNode;
  macControlPanel?: React.ReactNode;
  connectorsPanel?: React.ReactNode;
  cleanInstallEvidencePanel?: React.ReactNode;
  adminControlsPanel?: React.ReactNode;
  offboardingPanel?: React.ReactNode;
  imageSize: '1K' | '2K' | '4K';
  isVisionActive: boolean;
  isWakeListening: boolean;
  isInputMuted: boolean;
  isProcessing: boolean;
  isMorningResetting: boolean;
  hasRecentScreenFrame: boolean;
  screenFrameAgeSeconds: number | null;
  lastVisionFrame: VisionFrameMeta | null;
  lastScreenFrame: VisionFrameMeta | null;
  callAssistActive: boolean;
  meetingRecorderStatus: string;
  appTheme: 'default' | 'critical' | 'minimal';
  audioLevel: number;
  orbActivity: JarvisOrbActivity;
  orbWakePulse?: number;
  onOrbPrimaryAction: () => void;
  onSubmitTextCommand?: (command: string) => void;
  onOpenSetup?: () => void;
  setupComplete?: boolean;
  onVoiceProfileChange: (profileId: string) => void;
  onVoiceModuleChange: (voiceName: string) => void;
  onImageSizeChange: (size: '1K' | '2K' | '4K') => void;
}

const VIEW_META: Record<DashboardViewId, { title: string; subtitle: string }> = {
  overview: { title: 'Overview', subtitle: 'Real-time command surface' },
  calendar: { title: 'Calendar', subtitle: 'Connected Mac and Google schedule' },
  tasks: { title: 'Tasks', subtitle: 'Todos and reminders' },
  inbox: { title: 'Inbox', subtitle: 'Email priority command center' },
  display: { title: 'Display', subtitle: 'Main viewport and projected output' },
  vision: { title: 'Vision', subtitle: 'Camera and screen context' },
  recorder: { title: 'Recorder', subtitle: 'Meeting capture and action items' },
  calls: { title: 'Calls', subtitle: 'Call assist transcript and reply drafting' },
  agents: { title: 'Agent ops', subtitle: 'Runtime agents, workflows, and logs' },
  expansion: { title: 'Product expansion', subtitle: 'Connectors, memory, trust, and product surfaces' },
  activity: { title: 'Activity', subtitle: 'System log stream' },
  settings: { title: 'Settings', subtitle: 'Everything that changes how Jasper works, in one place' },
  voice: { title: 'Voice', subtitle: 'Voice provider, personality, and live speech' },
  brain: { title: 'AI & keys', subtitle: 'Choose which AI thinks for Jasper, add keys, and route models' },
  tools: { title: 'Mac control', subtitle: 'What Jasper is allowed to do on this Mac' },
  runtime: { title: 'Health', subtitle: 'Is everything running? Check and restart here.' },
  search: { title: 'Search', subtitle: 'Fresh information and research provider routes' },
  memory: { title: 'Memory', subtitle: 'Local records, recall, and optional sync paths' },
  connectors: { title: 'Connections', subtitle: 'Connectors & plugins, accounts, scopes, and service health' },
  trust: { title: 'Privacy & permissions', subtitle: 'Approvals, privacy, and the kill switch' },
  costs: { title: 'Costs', subtitle: 'Token estimates, voice minutes, image calls, and budgets' },
  advanced: { title: 'Advanced', subtitle: 'Diagnostics, release checks, and removing Jasper' },
};

const DashboardNavIcon: React.FC<{ id: DashboardViewId }> = ({ id }) => {
  const common = { className: 'h-4 w-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  switch (id) {
    case 'overview':
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 13h7V4H4v9Z" /><path d="M13 20h7V4h-7v16Z" /><path d="M4 20h7v-5H4v5Z" /></svg>;
    case 'calendar':
      return <svg viewBox="0 0 24 24" {...common}><path d="M7 3v4" /><path d="M17 3v4" /><path d="M4 8h16" /><path d="M5 5h14v16H5z" /><path d="M8 12h2" /><path d="M14 12h2" /><path d="M8 16h2" /></svg>;
    case 'tasks':
      return <svg viewBox="0 0 24 24" {...common}><path d="m5 7 2 2 4-4" /><path d="M13 8h6" /><path d="m5 15 2 2 4-4" /><path d="M13 16h6" /></svg>;
    case 'inbox':
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 5h16l-2 14H6L4 5Z" /><path d="M4 13h5l2 3h2l2-3h5" /></svg>;
    case 'display':
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 5h16v12H4z" /><path d="M9 21h6" /><path d="M12 17v4" /></svg>;
    case 'voice':
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /></svg>;
    case 'brain':
      return <svg viewBox="0 0 24 24" {...common}><path d="M9 4a4 4 0 0 0-4 4v8a4 4 0 0 0 4 4" /><path d="M15 4a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4" /><path d="M9 4c2 1.5 2 4 0 5.5" /><path d="M15 4c-2 1.5-2 4 0 5.5" /><path d="M9 20c2-1.5 2-4 0-5.5" /><path d="M15 20c-2-1.5-2-4 0-5.5" /></svg>;
    case 'tools':
      return <svg viewBox="0 0 24 24" {...common}><path d="m14 6 4 4" /><path d="M4 20 16 8l-4-4L4 16v4Z" /><path d="M13 19h7" /></svg>;
    case 'runtime':
      return <svg viewBox="0 0 24 24" {...common}><path d="M6 8h12v10H6z" /><path d="M9 12h.01" /><path d="M15 12h.01" /><path d="M12 3v5" /><path d="M12 18v3" /></svg>;
    case 'search':
      return <svg viewBox="0 0 24 24" {...common}><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z" /><path d="m16 16 4 4" /></svg>;
    case 'memory':
      return <svg viewBox="0 0 24 24" {...common}><path d="M5 6c0-2 14-2 14 0v12c0 2-14 2-14 0V6Z" /><path d="M5 6c0 2 14 2 14 0" /><path d="M5 12c0 2 14 2 14 0" /></svg>;
    case 'vision':
      return <svg viewBox="0 0 24 24" {...common}><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z" /><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" /></svg>;
    case 'connectors':
      return <svg viewBox="0 0 24 24" {...common}><path d="M8 12h8" /><path d="M7 8a4 4 0 1 0 0 8" /><path d="M17 8a4 4 0 1 1 0 8" /></svg>;
    case 'trust':
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 3 5 6v6c0 4 3 7 7 9 4-2 7-5 7-9V6l-7-3Z" /><path d="m9 12 2 2 4-5" /></svg>;
    case 'costs':
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 3v18" /><path d="M17 7.5c-.8-1-2.3-1.5-4-1.5-2.4 0-4 1-4 2.7 0 4.1 8 1.6 8 5.8 0 1.8-1.8 3-4.5 3-1.8 0-3.4-.6-4.5-1.7" /></svg>;
    case 'advanced':
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 7h16" /><path d="M4 17h16" /><path d="M8 5v4" /><path d="M16 15v4" /></svg>;
    case 'recorder':
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /></svg>;
    case 'calls':
      return <svg viewBox="0 0 24 24" {...common}><path d="M7 5 5 7c0 9 7 12 12 12l2-2-4-4-2 2c-2-1-4-3-5-5l2-2-4-4Z" /></svg>;
    case 'agents':
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 3v4" /><path d="M6 8h12v10H6z" /><path d="M9 12h.01" /><path d="M15 12h.01" /><path d="M9 16h6" /><path d="M3 13h3" /><path d="M18 13h3" /></svg>;
    case 'expansion':
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 3v7" /><path d="M12 14v7" /><path d="M3 12h7" /><path d="M14 12h7" /><path d="M7 7l10 10" /><path d="M17 7 7 17" /></svg>;
    case 'activity':
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 12h4l2-7 4 14 2-7h4" /></svg>;
    case 'settings':
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z" /><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.4 1a7 7 0 0 0-2-1.1L14 3h-4l-.5 2.8a7 7 0 0 0-2 1.1l-2.4-1-2 3.4 2 1.5A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.5 2 3.4 2.4-1a7 7 0 0 0 2 1.1L10 21h4l.5-2.8a7 7 0 0 0 2-1.1l2.4 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2Z" /></svg>;
    default:
      return null;
  }
};

const JasperBrandMark = () => (
  <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" aria-hidden="true">
    <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.6" />
    <circle cx="12" cy="12" r="2.75" fill="currentColor" />
    <path d="M12 2v4M12 18v4M2 12h4M18 12h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

// Map legacy control tones onto macOS system colors.
const toneVar = (tone?: string) => {
  if (tone === 'green') return 'var(--jx-green)';
  if (tone === 'amber') return 'var(--jx-orange)';
  if (tone === 'red') return 'var(--jx-red)';
  return 'var(--jx-accent)';
};

const toneStyle = (tone?: string) => ({ '--jx-pill-tone': toneVar(tone) } as React.CSSProperties);

// SF Symbols-style line icons for the voice dock actions.
const ControlIcon: React.FC<{ id: string }> = ({ id }) => {
  const common = { className: 'h-4 w-4', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true };
  switch (id) {
    case 'camera':
      return <svg viewBox="0 0 24 24" {...common}><path d="M3 7.5h11.5v9H3z" /><path d="m14.5 10.5 5.5-3v9l-5.5-3" /></svg>;
    case 'screen':
      return <svg viewBox="0 0 24 24" {...common}><path d="M3.5 5h17v11h-17z" /><path d="M9 20h6" /><path d="M12 16v4" /></svg>;
    case 'mic':
      return <svg viewBox="0 0 24 24" {...common}><path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /></svg>;
    case 'wake':
      return <svg viewBox="0 0 24 24" {...common}><path d="M4 12h1.5" /><path d="M8 8.5v7" /><path d="M12 5v14" /><path d="M16 8.5v7" /><path d="M18.5 12H20" /></svg>;
    case 'orb':
      return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /></svg>;
    case 'memory':
      return <svg viewBox="0 0 24 24" {...common}><circle cx="6" cy="7" r="2" /><circle cx="18" cy="7" r="2" /><circle cx="12" cy="17" r="2" /><path d="M8 7h8" /><path d="m7 9 4 6.3" /><path d="m17 9-4 6.3" /></svg>;
    case 'reset':
      return <svg viewBox="0 0 24 24" {...common}><path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" /><path d="M4.5 4.5v3.8h3.8" /></svg>;
    case 'call':
      return <svg viewBox="0 0 24 24" {...common}><path d="M7 4 5 6c0 8 5 13 13 13l2-2-4-3-2 2c-2-1-4-3-5-5l2-2-4-5Z" /></svg>;
    case 'rec':
      return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" /></svg>;
    case 'clear':
      return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="8.5" /><path d="m9 9 6 6" /><path d="m15 9-6 6" /></svg>;
    default:
      return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" /></svg>;
  }
};

const heroButtonStyle: React.CSSProperties = { minHeight: 38, padding: '0 22px', fontSize: 15 };

// The dock keeps these always visible; everything else lives behind "More".
const PRIMARY_DOCK_CONTROL_IDS = ['mic', 'wake', 'camera', 'screen'];

const formatEventTime = (event: CalendarEvent) => [event.date, event.time].filter(Boolean).join(' · ');

const isOpenItem = (item: TodoItem | ReminderItem) => item.status !== 'complete';

const countLabel = (count: number, singular: string, plural: string, none: string) => (
  count === 0 ? none : `${count} ${count === 1 ? singular : plural}`
);

const visualLabel = (visualData: VisualData) => {
  if (visualData.type === 'none') return 'Standby';
  if (visualData.type === 'memory_graph') return 'Memory map';
  if (visualData.type === 'camera_inspection') return 'Camera inspection';
  if (visualData.type === 'image_grid') return 'Image grid';
  if (visualData.type === 'file_confirmation') return 'File confirmation';
  return visualData.type.replace(/_/g, ' ');
};

const PanelFrame: React.FC<{ children: React.ReactNode; className?: string; label?: string }> = ({ children, className = '', label }) => (
  <section aria-label={label} className={`jx-card min-h-0 overflow-hidden ${className}`}>
    {children}
  </section>
);

const CardHeader: React.FC<{ title: string; subtitle?: React.ReactNode; action?: React.ReactNode }> = ({ title, subtitle, action }) => (
  <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-5">
    <div className="min-w-0">
      <h3 className="jx-headline truncate">{title}</h3>
      {subtitle && <div className="jx-caption mt-0.5 truncate">{subtitle}</div>}
    </div>
    {action}
  </div>
);

const EmptyLine: React.FC<{ text: string }> = ({ text }) => (
  <div className="jx-empty">{text}</div>
);

const FieldLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="jx-section-label">{children}</span>
);

// --- Home To-dos card ---------------------------------------------------------
// One card for everything open: Jasper's own tasks and reminders ("Priority"),
// then the Work Brain's work to-dos ("Work"), read live through the same Work
// Brain call as the voice tool's todos action.

const PRIORITY_LIMIT = 3;
const WORK_LIMIT = 5;
const WORK_TODOS_REFRESH_MS = 5 * 60000;

type WorkTodosState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'ready'; total: number; todos: WorkBrainTodo[] };

// The last answer, so coming back to Home shows it at once while it reloads.
let lastWorkTodos: WorkTodosState = { status: 'loading' };

// Reloads when the Work Brain changes or closes (to-dos may have been ticked
// off in it), when Jasper comes back on screen, and every five minutes while
// it is on screen.
function useWorkBrainTodos(limit: number): WorkTodosState {
  const [state, setState] = React.useState<WorkTodosState>(() => lastWorkTodos);
  React.useEffect(() => {
    let alive = true;
    let running = false;
    let again = false;
    const load = async () => {
      if (document.visibilityState === 'hidden') return;
      if (running) { again = true; return; }
      running = true;
      try {
        do {
          again = false;
          const result = await fetchWorkBrainTodos(limit);
          lastWorkTodos = result.ok ? { status: 'ready', total: result.total, todos: result.todos } : { status: 'unavailable' };
          if (alive) setState(lastWorkTodos);
        } while (again && alive);
      } finally {
        running = false;
      }
    };
    const reload = () => { void load(); };
    reload();
    const timer = window.setInterval(reload, WORK_TODOS_REFRESH_MS);
    document.addEventListener('visibilitychange', reload);
    window.addEventListener(WORK_BRAIN_CHANGED_EVENT, reload);
    window.addEventListener(WORK_BRAIN_CLOSED_EVENT, reload);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', reload);
      window.removeEventListener(WORK_BRAIN_CHANGED_EVENT, reload);
      window.removeEventListener(WORK_BRAIN_CLOSED_EVENT, reload);
    };
  }, [limit]);
  return state;
}

const shortDate = (ymd: string) => {
  const date = new Date(`${ymd}T12:00:00`);
  return Number.isNaN(date.getTime()) ? ymd : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

const workTodoDetail = (todo: WorkBrainTodo) => [
  todo.owner,
  todo.overdue ? `Overdue since ${shortDate(todo.due)}` : todo.due ? `Due ${shortDate(todo.due)}` : 'No due date',
].filter(Boolean).join(' · ');

const TodoSection: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => {
  const id = React.useId();
  return (
    <div role="group" aria-labelledby={id}>
      <h4 id={id} className="jx-section-label mb-2 px-1">{title}</h4>
      <div className="space-y-2">{children}</div>
    </div>
  );
};

const MoreLine: React.FC<{ count: number; where: string; onClick: () => void }> = ({ count, where, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="jx-caption block w-full rounded-[6px] px-1 py-0.5 text-left font-medium transition hover:opacity-80"
    style={{ color: 'var(--jx-accent)' }}
  >
    +{count} more in {where}
  </button>
);

const TodoTile: React.FC<{ title: string; detail: string; overdue?: boolean; onClick: () => void }> = ({ title, detail, overdue = false, onClick }) => (
  <button type="button" onClick={onClick} className="jx-tile flex gap-3 px-3.5 py-3">
    <span
      className="mt-0.5 h-[18px] w-[18px] shrink-0 rounded-full"
      style={{ border: `1.5px solid ${overdue ? 'var(--jx-orange)' : 'var(--jx-label-tertiary)'}` }}
      aria-hidden="true"
    />
    <span className="min-w-0">
      <span className="block truncate text-[14px] font-semibold">{title}</span>
      <span className="jx-caption block truncate" style={overdue ? { color: 'var(--jx-orange)' } : undefined}>{detail}</span>
    </span>
  </button>
);

const HomeTodosCard: React.FC<{ priorityItems: (TodoItem | ReminderItem)[]; onOpenTasks: () => void }> = ({ priorityItems, onOpenTasks }) => {
  const work = useWorkBrainTodos(WORK_LIMIT);
  const priority = priorityItems.slice(0, PRIORITY_LIMIT);
  const morePriority = priorityItems.length - priority.length;
  const moreWork = work.status === 'ready' ? work.total - work.todos.length : 0;
  const openWorkTodos = () => { void controlWorkBrain({ do: 'show', target: 'todos' }); };
  return (
    <PanelFrame label="To-dos">
      <CardHeader title="To-dos" subtitle="Open tasks, reminders and work to-dos" />
      <div className="space-y-4 px-4 pb-4 pt-2">
        <TodoSection title="Priority">
          {priority.map(item => (
            <TodoTile key={item.id} title={item.title} detail={item.dueDate || 'No due date'} onClick={onOpenTasks} />
          ))}
          {!priority.length && <EmptyLine text="No open tasks or reminders." />}
          {morePriority > 0 && <MoreLine count={morePriority} where="Tasks" onClick={onOpenTasks} />}
        </TodoSection>
        <TodoSection title="Work">
          {work.status === 'loading' && <EmptyLine text="Checking the Work Brain…" />}
          {work.status === 'unavailable' && <EmptyLine text="Work Brain to-dos aren’t available right now." />}
          {work.status === 'ready' && work.todos.map((todo, index) => (
            <TodoTile key={`${index}-${todo.text}`} title={todo.text} detail={workTodoDetail(todo)} overdue={todo.overdue} onClick={openWorkTodos} />
          ))}
          {work.status === 'ready' && !work.todos.length && <EmptyLine text="No open work to-dos." />}
          {moreWork > 0 && <MoreLine count={moreWork} where="Work Brain" onClick={openWorkTodos} />}
        </TodoSection>
      </div>
    </PanelFrame>
  );
};

const SegmentedControls: React.FC<{ label: string; controls: (DashboardControl | DashboardModeControl)[] }> = ({ label, controls }) => (
  <div>
    <div className="mb-2"><FieldLabel>{label}</FieldLabel></div>
    <div className="jx-segmented" role="group" aria-label={label}>
      {controls.map(control => (
        <button
          key={control.id}
          type="button"
          onClick={control.onClick}
          title={control.title}
          aria-pressed={Boolean(control.active)}
          className="jx-segment"
        >
          {control.label}
        </button>
      ))}
    </div>
  </div>
);

const DockPill: React.FC<{ control: DashboardControl; collapseLabel?: boolean }> = ({ control, collapseLabel = false }) => (
  <button
    type="button"
    onClick={control.onClick}
    disabled={control.disabled}
    title={control.title}
    aria-pressed={typeof control.active === 'boolean' ? control.active : undefined}
    data-active={control.active ? 'true' : undefined}
    style={toneStyle(control.tone)}
    className="jx-pill"
  >
    <span className="jx-pill-icon"><ControlIcon id={control.id} /></span>
    <span className={collapseLabel ? 'sr-only xl:not-sr-only' : ''}>{control.label}</span>
  </button>
);

const TRANSCRIPT_PANEL_STORAGE_KEY = 'jasper.dashboardTranscriptPanel';

const DOCK_EYE_STATE: Record<JarvisOrbActivity, RealisticEyeState> = {
  sleeping: 'sleeping', listening: 'listening', thinking: 'thinking', working: 'working', speaking: 'speaking', error: 'error', confused: 'confused',
};

export const JasperDashboardShell: React.FC<JasperDashboardShellProps> = ({
  view,
  onViewChange,
  events,
  todos,
  reminders,
  logs,
  panels,
  visualData,
  voiceNotice,
  connectionState,
  voiceDockStateLabel,
  voiceDockConnectionLabel,
  voiceProviderLabel,
  selectedVoiceLabel,
  selectedVoiceProfileId,
  selectedVoiceProfileLabel,
  selectedVoice,
  voiceProfileOptions,
  voiceOptions,
  providerControls,
  aiRuntimeControls,
  terminalControls,
  assistantControls,
  gestureControlPanel,
  providerSetupPanel,
  aiModelsPanel,
  macControlPanel,
  connectorsPanel,
  cleanInstallEvidencePanel,
  adminControlsPanel,
  offboardingPanel,
  imageSize,
  isVisionActive,
  isWakeListening,
  isInputMuted,
  isProcessing,
  isMorningResetting,
  hasRecentScreenFrame,
  screenFrameAgeSeconds,
  lastVisionFrame,
  lastScreenFrame,
  callAssistActive,
  meetingRecorderStatus,
  appTheme,
  audioLevel,
  orbActivity,
  orbWakePulse,
  onOrbPrimaryAction,
  onSubmitTextCommand,
  onOpenSetup,
  setupComplete = false,
  onVoiceProfileChange,
  onVoiceModuleChange,
  onImageSizeChange,
}) => {
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  const [commandText, setCommandText] = React.useState('');
  const [dockExpanded, setDockExpanded] = React.useState(false);
  const [workBrainDashError, setWorkBrainDashError] = React.useState('');

  const handleOpenWorkBrainDashboard = React.useCallback(async () => {
    setWorkBrainDashError('');
    const result = await controlWorkBrain({ do: 'show', target: 'dashboard' });
    if (!result.ok && result.code !== 'closed') {
      setWorkBrainDashError('Could not open the Work Brain Dashboard directly. Try again or open the 3D map.');
    }
  }, []);
  // Recorder and call transcripts are opt-in on the Display view. Hidden until
  // asked for, so the viewport gets the room by default.
  const [transcriptsOpen, setTranscriptsOpen] = React.useState(() => {
    try { return window.localStorage.getItem(TRANSCRIPT_PANEL_STORAGE_KEY) === 'true'; } catch { return false; }
  });
  const toggleTranscripts = React.useCallback(() => {
    setTranscriptsOpen(open => {
      const next = !open;
      try { window.localStorage.setItem(TRANSCRIPT_PANEL_STORAGE_KEY, String(next)); } catch { /* best effort */ }
      return next;
    });
  }, []);
  const { requestedDashboardView, requestSeq, consumeDashboardRequest } = useSemiHeadlessMode();
  const handledOverlayRequest = React.useRef(-1);
  React.useEffect(() => {
    if (requestedDashboardView === 'memory' && handledOverlayRequest.current !== requestSeq) {
      handledOverlayRequest.current = requestSeq;
      if (view !== 'memory') onViewChange('memory');
      consumeDashboardRequest(requestSeq);
    }
  }, [requestedDashboardView, requestSeq, view, onViewChange, consumeDashboardRequest]);
  const meta = VIEW_META[view];
  const inSettings = isSettingsView(view);
  // Settings sections light up the one Settings link in the sidebar.
  const activeNavId: DashboardViewId = inSettings ? 'settings' : view;
  const viewGroupLabel = inSettings && view !== 'settings'
    ? 'Settings'
    : NAV_GROUPS.find(group => group.items.some(item => item.id === view))?.label || null;
  const openTodos = todos.filter(isOpenItem);
  const openReminders = reminders.filter(isOpenItem);
  const latestLog = logs.length ? logs[logs.length - 1] : null;
  const allNavItems = NAV_GROUPS.flatMap(group => group.items);
  const query = commandText.trim().toLowerCase();
  const matchedView = query && !builtInCapabilityAnswer(query) ? findSearchableView(query) : null;

  const submitCommand = (event: React.FormEvent) => {
    event.preventDefault();
    if (matchedView) {
      onViewChange(matchedView.id);
      setCommandText('');
      return;
    }
    // Anything that is not a navigation shortcut goes to Jasper as a text
    // command instead of being silently dropped.
    const command = commandText.trim();
    if (command && onSubmitTextCommand) {
      onSubmitTextCommand(command);
      setCommandText('');
    }
  };

  const providerConnected = connectionState === ConnectionState.CONNECTED;
  const voiceStateTone = providerConnected ? 'var(--jx-green)' : isWakeListening ? 'var(--jx-accent)' : 'var(--jx-label-tertiary)';
  // Waiting for "Hey Jasper" is listening, not sleeping: the eye stays open,
  // as it does in Orb mode, instead of the half-closed sleeping eye.
  const eyeActivity: JarvisOrbActivity = orbActivity === 'sleeping' && isWakeListening ? 'listening' : orbActivity;

  const NavContent = (
    <>
      <div className="flex h-14 shrink-0 items-center gap-2.5 px-5">
        <div className="grid h-8 w-8 place-items-center rounded-[9px]" style={{ background: 'var(--jx-accent-soft)', color: 'var(--jx-accent)' }}>
          <JasperBrandMark />
        </div>
        <div className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.01em]">Jasper</div>
      </div>
      <nav className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-1" aria-label="Dashboard sections">
        {NAV_GROUPS.map(group => {
          const items = (
            <div className="space-y-0.5">
              {group.items.map(item => {
                const active = item.id === activeNavId;
                const badge =
                  item.id === 'tasks'
                    ? openTodos.length + openReminders.length
                    : item.id === 'calendar'
                      ? events.length
                      : item.id === 'activity'
                        ? logs.length
                        : null;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.description}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => {
                      onViewChange(item.id);
                      setSidebarOpen(false);
                    }}
                    className="jx-nav-item"
                  >
                    <span className="jx-nav-icon">
                      <DashboardNavIcon id={item.id} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.label}</span>
                    {badge ? <span className="jx-nav-count">{badge}</span> : null}
                  </button>
                );
              })}
            </div>
          );

          if (group.collapsible) {
            const containsActive = group.items.some(item => item.id === activeNavId);
            return (
              <details key={group.label} className="group mb-4" open={containsActive}>
                <summary className="jx-group-label mb-1 flex cursor-pointer list-none items-center justify-between rounded-[6px] py-1 transition hover:text-[color:var(--jx-label-secondary)]">
                  <span>{group.label}</span>
                  <svg viewBox="0 0 24 24" className="h-3.5 w-3.5 transition-transform group-open:rotate-90" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
                </summary>
                {items}
              </details>
            );
          }

          return (
            <div key={group.label} className="mb-4">
              <div className="jx-group-label mb-1 py-1">{group.label}</div>
              {items}
            </div>
          );
        })}
      </nav>
      <div className="p-3" style={{ borderTop: '0.5px solid var(--jx-separator)' }}>
        <button
          type="button"
          onClick={() => onViewChange('voice')}
          className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left transition hover:bg-[var(--jx-fill)]"
        >
          <span className="jx-dot" style={{ background: voiceStateTone }} aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-semibold">{voiceDockStateLabel}</span>
            <span className="jx-caption block truncate">{voiceProviderLabel}</span>
          </span>
        </button>
      </div>
    </>
  );

  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const heroStatusLine = `${
    providerConnected ? 'Connected and listening' : isWakeListening ? "Listening for 'Hey Jasper'" : 'Standing by'
  } · ${voiceProviderLabel}`;
  const priorityItems = [...openTodos, ...openReminders];
  const wakeControl = assistantControls.find(control => /wake|hands/i.test(`${control.id} ${control.label}`)) || null;
  const orbControl = assistantControls.find(control => control.id === 'orb') || null;
  const primaryDockControls = PRIMARY_DOCK_CONTROL_IDS
    .map(id => assistantControls.find(control => control.id === id))
    .filter((control): control is DashboardControl => Boolean(control));
  const secondaryDockControls = assistantControls.filter(control => !PRIMARY_DOCK_CONTROL_IDS.includes(control.id));
  const headerStatus = providerConnected ? 'Online' : isWakeListening ? 'Hands-free on' : 'Standing by';

  const dockDetails = (
    <div className="jx-caption flex flex-wrap items-center gap-x-4 gap-y-1">
      <span>Provider: {voiceProviderLabel}</span>
      <span>Voice: {selectedVoiceLabel}</span>
      <span>Profile: {selectedVoiceProfileLabel}</span>
      <span>Image size: {imageSize}</span>
      <span>Screen: {hasRecentScreenFrame ? `shared ${screenFrameAgeSeconds}s ago` : 'idle'}</span>
      <span>Camera: {isVisionActive ? 'live' : 'off'}</span>
      <span>Call assist: {callAssistActive ? 'active' : 'idle'}</span>
      <span>Recorder: {meetingRecorderStatus}</span>
    </div>
  );

  const renderOverview = () => (
    <div className="grid gap-5">
      <PanelFrame>
        <div className="flex flex-col items-center gap-4 px-5 py-5 text-center md:flex-row md:justify-between md:px-6 md:py-5 md:text-left">
          <div className="flex flex-col items-center gap-4 md:flex-row md:gap-5">
            <div className="flex shrink-0 justify-center scale-[0.72] transition hover:scale-[0.76]">
              <JarvisOrb
                isActive={providerConnected}
                isProcessing={isProcessing}
                mode={appTheme}
                audioLevel={audioLevel}
                activity={eyeActivity}
                wakePulse={orbWakePulse}
                onActivate={onOrbPrimaryAction}
              />
            </div>
            <div className="min-w-0">
              <h2 className="jx-large-title">{greeting}</h2>
              <p className="jx-body jx-secondary mt-1 max-w-2xl">{heroStatusLine}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-center gap-2.5 md:justify-end">
            {!setupComplete && onOpenSetup ? (
              <button type="button" onClick={onOpenSetup} className="jx-button" style={heroButtonStyle}>
                Finish setup
              </button>
            ) : (
              <button type="button" onClick={onOrbPrimaryAction} className="jx-button" style={heroButtonStyle}>
                Talk to Jasper
              </button>
            )}
          </div>
        </div>
      </PanelFrame>

      <div className="grid gap-5 lg:grid-cols-2">
        <PanelFrame className="flex flex-col justify-between">
          <div>
            <CardHeader
              title="Work Brain Dashboard"
              subtitle="To-dos, today’s meetings, project health, decisions, and risks"
              action={(
                <span
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-[8px] text-white"
                  style={{ background: 'var(--jx-accent)' }}
                  aria-hidden="true"
                >
                  <DashboardNavIcon id="overview" />
                </span>
              )}
            />
            <div className="px-5 pb-4 pt-2">
              <p className="jx-caption text-[13px] leading-[1.45]">
                Jump straight to your flat Work Brain Dashboard to tick off tasks, review meeting briefs, and check open risks—or open the 3D map.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span className="jx-caption">Jasper shortcuts:</span>
                <button
                  type="button"
                  onClick={() => onViewChange('calendar')}
                  className="jx-chip jx-chip-md transition hover:opacity-80"
                >
                  Calendar · {countLabel(events.length, 'event', 'events', 'none')}
                </button>
                <button
                  type="button"
                  onClick={() => onViewChange('tasks')}
                  className="jx-chip jx-chip-md transition hover:opacity-80"
                >
                  Jasper Tasks · {countLabel(openTodos.length + openReminders.length, 'open', 'open', 'none')}
                </button>
                <button
                  type="button"
                  onClick={() => onViewChange('inbox')}
                  className="jx-chip jx-chip-md transition hover:opacity-80"
                >
                  Inbox
                </button>
              </div>
              {workBrainDashError && (
                <div
                  role="alert"
                  className="jx-caption mt-3 rounded-[8px] px-3 py-1.5"
                  style={{ background: 'color-mix(in srgb, var(--jx-orange) 14%, transparent)', color: 'var(--jx-label)' }}
                >
                  {workBrainDashError}
                </div>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 border-t-[0.5px] border-[color:var(--jx-separator)] px-5 py-3.5">
            <button
              type="button"
              onClick={() => { void handleOpenWorkBrainDashboard(); }}
              className="jx-button"
            >
              Open Dashboard
            </button>
            <button
              type="button"
              onClick={() => openWorkBrain()}
              className="jx-button jx-button-secondary"
            >
              3D Work Brain map
            </button>
          </div>
        </PanelFrame>

        <TodayHeadlinesCard />
      </div>

      <ConnectorChipRow onOpenConnections={() => onViewChange('connectors')} />

      <GenerativeWidgetBoard hide={isWorkBrainTodoWidget} />

      <div className="grid items-start gap-5 empty:hidden md:grid-cols-2">
        <JasperBrowserCard />
        <HelperAgentsCard />
      </div>

      {/* Top-aligned: the To-dos card is taller than its neighbours. */}
      <div className="grid items-start gap-5 md:grid-cols-3">
        <PanelFrame>
          <CardHeader title="Up next" subtitle="Your next two events" />
          <div className="space-y-2 px-4 pb-4 pt-2">
            {events.slice(0, 2).map(event => (
              <button key={event.id} type="button" onClick={() => onViewChange('calendar')} className="jx-tile flex gap-3 px-3.5 py-3">
                <span className="mt-1 h-full w-1 shrink-0 self-stretch rounded-full" style={{ background: 'var(--jx-accent)' }} aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-semibold">{event.title}</span>
                  <span className="jx-caption block truncate">{formatEventTime(event)}</span>
                </span>
              </button>
            ))}
            {!events.length && <EmptyLine text="No events coming up." />}
          </div>
        </PanelFrame>

        <HomeTodosCard priorityItems={priorityItems} onOpenTasks={() => onViewChange('tasks')} />

        <PanelFrame>
          <CardHeader title="System" subtitle="Voice, listening, and inputs" />
          <div className="flex flex-wrap gap-2 px-5 pb-5 pt-2">
            <Badge status={providerConnected ? 'ready' : 'off'}>{voiceProviderLabel}</Badge>
            <Badge status={isWakeListening ? 'ready' : 'off'}>{isWakeListening ? 'Hands-free on' : 'Hands-free off'}</Badge>
            <Badge status={isInputMuted ? 'attention' : 'ready'}>{isInputMuted ? 'Mic muted' : 'Mic open'}</Badge>
            <Badge status={isVisionActive ? 'ready' : 'off'}>{isVisionActive ? 'Camera live' : 'Camera off'}</Badge>
            <Badge status={hasRecentScreenFrame ? 'ready' : 'off'}>{hasRecentScreenFrame ? 'Screen shared' : 'Screen idle'}</Badge>
            <Badge status={isProcessing ? 'attention' : 'ready'}>{isProcessing ? 'Thinking' : visualLabel(visualData)}</Badge>
          </div>
        </PanelFrame>
      </div>

      <button
        type="button"
        onClick={() => onViewChange('activity')}
        title="Open the full activity log"
        className="jx-card flex w-full items-center gap-3 overflow-hidden px-5 py-3.5 text-left transition hover:bg-[var(--jx-fill)]"
      >
        <span className="jx-nav-icon" aria-hidden="true"><DashboardNavIcon id="activity" /></span>
        <span className="shrink-0 text-[13px] font-semibold">Activity</span>
        <span className="jx-mono jx-secondary min-w-0 flex-1 truncate">
          {latestLog ? `${latestLog.timestamp} · ${latestLog.source}: ${latestLog.message}` : 'No log entries yet.'}
        </span>
        <span className="shrink-0 text-[13px] font-medium" style={{ color: 'var(--jx-accent)' }}>View all</span>
      </button>
    </div>
  );

  const renderCapabilityPage = (capability: CapabilityViewId, extras: { leadPanel?: React.ReactNode; hideSharedPanels?: boolean } = {}) => (
    <CapabilityControlCenter
      activeCapability={capability}
      providerControls={providerControls}
      aiRuntimeControls={aiRuntimeControls}
      terminalControls={terminalControls}
      assistantControls={assistantControls}
      voiceProfileOptions={voiceProfileOptions}
      voiceOptions={voiceOptions}
      selectedVoiceProfileId={selectedVoiceProfileId}
      selectedVoiceProfileLabel={selectedVoiceProfileLabel}
      selectedVoice={selectedVoice}
      selectedVoiceLabel={selectedVoiceLabel}
      voiceProviderLabel={voiceProviderLabel}
      imageSize={imageSize}
      isVisionActive={isVisionActive}
      lastVisionFrame={lastVisionFrame}
      lastScreenFrame={lastScreenFrame}
      visualLabel={visualLabel(visualData)}
      providerSetupPanel={extras.hideSharedPanels ? undefined : providerSetupPanel}
      adminControlsPanel={extras.hideSharedPanels ? undefined : adminControlsPanel}
      productExpansionPanel={panels.productExpansion}
      agentOpsPanel={panels.agentOps}
      terminalPanel={panels.terminal}
      visionPanel={panels.vision}
      cleanInstallEvidencePanel={cleanInstallEvidencePanel}
      offboardingPanel={offboardingPanel}
      leadPanel={extras.leadPanel}
      onVoiceProfileChange={onVoiceProfileChange}
      onVoiceModuleChange={onVoiceModuleChange}
      onImageSizeChange={onImageSizeChange}
    />
  );

  // Each panel has one home. The panels that used to be reachable only from
  // the hidden Settings page (AI Models, Connectors & plugins, Mac Control) now
  // sit inside the section people would look for them in.
  const renderSettingsSection = (section: SettingsSectionId) => {
    if (section === 'brain') {
      return (
        <div className="space-y-5">
          {renderCapabilityPage('brain')}
          {aiModelsPanel}
        </div>
      );
    }
    if (section === 'connectors') return renderCapabilityPage('connectors', { leadPanel: connectorsPanel });
    if (section === 'tools') return renderCapabilityPage('tools', { leadPanel: macControlPanel });
    // Model Access lives under AI & keys and Admin Controls under Privacy &
    // permissions, so Advanced no longer shows second copies of them.
    if (section === 'advanced') return renderCapabilityPage('advanced', { hideSharedPanels: true });
    return renderCapabilityPage(section);
  };

  const renderSettingsOverview = () => (
    <div className="space-y-5">
      <PanelFrame>
        <div className="px-6 py-6">
          <h2 className="jx-large-title">Settings</h2>
          <p className="jx-body jx-secondary mt-2">Everything that changes how Jasper works, in one place. Pick a section.</p>
        </div>
      </PanelFrame>
      <PersonalSettingsPanel />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {SETTINGS_SECTIONS.map(section => (
          <button
            key={section.id}
            type="button"
            onClick={() => onViewChange(section.id)}
            className="jx-card flex items-start gap-3 px-4 py-4 text-left transition hover:bg-[var(--jx-fill)]"
          >
            <span className="jx-nav-icon mt-0.5" aria-hidden="true"><DashboardNavIcon id={section.id} /></span>
            <span className="min-w-0">
              <span className="block text-[14px] font-semibold">{section.label}</span>
              <span className="jx-caption mt-0.5 block">{section.description}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );

  const renderSettings = () => {
    const activeSection = view === 'settings' ? null : (view as SettingsSectionId);
    return (
      <div className="grid gap-5 lg:grid-cols-[220px_minmax(0,1fr)]" data-testid="settings-home">
        <nav aria-label="Settings sections" className="jx-card self-start p-2">
          <div className="space-y-0.5">
            <button
              type="button"
              aria-current={activeSection === null ? 'page' : undefined}
              onClick={() => onViewChange('settings')}
              className="jx-nav-item"
            >
              <span className="jx-nav-icon"><DashboardNavIcon id="settings" /></span>
              <span className="min-w-0 flex-1 truncate">All settings</span>
            </button>
            {SETTINGS_SECTIONS.map(section => (
              <button
                key={section.id}
                type="button"
                title={section.description}
                aria-current={activeSection === section.id ? 'page' : undefined}
                onClick={() => onViewChange(section.id)}
                className="jx-nav-item"
              >
                <span className="jx-nav-icon"><DashboardNavIcon id={section.id} /></span>
                <span className="min-w-0 flex-1 truncate">{section.label}</span>
              </button>
            ))}
          </div>
        </nav>
        <div className="min-w-0">
          {activeSection ? renderSettingsSection(activeSection) : renderSettingsOverview()}
        </div>
      </div>
    );
  };

  const renderView = () => {
    if (view === 'overview') return renderOverview();
    if (isSettingsView(view)) return renderSettings();
    if (view === 'calendar') return <div className="min-h-[560px]">{panels.calendar}</div>;
    if (view === 'tasks') return <div className="min-h-[620px]">{panels.tasks}</div>;
    if (view === 'inbox') return <div className="min-h-[560px]">{panels.email}</div>;
    if (view === 'display') {
      // Toolbar first in tab order, then the transcript dock (left on wide
      // screens, below the viewport on narrow ones), then the viewport.
      return (
        <div className="grid gap-3">
          <div className="flex min-h-[56px] items-center justify-start">
            <button
              type="button"
              onClick={toggleTranscripts}
              aria-pressed={transcriptsOpen}
              aria-controls={transcriptsOpen ? 'display-transcript-dock' : undefined}
              className="jx-button jx-button-secondary"
            >
              {transcriptsOpen ? 'Hide transcripts' : 'Show transcripts'}
            </button>
          </div>
          <div
            className={`grid min-h-[620px] gap-5 ${transcriptsOpen ? 'xl:grid-cols-[320px_minmax(0,1fr)]' : ''}`}
          >
            {transcriptsOpen && (
              <div
                id="display-transcript-dock"
                data-testid="display-transcript-dock"
                role="region"
                aria-label="Transcripts"
                className="jx-dock-in order-last grid min-w-0 content-start gap-5 xl:order-first"
              >
                {panels.recorder}{panels.callAssist}
              </div>
            )}
            <div className="min-h-[620px] min-w-0" data-testid="display-viewport">{panels.visualDisplay}</div>
          </div>
        </div>
      );
    }
    if (view === 'vision') {
      return (
        <div className="grid min-h-[560px] gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
          <div>{panels.vision}</div>
          <PanelFrame className="p-6">
            <h3 className="jx-headline">Vision status</h3>
            <div className="jx-body jx-secondary mt-4 space-y-3">
              <div>Camera: {isVisionActive ? 'Live' : 'Offline'}</div>
              <div>Last camera frame: {lastVisionFrame ? `${lastVisionFrame.width}×${lastVisionFrame.height} ${lastVisionFrame.mode}` : 'None'}</div>
              <div>Last screen frame: {lastScreenFrame ? `${lastScreenFrame.width}×${lastScreenFrame.height} ${lastScreenFrame.label || 'monitor'}` : 'None'}</div>
            </div>
          </PanelFrame>
        </div>
      );
    }
    if (view === 'recorder') return <div className="min-h-[320px]">{panels.recorder}</div>;
    if (view === 'calls') return <div className="min-h-[360px]">{panels.callAssist}</div>;
    if (view === 'agents') return <div className="grid gap-5 xl:grid-cols-[380px_minmax(0,1fr)]"><div>{panels.agentOps}</div><div className="min-h-[520px]">{panels.terminal}</div></div>;
    if (view === 'expansion') return <div>{panels.productExpansion}</div>;
    if (view === 'activity') return <div className="min-h-[620px]">{panels.terminal}</div>;
    return renderOverview();
  };

  return (
    <div className="jasper-dashboard-shell jx jx-dash fixed inset-0 flex overflow-hidden">
      <aside className="jx-material jx-sidebar hidden w-[260px] shrink-0 lg:flex lg:flex-col">
        {NavContent}
      </aside>
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 bg-black/30 lg:hidden" onClick={() => setSidebarOpen(false)}>
          <aside className="jx-material jx-sidebar flex h-full w-[300px] flex-col" style={{ boxShadow: 'var(--jx-shadow-float)' }} onClick={event => event.stopPropagation()}>
            {NavContent}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="jx-material z-20 flex h-14 shrink-0 items-center gap-3 px-4 md:px-6" style={{ borderBottom: '0.5px solid var(--jx-separator)' }}>
          <div className="shrink-0 lg:hidden">
            <button type="button" onClick={() => setSidebarOpen(true)} className="jx-icon-button" aria-label="Open dashboard navigation">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
            </button>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-baseline gap-1.5">
              {inSettings && view !== 'settings' && viewGroupLabel && (
                <span className="jx-tertiary hidden shrink-0 text-[13px] font-medium sm:inline">{viewGroupLabel} ›</span>
              )}
              <span className="truncate text-[17px] font-semibold tracking-[-0.015em]">{meta.title}</span>
            </div>
            <div className="jx-caption truncate">{meta.subtitle}</div>
          </div>
          <form onSubmit={submitCommand} className="hidden min-w-[220px] max-w-md flex-1 items-center gap-2 rounded-[8px] px-2.5 md:flex" style={{ background: 'var(--jx-fill)', minHeight: 32 }}>
            <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true" style={{ color: 'var(--jx-label-tertiary)' }}><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z" /><path d="m16 16 4 4" /></svg>
            <input
              value={commandText}
              onChange={event => setCommandText(event.target.value)}
              placeholder="Go to a section or ask Jasper"
              aria-label="Go to a section or ask Jasper"
              className="min-w-0 flex-1 bg-transparent py-1.5 text-[13px] outline-none placeholder:text-[color:var(--jx-label-tertiary)]"
            />
            {matchedView && <span className="jx-chip jx-chip-blue jx-chip-md">{matchedView.label}</span>}
          </form>
          <div className="hidden items-center gap-1.5 xl:flex" role="group" aria-label="Today at a glance">
            <span className="jx-chip jx-chip-md">{countLabel(events.length, 'event', 'events', 'No events')}</span>
            <span className="jx-chip jx-chip-md">{countLabel(openTodos.length, 'task', 'tasks', 'No tasks')}</span>
            <span className={`jx-chip jx-chip-md ${providerConnected ? 'jx-chip-green' : isWakeListening ? 'jx-chip-blue' : ''}`}>{headerStatus}</span>
          </div>
          {onOpenSetup && (
            <button
              type="button"
              onClick={onOpenSetup}
              className="jx-pill shrink-0"
              title={setupComplete ? 'Open Jasper setup status' : 'Finish Jasper setup'}
            >
              <span className="jx-dot" style={{ background: setupComplete ? 'var(--jx-green)' : 'var(--jx-accent)' }} aria-hidden="true" />
              Setup
            </button>
          )}
          <button
            type="button"
            onClick={() => openWorkBrain()}
            className="jx-pill shrink-0"
            title="Open your Work Brain: the 3D map of your people, projects and tools"
          >
            Work Brain
          </button>
          {orbControl && (
            <button
              type="button"
              onClick={orbControl.onClick}
              disabled={orbControl.disabled}
              className="jx-pill shrink-0"
              title="Switch to Orb mode: the full-screen Jasper orb (✕ or Esc to come back)"
            >
              <span className="jx-pill-icon"><ControlIcon id="orb" /></span>
              <span className="sr-only sm:not-sr-only">Orb mode</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => openCommandBar()}
            className="jx-button shrink-0"
            title="Ask Jasper or control your Mac (⌘J)"
          >
            <span aria-hidden="true">✦</span>
            Ask Jasper
            <kbd className="hidden rounded-[5px] bg-white/20 px-1.5 py-0.5 text-[12px] font-medium sm:inline">⌘J</kbd>
          </button>
        </header>
        <div className="jx-material flex gap-1.5 overflow-x-auto px-4 py-2 lg:hidden" style={{ borderBottom: '0.5px solid var(--jx-separator)' }}>
          {allNavItems.map(item => (
            <button
              key={item.id}
              type="button"
              title={item.description}
              aria-current={item.id === activeNavId ? 'page' : undefined}
              onClick={() => onViewChange(item.id)}
              className="jx-nav-item shrink-0"
              style={{ width: 'auto' }}
            >
              <span className="jx-nav-icon"><DashboardNavIcon id={item.id} /></span>
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        <main className="custom-scrollbar min-h-0 flex-1 overflow-y-auto px-4 pb-[120px] pt-5 md:px-8 md:pt-6">
          {voiceNotice}
          {renderView()}
        </main>
        <footer
          className="jx-material fixed bottom-0 left-0 right-0 z-30 lg:left-[260px]"
          style={{ borderTop: '0.5px solid var(--jx-separator)', boxShadow: '0 -8px 32px rgba(0, 0, 0, 0.08)' }}
          aria-label="Voice controls"
        >
          <div
            id="jasper-voice-dock-more"
            className={`custom-scrollbar max-h-[50vh] overflow-y-auto px-4 pb-1 pt-4 md:px-6 ${dockExpanded ? '' : 'hidden'}`}
            style={{ borderBottom: '0.5px solid var(--jx-separator)' }}
          >
            <div className="mb-3 flex flex-wrap gap-2">
              {primaryDockControls.filter(control => control !== wakeControl).map(control => (
                <div key={control.id} className="md:hidden"><DockPill control={control} /></div>
              ))}
              {secondaryDockControls.map(control => <DockPill key={control.id} control={control} />)}
            </div>
            <div className="mb-3">{dockDetails}</div>
            {gestureControlPanel && (
              <div className="mb-3 hidden md:block">
                {gestureControlPanel}
              </div>
            )}
          </div>
          <div className="flex min-w-0 items-center gap-3 px-4 py-2.5 md:px-6">
            <button
              type="button"
              onClick={onOrbPrimaryAction}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white transition active:scale-95 md:hidden"
              style={{ background: 'var(--jx-accent)' }}
              aria-label={connectionState === ConnectionState.DISCONNECTED ? 'Start Jasper voice' : 'Disconnect Jasper voice'}
            >
              <ControlIcon id="mic" />
            </button>
            <button
              type="button"
              onClick={onOrbPrimaryAction}
              tabIndex={-1}
              aria-hidden="true"
              className="hidden h-12 w-16 shrink-0 overflow-hidden rounded-full transition active:scale-95 md:block"
              title="Talk to Jasper"
            >
              <RealisticEyeCSS state={DOCK_EYE_STATE[eyeActivity]} voice={Math.min(1, audioLevel * 2.2)} glow={false} className="h-full w-full" />
            </button>
            <section className="min-w-0 flex-1 md:flex-none md:max-w-[280px]" title={voiceDockConnectionLabel}>
              <div className="jx-caption truncate">Jasper voice</div>
              <div className="flex min-w-0 items-center gap-2">
                <span className="jx-dot" style={{ background: voiceStateTone }} aria-hidden="true" />
                <span className="truncate text-[15px] font-semibold tracking-[-0.01em]">{voiceDockStateLabel}</span>
                {isInputMuted && <span className="jx-chip jx-chip-orange jx-chip-md shrink-0">Mic muted</span>}
                {isMorningResetting && <span className="jx-chip jx-chip-orange jx-chip-md shrink-0">Resetting</span>}
              </div>
              <div className="jx-caption hidden truncate lg:block">{voiceDockConnectionLabel}</div>
            </section>
            <div className="hidden min-w-0 flex-1 items-center justify-end gap-2 md:flex">
              {primaryDockControls.map(control => <DockPill key={control.id} control={control} collapseLabel />)}
            </div>
            {wakeControl && (
              <div className="shrink-0 md:hidden">
                <DockPill control={wakeControl} />
              </div>
            )}
            <button
              type="button"
              onClick={() => setDockExpanded(value => !value)}
              aria-expanded={dockExpanded}
              aria-controls="jasper-voice-dock-more"
              title={dockExpanded ? 'Hide more voice controls' : 'Show more voice controls'}
              className="jx-pill shrink-0"
            >
              <span>More</span>
              <svg viewBox="0 0 24 24" className={`h-3.5 w-3.5 transition-transform ${dockExpanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m6 15 6-6 6 6" />
              </svg>
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
};
