import { listenForChosenDocuments } from './files/chosenDocuments.mjs';
import { createMemoryConnectorConsent, readConnectorConsentBody } from './memory/connectorConsent.mjs';
import { createSetupCliConsent, isSetupConsentRequest, readSetupConsentBody } from './setupCliConsent.mjs';
import { execFile, spawn as spawnProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createTransactionQueue, isActiveRecord } from './storageTransactions.mjs';
import { trackManagedProcess, terminateManagedProcess, forceTerminateManagedProcess, isManagedProcessAlive } from './managedProcess.mjs';
import { shutdownBudget } from './shutdownBudget.cjs';
import { rotateLogIfOversize } from './boundedLog.cjs';
import { escapeAppleScriptString, escapeAppleScriptIdentifier } from './appleScriptStrings.mjs';
import { mergeMemoryTopic, isGeneratedMemoryTopic } from './memoryTopicRegions.mjs';
import { createMacControl, listMacCommands } from './mac/macControl.mjs';
import { claudeCliEnv, createModelRouter, MODEL_PROVIDERS } from './ai/modelRouter.mjs';
import { createWorkBrain } from './workBrain/workBrain.mjs';
import { createStreamCohostService } from './streamCohost/routes.mjs';
import { loadLocalEnv, localEnvValue } from './localEnv.mjs';
import { assertInteractionCompleted, interactionSources, interactionText } from './ai/interactionResponse.mjs';

import { GoogleGenAI } from '@google/genai';
import { WebSocketServer } from 'ws';
import {
  createAutonomyId,
  isAllowedAutonomyCommand,
  isProtectedProjectPath,
  isSafeProjectPath,
  sanitizeDashboardSection,
  validateDashboardSectionsPayload,
} from './autonomyCore.mjs';
import { createBrowserValidator } from './generatedApps/browserValidator.mjs';
import { createGmailEmailStore } from './email/gmailConnector.mjs';
import { createMacMailReader } from './email/macMailReader.mjs';
import { createCompetitiveFeatureStore } from './competitiveExpansion.mjs';
import { getOrchestrationStatus } from './orchestration/adapters.mjs';
import { runWorkflow as runOrchestrationWorkflow, listWorkflows as listOrchestrationWorkflows } from './orchestration/langGraphRuntime.mjs';
import { runSpecialist as runOpenAISpecialist, listSpecialists as listOpenAISpecialists } from './orchestration/openaiSpecialists.mjs';
import {
  ob1Search,
  ob1Capture,
  ob1ListThoughts,
  ob1ThoughtStats,
  ob1FamilyCalendar,
  getOB1AdapterStatus,
  shouldMirrorToOB1,
} from './orchestration/ob1Client.mjs';
import {
  callWaveTool,
  getWaveAdapterStatus,
  waveListSessions,
  waveSearchSessions,
  waveListFolders,
  waveGetSession,
  waveGetTranscript,
} from './orchestration/waveClient.mjs';
import {
  getWaveApiStatus,
  waveApiAccount,
  waveApiListSessions,
  waveApiGetSession,
  waveApiSearchSessions,
  waveApiGetTranscript,
  waveApiGetMedia,
  waveApiGetActionItems,
  waveApiUpdateSession,
  waveApiUpdateActionItems,
  waveApiStats,
  waveApiBulkExport,
  waveApiListFolders,
  waveApiCreateFolder,
  waveApiAddSessionToFolder,
  waveApiRemoveSessionFromFolder,
  waveApiListEvents,
  waveApiAckEvents,
  waveApiListWebhooks,
  waveApiCreateWebhook,
  waveApiUpdateWebhook,
  waveApiDeleteWebhook,
  waveApiRotateWebhookSecret,
  waveApiTestWebhook,
} from './orchestration/waveApiClient.mjs';
import {
  detectWaveApp,
  openWaveAppByName,
  waveDesktopStatus,
  waveStartRecording,
} from './orchestration/waveDesktopClient.mjs';
import { createNotificationCenter } from './notifications/notificationCenter.mjs';
import { createHabitCoach } from './proactive/habitCoach.mjs';
import { createProactiveWatch, parseDockBadge } from './proactive/proactiveWatch.mjs';
import { createHomeIntercomGateway } from './homeIntercomGateway.mjs';
import { createReminderDelivery } from './reminderDelivery.mjs';
import { OFFBOARDING_RECOVERY_ACTIONS, classifyActionRisk, createLocalAgentSecurity } from './security/actionSecurity.mjs';
import { dashboardCapabilityForManagedUi, isDashboardRequest, readDashboardCapabilityFromLauncher, requireClientKey, requireDashboardAuthority, requiresLaunchClientKey } from './security/dashboardAuthority.mjs';
import { createKillSwitchStore } from './security/killSwitchStore.mjs';
import { hostApprovalUnavailable, requiresHostApproval, withHostApproval, hasHostApproval } from './security/hostApproval.mjs';
import { DocxPackageMissingError, markdownToDocxBuffer } from './files/markdownDocx.mjs';
import { createUserFiles } from './files/userFiles.mjs';
import { createHostApprovalSession, inheritedHostApprovalPipe } from './security/hostApprovalSession.mjs';
import { createHostApprovalWork, waitForHostRead } from './security/hostApprovalWork.mjs';
import { executionFetch as fetch, guardExecution } from './security/executionContext.mjs';
import { assertGitWritesNothing, curlHealthCheckArgs } from './security/terminalPolicy.mjs';
import { annotateUntrustedResult, scanUntrustedText } from './security/injectionGate.mjs';
import { createHostPolicy, sendMisdirectedRequest } from './security/hostPolicy.mjs';
import {
  loadAppConfig,
  saveAppConfig,
  appConfigPath,
  resolveStorageRoot,
  detectObsidianVault,
} from './memory/storageConfig.mjs';
import { createMemoryConnectorManager } from './memory/connectorManager.mjs';
import { createExtensionRegistry } from './extensions/extensionRegistry.mjs';
import { buildConnectorChips, summarizeChips } from './connectors/connectorStatus.mjs';
import { createSubAgentRegistry } from './agents/subAgentRegistry.mjs';
import { createBrowserController } from './browser/browserController.mjs';
import { createWidgetBoardStore } from './widgets/widgetBoardStore.mjs';
import { applyPendingStorageSwitch, prepareStorageSwitch, stageStorageSwitch, STORAGE_SWITCH_MODES } from './memory/storageMigration.mjs';
import { createAgentOwnership } from './memory/agentOwnership.mjs';
import { createOffboardingDeletion, deletionTargets, DELETE_PHRASE } from './offboardingDeletion.mjs';
import { createUiSettingsStore, UI_SETTINGS_FILE } from './uiSettingsStore.mjs';
import { awaitDeletionCancellation } from './offboardingRecovery.mjs';
import { redact } from './security/logRedact.mjs';
import { shellMinimalEnv, viteClientEnv, withEnvKeys } from './security/subprocessEnv.mjs';
import { buildProviderAccessRegistry } from './providerAccessRegistry.mjs';
import { createLocalAccountAuthMonitor, LOCAL_CLI_ACCOUNT_IDS, requirePlanLogin } from './localAccountAuth.mjs';
import { createWorkflowJobStore } from './workflows/workflowJobs.mjs';
import {
  composeMorningBriefingText,
  recoverGeneratedMorningBriefing,
} from '../utils/morningBriefing.js';
import { getHudHeadlines } from './hudHeadlines.mjs';
import { buildWebSearchRequest, isUnsupportedReasoningError, normalizeWebSearchQuery, readWebSearchResponse } from './openAIWebSearch.mjs';
import { backupSearchRoute, searchCliReferences } from './cliReferenceSearch.mjs';
import { runClaudeWebSearch } from './claudeWebSearch.mjs';
import { normalizeVisionImages } from '../utils/visionFallback.js';
import releaseIdentity from '../desktop/releaseIdentity.cjs';
import readinessDiagnostics from '../desktop/readinessDiagnostics.cjs';
import { screenCaptureErrorMessage } from './screenCaptureError.mjs';

const execFilePromise = guardExecution(promisify(execFile));
const spawn = guardExecution(spawnProcess);
let activeChildCommands = 0;
const execFileAsync = async (...args) => {
  localAgentSecurity.assertExecution();
  activeChildCommands += 1;
  try { return await execFilePromise(...args); } finally { activeChildCommands -= 1; }
};
const localAccountAuthMonitor = createLocalAccountAuthMonitor({ runCommand: execFileAsync });
await loadLocalEnv();
readDashboardCapabilityFromLauncher();

async function commandExists(command) {
  const name = String(command || '').trim();
  if (!/^[a-z0-9._-]+$/i.test(name)) return false;
  try {
    await execFileAsync('/usr/bin/env', ['which', name], {
      timeout: 2000,
      maxBuffer: 16 * 1024,
    });
    return true;
  } catch {
    return false;
  }
}

const HOST = '127.0.0.1';
const storageTransactions = createTransactionQueue();
const withIndexTransaction = (name, operation) => storageTransactions.run(`index:${name}`, operation);

const PORT = Number(process.env.JASPER_AGENT_PORT || 8787);
const AGENT_LOG_FILES = String(process.env.JASPER_AGENT_LOG_FILES || '')
  .split(path.delimiter)
  .map(file => file.trim())
  .filter(file => path.isAbsolute(file) && file.endsWith('.log'));
const AGENT_LOG_CHECK_MS = 5 * 60 * 1000;
let agentLogRotationWarned = false;
function rotateAgentLogs() {
  for (const file of AGENT_LOG_FILES) {
    try { rotateLogIfOversize(file); } catch (error) {
      if (!agentLogRotationWarned) console.warn(`Could not rotate a Jasper agent log (${error?.code || 'unknown'}).`);
      agentLogRotationWarned = true;
    }
  }
}
rotateAgentLogs();
if (AGENT_LOG_FILES.length) setInterval(rotateAgentLogs, AGENT_LOG_CHECK_MS).unref();
const LOCAL_AGENT_BASE_URL = `http://${HOST}:${PORT}`;
const parsedSlowActionLogMs = Number(process.env.JASPER_AGENT_SLOW_ACTION_LOG_MS || 1500);
const LOCAL_AGENT_SLOW_ACTION_LOG_MS = Number.isFinite(parsedSlowActionLogMs)
  ? Math.max(250, parsedSlowActionLogMs)
  : 1500;
const PROJECT_ROOT = path.resolve(expandHome(process.env.JASPER_APP_ROOT || process.env.JASPER_PROJECT_ROOT || process.cwd()));
const PACKAGE_VERSION = await readPackageVersion();
const { build: BUILD_IDENTITY, diagnostic: BUILD_IDENTITY_DIAGNOSTIC } = releaseIdentity.agentRuntimeIdentity(PROJECT_ROOT, process.env.JASPER_PACKAGED_APP === '1');
if (BUILD_IDENTITY_DIAGNOSTIC) console.warn('Jasper build identity unavailable; standalone actions remain available, desktop readiness is disabled.');
const DESKTOP_INSTANCE_ID = String(process.env.JASPER_DESKTOP_INSTANCE_ID || '');
const RUNTIME_ROOT = path.resolve(expandHome(process.env.JASPER_RUNTIME_ROOT || PROJECT_ROOT));
// Reserve the actual endpoint before touching storage. This also detects older
// agents that do not participate in the store-ownership protocol.
const startupUnavailable = (_req, res) => {
  res.writeHead(503, { 'Content-Type': 'application/json', 'Connection': 'close' });
  res.end(JSON.stringify({ ok: false, message: 'Jasper Local Agent is starting.' }));
};
const refuseStartupUpgrade = (_req, socket) => socket.destroy();
const server = http.createServer(startupUnavailable);
server.on('upgrade', refuseStartupUpgrade);
const listenForStartup = () => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(PORT, HOST, () => { server.removeListener('error', reject); resolve(); });
});
const portInUseMessage = `Jasper Local Agent could not start: ${HOST}:${PORT} is already in use by another program. Jasper did not stop it.`;
let portRetryMs = 1000;
let portInUseAnnounced = false;
for (;;) {
  try {
    await listenForStartup();
    break;
  } catch (error) {
    if (error?.code !== 'EADDRINUSE') throw error;
    // Unsupervised runs exit once; under launchd KeepAlive an exit would become a restart loop, so wait instead.
    if (process.env.JASPER_AGENT_SUPERVISED !== '1') {
      await new Promise(resolve => process.stderr.write(`${portInUseMessage} Stop that program or set JASPER_AGENT_PORT to a free port, then start Jasper again.\n`, resolve));
      process.exit(1);
    }
    if (!portInUseAnnounced) console.error(`${portInUseMessage} Waiting for the port to be free.`);
    portInUseAnnounced = true;
    await new Promise(resolve => setTimeout(resolve, portRetryMs));
    portRetryMs = Math.min(portRetryMs * 2, 60_000);
  }
}
if (portInUseAnnounced) console.log(`JASPER Local Agent port ${HOST}:${PORT} is free again; continuing startup.`);
const agentOwnership = createAgentOwnership();
agentOwnership.claim(path.dirname(appConfigPath()));
agentOwnership.claim(path.join(RUNTIME_ROOT, '.jasper-autonomy'));
agentOwnership.claimVault(resolveStorageRoot(await loadAppConfig()).root);
const startupOffboardingConfig = await loadAppConfig();
// Memory storage root resolution order: JASPER_OBSIDIAN_VAULT env,
// JASPER_MEMORY_ROOT env, app config file, packaged process default, standalone default.
// Pending moves apply before any runtime stores or background workers start.
// The running process keeps one vault root for its whole lifetime.
let storageStartupError = '';
try { if (!startupOffboardingConfig.pendingDataDeletion) await applyPendingStorageSwitch(process.env, { claimDestination: root => agentOwnership.claimVault(root) }); } catch (error) {
  storageStartupError = error instanceof Error ? error.message : String(error);
  console.warn(`Memory move was not applied; continuing at the previous root: ${storageStartupError}`);
}
const INITIAL_APP_CONFIG = await loadAppConfig();
const INITIAL_STORAGE_RESOLUTION = resolveStorageRoot(INITIAL_APP_CONFIG);
let STORAGE_ROOT;
let CHIEF_OF_STAFF_DIR;
let CHIEF_OF_STAFF_NORTH_STAR_PATH;
let INDEX_DIR;
let MEMORY_WIKI_DIR;
let SOURCES_DIR;
let EMAIL_STORAGE_DIR;
let INDEX_FILES;
let MEMORY_WIKI_FILES;
let storageRootSource = INITIAL_STORAGE_RESOLUTION.source;

function computeStoragePaths(root) {
  STORAGE_ROOT = root;
  CHIEF_OF_STAFF_DIR = path.join(STORAGE_ROOT, 'chief-of-staff');
  CHIEF_OF_STAFF_NORTH_STAR_PATH = path.join(CHIEF_OF_STAFF_DIR, 'north-star.md');
  INDEX_DIR = path.join(STORAGE_ROOT, '.jasper');
  MEMORY_WIKI_DIR = path.join(STORAGE_ROOT, 'memory');
  SOURCES_DIR = path.join(STORAGE_ROOT, 'sources');
  EMAIL_STORAGE_DIR = path.join(INDEX_DIR, 'email-command-center');
  INDEX_FILES = {
    memories: path.join(INDEX_DIR, 'memories.json'),
    todos: path.join(INDEX_DIR, 'todos.json'),
    reminders: path.join(INDEX_DIR, 'reminders.json'),
    conversations: path.join(INDEX_DIR, 'conversations.json'),
    meetings: path.join(INDEX_DIR, 'meetings.json'),
    morningBriefings: path.join(INDEX_DIR, 'morning-briefings.json'),
    waveMemoryImports: path.join(INDEX_DIR, 'wave-memory-imports.json'),
    documents: path.join(INDEX_DIR, 'documents.json'),
    mobilePairings: path.join(INDEX_DIR, 'mobile-pairings.json'),
  };
  MEMORY_WIKI_FILES = {
    schema: path.join(MEMORY_WIKI_DIR, 'schema.md'),
    index: path.join(MEMORY_WIKI_DIR, 'index.md'),
    log: path.join(MEMORY_WIKI_DIR, 'log.md'),
    glossary: path.join(MEMORY_WIKI_DIR, 'glossary.md'),
    workingContext: path.join(MEMORY_WIKI_DIR, 'working-context.md'),
  };
}
computeStoragePaths(INITIAL_STORAGE_RESOLUTION.root);

const CODE_SENTINEL_DEFAULT_REPOS = [PROJECT_ROOT];
const CODE_SENTINEL_INTERVAL_MS = Math.max(60_000, Number(process.env.JASPER_CODE_SENTINEL_INTERVAL_MS || 120_000));
const MESSAGES_DB_PATH = path.join(os.homedir(), 'Library', 'Messages', 'chat.db');
const AUTONOMY_DIR = path.join(RUNTIME_ROOT, '.jasper-autonomy');
const AUTONOMY_JOBS_DIR = path.join(AUTONOMY_DIR, 'jobs');
const AUTONOMY_SNAPSHOTS_DIR = path.join(AUTONOMY_DIR, 'snapshots');
const AUTONOMY_LOGS_DIR = path.join(AUTONOMY_DIR, 'logs');
const SUPPORT_BUNDLES_DIR = path.join(AUTONOMY_LOGS_DIR, 'support-bundles');
const PROVIDER_CREDENTIALS_FILE = path.join(AUTONOMY_DIR, 'provider-credentials.json');
const PROVIDER_SETTINGS_FILE = path.join(AUTONOMY_DIR, 'provider-settings.json');
const MODEL_ROUTES_FILE = path.join(AUTONOMY_DIR, 'model-routes.json');
const UI_SETTINGS_PATH = path.join(AUTONOMY_DIR, UI_SETTINGS_FILE);
const OFFBOARDING_ARCHIVES_DIR = expandHome(process.env.JASPER_OFFBOARDING_ARCHIVES_DIR || '~/Documents/Jasper Offboarding');
const TERMINAL_COMMANDS_LOG = path.join(AUTONOMY_LOGS_DIR, 'terminal-commands.jsonl');
const AUTONOMY_JOBS_INDEX = path.join(AUTONOMY_DIR, 'jobs.json');
const WORKFLOW_JOBS_INDEX = path.join(AUTONOMY_DIR, 'workflow-jobs.json');
const NOTIFICATIONS_INDEX = path.join(AUTONOMY_DIR, 'notifications.json');
const HABIT_COACH_STATE = path.join(AUTONOMY_DIR, 'habit-coach.json');
const PROACTIVE_WATCH_STATE = path.join(AUTONOMY_DIR, 'proactive-watch.json');
const WORKFLOW_LOGS_DIR = path.join(AUTONOMY_LOGS_DIR, 'workflows');
const GENERATED_APP_SCREENSHOTS_DIR = path.join(AUTONOMY_DIR, 'screenshots', 'generated-apps');
const SCREEN_CAPTURE_MAX_DISPLAYS = Math.max(1, Math.min(6, Number(process.env.JASPER_SCREEN_MAX_DISPLAYS || 3)));
const SCREEN_CAPTURE_MAX_EDGE = Math.max(720, Math.min(2400, Number(process.env.JASPER_SCREEN_MAX_EDGE || 1600)));
const MACOS_CALENDAR_HELPER_SOURCE = path.join(PROJECT_ROOT, 'server', 'calendar', 'macosCalendarHelper.swift');
const CONTROLLER_THERMOSTAT_HELPER_SOURCE = path.join(PROJECT_ROOT, 'server', 'homekit', 'controllerThermostatHelper.swift');
const MACOS_CALENDAR_HELPER_INFO_PLIST = path.join(PROJECT_ROOT, 'server', 'calendar', 'macosCalendarHelper-Info.plist');
const MACOS_CALENDAR_HELPER_ENTITLEMENTS = path.join(PROJECT_ROOT, 'server', 'calendar', 'macosCalendarHelper-entitlements.plist');
const MACOS_CALENDAR_HELPER_APP = expandHome(process.env.JASPER_CALENDAR_HELPER_APP || '~/Applications/Jasper Calendar Helper.app');
const MACOS_CALENDAR_HELPER_CONTENTS_DIR = path.join(MACOS_CALENDAR_HELPER_APP, 'Contents');
const MACOS_CALENDAR_HELPER_MACOS_DIR = path.join(MACOS_CALENDAR_HELPER_CONTENTS_DIR, 'MacOS');
const MACOS_CALENDAR_HELPER_APP_PLIST = path.join(MACOS_CALENDAR_HELPER_CONTENTS_DIR, 'Info.plist');
const MACOS_CALENDAR_HELPER_BIN = path.join(MACOS_CALENDAR_HELPER_MACOS_DIR, 'JasperCalendarHelper');
const DASHBOARD_SECTIONS_PATH = path.join(PROJECT_ROOT, 'public', 'dashboard-sections.json');
const GESTURE_POINTER_HELPER_SOURCE = path.join(PROJECT_ROOT, 'server', 'gesture', 'gesturePointerHelper.swift');
const GESTURE_POINTER_HELPER_BIN = path.join(AUTONOMY_DIR, 'gesture-pointer-helper');
const GESTURE_CONTROL_TTL_MS = 10 * 60 * 1000;
const GENERATED_APPS_DIR = path.join(RUNTIME_ROOT, 'generated-apps');
const GENERATED_APP_SERVERS_INDEX = path.join(GENERATED_APPS_DIR, 'servers.json');
const AUTONOMY_MAX_HEAL_RETRIES = 2;
const shutdownLimits = shutdownBudget();
const AUTONOMY_PROVIDER_TIMEOUT_MS = shutdownLimits.providerMs;
const AUTONOMY_BUILD_TIMEOUT_MS = shutdownLimits.buildMs;
const AUTONOMY_DEV_PORT = Number(process.env.JASPER_AUTONOMY_DEV_PORT || 3001);
const DEFAULT_TIMEZONE = process.env.JASPER_TIMEZONE || Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Los_Angeles';
const OB1_MIRROR_TIMEOUT_MS = Math.max(250, Number(process.env.JASPER_OB1_MIRROR_TIMEOUT_MS || 2500));
const OPENAI_TEXT_MODEL = process.env.OPENAI_TEXT_MODEL || 'gpt-5.5';
const OPENAI_IMAGE_MODEL = process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1';
const OPENAI_REALTIME_MODEL = process.env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1';
const OPENAI_REALTIME_REASONING_EFFORT = process.env.OPENAI_REALTIME_REASONING_EFFORT || 'low';
const OPENAI_REQUEST_TIMEOUT_MS = Number(process.env.JASPER_OPENAI_REQUEST_TIMEOUT_MS || 110000);
const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
const LOCAL_DATA_RESET_CONFIRMATION = 'RESET JASPER';
const PROVIDER_CREDENTIAL_STORE = String(process.env.JASPER_PROVIDER_CREDENTIAL_STORE || '').trim().toLowerCase();
const PROVIDER_CREDENTIAL_DEFINITIONS = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    envKeys: ['OPENAI_API_KEY'],
    keychainService: 'Jasper Alpha OpenAI API Key',
    keychainAccount: 'openai',
    clientReadable: false,
    requiredFor: ['OpenAI Realtime voice', 'OpenAI images', 'OpenAI specialist tools'],
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    envKeys: ['GEMINI_API_KEY', 'API_KEY'],
    keychainService: 'Jasper Alpha Gemini API Key',
    keychainAccount: 'gemini',
    clientReadable: true,
    requiredFor: ['Google Live voice', 'Gemini reasoning', 'call reply drafting'],
  },
  elevenlabs: {
    id: 'elevenlabs',
    label: 'ElevenLabs',
    envKeys: ['ELEVENLABS_API_KEY'],
    keychainService: 'Jasper Alpha ElevenLabs API Key',
    keychainAccount: 'elevenlabs',
    clientReadable: true,
    requiredFor: ['ElevenLabs voice output'],
  },
  anthropic: {
    id: 'anthropic',
    label: 'Claude (Anthropic)',
    envKeys: ['ANTHROPIC_API_KEY'],
    keychainService: 'Jasper Alpha Anthropic API Key',
    keychainAccount: 'anthropic',
    clientReadable: false,
    requiredFor: ['Claude models for any Jasper component'],
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    envKeys: ['OPENROUTER_API_KEY'],
    keychainService: 'Jasper Alpha OpenRouter API Key',
    keychainAccount: 'openrouter',
    clientReadable: false,
    requiredFor: ['OpenRouter models for any Jasper component'],
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    envKeys: ['GROQ_API_KEY'],
    keychainService: 'Jasper Alpha Groq API Key',
    keychainAccount: 'groq',
    clientReadable: false,
    requiredFor: ['Groq models for any Jasper component'],
  },
  openai_compatible: {
    id: 'openai_compatible',
    label: 'Custom OpenAI-compatible',
    envKeys: ['JASPER_CUSTOM_AI_API_KEY'],
    keychainService: 'Jasper Alpha Custom AI API Key',
    keychainAccount: 'openai-compatible',
    clientReadable: false,
    requiredFor: ['A custom OpenAI-compatible endpoint'],
  },
};

// Not a model provider: the token Work Brain live sync uses for Cloudflare D1.
const WORK_BRAIN_SYNC_CREDENTIAL = {
  id: 'work_brain_sync_cloudflare',
  label: 'Work Brain sync (Cloudflare)',
  envKeys: ['JASPER_WORK_BRAIN_CLOUDFLARE_TOKEN'],
  keychainService: 'Jasper Work Brain Cloudflare Token',
  keychainAccount: 'work-brain-cloudflare',
};

const PROVIDER_SETTING_ENV_DEFAULTS = {
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL || '',
  OPENAI_TEXT_MODEL: process.env.OPENAI_TEXT_MODEL || '',
  OPENAI_IMAGE_MODEL: process.env.OPENAI_IMAGE_MODEL || '',
  OPENAI_REALTIME_MODEL: process.env.OPENAI_REALTIME_MODEL || '',
  OPENAI_REALTIME_REASONING_EFFORT: process.env.OPENAI_REALTIME_REASONING_EFFORT || '',
  ELEVENLABS_VOICE_ID: process.env.ELEVENLABS_VOICE_ID || '',
  ELEVENLABS_SPAM_CALLER_VOICE_ID: process.env.ELEVENLABS_SPAM_CALLER_VOICE_ID || '',
};

function currentOpenAITextModel() {
  return String(process.env.OPENAI_TEXT_MODEL || OPENAI_TEXT_MODEL).trim() || OPENAI_TEXT_MODEL;
}

function currentOpenAIImageModel() {
  return String(process.env.OPENAI_IMAGE_MODEL || OPENAI_IMAGE_MODEL).trim() || OPENAI_IMAGE_MODEL;
}

function currentOpenAIRealtimeModel() {
  const value = String(process.env.OPENAI_REALTIME_MODEL || OPENAI_REALTIME_MODEL).trim() || OPENAI_REALTIME_MODEL;
  if (!['gpt-realtime-2.1', 'gpt-realtime-2'].includes(value)) {
    console.warn(`OpenAI Realtime Diagnostics: invalid model "${value}"; using gpt-realtime-2.1.`);
    return 'gpt-realtime-2.1';
  }
  return value;
}

function currentOpenAIRealtimeReasoningEffort() {
  const value = String(process.env.OPENAI_REALTIME_REASONING_EFFORT || OPENAI_REALTIME_REASONING_EFFORT).trim().toLowerCase();
  if (!['minimal', 'low', 'medium', 'high', 'xhigh'].includes(value)) {
    console.warn(`OpenAI Realtime Diagnostics: invalid reasoning effort "${value}"; using low.`);
    return 'low';
  }
  return value;
}

function currentOpenAIBaseUrl() {
  const rawBaseUrl = String(process.env.OPENAI_BASE_URL || DEFAULT_OPENAI_BASE_URL).trim();
  return normalizeOpenAICompatibleBaseUrl(rawBaseUrl) || DEFAULT_OPENAI_BASE_URL;
}

function restoreEnvKeysToStartup(keys) {
  for (const key of keys) {
    const initialValue = PROVIDER_SETTING_ENV_DEFAULTS[key] || '';
    if (initialValue) {
      process.env[key] = initialValue;
    } else {
      delete process.env[key];
    }
  }
}

function restoreProviderSettingsRuntimeEnv(providerId) {
  if (providerId === 'openai') {
    restoreEnvKeysToStartup(['OPENAI_BASE_URL', 'OPENAI_TEXT_MODEL', 'OPENAI_IMAGE_MODEL', 'OPENAI_REALTIME_MODEL', 'OPENAI_REALTIME_REASONING_EFFORT']);
  }
  if (providerId === 'elevenlabs') {
    restoreEnvKeysToStartup(['ELEVENLABS_VOICE_ID', 'ELEVENLABS_SPAM_CALLER_VOICE_ID']);
  }
}
const providerCredentialEnvSources = new Map();
const providerCredentialPreviousEnvValues = new Map();
const offboardingRoots = { storageRoot: STORAGE_ROOT, runtimeRoot: RUNTIME_ROOT, configRoot: path.dirname(appConfigPath()), archiveRoot: OFFBOARDING_ARCHIVES_DIR };
const offboardingDeletion = createOffboardingDeletion({
  roots: offboardingRoots,
  deleteProviderCredentials: async () => {
    if (providerCredentialStoreMode() !== 'macos-keychain') return;
    for (const definition of Object.values(PROVIDER_CREDENTIAL_DEFINITIONS)) {
      let absent = false;
      for (let attempt = 0; attempt < 50; attempt++) {
        try {
          await execFileAsync('/usr/bin/security', ['delete-generic-password', '-a', definition.keychainAccount, '-s', definition.keychainService], { timeout: 5000, maxBuffer: 64 * 1024 });
        } catch (cause) {
          if (cause.code === 44) { absent = true; break; }
          const error = new Error('Jasper could not remove a saved Keychain credential. Deletion is incomplete; open local data settings to inspect and cancel the remaining request.');
          error.code = cause.code;
          throw error;
        }
      }
      if (!absent) throw new Error('Keychain cleanup reached its bounded item limit. Inspect the partial receipt before continuing.');
    }
  },
});
const allowedOrigins = new Set([
  'http://127.0.0.1:3000',
  'http://127.0.0.1:3001',
  'http://localhost:3000',
  'http://localhost:3001',
  `http://127.0.0.1:${process.env.JASPER_UI_PORT || AUTONOMY_DEV_PORT || 3001}`,
  `http://localhost:${process.env.JASPER_UI_PORT || AUTONOMY_DEV_PORT || 3001}`,
  ...String(process.env.JASPER_ALLOWED_ORIGINS || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean),
]);
// One kill switch for the security gate, the feature store and recovery mode.
// JASPER_KILL_SWITCH at start forces it on; otherwise the saved record applies.
const killSwitchStore = createKillSwitchStore({ filePath: path.join(AUTONOMY_DIR, 'competitive-expansion', 'kill-switch.json'), env: process.env });
const localAgentSecurity = createLocalAgentSecurity({
  env: process.env,
  killSwitch: killSwitchStore,
  host: HOST,
  allowedOrigins: [...allowedOrigins],
});
const hostApprovalSession = createHostApprovalSession({ pipe: inheritedHostApprovalPipe() });
const hostApprovalWork = createHostApprovalWork();
killSwitchStore.subscribe(active => { if (active) hostApprovalSession.cancel(); });
// The agent listens on loopback only, so it answers loopback Host names and
// agent URLs the user configured explicitly; anything else is a DNS-rebinding
// page or a misdirected request, refused before any data or action is reached.
const localAgentHostPolicy = createHostPolicy({
  configuredUrls: [process.env.VITE_JASPER_LOCAL_AGENT_URL, process.env.JASPER_LOCAL_AGENT_URL, process.env.JASPER_GMAIL_REDIRECT_URI],
});

try {
  await offboardingDeletion.applyAtStartup({ claimArchive: root => agentOwnership.claim(root) });
} catch (error) {
  if (!['OFFBOARDING_PREVALIDATION', 'OFFBOARDING_PARTIAL'].includes(error.code)) throw error;
  await awaitDeletionCancellation({
    server, startupUnavailable, allowedOrigins, hostPolicy: localAgentHostPolicy, security: localAgentSecurity,
    manager: offboardingDeletion, reason: redact(error.message, 1000),
    resumeAfterCancel: error.code !== 'OFFBOARDING_PARTIAL',
    readiness: origin => ({ ok: Boolean(BUILD_IDENTITY && DESKTOP_INSTANCE_ID), service: 'JASPER Local Agent', build: BUILD_IDENTITY, diagnostic: BUILD_IDENTITY_DIAGNOSTIC, instanceId: origin ? undefined : DESKTOP_INSTANCE_ID }),
    inventory: () => localDataInventory({ recovery: true }),
  });
  // No providers, indexes, workers or app servers have been initialized yet.
  // A conflicting storage move remains queued for the next ordinary restart.
}
let offboardingPaused = false;
let activeAgentActions = 0;
await loadProviderCredentialsIntoEnv();

function getJasperUiUrl() {
  const explicitUrl = String(process.env.JASPER_UI_URL || '').trim();
  if (explicitUrl) return explicitUrl;
  const configuredPort = Number(process.env.JASPER_UI_PORT || AUTONOMY_DEV_PORT || 3001);
  const port = Number.isInteger(configuredPort) && configuredPort > 0 ? configuredPort : 3001;
  return `http://127.0.0.1:${port}/`;
}

const REMINDER_CHECK_INTERVAL_MS = 60_000;
const INDEX_READ_TIMEOUT_MS = Number(process.env.JASPER_INDEX_READ_TIMEOUT_MS || 5000);
const INDEX_WARNING_THROTTLE_MS = Number(process.env.JASPER_INDEX_WARNING_THROTTLE_MS || 10 * 60 * 1000);
const MACOS_DATALESS_FILE_FLAG = 0x40000000;
const MACOS_CALENDAR_LOOKAHEAD_DAYS = Number(process.env.JASPER_MACOS_CALENDAR_LOOKAHEAD_DAYS || 14);
const MACOS_CALENDAR_MAX_LOOKAHEAD_DAYS = 90;
const MACOS_CALENDAR_SCRIPT_TIMEOUT_MS = Number(process.env.JASPER_MACOS_CALENDAR_TIMEOUT_MS || 45000);
const MACOS_CALENDAR_JXA_TIMEOUT_MS = Number(process.env.JASPER_MACOS_CALENDAR_JXA_TIMEOUT_MS || 15000);
const MACOS_CALENDAR_JXA_CONCURRENCY = Math.max(1, Math.min(6, Number(process.env.JASPER_MACOS_CALENDAR_JXA_CONCURRENCY || 3)));
const MACOS_CALENDAR_DEFAULT_SCAN_LIMIT = Number(process.env.JASPER_MACOS_CALENDAR_DEFAULT_SCAN_LIMIT) > 0
  ? Math.floor(Number(process.env.JASPER_MACOS_CALENDAR_DEFAULT_SCAN_LIMIT)) : Infinity;
const MACOS_CALENDAR_DEFAULT_SCAN_BUDGET_MS = Number(process.env.JASPER_MACOS_CALENDAR_DEFAULT_SCAN_BUDGET_MS || 22000);
const MACOS_CALENDAR_PROVIDER = String(process.env.JASPER_MACOS_CALENDAR_PROVIDER || 'automation').toLowerCase();
const HOMEKIT_CONTROLLER_APP_PATH = expandHome(process.env.JASPER_HOMEKIT_CONTROLLER_APP_PATH || '/Applications/ControllerForHomeKit.app');
const HOMEKIT_CONTROLLER_APP_NAME = process.env.JASPER_HOMEKIT_CONTROLLER_APP_NAME || 'ControllerForHomeKit';
const HOMEKIT_THERMOSTAT_ACCESSORY_NAME = String(process.env.JASPER_HOMEKIT_THERMOSTAT_ACCESSORY_NAME || '').trim();
const HOMEKIT_THERMOSTAT_CONTROLLER_HOME_NAME = String(process.env.JASPER_THERMOSTAT_CONTROLLER_HOME_NAME || '').trim();
const HOMEKIT_THERMOSTAT_CONTROLLER_WORKFLOW_TEMPLATE = String(process.env.JASPER_THERMOSTAT_CONTROLLER_WORKFLOW_TEMPLATE || '').trim();
const HOMEKIT_THERMOSTAT_CONTROLLER_URL_TEMPLATE = String(process.env.JASPER_THERMOSTAT_CONTROLLER_URL_TEMPLATE || '').trim();
const HOMEKIT_THERMOSTAT_SHORTCUT_NAME = process.env.JASPER_THERMOSTAT_SHORTCUT_NAME || 'JASPER Set Thermostat';
const HOMEKIT_THERMOSTAT_MIN_F = Number(process.env.JASPER_THERMOSTAT_MIN_F || 55);
const HOMEKIT_THERMOSTAT_MAX_F = Number(process.env.JASPER_THERMOSTAT_MAX_F || 80);
const HOMEKIT_THERMOSTAT_TIMEOUT_MS = Number(process.env.JASPER_THERMOSTAT_TIMEOUT_MS || 30000);
const MACOS_CALENDAR_DEFAULT_NAMES = String(process.env.JASPER_MACOS_CALENDAR_DEFAULT_NAMES || '')
  .split(',')
  .map(value => value.trim())
  .filter(Boolean);
const MACOS_CALENDAR_NAME_ALIASES = {
  'personal': ['personal', 'home', 'icloud'],
  'personal calendar': ['personal', 'home', 'icloud'],
  'family': ['family', 'home'],
  'family calendar': ['family', 'home'],
  'icloud': ['icloud'],
  'icloud calendar': ['icloud'],
  'work': ['work', 'business', 'company'],
  'work calendar': ['work', 'business', 'company'],
  'business': ['business', 'work', 'company'],
  'business calendar': ['business', 'work', 'company'],
  'company': ['company', 'business', 'work'],
  'company calendar': ['company', 'business', 'work'],
};
const MACOS_CALENDAR_ACCOUNT_BLOCK_ALIASES = [
  {
    keys: ['work', 'work calendar', 'business', 'business calendar'],
    genericBlockIndex: 0,
  },
  {
    keys: ['company', 'company calendar', 'secondary work', 'secondary work calendar'],
    genericBlockIndex: 1,
  },
];
const MORNING_BRIEFING_FORMAT_VERSION = 16;
const reminderDelivery = createReminderDelivery({
  readReminders: () => readIndex('reminders', { strict: true }),
  writeReminders: records => writeIndex('reminders', records),
  writeReminderFile: record => writeReminderMarkdown(record),
  queueVoice: record => queueReminderVoiceNotification(record),
  notifyDesktop: record => sendReminderNotification(record),
  dueAt: record => parseReminderDueDate(record.dueDate),
});
let pendingCall = null;
let pendingMessage = null;
let pendingTeamsReply = null;
let pendingTerminalCommand = null;
let pendingCalendarEvent = null;
const indexWarningLastAt = new Map();
const PENDING_CALL_TTL_MS = 2 * 60 * 1000;
const PENDING_MESSAGE_TTL_MS = 2 * 60 * 1000;
const PENDING_TEAMS_REPLY_TTL_MS = 5 * 60 * 1000;
const PENDING_TERMINAL_TTL_MS = 2 * 60 * 1000;
const PENDING_CALENDAR_EVENT_TTL_MS = 5 * 60 * 1000;
const MOBILE_APPROVAL_TOKEN_TTL_MS = 15 * 60 * 1000;

const NEWS_MANIFEST = {
  session: 'morning_briefing',
  segments: {
    world_news: {
      type: 'iframe',
      title: 'World News Live',
      url: 'https://www.youtube.com/embed/live_stream?channel=UC4R8DWoMoI7CAwX8_LjQHig',
    },
    us_markets: {
      type: 'iframe',
      title: 'US Markets',
      url: 'https://s.tradingview.com/widgetembed/?symbol=SP%3ASPX&theme=dark',
    },
    local_weather: {
      type: 'iframe',
      title: 'Local Weather',
      url: 'https://embed.windy.com/embed2.html?lat=45.43&lon=-122.54&detailLat=45.43&detailLon=-122.54&zoom=6&level=surface&overlay=wind&product=ecmwf&calendar=now&marker=true&detail=true&metricWind=mph&metricTemp=%C2%B0F',
    },
  },
};
const YOUTUBE_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/;
const YOUTUBE_LIST_ID_RE = /^[a-zA-Z0-9_-]{12,}$/;
const YOUTUBE_CHANNEL_ID_RE = /^UC[a-zA-Z0-9_-]{22}$/;
const YOUTUBE_HANDLE_RE = /^@[\w.-]{2,}$/;
const YOUTUBE_FETCH_TIMEOUT_MS = Number(process.env.JASPER_YOUTUBE_RESOLVE_TIMEOUT_MS || 10000);
const BUILT_IN_YOUTUBE_CHANNEL_ALIASES = {
  'the daily ai show': 'UCe-19rSBRgIciETwZz93OFQ',
  'daily ai show': 'UCe-19rSBRgIciETwZz93OFQ',
};
const morningBriefingJobs = new Map();
const autonomyJobs = new Map();
const generatedAppServers = new Map();
const gestureControlSessions = new Map();
let gesturePointerHelper = null;
let memoryGraphOb1Cache = {
  fetchedAt: 0,
  items: [],
  status: { ok: false, message: 'OB1 thoughts have not been loaded yet.' },
};
const codeSentinelState = {
  timer: null,
  lastRunAt: '',
  lastResult: null,
  dedupe: new Map(),
};
let managedDevProcess = null;
let managedUiProcess = null;
let shutdownStarted = false;
let reminderCheckTimer = null;
let habitRetentionTimer = null;
let proactiveWatchFirstCheck = null;
let connectorRecheckTimer = null;
const CONNECTOR_RECHECK_DELAY_MS = 5 * 1000;
const PROACTIVE_WATCH_FIRST_CHECK_MS = 60 * 1000;
let memoryMirrorRetryTimer = null;
let startupTask = Promise.resolve();

const gestureSessionSummary = (session) => ({
  sessionId: session.sessionId,
  mode: session.mode,
  status: session.status,
  startedAt: session.startedAt,
  expiresAt: session.expiresAt,
  clientCount: session.clients?.size || 0,
});

function pruneGestureSessions() {
  const now = Date.now();
  for (const [sessionId, session] of gestureControlSessions.entries()) {
    if (session.expiresAtMs <= now || session.status === 'stopped') {
      releaseGesturePointer(session);
      for (const client of session.clients || []) {
        try {
          client.close(1000, 'gesture session expired');
        } catch {
          // Best-effort cleanup.
        }
      }
      gestureControlSessions.delete(sessionId);
    }
  }
}

async function gestureControlStatus() {
  pruneGestureSessions();
  return {
    ok: true,
    message: 'Gesture control status loaded.',
    gestureControl: {
      platform: process.platform,
      inAppSupported: true,
      nativeSupported: process.platform === 'darwin',
      nativePermission: process.platform === 'darwin' ? 'macos-accessibility-required' : 'unavailable',
      ttlMs: GESTURE_CONTROL_TTL_MS,
      sessions: [...gestureControlSessions.values()].map(gestureSessionSummary),
    },
  };
}

async function startGestureControl(args = {}) {
  pruneGestureSessions();
  const mode = String(args.mode || 'in_app').trim() === 'native' ? 'native' : 'in_app';
  if (mode === 'native' && process.platform !== 'darwin') {
    return {
      ok: false,
      message: 'Native gesture cursor control is only available on macOS.',
      status: 'unsupported_platform',
    };
  }

  const ttlMs = Math.max(30_000, Math.min(GESTURE_CONTROL_TTL_MS, Number(args.ttlMs || GESTURE_CONTROL_TTL_MS)));
  const sessionId = createAutonomyId('gesture');
  const startedAtMs = Date.now();
  const session = {
    sessionId,
    mode,
    status: 'active',
    startedAt: new Date(startedAtMs).toISOString(),
    expiresAt: new Date(startedAtMs + ttlMs).toISOString(),
    expiresAtMs: startedAtMs + ttlMs,
    clients: new Set(),
    mouseDown: false,
  };

  if (mode === 'native') {
    try {
      await ensureGesturePointerHelper();
    } catch (error) {
      return {
        ok: false,
        message: `Native gesture cursor unavailable. Grant Accessibility permission to the app running npm run agent, then retry. Details: ${redact(error instanceof Error ? error.message : String(error), 600)}`,
        status: 'native_helper_unavailable',
      };
    }
  }

  gestureControlSessions.set(sessionId, session);
  return {
    ok: true,
    message: mode === 'native'
      ? 'Native gesture cursor session started. Press Esc or stop gesture control to release it.'
      : 'In-app Jasper gesture pointer session started.',
    gestureControl: {
      ...gestureSessionSummary(session),
      ttlMs,
      wsUrl: mode === 'native' ? `ws://${HOST}:${PORT}/gesture-pointer?sessionId=${encodeURIComponent(sessionId)}` : '',
    },
  };
}

async function stopGestureControl(args = {}) {
  const requestedSessionId = String(args.sessionId || args.id || '').trim();
  const sessions = requestedSessionId
    ? [[requestedSessionId, gestureControlSessions.get(requestedSessionId)]].filter(([, session]) => session)
    : [...gestureControlSessions.entries()];

  for (const [sessionId, session] of sessions) {
    releaseGesturePointer(session);
    session.status = 'stopped';
    for (const client of session.clients || []) {
      try {
        client.close(1000, 'gesture control stopped');
      } catch {
        // Best-effort cleanup.
      }
    }
    gestureControlSessions.delete(sessionId);
  }

  return {
    ok: true,
    message: sessions.length ? 'Gesture control stopped.' : 'No active gesture control session was found.',
    stoppedCount: sessions.length,
  };
}

async function ensureGesturePointerHelper() {
  if (gesturePointerHelper?.process && !gesturePointerHelper.process.killed) {
    return gesturePointerHelper;
  }

  await fs.mkdir(path.dirname(GESTURE_POINTER_HELPER_BIN), { recursive: true });
  let shouldCompile = true;
  try {
    const [sourceStat, binStat] = await Promise.all([
      fs.stat(GESTURE_POINTER_HELPER_SOURCE),
      fs.stat(GESTURE_POINTER_HELPER_BIN),
    ]);
    shouldCompile = sourceStat.mtimeMs > binStat.mtimeMs;
  } catch {
    shouldCompile = true;
  }

  if (shouldCompile) {
    const moduleCachePath = path.join(AUTONOMY_DIR, 'swift-module-cache');
    await fs.mkdir(moduleCachePath, { recursive: true });
    await execFileAsync('swiftc', ['-module-cache-path', moduleCachePath, GESTURE_POINTER_HELPER_SOURCE, '-o', GESTURE_POINTER_HELPER_BIN], {
      timeout: 20_000,
      maxBuffer: 2 * 1024 * 1024,
    });
  }

  const child = spawn(GESTURE_POINTER_HELPER_BIN, [], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stderr.on('data', chunk => {
    const text = redact(String(chunk || '').trim(), 600);
    if (text) console.warn(`Gesture pointer helper: ${text}`);
  });
  child.on('exit', () => {
    if (gesturePointerHelper?.process === child) gesturePointerHelper = null;
  });

  await new Promise((resolve, reject) => {
    // On failure, detach the listener and kill the child: leaving it running
    // would leak one orphaned helper (holding Accessibility control) per
    // failed start attempt.
    const fail = (error) => {
      clearTimeout(timeout);
      child.stdout.off('data', onData);
      try {
        child.kill('SIGTERM');
      } catch {
        // The process may already be gone.
      }
      reject(error);
    };
    const timeout = setTimeout(() => fail(new Error('Gesture pointer helper did not become ready.')), 5000);
    const onData = (chunk) => {
      if (String(chunk || '').includes('READY')) {
        clearTimeout(timeout);
        child.stdout.off('data', onData);
        resolve();
      }
    };
    child.once('error', error => fail(error));
    child.stdout.on('data', onData);
  });

  gesturePointerHelper = {
    process: child,
    stdin: child.stdin,
  };
  return gesturePointerHelper;
}

function sendGesturePointerCommand(command = {}) {
  if (!gesturePointerHelper?.stdin?.writable) return false;
  gesturePointerHelper.stdin.write(`${JSON.stringify(command)}\n`);
  return true;
}

function releaseGesturePointer(session) {
  if (!session || session.mode !== 'native') return;
  if (session.mouseDown) {
    sendGesturePointerCommand({ type: 'up' });
    session.mouseDown = false;
  } else {
    sendGesturePointerCommand({ type: 'stop' });
  }
}

function handleGesturePointerMessage(session, data) {
  let payload;
  try {
    payload = JSON.parse(String(data || '{}'));
  } catch {
    return;
  }

  const type = String(payload.type || '').trim();
  if (!['move', 'down', 'up', 'lost', 'stop'].includes(type)) return;
  const x = Number(payload.x);
  const y = Number(payload.y);
  const command = {
    type,
    x: Number.isFinite(x) ? x : undefined,
    y: Number.isFinite(y) ? y : undefined,
  };

  if (type === 'down') session.mouseDown = true;
  if (['up', 'lost', 'stop'].includes(type)) session.mouseDown = false;
  sendGesturePointerCommand(command);
}

function attachGesturePointerWebSocket(server) {
  const wss = new WebSocketServer({ noServer: true });
  const handleUpgrade = (req, socket, head) => {
    if (shutdownStarted) { socket.destroy(); return; }
    if (streamCohostService.handleUpgrade(req, socket, head)) return;
    if (!localAgentHostPolicy.allowsRequest(req)) {
      socket.write('HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }

    let url;
    try {
      url = new URL(req.url || '/', LOCAL_AGENT_BASE_URL);
    } catch {
      socket.destroy();
      return;
    }

    if (url.pathname !== '/gesture-pointer') {
      socket.destroy();
      return;
    }
    pruneGestureSessions();
    const sessionId = String(url.searchParams.get('sessionId') || '').trim();
    const session = gestureControlSessions.get(sessionId);
    if (!session || session.mode !== 'native' || session.status === 'stopped') {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, ws => {
      session.clients.add(ws);
      session.status = 'streaming';
      ws.on('message', data => handleGesturePointerMessage(session, data));
      ws.on('close', () => {
        session.clients.delete(ws);
        releaseGesturePointer(session);
      });
      ws.send(JSON.stringify({ ok: true, sessionId, expiresAt: session.expiresAt }));
    });
  };
  server.on('upgrade', handleUpgrade);
  return () => {
    server.removeListener('upgrade', handleUpgrade);
    for (const client of wss.clients) client.terminate();
    wss.close();
  };
}

const appMap = {
  calendar: 'Calendar',
  calculator: 'Calculator',
  chrome: 'Google Chrome',
  claude: 'Claude',
  'claude code': 'Claude Code URL Handler',
  controller: 'ControllerForHomeKit',
  'controller for homekit': 'ControllerForHomeKit',
  codex: 'Codex',
  discord: 'Discord',
  facetime: 'FaceTime',
  finder: 'Finder',
  home: 'ControllerForHomeKit',
  'home controller': 'ControllerForHomeKit',
  homekit: 'ControllerForHomeKit',
  'homekit controller': 'ControllerForHomeKit',
  mail: 'Mail',
  maps: 'Maps',
  messages: 'Messages',
  'microsoft teams': 'Microsoft Teams',
  music: 'Music',
  notes: 'Notes',
  notion: 'Notion',
  obsidian: 'Obsidian',
  photos: 'Photos',
  raycast: 'Raycast',
  safari: 'Safari',
  settings: 'System Settings',
  slack: 'Slack',
  spotify: 'Spotify',
  teams: 'Microsoft Teams',
  terminal: 'Terminal',
  vscode: 'Visual Studio Code',
  wave: 'Wave',
  zoom: 'zoom.us',
};

const appSearchRoots = [
  '/Applications',
  '/System/Applications',
  '/System/Applications/Utilities',
  '~/Applications',
];
const installedAppsCache = {
  loadedAt: 0,
  apps: [],
};
const INSTALLED_APPS_CACHE_MS = 60_000;

const capabilities = [
  {
    action: 'open_app',
    description: 'Open an installed macOS application by name from standard Applications folders.',
    examples: ['Open Calculator', 'Open Notes', 'Open Claude', 'Open Figma'],
  },
  {
    action: 'open_url',
    description: 'Open an http or https URL in the default browser.',
    examples: ['Open https://calendar.google.com'],
  },
  {
    action: 'run_shortcut',
    description: 'Run a macOS Shortcut whose name starts with JASPER, or a built-in JASPER routine with the same name.',
    examples: ['Run shortcut JASPER Start Work Mode'],
  },
  {
    action: 'set_thermostat_temperature',
    description: 'Open ControllerForHomeKit, open the thermostat details sheet automatically when possible, and set a validated thermostat target directly, with Controller workflow or JASPER Shortcut fallbacks.',
    examples: ['Set the thermostat to 72', 'Set the heat to 69 degrees'],
  },
  {
    action: 'system_info',
    description: 'Return basic local system information plus current Pacific date/time.',
    examples: ['What computer am I on?', 'What time is it?'],
  },
  {
    action: 'current_time',
    description: 'Return the current date and time in the configured Pacific timezone.',
    examples: ['What time is it?', 'What is today?'],
  },
  {
    action: 'list_macos_calendars',
    description: 'List calendars configured in the local macOS Calendar app so Jasper can read multiple local calendar accounts.',
    examples: ['List my Mac calendars', 'Connect my local calendars'],
  },
  {
    action: 'read_macos_calendar_events',
    description: 'Read upcoming events from one or more calendars configured in the local macOS Calendar app.',
    examples: ['Read events from my Mac calendars', 'What is on my local calendar?'],
  },
  {
    action: 'create_macos_calendar_event',
    description: 'Stage or create a new event in the local macOS Calendar app. Event creation requires a follow-up confirmation.',
    examples: ['Stage a calendar event for tomorrow at 2', 'Confirm the staged calendar event'],
  },
  {
    action: 'read_messages',
    description: 'Read recent text messages from the local macOS Messages database. Requires macOS Full Disk Access for the local agent process.',
    examples: ['Read my latest text messages', 'Any recent messages from Alex?'],
  },
  {
    action: 'send_message',
    description: 'Send a text/iMessage through the macOS Messages app to an explicit phone number, email, or Messages buddy.',
    examples: ['Text Alex that I am running five minutes late'],
  },
  {
    action: 'teams_status',
    description: 'Check Microsoft Teams UI readiness for visible compose assistance. Requires macOS Accessibility/Automation permission for live window checks.',
    examples: ['Check Teams compose readiness'],
  },
  {
    action: 'teams_stage_reply',
    description: 'Draft a reply into the visible Microsoft Teams compose box without sending. The user must review the visible draft before confirmation.',
    examples: ['Draft this reply to Maya in Teams'],
  },
  {
    action: 'teams_send_staged_reply',
    description: 'Send the currently visible Microsoft Teams compose draft only after teams_stage_reply and explicit confirmation.',
    examples: ['Send the staged Teams reply'],
  },
  {
    action: 'start_call',
    description: 'Stage or confirm a Mac FaceTime/iPhone Continuity phone call. Staging never dials; confirmation opens the call URL.',
    examples: ['Stage a call to 555-123-4567', 'Confirm the staged call'],
  },
  {
    action: 'list_capabilities',
    description: 'List available local computer actions.',
    examples: ['What can you do on my computer?'],
  },
  {
    action: 'capture_screens',
    description: 'Capture snapshots of the user\'s visible Mac displays for screen-aware visual questions. Requires macOS Screen Recording permission for the local agent process.',
    examples: ['Capture my monitors', 'Look at my screen'],
  },
  {
    action: 'native_context_status',
    description: 'Report native Mac helper readiness for frontmost app/window context, clipboard handoff, and Jasper quick panel focus.',
    examples: ['Check native context helper status'],
  },
  {
    action: 'capture_native_context',
    description: 'Capture read-only frontmost app/window context and, only when explicitly requested, current clipboard text.',
    examples: ['Capture the current app context', 'Capture native context with clipboard'],
  },
  {
    action: 'open_quick_panel',
    description: 'Open or focus the Jasper web UI as the native quick panel target.',
    examples: ['Open Jasper quick panel'],
  },
  {
    action: 'submit_native_prompt',
    description: 'Queue a native quick prompt and optional native context for Jasper without executing downstream actions.',
    examples: ['Queue this native prompt for Jasper'],
  },
  {
    action: 'start_vision_session',
    description: 'Start an explicit permissioned camera or screen vision session with a visible scope and TTL.',
    examples: ['Start a screen vision session', 'Start camera vision session'],
  },
  {
    action: 'stop_vision_session',
    description: 'Stop an active permissioned vision session.',
    examples: ['Stop screen sharing', 'Stop the vision session'],
  },
  {
    action: 'list_vision_sessions',
    description: 'List recent permissioned vision sessions and active capture scopes.',
    examples: ['Show active vision sessions'],
  },
  {
    action: 'gesture_control_status',
    description: 'Report Jasper hand gesture control readiness and active in-app/native pointer sessions.',
    examples: ['Check gesture control status'],
  },
  {
    action: 'start_gesture_control',
    description: 'Start an explicit short-lived hand gesture control session. Native cursor mode requires macOS Accessibility permission.',
    examples: ['Start Jasper gesture pointer', 'Start native gesture cursor'],
  },
  {
    action: 'stop_gesture_control',
    description: 'Stop active hand gesture control sessions and release any native mouse-down state.',
    examples: ['Stop gesture control'],
  },
  {
    action: 'terminal_command',
    description: 'Run a tightly allowlisted Terminal command from the JASPER project folder. Read-only inspection commands can run directly; confirmation-required commands must be staged first.',
    examples: ['Run git status', 'Search the project for morningBriefing', 'Run npm run build'],
  },
  {
    action: 'create_code_project',
    description: 'Create a static app, tool, game, or code project inside the generated-apps sandbox from explicit file contents.',
    examples: ['Create a snake game', 'Build a landing page prototype', 'Create a local calculator app'],
  },
  {
    action: 'claude_code_project',
    description: 'Ask Claude Code to build or modify a static app, tool, game, or code project inside one generated-apps sandbox. Bash is disabled; Claude can only read and edit files in the generated project folder.',
    examples: ['Have Claude Code build a snake game', 'Use Claude Code to create a local calculator app'],
  },
  {
    action: 'codex_code_project',
    description: 'Ask Codex to build or modify a static app, tool, game, or code project inside one generated-apps sandbox. Codex runs in workspace-write mode scoped to the generated project folder.',
    examples: ['Have Codex build a snake game', 'Use Codex to create a local calculator app'],
  },
  {
    action: 'serve_code_project',
    description: 'Serve a generated static project from generated-apps on a localhost port.',
    examples: ['Run the snake game locally', 'Open the generated calculator app'],
  },
  {
    action: 'stop_code_project',
    description: 'Stop serving a generated project and free its localhost port.',
    examples: ['Stop the snake game server', 'Shut down the generated calculator app'],
  },
  {
    action: 'list_code_projects',
    description: 'List generated apps and code projects created in the sandbox.',
    examples: ['List my generated apps', 'What projects has Jasper created?'],
  },
  {
    action: 'get_code_project_report',
    description: 'Return a generated app report with manifest details, workflow history, latest browser-quality results, reviewer verdict, repair attempts, logs, and screenshot links when available.',
    examples: ['Show the report for tetris-game', 'What happened with the generated app?'],
  },
  {
    action: 'supervisor_status',
    description: 'Report health for Jasper local agent, Jasper UI, generated app servers, and supervisor-managed processes.',
    examples: ['Check your agents', 'What is running?'],
  },
  {
    action: 'security_status',
    description: 'Report the local-agent security posture, kill-switch state, rate caps, redaction coverage, and untrusted-content gate coverage.',
    examples: ['Check your security status', 'Is Jasper security healthy?'],
  },
  {
    action: 'runtime_status',
    description: 'Report Jasper runtime health across local agent, UI, providers, orchestration, Wave, OB1, notifications, storage, and workflow jobs.',
    examples: ['Check Jasper runtime status', 'Show provider reliability'],
  },
  {
    action: 'collect_support_bundle',
    description: 'Create a local redacted support status bundle; no upload. Deeper connection setup probes (Messages, Teams and Gmail) are skipped by default. Include setupDiagnostics: true only when the user explicitly requests these probes, or use profile_setup_diagnostics for a selected connection.',
    examples: ['Collect support diagnostics', 'Create a Jasper support bundle'],
  },
  {
    action: 'proactive_watch',
    description: 'Jasper\'s background watch of the Mac Calendar, Gmail, text messages, Wave meetings and the Teams unread number. command: status (what is watched, how often, last checks), on, off, or check_now; optional source: calendar, email, messages, wave or teams to turn just one on or off. Alerts for every new text from a person, more unread in Teams, upcoming timed events in the next ten minutes, clashes and last-minute calendar changes, emails needing a reply or with a deadline, the reply the user was waiting for, wins, and new Wave action items.',
    examples: ['What are you watching for me?', 'Stop watching my texts', 'Check my calendar and email now'],
  },
  {
    action: 'chief_of_staff_brief',
    description: 'Create a doctrine-aware Chief of Staff brief from Jasper todos, reminders, meetings, and the north-star doctrine file.',
    examples: ['Give me my Chief of Staff brief', 'What should I focus on today?'],
  },
  {
    action: 'chief_of_staff_status',
    description: 'Check whether the Chief of Staff north-star doctrine is configured and where Jasper stores it.',
    examples: ['Is Chief of Staff configured?', 'Where is my north star file?'],
  },
  {
    action: 'code_sentinel_check',
    description: 'Check configured project repositories for important engineering signals and queue concise Jasper notifications for alerts.',
    examples: ['Run Code Sentinel', 'Check my projects'],
  },
  {
    action: 'start_code_sentinel_monitor',
    description: 'Start the Code Sentinel background monitor for configured repositories.',
    examples: ['Start monitoring my repos', 'Keep an eye on my projects'],
  },
  {
    action: 'stop_code_sentinel_monitor',
    description: 'Stop the Code Sentinel background monitor.',
    examples: ['Stop monitoring repos', 'Pause Code Sentinel'],
  },
  {
    action: 'code_sentinel_status',
    description: 'Report Code Sentinel monitor status and the latest repository check.',
    examples: ['Is Code Sentinel running?', 'What did Code Sentinel last see?'],
  },
  {
    action: 'start_design_agent',
    description: 'Launch a Jasper design-agent workflow that creates and validates a high-quality static mockup or UI prototype.',
    examples: ['Start the design agent for this dashboard', 'Make a design mockup'],
  },
  {
    action: 'heal_jasper_failure',
    description: 'Run Jasper self-healing for an explicit reported Jasper UI/local-agent failure. Creates a project snapshot, asks Codex for a focused repair, runs the build, and rolls back protected or broken changes.',
    examples: ['Fix the Jasper agents', 'Heal the weather HUD failure', 'Repair the local agent issue'],
  },
  {
    action: 'self_modify_status',
    description: 'Report the latest Jasper autonomy/self-healing job, changed files, build result, and rollback status.',
    examples: ['Check self-healing status', 'What happened with the repair job?'],
  },
  {
    action: 'start_jasper_ui',
    description: 'Start the Jasper Vite UI on localhost through the local supervisor if it is not already responding.',
    examples: ['Start your UI', 'Spin up Jasper locally'],
  },
  {
    action: 'restart_jasper_ui',
    description: 'Restart the supervisor-managed Jasper Vite UI process.',
    examples: ['Restart your UI', 'Heal the Jasper interface'],
  },
  {
    action: 'restart_local_agent',
    description: 'Schedule a supervised local-agent restart when the agent is alive but stale, slow, or degraded.',
    examples: ['Restart local agent', 'Fix the local agent'],
  },
  {
    action: 'smoke_test_code_project',
    description: 'Run a basic HTTP smoke test against a generated app server and report whether the page responds.',
    examples: ['Smoke test the generated app', 'Check the Codex app'],
  },
  {
    action: 'browser_validate_code_project',
    description: 'Run headless Chrome validation against a generated app to confirm rendering, basic controls, canvas output, and console health.',
    examples: ['Browser validate the Tetris app', 'Check if the generated game actually renders'],
  },
  {
    action: 'orchestration_status',
    description: 'Check optional orchestration adapters for LangGraph, OpenAI Agents SDK, OB1, Wave, and Mastra without failing if credentials are missing.',
    examples: ['Check orchestration status', 'Is LangGraph available?'],
  },
  {
    action: 'list_workflows',
    description: 'List durable LangGraph workflows exposed by the local agent.',
    examples: ['List available workflows'],
  },
  {
    action: 'run_workflow',
    description: 'Run a named LangGraph workflow through the local agent safety boundary.',
    examples: ['Run generated_app_check for claude-smoke-test'],
  },
  {
    action: 'start_workflow',
    description: 'Start a named LangGraph workflow asynchronously so Jasper can provide spoken progress updates while it runs.',
    examples: ['Start agentic app creation for a Tetris game'],
  },
  {
    action: 'get_workflow_status',
    description: 'Check an asynchronous workflow job and return the latest phase, spoken update, result, and URL.',
    examples: ['Get workflow status for workflow_abc123'],
  },
  {
    action: 'create_notification',
    description: 'Queue a durable voice announcement for Jasper to speak from the UI notification layer.',
    examples: ['Tell me when the workflow is finished', 'Create a voice notification'],
  },
  {
    action: 'claim_notifications',
    description: 'Claim pending voice notifications so the Jasper UI can wake and announce them exactly once.',
    examples: ['Claim pending Jasper notifications'],
  },
  {
    action: 'complete_notification',
    description: 'Mark a claimed voice notification as announced, dismissed, or failed.',
    examples: ['Mark notification complete'],
  },
  {
    action: 'home_intercom_status',
    description: 'Report the loopback-only Jasper Home Intercom gateway and current local pairing code.',
    examples: ['Check Home Intercom status'],
  },
  {
    action: 'claim_home_intercom_message',
    description: 'Claim the next in-memory Home Intercom message for one Jasper voice announcement.',
    examples: ['Claim the next Home Intercom message'],
  },
  {
    action: 'list_notifications',
    description: 'List recent durable Jasper notifications by status.',
    examples: ['Show pending notifications'],
  },
  {
    action: 'list_workflow_jobs',
    description: 'List recent asynchronous workflow jobs with phase, elapsed time, spoken update, result, and URL.',
    examples: ['Show recent workflow jobs', 'What app creation jobs are running?'],
  },
  {
    action: 'list_connectors',
    description: 'List Jasper connector readiness and action-level permissions for local-first product surfaces.',
    examples: ['Show Jasper connections', 'What permissions are enabled?'],
  },
  {
    action: 'list_connector_manifests',
    description: 'Return manifest-shaped connector definitions with setup, revoke, health, permission, and safety metadata.',
    examples: ['List connector manifests', 'Show plugin definitions'],
  },
  {
    action: 'capability_profile_status',
    description: 'Return Jasper capability registry and profile readiness across Core, Creator, Operator, Developer, Privacy First, and Full profiles.',
    examples: ['Show Jasper profiles', 'What Jasper profile is ready?'],
  },
  {
    action: 'profile_setup_guide',
    description: 'Return ordered setup guidance and optional Jasper-run setup actions for a selected capability profile.',
    examples: ['Show setup guide for Operator', 'What do I need to enable Full profile?'],
  },
  {
    action: 'profile_setup_diagnostics',
    description: 'Run read-only setup diagnostics for profile gaps such as Gmail OAuth, Mac Messages permissions, and Teams UI permissions.',
    examples: ['Check Operator setup diagnostics', 'Diagnose Messages and Teams permissions'],
  },
  {
    action: 'check_connector',
    description: 'Run a read-only connector readiness check with setup, revoke, and health guidance.',
    examples: ['Check the Wave connector', 'Check OpenAI setup'],
  },
  {
    action: 'revoke_connector',
    description: 'Disable all Jasper actions for a connector and return the external revoke steps.',
    examples: ['Revoke Wave from Jasper', 'Disable OpenAI actions'],
  },
  {
    action: 'start_workflow_recording',
    description: 'Start Teach Jasper mode for recording high-level workflow template steps.',
    examples: ['Teach Jasper a prep-my-day workflow'],
  },
  {
    action: 'record_workflow_step',
    description: 'Record a high-level Teach Jasper workflow step such as a prompt, tool call, checkpoint, native context, or confirmation.',
    examples: ['Record a workflow checkpoint'],
  },
  {
    action: 'stop_workflow_recording',
    description: 'Save the active Teach Jasper recording as a reusable workflow template.',
    examples: ['Save the taught workflow'],
  },
  {
    action: 'list_workflow_templates',
    description: 'List reusable Teach Jasper workflow templates.',
    examples: ['List taught workflows'],
  },
  {
    action: 'run_workflow_template',
    description: 'Stage a Teach Jasper workflow template through the durable workflow/notification surface.',
    examples: ['Run my prep-day workflow template'],
  },
  {
    action: 'list_specialists',
    description: 'List structured OpenAI Agents SDK specialists available for advisory extraction and review.',
    examples: ['List your specialists'],
  },
  {
    action: 'run_specialist',
    description: 'Run a named OpenAI Agents SDK specialist with structured input. Specialists are advisory and cannot mutate local files.',
    examples: ['Review generated app claude-smoke-test', 'Extract action items from this transcript'],
  },
  {
    action: 'ob1_search',
    description: 'Search optional OB1/Open Brain shared memory through the official remote MCP server when configured.',
    examples: ['Search OB1 for Jasper architecture'],
  },
  {
    action: 'ob1_capture',
    description: 'Capture a standalone thought into optional OB1/Open Brain shared memory through the official remote MCP server.',
    examples: ['Capture this architecture decision in OB1'],
  },
  {
    action: 'ob1_list_thoughts',
    description: 'List recent optional OB1/Open Brain thoughts through the official remote MCP server.',
    examples: ['List recent OB1 memories'],
  },
  {
    action: 'ob1_thought_stats',
    description: 'Get optional OB1/Open Brain memory totals, types, topics, and people through the official remote MCP server.',
    examples: ['Show OB1 memory stats'],
  },
  {
    action: 'ob1_family_calendar',
    description: 'Call the optional OB1 Family Calendar MCP extension when configured. Allowed tools: add_family_member, add_activity, get_week_schedule, search_activities, add_important_date, get_upcoming_dates.',
    examples: ['Add an OB1 family calendar activity', 'Get the OB1 family schedule for this week'],
  },
  {
    action: 'wave_status',
    description: 'Check optional Wave MCP meeting integration status and required configuration without exposing secrets.',
    examples: ['Check Wave meeting integration status'],
  },
  {
    action: 'wave_memory_status',
    description: 'Report Wave ambient-memory import status, latest imports, and Wave MCP/API readiness.',
    examples: ['Check Wave ambient memory', 'Has Wave synced into memory?'],
  },
  {
    action: 'ingest_wave_session',
    description: 'Import one Wave session transcript into Jasper meetings and memory using Wave speaker labels. Optional action-item todos require createTodos true.',
    examples: ['Import Wave session sess_123 into memory'],
  },
  {
    action: 'sync_wave_sessions',
    description: 'Import recent Wave sessions into Jasper memory, deduping sessions that were already imported.',
    examples: ['Sync the latest five Wave sessions into memory'],
  },
  {
    action: 'wave_search_sessions',
    description: 'Search read-only Wave meeting sessions semantically through Wave MCP when configured.',
    examples: ['Search Wave for API pricing decisions', 'Find Wave meetings with Acme'],
  },
  {
    action: 'wave_list_sessions',
    description: 'List recent read-only Wave meeting sessions with metadata through Wave MCP when configured.',
    examples: ['List my recent Wave meetings', 'Show Wave sessions in my work folder'],
  },
  {
    action: 'wave_list_folders',
    description: 'List Wave folders available to the authenticated Wave MCP user.',
    examples: ['List my Wave folders'],
  },
  {
    action: 'wave_get_session',
    description: 'Load read-only Wave session metadata, summary, notes, and optionally transcript for a session id.',
    examples: ['Get Wave session sess_123'],
  },
  {
    action: 'wave_get_transcript',
    description: 'Load a Wave session transcript with speaker attribution when configured.',
    examples: ['Get the transcript for Wave session sess_123'],
  },
  {
    action: 'wave_api_status',
    description: 'Check optional Wave Developer API status and required configuration without exposing secrets.',
    examples: ['Check Wave API status'],
  },
  {
    action: 'wave_desktop_status',
    description: 'Check local Wave desktop app, CLI, Shortcut, and deep-link launch configuration without exposing secrets.',
    examples: ['Check Wave desktop recording setup'],
  },
  {
    action: 'wave_start_recording',
    description: 'Launch Wave recording through a configured Wave CLI command, JASPER Shortcut, Wave deep link, or by opening the Wave app for manual start.',
    examples: ['Start Wave recording', 'Open Wave to record this meeting'],
  },
  {
    action: 'wave_api_account',
    description: 'Read Wave account and subscription/session-count information through the Developer API.',
    examples: ['Check my Wave account status'],
  },
  {
    action: 'wave_api_list_sessions',
    description: 'List Wave sessions through the Developer API for sync, pagination, tag, folder, or bulk workflow use.',
    examples: ['List recent Wave API sessions'],
  },
  {
    action: 'wave_api_get_session',
    description: 'Get Wave session metadata, summary, notes, tags, favorite status, and action-item metadata by id.',
    examples: ['Get Wave API session sess_123'],
  },
  {
    action: 'wave_api_search_sessions',
    description: 'Search Wave sessions through the Developer API when a workflow needs API-shaped results.',
    examples: ['Search Wave API for pricing meetings'],
  },
  {
    action: 'wave_api_get_transcript',
    description: 'Get a Wave session transcript through the Developer API for sync/export/local-memory workflows.',
    examples: ['Get Wave API transcript sess_123'],
  },
  {
    action: 'wave_api_get_action_items',
    description: 'Read structured Wave session action items and version for safe If-Match writeback.',
    examples: ['Get Wave action items for session sess_123'],
  },
  {
    action: 'wave_api_update_session',
    description: 'Update Wave session title, notes, tags, favorite status, or action_items. Requires confirmed true.',
    examples: ['Update Wave session tags after confirmation'],
  },
  {
    action: 'wave_api_update_action_items',
    description: 'Write structured action_items back to a Wave session. Requires confirmed true.',
    examples: ['Write these action items back to Wave after confirmation'],
  },
  {
    action: 'wave_api_get_media',
    description: 'Read signed Wave audio/video media URLs for a session. URLs expire.',
    examples: ['Get media URL for Wave session sess_123'],
  },
  {
    action: 'wave_api_stats',
    description: 'Read Wave aggregate session statistics for a date range.',
    examples: ['Show Wave meeting stats this month'],
  },
  {
    action: 'wave_api_bulk_export',
    description: 'Bulk export up to 50 Wave sessions by id, optionally including transcripts.',
    examples: ['Bulk export these Wave sessions'],
  },
  {
    action: 'wave_api_list_folders',
    description: 'List Wave folders through the Developer API.',
    examples: ['List Wave API folders'],
  },
  {
    action: 'wave_api_create_folder',
    description: 'Create a Wave folder. Requires confirmed true.',
    examples: ['Create a Wave folder after confirmation'],
  },
  {
    action: 'wave_api_add_session_to_folder',
    description: 'Add a Wave session to a folder. Requires confirmed true.',
    examples: ['Add this Wave session to the work folder after confirmation'],
  },
  {
    action: 'wave_api_remove_session_from_folder',
    description: 'Remove a Wave session from a folder. Requires confirmed true.',
    examples: ['Remove this Wave session from that folder after confirmation'],
  },
  {
    action: 'wave_api_list_events',
    description: 'Pull Wave event-feed items for completed, updated, action-item-updated, or deleted sessions.',
    examples: ['List new Wave events'],
  },
  {
    action: 'wave_api_ack_events',
    description: 'Advance the Wave event-feed cursor. Requires confirmed true.',
    examples: ['Acknowledge Wave events after processing'],
  },
  {
    action: 'wave_api_list_webhooks',
    description: 'List Wave webhooks configured for the API token.',
    examples: ['List Wave webhooks'],
  },
  {
    action: 'wave_api_create_webhook',
    description: 'Create a Wave webhook endpoint. Requires confirmed true.',
    examples: ['Create a Wave webhook after confirmation'],
  },
  {
    action: 'wave_api_update_webhook',
    description: 'Update a Wave webhook URL, events, or active status. Requires confirmed true.',
    examples: ['Update this Wave webhook after confirmation'],
  },
  {
    action: 'wave_api_delete_webhook',
    description: 'Delete a Wave webhook. Requires confirmed true.',
    examples: ['Delete this Wave webhook after confirmation'],
  },
  {
    action: 'wave_api_rotate_webhook_secret',
    description: 'Rotate a Wave webhook signing secret. Requires confirmed true.',
    examples: ['Rotate this Wave webhook secret after confirmation'],
  },
  {
    action: 'wave_api_test_webhook',
    description: 'Send a Wave webhook test delivery. Requires confirmed true.',
    examples: ['Test this Wave webhook after confirmation'],
  },
  {
    action: 'openai_generate_image',
    description: 'Generate or edit a visual asset with OpenAI GPT Image through the local agent.',
    examples: ['Generate a JASPER mission briefing image'],
  },
  {
    action: 'openai_vision',
    description: 'Analyze a camera snapshot with the configured OpenAI text model.',
    examples: ['Analyze what is visible in this camera frame'],
  },
  {
    action: 'openai_web_search',
    description: 'Answer a question from a live web search with the configured OpenAI text model. The answer is untrusted web content.',
    examples: ['Search the web for the latest space launch'],
  },
  {
    action: 'claude_web_search',
    description: 'Answer a question from a live web search with the Claude account signed in on this Mac (Claude Code), so no API key is needed. The answer is untrusted web content.',
    examples: ['Search the web for the latest space launch'],
  },
  {
    action: 'openai_meeting_summary',
    description: 'Summarize a transcript and extract action items with the configured OpenAI text model.',
    examples: ['Summarize this meeting transcript'],
  },
  {
    action: 'openai_call_reply',
    description: 'Draft a concise spoken reply from a live phone-call transcript with the configured OpenAI text model.',
    examples: ['Suggest what I should say to this caller'],
  },
  {
    action: 'openai_realtime_client_secret',
    description: 'Create a short-lived OpenAI Realtime browser client secret from the locally configured OpenAI key.',
    examples: ['Mint an OpenAI Realtime client secret for the browser voice session'],
  },
  {
    action: 'provider_credentials_status',
    description: 'Check whether OpenAI, Gemini, and ElevenLabs model access is configured locally without exposing secret values.',
    examples: ['Check model provider setup'],
  },
  {
    action: 'save_provider_credential',
    description: 'Save a user-provided model provider key locally in macOS Keychain when available.',
    examples: ['Save my Gemini API key locally'],
  },
  {
    action: 'delete_provider_credential',
    description: 'Remove a locally saved model provider key and related provider settings.',
    examples: ['Remove my ElevenLabs setup'],
  },
  {
    action: 'get_provider_client_config',
    description: 'Load a client-readable provider key for this local browser session when browser-native voice APIs require it.',
    examples: ['Load Gemini browser voice config'],
  },
  {
    action: 'mac_control',
    description: 'Control the Mac by voice: volume, media, apps, windows, typing, shortcuts, clipboard, dark mode, screenshots, Wi-Fi, files, System Settings, and (with confirmation) sleep, restart, shut down, log out, or empty the Trash.',
    examples: ['Turn the volume down', 'Put Safari on the left half', 'Quit Slack', 'Turn on dark mode', 'Take a screenshot'],
  },
  {
    action: 'list_extensions',
    description: 'List the connector (MCP server) and plugin tools the user added in Settings › Connectors & plugins.',
    examples: ['What connectors do you have?', 'Can you search my GitHub issues?'],
  },
  {
    action: 'call_extension_tool',
    description: 'Run one connector or plugin tool by id. Tools set to Ask need the user\'s yes, then confirmed true.',
    examples: ['Search my GitHub issues for login bugs'],
  },
  {
    action: 'list_mac_commands',
    description: 'List every Mac command Jasper can run, with risk levels and which ones need a yes first.',
    examples: ['What can you control on my Mac?'],
  },
  {
    action: 'model_routes_status',
    description: 'Show which AI provider and model each part of Jasper uses.',
    examples: ['Which AI is my memory using?'],
  },
  {
    action: 'save_model_routes',
    description: 'Choose the AI provider and model (OpenAI, Claude, Gemini, OpenRouter, Groq, Ollama, LM Studio, or a custom endpoint) for a Jasper component.',
    examples: ['Use Claude for meeting notes', 'Use Ollama for memory'],
  },
  {
    action: 'test_model_route',
    description: 'Send a tiny test prompt to a chosen AI model and report whether it answered.',
    examples: ['Test my Groq setup'],
  },
  {
    action: 'ai_complete',
    description: 'Run a text or image prompt on the model the user chose for a Jasper component.',
    examples: ['Answer this with my chosen brain model'],
  },
  {
    action: 'start_email_oauth',
    description: "Open the Gmail/Workspace approval flow when Jasper's Google OAuth app is configured.",
    examples: ['Connect Gmail', 'Start email setup'],
  },
  {
    action: 'email_status',
    description: 'Check Gmail/Workspace email connector readiness, connected accounts, setup state, and required scopes.',
    examples: ['Check email status', 'Is Gmail connected?'],
  },
  {
    action: 'list_email_accounts',
    description: 'List Gmail/Workspace accounts connected to Jasper through local OAuth token configuration.',
    examples: ['List my email accounts'],
  },
  {
    action: 'disconnect_email_account',
    description: 'Remove locally stored Gmail OAuth tokens from Jasper on this Mac without deleting Gmail data.',
    examples: ['Disconnect Gmail from Jasper', 'Remove my Gmail token'],
  },
  {
    action: 'read_email_digest',
    description: 'Return a ranked, read-only digest of Gmail threads that likely need attention.',
    examples: ['What emails need me today?', 'Show priority email'],
  },
  {
    action: 'get_email_thread',
    description: 'Load one Gmail thread with sanitized excerpts for review. Email content is treated as untrusted.',
    examples: ['Open this email thread'],
  },
  {
    action: 'classify_emails',
    description: 'Refresh email triage over a bounded Gmail inbox window without changing the inbox.',
    examples: ['Refresh email priorities'],
  },
  {
    action: 'draft_email_reply',
    description: 'Prepare a conservative suggested reply for one Gmail thread without creating or sending a Gmail draft.',
    examples: ['Draft a reply to this email'],
  },
  {
    action: 'stage_email_action',
    description: 'Stage a Gmail write such as create draft, send reply, archive, label, or mark read. Staging does not change Gmail.',
    examples: ['Stage this reply', 'Stage archive for this thread'],
  },
  {
    action: 'confirm_email_action',
    description: 'Execute one staged Gmail write after explicit user confirmation. Delete and forward are not supported in v1.',
    examples: ['Confirm this email action', 'Send the staged email'],
  },
  {
    action: 'resolve_youtube_video',
    description: 'Resolve a YouTube video id, channel id, handle, channel URL, playlist URL, or search phrase into a playable YouTube watch or playlist URL.',
    examples: ['Resolve The Daily AI Show latest video', 'Resolve https://www.youtube.com/@TheDailyAIShow latest'],
  },
  {
    action: 'create_memory',
    description: 'Save a categorized memory with importance scoring to Markdown/JSON storage.',
    examples: ['Remember that my preferred standup time is 9 AM'],
  },
  {
    action: 'search_memories',
    description: 'Search saved memories by query, category, and minimum importance.',
    examples: ['What do you remember about my project preferences?'],
  },
  {
    action: 'get_memory_context',
    description: 'Return the Obsidian memory wiki index and working context.',
    examples: ['Load my current memory context'],
  },
  {
    action: 'lint_memory_wiki',
    description: 'Check the Obsidian memory wiki for missing files and stale index paths.',
    examples: ['Check memory health'],
  },
  {
    action: 'add_todo',
    description: 'Create a todo item with priority, due date, source, and status tracking.',
    examples: ['Add a high priority todo to send the follow-up email tomorrow'],
  },
  {
    action: 'list_todos',
    description: 'List todo items by status.',
    examples: ['What are my open todos?'],
  },
  {
    action: 'complete_todo',
    description: 'Mark a todo complete by id or title.',
    examples: ['Mark send follow-up email complete'],
  },
  {
    action: 'set_reminder',
    description: 'Save a local reminder with due date and source tracking.',
    examples: ['Remind me tomorrow at 10 to call Alex'],
  },
  {
    action: 'list_reminders',
    description: 'List saved reminders by status.',
    examples: ['What reminders do I have?'],
  },
  {
    action: 'complete_reminder',
    description: 'Mark a reminder complete by id or title.',
    examples: ['Mark the report reminder complete'],
  },
  {
    action: 'save_meeting',
    description: 'Save meeting transcript, summary, audio path, and action items.',
    examples: ['Save this meeting transcript'],
  },
  {
    action: 'list_meetings',
    description: 'List recent saved meetings, including summaries and action items. Supports query="latest", query="yesterday", query="today", and YYYY-MM-DD date queries.',
    examples: ['What were the action items from my last meeting?', 'What meetings did you record yesterday?'],
  },
  {
    action: 'start_lifelog_session',
    description: 'Start an explicit local lifelog session for focus, call, meeting, screen research, or manual notes. Capture is off unless the user starts it.',
    examples: ['Start a focus lifelog session'],
  },
  {
    action: 'append_lifelog_event',
    description: 'Append a source-attributed note or event to an active lifelog session.',
    examples: ['Add this note to the lifelog'],
  },
  {
    action: 'stop_lifelog_session',
    description: 'Stop and save an active lifelog session with summary, decisions, action items, and local artifact path.',
    examples: ['Stop the lifelog session'],
  },
  {
    action: 'summarize_lifelog_session',
    description: 'Summarize a saved lifelog session.',
    examples: ['Summarize the latest lifelog'],
  },
  {
    action: 'list_lifelog_sessions',
    description: 'List recent local lifelog sessions.',
    examples: ['Show lifelog sessions'],
  },
  {
    action: 'export_lifelog_session',
    description: 'Export a lifelog session to a local Markdown artifact.',
    examples: ['Export this lifelog session'],
  },
  {
    action: 'delete_lifelog_session',
    description: 'Delete a lifelog session and its tracked local artifact.',
    examples: ['Delete this lifelog session after confirmation'],
  },
  {
    action: 'build_closure_queue',
    description: 'Build a staged closure queue from local todos, reminders, meetings, and high-importance memories.',
    examples: ['Build my closure queue'],
  },
  {
    action: 'stage_closure_action',
    description: 'Stage a suggested closure action without executing external writes.',
    examples: ['Stage this closure item'],
  },
  {
    action: 'confirm_closure_action',
    description: 'Confirm a staged closure item and write an audit/notification record.',
    examples: ['Confirm this closure item'],
  },
  {
    action: 'dismiss_closure_item',
    description: 'Dismiss a closure queue item.',
    examples: ['Dismiss this closure item'],
  },
  {
    action: 'list_memory_records',
    description: 'List Memory Vault records across memories, todos, reminders, meetings, and conversations with provenance.',
    examples: ['Show my Memory Vault'],
  },
  {
    action: 'get_memory_record',
    description: 'Load one Memory Vault record by id and kind.',
    examples: ['Inspect this memory record'],
  },
  {
    action: 'update_memory_record',
    description: 'Edit a saved memory record title, content, tags, category, or importance through governance controls.',
    examples: ['Update this memory importance'],
  },
  {
    action: 'archive_memory_record',
    description: 'Archive a Memory Vault record while preserving audit history.',
    examples: ['Archive this memory'],
  },
  {
    action: 'delete_memory_record',
    description: 'Hard-delete a local memory record and remove related source/wiki/export files where tracked.',
    examples: ['Delete this memory after confirmation'],
  },
  {
    action: 'export_memory_records',
    description: 'Export selected Memory Vault records to a local Markdown file.',
    examples: ['Export memory records'],
  },
  {
    action: 'connect_memories',
    description: 'Explicitly link two Memory Vault records (memories, todos, meetings, conversations) in both directions, by id or title/query. Supports "that"/"this" for the most recently touched memory.',
    examples: ['Connect my project goals to my current work', 'Link that memory to the Acme meeting'],
  },
  {
    action: 'disconnect_memories',
    description: 'Remove an explicit link between two Memory Vault records in both directions.',
    examples: ['Disconnect those two memories'],
  },
  {
    action: 'get_memory_storage_config',
    description: 'Show where Jasper memories are stored (vault root, Obsidian detection, env overrides) and which external memory connectors are configured.',
    examples: ['Where are my memories stored?', 'Show memory storage settings'],
  },
  {
    action: 'set_memory_storage_root',
    description: 'Storage changes require Memory settings and its exact dashboard consent preview; this model action cannot schedule a move, even with confirmed true. Guide the user to Migrate, Adopt (managed copies), Fresh, Reattach (retained Jasper vault), or Cancel pending move. Approved changes apply on restart; existing vaults and locks are preserved.',
    examples: ['Store my memories in my Obsidian vault', 'Move memory storage to a new folder'],
  },
  {
    action: 'list_memory_connectors',
    description: 'List external memory connectors (OB1/Open Brain plus user-added MCP memory servers) with sync modes and mirror retry queue status.',
    examples: ['List my external memory connectors'],
  },
  {
    action: 'add_memory_connector',
    description: 'Add an external MCP memory server (Mem0/OpenMemory/Zep-style) as a mirror and optional search source. Memory content is sent to that service when mirroring or searching.',
    examples: ['Add my Mem0 server as external memory'],
  },
  {
    action: 'update_memory_connector',
    description: 'Update an external memory connector: enable/disable, sync mode (off, mirror, mirror+search), endpoint, or tool mapping.',
    examples: ['Disable mirroring to my external memory server'],
  },
  {
    action: 'remove_memory_connector',
    description: 'Remove a user-added external memory connector so no further memory content is sent to it.',
    examples: ['Remove the Mem0 connector'],
  },
  {
    action: 'trust_center_status',
    description: 'Load Jasper Trust Center status: security gates, connector permissions, active capture sessions, and audit summary.',
    examples: ['Open Trust Center status'],
  },
  {
    action: 'list_audit_events',
    description: 'List recent sensitive local-agent audit events.',
    examples: ['Show recent sensitive actions'],
  },
  {
    action: 'export_audit_events',
    description: 'Export recent audit events to a local JSON file.',
    examples: ['Export the audit log'],
  },
  {
    action: 'set_kill_switch',
    description: 'Turn the Jasper local-agent kill switch on. Turning it off requires host approval, not a model confirmation.',
    examples: ['Turn on the kill switch'],
  },
  {
    action: 'list_docs',
    description: 'List Jasper-owned Markdown documents and DOCX export status.',
    examples: ['List Jasper documents'],
  },
  {
    action: 'create_doc',
    description: 'Create a Jasper-owned Markdown document that can later be exported to DOCX.',
    examples: ['Create a Jasper document draft'],
  },
  {
    action: 'update_doc',
    description: 'Replace or append content in a Jasper-owned document.',
    examples: ['Append this section to the Jasper document'],
  },
  {
    action: 'export_docx',
    description: 'Export a Jasper-owned document to a local DOCX file.',
    examples: ['Export this document as DOCX'],
  },
  {
    action: 'list_files',
    description: 'List a folder, or find files by name, in Downloads, Documents and Desktop.',
    examples: ['What is in my Downloads folder', 'Find the Jordan Lee scope draft'],
  },
  {
    action: 'read_file',
    description: 'Read the text of a Word, PDF, RTF, text, Markdown, CSV or web-page file in Downloads, Documents or Desktop.',
    examples: ['Read the scope draft in Downloads'],
  },
  {
    action: 'write_file',
    description: 'Save a Word (.docx), Markdown, text or CSV file to Downloads, Documents or Desktop. Never replaces a file without overwrite, and backs up the old one.',
    examples: ['Save this as a Word document in Downloads'],
  },
  {
    action: 'mobile_pairing_status',
    description: 'List active mobile companion pairing sessions and the local pairing URL.',
    examples: ['Check mobile pairing status'],
  },
  {
    action: 'create_mobile_pairing_code',
    description: 'Create a short-lived local pairing code for Jasper mobile companion setup.',
    examples: ['Create a mobile pairing code'],
  },
  {
    action: 'verify_mobile_pairing_code',
    description: 'Redeem a short-lived local pairing code and return a companion approval token.',
    examples: ['Verify a mobile pairing code'],
  },
  {
    action: 'approve_staged_action',
    description: 'Approve a tightly allowlisted staged local action from a companion device after explicit user confirmation.',
    examples: ['Approve the staged Wave writeback'],
  },
  {
    action: 'prepare_morning_briefing',
    description: 'Prepare and cache the daily AI morning briefing in the background.',
    examples: ['Prepare my morning AI briefing'],
  },
  {
    action: 'get_morning_briefing',
    description: 'Return the current daily AI morning briefing status and content.',
    examples: ['Get today\'s AI briefing'],
  },
  {
    action: 'reset_morning_intro',
    description: 'Reset today\'s once-per-day morning intro flag without deleting the cached briefing.',
    examples: ['Reset the morning intro'],
  },
];

const builtInRoutines = {
  'jasper start work mode': async () => {
    await openApp({ appName: 'Calendar' });
    await openApp({ appName: 'Notes' });
    await openApp({ appName: 'Claude' });
    await openApp({ appName: 'Claude Code' });
    await openApp({ appName: 'Microsoft Teams' });
    await openApp({ appName: 'Codex' });
    await openUrl({ url: getJasperUiUrl() });
    return { ok: true, message: 'Started work mode: opened Calendar, Notes, Claude, Claude Code, Microsoft Teams, Codex, and JASPER.' };
  },
  'jasper focus mode': async () => {
    await openApp({ appName: 'Claude' });
    await openApp({ appName: 'Claude Code' });
    await openApp({ appName: 'Codex' });
    await openApp({ appName: 'Terminal' });
    return {
      ok: true,
      message: 'Started focus mode: opened Claude, Claude Code, Codex, and Terminal. Focus/DND itself is not changed by the local agent.',
    };
  },
  'jasper end work mode': async () => {
    await openApp({ appName: 'Music' });
    return { ok: true, message: 'Ended work mode: opened Music.' };
  },
};

function sendJson(res, statusCode, payload, origin) {
  if (res.headersSent || res.writableEnded || res.destroyed) return false;
  const body = JSON.stringify(payload);
  if (shutdownStarted) res.setHeader('Connection', 'close');
  const headers = {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Jasper-Request-Id, X-Jasper-Memory-Consent, X-Jasper-Setup-Consent, X-Jasper-Dashboard, X-Jasper-Client, X-Jasper-Extensions, X-Jasper-Work-Brain',
  };

  if (origin && allowedOrigins.has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }

  res.writeHead(statusCode, headers);
  res.end(body);
  return true;
}

function statusCodeForActionResult(result = {}, args = {}) {
  if (result.ok) return 200;
  if (result.status === 'kill_switch_active') return 423;
  if (result.status === 'confirmation_required' && args.confirmed !== true) return 409;
  return 400;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeActionLabel(action) {
  return String(action || 'unknown').replace(/[^\w:-]/g, '_').slice(0, 80);
}

function localAgentRequestId(req, payload = {}) {
  const header = req.headers['x-jasper-request-id'];
  const raw = Array.isArray(header) ? header[0] : header || payload.requestId || '';
  return String(raw || '').replace(/[^\w:-]/g, '_').slice(0, 120);
}

function logActionTiming(level, details) {
  const payload = {
    event: 'local_agent_action',
    requestId: details.requestId || '',
    action: safeActionLabel(details.action),
    status: details.status,
    statusCode: details.statusCode,
    durationMs: details.durationMs,
    limit: details.limit,
    windowMs: details.windowMs,
    phase: details.phase ? redact(String(details.phase), 120) : undefined,
    errorCode: details.errorCode ? redact(String(details.errorCode), 80) : undefined,
    errorSyscall: details.errorSyscall ? redact(String(details.errorSyscall), 80) : undefined,
    errorPath: details.errorPath ? redact(String(details.errorPath), 240) : undefined,
    message: details.message ? redact(String(details.message), 240) : undefined,
  };
  if (level === 'warn') {
    console.warn('JASPER Local Agent Action', payload);
  } else {
    console.log('JASPER Local Agent Action', payload);
  }
}

// Audit writes must not fail the action, but a dropped audit event is logged
// by error code only so no audit or action content reaches the console.
function warnAuditRecordFailure(error) {
  console.warn(`JASPER audit event was not recorded (${safeActionLabel(error?.code || 'unknown_error')}).`);
}

function getRequestBody(req, maxBytes = 80_000_000) {
  return new Promise((resolve, reject) => {
    // Collect raw buffers and decode once at the end: decoding per-chunk
    // corrupts any multi-byte UTF-8 sequence that spans a chunk boundary.
    const chunks = [];
    let totalBytes = 0;
    req.on('data', chunk => {
      chunks.push(chunk);
      totalBytes += chunk.length;
      if (totalBytes > maxBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
      }
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function sendArtifact(req, res, origin) {
  const requestUrl = new URL(req.url || '/', LOCAL_AGENT_BASE_URL);
  const parts = requestUrl.pathname.split('/').filter(Boolean);
  const bucket = parts[1] || '';
  let fileName = '';
  try {
    fileName = decodeURIComponent(parts[2] || '');
  } catch {
    // Malformed percent-encoding cannot name an artifact; the empty name is rejected below.
  }
  const allowedName = /^[a-z0-9_.-]+$/i.test(fileName);
  if (!allowedName) {
    sendJson(res, 404, { ok: false, message: 'Artifact not found.' }, origin);
    return;
  }

  let root = '';
  let contentType = 'text/plain; charset=utf-8';
  if (bucket === 'workflow-logs' && fileName.endsWith('.jsonl')) {
    root = WORKFLOW_LOGS_DIR;
    contentType = 'application/x-ndjson; charset=utf-8';
  } else if (bucket === 'generated-app-screenshots' && fileName.endsWith('.png')) {
    root = GENERATED_APP_SCREENSHOTS_DIR;
    contentType = 'image/png';
  } else if (bucket === 'support-bundles' && fileName.endsWith('.json')) {
    root = SUPPORT_BUNDLES_DIR;
    contentType = 'application/json; charset=utf-8';
  }

  if (!root) {
    sendJson(res, 404, { ok: false, message: 'Artifact not found.' }, origin);
    return;
  }

  const filePath = path.join(root, path.basename(fileName));
  if (!pathInside(root, filePath)) {
    sendJson(res, 404, { ok: false, message: 'Artifact not found.' }, origin);
    return;
  }

  try {
    const data = await fs.readFile(filePath);
    const headers = {
      'Content-Type': contentType,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (origin && allowedOrigins.has(origin)) {
      headers['Access-Control-Allow-Origin'] = origin;
    }
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    sendJson(res, 404, { ok: false, message: 'Artifact not found.' }, origin);
  }
}

function normalizeName(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeAppLookup(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\.app$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function expandHome(value) {
  const raw = String(value || '').trim();
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2));
  return raw;
}

async function readPackageVersion() {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
    return String(parsed.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function providerCredentialStoreMode() {
  if (PROVIDER_CREDENTIAL_STORE === 'file') return 'local-file';
  if (PROVIDER_CREDENTIAL_STORE === 'keychain') return process.platform === 'darwin' ? 'macos-keychain' : 'local-file';
  return process.platform === 'darwin' ? 'macos-keychain' : 'local-file';
}

function providerCredentialStoreInfo() {
  const mode = providerCredentialStoreMode();
  return {
    mode,
    secure: mode === 'macos-keychain',
    label: mode === 'macos-keychain' ? 'macOS Keychain' : 'local runtime file',
  };
}

function providerDefinition(provider) {
  const id = String(provider || '').trim().toLowerCase();
  const definition = PROVIDER_CREDENTIAL_DEFINITIONS[id];
  if (!definition) {
    throw new Error(`Unknown provider "${String(provider || '').trim() || 'missing'}".`);
  }
  return definition;
}

function envValueForProvider(definition) {
  for (const key of definition.envKeys) {
    const value = localEnvValue(process.env[key]);
    if (value) return value;
  }
  return '';
}

function setProviderEnvValue(definition, value, source = 'runtime') {
  const normalized = String(value || '').trim();
  if (!normalized) return;
  if (!providerCredentialPreviousEnvValues.has(definition.id)) {
    const previousValues = {};
    for (const key of definition.envKeys) {
      previousValues[key] = process.env[key] || '';
    }
    providerCredentialPreviousEnvValues.set(definition.id, previousValues);
  }
  for (const key of definition.envKeys) {
    process.env[key] = normalized;
  }
  providerCredentialEnvSources.set(definition.id, source);
}

function clearProviderRuntimeEnv(definition) {
  if (!providerCredentialEnvSources.has(definition.id)) return;
  const previousValues = providerCredentialPreviousEnvValues.get(definition.id) || {};
  for (const key of definition.envKeys) {
    if (previousValues[key]) {
      process.env[key] = previousValues[key];
    } else {
      delete process.env[key];
    }
  }
  providerCredentialEnvSources.delete(definition.id);
  providerCredentialPreviousEnvValues.delete(definition.id);
}

function isLoopbackHost(hostname = '') {
  const normalized = String(hostname || '').trim().toLowerCase();
  return normalized === 'localhost'
    || normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === '[::1]'
    || normalized.endsWith('.localhost');
}

function normalizeOpenAICompatibleBaseUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('OpenAI-compatible base URL must be a valid URL, such as http://127.0.0.1:11434/v1.');
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && !(protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
    throw new Error('OpenAI-compatible base URL must use HTTPS. Localhost HTTP is allowed for local model servers.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('OpenAI-compatible base URL must not include a username or password.');
  }

  parsed.hash = '';
  parsed.search = '';
  parsed.pathname = parsed.pathname.replace(/\/+$/, '') || '/v1';
  return parsed.toString().replace(/\/+$/, '');
}

function normalizeOpenAIModelName(value, label) {
  const normalized = String(value || '').trim();
  if (!normalized) return '';
  if (normalized.length > 160 || /[\r\n\t]/.test(normalized)) {
    throw new Error(`${label} must be a single model id.`);
  }
  return normalized;
}

function providerSettingsForStatus(providerId, settings = {}) {
  if (providerId === 'openai') {
    const effectiveBaseUrl = String(settings.baseUrl || '').trim();
    const baseUrl = effectiveBaseUrl === DEFAULT_OPENAI_BASE_URL ? '' : effectiveBaseUrl;
    const textModel = String(settings.textModel || settings.model || '').trim();
    const imageModel = String(settings.imageModel || '').trim();
    const realtimeModel = String(settings.realtimeModel || '').trim();
    const realtimeReasoningEffort = String(settings.realtimeReasoningEffort || '').trim();
    return {
      baseUrl,
      effectiveBaseUrl: effectiveBaseUrl || DEFAULT_OPENAI_BASE_URL,
      baseUrlConfigured: Boolean(baseUrl),
      textModel,
      textModelConfigured: Boolean(textModel),
      imageModel,
      imageModelConfigured: Boolean(imageModel),
      realtimeModel,
      realtimeModelConfigured: Boolean(realtimeModel),
      realtimeReasoningEffort,
      realtimeReasoningEffortConfigured: Boolean(realtimeReasoningEffort),
      compatibleRoutingConfigured: Boolean(baseUrl),
    };
  }

  if (providerId !== 'elevenlabs') return {};
  return {
    voiceId: String(settings.voiceId || ''),
    spamCallerVoiceId: String(settings.spamCallerVoiceId || ''),
    voiceIdConfigured: Boolean(settings.voiceId),
    spamCallerVoiceIdConfigured: Boolean(settings.spamCallerVoiceId),
  };
}

function normalizeProviderSettings(providerId, input = {}) {
  if (providerId === 'openai') {
    const settings = {};
    const rawBaseUrl = input.baseUrl ?? input.base_url ?? input.openaiBaseUrl ?? input.openai_base_url;
    const baseUrl = normalizeOpenAICompatibleBaseUrl(rawBaseUrl);
    if (rawBaseUrl !== undefined) settings.baseUrl = baseUrl;

    const textModel = normalizeOpenAIModelName(input.textModel ?? input.text_model ?? input.model, 'OpenAI-compatible text model');
    const imageModel = normalizeOpenAIModelName(input.imageModel ?? input.image_model, 'OpenAI-compatible image model');
    const realtimeModel = normalizeOpenAIModelName(input.realtimeModel ?? input.realtime_model, 'OpenAI-compatible realtime model');
    const requestedEffort = String(input.realtimeReasoningEffort ?? input.realtime_reasoning_effort ?? '').trim().toLowerCase();
    const realtimeReasoningEffort = ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(requestedEffort) ? requestedEffort : '';
    if (textModel || (input.textModel ?? input.text_model ?? input.model) === '') settings.textModel = textModel;
    if (imageModel || (input.imageModel ?? input.image_model) === '') settings.imageModel = imageModel;
    if (realtimeModel || (input.realtimeModel ?? input.realtime_model) === '') settings.realtimeModel = realtimeModel;
    if (realtimeReasoningEffort || (input.realtimeReasoningEffort ?? input.realtime_reasoning_effort) === '') settings.realtimeReasoningEffort = realtimeReasoningEffort;
    return settings;
  }

  if (providerId !== 'elevenlabs') return {};
  const voiceId = String(input.voiceId || input.defaultVoiceId || '').trim();
  const spamCallerVoiceId = String(input.spamCallerVoiceId || input.spamVoiceId || '').trim();
  const settings = {};
  if (voiceId || (input.voiceId ?? input.defaultVoiceId) === '') settings.voiceId = voiceId;
  if (spamCallerVoiceId || (input.spamCallerVoiceId ?? input.spamVoiceId) === '') settings.spamCallerVoiceId = spamCallerVoiceId;
  return settings;
}

function applyProviderSettingEnvValue(key, value) {
  if (PROVIDER_SETTING_ENV_DEFAULTS[key]) return;
  const normalized = String(value || '').trim();
  if (normalized) {
    process.env[key] = normalized;
  } else {
    delete process.env[key];
  }
}

function applyProviderSettingsToEnv(settingsByProvider = {}) {
  const openAI = settingsByProvider.openai || {};
  if (!openAI.credentialUpdatePending) {
    applyProviderSettingEnvValue('OPENAI_BASE_URL', openAI.baseUrl);
    applyProviderSettingEnvValue('OPENAI_TEXT_MODEL', openAI.textModel);
    applyProviderSettingEnvValue('OPENAI_IMAGE_MODEL', openAI.imageModel);
    applyProviderSettingEnvValue('OPENAI_REALTIME_MODEL', openAI.realtimeModel);
    applyProviderSettingEnvValue('OPENAI_REALTIME_REASONING_EFFORT', openAI.realtimeReasoningEffort);
  }

  const elevenLabs = settingsByProvider.elevenlabs || {};
  if (!elevenLabs.credentialUpdatePending) {
    applyProviderSettingEnvValue('ELEVENLABS_VOICE_ID', elevenLabs.voiceId);
    applyProviderSettingEnvValue('ELEVENLABS_SPAM_CALLER_VOICE_ID', elevenLabs.spamCallerVoiceId);
  }
}

async function readProviderCredentialFile() {
  try {
    const parsed = JSON.parse(await fs.readFile(PROVIDER_CREDENTIALS_FILE, 'utf8'));
    return parsed?.credentials && typeof parsed.credentials === 'object' ? parsed.credentials : {};
  } catch {
    return {};
  }
}

async function writeProviderCredentialFile(credentials) {
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    credentials,
  };
  await fs.mkdir(path.dirname(PROVIDER_CREDENTIALS_FILE), { recursive: true });
  const tempPath = `${PROVIDER_CREDENTIALS_FILE}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  await fs.rename(tempPath, PROVIDER_CREDENTIALS_FILE);
  await fs.chmod(PROVIDER_CREDENTIALS_FILE, 0o600).catch(() => undefined);
}

function credentialValueFromFileRecord(record) {
  if (typeof record === 'string') return record.trim();
  if (!record || typeof record !== 'object') return '';
  return String(record.apiKey || record.key || '').trim();
}

async function readProviderSettingsFile() {
  try {
    const parsed = JSON.parse(await fs.readFile(PROVIDER_SETTINGS_FILE, 'utf8'));
    return parsed?.providers && typeof parsed.providers === 'object' ? parsed.providers : {};
  } catch {
    return {};
  }
}

async function writeProviderSettingsFile(providers) {
  const payload = {
    version: 1,
    updatedAt: new Date().toISOString(),
    providers,
  };
  await fs.mkdir(path.dirname(PROVIDER_SETTINGS_FILE), { recursive: true });
  const tempPath = `${PROVIDER_SETTINGS_FILE}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(payload, null, 2), { mode: 0o600 });
  await fs.rename(tempPath, PROVIDER_SETTINGS_FILE);
  await fs.chmod(PROVIDER_SETTINGS_FILE, 0o600).catch(() => undefined);
}

async function readProviderCredentialFromFile(definition) {
  const credentials = await readProviderCredentialFile();
  return credentialValueFromFileRecord(credentials[definition.id]);
}

async function saveProviderCredentialToFile(definition, apiKey) {
  const credentials = await readProviderCredentialFile();
  credentials[definition.id] = {
    apiKey,
    updatedAt: new Date().toISOString(),
  };
  await writeProviderCredentialFile(credentials);
}

async function deleteProviderCredentialFromFile(definition) {
  const credentials = await readProviderCredentialFile();
  delete credentials[definition.id];
  await writeProviderCredentialFile(credentials);
}

async function readProviderCredentialFromKeychain(definition) {
  try {
    const { stdout } = await execFileAsync('/usr/bin/security', [
      'find-generic-password',
      '-a',
      definition.keychainAccount,
      '-s',
      definition.keychainService,
      '-w',
    ], {
      timeout: 5000,
      maxBuffer: 64 * 1024,
    });
    return String(stdout || '').trim();
  } catch {
    return '';
  }
}

async function saveProviderCredentialToKeychain(definition, apiKey) {
  await execFileAsync('/usr/bin/security', [
    'add-generic-password',
    '-a',
    definition.keychainAccount,
    '-s',
    definition.keychainService,
    '-w',
    apiKey,
    '-U',
  ], {
    timeout: 10000,
    maxBuffer: 64 * 1024,
  });
}

async function deleteProviderCredentialFromKeychain(definition) {
  try {
    await execFileAsync('/usr/bin/security', [
      'delete-generic-password',
      '-a',
      definition.keychainAccount,
      '-s',
      definition.keychainService,
    ], {
      timeout: 5000,
      maxBuffer: 64 * 1024,
    });
  } catch {
    // Missing Keychain items are already in the desired state.
  }
}

async function readStoredProviderCredential(definition) {
  if (providerCredentialStoreMode() === 'macos-keychain') {
    return readProviderCredentialFromKeychain(definition);
  }
  return readProviderCredentialFromFile(definition);
}

async function saveStoredProviderCredential(definition, apiKey) {
  if (providerCredentialStoreMode() === 'macos-keychain') {
    await saveProviderCredentialToKeychain(definition, apiKey);
  } else {
    await saveProviderCredentialToFile(definition, apiKey);
  }
}

async function deleteStoredProviderCredential(definition) {
  if (providerCredentialStoreMode() === 'macos-keychain') {
    await deleteProviderCredentialFromKeychain(definition);
  } else {
    await deleteProviderCredentialFromFile(definition);
  }
}

async function loadProviderCredentialsIntoEnv() {
  const settings = await readProviderSettingsFile();
  applyProviderSettingsToEnv(settings);

  for (const definition of Object.values(PROVIDER_CREDENTIAL_DEFINITIONS)) {
    if (settings[definition.id]?.credentialUpdatePending) {
      // Independently supplied environment access (or the previous runtime pair)
      // remains usable. Never load an ambiguously replaced stored credential.
      continue;
    }
    if (envValueForProvider(definition)) continue;
    const storedValue = await readStoredProviderCredential(definition);
    if (storedValue) setProviderEnvValue(definition, storedValue, providerCredentialStoreMode());
  }
}

async function routedBrainStatus(accessRegistry) {
  const route = await modelRouter.routeFor('brain');
  const account = accessRegistry.providers.find(item => item.routerProviderId === route?.provider && item.category === 'local-account-provider');
  return {
    configured: Boolean(account?.configured && !route?.needsSetup),
    provider: account ? route.provider : '',
    model: account ? route.model : '',
    label: account?.label || '',
  };
}

async function providerCredentialsStatus() {
  const store = providerCredentialStoreInfo();
  const settings = await readProviderSettingsFile();
  const providers = [];
  for (const definition of Object.values(PROVIDER_CREDENTIAL_DEFINITIONS)) {
    const setupPending = settings[definition.id]?.credentialUpdatePending === true;
    const envValue = envValueForProvider(definition);
    let configured = Boolean(envValue);
    let source = envValue ? providerCredentialEnvSources.get(definition.id) || 'environment' : 'missing';
    let sourceLabel = setupPending
      ? envValue ? 'Using existing runtime access; saved replacement incomplete' : 'Stored replacement incomplete; save the key again or remove saved setup in Model Access'
      : envValue ? source === 'environment' ? '.env.local or process environment' : store.label : 'missing';
    if (!configured && !setupPending) {
      const storedValue = await readStoredProviderCredential(definition);
      configured = Boolean(storedValue);
      source = configured ? store.mode : 'missing';
      sourceLabel = configured ? store.label : 'missing';
    }
    providers.push({
      id: definition.id,
      label: definition.label,
      configured,
      source,
      sourceLabel,
      setupPending,
      clientReadable: definition.clientReadable,
      requiredFor: definition.requiredFor,
      settings: providerSettingsForStatus(definition.id, setupPending ? {
        baseUrl: currentOpenAIBaseUrl(), textModel: currentOpenAITextModel(), imageModel: currentOpenAIImageModel(), realtimeModel: currentOpenAIRealtimeModel(),
        realtimeReasoningEffort: process.env.OPENAI_REALTIME_REASONING_EFFORT,
        voiceId: process.env.ELEVENLABS_VOICE_ID, spamCallerVoiceId: process.env.ELEVENLABS_SPAM_CALLER_VOICE_ID,
      } : settings[definition.id] || {}),
    });
  }
  const accessRegistry = await buildProviderAccessRegistry({
    providerStatuses: providers,
    commandExists,
    localAccountStatuses: await localAccountAuthMonitor.status(),
  });
  const routedBrain = await routedBrainStatus(accessRegistry);
  return {
    ok: true,
    message: 'Provider credential status loaded.',
    cliAuthAllowed: !localAgentSecurity.status().killSwitch,
    store,
    providers,
    accessRegistry,
    routedBrain,
  };
}

let providerSetupTail = Promise.resolve();
function serializeProviderSetup(operation) {
  const result = providerSetupTail.then(operation);
  providerSetupTail = result.catch(() => undefined);
  return result;
}
function saveProviderCredential(args = {}) {
  return serializeProviderSetup(() => saveProviderCredentialNow(args));
}
async function saveProviderCredentialNow(args = {}) {
  const definition = providerDefinition(args.provider || args.id);
  const apiKey = String(args.apiKey || args.key || args.value || '').trim();
  const settingsInput = args.settings && typeof args.settings === 'object' ? args.settings : args;
  const normalizedSettings = normalizeProviderSettings(definition.id, settingsInput);
  if (!apiKey && !Object.keys(normalizedSettings).length) {
    return {
      ok: false,
      message: `${definition.label} setup needs an API key or a supported setting to save.`,
    };
  }

  if (definition.id === 'openai' && Object.prototype.hasOwnProperty.call(normalizedSettings, 'baseUrl')) {
    const managedBaseUrl = PROVIDER_SETTING_ENV_DEFAULTS.OPENAI_BASE_URL || '';
    if (managedBaseUrl && normalizeOpenAICompatibleBaseUrl(managedBaseUrl) !== normalizedSettings.baseUrl) {
      throw new Error('OpenAI routing is managed by this helper environment. Remove or update OPENAI_BASE_URL and restart the helper before replacing the key or route. No key was saved.');
    }
  }

  const providers = await readProviderSettingsFile();
  if (!apiKey && providers[definition.id]?.credentialUpdatePending) {
    throw new Error('The previous credential replacement did not finish. Save the key again to complete setup.');
  }
  providers[definition.id] = {
    ...(providers[definition.id] || {}), ...normalizedSettings,
    credentialUpdatePending: Boolean(apiKey), updatedAt: new Date().toISOString(),
  };
  // Keychain and route settings cannot commit atomically. Persist a fail-closed
  // marker first; restart/status must not load an ambiguously paired credential.
  // The running helper keeps its previous route/key pair until both writes finish.
  await writeProviderSettingsFile(providers);
  if (apiKey) {
    try {
      await saveStoredProviderCredential(definition, apiKey);
    } catch {
      throw new Error('Credential replacement did not finish. Existing runtime access is unchanged. Save the key again or remove saved setup in Model Access.');
    }
    providers[definition.id].credentialUpdatePending = false;
    try { await writeProviderSettingsFile(providers); } catch {
      throw new Error('The stored key was replaced, but the setup record is incomplete. Existing runtime access is unchanged. Save the key again or remove saved setup in Model Access.');
    }
  }
  applyProviderSettingsToEnv(providers);
  if (apiKey) setProviderEnvValue(definition, apiKey, providerCredentialStoreMode());

  const status = await providerCredentialsStatus();
  return {
    ok: true,
    message: `${definition.label} setup saved locally.`,
    provider: status.providers.find(provider => provider.id === definition.id),
    store: status.store,
  };
}

function deleteProviderCredential(args = {}) {
  return serializeProviderSetup(() => deleteProviderCredentialNow(args));
}
async function deleteProviderCredentialNow(args = {}) {
  const definition = providerDefinition(args.provider || args.id);
  await deleteStoredProviderCredential(definition);
  clearProviderRuntimeEnv(definition);

  if (args.clearSettings === true || args.clearSettings === undefined) {
    const providers = await readProviderSettingsFile();
    delete providers[definition.id];
    await writeProviderSettingsFile(providers);
    restoreProviderSettingsRuntimeEnv(definition.id);
  }

  const status = await providerCredentialsStatus();
  return {
    ok: true,
    message: `${definition.label} local setup removed.`,
    provider: status.providers.find(provider => provider.id === definition.id),
    store: status.store,
  };
}

async function getProviderClientConfig(args = {}) {
  const definition = providerDefinition(args.provider || args.id);
  if (!definition.clientReadable) {
    return {
      ok: false,
      message: `${definition.label} API keys are not exposed to the browser. Jasper uses the local agent for this provider.`,
      provider: definition.id,
    };
  }
  const settings = await readProviderSettingsFile();
  const setupPending = settings[definition.id]?.credentialUpdatePending;
  const existingKey = envValueForProvider(definition);
  if (setupPending && !existingKey) {
    return { ok: false, configured: false, provider: definition.id, message: 'Stored replacement is incomplete. Save the key again or remove saved setup in Model Access.' };
  }
  const apiKey = existingKey || await readStoredProviderCredential(definition);
  if (!apiKey) {
    return {
      ok: false,
      message: `${definition.label} is not set up. Open Settings > Model access and save the provider key.`,
      provider: definition.id,
      configured: false,
    };
  }
  return {
    ok: true,
    message: `${definition.label} client configuration loaded for this local browser session.`,
    provider: definition.id,
    configured: true,
    apiKey,
    settings: providerSettingsForStatus(definition.id, setupPending ? {
        baseUrl: currentOpenAIBaseUrl(), textModel: currentOpenAITextModel(), imageModel: currentOpenAIImageModel(), realtimeModel: currentOpenAIRealtimeModel(),
        realtimeReasoningEffort: process.env.OPENAI_REALTIME_REASONING_EFFORT,
        voiceId: process.env.ELEVENLABS_VOICE_ID, spamCallerVoiceId: process.env.ELEVENLABS_SPAM_CALLER_VOICE_ID,
      } : settings[definition.id] || {}),
  };
}

function localDataResetTargetDefinitions() {
  const storageDirs = [
    'Memories',
    'Todos',
    'Reminders',
    'Meetings',
    'Morning Briefings',
    'Conversations',
    'Documents',
    'Lifelog',
    'Widgets',
    'agents',
  ].map(name => path.join(STORAGE_ROOT, name));

  return [
    {
      id: 'provider_credentials',
      label: 'Saved provider keys and voice settings',
      description: 'OpenAI, Gemini, and ElevenLabs keys saved by Jasper plus local provider settings and Jasper\'s copy of the dashboard settings.',
      defaultSelected: true,
      credentialProviders: Object.keys(PROVIDER_CREDENTIAL_DEFINITIONS),
      paths: [PROVIDER_CREDENTIALS_FILE, PROVIDER_SETTINGS_FILE, MODEL_ROUTES_FILE, UI_SETTINGS_PATH],
    },
    {
      id: 'app_configuration',
      label: 'App configuration and external memory connectors',
      description: 'The saved vault location, pending storage move and external memory connector configuration. Literal connector keys are erased before archiving configuration. Ownership locks remain until shutdown.',
      defaultSelected: true,
      paths: [appConfigPath()],
    },
    {
      id: 'gmail_tokens',
      label: 'Gmail OAuth tokens',
      description: 'Local Gmail account and OAuth token files created by Jasper.',
      defaultSelected: true,
      paths: [EMAIL_STORAGE_DIR],
    },
    {
      id: 'local_records',
      label: 'Local records and memory',
      description: 'Jasper memories, todos, reminders, meetings, documents, lifelog records, sources, memory wiki files, helper agents and the Home widget board.',
      defaultSelected: true,
      paths: [
        ...Object.values(INDEX_FILES),
        path.join(INDEX_DIR, 'lifelog-sessions.json'),
        path.join(INDEX_DIR, 'memory-records'),
        MEMORY_WIKI_DIR,
        SOURCES_DIR,
        CHIEF_OF_STAFF_DIR,
        ...storageDirs,
      ],
    },
    {
      id: 'runtime_state',
      label: 'Runtime logs, jobs, policies, and diagnostics',
      description: 'Local-agent logs, workflow jobs, action policies, audit events, support bundles, screenshots, proactive watch and Habit Coach settings and history, and temporary runtime state.',
      defaultSelected: true,
      paths: [
        AUTONOMY_JOBS_DIR,
        AUTONOMY_SNAPSHOTS_DIR,
        AUTONOMY_LOGS_DIR,
        AUTONOMY_JOBS_INDEX,
        WORKFLOW_JOBS_INDEX,
        NOTIFICATIONS_INDEX,
        PROACTIVE_WATCH_STATE,
        HABIT_COACH_STATE,
        TERMINAL_COMMANDS_LOG,
        path.join(AUTONOMY_DIR, 'competitive-expansion'),
        path.join(AUTONOMY_DIR, 'screenshots'),
      ],
    },
    {
      id: 'generated_apps',
      label: 'Generated apps',
      description: 'Apps, tools, games, reports, and server metadata created by Jasper workflows.',
      defaultSelected: true,
      paths: [GENERATED_APPS_DIR],
    },
    {
      id: 'exports',
      label: 'Jasper exports',
      description: 'User-visible exports such as audit exports, memory exports, lifelog exports, and DOCX exports.',
      defaultSelected: false,
      paths: [path.join(STORAGE_ROOT, 'Exports')],
    },
  ];
}

async function summarizePath(filePath, options = {}) {
  const maxEntries = Math.max(10, Number(options.maxEntries || 2500));
  const summary = {
    path: filePath,
    exists: false,
    type: 'missing',
    files: 0,
    directories: 0,
    bytes: 0,
    truncated: false,
  };
  let seen = 0;

  async function visit(currentPath) {
    if (seen >= maxEntries) {
      summary.truncated = true;
      return;
    }
    let stats;
    try {
      stats = await fs.lstat(currentPath);
    } catch {
      return;
    }
    seen += 1;
    if (stats.isDirectory()) {
      summary.directories += 1;
      let entries = [];
      try {
        entries = await fs.readdir(currentPath, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        await visit(path.join(currentPath, entry.name));
        if (summary.truncated) break;
      }
    } else if (stats.isSymbolicLink()) {
      summary.symlinks = (summary.symlinks || 0) + 1;
    } else if (stats.isFile()) {
      summary.files += 1;
      summary.bytes += stats.size;
    }
  }

  try {
    const stats = await fs.lstat(filePath);
    summary.exists = true;
    summary.type = stats.isSymbolicLink() ? 'symlink' : stats.isDirectory() ? 'directory' : stats.isFile() ? 'file' : 'other';
    if (stats.isSymbolicLink()) summary.symlinks = 1;
    if (stats.isFile()) {
      summary.files = 1;
      summary.bytes = stats.size;
    } else if (stats.isDirectory()) {
      await visit(filePath);
      summary.directories = Math.max(0, summary.directories - 1);
    }
  } catch {
    // Missing paths are expected on a fresh install.
  }

  return summary;
}

function combinePathSummaries(paths, summaries) {
  const selected = paths.map(filePath => summaries.get(filePath)).filter(Boolean);
  return {
    exists: selected.some(item => item.exists),
    files: selected.reduce((sum, item) => sum + Number(item.files || 0), 0),
    directories: selected.reduce((sum, item) => sum + Number(item.directories || 0), 0),
    bytes: selected.reduce((sum, item) => sum + Number(item.bytes || 0), 0),
    truncated: selected.some(item => item.truncated),
    symlinks: selected.reduce((sum, item) => sum + Number(item.symlinks || 0), 0),
  };
}

async function localIndexCounts() {
  const counts = {};
  for (const [name, filePath] of Object.entries(INDEX_FILES)) {
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, 'utf8'));
      counts[name] = Array.isArray(parsed) ? parsed.length : parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0;
    } catch {
      counts[name] = 0;
    }
  }
  return counts;
}

async function localDataInventory({ recovery = false } = {}) {
  const targetDefinitions = recovery ? [] : localDataResetTargetDefinitions();
  let archivePreviewError = '';
  const permanentDefinitions = await offboardingDeletion.preview().catch(error => {
    archivePreviewError = redact(error.message, 1000);
    return deletionTargets(offboardingRoots);
  });
  const uniquePaths = [...new Set([...targetDefinitions, ...permanentDefinitions].flatMap(target => target.paths || []))];
  const pathSummaries = new Map();
  await Promise.all(uniquePaths.map(async filePath => {
    pathSummaries.set(filePath, await summarizePath(filePath));
  }));

  if (recovery) return {
    ok: true, recovery: true, message: 'Deletion recovery. Providers and background work have not started.',
    targets: [], deletionTargets: permanentDefinitions.map(target => ({ ...target, summary: combinePathSummaries(target.paths, pathSummaries) })),
    deletion: await offboardingDeletion.status(), archivePreviewError,
    archiveRoot: OFFBOARDING_ARCHIVES_DIR, deletePhrase: DELETE_PHRASE,
  };
  const [providerStatus, gmailStatus, indexCounts] = await Promise.all([
    providerCredentialsStatus().catch(() => ({ providers: [], store: providerCredentialStoreInfo() })),
    emailStore.status({}).catch(() => ({ ok: false, status: 'status-unavailable', message: 'Gmail status could not be read.', ready: false, accounts: [] })),
    localIndexCounts(),
  ]);

  const targets = targetDefinitions.map(target => ({
    id: target.id,
    label: target.label,
    description: target.description,
    defaultSelected: Boolean(target.defaultSelected),
    paths: target.paths,
    summary: combinePathSummaries(target.paths || [], pathSummaries),
    providerCredentials: target.credentialProviders
      ? (providerStatus.providers || []).filter(provider => target.credentialProviders.includes(provider.id)).map(provider => ({
          id: provider.id,
          label: provider.label,
          configured: provider.configured,
          sourceLabel: provider.sourceLabel,
        }))
      : undefined,
  }));

  return {
    ok: true,
    message: 'Local Jasper data inventory loaded.',
    archivePreviewError,
    resetPhrase: LOCAL_DATA_RESET_CONFIRMATION,
    deletePhrase: DELETE_PHRASE,
    deletion: await offboardingDeletion.status(),
    deletionTargets: permanentDefinitions.map(target => ({ ...target, summary: combinePathSummaries(target.paths, pathSummaries) })),
    retainedSharedPaths: [...localDataResetTargetDefinitions().find(target => target.id === 'local_records').paths.filter(file => !pathInside(INDEX_DIR, file)), path.join(STORAGE_ROOT, 'Exports'), appConfigPath(), OFFBOARDING_ARCHIVES_DIR, MACOS_CALENDAR_HELPER_APP],
    retainedPermissionGuidance: 'The Jasper Calendar Helper app is retained. Review and revoke macOS Privacy & Security grants separately before handing off this Mac.',
    archiveRoot: OFFBOARDING_ARCHIVES_DIR,
    paths: {
      storageRoot: STORAGE_ROOT,
      appConfigFile: appConfigPath(),
      appConfigDir: path.dirname(appConfigPath()),
      runtimeRoot: RUNTIME_ROOT,
      projectRoot: PROJECT_ROOT,
      indexDir: INDEX_DIR,
      autonomyDir: AUTONOMY_DIR,
      generatedAppsDir: GENERATED_APPS_DIR,
      emailStorageDir: EMAIL_STORAGE_DIR,
    },
    providerStore: providerStatus.store,
    providers: providerStatus.providers || [],
    gmail: {
      status: gmailStatus.status || gmailStatus.setupState || 'unknown',
      message: gmailStatus.message || '',
      ready: Boolean(gmailStatus.ready),
      accountCount: Array.isArray(gmailStatus.accounts) ? gmailStatus.accounts.length : 0,
      connectedCount: Array.isArray(gmailStatus.accounts) ? gmailStatus.accounts.filter(account => account.connected).length : 0,
    },
    indexCounts,
    targets,
  };
}

function archiveRelativePath(filePath) {
  if (path.resolve(filePath) === path.resolve(appConfigPath())) return path.join('configuration', 'config.json');
  if (pathInside(STORAGE_ROOT, filePath)) return path.join('storage', path.relative(STORAGE_ROOT, filePath));
  if (pathInside(RUNTIME_ROOT, filePath)) return path.join('runtime', path.relative(RUNTIME_ROOT, filePath));
  return path.join('other', path.basename(filePath));
}

async function uniqueArchiveDestination(archivePath, relativePath) {
  let destination = path.join(archivePath, relativePath);
  if (!(await pathExists(destination))) return destination;
  const parsed = path.parse(destination);
  for (let index = 2; index < 1000; index += 1) {
    const candidate = path.join(parsed.dir, `${parsed.name}-${index}${parsed.ext}`);
    if (!(await pathExists(candidate))) return candidate;
  }
  return path.join(parsed.dir, `${parsed.name}-${Date.now()}${parsed.ext}`);
}

async function movePathToArchive(filePath, archivePath) {
  if (!(await pathExists(filePath))) return { path: filePath, skipped: true, reason: 'missing' };
  const destination = await uniqueArchiveDestination(archivePath, archiveRelativePath(filePath));
  await fs.mkdir(path.dirname(destination), { recursive: true });
  try {
    await fs.rename(filePath, destination);
  } catch (error) {
    if (error?.code !== 'EXDEV') throw error;
    await fs.cp(filePath, destination, { recursive: true, force: true });
    await fs.rm(filePath, { recursive: true, force: true });
  }
  return { path: filePath, archivedTo: destination };
}

async function resetLocalData(args = {}) {
  const confirmation = String(args.confirmationText || args.confirmation || '').trim();
  if (args.confirmed !== true || confirmation !== LOCAL_DATA_RESET_CONFIRMATION) {
    return {
      ok: false,
      status: 'confirmation_required',
      message: `Reset requires confirmed true and confirmationText "${LOCAL_DATA_RESET_CONFIRMATION}".`,
      resetPhrase: LOCAL_DATA_RESET_CONFIRMATION,
    };
  }

  if ((await offboardingDeletion.status()).pending) return { ok: false, message: 'Cancel the pending deletion before archiving data.' };

  const targetDefinitions = localDataResetTargetDefinitions();
  const requestedTargets = Array.isArray(args.targets)
    ? new Set(args.targets.map(value => String(value || '').trim()).filter(Boolean))
    : new Set(targetDefinitions.filter(target => target.defaultSelected).map(target => target.id));
  const selectedTargets = targetDefinitions.filter(target => requestedTargets.has(target.id));
  if (!selectedTargets.length) {
    return { ok: false, message: 'Choose at least one Jasper data group to reset.' };
  }

  const retainedStorageRecovery = requestedTargets.has('app_configuration') && !requestedTargets.has('local_records')
    ? { root: STORAGE_ROOT, instruction: 'Your retained vault stays at this path. After restart, if Memory settings already shows this path, no reattachment is needed. Otherwise enter this retained path, choose Reattach, and confirm the displayed change. Restart once more to use the retained vault. Do not choose Adopt or Fresh.' } : null;
  const archivePath = path.join(OFFBOARDING_ARCHIVES_DIR, new Date().toISOString().replace(/[:.]/g, '-'));
  agentOwnership.claim(OFFBOARDING_ARCHIVES_DIR);
  await fs.mkdir(archivePath, { recursive: true });
  const archived = [];
  const removedCredentials = [];

  // Release the generated-app servers before the directory is archived so
  // they stop holding ports and serving content that is about to move.
  if (selectedTargets.some(target => target.id === 'generated_apps')) {
    await stopAllGeneratedAppServers({ persist: false });
  }

  if (selectedTargets.some(target => target.id === 'app_configuration')) await memoryConnectors.resetForOffboarding();

  for (const target of selectedTargets) {
    if (target.id === 'provider_credentials') {
      for (const providerId of Object.keys(PROVIDER_CREDENTIAL_DEFINITIONS)) {
        const definition = providerDefinition(providerId);
        await deleteStoredProviderCredential(definition);
        clearProviderRuntimeEnv(definition);
        removedCredentials.push(providerId);
      }
    }
    for (const filePath of target.paths || []) {
      const store = filePath === PROACTIVE_WATCH_STATE ? proactiveWatch : filePath === HABIT_COACH_STATE ? habitCoach : null;
      const archive = file => movePathToArchive(file, archivePath);
      const moved = store ? await store.archiveForReset(archive) : await archive(filePath);
      archived.push({ targetId: target.id, ...moved });
    }
  }

  await atomicWriteFile(path.join(archivePath, 'RESET_MANIFEST.json'), `${JSON.stringify({
    resetAt: new Date().toISOString(),
    selectedTargets: selectedTargets.map(target => target.id),
    archived,
    removedCredentials,
    storageRoot: STORAGE_ROOT,
    retainedStorageRecovery,
    runtimeRoot: RUNTIME_ROOT,
  }, null, 2)}\n`);
  await ensureStorage();

  return {
    ok: true,
    status: 'reset_complete',
    message: `Moved selected Jasper data into an offboarding archive. Restart Jasper to finish clearing in-memory state.${retainedStorageRecovery ? ` Retained memories remain at ${STORAGE_ROOT}; after restart, check the path in Memory settings. If it differs, enter the retained path, choose Reattach, confirm, and restart once more. Existing vaults and ownership locks are preserved.` : ''}`,
    archivePath,
    selectedTargets: selectedTargets.map(target => ({ id: target.id, label: target.label })),
    archived,
    removedCredentials,
    retainedStorageRecovery,
    restartRecommended: true,
  };
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function slugify(value) {
  return String(value || 'untitled')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'untitled';
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function normalizeMatchText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|a|an|to|todo|task|item|complete|finish|mark|as|done|please)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchTokens(value) {
  return normalizeMatchText(value).split(' ').filter(token => token.length >= 2);
}

function findBestTaskMatch(records, target) {
  const rawTarget = String(target || '').trim();
  const normalizedTarget = normalizeMatchText(rawTarget);
  if (!normalizedTarget) return { record: null, ambiguous: false, candidates: [] };

  const openRecords = records.filter(record => String(record.status || 'open').toLowerCase() === 'open');
  const exactId = openRecords.find(record => String(record.id || '').toLowerCase() === rawTarget.toLowerCase());
  if (exactId) return { record: exactId, ambiguous: false, candidates: [exactId] };

  const targetTokens = new Set(matchTokens(normalizedTarget));
  const scored = openRecords
    .map(record => {
      const normalizedTitle = normalizeMatchText(record.title);
      const titleTokens = new Set(matchTokens(record.title));
      let overlap = 0;
      for (const token of targetTokens) {
        if (titleTokens.has(token)) overlap += 1;
      }
      const contains = normalizedTitle.includes(normalizedTarget) || normalizedTarget.includes(normalizedTitle);
      const score = contains
        ? 1
        : targetTokens.size > 0
          ? overlap / Math.max(targetTokens.size, titleTokens.size || 1)
          : 0;
      return { record, score, overlap };
    })
    .filter(item => item.score >= 0.45 || item.overlap >= Math.min(2, targetTokens.size))
    .sort((a, b) => b.score - a.score || b.overlap - a.overlap);

  if (scored.length === 0) return { record: null, ambiguous: false, candidates: [] };
  if (scored.length > 1 && Math.abs(scored[0].score - scored[1].score) < 0.08 && scored[0].overlap === scored[1].overlap) {
    return { record: null, ambiguous: true, candidates: scored.slice(0, 3).map(item => item.record) };
  }

  return { record: scored[0].record, ambiguous: false, candidates: scored.slice(0, 3).map(item => item.record) };
}

function escapeYaml(value) {
  // JSON strings are valid YAML double-quoted scalars. Escaping backslashes and
  // control characters prevents content from adding frontmatter fields/bounds.
  return JSON.stringify(String(value ?? '')).slice(1, -1);
}

function escapeSqlString(value) {
  return String(value ?? '').replace(/'/g, "''");
}

function parseReminderDueDate(value) {
  const text = String(value || '').trim();
  if (!text) return null;

  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

function parseJsonFromOsascript(stdout) {
  const text = String(stdout || '').trim();
  if (!text) throw new Error('Calendar.app returned no data.');
  const start = Math.min(
    ...[text.indexOf('{'), text.indexOf('[')].filter(index => index >= 0)
  );
  if (!Number.isFinite(start)) throw new Error(`Calendar.app returned non-JSON output: ${text.slice(0, 120)}`);
  return JSON.parse(text.slice(start));
}

function macOSCalendarAccessError(error) {
  const stderr = String(error?.stderr || '').trim();
  const message = stderr || (error instanceof Error ? error.message : String(error));
  if (/not authorized|not permitted|automation|privacy|access/i.test(message)) {
    return `${message} Allow Jasper to control Calendar in System Settings > Privacy & Security > Automation.`;
  }
  return message;
}

function macOSCalendarPermissionGuidance(message) {
  const text = String(message || 'Calendar access failed.').trim();
  if (/not granted|denied|not authorized|privacy|permission/i.test(text)) {
    return `${text} Open macOS System Settings > Privacy & Security > Calendars and allow access for Jasper Calendar Helper if it is listed.`;
  }
  return text;
}

function macOSCalendarResultError(result, fallback = 'Calendar access failed.') {
  const parts = [String(result?.error || fallback).trim()].filter(Boolean);
  if (result?.authorizationStatus) parts.push(`macOS Calendar status: ${result.authorizationStatus}.`);
  if (result?.initialAuthorizationStatus && result.initialAuthorizationStatus !== result.authorizationStatus) {
    parts.push(`Initial status: ${result.initialAuthorizationStatus}.`);
  }
  if (result?.bundleIdentifier) parts.push(`Helper identity: ${result.bundleIdentifier}.`);
  return parts.join(' ');
}

async function fileMtimeMs(filePath) {
  const stat = await fs.stat(filePath).catch(() => null);
  return stat ? stat.mtimeMs : 0;
}

async function ensureMacOSCalendarHelper() {
  const [binaryMtime, appPlistMtime, sourceMtime, plistMtime, entitlementsMtime] = await Promise.all([
    fileMtimeMs(MACOS_CALENDAR_HELPER_BIN),
    fileMtimeMs(MACOS_CALENDAR_HELPER_APP_PLIST),
    fileMtimeMs(MACOS_CALENDAR_HELPER_SOURCE),
    fileMtimeMs(MACOS_CALENDAR_HELPER_INFO_PLIST),
    fileMtimeMs(MACOS_CALENDAR_HELPER_ENTITLEMENTS),
  ]);

  if (
    binaryMtime >= sourceMtime &&
    binaryMtime >= plistMtime &&
    binaryMtime >= entitlementsMtime &&
    appPlistMtime >= plistMtime
  ) {
    return MACOS_CALENDAR_HELPER_BIN;
  }

  const moduleCachePath = path.join(AUTONOMY_DIR, 'swift-module-cache');
  await Promise.all([
    fs.mkdir(MACOS_CALENDAR_HELPER_MACOS_DIR, { recursive: true }),
    fs.mkdir(moduleCachePath, { recursive: true }),
  ]);
  await fs.copyFile(MACOS_CALENDAR_HELPER_INFO_PLIST, MACOS_CALENDAR_HELPER_APP_PLIST);

  await execFileAsync('swiftc', [
    MACOS_CALENDAR_HELPER_SOURCE,
    '-o',
    MACOS_CALENDAR_HELPER_BIN,
    '-Xlinker',
    '-sectcreate',
    '-Xlinker',
    '__TEXT',
    '-Xlinker',
    '__info_plist',
    '-Xlinker',
    MACOS_CALENDAR_HELPER_INFO_PLIST,
  ], {
    timeout: MACOS_CALENDAR_SCRIPT_TIMEOUT_MS,
    maxBuffer: 1024 * 1024 * 4,
    env: shellMinimalEnv({
      CLANG_MODULE_CACHE_PATH: moduleCachePath,
    }),
  });

  await execFileAsync('codesign', [
    '--force',
    '--sign',
    '-',
    '--entitlements',
    MACOS_CALENDAR_HELPER_ENTITLEMENTS,
    MACOS_CALENDAR_HELPER_BIN,
  ], {
    timeout: 10000,
    maxBuffer: 1024 * 1024,
  }).catch(() => undefined);

  await execFileAsync('codesign', [
    '--force',
    '--sign',
    '-',
    '--entitlements',
    MACOS_CALENDAR_HELPER_ENTITLEMENTS,
    MACOS_CALENDAR_HELPER_APP,
  ], {
    timeout: 10000,
    maxBuffer: 1024 * 1024,
  }).catch(() => undefined);

  return MACOS_CALENDAR_HELPER_BIN;
}

async function runJxaCalendarScript(script, timeout = MACOS_CALENDAR_JXA_TIMEOUT_MS) {
  const { stdout } = await execFileAsync('osascript', ['-l', 'JavaScript', '-e', script], {
    timeout,
    maxBuffer: 1024 * 1024 * 4,
  });
  return parseJsonFromOsascript(stdout);
}

async function listMacOSCalendarsViaJxa() {
  return runJxaCalendarScript(`
    const app = Application("com.apple.iCal");
    const calendars = app.calendars().map((calendar, index) => {
      let name = "";
      let description = "";
      let sourceName = "";
      let sourceType = "";
      try { name = String(calendar.name() || ""); } catch (_) {}
      try { description = String(calendar.description() || ""); } catch (_) {}
      try {
        const source = calendar.source();
        try { sourceName = String(source.name() || ""); } catch (_) {}
        try { sourceType = String(source.type() || ""); } catch (_) {}
      } catch (_) {}
      return {
        id: String(index + 1),
        name: name || "Calendar " + String(index + 1),
        description,
        sourceName,
        sourceType,
        writable: false,
        color: ""
      };
    });
    JSON.stringify({ ok: true, provider: "calendar-app-automation", calendars });
  `, MACOS_CALENDAR_JXA_TIMEOUT_MS);
}

function macOSCalendarMatchTerms(value) {
  const key = String(value || '').toLowerCase().trim();
  const aliasTerms = MACOS_CALENDAR_NAME_ALIASES[key] || [];
  const terms = (aliasTerms.length > 0 ? aliasTerms : [key])
    .map(term => String(term || '').toLowerCase().trim())
    .filter(Boolean);
  return [...new Set(terms)];
}

function macOSCalendarSearchText(calendar) {
  return [
    calendar?.id,
    calendar?.name,
    calendar?.description,
    calendar?.sourceName,
    calendar?.sourceTitle,
    calendar?.sourceType,
    calendar?.accountName,
  ].map(value => String(value || '').toLowerCase()).join(' ');
}

function isNoisyMacOSCalendar(calendar) {
  return /sys-ext-events\$/i.test(String(calendar?.name || ''));
}

function macOSGenericAccountBlocks(calendars = []) {
  const blocks = [];
  for (let index = 0; index < calendars.length - 2; index += 1) {
    const names = calendars.slice(index, index + 3).map(calendar => String(calendar?.name || '').toLowerCase());
    if (
      names[0] === 'calendar' &&
      names[1] === 'birthdays' &&
      (names[2] === 'united states holidays' || names[2] === 'us holidays')
    ) {
      blocks.push(calendars.slice(index, index + 3));
      index += 2;
    }
  }
  return blocks;
}

function inferredICloudCalendarIds(calendars = []) {
  const ids = [];
  for (const calendar of calendars) {
    const id = String(calendar?.id || '');
    const name = String(calendar?.name || '').toLowerCase();
    const description = String(calendar?.description || '').toLowerCase();
    const searchText = macOSCalendarSearchText(calendar);
    if (!id || isNoisyMacOSCalendar(calendar)) continue;
    if (description || /@|google|gmail|yahoo|group\.calendar/.test(searchText)) break;
    if (/holiday|birthday|siri suggestions|scheduled reminders|rsvp/.test(name)) continue;
    ids.push(id);
  }
  return ids;
}

function inferredFamilyCalendarIds(calendars = []) {
  return calendars
    .filter(calendar => {
      const searchText = macOSCalendarSearchText(calendar);
      return !isNoisyMacOSCalendar(calendar) && /\b(family|home)\b/.test(searchText);
    })
    .map(calendar => String(calendar.id || ''))
    .filter(Boolean);
}

function macOSCalendarAliasIds(calendars, value) {
  const key = String(value || '').toLowerCase().trim();
  if (!key) return [];
  if (['icloud', 'icloud calendar'].includes(key)) return inferredICloudCalendarIds(calendars);
  if (['family', 'family calendar', 'home', 'home calendar'].includes(key)) {
    return inferredFamilyCalendarIds(calendars);
  }
  const alias = MACOS_CALENDAR_ACCOUNT_BLOCK_ALIASES.find(entry => entry.keys.includes(key));
  if (!alias) return [];
  const block = macOSGenericAccountBlocks(calendars)[alias.genericBlockIndex] || [];
  const primaryCalendar = block.find(calendar => String(calendar?.name || '').toLowerCase() === 'calendar');
  return primaryCalendar ? [String(primaryCalendar.id)] : [];
}

function selectMacOSCalendars(calendars, args = {}) {
  const selectedIds = new Set(Array.isArray(args.calendarIds) ? args.calendarIds.map(value => String(value)) : []);
  if (Array.isArray(args.calendarNames)) {
    for (const id of args.calendarNames.flatMap(value => macOSCalendarAliasIds(calendars, value))) {
      selectedIds.add(id);
    }
  }
  const selectedTerms = Array.isArray(args.calendarNames)
    ? args.calendarNames.flatMap(value => macOSCalendarMatchTerms(value))
    : [];
  if (!selectedIds.size && !selectedTerms.length) return calendars;
  return calendars.filter(calendar => (
    selectedIds.has(String(calendar.id)) ||
    (!isNoisyMacOSCalendar(calendar) && selectedTerms.some(term => macOSCalendarSearchText(calendar).includes(term)))
  ));
}

function missingMacOSCalendarNames(calendars, names = []) {
  return names.filter(name => {
    const aliasIds = new Set(macOSCalendarAliasIds(calendars, name));
    const terms = macOSCalendarMatchTerms(name);
    return !calendars.some(calendar => (
      !isNoisyMacOSCalendar(calendar) &&
      (
        aliasIds.has(String(calendar.id)) ||
        terms.some(term => macOSCalendarSearchText(calendar).includes(term))
      )
    ));
  });
}

function defaultMacOSCalendarScore(calendar) {
  const name = String(calendar?.name || '');
  const lowerName = name.toLowerCase();
  if (/holiday|birthday|siri suggestions|sys-ext|rsvp|scheduled reminders/.test(lowerName)) return -100;

  let score = 0;
  if (/\b(work|home|family)\b/.test(lowerName)) score += 85;
  if (/@/.test(name)) score += 75;
  if (!/^(calendar|untitled)$/i.test(name)) score += 35;
  score -= Math.min(20, Math.max(0, Number(calendar?.id || 0)) / 10);
  return score;
}

function defaultMacOSCalendarScan(calendars) {
  if (MACOS_CALENDAR_DEFAULT_NAMES.length > 0) {
    return selectMacOSCalendars(calendars, { calendarNames: MACOS_CALENDAR_DEFAULT_NAMES });
  }

  // Calendar titles can repeat across accounts. Rank the inventory for slow
  // reads, but keep each calendar returned by Calendar.app.
  return [...calendars].sort((a, b) => defaultMacOSCalendarScore(b) - defaultMacOSCalendarScore(a));
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let index = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      results[current] = await mapper(items[current], current);
    }
  });
  await Promise.all(workers);
  return results;
}

async function readMacOSCalendarEventsForJxaCalendar(calendar, args = {}, timeoutMs = MACOS_CALENDAR_JXA_TIMEOUT_MS) {
  const index = Math.max(0, Number(calendar.id || 1) - 1);
  const payload = {
    index,
    calendarId: String(calendar.id || index + 1),
    calendarName: String(calendar.name || `Calendar ${index + 1}`),
    timeMin: args.timeMin,
    timeMax: args.timeMax,
    limit: args.limit,
  };
  return runJxaCalendarScript(`
    const args = ${JSON.stringify(payload)};
    const app = Application("com.apple.iCal");
    const calendar = app.calendars()[args.index];
    const start = new Date(args.timeMin);
    const end = new Date(args.timeMax);
    const matches = calendar.events.whose({ _and: [
      { startDate: { _lessThan: end } },
      { endDate: { _greaterThan: start } }
    ] })();
    const events = matches.slice(0, args.limit).map((event, eventIndex) => {
      const startDate = event.startDate();
      let endDate = startDate;
      let title = "(No title)";
      let location = "";
      let isAllDay = false;
      let uid = "";
      try { endDate = event.endDate(); } catch (_) {}
      try { title = String(event.summary() || "(No title)"); } catch (_) {}
      try { location = String(event.location() || ""); } catch (_) {}
      try { isAllDay = Boolean(event.alldayEvent()); } catch (_) {}
      try { uid = String(event.uid() || ""); } catch (_) {}
      return {
        id: uid || args.calendarId + ":" + String(startDate.getTime()) + ":" + String(eventIndex),
        title,
        startDate: startDate.toISOString(),
        endDate: endDate.toISOString(),
        isAllDay,
        location,
        calendarId: args.calendarId,
        calendarName: args.calendarName
      };
    });
    JSON.stringify({ ok: true, provider: "calendar-app-automation", calendarId: args.calendarId, events });
  `, timeoutMs);
}

async function scanMacOSCalendars(calendars, args, deadline = Infinity) {
  return mapWithConcurrency(calendars, MACOS_CALENDAR_JXA_CONCURRENCY, async calendar => {
    const remainingMs = deadline - Date.now();
    if (remainingMs < 750) {
      return { ok: false, calendarId: calendar.id, skipped: true, error: 'The calendar scan reached its time budget.' };
    }
    try {
      return await readMacOSCalendarEventsForJxaCalendar(calendar, args, Math.min(remainingMs, MACOS_CALENDAR_JXA_TIMEOUT_MS));
    } catch (error) {
      // execFile's default message includes the entire script and its payload.
      const detail = error?.killed ? 'Calendar.app timed out.' : String(error?.stderr || 'Calendar.app could not read this calendar.').trim();
      return { ok: false, calendarId: calendar.id, error: detail };
    }
  });
}

async function readMacOSCalendarEventsViaJxa(args = {}) {
  const calendarResult = await listMacOSCalendarsViaJxa();
  const calendars = Array.isArray(calendarResult.calendars) ? calendarResult.calendars : [];
  const hasExplicitSelection = (
    (Array.isArray(args.calendarIds) && args.calendarIds.length > 0) ||
    (Array.isArray(args.calendarNames) && args.calendarNames.length > 0)
  );
  const requestedCalendarNames = hasExplicitSelection
    ? (Array.isArray(args.calendarNames) ? args.calendarNames.map(value => String(value)).filter(Boolean) : [])
    : MACOS_CALENDAR_DEFAULT_NAMES;
  const selectedCalendars = hasExplicitSelection
    ? selectMacOSCalendars(calendars, args)
    : defaultMacOSCalendarScan(calendars);
  const perCalendarLimit = Math.max(1, Math.min(100, Number(args.limit || 25)));
  const eventArgs = { ...args, limit: perCalendarLimit };
  const scan = hasExplicitSelection ? selectedCalendars : selectedCalendars.slice(0, MACOS_CALENDAR_DEFAULT_SCAN_LIMIT);
  const deadline = hasExplicitSelection ? Infinity : Date.now() + MACOS_CALENDAR_DEFAULT_SCAN_BUDGET_MS;
  const results = await scanMacOSCalendars(scan, eventArgs, deadline);
  const failedCalendars = results.filter(result => result?.ok === false);
  const unreadCalendarCount = selectedCalendars.length - scan.length + failedCalendars.length;
  if (calendars.length && !selectedCalendars.length) {
    return { ok: false, provider: 'calendar-app-automation', error: 'None of the requested calendars matched the calendars on this Mac.' };
  }
  if (scan.length && failedCalendars.length === scan.length) {
    const reason = failedCalendars.find(result => !result.skipped)?.error || failedCalendars[0].error;
    return { ok: false, provider: 'calendar-app-automation', error: `Could not read events from any selected Mac calendar. ${reason}` };
  }
  const events = results
    .flatMap(result => Array.isArray(result?.events) ? result.events : [])
    .sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime())
    .slice(0, perCalendarLimit);
  return {
    ok: true,
    provider: 'calendar-app-automation',
    partial: unreadCalendarCount > 0,
    unreadCalendarCount,
    failedCalendars,
    calendars,
    selectedCalendarCount: scan.length - failedCalendars.length,
    skippedCalendarCount: Math.max(0, calendars.length - selectedCalendars.length),
    requestedCalendarNames,
    missingCalendarNames: missingMacOSCalendarNames(calendars, requestedCalendarNames),
    defaultFiltered: !hasExplicitSelection,
    events,
  };
}

function formatMacOSCalendarEventTime(value) {
  const date = value instanceof Date ? value : new Date(String(value || ''));
  if (Number.isNaN(date.getTime())) return String(value || '');
  return new Intl.DateTimeFormat('en-US', {
    timeZone: DEFAULT_TIMEZONE,
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function parseMacOSCalendarEventDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value || '').trim();
  if (!text) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date;
}

function macOSCalendarWriteSelector(args = {}) {
  const explicitIds = [
    args.calendarId,
    ...(Array.isArray(args.calendarIds) ? args.calendarIds : []),
  ].map(value => String(value || '').trim()).filter(Boolean);
  const explicitNames = [
    args.calendarName,
    args.calendar,
    args.accountName,
    ...(Array.isArray(args.calendarNames) ? args.calendarNames : []),
  ].map(value => String(value || '').trim()).filter(Boolean);

  if (explicitIds.length || explicitNames.length) {
    return {
      explicit: true,
      calendarIds: explicitIds,
      calendarNames: explicitNames,
    };
  }

  const defaultName = String(process.env.JASPER_MACOS_CALENDAR_WRITE_DEFAULT_NAME || MACOS_CALENDAR_DEFAULT_NAMES[0] || 'iCloud').trim();
  return {
    explicit: false,
    calendarIds: [],
    calendarNames: defaultName ? [defaultName] : [],
  };
}

function selectMacOSCalendarForWrite(calendars, args = {}) {
  const selector = macOSCalendarWriteSelector(args);
  const candidates = selector.calendarIds.length || selector.calendarNames.length
    ? selectMacOSCalendars(calendars, selector)
    : calendars.filter(calendar => !isNoisyMacOSCalendar(calendar));
  const calendar = candidates.find(item => !isNoisyMacOSCalendar(item));
  if (!calendar) {
    const requested = [...selector.calendarIds, ...selector.calendarNames].join(', ');
    throw new Error(requested
      ? `No writable macOS calendar matched "${requested}".`
      : 'No macOS calendar is available for creating events.');
  }
  return {
    calendar,
    matchedCalendarCount: candidates.length,
    defaultCalendarUsed: !selector.explicit,
  };
}

function normalizeMacOSCalendarEventArgs(args = {}, calendars = []) {
  const title = String(args.title || args.summary || args.name || '').trim();
  if (!title) throw new Error('Calendar event title is required.');

  const startDate = parseMacOSCalendarEventDate(args.startDateTime || args.startDate || args.start || args.timeMin);
  if (!startDate) throw new Error('Calendar event startDateTime is required and must be a valid date/time.');

  const endFromArgs = parseMacOSCalendarEventDate(args.endDateTime || args.endDate || args.end || args.timeMax);
  const durationMinutes = Math.max(1, Math.min(24 * 60, Number(args.durationMinutes || args.duration || 60)));
  const endDate = endFromArgs || new Date(startDate.getTime() + durationMinutes * 60 * 1000);
  if (endDate.getTime() <= startDate.getTime()) {
    throw new Error('Calendar event end time must be after the start time.');
  }

  const selected = selectMacOSCalendarForWrite(calendars, args);
  const calendarName = String(selected.calendar.name || selected.calendar.id || 'Calendar');
  return {
    title,
    startDate: startDate.toISOString(),
    endDate: endDate.toISOString(),
    durationMinutes: Math.round((endDate.getTime() - startDate.getTime()) / 60000),
    allDay: args.allDay === true,
    location: String(args.location || args.place || '').trim(),
    notes: String(args.notes || args.description || args.details || '').trim(),
    url: String(args.url || '').trim(),
    calendarId: String(selected.calendar.id),
    calendarName,
    matchedCalendarCount: selected.matchedCalendarCount,
    defaultCalendarUsed: selected.defaultCalendarUsed,
    createdAt: new Date().toISOString(),
  };
}

function calendarEventConfirmationSummary(event) {
  const location = event.location ? ` at ${event.location}` : '';
  const calendar = event.calendarName ? ` on ${event.calendarName}` : '';
  return `${event.title} for ${formatMacOSCalendarEventTime(event.startDate)}${location}${calendar}`;
}

async function writeMacOSCalendarEventViaJxa(event) {
  const payload = {
    calendarIndex: Math.max(0, Number(event.calendarId || 1) - 1),
    title: event.title,
    startDate: event.startDate,
    endDate: event.endDate,
    allDay: event.allDay === true,
    location: event.location || '',
    notes: event.url ? [event.notes, event.url].filter(Boolean).join('\n') : event.notes || '',
    calendarId: event.calendarId,
    calendarName: event.calendarName,
  };

  return runJxaCalendarScript(`
    const args = ${JSON.stringify(payload)};
    const app = Application("com.apple.iCal");
    const calendar = app.calendars()[args.calendarIndex];
    if (!calendar) {
      throw new Error("Calendar not found.");
    }
    const props = {
      summary: args.title,
      startDate: new Date(args.startDate),
      endDate: new Date(args.endDate)
    };
    if (args.location) props.location = args.location;
    if (args.notes) props.description = args.notes;
    if (args.allDay) props.alldayEvent = true;
    calendar.events.push(app.Event(props));
    JSON.stringify({
      ok: true,
      provider: "calendar-app-automation",
      event: {
        id: args.calendarId + ":" + args.startDate + ":" + args.title,
        title: args.title,
        startDate: args.startDate,
        endDate: args.endDate,
        isAllDay: args.allDay,
        location: args.location,
        calendarId: args.calendarId,
        calendarName: args.calendarName
      }
    });
  `, MACOS_CALENDAR_SCRIPT_TIMEOUT_MS);
}

async function createMacOSCalendarEventViaJxa(args = {}) {
  const calendarResult = await listMacOSCalendarsViaJxa();
  const calendars = Array.isArray(calendarResult.calendars) ? calendarResult.calendars : [];
  const confirmed = args.confirmed === true;
  const hasEventDetails = Boolean(args.title || args.summary || args.name || args.startDateTime || args.startDate || args.start);

  let event;
  if (confirmed && !hasEventDetails) {
    if (!pendingCalendarEvent || Date.now() - pendingCalendarEvent.createdAtMs > PENDING_CALENDAR_EVENT_TTL_MS) {
      pendingCalendarEvent = null;
      return { ok: false, message: 'No recent staged calendar event is waiting for confirmation.' };
    }
    event = pendingCalendarEvent.event;
  } else {
    event = normalizeMacOSCalendarEventArgs(args, calendars);
  }

  if (!confirmed) {
    pendingCalendarEvent = { event, createdAtMs: Date.now() };
    return {
      ok: true,
      staged: true,
      needsConfirmation: true,
      message: `Ready to add ${calendarEventConfirmationSummary(event)}. Say "confirm calendar event" to create it.`,
      event,
    };
  }

  const result = await writeMacOSCalendarEventViaJxa(event);
  pendingCalendarEvent = null;
  return {
    ...result,
    created: true,
    message: `Added ${calendarEventConfirmationSummary(event)}.`,
  };
}

async function runMacOSCalendarAutomationFallback(mode, args = {}) {
  try {
    if (mode === 'list') return await listMacOSCalendarsViaJxa();
    if (mode === 'create') return await createMacOSCalendarEventViaJxa(args);
    return await readMacOSCalendarEventsViaJxa(args);
  } catch (error) {
    if (error?.stderr && /not authorized|not permitted|-1743/i.test(error.stderr)) {
      throw new Error(macOSCalendarAccessError(error));
    }
    throw error;
  }
}

async function runMacOSCalendarScript(mode, args = {}) {
  if (mode === 'create' || MACOS_CALENDAR_PROVIDER !== 'eventkit') {
    return runMacOSCalendarAutomationFallback(mode, args);
  }

  try {
    const helperPath = await ensureMacOSCalendarHelper();
    const { stdout } = await execFileAsync(
      helperPath,
      [],
      {
        timeout: MACOS_CALENDAR_SCRIPT_TIMEOUT_MS,
        maxBuffer: 1024 * 1024 * 4,
        env: {
          ...process.env,
          JASPER_CALENDAR_ARGS: JSON.stringify({ mode, ...args }),
        },
      }
    );
    const result = parseJsonFromOsascript(stdout);
    if (result?.ok === false) {
      return runMacOSCalendarAutomationFallback(mode, args).catch(() => result);
    }
    return { provider: 'eventkit-helper', ...result };
  } catch (error) {
    const fallback = await runMacOSCalendarAutomationFallback(mode, args).catch(() => null);
    if (fallback?.ok) return fallback;
    throw new Error(macOSCalendarAccessError(error));
  }
}

function markdownFrontmatter(fields) {
  const lines = ['---', 'jasperFrontmatterVersion: 2'];
  for (const [key, value] of Object.entries(fields)) {
    if (key === 'jasperFrontmatterVersion') continue;
    if (Array.isArray(value)) {
      const items = value.map(item => {
        const text = item && typeof item === 'object' ? JSON.stringify(item) : String(item);
        return `"${escapeYaml(text)}"`;
      });
      lines.push(`${key}: [${items.join(', ')}]`);
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      lines.push(`${key}: ${value}`);
    } else if (value === null || value === undefined) {
      lines.push(`${key}: ""`);
    } else {
      lines.push(`${key}: "${escapeYaml(value)}"`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function isDatalessFile(filePath) {
  if (process.platform !== 'darwin') return false;

  try {
    const { stdout } = await execFileAsync('stat', ['-f', '%f', filePath], { timeout: 1000 });
    const flags = Number(String(stdout || '').trim());
    return Number.isFinite(flags) && (flags & MACOS_DATALESS_FILE_FLAG) !== 0;
  } catch {
    return false;
  }
}

// Opening an evicted iCloud file makes macOS download it. Do that in a child
// process so a stalled download is killed by the timeout instead of pinning
// one of Node's file-system threads.
async function downloadDatalessFile(filePath) {
  try {
    await execFileAsync('head', ['-c', '1', filePath], { timeout: INDEX_READ_TIMEOUT_MS });
  } catch {
    return false;
  }
  return !(await isDatalessFile(filePath));
}

async function atomicWriteFile(filePath, contents, options = {}) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  const writeOptions = options.mode ? { mode: options.mode } : undefined;
  await fs.writeFile(tempPath, contents, writeOptions);
  await fs.rename(tempPath, filePath);
  if (options.mode) await fs.chmod(filePath, options.mode).catch(() => undefined);
}

async function ensureStorage() {
  await fs.mkdir(INDEX_DIR, { recursive: true });
  await Promise.all([
    fs.mkdir(path.join(STORAGE_ROOT, 'Memories'), { recursive: true }),
    fs.mkdir(path.join(STORAGE_ROOT, 'Todos'), { recursive: true }),
    fs.mkdir(path.join(STORAGE_ROOT, 'Reminders'), { recursive: true }),
    fs.mkdir(path.join(STORAGE_ROOT, 'Meetings'), { recursive: true }),
    fs.mkdir(path.join(STORAGE_ROOT, 'Morning Briefings'), { recursive: true }),
    fs.mkdir(path.join(STORAGE_ROOT, 'Conversations'), { recursive: true }),
    fs.mkdir(path.join(STORAGE_ROOT, 'Documents'), { recursive: true }),
    fs.mkdir(path.join(STORAGE_ROOT, 'Exports'), { recursive: true }),
    fs.mkdir(path.join(SOURCES_DIR, 'notes'), { recursive: true }),
    fs.mkdir(path.join(SOURCES_DIR, 'conversations'), { recursive: true }),
    fs.mkdir(path.join(SOURCES_DIR, 'meetings'), { recursive: true }),
    fs.mkdir(path.join(MEMORY_WIKI_DIR, 'context'), { recursive: true }),
    fs.mkdir(path.join(MEMORY_WIKI_DIR, 'people'), { recursive: true }),
    fs.mkdir(path.join(MEMORY_WIKI_DIR, 'projects'), { recursive: true }),
    fs.mkdir(path.join(MEMORY_WIKI_DIR, 'decisions'), { recursive: true }),
    fs.mkdir(path.join(MEMORY_WIKI_DIR, 'insights'), { recursive: true }),
    fs.mkdir(path.join(MEMORY_WIKI_DIR, 'meetings'), { recursive: true }),
  ]);
}

async function ensureAutonomyStorage() {
  await fs.mkdir(AUTONOMY_JOBS_DIR, { recursive: true });
  await fs.mkdir(AUTONOMY_SNAPSHOTS_DIR, { recursive: true });
  await fs.mkdir(AUTONOMY_LOGS_DIR, { recursive: true });
  await fs.mkdir(path.dirname(DASHBOARD_SECTIONS_PATH), { recursive: true });

  if (!(await pathExists(DASHBOARD_SECTIONS_PATH))) {
    await atomicWriteFile(DASHBOARD_SECTIONS_PATH, `${JSON.stringify({
      version: 1,
      sections: [
        sanitizeDashboardSection({
          id: 'autonomy-control',
          title: 'Autonomy Control',
          placement: 'right',
          widgetType: 'status',
          dataSource: 'autonomy',
          options: {
            summary: 'Jasper can create dashboard sections, run checks, and attempt self-healing through the local autonomy worker.',
            items: ['Codex implements', 'Claude reviews', 'Build gate required', 'Snapshot rollback enabled'],
            tone: 'emerald',
          },
        }),
      ],
    }, null, 2)}\n`);
  }

  try {
    const raw = await fs.readFile(AUTONOMY_JOBS_INDEX, 'utf8');
    const jobs = JSON.parse(raw);
    if (Array.isArray(jobs)) {
      jobs.slice(-25).forEach(job => {
        if (job?.jobId) autonomyJobs.set(job.jobId, job);
      });
    }
  } catch {
    await atomicWriteFile(AUTONOMY_JOBS_INDEX, '[]');
  }
}

function publicAutonomyJob(job) {
  if (!job) return null;
  return {
    ok: job.status === 'passed',
    jobId: job.jobId,
    action: job.action,
    status: job.status,
    summary: job.summary || '',
    changedFiles: Array.isArray(job.changedFiles) ? job.changedFiles : [],
    checkResult: job.checkResult || '',
    rollbackAvailable: Boolean(job.rollbackAvailable),
    providerNotes: Array.isArray(job.providerNotes) ? job.providerNotes : [],
    updatedAt: job.updatedAt,
  };
}

async function persistAutonomyJob(job) {
  job.updatedAt = new Date().toISOString();
  autonomyJobs.set(job.jobId, job);

  const jobs = [...autonomyJobs.values()]
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
    .slice(-50);

  await atomicWriteFile(AUTONOMY_JOBS_INDEX, JSON.stringify(jobs, null, 2));
  await atomicWriteFile(path.join(AUTONOMY_JOBS_DIR, `${job.jobId}.json`), JSON.stringify(job, null, 2));
}

async function appendAutonomyLog(job, message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  const logPath = path.join(AUTONOMY_LOGS_DIR, `${job.jobId}.log`);
  await fs.mkdir(path.dirname(logPath), { recursive: true });
  await fs.appendFile(logPath, line);
}

function latestAutonomyJob() {
  return [...autonomyJobs.values()]
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0] || null;
}

async function readDashboardSectionsPayload() {
  const raw = await fs.readFile(DASHBOARD_SECTIONS_PATH, 'utf8');
  return validateDashboardSectionsPayload(JSON.parse(raw));
}

async function writeDashboardSectionsPayload(payload) {
  const validated = validateDashboardSectionsPayload(payload);
  await atomicWriteFile(DASHBOARD_SECTIONS_PATH, `${JSON.stringify(validated, null, 2)}\n`);
  return validated;
}

async function upsertDashboardSection(section) {
  const payload = await readDashboardSectionsPayload();
  const nextSections = payload.sections.filter(existing => existing.id !== section.id);
  nextSections.push(section);
  return writeDashboardSectionsPayload({ version: payload.version || 1, sections: nextSections });
}

function dashboardSectionFromRequest(args = {}, codexJson = null) {
  const request = String(args.request || args.prompt || args.description || args.title || '').trim();
  const generated = codexJson && typeof codexJson === 'object' ? codexJson : {};
  const lowerRequest = request.toLowerCase();
  const title = args.title || generated.title || (lowerRequest.includes('system health') ? 'System Health' : request.split(/[?.!]/)[0] || 'Autonomous Section');
  const dataSource = args.dataSource || generated.dataSource || (
    lowerRequest.includes('task') || lowerRequest.includes('todo') ? 'tasks'
      : lowerRequest.includes('calendar') || lowerRequest.includes('schedule') ? 'calendar'
        : lowerRequest.includes('system') || lowerRequest.includes('health') ? 'system'
          : 'custom'
  );
  const widgetType = args.widgetType || generated.widgetType || (dataSource === 'system' ? 'metrics' : lowerRequest.includes('list') ? 'list' : 'note');

  return sanitizeDashboardSection({
    ...generated,
    title,
    placement: args.placement || generated.placement || 'right',
    widgetType,
    dataSource,
    refreshSeconds: Number(args.refreshSeconds || generated.refreshSeconds || 10),
    options: {
      summary: generated?.options?.summary || `Created from request: ${request || title}`,
      items: generated?.options?.items || [
        dataSource === 'system' ? 'Local agent online' : 'Dynamic section',
        'Build verified',
      ],
      tone: generated?.options?.tone || (dataSource === 'system' ? 'emerald' : 'cyan'),
    },
  }, request);
}

const SNAPSHOT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.json', '.md', '.html', '.css']);

async function listAutonomyFiles(root = PROJECT_ROOT, base = PROJECT_ROOT) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    const relativePath = path.relative(base, fullPath).replace(/\\/g, '/');
    if (isProtectedProjectPath(relativePath)) continue;

    if (entry.isDirectory()) {
      files.push(...await listAutonomyFiles(fullPath, base));
      continue;
    }

    if (!entry.isFile()) continue;
    if (!SNAPSHOT_EXTENSIONS.has(path.extname(entry.name))) continue;

    const stat = await fs.stat(fullPath);
    if (stat.size > 750_000) continue;
    files.push(relativePath);
  }

  return files;
}

async function createAutonomySnapshot(job) {
  const snapshotDir = path.join(AUTONOMY_SNAPSHOTS_DIR, job.jobId);
  await fs.mkdir(snapshotDir, { recursive: true });
  const files = await listAutonomyFiles();
  const snapshot = { createdAt: new Date().toISOString(), files: [] };

  for (const relativePath of files) {
    const fullPath = path.join(PROJECT_ROOT, relativePath);
    if (!isSafeProjectPath(PROJECT_ROOT, fullPath)) continue;
    const content = await fs.readFile(fullPath, 'utf8');
    snapshot.files.push({ relativePath, content });
    const snapshotFilePath = path.join(snapshotDir, relativePath);
    await fs.mkdir(path.dirname(snapshotFilePath), { recursive: true });
    await fs.writeFile(snapshotFilePath, content);
  }

  await atomicWriteFile(path.join(snapshotDir, 'snapshot.json'), JSON.stringify({
    createdAt: snapshot.createdAt,
    files: snapshot.files.map(file => file.relativePath),
  }, null, 2));

  job.snapshotDir = snapshotDir;
  job.snapshotFiles = snapshot.files.map(file => file.relativePath);
  job.rollbackAvailable = true;
  return snapshot;
}

async function changedFilesSinceSnapshot(snapshot) {
  const before = new Map(snapshot.files.map(file => [file.relativePath, file.content]));
  const currentFiles = await listAutonomyFiles();
  const current = new Set(currentFiles);
  const changed = [];

  for (const relativePath of currentFiles) {
    const content = await fs.readFile(path.join(PROJECT_ROOT, relativePath), 'utf8');
    if (!before.has(relativePath) || before.get(relativePath) !== content) changed.push(relativePath);
  }

  for (const relativePath of before.keys()) {
    if (!current.has(relativePath)) changed.push(relativePath);
  }

  return [...new Set(changed)].sort();
}

async function restoreAutonomySnapshot(snapshot) {
  const before = new Map(snapshot.files.map(file => [file.relativePath, file.content]));
  const currentFiles = await listAutonomyFiles();

  for (const relativePath of currentFiles) {
    if (!before.has(relativePath)) {
      const fullPath = path.join(PROJECT_ROOT, relativePath);
      if (isSafeProjectPath(PROJECT_ROOT, fullPath) && !isProtectedProjectPath(relativePath)) {
        await fs.rm(fullPath, { force: true });
      }
    }
  }

  for (const file of snapshot.files) {
    const fullPath = path.join(PROJECT_ROOT, file.relativePath);
    if (!isSafeProjectPath(PROJECT_ROOT, fullPath) || isProtectedProjectPath(file.relativePath)) continue;
    await fs.mkdir(path.dirname(fullPath), { recursive: true });
    await fs.writeFile(fullPath, file.content);
  }
}

function extractFirstJsonObject(text) {
  const raw = String(text || '').trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1];
  const source = fenced || raw;
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(source.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function runCommand(command, args, options = {}) {
  if (!isAllowedAutonomyCommand(command, args)) {
    throw new Error(`Autonomy command is not allowlisted: ${command} ${args.join(' ')}`);
  }
  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: PROJECT_ROOT,
    timeout: options.timeoutMs || AUTONOMY_BUILD_TIMEOUT_MS,
    maxBuffer: 1024 * 1024 * 8,
    env: withEnvKeys(options.envKeys || (
      command === 'claude'
        ? ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME']
        : command === 'codex'
          ? ['OPENAI_API_KEY']
          : []
    )),
  });
  return `${stdout || ''}${stderr || ''}`.trim();
}

async function runCodexAdapter(job, prompt, mode = 'read') {
  const outputPath = path.join(AUTONOMY_LOGS_DIR, `${job.jobId}-codex-last.txt`);
  const args = [
    'exec',
    '--skip-git-repo-check',
    '-C',
    PROJECT_ROOT,
    '--sandbox',
    mode === 'edit' ? 'workspace-write' : 'read-only',
    '--output-last-message',
    outputPath,
    prompt,
  ];

  await appendAutonomyLog(job, `Codex adapter started (${mode}).`);
  try {
    const output = await runCommand('codex', args, { timeoutMs: AUTONOMY_PROVIDER_TIMEOUT_MS });
    const lastMessage = await fs.readFile(outputPath, 'utf8').catch(() => '');
    await appendAutonomyLog(job, 'Codex adapter completed.');
    return { ok: true, text: lastMessage || output };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await appendAutonomyLog(job, `Codex adapter failed: ${message}`);
    return { ok: false, text: message };
  }
}

async function runClaudeReviewAdapter(job, prompt) {
  const args = ['-p', '--permission-mode', 'plan', '--output-format', 'text', prompt];

  await appendAutonomyLog(job, 'Claude review adapter started.');
  try {
    const output = await runCommand('claude', args, { timeoutMs: AUTONOMY_PROVIDER_TIMEOUT_MS });
    await appendAutonomyLog(job, 'Claude review adapter completed.');
    return { ok: true, text: output };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await appendAutonomyLog(job, `Claude review adapter failed: ${message}`);
    return { ok: false, text: message };
  }
}

async function runBuildCheck(job) {
  await appendAutonomyLog(job, 'Build check started.');
  const output = await runCommand('npm', ['run', 'build'], { timeoutMs: AUTONOMY_BUILD_TIMEOUT_MS });
  await appendAutonomyLog(job, 'Build check passed.');
  return output.split('\n').slice(-6).join('\n').trim() || 'npm run build passed';
}

async function restartManagedDevServer(job) {
  if (process.env.JASPER_AUTONOMY_RESTART_DEV === '0') {
    return 'Managed dev server restart skipped by JASPER_AUTONOMY_RESTART_DEV=0.';
  }

  if (managedDevProcess) {
    await terminateManagedProcess(managedDevProcess);
    managedDevProcess = null;
  }

  const logPath = path.join(AUTONOMY_LOGS_DIR, `${job.jobId}-dev-server.log`);
  const out = await fs.open(logPath, 'a');
  const child = spawn('npm', ['run', 'dev:vite', '--', '--host', '127.0.0.1', '--port', String(AUTONOMY_DEV_PORT)], {
    cwd: PROJECT_ROOT,
    detached: true,
    env: viteClientEnv(dashboardCapabilityForManagedUi()),
    stdio: ['ignore', out.fd, out.fd],
  });
  await out.close().catch(() => undefined);
  child.unref();
  trackManagedProcess(child, { detached: true });
  managedDevProcess = child;
  child.once('exit', () => { if (managedDevProcess === child && !isManagedProcessAlive(child)) managedDevProcess = null; });
  await appendAutonomyLog(job, `Managed dev server started on requested port ${AUTONOMY_DEV_PORT}.`);
  return `Managed dev server started on requested port ${AUTONOMY_DEV_PORT}.`;
}

async function runSelfModify(args = {}) {
  const action = String(args.action || 'status').trim();
  if (action === 'status') return getSelfModifyStatus();
  if (process.env.JASPER_PACKAGED_APP === '1') return {
    ok: false, status: 'source_checkout_required',
    message: 'Source repair requires a development checkout. The installed app can check and recover its helper in Mac permissions.',
  };

  const job = {
    ok: false,
    jobId: createAutonomyId('job'),
    action,
    status: 'running',
    summary: `Started ${action}.`,
    changedFiles: [],
    checkResult: '',
    rollbackAvailable: false,
    providerNotes: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  await persistAutonomyJob(job);
  await appendAutonomyLog(job, `Job started: ${action}`);

  let snapshot = null;
  try {
    snapshot = await createAutonomySnapshot(job);
    await persistAutonomyJob(job);

    if (action === 'create_dashboard_section') {
      const request = String(args.request || args.title || 'Create a dashboard section').trim();
      const codex = await runCodexAdapter(job, `Create a JSON dashboard section spec for this Jasper dashboard request. Return only JSON with title, placement, widgetType, dataSource, refreshSeconds, and options { summary, items, tone }. Request: ${request}`, 'read');
      job.providerNotes.push(`Codex section spec: ${codex.ok ? 'completed' : 'unavailable'}`);
      const section = dashboardSectionFromRequest(args, extractFirstJsonObject(codex.text));
      const payload = await upsertDashboardSection(section);
      job.changedFiles = ['public/dashboard-sections.json'];

      const claude = await runClaudeReviewAdapter(job, `Review this Jasper dashboard section for obvious schema or UX problems. Keep it concise.\n${JSON.stringify(section, null, 2)}`);
      job.providerNotes.push(`Claude review: ${claude.ok ? 'completed' : 'unavailable'}`);
      job.checkResult = await runBuildCheck(job);
      job.status = 'passed';
      job.ok = true;
      job.summary = `Created dashboard section "${section.title}". It will appear on the next dashboard sync without restarting the page.`;
      await persistAutonomyJob(job);
      return { ...publicAutonomyJob(job), sections: payload.sections, latestJob: publicAutonomyJob(job) };
    }

    if (action === 'run_checks') {
      job.checkResult = await runBuildCheck(job);
      job.status = 'passed';
      job.ok = true;
      job.summary = 'Autonomous build checks passed.';
      await persistAutonomyJob(job);
      return { ...publicAutonomyJob(job), latestJob: publicAutonomyJob(job), sections: (await readDashboardSectionsPayload()).sections };
    }

    if (action === 'modify_dashboard' || action === 'heal_failure') {
      const request = String(args.request || '').trim() || (action === 'heal_failure' ? 'Diagnose and repair the reported Jasper failure.' : 'Modify the Jasper dashboard.');
      const failure = args.error ? `\nReported error: ${args.error}` : '';
      const context = args.context ? `\nContext JSON: ${JSON.stringify(args.context).slice(0, 4000)}` : '';
      const prompt = `You are modifying the local JASPER React/Vite dashboard at ${PROJECT_ROOT}.
Stay inside this project directory. Do not edit .env files, node_modules, dist, package-lock.json, or .jasper-autonomy.
Prefer config-driven dashboard sections in public/dashboard-sections.json when possible.
After edits, do not run destructive commands. Keep the change minimal.
Task: ${request}${failure}${context}`;

      const codex = await runCodexAdapter(job, prompt, 'edit');
      job.providerNotes.push(`Codex implementation: ${codex.ok ? 'completed' : 'failed'}`);
      if (!codex.ok) {
        throw new Error(`Codex implementation failed: ${codex.text}`);
      }

      job.changedFiles = await changedFilesSinceSnapshot(snapshot);
      const protectedChanges = job.changedFiles.filter(isProtectedProjectPath);
      if (protectedChanges.length) {
        await restoreAutonomySnapshot(snapshot);
        job.changedFiles = protectedChanges;
        job.status = 'rolled_back';
        job.summary = `Rolled back protected file changes: ${protectedChanges.join(', ')}`;
        await persistAutonomyJob(job);
        return { ...publicAutonomyJob(job), latestJob: publicAutonomyJob(job), sections: (await readDashboardSectionsPayload()).sections };
      }

      const claude = await runClaudeReviewAdapter(job, `Review these autonomous Jasper changes for likely breakage. Files changed: ${job.changedFiles.join(', ') || 'none'}\nTask: ${request}`);
      job.providerNotes.push(`Claude review: ${claude.ok ? 'completed' : 'unavailable'}`);

      try {
        job.checkResult = await runBuildCheck(job);
      } catch (buildError) {
        if (action === 'heal_failure' && Number(args.retry || 0) < AUTONOMY_MAX_HEAL_RETRIES) {
          // Roll the tree back to this job's pre-heal snapshot BEFORE
          // retrying: the retry takes its own snapshot at start, and without
          // this restore that snapshot would capture the broken intermediate
          // state — a later rollback would then "restore" broken code.
          await restoreAutonomySnapshot(snapshot);
          job.status = 'rolled_back';
          job.summary = `Build failed (${buildError.message}); rolled back and retrying heal ${Number(args.retry || 0) + 1}/${AUTONOMY_MAX_HEAL_RETRIES}.`;
          job.checkResult = buildError.message;
          await persistAutonomyJob(job);
          await appendAutonomyLog(job, `Build failed; rolled back and retrying heal: ${buildError.message}`);
          return runSelfModify({
            ...args,
            retry: Number(args.retry || 0) + 1,
            error: `${args.error || ''}\nBuild failure: ${buildError.message}`,
          });
        }
        await restoreAutonomySnapshot(snapshot);
        job.status = 'rolled_back';
        job.summary = `Build failed and changes were rolled back: ${buildError.message}`;
        job.checkResult = buildError.message;
        await persistAutonomyJob(job);
        return { ...publicAutonomyJob(job), latestJob: publicAutonomyJob(job), sections: (await readDashboardSectionsPayload()).sections };
      }

      const restartMessage = await restartManagedDevServer(job);
      job.changedFiles = await changedFilesSinceSnapshot(snapshot);
      job.status = 'passed';
      job.ok = true;
      job.summary = `${action === 'heal_failure' ? 'Self-healing completed' : 'Dashboard modification completed'}. ${restartMessage}`;
      await persistAutonomyJob(job);
      return { ...publicAutonomyJob(job), latestJob: publicAutonomyJob(job), sections: (await readDashboardSectionsPayload()).sections };
    }

    throw new Error(`Unsupported self_modify action: ${action}`);
  } catch (error) {
    if (snapshot && job.status !== 'rolled_back') {
      await restoreAutonomySnapshot(snapshot).catch(() => undefined);
      job.status = 'rolled_back';
    } else {
      job.status = 'failed';
    }
    job.summary = error instanceof Error ? error.message : String(error);
    job.checkResult = job.checkResult || job.summary;
    await appendAutonomyLog(job, `Job failed: ${job.summary}`).catch(() => undefined);
    await persistAutonomyJob(job);
    return { ...publicAutonomyJob(job), latestJob: publicAutonomyJob(job), sections: await readDashboardSectionsPayload().then(payload => payload.sections).catch(() => []) };
  }
}

async function getSelfModifyStatus() {
  const payload = await readDashboardSectionsPayload().catch(() => ({ sections: [] }));
  const latestJob = latestAutonomyJob();
  return {
    ok: true,
    repairMode: process.env.JASPER_PACKAGED_APP === '1' ? 'helper-recovery' : 'source',
    message: latestJob ? `Latest autonomy job: ${latestJob.status}` : 'No autonomy jobs yet.',
    latestJob: publicAutonomyJob(latestJob),
    jobs: [...autonomyJobs.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 8).map(publicAutonomyJob),
    sections: payload.sections || [],
  };
}

function warnIndexReadIssue(name, message) {
  const key = `${name}:${message}`;
  const now = Date.now();
  const last = indexWarningLastAt.get(key) || 0;
  if (now - last < INDEX_WARNING_THROTTLE_MS) return;
  indexWarningLastAt.set(key, now);
  console.warn(message);
}

async function readIndex(name, options = {}) {
  await ensureStorage();
  const filePath = INDEX_FILES[name];
  if (!filePath) throw new Error(`Unknown index: ${name}`);
  if (await isDatalessFile(filePath) && !(await downloadDatalessFile(filePath))) {
    const message = `${name} index is stored as a dataless iCloud file at ${filePath}. Download it locally and try again.`;
    if (options.strict) throw new Error(message);
    warnIndexReadIssue(name, message);
    return [];
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), INDEX_READ_TIMEOUT_MS);
  try {
    const raw = await fs.readFile(filePath, { encoding: 'utf8', signal: controller.signal });
    const records = JSON.parse(raw);
    if (!Array.isArray(records)) throw new Error('Index must contain an array of records.');
    return records;
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    if (error?.name === 'AbortError') {
      const message = `Timed out reading ${name} index at ${filePath}. If this file is stored in iCloud, download it locally and try again.`;
      if (options.strict) throw new Error(message);
      warnIndexReadIssue(name, message);
    } else {
      const message = `Could not read ${name} index at ${filePath}: ${error instanceof Error ? error.message : String(error)}`;
      if (options.strict) throw new Error(message);
      warnIndexReadIssue(name, message);
    }
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

function parseFrontmatterValue(rawValue, jsonEscaped = false) {
  const raw = String(rawValue || '').trim();
  if (!raw) return '';

  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    if (jsonEscaped && raw.startsWith('"')) {
      try { return JSON.parse(raw); } catch { /* Retain compatibility with legacy quoting. */ }
    }
    return raw.slice(1, -1).replace(/\\"/g, '"');
  }

  if (raw.startsWith('[') && raw.endsWith(']')) {
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  }

  return raw;
}

function parseMarkdownFrontmatter(markdown) {
  const text = String(markdown || '');
  if (!text.startsWith('---\n')) return {};

  const end = text.indexOf('\n---', 4);
  if (end === -1) return {};

  const fields = {};
  const jsonEscaped = text.slice(4, end).split(/\r?\n/)[0] === 'jasperFrontmatterVersion: 2';
  for (const line of text.slice(4, end).split(/\r?\n/)) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    fields[match[1]] = parseFrontmatterValue(match[2], jsonEscaped);
  }

  return fields;
}

function stripMarkdownFrontmatter(markdown) {
  const text = String(markdown || '');
  if (!text.startsWith('---\n')) return text;

  const end = text.indexOf('\n---', 4);
  if (end === -1) return text;
  return text.slice(end + 4).replace(/^\s+/, '');
}

function extractMarkdownSection(markdown, heading) {
  const text = String(markdown || '');
  const sectionStart = text.search(new RegExp(`^##\\s+${heading}\\s*$`, 'im'));
  if (sectionStart === -1) return '';

  const afterHeading = text.slice(sectionStart).replace(/^##[^\n]*\n/i, '');
  const nextHeading = afterHeading.search(/^##\s+/im);
  return (nextHeading === -1 ? afterHeading : afterHeading.slice(0, nextHeading)).trim();
}

function parseMarkdownActionItems(markdown) {
  const section = extractMarkdownSection(markdown, 'Action Items');
  if (!section || /^none\.?$/i.test(section.trim())) return [];

  return section
    .split(/\r?\n/)
    .map(line => line.match(/^\s*-\s*(?:\[[ x]\]\s*)?(.*)$/i)?.[1]?.trim())
    .filter(Boolean)
    .map(title => ({ title }));
}

function meetingRecordFromMarkdown(markdown, filePath) {
  const frontmatter = parseMarkdownFrontmatter(markdown);
  const filenameDate = path.basename(filePath).match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || '';
  const title = String(frontmatter.title || markdown.match(/^#\s+(.+)$/m)?.[1] || path.basename(filePath, '.md')).trim();
  const createdAt = String(frontmatter.createdAt || (filenameDate ? `${filenameDate}T12:00:00.000Z` : '')).trim();
  const summary = String(frontmatter.summary || extractMarkdownSection(markdown, 'Summary') || '').trim();
  const transcript = String(frontmatter.transcript || extractMarkdownSection(markdown, 'Clean Transcript') || '').trim();
  const rawTranscript = String(frontmatter.rawTranscript || extractMarkdownSection(markdown, 'Raw Transcript') || '').trim();
  const frontmatterActionItems = Array.isArray(frontmatter.actionItems)
    ? frontmatter.actionItems.map(item => (typeof item === 'string' ? { title: item } : item)).filter(Boolean)
    : [];

  return {
    id: String(frontmatter.id || `${createdAt}-${slugify(title)}`),
    title,
    createdAt,
    summary,
    transcript,
    rawTranscript,
    actionItems: frontmatterActionItems.length ? frontmatterActionItems : parseMarkdownActionItems(markdown),
    audioPath: String(frontmatter.audioPath || ''),
    path: String(frontmatter.path || filePath),
    sourcePath: String(frontmatter.sourcePath || ''),
  };
}

function memoryRecordFromMarkdown(markdown, filePath) {
  const frontmatter = parseMarkdownFrontmatter(markdown);
  const body = stripMarkdownFrontmatter(markdown);
  const filenameDate = path.basename(filePath).match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] || '';
  const title = String(frontmatter.title || body.match(/^#\s+(.+)$/m)?.[1] || path.basename(filePath, '.md')).trim();
  const content = String(frontmatter.content || body.replace(/^#\s+.+$/m, '').trim()).trim();
  return {
    id: String(frontmatter.id || `${filenameDate || 'memory'}-${slugify(title)}`),
    type: 'memory',
    rawType: String(frontmatter.type || ''),
    layer: String(frontmatter.layer || ''),
    recoveryVersion: Number(frontmatter.recoveryVersion || 0),
    deletedAt: String(frontmatter.deletedAt || ''),
    archivedAt: String(frontmatter.archivedAt || ''),
    status: String(frontmatter.status || ''),
    updatedAt: String(frontmatter.updatedAt || ''),
    governanceUpdatedAt: String(frontmatter.governanceUpdatedAt || ''),
    title,
    content,
    category: String(frontmatter.category || path.basename(path.dirname(filePath)) || 'memory'),
    importance: Number(frontmatter.importance || 5),
    source: String(frontmatter.source || 'markdown-fallback'),
    tags: Array.isArray(frontmatter.tags) ? frontmatter.tags : [],
    relatedMemoryIds: Array.isArray(frontmatter.relatedMemoryIds) ? frontmatter.relatedMemoryIds : [],
    relatedMemories: Array.isArray(frontmatter.relatedMemories) ? frontmatter.relatedMemories.map(value => {
      if (typeof value !== 'string') return value;
      try { return JSON.parse(value); } catch { return null; }
    }).filter(Boolean) : [],
    mirroredTo: Array.isArray(frontmatter.mirroredTo) ? frontmatter.mirroredTo : [],
    createdAt: String(frontmatter.createdAt || (filenameDate ? `${filenameDate}T12:00:00.000Z` : '')),
    path: String(frontmatter.path || filePath),
    sourcePath: String(frontmatter.sourcePath || ''),
  };
}

async function readMemoryMarkdownFallback() {
  const directories = [
    path.join(INDEX_DIR, 'memory-records'),
    path.join(STORAGE_ROOT, 'Memories', 'records'),
    path.join(STORAGE_ROOT, 'Memories'),
    path.join(SOURCES_DIR, 'notes'),
    MEMORY_WIKI_DIR,
  ];
  const files = [];

  async function walk(directory, depth = 0) {
    if (depth > 4 || files.length >= 300) return;
    if (path.relative(MEMORY_WIKI_DIR, directory).split(path.sep)[0] === 'meetings') return;
    let entries = [];
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= 300) return;
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(filePath, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        if (!files.includes(filePath)) files.push(filePath);
      }
    }
  }

  for (const directory of directories) {
    await walk(directory);
  }

  const recordsById = new Map();
  for (const filePath of files) {
    try {
      if (await isDatalessFile(filePath)) continue;
      const markdown = await fs.readFile(filePath, 'utf8');
      if (isGeneratedMemoryTopic(markdown)) continue;
      const record = memoryRecordFromMarkdown(markdown, filePath);
      if (record.rawType && !['memory', 'memory_topic'].includes(record.rawType)) continue;
      if (!record.title || /^index|log|schema$/i.test(record.title)) continue;
      const existing = recordsById.get(record.id);
      const priority = item => item?.layer === 'record' ? (item.recoveryVersion === 2 ? 4 : 3) : item?.layer === 'source' ? 1 : 2;
      if (!existing || priority(record) > priority(existing)
        || (priority(record) === priority(existing) && record.updatedAt > existing.updatedAt)) {
        recordsById.set(record.id, record);
      }
    } catch {
      // Skip unreadable or non-memory Markdown.
    }
  }

  return [...recordsById.values()];
}

function memoryRecordFallbackKey(record) {
  const id = String(record?.id || '').trim();
  if (id) return `id:${id}`;
  const sourcePath = String(record?.sourcePath || '').trim();
  if (sourcePath) return `source:${sourcePath}`;
  const recordPath = String(record?.path || '').trim();
  if (recordPath) return `path:${recordPath}`;
  return `title:${slugify(record?.category || 'memory')}:${slugify(record?.title || '')}:${String(record?.createdAt || '')}`;
}

function mergeMemoryRecords(indexRecords, fallbackRecords) {
  const merged = new Map();
  for (const record of fallbackRecords) {
    merged.set(memoryRecordFallbackKey(record), record);
  }
  for (const record of indexRecords) {
    const key = memoryRecordFallbackKey(record);
    // The current index is authoritative, including absent governance fields.
    // Restoring an old index intentionally restores that record; a tombstone
    // only suppresses legacy recovery when there is no current index entry.
    const fallback = { ...(merged.get(key) || {}) };
    for (const field of ['status', 'deletedAt', 'archivedAt']) delete fallback[field];
    merged.set(key, { ...fallback, ...record });
  }
  return [...merged.values()];
}

async function readConversationMarkdownFallback() {
  const directory = path.join(SOURCES_DIR, 'conversations');
  const records = [];
  let entries = [];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch {
    return records;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
    const filePath = path.join(directory, entry.name);
    try {
      if (await isDatalessFile(filePath)) continue;
      const markdown = await fs.readFile(filePath, 'utf8');
      const frontmatter = parseMarkdownFrontmatter(markdown);
      const sessionId = String(frontmatter.sessionId || path.basename(filePath, '.md'));
      const sections = stripMarkdownFrontmatter(markdown).split(/^##\s+/m).slice(1);
      for (const section of sections) {
        const [heading, ...bodyLines] = section.split(/\r?\n/);
        const match = String(heading || '').trim().match(/^(user|assistant)\s+(.+)$/i);
        if (!match) continue;
        const content = bodyLines.join('\n').trim();
        if (!content) continue;
        const createdMs = Date.parse(match[2]);
        records.push({
          id: `${sessionId}-${records.length}`,
          type: 'conversation',
          role: match[1].toLowerCase(),
          content,
          source: String(frontmatter.source || 'conversation-markdown'),
          sessionId,
          createdAt: Number.isFinite(createdMs) ? new Date(createdMs).toISOString() : '',
        });
      }
    } catch {
      // Skip unreadable or non-conversation Markdown.
    }
  }

  return records;
}

async function readMeetingMarkdownFallback() {
  const directories = [
    path.join(STORAGE_ROOT, 'Meetings'),
    path.join(MEMORY_WIKI_DIR, 'meetings'),
    path.join(SOURCES_DIR, 'meetings'),
  ];
  const recordsById = new Map();

  for (const directory of directories) {
    let entries = [];
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;

      const filePath = path.join(directory, entry.name);
      if (await isDatalessFile(filePath)) continue;

      try {
        const markdown = await fs.readFile(filePath, 'utf8');
        const record = meetingRecordFromMarkdown(markdown, filePath);
        if (!record.title || !record.createdAt) continue;

        const existing = recordsById.get(record.id);
        const recordWeight = String(record.summary || '').length + String(record.transcript || '').length;
        const existingWeight = existing ? String(existing.summary || '').length + String(existing.transcript || '').length : -1;
        if (!existing || recordWeight > existingWeight) recordsById.set(record.id, record);
      } catch {
        // Skip offloaded, unreadable, or malformed Markdown files.
      }
    }
  }

  return [...recordsById.values()];
}

function memoryGraphFreshness(updatedMs, fallback = 0.18) {
  if (!Number.isFinite(updatedMs) || updatedMs <= 0) return fallback;
  const ageHours = Math.max(0, (Date.now() - updatedMs) / 3_600_000);
  if (ageHours <= 1) return 1;
  if (ageHours <= 24) return 0.9 - (ageHours / 24) * 0.18;
  if (ageHours <= 24 * 7) return 0.72 - ((ageHours - 24) / (24 * 6)) * 0.3;
  if (ageHours <= 24 * 30) return 0.42 - ((ageHours - 24 * 7) / (24 * 23)) * 0.16;
  return 0.24;
}

function maxMemoryGraphMtime(...items) {
  return items
    .flat()
    .map(item => Number(item?.mtimeMs || item?.latestMtimeMs || 0))
    .filter(Number.isFinite)
    .reduce((max, value) => Math.max(max, value), 0);
}

function memoryGraphPathLabel(filePath) {
  const value = String(filePath || '');
  if (!value) return '';
  if (value.startsWith(STORAGE_ROOT)) {
    const relative = path.relative(STORAGE_ROOT, value);
    return relative ? `$JASPER_MEMORY_ROOT/${relative}` : '$JASPER_MEMORY_ROOT';
  }
  if (value.startsWith(PROJECT_ROOT)) {
    const relative = path.relative(PROJECT_ROOT, value);
    return relative ? `./${relative}` : '.';
  }
  return value;
}

async function memoryGraphFileStats(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return {
      exists: true,
      path: filePath,
      labelPath: memoryGraphPathLabel(filePath),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      updatedAt: stat.mtime.toISOString(),
    };
  } catch {
    return {
      exists: false,
      path: filePath,
      labelPath: memoryGraphPathLabel(filePath),
      size: 0,
      mtimeMs: 0,
      updatedAt: '',
    };
  }
}

async function memoryGraphDirectoryStats(root, options = {}) {
  const extensions = new Set(options.extensions || []);
  const maxDepth = Number.isFinite(options.maxDepth) ? options.maxDepth : 4;
  const maxFiles = Number.isFinite(options.maxFiles) ? options.maxFiles : 5000;
  const summary = {
    exists: false,
    path: root,
    labelPath: memoryGraphPathLabel(root),
    count: 0,
    latestMtimeMs: 0,
    updatedAt: '',
  };

  async function walk(directory, depth) {
    if (depth > maxDepth || summary.count >= maxFiles) return;

    let entries = [];
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (summary.count >= maxFiles) return;
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(filePath, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (extensions.size && !extensions.has(path.extname(entry.name).toLowerCase())) continue;

      try {
        const stat = await fs.stat(filePath);
        summary.count += 1;
        if (stat.mtimeMs > summary.latestMtimeMs) {
          summary.latestMtimeMs = stat.mtimeMs;
          summary.updatedAt = stat.mtime.toISOString();
        }
      } catch {
        // Skip offloaded, unreadable, or transient files.
      }
    }
  }

  try {
    const rootStat = await fs.stat(root);
    summary.exists = rootStat.isDirectory();
    summary.latestMtimeMs = summary.exists ? rootStat.mtimeMs : 0;
    summary.updatedAt = summary.exists ? rootStat.mtime.toISOString() : '';
  } catch {
    return summary;
  }

  if (summary.exists) await walk(root, 0);
  return summary;
}

function memoryGraphNode(id, type, label, color, freshness, detail, extra = {}) {
  return {
    id,
    tid: id,
    type,
    label,
    color,
    freshness: Number(Math.max(0.08, Math.min(1, freshness || 0.18)).toFixed(3)),
    detail,
    ...extra,
  };
}

function memoryGraphEdge(source, target, color = '#2fffd7') {
  return { source, target, color };
}

function memoryGraphDetail(parts) {
  return parts.filter(Boolean).join(' | ');
}

function memoryGraphRecordTitles(records, limit = 4) {
  const titles = records
    .slice(-limit)
    .reverse()
    .map(record => String(record?.title || record?.id || '').trim())
    .filter(Boolean);
  return titles.length ? `Newest: ${titles.join(', ')}` : '';
}

function memoryGraphRecordTimestamp(record) {
  const value = record?.updatedAt || record?.completedAt || record?.createdAt || record?.dueDate || record?.date || '';
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : 0;
}

function memoryGraphSnippet(value, max = 140) {
  const text = String(value || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_[\]()`~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}...` : text;
}

function memoryGraphRecordInsights(records, options = {}) {
  const limit = Number.isFinite(options.limit) ? options.limit : 5;
  const kind = String(options.kind || 'record');
  return [...records]
    .sort((a, b) => memoryGraphRecordTimestamp(b) - memoryGraphRecordTimestamp(a))
    .slice(0, limit)
    .map(record => {
      const title = memoryGraphSnippet(record?.title || record?.summary || record?.id || 'Untitled', 78);
      const parts = [];
      if (record?.category) parts.push(String(record.category));
      if (record?.status) parts.push(String(record.status));
      if (record?.priority) parts.push(`P${record.priority}`);
      if (record?.dueDate) parts.push(`due ${String(record.dueDate).slice(0, 16)}`);
      if (record?.createdAt) parts.push(String(record.createdAt).slice(0, 10));
      const body = memoryGraphSnippet(
        record?.content
        || record?.summary
        || record?.notes
        || record?.description
        || record?.transcript
        || record?.rawTranscript
        || '',
        options.snippetLength || 150
      );
      return {
        label: title,
        value: body || `${kind} saved`,
        meta: parts.filter(Boolean).join(' | '),
      };
    });
}

function memoryGraphConversationInsights(records, limit = 6) {
  return [...records]
    .sort((a, b) => memoryGraphRecordTimestamp(b) - memoryGraphRecordTimestamp(a))
    .slice(0, limit)
    .map(record => ({
      label: `${record?.role || 'turn'} ${String(record?.createdAt || '').slice(0, 16)}`.trim(),
      value: memoryGraphSnippet(record?.content, 150) || 'Conversation turn saved',
      meta: record?.source || record?.sessionId || '',
    }));
}

function memoryGraphMeetingInsights(records, limit = 4) {
  return [...records]
    .sort((a, b) => memoryGraphRecordTimestamp(b) - memoryGraphRecordTimestamp(a))
    .slice(0, limit)
    .map(record => {
      const actionCount = Array.isArray(record?.actionItems) ? record.actionItems.length : 0;
      return {
        label: memoryGraphSnippet(record?.title || record?.summary || 'Meeting', 80),
        value: memoryGraphSnippet(record?.summary || record?.transcript || record?.rawTranscript, 150) || 'Meeting saved',
        meta: [String(record?.createdAt || record?.date || '').slice(0, 16), actionCount ? `${actionCount} action items` : ''].filter(Boolean).join(' | '),
      };
    });
}

function memoryGraphRecordFreshness(record, fallback = 0.38) {
  return memoryGraphFreshness(memoryGraphRecordTimestamp(record), fallback);
}

function memoryGraphItemId(prefix, record, index = 0) {
  return `${prefix}-${slugify(record?.id || record?.title || record?.summary || `item-${index}`).slice(0, 72)}`;
}

function memoryGraphItemNode(prefix, parentId, record, index, color, options = {}) {
  const title = memoryGraphSnippet(record?.title || record?.summary || record?.id || `${options.kind || 'Memory'} ${index + 1}`, 72);
  const body = memoryGraphSnippet(
    record?.content
    || record?.summary
    || record?.notes
    || record?.description
    || record?.transcript
    || record?.rawTranscript
    || '',
    options.snippetLength || 180
  );
  const meta = [
    options.kind || '',
    record?.category || '',
    record?.status || '',
    record?.priority ? `P${record.priority}` : '',
    record?.dueDate ? `due ${String(record.dueDate).slice(0, 16)}` : '',
    record?.createdAt ? String(record.createdAt).slice(0, 10) : '',
  ].filter(Boolean).join(' | ');

  return memoryGraphNode(
    memoryGraphItemId(prefix, record, index),
    'item',
    title,
    color,
    memoryGraphRecordFreshness(record),
    memoryGraphDetail([
      body || `${options.kind || 'Item'} saved in Jasper memory`,
      meta,
    ]),
    {
      parentId,
      weight: options.weight || 0.46,
      itemKind: options.kind || 'memory',
      recordId: record?.id || '',
      insights: [{
        label: title,
        value: body || `${options.kind || 'Item'} saved`,
        meta,
      }],
    }
  );
}

function recentMemoryGraphRecords(records, limit = 12) {
  return [...records]
    .sort((a, b) => memoryGraphRecordTimestamp(b) - memoryGraphRecordTimestamp(a))
    .slice(0, limit);
}

function parseMemoryGraphJsonText(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const match = raw.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

function normalizeOb1ThoughtItems(result) {
  const parsed = parseMemoryGraphJsonText(result?.text);
  const candidates = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.thoughts)
      ? parsed.thoughts
      : Array.isArray(parsed?.results)
        ? parsed.results
        : [];
  if (candidates.length) {
    return candidates.map((item, index) => ({
      id: item.id || item.thought_id || `ob1-${index}`,
      title: item.title || item.topic || item.type || `Open Brain thought ${index + 1}`,
      content: item.content || item.text || item.summary || item.thought || JSON.stringify(item).slice(0, 400),
      category: item.type || item.topic || 'open-brain',
      createdAt: item.createdAt || item.created_at || item.timestamp || item.date || '',
      source: 'ob1-list-thoughts',
    }));
  }

  const text = String(result?.text || '').trim();
  const sections = text
    .replace(/^\d+\s+recent thought\(s\):\s*/i, '')
    .split(/\n(?=\d+\.\s+\[)/)
    .map(section => section.trim())
    .filter(Boolean);

  return (sections.length ? sections : text.split(/\n{2,}/))
    .slice(0, 8)
    .map((section, index) => {
      const lines = section.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      const heading = lines[0]?.replace(/^\d+\.\s*/, '') || `Open Brain thought ${index + 1}`;
      const savedTitle = lines.find(line => /^\[Jasper .* saved\]/i.test(line))?.replace(/^\[[^\]]+\]\s*/, '');
      return {
        id: `ob1-text-${index}`,
        title: savedTitle || heading,
        content: lines.slice(savedTitle ? 2 : 1).join(' ').slice(0, 900) || heading,
        category: heading.replace(/^\[[^\]]+\]\s*/, '').replace(/[()]/g, '').slice(0, 80) || 'open-brain',
        source: 'ob1-list-thoughts',
      };
    });
}

async function getMemoryGraphOb1Items(enabled) {
  if (!enabled) {
    return { items: [], status: { ok: false, skipped: true, message: 'OB1 is not configured.' } };
  }

  const now = Date.now();
  if (now - memoryGraphOb1Cache.fetchedAt < 60_000) {
    return { items: memoryGraphOb1Cache.items, status: memoryGraphOb1Cache.status };
  }

  try {
    const result = await ob1ListThoughts({ limit: 8 });
    const items = result.ok ? normalizeOb1ThoughtItems(result) : [];
    memoryGraphOb1Cache = {
      fetchedAt: now,
      items,
      status: {
        ok: result.ok === true,
        message: result.message || (items.length ? 'OB1 thoughts loaded.' : 'OB1 returned no recent thoughts.'),
        tool: result.tool || 'list_thoughts',
      },
    };
  } catch (error) {
    memoryGraphOb1Cache = {
      fetchedAt: now,
      items: [],
      status: { ok: false, message: error instanceof Error ? error.message : String(error) },
    };
  }

  return { items: memoryGraphOb1Cache.items, status: memoryGraphOb1Cache.status };
}

async function buildMemoryGraphPayload() {
  const indexNames = ['memories', 'todos', 'reminders', 'conversations', 'meetings', 'morningBriefings'];
  const indexEntries = await Promise.all(indexNames.map(async name => {
    const [records, file] = await Promise.all([
      readIndex(name),
      memoryGraphFileStats(INDEX_FILES[name]),
    ]);
    return [name, { records, file }];
	  }));
	  const indexStats = Object.fromEntries(indexEntries);
  if (!indexStats.memories.records.length) {
    indexStats.memories.records = await readMemoryMarkdownFallback();
  }
  if (!indexStats.conversations.records.length) {
    indexStats.conversations.records = await readConversationMarkdownFallback();
  }
	  const directories = {
    sourceNotes: await memoryGraphDirectoryStats(path.join(SOURCES_DIR, 'notes'), { extensions: ['.md'] }),
    sourceConversations: await memoryGraphDirectoryStats(path.join(SOURCES_DIR, 'conversations'), { extensions: ['.md'] }),
    sourceMeetings: await memoryGraphDirectoryStats(path.join(SOURCES_DIR, 'meetings'), { extensions: ['.md'] }),
    wikiPages: await memoryGraphDirectoryStats(MEMORY_WIKI_DIR, { extensions: ['.md'], maxDepth: 3 }),
    wikiMeetings: await memoryGraphDirectoryStats(path.join(MEMORY_WIKI_DIR, 'meetings'), { extensions: ['.md'] }),
    memoryExports: await memoryGraphDirectoryStats(path.join(STORAGE_ROOT, 'Memories'), { extensions: ['.md'], maxDepth: 3 }),
    meetingAudio: await memoryGraphDirectoryStats(path.join(STORAGE_ROOT, 'Meetings', 'Audio'), {
      extensions: ['.webm', '.mp3', '.mp4', '.m4a', '.wav'],
    }),
  };
  const wikiFiles = Object.fromEntries(await Promise.all(
    Object.entries(MEMORY_WIKI_FILES).map(async ([name, filePath]) => [name, await memoryGraphFileStats(filePath)])
  ));
  const ob1Status = getOB1AdapterStatus();
  const ob1MirrorEnabled = shouldMirrorToOB1();
  const ob1Graph = await getMemoryGraphOb1Items(ob1Status.ready);
  const localLatest = maxMemoryGraphMtime(
    Object.values(indexStats).map(item => item.file),
    Object.values(directories),
    Object.values(wikiFiles)
  );
  const memoryLatest = maxMemoryGraphMtime(
    indexStats.memories.file,
    directories.sourceNotes,
    directories.wikiPages,
    wikiFiles.index,
    wikiFiles.log
  );
  const meetingLatest = maxMemoryGraphMtime(
    indexStats.meetings.file,
    directories.sourceMeetings,
    directories.wikiMeetings,
    directories.meetingAudio
  );
  const conversationLatest = maxMemoryGraphMtime(indexStats.conversations.file, directories.sourceConversations);
  const taskLatest = maxMemoryGraphMtime(indexStats.todos.file, indexStats.reminders.file);
  const hubFreshness = Math.max(memoryGraphFreshness(localLatest), ob1Status.ready ? 0.62 : 0.2);

  const localColor = '#24ffd2';
  const sessionColor = '#5aa7ff';
  const ob1Color = '#8c6cff';
  const taskColor = '#ffb33f';
  const logColor = '#d9f4ff';
  const recentMemories = recentMemoryGraphRecords(indexStats.memories.records, 16);
  const recentTodos = recentMemoryGraphRecords(indexStats.todos.records, 10);
  const recentReminders = recentMemoryGraphRecords(indexStats.reminders.records, 10);
  const recentConversations = recentMemoryGraphRecords(indexStats.conversations.records, 14);
  const recentMeetings = recentMemoryGraphRecords(indexStats.meetings.records, 10);
  const recentBriefings = recentMemoryGraphRecords(indexStats.morningBriefings.records, 6);
  const mirroredRecords = recentMemoryGraphRecords([
    ...indexStats.memories.records.map(record => ({ ...record, mirrorKind: 'memory' })),
    ...indexStats.meetings.records.map(record => ({ ...record, mirrorKind: 'meeting' })),
    ...indexStats.todos.records.map(record => ({ ...record, mirrorKind: 'todo' })),
    ...indexStats.reminders.records.map(record => ({ ...record, mirrorKind: 'reminder' })),
  ], 10);

  const nodes = [
    memoryGraphNode('hub', 'hub', 'JASPER Memory', '#33ffe1', hubFreshness, memoryGraphDetail([
      'Live map of Jasper memory surfaces',
      `Root: ${memoryGraphPathLabel(STORAGE_ROOT)}`,
      `Generated: ${new Date().toISOString()}`,
    ]), { weight: 1.5 }),
    memoryGraphNode('cat-local', 'category', 'Local Vault', localColor, memoryGraphFreshness(memoryLatest), memoryGraphDetail([
      'Source of truth: Markdown plus JSON in the local Jasper vault',
      'Updates on create_memory, todo/reminder changes, meetings, conversations, and memory lint/index refresh',
    ]), { weight: 1.2 }),
    memoryGraphNode('cat-session', 'category', 'Session Capture', sessionColor, memoryGraphFreshness(Math.max(meetingLatest, conversationLatest)), memoryGraphDetail([
      'Conversation and meeting artifacts saved by the live voice session and meeting recorder',
      'Meeting action items also update todos',
    ]), { weight: 1.05 }),
    memoryGraphNode('cat-ob1', 'category', 'Open Brain', ob1Color, ob1Status.ready ? 0.72 : 0.22, memoryGraphDetail([
      'Optional OB1/Open Brain remote MCP semantic memory',
      ob1Status.ready ? 'Configured' : `Not configured: ${ob1Status.missing?.join(', ') || 'credentials missing'}`,
      ob1MirrorEnabled ? 'Mirror mode enabled' : 'Mirror mode disabled until configured',
    ]), { weight: 0.95 }),
	    memoryGraphNode('memories-index', 'leaf', 'memories.json', localColor, memoryGraphFreshness(indexStats.memories.file.mtimeMs), memoryGraphDetail([
	      `${indexStats.memories.records.length} memory records`,
	      `Path: ${indexStats.memories.file.labelPath}`,
	      'Updates after create_memory links source notes, wiki pages, and related memories',
	      memoryGraphRecordTitles(indexStats.memories.records),
	    ]), {
	      weight: 0.95,
	      insights: memoryGraphRecordInsights(indexStats.memories.records, { kind: 'memory', limit: 6 }),
	    }),
    memoryGraphNode('source-notes', 'leaf', 'sources/notes', localColor, memoryGraphFreshness(directories.sourceNotes.latestMtimeMs), memoryGraphDetail([
      `${directories.sourceNotes.count} raw source notes`,
      `Path: ${directories.sourceNotes.labelPath}`,
      'Immutable source layer for saved memories',
    ]), { weight: 0.7 }),
	    memoryGraphNode('wiki-pages', 'leaf', 'memory wiki', '#34ffa8', memoryGraphFreshness(directories.wikiPages.latestMtimeMs), memoryGraphDetail([
	      `${directories.wikiPages.count} maintained wiki pages`,
	      `Path: ${directories.wikiPages.labelPath}`,
	      'Updated pages summarize, link, and organize durable facts',
	    ]), {
	      weight: 0.9,
	      insights: memoryGraphRecordInsights(indexStats.memories.records, { kind: 'wiki memory', limit: 5 }),
	    }),
    memoryGraphNode('memory-index', 'leaf', 'memory/index.md', logColor, memoryGraphFreshness(wikiFiles.index.mtimeMs), memoryGraphDetail([
      `Path: ${wikiFiles.index.labelPath}`,
      'Regenerated from current memory, todo, reminder, and meeting indexes',
    ]), { weight: 0.7 }),
    memoryGraphNode('memory-log', 'leaf', 'memory/log.md', logColor, memoryGraphFreshness(wikiFiles.log.mtimeMs), memoryGraphDetail([
      `Path: ${wikiFiles.log.labelPath}`,
      'Append-only audit trail for ingests, queries, todos, reminders, meetings, and lint passes',
    ]), { weight: 0.68 }),
    memoryGraphNode('memory-schema', 'leaf', 'memory/schema.md', '#7dfbe6', memoryGraphFreshness(wikiFiles.schema.mtimeMs), memoryGraphDetail([
      `Path: ${wikiFiles.schema.labelPath}`,
      'Defines raw source, maintained wiki, index, log, and lint rules',
    ]), { weight: 0.55 }),
	    memoryGraphNode('memory-exports', 'leaf', 'Legacy exports', '#2bc9a6', 0.18, memoryGraphDetail([
	      `${directories.memoryExports.count} retained legacy Markdown files`,
	      `Path: ${directories.memoryExports.labelPath}`,
	      'Legacy copies are retained and are no longer refreshed on memory saves.',
          'New memories use sources/notes, maintained wiki pages and private recovery snapshots.',
	    ]), {
	      weight: 0.3,
	    }),
	    memoryGraphNode('todos-index', 'leaf', 'todos.json', taskColor, memoryGraphFreshness(indexStats.todos.file.mtimeMs), memoryGraphDetail([
	      `${indexStats.todos.records.length} todos`,
	      `Path: ${indexStats.todos.file.labelPath}`,
	      'Updates on add_todo, complete_todo, and saved meeting action items',
	      memoryGraphFreshness(taskLatest) > 0.7 ? 'Recently active' : '',
	    ]), {
	      weight: 0.7,
	      insights: memoryGraphRecordInsights(indexStats.todos.records, { kind: 'todo', limit: 5, snippetLength: 120 }),
	    }),
	    memoryGraphNode('reminders-index', 'leaf', 'reminders.json', '#ffcf5a', memoryGraphFreshness(indexStats.reminders.file.mtimeMs), memoryGraphDetail([
	      `${indexStats.reminders.records.length} reminders`,
	      `Path: ${indexStats.reminders.file.labelPath}`,
	      'Updates on set_reminder and complete_reminder',
	    ]), {
	      weight: 0.68,
	      insights: memoryGraphRecordInsights(indexStats.reminders.records, { kind: 'reminder', limit: 5, snippetLength: 120 }),
	    }),
	    memoryGraphNode('conversations-index', 'leaf', 'conversations.json', sessionColor, memoryGraphFreshness(indexStats.conversations.file.mtimeMs), memoryGraphDetail([
	      `${indexStats.conversations.records.length} retained conversation turns`,
	      `Path: ${indexStats.conversations.file.labelPath}`,
	      'Updates when the live session saves user and assistant messages',
	    ]), {
	      weight: 0.7,
	      insights: memoryGraphConversationInsights(indexStats.conversations.records),
	    }),
    memoryGraphNode('source-conversations', 'leaf', 'sources/conversations', '#75c5ff', memoryGraphFreshness(directories.sourceConversations.latestMtimeMs), memoryGraphDetail([
      `${directories.sourceConversations.count} daily conversation Markdown files`,
      `Path: ${directories.sourceConversations.labelPath}`,
      'Append-only daily transcript source layer',
    ]), { weight: 0.58 }),
	    memoryGraphNode('meetings-index', 'leaf', 'meetings.json', '#58b4ff', memoryGraphFreshness(indexStats.meetings.file.mtimeMs), memoryGraphDetail([
	      `${indexStats.meetings.records.length} saved meetings`,
	      `Path: ${indexStats.meetings.file.labelPath}`,
	      'Updates when the meeting recorder stops and save_meeting completes',
	      memoryGraphRecordTitles(indexStats.meetings.records),
	    ]), {
	      weight: 0.86,
	      insights: memoryGraphMeetingInsights(indexStats.meetings.records),
	    }),
    memoryGraphNode('source-meetings', 'leaf', 'sources/meetings', '#63c7ff', memoryGraphFreshness(directories.sourceMeetings.latestMtimeMs), memoryGraphDetail([
      `${directories.sourceMeetings.count} raw meeting source files`,
      `Path: ${directories.sourceMeetings.labelPath}`,
      'Raw transcript and source metadata for meetings',
    ]), { weight: 0.66 }),
	    memoryGraphNode('wiki-meetings', 'leaf', 'memory/meetings', '#7cd7ff', memoryGraphFreshness(directories.wikiMeetings.latestMtimeMs), memoryGraphDetail([
	      `${directories.wikiMeetings.count} meeting wiki summaries`,
	      `Path: ${directories.wikiMeetings.labelPath}`,
	      'Maintained meeting summaries, action items, and clean transcripts',
	    ]), {
	      weight: 0.72,
	      insights: memoryGraphMeetingInsights(indexStats.meetings.records),
	    }),
    memoryGraphNode('meeting-audio', 'leaf', 'Meetings/Audio', '#3d95ff', memoryGraphFreshness(directories.meetingAudio.latestMtimeMs), memoryGraphDetail([
      `${directories.meetingAudio.count} audio artifacts`,
      `Path: ${directories.meetingAudio.labelPath}`,
      'Audio is written when meeting recorder saves captured media',
    ]), { weight: 0.56 }),
    memoryGraphNode('morning-briefings', 'leaf', 'morning-briefings.json', '#f9df70', memoryGraphFreshness(indexStats.morningBriefings.file.mtimeMs), memoryGraphDetail([
      `${indexStats.morningBriefings.records.length} briefing cache records`,
      `Path: ${indexStats.morningBriefings.file.labelPath}`,
      'Updates when Jasper generates or caches morning briefings',
    ]), { weight: 0.56 }),
    memoryGraphNode('ob1-config', 'leaf', 'OB1 MCP config', ob1Color, ob1Status.ready ? 0.68 : 0.18, memoryGraphDetail([
      ob1Status.url ? 'OB1 MCP URL configured' : 'No OB1 URL configured',
      ob1Status.ready ? 'Remote semantic memory is available' : `Missing: ${ob1Status.missing?.join(', ') || 'credentials'}`,
    ]), { weight: 0.74 }),
    memoryGraphNode('ob1-mirror', 'leaf', 'mirrorRecordToOB1', '#a38cff', ob1MirrorEnabled ? 0.74 : 0.2, memoryGraphDetail([
      'Mirrors memory, todo, reminder, meeting, and calendar summaries after local save/complete operations',
      ob1MirrorEnabled ? 'Enabled' : 'Skipped until OB1 is configured or mirror mode allows it',
    ]), { weight: 0.72 }),
    memoryGraphNode('ob1-thoughts', 'leaf', 'Recent Open Brain thoughts', '#b9a8ff', ob1Graph.items.length ? 0.78 : 0.24, memoryGraphDetail([
      ob1Graph.status.ok ? `${ob1Graph.items.length} recent thoughts loaded from OB1` : 'Remote OB1 thought list unavailable',
      ob1Graph.status.message,
    ]), {
      weight: 0.76,
      insights: memoryGraphRecordInsights(ob1Graph.items, { kind: 'Open Brain thought', limit: 6 }),
    }),
    memoryGraphNode('ob1-search', 'leaf', 'merged search', '#b9a8ff', ob1Status.ready ? 0.7 : 0.2, memoryGraphDetail([
      'search_memories reads local memories and merges optional OB1 semantic results',
      'Local memory remains usable even when OB1 is absent',
    ]), { weight: 0.66 }),
    memoryGraphNode('ob1-capture', 'leaf', 'standalone capture', '#cdbfff', ob1Status.ready ? 0.62 : 0.18, memoryGraphDetail([
      'ob1_capture stores standalone thoughts through the remote MCP when configured',
      'No local Markdown file is written by that OB1-only capture path',
    ]), { weight: 0.58 }),
	    memoryGraphNode('ob1-family-calendar', 'leaf', 'family calendar MCP', '#e0d8ff', ob1Status.familyCalendar?.ready ? 0.62 : 0.16, memoryGraphDetail([
	      'Optional OB1 Family Calendar MCP extension',
	      ob1Status.familyCalendar?.ready ? 'Configured' : `Missing: ${ob1Status.familyCalendar?.missing?.join(', ') || 'credentials'}`,
	    ]), { weight: 0.52 }),
	  ];

  const itemNodes = [
    ...recentMemories.map((record, index) => memoryGraphItemNode('memory', 'memories-index', record, index, localColor, { kind: 'local memory', weight: 0.52 })),
    ...recentTodos.map((record, index) => memoryGraphItemNode('todo', 'todos-index', record, index, taskColor, { kind: 'todo', weight: 0.45, snippetLength: 120 })),
    ...recentReminders.map((record, index) => memoryGraphItemNode('reminder', 'reminders-index', record, index, '#ffcf5a', { kind: 'reminder', weight: 0.44, snippetLength: 120 })),
    ...recentConversations.map((record, index) => memoryGraphItemNode('conversation', 'conversations-index', {
      ...record,
      title: `${record.role || 'turn'} ${String(record.createdAt || '').slice(0, 16)}`,
      content: record.content,
      category: record.source || 'conversation',
    }, index, sessionColor, { kind: 'conversation turn', weight: 0.42, snippetLength: 140 })),
    ...recentMeetings.map((record, index) => memoryGraphItemNode('meeting', 'meetings-index', record, index, '#58b4ff', { kind: 'meeting', weight: 0.5, snippetLength: 150 })),
    ...recentBriefings.map((record, index) => memoryGraphItemNode('briefing', 'morning-briefings', {
      ...record,
      title: record.title || record.date || `Briefing ${index + 1}`,
      content: record.briefingText || record.summary || JSON.stringify(record).slice(0, 320),
      category: 'briefing',
    }, index, '#f9df70', { kind: 'morning briefing', weight: 0.42, snippetLength: 140 })),
    ...ob1Graph.items.map((record, index) => memoryGraphItemNode('ob1-thought', 'ob1-thoughts', record, index, '#b9a8ff', { kind: 'Open Brain thought', weight: 0.5, snippetLength: 160 })),
    ...mirroredRecords.map((record, index) => memoryGraphItemNode('ob1-mirror-item', 'ob1-mirror', {
      ...record,
      title: record.title || record.summary || `${record.mirrorKind || 'record'} mirrored to OB1`,
      content: record.content || record.summary || record.notes || `${record.mirrorKind || 'record'} is eligible for OB1 mirroring from Jasper local memory.`,
      category: `mirrored ${record.mirrorKind || 'record'}`,
    }, index, '#a38cff', { kind: 'OB1 mirror candidate', weight: 0.42, snippetLength: 130 })),
  ];
  nodes.push(...itemNodes);

  const edges = [
    memoryGraphEdge('hub', 'cat-local', localColor),
    memoryGraphEdge('hub', 'cat-session', sessionColor),
    memoryGraphEdge('hub', 'cat-ob1', ob1Color),
    memoryGraphEdge('cat-local', 'memories-index', localColor),
    memoryGraphEdge('cat-local', 'source-notes', localColor),
    memoryGraphEdge('cat-local', 'wiki-pages', '#34ffa8'),
    memoryGraphEdge('cat-local', 'memory-index', logColor),
    memoryGraphEdge('cat-local', 'memory-log', logColor),
    memoryGraphEdge('cat-local', 'memory-schema', '#7dfbe6'),
    memoryGraphEdge('cat-local', 'memory-exports', '#2bc9a6'),
    memoryGraphEdge('cat-local', 'todos-index', taskColor),
    memoryGraphEdge('cat-local', 'reminders-index', '#ffcf5a'),
    memoryGraphEdge('cat-local', 'morning-briefings', '#f9df70'),
    memoryGraphEdge('memories-index', 'source-notes', localColor),
    memoryGraphEdge('memories-index', 'wiki-pages', '#34ffa8'),
    memoryGraphEdge('wiki-pages', 'memory-index', logColor),
    memoryGraphEdge('wiki-pages', 'memory-log', logColor),
    memoryGraphEdge('todos-index', 'memory-index', taskColor),
    memoryGraphEdge('reminders-index', 'memory-index', '#ffcf5a'),
    memoryGraphEdge('cat-session', 'conversations-index', sessionColor),
    memoryGraphEdge('cat-session', 'source-conversations', '#75c5ff'),
    memoryGraphEdge('cat-session', 'meetings-index', '#58b4ff'),
    memoryGraphEdge('cat-session', 'source-meetings', '#63c7ff'),
    memoryGraphEdge('cat-session', 'wiki-meetings', '#7cd7ff'),
    memoryGraphEdge('cat-session', 'meeting-audio', '#3d95ff'),
    memoryGraphEdge('conversations-index', 'source-conversations', '#75c5ff'),
    memoryGraphEdge('meetings-index', 'source-meetings', '#63c7ff'),
    memoryGraphEdge('meetings-index', 'wiki-meetings', '#7cd7ff'),
    memoryGraphEdge('meetings-index', 'meeting-audio', '#3d95ff'),
    memoryGraphEdge('meetings-index', 'todos-index', taskColor),
    memoryGraphEdge('cat-ob1', 'ob1-config', ob1Color),
    memoryGraphEdge('cat-ob1', 'ob1-mirror', '#a38cff'),
    memoryGraphEdge('cat-ob1', 'ob1-thoughts', '#b9a8ff'),
    memoryGraphEdge('cat-ob1', 'ob1-search', '#b9a8ff'),
    memoryGraphEdge('cat-ob1', 'ob1-capture', '#cdbfff'),
    memoryGraphEdge('cat-ob1', 'ob1-family-calendar', '#e0d8ff'),
    memoryGraphEdge('memories-index', 'ob1-mirror', '#a38cff'),
    memoryGraphEdge('meetings-index', 'ob1-mirror', '#a38cff'),
    memoryGraphEdge('todos-index', 'ob1-mirror', '#a38cff'),
    memoryGraphEdge('reminders-index', 'ob1-mirror', '#a38cff'),
    memoryGraphEdge('ob1-search', 'memories-index', '#b9a8ff'),
    ...itemNodes.map(node => memoryGraphEdge(node.parentId, node.id, node.color)),
  ];

  return {
    ok: true,
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    storageRoot: STORAGE_ROOT,
    nodeCount: nodes.length,
    edgeCount: edges.length,
    memoryTypes: [
      {
        id: 'local-vault',
        label: 'Local Obsidian/JSON vault',
        sourceOfTruth: true,
        files: [
          memoryGraphPathLabel(INDEX_FILES.memories),
          memoryGraphPathLabel(MEMORY_WIKI_FILES.index),
          memoryGraphPathLabel(MEMORY_WIKI_FILES.log),
          memoryGraphPathLabel(SOURCES_DIR),
        ],
      },
      {
        id: 'open-brain',
        label: 'OB1/Open Brain remote MCP',
        sourceOfTruth: false,
        configured: ob1Status.ready,
      },
      ...(await memoryConnectors.listConnectors().catch(() => []))
        .filter(connector => !connector.builtIn)
        .map(connector => ({
          id: connector.id,
          label: `${connector.name} (external MCP memory, ${connector.syncMode})`,
          sourceOfTruth: false,
          configured: Boolean(connector.configured && connector.enabled),
        })),
    ],
    nodes,
    edges,
  };
}

async function writeIndex(name, records) {
  await ensureStorage();
  await atomicWriteFile(INDEX_FILES[name], JSON.stringify(records, null, 2));
}

async function writeMarkdown(relativePath, frontmatter, body) {
  await ensureStorage();
  const fullPath = path.join(STORAGE_ROOT, relativePath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await atomicWriteFile(fullPath, `${markdownFrontmatter(frontmatter)}${body.trim()}\n`);
  return fullPath;
}

async function writeMarkdownAbsolute(fullPath, frontmatter, body) {
  await ensureStorage();
  await atomicWriteFile(fullPath, `${markdownFrontmatter(frontmatter)}${body.trim()}\n`);
  return fullPath;
}

async function appendMarkdownAbsolute(fullPath, body) {
  return storageTransactions.run(`markdown:${fullPath}`, async () => {
    await ensureStorage();
    if (await isDatalessFile(fullPath)) {
      throw new Error(`Cannot append ${fullPath} because it is a dataless iCloud file. Download it locally and try again.`);
    }
    const existing = await pathExists(fullPath) ? await fs.readFile(fullPath, 'utf8') : '';
    const separator = existing && !existing.endsWith('\n') ? '\n' : '';
    await atomicWriteFile(fullPath, `${existing}${separator}${body.trimEnd()}\n`);
    return fullPath;
  });
}

function wikilinkFromPath(filePath) {
  const relative = path.relative(STORAGE_ROOT, filePath).replace(/\\/g, '/').replace(/\.md$/, '');
  return `[[${relative}]]`;
}

function wikiAreaForCategory(category) {
  const normalized = slugify(category || 'general');
  if (['person', 'people', 'contact', 'contacts'].includes(normalized)) return path.join(MEMORY_WIKI_DIR, 'people');
  if (['project', 'projects'].includes(normalized)) return path.join(MEMORY_WIKI_DIR, 'projects');
  if (['decision', 'decisions'].includes(normalized)) return path.join(MEMORY_WIKI_DIR, 'decisions');
  if (['insight', 'insights', 'learning', 'learnings'].includes(normalized)) return path.join(MEMORY_WIKI_DIR, 'insights');
  return path.join(MEMORY_WIKI_DIR, 'context', normalized);
}

const MEMORY_STOP_WORDS = new Set([
  'about', 'after', 'again', 'also', 'because', 'been', 'being', 'could', 'from', 'have',
  'into', 'jasper', 'memory', 'more', 'need', 'needs', 'only', 'should', 'that', 'their',
  'them', 'then', 'there', 'these', 'this', 'todo', 'user', 'using', 'want', 'wants',
  'when', 'where', 'which', 'with', 'would', 'your',
]);

function normalizeTags(value) {
  const raw = Array.isArray(value)
    ? value
    : String(value || '').split(/[,#]/);
  const tags = raw
    .map(tag => String(tag || '').trim())
    .filter(Boolean)
    .map(tag => tag.replace(/^#/, ''));
  return [...new Set(tags)];
}

function normalizeRelatedMemoryHints(value) {
  const raw = Array.isArray(value)
    ? value
    : String(value || '').split(/[,;\n]/);
  return raw.map(item => String(item || '').trim()).filter(Boolean);
}

function memorySearchText(record) {
  return [
    record?.title,
    record?.content,
    record?.category,
    Array.isArray(record?.tags) ? record.tags.join(' ') : '',
    Array.isArray(record?.relatedMemories) ? record.relatedMemories.map(item => item?.title || item?.id || '').join(' ') : '',
  ].filter(Boolean).join(' ').toLowerCase();
}

function memorySearchTokens(value) {
  return new Set(
    String(value || '')
      .split(/[^a-z0-9]+/i)
      .map(token => token.trim().toLowerCase())
      .filter(token => token.length >= 3 && !MEMORY_STOP_WORDS.has(token))
      .slice(0, 120)
  );
}

function tokenizeMemoryRecord(record) {
  return memorySearchTokens(memorySearchText(record));
}

function memoryTokenVariants(token) {
  const variants = new Set([token]);
  if (token.length > 3 && token.endsWith('s')) variants.add(token.slice(0, -1));
  if (token.length > 3 && !token.endsWith('s')) variants.add(`${token}s`);
  return variants;
}

function memorySearchScore(record, query) {
  const normalizedQuery = String(query || '').trim().toLowerCase();
  if (!normalizedQuery) return 1;

  const haystack = memorySearchText(record);
  const recordTokens = tokenizeMemoryRecord(record);
  const queryTokens = [...memorySearchTokens(normalizedQuery)];
  if (queryTokens.length === 0) return haystack.includes(normalizedQuery) ? 100 : 0;

  let score = haystack.includes(normalizedQuery) ? 100 : 0;
  for (const token of queryTokens) {
    const variants = memoryTokenVariants(token);
    if ([...variants].some(variant => recordTokens.has(variant))) {
      score += 12;
    } else if ([...variants].some(variant => haystack.includes(variant))) {
      score += 4;
    }
  }

  if (score > 0) {
    score += Math.min(Number(record?.importance || 0), 10);
    if (String(record?.category || '') === 'personal') score += 2;
  }
  return score;
}

function relatedMemoryScore(record, existingRecord, explicitHints = []) {
  if (!existingRecord || record.id === existingRecord.id) return 0;

  const existingText = memorySearchText(existingRecord);
  const existingSlug = slugify(existingRecord.title || existingRecord.id || '');
  const explicit = explicitHints.some(hint => {
    const normalizedHint = String(hint || '').toLowerCase();
    return normalizedHint === String(existingRecord.id || '').toLowerCase()
      || normalizedHint === String(existingRecord.title || '').toLowerCase()
      || normalizedHint === existingSlug
      || existingText.includes(normalizedHint);
  });

  let score = explicit ? 100 : 0;
  if (record.category && existingRecord.category && record.category === existingRecord.category) score += 8;

  const tags = new Set(normalizeTags(record.tags).map(tag => tag.toLowerCase()));
  const existingTags = new Set(normalizeTags(existingRecord.tags).map(tag => tag.toLowerCase()));
  for (const tag of tags) {
    if (existingTags.has(tag)) score += 12;
  }

  const tokens = tokenizeMemoryRecord(record);
  const existingTokens = tokenizeMemoryRecord(existingRecord);
  let sharedTokens = 0;
  for (const token of tokens) {
    if (existingTokens.has(token)) sharedTokens += 1;
  }
  score += Math.min(sharedTokens, 10);

  if (existingText.includes(String(record.title || '').toLowerCase()) || memorySearchText(record).includes(String(existingRecord.title || '').toLowerCase())) {
    score += 5;
  }

  return score;
}

function findRelatedMemories(record, records, args = {}, limit = 6) {
  const explicitHints = [
    ...normalizeRelatedMemoryHints(args.related),
    ...normalizeRelatedMemoryHints(args.relatedMemories),
    ...normalizeRelatedMemoryHints(args.links),
  ];

  return records
    .filter(isActiveRecord)
    .map(existingRecord => ({ record: existingRecord, score: relatedMemoryScore(record, existingRecord, explicitHints) }))
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score || Number(b.record.importance || 0) - Number(a.record.importance || 0))
    .slice(0, limit)
    .map(item => item.record);
}

function relatedMemorySummary(record) {
  return {
    id: record.id,
    title: record.title,
    category: record.category || 'general',
    importance: record.importance || 5,
    path: record.path || '',
  };
}

function relatedMemoryLines(records) {
  records = Array.isArray(records) ? records.filter(record => record && typeof record === 'object') : [];
  if (!records.length) return '- None yet.';
  return records.map(record => `- ${record.path ? wikilinkFromPath(record.path) : record.title} — ${record.category || 'general'}, importance ${record.importance || 5}${record.note ? ` — ${record.note}` : ''}`).join('\n');
}

function memoryEntryBody(record, sourcePath, relatedRecords) {
  const tags = normalizeTags(record.tags);
  return `## Memory ${record.createdAt}

${record.content}

- Source: ${sourcePath ? wikilinkFromPath(sourcePath) : 'No source recorded.'}
- Category: ${record.category}
- Importance: ${record.importance}
- Tags: ${tags.length ? tags.map(tag => `#${slugify(tag)}`).join(' ') : 'None'}

### Connections
${relatedMemoryLines(relatedRecords)}
`;
}

async function initializeMemoryWiki() {
  return storageTransactions.run('wiki:init', async () => {
    await ensureStorage();

    const defaults = [
      [
        MEMORY_WIKI_FILES.schema,
        `# JASPER Memory Wiki Schema

This vault follows the LLM Wiki pattern: raw sources are immutable, the wiki is maintained Markdown, and this schema defines how JASPER should write memory.

## Layers
- \`sources/\` contains immutable raw inputs such as notes, conversations, and meeting transcripts.
- \`memory/\` contains maintained wiki pages that summarize, link, and update what matters.
- \`memory/index.md\` is the navigation surface JASPER should read first.
- \`memory/log.md\` is an append-only audit trail.

## Rules
- Prefer updating an existing wiki page over creating duplicate pages.
- Keep source links in frontmatter and body text.
- Use wikilinks for related pages.
- Preserve uncertainty. Do not turn guesses into facts.
- Important facts should live in \`memory/context/\`, \`memory/people/\`, \`memory/projects/\`, \`memory/decisions/\`, or \`memory/insights/\`.
- Raw sources should not be edited after creation.

## Operations
- Ingest: save raw source, update or create wiki pages, update index, append log.
- Query: read index first, then relevant pages and sources.
- Lint: check missing source links, orphan pages, stale claims, duplicate memories, and natural-language dates.
`,
      ],
      [
        MEMORY_WIKI_FILES.index,
        `# JASPER Memory Index

This index is regenerated by the local agent from the current memory cache.

## Core Files
- [[memory/schema]]
- [[memory/working-context]]
- [[memory/glossary]]
- [[memory/log]]
`,
      ],
      [
        MEMORY_WIKI_FILES.log,
        `# JASPER Memory Log

Append-only record of memory ingests, queries, todo/reminder changes, meetings, and maintenance passes.
`,
      ],
      [
        MEMORY_WIKI_FILES.glossary,
        `# Glossary

Add recurring terms, aliases, acronyms, and project-specific vocabulary here.
`,
      ],
      [
        MEMORY_WIKI_FILES.workingContext,
        `# Working Context

## Current Focus
- JASPER is an interactive voice-first local AI command assistant with wake listening, conversational voice, calendar, reminders, todos, meetings, vision, generated app workflows, local Mac actions, and Obsidian-backed memory.

## Memory Loading Order
1. Read [[memory/index]].
2. Read this working context.
3. Load relevant project, person, decision, or context pages.
4. Check [[memory/log]] for recent changes if recency matters.
`,
      ],
    ];

    for (const [filePath, body] of defaults) {
      if (!(await pathExists(filePath))) {
        await atomicWriteFile(filePath, body.trim() + '\n');
      }
    }
  });
}

async function appendMemoryLog(kind, title, details = '') {
  const now = new Date().toISOString();
  await initializeMemoryWiki();
  await appendMarkdownAbsolute(
    MEMORY_WIKI_FILES.log,
    `\n## [${now}] ${kind} | ${title}\n${details ? `\n${details}\n` : ''}`
  );
}

async function runMemoryPostWriteMaintenance(kind, title, details = '') {
  const warnings = [];

  try {
    await appendMemoryLog(kind, title, details);
  } catch (error) {
    warnings.push(`Memory log append failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  try {
    await refreshMemoryWikiIndex();
  } catch (error) {
    warnings.push(`Memory wiki refresh failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  return warnings;
}

async function refreshMemoryWikiIndex() {
  return storageTransactions.run('wiki:index', async () => {
    await initializeMemoryWiki();
    const [memories, todos, reminders, meetings] = await Promise.all([
      readIndex('memories'),
      readIndex('todos'),
      readIndex('reminders'),
      readIndex('meetings'),
    ]);

    const memoryLines = memories
      .filter(isActiveRecord)
      .sort((a, b) => Number(b.importance || 0) - Number(a.importance || 0))
      .map(record => {
        const related = Array.isArray(record.relatedMemories) && record.relatedMemories.length
          ? `, related: ${record.relatedMemories.map(item => item.path ? wikilinkFromPath(item.path) : item.title).join(', ')}`
          : '';
        return `- ${record.path ? wikilinkFromPath(record.path) : record.title} — ${record.category || 'general'}, importance ${record.importance || 5}, source: ${record.source || 'jasper'}${related}`;
      });
    const todoLines = todos
      .filter(isActiveRecord)
      .filter(record => record.status !== 'complete')
      .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0))
      .map(record => `- [ ] ${record.title} — P${record.priority || 3}${record.dueDate ? `, due ${record.dueDate}` : ''}, source: ${record.source || 'jasper'}`);
    const reminderLines = reminders
      .filter(record => record.status === 'open')
      .map(record => `- [ ] ${record.title}${record.dueDate ? ` — due ${record.dueDate}` : ''}, source: ${record.source || 'jasper'}`);
    const meetingLines = meetings
      .filter(isActiveRecord)
      .slice(-20)
      .reverse()
      .map(record => `- ${record.path ? wikilinkFromPath(record.path) : record.title} — ${record.createdAt || ''}`);

    const body = `# JASPER Memory Index

Generated: ${new Date().toISOString()}

## Core Files
- [[memory/schema]]
- [[memory/working-context]]
- [[memory/glossary]]
- [[memory/log]]

## Memories
${memoryLines.join('\n') || '- No explicit memories yet.'}

## Open Todos
${todoLines.join('\n') || '- No open todos.'}

## Open Reminders
${reminderLines.join('\n') || '- No open reminders.'}

## Recent Meetings
${meetingLines.join('\n') || '- No meetings saved yet.'}

## Wiki Areas
- [[memory/context]]
- [[memory/people]]
- [[memory/projects]]
- [[memory/decisions]]
- [[memory/insights]]
- [[memory/meetings]]
`;

    await atomicWriteFile(MEMORY_WIKI_FILES.index, body);
  });
}

async function writeReminderMarkdown(record) {
  return writeMarkdown(
    path.join('Reminders', `${record.id}-${slugify(record.title)}.md`),
    record,
    `# ${record.title}\n\n- Due: ${record.dueDate || 'Unscheduled'}\n- Status: ${record.status}\n- Source: ${record.source}\n- Notified: ${record.firedAt || 'No'}\n\n${record.notes || ''}\n`
  );
}

async function sendReminderNotification(record) {
  const note = record.notes ? `\n${record.notes}` : '';
  const message = `${record.title}${note}`;
  const script = `display notification "${escapeAppleScriptString(message)}" with title "JASPER Reminder" subtitle "${escapeAppleScriptString(record.dueDate || 'Due now')}"`;
  await execFileAsync('osascript', ['-e', script]);
}

async function queueReminderVoiceNotification(record) {
  const due = record.dueDate ? ` Due ${record.dueDate}.` : '';
  const note = record.notes ? ` ${record.notes}` : '';
  return notificationCenter.queueNotification({
    type: 'reminder.due',
    source: 'reminder',
    title: record.title || 'Reminder',
    message: `${record.title || 'Reminder'}${due}${note}`.trim(),
    spokenText: `Reminder: ${record.title || 'you have something due'}.${due}${note}`.trim(),
    priority: 'time_sensitive',
    dedupeKey: `reminder:${record.id || record.title}:${record.dueDate || ''}:due`,
    metadata: {
      reminderId: record.id || '',
      title: record.title || '',
      dueDate: record.dueDate || '',
      source: record.source || '',
    },
  });
}

async function checkDueReminders() {
  return withIndexTransaction('reminders', () => reminderDelivery.checkDue());
}

async function scanAppDirectory(root, depth = 0, apps = []) {
  if (depth > 3 || !(await pathExists(root))) return apps;

  let entries = [];
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return apps;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const fullPath = path.join(root, entry.name);

    if (entry.name.endsWith('.app')) {
      const name = entry.name.replace(/\.app$/i, '');
      apps.push({
        name,
        path: fullPath,
        normalized: normalizeAppLookup(name),
      });
      continue;
    }

    if (depth < 3) {
      await scanAppDirectory(fullPath, depth + 1, apps);
    }
  }

  return apps;
}

async function getInstalledApps() {
  const now = Date.now();
  if (installedAppsCache.apps.length && now - installedAppsCache.loadedAt < INSTALLED_APPS_CACHE_MS) {
    return installedAppsCache.apps;
  }

  const appsByPath = new Map();
  for (const root of appSearchRoots.map(expandHome)) {
    const apps = await scanAppDirectory(root);
    for (const app of apps) {
      if (!appsByPath.has(app.path)) appsByPath.set(app.path, app);
    }
  }

  installedAppsCache.apps = [...appsByPath.values()].sort((a, b) => a.name.localeCompare(b.name));
  installedAppsCache.loadedAt = now;
  return installedAppsCache.apps;
}

async function findInstalledApp(requestedName) {
  const normalized = normalizeAppLookup(requestedName);
  if (!normalized) {
    return { ok: false, message: 'No app name was provided.' };
  }

  const apps = await getInstalledApps();
  const exact = apps.filter(app => app.normalized === normalized);
  if (exact.length === 1) return { ok: true, app: exact[0] };

  const startsWith = apps.filter(app => app.normalized.startsWith(normalized));
  if (startsWith.length === 1) return { ok: true, app: startsWith[0] };

  const contains = apps.filter(app => app.normalized.includes(normalized));
  if (contains.length === 1) return { ok: true, app: contains[0] };

  const matches = (exact.length ? exact : startsWith.length ? startsWith : contains)
    .slice(0, 8)
    .map(app => ({ name: app.name, path: app.path }));

  if (matches.length > 1) {
    return {
      ok: false,
      message: `Multiple installed apps matched "${requestedName}": ${matches.map(app => app.name).join(', ')}. Please be more specific.`,
      matches,
    };
  }

  return {
    ok: false,
    message: `No installed app matched "${requestedName}".`,
    matches: apps.slice(0, 20).map(app => ({ name: app.name, path: app.path })),
  };
}

async function openApp(args) {
  const rawRequested = String(args.appName || args.name || '').trim();
  const requested = normalizeName(rawRequested);
  const mappedAppName = appMap[requested] || Object.entries(appMap).find(([key]) => requested.includes(key))?.[1];

  if (mappedAppName === 'Wave') {
    const wave = await openWaveAppByName(rawRequested);
    if (wave) return wave;
  } else if (mappedAppName) {
    await execFileAsync('open', ['-a', mappedAppName]);
    return { ok: true, message: `Opened ${mappedAppName}.` };
  }

  const installedApp = await findInstalledApp(rawRequested);
  if (!installedApp.ok) {
    return {
      ok: false,
      message: installedApp.message,
      allowedApps: Object.keys(appMap),
      matches: installedApp.matches || [],
    };
  }

  await execFileAsync('open', [installedApp.app.path]);
  return { ok: true, message: `Opened ${installedApp.app.name}.`, app: installedApp.app };
}

async function openUrl(args) {
  const rawUrl = String(args.url || '').trim();
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    // Bare hostnames like "google.com" are common model output; answer with
    // the policy message instead of throwing an opaque Invalid URL 500.
    return { ok: false, message: 'Only full http and https URLs are allowed (for example https://google.com).' };
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    return { ok: false, message: 'Only http and https URLs are allowed.' };
  }

  await execFileAsync('open', [url.toString()]);
  return { ok: true, message: `Opened ${url.toString()}.` };
}

function generatedProjectId(value) {
  return slugify(value || 'jasper-app').replace(/^-+|-+$/g, '').slice(0, 48) || 'jasper-app';
}

function generatedProjectRoot(projectName) {
  const id = generatedProjectId(projectName);
  const root = path.join(GENERATED_APPS_DIR, id);
  if (!isSafeProjectPath(GENERATED_APPS_DIR, root)) {
    throw new Error('Generated project path is outside the generated-apps sandbox.');
  }
  return { id, root };
}

async function availableGeneratedProjectRoot(projectName) {
  const baseId = generatedProjectId(projectName);
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const id = attempt === 1 ? baseId : generatedProjectId(`${baseId}-${attempt}`);
    const root = path.join(GENERATED_APPS_DIR, id);
    if (!isSafeProjectPath(GENERATED_APPS_DIR, root)) {
      throw new Error('Generated project path is outside the generated-apps sandbox.');
    }
    if (!await pathExists(root)) return { id, root, reusedName: attempt > 1 };
  }
  throw new Error(`Could not find an available generated project id for "${baseId}".`);
}

function validateGeneratedRelativePath(value) {
  const relativePath = String(value || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!relativePath || relativePath.includes('..') || path.isAbsolute(relativePath)) {
    throw new Error('Generated project file paths must be relative sandbox paths.');
  }
  const parts = relativePath.split('/').filter(Boolean);
  if (!parts.length || parts.some(part => part.startsWith('.') || ['node_modules', 'dist', '.git', '.jasper-autonomy'].includes(part))) {
    throw new Error(`Generated project file path is blocked: ${relativePath}`);
  }
  const fileName = parts[parts.length - 1];
  if (fileName === 'package-lock.json' || fileName.startsWith('.env')) {
    throw new Error(`Generated project file is blocked: ${relativePath}`);
  }
  return parts.join('/');
}

function normalizeGeneratedFiles(args = {}) {
  const files = Array.isArray(args.files) ? args.files : [];
  if (!files.length && args.indexHtml) {
    files.push({ path: 'index.html', content: String(args.indexHtml) });
  }
  if (!files.length) {
    throw new Error('At least one generated project file is required.');
  }
  if (files.length > 40) {
    throw new Error('Generated projects are limited to 40 files per request.');
  }

  let totalBytes = 0;
  return files.map(file => {
    const relativePath = validateGeneratedRelativePath(file.path || file.filename || file.name);
    const content = String(file.content ?? '');
    totalBytes += Buffer.byteLength(content, 'utf8');
    if (totalBytes > 1_000_000) {
      throw new Error('Generated project content is limited to 1MB per request.');
    }
    return { relativePath, content };
  });
}

async function createCodeProject(args = {}) {
  const title = String(args.projectName || args.name || args.title || 'Jasper App').trim();
  const { id, root } = generatedProjectRoot(title);
  const overwrite = args.overwrite === true;
  const files = normalizeGeneratedFiles(args);

  if (await pathExists(root) && !overwrite) {
    return {
      ok: false,
      message: `Generated project "${id}" already exists. Set overwrite true only if you want to replace files in that sandbox.`,
      projectId: id,
      path: root,
    };
  }

  await fs.mkdir(root, { recursive: true });
  for (const file of files) {
    const fullPath = path.join(root, file.relativePath);
    if (!isSafeProjectPath(root, fullPath)) {
      throw new Error(`Generated file path escaped the project sandbox: ${file.relativePath}`);
    }
    await atomicWriteFile(fullPath, file.content);
  }

  const manifest = {
    id,
    title,
    description: String(args.description || '').trim(),
    type: String(args.projectType || 'static-app').trim(),
    files: files.map(file => file.relativePath),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteFile(path.join(root, 'jasper-project.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    ok: true,
    message: `Created generated project "${title}" with ${files.length} file${files.length === 1 ? '' : 's'}.`,
    projectId: id,
    title,
    path: root,
    files: manifest.files,
  };
}

async function listGeneratedProjectFiles(root, base = root) {
  const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(base, entry.name);
    const relativePath = path.relative(root, fullPath).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (['.git', 'node_modules', 'dist', '.jasper-autonomy'].includes(entry.name)) {
        throw new Error(`Code generator created a blocked directory: ${relativePath}`);
      }
      files.push(...await listGeneratedProjectFiles(root, fullPath));
      continue;
    }
    validateGeneratedRelativePath(relativePath);
    files.push(relativePath);
  }
  return files.sort();
}

function classifyGeneratedProjectRequest(request, explicitType = '') {
  const text = `${explicitType} ${request}`.toLowerCase();
  const isGame = /\b(game|tetris|snake|pong|breakout|chess|checkers|sudoku|wordle|platformer|shooter|puzzle|arcade)\b/.test(text);
  const isTool = /\b(calculator|converter|planner|tracker|timer|dashboard|form|editor|builder|generator|tool|utility)\b/.test(text);
  const isWebsite = /\b(site|website|landing page|portfolio|homepage|page)\b/.test(text);
  return { isGame, isTool, isWebsite };
}

function buildAgentCodeProjectPrompt({ request, title, projectType, generatorLabel }) {
  const classification = classifyGeneratedProjectRequest(request, projectType);
  const projectKind = classification.isGame
    ? 'game'
    : classification.isTool
      ? 'tool'
      : classification.isWebsite
        ? 'website'
        : 'static app';

  const gameRules = classification.isGame
    ? `
Game-quality requirements:
- If the request names a known game, implement the normal expected rules, controls, scoring, win/loss states, and player flow for that game.
- For Tetris specifically: use a 10x20 board, all seven standard tetrominoes, gravity, collision, rotation, line clearing, score/level progression, next piece preview, pause/restart, and clear game-over behavior.
- The game must feel playable: responsive keyboard controls, clear visual feedback, no broken rotations, no impossible movement, no layout shift during play, and stable frame timing.
- Include on-screen controls/help without crowding the play area, and support mobile/touch controls when reasonable.
- Verify mentally against the expected player experience before finishing: the user should want to play it, not just see a code demo.
`
    : '';

  return `Build a polished dependency-free static ${projectKind} in the current directory only.

User request:
${request}

Quality bar:
- Use any relevant ${generatorLabel} instructions, skills, or local guidance available in your environment before and during implementation. For interface work, prioritize UI/UX, frontend design, accessibility, polish, and testing-oriented guidance.
- Treat this as a real usable product, not a minimal demo. The first screen must be the actual experience the user asked for.
- Design the layout, controls, copy, spacing, colors, typography, empty states, error states, and interaction feedback deliberately.
- Make the result responsive on desktop and mobile. Text must not overlap, overflow controls, or become unreadable.
- Prefer familiar controls: buttons for commands, sliders/inputs for numbers, visible status indicators, and clear keyboard/touch affordances where relevant.
- Add enough state handling that the app can be used repeatedly without refreshing the browser.
- Avoid generic placeholder UI, fake non-working controls, decorative-only sections, and marketing copy unless the user asked for a landing page.
${gameRules}
Technical rules:
- Create or edit only files in the current directory.
- Prefer index.html, styles.css, and app.js unless a different simple static structure is clearly better.
- Do not create .env files, .git, node_modules, dist, package-lock.json, shell scripts, binary files, or hidden files.
- Do not run shell commands or install packages.
- Make the result usable by opening index.html in a static server.
- Keep assets inline or use local CSS/JS files you create.
- Before finishing, inspect your own code for syntax errors, missing event handlers, inaccessible controls, broken game loops, and obvious UX flaws.
- When done, briefly summarize the files created and the quality checks you applied.

Project title: ${title}
Project type: ${projectType || projectKind}`;
}

function agentProjectRunnerConfig(agent, args = {}) {
  if (agent === 'claude') {
    return {
      agent,
      label: 'Claude Code',
      defaultTitle: 'Claude Code App',
      defaultProjectType: 'claude-code-static-app',
      generator: 'claude-code',
      timeoutMs: Number(process.env.JASPER_CLAUDE_CODE_TIMEOUT_MS || 300000),
    };
  }
  return {
    agent: 'codex',
    label: 'Codex',
    defaultTitle: 'Codex App',
    defaultProjectType: 'codex-static-app',
    generator: 'codex',
    timeoutMs: Number(process.env.JASPER_CODEX_TIMEOUT_MS || process.env.JASPER_CLAUDE_CODE_TIMEOUT_MS || 300000),
    model: String(argsCodexModelFallback(args) || '').trim(),
  };
}

function argsCodexModelFallback(args = {}) {
  const explicitModel = String(args.model || '').trim();
  if (explicitModel) return explicitModel;
  return process.env.JASPER_CODEX_MODEL || process.env.JASPER_CODEX_CLI_MODEL || codexCliCompatibleModelFallback();
}

function codexCliCompatibleModelFallback() {
  return String(process.env.JASPER_CODEX_COMPAT_MODEL || process.env.JASPER_CODEX_FALLBACK_MODEL || 'gpt-5.2').trim() || 'gpt-5.2';
}

function codexReasoningEffortFallback(args = {}) {
  const requested = String(args.reasoningEffort || args.reasoning_effort || process.env.JASPER_CODEX_REASONING_EFFORT || 'high').trim().toLowerCase();
  if (['minimal', 'low', 'medium', 'high'].includes(requested)) return requested;
  if (requested === 'xhigh') return 'high';
  return 'high';
}

function codexOutputRequiresNewerCli(output = '') {
  return /requires a newer version of Codex/i.test(String(output || ''));
}

function combineCodexFallbackOutput(firstModel, fallbackModel, firstOutput, fallbackOutput) {
  const first = String(firstOutput || '').trim();
  const fallback = String(fallbackOutput || '').trim();
  return [
    `Codex model "${firstModel}" required a newer Codex CLI, so Jasper retried with "${fallbackModel}".`,
    first ? `First attempt output:\n${first}` : '',
    fallback ? `Fallback attempt output:\n${fallback}` : '',
  ].filter(Boolean).join('\n\n');
}

async function runCodexProjectCommand({ root, prompt, model, reasoningEffort, timeoutMs }) {
  try {
    const { stdout, stderr } = await execFileAsync('codex', [
      'exec',
      '-c',
      `model_reasoning_effort="${reasoningEffort}"`,
      '--full-auto',
      '--skip-git-repo-check',
      '-C',
      root,
      '-m',
      model,
      prompt,
    ], {
      cwd: root,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024 * 4,
      env: withEnvKeys(['OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_HOME']),
    });
    return { output: `${stdout || ''}${stderr || ''}`.trim(), error: null };
  } catch (error) {
    return {
      output: `${error?.stdout || ''}${error?.stderr || ''}${error?.message ? `\n${error.message}` : ''}`.trim(),
      error,
    };
  }
}

async function runCodeProjectWithAgent(args = {}, agent = 'codex') {
  const config = agentProjectRunnerConfig(agent, args);
  const title = String(args.projectName || args.name || args.title || config.defaultTitle).trim();
  const request = String(args.request || args.prompt || args.description || '').trim();
  if (!request) {
    return { ok: false, message: `${config.label} project request is required.` };
  }

  let { id, root } = generatedProjectRoot(title);
  const overwrite = args.overwrite === true;
  const modifyExisting = args.modifyExisting === true;
  let usedUniqueProjectId = false;
  if (await pathExists(root) && !overwrite && !modifyExisting) {
    const available = await availableGeneratedProjectRoot(title);
    id = available.id;
    root = available.root;
    usedUniqueProjectId = available.reusedName;
  }

  if (overwrite && await pathExists(root)) {
    await fs.rm(root, { recursive: true, force: true });
  }
  await fs.mkdir(root, { recursive: true });

  const projectType = String(args.projectType || config.defaultProjectType).trim();
  const prompt = buildAgentCodeProjectPrompt({
    request,
    title,
    projectType,
    generatorLabel: config.label,
  });

  let output = '';
  let agentError = null;
  let effectiveModel = config.model || '';
  try {
    if (config.agent === 'claude') {
      output = await execFileAsync('claude', [
        '-p',
        '--permission-mode',
        'acceptEdits',
        '--allowedTools',
        'Read,Write,Edit,MultiEdit,LS,Glob,Grep',
        '--disallowedTools',
        'Bash',
        '--max-budget-usd',
        String(process.env.JASPER_CLAUDE_CODE_MAX_BUDGET_USD || '1.50'),
        prompt,
      ], {
        cwd: root,
        timeout: config.timeoutMs,
        maxBuffer: 1024 * 1024 * 4,
        env: withEnvKeys(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME']),
      }).then(({ stdout, stderr }) => `${stdout || ''}${stderr || ''}`.trim());
    } else {
      const reasoningEffort = codexReasoningEffortFallback(args);
      let codexAttempt = await runCodexProjectCommand({
        root,
        prompt,
        model: effectiveModel,
        reasoningEffort,
        timeoutMs: config.timeoutMs,
      });
      output = codexAttempt.output;
      agentError = codexAttempt.error;

      if (codexOutputRequiresNewerCli(output)) {
        const fallbackModel = codexCliCompatibleModelFallback();
        if (fallbackModel && fallbackModel !== effectiveModel) {
          const firstModel = effectiveModel;
          const firstOutput = output;
          effectiveModel = fallbackModel;
          codexAttempt = await runCodexProjectCommand({
            root,
            prompt,
            model: effectiveModel,
            reasoningEffort,
            timeoutMs: config.timeoutMs,
          });
          output = combineCodexFallbackOutput(firstModel, effectiveModel, firstOutput, codexAttempt.output);
          agentError = codexAttempt.error;
        }
      }
    }
  } catch (error) {
    agentError = error;
    output = `${error?.stdout || ''}${error?.stderr || ''}${error?.message ? `\n${error.message}` : ''}`.trim();
  }

  const files = await listGeneratedProjectFiles(root);
  if (!files.length) {
    return {
      ok: false,
      message: agentError
        ? `${config.label} failed before creating files: ${agentError.message || 'unknown error'}`
        : codexOutputRequiresNewerCli(output)
          ? `${config.label} could not create files because the selected model requires a newer Codex CLI.`
          : `${config.label} completed but did not create any files.`,
      projectId: id,
      path: root,
      generator: config.generator,
      model: effectiveModel,
      output: output.slice(0, 6000),
      truncated: output.length > 6000,
    };
  }

  const manifest = {
    id,
    title,
    description: String(args.description || request).trim().slice(0, 500),
    type: projectType,
    generator: config.generator,
    model: effectiveModel,
    files,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteFile(path.join(root, 'jasper-project.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    ok: true,
    message: agentError
      ? `${config.label} created project "${title}" with ${files.length} file${files.length === 1 ? '' : 's'}, but exited with a warning/error. Continuing to serve and test it.`
      : `${config.label} generated project "${title}"${usedUniqueProjectId ? ` as "${id}" because the original project id already existed` : ''} with ${files.length} file${files.length === 1 ? '' : 's'}.`,
    projectId: id,
    title,
    path: root,
    files,
    generator: config.generator,
    model: effectiveModel,
    output: output.slice(0, 6000),
    truncated: output.length > 6000,
    warning: agentError ? String(agentError.message || agentError) : '',
  };
}

async function runClaudeCodeProject(args = {}) {
  return runCodeProjectWithAgent(args, 'claude');
}

async function runCodexCodeProject(args = {}) {
  return runCodeProjectWithAgent(args, 'codex');
}

function contentTypeForPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html') return 'text/html; charset=utf-8';
  if (ext === '.css') return 'text/css; charset=utf-8';
  if (ext === '.js' || ext === '.mjs') return 'text/javascript; charset=utf-8';
  if (ext === '.json') return 'application/json; charset=utf-8';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return 'text/plain; charset=utf-8';
}

function chooseGeneratedAppPort(value) {
  const port = Number(value || 0);
  const portInUse = candidate => [...generatedAppServers.values()].some(serverInfo => serverInfo.port === candidate);
  // An explicitly requested port that another generated app already holds
  // would EADDRINUSE at listen time; fall through to the scan instead.
  if (Number.isInteger(port) && port >= 4100 && port <= 4199 && !portInUse(port)) return port;
  for (let candidate = 4100; candidate <= 4199; candidate += 1) {
    if (!portInUse(candidate)) return candidate;
  }
  throw new Error('No generated-app localhost ports are available.');
}

async function readGeneratedServerRegistry() {
  const text = await fs.readFile(GENERATED_APP_SERVERS_INDEX, 'utf8').catch(() => '[]');
  try {
    const records = JSON.parse(text);
    return Array.isArray(records) ? records : [];
  } catch {
    return [];
  }
}

async function writeGeneratedServerRegistry() {
  await fs.mkdir(GENERATED_APPS_DIR, { recursive: true });
  const records = [...generatedAppServers.values()].map(serverInfo => ({
    projectId: serverInfo.projectId,
    port: serverInfo.port,
    url: serverInfo.url,
    path: serverInfo.root,
    updatedAt: new Date().toISOString(),
  }));
  await atomicWriteFile(GENERATED_APP_SERVERS_INDEX, `${JSON.stringify(records, null, 2)}\n`);
}

async function restoreGeneratedAppServers() {
  const records = await readGeneratedServerRegistry();
  let restored = 0;
  for (const record of records) {
    if (shutdownStarted) break;
    if (!record?.projectId || generatedAppServers.has(record.projectId)) continue;
    const result = await serveCodeProject({
      projectId: record.projectId,
      port: record.port,
      persist: false,
    }).catch(error => ({ ok: false, message: error instanceof Error ? error.message : String(error) }));
    if (result.ok) restored += 1;
    else console.warn(`Could not restore generated app ${record.projectId}: ${result.message}`);
  }
  if (restored) console.log(`Restored ${restored} generated app server${restored === 1 ? '' : 's'}.`);
}

async function serveCodeProject(args = {}) {
  const { id, root } = generatedProjectRoot(args.projectName || args.projectId || args.name);
  if (!await pathExists(root)) {
    return { ok: false, message: `Generated project "${id}" does not exist.`, projectId: id };
  }

  const existing = generatedAppServers.get(id);
  if (existing) {
    if (args.open === true) await execFileAsync('open', [existing.url]);
    return { ok: true, message: `Generated project "${id}" is already running at ${existing.url}.`, projectId: id, url: existing.url, port: existing.port };
  }

  const port = chooseGeneratedAppPort(args.port);
  const staticServer = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
      const requestPath = decodeURIComponent(requestUrl.pathname === '/' ? '/index.html' : requestUrl.pathname);
      const relativePath = validateGeneratedRelativePath(requestPath);
      const fullPath = path.join(root, relativePath);
      if (!isSafeProjectPath(root, fullPath)) throw new Error('Requested path escaped project sandbox.');
      const data = await fs.readFile(fullPath);
      res.writeHead(200, { 'Content-Type': contentTypeForPath(fullPath) });
      res.end(data);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    }
  });

  await new Promise((resolve, reject) => {
    staticServer.once('error', error => {
      // Close the never-listening server so a failed bind does not leak it.
      staticServer.close(() => {});
      reject(error);
    });
    staticServer.listen(port, HOST, resolve);
  });

  const url = `http://${HOST}:${port}/`;
  generatedAppServers.set(id, { server: staticServer, projectId: id, root, port, url });
  if (args.persist !== false) await writeGeneratedServerRegistry();
  if (args.open === true) await execFileAsync('open', [url]);
  return { ok: true, message: `Serving generated project "${id}" at ${url}.`, projectId: id, url, port, path: root };
}

function closeGeneratedAppServer(serverInfo) {
  return new Promise(resolve => {
    try {
      serverInfo.server.close(() => resolve());
      // Force-close keep-alive connections so close() resolves promptly.
      serverInfo.server.closeAllConnections?.();
    } catch {
      resolve();
    }
  });
}

async function stopCodeProject(args = {}) {
  const { id } = generatedProjectRoot(args.projectName || args.projectId || args.name);
  const running = generatedAppServers.get(id);
  if (!running) {
    return { ok: false, message: `Generated project "${id}" is not currently serving.`, projectId: id };
  }
  generatedAppServers.delete(id);
  await closeGeneratedAppServer(running);
  await writeGeneratedServerRegistry();
  return {
    ok: true,
    message: `Stopped serving generated project "${id}" and freed port ${running.port}.`,
    projectId: id,
    port: running.port,
  };
}

async function stopAllGeneratedAppServers({ persist = true } = {}) {
  const running = [...generatedAppServers.values()];
  generatedAppServers.clear();
  await Promise.all(running.map(closeGeneratedAppServer));
  if (persist) await writeGeneratedServerRegistry().catch(() => undefined);
  return running.length;
}

async function listCodeProjects() {
  await fs.mkdir(GENERATED_APPS_DIR, { recursive: true });
  const entries = await fs.readdir(GENERATED_APPS_DIR, { withFileTypes: true }).catch(() => []);
  const projects = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const id = generatedProjectId(entry.name);
    const root = path.join(GENERATED_APPS_DIR, id);
    const manifestPath = path.join(root, 'jasper-project.json');
    const manifest = await fs.readFile(manifestPath, 'utf8').then(text => JSON.parse(text)).catch(() => ({}));
    const running = generatedAppServers.get(id);
    projects.push({
      id,
      title: manifest.title || id,
      description: manifest.description || '',
      type: manifest.type || 'static-app',
      generator: manifest.generator || '',
      path: root,
      files: Array.isArray(manifest.files) ? manifest.files : [],
      running: Boolean(running),
      url: running?.url || '',
      createdAt: manifest.createdAt || '',
      updatedAt: manifest.updatedAt || '',
    });
  }
  return { ok: true, message: `Found ${projects.length} generated project${projects.length === 1 ? '' : 's'}.`, projects };
}

function pathInside(root, filePath) {
  const resolvedRoot = path.resolve(root);
  const resolvedPath = path.resolve(filePath);
  return resolvedPath === resolvedRoot || resolvedPath.startsWith(`${resolvedRoot}${path.sep}`);
}

function artifactUrlForPath(filePath) {
  if (!filePath) return '';
  if (pathInside(SUPPORT_BUNDLES_DIR, filePath) && path.extname(filePath) === '.json') {
    return `${LOCAL_AGENT_BASE_URL}/artifacts/support-bundles/${encodeURIComponent(path.basename(filePath))}`;
  }
  if (pathInside(WORKFLOW_LOGS_DIR, filePath) && path.extname(filePath) === '.jsonl') {
    return `${LOCAL_AGENT_BASE_URL}/artifacts/workflow-logs/${encodeURIComponent(path.basename(filePath))}`;
  }
  if (pathInside(GENERATED_APP_SCREENSHOTS_DIR, filePath) && path.extname(filePath) === '.png') {
    return `${LOCAL_AGENT_BASE_URL}/artifacts/generated-app-screenshots/${encodeURIComponent(path.basename(filePath))}`;
  }
  return '';
}

function decorateBrowserValidationResult(result) {
  if (!result || typeof result !== 'object') return result;
  return {
    ...result,
    screenshotUrl: result.screenshotUrl || artifactUrlForPath(result.screenshotPath),
  };
}

function decorateWorkflowJob(job = {}) {
  const result = job.result && typeof job.result === 'object'
    ? {
        ...job.result,
        browserValidation: decorateBrowserValidationResult(job.result.browserValidation),
      }
    : job.result;
  const steps = Array.isArray(job.steps)
    ? job.steps.map(step => ({
        ...step,
        screenshotUrl: step.screenshotUrl || artifactUrlForPath(step.screenshotPath),
      }))
    : [];
  return {
    ...job,
    steps,
    result,
    logUrl: job.logUrl || artifactUrlForPath(job.logPath),
  };
}

function decorateWorkflowJobList(result = {}) {
  return {
    ...result,
    jobs: Array.isArray(result.jobs) ? result.jobs.map(decorateWorkflowJob) : [],
  };
}

function latestBrowserValidationFromJobs(jobs = []) {
  for (const job of jobs) {
    const fromResult = decorateBrowserValidationResult(job.result?.browserValidation);
    if (fromResult) return fromResult;
    const step = Array.isArray(job.steps)
      ? job.steps.find(item => String(item.id || '').includes('browser_validate'))
      : null;
    if (step) {
      return decorateBrowserValidationResult({
        ok: step.status === 'passed',
        qualityProfile: step.qualityProfile || '',
        qualityFailures: Number(step.qualityFailures || 0),
        paintedPixels: step.paintedPixels,
        visibleCanvasCount: step.visibleCanvasCount,
        gridCellCount: step.gridCellCount,
        canvasChanged: Boolean(step.canvasChanged),
        consoleErrors: Number(step.consoleErrors || 0),
        interacted: Boolean(step.interacted),
        screenshotPath: step.screenshotPath || '',
        screenshotUrl: step.screenshotUrl || '',
      });
    }
  }
  return null;
}

function latestReviewFromJobs(jobs = []) {
  for (const job of jobs) {
    if (job.result?.review) return job.result.review;
    const step = Array.isArray(job.steps)
      ? job.steps.find(item => String(item.id || '').includes('review'))
      : null;
    if (step) {
      return {
        ok: step.status === 'passed',
        verdict: step.verdict || '',
        findings: Number(step.findings || 0),
      };
    }
  }
  return null;
}

function repairAttemptsFromJobs(jobs = []) {
  for (const job of jobs) {
    if (Number.isFinite(Number(job.result?.repairAttempts))) return Number(job.result.repairAttempts);
    const attempts = Array.isArray(job.steps)
      ? job.steps.filter(step => String(step.id || '').includes('repair_project') && step.status !== 'skipped').length
      : 0;
    if (attempts) return attempts;
  }
  return 0;
}

async function getCodeProjectReport(args = {}) {
  const projectId = generatedProjectId(args.projectId || args.projectName || args.name);
  const list = await listCodeProjects();
  const project = list.projects.find(item => item.id === projectId);
  if (!project) {
    return { ok: false, message: `Generated project "${projectId}" was not found.`, projectId };
  }

  const jobsResult = decorateWorkflowJobList(workflowJobStore.listJobs({ projectId, limit: args.limit || 10 }));
  const jobs = jobsResult.jobs || [];
  const latestWorkflow = jobs[0] || null;
  const latestBrowserValidation = latestBrowserValidationFromJobs(jobs);
  const latestReview = latestReviewFromJobs(jobs);
  const latestRecommendation = jobs.find(job => job.result?.recommendation)?.result?.recommendation || null;
  const latestScreenshotUrl = latestBrowserValidation?.screenshotUrl || latestWorkflow?.steps?.find(step => step.screenshotUrl)?.screenshotUrl || '';
  const latestScreenshotPath = latestBrowserValidation?.screenshotPath || latestWorkflow?.steps?.find(step => step.screenshotPath)?.screenshotPath || '';

  return {
    ok: true,
    message: `Generated app report ready for "${projectId}".`,
    project,
    jobs,
    latestWorkflow,
    latestBrowserValidation,
    latestReview,
    repairAttempts: repairAttemptsFromJobs(jobs),
    latestRecommendation,
    logUrl: latestWorkflow?.logUrl || '',
    logPath: latestWorkflow?.logPath || '',
    screenshotUrl: latestScreenshotUrl,
    screenshotPath: latestScreenshotPath,
  };
}

async function fetchHealth(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || 1500);
  try {
    const response = await fetch(url, { method: options.method || 'GET', signal: controller.signal });
    const text = options.includeText ? await response.text().catch(() => '') : '';
    return {
      ok: response.ok,
      status: response.status,
      url,
      text: text.slice(0, 2000),
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      url,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timeout);
  }
}

function chooseJasperUiPort(value) {
  const port = Number(value || 3001);
  if (!Number.isInteger(port) || port < 3000 || port > 3099) {
    throw new Error('Jasper UI supervisor ports are limited to 3000-3099.');
  }
  return port;
}

async function startJasperUi(args = {}) {
  const port = chooseJasperUiPort(args.port);
  const provider = String(args.provider || process.env.JASPER_AI_PROVIDER || 'openai').trim();
  const url = `http://${HOST}:${port}/`;
  const current = await fetchHealth(url, { method: 'HEAD' });
  if (shutdownStarted) return { ok: false, message: 'UI startup stopped because the agent is shutting down.' };
  if (current.ok) {
    return {
      ok: true,
      message: `Jasper UI is already responding at ${url}.`,
      agent: { id: 'jasper-ui', status: 'running', url, port, managed: Boolean(managedUiProcess) },
    };
  }

  if (managedUiProcess && !isManagedProcessAlive(managedUiProcess.child)) managedUiProcess = null;
  if (managedUiProcess) {
    return {
      ok: false,
      message: `Jasper UI process is already starting on port ${managedUiProcess.port}.`,
      agent: { id: 'jasper-ui', status: 'starting', url: managedUiProcess.url, port: managedUiProcess.port, managed: true },
    };
  }

  const child = spawn('npm', ['run', 'dev:vite', '--', '--host', HOST, '--port', String(port)], {
    cwd: PROJECT_ROOT,
    detached: process.platform !== 'win32',
    env: viteClientEnv({ JASPER_AI_PROVIDER: provider, ...dashboardCapabilityForManagedUi() }),
    stdio: 'ignore',
  });
  child.unref();
  trackManagedProcess(child, { detached: process.platform !== 'win32' });
  managedUiProcess = { child, port, url, provider, startedAt: new Date().toISOString() };
  child.on('exit', () => {
    if (managedUiProcess?.child === child && !isManagedProcessAlive(child)) managedUiProcess = null;
  });

  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (shutdownStarted) return { ok: false, message: 'UI startup stopped because the agent is shutting down.' };
    await new Promise(resolve => setTimeout(resolve, 250));
    const health = await fetchHealth(url, { method: 'HEAD', timeoutMs: 1000 });
    if (health.ok) {
      return {
        ok: true,
        message: `Started Jasper UI at ${url}.`,
        agent: { id: 'jasper-ui', status: 'running', url, port, provider, managed: true, pid: child.pid },
      };
    }
  }

  return {
    ok: false,
    message: `Started Jasper UI process, but ${url} did not become ready in time.`,
    agent: { id: 'jasper-ui', status: 'starting', url, port, provider, managed: true, pid: child.pid },
  };
}

async function restartJasperUi(args = {}) {
  if (managedUiProcess?.child) {
    await terminateManagedProcess(managedUiProcess.child);
    managedUiProcess = null;
  }
  return startJasperUi(args);
}

function restartLocalAgent(args = {}) {
  const supervised = process.env.JASPER_AGENT_SUPERVISED === '1';
  if (!supervised) {
    return {
      ok: false,
      message: 'The local agent is not running under the Jasper LaunchAgent supervisor, so Jasper will not stop this manual process. Start the managed agent with npm run agent:install-launcher or restart npm run agent manually.',
      supervised: false,
      pid: process.pid,
    };
  }

  const delayMs = Math.max(250, Math.min(5000, Number(args.delayMs || 750)));
  const timer = setTimeout(() => {
    console.log('JASPER Local Agent supervised restart requested.', {
      pid: process.pid,
      delayMs,
      reason: String(args.reason || 'user-requested local-agent recovery').slice(0, 200),
    });
    shutdownLocalAgent('supervised restart');
  }, delayMs);
  timer.unref?.();

  return {
    ok: true,
    restarting: true,
    supervised: true,
    pid: process.pid,
    delayMs,
    message: `Scheduled a supervised local-agent restart in ${delayMs}ms. The supervisor should restart the agent. Managed UI and preview servers will stop; ${process.env.JASPER_AUTOSTART_UI === '1' ? 'the configured UI will start again with the agent' : 'reopen Jasper or start its UI again after the agent returns'}. Preview servers must be started again when needed.`,
  };
}

async function supervisorStatus() {
  const uiPort = managedUiProcess?.port || 3001;
  const uiUrl = `http://${HOST}:${uiPort}/`;
  const uiHealth = await fetchHealth(uiUrl, { method: 'HEAD' });
  const projectList = await listCodeProjects();
  const generatedAgents = (projectList.projects || []).map(project => ({
    id: `generated-app:${project.id}`,
    status: project.running ? 'running' : 'stopped',
    url: project.url || '',
    path: project.path,
    type: project.type,
  }));

  return {
    ok: true,
    message: `Supervisor checked ${generatedAgents.length + 2} agent${generatedAgents.length + 2 === 1 ? '' : 's'}.`,
    agents: [
      {
        id: 'local-agent',
        status: 'running',
        url: `http://${HOST}:${PORT}/health`,
        pid: process.pid,
        managed: false,
      },
      {
        id: 'jasper-ui',
        status: uiHealth.ok ? 'running' : managedUiProcess ? 'starting' : 'stopped',
        url: uiUrl,
        port: uiPort,
        managed: Boolean(managedUiProcess),
        pid: managedUiProcess?.child?.pid || null,
      },
      ...generatedAgents,
    ],
  };
}

async function smokeTestCodeProject(args = {}) {
  const projectId = generatedProjectId(args.projectId || args.projectName || args.name);
  let running = generatedAppServers.get(projectId);
  if (!running && args.autoServe !== false) {
    const started = await serveCodeProject({ projectId, port: args.port });
    if (!started.ok) return started;
    running = generatedAppServers.get(projectId);
  }
  if (!running) {
    return { ok: false, message: `Generated project "${projectId}" is not running.`, projectId };
  }
  const health = await fetchHealth(running.url, { includeText: true, timeoutMs: 3000 });
  const ok = health.ok && /<html|<!doctype html/i.test(health.text || '');
  return {
    ok,
    message: ok
      ? `Smoke test passed for "${projectId}" at ${running.url}.`
      : `Smoke test failed for "${projectId}" at ${running.url}.`,
    projectId,
    url: running.url,
    status: health.status,
    snippet: (health.text || health.error || '').slice(0, 500),
  };
}

const runBrowserValidateCodeProject = createBrowserValidator({
  host: HOST,
  generatedProjectId,
  getRunningProject: projectId => generatedAppServers.get(projectId),
  serveCodeProject,
  screenshotsDir: GENERATED_APP_SCREENSHOTS_DIR,
});

async function browserValidateCodeProject(args = {}) {
  return decorateBrowserValidationResult(await runBrowserValidateCodeProject(args));
}

function normalizeTerminalArgs(args = {}) {
  const rawArgs = Array.isArray(args.args)
    ? args.args
    : typeof args.arguments === 'string'
      ? args.arguments.split(/\s+/).filter(Boolean)
      : [];
  return rawArgs.map(arg => String(arg)).slice(0, 24);
}

function validateTerminalToken(value, label = 'argument') {
  const token = String(value || '');
  if (!token || token.length > 500) {
    throw new Error(`Terminal ${label} is empty or too long.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(token) || /[;&|`$<>]/.test(token)) {
    throw new Error(`Terminal ${label} contains blocked shell syntax.`);
  }
  return token;
}

function terminalWorkingDirectory(rawCwd) {
  const cwd = String(rawCwd || PROJECT_ROOT).trim();
  const resolved = path.resolve(PROJECT_ROOT, cwd);
  if (!isSafeProjectPath(PROJECT_ROOT, resolved)) {
    throw new Error('Terminal commands are currently limited to the JASPER project folder.');
  }
  const relative = path.relative(PROJECT_ROOT, resolved);
  if (relative && isProtectedProjectPath(relative)) {
    throw new Error('Terminal working directory points at a protected project path.');
  }
  return resolved;
}

function validateTerminalPathArg(value) {
  const token = validateTerminalToken(value);
  if (token.startsWith('-')) return token;
  const resolved = path.resolve(PROJECT_ROOT, token);
  if (!isSafeProjectPath(PROJECT_ROOT, resolved)) {
    throw new Error(`Terminal path is outside the project: ${token}`);
  }
  const relative = path.relative(PROJECT_ROOT, resolved);
  if (relative && isProtectedProjectPath(relative)) {
    throw new Error(`Terminal path is protected: ${token}`);
  }
  return token;
}

function assertNoProtectedTerminalArgs(args) {
  for (const arg of args) {
    validateTerminalToken(arg);
    const normalized = arg.replace(/\\/g, '/');
    if (path.isAbsolute(arg) && !isSafeProjectPath(PROJECT_ROOT, arg)) {
      throw new Error(`Terminal argument points outside the project: ${arg}`);
    }
    if (normalized.includes('..') || normalized.split('/').some(part => ['.git', '.jasper-autonomy', 'dist', 'node_modules'].includes(part))) {
      throw new Error(`Terminal argument points at a protected path: ${arg}`);
    }
    const name = normalized.split('/').pop() || '';
    if (name === 'package-lock.json' || name.startsWith('.env') || normalized.includes(':.env')) {
      throw new Error(`Terminal argument points at a protected file: ${arg}`);
    }
  }
}

function validateTerminalCommand(command, args, mode) {
  const normalizedCommand = validateTerminalToken(command, 'command');
  if (normalizedCommand.includes('/') || normalizedCommand.includes('\\')) {
    throw new Error('Terminal command must be a command name, not a path.');
  }
  assertNoProtectedTerminalArgs(args);

  if (normalizedCommand === 'pwd') {
    if (args.length) throw new Error('pwd does not accept arguments through Jasper.');
    return { command: 'pwd', args: [], policy: 'read_only' };
  }

  if (normalizedCommand === 'ls') {
    const safeArgs = args.map(arg => arg.startsWith('-') ? validateTerminalToken(arg) : validateTerminalPathArg(arg));
    return { command: 'ls', args: safeArgs, policy: 'read_only' };
  }

  if (normalizedCommand === 'cat') {
    if (!args.length) throw new Error('cat requires at least one project file path.');
    const safeArgs = args.map(validateTerminalPathArg);
    return { command: 'cat', args: safeArgs, policy: 'read_only' };
  }

  if (normalizedCommand === 'rg') {
    if (!args.length) throw new Error('rg requires a search pattern.');
    if (args.some(arg => arg === '-u' || arg === '-uu' || arg === '-uuu' || arg === '--hidden' || arg === '--unrestricted' || arg.startsWith('--pre'))) {
      throw new Error('Jasper blocks rg options that can expose hidden/protected files or execute preprocessors.');
    }
    return { command: 'rg', args: args.map(arg => validateTerminalToken(arg)), policy: 'read_only' };
  }

  if (normalizedCommand === 'git') {
    const subcommand = args[0] || '';
    const allowedGit = new Set(['status', 'diff', 'log', 'show', 'branch']);
    if (!allowedGit.has(subcommand)) {
      throw new Error('Allowed git commands are: status, diff, log, show, branch.');
    }
    assertGitWritesNothing(args);
    return { command: 'git', args: args.map(arg => validateTerminalToken(arg)), policy: 'read_only' };
  }

  if (normalizedCommand === 'ps') {
    if (!(args.length === 2 && args[0] === '-p' && /^\d+$/.test(args[1]))) {
      throw new Error('Allowed ps usage is: ps -p <pid>.');
    }
    return { command: 'ps', args, policy: 'read_only' };
  }

  if (normalizedCommand === 'curl') {
    return { command: 'curl', args: curlHealthCheckArgs(args), policy: 'read_only' };
  }

  if (normalizedCommand === 'npm' && args[0] === 'run' && ['build', 'test:autonomy'].includes(args[1]) && args.length === 2) {
    return { command: 'npm', args, policy: 'project_safe' };
  }

  if (mode === 'requires_confirmation') {
    throw new Error(`Terminal command is not allowlisted yet: ${normalizedCommand} ${args.join(' ')}`);
  }

  throw new Error(`Terminal command is not allowlisted: ${normalizedCommand} ${args.join(' ')}`);
}

function terminalModeNeedsConfirmation(mode, policy) {
  if (mode === 'requires_confirmation') return true;
  if (mode === 'read_only' && policy !== 'read_only') return true;
  return false;
}

function summarizeTerminalOutput(stdout = '', stderr = '') {
  const stdoutText = String(stdout || '').trim();
  const stderrText = String(stderr || '').trim();
  const combined = [stdoutText, stderrText].filter(Boolean).join('\n').trim();
  const lines = combined ? combined.split(/\r?\n/) : [];
  const previewLines = lines
    .filter(line => line.trim())
    .slice(0, 4)
    .map(line => line.trim().slice(0, 220));
  const summary = previewLines.length
    ? `Output summary: ${previewLines.join(' | ')}${lines.length > previewLines.length ? ` (${lines.length - previewLines.length} more line${lines.length - previewLines.length === 1 ? '' : 's'})` : ''}.`
    : 'No terminal output.';
  return {
    summary,
    lineCount: lines.length,
    stdoutBytes: Buffer.byteLength(stdoutText),
    stderrBytes: Buffer.byteLength(stderrText),
    hasStdout: Boolean(stdoutText),
    hasStderr: Boolean(stderrText),
  };
}

async function appendTerminalCommandLog(entry) {
  try {
    await fs.mkdir(path.dirname(TERMINAL_COMMANDS_LOG), { recursive: true });
    await fs.appendFile(TERMINAL_COMMANDS_LOG, `${JSON.stringify(entry)}\n`);
  } catch (error) {
    console.warn(`Could not append Terminal command log: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function runTerminalCommand(args = {}) {
  const nativeApproved = hasHostApproval('terminal_command', args);
  const confirmed = nativeApproved || args.confirmed === true;
  const requestedMode = String(args.mode || 'read_only').trim();
  const mode = ['read_only', 'project_safe', 'requires_confirmation'].includes(requestedMode)
    ? requestedMode
    : 'read_only';

  let requested = {
    command: String(args.command || '').trim(),
    args: normalizeTerminalArgs(args),
    cwd: String(args.cwd || PROJECT_ROOT).trim(),
    reason: String(args.reason || '').trim(),
  };

  if (!nativeApproved && confirmed && pendingTerminalCommand && (!requested.command || requested.command === pendingTerminalCommand.command)) {
    if (Date.now() - pendingTerminalCommand.createdAt > PENDING_TERMINAL_TTL_MS) {
      pendingTerminalCommand = null;
      return { ok: false, message: 'No recent Terminal command is waiting for confirmation.' };
    }
    requested = pendingTerminalCommand;
  }

  if (!requested.command) {
    return { ok: false, message: 'Terminal command is required.' };
  }

  const cwd = terminalWorkingDirectory(requested.cwd);
  const validated = validateTerminalCommand(requested.command, requested.args, mode);
  const needsConfirmation = terminalModeNeedsConfirmation(mode, validated.policy);

  if (needsConfirmation && !confirmed) {
    pendingTerminalCommand = { ...requested, createdAt: Date.now() };
    return {
      ok: true,
      staged: true,
      needsConfirmation: true,
      message: `Terminal command staged: ${validated.command} ${validated.args.join(' ')}. Say "confirm terminal command" to run it.`,
      command: validated.command,
      args: validated.args,
      cwd,
      policy: validated.policy,
    };
  }

  pendingTerminalCommand = null;
  const timeout = validated.policy === 'project_safe' ? AUTONOMY_BUILD_TIMEOUT_MS : 15000;
  // execFile rejects on any non-zero exit (a failing build, grep with no
  // matches). That is a command result, not a server error: keep the output,
  // log it, and return ok: false instead of bubbling a 500 with nothing.
  let stdout = '';
  let stderr = '';
  let exitError = null;
  try {
    ({ stdout, stderr } = await execFileAsync(validated.command, validated.args, {
      cwd,
      timeout,
      maxBuffer: 1024 * 1024 * 2,
      env: shellMinimalEnv(),
    }));
  } catch (error) {
    exitError = error;
    stdout = String(error?.stdout || '');
    stderr = String(error?.stderr || error?.message || '');
  }
  const output = `${stdout || ''}${stderr || ''}`.trim();
  const outputSummary = summarizeTerminalOutput(stdout, stderr);
  await appendTerminalCommandLog({
    id: createId('term'),
    createdAt: new Date().toISOString(),
    command: validated.command,
    args: validated.args,
    cwd,
    policy: validated.policy,
    requestedMode: mode,
    reason: requested.reason,
    exitCode: exitError ? (Number.isInteger(exitError.code) ? exitError.code : 1) : 0,
    output,
    outputSummary,
    truncated: output.length > 8000,
  });
  return {
    ok: !exitError,
    message: exitError
      ? `Terminal command failed (${Number.isInteger(exitError.code) ? `exit ${exitError.code}` : (exitError.killed ? 'timed out' : 'error')}): ${validated.command} ${validated.args.join(' ')}`.trim()
      : `Terminal command completed: ${validated.command} ${validated.args.join(' ')}`.trim(),
    command: validated.command,
    args: validated.args,
    cwd,
    policy: validated.policy,
    exitCode: exitError ? (Number.isInteger(exitError.code) ? exitError.code : 1) : 0,
    outputSummary: outputSummary.summary,
    outputLineCount: outputSummary.lineCount,
    terminalLogPath: TERMINAL_COMMANDS_LOG,
    output: output.slice(0, 8000),
    truncated: output.length > 8000,
  };
}

function cleanCallTarget(args = {}) {
  const raw = String(args.phoneNumber || args.phone || args.recipient || args.to || args.contact || args.name || '').trim();
  if (!raw) return null;
  if (/[\u0000-\u001f\u007f]/.test(raw) || raw.length > 100) return null;

  const compactPhone = raw.replace(/[\s().-]/g, '');
  if (/^\+?\d{3,18}$/.test(compactPhone)) {
    return {
      target: compactPhone,
      label: raw,
      kind: 'phone',
    };
  }

  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw)) {
    return {
      target: raw,
      label: raw,
      kind: 'facetime-address',
    };
  }

  if (/^[\p{L}\p{N} .,'-]{2,80}$/u.test(raw)) {
    return {
      target: raw,
      label: raw,
      kind: 'contact',
    };
  }

  return null;
}

function getConfirmedCallTarget(args = {}) {
  const requestedTarget = cleanCallTarget(args);
  if (requestedTarget) return requestedTarget;

  if (args.confirmed === true && pendingCall && Date.now() - pendingCall.createdAt <= PENDING_CALL_TTL_MS) {
    return {
      target: pendingCall.target,
      label: pendingCall.label,
      kind: pendingCall.kind,
    };
  }

  return null;
}

async function clickFaceTimeCallConfirmation() {
  const script = `
tell application "FaceTime" to activate
delay 1.2
tell application "System Events"
  if exists process "Notification Center" then
    tell process "Notification Center"
      repeat with targetWindow in windows
        try
          set flattenedElements to entire contents of targetWindow
          repeat with uiElement in flattenedElements
            set elementTitle to ""
            set elementDescription to ""
            set elementRole to ""
            try
              set elementTitle to name of uiElement
            end try
            try
              set elementDescription to description of uiElement
            end try
            try
              set elementRole to role description of uiElement
            end try

            if elementRole is "button" and (elementTitle is "Call" or elementDescription is "Call") then
              click uiElement
              return "clicked Notification Center Call button"
            end if
          end repeat
        end try
      end repeat
    end tell
  end if

  if exists process "UserNotificationCenter" then
    tell process "UserNotificationCenter"
      repeat with targetWindow in windows
        try
          set flattenedElements to entire contents of targetWindow
          repeat with uiElement in flattenedElements
            set elementTitle to ""
            set elementDescription to ""
            set elementRole to ""
            try
              set elementTitle to name of uiElement
            end try
            try
              set elementDescription to description of uiElement
            end try
            try
              set elementRole to role description of uiElement
            end try

            if elementRole is "button" and (elementTitle is "Call" or elementDescription is "Call") then
              click uiElement
              return "clicked UserNotificationCenter Call button"
            end if
          end repeat
        end try
      end repeat
    end tell
  end if

  tell process "FaceTime"
    try
      set frontmost to true
      key code 36
      delay 0.2
      key code 49
      return "sent default confirmation keys"
    end try
  end tell
end tell
return "no confirmation control found"
`;

  try {
    const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 7000 });
    const result = String(stdout || '').trim();
    return {
      ok: result.startsWith('clicked') || result === 'sent default confirmation keys',
      result,
    };
  } catch (error) {
    const stderr = String(error?.stderr || '').trim();
    const message = String(error?.message || error || '').trim();
    return {
      ok: false,
      result: stderr || message.replace(script, '[call confirmation script]'),
    };
  }
}

async function startCall(args = {}) {
  const confirmed = args.confirmed === true;
  const callTarget = confirmed ? getConfirmedCallTarget(args) : cleanCallTarget(args);

  if (!callTarget) {
    return {
      ok: false,
      message: 'A valid phone number, FaceTime address, or contact name is required before staging a call.',
    };
  }

  if (!confirmed) {
    pendingCall = { ...callTarget, createdAt: Date.now() };
    return {
      ok: true,
      staged: true,
      needsConfirmation: true,
      message: `Ready to call ${callTarget.label}. Say "confirm call" when you want Jasper to open the Mac call handoff.`,
      target: callTarget.label,
    };
  }

  if (!pendingCall || Date.now() - pendingCall.createdAt > PENDING_CALL_TTL_MS) {
    return {
      ok: false,
      message: 'No recent staged call is waiting for confirmation. Ask Jasper to stage the call again.',
    };
  }

  if (pendingCall.target !== callTarget.target) {
    return {
      ok: false,
      message: `The confirmed target does not match the staged call to ${pendingCall.label}. Stage the call again before confirming.`,
    };
  }

  pendingCall = null;
  const callUrl = `facetime-audio://${encodeURIComponent(callTarget.target)}`;
  await execFileAsync('open', [callUrl]);
  const confirmation = await clickFaceTimeCallConfirmation();
  const confirmationMessage = confirmation.ok
    ? 'Jasper clicked the FaceTime call confirmation.'
    : `FaceTime opened, but Jasper could not click the final confirmation. Click the Call box manually, or grant Accessibility/Automation permission to the app running npm run agent. Details: ${confirmation.result}`;
  return {
    ok: true,
    dialed: true,
    confirmationClicked: confirmation.ok,
    message: `Opening Mac call handoff for ${callTarget.label}. ${confirmationMessage}`,
    target: callTarget.label,
  };
}

async function runShortcut(args) {
  const name = String(args.shortcutName || args.name || '').trim();

  if (!name.toLowerCase().startsWith('jasper')) {
    return { ok: false, message: 'Only Shortcuts whose names start with JASPER may be run.' };
  }

  const builtInRoutine = builtInRoutines[name.toLowerCase()];
  if (builtInRoutine) return builtInRoutine();

  await execFileAsync('shortcuts', ['run', name]);
  return { ok: true, message: `Ran shortcut ${name}.` };
}

function thermostatBounds() {
  const min = Number.isFinite(HOMEKIT_THERMOSTAT_MIN_F) ? HOMEKIT_THERMOSTAT_MIN_F : 55;
  const max = Number.isFinite(HOMEKIT_THERMOSTAT_MAX_F) ? HOMEKIT_THERMOSTAT_MAX_F : 80;
  return {
    minF: Math.round(Math.min(min, max)),
    maxF: Math.round(Math.max(min, max)),
  };
}

function normalizeThermostatTemperature(args = {}) {
  const rawTemperature = args.temperature ?? args.targetTemperature ?? args.temp ?? args.value ?? args.setpoint;
  const rawText = String(rawTemperature ?? '').trim();
  const match = rawText.match(/-?\d+(?:\.\d+)?/);
  const value = typeof rawTemperature === 'number' ? rawTemperature : Number(match?.[0]);

  if (!Number.isFinite(value)) {
    throw new Error('A numeric thermostat temperature is required.');
  }

  const unitText = `${args.unit || args.temperatureUnit || ''} ${rawText}`.toLowerCase();
  const isCelsius = /\bcelsius\b|\bcentigrade\b|(?:^|[^a-z])c(?:$|[^a-z])/.test(unitText);
  const temperatureF = Math.round(isCelsius ? (value * 9 / 5) + 32 : value);
  const { minF, maxF } = thermostatBounds();

  if (temperatureF < minF || temperatureF > maxF) {
    throw new Error(`Thermostat temperature must be between ${minF} deg F and ${maxF} deg F.`);
  }

  return {
    requestedTemperature: value,
    requestedUnit: isCelsius ? 'C' : 'F',
    temperatureF,
    minF,
    maxF,
  };
}

function formatThermostatTemplateNumber(value) {
  if (!Number.isFinite(value)) return '';
  const rounded = Math.round(value * 10) / 10;
  if (Number.isInteger(rounded)) return String(rounded);
  return String(rounded).replace(/\.0$/, '');
}

function fillThermostatTemplate(template, temperature) {
  const requestedValue = Number(temperature.requestedTemperature);
  const requestedF = temperature.requestedUnit === 'F'
    ? requestedValue
    : temperature.temperatureF;
  const requestedC = temperature.requestedUnit === 'C'
    ? requestedValue
    : ((temperature.temperatureF - 32) * 5) / 9;
  const values = {
    temp: formatThermostatTemplateNumber(requestedValue),
    requested: formatThermostatTemplateNumber(requestedValue),
    temp_f: formatThermostatTemplateNumber(requestedF),
    tempf: formatThermostatTemplateNumber(requestedF),
    temperature_f: formatThermostatTemplateNumber(requestedF),
    temp_c: formatThermostatTemplateNumber(requestedC),
    tempc: formatThermostatTemplateNumber(requestedC),
    temperature_c: formatThermostatTemplateNumber(requestedC),
  };

  return String(template || '').replace(/\{([a-z0-9_]+)\}/gi, (fullMatch, token) => {
    const resolved = values[String(token || '').toLowerCase()];
    return resolved === undefined ? fullMatch : resolved;
  });
}

function buildControllerThermostatUrl(args = {}, temperature) {
  const urlTemplate = String(
    args.controllerUrlTemplate
      || args.controllerUrl
      || args.urlTemplate
      || HOMEKIT_THERMOSTAT_CONTROLLER_URL_TEMPLATE,
  ).trim();
  if (urlTemplate) return fillThermostatTemplate(urlTemplate, temperature);

  const workflowTemplate = String(
    args.controllerWorkflowTemplate
      || args.workflowTemplate
      || args.workflowName
      || HOMEKIT_THERMOSTAT_CONTROLLER_WORKFLOW_TEMPLATE,
  ).trim();
  if (!workflowTemplate) return '';

  const workflowName = fillThermostatTemplate(workflowTemplate, temperature).trim();
  if (!workflowName) return '';

  const homeName = String(
    args.controllerHomeName
      || args.homeName
      || HOMEKIT_THERMOSTAT_CONTROLLER_HOME_NAME,
  ).trim();
  const params = new URLSearchParams({ action: 'execute' });
  if (homeName) params.set('home', homeName);
  return `controllerforhomekit://v1/workflows/${encodeURIComponent(workflowName)}?${params.toString()}`;
}

async function openHomeKitControllerApp(appName = HOMEKIT_CONTROLLER_APP_NAME) {
  if (await pathExists(HOMEKIT_CONTROLLER_APP_PATH)) {
    await execFileAsync('open', [HOMEKIT_CONTROLLER_APP_PATH], { timeout: 10000 });
    return {
      opened: true,
      appName: 'Controller for HomeKit',
      appPath: HOMEKIT_CONTROLLER_APP_PATH,
    };
  }

  const result = await openApp({ appName: appName || HOMEKIT_CONTROLLER_APP_NAME });
  return {
    opened: result.ok === true,
    appName: appName || HOMEKIT_CONTROLLER_APP_NAME,
    appPath: result.app?.path || '',
    message: result.message,
  };
}

function formatThermostatShortcutError(error, shortcutName) {
  const details = String(error?.stderr || error?.stdout || error?.message || error || '').trim();
  const helperHint = /helper application|communicate/i.test(details)
    ? ' Open the Shortcuts app once, make sure the shortcut can run manually, then try again.'
    : '';
  const detailSuffix = details ? ` Details: ${details}` : '';
  return `Could not run thermostat Shortcut "${shortcutName}". Either configure JASPER_THERMOSTAT_CONTROLLER_URL_TEMPLATE or JASPER_THERMOSTAT_CONTROLLER_WORKFLOW_TEMPLATE for a direct Controller workflow, or create a macOS Shortcut with that exact name that reads the input file text as the Fahrenheit setpoint and calls Controller for HomeKit to set the thermostat.${helperHint}${detailSuffix}`;
}

function formatThermostatControllerUrlError(error, controllerUrl) {
  const details = String(error?.stderr || error?.stdout || error?.message || error || '').trim();
  const detailSuffix = details ? ` Details: ${details}` : '';
  return `Could not trigger the configured Controller thermostat workflow URL. Check JASPER_THERMOSTAT_CONTROLLER_URL_TEMPLATE or JASPER_THERMOSTAT_CONTROLLER_WORKFLOW_TEMPLATE / JASPER_THERMOSTAT_CONTROLLER_HOME_NAME, then try again.${detailSuffix}`;
}

function parseControllerThermostatHelperOutput(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function setThermostatThroughControllerUi(temperatureF, args = {}) {
  if (!(await pathExists(CONTROLLER_THERMOSTAT_HELPER_SOURCE))) {
    return {
      ok: false,
      message: `Controller thermostat helper is missing at ${CONTROLLER_THERMOSTAT_HELPER_SOURCE}.`,
      code: 'helper_missing',
    };
  }

  try {
    const accessoryName = String(
      args.thermostatName
        || args.accessoryName
        || args.name
        || HOMEKIT_THERMOSTAT_ACCESSORY_NAME,
    ).trim();
    const helperArgs = ['swift', CONTROLLER_THERMOSTAT_HELPER_SOURCE, String(temperatureF)];
    if (accessoryName) helperArgs.push(accessoryName);
    const { stdout } = await execFileAsync('/usr/bin/xcrun', helperArgs, {
      timeout: HOMEKIT_THERMOSTAT_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const parsed = parseControllerThermostatHelperOutput(stdout);
    if (!parsed?.ok) {
      return {
        ok: false,
        message: 'ControllerForHomeKit thermostat helper did not return a success payload.',
        code: 'helper_bad_output',
      };
    }
    return {
      ok: true,
      mode: 'controller-ui',
      beforeDescription: String(parsed.beforeDescription || ''),
      afterDescription: String(parsed.afterDescription || ''),
      roundedDisplay: String(parsed.roundedDisplay || ''),
      label: String(parsed.label || ''),
      accessoryName: String(parsed.accessoryName || accessoryName || ''),
      requestedTemperatureF: Number(parsed.requestedTemperatureF || temperatureF),
      message: `Set the thermostat to ${String(temperatureF)} deg F in ControllerForHomeKit.`,
    };
  } catch (error) {
    const details = String(error?.stderr || error?.stdout || error?.message || error || '').trim();
    return {
      ok: false,
      message: `Could not control the thermostat through the live ControllerForHomeKit window. Jasper tried to open the thermostat sheet automatically, then set the target temperature. Details: ${details}`,
      code: 'controller_ui_failed',
    };
  }
}

async function setThermostatTemperature(args = {}) {
  let temperature;
  try {
    temperature = normalizeThermostatTemperature(args);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Invalid thermostat temperature.' };
  }

  const shortcutName = String(args.shortcutName || args.name || HOMEKIT_THERMOSTAT_SHORTCUT_NAME).trim();
  if (!shortcutName.toLowerCase().startsWith('jasper')) {
    return { ok: false, message: 'Thermostat Shortcuts must start with JASPER.' };
  }
  const controllerUrl = buildControllerThermostatUrl(args, temperature);

  if (args.dryRun === true) {
    if (controllerUrl) {
      return {
        ok: true,
        dryRun: true,
        mode: 'controller-url',
        message: `Thermostat request validated. Jasper would open Controller for HomeKit and trigger the configured Controller workflow for ${temperature.temperatureF} deg F.`,
        controllerUrl,
        temperatureF: temperature.temperatureF,
      };
    }
    return {
      ok: true,
      dryRun: true,
      mode: 'shortcut',
      message: `Thermostat request validated. Jasper would open Controller for HomeKit and run ${shortcutName} with ${temperature.temperatureF} deg F.`,
      shortcutName,
      temperatureF: temperature.temperatureF,
      inputFormat: 'plain-text-fahrenheit',
    };
  }

  try {
    const appResult = await openHomeKitControllerApp(args.appName || HOMEKIT_CONTROLLER_APP_NAME);
    if (!appResult.opened) {
      return {
        ok: false,
        message: appResult.message || 'Could not open Controller for HomeKit before setting the thermostat.',
      };
    }
  } catch (error) {
    const details = String(error?.stderr || error?.message || error || '').trim();
    return {
      ok: false,
      message: `Could not open Controller for HomeKit before setting the thermostat. Details: ${details}`,
    };
  }

  const controllerUiResult = await setThermostatThroughControllerUi(temperature.temperatureF, args);
  if (controllerUiResult.ok) {
    return {
      ok: true,
      mode: 'controller-ui',
      message: controllerUiResult.message,
      temperatureF: temperature.temperatureF,
      actualSetpoint: controllerUiResult.afterDescription || '',
      roundedDisplay: controllerUiResult.roundedDisplay || '',
      label: controllerUiResult.label || '',
    };
  }

  if (controllerUrl) {
    try {
      await execFileAsync('open', [controllerUrl], {
        timeout: 10000,
        maxBuffer: 1024 * 1024,
      });
    } catch (error) {
      return {
        ok: false,
        mode: 'controller-url',
        message: formatThermostatControllerUrlError(error, controllerUrl),
        controllerUrl,
        temperatureF: temperature.temperatureF,
      };
    }

    return {
      ok: true,
      mode: 'controller-url',
      message: `Triggered the Controller thermostat workflow for ${temperature.temperatureF} deg F.`,
      controllerUrl,
      temperatureF: temperature.temperatureF,
    };
  }

  const inputPath = path.join(
    os.tmpdir(),
    `jasper-thermostat-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`,
  );

  try {
    await fs.writeFile(inputPath, `${temperature.temperatureF}\n`, 'utf8');
    await execFileAsync('shortcuts', ['run', shortcutName, '--input-path', inputPath], {
      timeout: HOMEKIT_THERMOSTAT_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    return {
      ok: false,
      message: formatThermostatShortcutError(error, shortcutName),
      shortcutName,
      temperatureF: temperature.temperatureF,
      inputFormat: 'plain-text-fahrenheit',
    };
  } finally {
    fs.unlink(inputPath).catch(() => undefined);
  }

  return {
    ok: true,
    mode: 'shortcut',
    message: `Set the thermostat to ${temperature.temperatureF} deg F through Controller for HomeKit.`,
    shortcutName,
    temperatureF: temperature.temperatureF,
    inputFormat: 'plain-text-fahrenheit',
  };
}

function teamsPermissionError(error, fallback = 'Microsoft Teams UI control failed.') {
  const details = String(error?.stderr || error?.message || error || '').trim();
  const redacted = redact(details, 800);
  if (/-10827|not authorized|not permitted|privacy|accessibility|automation/i.test(details)) {
    return `${fallback} Open Microsoft Teams to the target chat, then grant Accessibility/Automation permission to the app running Jasper's local agent if macOS prompts. Details: ${redacted}`;
  }
  return `${fallback} Details: ${redacted || 'Unknown Teams UI error.'}`;
}

function teamsTargetFromArgs(args = {}) {
  return textValue(args.recipient || args.to || args.contact || args.person || args.chat || args.channel || args.target).trim();
}

function teamsDraftBodyFromArgs(args = {}) {
  return textValue(args.message || args.text || args.body || args.content || args.reply || args.draftReply).trim();
}

function teamsTargetVerification(target, windowTitle) {
  const normalizedTitle = String(windowTitle || '').trim();
  const normalizedTarget = String(target || '').trim();
  if (!normalizedTarget) return 'not_requested';
  if (!normalizedTitle || /^microsoft teams$/i.test(normalizedTitle) || /^(chat|activity|calendar|calls|teams)\s*\|\s*microsoft teams$/i.test(normalizedTitle)) {
    return 'not_verifiable';
  }
  return normalizedTitle.toLowerCase().includes(normalizedTarget.toLowerCase()) ? 'matched' : 'mismatch';
}

function parseTeamsStatusLine(stdout) {
  const [status = '', frontmost = '', windowTitle = ''] = String(stdout || '').trim().split('\t');
  return {
    appRunning: status === 'running',
    frontmost: frontmost === 'true',
    windowTitle,
  };
}

// The unread number on the Teams Dock icon, read with lsappinfo: no message,
// name or chat is read, and no Accessibility permission is needed. It asks for
// the app's full listing because macOS 27 no longer prints one item on request:
// "-only StatusLabel" answers with a summary that leaves the badge out.
async function teamsUnreadBadge() {
  try {
    const { stdout } = await execFileAsync('lsappinfo', ['info', '-long', 'Microsoft Teams'], { timeout: 4000, maxBuffer: 1_000_000 });
    return parseDockBadge(stdout);
  } catch {
    return { unread: null, badge: '' };
  }
}

async function teamsStatus(args = {}) {
  if (process.platform !== 'darwin') {
    return { ok: false, message: 'Microsoft Teams UI control is only available on macOS.', platform: process.platform };
  }

  if (args.dryRun === true) {
    return {
      ok: true,
      message: 'Teams status dry run passed.',
      appRunning: true,
      frontmost: true,
      windowTitle: textValue(args.windowTitle || 'Microsoft Teams'),
      unread: Number.isFinite(Number(args.unread)) ? Number(args.unread) : 0,
      badge: '',
      dryRun: true,
    };
  }

  const script = `
tell application "System Events"
  if not (exists application process "Microsoft Teams") then
    return "not_running\tfalse\t"
  end if
  tell application process "Microsoft Teams"
    set isFront to frontmost as text
    set windowTitle to ""
    try
      if (count of windows) > 0 then set windowTitle to name of front window as text
    end try
    return "running\t" & isFront & "\t" & windowTitle
  end tell
end tell
`;

  try {
    const [{ stdout }, badge] = await Promise.all([
      execFileAsync('osascript', ['-e', script], { timeout: 7000 }),
      teamsUnreadBadge(),
    ]);
    const status = parseTeamsStatusLine(stdout);
    return {
      ok: true,
      message: status.appRunning ? 'Microsoft Teams status checked.' : 'Microsoft Teams is not running.',
      ...status,
      unread: status.appRunning ? badge.unread : null,
      badge: status.appRunning ? badge.badge : '',
    };
  } catch (error) {
    return { ok: false, message: teamsPermissionError(error, 'Could not check Microsoft Teams status.') };
  }
}

function teamsDraftScript(target, body, requireTargetMatch = false) {
  return `
set draftText to "${escapeAppleScriptString(body)}"
set targetName to "${escapeAppleScriptIdentifier(target)}"
set requireTargetMatch to ${requireTargetMatch ? 'true' : 'false'}

on safeText(valueToRead)
  try
    if valueToRead is missing value then return ""
    return valueToRead as text
  on error
    return ""
  end try
end safeText

on uiText(uiElement)
  set parts to {}
  try
    tell application "System Events" to tell uiElement to set end of parts to (name as text)
  end try
  try
    tell application "System Events" to tell uiElement to set end of parts to (description as text)
  end try
  try
    tell application "System Events" to tell uiElement to set end of parts to (help as text)
  end try
  try
    tell application "System Events" to tell uiElement to set end of parts to (value as text)
  end try
  return parts as text
end uiText

on uiRole(uiElement)
  try
    tell application "System Events" to tell uiElement to return role as text
  on error
    return ""
  end try
end uiRole

on childElements(rootElement)
  try
    tell application "System Events" to set directChildren to UI elements of rootElement
  on error
    return {}
  end try
  return directChildren
end childElements

on focusedTeamsComposer()
  tell application "System Events" to tell application process "Microsoft Teams"
    try
      set focusedThing to value of attribute "AXFocusedUIElement"
      set roleName to role of focusedThing as text
      if roleName is "AXTextArea" or roleName is "AXTextField" then return focusedThing
    on error
      return missing value
    end try
  end tell
  return missing value
end focusedTeamsComposer

on clickVisibleTeamsComposer(rootWindow)
  try
    tell application "System Events" to tell rootWindow
      set windowPosition to position
      set windowSize to size
    end tell
    set clickX to (item 1 of windowPosition) + ((item 1 of windowSize) / 2)
    set clickY to (item 2 of windowPosition) + (item 2 of windowSize) - 52
    set clickPoint to {clickX as integer, clickY as integer}
    tell application "System Events" to click at clickPoint
    delay 0.35
    return true
  on error
    return false
  end try
end clickVisibleTeamsComposer

on findTeamsComposer(rootElement)
  set queueItems to {rootElement}
  repeat 8 times
    set nextItems to {}
    repeat with candidateRef in queueItems
      set candidate to contents of candidateRef
      set roleName to my uiRole(candidate)
      if roleName is "AXTextArea" or roleName is "AXTextField" then
        set haystack to my uiText(candidate)
        ignoring case
          if haystack contains "type a message" or haystack contains "new message" or haystack contains "reply" or haystack contains "compose" or haystack contains "message" then
            return candidate
          end if
        end ignoring
      end if
      set children to my childElements(candidate)
      repeat with childRef in children
        set end of nextItems to contents of childRef
      end repeat
    end repeat
    if (count of nextItems) = 0 then
      exit repeat
    end if
    set queueItems to nextItems
  end repeat
  return missing value
end findTeamsComposer

tell application "Microsoft Teams" to activate
delay 0.5
tell application "System Events"
  if not (exists application process "Microsoft Teams") then error "Microsoft Teams is not running."
  tell application process "Microsoft Teams"
    set frontmost to true
    if (count of windows) = 0 then error "Microsoft Teams has no open windows."
    set windowTitle to (name of front window as text)
    if targetName is not "" and windowTitle is not "" then
      set genericWindow to false
      ignoring case
        if windowTitle is "Microsoft Teams" or windowTitle is "Chat | Microsoft Teams" or windowTitle is "Activity | Microsoft Teams" or windowTitle is "Teams | Microsoft Teams" then set genericWindow to true
        if genericWindow is true and requireTargetMatch is true then error "Microsoft Teams did not expose enough window context to verify '" & targetName & "'."
        if genericWindow is false and windowTitle does not contain targetName then error "Microsoft Teams is focused on '" & windowTitle & "', not '" & targetName & "'."
      end ignoring
    end if
    if my clickVisibleTeamsComposer((front window)) is false then error "Could not focus the visible Teams compose area. Click the message box once, then ask Jasper to draft again."
  end tell
  delay 0.1
  set the clipboard to draftText
  keystroke "a" using command down
  delay 0.05
  keystroke "v" using command down
  delay 0.1
end tell
return "drafted\t" & windowTitle
`;
}

function teamsSendScript(target, requireTargetMatch = false) {
  return `
set targetName to "${escapeAppleScriptIdentifier(target)}"
set requireTargetMatch to ${requireTargetMatch ? 'true' : 'false'}

on safeText(valueToRead)
  try
    if valueToRead is missing value then return ""
    return valueToRead as text
  on error
    return ""
  end try
end safeText

on uiText(uiElement)
  set parts to {}
  try
    tell application "System Events" to tell uiElement to set end of parts to (name as text)
  end try
  try
    tell application "System Events" to tell uiElement to set end of parts to (description as text)
  end try
  try
    tell application "System Events" to tell uiElement to set end of parts to (help as text)
  end try
  try
    tell application "System Events" to tell uiElement to set end of parts to (value as text)
  end try
  return parts as text
end uiText

on uiRole(uiElement)
  try
    tell application "System Events" to tell uiElement to return role as text
  on error
    return ""
  end try
end uiRole

on childElements(rootElement)
  try
    tell application "System Events" to set directChildren to UI elements of rootElement
  on error
    return {}
  end try
  return directChildren
end childElements

on focusedTeamsComposer()
  tell application "System Events" to tell application process "Microsoft Teams"
    try
      set focusedThing to value of attribute "AXFocusedUIElement"
      set roleName to role of focusedThing as text
      if roleName is "AXTextArea" or roleName is "AXTextField" then return focusedThing
    on error
      return missing value
    end try
  end tell
  return missing value
end focusedTeamsComposer

on clickVisibleTeamsComposer(rootWindow)
  try
    tell application "System Events" to tell rootWindow
      set windowPosition to position
      set windowSize to size
    end tell
    set clickX to (item 1 of windowPosition) + ((item 1 of windowSize) / 2)
    set clickY to (item 2 of windowPosition) + (item 2 of windowSize) - 52
    set clickPoint to {clickX as integer, clickY as integer}
    tell application "System Events" to click at clickPoint
    delay 0.35
    return true
  on error
    return false
  end try
end clickVisibleTeamsComposer

on findTeamsComposer(rootElement)
  set queueItems to {rootElement}
  repeat 8 times
    set nextItems to {}
    repeat with candidateRef in queueItems
      set candidate to contents of candidateRef
      set roleName to my uiRole(candidate)
      if roleName is "AXTextArea" or roleName is "AXTextField" then
        set haystack to my uiText(candidate)
        ignoring case
          if haystack contains "type a message" or haystack contains "new message" or haystack contains "reply" or haystack contains "compose" or haystack contains "message" then
            return candidate
          end if
        end ignoring
      end if
      set children to my childElements(candidate)
      repeat with childRef in children
        set end of nextItems to contents of childRef
      end repeat
    end repeat
    if (count of nextItems) = 0 then
      exit repeat
    end if
    set queueItems to nextItems
  end repeat
  return missing value
end findTeamsComposer

on findTeamsSendButton(rootElement)
  set queueItems to {rootElement}
  repeat 8 times
    set nextItems to {}
    repeat with candidateRef in queueItems
      set candidate to contents of candidateRef
      set roleName to my uiRole(candidate)
      if roleName is "AXButton" then
        set haystack to my uiText(candidate)
        ignoring case
          if haystack is "Send" or haystack contains "send message" then return candidate
        end ignoring
      end if
      set children to my childElements(candidate)
      repeat with childRef in children
        set end of nextItems to contents of childRef
      end repeat
    end repeat
    if (count of nextItems) = 0 then
      exit repeat
    end if
    set queueItems to nextItems
  end repeat
  return missing value
end findTeamsSendButton

tell application "Microsoft Teams" to activate
delay 0.3
tell application "System Events"
  if not (exists application process "Microsoft Teams") then error "Microsoft Teams is not running."
  tell application process "Microsoft Teams"
    set frontmost to true
    if (count of windows) = 0 then error "Microsoft Teams has no open windows."
    set windowTitle to (name of front window as text)
    if targetName is not "" and windowTitle is not "" then
      set genericWindow to false
      ignoring case
        if windowTitle is "Microsoft Teams" or windowTitle is "Chat | Microsoft Teams" or windowTitle is "Activity | Microsoft Teams" or windowTitle is "Teams | Microsoft Teams" then set genericWindow to true
        if genericWindow is true and requireTargetMatch is true then error "Microsoft Teams did not expose enough window context to verify '" & targetName & "'."
        if genericWindow is false and windowTitle does not contain targetName then error "Microsoft Teams is focused on '" & windowTitle & "', not '" & targetName & "'."
      end ignoring
    end if
    if my clickVisibleTeamsComposer((front window)) is false then error "Could not focus the visible Teams compose area. Click the message box once, then ask Jasper to send again."
  end tell
  key code 36
end tell
return "sent\treturn\t" & windowTitle
`;
}

async function teamsStageReply(args = {}) {
  if (process.platform !== 'darwin' && args.dryRun !== true) {
    return { ok: false, message: 'Microsoft Teams compose assistance is only available on macOS.', platform: process.platform };
  }
  const target = teamsTargetFromArgs(args);
  const body = teamsDraftBodyFromArgs(args);
  const requireTargetMatch = args.requireTargetMatch === true;
  if (!target) return { ok: false, message: 'teams_stage_reply requires a Teams chat/person/channel label in recipient.' };
  if (/[\r\n]/.test(target)) return { ok: false, message: 'The Teams recipient or target must be a single line.' };
  if (!body) return { ok: false, message: 'teams_stage_reply requires a draft message body.' };

  if (args.dryRun === true) {
    const windowTitle = textValue(args.windowTitle || 'Microsoft Teams');
    const verification = teamsTargetVerification(target, windowTitle);
    if (requireTargetMatch && verification !== 'matched') {
      return {
        ok: false,
        status: 'target_not_verified',
        message: `Teams dry run could not verify ${target} from window title "${windowTitle}".`,
        recipient: target,
        windowTitle,
        targetVerification: verification,
      };
    }
    pendingTeamsReply = { target, body, createdAt: Date.now(), windowTitle, targetVerification: verification, dryRun: true };
    return {
      ok: true,
      staged: true,
      needsConfirmation: true,
      dryRun: true,
      message: `Teams reply staged for ${target} in dry run. Review the draft, then say "send it" to confirm.`,
      recipient: target,
      preview: body,
      windowTitle,
      targetVerification: verification,
    };
  }

  try {
    const { stdout } = await execFileAsync('osascript', ['-e', teamsDraftScript(target, body, requireTargetMatch)], { timeout: 12000 });
    const [, windowTitle = ''] = String(stdout || '').trim().split('\t');
    const verification = teamsTargetVerification(target, windowTitle);
    pendingTeamsReply = { target, body, createdAt: Date.now(), windowTitle, targetVerification: verification, dryRun: false };
    return {
      ok: true,
      staged: true,
      needsConfirmation: true,
      message: verification === 'matched'
        ? `Drafted a Teams reply for ${target}. Review or edit it in Teams, then say "send it" to confirm.`
        : `Drafted a Teams reply for ${target}. Teams did not expose enough window context to verify the chat, so review the visible compose box before saying "send it".`,
      recipient: target,
      preview: body,
      windowTitle,
      targetVerification: verification,
    };
  } catch (error) {
    return { ok: false, message: teamsPermissionError(error, 'Could not draft into Microsoft Teams.') };
  }
}

async function teamsSendStagedReply(args = {}) {
  if (args.confirmed !== true) {
    return { ok: false, status: 'confirmation_required', message: 'teams_send_staged_reply requires explicit confirmation.' };
  }
  if (!pendingTeamsReply || Date.now() - pendingTeamsReply.createdAt > PENDING_TEAMS_REPLY_TTL_MS) {
    return { ok: false, message: 'No recent staged Teams reply is waiting for confirmation. Ask Jasper to draft the Teams reply again.' };
  }

  const requestedTarget = teamsTargetFromArgs(args);
  if (requestedTarget && requestedTarget.toLowerCase() !== pendingTeamsReply.target.toLowerCase()) {
    return {
      ok: false,
      message: `The confirmed Teams target does not match the staged reply for ${pendingTeamsReply.target}. Stage the reply again before sending.`,
    };
  }

  const staged = pendingTeamsReply;
  if (args.dryRun === true || staged.dryRun === true) {
    pendingTeamsReply = null;
    return {
      ok: true,
      dryRun: true,
      sent: false,
      message: `Teams send dry run passed for the staged reply to ${staged.target}.`,
      recipient: staged.target,
      windowTitle: staged.windowTitle,
      targetVerification: staged.targetVerification,
    };
  }

  try {
    const { stdout } = await execFileAsync('osascript', ['-e', teamsSendScript(staged.target, args.requireTargetMatch === true)], { timeout: 10000 });
    const [, method = 'unknown', windowTitle = ''] = String(stdout || '').trim().split('\t');
    pendingTeamsReply = null;
    return {
      ok: true,
      sent: true,
      message: `Sent the staged Teams reply to ${staged.target}.`,
      recipient: staged.target,
      method,
      windowTitle,
      targetVerification: teamsTargetVerification(staged.target, windowTitle),
    };
  } catch (error) {
    return { ok: false, message: teamsPermissionError(error, 'Could not send the staged Microsoft Teams reply.') };
  }
}

async function sendMessage(args = {}) {
  const confirmed = args.confirmed === true;
  let recipient = String(args.recipient || args.to || args.contact || args.phone || args.email || '').trim();
  let body = String(args.message || args.text || args.body || args.content || '').trim();

  if (confirmed && pendingMessage && Date.now() - pendingMessage.createdAt <= PENDING_MESSAGE_TTL_MS) {
    recipient = recipient || pendingMessage.recipient;
    body = body || pendingMessage.body;
  }

  if (!recipient) return { ok: false, message: 'A recipient phone number, email, or Messages buddy is required.' };
  if (/[\r\n]/.test(recipient)) return { ok: false, message: 'The Messages recipient must be a single line.' };
  if (!body) return { ok: false, message: 'Message text is required before sending.' };

  if (!confirmed) {
    pendingMessage = { recipient, body, createdAt: Date.now() };
    return {
      ok: true,
      staged: true,
      needsConfirmation: true,
      message: `Ready to send message to ${recipient}. Say "confirm message" when you want Jasper to send it.`,
      recipient,
      preview: body,
    };
  }

  if (pendingMessage && Date.now() - pendingMessage.createdAt <= PENDING_MESSAGE_TTL_MS) {
    const requestedRecipient = recipient;
    const requestedBody = body;
    recipient = pendingMessage.recipient;
    body = pendingMessage.body;
    if (requestedRecipient && requestedRecipient !== recipient) {
      return {
        ok: false,
        message: `The confirmed recipient does not match the staged message to ${recipient}. Stage the message again before confirming.`,
      };
    }
    if (requestedBody && requestedBody !== body) {
      return {
        ok: false,
        message: 'The confirmed message text does not match the staged message. Stage the message again before confirming.',
      };
    }
  } else {
    return {
      ok: false,
      message: 'No recent staged message is waiting for confirmation. Ask Jasper to stage the message again.',
    };
  }

  const script = `
tell application "Messages"
  set targetService to first service whose service type = iMessage
  set targetBuddy to buddy "${escapeAppleScriptIdentifier(recipient)}" of targetService
  send "${escapeAppleScriptString(body)}" to targetBuddy
end tell
`;

  try {
    await execFileAsync('osascript', ['-e', script], { timeout: 15000 });
    pendingMessage = null;
    return { ok: true, message: `Sent message to ${recipient}.`, recipient };
  } catch (error) {
    const details = error?.stderr || error?.message || String(error);
    return {
      ok: false,
      message: `Could not send through Messages. Use a phone number or iMessage email, and allow Automation access for the local agent if macOS prompts. Details: ${details}`,
    };
  }
}

async function readMessages(args = {}) {
  if (!(await pathExists(MESSAGES_DB_PATH))) {
    return { ok: false, message: `Messages database was not found at ${MESSAGES_DB_PATH}.` };
  }

  const limit = Math.max(1, Math.min(25, Number(args.limit || 5)));
  const query = String(args.query || args.search || '').trim();
  const contact = String(args.contact || args.sender || args.recipient || args.from || '').trim();
  const includeSent = args.includeSent !== false;
  const where = [
    "m.text IS NOT NULL",
    "trim(m.text) != ''",
  ];

  if (!includeSent) where.push('m.is_from_me = 0');

  if (query) {
    const term = `%${escapeSqlString(query.toLowerCase())}%`;
    where.push(`(lower(m.text) LIKE '${term}' OR lower(ifnull(h.id, '')) LIKE '${term}' OR lower(ifnull(c.display_name, '')) LIKE '${term}')`);
  }

  if (contact) {
    const term = `%${escapeSqlString(contact.toLowerCase())}%`;
    where.push(`(lower(ifnull(h.id, '')) LIKE '${term}' OR lower(ifnull(c.display_name, '')) LIKE '${term}')`);
  }

  const sql = `
SELECT
  m.ROWID AS id,
  ifnull(h.id, '') AS handle,
  ifnull(c.display_name, '') AS chat,
  m.text AS text,
  m.is_from_me AS isFromMe,
  datetime((m.date / 1000000000) + 978307200, 'unixepoch') AS createdUtc
FROM message m
LEFT JOIN handle h ON m.handle_id = h.ROWID
LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
LEFT JOIN chat c ON c.ROWID = cmj.chat_id
WHERE ${where.join(' AND ')}
GROUP BY m.ROWID
ORDER BY m.date DESC
LIMIT ${limit};
`;

  try {
    const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', MESSAGES_DB_PATH, sql], { timeout: 8000, maxBuffer: 5_000_000 });
    const rows = JSON.parse(stdout || '[]');
    const messages = rows.map(row => {
      const createdDate = row.createdUtc ? new Date(`${row.createdUtc}Z`) : null;
      return {
        id: row.id,
        from: row.isFromMe ? 'me' : row.handle || row.chat || 'unknown',
        toOrChat: row.isFromMe ? row.handle || row.chat || 'unknown' : row.chat || '',
        direction: row.isFromMe ? 'sent' : 'received',
        text: String(row.text || ''),
        createdUtc: createdDate ? createdDate.toISOString() : '',
        createdLocal: createdDate ? new Intl.DateTimeFormat('en-US', {
          timeZone: DEFAULT_TIMEZONE,
          dateStyle: 'medium',
          timeStyle: 'short',
        }).format(createdDate) : '',
      };
    });

    return {
      ok: true,
      message: messages.length ? `Found ${messages.length} recent message${messages.length === 1 ? '' : 's'}.` : 'No matching text messages found.',
      messages,
      database: MESSAGES_DB_PATH,
    };
  } catch (error) {
    const details = error?.stderr || error?.message || String(error);
    return {
      ok: false,
      message: `Could not read Messages. Grant Full Disk Access to the terminal/app running JASPER, then try again. Details: ${details}`,
    };
  }
}

function setupDiagnosticRecord({
  connectorId,
  connectorName,
  status,
  ok = false,
  message,
  checks = [],
  setupSteps = [],
  localAction = null,
  details = '',
}) {
  return {
    connectorId,
    connectorName,
    status,
    ok,
    message,
    checks,
    setupSteps,
    localAction,
    details,
    checkedAt: new Date().toISOString(),
  };
}

async function messagesSetupDiagnostic() {
  const setupSteps = [
    'Open macOS System Settings > Privacy & Security > Full Disk Access.',
    'Grant Full Disk Access to the app or terminal process running Jasper local agent.',
    'Restart Jasper local agent after changing the permission.',
  ];

  if (process.platform !== 'darwin') {
    return setupDiagnosticRecord({
      connectorId: 'mac-messages',
      connectorName: 'Mac Messages',
      status: 'unavailable',
      message: 'Mac Messages diagnostics are only available on macOS.',
      checks: [{ label: 'macOS host', status: 'failed' }],
      setupSteps,
    });
  }

  if (!(await pathExists(MESSAGES_DB_PATH))) {
    return setupDiagnosticRecord({
      connectorId: 'mac-messages',
      connectorName: 'Mac Messages',
      status: 'missing-database',
      message: `Messages database was not found at ${MESSAGES_DB_PATH}.`,
      checks: [
        { label: 'Messages database exists', status: 'failed' },
        { label: 'Full Disk Access permits read', status: 'not-run' },
      ],
      setupSteps,
    });
  }

  try {
    const sql = 'SELECT count(*) AS messageCount FROM message;';
    const { stdout } = await execFileAsync('sqlite3', ['-readonly', '-json', MESSAGES_DB_PATH, sql], { timeout: 5000, maxBuffer: 200_000 });
    const rows = JSON.parse(stdout || '[]');
    const messageCount = Number(rows?.[0]?.messageCount || 0);
    return setupDiagnosticRecord({
      connectorId: 'mac-messages',
      connectorName: 'Mac Messages',
      status: 'ready',
      ok: true,
      message: 'Messages database is readable. Full Disk Access appears available for Jasper.',
      checks: [
        { label: 'Messages database exists', status: 'pass' },
        { label: 'Full Disk Access permits read', status: 'pass' },
        { label: 'Message count query', status: 'pass' },
      ],
      setupSteps,
      details: `${messageCount} Messages rows visible to the local diagnostic query.`,
    });
  } catch (error) {
    const details = redact(error?.stderr || error?.message || String(error), 800);
    const permissionLike = /operation not permitted|authorization|privacy|unable to open database|full disk/i.test(details);
    return setupDiagnosticRecord({
      connectorId: 'mac-messages',
      connectorName: 'Mac Messages',
      status: permissionLike ? 'needs-user-permission' : 'failed',
      message: permissionLike
        ? 'Messages database exists, but Jasper cannot read it yet. Grant Full Disk Access and restart the local agent.'
        : 'Messages diagnostic failed before confirming database readability.',
      checks: [
        { label: 'Messages database exists', status: 'pass' },
        { label: 'Full Disk Access permits read', status: permissionLike ? 'needs-attention' : 'failed' },
      ],
      setupSteps,
      details,
    });
  }
}

// Live permission checks for the Setup Gaps list, cached for a minute so a
// dashboard refresh does not start new processes each time.
const SETUP_ACCESS_CACHE_MS = 60_000;
const setupAccessCache = new Map();
function cachedSetupAccess(key, probe) {
  const hit = setupAccessCache.get(key);
  if (hit && Date.now() - hit.at < SETUP_ACCESS_CACHE_MS) return hit.value;
  const value = probe().catch(() => ({}));
  setupAccessCache.set(key, { at: Date.now(), value });
  return value;
}

// Can Jasper read the Messages database? Reads one row id, no message text.
function messagesAccessStatus() {
  if (process.platform !== 'darwin') return Promise.resolve({});
  return cachedSetupAccess('messages', async () => {
    if (!(await pathExists(MESSAGES_DB_PATH))) return { readable: false, reason: 'missing-database' };
    try {
      await execFileAsync('sqlite3', ['-readonly', MESSAGES_DB_PATH, 'SELECT ROWID FROM message LIMIT 1;'], { timeout: 5000, maxBuffer: 64_000 });
      return { readable: true };
    } catch {
      return { readable: false, reason: 'not-permitted' };
    }
  });
}

// Does the app running Jasper have Accessibility (needed to draft Teams
// replies)? Asking System Events for the Dock's UI is refused without it.
function teamsAccessStatus() {
  if (process.platform !== 'darwin') return Promise.resolve({});
  return cachedSetupAccess('teams', async () => {
    try {
      await execFileAsync('osascript', ['-e', 'tell application "System Events" to tell process "Dock" to count UI elements'], { timeout: 5000 });
      return { accessibility: true };
    } catch (error) {
      const details = String(error?.stderr || error?.message || '');
      return { accessibility: /-1719|-25211|assistive access/i.test(details) ? false : null };
    }
  });
}

async function teamsSetupDiagnostic() {
  const setupSteps = [
    'Open Microsoft Teams to the target chat or channel.',
    'Open macOS System Settings > Privacy & Security > Accessibility and Automation.',
    'Grant permissions to the app or terminal process running Jasper local agent when macOS prompts.',
  ];
  const result = await teamsStatus({});
  if (!result.ok) {
    return setupDiagnosticRecord({
      connectorId: 'microsoft-teams',
      connectorName: 'Microsoft Teams',
      status: 'needs-user-permission',
      message: result.message || 'Teams status could not be checked.',
      checks: [
        { label: 'System Events accessibility check', status: 'needs-attention' },
        { label: 'Teams app running', status: 'unknown' },
      ],
      setupSteps,
    });
  }

  if (!result.appRunning) {
    return setupDiagnosticRecord({
      connectorId: 'microsoft-teams',
      connectorName: 'Microsoft Teams',
      status: 'needs-app-running',
      message: 'Microsoft Teams is not running. Open Teams to the target chat, then rerun diagnostics.',
      checks: [
        { label: 'System Events accessibility check', status: 'pass' },
        { label: 'Teams app running', status: 'needs-attention' },
      ],
      setupSteps,
    });
  }

  return setupDiagnosticRecord({
    connectorId: 'microsoft-teams',
    connectorName: 'Microsoft Teams',
    status: result.frontmost ? 'ready' : 'needs-target-window',
    ok: result.frontmost,
    message: result.frontmost
      ? 'Microsoft Teams is running and frontmost. Jasper can inspect the visible Teams window state.'
      : 'Microsoft Teams is running, but it is not frontmost. Bring the target chat window forward before staging replies.',
    checks: [
      { label: 'System Events accessibility check', status: 'pass' },
      { label: 'Teams app running', status: 'pass' },
      { label: 'Teams frontmost target', status: result.frontmost ? 'pass' : 'needs-attention' },
    ],
    setupSteps,
    details: result.windowTitle ? `Front window: ${result.windowTitle}` : '',
  });
}

async function gmailSetupDiagnostic() {
  const setupSteps = [
    "Jasper's Google OAuth app must be configured by the app owner before users connect Gmail.",
    'Click Connect Gmail and approve access in the Google browser window.',
    'Refresh profiles after the OAuth callback stores the local token.',
  ];
  const result = await emailStore.status({}).catch(() => ({ ok: false, status: 'status-unavailable', message: 'Gmail status is temporarily unavailable. Check local storage access and retry.' }));
  if (['private-data-unreadable', 'status-unavailable'].includes(result.status)) {
    return setupDiagnosticRecord({
      connectorId: 'gmail', connectorName: 'Gmail / Google Workspace', status: 'needs-attention', ok: false,
      message: result.message, checks: [{ label: 'Local Gmail account status', status: 'needs-attention' }],
      setupSteps: [result.status === 'private-data-unreadable' ? 'Preserve the local files and restore or repair the damaged connection data before changing accounts.' : 'Check local storage access and retry status. Do not reconfigure OAuth based on an unavailable status.'],
      localAction: null, details: result.status,
    });
  }
  const accountCount = Array.isArray(result.accounts) ? result.accounts.filter(account => account.connected).length : 0;
  const setup = result.setup || {};
  const diagnosticStatus = result.ready
    ? 'ready'
    : result.setupState === 'approval-needed'
      ? 'needs-user-permission'
      : 'needs-configuration';
  const redirectStatus = setup.redirectUriRegistered === false
    ? 'needs-attention'
    : setup.redirectUriRegistered === true
      ? 'pass'
      : setup.redirectUri
        ? 'unknown'
        : 'needs-attention';
  return setupDiagnosticRecord({
    connectorId: 'gmail',
    connectorName: 'Gmail / Google Workspace',
    status: diagnosticStatus,
    ok: Boolean(result.ready),
    message: result.message || (result.ready ? 'Gmail is ready.' : 'Gmail OAuth setup is required.'),
    checks: [
      { label: 'Jasper Google OAuth app configured', status: setup.oauthAppConfigured ? 'pass' : 'needs-attention' },
      { label: 'Authorized redirect URI', status: redirectStatus },
      { label: 'OAuth token configured', status: result.ready ? 'pass' : 'needs-attention' },
      { label: 'Connected Gmail accounts', status: accountCount > 0 ? 'pass' : 'needs-attention' },
    ],
    setupSteps,
    localAction: result.ready ? null : {
      label: 'Connect Gmail',
      action: 'start_email_oauth',
      args: {},
      requiresConfirmation: false,
    },
    details: setup.redirectUri ? `Redirect URI: ${setup.redirectUri}${setup.redirectUriWarning ? `; ${setup.redirectUriWarning}` : ''}` : '',
  });
}

async function profileSetupDiagnostics(args = {}) {
  const connectorId = String(args.connectorId || args.id || '').trim();
  const profileId = String(args.profileId || '').trim();
  const requested = new Set();
  if (connectorId) requested.add(connectorId);
  if (profileId) {
    const guide = await competitiveFeatures.profileSetupGuide({ profileId });
    for (const step of guide.setupSteps || []) requested.add(step.connectorId);
  }
  if (!requested.size) {
    requested.add('mac-messages');
    requested.add('microsoft-teams');
    requested.add('gmail');
  }

  const diagnostics = [];
  for (const id of requested) {
    if (id === 'mac-messages') diagnostics.push(await messagesSetupDiagnostic());
    else if (id === 'microsoft-teams') diagnostics.push(await teamsSetupDiagnostic());
    else if (id === 'gmail') diagnostics.push(await gmailSetupDiagnostic());
    else diagnostics.push(setupDiagnosticRecord({
      connectorId: id,
      connectorName: id,
      status: 'unsupported',
      message: `No guided diagnostic is implemented for ${id} yet.`,
      checks: [{ label: 'Diagnostic implemented', status: 'not-run' }],
    }));
  }

  const ready = diagnostics.filter(item => item.status === 'ready').length;
  return {
    ok: true,
    message: `Setup diagnostics complete: ${ready}/${diagnostics.length} ready.`,
    profileId,
    connectorId,
    diagnostics,
    summary: {
      total: diagnostics.length,
      ready,
      needsAttention: diagnostics.filter(item => item.status !== 'ready').length,
      runnable: diagnostics.filter(item => item.localAction).length,
    },
  };
}

function publicSupportPath(value) {
  const raw = String(value || '');
  if (!raw) return '';
  const home = os.homedir();
  return raw
    .replaceAll(home, '~')
    .replaceAll(PROJECT_ROOT, '$JASPER_APP_ROOT')
    .replaceAll(RUNTIME_ROOT, '$JASPER_RUNTIME_ROOT')
    .replaceAll(STORAGE_ROOT, '$JASPER_MEMORY_ROOT');
}

function supportMessage(value, maxLength = 700) {
  return redact(publicSupportPath(value), maxLength);
}

function setupDiagnosticsForSupport(result = {}) {
  const diagnostics = Array.isArray(result.diagnostics) ? result.diagnostics : [];
  return {
    ok: Boolean(result.ok),
    message: supportMessage(result.message || ''),
    summary: result.summary || {},
    diagnostics: diagnostics.map(item => ({
      connectorId: String(item.connectorId || ''),
      connectorName: String(item.connectorName || ''),
      status: String(item.status || ''),
      ok: Boolean(item.ok),
      message: supportMessage(item.message || ''),
      checks: Array.isArray(item.checks)
        ? item.checks.map(check => ({
            label: String(check.label || ''),
            status: String(check.status || ''),
          }))
        : [],
      setupSteps: Array.isArray(item.setupSteps)
        ? item.setupSteps.map(step => supportMessage(step, 300))
        : [],
      localAction: item.localAction
        ? {
            label: String(item.localAction.label || ''),
            action: String(item.localAction.action || ''),
            requiresConfirmation: Boolean(item.localAction.requiresConfirmation),
          }
        : null,
    })),
  };
}

function gmailStatusForSupport(result = {}) {
  const accounts = Array.isArray(result.accounts) ? result.accounts : [];
  const connectedAccounts = accounts.filter(account => account?.connected).length;
  return {
    ok: Boolean(result.ok),
    ready: Boolean(result.ready),
    configured: Boolean(result.configured),
    setupState: String(result.setupState || ''),
    userActionRequired: Boolean(result.userActionRequired),
    ownerActionRequired: Boolean(result.ownerActionRequired),
    connectedAccounts,
    totalAccounts: accounts.length,
    message: supportMessage(result.message || ''),
    setup: {
      redirectUri: result.setup?.redirectUri || '',
      clientIdEnv: result.setup?.clientIdEnv || 'GOOGLE_CLIENT_ID',
      clientIdConfigured: Boolean(result.setup?.clientIdConfigured),
      oauthAppConfigured: Boolean(result.setup?.oauthAppConfigured),
      clientSecretOptional: Boolean(result.setup?.clientSecretOptional),
      redirectUriRegistered: result.setup?.redirectUriRegistered ?? null,
      redirectUriWarning: supportMessage(result.setup?.redirectUriWarning || ''),
      requiredScopes: Array.isArray(result.setup?.requiredScopes) ? result.setup.requiredScopes : [],
      userAction: supportMessage(result.setup?.userAction || ''),
      ownerAction: supportMessage(result.setup?.ownerAction || ''),
    },
  };
}

function runtimeStatusForSupport(result = {}) {
  const runtime = result.runtime || {};
  const jobs = Array.isArray(runtime.workflowJobs) ? runtime.workflowJobs : [];
  const jobPhases = jobs.reduce((counts, job) => {
    const key = String(job.phase || job.status || 'unknown');
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {});
  return {
    ok: Boolean(result.ok),
    message: supportMessage(result.message || ''),
    localAgent: {
      baseUrl: runtime.localAgent?.baseUrl || LOCAL_AGENT_BASE_URL,
      uptimeSeconds: runtime.localAgent?.uptimeSeconds || Math.round(process.uptime()),
      pid: runtime.localAgent?.pid || process.pid,
      node: runtime.localAgent?.node || process.version,
      slowActionLogMs: runtime.localAgent?.slowActionLogMs || LOCAL_AGENT_SLOW_ACTION_LOG_MS,
    },
    ui: {
      url: runtime.ui?.url || getJasperUiUrl(),
      managed: Boolean(runtime.ui?.managed),
    },
    storage: {
      projectRoot: publicSupportPath(runtime.storage?.projectRoot || PROJECT_ROOT),
      storageRoot: publicSupportPath(runtime.storage?.storageRoot || STORAGE_ROOT),
      indexDir: publicSupportPath(runtime.storage?.indexDir || INDEX_DIR),
    },
    providers: {
      openaiTextModel: runtime.providers?.openaiTextModel || currentOpenAITextModel(),
      openaiRealtimeModel: runtime.providers?.openaiRealtimeModel || currentOpenAIRealtimeModel(),
      openaiConfigured: Boolean(runtime.providers?.openaiConfigured),
      geminiConfigured: Boolean(runtime.providers?.geminiConfigured),
      elevenLabsConfigured: Boolean(runtime.providers?.elevenLabsConfigured),
    },
    security: {
      ok: Boolean(runtime.security?.ok),
      score: runtime.security?.score,
      color: runtime.security?.color,
      killSwitch: Boolean(runtime.security?.killSwitch),
      host: runtime.security?.host || HOST,
      signalCount: Array.isArray(runtime.security?.signals) ? runtime.security.signals.length : 0,
    },
    adapters: {
      orchestration: {
        ok: Boolean(runtime.orchestration?.ok),
        message: supportMessage(runtime.orchestration?.message || ''),
      },
      wave: {
        ok: Boolean(runtime.wave?.ok),
        configured: Boolean(runtime.wave?.configured),
        message: supportMessage(runtime.wave?.message || ''),
      },
      waveApi: {
        ok: Boolean(runtime.waveApi?.ok),
        configured: Boolean(runtime.waveApi?.configured),
        message: supportMessage(runtime.waveApi?.message || ''),
      },
      ob1: {
        ok: Boolean(runtime.ob1?.ok),
        configured: Boolean(runtime.ob1?.configured),
        message: supportMessage(runtime.ob1?.message || ''),
      },
    },
    notifications: runtime.notifications || {},
    workflowJobs: {
      recentCount: jobs.length,
      phases: jobPhases,
    },
  };
}

function trustCenterForSupport(result = {}) {
  const security = result.security || {};
  const auditSummary = result.auditSummary || result.summary || {};
  return {
    ok: Boolean(result.ok),
    message: supportMessage(result.message || ''),
    security: {
      score: security.score,
      color: security.color,
      killSwitch: Boolean(security.killSwitch),
      host: security.host || HOST,
      startedAt: security.startedAt || '',
      signals: Array.isArray(security.signals)
        ? security.signals.map(signal => ({
            id: String(signal.id || ''),
            label: String(signal.label || ''),
            state: supportMessage(signal.state || '', 240),
            severity: String(signal.severity || ''),
          }))
        : [],
    },
    auditSummary,
  };
}

function nativeContextForSupport(result = {}) {
  const nativeContext = result.nativeContext || {};
  const permissions = Array.isArray(nativeContext.permissionMatrix) ? nativeContext.permissionMatrix : [];
  return {
    ok: Boolean(result.ok),
    message: supportMessage(result.message || ''),
    ready: Boolean(nativeContext.ready || result.ready),
    permissionMatrix: permissions.map(item => ({
      permission: String(item.permission || item.id || ''),
      status: String(item.status || ''),
      requiredFor: String(item.requiredFor || ''),
      repairHint: supportMessage(item.repairHint || item.hint || '', 300),
    })),
  };
}

function supervisorStatusForSupport(result = {}) {
  return {
    ok: Boolean(result.ok),
    message: supportMessage(result.message || ''),
    agents: Array.isArray(result.agents)
      ? result.agents.map(agent => ({
          id: String(agent.id || ''),
          status: String(agent.status || ''),
          url: String(agent.url || ''),
          port: agent.port || null,
          pid: agent.pid || null,
          managed: Boolean(agent.managed),
          type: String(agent.type || ''),
        }))
      : [],
  };
}

function supportResult(result) {
  if (result.status === 'fulfilled') return result.value || {};
  return {
    ok: false,
    message: supportMessage(result.reason instanceof Error ? result.reason.message : String(result.reason || 'Diagnostic failed.')),
  };
}

async function collectSupportBundle(args = {}) {
  const includeSetupDiagnostics = args.setupDiagnostics === true;
  const [
    runtimeResult,
    supervisorResult,
    emailResult,
    nativeResult,
    trustResult,
    setupResult,
  ] = await Promise.allSettled([
    runtimeStatus({}),
    supervisorStatus({}),
    emailStore.status({}),
    competitiveFeatures.nativeContextStatus({}),
    competitiveFeatures.trustCenterStatus({}),
    includeSetupDiagnostics ? profileSetupDiagnostics({}) : Promise.resolve({ ok: true, message: 'Setup diagnostics skipped.', diagnostics: [], summary: {} }),
  ]);

  const bundle = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    product: 'Jasper Alpha',
    appVersion: PACKAGE_VERSION,
    build: BUILD_IDENTITY,
    buildDiagnostic: BUILD_IDENTITY_DIAGNOSTIC,
    helperReadiness: readinessDiagnostics.readDiagnostic(process.env.JASPER_DESKTOP_READINESS_PATH, { packaged: process.env.JASPER_PACKAGED_APP === '1' }),
    supportUse: 'Share this file with Jasper support. It is intended to contain status, counts, setup states, and redacted paths, not message bodies, screen contents, provider keys, or OAuth tokens.',
    redaction: {
      localPathsUseTilde: true,
      secretsIncluded: false,
      messageBodiesIncluded: false,
      screenCaptureIncluded: false,
      gmailAddressesIncluded: false,
    },
    system: {
      platform: process.platform,
      arch: process.arch,
      osRelease: os.release(),
      node: process.version,
      pid: process.pid,
      alphaApp: process.env.JASPER_ALPHA_APP === '1',
      ports: {
        localAgent: PORT,
        ui: process.env.JASPER_UI_PORT || AUTONOMY_DEV_PORT || 3001,
      },
      paths: {
        runtimeRoot: publicSupportPath(RUNTIME_ROOT),
        storageRoot: publicSupportPath(STORAGE_ROOT),
        diagnosticsDir: publicSupportPath(SUPPORT_BUNDLES_DIR),
      },
    },
    runtime: runtimeStatusForSupport(supportResult(runtimeResult)),
    supervisor: supervisorStatusForSupport(supportResult(supervisorResult)),
    gmail: gmailStatusForSupport(supportResult(emailResult)),
    nativeContext: nativeContextForSupport(supportResult(nativeResult)),
    trustCenter: trustCenterForSupport(supportResult(trustResult)),
    setupDiagnostics: setupDiagnosticsForSupport(supportResult(setupResult)),
  };

  await fs.mkdir(SUPPORT_BUNDLES_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `jasper-support-${stamp}-${createId('bundle').slice(-6)}.json`;
  const filePath = path.join(SUPPORT_BUNDLES_DIR, fileName);
  await atomicWriteFile(filePath, `${JSON.stringify(bundle, null, 2)}\n`);

  const needsAttention =
    (bundle.setupDiagnostics.summary?.needsAttention || 0) +
    (bundle.runtime.security?.killSwitch ? 1 : 0) +
    (bundle.gmail.ready ? 0 : 1);

  return {
    ok: true,
    message: `Created Jasper support diagnostics bundle${needsAttention ? ` with ${needsAttention} setup item${needsAttention === 1 ? '' : 's'} needing attention` : ''}.`,
    path: filePath,
    publicPath: publicSupportPath(filePath),
    artifactUrl: artifactUrlForPath(filePath),
    summary: {
      generatedAt: bundle.generatedAt,
      setupNeedsAttention: bundle.setupDiagnostics.summary?.needsAttention || 0,
      gmailReady: bundle.gmail.ready,
      killSwitch: bundle.runtime.security?.killSwitch || false,
      localAgentUptimeSeconds: bundle.runtime.localAgent?.uptimeSeconds || 0,
      fileName,
    },
  };
}

function ob1CanonicalTypeFor(kind, record = {}, event = 'saved') {
  if (event === 'completed') return 'task';
  if (kind === 'todo' || kind === 'reminder') return 'task';
  if (kind === 'meeting') return 'meeting';
  if (kind === 'calendar') return 'reference';
  if (kind === 'memory') {
    const category = String(record.category || '').toLowerCase();
    if (category.includes('decision')) return 'decision';
    if (category.includes('lesson') || category.includes('learning') || category.includes('insight')) return 'lesson';
    if (category.includes('people') || category.includes('person') || category.includes('contact')) return 'person_note';
    if (category.includes('project')) return 'reference';
  }
  return 'reference';
}

function ob1MirrorContent(kind, record = {}, event = 'saved') {
  const title = String(record.title || record.summary || record.id || `${kind} ${event}`).trim();
  const type = ob1CanonicalTypeFor(kind, record, event);
  const lines = [
    `[Jasper ${kind} ${event}] ${title}`,
    '',
    `Source: Jasper local agent`,
    `Jasper kind: ${kind}`,
    `OB1 type: ${type}`,
    record.id ? `Jasper id: ${record.id}` : '',
    record.createdAt ? `Created at: ${record.createdAt}` : '',
    record.completedAt ? `Completed at: ${record.completedAt}` : '',
    record.source ? `Original source: ${record.source}` : '',
    record.category ? `Category: ${record.category}` : '',
    Array.isArray(record.tags) && record.tags.length ? `Tags: ${record.tags.join(', ')}` : '',
    record.importance ? `Importance: ${record.importance}` : '',
    record.priority ? `Priority: ${record.priority}` : '',
    record.dueDate ? `Due: ${record.dueDate}` : '',
    record.startDate ? `Starts: ${record.startDate}` : '',
    record.endDate ? `Ends: ${record.endDate}` : '',
    record.calendarName ? `Calendar: ${record.calendarName}` : '',
    record.location ? `Location: ${record.location}` : '',
    record.path ? `Local wiki path: ${record.path}` : '',
    record.sourcePath ? `Local source path: ${record.sourcePath}` : '',
    '',
  ].filter(Boolean);

  if (kind === 'meeting') {
    const actionItems = Array.isArray(record.actionItems) ? record.actionItems : [];
    lines.push('Summary:', String(record.summary || 'No summary saved.').trim());
    lines.push('');
    lines.push('Action items:');
    lines.push(actionItems.length
      ? actionItems.map(item => `- ${item?.title || String(item)}${item?.dueDate ? ` (due ${item.dueDate})` : ''}`).join('\n')
      : '- None');
  } else if (kind === 'calendar') {
    lines.push('Calendar summary:');
    lines.push(`${title}${record.startDate ? ` starts ${record.startDate}` : ''}${record.endDate ? ` and ends ${record.endDate}` : ''}${record.location ? ` at ${record.location}` : ''}.`);
  } else {
    const body = String(record.content || record.notes || '').trim();
    if (body) {
      lines.push('Content:');
      lines.push(body);
    }
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Mirrors a record to every enabled external memory connector (OB1 plus any
// user-configured MCP memory servers). Returns the OB1-shaped result for
// existing callers, extended with the full per-connector fan-out outcome.
async function mirrorRecordToOB1(kind, record = {}, event = 'saved', indexName = '') {
  const fanout = await memoryConnectors.mirrorRecord(kind, record, event, { indexName });
  return {
    ...fanout.ob1Mirror,
    connectorMirrors: fanout.connectorMirrors,
    mirroredTo: fanout.mirroredTo,
  };
}

// ---------------------------------------------------------------------------
// Memory storage location (user-configurable vault root)
// ---------------------------------------------------------------------------

async function getMemoryStorageConfig() {
  const [connectors, queue, isObsidianVault] = await Promise.all([
    memoryConnectors.listConnectors(),
    memoryConnectors.queueStatus().catch(() => ({ size: 0, items: [] })),
    detectObsidianVault(STORAGE_ROOT),
  ]);
  return {
    ok: true,
    message: `Memories are stored at ${STORAGE_ROOT}${isObsidianVault ? ' (an Obsidian vault)' : ''}.`,
    storage: {
      root: STORAGE_ROOT,
      source: storageRootSource,
      envOverride: storageRootSource.startsWith('env:'),
      isObsidianVault,
      configPath: appConfigPath(),
      switchModes: [...STORAGE_SWITCH_MODES],
      pendingStorageSwitch: (await loadAppConfig()).pendingStorageSwitch || null,
      restartRequired: Boolean((await loadAppConfig()).pendingStorageSwitch),
      startupError: storageStartupError,
    },
    connectors,
    mirrorQueue: queue,
  };
}

async function setMemoryStorageRoot() {
  return { ok: false, status: 'dashboard_confirmation_required', message: 'Open Memory settings to review and confirm storage changes, retained-vault reattachment, or pending-change cancellation. Assistant-supplied confirmation cannot schedule a storage switch.' };
}

async function listMemoryConnectorsAction() {
  const [connectors, queue] = await Promise.all([
    memoryConnectors.listConnectors(),
    memoryConnectors.queueStatus().catch(() => ({ size: 0, items: [] })),
  ]);
  return {
    ok: true,
    message: `Found ${connectors.length} memory connector${connectors.length === 1 ? '' : 's'} (${connectors.filter(item => item.mirrorEnabled).length} mirroring).`,
    connectors,
    mirrorQueue: queue,
    presets: Object.keys(memoryConnectors.presets),
  };
}

async function syncMemoryRecordFiles(records, previousRecords = []) {
  const removedPaths = [];
  const maintenanceWarnings = [];
  const retainedPaths = new Set();
  const previousById = new Map(previousRecords.filter(Boolean).map(record => [record.id, record]));
  const byId = new Map(records.filter(Boolean).map(record => [record.id, record]));
  const snapshotPath = id => path.join(INDEX_DIR, 'memory-records', `${encodeURIComponent(String(id))}.md`);
  const topicFields = ['title', 'content', 'category', 'importance', 'tags', 'createdAt', 'sourcePath', 'path', 'status', 'archivedAt', 'deletedAt'];
  for (const record of records.filter(Boolean)) {
    const previous = previousById.get(record.id);
    // Missing metadata alone is not a migration request. Only a new or directly
    // edited topic gets a path; unrelated and relation-only legacy rows stay put.
    const topicEdited = previous && topicFields.some(field => JSON.stringify(record[field]) !== JSON.stringify(previous[field]));
    if (!previous || record.title !== previous.title || record.category !== previous.category || (!record.path && topicEdited)) {
      record.path = path.join(wikiAreaForCategory(record.category), `${slugify(record.title)}.md`);
    }
  }
  for (const record of records.filter(Boolean)) {
    const existing = (Array.isArray(record.relatedMemories) ? record.relatedMemories : []).filter(Boolean);
    const summaryById = new Map(existing.map(item => [item.id, item]));
    const relationIds = Array.isArray(record.relatedMemoryIds) ? record.relatedMemoryIds : [];
    const related = relationIds.map(id => {
      const memory = byId.get(id);
      if (memory) return isActiveRecord(memory) ? { ...summaryById.get(id), ...relatedMemorySummary(memory) } : null;
      const crossKind = summaryById.get(id);
      return crossKind?.kind && crossKind.kind !== 'memory' ? crossKind : null;
    }).filter(Boolean);
    // Preserve legacy sparse summaries and note metadata; shape-only additions
    // must not rewrite the entire vault on its first post-upgrade save.
    const legacy = existing.filter(item => !relationIds.includes(item.id) && (!byId.has(item.id) || isActiveRecord(byId.get(item.id))));
    const summaries = [...related, ...legacy];
    if (summaries.length || Array.isArray(record.relatedMemories)) record.relatedMemories = summaries;
  }
  const changed = records.filter(record => record && JSON.stringify(record) !== JSON.stringify(previousById.get(record.id)));
  // Recovery files have a fixed internal location; never advertise them as an
  // export. Remove only the prior internal alias on records already changing.
  for (const record of changed) {
    if (record.exportPath === snapshotPath(record.id)) delete record.exportPath;
  }
  const removed = previousRecords.filter(record => record && !byId.has(record.id));
  // Direct edits fail closed; reciprocal relation-only topic refreshes are
  // best-effort and must not make an unrelated page a prerequisite for a save.
  const topicChanged = changed.filter(record => topicFields.some(field => JSON.stringify(record[field]) !== JSON.stringify(previousById.get(record.id)?.[field])));
  const affectedTopics = new Set([
    ...topicChanged.map(record => record.path), ...topicChanged.map(record => previousById.get(record.id)?.path),
    ...removed.map(record => record.path),
  ].filter(Boolean));
  const derivativeTopics = new Set(changed.map(record => record.path).filter(filePath => filePath && !affectedTopics.has(filePath)));
  for (const record of [...changed, ...removed]) {
    if (record.path && !pathInside(MEMORY_WIKI_DIR, record.path)) {
      retainedPaths.add(record.path);
      maintenanceWarnings.push(`Preserved a stored topic outside Jasper's memory wiki: ${record.path}`);
    }
  }

  const topics = [...new Set([...affectedTopics, ...derivativeTopics])].sort();
  const applyWithTopicLocks = (index = 0) => index < topics.length
    ? storageTransactions.run(`markdown:${topics[index]}`, () => applyWithTopicLocks(index + 1))
    : applyTopicWrites();
  async function applyTopicWrites() {
  async function assertManagedPath(filePath) {
    const relative = path.relative(STORAGE_ROOT, filePath);
    if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) throw new Error('Refusing to change a memory file outside the vault.');
    let current = STORAGE_ROOT;
    for (const part of relative.split(path.sep)) {
      current = path.join(current, part);
      const stat = await fs.lstat(current).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
      if (stat?.isSymbolicLink()) throw new Error('Refusing to change a symlinked memory file.');
      if (!stat) break;
    }
  }
  async function removeTrackedFile(filePath) {
    if (!filePath) return;
    await assertManagedPath(filePath);
    await fs.unlink(filePath).then(() => removedPaths.push(filePath)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }

  // Preflight every topic before writing recovery copies. A user's edit inside
  // a marked region fails closed; text outside it is never rewritten.
  const topicWrites = [];
  for (const topicPath of [...affectedTopics, ...derivativeTopics]) {
    if (!pathInside(MEMORY_WIKI_DIR, topicPath)) continue;
    const derivative = !affectedTopics.has(topicPath);
    try {
      await assertManagedPath(topicPath);
      const existing = await fs.readFile(topicPath, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
      const topicRecords = records.filter(record => record?.path === topicPath);
      const active = topicRecords.filter(isActiveRecord);
      const latest = active.at(-1) || topicRecords.at(-1);
      const generated = latest ? `# ${latest.title}\n\n${active.length ? active.map(record => memoryEntryBody(record, record.sourcePath, record.relatedMemories)).join('\n') : 'All records in this topic are archived.'}` : '';
      topicWrites.push({ path: topicPath, body: mergeMemoryTopic(existing, generated, topicPath), derivative });
    } catch (error) {
      if (!derivative) throw error;
      maintenanceWarnings.push(`Related links were not refreshed in ${topicPath}: ${error.message}`);
    }
  }
  for (const record of [...changed, ...removed]) await assertManagedPath(snapshotPath(record.id));
  const removableSource = record => record.sourcePath && pathInside(path.join(SOURCES_DIR, 'notes'), record.sourcePath)
    && !records.some(item => item?.sourcePath === record.sourcePath || item?.path === record.sourcePath);
  for (const record of removed) {
    if (removableSource(record)) await assertManagedPath(record.sourcePath);
    else if (record.sourcePath) retainedPaths.add(record.sourcePath);
  }

  // Private recovery files are not user-visible legacy exports. Existing
  // Memories/** files remain untouched; there is no automatic bulk migration.
  for (const record of changed) {
    await fs.mkdir(path.dirname(snapshotPath(record.id)), { recursive: true });
    await writeMarkdownAbsolute(snapshotPath(record.id), { ...record, layer: 'record', recoveryVersion: 2 }, `# ${record.title}\n\n${record.content}\n`);
  }
  for (const topic of topicWrites) {
    try {
      if (!topic.body.trim()) await removeTrackedFile(topic.path);
      else {
        await fs.mkdir(path.dirname(topic.path), { recursive: true });
        await atomicWriteFile(topic.path, topic.body);
      }
    } catch (error) {
      if (!topic.derivative) throw error;
      maintenanceWarnings.push(`Related links were not refreshed in ${topic.path}: ${error.message}`);
    }
  }
  for (const record of removed) {
    if (removableSource(record)) await removeTrackedFile(record.sourcePath);
    // Keep only a content-free tombstone in the private namespace so retained
    // legacy copies cannot resurrect an explicitly deleted record on recovery.
    const deletedAt = new Date().toISOString();
    await fs.mkdir(path.dirname(snapshotPath(record.id)), { recursive: true });
    await writeMarkdownAbsolute(snapshotPath(record.id), { id: record.id, type: 'memory', title: 'Deleted memory', content: '', layer: 'record', recoveryVersion: 2, status: 'deleted', deletedAt, updatedAt: deletedAt }, '# Deleted memory\n');
  }
  return { removedPaths, retainedPaths: [...retainedPaths], maintenanceWarnings };
  }
  return applyWithTopicLocks();
}


function publicMemoryToolRecord(record) {
  const copy = { ...record };
  const recoveryPath = path.join(INDEX_DIR, 'memory-records', `${encodeURIComponent(String(record.id))}.md`);
  if (copy.exportPath === recoveryPath) delete copy.exportPath;
  delete copy.recoverySnapshotPath;
  return copy;
}

async function createMemory(args) {
  const result = await withIndexTransaction('memories', async () => {
    const now = new Date().toISOString();
    const content = String(args.content || args.memory || '').trim();
    if (!content) return { ok: false, message: 'Memory content is required.' };

    const category = slugify(args.category || 'general');
    const importance = clampNumber(args.importance, 1, 10, 5);
    const title = String(args.title || content.slice(0, 60) || 'Memory').trim();
    const tags = normalizeTags(args.tags);
    const records = await readIndex('memories', { strict: true });
    const previousRecords = structuredClone(records);
    const wikiPath = path.join(wikiAreaForCategory(category), `${slugify(title)}.md`);
    const record = {
      id: createId('mem'),
      type: 'memory',
      title,
      content,
      category,
      importance,
      source: String(args.source || 'jasper'),
      tags,
      createdAt: now,
    };
    if (args.sourceSessionId) record.sourceSessionId = String(args.sourceSessionId);
    if (args.sourceTranscriptPath) record.sourceTranscriptPath = String(args.sourceTranscriptPath);
    const relatedRecords = findRelatedMemories(record, records.filter(item => item?.path !== wikiPath), args);
    record.relatedMemoryIds = relatedRecords.map(item => item.id).filter(Boolean);
    record.relatedMemories = relatedRecords.map(relatedMemorySummary);

    const sourcePath = await writeMarkdownAbsolute(
      path.join(SOURCES_DIR, 'notes', `${now.slice(0, 10)}-${record.id}-${slugify(title)}.md`),
      { ...record, layer: 'source', relatedMemoryIds: record.relatedMemoryIds },
      `# ${title}\n\n${content}\n\n## Related Memories\n\n${relatedMemoryLines(relatedRecords)}\n`
    );
    record.sourcePath = sourcePath;
    record.path = wikiPath;

    for (const relatedRecord of relatedRecords) {
      relatedRecord.relatedMemoryIds = [...new Set([
        ...(Array.isArray(relatedRecord.relatedMemoryIds) ? relatedRecord.relatedMemoryIds : []),
        record.id,
      ].filter(Boolean))];

      const relatedSummaries = Array.isArray(relatedRecord.relatedMemories) ? relatedRecord.relatedMemories : [];
      if (!relatedSummaries.some(item => item?.id === record.id)) {
        relatedRecord.relatedMemories = relatedSummaries.concat(relatedMemorySummary(record));
      }
    }

    records.push(record);
    const fileSync = await syncMemoryRecordFiles(records, previousRecords);
    await writeIndex('memories', records);
    const maintenanceWarnings = [...fileSync.maintenanceWarnings, ...await runMemoryPostWriteMaintenance(
      'memory',
      title,
      `- Wiki: ${wikilinkFromPath(record.path)}\n- Source: ${wikilinkFromPath(sourcePath)}\n- Category: ${category}\n- Importance: ${importance}\n- Related: ${relatedRecords.map(item => item.path ? wikilinkFromPath(item.path) : item.title).join(', ') || 'None'}`
    )];
    return {
      ok: true,
      message: `Saved memory "${title}" with importance ${importance}.`,
      memory: publicMemoryToolRecord(record),
      maintenanceWarnings,
    };
  });
  if (!result.ok) return result;
  const ob1Mirror = await mirrorRecordToOB1('memory', result.memory, 'saved', 'memories');
  noteMemoryTouched(result.memory.id, 'memory');
  return { ...result, ob1Mirror, connectorMirrors: ob1Mirror.connectorMirrors };
}

async function searchMemories(args) {
  const query = String(args.query || '').toLowerCase();
  const category = args.category ? slugify(args.category) : '';
  const minImportance = clampNumber(args.minImportance, 1, 10, 1);
  const limit = clampNumber(args.limit, 1, 25, 8);

  const rankRecords = records => records
    .filter(record => record && (args.includeArchived === true || isActiveRecord(record)))
    .filter(record => !category || record.category === category)
    .filter(record => Number(record.importance || 0) >= minImportance)
    .map(record => ({ record, score: memorySearchScore(record, query) }))
    .filter(item => !query || item.score > 0)
    .sort((a, b) => (
      b.score - a.score
      || Number(b.record.importance || 0) - Number(a.record.importance || 0)
      || String(b.record.createdAt || '').localeCompare(String(a.record.createdAt || ''))
    ))
    .slice(0, limit);

  let indexRecords;
  try {
    indexRecords = await readIndex('memories', { strict: true });
  } catch {
    return {
      ok: false,
      message: 'Memory search is unavailable because the memories index could not be read. Download any iCloud placeholder or repair/restore the index, then retry.',
      indexUnavailable: true,
      unavailableKinds: ['memories'],
      memories: [],
    };
  }
  let fallbackRecovered = 0;
  let results = rankRecords(indexRecords);
  if (query && results.length < limit) {
    const fallbackRecords = await readMemoryMarkdownFallback();
    if (fallbackRecords.length) {
      const mergedRecords = mergeMemoryRecords(indexRecords, fallbackRecords);
      fallbackRecovered = Math.max(0, mergedRecords.length - indexRecords.length);
      if (fallbackRecovered > 0) {
        results = rankRecords(mergedRecords);
      }
    }
  }

  const ob1 = query
    ? await ob1Search({ query, limit }).catch(error => ({ ok: false, message: error instanceof Error ? error.message : String(error) }))
    : { ok: false, skipped: true, message: 'OB1 search skipped because no query was provided.' };

  const ob1Count = Array.isArray(ob1.results) ? ob1.results.length : (ob1.text ? 1 : 0);
  const fallbackMessage = fallbackRecovered ? `, including ${fallbackRecovered} recovered from Markdown` : '';

  // User-added external memory connectors (mirror+search mode). Their content
  // is untrusted input; the manager runs it through the injection scanner.
  const external = query ? await memoryConnectors.searchExternal(query, limit).catch(() => []) : [];
  const externalCount = external.reduce((total, item) => total + (Array.isArray(item.items) ? item.items.length : 0), 0);
  const externalMessage = external.length
    ? ` External connectors returned ${externalCount} result${externalCount === 1 ? '' : 's'}.`
    : '';

  if (results.length) noteMemoryTouched(results[0].record?.id, 'memory');
  return {
    ok: true,
    message: `Found ${results.length} local memories${fallbackMessage}${ob1.ok ? ` and OB1 returned ${ob1Count} result${ob1Count === 1 ? '' : 's'}` : ''}.${externalMessage}`,
    memories: results.map(item => publicMemoryToolRecord(item.record)),
    fallbackRecovered,
    ob1,
    external,
  };
}

async function getMemoryContext(args) {
  await refreshMemoryWikiIndex();
  const includeLog = Boolean(args.includeLog);
  const [index, workingContext, schema, log] = await Promise.all([
    fs.readFile(MEMORY_WIKI_FILES.index, 'utf8').catch(() => ''),
    fs.readFile(MEMORY_WIKI_FILES.workingContext, 'utf8').catch(() => ''),
    fs.readFile(MEMORY_WIKI_FILES.schema, 'utf8').catch(() => ''),
    includeLog ? fs.readFile(MEMORY_WIKI_FILES.log, 'utf8').catch(() => '') : Promise.resolve(''),
  ]);

  return {
    ok: true,
    message: 'Loaded Obsidian memory wiki context.',
    root: STORAGE_ROOT,
    files: MEMORY_WIKI_FILES,
    context: {
      schema,
      index,
      workingContext,
      log: includeLog ? log.split('\n').slice(-80).join('\n') : '',
    },
  };
}

async function lintMemoryWiki() {
  await refreshMemoryWikiIndex();
  const checks = [];

  for (const [name, filePath] of Object.entries(MEMORY_WIKI_FILES)) {
    checks.push({ name: `memory/${name}`, ok: await pathExists(filePath), path: filePath });
  }

  for (const name of ['memories', 'todos', 'reminders', 'meetings']) {
    const records = await readIndex(name);
    const missing = [];
    for (const record of records) {
      if (record.path && !(await pathExists(record.path))) missing.push(record.path);
      if (record.sourcePath && !(await pathExists(record.sourcePath))) missing.push(record.sourcePath);
    }
    checks.push({ name: `${name}.paths`, ok: missing.length === 0, missing });
  }

  const memories = await readIndex('memories');
  const memoryIds = new Set(memories.map(record => record.id).filter(Boolean));
  const memoriesByPath = new Map();
  for (const record of memories) {
    if (!record.path) continue;
    memoriesByPath.set(record.path, (memoriesByPath.get(record.path) || 0) + 1);
  }
  const missingRelated = [];
  const isolatedMemories = [];
  for (const record of memories) {
    const relatedIds = Array.isArray(record.relatedMemoryIds) ? record.relatedMemoryIds.filter(Boolean) : [];
    for (const relatedId of relatedIds) {
      if (!memoryIds.has(relatedId)) missingRelated.push(`${record.id || record.title} -> ${relatedId}`);
    }
    const sharesTopicPage = record.path && Number(memoriesByPath.get(record.path) || 0) > 1;
    if (memories.length > 1 && relatedIds.length === 0 && !sharesTopicPage) isolatedMemories.push(record.title || record.id);
  }
  checks.push({
    name: 'memories.relatedTargets',
    ok: missingRelated.length === 0,
    missing: missingRelated,
  });
  checks.push({
    name: 'memories.linkCoverage',
    ok: memories.length <= 1 || isolatedMemories.length === 0,
    message: isolatedMemories.length ? `${isolatedMemories.length} memories have no relatedMemoryIds.` : 'Memory links are populated.',
    isolated: isolatedMemories.slice(0, 25),
  });

  const naturalLanguageReminderCount = (await readIndex('reminders'))
    .filter(record => record.dueDate && !parseReminderDueDate(record.dueDate))
    .length;
  checks.push({
    name: 'reminders.normalizedDates',
    ok: naturalLanguageReminderCount === 0,
    message: naturalLanguageReminderCount ? `${naturalLanguageReminderCount} reminders have non-parseable due dates.` : 'Reminder dates are parseable.',
  });

  const ok = checks.every(check => check.ok);
  await appendMemoryLog('lint', ok ? 'Memory wiki healthy' : 'Memory wiki needs attention', checks.map(check => `- ${check.name}: ${check.ok ? 'ok' : 'needs attention'}`).join('\n'));
  return { ok: true, message: ok ? 'Memory wiki checks passed.' : 'Memory wiki checks completed with findings.', checks };
}

async function addTodo(args) {
  const result = await withIndexTransaction('todos', async () => {
    const title = String(args.title || '').trim();
    if (!title) return { ok: false, message: 'Todo title is required.' };

    const now = new Date().toISOString();
    const record = {
      id: createId('todo'),
      type: 'todo',
      title,
      priority: clampNumber(args.priority, 1, 5, 3),
      dueDate: args.dueDate ? String(args.dueDate) : '',
      status: 'open',
      source: String(args.source || 'jasper'),
      notes: String(args.notes || ''),
      createdAt: now,
      completedAt: '',
    };

    record.path = await writeMarkdown(
      path.join('Todos', `${record.id}-${slugify(title)}.md`),
      record,
      `# ${title}\n\n- Status: ${record.status}\n- Priority: ${record.priority}\n- Due: ${record.dueDate || 'None'}\n- Source: ${record.source}\n\n${record.notes}\n`
    );

    const records = await readIndex('todos', { strict: true });
    records.push(record);
    await writeIndex('todos', records);
    await appendMemoryLog('todo', title, `- Status: ${record.status}\n- Priority: ${record.priority}\n- Due: ${record.dueDate || 'None'}\n- Source: ${record.source}`);
    await refreshMemoryWikiIndex();
    return { ok: true, message: `Added todo "${title}" with priority ${record.priority}.`, todo: record };
  });
  if (!result.ok) return result;
  const ob1Mirror = await mirrorRecordToOB1('todo', result.todo, 'saved', 'todos');
  return { ...result, ob1Mirror };
}

async function listTodos(args) {
  const status = String(args.status || 'open').toLowerCase();
  const limit = clampNumber(args.limit, 1, 50, 15);
  const records = await readIndex('todos');
  const todos = records
    .filter(record => status === 'all' || String(record.status).toLowerCase() === status)
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0))
    .slice(0, limit);
  return { ok: true, message: `Found ${todos.length} ${status} todos.`, todos };
}

async function cleanupPreviousTodoFile(previousPath, currentPath, records) {
  const result = { removedPaths: [], retainedPaths: [], maintenanceWarnings: [] };
  if (!previousPath || previousPath === currentPath) return result;
  try {
    if (typeof previousPath !== 'string' || !path.isAbsolute(previousPath)) throw new Error('Invalid stored path');
    const resolved = path.resolve(previousPath);
    if (records.some(item => typeof item?.path === 'string' && path.resolve(item.path) === resolved)) {
      result.retainedPaths.push(previousPath);
      return result;
    }
    const todosRoot = path.join(STORAGE_ROOT, 'Todos');
    if (resolved === todosRoot || !pathInside(todosRoot, resolved)) throw new Error('Outside Todos');
    let current = STORAGE_ROOT;
    let stat = await fs.lstat(current);
    if (stat.isSymbolicLink()) throw new Error('Symlinked root');
    for (const part of path.relative(STORAGE_ROOT, resolved).split(path.sep)) {
      current = path.join(current, part);
      stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new Error('Symlinked path');
    }
    if (!stat.isFile()) throw new Error('Not a regular file');
    await fs.unlink(resolved);
    result.removedPaths.push(previousPath);
  } catch (error) {
    if (error?.code === 'ENOENT') return result;
    if (typeof previousPath === 'string') result.retainedPaths.push(previousPath);
    // Completion is already committed. Cleanup cannot turn it into a reported
    // failed action or expose arbitrary filesystem error details.
    result.maintenanceWarnings.push('Previous todo file retained because safe cleanup could not be completed. Inspect retainedPaths before manual cleanup.');
  }
  return result;
}

async function completeTodo(args) {
  const result = await withIndexTransaction('todos', async () => {
    const target = String(args.id || args.title || '').toLowerCase();
    if (!target) return { ok: false, message: 'Todo id or title is required.' };

    const records = await readIndex('todos', { strict: true });
    const match = findBestTaskMatch(records, target);
    if (match.ambiguous) {
      return {
        ok: false,
        message: `Multiple open todos could match. Please specify one of: ${match.candidates.map(item => item.title).join('; ')}.`,
        candidates: match.candidates,
      };
    }
    const record = match.record;
    if (!record) {
      const openTodos = records
        .filter(item => String(item.status || 'open').toLowerCase() === 'open')
        .slice(0, 8)
        .map(item => item.title);
      return {
        ok: false,
        message: `Todo not found. Open todos: ${openTodos.join('; ') || 'none'}.`,
        openTodos,
      };
    }

    const previousPath = record.path;
    record.status = 'complete';
    record.completedAt = new Date().toISOString();
    record.path = await writeMarkdown(
      path.join('Todos', `${record.id}-${slugify(record.title)}.md`),
      record,
      `# ${record.title}\n\n- Status: ${record.status}\n- Priority: ${record.priority}\n- Due: ${record.dueDate || 'None'}\n- Source: ${record.source}\n- Completed: ${record.completedAt}\n\n${record.notes || ''}\n`
    );
    await writeIndex('todos', records);
    const cleanup = await cleanupPreviousTodoFile(previousPath, record.path, records);
    await appendMemoryLog('todo-complete', record.title, `- Completed: ${record.completedAt}`);
    await refreshMemoryWikiIndex();
    return { ok: true, message: `Completed todo "${record.title}".${cleanup.maintenanceWarnings.length ? ' Previous file retained; see maintenance warnings.' : ''}`, todo: record, ...cleanup };
  });
  if (!result.ok) return result;
  const ob1Mirror = await mirrorRecordToOB1('todo', result.todo, 'completed', 'todos');
  return { ...result, ob1Mirror };
}

async function setReminder(args) {
  const result = await withIndexTransaction('reminders', async () => {
    const title = String(args.title || '').trim();
    if (!title) return { ok: false, message: 'Reminder title is required.' };

    const now = new Date().toISOString();
    const record = {
      id: createId('rem'),
      type: 'reminder',
      title,
      dueDate: args.dueDate ? String(args.dueDate) : '',
      source: String(args.source || 'jasper'),
      notes: String(args.notes || ''),
      status: 'open',
      createdAt: now,
    };

    record.path = await writeReminderMarkdown(record);

    const records = await readIndex('reminders', { strict: true });
    records.push(record);
    await writeIndex('reminders', records);
    await checkDueReminders();
    await appendMemoryLog('reminder', title, `- Due: ${record.dueDate || 'Unscheduled'}\n- Source: ${record.source}`);
    await refreshMemoryWikiIndex();
    return { ok: true, message: `Saved reminder "${title}".`, reminder: record };
  });
  if (!result.ok) return result;
  const ob1Mirror = await mirrorRecordToOB1('reminder', result.reminder, 'saved', 'reminders');
  return { ...result, ob1Mirror };
}

async function listReminders(args) {
  const status = String(args.status || 'open').toLowerCase();
  const limit = clampNumber(args.limit, 1, 50, 15);
  let records = [];
  let indexUnavailableMessage = '';
  try {
    records = await readIndex('reminders', { strict: true });
  } catch (error) {
    indexUnavailableMessage = error instanceof Error ? error.message : 'Reminder index could not be read.';
  }
  const reminders = records
    .filter(record => status === 'all' || String(record.status).toLowerCase() === status)
    .sort((a, b) => {
      const aDue = parseReminderDueDate(a.dueDate)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bDue = parseReminderDueDate(b.dueDate)?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return aDue - bDue;
    })
    .slice(0, limit);

  return {
    ok: true,
    message: indexUnavailableMessage || `Found ${reminders.length} ${status} reminders.`,
    reminders,
    indexUnavailable: Boolean(indexUnavailableMessage),
  };
}

async function completeReminder(args) {
  const result = await withIndexTransaction('reminders', async () => {
    const target = String(args.id || args.title || '').toLowerCase();
    if (!target) return { ok: false, message: 'Reminder id or title is required.' };

    const records = await readIndex('reminders', { strict: true });
    const eligible = records.filter(item => isActiveRecord(item) && item.status !== 'complete');
    const exactId = eligible.find(item => String(item.id).toLowerCase() === target);
    const exactTitles = eligible.filter(item => String(item.title).toLowerCase() === target);
    const candidates = exactId ? [exactId] : exactTitles.length ? exactTitles
      : eligible.filter(item => String(item.title).toLowerCase().includes(target));
    if (candidates.length > 1) return {
      ok: false,
      message: `Multiple unfinished reminders match. Please specify one of: ${candidates.map(item => item.title).join('; ')}.`,
      candidates: candidates.map(({ id, title }) => ({ id, title })),
    };
    const record = candidates[0];
    if (!record) return { ok: false, message: 'Reminder not found.' };

    record.status = 'complete';
    record.completedAt = new Date().toISOString();
    record.path = await writeReminderMarkdown(record);
    await writeIndex('reminders', records);
    await appendMemoryLog('reminder-complete', record.title, `- Completed: ${record.completedAt}`);
    await refreshMemoryWikiIndex();
    return { ok: true, message: `Completed reminder "${record.title}".`, reminder: record };
  });
  if (!result.ok) return result;
  const ob1Mirror = await mirrorRecordToOB1('reminder', result.reminder, 'completed', 'reminders');
  return { ...result, ob1Mirror };
}

async function chiefOfStaffStatus(args = {}) {
  const exists = await pathExists(CHIEF_OF_STAFF_NORTH_STAR_PATH);
  if (!exists && args.bootstrap === true) {
    await ensureChiefOfStaffNorthStarTemplate();
  }
  const configured = await pathExists(CHIEF_OF_STAFF_NORTH_STAR_PATH);
  return {
    ok: true,
    message: configured
      ? 'Chief of Staff doctrine is available.'
      : 'Chief of Staff doctrine has not been created yet. Run chief_of_staff_status with bootstrap=true to create the template.',
    configured,
    path: CHIEF_OF_STAFF_NORTH_STAR_PATH,
  };
}

async function ensureChiefOfStaffNorthStarTemplate() {
  await fs.mkdir(CHIEF_OF_STAFF_DIR, { recursive: true });
  if (await pathExists(CHIEF_OF_STAFF_NORTH_STAR_PATH)) return;
  const today = new Date().toISOString().slice(0, 10);
  const body = `---
product: "JASPER"
target: "Define the measurable north-star target"
filters:
  - sales
  - delivery_speed
  - margin
  - retention
last_reviewed: "${today}"
---

# Chief of Staff North Star

## Objective
Define the concrete objective for the next 90 days.

## Operating Rules
- Protect high-leverage project work from low-value administrative drift.
- Prefer work that unblocks shipping, security, reliability, or revenue.
- Do not let inbox, tool noise, or generic research displace committed deliverables.
- Escalate external commitments that are stalled, ambiguous, or missing owners.

## Commercial Ladder
Not configured yet.

## Errata
`;
  await atomicWriteFile(CHIEF_OF_STAFF_NORTH_STAR_PATH, body);
}

async function chiefOfStaffBrief(args = {}) {
  if (args.bootstrap === true) await ensureChiefOfStaffNorthStarTemplate();

  const [todos, reminders, meetings] = await Promise.all([
    readIndex('todos'),
    readIndex('reminders'),
    readIndex('meetings'),
  ]);
  const doctrineText = await fs.readFile(CHIEF_OF_STAFF_NORTH_STAR_PATH, 'utf8').catch(() => '');
  const doctrine = parseChiefDoctrine(doctrineText);
  const now = new Date();

  const openTodos = todos.filter(record => String(record.status || 'open').toLowerCase() !== 'complete');
  const openReminders = reminders.filter(record => ['open', 'notification_failed'].includes(String(record.status || 'open').toLowerCase()));
  const recentMeetings = meetings.slice(-8).reverse();
  const candidateItems = [
    ...openTodos.map(record => chiefItemFromRecord('todo', record, now, doctrine.filters)),
    ...openReminders.map(record => chiefItemFromRecord('reminder', record, now, doctrine.filters)),
  ].sort((a, b) => b.score - a.score);

  const topPriorities = candidateItems.slice(0, 5);
  const antiPriorities = candidateItems
    .filter(item => item.score <= 3 || item.reasons.some(reason => /stale|low priority/i.test(reason)))
    .slice(0, 5);
  const meetingSignals = recentMeetings
    .flatMap(meeting => Array.isArray(meeting.actionItems) ? meeting.actionItems.map(item => ({
      meeting: meeting.title || 'Recent meeting',
      title: item?.title || item?.task || String(item),
      dueDate: item?.dueDate || item?.dueHint || '',
    })) : [])
    .slice(0, 6);

  const lines = [
    '# Chief of Staff Brief',
    '',
    `Generated: ${now.toISOString()}`,
    `North star configured: ${doctrineText ? 'yes' : 'no'}`,
    '',
    '## Objective',
    doctrine.objective || 'No north-star objective configured yet.',
    '',
    '## Top Priorities',
    ...(topPriorities.length
      ? topPriorities.map((item, index) => `${index + 1}. ${item.title} (${item.kind}, score ${item.score}) - ${item.reasons.join('; ')}`)
      : ['- No open todo/reminder priorities found.']),
    '',
    '## Watchouts',
    ...(meetingSignals.length
      ? meetingSignals.map(item => `- ${item.title}${item.dueDate ? ` (${item.dueDate})` : ''} from ${item.meeting}`)
      : ['- No recent meeting action items found.']),
    '',
    '## Anti-Priorities',
    ...(antiPriorities.length
      ? antiPriorities.map(item => `- ${item.title} - ${item.reasons.join('; ')}`)
      : ['- No obvious anti-priorities detected.']),
    '',
    '## Operating Rules',
    ...(doctrine.rules.length ? doctrine.rules.map(rule => `- ${rule}`) : ['- No operating rules configured.']),
  ];

  return {
    ok: true,
    message: `Chief of Staff brief ready with ${topPriorities.length} priorities.`,
    configured: Boolean(doctrineText),
    doctrinePath: CHIEF_OF_STAFF_NORTH_STAR_PATH,
    objective: doctrine.objective,
    filters: doctrine.filters,
    topPriorities,
    antiPriorities,
    meetingSignals,
    briefMarkdown: lines.join('\n'),
  };
}

function parseChiefDoctrine(text) {
  const filters = [...String(text || '').matchAll(/^\s*-\s+([a-zA-Z0-9_-]+)\s*$/gm)]
    .map(match => match[1])
    .filter(Boolean)
    .slice(0, 8);
  const objective = extractMarkdownSection(text, 'Objective').split('\n').find(line => line.trim())?.trim() || '';
  const rules = extractMarkdownSection(text, 'Operating Rules')
    .split('\n')
    .map(line => line.replace(/^\s*[-*]\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 12);
  return {
    filters: filters.length ? filters : ['sales', 'delivery_speed', 'margin', 'retention'],
    objective,
    rules,
  };
}

function chiefItemFromRecord(kind, record, now, filters) {
  const title = String(record.title || record.content || record.id || kind).trim();
  const priority = Number(record.priority || 3);
  const dueDate = String(record.dueDate || '').trim();
  const due = dueDate ? Date.parse(dueDate) : Number.NaN;
  const daysUntilDue = Number.isFinite(due) ? Math.ceil((due - now.getTime()) / 86_400_000) : null;
  const haystack = `${title} ${record.notes || ''} ${record.content || ''} ${Array.isArray(record.tags) ? record.tags.join(' ') : ''}`.toLowerCase();
  const matchedFilters = filters.filter(filter => {
    const normalized = String(filter).toLowerCase();
    return haystack.includes(normalized) || haystack.includes(normalized.replace(/_/g, ' '));
  });
  let score = Math.max(1, 8 - Math.max(1, priority));
  const reasons = [`P${priority || 3}`];

  if (daysUntilDue !== null) {
    if (daysUntilDue < 0) {
      score += 4;
      reasons.push(`${Math.abs(daysUntilDue)} day${Math.abs(daysUntilDue) === 1 ? '' : 's'} overdue`);
    } else if (daysUntilDue <= 2) {
      score += 3;
      reasons.push(`due in ${daysUntilDue} day${daysUntilDue === 1 ? '' : 's'}`);
    } else if (daysUntilDue <= 7) {
      score += 1;
      reasons.push('due this week');
    }
  }

  if (matchedFilters.length) {
    score += 2;
    reasons.push(`matches ${matchedFilters.join(', ')}`);
  }

  if (!dueDate && priority >= 4) {
    score -= 2;
    reasons.push('low priority with no due date');
  }

  return {
    kind,
    id: record.id || '',
    title,
    dueDate,
    score: Math.max(1, Math.min(10, score)),
    reasons,
  };
}

function configuredCodeSentinelRepos() {
  const raw = String(process.env.JASPER_CODE_SENTINEL_REPOS || '').trim();
  const candidates = raw
    ? raw.split(',').map(item => expandHome(item.trim())).filter(Boolean)
    : CODE_SENTINEL_DEFAULT_REPOS;
  return [...new Set(candidates)].slice(0, 30);
}

async function gitOutput(repoPath, args, options = {}) {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repoPath,
    timeout: options.timeout || 10000,
    maxBuffer: options.maxBuffer || 1024 * 1024,
    env: shellMinimalEnv(),
  });
  return String(stdout || '').trim();
}

async function inspectCodeSentinelRepo(repoPath) {
  const resolved = path.resolve(repoPath);
  const stat = await fs.stat(resolved).catch(() => null);
  if (!stat?.isDirectory()) {
    return {
      repo: resolved,
      ok: false,
      alerts: [],
      message: 'Repository path does not exist or is not a directory.',
    };
  }

  const inside = await gitOutput(resolved, ['rev-parse', '--is-inside-work-tree']).catch(() => '');
  if (inside !== 'true') {
    return {
      repo: resolved,
      ok: false,
      alerts: [],
      message: 'Path is not a git worktree.',
    };
  }

  const [name, branch, statusText, lastCommitIso, commitCount90, hotfixBranches] = await Promise.all([
    gitOutput(resolved, ['rev-parse', '--show-toplevel']).then(top => path.basename(top)).catch(() => path.basename(resolved)),
    gitOutput(resolved, ['branch', '--show-current']).catch(() => ''),
    gitOutput(resolved, ['status', '--short']).catch(() => ''),
    gitOutput(resolved, ['log', '-1', '--format=%cI']).catch(() => ''),
    gitOutput(resolved, ['rev-list', '--count', '--since=90 days ago', 'HEAD']).catch(() => '0'),
    gitOutput(resolved, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/hotfix/*', 'refs/heads/rollback/*']).catch(() => ''),
  ]);

  const alerts = [];
  const lastCommitAt = lastCommitIso ? Date.parse(lastCommitIso) : Number.NaN;
  const daysSinceLastCommit = Number.isFinite(lastCommitAt)
    ? Math.floor((Date.now() - lastCommitAt) / 86_400_000)
    : null;
  const recentWeeklyActivity = Number(commitCount90 || 0) >= 12;

  if (daysSinceLastCommit !== null && daysSinceLastCommit >= 30 && recentWeeklyActivity) {
    alerts.push({
      id: 'inactive-previously-active',
      severity: 'warning',
      title: `${name} has gone quiet`,
      what: `${name} has had zero commits for ${daysSinceLastCommit} days after previously showing weekly activity.`,
      why: 'A formerly active project may be stalled or waiting on a blocker.',
      next: 'I would check whether there is a waiting PR, broken deploy, or owner ambiguity.',
    });
  }

  const branchAlerts = hotfixBranches.split('\n').map(line => line.trim()).filter(Boolean);
  for (const hotfixBranch of branchAlerts) {
    alerts.push({
      id: `hotfix-branch:${hotfixBranch}`,
      severity: 'important',
      title: `${name} has ${hotfixBranch}`,
      what: `Branch ${hotfixBranch} exists in ${name}.`,
      why: 'Hotfix and rollback branches usually mean production-risk work is active.',
      next: 'I would inspect the branch diff and confirm whether it needs a fast review or cleanup.',
    });
  }

  const dirtyCount = statusText ? statusText.split('\n').filter(Boolean).length : 0;
  return {
    repo: resolved,
    name,
    ok: true,
    branch,
    dirtyCount,
    lastCommitIso,
    daysSinceLastCommit,
    commitCount90: Number(commitCount90 || 0),
    alerts,
    message: alerts.length
      ? `${name}: ${alerts.length} alert${alerts.length === 1 ? '' : 's'}.`
      : `${name}: no sentinel alerts.`,
  };
}

async function codeSentinelCheck(args = {}) {
  const repos = Array.isArray(args.repos) && args.repos.length
    ? args.repos.map(repo => expandHome(String(repo || '').trim())).filter(Boolean)
    : configuredCodeSentinelRepos();
  const results = await Promise.all(repos.map(repo => inspectCodeSentinelRepo(repo)));
  const alerts = results.flatMap(result => (result.alerts || []).map(alert => ({
    ...alert,
    repo: result.repo,
    repoName: result.name || path.basename(result.repo || ''),
  })));

  codeSentinelState.lastRunAt = new Date().toISOString();
  codeSentinelState.lastResult = { results, alerts };

  if (args.notify !== false) {
    await queueCodeSentinelNotifications(alerts);
  }

  return {
    ok: true,
    message: alerts.length
      ? `Code Sentinel found ${alerts.length} alert${alerts.length === 1 ? '' : 's'}.`
      : `Code Sentinel checked ${results.length} repo${results.length === 1 ? '' : 's'} with no alerts.`,
    checkedAt: codeSentinelState.lastRunAt,
    results,
    alerts,
  };
}

async function queueCodeSentinelNotifications(alerts) {
  for (const alert of alerts) {
    const key = `${alert.repo}:${alert.id}`;
    const lastAt = codeSentinelState.dedupe.get(key) || 0;
    if (Date.now() - lastAt < 6 * 60 * 60 * 1000) continue;
    codeSentinelState.dedupe.set(key, Date.now());
    await notificationCenter.queueNotification({
      type: 'code_sentinel.alert',
      source: 'code_sentinel',
      title: alert.title,
      message: `${alert.what} ${alert.why} ${alert.next}`,
      spokenText: `${alert.what} ${alert.why} ${alert.next}`,
      priority: alert.severity === 'important' ? 'time_sensitive' : 'normal',
      dedupeKey: key,
      metadata: {
        repo: alert.repo,
        repoName: alert.repoName,
        alertId: alert.id,
      },
    }).catch(() => undefined);
  }
}

async function startCodeSentinelMonitor(args = {}) {
  if (codeSentinelState.timer) {
    return codeSentinelStatus({ message: 'Code Sentinel monitor is already running.' });
  }
  await codeSentinelCheck({ ...args, notify: args.notify !== false });
  codeSentinelState.timer = setInterval(() => {
    if (offboardingPaused) return;
    codeSentinelCheck({ notify: true }).catch(error => {
      console.warn(`Code Sentinel check failed: ${redact(error instanceof Error ? error.message : String(error), 600)}`);
    });
  }, CODE_SENTINEL_INTERVAL_MS);
  return codeSentinelStatus({ message: 'Code Sentinel monitor started.' });
}

function stopCodeSentinelMonitor() {
  if (codeSentinelState.timer) {
    clearInterval(codeSentinelState.timer);
    codeSentinelState.timer = null;
  }
  return codeSentinelStatus({ message: 'Code Sentinel monitor stopped.' });
}

function codeSentinelStatus(extra = {}) {
  return {
    ok: true,
    message: extra.message || (codeSentinelState.timer ? 'Code Sentinel monitor is running.' : 'Code Sentinel monitor is stopped.'),
    running: Boolean(codeSentinelState.timer),
    intervalMs: CODE_SENTINEL_INTERVAL_MS,
    repos: configuredCodeSentinelRepos(),
    lastRunAt: codeSentinelState.lastRunAt,
    lastResult: codeSentinelState.lastResult,
  };
}

async function startDesignAgent(args = {}) {
  const request = String(args.request || args.description || args.brief || '').trim();
  if (!request) {
    return { ok: false, message: 'start_design_agent requires a request or description.' };
  }
  const projectName = String(args.projectName || args.featureSlug || 'jasper-design-agent-mockup').trim();
  const designRequest = buildDesignAgentRequest({
    request,
    visualDirection: args.visualDirection,
    quality: args.quality,
  });
  return decorateWorkflowJob(await workflowJobStore.startJob({
    workflow: 'agentic_app_creation',
    projectName,
    projectType: 'design-prototype',
    request: designRequest,
    overwrite: args.overwrite === true,
    maxRepairAttempts: args.maxRepairAttempts ?? 1,
  }));
}

function buildDesignAgentRequest({ request, visualDirection, quality }) {
  return `You are Jasper's Head of Design agent. Build a polished static UI prototype, not a marketing explainer.

Request:
${request}

Visual direction:
${String(visualDirection || 'Premium voice-first product interface, restrained dark shell, clear information hierarchy, responsive desktop and mobile behavior.')}

Quality target: ${String(quality || 'premium')}

Requirements:
- Produce a complete usable screen in static HTML/CSS/JS.
- Avoid generic SaaS dark-mode sameness; use deliberate layout, typography, spacing, and stateful controls.
- Include realistic content and interaction states that fit the requested workflow.
- Keep text readable on mobile and desktop.
- Use accessible controls, focus states, and semantic labels.
- No nested decorative cards and no placeholder TODO content.
- Include a short design rationale inside the generated project README.`;
}

async function saveConversationMessage(args) {
  return withIndexTransaction('conversations', async () => {
    const role = String(args.role || 'unknown');
    const content = String(args.content || '').trim();
    if (!content) return { ok: false, message: 'Conversation content is required.' };

    const now = new Date().toISOString();
    const record = {
      id: createId('msg'),
      type: 'conversation',
      role,
      content,
      source: String(args.source || 'live-session'),
      sessionId: String(args.sessionId || ''),
      createdAt: now,
    };

    const records = await readIndex('conversations', { strict: true });
    records.push(record);
    await writeIndex('conversations', records.slice(-1000));
    await appendMarkdownAbsolute(
      path.join(SOURCES_DIR, 'conversations', `${now.slice(0, 10)}.md`),
      `## ${role} ${now}\n\n${content}\n`
    );
    await writeMarkdown(
      path.join('Conversations', `${now.slice(0, 10)}.md`),
      { type: 'conversation-log', date: now.slice(0, 10), updatedAt: now },
      records.filter(item => item.createdAt.startsWith(now.slice(0, 10))).map(item => `## ${item.role} ${item.createdAt}\n\n${item.content}\n`).join('\n')
    );
    return { ok: true, message: 'Conversation message saved.', messageRecord: record };
  });
}

function sanitizeConversationSessionMessages(messages = []) {
  if (!Array.isArray(messages)) return [];
  return messages
    .map(message => {
      const role = String(message?.role || '').trim().toLowerCase();
      const content = String(message?.content || '').trim();
      if (!['user', 'assistant'].includes(role) || content.length < 3) return null;
      return {
        role,
        content,
        source: String(message?.source || 'live-session').trim() || 'live-session',
        createdAt: new Date(message?.createdAt || Date.now()).toISOString(),
      };
    })
    .filter(Boolean)
    .slice(-80);
}

function conversationTranscriptMarkdown(messages) {
  return messages
    .map(message => `## ${message.role} ${message.createdAt}\n\n${message.content}`)
    .join('\n\n');
}

function conversationTopicTokens(messages) {
  const text = messages
    .filter(message => message.role === 'user')
    .map(message => message.content)
    .join(' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ');
  const counts = new Map();
  for (const token of text.split(/\s+/)) {
    const normalized = token.trim();
    if (normalized.length < 4 || MEMORY_STOP_WORDS.has(normalized)) continue;
    counts.set(normalized, (counts.get(normalized) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([token]) => token)
    .slice(0, 8);
}

function deterministicConversationSummary(messages) {
  const firstUser = messages.find(message => message.role === 'user')?.content || 'Conversation';
  const topicTokens = conversationTopicTokens(messages);
  const topic = topicTokens.slice(0, 4).map(token => token[0].toUpperCase() + token.slice(1)).join(' ') || firstUser.slice(0, 48);
  const userTurns = messages.filter(message => message.role === 'user').length;
  const assistantTurns = messages.filter(message => message.role === 'assistant').length;
  return {
    topic,
    summary: `The conversation covered ${topicTokens.length ? topicTokens.slice(0, 5).join(', ') : firstUser.slice(0, 120)} across ${userTurns} user turn${userTurns === 1 ? '' : 's'} and ${assistantTurns} assistant turn${assistantTurns === 1 ? '' : 's'}.`,
    durableFacts: topicTokens.slice(0, 5).map(token => `Discussed ${token}.`),
    decisions: [],
    followUps: [],
    tags: ['conversation', ...topicTokens.slice(0, 5)],
    related: topicTokens.slice(0, 6),
    summarySource: 'deterministic',
  };
}

function parseConversationSummaryJson(text) {
  const raw = String(text || '').trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

async function summarizeConversationSession(messages) {
  if (process.env.JASPER_CONVERSATION_MEMORY_SUMMARY_MODE === 'deterministic') return deterministicConversationSummary(messages);
  const transcript = conversationTranscriptMarkdown(messages).slice(0, 18000);
  const prompt = `Summarize this JASPER voice conversation for durable memory. Return only JSON with keys: topic, summary, durableFacts, decisions, followUps, tags, related. Keep facts grounded in the transcript and do not invent details.

Transcript:
${transcript}`;
  try {
    let summarySource = 'openai';
    let summaryText;
    const routed = await modelRouter.completeIfRouted('memory', { prompt });
    if (routed) {
      summaryText = routed.text;
      summarySource = routed.route.provider;
    } else {
      if (!process.env.OPENAI_API_KEY) return deterministicConversationSummary(messages);
      summaryText = textFromOpenAIResponse(await openAIJson('responses', { model: currentOpenAITextModel(), input: prompt }));
    }
    const parsed = parseConversationSummaryJson(summaryText);
    if (!parsed) return deterministicConversationSummary(messages);
    return {
      topic: String(parsed.topic || '').trim() || deterministicConversationSummary(messages).topic,
      summary: String(parsed.summary || '').trim() || deterministicConversationSummary(messages).summary,
      durableFacts: Array.isArray(parsed.durableFacts) ? parsed.durableFacts.map(String).filter(Boolean).slice(0, 8) : [],
      decisions: Array.isArray(parsed.decisions) ? parsed.decisions.map(String).filter(Boolean).slice(0, 8) : [],
      followUps: Array.isArray(parsed.followUps) ? parsed.followUps.map(String).filter(Boolean).slice(0, 8) : [],
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String).filter(Boolean).slice(0, 10) : ['conversation'],
      related: Array.isArray(parsed.related) ? parsed.related.map(String).filter(Boolean).slice(0, 8) : [],
      summarySource,
    };
  } catch {
    return deterministicConversationSummary(messages);
  }
}

function conversationMemoryList(title, items) {
  const values = Array.isArray(items) ? items.map(item => String(item || '').trim()).filter(Boolean) : [];
  return [`## ${title}`, '', ...(values.length ? values.map(item => `- ${item}`) : ['- None captured.'])].join('\n');
}

async function saveConversationSessionMemory(args) {
  return storageTransactions.run(`conversation-memory:${String(args.sessionId || args.sourceSessionId || '')}`, async () => {
    let phase = 'start';
    const sessionId = String(args.sessionId || '').trim();
    try {
      phase = 'sanitize_messages';
      const messages = sanitizeConversationSessionMessages(args.messages);
      const userTurns = messages.filter(message => message.role === 'user').length;
      const assistantTurns = messages.filter(message => message.role === 'assistant').length;
      if (!sessionId) return { ok: false, saved: false, message: 'Conversation session id is required.' };
      if (!userTurns || !assistantTurns) {
        return { ok: true, saved: false, skipped: true, message: 'Conversation session skipped because it did not include both user and assistant turns.' };
      }

      phase = 'read_existing_memories';
      const existingMemories = await readIndex('memories', { strict: true });
      const existing = existingMemories.find(record => String(record.sourceSessionId || '') === sessionId);
      if (existing) {
        return { ok: true, saved: false, skipped: true, message: `Conversation session ${sessionId} was already saved.`, memory: existing };
      }

      const now = new Date().toISOString();
      const date = now.slice(0, 10);
      const safeSessionId = slugify(sessionId).slice(0, 80) || createId('session');
      const source = String(args.source || messages[0]?.source || 'live-session').trim() || 'live-session';
      const endedBy = String(args.endedBy || 'standby').trim() || 'standby';
      phase = 'write_raw_transcript';
      const rawTranscriptPath = await writeMarkdownAbsolute(
        path.join(SOURCES_DIR, 'conversations', `${date}-${safeSessionId}.md`),
        {
          type: 'conversation-session',
          sessionId,
          source,
          endedBy,
          createdAt: messages[0]?.createdAt || now,
          endedAt: now,
          messageCount: messages.length,
          userTurns,
          assistantTurns,
        },
        `# Conversation Session ${date}

- Session: ${sessionId}
- Source: ${source}
- Ended by: ${endedBy}
- Messages: ${messages.length}

${conversationTranscriptMarkdown(messages)}
`
      );

      phase = 'summarize_conversation';
      const summary = await summarizeConversationSession(messages);
      const topic = String(summary.topic || 'Conversation').trim().slice(0, 80);
      const title = `Conversation - ${date} - ${topic}`;
      const tags = normalizeTags(['conversation', source, endedBy, ...(summary.tags || [])]).slice(0, 12);
      const related = [...new Set([...(summary.related || []), ...conversationTopicTokens(messages)])].slice(0, 10);
      const content = [
        `Saved automatically when Jasper returned to wake/standby.`,
        '',
        `Source transcript: ${wikilinkFromPath(rawTranscriptPath)}`,
        `Session: ${sessionId}`,
        `Source: ${source}`,
        `Ended by: ${endedBy}`,
        `Summary source: ${summary.summarySource || 'unknown'}`,
        '',
        '## Summary',
        '',
        summary.summary,
        '',
        conversationMemoryList('Durable Facts', summary.durableFacts),
        '',
        conversationMemoryList('Decisions', summary.decisions),
        '',
        conversationMemoryList('Follow-ups', summary.followUps),
      ].join('\n');

      phase = 'create_memory_record';
      const result = await createMemory({
        title,
        content,
        category: 'conversation',
        importance: 6,
        source: 'conversation-session',
        tags,
        relatedMemories: related,
        sourceSessionId: sessionId,
        sourceTranscriptPath: rawTranscriptPath,
      });

      if (result.memory) {
        result.memory.sourceSessionId = sessionId;
        result.memory.sourceTranscriptPath = rawTranscriptPath;
      }

      return {
        ok: true,
        saved: true,
        message: `Conversation session memory saved for ${sessionId}.`,
        sessionId,
        rawTranscriptPath,
        memory: result.memory,
        summarySource: summary.summarySource,
        maintenanceWarnings: result.maintenanceWarnings,
      };
    } catch (error) {
      if (error && typeof error === 'object') error.jasperPhase = phase;
      throw error;
    }
  });
}

async function saveMeeting(args) {
  const result = await withIndexTransaction('meetings', async () => {
    let records = await readIndex('meetings', { strict: true });
    const title = String(args.title || `Meeting ${new Date().toLocaleString()}`).trim();
    const now = new Date().toISOString();
    const actionItems = Array.isArray(args.actionItems) ? args.actionItems : [];
    let audioPath = String(args.audioPath || '');
    const audioBase64 = String(args.audioBase64 || '');
    const audioMimeType = String(args.audioMimeType || 'audio/webm');

    if (audioBase64) {
      const extension = audioMimeType.includes('mp4') ? 'mp4' : audioMimeType.includes('mpeg') ? 'mp3' : 'webm';
      const audioFilePath = path.join(STORAGE_ROOT, 'Meetings', 'Audio', `${now.slice(0, 10)}-${slugify(title)}.${extension}`);
      const cleanBase64 = audioBase64.includes(',') ? audioBase64.split(',').pop() : audioBase64;
      await fs.mkdir(path.dirname(audioFilePath), { recursive: true });
      await fs.writeFile(audioFilePath, Buffer.from(cleanBase64, 'base64'));
      audioPath = audioFilePath;
    }

    const record = {
      id: createId('meeting'),
      type: 'meeting',
      title,
      transcript: String(args.transcript || ''),
      rawTranscript: String(args.rawTranscript || args.transcript || ''),
      summary: String(args.summary || ''),
      audioPath,
      actionItems,
      source: String(args.source || 'jasper'),
      createdAt: now,
    };
    if (args.sourceSessionId) record.sourceSessionId = String(args.sourceSessionId);
    if (args.sourceProvider) record.sourceProvider = String(args.sourceProvider);

    record.sourcePath = await writeMarkdownAbsolute(
      path.join(SOURCES_DIR, 'meetings', `${now.slice(0, 10)}-${record.id}-${slugify(title)}.md`),
      { ...record, layer: 'source', summary: '', transcript: '', actionItems: actionItems.map(item => item.title || String(item)) },
      `# ${title}\n\n## Raw Transcript\n\n${record.rawTranscript || 'No transcript saved.'}\n\n## Audio\n\n${audioPath || 'No audio path saved.'}\n`
    );

    record.path = await writeMarkdownAbsolute(
      path.join(MEMORY_WIKI_DIR, 'meetings', `${now.slice(0, 10)}-${slugify(title)}.md`),
      { ...record, layer: 'wiki', transcript: '', rawTranscript: '', summary: '', actionItems: actionItems.map(item => item.title || String(item)) },
      `# ${title}\n\n## Summary\n\n${record.summary || 'No summary saved.'}\n\n## Action Items\n\n${actionItems.map(item => `- [ ] ${item.title || item}`).join('\n') || 'None'}\n\n## Clean Transcript\n\n${record.transcript || 'No transcript saved.'}\n\n## Source\n\n- ${wikilinkFromPath(record.sourcePath)}\n\n## Audio\n\n${record.audioPath || 'No audio path saved.'}\n`
    );

    await writeMarkdown(
      path.join('Meetings', `${now.slice(0, 10)}-${slugify(title)}.md`),
      { ...record, transcript: '', rawTranscript: '', summary: '', actionItems: actionItems.map(item => item.title || String(item)) },
      `# ${title}\n\n## Summary\n\n${record.summary || 'No summary saved.'}\n\n## Action Items\n\n${actionItems.map(item => `- [ ] ${item.title || item}`).join('\n') || 'None'}\n\n## Clean Transcript\n\n${record.transcript || 'No transcript saved.'}\n\n## Raw Transcript\n\n${record.rawTranscript || 'No raw transcript saved.'}\n\n## Audio\n\n${record.audioPath || 'No audio path saved.'}\n`
    );

    records = records.filter(item => item?.id !== record.id);
    records.push(record);
    await writeIndex('meetings', records);
    const maintenanceWarnings = await runMemoryPostWriteMaintenance(
      'meeting',
      title,
      `- Wiki: ${wikilinkFromPath(record.path)}\n- Source: ${wikilinkFromPath(record.sourcePath)}\n- Action items: ${actionItems.length}`
    );

    for (const item of actionItems) {
      if (item?.title || typeof item === 'string') {
        await addTodo({
          title: item.title || item,
          priority: item.priority || 3,
          dueDate: item.dueDate || '',
          source: `meeting:${record.id}`,
          notes: item.notes || `From meeting: ${title}`,
        });
      }
    }

    return {
      ok: true,
      message: `Saved meeting "${title}" with ${actionItems.length} action items.`,
      meeting: record,
      maintenanceWarnings,
    };
  });
  return { ...result, ob1Mirror: await mirrorRecordToOB1('meeting', result.meeting, 'saved', 'meetings') };
}

async function listMeetings(args = {}) {
  const query = String(args.query || '').trim().toLowerCase();
  const wantsLatest = !query || ['latest', 'last', 'recent', 'most recent', 'newest'].some(term => query.includes(term));
  const limit = Math.max(1, Math.min(20, Number(args.limit || (wantsLatest ? 1 : 5))));
  const includeTranscript = Boolean(args.includeTranscript);
  const dateFilter = getMeetingDateFilter(query, DEFAULT_TIMEZONE);

  let records = [];
  let indexFallbackMessage = '';
  try {
    records = await readIndex('meetings', { strict: true });
  } catch (error) {
    indexFallbackMessage = error instanceof Error ? error.message : 'Meeting index could not be read.';
    records = await readMeetingMarkdownFallback();

    if (records.length === 0) {
      return {
        ok: true,
        message: indexFallbackMessage,
        meetings: [],
        indexUnavailable: true,
        filter: dateFilter ? { ...dateFilter, timezone: DEFAULT_TIMEZONE } : null,
      };
    }
  }
  const sorted = [...records].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const filtered = dateFilter
    ? sorted.filter(record => getLocalDateKey(DEFAULT_TIMEZONE, new Date(record.createdAt || 0)) === dateFilter.targetDate)
    : wantsLatest
    ? sorted
    : sorted.filter(record => {
        const haystack = [
          record.title,
          record.summary,
          record.transcript,
          record.rawTranscript,
          ...(Array.isArray(record.actionItems) ? record.actionItems.map(item => item?.title || String(item)) : []),
        ].filter(Boolean).join(' ').toLowerCase();
        return haystack.includes(query);
      });

  const meetings = filtered.slice(0, limit).map(record => ({
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    createdLocalDate: getLocalDateKey(DEFAULT_TIMEZONE, new Date(record.createdAt || 0)),
    createdLocalTime: new Intl.DateTimeFormat('en-US', {
      timeZone: DEFAULT_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(record.createdAt || 0)),
    summary: record.summary || '',
    actionItems: Array.isArray(record.actionItems) ? record.actionItems : [],
    audioPath: record.audioPath || '',
    path: record.path || '',
    transcript: includeTranscript ? (record.transcript || '') : undefined,
  }));

  return {
    ok: true,
    message: meetings.length
      ? `Found ${meetings.length} meeting${meetings.length === 1 ? '' : 's'}${dateFilter ? ` from ${dateFilter.label} (${dateFilter.targetDate}, ${DEFAULT_TIMEZONE})` : ''}${indexFallbackMessage ? ' using local meeting Markdown because the JSON index is unavailable' : ''}.`
      : `No matching meetings found${dateFilter ? ` from ${dateFilter.label} (${dateFilter.targetDate}, ${DEFAULT_TIMEZONE})` : ''}.`,
    meetings,
    indexFallback: Boolean(indexFallbackMessage),
    indexMessage: indexFallbackMessage || '',
    filter: dateFilter ? { ...dateFilter, timezone: DEFAULT_TIMEZONE } : null,
  };
}

function systemInfo() {
  const time = getCurrentTimeInfo(DEFAULT_TIMEZONE);
  return {
    ok: true,
    message: `System info retrieved. Current local time: ${time.display}.`,
    system: {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpus: os.cpus().length,
      memoryGb: Math.round(os.totalmem() / 1024 / 1024 / 1024),
    },
    time,
  };
}

async function listMacOSCalendars() {
  const result = await runMacOSCalendarScript('list');
  if (result.ok === false) return { ok: false, message: macOSCalendarPermissionGuidance(macOSCalendarResultError(result)) };
  const calendars = Array.isArray(result.calendars)
    ? result.calendars
      .filter(calendar => calendar?.id || calendar?.name)
      .map(calendar => ({
        id: String(calendar.id || calendar.name),
        name: String(calendar.name || calendar.id || 'Untitled Calendar'),
        description: String(calendar.description || ''),
        sourceName: String(calendar.sourceName || calendar.sourceTitle || calendar.accountName || ''),
        sourceType: String(calendar.sourceType || ''),
        writable: Boolean(calendar.writable),
        color: String(calendar.color || ''),
      }))
    : [];

  return {
    ok: true,
    message: `Found ${calendars.length} macOS calendar${calendars.length === 1 ? '' : 's'}.`,
    calendars,
  };
}

async function readMacOSCalendarEvents(args = {}) {
  const now = new Date();
  const lookAheadDays = Math.max(1, Math.min(
    MACOS_CALENDAR_MAX_LOOKAHEAD_DAYS,
    Number(args.lookAheadDays || MACOS_CALENDAR_LOOKAHEAD_DAYS)
  ));
  const timeMin = args.timeMin ? new Date(String(args.timeMin)) : now;
  const timeMax = args.timeMax ? new Date(String(args.timeMax)) : new Date(now.getTime() + lookAheadDays * 24 * 60 * 60 * 1000);

  if (Number.isNaN(timeMin.getTime()) || Number.isNaN(timeMax.getTime())) {
    return { ok: false, message: 'read_macos_calendar_events requires valid ISO timeMin/timeMax values when provided.' };
  }

  const calendarIds = Array.isArray(args.calendarIds)
    ? args.calendarIds.map(value => String(value)).filter(Boolean)
    : [];
  const calendarNames = Array.isArray(args.calendarNames)
    ? args.calendarNames.map(value => String(value)).filter(Boolean)
    : [];
  const limit = Math.max(1, Math.min(100, Number(args.limit || 25)));

  const result = await runMacOSCalendarScript('events', {
    calendarIds,
    calendarNames,
    timeMin: timeMin.toISOString(),
    timeMax: timeMax.toISOString(),
    limit,
  });
  if (result.ok === false) {
    const detail = macOSCalendarResultError(result);
    return { ok: false, message: result.provider === 'calendar-app-automation'
      ? macOSCalendarAccessError(new Error(detail)) : macOSCalendarPermissionGuidance(detail) };
  }

  const calendars = Array.isArray(result.calendars) ? result.calendars : [];
  const calendarCount = Number.isFinite(Number(result.selectedCalendarCount))
    ? Number(result.selectedCalendarCount)
    : calendars.length;
  const events = Array.isArray(result.events)
    ? result.events
      .filter(event => event?.startDate)
      .map(event => ({
        id: String(event.id || `${event.calendarId || 'calendar'}:${event.startDate}`),
        title: String(event.title || '(No title)'),
        startDate: String(event.startDate),
        endDate: String(event.endDate || event.startDate),
        isAllDay: Boolean(event.isAllDay),
        location: String(event.location || ''),
        calendarId: String(event.calendarId || ''),
        calendarName: String(event.calendarName || ''),
      }))
    : [];

  return {
    ok: true,
    message: `Found ${events.length} upcoming macOS calendar event${events.length === 1 ? '' : 's'} across ${calendarCount} calendar${calendarCount === 1 ? '' : 's'}.`,
    calendars,
    events,
    selectedCalendarCount: calendarCount,
    skippedCalendarCount: Number(result.skippedCalendarCount || 0),
    requestedCalendarNames: Array.isArray(result.requestedCalendarNames) ? result.requestedCalendarNames : [],
    missingCalendarNames: Array.isArray(result.missingCalendarNames) ? result.missingCalendarNames : [],
    partial: Boolean(result.partial),
    unreadCalendarCount: Number(result.unreadCalendarCount || 0),
    failedCalendars: Array.isArray(result.failedCalendars) ? result.failedCalendars : [],
    defaultFiltered: Boolean(result.defaultFiltered),
    timeMin: timeMin.toISOString(),
    timeMax: timeMax.toISOString(),
  };
}

async function createMacOSCalendarEvent(args = {}) {
  const result = await runMacOSCalendarScript('create', args);
  if (result.ok === false) return { ok: false, message: macOSCalendarPermissionGuidance(macOSCalendarResultError(result)) };

  const event = result.event && typeof result.event === 'object'
    ? {
        id: String(result.event.id || ''),
        title: String(result.event.title || ''),
        startDate: String(result.event.startDate || ''),
        endDate: String(result.event.endDate || result.event.startDate || ''),
        isAllDay: Boolean(result.event.isAllDay),
        location: String(result.event.location || ''),
        calendarId: String(result.event.calendarId || ''),
        calendarName: String(result.event.calendarName || ''),
      }
    : null;
  const created = Boolean(result.created);
  const ob1Mirror = created && event
    ? await mirrorRecordToOB1('calendar', event, 'saved')
    : { ok: false, skipped: true, reason: 'Calendar event was staged or not created.' };

  return {
    ok: true,
    message: String(result.message || (result.staged ? 'Calendar event staged.' : 'Calendar event created.')),
    staged: Boolean(result.staged),
    needsConfirmation: Boolean(result.needsConfirmation),
    created,
    event,
    ob1Mirror,
  };
}

function getLocalDateKey(timeZone = DEFAULT_TIMEZONE, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function getZonedDateParts(timeZone = DEFAULT_TIMEZONE, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  }).formatToParts(date);

  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function getCurrentTimeInfo(timeZone = DEFAULT_TIMEZONE, date = new Date()) {
  const parts = getZonedDateParts(timeZone, date);
  const display = new Intl.DateTimeFormat('en-US', {
    timeZone,
    dateStyle: 'full',
    timeStyle: 'long',
  }).format(date);

  return {
    timezone: timeZone,
    isoUtc: date.toISOString(),
    localDate: `${parts.year}-${parts.month}-${parts.day}`,
    localTime: `${parts.hour}:${parts.minute}:${parts.second} ${parts.dayPeriod}`,
    timezoneName: parts.timeZoneName || '',
    display,
  };
}

function addDaysToLocalDateKey(dateKey, dayDelta) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  const utcNoon = new Date(Date.UTC(year, month - 1, day + dayDelta, 12, 0, 0));
  return utcNoon.toISOString().slice(0, 10);
}

function getMeetingDateFilter(query, timeZone = DEFAULT_TIMEZONE) {
  const normalized = String(query || '').toLowerCase();
  const today = getLocalDateKey(timeZone);
  let targetDate = '';
  let label = '';

  if (/\byesterday\b/.test(normalized)) {
    targetDate = addDaysToLocalDateKey(today, -1);
    label = 'yesterday';
  } else if (/\btoday\b/.test(normalized)) {
    targetDate = today;
    label = 'today';
  }

  if (!targetDate) {
    const explicitDate = normalized.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
    if (explicitDate) {
      targetDate = explicitDate[0];
      label = targetDate;
    }
  }

  if (!targetDate) return null;
  return { targetDate, label };
}

function extractMarkedJson(text) {
  const match = String(text || '').match(/___JSON_START___([\s\S]*?)___JSON_END___/);
  if (!match?.[1]) return null;
  return JSON.parse(match[1].replace(/```json/g, '').replace(/```/g, '').trim());
}

const MORNING_BRIEFING_MODEL = process.env.GEMINI_BRIEFING_MODEL || 'gemini-3.8-flash';

function decodeHtmlEntities(value = '') {
  return String(value)
    .replace(/\\u0026/g, '&')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\\(["\\/bfnrt])/g, '$1')
    .trim();
}

function normalizeYouTubeHost(hostname = '') {
  return String(hostname).toLowerCase().replace(/^www\./, '').replace(/^m\./, '').replace(/^music\./, '');
}

function normalizeYouTubeAliasText(value = '') {
  return String(value)
    .toLowerCase()
    .replace(/['"]/g, '')
    .replace(/\b(most recent|latest|newest|recent|current|today|youtube|videos?|uploads?|channel|from|play|show me|pull up)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function configuredYouTubeChannelAliases() {
  const aliases = { ...BUILT_IN_YOUTUBE_CHANNEL_ALIASES };
  const configured = String(process.env.JASPER_YOUTUBE_CHANNEL_ALIASES || '').trim();
  if (!configured) return aliases;
  for (const entry of configured.split(',')) {
    const [rawName, rawChannelId] = entry.split('=');
    const name = normalizeYouTubeAliasText(rawName || '');
    const channelId = String(rawChannelId || '').trim();
    if (name && YOUTUBE_CHANNEL_ID_RE.test(channelId)) aliases[name] = channelId;
  }
  return aliases;
}

function findYouTubeChannelAlias(value = '') {
  const normalized = normalizeYouTubeAliasText(value);
  if (!normalized) return '';
  const aliases = configuredYouTubeChannelAliases();
  for (const [name, channelId] of Object.entries(aliases)) {
    if (normalized === name || normalized.includes(name)) return channelId;
  }
  return '';
}

function firstYouTubePathSegment(url, index) {
  return url.pathname.split('/').filter(Boolean)[index] || '';
}

function parseYouTubeResolvableSource(input = '') {
  const source = String(input || '').trim();
  if (!source) return null;

  if (YOUTUBE_VIDEO_ID_RE.test(source)) {
    return { kind: 'video', videoId: source, url: `https://www.youtube.com/watch?v=${source}` };
  }
  if (YOUTUBE_CHANNEL_ID_RE.test(source)) {
    return { kind: 'channel', channelId: source, url: `https://www.youtube.com/channel/${source}` };
  }
  if (YOUTUBE_HANDLE_RE.test(source)) {
    return { kind: 'channel', channelUrl: `https://www.youtube.com/${source}` };
  }
  if (YOUTUBE_LIST_ID_RE.test(source) && !source.includes('.')) {
    return { kind: 'playlist', playlistId: source, url: `https://www.youtube.com/playlist?list=${source}` };
  }

  let url;
  try {
    url = new URL(source);
  } catch {
    try {
      url = new URL(`https://${source}`);
    } catch {
      return { kind: 'query', query: source };
    }
  }

  const host = normalizeYouTubeHost(url.hostname);
  if (host === 'youtu.be') {
    const videoId = firstYouTubePathSegment(url, 0);
    return YOUTUBE_VIDEO_ID_RE.test(videoId)
      ? { kind: 'video', videoId, url: `https://www.youtube.com/watch?v=${videoId}` }
      : null;
  }
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return { kind: 'query', query: source };

  const first = firstYouTubePathSegment(url, 0);
  const second = firstYouTubePathSegment(url, 1);
  const playlistId = url.searchParams.get('list') || '';
  if (first === 'watch') {
    const videoId = url.searchParams.get('v') || '';
    if (YOUTUBE_VIDEO_ID_RE.test(videoId)) {
      return { kind: 'video', videoId, playlistId: YOUTUBE_LIST_ID_RE.test(playlistId) ? playlistId : undefined, url: `https://www.youtube.com/watch?v=${videoId}` };
    }
  }
  if (first === 'playlist' && YOUTUBE_LIST_ID_RE.test(playlistId)) {
    return { kind: 'playlist', playlistId, url: `https://www.youtube.com/playlist?list=${playlistId}` };
  }
  if (first === 'embed' && second === 'live_stream') {
    const channelId = url.searchParams.get('channel') || '';
    if (YOUTUBE_CHANNEL_ID_RE.test(channelId)) return { kind: 'channel', channelId, url: `https://www.youtube.com/channel/${channelId}` };
  }
  if (['embed', 'shorts', 'live'].includes(first) && YOUTUBE_VIDEO_ID_RE.test(second)) {
    return { kind: 'video', videoId: second, url: `https://www.youtube.com/watch?v=${second}` };
  }
  if (first === 'channel' && YOUTUBE_CHANNEL_ID_RE.test(second)) {
    return { kind: 'channel', channelId: second, url: `https://www.youtube.com/channel/${second}` };
  }
  if (first?.startsWith('@') && YOUTUBE_HANDLE_RE.test(first)) {
    return { kind: 'channel', channelUrl: `https://www.youtube.com/${first}` };
  }
  if (['c', 'user'].includes(first) && second) {
    return { kind: 'channel', channelUrl: `https://www.youtube.com/${first}/${second}` };
  }
  return { kind: 'query', query: source };
}

async function fetchYouTubeText(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), YOUTUBE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
      },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timeout);
  }
}

function extractYouTubeChannelId(html = '') {
  const patterns = [
    /"channelId":"(UC[a-zA-Z0-9_-]{22})"/,
    /"externalId":"(UC[a-zA-Z0-9_-]{22})"/,
    /<meta[^>]+itemprop=["']channelId["'][^>]+content=["'](UC[a-zA-Z0-9_-]{22})["']/i,
    /feeds\/videos\.xml\?channel_id=(UC[a-zA-Z0-9_-]{22})/,
    /youtube\.com\/channel\/(UC[a-zA-Z0-9_-]{22})/,
  ];
  for (const pattern of patterns) {
    const match = String(html).match(pattern);
    if (match?.[1]) return match[1];
  }
  return '';
}

function uniqueYouTubeVideoIds(html = '') {
  const seen = new Set();
  const ids = [];
  const patterns = [
    /"videoId":"([a-zA-Z0-9_-]{11})"/g,
    /\/watch\?v=([a-zA-Z0-9_-]{11})/g,
  ];
  for (const pattern of patterns) {
    for (const match of String(html).matchAll(pattern)) {
      const id = match[1];
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

function extractYouTubeTitleNearVideo(html = '', videoId = '') {
  if (!videoId) return '';
  const index = html.indexOf(`"videoId":"${videoId}"`);
  const slice = index >= 0 ? html.slice(index, index + 3500) : html;
  const match = slice.match(/"title":\{"runs":\[\{"text":"([^"]+)"/)
    || slice.match(/"title":\{"simpleText":"([^"]+)"/)
    || html.match(/<title>([^<]+)<\/title>/i);
  if (!match?.[1]) return '';
  return decodeHtmlEntities(match[1]).replace(/\s+-\s+YouTube$/i, '').trim();
}

function parseLatestYouTubeFeedEntry(xml = '') {
  const entry = String(xml).match(/<entry>([\s\S]*?)<\/entry>/)?.[1] || '';
  const videoId = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1]?.trim() || '';
  if (!YOUTUBE_VIDEO_ID_RE.test(videoId)) return null;
  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: decodeHtmlEntities(entry.match(/<title>([^<]*)<\/title>/)?.[1] || ''),
    channelTitle: decodeHtmlEntities(entry.match(/<author>[\s\S]*?<name>([^<]*)<\/name>/)?.[1] || ''),
    publishedAt: entry.match(/<published>([^<]*)<\/published>/)?.[1] || '',
  };
}

async function resolveYouTubeChannelId(source) {
  const parsed = parseYouTubeResolvableSource(source);
  if (parsed?.channelId) return parsed.channelId;
  if (!parsed?.channelUrl) return '';
  const html = await fetchYouTubeText(parsed.channelUrl);
  return extractYouTubeChannelId(html);
}

async function latestYouTubeVideoForChannel(channelId) {
  if (!YOUTUBE_CHANNEL_ID_RE.test(channelId)) return null;
  const feedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  try {
    const feed = await fetchYouTubeText(feedUrl);
    const parsed = parseLatestYouTubeFeedEntry(feed);
    if (parsed) return { ...parsed, channelId, resolvedBy: 'youtube_feed' };
  } catch {
    // Fall through to the public videos page parser.
  }

  const html = await fetchYouTubeText(`https://www.youtube.com/channel/${channelId}/videos`);
  const videoId = uniqueYouTubeVideoIds(html)[0] || '';
  if (!YOUTUBE_VIDEO_ID_RE.test(videoId)) return null;
  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: extractYouTubeTitleNearVideo(html, videoId),
    channelId,
    resolvedBy: 'youtube_channel_page',
  };
}

async function searchYouTubeForPlayableVideo(query) {
  const searchQuery = /\blatest|newest|recent|today\b/i.test(query)
    ? query
    : `${query} latest video`;
  const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(searchQuery)}&sp=CAI%253D`;
  const html = await fetchYouTubeText(searchUrl);
  const channelId = extractYouTubeChannelId(html);
  if (channelId) {
    const channelLatest = await latestYouTubeVideoForChannel(channelId).catch(() => null);
    if (channelLatest) return { ...channelLatest, resolvedBy: 'youtube_search_channel_feed', query: searchQuery };
  }
  const videoId = uniqueYouTubeVideoIds(html)[0] || '';
  if (!YOUTUBE_VIDEO_ID_RE.test(videoId)) return null;
  return {
    videoId,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    title: extractYouTubeTitleNearVideo(html, videoId),
    resolvedBy: 'youtube_search',
    query: searchQuery,
  };
}

async function resolveYouTubeVideo(args = {}) {
  const source = String(
    args.url || args.source || args.videoId || args.playlistId || args.channelId || args.handle || args.query || args.search || args.channelName || ''
  ).trim();
  if (!source) return { ok: false, message: 'No YouTube source or query was provided.' };

  const wantsLatest = args.latest !== false && !/^(false|off|no)$/i.test(String(args.latest || '').trim());
  const aliasChannelId = findYouTubeChannelAlias(source);
  if (aliasChannelId && wantsLatest) {
    const latest = await latestYouTubeVideoForChannel(aliasChannelId).catch(error => ({
      ok: false,
      message: error instanceof Error ? error.message : 'unknown error',
    }));
    if (latest?.videoId) {
      return { ok: true, message: 'Latest YouTube channel alias video resolved.', ...latest, resolvedBy: 'youtube_alias_feed' };
    }
  }
  const parsed = parseYouTubeResolvableSource(source);
  if (parsed?.kind === 'video' && parsed.videoId) {
    return { ok: true, message: 'YouTube video resolved.', videoId: parsed.videoId, url: parsed.url, title: String(args.title || '').trim(), resolvedBy: 'direct_video' };
  }
  if (parsed?.kind === 'playlist' && parsed.playlistId && !wantsLatest) {
    return { ok: true, message: 'YouTube playlist resolved.', playlistId: parsed.playlistId, url: parsed.url, title: String(args.title || '').trim(), resolvedBy: 'direct_playlist' };
  }

  try {
    let channelId = parsed?.channelId || '';
    if (!channelId && parsed?.channelUrl) {
      channelId = await resolveYouTubeChannelId(parsed.channelUrl);
    }
    if (channelId && wantsLatest) {
      const latest = await latestYouTubeVideoForChannel(channelId);
      if (latest) return { ok: true, message: 'Latest YouTube channel video resolved.', ...latest };
    }
    if (channelId) {
      return {
        ok: true,
        message: 'YouTube channel resolved.',
        channelId,
        url: `https://www.youtube.com/channel/${channelId}`,
        resolvedBy: 'channel_live',
      };
    }

    const query = parsed?.query || source;
    const result = await searchYouTubeForPlayableVideo(query);
    if (result) return { ok: true, message: 'YouTube search result resolved.', ...result };
    return { ok: false, message: `Could not find a playable YouTube video for "${source}".` };
  } catch (error) {
    return {
      ok: false,
      message: `Could not resolve YouTube video: ${error instanceof Error ? error.message : 'unknown error'}`,
    };
  }
}

function requireOpenAIKey() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error('OpenAI is not set up. Open Settings > Model access and save your OpenAI key locally.');
  return apiKey;
}

function geminiApiKey() {
  return String(process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim();
}

function geminiSetupNeededResult() {
  return {
    ok: false,
    status: 'needs-ai-provider',
    message: 'Gemini is not set up. Open Settings > Model Access and save your Gemini key locally before preparing the AI morning briefing.',
    briefing: null,
    setup: {
      provider: 'gemini',
      action: 'save_provider_credential',
      view: 'settings',
      userAction: 'Open Settings > Model Access and save Gemini access.',
    },
  };
}

async function openAIRealtimeClientSecret(args = {}) {
  const requestedModel = String(args.model || currentOpenAIRealtimeModel()).trim() || currentOpenAIRealtimeModel();
  const model = ['gpt-realtime-2.1', 'gpt-realtime-2'].includes(requestedModel) ? requestedModel : 'gpt-realtime-2.1';
  const requestedEffort = String(args.reasoningEffort || currentOpenAIRealtimeReasoningEffort()).trim().toLowerCase();
  const reasoningEffort = ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(requestedEffort) ? requestedEffort : 'low';
  const session = {
    type: 'realtime',
    model,
    reasoning: { effort: reasoningEffort },
  };

  const safetyIdentifier = await getOpenAIRealtimeSafetyIdentifier();
  const payload = await openAIJson('realtime/client_secrets', { session }, {
    'OpenAI-Safety-Identifier': safetyIdentifier,
  });
  const clientSecret = String(payload?.client_secret?.value || payload?.value || '').trim();
  if (!clientSecret) {
    throw new Error('OpenAI Realtime client secret response did not include a client secret.');
  }

  return {
    ok: true,
    message: 'OpenAI Realtime client secret created.',
    clientSecret,
    expiresAt: payload?.client_secret?.expires_at || payload?.expires_at || '',
    session: payload?.session || session,
    requestedModel: model,
    model: String(payload?.session?.model || payload?.model || model),
    reasoningEffort,
  };
}

async function getOpenAIRealtimeSafetyIdentifier() {
  const safetyIdPath = path.join(AUTONOMY_DIR, 'openai-realtime-safety-id');
  try {
    const existing = String(await fs.readFile(safetyIdPath, 'utf8')).trim();
    if (/^jasper_[a-zA-Z0-9_-]{20,100}$/.test(existing)) return existing;
  } catch {
    // Create the identifier on first use.
  }
  await fs.mkdir(AUTONOMY_DIR, { recursive: true, mode: 0o700 });
  const value = `jasper_${crypto.randomBytes(32).toString('base64url')}`;
  await fs.writeFile(safetyIdPath, `${value}\n`, { mode: 0o600 });
  return value;
}

async function openAIJson(pathname, body, extraHeaders = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OPENAI_REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(`${currentOpenAIBaseUrl()}/${String(pathname || '').replace(/^\/+/, '')}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${requireOpenAIKey()}`,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error(`OpenAI request did not complete within ${Math.round(OPENAI_REQUEST_TIMEOUT_MS / 1000)} seconds.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload?.error?.message || `OpenAI request failed (${response.status})`);
  }
  return payload;
}

function textFromOpenAIResponse(response) {
  if (typeof response.output_text === 'string' && response.output_text.trim()) {
    return response.output_text.trim();
  }

  const parts = [];
  for (const item of response.output || []) {
    for (const content of item.content || []) {
      if (typeof content.text === 'string') parts.push(content.text);
    }
  }
  return parts.join('\n').trim();
}

function imageFromOpenAIResponse(response) {
  for (const item of response.output || []) {
    if (item.type === 'image_generation_call' && item.result) return item.result;
  }
  return '';
}

function openAIImageSize(size) {
  const normalized = String(size || '').toUpperCase();
  if (normalized === '1K') return '1024x1024';
  return '1536x1024';
}

async function openAIGenerateImage(args = {}) {
  const prompt = String(args.prompt || '').trim();
  if (!prompt) return { ok: false, message: 'Image prompt is required.' };

  const size = openAIImageSize(args.size);
  const imageBase64 = String(args.imageBase64 || '').trim();
  const requestedImageMimeType = String(args.imageMimeType || '').trim().toLowerCase();
  const imageMimeType = /^image\/(jpeg|jpg|png|webp)$/.test(requestedImageMimeType)
    ? requestedImageMimeType.replace('image/jpg', 'image/jpeg')
    : 'image/jpeg';

  if (imageBase64) {
    const response = await openAIJson('responses', {
      model: currentOpenAITextModel(),
      input: [{
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: `Edit or reinterpret the provided camera frame as requested. Return an image, not prose.\n\nRequest: ${prompt}`,
          },
          {
            type: 'input_image',
            image_url: `data:${imageMimeType};base64,${imageBase64}`,
          },
        ],
      }],
      tools: [{
        type: 'image_generation',
        size,
        quality: 'high',
        output_format: 'png',
      }],
      tool_choice: { type: 'image_generation' },
    });

    const b64 = imageFromOpenAIResponse(response);
    if (!b64) throw new Error('OpenAI returned no image data.');
    return {
      ok: true,
      message: 'OpenAI image generated.',
      imageBase64: b64,
      mimeType: 'image/png',
      model: currentOpenAIImageModel(),
      textModel: currentOpenAITextModel(),
    };
  }

  const response = await openAIJson('images/generations', {
    model: currentOpenAIImageModel(),
    prompt,
    size,
    quality: 'high',
    output_format: 'png',
  });

  const b64 = response?.data?.[0]?.b64_json;
  if (!b64) throw new Error('OpenAI returned no image data.');
  return {
    ok: true,
    message: 'OpenAI image generated.',
    imageBase64: b64,
    mimeType: 'image/png',
    model: currentOpenAIImageModel(),
  };
}

async function imageDimensions(filePath) {
  const { stdout } = await execFileAsync('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', filePath], {
    timeout: 5000,
    maxBuffer: 200_000,
  });
  const width = Number(stdout.match(/pixelWidth:\s*(\d+)/)?.[1] || 0);
  const height = Number(stdout.match(/pixelHeight:\s*(\d+)/)?.[1] || 0);
  return { width, height };
}

async function captureScreens(args = {}) {
  const maxDisplays = clampNumber(args.maxDisplays, 1, 6, SCREEN_CAPTURE_MAX_DISPLAYS);
  const maxEdge = clampNumber(args.maxEdge, 720, 2400, SCREEN_CAPTURE_MAX_EDGE);
  if (process.env.JASPER_DESKTOP_SCREEN_CHANNEL === '1' && typeof process.send === 'function') {
    const { default: snapshots } = await import('../desktop/screenSnapshots.cjs');
    return snapshots.requestScreenSnapshot(process, { maxDisplays, maxEdge }, crypto.randomUUID());
  }
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-screens-'));
  const capturedAt = new Date().toISOString();
  const capturePaths = Array.from({ length: maxDisplays }, (_, index) => path.join(tempDir, `monitor-${index + 1}.jpg`));
  let firstError = null;

  try {
    try {
      await execFileAsync('screencapture', ['-x', '-t', 'jpg', ...capturePaths], {
        timeout: 15000,
        maxBuffer: 500_000,
      });
    } catch (error) {
      firstError = error;
      await execFileAsync('screencapture', ['-x', '-m', '-t', 'jpg', capturePaths[0]], {
        timeout: 15000,
        maxBuffer: 500_000,
      }).catch(fallbackError => {
        throw new Error(screenCaptureErrorMessage([firstError, fallbackError]));
      });
    }

    const screens = [];
    for (let index = 0; index < capturePaths.length; index += 1) {
      const filePath = capturePaths[index];
      const stat = await fs.stat(filePath).catch(() => null);
      if (!stat?.isFile() || stat.size <= 0) continue;

      await execFileAsync('sips', ['-Z', String(maxEdge), filePath], {
        timeout: 15000,
        maxBuffer: 500_000,
      }).catch(() => undefined);

      const dimensions = await imageDimensions(filePath).catch(() => ({ width: 0, height: 0 }));
      const imageBase64 = await fs.readFile(filePath, 'base64');
      if (!imageBase64) continue;

      screens.push({
        displayIndex: index + 1,
        label: `Monitor ${index + 1}`,
        mimeType: 'image/jpeg',
        imageBase64,
        width: dimensions.width,
        height: dimensions.height,
        capturedAt,
      });
    }

    if (screens.length === 0) {
      throw new Error(firstError
        ? screenCaptureErrorMessage([firstError])
        : 'Screen capture returned no image files. Check macOS Screen Recording permission for Jasper.');
    }

    return {
      ok: true,
      message: `Captured ${screens.length} monitor${screens.length === 1 ? '' : 's'}.`,
      screens,
      capturedAt,
      maxDisplays,
      maxEdge,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function openAIVision(args = {}) {
  const question = String(args.question || 'What do you see in this camera frame?');
  const source = String(args.source || 'camera').trim() || 'camera';
  const imageBase64 = String(args.imageBase64 || '').trim();
  const checked = normalizeVisionImages(Array.isArray(args.images) && args.images.length
    ? args.images.map(image => ({ imageBase64: image?.imageBase64 || image?.data, label: image?.label }))
    : imageBase64 ? [{ imageBase64, label: source === 'screen' ? 'Screen snapshot' : 'Camera snapshot' }] : []);
  if (!checked.ok) return { ok: false, message: checked.message };
  const { images } = checked;
  const mode = String(args.mode || 'general');
  const responseLength = String(args.responseLength || 'brief');

  const modeInstruction = mode === 'ocr'
    ? 'Read visible text, labels, screens, documents, or handwriting. Quote only text you can actually read. State uncertainty for unreadable text.'
    : mode === 'detail'
      ? 'Describe the image thoroughly. Cover the main subject, setting, notable objects, people if visible without identifying them, text if readable, spatial layout, colors, lighting, mood, and any uncertainty.'
      : 'Identify the main visible scene or objects.';
  const responseInstruction = responseLength === 'detailed'
    ? 'Answer in plain text, no markdown. Use 8 to 12 concise sentences when there is enough visible detail. Be specific and concrete. Mention uncertainty plainly.'
    : responseLength === 'normal'
      ? 'Answer in plain text, no markdown. Use 4 to 6 short sentences. Mention uncertainty plainly.'
      : 'Answer in plain text, no markdown. Use 1 or 2 short sentences. Start with the direct answer. Mention only the most important visible details.';

  const visionPrompt = `Analyze this ${source} snapshot${images.length > 1 ? ' set' : ''}.
Mode: ${mode}
Response length: ${responseLength}
User question: ${question}
Images: ${images.map((image, index) => `${index + 1}. ${image.label}`).join('; ')}
${modeInstruction}
${responseInstruction}
Do not invent details that are not visible.`;
  const routedVision = await modelRouter.completeIfRouted('vision', {
    prompt: visionPrompt,
    images: images.map(image => ({ mimeType: image.mimeType, data: image.imageBase64 })),
  });
  if (routedVision) {
    const text = String(routedVision.text || '').trim();
    if (!text) return { ok: false, message: 'No visual analysis was returned.' };
    return {
      ok: true,
      message: 'Vision analysis complete.',
      text,
      model: routedVision.route.model,
      provider: routedVision.route.provider,
    };
  }

  const response = await openAIJson('responses', {
    model: currentOpenAITextModel(),
    input: [{
      role: 'user',
      content: [
        {
          type: 'input_text',
          text: `Analyze this ${source} snapshot${images.length > 1 ? ' set' : ''}.
Mode: ${mode}
Response length: ${responseLength}
User question: ${question}
Images: ${images.map((image, index) => `${index + 1}. ${image.label}`).join('; ')}
${modeInstruction}
${responseInstruction}
Do not invent details that are not visible.`,
        },
        ...images.map(image => ({
          type: 'input_image',
          image_url: `data:${image.mimeType};base64,${image.imageBase64}`,
        })),
      ],
    }],
  });

  const text = textFromOpenAIResponse(response);
  if (!text) return { ok: false, message: 'No visual analysis was returned.' };

  return {
    ok: true,
    message: 'OpenAI vision analysis complete.',
    text,
    model: currentOpenAITextModel(),
  };
}

async function openAIWebSearch(args = {}) {
  const query = normalizeWebSearchQuery(args.query);
  if (!query) return { ok: false, message: 'Search query is required.' };

  const route = await backupSearchRoute(Boolean(openAIApiKey()), modelRouter, args.searchDestination);
  if (!route) throw new Error('Reference search needs a selected CLI login or a configured web search provider.');
  if (route.provider !== 'openai') return searchCliReferences(query, modelRouter, fetch, route);

  const model = currentOpenAITextModel();
  const ask = options => openAIJson('responses', buildWebSearchRequest(query, model, options));
  let response;
  try {
    response = await ask();
  } catch (error) {
    // A text model that takes no reasoning setting rejects the request; ask again without it.
    // Only then: any other failure, a refused question included, is not sent twice.
    if (!isUnsupportedReasoningError(error)) throw error;
    response = await ask({ reasoning: false });
  }
  const { text, sources } = readWebSearchResponse(response);
  if (!text) throw new Error('OpenAI returned no search answer.');
  return {
    ok: true,
    message: 'Web search complete.',
    text,
    sources,
    model,
    provider: 'openai',
  };
}

// The same search through the Claude sign-in on this Mac instead of a key.
async function claudeWebSearch(args = {}) {
  const query = normalizeWebSearchQuery(args.query);
  if (!query) return { ok: false, message: 'Search query is required.' };

  const command = process.env.JASPER_CLAUDE_CLI || 'claude';
  const env = claudeCliEnv();
  await requirePlanLogin('claude', command, env, execFileAsync);
  const { text, sources, model } = await runClaudeWebSearch({ query, command, env, spawnImpl: spawn });
  return {
    ok: true,
    message: 'Web search complete.',
    text,
    sources,
    model,
    provider: 'claude-subscription',
  };
}

async function openAIMeetingSummary(args = {}) {
  const transcript = String(args.transcript || '').trim();
  if (!transcript) {
    return { ok: true, message: 'No transcript captured.', transcript: '', summary: 'No transcript captured.', actionItems: [] };
  }

  const meetingPrompt = `Clean this meeting transcript, summarize it, and extract action items. Return exactly this format:
CLEAN_TRANSCRIPT:
<same meeting transcript with punctuation, obvious speech-recognition cleanup, and stop-recorder command phrases removed. Preserve meaning. Do not invent content.>

SUMMARY:
<concise summary>

ACTION_ITEMS_JSON:
[{"title":"...", "priority":3, "dueDate":"", "notes":"..."}]

Transcript:
${transcript}`;
  const routedMeeting = await modelRouter.completeIfRouted('meetings', { prompt: meetingPrompt });
  if (args.routeOnly && !routedMeeting) throw new Error('The meeting route changed. Your transcript has been kept locally.');
  const meetingModel = routedMeeting ? routedMeeting.route.model : currentOpenAITextModel();
  const text = routedMeeting
    ? routedMeeting.text
    : textFromOpenAIResponse(await openAIJson('responses', { model: meetingModel, input: meetingPrompt }));
  const cleanedTranscript = text.match(/CLEAN_TRANSCRIPT:\s*([\s\S]*?)SUMMARY:/)?.[1]?.trim() || transcript;
  const summary = text.match(/SUMMARY:\s*([\s\S]*?)ACTION_ITEMS_JSON:/)?.[1]?.trim() || text.trim();
  const actionJson = text.match(/ACTION_ITEMS_JSON:\s*([\s\S]*)/)?.[1]?.trim() || '[]';
  let actionItems = [];
  try {
    actionItems = JSON.parse(actionJson.replace(/```json|```/g, '').trim());
    if (!Array.isArray(actionItems)) actionItems = [];
  } catch {
    actionItems = [];
  }

  return { ok: true, message: 'Meeting summary complete.', transcript: cleanedTranscript, summary, actionItems, model: meetingModel };
}

async function openAICallReply(args = {}) {
  const transcript = String(args.transcript || '').trim();
  if (!transcript) return { ok: false, message: 'Call transcript is required.' };

  const callPrompt = `The user is on a live phone call and wants a concise spoken reply to the caller.
	Return only the words to say aloud.
	Rules:
	- 45 words maximum.
- Be direct, helpful, and natural.
- Do not pretend to be the user.
- Do not make legal, medical, financial, or scheduling commitments.
- Ask for confirmation when details are unclear.
- If the caller asks who is speaking, say you are Jasper assisting on the user's computer.

	Recent call transcript:
	${transcript}`;
  const routedCall = await modelRouter.completeIfRouted('calls', { prompt: callPrompt, maxTokens: 400 });
  if (args.routeOnly && !routedCall) throw new Error('The call reply route changed. Choose your model again before sending the transcript.');
  const callModel = routedCall ? routedCall.route.model : currentOpenAITextModel();
  const callText = routedCall
    ? routedCall.text
    : textFromOpenAIResponse(await openAIJson('responses', { model: callModel, input: callPrompt }));
  const rawReply = callText.replace(/^["“]|["”]$/g, '').trim();
  return {
    ok: true,
    message: 'Call reply drafted.',
    reply: rawReply,
    model: callModel,
  };
}

async function writeMorningBriefingMarkdown(record) {
  record.path = await writeMarkdown(
    path.join('Morning Briefings', `${record.dateKey}-ai-news.md`),
    {
      type: 'morning-briefing',
      date: record.dateKey,
      status: record.status,
      timezone: record.timezone,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      introPlayedAt: record.introPlayedAt || '',
      formatVersion: record.formatVersion || MORNING_BRIEFING_FORMAT_VERSION,
    },
    `# AI Morning Briefing ${record.dateKey}

## Status

${record.status}${record.error ? `\n\nError: ${record.error}` : ''}
${record.postGenerationWarning ? `\n\nPost-generation warning: ${record.postGenerationWarning}` : ''}

## Spoken Briefing

${record.briefingText || 'No briefing text yet.'}

## Stories

${(record.stories || []).map((story, index) => `${index + 1}. **${story.title || 'Untitled'}**\n   - What happened: ${story.summary || 'N/A'}\n   - Why it matters: ${story.whyItMatters || 'N/A'}`).join('\n') || 'No stories saved.'}

## Sources

${(record.sources || []).map(source => `- [${source.title || source.url}](${source.url})`).join('\n') || 'No sources saved.'}
`
  );
  return record;
}

async function saveMorningBriefingRecord(record) {
  return withIndexTransaction('morningBriefings', async () => {
    const records = await readIndex('morningBriefings', { strict: true });
    const nextRecords = records.filter(item => item.id !== record.id && item.dateKey !== record.dateKey);
    record.updatedAt = new Date().toISOString();
    await writeMorningBriefingMarkdown(record);
    nextRecords.push(record);
    nextRecords.sort((a, b) => String(b.dateKey).localeCompare(String(a.dateKey)));
    await writeIndex('morningBriefings', nextRecords.slice(0, 30));
    return record;
  });
}

async function generateMorningBriefing(record) {
  const apiKey = geminiApiKey();
  if (!apiKey) {
    const fallbackRoute = await modelRouter.firstCliRouteFor(['brain', 'workBrain']);
    if (!fallbackRoute) {
      throw new Error('Connect a CLI login or save a Gemini key in Settings > AI & keys to generate the Morning Briefing.');
    }
    const feed = await getHudHeadlines({ topic: 'ai', limit: 5, fetchImpl: fetch });
    const rawStories = Array.isArray(feed?.stories) ? feed.stories.slice(0, 5) : [];
    if (!rawStories.length) {
      throw new Error('Could not fetch today’s AI news headlines for the Morning Briefing.');
    }
    const headlineList = rawStories
      .map((item, idx) => `${idx + 1}. ${item.title} (${item.source || 'AI news'})${item.summary ? ` — ${item.summary}` : ''}`)
      .join('\n');
    const cliPrompt = `Summarize these ${rawStories.length} AI news stories from the available feeds for ${record.dateKey}.
Do not start with "Good morning" or any greeting. Keep briefingText to one concise spoken sentence naming or grouping the supplied headlines, and write briefingJoke as one short cheeky sentence specifically about those exact headlines.

Stories:
${headlineList}

End with this exact JSON block:
___JSON_START___
{
  "briefingText": "...",
  "briefingJoke": "...",
  "stories": [
    { "title": "...", "summary": "...", "whyItMatters": "..." }
  ]
}
___JSON_END___`;
    const fullText = await modelRouter.completeWithRoute(fallbackRoute, { prompt: cliPrompt, maxTokens: 1400 });
    const parsed = extractMarkedJson(fullText);
    const stories = (Array.isArray(parsed?.stories) && parsed.stories.length ? parsed.stories : rawStories)
      .slice(0, 5)
      .map((story, idx) => ({
        title: String(story?.title || rawStories[idx]?.title || 'Untitled AI story').trim(),
        summary: String(story?.summary || rawStories[idx]?.summary || '').trim(),
        whyItMatters: String(story?.whyItMatters || '').trim(),
      }));
    const briefingText = composeMorningBriefingText(
      parsed?.briefingText || fullText.replace(/___JSON_START___[\s\S]*/g, '').trim(),
      stories,
      parsed?.briefingJoke,
    );
    const sources = rawStories.filter(item => item.url).map(item => ({ title: item.title, url: item.url }));
    return finishMorningBriefing(record, briefingText, stories, sources);
  }

  const ai = new GoogleGenAI({ apiKey, httpOptions: { fetch } });
  const prompt = `
You are JASPER's backend morning briefing agent. Search the web for current AI news for ${record.dateKey}.

Use a headline-first web search approach:
- First run a broad search for the most important AI news headlines today. Do not rely only on company pages; include reputable tech and business outlets when they have bigger, fresher, or better-confirmed headlines.
- Also check current AI stories from Meta AI, Microsoft AI, NVIDIA AI, TechCrunch AI, The Verge AI, VentureBeat AI, Bloomberg Technology, Reuters Technology, CNBC Technology, Ars Technica, and MIT Technology Review.
- Then include first-party company updates, changelogs, releases, model cards, and safety notes from:
  - Anthropic: anthropic.com/news and red.anthropic.com
  - OpenAI: openai.com/news and openai.com/index
  - Google / DeepMind: blog.google, deepmind.google/blog, and ai.google.dev
  - Perplexity: perplexity.ai/changelog and docs.perplexity.ai changelog pages
  - Genspark: genspark.ai/blog and blog.genspark.ai
  - Midjourney: updates.midjourney.com and docs.midjourney.com model/version notes
  - Grok / xAI: x.ai/news, x.ai/grok, grok.com/news, and data.x.ai model cards or safety documents
- Run explicit targeted searches for these source groups using queries like:
  - site:anthropic.com/news OR site:red.anthropic.com Anthropic AI release update today
  - site:openai.com/news OR site:openai.com/index OpenAI release update today
  - site:blog.google OR site:deepmind.google/blog OR site:ai.google.dev Gemini DeepMind AI release update today
  - site:perplexity.ai/changelog OR site:docs.perplexity.ai Perplexity changelog release update
  - site:genspark.ai/blog OR site:blog.genspark.ai Genspark AI release update
  - site:updates.midjourney.com OR site:docs.midjourney.com Midjourney model update release
  - site:x.ai/news OR site:grok.com/news OR site:data.x.ai Grok xAI model release update

Return exactly 5 important headline stories for the visual story list. Prefer product launches, policy/regulatory changes, safety incidents, major research releases, market-moving company news, and infrastructure/model announcements.
Do not start the briefing with "Good morning", "Good afternoon", "Good evening", "Sir", "Chief", or any greeting. The frontend already handled the greeting. Start directly with the AI news.
Keep briefingText to one concise high-level sentence that names or groups the five actual headlines without turning into a long monologue. Separately write briefingJoke as one short sentence that specifically jokes about those exact headlines, companies, products, or topics. The joke must not be generic; avoid reusable lines about tokens, generic progress, generic vaporware, or generic "everyone is normal" jokes. Do not include a closing question; the frontend will ask whether the user wants to dive deeper.

OUTPUT: Start with one concise sentence. End with exactly one JSON block:
___JSON_START___
{
  "briefingText": "One concise spoken sentence summarizing five actual AI headlines at a high level, with no greeting and no closing question.",
  "briefingJoke": "One short cheeky sentence that is specifically based on those five headlines, companies, products, or topics.",
  "stories": [
    {
      "title": "",
      "summary": "",
      "whyItMatters": ""
    }
  ]
}
___JSON_END___
`;

  const interaction = await ai.interactions.create({
    model: MORNING_BRIEFING_MODEL,
    input: prompt,
    tools: [{ type: 'google_search' }],
    store: false,
  });
  assertInteractionCompleted(interaction);

  const fullText = interactionText(interaction);
  const parsed = extractMarkedJson(fullText);
  const stories = Array.isArray(parsed?.stories) ? parsed.stories.slice(0, 5).map(story => ({
    title: String(story?.title || 'Untitled AI story').trim(),
    summary: String(story?.summary || '').trim(),
    whyItMatters: String(story?.whyItMatters || '').trim(),
  })) : [];
  const briefingText = composeMorningBriefingText(
    parsed?.briefingText || fullText.replace(/___JSON_START___[\s\S]*/g, '').trim() || 'I found AI news, but the briefing could not be formatted cleanly.',
    stories,
    parsed?.briefingJoke
  );

  return finishMorningBriefing(record, briefingText, stories, interactionSources(interaction));
}

async function finishMorningBriefing(record, briefingText, stories, sources) {
  record.status = 'ready';
  record.completedAt = new Date().toISOString();
  record.formatVersion = MORNING_BRIEFING_FORMAT_VERSION;
  record.briefingText = briefingText;
  record.stories = stories;
  record.sources = sources;
  record.error = '';
  await saveMorningBriefingRecord(record);
  try {
    await appendMemoryLog('morning-briefing', `AI Morning Briefing ${record.dateKey}`, `- Status: ready\n- Stories: ${stories.length}\n- Sources: ${record.sources.length}`);
  } catch (error) {
    record.postGenerationWarning = `Memory log unavailable after briefing generation: ${error instanceof Error ? error.message : 'unknown error'}`;
    await saveMorningBriefingRecord(record);
  }
  return record;
}

function startMorningBriefingJob(record) {
  if (morningBriefingJobs.has(record.dateKey)) return morningBriefingJobs.get(record.dateKey);

  const job = generateMorningBriefing(record)
    .catch(async error => {
      if (recoverGeneratedMorningBriefing(record, error instanceof Error ? error.message : 'unknown post-generation error')) {
        await saveMorningBriefingRecord(record);
        return record;
      }
      record.status = 'failed';
      record.error = error instanceof Error ? error.message : 'Unknown briefing error.';
      record.completedAt = new Date().toISOString();
      await saveMorningBriefingRecord(record);
      return record;
    })
    .finally(() => {
      morningBriefingJobs.delete(record.dateKey);
    });

  morningBriefingJobs.set(record.dateKey, job);
  return job;
}

async function prepareMorningBriefing(args = {}) {
  return withIndexTransaction('morningBriefings', async () => {
    if (!geminiApiKey() && !(await modelRouter.firstCliRouteFor(['brain', 'workBrain']))) {
      return geminiSetupNeededResult();
    }

    const timezone = String(args.timezone || DEFAULT_TIMEZONE);
    const dateKey = String(args.dateKey || getLocalDateKey(timezone));
    const records = await readIndex('morningBriefings', { strict: true });
    let record = records.find(item => item.dateKey === dateKey);

    if (recoverGeneratedMorningBriefing(record, record?.error)) {
      await saveMorningBriefingRecord(record);
    }

    if (!record) {
      const now = new Date().toISOString();
      record = {
        id: createId('briefing'),
        type: 'morning-briefing',
        dateKey,
        timezone,
        status: 'preparing',
        createdAt: now,
        updatedAt: now,
        formatVersion: MORNING_BRIEFING_FORMAT_VERSION,
        startedAt: now,
        completedAt: '',
        introPlayedAt: '',
        briefingText: '',
        stories: [],
        sources: [],
        error: '',
      };
      await saveMorningBriefingRecord(record);
    }

    if (record.status === 'idle' || record.status === 'failed') {
      record.status = 'preparing';
      record.startedAt = new Date().toISOString();
      record.completedAt = '';
      record.briefingText = '';
      record.stories = [];
      record.sources = [];
      record.error = '';
      record.formatVersion = MORNING_BRIEFING_FORMAT_VERSION;
      await saveMorningBriefingRecord(record);
    }

    if (record.status === 'ready' && record.formatVersion !== MORNING_BRIEFING_FORMAT_VERSION) {
      record.status = 'preparing';
      record.startedAt = new Date().toISOString();
      record.completedAt = '';
      record.briefingText = '';
      record.stories = [];
      record.sources = [];
      record.error = '';
      record.formatVersion = MORNING_BRIEFING_FORMAT_VERSION;
      await saveMorningBriefingRecord(record);
    }

    if (record.status === 'preparing') {
      startMorningBriefingJob(record);
    }

    return { ok: true, message: `Morning briefing is ${record.status}.`, briefing: record };
  });
}

async function getMorningBriefing(args = {}) {
  return withIndexTransaction('morningBriefings', async () => {
    const timezone = String(args.timezone || DEFAULT_TIMEZONE);
    const dateKey = String(args.dateKey || getLocalDateKey(timezone));
    const records = await readIndex('morningBriefings', { strict: true });
    const record = records.find(item => item.dateKey === dateKey);
    if (!record) return { ok: true, message: 'No morning briefing exists for today.', briefing: null, status: 'idle' };
    if (recoverGeneratedMorningBriefing(record, record.error)) {
      await saveMorningBriefingRecord(record);
    }
    return { ok: true, message: `Morning briefing is ${record.status}.`, briefing: record, status: record.status };
  });
}

async function markMorningIntroPlayed(args = {}) {
  return withIndexTransaction('morningBriefings', async () => {
    const timezone = String(args.timezone || DEFAULT_TIMEZONE);
    const dateKey = String(args.dateKey || getLocalDateKey(timezone));
    const records = await readIndex('morningBriefings', { strict: true });
    let record = records.find(item => item.dateKey === dateKey);

    if (!record) {
      const now = new Date().toISOString();
      record = {
        id: createId('briefing'),
        type: 'morning-briefing',
        dateKey,
        timezone,
        status: 'idle',
        createdAt: now,
        updatedAt: now,
        formatVersion: MORNING_BRIEFING_FORMAT_VERSION,
        startedAt: '',
        completedAt: '',
        introPlayedAt: '',
        briefingText: '',
        stories: [],
        sources: [],
        error: '',
      };
      await saveMorningBriefingRecord(record);
    }

    if (!record) return { ok: false, message: 'Could not create morning briefing record.' };
    if (record.introPlayedAt) {
      return { ok: true, message: 'Morning intro already played today.', shouldPlay: false, briefing: record };
    }

    record.introPlayedAt = new Date().toISOString();
    await saveMorningBriefingRecord(record);
    return { ok: true, message: 'Morning intro marked as played.', shouldPlay: true, briefing: record };
  });
}

async function resetMorningIntro(args = {}) {
  return withIndexTransaction('morningBriefings', async () => {
    const timezone = String(args.timezone || DEFAULT_TIMEZONE);
    const dateKey = String(args.dateKey || getLocalDateKey(timezone));
    const records = await readIndex('morningBriefings', { strict: true });
    let record = records.find(item => item.dateKey === dateKey);

    if (!record) {
      const now = new Date().toISOString();
      record = {
        id: createId('briefing'),
        type: 'morning-briefing',
        dateKey,
        timezone,
        status: 'idle',
        createdAt: now,
        updatedAt: now,
        formatVersion: MORNING_BRIEFING_FORMAT_VERSION,
        startedAt: '',
        completedAt: '',
        introPlayedAt: '',
        briefingText: '',
        stories: [],
        sources: [],
        error: '',
      };
    }

    if (!record) return { ok: false, message: 'Could not create morning briefing record.' };

    record.introPlayedAt = '';
    record.status = 'idle';
    record.startedAt = '';
    record.completedAt = '';
    record.briefingText = '';
    record.stories = [];
    record.sources = [];
    record.error = '';
    record.formatVersion = MORNING_BRIEFING_FORMAT_VERSION;
    await saveMorningBriefingRecord(record);
    return { ok: true, message: 'Morning intro and cached briefing reset for today.', briefing: record };
  });
}

function textValue(value) {
  return String(value || '').trim();
}

function hashPairingSecret(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function safeHashEqual(left, right) {
  const leftValue = String(left || '');
  const rightValue = String(right || '');
  if (!leftValue || !rightValue || leftValue.length !== rightValue.length) return false;
  return crypto.timingSafeEqual(Buffer.from(leftValue), Buffer.from(rightValue));
}

function pairingCodeHash(code, salt) {
  return hashPairingSecret(`${String(code || '').trim()}:${String(salt || '').trim()}`);
}

function unwrapPayload(value) {
  let current = value;
  for (let index = 0; index < 5; index += 1) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) break;
    if (current.data !== undefined) {
      current = current.data;
      continue;
    }
    if (current.result !== undefined) {
      current = current.result;
      continue;
    }
    if (current.payload !== undefined) {
      current = current.payload;
      continue;
    }
    break;
  }
  return current;
}

function firstArrayByKeys(payload, keys = []) {
  const candidates = [payload, unwrapPayload(payload)];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    if (!candidate || typeof candidate !== 'object') continue;
    for (const key of keys) {
      if (Array.isArray(candidate[key])) return candidate[key];
    }
  }
  return [];
}

function firstStringByKeys(payload, keys = []) {
  const candidates = [payload, unwrapPayload(payload)];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    for (const key of keys) {
      const value = candidate[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
  }
  return '';
}

function waveSessionId(session = {}) {
  return textValue(session.id || session.sessionId || session.session_id || session.uuid || session.externalId);
}

function normalizeWaveSessionPayload(result) {
  const payload = unwrapPayload(result);
  if (Array.isArray(payload)) return {};
  if (payload && typeof payload === 'object') {
    if (payload.session && typeof payload.session === 'object') return payload.session;
    return payload;
  }
  return {};
}

function normalizeWaveSessionList(result) {
  const payload = unwrapPayload(result);
  const sessions = firstArrayByKeys(payload, ['sessions', 'items', 'results', 'data']);
  return sessions.filter(item => item && typeof item === 'object');
}

function normalizeWaveActionItems(result) {
  const payload = unwrapPayload(result);
  const items = firstArrayByKeys(payload, ['actionItems', 'action_items', 'items', 'tasks', 'todos', 'data']);
  return items
    .map(item => {
      if (typeof item === 'string') return { title: item.trim(), priority: 3, notes: 'Imported from Wave.' };
      if (!item || typeof item !== 'object') return null;
      const title = textValue(item.title || item.text || item.task || item.description || item.content);
      if (!title) return null;
      return {
        title,
        priority: clampNumber(item.priority, 1, 5, 3),
        dueDate: textValue(item.dueDate || item.due_date || item.deadline),
        notes: textValue(item.notes || item.context || item.reason || 'Imported from Wave.'),
      };
    })
    .filter(Boolean);
}

function normalizeWaveTranscript(result, fallback = {}) {
  const payload = unwrapPayload(result);
  const fallbackPayload = fallback && typeof fallback === 'object' ? fallback : {};
  const segments = firstArrayByKeys(payload, ['segments', 'utterances', 'entries', 'transcriptSegments'])
    .concat(firstArrayByKeys(fallbackPayload, ['segments', 'utterances', 'entries', 'transcriptSegments']))
    .filter(item => item && typeof item === 'object');

  if (segments.length) {
    return segments
      .map(segment => {
        const speaker = textValue(segment.speaker || segment.speakerName || segment.speaker_name || segment.name || segment.role);
        const text = textValue(segment.text || segment.content || segment.transcript || segment.words);
        if (!text) return '';
        return speaker ? `${speaker}: ${text}` : text;
      })
      .filter(Boolean)
      .join('\n');
  }

  return firstStringByKeys(payload, [
    'speaker_labeled',
    'speakerLabeled',
    'transcript',
    'text',
    'plain',
    'content',
    'summary',
  ]) || firstStringByKeys(fallbackPayload, [
    'speaker_labeled',
    'speakerLabeled',
    'transcript',
    'text',
    'plain',
    'content',
    'summary',
  ]) || textValue(result?.text);
}

function waveTitle(session, sessionId) {
  return textValue(
    session.title
      || session.name
      || session.topic
      || session.summaryTitle
      || session.summary?.title
      || `Wave session ${sessionId}`
  );
}

function waveSummary(session, transcript, actionItems = []) {
  const summary = textValue(
    (typeof session.summary === 'string' ? session.summary : '')
      || session.summary?.text
      || session.summary?.content
      || session.aiSummary
      || session.description
      || session.notes
      || session.overview
  );
  const transcriptPreview = transcript
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, 8)
    .join('\n');
  const actionText = actionItems.length
    ? `\n\nAction items:\n${actionItems.map(item => `- ${item.title}`).join('\n')}`
    : '';
  return `${summary || 'Imported from Wave with speaker-labeled transcript.'}${transcriptPreview ? `\n\nTranscript preview:\n${transcriptPreview}` : ''}${actionText}`;
}

async function fetchWaveSessionBundle(args = {}) {
  const sessionId = textValue(args.sessionId || args.session_id || args.id);
  if (!sessionId) return { ok: false, message: 'ingest_wave_session requires sessionId.' };

  const preferredProvider = textValue(args.provider || '');
  const apiReady = getWaveApiStatus().ready && preferredProvider !== 'mcp';
  const errors = [];

  if (apiReady) {
    const [sessionResult, transcriptResult, actionItemsResult] = await Promise.all([
      waveApiGetSession({ sessionId }),
      waveApiGetTranscript({ sessionId }),
      waveApiGetActionItems({ sessionId }),
    ]);
    if (sessionResult.ok || transcriptResult.ok) {
      return {
        ok: true,
        provider: 'wave_api',
        sessionId,
        session: normalizeWaveSessionPayload(sessionResult),
        transcript: normalizeWaveTranscript(transcriptResult, normalizeWaveSessionPayload(sessionResult)),
        actionItems: normalizeWaveActionItems(actionItemsResult),
        warnings: [sessionResult, transcriptResult, actionItemsResult].filter(result => result && !result.ok).map(result => result.message),
      };
    }
    errors.push(sessionResult.message, transcriptResult.message);
  }

  const [sessionResult, transcriptResult] = await Promise.all([
    waveGetSession({ sessionId, includeTranscript: true }),
    waveGetTranscript({ sessionId, format: 'speaker_labeled' }),
  ]);
  if (sessionResult.ok || transcriptResult.ok) {
    const session = normalizeWaveSessionPayload(sessionResult);
    return {
      ok: true,
      provider: 'wave_mcp',
      sessionId,
      session,
      transcript: normalizeWaveTranscript(transcriptResult, session),
      actionItems: [],
      warnings: [sessionResult, transcriptResult].filter(result => result && !result.ok).map(result => result.message),
    };
  }

  return {
    ok: false,
    message: errors.filter(Boolean).concat(sessionResult.message, transcriptResult.message).filter(Boolean).join(' ') || 'Wave session could not be loaded.',
  };
}

// The Wave connection from Settings › Connectors & plugins, for status lines.
async function waveConnectionSummary() {
  const state = await extensions.readState().catch(() => null);
  const connector = (state?.connectors || []).find(item => item && /wave/i.test(`${item.id} ${item.name}`));
  if (!connector) return { added: false, ready: false, message: 'Not added. Add Wave in Settings › Connectors & plugins.' };
  const ready = Boolean(await usableWaveConnection());
  return {
    added: true,
    ready,
    name: connector.name,
    message: ready ? `Ready through "${connector.name}".`
      : connector.enabled === false ? `"${connector.name}" is turned off in Settings › Connectors & plugins.`
        : /token/i.test(connector.lastError || '') || connector.hasSecret !== true ? `"${connector.name}" needs its Wave key. Paste it in Settings › Connectors & plugins.`
          : `"${connector.name}" needs attention in Settings › Connectors & plugins.`,
  };
}

async function waveMemoryStatus() {
  const imports = await readIndex('waveMemoryImports', { strict: true });
  const configured = {
    waveMcp: getWaveAdapterStatus(),
    waveApi: getWaveApiStatus(),
    waveConnection: await waveConnectionSummary(),
  };
  const sorted = [...imports].sort((a, b) => String(b.importedAt || '').localeCompare(String(a.importedAt || '')));
  return {
    ok: true,
    message: `Wave ambient memory has ${imports.length} imported session${imports.length === 1 ? '' : 's'}.`,
    configured,
    importedCount: imports.length,
    latestImport: sorted[0] || null,
    imports: sorted.slice(0, 20),
  };
}

async function findRecordBySourceSessionId(indexName, sessionId) {
  const records = await readIndex(indexName);
  return records.find(record => (
    String(record?.source || '') === 'wave'
    && String(record?.sourceSessionId || '') === String(sessionId || '')
  )) || null;
}

async function upsertWaveImportRecord(record) {
  return withIndexTransaction('waveMemoryImports', async () => {
    const imports = await readIndex('waveMemoryImports', { strict: true });
    const nextImports = imports.filter(item => item.waveSessionId !== record.waveSessionId).concat(record);
    await writeIndex('waveMemoryImports', nextImports);
    return record;
  });
}

async function ingestWaveSession(args = {}) {
  const sessionId = textValue(args.sessionId || args.session_id || args.id);
  if (!sessionId) return { ok: false, message: 'ingest_wave_session requires sessionId.' };

  const imports = await readIndex('waveMemoryImports', { strict: true });
  const existing = imports.find(item => item.waveSessionId === sessionId);
  const existingIsComplete = existing && !['failed', 'partial', 'importing'].includes(String(existing.status || 'imported'));
  if (existingIsComplete && args.force !== true) {
    return {
      ok: true,
      skipped: true,
      message: `Wave session ${sessionId} is already in Jasper memory.`,
      import: existing,
    };
  }

  const bundle = await fetchWaveSessionBundle({ ...args, sessionId });
  if (!bundle.ok) return bundle;
  const transcript = textValue(bundle.transcript);
  if (!transcript) return { ok: false, message: `Wave session ${sessionId} did not include a transcript Jasper could import.` };

  const now = new Date().toISOString();
  const title = textValue(args.title) || waveTitle(bundle.session, sessionId);
  const folder = slugify(args.folder || 'work');
  const actionItems = normalizeWaveActionItems(bundle.actionItems);
  const shouldCreateTodos = args.createTodos === true;
  const summary = waveSummary(bundle.session, transcript, actionItems);
  const importBase = {
    id: existing?.id || createId('wave_import'),
    waveSessionId: sessionId,
    title,
    provider: bundle.provider,
    folder,
    actionItemCount: actionItems.length,
    todosCreated: shouldCreateTodos ? actionItems.length : 0,
    transcriptLineCount: transcript.split(/\r?\n/).filter(Boolean).length,
    warnings: bundle.warnings || [],
  };
  await upsertWaveImportRecord({
    ...importBase,
    status: 'importing',
    startedAt: now,
    previousStatus: existing?.status || '',
  });

  let meeting = null;
  let memory = null;
  try {
    const existingMeeting = args.force === true ? null : await findRecordBySourceSessionId('meetings', sessionId);
    meeting = existingMeeting
      ? { ok: true, reused: true, meeting: existingMeeting, maintenanceWarnings: [] }
      : await saveMeeting({
          title,
          transcript,
          rawTranscript: transcript,
          summary,
          actionItems: shouldCreateTodos ? actionItems : [],
          source: 'wave',
          sourceSessionId: sessionId,
          sourceProvider: bundle.provider,
        });
    const existingMemory = args.force === true ? null : await findRecordBySourceSessionId('memories', sessionId);
    memory = existingMemory
      ? { ok: true, reused: true, memory: existingMemory, maintenanceWarnings: [] }
      : await createMemory({
          title: `Wave memory: ${title}`,
          content: [
            `Wave session ${sessionId} imported as ambient memory.`,
            `Provider: ${bundle.provider}.`,
            '',
            summary,
          ].join('\n'),
          category: folder,
          source: 'wave',
          sourceSessionId: sessionId,
          tags: ['wave', 'ambient-memory', folder],
          importance: clampNumber(args.importance, 1, 10, 6),
          relatedMemories: [title],
        });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failedRecord = await upsertWaveImportRecord({
      ...importBase,
      status: 'failed',
      failedAt: new Date().toISOString(),
      meetingId: meeting?.meeting?.id || '',
      memoryId: memory?.memory?.id || '',
      error: message,
    }).catch(() => ({
      ...importBase,
      status: 'failed',
      failedAt: new Date().toISOString(),
      error: message,
    }));
    return {
      ok: false,
      status: 'wave_import_failed',
      message: `Wave session "${title}" could not be fully imported: ${message}`,
      import: failedRecord,
    };
  }

  const warnings = [
    ...(bundle.warnings || []),
    ...(meeting?.maintenanceWarnings || []),
    ...(memory?.maintenanceWarnings || []),
  ];
  const record = await upsertWaveImportRecord({
    ...importBase,
    status: 'imported',
    importedAt: new Date().toISOString(),
    meetingId: meeting.meeting?.id || '',
    memoryId: memory.memory?.id || '',
    meetingReused: Boolean(meeting.reused),
    memoryReused: Boolean(memory.reused),
    warnings,
  });

  return {
    ok: true,
    message: `Imported Wave session "${title}" into Jasper memory.${shouldCreateTodos && actionItems.length ? ` Created ${actionItems.length} todo${actionItems.length === 1 ? '' : 's'}.` : ''}`,
    import: record,
    meeting: meeting.meeting ? { id: meeting.meeting.id, title: meeting.meeting.title, path: meeting.meeting.path } : null,
    memory: memory.memory ? { id: memory.memory.id, title: memory.memory.title, path: memory.memory.path } : null,
  };
}

async function syncWaveSessions(args = {}) {
  const limit = clampNumber(args.limit, 1, 25, 5);
  const provider = textValue(args.provider || '');
  let sessionResult = null;

  if (getWaveApiStatus().ready && provider !== 'mcp') {
    sessionResult = await waveApiListSessions({ limit, folder: args.folder, since: args.since });
  }
  if (!sessionResult?.ok) {
    sessionResult = await waveListSessions({ limit, folder: args.folder });
  }
  if (!sessionResult.ok) return sessionResult;

  const sessions = normalizeWaveSessionList(sessionResult).slice(0, limit);
  const results = [];
  for (const session of sessions) {
    const id = waveSessionId(session);
    if (!id) continue;
    results.push(await ingestWaveSession({
      ...args,
      sessionId: id,
      title: waveTitle(session, id),
      provider: sessionResult.provider === 'wave_api' ? 'api' : provider,
    }));
  }
  const imported = results.filter(result => result.ok && !result.skipped).length;
  const skipped = results.filter(result => result.ok && result.skipped).length;
  const failed = results.filter(result => !result.ok).length;
  return {
    ok: true,
    message: `Wave memory sync finished: ${imported} imported, ${skipped} skipped, ${failed} failed.`,
    imported,
    skipped,
    failed,
    results: results.map(result => ({
      ok: result.ok,
      skipped: Boolean(result.skipped),
      message: result.message,
      import: result.import || null,
    })),
  };
}

async function runtimeStatus() {
  const orchestration = await getOrchestrationStatus().catch(error => ({
    ok: false,
    message: error instanceof Error ? error.message : String(error),
  }));
  const providerStatus = await providerCredentialsStatus().catch(() => ({ providers: [], store: providerCredentialStoreInfo() }));
  const providerById = new Map((providerStatus.providers || []).map(provider => [provider.id, provider]));
  const workflowJobs = workflowJobStore?.listJobs ? workflowJobStore.listJobs({ limit: 6 }) : { jobs: [] };
  return {
    ok: true,
    message: 'Jasper runtime status loaded.',
    runtime: {
      localAgent: {
        baseUrl: LOCAL_AGENT_BASE_URL,
        uptimeSeconds: Math.round(process.uptime()),
        pid: process.pid,
        node: process.version,
        slowActionLogMs: LOCAL_AGENT_SLOW_ACTION_LOG_MS,
      },
      ui: {
        url: getJasperUiUrl(),
        managed: Boolean(managedUiProcess),
      },
      storage: {
        projectRoot: PROJECT_ROOT,
        storageRoot: STORAGE_ROOT,
        indexDir: INDEX_DIR,
      },
      providers: {
        openaiTextModel: currentOpenAITextModel(),
        openaiCompatibleEndpoint: currentOpenAIBaseUrl() !== 'https://api.openai.com/v1',
        openaiBaseUrl: currentOpenAIBaseUrl(),
        openaiRealtimeModel: currentOpenAIRealtimeModel(),
        credentialStore: providerStatus.store,
        status: providerStatus.providers || [],
        openaiConfigured: Boolean(providerById.get('openai')?.configured),
        geminiConfigured: Boolean(providerById.get('gemini')?.configured),
        elevenLabsConfigured: Boolean(providerById.get('elevenlabs')?.configured),
        cliBrainConfigured: Boolean(providerStatus.routedBrain?.configured),
        cliBrainProvider: providerStatus.routedBrain?.provider || '',
        cliBrainLabel: providerStatus.routedBrain?.label || '',
      },
      security: localAgentSecurity.status(),
      orchestration,
      waveDesktopInstalled: (await detectWaveApp()).installed,
      waveConnection: await waveConnectionSummary(),
      wave: getWaveAdapterStatus(),
      waveApi: getWaveApiStatus(),
      ob1: getOB1AdapterStatus(),
      notifications: notificationCenter.stats(),
      workflowJobs: Array.isArray(workflowJobs.jobs) ? workflowJobs.jobs : [],
    },
  };
}

async function listConnectorManifests(args = {}) {
  const listing = await competitiveFeatures.listConnectors(args);
  const manifests = (listing.connectors || []).map(connector => ({
    id: connector.id,
    name: connector.name,
    version: '1.0.0',
    category: connector.category,
    status: connector.status,
    configured: connector.configured,
    actions: {
      read: connector.readActions || [],
      write: connector.writeActions || [],
    },
    permissions: connector.actionPolicies || {},
    setup: {
      hint: connector.setupHint,
      steps: connector.setupSteps || [],
      revokeSteps: connector.revokeSteps || [],
      healthChecks: connector.healthChecks || [],
    },
    safety: {
      riskLevel: connector.riskLevel,
      requiresConfirmation: connector.requiresConfirmation,
      leavesMachine: connector.leavesMachine || [],
    },
  }));
  return {
    ok: true,
    // Unreadable permissions show as 'unknown'; keep the message that names the file to repair.
    message: listing.unreadableFiles ? listing.message : `Loaded ${manifests.length} connector manifest${manifests.length === 1 ? '' : 's'}.`,
    manifests,
    ...(listing.unreadableFiles ? { unreadableFiles: listing.unreadableFiles } : {}),
  };
}

function publicDocument(record) {
  return {
    id: record.id,
    title: record.title,
    status: record.status || 'draft',
    format: record.format || 'markdown',
    tags: Array.isArray(record.tags) ? record.tags : [],
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    path: record.path,
    exportPath: record.exportPath || '',
    wordExportedAt: record.wordExportedAt || '',
    excerpt: String(record.content || '').slice(0, 240),
  };
}

async function listDocs(args = {}) {
  const query = textValue(args.query).toLowerCase();
  const limit = clampNumber(args.limit, 1, 50, 12);
  const docs = await readIndex('documents', { strict: true });
  const filtered = docs
    .filter(doc => !query || `${doc.title || ''} ${doc.content || ''} ${(doc.tags || []).join(' ')}`.toLowerCase().includes(query))
    .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))
    .slice(0, limit)
    .map(publicDocument);
  return {
    ok: true,
    message: `Found ${filtered.length} Jasper document${filtered.length === 1 ? '' : 's'}.`,
    docs: filtered,
  };
}

async function createDoc(args = {}) {
  return withIndexTransaction('documents', async () => {
    const now = new Date().toISOString();
    const title = textValue(args.title || 'Untitled Jasper document');
    const content = textValue(args.content || `# ${title}\n\n`);
    const record = {
      id: createId('doc'),
      type: 'document',
      title,
      content,
      status: textValue(args.status || 'draft'),
      format: 'markdown',
      tags: normalizeTags(args.tags),
      createdAt: now,
      updatedAt: now,
    };
    record.path = await writeMarkdown(
      path.join('Documents', `${now.slice(0, 10)}-${record.id}-${slugify(title)}.md`),
      { ...record, content: '' },
      content
    );
    const docs = await readIndex('documents', { strict: true });
    docs.push(record);
    await writeIndex('documents', docs);
    return {
      ok: true,
      message: `Created Jasper document "${title}".`,
      doc: publicDocument(record),
    };
  });
}

async function updateDoc(args = {}) {
  return withIndexTransaction('documents', async () => {
    const id = textValue(args.docId || args.id);
    if (!id) return { ok: false, message: 'update_doc requires docId.' };
    const docs = await readIndex('documents', { strict: true });
    const record = docs.find(doc => doc.id === id);
    if (!record) return { ok: false, message: `Jasper document ${id} was not found.` };
    const now = new Date().toISOString();
    const mode = textValue(args.mode || 'replace');
    const nextContent = args.content === undefined
      ? record.content
      : mode === 'append'
        ? `${record.content || ''}\n\n${String(args.content || '').trim()}`
        : String(args.content || '');
    record.title = textValue(args.title || record.title);
    record.content = nextContent;
    record.status = textValue(args.status || record.status || 'draft');
    if (args.tags !== undefined) record.tags = normalizeTags(args.tags);
    record.updatedAt = now;
    record.path = await writeMarkdownAbsolute(record.path, { ...record, content: '' }, record.content);
    await writeIndex('documents', docs);
    return {
      ok: true,
      message: `Updated Jasper document "${record.title}".`,
      doc: publicDocument(record),
    };
  });
}

// File access for Downloads, Documents and Desktop. Built per call so a moved
// memory folder is picked up: Jasper's own data folder stays read-only here, and replaced
// files are backed up inside it.
async function reviewDesktopHandoff(operation, detail, action, args) {
  const { default: handoff } = await import('../desktop/documentHandoff.cjs');
  await handoff.requestHandoffReview(process, operation, detail, crypto.randomUUID());
  const permission = await competitiveFeatures.beforeAction(action, { ...args, confirmed: true });
  if (!permission.allowed) throw new Error(permission.message || 'This action was disabled.');
  localAgentSecurity.assertExecution();
}

function userFiles() {
  return createUserFiles({
    blockedRoots: [PROJECT_ROOT, RUNTIME_ROOT],
    writeBlockedRoots: [STORAGE_ROOT],
    backupDir: path.join(STORAGE_ROOT, 'File Backups'),
    exportDir: path.join(STORAGE_ROOT, 'Exports'),
    reviewOpen: (file, args) => reviewDesktopHandoff('document', file, 'read_file', args),
  });
}

async function exportDocx(args = {}) {
  return withIndexTransaction('documents', async () => {
    const id = textValue(args.docId || args.id);
    if (!id) return { ok: false, message: 'export_docx requires docId.' };
    const docs = await readIndex('documents', { strict: true });
    const record = docs.find(doc => doc.id === id);
    if (!record) return { ok: false, message: `Jasper document ${id} was not found.` };

    let buffer;
    try {
      buffer = await markdownToDocxBuffer({
        title: record.title,
        content: record.content,
        description: 'Exported from Jasper local document editor.',
      });
    } catch (error) {
      if (!(error instanceof DocxPackageMissingError)) throw error;
      return {
        ok: false,
        message: 'DOCX export requires the docx package. Run npm install, then try export_docx again.',
      };
    }
    const exportPath = path.join(STORAGE_ROOT, 'Exports', `${new Date().toISOString().slice(0, 10)}-${record.id}-${slugify(record.title)}.docx`);
    await fs.mkdir(path.dirname(exportPath), { recursive: true });
    await fs.writeFile(exportPath, buffer);
    record.exportPath = exportPath;
    record.wordExportedAt = new Date().toISOString();
    record.updatedAt = record.wordExportedAt;
    await writeIndex('documents', docs);
    return {
      ok: true,
      message: `Exported "${record.title}" as DOCX.`,
      doc: publicDocument(record),
      path: exportPath,
    };
  });
}

function publicPairing(pairing) {
  return {
    id: pairing.id,
    deviceName: pairing.deviceName,
    status: pairing.status,
    createdAt: pairing.createdAt,
    expiresAt: pairing.expiresAt,
    approvalTokenExpiresAt: pairing.approvalTokenExpiresAt || '',
    approvedAt: pairing.approvedAt || '',
    lastSeenAt: pairing.lastSeenAt || '',
    codePreview: pairing.codePreview || '',
    tokenPreview: pairing.tokenPreview || '',
  };
}

function visiblePairingUntil(pairing) {
  return Date.parse(pairing.approvalTokenExpiresAt || pairing.expiresAt || '');
}

async function mobilePairingStatus(args = {}) {
  const includeExpired = args.includeExpired === true;
  const now = Date.now();
  const pairings = await readIndex('mobilePairings', { strict: true });
  const visible = pairings
    .filter(pairing => includeExpired || visiblePairingUntil(pairing) > now)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 20)
    .map(publicPairing);
  return {
    ok: true,
    message: `Mobile companion has ${visible.length} visible pairing${visible.length === 1 ? '' : 's'}.`,
    pairingUrl: `${getJasperUiUrl().replace(/\/$/, '')}/mobile`,
    pairings: visible,
  };
}

async function createMobilePairingCode(args = {}) {
  return withIndexTransaction('mobilePairings', async () => {
    const ttlMinutes = clampNumber(args.ttlMinutes, 1, 60, 10);
    const code = String(crypto.randomInt(100000, 1000000));
    const codeSalt = crypto.randomBytes(18).toString('base64url');
    const now = new Date();
    const pairing = {
      id: createId('mobile_pair'),
      deviceName: textValue(args.deviceName || 'Mobile companion'),
      status: 'pending',
      codeHash: pairingCodeHash(code, codeSalt),
      codeSalt,
      codePreview: `${code.slice(0, 3)} ${code.slice(3)}`,
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + ttlMinutes * 60_000).toISOString(),
    };
    const pairings = await readIndex('mobilePairings', { strict: true });
    pairings.push(pairing);
    await writeIndex('mobilePairings', pairings);
    return {
      ok: true,
      message: `Created a mobile pairing code that expires in ${ttlMinutes} minutes.`,
      pairing: publicPairing(pairing),
      code,
      pairingUrl: `${getJasperUiUrl().replace(/\/$/, '')}/mobile`,
    };
  });
}

async function verifyMobilePairingCode(args = {}) {
  return withIndexTransaction('mobilePairings', async () => {
    const code = textValue(args.code || args.pairingCode).replace(/\s+/g, '');
    const pairingId = textValue(args.pairingId || args.mobilePairingId || args.id);
    if (!/^\d{6}$/.test(code)) return { ok: false, message: 'A valid 6 digit mobile pairing code is required.' };

    const nowMs = Date.now();
    const pairings = await readIndex('mobilePairings', { strict: true });
    const index = pairings.findIndex(pairing => {
      if (pairingId && pairing.id !== pairingId) return false;
      if (pairing.status !== 'pending') return false;
      const expiresAtMs = Date.parse(pairing.expiresAt || '');
      if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return false;
      if (!pairing.codeSalt || !pairing.codeHash) return false;
      return safeHashEqual(pairing.codeHash, pairingCodeHash(code, pairing.codeSalt));
    });

    if (index < 0) {
      return {
        ok: false,
        status: 'invalid_pairing_code',
        message: pairingId
          ? 'That mobile pairing code was not valid for the requested pairing, or it expired.'
          : 'That mobile pairing code was not valid, or it expired.',
      };
    }

    const approvalToken = crypto.randomBytes(32).toString('base64url');
    const approvedAt = new Date().toISOString();
    pairings[index] = {
      ...pairings[index],
      deviceName: textValue(args.deviceName) || pairings[index].deviceName || 'Mobile companion',
      status: 'approved',
      approvedAt,
      lastSeenAt: approvedAt,
      approvalTokenHash: hashPairingSecret(`mobile-approval:${approvalToken}`),
      approvalTokenExpiresAt: new Date(nowMs + MOBILE_APPROVAL_TOKEN_TTL_MS).toISOString(),
      tokenPreview: `${approvalToken.slice(0, 4)}...${approvalToken.slice(-4)}`,
    };
    await writeIndex('mobilePairings', pairings);

    return {
      ok: true,
      message: 'Mobile companion paired. Use the approval token for companion staged-action approvals.',
      pairing: publicPairing(pairings[index]),
      approvalToken,
    };
  });
}

async function validateMobileApproval(args = {}) {
  return withIndexTransaction('mobilePairings', async () => {
    const pairingId = textValue(args.pairingId || args.mobilePairingId || args.id);
    const approvalToken = textValue(args.approvalToken || args.mobileApprovalToken || args.token);
    if (!pairingId || !approvalToken) {
      return {
        ok: false,
        status: 'mobile_approval_required',
        message: 'approve_staged_action requires a paired mobile companion id and approval token.',
      };
    }

    const nowMs = Date.now();
    const pairings = await readIndex('mobilePairings', { strict: true });
    const index = pairings.findIndex(pairing => pairing.id === pairingId);
    const pairing = index >= 0 ? pairings[index] : null;
    if (!pairing || pairing.status !== 'approved') {
      return { ok: false, status: 'mobile_pairing_not_approved', message: 'The mobile companion pairing is not approved.' };
    }
    const approvalExpiresAtMs = Date.parse(pairing.approvalTokenExpiresAt || pairing.expiresAt || '');
    if (!Number.isFinite(approvalExpiresAtMs) || approvalExpiresAtMs <= nowMs) {
      return { ok: false, status: 'mobile_pairing_expired', message: 'The mobile companion approval token expired. Pair the companion again.' };
    }
    if (!safeHashEqual(pairing.approvalTokenHash, hashPairingSecret(`mobile-approval:${approvalToken}`))) {
      return { ok: false, status: 'invalid_mobile_approval', message: 'The mobile companion approval token was invalid.' };
    }

    pairings[index] = { ...pairing, lastSeenAt: new Date().toISOString() };
    await writeIndex('mobilePairings', pairings);
    return { ok: true, pairing: publicPairing(pairings[index]) };
  });
}

function rejectsInlineStagedArgs(targetAction, targetArgs = {}) {
  const inlineArgKeys = {
    create_macos_calendar_event: ['title', 'summary', 'name', 'startDateTime', 'startDate', 'start', 'endDateTime', 'endDate', 'calendarName', 'calendarId', 'location'],
    send_message: ['recipient', 'to', 'contact', 'phone', 'email', 'message', 'text', 'body', 'content'],
    teams_send_staged_reply: ['recipient', 'to', 'contact', 'person', 'chat', 'channel', 'target', 'message', 'text', 'body', 'content', 'reply', 'draftReply'],
    start_call: ['target', 'contact', 'phone', 'number', 'name', 'recipient', 'to'],
  };
  const blockedKeys = inlineArgKeys[targetAction] || [];
  return blockedKeys.some(key => textValue(targetArgs[key]));
}

async function approveStagedAction(args = {}) {
  if (args.confirmed !== true) {
    return {
      ok: false,
      status: 'confirmation_required',
      message: 'approve_staged_action requires explicit confirmation.',
    };
  }
  const mobileApproval = await validateMobileApproval(args);
  if (!mobileApproval.ok) return mobileApproval;

  const targetAction = textValue(args.targetAction || args.actionName || args.stagedAction);
  if (!targetAction) return { ok: false, message: 'approve_staged_action requires targetAction.' };
  if (targetAction === 'approve_staged_action') return { ok: false, message: 'approve_staged_action cannot approve itself.' };
  const allowedTargets = new Set([
    'confirm_email_action',
    'create_macos_calendar_event',
    'send_message',
    'teams_send_staged_reply',
    'start_call',
    'wave_api_update_session',
    'wave_api_update_action_items',
    'wave_api_create_folder',
    'wave_api_add_session_to_folder',
    'wave_api_remove_session_from_folder',
    'stage_closure_action',
    'confirm_closure_action',
  ]);
  if (!allowedTargets.has(targetAction)) {
    return { ok: false, message: `Mobile approval cannot run ${targetAction}. It is not in the staged-action allowlist.` };
  }

  const targetArgs = {
    ...(args.targetArgs && typeof args.targetArgs === 'object' && !Array.isArray(args.targetArgs) ? args.targetArgs : {}),
    confirmed: true,
  };
  if (rejectsInlineStagedArgs(targetAction, targetArgs)) {
    return {
      ok: false,
      status: 'staged_action_required',
      message: `${targetAction} approvals must reference the already staged local action, not provide new target details from the companion request.`,
    };
  }
  // A companion approval never carries dashboard authority.
  const authorityDecision = requireDashboardAuthority(targetAction, targetArgs);
  const securityDecision = authorityDecision.allowed ? localAgentSecurity.beforeAction(targetAction, targetArgs) : authorityDecision;
  if (!securityDecision.allowed) {
    return {
      ok: false,
      message: securityDecision.message || `Security blocked ${targetAction}.`,
      status: securityDecision.status,
      risk: securityDecision.risk,
    };
  }
  const permissionDecision = await competitiveFeatures.beforeAction(targetAction, targetArgs);
  if (!permissionDecision.allowed) {
    securityDecision.refund?.();
    return {
      ok: false,
      message: permissionDecision.message || `Permission policy blocked ${targetAction}.`,
      status: permissionDecision.status,
      risk: permissionDecision.risk,
    };
  }
  const result = annotateUntrustedResult(targetAction, await handleAction(targetAction, targetArgs, securityDecision));
  return {
    ok: result.ok,
    message: result.ok ? `Approved and ran staged action ${targetAction}.` : `Staged action ${targetAction} failed: ${result.message}`,
    targetAction,
    pairing: mobileApproval.pairing,
    targetResult: result,
  };
}

function workflowToolBundle(onStep) {
  return {
    listCodeProjects,
    codeProjectGeneratorLabel: 'Codex',
    runCodeProject: runCodexCodeProject,
    runCodexCodeProject,
    runClaudeCodeProject,
    runOpenAISpecialist,
    browserValidateCodeProject,
    serveCodeProject,
    smokeTestCodeProject,
    onStep,
  };
}

const notificationCenter = createNotificationCenter({
  indexPath: NOTIFICATIONS_INDEX,
  createId,
  atomicWriteFile,
});

// Background reads for the proactive watch go through the same gates as a
// tool call: deletion pause, kill switch, rate caps and the user's action
// permissions in Jasper Connections.
// Only these read-only actions; none changes permissions or the kill switch,
// so none needs the dashboard key.
// A Wave connection the user added in Settings › Connectors & plugins. It is
// usable when it is on, has a saved token, passed its last check and offers
// list_sessions. Jasper's own Wave setup (WAVE_API_TOKEN) still comes first.
async function usableWaveConnection() {
  const state = await extensions.readState().catch(() => null);
  return (state?.connectors || []).find(connector => (
    connector
    && connector.enabled !== false
    && connector.transport === 'http'
    && connector.hasSecret === true
    && !connector.lastError
    && /wave/i.test(`${connector.id} ${connector.name}`)
    && (connector.cachedTools || []).some(tool => tool.name === 'list_sessions')
  )) || null;
}

function parseConnectionJson(text) {
  try { return JSON.parse(String(text || '')); } catch { return null; }
}

// The proactive watch's two Wave reads, through that connection. Only tools
// marked read-only and left On run, as for any background card refresh.
// These replies are read as data here, never shown to the voice model, so they
// may be longer than a normal tool reply. A cut-off list could not be read.
const WAVE_CONNECTION_REPLY = { maxOutputChars: 200_000 };
async function waveConnectionRead(watchAction, args = {}) {
  const connection = await usableWaveConnection();
  if (!connection) return null;
  if (watchAction === 'wave_api_list_sessions') {
    const result = await extensions.readOnlyCall({
      toolId: `${connection.id}/list_sessions`,
      argumentsJson: JSON.stringify({ limit: Math.min(Math.max(Number(args.limit) || 10, 1), 10) }),
    }, WAVE_CONNECTION_REPLY);
    if (!result?.ok) return { ok: false, status: result?.status || 'wave_connection_failed', message: `Wave connection: ${result?.message || 'no answer'}` };
    const parsed = parseConnectionJson(result.output);
    if (!parsed) return { ok: false, status: 'wave_connection_unreadable', message: 'Wave connection: the meeting list could not be read.' };
    return {
      ok: true,
      sessions: normalizeWaveSessionList(parsed).map(session => {
        const id = waveSessionId(session);
        return { id, title: waveTitle(session, id) };
      }).filter(session => session.id),
    };
  }
  if (watchAction === 'wave_api_get_action_items') {
    const tool = (connection.cachedTools || []).find(item => item.name === 'get_action_items');
    if (!tool) return { ok: false, status: 'wave_connection_no_action_items', message: 'The Wave connection has no get_action_items tool.' };
    const params = Object.keys(tool.inputSchema?.properties || {});
    const idParam = ['session_id', 'sessionId', 'id'].find(name => params.includes(name)) || 'session_id';
    const result = await extensions.readOnlyCall({
      toolId: `${connection.id}/get_action_items`,
      argumentsJson: JSON.stringify({ [idParam]: String(args.sessionId || '') }),
    }, WAVE_CONNECTION_REPLY);
    if (!result?.ok) return { ok: false, status: result?.status || 'wave_connection_failed', message: `Wave connection: ${result?.message || 'no answer'}` };
    const parsed = parseConnectionJson(result.output);
    if (!parsed) return { ok: false, status: 'wave_connection_unreadable', message: 'Wave connection: the action items could not be read.' };
    return { ok: true, actionItems: normalizeWaveActionItems(parsed) };
  }
  return null;
}

const PROACTIVE_WATCH_READ_ACTIONS = new Set(['read_macos_calendar_events', 'classify_emails', 'read_messages', 'wave_api_list_sessions', 'wave_api_get_action_items', 'teams_status']);
async function proactiveWatchRead(watchAction, args = {}) {
  if (!PROACTIVE_WATCH_READ_ACTIONS.has(watchAction)) return { ok: false, status: 'not_a_watch_read', message: `${watchAction} is not one of the proactive watch's reads.` };
  if (offboardingPaused || shutdownStarted) return { ok: false, status: 'deletion_pending', message: 'Jasper actions are paused.' };
  const security = localAgentSecurity.beforeAction(watchAction, args);
  if (!security.allowed) return { ok: false, ...security };
  const permission = await competitiveFeatures.beforeAction(watchAction, args);
  if (!permission.allowed) {
    security.refund?.();
    return { ok: false, ...permission };
  }
  if ((watchAction === 'wave_api_list_sessions' || watchAction === 'wave_api_get_action_items') && !getWaveApiStatus().configured) {
    const viaConnection = await waveConnectionRead(watchAction, args);
    if (viaConnection) return viaConnection;
  }
  const result = await handleAction(watchAction, args, security);
  if (!result?.ok) return result;
  if (watchAction === 'wave_api_list_sessions') {
    return {
      ok: true,
      sessions: normalizeWaveSessionList(result).map(session => {
        const id = waveSessionId(session);
        return { id, title: waveTitle(session, id) };
      }).filter(session => session.id),
    };
  }
  if (watchAction === 'wave_api_get_action_items') return { ok: true, actionItems: normalizeWaveActionItems(result) };
  return result;
}

// An alert goes on the Mac as a notification banner (it shows even with the
// Jasper window closed, and respects Focus) and into the voice queue, which
// the open dashboard speaks. spokenText never carries text written by others.
async function showLocalWatchBanner(alert) {
  if (process.platform !== 'darwin') return;
  const script = `display notification "${escapeAppleScriptString(alert.message)}" with title "Jasper" subtitle "${escapeAppleScriptString(alert.title)}"`;
  await execFileAsync('osascript', ['-e', script], { timeout: 10_000 });
}

async function deliverProactiveAlert(alert) {
  await notificationCenter.queueNotification({
    type: `proactive.${alert.source}.${alert.kind}`,
    source: 'proactive_watch',
    title: alert.title,
    message: alert.message,
    spokenText: alert.spokenText,
    priority: alert.priority,
    dedupeKey: `proactive:${alert.dedupeKey}`,
    expiresAt: alert.expiresAt,
    metadata: { ...(alert.metadata || {}), watchSource: alert.source, kind: alert.kind },
  });
  await showLocalWatchBanner(alert).catch(error => {
    console.warn(`Proactive watch banner failed: ${redact(error instanceof Error ? error.message : String(error), 300)}`);
  });
  await competitiveFeatures.recordAuditEvent({
    action: 'proactive_watch',
    args: { source: alert.source, kind: alert.kind },
    result: { ok: true, message: `Alerted: ${alert.title} (${alert.source})` },
    origin: 'proactive-watch',
  }).catch(warnAuditRecordFailure);
}

const habitCoach = createHabitCoach({
  statePath: HABIT_COACH_STATE,
  atomicWriteFile,
  queue: storageTransactions,
  timeZone: DEFAULT_TIMEZONE,
  isPaused: () => offboardingPaused || shutdownStarted || killSwitchStore.isActive(),
});

const proactiveWatch = createProactiveWatch({
  onHabitTick: watchEnabled => habitCoach.tick({ watchEnabled, notify: showLocalWatchBanner }),
  statePath: PROACTIVE_WATCH_STATE,
  atomicWriteFile,
  read: proactiveWatchRead,
  notify: deliverProactiveAlert,
  timeZone: DEFAULT_TIMEZONE,
  isPaused: () => offboardingPaused || shutdownStarted,
  available: process.platform === 'darwin' && process.env.JASPER_PROACTIVE_WATCH !== '0',
  defaultEnabled: process.env.JASPER_PROACTIVE_WATCH === '1',
  log: message => console.warn(redact(message, 600)),
});

const homeIntercomGateway = createHomeIntercomGateway({
  port: Number(process.env.JASPER_HOME_INTERCOM_PORT || 8791),
  allowedOrigins: [...allowedOrigins],
  onLog: message => console.log(message),
});

// External memory connectors (OB1 plus user-configured MCP memory servers).
const memoryConnectors = createMemoryConnectorManager({
  env: process.env,
  loadAppConfig,
  saveAppConfig,
  getIndexDir: () => INDEX_DIR,
  formatRecord: ob1MirrorContent,
  syncMemoryRecordFiles,
  withIndexTransaction,
  scanUntrustedText,
  readIndex,
  writeIndex,
  readJsonFile: async filePath => {
    try {
      return JSON.parse(await fs.readFile(filePath, 'utf8'));
    } catch {
      return null;
    }
  },
  writeJsonFile: async (filePath, value) => {
    await ensureStorage();
    await atomicWriteFile(filePath, JSON.stringify(value, null, 2));
  },
  createId,
  mirrorTimeoutMs: OB1_MIRROR_TIMEOUT_MS,
  log: message => console.warn(redact(String(message || ''), 600)),
});

// Connectors (MCP servers) and plugins the user adds in Settings. Tokens are
// stored like provider keys (Keychain on macOS), never in extensions.json.
const extensionSecretDefinition = key => ({
  id: `extension_${key}`,
  label: `Connector token (${key})`,
  keychainService: 'Jasper Connector Token',
  keychainAccount: key,
});
const uiSettings = createUiSettingsStore({ filePath: UI_SETTINGS_PATH, writeFile: atomicWriteFile });

const extensions = createExtensionRegistry({
  configDir: path.dirname(appConfigPath()),
  secretStore: {
    read: key => readStoredProviderCredential(extensionSecretDefinition(key)),
    save: (key, value) => saveStoredProviderCredential(extensionSecretDefinition(key), value),
    remove: key => deleteStoredProviderCredential(extensionSecretDefinition(key)),
  },
  buildStdioEnv: extra => shellMinimalEnv(extra),
  // The guarded fetch aborts connector and plugin requests when the kill switch
  // or a host review cancels the action.
  fetchImpl: fetch,
  homeDir: os.homedir(),
  // Plugin Shortcut tools still respect the run_shortcut policy in Admin Controls.
  runShortcut: async args => {
    const permission = await competitiveFeatures.beforeAction('run_shortcut', { ...args, confirmed: true });
    if (!permission.allowed) return { ok: false, message: permission.message || 'Running Shortcuts is turned off in Admin Controls.' };
    return runShortcut(args);
  },
  log: message => console.warn(redact(String(message || ''), 600)),
});

// Tracks the most recently created or retrieved memory record so voice
// requests like "connect that to my project plan" can resolve "that".
let lastTouchedMemory = { id: '', kind: 'memory', at: 0 };
function noteMemoryTouched(id, kind = 'memory') {
  if (!id) return;
  lastTouchedMemory = { id: String(id), kind: String(kind || 'memory'), at: Date.now() };
}

// Runtime stores capture the root selected during startup.
function buildCompetitiveFeatures() {
  return createCompetitiveFeatureStore({
    projectRoot: PROJECT_ROOT,
    storageRoot: STORAGE_ROOT,
    indexDir: INDEX_DIR,
    autonomyDir: AUTONOMY_DIR,
    localAgentBaseUrl: LOCAL_AGENT_BASE_URL,
    env: process.env,
    killSwitch: killSwitchStore,
    createId,
    slugify,
    atomicWriteFile,
    readIndex,
    writeIndex,
    withIndexTransaction,
    withMarkdownTransaction: (filePath, operation) => storageTransactions.run(`markdown:${filePath}`, operation),
    syncMemoryRecordFiles,
    appendMemoryLog,
    refreshMemoryWikiIndex,
    notificationCenter,
    classifyActionRisk,
    getSecurityStatus: () => localAgentSecurity.status(),
    getOrchestrationStatus,
    getWaveAdapterStatus,
    getWaveApiStatus,
    getOB1AdapterStatus,
    getGmailStatus: () => emailStore.status(),
    getMessagesAccess: messagesAccessStatus,
    getTeamsAccess: teamsAccessStatus,
    getWaveConnection: async () => {
      const connection = await usableWaveConnection();
      return connection ? { ready: true, name: connection.name } : { ready: false };
    },
    getMemoryConnectorDefinitions: () => memoryConnectors.listConnectors(),
    checkMemoryConnector: id => memoryConnectors.checkConnector(id),
    disableMemoryConnector: id => memoryConnectors.updateConnector({ id, enabled: false }),
    discardMemoryMirrorRetries: id => memoryConnectors.discardRecordRetries(id),
    restoreMemoryConnector: id => memoryConnectors.updateConnector({ id, enabled: true }),
    noteMemoryTouched,
    getLastTouchedMemory: () => lastTouchedMemory,
    // Runs the step a confirmed closure-queue item proposes.
    runClosureAction: (action, args) => {
      if (action === 'complete_todo') return completeTodo(args);
      if (action === 'complete_reminder') return completeReminder(args);
      if (action === 'add_todo') return addTodo(args);
      return { ok: false, message: `${action} can't run from the closure queue.` };
    },
  });
}

function buildEmailStore() {
  return createGmailEmailStore({
    storageDir: EMAIL_STORAGE_DIR,
    env: process.env,
    createId,
    atomicWriteFile,
    prepareRead: async filePath => {
      if (await isDatalessFile(filePath) && !(await downloadDatalessFile(filePath))) {
        const error = new Error('Gmail local connection data is waiting for an iCloud download.');
        error.code = 'JASPER_DATALESS_FILE_UNAVAILABLE';
        throw error;
      }
    },
    notificationCenter,
    localAgentBaseUrl: LOCAL_AGENT_BASE_URL,
    // Email added to the Mac's Mail app, read with the Full Disk Access that
    // reading texts already needs. JASPER_MAC_MAIL=0 turns it off.
    macMail: createMacMailReader({ enabled: process.env.JASPER_MAC_MAIL !== '0' }),
  });
}

const competitiveFeatures = buildCompetitiveFeatures();
const emailStore = buildEmailStore();
if (process.env.JASPER_DESKTOP_SCREEN_CHANNEL === '1' && process.send) listenForChosenDocuments(process);
const macControl = createMacControl({ execFileAsync });
const modelRouter = createModelRouter({
  fetchImpl: fetch,
  readRoutes: async () => {
    try {
      const saved = JSON.parse(await fs.readFile(MODEL_ROUTES_FILE, 'utf8'));
      if (!saved?.routes || typeof saved.routes !== 'object' || Array.isArray(saved.routes)) {
        throw new Error('Invalid saved routes.');
      }
      return saved.routes;
    } catch (error) {
      if (error?.code === 'ENOENT') return {};
      throw new Error('Jasper could not read the saved AI model choices. Check the model-routes.json file before trying again.');
    }
  },
  writeRoutes: async (routes) => {
    await fs.mkdir(path.dirname(MODEL_ROUTES_FILE), { recursive: true, mode: 0o700 });
    await atomicWriteFile(MODEL_ROUTES_FILE, `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), routes }, null, 2)}\n`);
  },
  getApiKey: async (providerId) => envValueForProvider(providerDefinition(providerId)),
  // Apply the kill switch to CLI metadata and inference processes.
  runCliMetadata: execFileAsync,
  readCliAccounts: () => localAccountAuthMonitor.status(),
  spawnImpl: spawn,
});


// Status chips for every app Jasper can reach: built-in connectors plus the
// MCP connectors and plugins the user added. The dashboard draws them and the
// voice model reads them to say which one to turn on.
async function connectorChips() {
  const [builtIn, overview] = await Promise.all([
    competitiveFeatures.listConnectors({}).then(result => result.connectors || []).catch(() => []),
    extensions.overview().catch(() => ({ connectors: [], plugins: [] })),
  ]);
  return buildConnectorChips({ builtIn, connectors: overview.connectors || [], plugins: overview.plugins || [] });
}

async function connectorStatus() {
  const chips = await connectorChips();
  return { ok: true, ...summarizeChips(chips), chips };
}

// Helper agents the user creates by voice. One Markdown file each in
// <JASPER folder>/agents. They think with the Quick answers model (or the
// Work brain model). They may run read-only tools of the apps listed on them
// that the user switched On themselves; any other step comes back to the user for a yes and is then
// run by the dashboard through call_extension_tool, with its usual approvals.
const subAgents = createSubAgentRegistry({
  rootDir: () => path.join(STORAGE_ROOT, 'agents'),
  connectorChips,
  listTools: async () => (await extensions.listTools()).tools || [],
  // Every step a helper runs by itself checks the kill switch first and is
  // written to the audit log, like any other action.
  readOnlyCall: async ({ agentId, ...args }) => {
    const auditArgs = { helper: String(agentId || '').slice(0, 80), toolId: String(args.toolId || '').slice(0, 160), arguments: String(args.argumentsJson || '').slice(0, 400) };
    if (killSwitchStore.isActive()) {
      const stopped = { ok: false, status: 'kill_switch_active', message: 'The kill switch is on, so helpers cannot run tools.' };
      await competitiveFeatures.recordAuditEvent({ action: 'helper_tool_step', args: auditArgs, result: stopped, origin: 'helper-agent' }).catch(warnAuditRecordFailure);
      return stopped;
    }
    const result = await extensions.readOnlyCall(args);
    await competitiveFeatures.recordAuditEvent({ action: 'helper_tool_step', args: auditArgs, result: { ok: result?.ok !== false, message: String(result?.message || '').slice(0, 200) }, origin: 'helper-agent' }).catch(warnAuditRecordFailure);
    return result;
  },
  complete: async ({ system, prompt }) => {
    for (const component of ['brain', 'workBrain']) {
      const routed = await modelRouter.completeIfRouted(component, { system, prompt, maxTokens: 1200 });
      if (routed?.text) return routed.text;
    }
    return null;
  },
});

// The Home widget board, saved in the JASPER folder (Widgets/board.json).
const widgetBoardStore = createWidgetBoardStore({ rootDir: () => STORAGE_ROOT });

// Jasper's own Chrome window, with its own profile so it never sees the
// user's normal logins. Buttons and Enter need a spoken yes.
const browserController = createBrowserController({
  profileDir: () => path.join(path.dirname(appConfigPath()), 'browser-profile'),
});

// The Neural Work Map, running inside Jasper (public/work-brain). Dashboard-only.
const workBrain = createWorkBrain({
  getStorageRoot: () => STORAGE_ROOT,
  modelRouter,
  getApiKey: async (providerId) => envValueForProvider(providerDefinition(providerId)),
  extensions,
  callWaveTool,
  waveReady: () => Boolean(getWaveAdapterStatus().configured),
  writeFileAtomic: atomicWriteFile,
  anthropicDefaultModel: MODEL_PROVIDERS.anthropic.defaultModel,
  sync: {
    // The Cloudflare token for Work Brain live sync lives in the Keychain (or
    // the provider credential file where there is no Keychain), never in logs.
    getToken: async () => localEnvValue(process.env.JASPER_WORK_BRAIN_CLOUDFLARE_TOKEN) || readStoredProviderCredential(WORK_BRAIN_SYNC_CREDENTIAL),
    saveToken: token => saveStoredProviderCredential(WORK_BRAIN_SYNC_CREDENTIAL, token),
    deleteToken: () => deleteStoredProviderCredential(WORK_BRAIN_SYNC_CREDENTIAL),
    origin: `jasper-${os.hostname().replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 40) || 'mac'}`,
    isPaused: () => killSwitchStore.isActive(),
    enabled: () => /^(1|true|on|yes)$/i.test(String(process.env.JASPER_WORK_BRAIN_SYNC || '')),
  },
});
workBrain.startSync().catch(() => undefined);

const streamCohostService = createStreamCohostService({
  killSwitch: killSwitchStore,
  completeText: request => modelRouter.completeIfRouted('streamChat', request),
  statePath: path.join(AUTONOMY_DIR, 'stream-cohost', 'bridge.json'),
  hostPolicy: localAgentHostPolicy,
  allowedOrigins,
  isDashboardRequest,
});

const workflowJobStore = createWorkflowJobStore({
  jobsIndexPath: WORKFLOW_JOBS_INDEX,
  logsDir: WORKFLOW_LOGS_DIR,
  createId,
  runWorkflow: (workflow, args, tools) => (
    workflow === 'workflow_template'
      ? competitiveFeatures.runWorkflowTemplateJob(args, tools)
      : runOrchestrationWorkflow(workflow, args, tools)
  ),
  toolBundle: workflowToolBundle,
  atomicWriteFile,
  notify: notificationCenter.queueNotification,
});

async function handleAction(action, args = {}, admission) {
  const execution = admission?.recheck?.() || localAgentSecurity.checkExecution(action);
  if (!execution.allowed) return { ok: false, ...execution };
  if (offboardingPaused && !OFFBOARDING_RECOVERY_ACTIONS.has(action)) {
    return { ok: false, status: 'deletion_pending', message: 'Jasper actions are paused for pending deletion. Cancel deletion or restart the local agent.' };
  }
  const dashboardTightening = action === 'set_action_permission' && admission?.authority === 'dashboard';
  const reviewSafe = ['security_status', 'runtime_status', 'list_mac_commands', 'trust_center_status', 'list_audit_events'].includes(action)
    || (action === 'set_kill_switch' && !requiresHostApproval(action, args)) || dashboardTightening;
  const cancelledAdmission = admission?.hostReviewRecheck?.();
  if (cancelledAdmission && !reviewSafe) return cancelledAdmission;
  const execute = async (exactAction, exactArgs, approved = false, expiresAt = Infinity) => {
    activeAgentActions += 1;
    try {
      return await hostApprovalWork.run(exactAction, exactArgs, () => localAgentSecurity.runAction(exactAction, async () => {
        const latest = admission?.recheck?.() || localAgentSecurity.checkExecution(exactAction);
        if (!latest.allowed) return { ok: false, ...latest };
        if (approved) {
          const permission = await competitiveFeatures.beforeAction(exactAction, { ...exactArgs, confirmed: true });
          if (!permission.allowed) return { ok: false, ...permission };
        }
        if (approved && Date.now() >= expiresAt) return { ok: false, status: 'host_approval_expired', message: 'Native approval expired before dispatch. Nothing was executed.' };
        localAgentSecurity.assertExecution();
        if (dashboardTightening && !approved) return competitiveFeatures.setActionPermission(exactArgs, { tightenOnly: true });
        return dispatchAction(exactAction, exactArgs);
      }), approved || reviewSafe, approved ? admission?.signal : undefined);
    } finally { activeAgentActions -= 1; }
  };
  const approve = () => {
    if (!hostApprovalSession.available()) return hostApprovalUnavailable();
    return hostApprovalWork.review(() => hostApprovalSession.approve(action, args,
      (exactAction, exactArgs, expiresAt) => withHostApproval(exactAction, exactArgs, () => execute(exactAction, exactArgs, true, expiresAt)), admission?.signal));
  };
  // Connector tools that run a command or a Shortcut on this Mac need the same
  // native approval as terminal_command and run_shortcut.
  if (requiresHostApproval(action, args) || (action === 'call_extension_tool' && await extensions.runsOnMac(args))) return approve();
  const result = await execute(action, args);
  if (action === 'set_action_permission' && result?.status === 'host_approval_unavailable') return approve();
  return result;
}

async function dispatchAction(action, args = {}) {
  switch (action) {
    case 'open_app':
      return openApp(args);
    case 'open_url':
      return openUrl(args);
    case 'mac_control':
      if (String(args.command || args.action || '').trim().toLowerCase() === 'take_screenshot') {
        const permission = await competitiveFeatures.beforeAction('capture_screens', args);
        if (!permission.allowed) return { ok: false, ...permission };
        localAgentSecurity.assertExecution();
      }
      if (String(args.command || args.action || '').trim().toLowerCase() === 'codex_draft') {
        await reviewDesktopHandoff('codex', String(args.text || '').slice(0, 2000), 'mac_control', args);
      }
      return macControl.run(args);
    case 'list_extensions':
      return extensions.listTools(args);
    case 'connector_status':
      return connectorStatus();
    case 'widget_data':
      return extensions.readOnlyCall(args);
    case 'widget_board_load':
      return widgetBoardStore.load();
    case 'widget_board_save':
      return widgetBoardStore.save(args);
    case 'sub_agent':
      return subAgents.manage(args);
    case 'browser_action':
      return browserController.act(args);
    case 'call_extension_tool':
      return extensions.callTool(args);
    case 'list_mac_commands':
      return { ok: true, message: 'Mac commands Jasper can run.', platform: process.platform, commands: listMacCommands() };
    case 'model_routes_status':
      return modelRouter.status();
    case 'save_model_routes': {
      const account = args.allComponents === true && LOCAL_CLI_ACCOUNT_IDS[args.route?.provider];
      if (account && !(await localAccountAuthMonitor.status())[account]?.signedIn) {
        throw new Error('Check CLI login in Model Access and confirm the account before applying this preset.');
      }
      return modelRouter.save(args);
    }
    case 'test_model_route':
      return modelRouter.test(args);
    case 'ai_complete':
      return modelRouter.complete(args);
    case 'run_shortcut':
      return runShortcut(args);
    case 'set_thermostat_temperature':
      return setThermostatTemperature(args);
    case 'start_call':
      return startCall(args);
    case 'system_info':
      return systemInfo();
    case 'current_time': {
      const time = getCurrentTimeInfo(DEFAULT_TIMEZONE);
      return { ok: true, message: `Current local time: ${time.display}.`, time };
    }
    case 'list_macos_calendars':
      return listMacOSCalendars(args);
    case 'read_macos_calendar_events':
      return readMacOSCalendarEvents(args);
    case 'create_macos_calendar_event':
      return createMacOSCalendarEvent(args);
    case 'read_messages':
      return readMessages(args);
    case 'send_message':
      return sendMessage(args);
    case 'teams_status':
      return teamsStatus(args);
    case 'teams_stage_reply':
      return teamsStageReply(args);
    case 'teams_send_staged_reply':
      return teamsSendStagedReply(args);
    case 'terminal_command':
      return runTerminalCommand(args);
    case 'create_code_project':
      return createCodeProject(args);
    case 'claude_code_project':
      return runClaudeCodeProject(args);
    case 'codex_code_project':
      return runCodexCodeProject(args);
    case 'serve_code_project':
      return serveCodeProject(args);
    case 'stop_code_project':
      return stopCodeProject(args);
    case 'list_code_projects':
      return listCodeProjects(args);
    case 'get_code_project_report':
      return getCodeProjectReport(args);
    case 'supervisor_status':
      return supervisorStatus(args);
    case 'security_status':
      return { ok: true, message: 'Local-agent security status.', security: localAgentSecurity.status() };
    case 'runtime_status':
      return runtimeStatus(args);
    case 'collect_support_bundle':
      return collectSupportBundle(args);
    case 'local_data_inventory':
      return localDataInventory(args);
    case 'reset_local_data':
      return resetLocalData(args);
    case 'permanently_delete_local_data':
      if (activeAgentActions > 1 || activeChildCommands || generatedAppServers.size || (managedDevProcess && managedDevProcess.exitCode === null) || (managedUiProcess?.child && managedUiProcess.child.exitCode === null) || (gesturePointerHelper?.process && gesturePointerHelper.process.exitCode === null) || gestureControlSessions.size || morningBriefingJobs.size || [...autonomyJobs.values()].some(job => job.status === 'running') || workflowJobStore.listJobs({ limit: 20 }).jobs?.some(job => job.status === 'running')) {
        return { ok: false, status: 'busy', message: 'Stop generated apps, development servers and gesture sessions, and wait for active actions, commands and workflow jobs to finish before scheduling deletion.' };
      }
      offboardingPaused = true;
      try {
        const result = await offboardingDeletion.stage(args);
        if (!result.ok) offboardingPaused = false;
        return result;
      } catch (error) { offboardingPaused = false; throw error; }
    case 'cancel_local_data_deletion': {
      const result = await offboardingDeletion.cancel(args);
      offboardingPaused = false;
      return result;
    }
    case 'provider_credentials_status':
      return providerCredentialsStatus(args);
    case 'check_local_account_auth':
      return { ok: false, status: 'dashboard_confirmation_required', message: 'Use Check CLI login in setup. Tool-provided confirmation cannot run account checks.' };
    case 'save_provider_credential':
      return saveProviderCredential(args);
    case 'delete_provider_credential':
      return deleteProviderCredential(args);
    case 'get_provider_client_config':
      return getProviderClientConfig(args);
    case 'chief_of_staff_status':
      return chiefOfStaffStatus(args);
    case 'proactive_watch':
      return proactiveWatch.handleAction(args);
    case 'chief_of_staff_brief':
      return chiefOfStaffBrief(args);
    case 'code_sentinel_check':
      return codeSentinelCheck(args);
    case 'start_code_sentinel_monitor':
      return startCodeSentinelMonitor(args);
    case 'stop_code_sentinel_monitor':
      return stopCodeSentinelMonitor(args);
    case 'code_sentinel_status':
      return codeSentinelStatus(args);
    case 'start_design_agent':
      return startDesignAgent(args);
    case 'heal_jasper_failure':
      return runSelfModify({
        ...args,
        action: 'heal_failure',
        request: String(args.request || args.description || 'Diagnose and repair the reported Jasper failure.').trim(),
      });
    case 'self_modify_status':
      return runSelfModify({ action: 'status' });
    case 'start_jasper_ui':
      return startJasperUi(args);
    case 'restart_jasper_ui':
      return restartJasperUi(args);
    case 'restart_local_agent':
      return restartLocalAgent(args);
    case 'smoke_test_code_project':
      return smokeTestCodeProject(args);
    case 'browser_validate_code_project':
      return browserValidateCodeProject(args);
    case 'list_capabilities':
      return { ok: true, message: 'Local computer capabilities listed.', capabilities, allowedApps: Object.keys(appMap) };
    case 'capture_screens':
      return captureScreens(args);
    case 'native_context_status':
      return competitiveFeatures.nativeContextStatus(args);
    case 'capture_native_context':
      return competitiveFeatures.captureNativeContext(args);
    case 'open_quick_panel':
      return competitiveFeatures.openQuickPanel(args);
    case 'submit_native_prompt':
      return competitiveFeatures.submitNativePrompt(args);
    case 'start_vision_session':
      return competitiveFeatures.startVisionSession(args);
    case 'stop_vision_session':
      return competitiveFeatures.stopVisionSession(args);
    case 'list_vision_sessions':
      return competitiveFeatures.listVisionSessions(args);
    case 'gesture_control_status':
      return gestureControlStatus(args);
    case 'start_gesture_control':
      return startGestureControl(args);
    case 'stop_gesture_control':
      return stopGestureControl(args);
    case 'openai_generate_image':
      return openAIGenerateImage(args);
    case 'openai_vision':
      return openAIVision(args);
    case 'openai_web_search':
      return openAIWebSearch(args);
    case 'claude_web_search':
      return claudeWebSearch(args);
    case 'openai_meeting_summary':
      return openAIMeetingSummary(args);
    case 'openai_call_reply':
      return openAICallReply(args);
    case 'openai_realtime_client_secret':
      return openAIRealtimeClientSecret(args);
    case 'start_email_oauth':
      return emailStore.startOAuth(args);
    case 'email_status':
      return emailStore.status(args);
    case 'list_email_accounts':
      return emailStore.listAccounts(args);
    case 'disconnect_email_account':
      return emailStore.disconnectAccount(args);
    case 'read_email_digest':
      return emailStore.readDigest(args);
    case 'get_email_thread':
      return emailStore.getThread(args);
    case 'classify_emails':
      return emailStore.classifyEmails(args);
    case 'draft_email_reply':
      return emailStore.draftReply(args);
    case 'stage_email_action':
      return emailStore.stageAction(args);
    case 'confirm_email_action':
      return emailStore.confirmAction(args);
    case 'resolve_youtube_video':
      return resolveYouTubeVideo(args);
	    case 'create_memory':
      return createMemory(args);
    case 'search_memories':
      return searchMemories(args);
    case 'get_memory_context':
      return getMemoryContext(args);
    case 'lint_memory_wiki':
      return lintMemoryWiki(args);
    case 'connect_memories':
      return competitiveFeatures.connectMemoryRecords(args);
    case 'disconnect_memories':
      return competitiveFeatures.disconnectMemoryRecords(args);
    case 'get_memory_storage_config':
      return getMemoryStorageConfig(args);
    case 'set_memory_storage_root':
      if ((await offboardingDeletion.status()).pending) return { ok: false, message: 'Cancel the pending deletion before changing memory storage.' };
      return setMemoryStorageRoot(args);
    case 'list_memory_connectors':
      return listMemoryConnectorsAction(args);
    case 'add_memory_connector':
    case 'update_memory_connector':
      return { ok: false, status: 'dashboard_confirmation_required', message: 'Open Memory settings to review and confirm external connector changes. Assistant-supplied confirmation cannot enable mirroring or select credentials.' };
    case 'remove_memory_connector':
      return memoryConnectors.removeConnector(args);
    case 'add_todo':
      return addTodo(args);
    case 'list_todos':
      return listTodos(args);
    case 'complete_todo':
      return completeTodo(args);
    case 'set_reminder':
      return setReminder(args);
    case 'list_reminders':
      return listReminders(args);
    case 'complete_reminder':
      return completeReminder(args);
	    case 'save_conversation_message':
	      return saveConversationMessage(args);
    case 'save_conversation_session_memory':
      return saveConversationSessionMemory(args);
	    case 'save_meeting':
      return saveMeeting(args);
    case 'list_meetings':
      return listMeetings(args);
    case 'prepare_morning_briefing':
      return prepareMorningBriefing(args);
    case 'get_morning_briefing':
      return getMorningBriefing(args);
    case 'mark_morning_intro_played':
      return markMorningIntroPlayed(args);
    case 'reset_morning_intro':
      return resetMorningIntro(args);
    case 'orchestration_status':
      return getOrchestrationStatus();
    case 'list_workflows':
      return {
        ok: true,
        message: 'Available workflows.',
        workflows: listOrchestrationWorkflows().concat({
          name: 'workflow_template',
          description: 'Run a Teach Jasper workflow template through the durable workflow job monitor.',
          requiredArgs: ['templateId'],
        }),
      };
    case 'run_workflow':
      return runOrchestrationWorkflow(String(args.workflow || ''), args, {
        listCodeProjects,
        codeProjectGeneratorLabel: 'Codex',
        runCodeProject: runCodexCodeProject,
        runCodexCodeProject,
        runClaudeCodeProject,
        runOpenAISpecialist,
        browserValidateCodeProject,
        serveCodeProject,
        smokeTestCodeProject,
      });
    case 'start_workflow':
      return decorateWorkflowJob(await workflowJobStore.startJob(args));
    case 'get_workflow_status':
      return decorateWorkflowJob(workflowJobStore.getStatus(args));
    case 'create_notification':
      return notificationCenter.queueNotification(args);
    case 'claim_notifications':
      return notificationCenter.claimNotifications(args);
    case 'complete_notification':
      return notificationCenter.completeNotification(args);
    case 'home_intercom_status':
      return {
        ...homeIntercomGateway.publicStatus(),
        pairing: homeIntercomGateway.getLocalPairing(),
      };
    case 'claim_home_intercom_message':
      return homeIntercomGateway.claimMessage();
    case 'list_notifications':
      return notificationCenter.listNotifications(args);
    case 'list_workflow_jobs':
      return decorateWorkflowJobList(workflowJobStore.listJobs(args));
    case 'list_connectors':
      return competitiveFeatures.listConnectors(args);
    case 'list_connector_manifests':
      return listConnectorManifests(args);
    case 'capability_profile_status':
      return competitiveFeatures.capabilityProfileStatus(args);
    case 'profile_setup_guide':
      return competitiveFeatures.profileSetupGuide(args);
    case 'profile_setup_diagnostics':
      return profileSetupDiagnostics(args);
    case 'check_connector':
      return competitiveFeatures.checkConnector(args);
    case 'revoke_connector':
      return competitiveFeatures.revokeConnector(args);
    case 'restore_connector':
      return competitiveFeatures.restoreConnector(args);
    case 'set_action_permission':
      return competitiveFeatures.setActionPermission(args, { tightenOnly: !hasHostApproval(action, args) });
    case 'start_workflow_recording':
      return competitiveFeatures.startWorkflowRecording(args);
    case 'record_workflow_step':
      return competitiveFeatures.recordWorkflowStep(args);
    case 'stop_workflow_recording':
      return competitiveFeatures.stopWorkflowRecording(args);
    case 'list_workflow_templates':
      return competitiveFeatures.listWorkflowTemplates(args);
    case 'run_workflow_template':
      return decorateWorkflowJob(await workflowJobStore.startJob({
        ...args,
        workflow: 'workflow_template',
        templateId: args.templateId || args.id || args.name,
      }));
    case 'start_lifelog_session':
      return competitiveFeatures.startLifelogSession(args);
    case 'append_lifelog_event':
      return competitiveFeatures.appendLifelogEvent(args);
    case 'stop_lifelog_session':
      return competitiveFeatures.stopLifelogSession(args);
    case 'summarize_lifelog_session':
      return competitiveFeatures.summarizeLifelogSession(args);
    case 'list_lifelog_sessions':
      return competitiveFeatures.listLifelogSessions(args);
    case 'export_lifelog_session':
      return competitiveFeatures.exportLifelogSession(args);
    case 'delete_lifelog_session':
      return competitiveFeatures.deleteLifelogSession(args);
    case 'build_closure_queue':
      return competitiveFeatures.buildClosureQueue(args);
    case 'stage_closure_action':
      return competitiveFeatures.stageClosureAction(args);
    case 'confirm_closure_action':
      return competitiveFeatures.confirmClosureAction(args);
    case 'dismiss_closure_item':
      return competitiveFeatures.dismissClosureItem(args);
    case 'list_memory_records':
      return competitiveFeatures.listMemoryRecords(args);
    case 'get_memory_record':
      return competitiveFeatures.getMemoryRecord(args);
    case 'update_memory_record':
      return competitiveFeatures.updateMemoryRecord(args);
    case 'archive_memory_record':
      return competitiveFeatures.archiveMemoryRecord(args);
    case 'delete_memory_record':
      return competitiveFeatures.deleteMemoryRecord(args);
    case 'export_memory_records':
      return competitiveFeatures.exportMemoryRecords(args);
    case 'trust_center_status':
      return competitiveFeatures.trustCenterStatus(args);
    case 'list_audit_events':
      return competitiveFeatures.listAuditEvents(args);
    case 'export_audit_events':
      return competitiveFeatures.exportAuditEvents(args);
    case 'set_kill_switch':
      return competitiveFeatures.setKillSwitch(args);
    case 'list_docs':
      return listDocs(args);
    case 'create_doc':
      return createDoc(args);
    case 'update_doc':
      return updateDoc(args);
    case 'export_docx':
      return exportDocx(args);
    case 'list_files':
      return userFiles().listFiles(args);
    case 'read_file':
      return userFiles().readFile(args);
    case 'write_file':
      return userFiles().writeFile(args);
    case 'mobile_pairing_status':
      return mobilePairingStatus(args);
    case 'create_mobile_pairing_code':
      return createMobilePairingCode(args);
    case 'verify_mobile_pairing_code':
      return verifyMobilePairingCode(args);
    case 'approve_staged_action':
      return approveStagedAction(args);
    case 'list_specialists':
      return { ok: true, message: 'Available specialists.', specialists: listOpenAISpecialists() };
    case 'run_specialist':
      return runOpenAISpecialist(String(args.specialist || ''), {
        ...(args.input && typeof args.input === 'object' ? args.input : {}),
        generatedAppsDir: GENERATED_APPS_DIR,
      });
    case 'ob1_search':
      return ob1Search(args);
    case 'ob1_capture':
      return ob1Capture(args);
    case 'ob1_list_thoughts':
      return ob1ListThoughts(args);
    case 'ob1_thought_stats':
      return ob1ThoughtStats(args);
    case 'ob1_family_calendar':
      return ob1FamilyCalendar(args);
    case 'wave_status':
      return { ok: true, message: 'Wave MCP status checked.', wave: getWaveAdapterStatus(), waveConnection: await waveConnectionSummary() };
    case 'wave_memory_status':
      return waveMemoryStatus(args);
    case 'ingest_wave_session':
      return ingestWaveSession(args);
    case 'sync_wave_sessions':
      return syncWaveSessions(args);
    case 'wave_search_sessions':
      return waveSearchSessions(args);
    case 'wave_list_sessions':
      return waveListSessions(args);
    case 'wave_list_folders':
      return waveListFolders(args);
    case 'wave_get_session':
      return waveGetSession(args);
    case 'wave_get_transcript':
      return waveGetTranscript(args);
    case 'wave_api_status':
      return { ok: true, message: 'Wave API status checked.', waveApi: getWaveApiStatus(), waveConnection: await waveConnectionSummary() };
    case 'wave_desktop_status':
      return waveDesktopStatus();
    case 'wave_start_recording':
      return waveStartRecording(args);
    case 'wave_api_account':
      return waveApiAccount(args);
    case 'wave_api_list_sessions':
      return waveApiListSessions(args);
    case 'wave_api_get_session':
      return waveApiGetSession(args);
    case 'wave_api_search_sessions':
      return waveApiSearchSessions(args);
    case 'wave_api_get_transcript':
      return waveApiGetTranscript(args);
    case 'wave_api_get_action_items':
      return waveApiGetActionItems(args);
    case 'wave_api_update_session':
      return waveApiUpdateSession(args);
    case 'wave_api_update_action_items':
      return waveApiUpdateActionItems(args);
    case 'wave_api_get_media':
      return waveApiGetMedia(args);
    case 'wave_api_stats':
      return waveApiStats(args);
    case 'wave_api_bulk_export':
      return waveApiBulkExport(args);
    case 'wave_api_list_folders':
      return waveApiListFolders(args);
    case 'wave_api_create_folder':
      return waveApiCreateFolder(args);
    case 'wave_api_add_session_to_folder':
      return waveApiAddSessionToFolder(args);
    case 'wave_api_remove_session_from_folder':
      return waveApiRemoveSessionFromFolder(args);
    case 'wave_api_list_events':
      return waveApiListEvents(args);
    case 'wave_api_ack_events':
      return waveApiAckEvents(args);
    case 'wave_api_list_webhooks':
      return waveApiListWebhooks(args);
    case 'wave_api_create_webhook':
      return waveApiCreateWebhook(args);
    case 'wave_api_update_webhook':
      return waveApiUpdateWebhook(args);
    case 'wave_api_delete_webhook':
      return waveApiDeleteWebhook(args);
    case 'wave_api_rotate_webhook_secret':
      return waveApiRotateWebhookSecret(args);
    case 'wave_api_test_webhook':
      return waveApiTestWebhook(args);
    default:
      return { ok: false, message: `Unknown or unsupported action: ${action}` };
  }
}

if (process.env.JASPER_LOCAL_AGENT_SELF_TEST === 'conversation-session-memory') {
  const sessionId = `self-test-${Date.now()}`;
  const result = await handleAction('save_conversation_session_memory', {
    sessionId,
    endedBy: 'self-test',
    source: 'self-test',
    messages: [
      {
        role: 'user',
        content: 'Jasper, remember that the memory neural map should open from voice.',
        createdAt: new Date().toISOString(),
        source: 'self-test',
      },
      {
        role: 'assistant',
        content: 'Understood. The memory neural map should be callable from voice and shown in the main viewport.',
        createdAt: new Date().toISOString(),
        source: 'self-test',
      },
    ],
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok && result.saved ? 0 : 1);
}

if (process.env.JASPER_LOCAL_AGENT_SELF_TEST === 'product-priority') {
  const failures = [];
  const expect = (condition, message) => {
    if (!condition) failures.push(message);
  };

  const runtime = await handleAction('runtime_status', {});
  expect(runtime.ok, `runtime_status failed: ${runtime.message}`);

  const waveMemory = await handleAction('wave_memory_status', {});
  expect(waveMemory.ok, `wave_memory_status failed: ${waveMemory.message}`);

  const manifests = await handleAction('list_connector_manifests', {});
  const manifestIds = new Set((manifests.manifests || []).map(item => item.id));
  expect(manifests.ok, `list_connector_manifests failed: ${manifests.message}`);
  expect(manifestIds.has('wave'), 'Wave connector manifest missing.');
  expect(manifestIds.has('jasper-documents'), 'Jasper Documents connector manifest missing.');
  expect(manifestIds.has('mobile-companion'), 'Mobile Companion connector manifest missing.');

  const doc = await handleAction('create_doc', {
    title: 'Priority Smoke',
    content: '# Priority Smoke\n\n- Jasper Docs can export DOCX.',
    tags: ['smoke'],
  });
  expect(doc.ok && doc.doc?.id, `create_doc failed: ${doc.message}`);

  const updatedDoc = doc.doc?.id ? await handleAction('update_doc', {
    docId: doc.doc.id,
    mode: 'append',
    content: 'Append path works.',
  }) : { ok: false, message: 'no doc id' };
  expect(updatedDoc.ok, `update_doc failed: ${updatedDoc.message}`);

  const exportedDoc = doc.doc?.id ? await handleAction('export_docx', { docId: doc.doc.id }) : { ok: false, message: 'no doc id' };
  expect(exportedDoc.ok && exportedDoc.path && await pathExists(exportedDoc.path), `export_docx failed: ${exportedDoc.message}`);

  const mobile = await handleAction('create_mobile_pairing_code', {
    deviceName: 'Smoke Device',
    ttlMinutes: 1,
  });
  expect(mobile.ok && /^\d{6}$/.test(String(mobile.code || '')), `create_mobile_pairing_code failed: ${mobile.message}`);
  const verifiedMobile = mobile.pairing?.id ? await handleAction('verify_mobile_pairing_code', {
    pairingId: mobile.pairing.id,
    code: mobile.code,
    deviceName: 'Smoke Device',
  }) : { ok: false, message: 'no pairing id' };
  expect(verifiedMobile.ok && verifiedMobile.approvalToken, `verify_mobile_pairing_code failed: ${verifiedMobile.message}`);

  const mobileStatus = await handleAction('mobile_pairing_status', {});
  expect(mobileStatus.ok && Array.isArray(mobileStatus.pairings), `mobile_pairing_status failed: ${mobileStatus.message}`);

  console.log(JSON.stringify({
    ok: failures.length === 0,
    failures,
    runtime: runtime.message,
    waveMemory: waveMemory.message,
    manifests: manifests.manifests?.length || 0,
    doc: doc.doc,
    exportPath: exportedDoc.path,
    mobilePairings: mobileStatus.pairings?.length || 0,
    mobilePaired: verifiedMobile.ok === true,
  }, null, 2));
  process.exit(failures.length ? 1 : 0);
}

if (process.env.JASPER_LOCAL_AGENT_SELF_TEST === 'memory-search') {
  const saved = await handleAction('create_memory', {
    title: 'Fan Nickname: Jasperites',
    content: 'The user wants to call fans of JASPER "Jasperites".',
    category: 'personal',
    importance: 7,
    source: 'self-test',
    tags: ['fan nickname', 'jasperites'],
  });
  const search = await handleAction('search_memories', {
    query: 'what is the name for fans of jasper',
    limit: 5,
  });
  await writeIndex('memories', []);
  const fallbackSearch = await handleAction('search_memories', {
    query: 'what is the name for fans of jasper',
    limit: 5,
  });
  console.log(JSON.stringify({ saved, search, fallbackSearch }, null, 2));
  const found = Array.isArray(search.memories)
    && search.memories.some(record => /jasperites/i.test(`${record.title || ''} ${record.content || ''}`));
  const fallbackFound = Array.isArray(fallbackSearch.memories)
    && fallbackSearch.memories.some(record => /jasperites/i.test(`${record.title || ''} ${record.content || ''}`));
  process.exit(saved.ok && found && fallbackFound ? 0 : 1);
}

const applyMemoryConnectorConsent = createMemoryConnectorConsent({ manager: memoryConnectors,
  runAction: localAgentSecurity.runAction,
  storage: {
    prepare: args => prepareStorageSwitch(args, STORAGE_ROOT),
    apply: async (args, revision) => {
      const result = await stageStorageSwitch({ ...args, currentRoot: STORAGE_ROOT, revision });
      if (result.ok) storageStartupError = '';
      return result;
    },
  },
  onApplied: (action, args, result) => competitiveFeatures.recordAuditEvent({ action, args, result, origin: 'dashboard-consent' }).catch(warnAuditRecordFailure),
  authorize: async (action, args) => {
    if (offboardingPaused) return { allowed: false, message: 'Memory changes are paused for local data deletion.' };
    const security = localAgentSecurity.beforeAction(action, args);
    if (!security.allowed) return security;
    const permission = await waitForHostRead(() => competitiveFeatures.beforeAction(action, args));
    const execution = permission.allowed ? security.recheck() : permission;
    if (!execution.allowed) security.refund?.();
    return execution;
  },
});

const cliPreferenceFile = path.join(AUTONOMY_DIR, 'cli-login-checks.json');
const setupCliConsent = createSetupCliConsent({
  readPreference: async () => {
    try {
      const { mode } = JSON.parse(await fs.readFile(cliPreferenceFile, 'utf8'));
      return mode === 'enabled' ? mode : 'manual';
    } catch (error) {
      return error.code === 'ENOENT' ? 'ask' : 'manual';
    }
  },
  savePreference: async mode => {
    await fs.mkdir(AUTONOMY_DIR, { recursive: true });
    await atomicWriteFile(cliPreferenceFile, JSON.stringify({ mode }));
  },
  authorize: async confirmed => {
    if (offboardingPaused) return { allowed: false, message: 'CLI checks are paused for local data deletion.' };
    const decision = localAgentSecurity.beforeAction('check_local_account_auth', {});
    if (!decision.allowed) return decision;
    const permission = await waitForHostRead(() => competitiveFeatures.beforeAction('check_local_account_auth', { confirmed }));
    if (!permission.allowed) decision.refund?.();
    return { ...permission, recheck: decision.recheck };
  },
  probe: () => localAgentSecurity.runAction('check_local_account_auth', () => localAccountAuthMonitor.probe({ confirmed: true })),
});

async function runHostConsent(req, res, readBody, apply, origin) {
  const recheck = hostApprovalWork.admit();
  const lifetime = new AbortController();
  const cancel = () => { if (!res.writableEnded) lifetime.abort(); };
  res.once('close', cancel);
  try {
    return await hostApprovalWork.run(req.url, {}, async () => {
      const rejected = recheck();
      if (rejected) return rejected;
      const payload = await waitForHostRead(() => readBody(req));
      return apply(payload, origin);
    }, false, lifetime.signal);
  } finally { res.removeListener('close', cancel); }
}

if (process.env.JASPER_LOCAL_AGENT_SELF_TEST === 'index-concurrency') {
  const todoCount = 12;
  const reminderCount = 6;
  const todoResults = await Promise.all(Array.from({ length: todoCount }, (_, i) => handleAction('add_todo', {
    title: `Concurrency check todo ${i + 1}`,
    priority: (i % 5) + 1,
    source: 'self-test',
  })));
  const reminderResults = await Promise.all(Array.from({ length: reminderCount }, (_, i) => handleAction('set_reminder', {
    title: `Concurrency check reminder ${i + 1}`,
    source: 'self-test',
  })));
  const todos = await handleAction('list_todos', { status: 'all', limit: 50 });
  const reminders = await handleAction('list_reminders', { status: 'all', limit: 50 });
  const summary = {
    ok: todoResults.every(result => result.ok)
      && reminderResults.every(result => result.ok)
      && todos.todos?.length === todoCount
      && reminders.reminders?.length === reminderCount,
    expectedTodos: todoCount,
    savedTodos: todos.todos?.length || 0,
    expectedReminders: reminderCount,
    savedReminders: reminders.reminders?.length || 0,
  };
  console.log(JSON.stringify(summary, null, 2));
  process.exit(summary.ok ? 0 : 1);
}

const activeRequests = new Set();
const dispatchAgentRequest = (req, res) => {
  const pending = handleAgentRequest(req, res);
  activeRequests.add(pending);
  pending.finally(() => activeRequests.delete(pending)).catch(error => {
    console.error(`[local-agent] Request failed: ${redact(error instanceof Error ? error.message : String(error), 600)}`);
    try {
      if (!sendJson(res, 500, { ok: false, message: 'The local agent could not complete this request.' }, req.headers.origin) && !res.writableEnded) res.destroy();
    } catch { res.destroy(); }
  });
};
async function handleAgentRequest(req, res) {
  // Before anything else: a rebinding page must not reach data or actions.
  if (!localAgentHostPolicy.allowsRequest(req)) {
    sendMisdirectedRequest(res);
    return;
  }
  const origin = req.headers.origin;
  if (shutdownStarted) {
    sendJson(res, 503, { ok: false, message: 'The local agent is shutting down. Retry after it restarts.' }, origin);
    return;
  }
  if (await streamCohostService.handleRequest(req, res)) return;

  if (origin && !allowedOrigins.has(origin)) {
    sendJson(res, 403, { ok: false, message: 'Origin not allowed.' }, origin);
    return;
  }

  if (req.method === 'OPTIONS') {
    sendJson(res, 204, {}, origin);
    return;
  }

  if (req.method === 'GET' && String(req.url || '').split('?')[0] === '/ready') {
    sendJson(res, 200, { ok: Boolean(BUILD_IDENTITY && DESKTOP_INSTANCE_ID), service: 'JASPER Local Agent', build: BUILD_IDENTITY, diagnostic: BUILD_IDENTITY_DIAGNOSTIC, instanceId: origin ? undefined : DESKTOP_INSTANCE_ID }, origin);
    return;
  }
  if (req.method === 'POST' && req.url === '/setup/cli-consent') {
    if (!isSetupConsentRequest(req, allowedOrigins) || !isDashboardRequest(req, allowedOrigins)) return sendJson(res, 403, { ok: false, message: 'CLI approval needs this launch\'s dashboard key. Restart Jasper and open its setup dashboard.' }, origin);
    if (offboardingPaused) return sendJson(res, 503, { ok: false, message: 'CLI checks are paused for local data deletion.' }, origin);
    activeAgentActions += 1;
    try {
      const result = await runHostConsent(req, res, readSetupConsentBody, setupCliConsent, origin);
      sendJson(res, result.ok ? 200 : 400, result, origin);
    } catch (error) {
      if (!res.destroyed && !res.writableEnded) sendJson(res, 400, { ok: false, message: 'CLI check could not complete. Review setup and try again.' }, origin);
    }
    finally { activeAgentActions -= 1; }
    return;
  }

  if (req.method === 'GET' && String(req.url || '').split('?')[0] === '/health') {
    sendJson(res, 200, {
      ok: true,
      service: 'JASPER Local Agent',
      build: BUILD_IDENTITY,
      buildDiagnostic: BUILD_IDENTITY_DIAGNOSTIC,
      clientKeyRequired: requiresLaunchClientKey(),
      capabilities,
      allowedApps: Object.keys(appMap),
      notifications: notificationCenter.stats(),
      security: localAgentSecurity.publicSummary(),
    }, origin);
    return;
  }

  if (req.method === 'GET' && String(req.url || '').split('?')[0] === '/news-manifest') {
    sendJson(res, 200, NEWS_MANIFEST, origin);
    return;
  }

  if (req.method === 'GET' && String(req.url || '').split('?')[0] === '/hud/headlines') {
    try {
      const url = new URL(req.url || '/', LOCAL_AGENT_BASE_URL);
      // The topic keys a permanent cache entry and drives outbound RSS
      // fetches, so clamp free-form values to the supported set.
      const requestedTopic = String(url.searchParams.get('topic') || 'ai').trim().toLowerCase();
      const topic = requestedTopic === 'ai' ? requestedTopic : 'ai';
      const limit = Math.max(1, Math.min(20, Number(url.searchParams.get('limit') || 8) || 8));
      sendJson(res, 200, await getHudHeadlines({ topic, limit }), origin);
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        topic: 'ai',
        refreshedAt: new Date().toISOString(),
        nextRefreshAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
        stories: [],
        message: redact(error instanceof Error ? error.message : 'Could not load HUD headlines.', 1000),
      }, origin);
    }
    return;
  }

  if (req.method === 'GET' && String(req.url || '').split('?')[0] === '/memory-graph') {
    try {
      sendJson(res, 200, await buildMemoryGraphPayload(), origin);
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        message: redact(error instanceof Error ? error.message : 'Could not build memory graph.', 1000),
      }, origin);
    }
    return;
  }

  if (req.method === 'GET' && String(req.url || '').split('?')[0] === '/security/status') {
    sendJson(res, 200, {
      ok: true,
      service: 'JASPER Local Agent',
      security: localAgentSecurity.status(),
    }, origin);
    return;
  }

  if (req.method === 'GET' && String(req.url || '').split('?')[0] === '/oauth/gmail/callback') {
    try {
      const result = await emailStore.completeOAuthCallback(req.url || '');
      res.writeHead(result.ok ? 200 : 400, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end([
        '<!doctype html>',
        '<html><head><meta charset="utf-8"><title>Jasper Gmail Setup</title>',
        '<style>body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;background:#020617;color:#cffafe;display:grid;place-items:center;min-height:100vh;margin:0}main{max-width:620px;border:1px solid rgba(34,211,238,.35);padding:28px;background:rgba(8,47,73,.35)}h1{font-size:20px;letter-spacing:.14em;text-transform:uppercase}p{line-height:1.5;color:#a5f3fc}.ok{color:#86efac}.err{color:#fecdd3}</style>',
        '</head><body><main>',
        `<h1 class="${result.ok ? 'ok' : 'err'}">${result.ok ? 'Gmail Connected' : 'Gmail Setup Failed'}</h1>`,
        `<p>${escapeHtml(result.message || '')}</p>`,
        '<p>You can close this tab and return to Jasper.</p>',
        '<script>try{window.opener&&window.opener.postMessage({source:"jasper-gmail-oauth",ok:' + JSON.stringify(Boolean(result.ok)) + '}, "*")}catch(e){}</script>',
        '</main></body></html>',
      ].join(''));
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : 'Could not complete Gmail OAuth.', 1000);
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(`<!doctype html><html><body><h1>Gmail Setup Failed</h1><p>${escapeHtml(message)}</p></body></html>`);
    }
    return;
  }

  if (req.method === 'GET' && String(req.url || '').startsWith('/artifacts/')) {
    await sendArtifact(req, res, origin);
    return;
  }

  if (req.method === 'POST' && req.url === '/memory-connectors/consent') {
    if (!isDashboardRequest(req, allowedOrigins) || req.headers['x-jasper-memory-consent'] !== 'dashboard') {
      sendJson(res, 403, { ok: false, message: 'Open Jasper Memory settings to confirm this change.' }, origin); return;
    }
    if (offboardingPaused) return sendJson(res, 503, { ok: false, message: 'Connector changes are paused for local data deletion.' }, origin);
    activeAgentActions += 1;
    try {
      const result = await runHostConsent(req, res, readConnectorConsentBody, applyMemoryConnectorConsent, origin);
      sendJson(res, result.ok ? 200 : 400, result, origin);
    } catch { sendJson(res, 400, { ok: false, message: 'Memory change confirmation failed. Review the settings and try again.' }, origin); }
    finally { activeAgentActions -= 1; }
    return;
  }

  if (req.method === 'POST' && req.url === '/habit-coach') {
    if (!isDashboardRequest(req, allowedOrigins)) return sendJson(res, 403, { ok: false, message: 'Open Habit Coach in the Jasper dashboard.' }, origin);
    activeAgentActions += 1;
    try {
      const payload = JSON.parse(await getRequestBody(req, 2048));
      if (offboardingPaused || shutdownStarted) return sendJson(res, 503, { ok: false, message: 'Habit Coach is paused.' }, origin);
      const result = await habitCoach.dashboard(payload);
      if (payload.op === 'observe') return sendJson(res, 200, { ok: true }, origin);
      const watchEnabled = await proactiveWatch.noticesEnabled();
      sendJson(res, 200, { ok: true, ...result, watchEnabled, actionsPaused: killSwitchStore.isActive() }, origin);
    } catch (error) {
      sendJson(res, 400, { ok: false, message: error.code ? 'Could not access local Habit Coach data.' : redact(error.message, 160) }, origin);
    } finally { activeAgentActions -= 1; }
    return;
  }

  if ((req.method === 'GET' || req.method === 'POST') && req.url === '/ui-settings') {
    // Jasper's copy of the dashboard's own settings (setup progress, voice
    // choice, layout), so a browser that forgets its site data does not send the
    // user through setup again. Only the dashboard, with this launch's key, can
    // read or change it; /action tool calls never can.
    if (!isDashboardRequest(req, allowedOrigins)) {
      sendJson(res, 403, { ok: false, message: 'Only the Jasper dashboard can read or save its settings.' }, origin); return;
    }
    if (req.method === 'GET') {
      sendJson(res, 200, { ok: true, values: await uiSettings.read() }, origin); return;
    }
    if (offboardingPaused) return sendJson(res, 503, { ok: false, message: 'Saving settings is paused for local data deletion.' }, origin);
    try {
      const body = await getRequestBody(req);
      if (body.length > 4 * 1024 * 1024) throw new Error('That change is too large.');
      const payload = JSON.parse(body || '{}');
      sendJson(res, 200, { ok: true, ...(await uiSettings.apply(payload && typeof payload === 'object' ? payload : {})) }, origin);
    } catch (error) {
      sendJson(res, 400, { ok: false, message: redact(error instanceof Error ? error.message : 'Bad request.', 200) }, origin);
    }
    return;
  }

  if (req.method === 'POST' && req.url === '/gmail-oauth-client') {
    // Where the owner hands Jasper their own Google sign-in client: the JSON
    // file Google offers for download, which holds a client secret. Only the
    // dashboard, with this launch's key, can save or remove it; /action tool
    // calls never can, and no route sends it back.
    if (!isDashboardRequest(req, allowedOrigins)) {
      sendJson(res, 403, { ok: false, message: 'Only the Jasper dashboard can save or remove the Google sign-in file.' }, origin); return;
    }
    if (offboardingPaused) return sendJson(res, 503, { ok: false, message: 'Gmail setup is paused for local data deletion.' }, origin);
    try {
      const body = await getRequestBody(req);
      if (body.length > 64 * 1024) throw new Error('too large');
      const payload = JSON.parse(body || '{}');
      const result = payload?.remove === true
        ? await emailStore.removeOAuthClient()
        : await emailStore.saveOAuthClient({ clientConfigJson: payload?.clientConfigJson });
      sendJson(res, result.ok ? 200 : 400, result, origin);
    } catch {
      // Say nothing about the cause: an error here could quote the file.
      sendJson(res, 400, { ok: false, message: 'Jasper could not read that request. Choose the file again.' }, origin);
    }
    return;
  }

  if (req.method === 'POST' && req.url === '/work-brain/rpc') {
    // The Work Brain screen's storage, model, connector and save calls, and the
    // voice.* operations behind Jasper's workBrain voice tool. Only the dashboard
    // (with this launch's key) can make them; /action tool calls never can.
    if (!isDashboardRequest(req, allowedOrigins) || req.headers['x-jasper-work-brain'] !== 'dashboard') {
      sendJson(res, 403, { ok: false, message: 'Open the Work Brain in Jasper to use it.' }, origin); return;
    }
    if (offboardingPaused) return sendJson(res, 503, { ok: false, message: 'The Work Brain is paused for local data deletion.' }, origin);
    let payload = {};
    try {
      const body = await getRequestBody(req);
      if (body.length > 60 * 1024 * 1024) throw new Error('That request is too large.');
      payload = JSON.parse(body || '{}');
    } catch (error) {
      sendJson(res, 400, { ok: false, code: 'bad_request', message: redact(error instanceof Error ? error.message : 'Bad request.', 200) }, origin); return;
    }
    if (killSwitchStore.isActive() && ['sample', 'mcp', 'voice.ask', 'voice.prep', 'voice.remember', 'sync.now', 'sync.connect'].includes(String(payload?.op || ''))) {
      sendJson(res, 423, { ok: false, code: 'unavailable', message: 'The kill switch is on, so the Work Brain cannot call models or connectors.' }, origin); return;
    }
    activeAgentActions += 1;
    try {
      const result = await workBrain.handle(payload && typeof payload === 'object' ? payload : {});
      if (['mcp', 'save', 'voice.remember', 'sync.connect', 'sync.disconnect'].includes(payload?.op)) {
        await competitiveFeatures.recordAuditEvent({
          action: `work_brain_${String(payload.op).replace('.', '_')}`,
          args: { server: String(payload?.args?.server || '').slice(0, 60), tool: String(payload?.args?.tool || '').slice(0, 60), filename: String(payload?.args?.filename || '').slice(0, 120), text: String(payload?.args?.text || '').slice(0, 200) },
          result: { ok: result.ok, message: result.message || '' },
          origin,
        }).catch(warnAuditRecordFailure);
      }
      sendJson(res, 200, result, origin);
    } finally { activeAgentActions -= 1; }
    return;
  }

  if (req.method === 'POST' && req.url === '/extensions/manage') {
    // Adding, changing or removing connectors and plugins is a dashboard-only
    // operation: the voice model can list and call tools through /action, but
    // it cannot install anything or read tokens.
    if (!isDashboardRequest(req, allowedOrigins) || req.headers['x-jasper-extensions'] !== 'dashboard') {
      sendJson(res, 403, { ok: false, message: 'Open Settings › Connectors & plugins to make this change.' }, origin); return;
    }
    if (offboardingPaused) return sendJson(res, 503, { ok: false, message: 'Connector changes are paused for local data deletion.' }, origin);
    if (killSwitchStore.isActive()) return sendJson(res, 423, { ok: false, message: 'The kill switch is on, so connector changes are paused.' }, origin);
    activeAgentActions += 1;
    try {
      const body = await getRequestBody(req);
      if (body.length > 256 * 1024) throw new Error('That change is too large.');
      const payload = JSON.parse(body || '{}');
      const result = await extensions.manage(payload && typeof payload === 'object' ? payload : {});
      if (payload?.operation && payload.operation !== 'overview') {
        await competitiveFeatures.recordAuditEvent({
          action: `extensions_${String(payload.operation).slice(0, 40)}`,
          args: { id: payload?.args?.id || payload?.args?.sourceId || '', tool: payload?.args?.tool || '', policy: payload?.args?.policy || '' },
          result: { ok: result.ok, message: result.message },
          origin,
        }).catch(warnAuditRecordFailure);
      }
      sendJson(res, result.ok ? 200 : 400, result, origin);
    } catch (error) {
      sendJson(res, 400, { ok: false, message: redact(error instanceof Error ? error.message : 'Connector change failed.', 300) }, origin);
    } finally { activeAgentActions -= 1; }
    return;
  }

  if (req.method === 'POST' && req.url === '/action') {
    const actionStartedAt = Date.now();
    const hostReviewRecheck = hostApprovalWork.admit();
    const requestLifetime = new AbortController();
    const cancelReview = () => { if (!res.writableEnded) requestLifetime.abort(); };
    res.once('close', cancelReview);
    let payload = {};
    let requestId = '';
    try {
      const body = await getRequestBody(req);
      const parsedPayload = JSON.parse(body || '{}');
      payload = parsedPayload && typeof parsedPayload === 'object' ? parsedPayload : {};
      requestId = localAgentRequestId(req, payload);
      // Dashboard-only changes are refused before any quota or permission is read.
      // So is a caller that is not this launch's Jasper window.
      const clientDecision = requireClientKey(req, payload.action, payload.args);
      const authorityDecision = requireDashboardAuthority(payload.action, payload.args, { dashboard: isDashboardRequest(req, allowedOrigins) });
      const securityDecision = authorityDecision.allowed && !clientDecision.allowed ? clientDecision : authorityDecision.allowed ? localAgentSecurity.beforeAction(payload.action,
        requiresHostApproval(payload.action, payload.args) ? { ...payload.args, confirmed: true } : payload.args) : authorityDecision;
      if (!securityDecision.allowed) {
        const durationMs = Date.now() - actionStartedAt;
        await competitiveFeatures.recordAuditEvent({
          action: payload.action,
          args: payload.args,
          securityDecision,
          result: { ok: false, message: securityDecision.message },
          origin,
        }).catch(warnAuditRecordFailure);
        sendJson(res, securityDecision.httpStatus || 403, {
          ok: false,
          action: payload.action,
          status: securityDecision.status,
          risk: securityDecision.risk,
          message: securityDecision.message || 'Local-agent security gate blocked this action.',
          limit: securityDecision.limit,
          windowMs: securityDecision.windowMs,
        }, origin);
        logActionTiming('warn', {
          requestId,
          action: payload.action,
          status: securityDecision.status,
          statusCode: securityDecision.httpStatus || 403,
          durationMs,
          limit: securityDecision.limit,
          windowMs: securityDecision.windowMs,
          message: securityDecision.message,
        });
        return;
      }

      const permissionDecision = await competitiveFeatures.beforeAction(payload.action,
        requiresHostApproval(payload.action, payload.args) ? { ...payload.args, confirmed: true } : payload.args);
      if (!permissionDecision.allowed) {
        // A permission rejection should not burn the action's rate quota.
        securityDecision.refund?.();
        const durationMs = Date.now() - actionStartedAt;
        await competitiveFeatures.recordAuditEvent({
          action: payload.action,
          args: payload.args,
          securityDecision,
          permissionDecision,
          result: { ok: false, message: permissionDecision.message },
          origin,
        }).catch(warnAuditRecordFailure);
        sendJson(res, permissionDecision.httpStatus || 403, {
          ok: false,
          action: payload.action,
          status: permissionDecision.status,
          risk: permissionDecision.risk,
          ...(payload.action === 'openai_web_search' && permissionDecision.status === 'confirmation_required'
            ? { searchDestination: (await backupSearchRoute(Boolean(openAIApiKey()), modelRouter))?.provider || 'unavailable' } : {}),
          message: permissionDecision.message || 'Jasper action permission blocked this action.',
        }, origin);
        logActionTiming('warn', {
          requestId,
          action: payload.action,
          status: permissionDecision.status,
          statusCode: permissionDecision.httpStatus || 403,
          durationMs,
          message: permissionDecision.message,
        });
        return;
      }

      let result;
      try {
        result = annotateUntrustedResult(payload.action, await handleAction(payload.action, payload.args, { ...securityDecision, authority: authorityDecision.authority, hostReviewRecheck, signal: requestLifetime.signal }));
      } finally { res.removeListener('close', cancelReview); }
      const statusCode = statusCodeForActionResult(result, payload.args);
      const durationMs = Date.now() - actionStartedAt;
      await competitiveFeatures.recordAuditEvent({
        action: payload.action,
        args: payload.args,
        securityDecision,
        permissionDecision,
        result,
        origin,
        authority: authorityDecision.authority,
      }).catch(warnAuditRecordFailure);
      if (!result.ok || durationMs >= LOCAL_AGENT_SLOW_ACTION_LOG_MS) {
        logActionTiming(result.ok ? 'info' : 'warn', {
          requestId,
          action: payload.action,
          status: result.ok ? 'slow' : 'failed',
          statusCode,
          durationMs,
          message: result.message,
        });
      }
      sendJson(res, statusCode, { ...result, requestId }, origin);
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : 'Unknown local agent error.', 1000);
      const phase = error && typeof error === 'object' ? error.jasperPhase : undefined;
      const errorCode = error && typeof error === 'object' ? error.code : undefined;
      const errorSyscall = error && typeof error === 'object' ? error.syscall : undefined;
      const errorPath = error && typeof error === 'object' ? error.path : undefined;
      logActionTiming('warn', {
        requestId,
        action: payload?.action,
        status: 'error',
        statusCode: 500,
        durationMs: Date.now() - actionStartedAt,
        phase,
        errorCode,
        errorSyscall,
        errorPath,
        message,
      });
      sendJson(res, 500, {
        ok: false,
        action: payload?.action,
        requestId,
        message,
        phase,
        errorCode,
        errorSyscall,
        errorPath,
      }, origin);
    }
    return;
  }

  sendJson(res, 404, { ok: false, message: 'Not found.' }, origin);
}

// Allow the configured provider/build operation budget plus a persistence margin.
// External supervisors must allow this grace period; forced process kills cannot drain.
const SHUTDOWN_DRAIN_TIMEOUT_MS = shutdownLimits.drainMs;
const SHUTDOWN_TIMEOUT_EXIT_CODE = 74;
const SHUTDOWN_FAILURE_EXIT_CODE = 75;

// Arm cleanup before any restore await or managed-child startup.
process.on('SIGTERM', () => shutdownLocalAgent('SIGTERM'));
process.on('SIGINT', () => shutdownLocalAgent('SIGINT'));
process.on('exit', forceManagedChildProcesses);
process.on('unhandledRejection', reason => {
  const message = redact(reason instanceof Error ? reason.stack || reason.message : String(reason), 1000);
  console.error(`[local-agent] Unhandled promise rejection; shutting down: ${message}`);
  shutdownLocalAgent('unhandledRejection', 1);
});
process.on('uncaughtException', error => {
  const message = redact(error instanceof Error ? error.stack || error.message : String(error), 1000);
  console.error(`[local-agent] Uncaught exception; shutting down: ${message}`);
  shutdownLocalAgent('uncaughtException', 1);
});
console.log('JASPER Local Agent shutdown handlers armed.');

const optionalStartupTasks = new Set();
function trackOptionalStartup(task) {
  optionalStartupTasks.add(task);
  void task.finally(() => optionalStartupTasks.delete(task)).catch(() => {});
}
const reportBackgroundReminderFailure = error => reminderDelivery.reportCheckFailure(error);
let closeGestureConnections = () => {};
startupTask = (async () => {
  await homeIntercomGateway.start().catch(error => {
    console.error(`Jasper Home Intercom could not start: ${error?.message || 'unknown error'}`);
  });
  if (shutdownStarted) return;
  if (process.env.JASPER_SKIP_GENERATED_APP_RESTORE !== '1') await restoreGeneratedAppServers();
  if (shutdownStarted) return;
  await notificationCenter.restoreNotifications();
  if (shutdownStarted) return;
  await workflowJobStore.restoreJobs();
  if (shutdownStarted) return;
  if (process.env.JASPER_CODE_SENTINEL_AUTOSTART === '1') {
    trackOptionalStartup(startCodeSentinelMonitor({ notify: false }).catch(error => {
      console.warn(`Could not auto-start Code Sentinel: ${redact(error instanceof Error ? error.message : String(error), 600)}`);
    }));
  }
  if (shutdownStarted) return;
  if (process.env.JASPER_AUTOSTART_UI === '1') {
    trackOptionalStartup(startJasperUi({
      port: process.env.JASPER_UI_PORT || 3001,
      provider: process.env.JASPER_AI_PROVIDER || 'openai',
    }).then(result => console.log(result.message)).catch(error => {
      console.warn(`Could not auto-start Jasper UI: ${redact(error instanceof Error ? error.message : String(error), 600)}`);
    }));
  }
  if (shutdownStarted) return;
  await ensureStorage();
  if (shutdownStarted) return;
  await checkDueReminders().catch(reportBackgroundReminderFailure);
  if (shutdownStarted) return;
  server.removeListener('request', startupUnavailable);
  server.on('request', dispatchAgentRequest);
  server.removeListener('upgrade', refuseStartupUpgrade);
  closeGestureConnections = attachGesturePointerWebSocket(server);
  console.log(`JASPER Local Agent listening on http://${HOST}:${server.address()?.port || PORT}`);
  // Enforce retention even on helpers without a Mac notification watcher.
  const pruneHabits = () => {
    if (!offboardingPaused && !shutdownStarted) habitCoach.prune().catch(() => console.warn('Could not prune Habit Coach history.'));
  };
  pruneHabits();
  habitRetentionTimer = setInterval(pruneHabits, 3_600_000);
  habitRetentionTimer.unref();
  memoryMirrorRetryTimer = setInterval(() => {
    if (offboardingPaused) return;
    memoryConnectors.processMirrorQueue().catch(error => {
      console.warn('Memory mirror retry queue failed:', error instanceof Error ? error.message : error);
    });
  }, REMINDER_CHECK_INTERVAL_MS);
  reminderCheckTimer = setInterval(() => {
    if (offboardingPaused) return;
    checkDueReminders().catch(reportBackgroundReminderFailure);
  }, REMINDER_CHECK_INTERVAL_MS);
  // A connector can still show a problem from before this start (its key was
  // replaced, or the service was down). Check those once, so Settings shows
  // what is true now instead of an old error.
  connectorRecheckTimer = setTimeout(() => {
    if (offboardingPaused || shutdownStarted || killSwitchStore.isActive()) return;
    extensions.recheckFailedConnectors().then(async results => {
      for (const result of results) {
        console.log(`Connector check at start: ${redact(String(result.message || result.id), 300)}`);
        await competitiveFeatures.recordAuditEvent({
          action: 'extensions_startup_recheck',
          args: { id: result.id },
          result: { ok: result.ok, message: result.message },
        }).catch(warnAuditRecordFailure);
      }
    }).catch(error => console.warn(`Connector check at start failed: ${redact(error instanceof Error ? error.message : String(error), 600)}`));
  }, CONNECTOR_RECHECK_DELAY_MS);
  connectorRecheckTimer.unref?.();
  if (proactiveWatch.start()) {
    proactiveWatchFirstCheck = setTimeout(() => {
      proactiveWatch.checkNow().catch(error => console.warn(`Proactive watch check failed: ${redact(error instanceof Error ? error.message : String(error), 600)}`));
    }, PROACTIVE_WATCH_FIRST_CHECK_MS);
    proactiveWatchFirstCheck.unref?.();
  }
})();
await startupTask;

function forceManagedChildProcesses() {
  forceTerminateManagedProcess(gesturePointerHelper?.process);
  forceTerminateManagedProcess(managedDevProcess);
  forceTerminateManagedProcess(managedUiProcess?.child);
}
async function killManagedChildProcesses() {
  const gesture = gesturePointerHelper;
  const dev = managedDevProcess;
  const ui = managedUiProcess;
  await Promise.all([terminateManagedProcess(gesture?.process), terminateManagedProcess(dev), terminateManagedProcess(ui?.child)]);
  if (gesturePointerHelper === gesture) gesturePointerHelper = null;
  if (managedDevProcess === dev) managedDevProcess = null;
  if (managedUiProcess === ui) managedUiProcess = null;
}

function closeGeneratedAppServers() {
  for (const entry of generatedAppServers.values()) {
    try { entry.server?.close(); } catch { /* already closed */ }
  }
}

function shutdownLocalAgent(reason, exitCode = 0) {
  if (shutdownStarted) return;
  shutdownStarted = true;
  streamCohostService.close();
  console.log(`JASPER Local Agent shutting down (${reason}).`);
  clearInterval(reminderCheckTimer);
  clearInterval(habitRetentionTimer);
  clearInterval(memoryMirrorRetryTimer);
  clearTimeout(proactiveWatchFirstCheck);
  clearTimeout(connectorRecheckTimer);
  proactiveWatch.stop();
  stopCodeSentinelMonitor();
  closeGestureConnections();
  const childrenStopped = Promise.all([killManagedChildProcesses(), extensions.closeAll(), browserController.stop()]);
  closeGeneratedAppServers();
  const intercomStopped = homeIntercomGateway.stop();
  // Close listeners immediately. HTTP callbacks are tracked independently of
  // sockets so force-closing a slow client cannot abandon its accepted action.
  const serverClosed = new Promise(resolve => {
    try { server.close(() => resolve()); } catch { resolve(); }
  });
  const connectionGrace = setTimeout(() => server.closeAllConnections?.(), 1000);
  const timeout = setTimeout(() => {
    process.stderr.write(`[local-agent] Shutdown drain timed out after ${SHUTDOWN_DRAIN_TIMEOUT_MS}ms; pending work requires inspection. Exit ${SHUTDOWN_TIMEOUT_EXIT_CODE}.\n`);
    forceManagedChildProcesses();
    process.exit(SHUTDOWN_TIMEOUT_EXIT_CODE);
  }, SHUTDOWN_DRAIN_TIMEOUT_MS);
  void (async () => {
    // Start persistence draining now, even while upgraded/HTTP sockets close.
    const settled = await Promise.allSettled([serverClosed, startupTask, intercomStopped, childrenStopped, storageTransactions.drain()]);
    while (optionalStartupTasks.size) await Promise.allSettled([...optionalStartupTasks]);
    while (activeRequests.size) await Promise.allSettled([...activeRequests]);
    await storageTransactions.drain();
    if (settled.some(result => result.status === 'rejected')) throw new Error('Startup or listener shutdown failed; storage drain completed.');
    stopCodeSentinelMonitor();
    closeGeneratedAppServers();
    await killManagedChildProcesses();
    clearTimeout(connectionGrace);
    // Persistence has completed; a stalled diagnostic sink must not turn this
    // into a false drain timeout or keep an otherwise stopped agent alive.
    clearTimeout(timeout);
    const flushTimeout = setTimeout(() => process.exit(exitCode), 2000);
    process.stdout.write('[local-agent] Storage transactions drained.\n', () => { clearTimeout(flushTimeout); process.exit(exitCode); });
  })().catch(error => {
    console.error(`[local-agent] Shutdown cleanup failed; exit ${SHUTDOWN_FAILURE_EXIT_CODE}: ${redact(error instanceof Error ? error.message : String(error), 600)}`);
    clearTimeout(connectionGrace);
    clearTimeout(timeout);
    forceManagedChildProcesses();
    process.exit(SHUTDOWN_FAILURE_EXIT_CODE);
  });
}
