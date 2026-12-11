import { redactUrlSecrets } from './security/urlRedaction.mjs';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTransactionQueue, isActiveRecord } from './storageTransactions.mjs';
import { OFFBOARDING_RECOVERY_ACTIONS, STAGED_CONFIRMATION_ACTIONS } from './security/actionSecurity.mjs';
import { createKillSwitchStore, requestsKillSwitchOff } from './security/killSwitchStore.mjs';
import { hostApprovalUnavailable } from './security/hostApproval.mjs';

import { guardExecution } from './security/executionContext.mjs';
const execFileAsync = guardExecution(promisify(execFile));

const PERMISSION_POLICIES = new Set(['disabled', 'askEveryTime', 'allowWhenUserInitiated']);
const ACTION_NAME_PATTERN = /^[a-z][a-z0-9_]{1,79}$/;
const MAX_PERMISSION_BATCH = 64;
const ACTIVE_SESSION_STATUSES = new Set(['active', 'recording', 'paused']);
const DEFAULT_VISION_TTL_MS = 15 * 60 * 1000;
const MAX_AUDIT_EVENTS = 500;
// An action added after the user chose a policy for its group has none of its
// own yet. Until it does, it takes the policy of the action it sits beside,
// so a group the user switched off stays off.
const INHERITED_POLICY_ACTIONS = new Map([['openai_web_search', 'openai_vision'], ['claude_web_search', 'ai_complete']]);

// Actions that still run while action-permissions.json cannot be read or
// validated, so the user can inspect, pause and recover Jasper: the offboarding
// recovery set, the read-only Connections views (they report permissions as
// unknown, never as defaults), and the two data-reset actions, whose handlers
// refuse to run without confirmed: true and a typed phrase. Every other action
// is blocked, whatever its risk level.
const UNREADABLE_PERMISSIONS_RECOVERY_ACTIONS = new Set([
  ...OFFBOARDING_RECOVERY_ACTIONS,
  'list_connectors',
  'list_connector_manifests',
  'reset_local_data',
  'permanently_delete_local_data',
]);

// Local write actions the user chose to run straight away (opening an app or
// a website). They stay listed as write actions, so Connections can still set
// them to askEveryTime or disabled.
const RUN_WITHOUT_ASKING_ACTIONS = new Set(['open_app', 'open_url']);

const WRITE_ACTIONS = new Set([
  'delete_memory_record',
  'export_memory_records',
  'delete_lifelog_session',
  'export_lifelog_session',
  'confirm_closure_action',
  'send_message',
  'teams_send_staged_reply',
  'start_call',
  'create_macos_calendar_event',
  'wave_api_update_session',
  'wave_api_update_action_items',
  'wave_api_create_folder',
  'wave_api_add_session_to_folder',
  'wave_api_remove_session_from_folder',
  'wave_api_ack_events',
  'wave_api_create_webhook',
  'wave_api_update_webhook',
  'wave_api_delete_webhook',
  'wave_api_rotate_webhook_secret',
  'wave_api_test_webhook',
  'set_thermostat_temperature',
  'confirm_email_action',
  'ingest_wave_session',
  'sync_wave_sessions',
  'create_doc',
  'update_doc',
  'export_docx',
  'write_file',
  'create_mobile_pairing_code',
  'approve_staged_action',
  'heal_jasper_failure',
  'reset_local_data',
  'permanently_delete_local_data',
  'cancel_local_data_deletion',
  'set_memory_storage_root',
  'add_memory_connector',
  'update_memory_connector',
  'remove_memory_connector',
]);

const SENSITIVE_ARG_KEYS = new Set([
  'apiKey',
  'api_key',
  'accessKey',
  'access_key',
  'apiSecret',
  'accessToken',
  'access_token',
  'authorization',
  'password',
  'secret',
  'token',
  'imageBase64',
  'audioBase64',
]);

const CONNECTOR_GUIDES = {
  'google-calendar': {
    setupSteps: [
      'Open the Jasper dashboard and connect Google Calendar through the browser OAuth flow.',
      'Confirm Jasper can read events before enabling calendar writes.',
      'Keep calendar writes on askEveryTime unless a user-initiated workflow requires staging.',
    ],
    revokeSteps: [
      'Revoke Jasper access from the Google Account third-party access page.',
      'Disable addCalendarEvent and readCalendarEvents in Jasper Connections if the browser session remains signed in.',
    ],
    healthChecks: ['Browser OAuth session present', 'readCalendarEvents succeeds', 'calendar writes require confirmation'],
    leavesMachine: ['Calendar metadata is requested from Google only when the user asks for calendar context.'],
  },
  'mac-calendar': {
    setupSteps: [
      'Grant Calendar permission to the local agent process when macOS prompts.',
      'Run list_macos_calendars to verify calendar names and aliases.',
      'Keep create_macos_calendar_event on askEveryTime.',
    ],
    revokeSteps: [
      'Open macOS System Settings > Privacy & Security > Calendars and remove Jasper/local agent access.',
      'Disable create_macos_calendar_event in Jasper Connections.',
    ],
    healthChecks: ['macOS Calendar permission available', 'list_macos_calendars succeeds', 'writes require confirmation'],
    leavesMachine: [],
  },
  'mac-messages': {
    setupSteps: [
      'Grant Full Disk Access for read-only Messages indexing if message search is needed.',
      'Grant Automation permission only if confirmed sends are required.',
      'Leave send_message on askEveryTime.',
    ],
    revokeSteps: [
      'Remove Full Disk Access and Automation permissions from System Settings.',
      'Disable read_messages and send_message in Jasper Connections.',
    ],
    healthChecks: ['Full Disk Access for reads', 'Automation permission for sends', 'send_message requires confirmation'],
    leavesMachine: [],
  },
  'microsoft-teams': {
    setupSteps: [
      'Open Microsoft Teams to the chat or channel Jasper should help with.',
      'Grant Accessibility and Automation permission to the app running Jasper local agent if macOS prompts.',
      'Keep teams_send_staged_reply on askEveryTime. teams_stage_reply only fills the visible compose box.',
    ],
    revokeSteps: [
      'Remove Accessibility and Automation permissions from System Settings.',
      'Disable teams_stage_reply and teams_send_staged_reply in Jasper Connections.',
    ],
    healthChecks: ['Teams app is running', 'visible compose box can be focused', 'teams_send_staged_reply requires confirmation'],
    leavesMachine: ['Teams content only leaves the machine if the user separately asks Jasper to analyze screen content with a model provider.'],
  },
  gmail: {
    setupSteps: [
      "Use Jasper's configured Google OAuth app for Gmail connection; normal users should not create Google Cloud credentials.",
      'The user approves Gmail readonly, modify, compose, and send scopes in the Google browser window.',
      'Keep confirm_email_action on askEveryTime; stage_email_action only creates a local pending action.',
    ],
    revokeSteps: [
      'Revoke Jasper access from the Google Account third-party access page.',
      'Remove the connected Gmail account from Jasper local storage.',
      'Disable Gmail actions in Jasper Connections.',
    ],
    healthChecks: ['Gmail OAuth token configured', 'read_email_digest succeeds', 'confirm_email_action requires confirmation'],
    leavesMachine: ['Gmail metadata and message excerpts are requested from Google only for user-initiated email actions.'],
  },
  wave: {
    setupSteps: [
      'Configure Wave MCP and/or WAVE_API_TOKEN.',
      'Run Wave status, list sessions, and get transcript checks.',
      'Keep all Wave writeback actions on askEveryTime.',
    ],
    revokeSteps: [
      'Remove WAVE_API_TOKEN from .env.local and restart the local agent.',
      'Revoke or rotate the token in Wave.',
      'Disable Wave API write actions in Jasper Connections.',
    ],
    healthChecks: ['Wave MCP or Developer API configured', 'recent session list succeeds', 'writeback actions require confirmation'],
    leavesMachine: ['Wave meeting metadata/transcripts are fetched from Wave only when requested.'],
  },
  'jasper-documents': {
    setupSteps: [
      'Use Jasper Docs for Jasper-owned drafts that can be exported to Word DOCX.',
      'Keep edits local under the Jasper storage root until the user exports or shares the file.',
      'Use DOCX export only for Jasper-created documents in v1.',
    ],
    revokeSteps: [
      'Disable create_doc, update_doc, and export_docx in Jasper Connections.',
      'Remove exported files from the local Exports folder if they are no longer needed.',
    ],
    healthChecks: ['local storage writable', 'create document succeeds', 'DOCX export succeeds'],
    leavesMachine: [],
  },
  'user-files': {
    setupSteps: [
      'Ask Jasper to find, read or save a document in Downloads, Documents or Desktop.',
      'Allow the folder when macOS asks, or turn it on in System Settings > Privacy & Security > Files & Folders for the app that runs Jasper.',
      'Keep write_file on askEveryTime so Jasper says the file name before it saves.',
    ],
    revokeSteps: [
      'Disable list_files, read_file and write_file in Jasper Connections.',
      'Turn off Downloads, Documents and Desktop for the app that runs Jasper in System Settings > Privacy & Security > Files & Folders.',
    ],
    healthChecks: ['folder readable', 'Word and PDF text extraction succeeds', 'save to Downloads succeeds'],
    leavesMachine: ['Text Jasper reads from a file is sent to the AI model answering you.'],
  },
  'mobile-companion': {
    setupSteps: [
      'Create a short-lived pairing code from Jasper.',
      'Open the local mobile companion URL on the device and enter the code before it expires.',
      'Keep approve_staged_action confirmation-gated for all companion approvals.',
    ],
    revokeSteps: [
      'Let pairing codes expire or disable create_mobile_pairing_code and approve_staged_action in Jasper Connections.',
      'Turn on the kill switch for immediate local action shutdown.',
    ],
    healthChecks: ['pairing code creation succeeds', 'pairing URL is local', 'staged approvals require confirmation'],
    leavesMachine: [],
  },
  ob1: {
    setupSteps: [
      'Set OB1_MCP_URL and OB1_MCP_ACCESS_KEY.',
      'Run an OB1 search or stats read to confirm connectivity.',
      'Keep ob1_capture on askEveryTime because it writes shared memory.',
    ],
    revokeSteps: [
      'Remove OB1_MCP_URL and OB1_MCP_ACCESS_KEY from .env.local and restart.',
      'Disable OB1 read/write actions in Jasper Connections.',
    ],
    healthChecks: ['OB1 MCP endpoint configured', 'read action succeeds', 'capture requires confirmation'],
    leavesMachine: ['OB1 requests leave the machine when the connector is configured and user-initiated.'],
  },
  openai: {
    setupSteps: [
      'Open Settings > Model Access and save an OpenAI key locally.',
      'Verify OpenAI text/vision/realtime actions without logging secrets.',
      'Keep image generation on askEveryTime.',
    ],
    revokeSteps: [
      'Remove the OpenAI key from Settings > Model Access.',
      'Revoke the key from the OpenAI dashboard.',
      'Disable OpenAI actions in Jasper Connections.',
    ],
    healthChecks: ['OpenAI access configured', 'vision/text calls are user-initiated', 'image generation requires confirmation'],
    leavesMachine: ['Prompts, images, transcripts, or context sent to OpenAI only when an OpenAI action is requested.'],
  },
  gemini: {
    setupSteps: [
      'Open Settings > Model Access and save a Gemini key locally.',
      'Verify camera/screen analysis after explicit capture permission.',
      'Keep image generation on askEveryTime.',
    ],
    revokeSteps: [
      'Remove the Gemini key from Settings > Model Access.',
      'Revoke the key from Google AI Studio or Google Cloud.',
      'Disable Gemini actions in Jasper Connections.',
    ],
    healthChecks: ['Gemini access configured', 'vision analysis is user-initiated', 'image generation requires confirmation'],
    leavesMachine: ['Prompts and image frames sent to Gemini only when an explicit Gemini action is requested.'],
  },
  elevenlabs: {
    setupSteps: [
      'Open Settings > Model Access and save an ElevenLabs key and voice ID locally.',
      'Confirm voice playback with a short local response.',
      'Rotate the key if the machine is shared.',
    ],
    revokeSteps: [
      'Remove the ElevenLabs setup from Settings > Model Access.',
      'Revoke or rotate the key in ElevenLabs.',
    ],
    healthChecks: ['ElevenLabs access configured when selected', 'voice fallback available when missing'],
    leavesMachine: ['Text for speech synthesis leaves the machine only when ElevenLabs output is selected.'],
  },
  'self-modification': {
    setupSteps: [
      'Open Settings > Admin Controls before enabling Jasper self-repair.',
      'Keep heal_jasper_failure on askEveryTime unless the user is actively debugging Jasper.',
      'Review changed files and build results after every self-repair run.',
    ],
    revokeSteps: [
      'Disable Jasper self-repair from Settings > Admin Controls.',
      'Review audit events for recent heal_jasper_failure runs.',
      'Use git status to inspect or discard any local work you do not want to keep.',
    ],
    healthChecks: ['heal_jasper_failure is visible in Admin Controls', 'self_modify_status can report recent jobs', 'self-repair snapshots before editing'],
    leavesMachine: ['Self-repair can send a focused repair prompt and local code context to the configured coding provider when explicitly run.'],
  },
  'data-controls': {
    setupSteps: [
      'Open Settings > Uninstall & Data before resetting Jasper on a Mac.',
      'Review the local inventory and selected data groups.',
      'Type the reset phrase exactly so Jasper can move selected local data into an offboarding archive.',
    ],
    revokeSteps: [
      'Use Settings > Uninstall & Data to archive provider keys, Gmail tokens, memories, logs, and generated apps.',
      'Delete the downloaded Jasper app after the archive is created if you are uninstalling.',
      'Revoke external provider keys or OAuth approvals from the provider account if that account should no longer allow Jasper.',
    ],
    healthChecks: ['local_data_inventory succeeds', 'reset_local_data requires the exact confirmation phrase', 'reset archives Jasper-owned paths instead of deleting a broad user folder'],
    leavesMachine: [],
  },
  'local-computer': {
    setupSteps: [
      'Grant macOS permissions only for features you use: Screen Recording, Camera, Calendar, Accessibility, Full Disk Access.',
      'Opening apps and websites runs straight away; keep other local writes and terminal_command on askEveryTime.',
      'Use the kill switch before demos or when handing the machine to someone else.',
    ],
    revokeSteps: [
      'Use Trust Center kill switch for immediate shutdown.',
      'Remove macOS privacy permissions from System Settings.',
      'Disable individual local-computer actions in Connections.',
    ],
    healthChecks: ['Local agent is bound to loopback', 'origin allowlist active', 'kill switch off unless intentionally enabled'],
    leavesMachine: [],
  },
};

const JASPER_CAPABILITY_CATALOG = [
  {
    id: 'live-voice',
    name: 'Live Voice',
    category: 'voice',
    description: 'Realtime spoken assistant transport through OpenAI Realtime, Google Live, or ElevenLabs output.',
    connectorIds: ['openai', 'gemini', 'elevenlabs'],
    readinessMode: 'any',
    riskLevel: 'medium',
    leavesMachine: true,
    setupHint: 'Open Settings > Model Access and configure OpenAI or Gemini. ElevenLabs is optional for custom speech output.',
  },
  {
    id: 'local-agent',
    name: 'Local Agent Runtime',
    category: 'runtime',
    description: 'Loopback local-agent action boundary, runtime status, connector manifests, and supervised recovery.',
    connectorIds: ['local-computer'],
    readinessMode: 'all',
    riskLevel: 'high',
    leavesMachine: false,
    setupHint: 'Start npm run agent or npm run dev so the loopback local agent can answer runtime and action requests.',
  },
  {
    id: 'trust-center',
    name: 'Trust Center',
    category: 'security',
    description: 'Kill switch, action policies, audit events, connector revoke/restore, and prompt-injection guardrails.',
    connectorIds: ['local-computer'],
    readinessMode: 'all',
    riskLevel: 'high',
    leavesMachine: false,
    setupHint: 'Keep the local-agent security gate enabled and review disabled/high-risk connector actions from Product Expansion.',
  },
  {
    id: 'memory-vault',
    name: 'Memory Vault',
    category: 'memory',
    description: 'Local memories, todos, reminders, meetings, lifelog sessions, Memory Vault governance, and optional OB1 mirror.',
    connectorIds: ['ob1'],
    readinessMode: 'optional',
    riskLevel: 'medium',
    leavesMachine: false,
    setupHint: 'Local memory works without OB1; configure OB1_MCP_URL and OB1_MCP_ACCESS_KEY only for shared semantic memory.',
  },
  {
    id: 'vision',
    name: 'Vision',
    category: 'vision',
    description: 'Camera, screen capture, vision sessions, gesture control, and image-context routing.',
    connectorIds: ['gemini', 'openai', 'local-computer'],
    readinessMode: 'any-ai-plus-local',
    riskLevel: 'medium',
    leavesMachine: true,
    setupHint: 'Grant Camera/Screen Recording permissions and configure either Gemini or OpenAI for model vision.',
  },
  {
    id: 'generated-apps',
    name: 'Generated Apps',
    category: 'creation',
    description: 'Create, serve, smoke-test, browser-validate, review, and repair generated static apps/tools/games.',
    connectorIds: ['local-computer', 'openai'],
    readinessMode: 'local-first',
    riskLevel: 'high',
    leavesMachine: true,
    setupHint: 'Local generated apps work through the sandbox; OpenAI specialists improve review quality when OPENAI_API_KEY is present.',
  },
  {
    id: 'workflow-jobs',
    name: 'Workflow Jobs',
    category: 'automation',
    description: 'Durable Jasper workflows, Teach Jasper templates, notifications, and spoken progress updates.',
    connectorIds: ['local-computer'],
    readinessMode: 'all',
    riskLevel: 'high',
    leavesMachine: false,
    setupHint: 'Keep workflow writes confirmation-gated and use Product Expansion to inspect active jobs and templates.',
  },
  {
    id: 'calendar',
    name: 'Calendar',
    category: 'operator',
    description: 'Google Calendar and local macOS Calendar reads and confirmation-gated writes.',
    connectorIds: ['google-calendar', 'mac-calendar'],
    readinessMode: 'any',
    riskLevel: 'medium',
    leavesMachine: true,
    setupHint: 'Use browser-managed Google Calendar or grant macOS Calendar permission for local calendar access.',
  },
  {
    id: 'messaging',
    name: 'Messaging',
    category: 'operator',
    description: 'Mac Messages reads/sends and Microsoft Teams visible compose staging/sending.',
    connectorIds: ['mac-messages', 'microsoft-teams'],
    readinessMode: 'any',
    riskLevel: 'high',
    leavesMachine: false,
    setupHint: 'Grant only the macOS permissions needed for Messages or Teams; keep sends staged and confirmation-gated.',
  },
  {
    id: 'email',
    name: 'Email Command Center',
    category: 'operator',
    description: 'Gmail digest, thread reads, classification, reply drafting, staged email actions, and confirmed sends.',
    connectorIds: ['gmail'],
    readinessMode: 'all',
    riskLevel: 'high',
    leavesMachine: true,
    setupHint: "Connect Gmail through Jasper's Google approval flow; keep confirm_email_action on askEveryTime.",
  },
  {
    id: 'wave-memory',
    name: 'Wave Meeting Memory',
    category: 'memory',
    description: 'Wave MCP/API meeting search, transcript reads, memory ingestion, sync, folders, and writeback.',
    connectorIds: ['wave'],
    readinessMode: 'all',
    riskLevel: 'high',
    leavesMachine: true,
    setupHint: 'Configure Wave MCP or WAVE_API_TOKEN before enabling Wave meeting memory workflows.',
  },
  {
    id: 'documents',
    name: 'Jasper Documents',
    category: 'documents',
    description: 'Jasper-owned local documents with edit and DOCX export support.',
    connectorIds: ['jasper-documents'],
    readinessMode: 'all',
    riskLevel: 'medium',
    leavesMachine: false,
    setupHint: 'Use Jasper Docs for local drafts and export DOCX only after user confirmation.',
  },
  {
    id: 'mobile-companion',
    name: 'Mobile Companion',
    category: 'mobile',
    description: 'Short-lived local pairing codes and confirmation-gated staged action approval from a companion device.',
    connectorIds: ['mobile-companion'],
    readinessMode: 'all',
    riskLevel: 'high',
    leavesMachine: false,
    setupHint: 'Create short-lived pairing codes only when pairing a trusted local device.',
  },
  {
    id: 'homekit',
    name: 'HomeKit Control',
    category: 'local-control',
    description: 'Controller for HomeKit thermostat control through explicit local-agent actions.',
    connectorIds: ['local-computer'],
    actionIds: ['set_thermostat_temperature'],
    readinessMode: 'all',
    riskLevel: 'high',
    leavesMachine: false,
    setupHint: 'Install/configure Controller for HomeKit and keep thermostat changes confirmation-gated.',
  },
];

const JASPER_PROFILE_CATALOG = [
  {
    id: 'core',
    name: 'Core',
    description: 'Voice, local runtime, trust controls, and local memory.',
    capabilityIds: ['live-voice', 'local-agent', 'trust-center', 'memory-vault'],
  },
  {
    id: 'creator',
    name: 'Creator',
    description: 'Vision, image/context work, generated apps, documents, and workflow jobs.',
    capabilityIds: ['live-voice', 'vision', 'generated-apps', 'workflow-jobs', 'documents'],
  },
  {
    id: 'operator',
    name: 'Operator',
    description: 'Calendar, messaging, Gmail, Wave, documents, mobile approval, and daily operating workflows.',
    capabilityIds: ['calendar', 'messaging', 'email', 'wave-memory', 'documents', 'mobile-companion', 'workflow-jobs'],
  },
  {
    id: 'developer',
    name: 'Developer',
    description: 'Generated apps, workflow jobs, local-agent recovery, OpenAI specialists, and local computer control.',
    capabilityIds: ['local-agent', 'trust-center', 'generated-apps', 'workflow-jobs', 'vision'],
  },
  {
    id: 'privacy-first',
    name: 'Privacy First',
    description: 'Local runtime, local memory, trust controls, local docs, Mac calendar, and local-only actions.',
    capabilityIds: ['local-agent', 'trust-center', 'memory-vault', 'documents', 'homekit'],
    localOnly: true,
  },
  {
    id: 'full',
    name: 'Full',
    description: 'All Jasper personal operating-system capabilities with explicit setup and trust state.',
    capabilityIds: JASPER_CAPABILITY_CATALOG.map(capability => capability.id),
  },
];

export function createCompetitiveFeatureStore({
  projectRoot,
  storageRoot,
  indexDir,
  autonomyDir,
  localAgentBaseUrl,
  env = process.env,
  killSwitch = createKillSwitchStore({ env }),
  createId,
  slugify,
  atomicWriteFile,
  readIndex,
  writeIndex,
  withIndexTransaction = createTransactionQueue().run,
  withMarkdownTransaction = createTransactionQueue().run,
  syncMemoryRecordFiles,
  appendMemoryLog,
  refreshMemoryWikiIndex,
  notificationCenter,
  classifyActionRisk,
  getSecurityStatus,
  getOrchestrationStatus,
  getWaveAdapterStatus,
  getWaveApiStatus,
  getOB1AdapterStatus,
  getGmailStatus,
  // Optional live checks: { readable } for Messages, { accessibility } for Teams.
  getMessagesAccess,
  getTeamsAccess,
  // Optional: { ready, name } for a Wave connection added in Settings.
  getWaveConnection,
  getMemoryConnectorDefinitions,
  checkMemoryConnector,
  disableMemoryConnector,
  restoreMemoryConnector,
  discardMemoryMirrorRetries,
  noteMemoryTouched,
  getLastTouchedMemory,
  runClosureAction,
} = {}) {
  if (!projectRoot || !storageRoot || !indexDir || !autonomyDir) {
    throw new Error('Competitive feature store requires project, storage, index, and autonomy paths.');
  }

  const featureDir = path.join(autonomyDir, 'competitive-expansion');
  const files = {
    actionPermissions: path.join(featureDir, 'action-permissions.json'),
    auditEvents: path.join(featureDir, 'audit-events.json'),
    closureQueue: path.join(featureDir, 'closure-queue.json'),
    lifelogSessions: path.join(indexDir, 'lifelog-sessions.json'),
    quickPrompts: path.join(featureDir, 'native-quick-prompts.json'),
    visionSessions: path.join(featureDir, 'vision-sessions.json'),
    workflowRecording: path.join(featureDir, 'workflow-recording.json'),
    workflowTemplates: path.join(featureDir, 'workflow-templates.json'),
  };

  async function ensureFeatureStorage() {
    await fs.mkdir(featureDir, { recursive: true });
    await Promise.all([
      fs.mkdir(path.join(storageRoot, 'Lifelog'), { recursive: true }),
      fs.mkdir(path.join(storageRoot, 'Exports'), { recursive: true }),
      fs.mkdir(path.join(storageRoot, 'sources', 'lifelog'), { recursive: true }),
    ]);
  }

  function unreadableFeatureData(filePath) {
    const unreadable = new Error(`Jasper could not read ${path.basename(filePath)}. Restore or repair it; Jasper will not overwrite it.`);
    unreadable.code = 'JASPER_FEATURE_DATA_UNREADABLE';
    unreadable.filePath = filePath;
    return unreadable;
  }

  async function readJson(filePath, fallback) {
    await ensureFeatureStorage();
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw);
    } catch (error) {
      if (error?.code === 'ENOENT') return fallback;
      // Never substitute the fallback for unreadable data: the next write would erase the file.
      throw unreadableFeatureData(filePath);
    }
  }

  function featureFileLocation(filePath) {
    const relativeToHome = path.relative(os.homedir(), filePath);
    return relativeToHome && !relativeToHome.startsWith('..') && !path.isAbsolute(relativeToHome)
      ? `~/${relativeToHome}`
      : filePath;
  }

  function unreadableFilesMessage(locations) {
    const one = locations.length === 1;
    return `Jasper could not read ${locations.join(', ')}. Restore or repair ${one ? 'that file' : 'those files'}; Jasper will not overwrite ${one ? 'it' : 'them'}.`;
  }

  // Read-only views show what they can still read. An unreadable feature file
  // is reported by location (never by contents) instead of failing the view.
  async function readOrReportUnreadable(read, fallback, unreadableFiles) {
    try {
      return await read();
    } catch (error) {
      if (error?.code !== 'JASPER_FEATURE_DATA_UNREADABLE') throw error;
      unreadableFiles.push(featureFileLocation(error.filePath));
      return fallback;
    }
  }

  async function writeJson(filePath, value) {
    await ensureFeatureStorage();
    await atomicWriteFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
  }

  // Serialize each feature file's read-modify-write. Overlapping actions would
  // otherwise each save their own snapshot and silently drop the others' changes.
  const withFeatureFile = (filePath, operation) => withIndexTransaction(filePath, operation);

  const makeId = (prefix) => typeof createId === 'function'
    ? createId(prefix)
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const makeSlug = (value) => typeof slugify === 'function'
    ? slugify(value)
    : String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  const riskFor = (action) => typeof classifyActionRisk === 'function' ? classifyActionRisk(action) : 'low';

  function nowIso() {
    return new Date().toISOString();
  }

  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.max(min, Math.min(max, number));
  }

  function normalizePolicy(policy) {
    const value = String(policy || 'askEveryTime').trim();
    return PERMISSION_POLICIES.has(value) ? value : 'askEveryTime';
  }

  function defaultActionPolicy(action) {
    const normalizedAction = String(action || '').trim();
    if (!normalizedAction) return '';
    if (RUN_WITHOUT_ASKING_ACTIONS.has(normalizedAction)) return 'allowWhenUserInitiated';
    if (WRITE_ACTIONS.has(normalizedAction)) return 'askEveryTime';
    const connector = connectorBaseDefinitions({}).find(item => (
      Array.isArray(item.writeActions) && item.writeActions.includes(normalizedAction)
    ));
    if (connector) return 'askEveryTime';
    return '';
  }

  function effectiveActionPolicy(action, permissions = {}) {
    const normalizedAction = String(action || '').trim();
    const inheritsFrom = INHERITED_POLICY_ACTIONS.get(normalizedAction);
    const explicitPolicy = permissions[normalizedAction]?.policy
      || (inheritsFrom ? permissions[inheritsFrom]?.policy : undefined);
    if (explicitPolicy) return explicitPolicy;
    return defaultActionPolicy(normalizedAction);
  }

  function normalizeTags(tags) {
    const values = Array.isArray(tags) ? tags : String(tags || '').split(',');
    return [...new Set(values.map(tag => String(tag || '').trim()).filter(Boolean))].slice(0, 20);
  }

  function publicArgs(args = {}) {
    if (!args || typeof args !== 'object') return {};
    const result = {};
    for (const [key, value] of Object.entries(args)) {
      if (SENSITIVE_ARG_KEYS.has(key) || (!['dedupeKey', 'accessKeyEnv'].includes(key) && /base64|token|secret|password|authorization|key/i.test(key))) {
        result[key] = '[redacted]';
      } else if (typeof value === 'string') {
        const safe = redactUrlSecrets(value);
        result[key] = safe.length > 180 ? `${safe.slice(0, 180)}...` : safe;
      } else if (Array.isArray(value)) {
        result[key] = `[${value.length} item${value.length === 1 ? '' : 's'}]`;
      } else if (value && typeof value === 'object') {
        result[key] = '[object]';
      } else {
        result[key] = value;
      }
    }
    return result;
  }

  function getJasperUiUrl() {
    const explicitUrl = String(env.JASPER_UI_URL || '').trim();
    if (explicitUrl) return explicitUrl;
    const configuredPort = Number(env.JASPER_UI_PORT || env.JASPER_AUTONOMY_DEV_PORT || 3001);
    const port = Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : 3001;
    return `http://127.0.0.1:${port}/`;
  }

  async function nativeContextStatus() {
    const isMac = process.platform === 'darwin';
    return {
      ok: true,
      message: isMac
        ? 'Native context capture is available through the macOS helper bridge.'
        : 'Native context capture is limited because this is not macOS.',
      nativeContext: {
        platform: process.platform,
        helperMode: 'local-agent-bridge',
        hotkey: env.JASPER_NATIVE_HOTKEY || 'not configured',
        quickPanelUrl: getJasperUiUrl(),
        supportsFrontmostWindow: isMac,
        supportsClipboardHandoff: isMac,
        supportsSelectedText: false,
        notes: [
          'The helper is read-only by default.',
          'Selected text is not scraped through keystroke replay in v1.',
          'Clipboard text is captured only when includeClipboard is true.',
        ],
        permissionMatrix: [
          { permission: 'Accessibility', requiredFor: 'frontmost app/window metadata and future selected-text bridge', status: isMac ? 'macos-managed' : 'unavailable' },
          { permission: 'Screen Recording', requiredFor: 'screen Vision Sessions and one-shot screen questions', status: isMac ? 'macos-managed' : 'unavailable' },
          { permission: 'Camera', requiredFor: 'camera Vision Sessions', status: 'browser-managed' },
          { permission: 'Full Disk Access', requiredFor: 'Mac Messages reads only', status: isMac ? 'optional' : 'unavailable' },
          { permission: 'Automation', requiredFor: 'confirmed Messages sends and app handoff', status: isMac ? 'optional-confirmed-writes' : 'unavailable' },
        ],
        manualTests: [
          'Open quick panel with configured hotkey or call open_quick_panel.',
          'Capture frontmost app metadata with capture_native_context.',
          'Repeat with Accessibility denied and verify Jasper reports limited metadata.',
          'Repeat with includeClipboard true and verify clipboard capture is explicit.',
        ],
      },
    };
  }

  async function captureFrontmostWindow() {
    if (process.platform !== 'darwin') {
      return { appName: '', windowTitle: '', available: false, reason: 'not-macos' };
    }

    const script = `
tell application "System Events"
  set frontApp to name of first application process whose frontmost is true
  set windowTitle to ""
  try
    tell process frontApp
      set windowTitle to name of front window
    end tell
  end try
  return frontApp & "\n" & windowTitle
end tell
`;
    try {
      const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 2500 });
      const [appName = '', windowTitle = ''] = String(stdout || '').trimEnd().split('\n');
      return {
        appName,
        windowTitle,
        available: Boolean(appName),
        capturedAt: nowIso(),
      };
    } catch (error) {
      return {
        appName: '',
        windowTitle: '',
        available: false,
        reason: 'automation-permission',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async function readClipboardText() {
    if (process.platform !== 'darwin') return '';
    try {
      const { stdout } = await execFileAsync('pbpaste', [], { timeout: 1200, maxBuffer: 128 * 1024 });
      return String(stdout || '').slice(0, 8000);
    } catch {
      return '';
    }
  }

  async function captureNativeContext(args = {}) {
    const includeClipboard = args.includeClipboard === true;
    const context = await captureFrontmostWindow();
    const clipboardText = includeClipboard ? await readClipboardText() : '';
    return {
      ok: true,
      message: context.available ? 'Native context captured.' : 'Native context capture returned limited metadata.',
      nativeContext: {
        ...context,
        selectedText: '',
        selectedTextAvailable: false,
        clipboardText,
        clipboardIncluded: includeClipboard,
        source: 'macos-local-agent',
        capturedAt: context.capturedAt || nowIso(),
      },
    };
  }

  async function openQuickPanel(args = {}) {
    const url = String(args.url || getJasperUiUrl()).trim();
    if (process.platform === 'darwin') {
      await execFileAsync('open', [url], { timeout: 5000 });
    }
    return {
      ok: true,
      message: `Opened Jasper quick panel at ${url}.`,
      url,
    };
  }

  async function submitNativePrompt(args = {}) {
    const prompt = String(args.prompt || args.text || args.message || '').trim();
    if (!prompt) return { ok: false, message: 'submit_native_prompt requires prompt text.' };
    const context = args.nativeContext && typeof args.nativeContext === 'object'
      ? args.nativeContext
      : args.includeNativeContext === false
        ? null
        : (await captureNativeContext({ includeClipboard: args.includeClipboard === true })).nativeContext;
    const record = {
      id: makeId('native_prompt'),
      type: 'native_prompt',
      prompt,
      context,
      status: 'queued',
      createdAt: nowIso(),
    };
    await withFeatureFile(files.quickPrompts, async () => {
      const prompts = await readJson(files.quickPrompts, []);
      prompts.unshift(record);
      await writeJson(files.quickPrompts, prompts.slice(0, 50));
    });
    await notificationCenter?.queueNotification?.({
      type: 'native.prompt_queued',
      source: 'native-helper',
      priority: 'normal',
      message: 'Native quick prompt queued for Jasper.',
      spokenText: 'I queued the native quick prompt.',
      dedupeKey: `native-prompt:${record.id}`,
      metadata: { promptId: record.id },
    }).catch(() => undefined);
    return { ok: true, message: 'Native quick prompt queued.', prompt: record };
  }

  function pruneExpiredVisionSessions(sessions) {
    const now = Date.now();
    return sessions.map(session => {
      if (session.status === 'active' && session.expiresAt && Date.parse(session.expiresAt) <= now) {
        return { ...session, status: 'expired', stoppedAt: session.expiresAt };
      }
      return session;
    });
  }

  async function startVisionSession(args = {}) {
    const source = ['screen', 'camera'].includes(String(args.source || '').toLowerCase())
      ? String(args.source).toLowerCase()
      : 'screen';
    const scope = String(args.scope || (source === 'camera' ? 'camera' : 'all-displays')).trim();
    const cadenceMs = clampNumber(args.cadenceMs, 1000, 60_000, source === 'camera' ? 1200 : 10_000);
    const ttlMs = clampNumber(args.ttlMs, 60_000, 4 * 60 * 60 * 1000, DEFAULT_VISION_TTL_MS);
    const startedAt = nowIso();
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    const frontmostFallback = scope === 'frontmost-window' || scope === 'selected-window';
    const session = {
      id: makeId('vision'),
      visionSessionId: '',
      source,
      scope,
      scopeLabel: frontmostFallback
        ? 'Frontmost window requested; using display capture until the native window helper is configured.'
        : source === 'camera'
          ? 'Default camera'
          : scope === 'one-display'
            ? `Display ${Number(args.displayIndex || 1)}`
            : 'All visible displays',
      displayIndex: Number(args.displayIndex || 1),
      cadenceMs,
      expiresAt,
      analysisMode: ['general', 'ocr', 'detail'].includes(String(args.analysisMode || ''))
        ? String(args.analysisMode)
        : 'general',
      userVisibleIndicator: true,
      status: 'active',
      startedAt,
      lastCaptureAt: '',
      fallbackSource: frontmostFallback ? 'display-capture' : '',
      createdBy: String(args.createdBy || 'user'),
    };
    session.visionSessionId = session.id;
    await withFeatureFile(files.visionSessions, async () => {
      const sessions = pruneExpiredVisionSessions(await readJson(files.visionSessions, []));
      sessions.unshift(session);
      await writeJson(files.visionSessions, sessions.slice(0, 80));
    });
    return { ok: true, message: `Vision session started for ${session.scopeLabel}.`, visionSession: session };
  }

  async function stopVisionSession(args = {}) {
    return withFeatureFile(files.visionSessions, async () => {
      const sessions = pruneExpiredVisionSessions(await readJson(files.visionSessions, []));
      const id = String(args.visionSessionId || args.sessionId || args.id || '').trim();
      const index = id
        ? sessions.findIndex(session => session.id === id || session.visionSessionId === id)
        : sessions.findIndex(session => session.status === 'active');
      if (index < 0) return { ok: false, message: 'No active vision session matched that request.' };
      sessions[index] = { ...sessions[index], status: 'stopped', stoppedAt: nowIso() };
      await writeJson(files.visionSessions, sessions);
      return { ok: true, message: 'Vision session stopped.', visionSession: sessions[index] };
    });
  }

  async function listVisionSessions(args = {}) {
    const sessions = await withFeatureFile(files.visionSessions, async () => {
      const current = pruneExpiredVisionSessions(await readJson(files.visionSessions, []));
      await writeJson(files.visionSessions, current);
      return current;
    });
    const includeExpired = args.includeExpired === true;
    const visible = sessions
      .filter(session => includeExpired || ['active', 'stopped'].includes(session.status))
      .slice(0, clampNumber(args.limit, 1, 50, 10));
    return {
      ok: true,
      message: `Found ${visible.length} vision session${visible.length === 1 ? '' : 's'}.`,
      visionSessions: visible,
      active: visible.filter(session => session.status === 'active'),
    };
  }

  // Saved permissions must be an object of { policy, ... } records with a known
  // policy. Any other shape cannot be trusted to hold the user's revocations, so
  // it is treated exactly like an unreadable file: fail closed, never overwrite.
  async function readActionPermissions() {
    const records = await readJson(files.actionPermissions, {});
    const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    if (!isRecord(records) || !Object.values(records).every(record => isRecord(record) && PERMISSION_POLICIES.has(record.policy))) {
      throw unreadableFeatureData(files.actionPermissions);
    }
    return records;
  }

  function connectorBaseDefinitions(statuses = {}) {
    const adapters = statuses.adapters || {};
    const security = statuses.security || {};
    const wave = statuses.wave || {};
    const waveApi = statuses.waveApi || {};
    const ob1 = statuses.ob1 || {};
    const gmail = statuses.gmail || {};
    const messagesAccess = statuses.messages || {};
    const teamsAccess = statuses.teams || {};
    const waveConnection = statuses.waveConnection || {};
    const onMac = process.platform === 'darwin';
    const gmailStatusError = gmail.status === 'private-data-unreadable' || gmail.status === 'status-unavailable';
    const gmailHasAccount = Boolean(
      gmail.ready ||
      (Array.isArray(gmail.accounts) && gmail.accounts.some(account => account?.connected))
    );
    const gmailSetup = gmail.setup || {};
    const gmailHasTokenConfig = Boolean(env.JASPER_GMAIL_ACCOUNTS_JSON || env.JASPER_GMAIL_ACCOUNTS_PATH);
    const gmailHasOAuthApp = Boolean(
      gmailSetup.oauthAppConfigured ||
      gmailSetup.clientIdConfigured ||
      env.GOOGLE_CLIENT_ID ||
      env.JASPER_GMAIL_CLIENT_ID ||
      env.JASPER_GMAIL_OAUTH_CLIENT_JSON
    );
    const gmailHasRedirectMismatch = gmail.setupState === 'redirect-uri-mismatch' || gmailSetup.redirectUriRegistered === false;
    const gmailConfigured = Boolean(gmailHasAccount || gmail.configured || gmailHasTokenConfig || gmailHasOAuthApp);
    return [
      {
        id: 'google-calendar',
        name: 'Google Calendar',
        category: 'calendar',
        configured: 'browser-managed',
        status: 'browser-managed',
        readActions: ['readCalendarEvents'],
        writeActions: ['addCalendarEvent'],
        riskLevel: 'medium',
        setupHint: 'Connect Google Calendar from the Jasper dashboard.',
      },
      {
        id: 'mac-calendar',
        name: 'Mac Calendar',
        category: 'calendar',
        configured: true,
        status: 'available',
        readActions: ['list_macos_calendars', 'read_macos_calendar_events'],
        writeActions: ['create_macos_calendar_event'],
        riskLevel: 'medium',
        setupHint: 'Requires macOS Calendar permission when first used.',
      },
      {
        id: 'mac-messages',
        name: 'Mac Messages',
        category: 'messaging',
        configured: onMac,
        // Ready once a real read of the Messages database works.
        status: !onMac ? 'unavailable' : messagesAccess.readable === true ? 'connected' : 'permission-required',
        readActions: ['read_messages'],
        writeActions: ['send_message'],
        riskLevel: 'high',
        setupHint: messagesAccess.readable === true
          ? 'Jasper can read your texts and tells you about new ones. Sending a text still asks you first.'
          : 'Requires Full Disk Access for reads and Automation permission for sends.',
      },
      {
        id: 'microsoft-teams',
        name: 'Microsoft Teams',
        category: 'messaging',
        configured: onMac,
        // Alerts need no permission (only the Dock badge is read); drafting
        // replies in the Teams window needs Accessibility.
        status: !onMac ? 'unavailable' : teamsAccess.accessibility === true ? 'connected' : 'permission-required',
        readActions: ['teams_status', 'teams_stage_reply'],
        writeActions: ['teams_send_staged_reply'],
        riskLevel: 'high',
        setupHint: teamsAccess.accessibility === true
          ? 'Jasper tells you when Teams shows more unread, and can draft replies in the open Teams chat for you to send.'
          : 'Alerts for new Teams activity already work: Jasper reads only the unread number on the Teams icon. To let Jasper draft replies in Teams, turn on Accessibility for Start Jasper in System Settings > Privacy & Security.',
      },
      {
        id: 'gmail',
        name: 'Gmail / Google Workspace',
        category: 'email',
        configured: !gmailStatusError && gmailConfigured,
        status: gmailStatusError ? gmail.status : gmailHasAccount ? 'connected' : gmailHasRedirectMismatch ? 'missing-config' : gmailConfigured ? 'permission-required' : 'missing-config',
        readActions: ['start_email_oauth', 'email_status', 'list_email_accounts', 'read_email_digest', 'get_email_thread', 'classify_emails', 'draft_email_reply', 'stage_email_action'],
        writeActions: ['confirm_email_action', 'disconnect_email_account'],
        riskLevel: 'high',
        setupHint: gmailStatusError ? gmail.message : gmailHasRedirectMismatch
          ? `Gmail needs Jasper's Google OAuth redirect URI updated: ${gmailSetup.requiredAuthorizedRedirectUri || gmailSetup.redirectUri || 'callback URI missing'}.`
          : "Connect Gmail through Jasper's Google approval flow; writes stay staged and confirmation-gated.",
      },
      {
        id: 'wave',
        name: 'Wave Meetings',
        category: 'meetings',
        configured: Boolean(wave.ready || wave.configured || waveApi.ready || waveApi.configured || adapters.wave?.ready || waveConnection.ready),
        status: wave.ready || waveApi.ready || adapters.wave?.ready || waveConnection.ready ? 'connected' : 'missing-config',
        readActions: ['wave_search_sessions', 'wave_list_sessions', 'wave_get_session', 'wave_get_transcript', 'wave_api_list_sessions', 'wave_api_get_action_items', 'wave_memory_status'],
        writeActions: ['ingest_wave_session', 'sync_wave_sessions', 'wave_api_update_session', 'wave_api_update_action_items', 'wave_api_create_folder'],
        riskLevel: 'high',
        setupHint: waveConnection.ready && !(wave.ready || waveApi.ready || adapters.wave?.ready)
          ? `Connected through your "${waveConnection.name || 'Wave'}" connection in Settings › Connectors & plugins.`
          : 'Add Wave in Settings › Connectors & plugins with your Wave MCP key, or configure WAVE_API_TOKEN for writeback.',
      },
      {
        id: 'jasper-documents',
        name: 'Jasper Documents',
        category: 'documents',
        configured: true,
        status: 'available',
        readActions: ['list_docs'],
        writeActions: ['create_doc', 'update_doc', 'export_docx'],
        riskLevel: 'medium',
        setupHint: 'Stores Jasper-owned drafts locally and exports DOCX files to the local Exports folder.',
      },
      {
        id: 'user-files',
        name: 'Your files',
        category: 'documents',
        configured: true,
        status: 'available',
        readActions: ['list_files', 'read_file'],
        writeActions: ['write_file'],
        riskLevel: 'high',
        setupHint: 'Finds, reads and saves documents in Downloads, Documents and Desktop. Replacing a file keeps a backup in Jasper\'s File Backups folder.',
      },
      {
        id: 'mobile-companion',
        name: 'Mobile Companion',
        category: 'mobile',
        configured: true,
        status: 'available',
        readActions: ['mobile_pairing_status', 'verify_mobile_pairing_code'],
        writeActions: ['create_mobile_pairing_code', 'approve_staged_action'],
        riskLevel: 'high',
        setupHint: 'Uses short-lived local pairing codes and confirmation-gated staged-action approvals.',
      },
      {
        id: 'ob1',
        name: 'OB1 / Open Brain',
        category: 'memory',
        configured: Boolean(ob1.ready || adapters.ob1?.ready),
        status: ob1.ready || adapters.ob1?.ready ? 'connected' : 'missing-config',
        readActions: ['ob1_search', 'ob1_list_thoughts', 'ob1_thought_stats', 'ob1_family_calendar'],
        writeActions: ['ob1_capture'],
        riskLevel: 'medium',
        setupHint: 'Configure OB1_MCP_URL and OB1_MCP_ACCESS_KEY.',
      },
      {
        id: 'openai',
        name: 'OpenAI',
        category: 'ai-provider',
        configured: Boolean(env.OPENAI_API_KEY),
        status: env.OPENAI_API_KEY ? 'connected' : 'missing-config',
        readActions: ['openai_vision', 'openai_web_search', 'openai_meeting_summary', 'openai_call_reply', 'openai_realtime_client_secret'],
        writeActions: ['openai_generate_image'],
        riskLevel: 'medium',
        setupHint: 'Open Settings > Model Access and save an OpenAI key locally.',
      },
      {
        id: 'gemini',
        name: 'Gemini / Google AI',
        category: 'ai-provider',
        configured: Boolean(env.GEMINI_API_KEY || env.API_KEY),
        status: env.GEMINI_API_KEY || env.API_KEY ? 'connected' : 'missing-config',
        readActions: ['analyzeCameraFrame', 'analyzeScreenFrame'],
        writeActions: ['generateImage'],
        riskLevel: 'medium',
        setupHint: 'Open Settings > Model Access and save a Gemini key locally.',
      },
      {
        id: 'elevenlabs',
        name: 'ElevenLabs Voice',
        category: 'voice',
        configured: Boolean(env.ELEVENLABS_API_KEY),
        status: env.ELEVENLABS_API_KEY ? 'connected' : 'missing-config',
        readActions: [],
        writeActions: [],
        riskLevel: 'low',
        setupHint: 'Open Settings > Model Access and save an ElevenLabs key and voice ID.',
      },
      // Extra AI providers for Settings > AI Models. Model calls are read-style
      // (they return text), so they are listed as read actions and keep the
      // normal user-initiated policy.
      {
        id: 'anthropic',
        name: 'Claude (Anthropic)',
        category: 'ai-provider',
        configured: Boolean(env.ANTHROPIC_API_KEY),
        status: env.ANTHROPIC_API_KEY ? 'connected' : 'missing-config',
        // claude_web_search uses the Claude Code sign-in on this Mac, not this key.
        readActions: ['ai_complete', 'test_model_route', 'claude_web_search'],
        writeActions: [],
        riskLevel: 'medium',
        setupHint: 'Open Settings > AI Models and save a Claude key locally.',
      },
      {
        id: 'openrouter',
        name: 'OpenRouter',
        category: 'ai-provider',
        configured: Boolean(env.OPENROUTER_API_KEY),
        status: env.OPENROUTER_API_KEY ? 'connected' : 'missing-config',
        readActions: ['ai_complete', 'test_model_route'],
        writeActions: [],
        riskLevel: 'medium',
        setupHint: 'Open Settings > AI Models and save an OpenRouter key locally.',
      },
      {
        id: 'groq',
        name: 'Groq',
        category: 'ai-provider',
        configured: Boolean(env.GROQ_API_KEY),
        status: env.GROQ_API_KEY ? 'connected' : 'missing-config',
        readActions: ['ai_complete', 'test_model_route'],
        writeActions: [],
        riskLevel: 'medium',
        setupHint: 'Open Settings > AI Models and save a Groq key locally.',
      },
      {
        id: 'local-models',
        name: 'Local models (Ollama, LM Studio)',
        category: 'ai-provider',
        configured: true,
        status: 'available',
        readActions: ['ai_complete', 'test_model_route'],
        writeActions: [],
        riskLevel: 'low',
        setupHint: 'Open Ollama or LM Studio on this Mac, then pick it in Settings > AI Models. Nothing leaves your Mac.',
      },
      {
        id: 'self-modification',
        name: 'Jasper Self-Repair',
        category: 'admin',
        configured: true,
        status: 'available',
        readActions: ['self_modify_status'],
        writeActions: ['heal_jasper_failure'],
        riskLevel: 'high',
        setupHint: 'Controlled from Settings > Admin Controls. Keep self-repair disabled or confirmation-gated unless you are actively debugging Jasper.',
      },
      {
        id: 'data-controls',
        name: 'Uninstall & Data Controls',
        category: 'admin',
        configured: true,
        status: 'available',
        readActions: ['local_data_inventory'],
        writeActions: ['reset_local_data'],
        riskLevel: 'high',
        setupHint: 'Controlled from Settings > Uninstall & Data. Reset requires the exact confirmation phrase and archives selected local data.',
      },
      {
        id: 'local-computer',
        name: 'Local Computer Actions',
        category: 'mac-local',
        configured: true,
        status: security.killSwitch ? 'kill-switch-active' : 'available',
        readActions: ['system_info', 'current_time', 'runtime_status', 'list_connector_manifests', 'capability_profile_status', 'profile_setup_guide', 'profile_setup_diagnostics', 'capture_screens', 'native_context_status', 'capture_native_context'],
        writeActions: ['open_app', 'open_url', 'run_shortcut', 'terminal_command', 'set_thermostat_temperature', 'restart_local_agent'],
        riskLevel: 'high',
        setupHint: 'Controlled by local-agent allowlists, action security, and macOS permissions.',
      },
      {
        id: 'mac-control',
        name: 'Mac Control (voice)',
        category: 'mac-local',
        configured: true,
        status: security.killSwitch ? 'kill-switch-active' : 'available',
        // mac_control is deliberately not a write action here: listing it would
        // default it to "ask every time". It has its own gate instead (power and
        // Trash commands need confirmed: true) plus Admin Controls > Mac Control.
        readActions: ['list_mac_commands'],
        writeActions: [],
        riskLevel: 'high',
        setupHint: 'Turn Jasper on in System Settings > Privacy & Security > Accessibility, and allow Automation when macOS asks. Manage it in Admin Controls > Mac Control.',
      },
      {
        id: 'extensions',
        name: 'Connectors & plugins',
        category: 'extensions',
        configured: true,
        status: security.killSwitch ? 'kill-switch-active' : 'available',
        // call_extension_tool is not a write action here: each connector and
        // plugin tool has its own On / Ask / Off setting in Settings ›
        // Connectors & plugins. Turning this row off blocks all of them.
        readActions: ['list_extensions', 'call_extension_tool'],
        writeActions: [],
        riskLevel: 'medium',
        setupHint: 'Add MCP connectors and plugins in Settings › Connectors & plugins. Each tool can be On, Ask first, or Off.',
      },
    ];
  }

  async function listConnectors(args = {}) {
    const unreadableFiles = [];
    const permissions = await readOrReportUnreadable(readActionPermissions, null, unreadableFiles);
    const filtered = await connectorRows(args, { permissions });
    const found = `Found ${filtered.length} connector${filtered.length === 1 ? '' : 's'}.`;
    return {
      ok: true,
      message: unreadableFiles.length ? `${found} Connector permissions are unknown. ${unreadableFilesMessage(unreadableFiles)}` : found,
      connectors: filtered,
      // null, not {}: an empty map would read as "every action uses its default".
      policies: permissions,
      ...(unreadableFiles.length ? { unreadableFiles } : {}),
    };
  }

  function connectorGuide(id, connector = {}) {
    if (CONNECTOR_GUIDES[id]) return CONNECTOR_GUIDES[id];
    if (connector.category === 'memory' && connector.externalMemory) {
      const serviceName = connector.name || 'this external memory service';
      return {
        setupSteps: [
          `Add ${serviceName} from Memory settings with its MCP server URL and access key (prefer an accessKeyEnv environment variable).`,
          'Run a read-only connector check before enabling mirroring.',
          'Choose a sync mode: mirror (writes only) or mirror+search (writes plus merged search results).',
        ],
        revokeSteps: [
          'Remove the connector from Jasper Memory settings to stop all traffic to it.',
          `Revoke or rotate the access key inside ${serviceName} to remove external access.`,
        ],
        healthChecks: ['configuration present', 'stats/list round trip succeeds', 'mirror retry queue drains'],
        leavesMachine: [
          `Memory content (titles, bodies, tags) is sent to ${serviceName} when records are mirrored and when external search is enabled.`,
        ],
      };
    }
    return {
      setupSteps: ['Configure the connector in its owning service, then run a read-only check from Jasper.'],
      revokeSteps: ['Remove the credential from Jasper setup or the owning service, then disable Jasper actions.'],
      healthChecks: ['configuration present', 'read action succeeds', 'writes require confirmation'],
      leavesMachine: [],
    };
  }

  function connectorPolicySummary(connector, actionPolicies = {}) {
    const actions = [...connector.readActions, ...connector.writeActions];
    const disabled = actions.filter(action => actionPolicies[action] === 'disabled');
    const askEveryTime = actions.filter(action => actionPolicies[action] === 'askEveryTime');
    const allowed = actions.filter(action => actionPolicies[action] === 'allowWhenUserInitiated');
    return {
      totalActions: actions.length,
      disabled: disabled.length,
      askEveryTime: askEveryTime.length,
      allowWhenUserInitiated: allowed.length,
      disabledActions: disabled,
      writeActionsRequiringConfirmation: connector.writeActions.filter(action => actionPolicies[action] === 'askEveryTime'),
    };
  }

  async function enrichConnector(connector, actionPolicies) {
    const guide = connectorGuide(connector.id, connector);
    const policySummary = connectorPolicySummary(connector, actionPolicies);
    const allActions = [...connector.readActions, ...connector.writeActions];
    const allDisabled = allActions.length > 0 && policySummary.disabled === allActions.length;
    // With unreadable permissions a revocation cannot be ruled out, so the raw
    // connection status would misstate whether the connector is usable.
    const effectiveStatus = connector.permissionsUnreadable ? 'unknown' : allDisabled ? 'disabled' : connector.status;
    return {
      ...connector,
      status: effectiveStatus,
      setupSteps: guide.setupSteps,
      revokeSteps: guide.revokeSteps,
      healthChecks: guide.healthChecks,
      leavesMachine: guide.leavesMachine,
      policySummary,
      setupState: connector.permissionsUnreadable ? 'unknown'
        : ['disabled', 'private-data-unreadable', 'status-unavailable'].includes(effectiveStatus) ? effectiveStatus
        : connector.status === 'connected' || connector.status === 'available'
          ? 'ready'
          : connector.status === 'browser-managed' || connector.status === 'permission-required'
            ? 'needs-user-permission'
            : 'needs-configuration',
      commercialNote: connector.writeActions.length
        ? 'External writes remain staged or confirmation-gated by default.'
        : 'Read-only or local playback connector.',
    };
  }

  // Pass { permissions } to reuse a read that already happened; null means the
  // saved permissions could not be read, so every action policy is 'unknown'.
  async function connectorRows(args = {}, options = {}) {
    const [permissions, orchestration, gmail, messagesAccess, teamsAccess, waveConnection] = await Promise.all([
      'permissions' in options ? options.permissions : readActionPermissions(),
      typeof getOrchestrationStatus === 'function' ? getOrchestrationStatus().catch(() => ({})) : Promise.resolve({}),
      typeof getGmailStatus === 'function' ? getGmailStatus().catch(() => ({ ok: false, status: 'status-unavailable', message: 'Gmail status could not be read.' })) : Promise.resolve({}),
      typeof getMessagesAccess === 'function' ? Promise.resolve().then(getMessagesAccess).catch(() => ({})) : Promise.resolve({}),
      typeof getTeamsAccess === 'function' ? Promise.resolve().then(getTeamsAccess).catch(() => ({})) : Promise.resolve({}),
      typeof getWaveConnection === 'function' ? Promise.resolve().then(getWaveConnection).catch(() => ({})) : Promise.resolve({}),
    ]);
    const security = typeof getSecurityStatus === 'function' ? getSecurityStatus() : {};
    const memoryConnectorRows = typeof getMemoryConnectorDefinitions === 'function'
      ? await Promise.resolve(getMemoryConnectorDefinitions()).then(entries => (
        (Array.isArray(entries) ? entries : [])
          .filter(entry => entry && entry.builtIn !== true)
          .map(entry => ({
            id: entry.id,
            name: entry.name,
            category: 'memory',
            externalMemory: true,
            configured: Boolean(entry.configured && entry.enabled),
            status: entry.enabled === false
              ? 'disabled'
              : entry.configured ? 'connected' : 'missing-config',
            readActions: ['search_memories', 'list_memory_connectors'],
            writeActions: ['add_memory_connector', 'update_memory_connector', 'remove_memory_connector'],
            riskLevel: 'high',
            setupHint: `External MCP memory server (${entry.syncMode}). Memory content leaves this machine when mirroring or searching.`,
            syncMode: entry.syncMode,
          }))
      )).catch(() => [])
      : [];
    const connectors = await Promise.all(connectorBaseDefinitions({
      adapters: orchestration.adapters || {},
      security,
      gmail,
      messages: messagesAccess,
      teams: teamsAccess,
      waveConnection,
      wave: typeof getWaveAdapterStatus === 'function' ? getWaveAdapterStatus() : {},
      waveApi: typeof getWaveApiStatus === 'function' ? getWaveApiStatus() : {},
      ob1: typeof getOB1AdapterStatus === 'function' ? getOB1AdapterStatus() : {},
    }).concat(memoryConnectorRows).map(async connector => {
      const actionPolicies = Object.fromEntries(
        [...connector.readActions, ...connector.writeActions].map(action => [
          action,
          permissions === null
            ? 'unknown'
            : effectiveActionPolicy(action, permissions) || (connector.writeActions.includes(action) ? 'askEveryTime' : 'allowWhenUserInitiated'),
        ])
      );
      return enrichConnector({
        ...connector,
        ...(permissions === null ? { permissionsUnreadable: true } : {}),
        requiresConfirmation: permissions === null ? null : connector.writeActions.some(action => actionPolicies[action] === 'askEveryTime'),
        actionPolicies,
        disabledActions: Object.entries(actionPolicies).filter(([, policy]) => policy === 'disabled').map(([action]) => action),
        lastSuccessfulCheck: connector.configured === true || connector.status === 'connected' ? nowIso() : '',
      }, actionPolicies);
    }));
    const category = String(args.category || '').trim();
    return category ? connectors.filter(connector => connector.category === category) : connectors;
  }

  function connectorReadiness(connector) {
    if (!connector) return { status: 'missing', score: 0, ready: false };
    if (connector.setupState === 'disabled' || connector.status === 'disabled') {
      return { status: 'disabled', score: 0, ready: false };
    }
    if (
      connector.setupState === 'ready'
      || connector.status === 'connected'
      || connector.status === 'available'
      || connector.status === 'browser-managed'
    ) {
      return { status: 'ready', score: 1, ready: true };
    }
    if (connector.setupState === 'needs-user-permission' || connector.status === 'permission-required') {
      return { status: 'needs-user-permission', score: 0.5, ready: false };
    }
    return { status: 'needs-configuration', score: 0, ready: false };
  }

  function actionPolicyFromConnectors(action, connectorsById) {
    for (const connector of connectorsById.values()) {
      if (connector?.actionPolicies && Object.prototype.hasOwnProperty.call(connector.actionPolicies, action)) {
        return connector.actionPolicies[action];
      }
    }
    return null;
  }

  function capabilityReadiness(capability, connectorsById) {
    const connectorRows = (capability.connectorIds || []).map(id => {
      const connector = connectorsById.get(id);
      const readiness = connectorReadiness(connector);
      return {
        id,
        name: connector?.name || id,
        status: readiness.status,
        setupState: connector?.setupState || readiness.status,
        configured: connector?.configured ?? false,
        riskLevel: connector?.riskLevel || capability.riskLevel,
        score: readiness.score,
      };
    });

    const disabledActions = (capability.actionIds || []).filter(action => actionPolicyFromConnectors(action, connectorsById) === 'disabled');
    if (disabledActions.length > 0) {
      return {
        ...capability,
        connectors: connectorRows,
        status: 'disabled',
        ready: false,
        readinessScore: 0,
        missing: [`Disabled action: ${disabledActions.join(', ')}`],
        warnings: [],
      };
    }

    const mode = capability.readinessMode || 'all';
    const scores = connectorRows.map(row => row.score);
    const anyReady = connectorRows.some(row => row.score === 1);
    const anyPartial = connectorRows.some(row => row.score > 0 && row.score < 1);
    const allReady = connectorRows.length === 0 || connectorRows.every(row => row.score === 1);
    const localReady = connectorRows.some(row => row.id === 'local-computer' && row.score === 1);
    const aiReady = connectorRows.some(row => ['openai', 'gemini'].includes(row.id) && row.score === 1);

    let readinessScore = 0;
    let status = 'needs-configuration';
    if (mode === 'optional') {
      readinessScore = 1;
      status = anyReady ? 'ready' : 'local-ready';
    } else if (mode === 'any') {
      readinessScore = anyReady ? 1 : anyPartial ? 0.5 : 0;
      status = anyReady ? 'ready' : anyPartial ? 'needs-user-permission' : 'needs-configuration';
    } else if (mode === 'any-ai-plus-local') {
      readinessScore = localReady && aiReady ? 1 : localReady || aiReady ? 0.5 : 0;
      status = localReady && aiReady ? 'ready' : localReady ? 'needs-ai-provider' : 'needs-local-permission';
    } else if (mode === 'local-first') {
      readinessScore = localReady ? 1 : 0;
      status = localReady ? 'ready' : 'needs-local-agent';
    } else {
      readinessScore = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : 1;
      status = allReady ? 'ready' : anyPartial ? 'needs-user-permission' : 'needs-configuration';
    }

    const missing = connectorRows
      .filter(row => row.score < 1 && !(mode === 'optional'))
      .map(row => `${row.name}: ${row.status}`);
    const warnings = capability.leavesMachine
      ? ['Can send user content, prompts, transcripts, frames, or metadata to configured external services when user-initiated.']
      : [];

    return {
      ...capability,
      connectors: connectorRows,
      status,
      ready: readinessScore >= 1,
      readinessScore,
      missing,
      warnings,
    };
  }

  function profileReadiness(profile, capabilitiesById) {
    const capabilities = (profile.capabilityIds || [])
      .map(id => capabilitiesById.get(id))
      .filter(Boolean);
    const score = capabilities.length
      ? capabilities.reduce((sum, capability) => sum + Number(capability.readinessScore || 0), 0) / capabilities.length
      : 1;
    const notReady = capabilities.filter(capability => Number(capability.readinessScore || 0) < 1);
    const externalCapabilityCount = capabilities.filter(capability => capability.leavesMachine).length;
    const disabledCount = capabilities.filter(capability => capability.status === 'disabled').length;
    const status = disabledCount > 0
      ? 'blocked'
      : score >= 0.85
        ? 'ready'
        : score >= 0.5
          ? 'partial'
          : 'needs-setup';
    const nextCapability = notReady[0];

    return {
      ...profile,
      status,
      readinessScore: Number(score.toFixed(2)),
      readyCount: capabilities.filter(capability => capability.ready).length,
      totalCount: capabilities.length,
      externalCapabilityCount,
      disabledCount,
      missing: notReady.slice(0, 6).flatMap(capability => capability.missing?.length ? capability.missing : [capability.name]),
      recommendedNextStep: nextCapability?.setupHint || 'Profile is ready enough for local use. Run the focused smoke tests before demoing it.',
      capabilities: capabilities.map(capability => ({
        id: capability.id,
        name: capability.name,
        category: capability.category,
        status: capability.status,
        readinessScore: capability.readinessScore,
        riskLevel: capability.riskLevel,
        leavesMachine: capability.leavesMachine,
      })),
    };
  }

  async function capabilityProfileStatus(args = {}) {
    const connectors = await connectorRows({});
    const connectorsById = new Map(connectors.map(connector => [connector.id, connector]));
    const capabilities = JASPER_CAPABILITY_CATALOG.map(capability => capabilityReadiness(capability, connectorsById));
    const capabilitiesById = new Map(capabilities.map(capability => [capability.id, capability]));
    const requestedProfileId = String(args.profileId || args.id || '').trim();
    const profiles = JASPER_PROFILE_CATALOG
      .filter(profile => !requestedProfileId || profile.id === requestedProfileId)
      .map(profile => profileReadiness(profile, capabilitiesById));
    const readyProfiles = profiles.filter(profile => profile.status === 'ready').length;
    const blockedProfiles = profiles.filter(profile => profile.status === 'blocked').length;

    return {
      ok: true,
      message: `Jasper capability registry loaded: ${readyProfiles}/${profiles.length} profile${profiles.length === 1 ? '' : 's'} ready.`,
      catalogVersion: '1.0.0',
      generatedAt: nowIso(),
      summary: {
        capabilities: capabilities.length,
        profiles: profiles.length,
        readyProfiles,
        blockedProfiles,
        externalCapabilities: capabilities.filter(capability => capability.leavesMachine).length,
      },
      capabilities,
      profiles,
    };
  }

  function setupActionForConnector(connector, capability) {
    if (!connector) return null;
    if (connector.setupState === 'disabled' || connector.status === 'disabled') {
      return {
        label: `Restore ${connector.name}`,
        action: 'restore_connector',
        args: { connectorId: connector.id },
        requiresConfirmation: false,
        expectedResult: 'Restores Jasper action policies to secure defaults. External account access still follows the connector setup guide.',
      };
    }
    if (connector.id === 'gmail' && ['needs-configuration', 'needs-user-permission'].includes(connector.setupState)) {
      return {
        label: 'Connect Gmail',
        action: 'start_email_oauth',
        args: {},
        requiresConfirmation: false,
        expectedResult: "Opens Google approval when Jasper's Google OAuth app is configured; otherwise reports app-owner setup required.",
      };
    }
    if (['mac-messages', 'microsoft-teams'].includes(connector.id)) {
      return {
        label: 'Run Diagnostic',
        action: 'profile_setup_diagnostics',
        args: { connectorId: connector.id },
        requiresConfirmation: false,
        expectedResult: 'Runs a read-only setup diagnostic and returns the next permission step.',
      };
    }
    if (connector.id === 'mobile-companion' && connector.setupState !== 'ready') {
      return {
        label: 'Create Pairing Code',
        action: 'create_mobile_pairing_code',
        args: { confirmed: true },
        requiresConfirmation: true,
        expectedResult: 'Creates a short-lived local pairing code for the companion device.',
      };
    }
    if (connector.id === 'local-computer' && capability?.id === 'local-agent') {
      return {
        label: 'Check Runtime',
        action: 'runtime_status',
        args: {},
        requiresConfirmation: false,
        expectedResult: 'Reports local agent, UI, provider, storage, and workflow readiness.',
      };
    }
    return null;
  }

  async function profileSetupGuide(args = {}) {
    const profileId = String(args.profileId || args.id || '').trim();
    if (!profileId) return { ok: false, message: 'profile_setup_guide requires profileId.' };

    const connectors = await connectorRows({});
    const connectorsById = new Map(connectors.map(connector => [connector.id, connector]));
    const capabilities = JASPER_CAPABILITY_CATALOG.map(capability => capabilityReadiness(capability, connectorsById));
    const capabilitiesById = new Map(capabilities.map(capability => [capability.id, capability]));
    const profileDefinition = JASPER_PROFILE_CATALOG.find(profile => profile.id === profileId);
    if (!profileDefinition) return { ok: false, message: `Profile ${profileId} was not found.` };

    const profile = profileReadiness(profileDefinition, capabilitiesById);
    const gapCapabilities = (profileDefinition.capabilityIds || [])
      .map(id => capabilitiesById.get(id))
      .filter(capability => capability && Number(capability.readinessScore || 0) < 1);
    const setupSteps = [];
    const seen = new Set();

    for (const capability of gapCapabilities) {
      for (const connectorRef of capability.connectors || []) {
        if (Number(connectorRef.score || 0) >= 1) continue;
        const connector = connectorsById.get(connectorRef.id);
        const key = `${capability.id}:${connectorRef.id}:${connectorRef.status}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const guide = connectorGuide(connectorRef.id);
        const localAction = setupActionForConnector(connector, capability);
        setupSteps.push({
          id: `setup:${profile.id}:${capability.id}:${connectorRef.id}`,
          profileId: profile.id,
          capabilityId: capability.id,
          capabilityName: capability.name,
          connectorId: connectorRef.id,
          connectorName: connector?.name || connectorRef.name || connectorRef.id,
          status: connectorRef.status,
          setupState: connector?.setupState || connectorRef.setupState || connectorRef.status,
          riskLevel: connector?.riskLevel || capability.riskLevel,
          leavesMachine: Boolean(capability.leavesMachine || (guide.leavesMachine || []).length),
          setupSteps: guide.setupSteps || [],
          healthChecks: guide.healthChecks || [],
          leavesMachineNotes: guide.leavesMachine || [],
          disabledActions: connector?.disabledActions || [],
          readActions: connector?.readActions || [],
          writeActions: connector?.writeActions || [],
          actionPolicies: connector?.actionPolicies || {},
          localAction,
          canRunInJasper: Boolean(localAction),
          recommendedAction: localAction?.label || (connectorRef.status === 'needs-user-permission'
            ? 'Grant the required macOS or app permission, then refresh profiles.'
            : 'Complete the connector setup steps, then refresh profiles.'),
        });
      }
    }

    return {
      ok: true,
      message: setupSteps.length
        ? `${profile.name} has ${setupSteps.length} setup item${setupSteps.length === 1 ? '' : 's'} to review.`
        : `${profile.name} is ready enough for local use.`,
      generatedAt: nowIso(),
      profile,
      profileId: profile.id,
      profileName: profile.name,
      status: profile.status,
      readinessScore: profile.readinessScore,
      setupSteps,
      nextStep: setupSteps[0]?.recommendedAction || profile.recommendedNextStep,
      riskSummary: {
        externalSetupItems: setupSteps.filter(step => step.leavesMachine).length,
        highRiskSetupItems: setupSteps.filter(step => step.riskLevel === 'high').length,
        runnableSetupItems: setupSteps.filter(step => step.canRunInJasper).length,
      },
    };
  }

  async function checkConnector(args = {}) {
    const id = String(args.connectorId || args.id || '').trim();
    if (!id) return { ok: false, message: 'check_connector requires connectorId.' };
    const connectors = await connectorRows({});
    const connector = connectors.find(item => item.id === id);
    if (!connector) return { ok: false, message: `Connector ${id} was not found.` };
    // External memory connectors support a live read-only round trip.
    const liveCheck = connector.externalMemory && typeof checkMemoryConnector === 'function'
      ? await Promise.resolve(checkMemoryConnector(id)).catch(error => ({ ok: false, message: error instanceof Error ? error.message : String(error) }))
      : null;
    const ready = liveCheck
      ? liveCheck.ok === true
      : connector.setupState === 'ready' || connector.status === 'browser-managed';
    const checks = connector.healthChecks.map(label => ({
      label,
      status: ready ? 'pass' : connector.setupState === 'disabled' ? 'blocked' : 'needs-attention',
    }));
    return {
      ok: true,
      message: liveCheck
        ? liveCheck.message
        : ready
          ? `${connector.name} is ready or browser-managed.`
          : `${connector.name} needs setup or permission before full use.`,
      connector,
      checks,
      ready,
      ...(liveCheck ? { liveCheck } : {}),
    };
  }

  async function revokeConnector(args = {}) {
    const id = String(args.connectorId || args.id || '').trim();
    if (!id) return { ok: false, message: 'revoke_connector requires connectorId.' };
    const connectors = await connectorRows({});
    const connector = connectors.find(item => item.id === id);
    if (!connector) return { ok: false, message: `Connector ${id} was not found.` };
    // External memory connectors fail closed at the source: disabling the
    // connector itself stops all mirror and search traffic immediately.
    if (connector.externalMemory && typeof disableMemoryConnector === 'function') {
      await Promise.resolve(disableMemoryConnector(id)).catch(() => undefined);
      return {
        ok: true,
        message: `${connector.name} disabled. No further memory content will be sent to it. Follow the revoke steps to remove external account access.`,
        connectorId: connector.id,
        disabledActions: [],
        revokeSteps: connector.revokeSteps,
      };
    }
    const disabledAt = nowIso();
    await withFeatureFile(files.actionPermissions, async () => {
      const permissions = await readActionPermissions();
      for (const action of [...connector.readActions, ...connector.writeActions]) {
        permissions[action] = {
          action,
          policy: 'disabled',
          reason: String(args.reason || `Connector ${connector.name} revoked from Jasper Connections.`),
          updatedAt: disabledAt,
          updatedBy: String(args.updatedBy || 'user'),
        };
      }
      await writeJson(files.actionPermissions, permissions);
    });
    return {
      ok: true,
      message: `${connector.name} actions disabled in Jasper. Follow the revoke steps to remove external account access.`,
      connectorId: connector.id,
      disabledActions: [...connector.readActions, ...connector.writeActions],
      revokeSteps: connector.revokeSteps,
    };
  }

  async function restoreConnector(args = {}) {
    const id = String(args.connectorId || args.id || '').trim();
    if (!id) return { ok: false, message: 'restore_connector requires connectorId.' };
    const connectors = await connectorRows({});
    const connector = connectors.find(item => item.id === id);
    if (!connector) return { ok: false, message: `Connector ${id} was not found.` };
    if (connector.externalMemory) {
      return { ok: false, status: 'dashboard_confirmation_required', message: 'Open Memory settings and confirm the endpoint and sync mode before enabling this external connector.' };
    }
    const actions = [...connector.readActions, ...connector.writeActions];
    await withFeatureFile(files.actionPermissions, async () => {
      const permissions = await readActionPermissions();
      for (const action of actions) delete permissions[action];
      await writeJson(files.actionPermissions, permissions);
    });
    const restored = (await connectorRows({})).find(item => item.id === id) || connector;
    return {
      ok: true,
      message: `${connector.name} Jasper action policies restored to secure defaults.`,
      connector: restored,
      restoredActions: actions,
    };
  }

  async function savePermissions(changes, args, tightenOnly) {
    const updatedAt = nowIso();
    const records = changes.map(({ action, policy }) => ({
      action,
      policy,
      reason: String(args.reason || ''),
      updatedAt,
      updatedBy: String(args.updatedBy || 'user'),
    }));
    return withFeatureFile(files.actionPermissions, async () => {
      const permissions = await readActionPermissions();
      const rank = { disabled: 0, askEveryTime: 1, allowWhenUserInitiated: 2 };
      if (tightenOnly && changes.some(({ action, policy }) => rank[policy] > rank[effectiveActionPolicy(action, permissions) || 'allowWhenUserInitiated'])) return null;
      for (const record of records) permissions[record.action] = record;
      await writeJson(files.actionPermissions, permissions);
      return records;
    });
  }

  async function setActionPermission(args = {}, { tightenOnly = false } = {}) {
    if (!Array.isArray(args.actions)) {
      const action = String(args.action || '').trim();
      if (!action) return { ok: false, message: 'set_action_permission requires an action.' };
      const saved = await savePermissions([{ action, policy: normalizePolicy(args.policy) }], args, tightenOnly);
      if (!saved) return hostApprovalUnavailable();
      const [permission] = saved;
      return { ok: true, message: `Permission for ${action} set to ${permission.policy}.`, permission };
    }
    const changes = args.actions.map(entry => ({ action: String(entry?.action || '').trim(), policy: entry?.policy }));
    if (changes.length < 1 || changes.length > MAX_PERMISSION_BATCH) {
      return { ok: false, status: 'invalid_permission_change', message: `set_action_permission changes 1 to ${MAX_PERMISSION_BATCH} actions at once. Nothing was changed.` };
    }
    const invalid = changes.find(change => !ACTION_NAME_PATTERN.test(change.action) || !PERMISSION_POLICIES.has(change.policy));
    if (invalid) {
      return {
        ok: false,
        status: 'invalid_permission_change',
        message: `set_action_permission could not apply ${invalid.action.slice(0, 80) || 'an entry without an action'}: each entry needs an action name and a policy of disabled, askEveryTime or allowWhenUserInitiated. Nothing was changed.`,
      };
    }
    const permissions = await savePermissions(changes, args, tightenOnly);
    if (!permissions) return hostApprovalUnavailable();
    return {
      ok: true,
      message: `Permissions for ${permissions.length} actions set: ${permissions.map(permission => `${permission.action}=${permission.policy}`).join(', ')}.`,
      permissions,
    };
  }

  async function beforeAction(action, args = {}) {
    const normalizedAction = String(action || '').trim();
    if (!normalizedAction || ['set_action_permission', 'restore_connector', 'cancel_local_data_deletion', 'set_kill_switch'].includes(normalizedAction)) return { allowed: true };
    let permissions;
    try {
      permissions = await readActionPermissions();
    } catch {
      // The user's revocations are unknown, so fail closed for every action
      // outside the bounded recovery set, whatever its risk level. Recovery
      // actions run under their default policies, so default confirmations
      // and their handlers' typed phrases still apply.
      if (!UNREADABLE_PERMISSIONS_RECOVERY_ACTIONS.has(normalizedAction)) {
        const location = featureFileLocation(files.actionPermissions);
        return {
          allowed: false,
          status: 'action_permissions_unreadable',
          httpStatus: 503,
          risk: riskFor(normalizedAction),
          message: `${normalizedAction} is blocked because Jasper could not read its saved action permissions (${location}). Restore or repair that file to continue.`,
        };
      }
      permissions = {};
    }
    const policy = effectiveActionPolicy(normalizedAction, permissions);
    if (policy === 'disabled') {
      return {
        allowed: false,
        status: 'action_disabled',
        httpStatus: 403,
        risk: riskFor(normalizedAction),
        message: `${normalizedAction} is disabled in Jasper Connections.`,
      };
    }
    if (policy === 'askEveryTime' && args?.confirmed !== true) {
      // Actions with a built-in stage/confirm protocol must be allowed to run
      // their staging step: the un-confirmed call performs no external write
      // (the handler only records the pending request and asks the user to
      // confirm), and the actual write still requires confirmed: true here.
      // Blocking the staging call would make these actions impossible to
      // complete: the confirm call would always find nothing staged.
      if (STAGED_CONFIRMATION_ACTIONS.has(normalizedAction)) {
        return { allowed: true, policy, staging: true, args };
      }
      return {
        allowed: false,
        status: 'confirmation_required',
        httpStatus: 409,
        risk: riskFor(normalizedAction),
        policy,
        requiresConfirmation: true,
        message: `${normalizedAction} needs explicit permission. Ask the user to confirm, then retry with confirmed: true, or change its policy in Jasper Connections.`,
      };
    }
    return { allowed: true, policy: policy || '', args };
  }

  async function startWorkflowRecording(args = {}) {
    const recording = {
      id: makeId('wf_recording'),
      name: String(args.name || args.title || 'Untitled Jasper workflow').trim(),
      description: String(args.description || ''),
      triggerPhrases: normalizeTags(args.triggerPhrases || args.triggers || []),
      requiredConnectors: normalizeTags(args.requiredConnectors || []),
      riskLevel: String(args.riskLevel || 'medium'),
      steps: [],
      status: 'recording',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    await withFeatureFile(files.workflowRecording, () => writeJson(files.workflowRecording, recording));
    return { ok: true, message: `Teach Jasper recording started for "${recording.name}".`, recording };
  }

  async function readActiveWorkflowRecording() {
    const recording = await readJson(files.workflowRecording, null);
    if (!recording || recording.status !== 'recording') return null;
    return recording;
  }

  async function recordWorkflowStep(args = {}) {
    return withFeatureFile(files.workflowRecording, async () => {
      const recording = await readActiveWorkflowRecording();
      if (!recording) return { ok: false, message: 'No Teach Jasper recording is active.' };
      const stepType = String(args.type || args.stepType || 'checkpoint').trim();
      const step = {
        id: makeId('wf_step'),
        type: ['prompt', 'tool_call', 'native_context', 'confirmation', 'checkpoint'].includes(stepType) ? stepType : 'checkpoint',
        title: String(args.title || args.label || stepType).trim(),
        prompt: String(args.prompt || args.instruction || ''),
        action: String(args.action || ''),
        args: publicArgs(args.args || args.actionArgs || {}),
        requiresConfirmation: args.requiresConfirmation === true || WRITE_ACTIONS.has(String(args.action || '')),
        riskLevel: String(args.riskLevel || riskFor(args.action || 'run_workflow')),
        createdAt: nowIso(),
      };
      recording.steps.push(step);
      recording.updatedAt = nowIso();
      await writeJson(files.workflowRecording, recording);
      return { ok: true, message: `Recorded workflow step "${step.title}".`, recording, step };
    });
  }

  function defaultPrepDaySteps() {
    return [
      { id: makeId('wf_step'), type: 'tool_call', title: 'Read today calendar', action: 'read_macos_calendar_events', args: { lookAheadDays: 1 }, requiresConfirmation: false, riskLevel: 'low', createdAt: nowIso() },
      { id: makeId('wf_step'), type: 'tool_call', title: 'List open reminders', action: 'list_reminders', args: { status: 'open', limit: 20 }, requiresConfirmation: false, riskLevel: 'low', createdAt: nowIso() },
      { id: makeId('wf_step'), type: 'tool_call', title: 'List open todos', action: 'list_todos', args: { status: 'open', limit: 20 }, requiresConfirmation: false, riskLevel: 'low', createdAt: nowIso() },
      { id: makeId('wf_step'), type: 'tool_call', title: 'Load latest meeting actions', action: 'list_meetings', args: { query: 'latest', limit: 1 }, requiresConfirmation: false, riskLevel: 'low', createdAt: nowIso() },
      { id: makeId('wf_step'), type: 'checkpoint', title: 'Draft daily plan', prompt: 'Summarize schedule, open commitments, meeting actions, and the recommended next move.', requiresConfirmation: false, riskLevel: 'low', createdAt: nowIso() },
    ];
  }

  async function stopWorkflowRecording(args = {}) {
    return withFeatureFile(files.workflowRecording, () => withFeatureFile(files.workflowTemplates, async () => {
      const recording = await readActiveWorkflowRecording();
      if (!recording) return { ok: false, message: 'No Teach Jasper recording is active.' };
      const templates = await readJson(files.workflowTemplates, []);
      const steps = recording.steps.length ? recording.steps : (args.seedPrepDay === true ? defaultPrepDaySteps() : []);
      if (!steps.length) return { ok: false, message: 'Record at least one high-level step before saving a workflow template.' };
      const template = {
        id: makeId('wf_template'),
        name: String(args.name || recording.name).trim(),
        description: String(args.description || recording.description || 'Recorded Teach Jasper workflow.'),
        triggerPhrases: normalizeTags(args.triggerPhrases || recording.triggerPhrases),
        steps,
        requiredConnectors: normalizeTags(args.requiredConnectors || recording.requiredConnectors),
        riskLevel: String(args.riskLevel || recording.riskLevel || 'medium'),
        createdAt: recording.createdAt,
        updatedAt: nowIso(),
      };
      templates.unshift(template);
      await writeJson(files.workflowTemplates, templates.slice(0, 100));
      await writeJson(files.workflowRecording, { ...recording, status: 'saved', templateId: template.id, updatedAt: nowIso() });
      return { ok: true, message: `Saved workflow template "${template.name}".`, template };
    }));
  }

  async function listWorkflowTemplates(args = {}) {
    const templates = await readJson(files.workflowTemplates, []);
    const limit = clampNumber(args.limit, 1, 100, 20);
    return {
      ok: true,
      message: `Found ${Math.min(templates.length, limit)} workflow template${templates.length === 1 ? '' : 's'}.`,
      workflowTemplates: templates.slice(0, limit),
      activeRecording: await readActiveWorkflowRecording(),
    };
  }

  async function getWorkflowTemplate(templateId) {
    const templates = await readJson(files.workflowTemplates, []);
    return templates.find(template => template.id === templateId || makeSlug(template.name) === makeSlug(templateId));
  }

  async function runWorkflowTemplate(args = {}) {
    const templateId = String(args.templateId || args.id || args.name || '').trim();
    const template = await getWorkflowTemplate(templateId);
    if (!template) return { ok: false, message: 'Workflow template was not found.' };
    await notificationCenter?.queueNotification?.({
      type: 'workflow_template.staged',
      source: 'workflow-template',
      priority: 'normal',
      message: `Workflow template "${template.name}" was staged.`,
      spokenText: `I staged ${template.name}.`,
      dedupeKey: `workflow-template:${template.id}:${Date.now()}`,
      metadata: { templateId: template.id },
    }).catch(() => undefined);
    return {
      ok: true,
      message: `Workflow template "${template.name}" staged with ${template.steps.length} step${template.steps.length === 1 ? '' : 's'}.`,
      template,
      staged: true,
      requiresConfirmation: template.steps.some(step => step.requiresConfirmation),
    };
  }

  async function runWorkflowTemplateJob(args = {}) {
    const result = await runWorkflowTemplate(args);
    if (!result.ok) {
      return { ...result, workflow: 'workflow_template', status: 'failed', steps: [] };
    }
    const steps = result.template.steps.map(step => ({
      id: step.id || makeSlug(step.title),
      status: step.requiresConfirmation ? 'staged' : 'passed',
      at: nowIso(),
      title: step.title,
      action: step.action,
      requiresConfirmation: step.requiresConfirmation,
    }));
    return {
      ok: true,
      workflow: 'workflow_template',
      status: 'passed',
      message: result.message,
      steps,
      templateId: result.template.id,
      projectType: 'workflow-template',
    };
  }

  async function startLifelogSession(args = {}) {
    const sessionType = String(args.sessionType || args.type || 'focus').trim();
    const record = {
      id: makeId('lifelog'),
      type: 'lifelog_session',
      sessionType,
      title: String(args.title || `${sessionType.replace(/[-_]+/g, ' ')} session`).trim(),
      captureTypes: normalizeTags(args.captureTypes || ['manual-notes']),
      sourceReferences: normalizeTags(args.sourceReferences || []),
      status: 'active',
      startedAt: nowIso(),
      stoppedAt: '',
      events: [],
      summary: '',
      decisions: [],
      actionItems: [],
      artifactPath: '',
    };
    await withFeatureFile(files.lifelogSessions, async () => {
      const sessions = await readJson(files.lifelogSessions, []);
      sessions.unshift(record);
      await writeJson(files.lifelogSessions, sessions.slice(0, 200));
    });
    return { ok: true, message: `Lifelog session started: ${record.title}.`, lifelogSession: record };
  }

  async function appendLifelogEvent(args = {}) {
    return withFeatureFile(files.lifelogSessions, async () => {
      const sessions = await readJson(files.lifelogSessions, []);
      const id = String(args.sessionId || args.id || '').trim();
      const index = id
        ? sessions.findIndex(session => session.id === id)
        : sessions.findIndex(session => ACTIVE_SESSION_STATUSES.has(session.status));
      if (index < 0) return { ok: false, message: 'No active lifelog session matched that request.' };
      const content = String(args.content || args.text || args.note || '').trim();
      if (!content) return { ok: false, message: 'append_lifelog_event requires event content.' };
      const event = {
        id: makeId('lifelog_event'),
        type: String(args.type || args.eventType || 'note'),
        content,
        source: String(args.source || 'manual'),
        createdAt: nowIso(),
        sourceReference: String(args.sourceReference || ''),
      };
      sessions[index].events = Array.isArray(sessions[index].events) ? sessions[index].events.concat(event) : [event];
      sessions[index].updatedAt = nowIso();
      await writeJson(files.lifelogSessions, sessions);
      return { ok: true, message: 'Lifelog event appended.', lifelogSession: sessions[index], event };
    });
  }

  function summarizeLifelog(record) {
    const events = Array.isArray(record.events) ? record.events : [];
    const content = events.map(event => event.content).join(' ');
    const actionItems = events
      .filter(event => /\b(todo|follow up|action|next)\b/i.test(event.content))
      .slice(0, 8)
      .map(event => ({ title: event.content.slice(0, 140), sourceEventId: event.id }));
    const decisions = events
      .filter(event => /\b(decided|decision|approved|chose)\b/i.test(event.content))
      .slice(0, 8)
      .map(event => event.content.slice(0, 180));
    return {
      summary: events.length
        ? `${record.title} captured ${events.length} event${events.length === 1 ? '' : 's'} across ${record.captureTypes?.join(', ') || 'manual notes'}. ${content.slice(0, 260)}`
        : `${record.title} ended without captured events.`,
      decisions,
      actionItems,
    };
  }

  function lifelogArtifactBody(record) {
    return [
      `# ${record.title}`,
      '',
      `- Type: ${record.sessionType}`,
      `- Started: ${record.startedAt}`,
      `- Stopped: ${record.stoppedAt || ''}`,
      `- Capture: ${Array.isArray(record.captureTypes) ? record.captureTypes.join(', ') : 'manual-notes'}`,
      '',
      '## Summary',
      '',
      record.summary || 'No summary.',
      '',
      '## Decisions',
      '',
      ...(record.decisions?.length ? record.decisions.map(item => `- ${item}`) : ['- None captured.']),
      '',
      '## Action Items',
      '',
      ...(record.actionItems?.length ? record.actionItems.map(item => `- [ ] ${item.title || item}`) : ['- None captured.']),
      '',
      '## Events',
      '',
      ...(record.events?.length ? record.events.map(event => `- ${event.createdAt} [${event.type}] ${event.content}`) : ['- None captured.']),
    ].join('\n');
  }

  async function writeLifelogArtifact(record) {
    const date = String(record.startedAt || nowIso()).slice(0, 10);
    const fileName = `${date}-${record.id}-${makeSlug(record.title || 'lifelog')}.md`;
    const fullPath = path.join(storageRoot, 'Lifelog', fileName);
    const body = lifelogArtifactBody(record);
    await atomicWriteFile(fullPath, `${body.trim()}\n`);
    return fullPath;
  }

  async function stopLifelogSession(args = {}) {
    return withFeatureFile(files.lifelogSessions, async () => {
      const sessions = await readJson(files.lifelogSessions, []);
      const id = String(args.sessionId || args.id || '').trim();
      const index = id
        ? sessions.findIndex(session => session.id === id)
        : sessions.findIndex(session => ACTIVE_SESSION_STATUSES.has(session.status));
      if (index < 0) return { ok: false, message: 'No active lifelog session matched that request.' };
      const summary = summarizeLifelog(sessions[index]);
      sessions[index] = {
        ...sessions[index],
        ...summary,
        status: 'complete',
        stoppedAt: nowIso(),
        updatedAt: nowIso(),
      };
      sessions[index].artifactPath = await writeLifelogArtifact(sessions[index]);
      await writeJson(files.lifelogSessions, sessions);
      await appendMemoryLog?.('lifelog', sessions[index].title, `- Type: ${sessions[index].sessionType}\n- Events: ${sessions[index].events.length}\n- Artifact: ${sessions[index].artifactPath}`).catch(() => undefined);
      return { ok: true, message: `Lifelog session saved: ${sessions[index].title}.`, lifelogSession: sessions[index] };
    });
  }

  async function summarizeLifelogSession(args = {}) {
    const sessions = await readJson(files.lifelogSessions, []);
    const id = String(args.sessionId || args.id || '').trim();
    const record = sessions.find(session => session.id === id) || sessions[0];
    if (!record) return { ok: false, message: 'No lifelog sessions found.' };
    return { ok: true, message: 'Lifelog session summarized.', lifelogSession: { ...record, ...summarizeLifelog(record) } };
  }

  async function listLifelogSessions(args = {}) {
    const sessions = await readJson(files.lifelogSessions, []);
    const limit = clampNumber(args.limit, 1, 100, 20);
    return { ok: true, message: `Found ${Math.min(sessions.length, limit)} lifelog session${sessions.length === 1 ? '' : 's'}.`, activeCount: sessions.filter(session => session.status === 'active').length, lifelogSessions: sessions.slice(0, limit) };
  }

  async function exportLifelogSession(args = {}) {
    const sessions = await readJson(files.lifelogSessions, []);
    const id = String(args.sessionId || args.id || '').trim();
    const record = sessions.find(session => session.id === id) || sessions[0];
    if (!record) return { ok: false, message: 'No lifelog session found to export.' };
    const fileName = `${nowIso().slice(0, 10)}-${record.id}-${makeSlug(record.title || 'lifelog')}-export.md`;
    const fullPath = path.join(storageRoot, 'Exports', fileName);
    const body = lifelogArtifactBody(record);
    await atomicWriteFile(fullPath, `${body.trim()}\n`);
    return { ok: true, message: `Exported lifelog session "${record.title}".`, path: fullPath, lifelogSession: record };
  }

  async function deleteLifelogSession(args = {}) {
    return withFeatureFile(files.lifelogSessions, async () => {
      const sessions = await readJson(files.lifelogSessions, []);
      const id = String(args.sessionId || args.id || '').trim();
      if (!id) return { ok: false, message: 'delete_lifelog_session requires sessionId.' };
      const record = sessions.find(session => session.id === id);
      if (!record) return { ok: false, message: 'Lifelog session was not found.' };
      const remaining = sessions.filter(session => session.id !== id);
      await writeJson(files.lifelogSessions, remaining);
      const removedPaths = [];
      for (const filePath of [record.artifactPath, record.sourcePath].filter(Boolean)) {
        await fs.unlink(filePath).then(() => removedPaths.push(filePath)).catch(() => undefined);
      }
      await appendMemoryLog?.('lifelog-delete', record.title || id, `- Session: ${id}\n- Removed files: ${removedPaths.length}`).catch(() => undefined);
      return { ok: true, message: `Deleted lifelog session "${record.title || id}".`, deletedSessionId: id, removedPaths };
    });
  }

  async function buildClosureQueue(args = {}) {
    const [todos, reminders, meetings, memories] = await Promise.all([
      readIndex('todos'),
      readIndex('reminders'),
      readIndex('meetings'),
      readIndex('memories'),
    ]);
    const now = Date.now();
    const items = [];
    const limitPerType = clampNumber(args.limitPerType, 1, 20, 8);
    const existingTodoKeys = new Set(todos
      .filter(todo => todo.status !== 'complete')
      .map(todo => `${makeSlug(todo.source || '')}:${makeSlug(todo.title || '')}`));
    for (const todo of todos.filter(item => item.status !== 'complete').slice(0, limitPerType)) {
      items.push({
        id: `closure-todo-${todo.id}`,
        source: 'todo',
        group: 'action item',
        title: todo.title,
        reason: todo.dueDate ? `Open todo due ${todo.dueDate}.` : 'Open todo without closure.',
        proposedAction: { action: 'complete_todo', args: { id: todo.id }, label: 'Mark todo complete when done' },
        riskLevel: 'medium',
        requiresConfirmation: true,
        dueAt: todo.dueDate || '',
        status: 'suggested',
        sourceId: todo.id,
        createdAt: nowIso(),
      });
    }
    for (const reminder of reminders.filter(item => item.status !== 'complete').slice(0, limitPerType)) {
      const dueAt = Date.parse(reminder.dueDate || '');
      if (!reminder.dueDate || Number.isNaN(dueAt) || dueAt > now) continue;
      items.push({
        id: `closure-reminder-${reminder.id}`,
        source: 'reminder',
        group: 'stale reminder',
        title: reminder.title,
        reason: `Reminder is due or overdue: ${reminder.dueDate}.`,
        proposedAction: { action: 'complete_reminder', args: { id: reminder.id }, label: 'Mark reminder complete when resolved' },
        riskLevel: 'medium',
        requiresConfirmation: true,
        dueAt: reminder.dueDate || '',
        status: 'suggested',
        sourceId: reminder.id,
        createdAt: nowIso(),
      });
    }
    for (const meeting of meetings.slice(0, limitPerType)) {
      for (const actionItem of (Array.isArray(meeting.actionItems) ? meeting.actionItems : []).slice(0, 3)) {
        const title = actionItem.title || String(actionItem || '').trim();
        if (!title) continue;
        const todoKey = `${makeSlug(`meeting:${meeting.id}`)}:${makeSlug(title)}`;
        if (existingTodoKeys.has(todoKey)) continue;
        items.push({
          id: `closure-meeting-${meeting.id}-${makeSlug(title).slice(0, 40)}`,
          source: 'meeting',
          group: 'action item',
          title,
          reason: `Action item from ${meeting.title || 'meeting'}.`,
          proposedAction: { action: 'add_todo', args: { title, source: `meeting:${meeting.id}` }, label: 'Create or confirm follow-up todo' },
          riskLevel: 'medium',
          requiresConfirmation: true,
          dueAt: actionItem.dueDate || '',
          status: 'suggested',
          sourceId: meeting.id,
          createdAt: nowIso(),
        });
      }
    }
    for (const memory of memories.filter(item => Number(item.importance || 0) >= 8 && !item.archivedAt).slice(0, 4)) {
      items.push({
        id: `closure-memory-${memory.id}`,
        source: 'memory',
        group: 'memory follow-up',
        title: memory.title,
        reason: `High-importance memory may need an action or review.`,
        proposedAction: { action: 'review_memory', args: { id: memory.id }, label: 'Review memory provenance' },
        riskLevel: 'low',
        requiresConfirmation: false,
        dueAt: '',
        status: 'suggested',
        sourceId: memory.id,
        createdAt: nowIso(),
      });
    }
    const sorted = await withFeatureFile(files.closureQueue, async () => {
      const previousQueue = await readJson(files.closureQueue, []);
      const previousById = new Map(Array.isArray(previousQueue) ? previousQueue.map(item => [item.id, item]) : []);
      const seen = new Set();
      const merged = [];
      for (const item of items) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        const previous = previousById.get(item.id);
        if (previous?.status === 'dismissed' && args.includeDismissed !== true) continue;
        merged.push({
          ...item,
          status: previous?.status && previous.status !== 'suggested' ? previous.status : item.status,
          stagedAt: previous?.stagedAt || '',
          confirmedAt: previous?.confirmedAt || '',
          dismissedAt: previous?.dismissedAt || '',
          dismissReason: previous?.dismissReason || '',
          executedAction: previous?.executedAction || '',
          executedAt: previous?.executedAt || '',
          actionMessage: previous?.actionMessage || '',
        });
      }
      const ordered = merged.sort((a, b) => String(a.dueAt || '9999').localeCompare(String(b.dueAt || '9999')));
      await writeJson(files.closureQueue, ordered);
      return ordered;
    });
    return { ok: true, message: `Built closure queue with ${sorted.length} item${sorted.length === 1 ? '' : 's'}.`, closureItems: sorted };
  }

  async function mutateClosureItem(args = {}, updater) {
    return withFeatureFile(files.closureQueue, async () => {
      const queue = await readJson(files.closureQueue, []);
      const id = String(args.id || args.closureItemId || '').trim();
      const index = queue.findIndex(item => item.id === id);
      if (index < 0) return { ok: false, message: 'Closure item was not found. Build the closure queue first.' };
      queue[index] = updater(queue[index]);
      await writeJson(files.closureQueue, queue);
      return { ok: true, closureItem: queue[index] };
    });
  }

  async function stageClosureAction(args = {}) {
    const result = await mutateClosureItem(args, item => ({ ...item, status: 'staged', stagedAt: nowIso() }));
    return result.ok ? { ...result, message: `Closure item staged: ${result.closureItem.title}.` } : result;
  }

  // Confirming a closure item runs the step it proposes. Only these local
  // steps can run from the queue; anything else needs its own flow.
  const CLOSURE_RUNNABLE_ACTIONS = new Set(['complete_todo', 'complete_reminder', 'add_todo']);

  async function confirmClosureAction(args = {}) {
    const result = await withFeatureFile(files.closureQueue, async () => {
      const queue = await readJson(files.closureQueue, []);
      const id = String(args.id || args.closureItemId || '').trim();
      const index = queue.findIndex(item => item.id === id);
      if (index < 0) return { ok: false, message: 'Closure item was not found. Build the closure queue first.' };
      const item = queue[index];
      const action = String(item.proposedAction?.action || '').trim();
      const runnable = CLOSURE_RUNNABLE_ACTIONS.has(action);
      // Items confirmed before Confirm ran its step have no executedAt; let them run now.
      if (item.status === 'confirmed' && (item.executedAt || !runnable)) {
        return { ok: true, alreadyConfirmed: true, closureItem: item, message: `Closure item already confirmed: ${item.title}.` };
      }
      if (item.status === 'dismissed') {
        return { ok: false, closureItem: item, message: `Closure item was dismissed: ${item.title}. Rebuild the queue to bring it back.` };
      }
      let actionResult = null;
      if (runnable) {
        if (typeof runClosureAction !== 'function') {
          return { ok: false, closureItem: item, message: `Jasper can't run "${action}" from the closure queue here.` };
        }
        try {
          actionResult = await runClosureAction(action, { ...(item.proposedAction.args || {}) });
        } catch (error) {
          actionResult = { ok: false, message: error?.message || String(error) };
        }
        if (!actionResult?.ok) {
          queue[index] = { ...item, lastError: String(actionResult?.message || 'The step did not run.'), lastAttemptAt: nowIso() };
          await writeJson(files.closureQueue, queue);
          return {
            ok: false,
            closureItem: queue[index],
            actionResult,
            message: `Couldn't finish "${item.title}": ${queue[index].lastError}`,
          };
        }
      }
      const { lastError: _lastError, ...rest } = item;
      queue[index] = {
        ...rest,
        status: 'confirmed',
        confirmedAt: nowIso(),
        executedAction: actionResult ? action : '',
        executedAt: actionResult ? nowIso() : '',
        actionMessage: actionResult ? String(actionResult.message || '') : '',
      };
      await writeJson(files.closureQueue, queue);
      return { ok: true, closureItem: queue[index], actionResult };
    });
    if (!result.ok || result.alreadyConfirmed) return result;
    await notificationCenter?.queueNotification?.({
      type: 'closure.confirmed',
      source: 'closure-queue',
      priority: 'normal',
      message: `Closure action confirmed: ${result.closureItem.title}.`,
      spokenText: 'Closure action confirmed.',
      dedupeKey: `closure:${result.closureItem.id}:confirmed`,
      metadata: { closureItemId: result.closureItem.id, executedAction: result.closureItem.executedAction },
    }).catch(() => undefined);
    const done = result.actionResult?.message ? ` ${result.actionResult.message}` : '';
    return { ...result, message: `Closure item confirmed: ${result.closureItem.title}.${done}` };
  }

  async function dismissClosureItem(args = {}) {
    const result = await mutateClosureItem(args, item => ({ ...item, status: 'dismissed', dismissedAt: nowIso(), dismissReason: String(args.reason || '') }));
    return result.ok ? { ...result, message: `Closure item dismissed: ${result.closureItem.title}.` } : result;
  }

  function publicMemoryRecord(kind, record) {
    const mirroredTo = [...new Set([
      ...(Array.isArray(record.mirroredTo) ? record.mirroredTo : []),
      // Legacy records predate the connector list and only tracked OB1.
      ...(record.ob1Mirror?.ok || record.mirroredToOB1 ? ['ob1'] : []),
    ])];
    const mirroredToOB1 = mirroredTo.includes('ob1');
    return {
      kind,
      id: record.id,
      type: record.type || kind,
      title: record.title || record.summary || record.id,
      content: record.content || record.summary || record.notes || '',
      category: record.category || kind,
      source: record.source || '',
      tags: Array.isArray(record.tags) ? record.tags : [],
      importance: record.importance || '',
      createdAt: record.createdAt || '',
      updatedAt: record.updatedAt || '',
      archivedAt: record.archivedAt || '',
      status: record.status || '',
      path: record.path || '',
      sourcePath: record.sourcePath || '',
      relatedMemoryIds: Array.isArray(record.relatedMemoryIds) ? record.relatedMemoryIds : [],
      relatedMemories: Array.isArray(record.relatedMemories) ? record.relatedMemories : [],
      mirroredTo,
      mirroredToOB1,
      lastUsedAt: record.lastUsedAt || record.recalledAt || '',
      provenance: {
        source: record.source || '',
        sourcePath: record.sourcePath || '',
        path: record.path || '',
        createdAt: record.createdAt || '',
        updatedAt: record.updatedAt || '',
        lastUsedAt: record.lastUsedAt || record.recalledAt || '',
        relatedCount: (Array.isArray(record.relatedMemoryIds) ? record.relatedMemoryIds.length : 0)
          + (Array.isArray(record.relatedMemories) ? record.relatedMemories.length : 0),
        mirroredTo,
        mirroredToOB1,
      },
    };
  }

  const recordKinds = {
    memories: 'memory', todos: 'todo', reminders: 'reminder',
    meetings: 'meeting', conversations: 'conversation',
  };

  function recordKindForIndex(indexName) {
    return recordKinds[indexName];
  }

  function indexForRecordKind(kind) {
    const value = String(kind || 'memory').trim().toLowerCase();
    const indexName = Object.keys(recordKinds).find(index => index === value || recordKinds[index] === value);
    if (!indexName) throw new Error(`Unknown memory vault kind: ${value}`);
    return indexName;
  }

  async function listMemoryRecords(args = {}) {
    const kinds = String(args.kind || args.type || 'memories,todos,reminders,meetings,conversations')
      .split(',')
      .map(item => item.trim())
      .filter(Boolean);
    const includeArchived = args.includeArchived === true;
    const query = String(args.query || '').toLowerCase();
    const limit = clampNumber(args.limit, 1, 200, 50);
    const records = [];
    const availableKinds = [];
    const unavailableKinds = [];
    for (const kind of kinds) {
      const indexName = indexForRecordKind(kind);
      let values;
      try { values = await readIndex(indexName, { strict: true }); }
      catch { unavailableKinds.push(indexName); continue; }
      availableKinds.push(indexName);
      for (const record of values) {
        if (record && typeof record === 'object') records.push(publicMemoryRecord(recordKindForIndex(indexName), record));
      }
    }
    const matching = records
      .filter(record => includeArchived || isActiveRecord(record))
      .filter(record => !query || `${record.title} ${record.content} ${record.category} ${record.tags.join(' ')}`.toLowerCase().includes(query))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    const filtered = matching.slice(0, limit);
    const partial = unavailableKinds.length > 0;
    const warnings = partial ? [`Could not read these vault indexes: ${unavailableKinds.join(', ')}. Their records are unavailable; repair or restore those indexes before editing or exporting them.`] : [];
    const message = availableKinds.length
      ? `Found ${filtered.length} memory vault record${filtered.length === 1 ? '' : 's'}.${partial ? ' Some requested kinds are unavailable.' : ''}`
      : 'The requested memory vault indexes could not be read. No records are available from those kinds.';
    return { ok: availableKinds.length > 0, partial, message, records: filtered, availableKinds, unavailableKinds, warnings,
      totalMatched: partial ? null : matching.length, truncated: matching.length > limit, limit };
  }

  async function findIndexedRecord(kind, id) {
    const indexName = indexForRecordKind(kind);
    const records = await readIndex(indexName, { strict: true });
    const index = records.findIndex(record => String(record?.id || '') === String(id || ''));
    return { indexName, records, index, record: index >= 0 ? records[index] : null };
  }

  async function getMemoryRecord(args = {}) {
    const kind = String(args.kind || 'memory');
    const id = String(args.id || args.recordId || '').trim();
    if (!id) return { ok: false, message: 'get_memory_record requires an id.' };
    const result = await findIndexedRecord(kind, id);
    if (!result.record) return { ok: false, message: 'Memory vault record was not found.' };
    noteMemoryTouched?.(result.record.id, recordKindForIndex(result.indexName));
    return { ok: true, message: 'Memory vault record loaded.', record: publicMemoryRecord(recordKindForIndex(result.indexName), result.record) };
  }

  async function updateMemoryRecord(args = {}) {
    return withIndexTransaction(indexForRecordKind(args.kind || 'memory'), async () => {
      const kind = String(args.kind || 'memory');
      const id = String(args.id || args.recordId || '').trim();
      if (!id) return { ok: false, message: 'update_memory_record requires an id.' };
      const result = await findIndexedRecord(kind, id);
      if (!result.record) return { ok: false, message: 'Memory vault record was not found.' };
      if (result.indexName !== 'memories') return { ok: false, message: 'For v1, update_memory_record only edits memory records. Archive/delete handles governance for other records later.' };
      const record = {
        ...result.record,
        title: args.title !== undefined ? String(args.title).trim() : result.record.title,
        content: args.content !== undefined ? String(args.content).trim() : result.record.content,
        category: args.category !== undefined ? makeSlug(args.category || 'general') : result.record.category,
        importance: args.importance !== undefined ? clampNumber(args.importance, 1, 10, Number(result.record.importance || 5)) : result.record.importance,
        tags: args.tags !== undefined ? normalizeTags(args.tags) : result.record.tags,
        updatedAt: nowIso(),
        governanceUpdatedAt: nowIso(),
      };
      const previousRecords = structuredClone(result.records);
      result.records[result.index] = record;
      const fileSync = result.indexName === 'memories' ? await syncMemoryRecordFiles?.(result.records, previousRecords) : null;
      await writeIndex(result.indexName, result.records);
      await appendMemoryLog?.('memory-governance-update', record.title, `- Record: ${record.id}\n- Category: ${record.category}\n- Importance: ${record.importance}`).catch(() => undefined);
      await refreshMemoryWikiIndex?.().catch(() => undefined);
      return { ok: true, message: `Updated memory "${record.title}".`, record: publicMemoryRecord('memory', record), maintenanceWarnings: fileSync?.maintenanceWarnings || [] };
    });
  }

  async function discardQueuedMemory(recordId) {
    try { await discardMemoryMirrorRetries?.(recordId); return []; }
    catch { return ['The record change was saved, but its local mirror retry copy could not be removed. Retry queue cleanup before relying on deletion of all local copies.']; }
  }

  async function archiveMemoryRecord(args = {}) {
    return withMemoryLinksTransaction(async () => {
      const kind = String(args.kind || 'memory');
      const id = String(args.id || args.recordId || '').trim();
      if (!id) return { ok: false, message: 'archive_memory_record requires an id.' };
      const linkIndexes = await readMemoryLinkIndexes();
      const result = await findIndexedRecord(kind, id);
      if (!result.record) return { ok: false, message: 'Memory vault record was not found.' };
      const record = { ...result.record, archivedAt: nowIso(), status: result.record.status === 'complete' ? result.record.status : 'archived' };
      const previousRecords = structuredClone(result.records);
      result.records[result.index] = record;
      const fileSync = result.indexName === 'memories' ? await syncMemoryRecordFiles?.(result.records, previousRecords) : null;
      await writeIndex(result.indexName, result.records);
      const queueWarnings = await discardQueuedMemory(id);
      linkIndexes.set(result.indexName, result.records);
      const cleanup = await removeDanglingRelatedLinks(id, { preserveIds: true, linkIndexes });
      await appendMemoryLog?.('memory-governance-archive', record.title || id, `- Kind: ${result.indexName}\n- Record: ${id}`).catch(() => undefined);
      await refreshMemoryWikiIndex?.().catch(() => undefined);
      return { ok: true, message: `Archived ${kind} record "${record.title || id}".${queueWarnings.length ? ' A local mirror retry copy could not be removed.' : ''}${cleanup.maintenanceWarnings.length ? ' Some related links could not be refreshed and may be stale.' : ''}`, record: publicMemoryRecord(kind, record), cleanedRelatedLinks: cleanup.cleaned, maintenanceWarnings: [...(fileSync?.maintenanceWarnings || []), ...cleanup.maintenanceWarnings, ...queueWarnings] };
    });
  }

  async function deleteMemoryRecord(args = {}) {
    return withMemoryLinksTransaction(async () => {
      const kind = String(args.kind || 'memory');
      const id = String(args.id || args.recordId || '').trim();
      if (!id) return { ok: false, message: 'delete_memory_record requires an id.' };
      if (indexForRecordKind(kind) !== 'memories') return { ok: false, message: 'For v1, hard delete is limited to memory records. Archive other record types first.' };
      const linkIndexes = await readMemoryLinkIndexes();
      const result = await findIndexedRecord(kind, id);
      if (!result.record) return { ok: false, message: 'Memory record was not found.' };
      const record = result.record;
      const remaining = result.records.filter(item => item && item.id !== id).map(item => ({
        ...item,
        relatedMemoryIds: Array.isArray(item.relatedMemoryIds) ? item.relatedMemoryIds.filter(relatedId => relatedId !== id) : item.relatedMemoryIds,
        relatedMemories: Array.isArray(item.relatedMemories) ? item.relatedMemories.filter(related => related?.id !== id) : item.relatedMemories,
      }));
      const { removedPaths, retainedPaths, maintenanceWarnings } = await syncMemoryRecordFiles(remaining, result.records);
      await writeIndex('memories', remaining);
      const queueWarnings = await discardQueuedMemory(id);
      linkIndexes.set('memories', remaining);
      const cleanup = await removeDanglingRelatedLinks(id, { linkIndexes });
      await appendMemoryLog?.('memory-governance-delete', record.title || id, `- Record: ${id}\n- Removed files: ${removedPaths.length}`).catch(() => undefined);
      await refreshMemoryWikiIndex?.().catch(() => undefined);
      return { ok: true, message: `Deleted the indexed memory "${record.title || id}" and removed ${removedPaths.length} tracked file(s). Legacy exports, user-authored text, and other copies may remain; their total is not known.${queueWarnings.length ? ' A local mirror retry copy could not be removed.' : ''}${cleanup.maintenanceWarnings.length ? ' Some related links could not be refreshed and may be stale.' : ''}`, deletedRecordId: id, removedPaths, retainedPaths, retainedCopyCount: null, maintenanceWarnings: [...maintenanceWarnings, ...cleanup.maintenanceWarnings, ...queueWarnings] };
    });
  }

  // Match existing nested writers: meetings may create todos; conversations may save memories.
  const MEMORY_LINK_INDEXES = ['meetings', 'todos', 'reminders', 'conversations', 'memories'];
  function withMemoryLinksTransaction(operation, index = 0) {
    return index === MEMORY_LINK_INDEXES.length ? operation()
      : withIndexTransaction(MEMORY_LINK_INDEXES[index], () => withMemoryLinksTransaction(operation, index + 1));
  }
  const MEMORY_ANCHOR_WORDS = new Set(['that', 'this', 'it', 'last', 'latest', 'that memory', 'this memory', 'the last memory', 'the last one']);

  async function readMemoryLinkIndexes() {
    const indexes = new Map();
    for (const indexName of MEMORY_LINK_INDEXES) {
      const records = await readIndex(indexName, { strict: true });
      if (!Array.isArray(records) || records.some(record => !record || typeof record !== 'object' || Array.isArray(record))) throw new Error(`Memory ${indexName} index contains an invalid record; repair it before archiving or deleting.`);
      indexes.set(indexName, records);
    }
    return indexes;
  }

  // Use the preflight snapshots under the same ordered locks. Once the primary
  // mutation is saved, incomplete maintenance is reported without undoing it.
  async function removeDanglingRelatedLinks(recordId, { preserveIds = false, linkIndexes } = {}) {
    const id = String(recordId || '').trim();
    if (!id) return { cleaned: 0, maintenanceWarnings: [] };
    let cleaned = 0;
    const maintenanceWarnings = [];
    for (const indexName of MEMORY_LINK_INDEXES) {
      const records = structuredClone(linkIndexes.get(indexName));
      if (!Array.isArray(records) || !records.length) continue;
      const previous = structuredClone(records);
      let changed = false;
      let touched = 0;
      for (let i = 0; i < records.length; i += 1) {
        const record = records[i];
        const relatedIds = Array.isArray(record.relatedMemoryIds) ? record.relatedMemoryIds : [];
        const relatedSummaries = Array.isArray(record.relatedMemories) ? record.relatedMemories : [];
        if (!relatedIds.includes(id) && !relatedSummaries.some(item => item?.id === id)) continue;
        records[i] = {
          ...record,
          relatedMemoryIds: preserveIds ? relatedIds : relatedIds.filter(item => item !== id),
          relatedMemories: relatedSummaries.filter(item => item?.id !== id),
        };
        changed = true;
        touched += 1;
      }
      if (changed) {
        try {
          if (indexName === 'memories') {
            const synced = await syncMemoryRecordFiles?.(records, previous);
            maintenanceWarnings.push(...(synced?.maintenanceWarnings || []));
          }
          await writeIndex(indexName, records);
          cleaned += touched;
        } catch {
          maintenanceWarnings.push(`Related links in ${indexName} could not all be refreshed. The primary record change was saved; stale related links may remain.`);
        }
      }
    }
    return { cleaned, maintenanceWarnings };
  }

  function relatedSummaryOf(record, note = '') {
    return {
      id: record.id,
      kind: record.kind || record.type || 'memory',
      title: record.title || record.summary || record.id,
      category: record.category || 'general',
      importance: record.importance || 5,
      path: record.path || '',
      ...(note ? { note } : {}),
    };
  }

  function memoryLinkScore(record, query) {
    const normalized = String(query || '').toLowerCase().trim();
    if (!normalized) return 0;
    const title = String(record.title || '').toLowerCase();
    const haystack = `${title} ${String(record.content || record.summary || '')} ${String(record.category || '')} ${(Array.isArray(record.tags) ? record.tags : []).join(' ')}`.toLowerCase();
    if (title === normalized) return 100;
    let score = 0;
    if (title.includes(normalized)) score += 40;
    const tokens = normalized.split(/[^a-z0-9]+/).filter(token => token.length > 2);
    for (const token of tokens) {
      if (title.includes(token)) score += 8;
      else if (haystack.includes(token)) score += 3;
    }
    return score;
  }

  // Resolves a memory reference that may be an id, an exact or partial title,
  // or an anchor word ("that", "this") meaning the most recently touched
  // record. Returns { ok, hit } | { ok: false, candidates? }.
  async function resolveMemoryLinkReference(ref, { excludeId = '' } = {}) {
    const raw = String(ref || '').trim();
    if (!raw) return { ok: false, message: 'A memory reference (id, title, or search phrase) is required.' };

    let target = raw;
    if (MEMORY_ANCHOR_WORDS.has(raw.toLowerCase())) {
      const anchor = typeof getLastTouchedMemory === 'function' ? getLastTouchedMemory() : null;
      if (!anchor?.id) return { ok: false, message: 'No recently touched memory to resolve "that"; name the memory instead.' };
      target = anchor.id;
    }

    const scored = [];
    for (const indexName of MEMORY_LINK_INDEXES) {
      const records = await readIndex(indexName, { strict: true });
      if (!Array.isArray(records)) continue;
      for (let i = 0; i < records.length; i += 1) {
        const record = records[i];
        if (!record?.id || record.id === excludeId || !isActiveRecord(record)) continue;
        if (String(record.id) === target) {
          return { ok: true, hit: { record: { ...record, kind: recordKindForIndex(indexName) }, indexName, position: i } };
        }
        const score = memoryLinkScore(record, target);
        if (score > 0) scored.push({ record: { ...record, kind: recordKindForIndex(indexName) }, indexName, position: i, score });
      }
    }

    scored.sort((a, b) => b.score - a.score || String(b.record.createdAt || '').localeCompare(String(a.record.createdAt || '')));
    if (!scored.length) return { ok: false, message: `No memory vault record matched "${raw}".` };
    const [best, second] = scored;
    // Ambiguous when two candidates score closely; return them rather than guessing.
    if (second && second.score >= best.score * 0.8) {
      return {
        ok: false,
        ambiguous: true,
        message: `Multiple records matched "${raw}". Specify one by id.`,
        candidates: scored.slice(0, 4).map(item => ({
          id: item.record.id,
          title: item.record.title,
          kind: recordKindForIndex(item.indexName),
          category: item.record.category || '',
        })),
      };
    }
    return { ok: true, hit: best };
  }

  function wikilinkFor(filePath) {
    if (!filePath) return '';
    const relative = path.relative(storageRoot, filePath).replace(/\\/g, '/').replace(/\.md$/, '');
    return relative.startsWith('..') ? '' : `[[${relative}]]`;
  }

  // Appends a connection note to a record's Markdown page. The JSON index is
  // the source of truth for links; the Markdown trail keeps the Obsidian wiki
  // layer in sync without rewriting user-visible content.
  async function appendConnectionNote(record, otherRecord, verb, note) {
    // Memory topics render current connections inside their protected generated
    // regions. Other record kinds keep a best-effort historical note.
    if (record.kind === 'memory') return;
    const filePath = String(record.path || '').trim();
    if (!filePath) return;
    try {
      const actual = await fs.realpath(filePath);
      const relative = path.relative(await fs.realpath(storageRoot), actual);
      if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return;
      await withMarkdownTransaction(filePath, async () => {
        const existing = await fs.readFile(filePath, 'utf8');
        const link = wikilinkFor(otherRecord.path) || otherRecord.title || otherRecord.id;
        const line = `- ${verb} ${link}${note ? ` — ${note}` : ''} (${nowIso()})`;
        const updated = existing.includes('\n## Connections\n')
          ? `${existing.trimEnd()}\n${line}\n`
          : `${existing.trimEnd()}\n\n## Connections\n\n${line}\n`;
        await atomicWriteFile(filePath, updated);
      });
    } catch {
      // Markdown page may not exist for this record kind; the index still links them.
    }
  }

  async function connectMemoryRecords(args = {}) {
    return withMemoryLinksTransaction(async () => {
    const fromRef = String(args.fromId || args.from || args.id || '').trim();
    const toRef = String(args.toId || args.to || args.target || '').trim();
    const note = String(args.note || args.relation || '').replace(/<!--|-->/g, '').replace(/\s+/g, ' ').trim().replace(/^---+\s*/, '').slice(0, 200);
    if (!fromRef || !toRef) {
      return { ok: false, message: 'connect_memories requires "from" and "to" (each an id, a title, or a search phrase).' };
    }

    const fromResult = await resolveMemoryLinkReference(fromRef);
    if (!fromResult.ok) return { ...fromResult, ok: fromResult.ambiguous === true, needsDisambiguation: fromResult.ambiguous === true };
    const toResult = await resolveMemoryLinkReference(toRef, { excludeId: fromResult.hit.record.id });
    if (!toResult.ok) return { ...toResult, ok: toResult.ambiguous === true, needsDisambiguation: toResult.ambiguous === true };

    const from = fromResult.hit;
    const to = toResult.hit;
    if (from.record.id === to.record.id) return { ok: false, message: 'Cannot connect a memory to itself.' };

    const fromRelated = Array.isArray(from.record.relatedMemoryIds) ? from.record.relatedMemoryIds : [];
    const toRelated = Array.isArray(to.record.relatedMemoryIds) ? to.record.relatedMemoryIds : [];
    if (fromRelated.includes(to.record.id) && toRelated.includes(from.record.id)) {
      return {
        ok: true,
        alreadyConnected: true,
        message: `"${from.record.title}" and "${to.record.title}" are already connected.`,
        from: relatedSummaryOf(from.record),
        to: relatedSummaryOf(to.record),
      };
    }

    const applyLink = (record, other) => ({
      ...record,
      relatedMemoryIds: [...new Set([...(Array.isArray(record.relatedMemoryIds) ? record.relatedMemoryIds : []), other.id])],
      relatedMemories: [
        ...(Array.isArray(record.relatedMemories) ? record.relatedMemories : []).filter(item => item?.id !== other.id),
        relatedSummaryOf(other, note),
      ],
      updatedAt: nowIso(),
    });

    if (from.indexName === to.indexName) {
      const records = await readIndex(from.indexName, { strict: true });
      const previous = structuredClone(records);
      const fromIdx = records.findIndex(record => record.id === from.record.id);
      const toIdx = records.findIndex(record => record.id === to.record.id);
      if (fromIdx < 0 || toIdx < 0) return { ok: false, message: 'Memory records changed while connecting; try again.' };
      records[fromIdx] = applyLink(records[fromIdx], to.record);
      records[toIdx] = applyLink(records[toIdx], from.record);
      if (from.indexName === 'memories') await syncMemoryRecordFiles?.(records, previous);
      await writeIndex(from.indexName, records);
    } else {
      for (const [hit, other] of [[from, to.record], [to, from.record]]) {
        const records = await readIndex(hit.indexName, { strict: true });
        const previous = structuredClone(records);
        const idx = records.findIndex(record => record.id === hit.record.id);
        if (idx < 0) return { ok: false, message: 'Memory records changed while connecting; try again.' };
        records[idx] = applyLink(records[idx], other);
        if (hit.indexName === 'memories') await syncMemoryRecordFiles?.(records, previous);
        await writeIndex(hit.indexName, records);
      }
    }

    await appendConnectionNote(from.record, to.record, 'Connected to', note);
    await appendConnectionNote(to.record, from.record, 'Connected to', note);
    await appendMemoryLog?.(
      'memory-connect',
      `${from.record.title} <-> ${to.record.title}`,
      `- From: ${from.record.id} (${recordKindForIndex(from.indexName)})\n- To: ${to.record.id} (${recordKindForIndex(to.indexName)})${note ? `\n- Note: ${note}` : ''}`
    ).catch(() => undefined);
    await refreshMemoryWikiIndex?.().catch(() => undefined);
    noteMemoryTouched?.(from.record.id, recordKindForIndex(from.indexName));

    return {
      ok: true,
      message: `Connected "${from.record.title}" to "${to.record.title}"${note ? ` (${note})` : ''}.`,
      from: relatedSummaryOf(from.record),
      to: relatedSummaryOf(to.record),
      note,
    };    });
  }

  async function disconnectMemoryRecords(args = {}) {
    return withMemoryLinksTransaction(async () => {
    const fromRef = String(args.fromId || args.from || args.id || '').trim();
    const toRef = String(args.toId || args.to || args.target || '').trim();
    if (!fromRef || !toRef) {
      return { ok: false, message: 'disconnect_memories requires "from" and "to" (each an id, a title, or a search phrase).' };
    }

    const fromResult = await resolveMemoryLinkReference(fromRef);
    if (!fromResult.ok) return { ...fromResult, ok: fromResult.ambiguous === true, needsDisambiguation: fromResult.ambiguous === true };
    const toResult = await resolveMemoryLinkReference(toRef, { excludeId: fromResult.hit.record.id });
    if (!toResult.ok) return { ...toResult, ok: toResult.ambiguous === true, needsDisambiguation: toResult.ambiguous === true };

    const from = fromResult.hit;
    const to = toResult.hit;

    const removeLink = (record, otherId) => ({
      ...record,
      relatedMemoryIds: (Array.isArray(record.relatedMemoryIds) ? record.relatedMemoryIds : []).filter(item => item !== otherId),
      relatedMemories: (Array.isArray(record.relatedMemories) ? record.relatedMemories : []).filter(item => item?.id !== otherId),
      updatedAt: nowIso(),
    });

    const wasLinked = (Array.isArray(from.record.relatedMemoryIds) && from.record.relatedMemoryIds.includes(to.record.id))
      || (Array.isArray(to.record.relatedMemoryIds) && to.record.relatedMemoryIds.includes(from.record.id));
    if (!wasLinked) {
      return { ok: true, message: `"${from.record.title}" and "${to.record.title}" were not connected.`, alreadyDisconnected: true };
    }

    if (from.indexName === to.indexName) {
      const records = await readIndex(from.indexName, { strict: true });
      const previous = structuredClone(records);
      const fromIdx = records.findIndex(record => record.id === from.record.id);
      const toIdx = records.findIndex(record => record.id === to.record.id);
      if (fromIdx < 0 || toIdx < 0) return { ok: false, message: 'Memory records changed while disconnecting; try again.' };
      records[fromIdx] = removeLink(records[fromIdx], to.record.id);
      records[toIdx] = removeLink(records[toIdx], from.record.id);
      if (from.indexName === 'memories') await syncMemoryRecordFiles?.(records, previous);
      await writeIndex(from.indexName, records);
    } else {
      for (const [hit, otherId] of [[from, to.record.id], [to, from.record.id]]) {
        const records = await readIndex(hit.indexName, { strict: true });
        const previous = structuredClone(records);
        const idx = records.findIndex(record => record.id === hit.record.id);
        if (idx < 0) return { ok: false, message: 'Memory records changed while disconnecting; try again.' };
        records[idx] = removeLink(records[idx], otherId);
        if (hit.indexName === 'memories') await syncMemoryRecordFiles?.(records, previous);
        await writeIndex(hit.indexName, records);
      }
    }

    await appendConnectionNote(from.record, to.record, 'Disconnected from', '');
    await appendConnectionNote(to.record, from.record, 'Disconnected from', '');
    await appendMemoryLog?.(
      'memory-disconnect',
      `${from.record.title} x ${to.record.title}`,
      `- From: ${from.record.id}\n- To: ${to.record.id}`
    ).catch(() => undefined);
    await refreshMemoryWikiIndex?.().catch(() => undefined);
    noteMemoryTouched?.(from.record.id, recordKindForIndex(from.indexName));

    return {
      ok: true,
      message: `Disconnected "${from.record.title}" from "${to.record.title}".`,
      from: relatedSummaryOf(from.record),
      to: relatedSummaryOf(to.record),
    };    });
  }

  async function exportMemoryRecords(args = {}) {
    const listing = await listMemoryRecords({ ...args, limit: args.limit || 100 });
    if (!listing.ok || listing.partial) return { ok: false, message: 'Export was not created because some requested vault indexes are unavailable. Select readable kinds or repair the indexes first.', unavailableKinds: listing.unavailableKinds };
    const now = nowIso();
    const fileName = `${now.slice(0, 10)}-${makeId('memory_export')}.md`;
    const fullPath = path.join(storageRoot, 'Exports', fileName);
    const count = `Exported ${listing.records.length} of ${listing.totalMatched} matching memory vault records.`;
    const guidance = 'Export a narrower selection or raise the limit (up to 200) to include more records.';
    const body = [
      '# Jasper Memory Vault Export',
      '',
      `Generated: ${now}`,
      `Records: ${listing.records.length} of ${listing.totalMatched} matching records`,
      `Limit: ${listing.limit}`,
      ...(listing.truncated ? [`Incomplete export: ${listing.totalMatched - listing.records.length} matching records were not included. ${guidance}`] : []),
      '',
      ...listing.records.flatMap(record => [
        `## ${record.title}`,
        '',
        `- Kind: ${record.kind}`,
        `- Category: ${record.category || ''}`,
        `- Source: ${record.source || ''}`,
        `- Created: ${record.createdAt || ''}`,
        '',
        record.content || '',
        '',
      ]),
    ].join('\n');
    await atomicWriteFile(fullPath, `${body.trim()}\n`);
    return { ok: true, message: `${count}${listing.truncated ? ` Limit: ${listing.limit}. ${guidance}` : ''}`,
      path: fullPath, records: listing.records.length, totalMatched: listing.totalMatched, truncated: listing.truncated, limit: listing.limit };
  }

  async function readAuditEvents() {
    const events = await readJson(files.auditEvents, []);
    return Array.isArray(events) ? events.map(event => ({ ...event, args: publicArgs(event?.args) })) : [];
  }

  async function recordAuditEvent({ action, args = {}, securityDecision = {}, permissionDecision = {}, result = {}, origin = '', authority = '' } = {}) {
    const normalizedAction = String(action || '').trim();
    if (!normalizedAction || normalizedAction === 'list_audit_events') return { ok: true, skipped: true };
    const riskLevel = securityDecision.risk || permissionDecision.risk || riskFor(normalizedAction);
    const shouldRecord = riskLevel !== 'low' || /^(set|delete|confirm|send|create|update|archive|start|stop)_/.test(normalizedAction);
    if (!shouldRecord) return { ok: true, skipped: true };
    const event = {
      id: makeId('audit'),
      timestamp: nowIso(),
      actor: 'local-user',
      action: normalizedAction,
      connectorId: connectorIdForAction(normalizedAction),
      riskLevel,
      confirmed: args?.confirmed === true || result?.confirmed === true || result?.created === true,
      result: result?.ok === false ? 'failed' : 'allowed',
      status: result?.status || securityDecision.status || permissionDecision.status || (result?.ok === false ? 'failed' : 'ok'),
      redactedSummary: String(result?.message || securityDecision.message || permissionDecision.message || normalizedAction).slice(0, 500),
      origin,
      ...(authority ? { authority } : {}),
      args: publicArgs(args),
    };
    await withFeatureFile(files.auditEvents, async () => {
      const events = await readAuditEvents();
      events.unshift(event);
      await writeJson(files.auditEvents, events.slice(0, MAX_AUDIT_EVENTS));
    });
    return { ok: true, event };
  }

  function connectorIdForAction(action) {
    if (action.includes('teams')) return 'microsoft-teams';
    if (action.includes('wave')) return 'wave';
    if (action.includes('email')) return 'gmail';
    if (action.includes('ob1')) return 'ob1';
    if (action.includes('calendar')) return action.includes('macos') ? 'mac-calendar' : 'google-calendar';
    if (action.includes('message')) return 'mac-messages';
    if (action.includes('openai')) return 'openai';
    if (action.includes('gemini')) return 'gemini';
    if (action.includes('memory')) return 'local-memory';
    return 'local-computer';
  }

  async function listAuditEvents(args = {}) {
    const unreadableFiles = [];
    const events = await readOrReportUnreadable(readAuditEvents, [], unreadableFiles);
    const limit = clampNumber(args.limit, 1, 200, 50);
    const action = String(args.action || '').trim();
    const filtered = action ? events.filter(event => event.action === action) : events;
    const found = `Found ${Math.min(filtered.length, limit)} audit event${filtered.length === 1 ? '' : 's'}.`;
    return {
      ok: true,
      message: unreadableFiles.length ? `Audit history is unavailable. ${unreadableFilesMessage(unreadableFiles)}` : found,
      auditEvents: filtered.slice(0, limit),
      ...(unreadableFiles.length ? { unreadableFiles } : {}),
    };
  }

  async function exportAuditEvents(args = {}) {
    const listing = await listAuditEvents({ ...args, limit: args.limit || 500 });
    // An export of an unreadable audit log would look like an empty, complete one.
    if (listing.unreadableFiles) return { ok: false, message: listing.message, unreadableFiles: listing.unreadableFiles };
    const fullPath = path.join(storageRoot, 'Exports', `${nowIso().slice(0, 10)}-${makeId('audit_export')}.json`);
    await atomicWriteFile(fullPath, `${JSON.stringify({ exportedAt: nowIso(), auditEvents: listing.auditEvents }, null, 2)}\n`);
    return { ok: true, message: `Exported ${listing.auditEvents.length} audit events.`, path: fullPath };
  }

  async function setKillSwitch(args = {}) {
    const enabled = !requestsKillSwitchOff(args);
    const change = await killSwitch.setEnabled(enabled);
    return {
      ...change,
      message: change.message || (enabled ? 'Jasper kill switch is now active.' : 'Jasper kill switch is now off.'),
      killSwitch: killSwitch.isActive(),
      security: typeof getSecurityStatus === 'function' ? getSecurityStatus() : {},
    };
  }

  function commercialReadinessDocs() {
    return {
      localFirst: [
        'Jasper local-agent binds to the configured loopback host and keeps local indexes under the user storage root.',
        'Todos, reminders, meetings, memories, lifelog artifacts, audit exports, and workflow templates are local files.',
        'Native context capture is read-only unless a separate confirmed local action is requested.',
      ],
      leavesMachine: [
        'Configured AI provider calls can send prompts, transcripts, images, or screen/camera frames for the requested task.',
        'Wave and OB1 calls leave the machine only when those connectors are configured and a user-initiated action asks for them.',
        'Google Calendar uses the browser-managed OAuth path when connected.',
      ],
      revokeAccess: [
        'Use the kill switch for immediate shutdown of non-trust local-agent actions.',
        'Disable connector actions from Connections to fail closed inside Jasper.',
        'Remove API keys from .env.local and revoke tokens in the provider account to remove external access.',
        'Remove macOS Privacy & Security permissions for local Camera, Screen Recording, Calendar, Accessibility, Automation, or Full Disk Access.',
      ],
      buyerChecklist: [
        'Open Trust Center and confirm kill switch state, origin allowlist, connector permissions, and recent sensitive actions.',
        'Open Connections and verify every external write is askEveryTime or disabled.',
        'Run a Vision Session permission-denied check before screen-share demos.',
        'Export audit events and Memory Vault records for review when requested.',
      ],
    };
  }

  async function trustCenterStatus() {
    const visionUnreadable = [];
    const workflowsUnreadable = [];
    const lifelogUnreadable = [];
    const [connectors, audit, vision, workflows, lifelog] = await Promise.all([
      listConnectors({}),
      listAuditEvents({ limit: 12 }),
      readOrReportUnreadable(() => listVisionSessions({ limit: 5 }), { active: [] }, visionUnreadable),
      readOrReportUnreadable(() => listWorkflowTemplates({ limit: 10 }), { workflowTemplates: [] }, workflowsUnreadable),
      readOrReportUnreadable(() => listLifelogSessions({ limit: 5 }), { lifelogSessions: [] }, lifelogUnreadable),
    ]);
    const unreadableFiles = [
      ...(connectors.unreadableFiles || []),
      ...(audit.unreadableFiles || []),
      ...visionUnreadable,
      ...workflowsUnreadable,
      ...lifelogUnreadable,
    ];
    return {
      ok: true,
      message: unreadableFiles.length
        ? `Trust center status loaded with missing sections. ${unreadableFilesMessage(unreadableFiles)}`
        : 'Trust center status loaded.',
      ...(unreadableFiles.length ? { unreadableFiles } : {}),
      security: typeof getSecurityStatus === 'function' ? getSecurityStatus() : {},
      connectors: connectors.connectors,
      auditEvents: audit.auditEvents,
      activeVisionSessions: vision.active,
      backgroundCapture: {
        activeLifelogs: lifelog.activeCount,
        teaching: Boolean(workflows.activeRecording),
      },
      workflowTemplates: workflows.workflowTemplates,
      lifelogSessions: lifelog.lifelogSessions,
      localData: {
        storageRoot,
        projectRoot,
        featureDir,
        productizationReadinessDoc: path.join(projectRoot, 'docs', 'jasper-productization-readiness.md'),
        leavesMachine: [
          'Configured AI provider requests',
          'Configured Wave/OB1 API requests',
          'Google Calendar browser OAuth requests',
        ],
      },
      commercialReadiness: commercialReadinessDocs(),
      manualValidation: {
        nativeMacHelper: [
          'Global hotkey opens or focuses Jasper.',
          'Frontmost app/window capture succeeds with Accessibility allowed.',
          'Frontmost app/window capture reports limited metadata with Accessibility denied.',
          'Clipboard handoff only captures when includeClipboard is true.',
        ],
        visionSessions: [
          'Screen Recording denied returns an explicit permission error.',
          'Camera denied leaves the Vision Session visible but inactive in the browser.',
          'TTL expiry moves active sessions to expired.',
          'Stop clears active camera/screen indicators.',
        ],
        security: [
          'Kill switch blocks non-trust actions.',
          'Disabled connector actions fail closed.',
          'Prompt-injection flagged content cannot trigger writes.',
        ],
      },
    };
  }

  return {
    beforeAction,
    recordAuditEvent,
    nativeContextStatus,
    captureNativeContext,
    openQuickPanel,
    submitNativePrompt,
    startVisionSession,
    stopVisionSession,
    listVisionSessions,
    listConnectors,
    capabilityProfileStatus,
    profileSetupGuide,
    checkConnector,
    revokeConnector,
    restoreConnector,
    setActionPermission,
    startWorkflowRecording,
    recordWorkflowStep,
    stopWorkflowRecording,
    listWorkflowTemplates,
    runWorkflowTemplate,
    runWorkflowTemplateJob,
    startLifelogSession,
    appendLifelogEvent,
    stopLifelogSession,
    summarizeLifelogSession,
    listLifelogSessions,
    exportLifelogSession,
    deleteLifelogSession,
    buildClosureQueue,
    stageClosureAction,
    confirmClosureAction,
    dismissClosureItem,
    listMemoryRecords,
    getMemoryRecord,
    updateMemoryRecord,
    archiveMemoryRecord,
    deleteMemoryRecord,
    exportMemoryRecords,
    connectMemoryRecords,
    disconnectMemoryRecords,
    listAuditEvents,
    exportAuditEvents,
    setKillSwitch,
    trustCenterStatus,
  };
}
