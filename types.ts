
import type { YouTubeViewportData } from './utils/youtube';

export interface CalendarEvent {
  id: string;
  title: string;
  date: string;
  time: string;
  type: 'meeting' | 'reminder' | 'personal';
  source?: 'google' | 'macos' | string;
  calendarId?: string;
  calendarName?: string;
  startTimeMs?: number;
  endTimeMs?: number;
  isAllDay?: boolean;
}

export interface SystemLog {
  id: string;
  timestamp: string;
  message: string;
  source: 'SYSTEM' | 'JARVIS' | 'USER' | 'TOOL';
}

export interface TodoItem {
  id: string;
  title: string;
  priority: number;
  dueDate?: string;
  status: 'open' | 'complete' | string;
  source?: string;
  notes?: string;
  createdAt?: string;
  completedAt?: string;
}

export interface ReminderItem {
  id: string;
  title: string;
  dueDate?: string;
  status: 'open' | 'notified' | 'complete' | 'notification_failed' | string;
  source?: string;
  notes?: string;
  createdAt?: string;
  firedAt?: string;
}

export interface MeetingActionItem {
  title: string;
  priority?: number;
  dueDate?: string;
  notes?: string;
}

export type MeetingRecorderStatus = 'idle' | 'recording' | 'paused' | 'processing';

export type CallAssistStatus = 'idle' | 'listening' | 'thinking' | 'speaking' | 'error';

export interface VisionFrameMeta {
  capturedAt: string;
  width: number;
  height: number;
  quality: number;
  mode: 'general' | 'ocr' | 'detail';
  source?: 'camera' | 'screen';
  displayCount?: number;
  label?: string;
}

export type PermissionPolicy = 'disabled' | 'askEveryTime' | 'allowWhenUserInitiated';

export interface ConnectorRegistryEntry {
  id: string;
  name: string;
  category: string;
  status: string;
  configured: boolean | 'browser-managed';
  readActions: string[];
  writeActions: string[];
  riskLevel: 'low' | 'medium' | 'high' | string;
  requiresConfirmation: boolean;
  setupHint: string;
  actionPolicies?: Record<string, PermissionPolicy>;
  disabledActions?: string[];
  lastSuccessfulCheck?: string;
  // Set when the saved action permissions could not be read; policies are then unknown.
  permissionsUnreadable?: boolean;
  setupState?: 'ready' | 'needs-user-permission' | 'needs-configuration' | 'disabled' | string;
  setupSteps?: string[];
  revokeSteps?: string[];
  healthChecks?: string[];
  leavesMachine?: string[];
  commercialNote?: string;
  policySummary?: {
    totalActions: number;
    disabled: number;
    askEveryTime: number;
    allowWhenUserInitiated: number;
    disabledActions: string[];
    writeActionsRequiringConfirmation: string[];
  };
}

export interface VisionSession {
  id: string;
  visionSessionId: string;
  source: 'camera' | 'screen' | string;
  scope: string;
  scopeLabel: string;
  cadenceMs: number;
  expiresAt: string;
  analysisMode: 'general' | 'ocr' | 'detail' | string;
  userVisibleIndicator: boolean;
  status: 'active' | 'stopped' | 'expired' | string;
  startedAt: string;
  stoppedAt?: string;
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  description: string;
  triggerPhrases: string[];
  steps: any[];
  requiredConnectors: string[];
  riskLevel: 'low' | 'medium' | 'high' | string;
  createdAt: string;
  updatedAt: string;
}

export interface LifelogSession {
  id: string;
  sessionType: string;
  title: string;
  status: 'active' | 'complete' | string;
  startedAt: string;
  stoppedAt?: string;
  captureTypes: string[];
  events: any[];
  summary?: string;
  artifactPath?: string;
  sourceReferences?: string[];
  decisions?: string[];
  actionItems?: any[];
}

export interface ClosureItem {
  id: string;
  source: string;
  group: string;
  title: string;
  reason: string;
  proposedAction: { action: string; args?: Record<string, any>; label?: string };
  riskLevel: 'low' | 'medium' | 'high' | string;
  requiresConfirmation: boolean;
  dueAt?: string;
  status: 'suggested' | 'staged' | 'confirmed' | 'dismissed' | string;
  executedAction?: string;
  executedAt?: string;
  actionMessage?: string;
  lastError?: string;
}

export interface AuditEvent {
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  connectorId: string;
  riskLevel: 'low' | 'medium' | 'high' | string;
  confirmed: boolean;
  result: string;
  redactedSummary: string;
}

export interface MemoryVaultRecord {
  kind: string;
  id: string;
  type: string;
  title: string;
  content: string;
  category: string;
  source: string;
  tags: string[];
  importance: number | string;
  createdAt: string;
  updatedAt: string;
  archivedAt: string;
  path: string;
  sourcePath: string;
  relatedMemoryIds: string[];
  relatedMemories: any[];
  mirroredTo?: string[];
  mirroredToOB1: boolean;
  lastUsedAt?: string;
  provenance?: {
    source: string;
    sourcePath: string;
    path: string;
    createdAt: string;
    updatedAt: string;
    lastUsedAt: string;
    relatedCount: number;
    mirroredTo?: string[];
    mirroredToOB1: boolean;
  };
}

export interface MemoryStorageConfig {
  root: string;
  source: string;
  envOverride: boolean;
  isObsidianVault: boolean;
  configPath: string;
  switchModes: string[];
}

export interface MemoryConnectorSummary {
  id: string;
  name: string;
  type: string;
  builtIn: boolean;
  configured: boolean;
  enabled: boolean;
  mirrorEnabled: boolean;
  searchEnabled: boolean;
  syncMode: string;
  preset?: string;
  url?: string;
  setupHint?: string;
  hasAccessKey?: boolean;
}

export interface JasperCapabilityConnectorStatus {
  id: string;
  name: string;
  status: string;
  setupState: string;
  configured: boolean | 'browser-managed';
  riskLevel: 'low' | 'medium' | 'high' | string;
  score: number;
}

export interface JasperCapabilityStatus {
  id: string;
  name: string;
  category: string;
  description: string;
  status: string;
  ready: boolean;
  readinessScore: number;
  riskLevel: 'low' | 'medium' | 'high' | string;
  leavesMachine: boolean;
  setupHint: string;
  missing: string[];
  warnings: string[];
  connectors: JasperCapabilityConnectorStatus[];
}

export interface JasperProfileStatus {
  id: string;
  name: string;
  description: string;
  status: 'ready' | 'partial' | 'needs-setup' | 'blocked' | string;
  readinessScore: number;
  readyCount: number;
  totalCount: number;
  externalCapabilityCount: number;
  disabledCount: number;
  missing: string[];
  recommendedNextStep: string;
  capabilities: Pick<JasperCapabilityStatus, 'id' | 'name' | 'category' | 'status' | 'readinessScore' | 'riskLevel' | 'leavesMachine'>[];
}

export interface JasperProfileSetupAction {
  label: string;
  action: string;
  args: Record<string, any>;
  requiresConfirmation: boolean;
  expectedResult: string;
}

export interface JasperProfileSetupStep {
  id: string;
  profileId: string;
  capabilityId: string;
  capabilityName: string;
  connectorId: string;
  connectorName: string;
  status: string;
  setupState: string;
  riskLevel: 'low' | 'medium' | 'high' | string;
  leavesMachine: boolean;
  setupSteps: string[];
  healthChecks: string[];
  leavesMachineNotes: string[];
  disabledActions: string[];
  readActions: string[];
  writeActions: string[];
  actionPolicies: Record<string, string>;
  localAction: JasperProfileSetupAction | null;
  canRunInJasper: boolean;
  recommendedAction: string;
}

export interface JasperProfileSetupGuide {
  profileId: string;
  profileName: string;
  status: string;
  readinessScore: number;
  nextStep: string;
  message: string;
  setupSteps: JasperProfileSetupStep[];
  riskSummary: {
    externalSetupItems: number;
    highRiskSetupItems: number;
    runnableSetupItems: number;
  };
  profile: JasperProfileStatus;
}

export enum ConnectionState {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING',
  CONNECTED = 'CONNECTED',
  ERROR = 'ERROR',
}

export interface AppConfig {
  theme: 'default' | 'critical' | 'minimal';
}

export type AutonomousJobStatus = 'idle' | 'queued' | 'running' | 'passed' | 'failed' | 'rolled_back';

export interface AutonomousJobSummary {
  ok: boolean;
  jobId?: string;
  action?: string;
  status: AutonomousJobStatus;
  summary: string;
  changedFiles: string[];
  checkResult?: string;
  rollbackAvailable: boolean;
  providerNotes?: string[];
  updatedAt?: string;
}

export interface DashboardSection {
  id: string;
  title: string;
  placement: 'left' | 'center' | 'right';
  widgetType: 'status' | 'metrics' | 'list' | 'note';
  dataSource: 'custom' | 'system' | 'tasks' | 'calendar' | 'autonomy';
  refreshSeconds: number;
  options: {
    summary: string;
    items: string[];
    tone: 'cyan' | 'emerald' | 'amber' | 'rose';
  };
  createdAt: string;
  updatedAt: string;
}

export enum ToolName {
  ADD_CALENDAR = 'addCalendarEvent',
  READ_CALENDAR = 'readCalendarEvents',
  COMPUTER_ACTION = 'computerAction',
  LIST_TODOS = 'listTodos',
  MEMORY_ACTION = 'memoryAction',
  MEETING_RECORDER = 'meetingRecorder',
  MORNING_BRIEFING = 'morningBriefing',
  STOP_MORNING_INTRO = 'stopMorningIntro',
  OPEN_APP = 'openApplication',
  CHANGE_THEME = 'changeTheme',
  SET_ORB_MODE = 'setOrbMode',
  CLEAR_MAIN_VIEWPORT = 'clearMainViewport',
  OPEN_MEMORY_MAP = 'openMemoryMap',
  PERFORM_SEARCH = 'performGoogleSearch',
  ENABLE_CAMERA = 'enableCamera',
  DISABLE_CAMERA = 'disableCamera',
  ANALYZE_CAMERA = 'analyzeCameraFrame',
  ANALYZE_SCREEN = 'analyzeScreenFrame',
  SLEEP = 'sleepJasper',
  SHOW_MAP_LOCATION = 'showMapLocation',
  UPDATE_HUD_DISPLAY = 'update_hud_display',
  OPEN_YOUTUBE = 'openYouTubeVideo',
  GENERATE_IMAGE = 'generateImage',
  CREATE_FILE = 'createFile',
  SAVE_ASSET = 'saveCurrentAsset',
  DASHBOARD = 'dashboard',
  MAC_CONTROL = 'macControl',
  USE_CONNECTOR = 'useConnector',
  WORK_BRAIN = 'workBrain',
  SHOW_WIDGET = 'showWidget',
  SUB_AGENT = 'subAgent',
  BROWSER = 'browser',
  FILES = 'files',
}

export type HudSegmentKey = 'map' | 'world_news' | 'us_markets' | 'local_weather';

export interface HudManifestSegment {
  type: 'iframe';
  url: string;
  title?: string;
}

export interface HudManifest {
  session: string;
  segments: Partial<Record<Exclude<HudSegmentKey, 'map'>, HudManifestSegment>>;
}

export type FloatingWidgetId = 'ai_news' | 'glass_display';

export interface FloatingWidgetLayout {
  id: FloatingWidgetId;
  visible: boolean;
  minimized: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HudHeadline {
  id: string;
  title: string;
  source: string;
  url: string;
  publishedAt?: string;
  summary?: string;
}

export interface HudHeadlinesResponse {
  ok: boolean;
  topic: 'ai' | string;
  refreshedAt: string;
  nextRefreshAt: string;
  stale?: boolean;
  stories: HudHeadline[];
  message?: string;
}

export type GestureMode = 'off' | 'in_app' | 'native';
export type GesturePointerPhase = 'idle' | 'hover' | 'grab' | 'lost';
export type GesturePointerEventType = 'move' | 'down' | 'up' | 'lost' | 'stop';
export type GestureCommandType = 'open_palm' | 'closed_fist' | 'thumb_up' | 'thumb_down' | 'victory';

export interface GestureState {
  mode: GestureMode;
  active: boolean;
  tracking: boolean;
  phase: GesturePointerPhase;
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
  landmarksTracked: number;
  isIndexExtended: boolean;
  isPinching: boolean;
  gestureLabel?: string;
  commandCandidate?: GestureCommandType | null;
  commandProgress?: number;
  lastCommand?: GestureCommandType | null;
  processingMs: number;
  p95ProcessingMs: number;
  updatedAt: string;
  message?: string;
}

export interface GesturePointerEvent {
  type: GesturePointerEventType;
  mode: GestureMode;
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
  phase: GesturePointerPhase;
  at: number;
}

export interface GestureCommandEvent {
  command: GestureCommandType;
  label: string;
  mode: GestureMode;
  confidence: number;
  x: number;
  y: number;
  normalizedX: number;
  normalizedY: number;
  at: number;
}

export interface VisualData {
  type: 'weather' | 'list' | 'searching' | 'none' | 'info' | 'image' | 'image_grid' | 'file_confirmation' | 'map' | 'memory_graph' | 'camera_inspection' | 'youtube';
  weather?: {
    location: string;
    temperature: string;
    condition: string;
    humidity?: string;
    humidityLabel?: string;
    wind?: string;
    updatedAt?: string;
  };
  results?: {
    title: string;
    link?: string;
    snippet: string;
  }[];
  info?: {
    title: string;
    description: string;
  };
  image?: {
    url: string;
    prompt: string;
  };
  images?: {
    url: string;
    caption: string;
    fit?: 'cover' | 'contain';
  }[];
  map?: {
    location: string;
    center: [number, number];
    zoom?: number;
    pitch?: number;
    bearing?: number;
    durationMs?: number;
    source?: string;
    statusLabel?: string;
  };
  memoryGraph?: {
    title: string;
    url: string;
  };
  youtube?: YouTubeViewportData;
  file?: {
    name: string;
    size: string;
    type: string;
  };
}
