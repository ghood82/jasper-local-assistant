import { actionExecutionContext, assertActionExecution } from './executionContext.mjs';
import { getInjectionGateCoverage } from './injectionGate.mjs';
import { createKillSwitchStore } from './killSwitchStore.mjs';
import { getRedactionCoverage, redact } from './logRedact.mjs';
import { getSubprocessEnvCoverage } from './subprocessEnv.mjs';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const DEFAULT_RATE_CAPS = {
  send_message: { limit: 5, windowMs: HOUR_MS, label: 'outbound messages' },
  teams_status: { limit: 80, windowMs: HOUR_MS, label: 'Teams status checks' },
  teams_stage_reply: { limit: 20, windowMs: HOUR_MS, label: 'Teams reply drafts' },
  teams_send_staged_reply: { limit: 10, windowMs: HOUR_MS, label: 'Teams sends' },
  start_call: { limit: 5, windowMs: HOUR_MS, label: 'call starts' },
  create_macos_calendar_event: { limit: 10, windowMs: HOUR_MS, label: 'calendar writes' },
  set_thermostat_temperature: { limit: 12, windowMs: HOUR_MS, label: 'thermostat changes' },
  terminal_command: { limit: 30, windowMs: HOUR_MS, label: 'terminal commands' },
  create_code_project: { limit: 12, windowMs: DAY_MS, label: 'generated project creates' },
  claude_code_project: { limit: 12, windowMs: DAY_MS, label: 'Claude project passes' },
  codex_code_project: { limit: 12, windowMs: DAY_MS, label: 'Codex project passes' },
  run_workflow: { limit: 20, windowMs: DAY_MS, label: 'workflow runs' },
  start_workflow: { limit: 20, windowMs: DAY_MS, label: 'workflow jobs' },
  run_specialist: { limit: 30, windowMs: HOUR_MS, label: 'specialist runs' },
  openai_generate_image: { limit: 20, windowMs: DAY_MS, label: 'image generations' },
  openai_vision: { limit: 80, windowMs: HOUR_MS, label: 'vision analyses' },
  openai_web_search: { limit: 60, windowMs: HOUR_MS, label: 'web searches' },
  claude_web_search: { limit: 60, windowMs: HOUR_MS, label: 'web searches' },
  openai_meeting_summary: { limit: 40, windowMs: DAY_MS, label: 'meeting summaries' },
  wave_search_sessions: { limit: 60, windowMs: HOUR_MS, label: 'Wave session searches' },
  wave_list_sessions: { limit: 60, windowMs: HOUR_MS, label: 'Wave session lists' },
  wave_list_folders: { limit: 30, windowMs: HOUR_MS, label: 'Wave folder lists' },
  wave_get_session: { limit: 60, windowMs: HOUR_MS, label: 'Wave session reads' },
  wave_get_transcript: { limit: 40, windowMs: HOUR_MS, label: 'Wave transcript reads' },
  wave_api_account: { limit: 30, windowMs: HOUR_MS, label: 'Wave account reads' },
  wave_desktop_status: { limit: 30, windowMs: HOUR_MS, label: 'Wave desktop status checks' },
  wave_start_recording: { limit: 12, windowMs: HOUR_MS, label: 'Wave recording launches' },
  wave_api_list_sessions: { limit: 60, windowMs: HOUR_MS, label: 'Wave API session lists' },
  wave_api_get_session: { limit: 60, windowMs: HOUR_MS, label: 'Wave API session reads' },
  wave_api_search_sessions: { limit: 60, windowMs: HOUR_MS, label: 'Wave API session searches' },
  wave_api_get_transcript: { limit: 40, windowMs: HOUR_MS, label: 'Wave API transcript reads' },
  wave_api_get_action_items: { limit: 60, windowMs: HOUR_MS, label: 'Wave action-item reads' },
  wave_api_get_media: { limit: 40, windowMs: HOUR_MS, label: 'Wave media URL reads' },
  wave_api_stats: { limit: 30, windowMs: HOUR_MS, label: 'Wave stats reads' },
  wave_api_bulk_export: { limit: 20, windowMs: HOUR_MS, label: 'Wave bulk exports' },
  wave_api_list_folders: { limit: 30, windowMs: HOUR_MS, label: 'Wave API folder lists' },
  wave_api_list_events: { limit: 60, windowMs: HOUR_MS, label: 'Wave event feed reads' },
  wave_api_list_webhooks: { limit: 30, windowMs: HOUR_MS, label: 'Wave webhook reads' },
  wave_api_update_session: { limit: 20, windowMs: HOUR_MS, label: 'Wave session writes' },
  wave_api_update_action_items: { limit: 20, windowMs: HOUR_MS, label: 'Wave action-item writes' },
  wave_api_create_folder: { limit: 10, windowMs: HOUR_MS, label: 'Wave folder creates' },
  wave_api_add_session_to_folder: { limit: 30, windowMs: HOUR_MS, label: 'Wave folder membership writes' },
  wave_api_remove_session_from_folder: { limit: 30, windowMs: HOUR_MS, label: 'Wave folder membership writes' },
  wave_api_ack_events: { limit: 30, windowMs: HOUR_MS, label: 'Wave event acknowledgements' },
  wave_api_create_webhook: { limit: 5, windowMs: HOUR_MS, label: 'Wave webhook creates' },
  wave_api_update_webhook: { limit: 5, windowMs: HOUR_MS, label: 'Wave webhook updates' },
  wave_api_delete_webhook: { limit: 5, windowMs: HOUR_MS, label: 'Wave webhook deletes' },
  wave_api_rotate_webhook_secret: { limit: 5, windowMs: HOUR_MS, label: 'Wave webhook secret rotations' },
  wave_api_test_webhook: { limit: 10, windowMs: HOUR_MS, label: 'Wave webhook tests' },
  send_notification: { limit: 40, windowMs: HOUR_MS, label: 'notifications' },
  create_notification: { limit: 40, windowMs: HOUR_MS, label: 'notifications' },
  start_email_oauth: { limit: 10, windowMs: HOUR_MS, label: 'email OAuth starts' },
  email_status: { limit: 120, windowMs: HOUR_MS, label: 'email status checks' },
  list_email_accounts: { limit: 120, windowMs: HOUR_MS, label: 'email account lists' },
  disconnect_email_account: { limit: 10, windowMs: HOUR_MS, label: 'email account disconnects' },
  read_email_digest: { limit: 80, windowMs: HOUR_MS, label: 'email digests' },
  get_email_thread: { limit: 80, windowMs: HOUR_MS, label: 'email thread reads' },
  classify_emails: { limit: 40, windowMs: HOUR_MS, label: 'email classification runs' },
  draft_email_reply: { limit: 40, windowMs: HOUR_MS, label: 'email reply drafts' },
  stage_email_action: { limit: 40, windowMs: HOUR_MS, label: 'staged email actions' },
  confirm_email_action: { limit: 20, windowMs: HOUR_MS, label: 'confirmed email actions' },
  chief_of_staff_brief: { limit: 30, windowMs: HOUR_MS, label: 'Chief of Staff briefs' },
  code_sentinel_check: { limit: 30, windowMs: HOUR_MS, label: 'Code Sentinel checks' },
  start_code_sentinel_monitor: { limit: 5, windowMs: HOUR_MS, label: 'Code Sentinel monitor starts' },
  start_design_agent: { limit: 12, windowMs: DAY_MS, label: 'design-agent jobs' },
  heal_jasper_failure: { limit: 6, windowMs: DAY_MS, label: 'Jasper self-repair runs' },
  restart_local_agent: { limit: 5, windowMs: HOUR_MS, label: 'local-agent restarts' },
  runtime_status: { limit: 120, windowMs: HOUR_MS, label: 'runtime status checks' },
  collect_support_bundle: { limit: 20, windowMs: HOUR_MS, label: 'support diagnostics bundles' },
  local_data_inventory: { limit: 60, windowMs: HOUR_MS, label: 'local data inventory checks' },
  reset_local_data: { limit: 5, windowMs: DAY_MS, label: 'local data resets' },
  permanently_delete_local_data: { limit: 5, windowMs: DAY_MS, label: 'local data deletion requests' },
  cancel_local_data_deletion: { limit: 10, windowMs: DAY_MS, label: 'local deletion cancellations' },
  check_local_account_auth: { limit: 12, windowMs: HOUR_MS, label: 'explicit CLI login checks' },
  provider_credentials_status: { limit: 120, windowMs: HOUR_MS, label: 'provider setup checks' },
  save_provider_credential: { limit: 30, windowMs: HOUR_MS, label: 'provider credential saves' },
  delete_provider_credential: { limit: 30, windowMs: HOUR_MS, label: 'provider credential removals' },
  get_provider_client_config: { limit: 60, windowMs: HOUR_MS, label: 'provider client config reads' },
  capture_native_context: { limit: 80, windowMs: HOUR_MS, label: 'native context captures' },
  submit_native_prompt: { limit: 40, windowMs: HOUR_MS, label: 'native quick prompts' },
  start_vision_session: { limit: 20, windowMs: HOUR_MS, label: 'vision sessions' },
  gesture_control_status: { limit: 120, windowMs: HOUR_MS, label: 'gesture control status checks' },
  start_gesture_control: { limit: 20, windowMs: HOUR_MS, label: 'gesture control sessions' },
  stop_gesture_control: { limit: 40, windowMs: HOUR_MS, label: 'gesture control stops' },
  start_workflow_recording: { limit: 20, windowMs: HOUR_MS, label: 'Teach Jasper recordings' },
  stop_workflow_recording: { limit: 20, windowMs: HOUR_MS, label: 'Teach Jasper templates' },
  run_workflow_template: { limit: 20, windowMs: DAY_MS, label: 'workflow template jobs' },
  start_lifelog_session: { limit: 20, windowMs: HOUR_MS, label: 'lifelog sessions' },
  append_lifelog_event: { limit: 120, windowMs: HOUR_MS, label: 'lifelog events' },
  build_closure_queue: { limit: 40, windowMs: HOUR_MS, label: 'closure queue builds' },
  confirm_closure_action: { limit: 40, windowMs: HOUR_MS, label: 'closure confirmations' },
  update_memory_record: { limit: 30, windowMs: HOUR_MS, label: 'memory governance updates' },
  archive_memory_record: { limit: 30, windowMs: HOUR_MS, label: 'memory governance archives' },
  connect_memories: { limit: 60, windowMs: HOUR_MS, label: 'memory connections' },
  disconnect_memories: { limit: 60, windowMs: HOUR_MS, label: 'memory disconnections' },
  set_memory_storage_root: { limit: 6, windowMs: HOUR_MS, label: 'memory storage root changes' },
  add_memory_connector: { limit: 10, windowMs: HOUR_MS, label: 'memory connector additions' },
  update_memory_connector: { limit: 30, windowMs: HOUR_MS, label: 'memory connector updates' },
  remove_memory_connector: { limit: 10, windowMs: HOUR_MS, label: 'memory connector removals' },
  delete_memory_record: { limit: 10, windowMs: HOUR_MS, label: 'memory governance deletes' },
  export_memory_records: { limit: 20, windowMs: HOUR_MS, label: 'memory exports' },
  list_connectors: { limit: 120, windowMs: HOUR_MS, label: 'connector lists' },
  check_connector: { limit: 60, windowMs: HOUR_MS, label: 'connector checks' },
  revoke_connector: { limit: 10, windowMs: HOUR_MS, label: 'connector revocations' },
  restore_connector: { limit: 10, windowMs: HOUR_MS, label: 'connector permission restores' },
  export_lifelog_session: { limit: 20, windowMs: HOUR_MS, label: 'lifelog exports' },
  delete_lifelog_session: { limit: 10, windowMs: HOUR_MS, label: 'lifelog deletes' },
  stage_closure_action: { limit: 80, windowMs: HOUR_MS, label: 'closure staging' },
  dismiss_closure_item: { limit: 80, windowMs: HOUR_MS, label: 'closure dismissals' },
  export_audit_events: { limit: 20, windowMs: HOUR_MS, label: 'audit exports' },
  set_action_permission: { limit: 30, windowMs: HOUR_MS, label: 'permission policy changes' },
  list_docs: { limit: 120, windowMs: HOUR_MS, label: 'Jasper document lists' },
  create_doc: { limit: 40, windowMs: HOUR_MS, label: 'Jasper document creates' },
  update_doc: { limit: 80, windowMs: HOUR_MS, label: 'Jasper document edits' },
  export_docx: { limit: 40, windowMs: HOUR_MS, label: 'Jasper document exports' },
  list_files: { limit: 300, windowMs: HOUR_MS, label: 'file lists and searches' },
  read_file: { limit: 200, windowMs: HOUR_MS, label: 'file reads' },
  write_file: { limit: 60, windowMs: HOUR_MS, label: 'file saves' },
  wave_memory_status: { limit: 120, windowMs: HOUR_MS, label: 'Wave memory status checks' },
  ingest_wave_session: { limit: 20, windowMs: HOUR_MS, label: 'Wave memory imports' },
  sync_wave_sessions: { limit: 10, windowMs: HOUR_MS, label: 'Wave memory syncs' },
  mobile_pairing_status: { limit: 120, windowMs: HOUR_MS, label: 'mobile pairing status checks' },
  create_mobile_pairing_code: { limit: 20, windowMs: HOUR_MS, label: 'mobile pairing codes' },
  verify_mobile_pairing_code: { limit: 30, windowMs: HOUR_MS, label: 'mobile pairing verifications' },
  approve_staged_action: { limit: 20, windowMs: HOUR_MS, label: 'mobile staged-action approvals' },
  list_connector_manifests: { limit: 120, windowMs: HOUR_MS, label: 'connector manifest lists' },
  profile_setup_guide: { limit: 120, windowMs: HOUR_MS, label: 'profile setup guides' },
  profile_setup_diagnostics: { limit: 120, windowMs: HOUR_MS, label: 'profile setup diagnostics' },
  mac_control: { limit: 400, windowMs: HOUR_MS, label: 'Mac control commands' },
  list_extensions: { limit: 600, windowMs: HOUR_MS, label: 'connector tool lists' },
  call_extension_tool: { limit: 200, windowMs: HOUR_MS, label: 'connector and plugin tool calls' },
  connector_status: { limit: 600, windowMs: HOUR_MS, label: 'connection status checks' },
  widget_data: { limit: 600, windowMs: HOUR_MS, label: 'Home card refreshes' },
  widget_board_load: { limit: 600, windowMs: HOUR_MS, label: 'Home board loads' },
  widget_board_save: { limit: 1200, windowMs: HOUR_MS, label: 'Home board saves' },
  sub_agent: { limit: 200, windowMs: HOUR_MS, label: 'helper agent requests' },
  browser_action: { limit: 600, windowMs: HOUR_MS, label: 'Jasper browser steps' },
  save_model_routes: { limit: 60, windowMs: HOUR_MS, label: 'AI model choice changes' },
  test_model_route: { limit: 60, windowMs: HOUR_MS, label: 'AI model tests' },
  ai_complete: { limit: 300, windowMs: HOUR_MS, label: 'AI model requests' },
};

const HIGH_RISK_ACTIONS = new Set([
  'send_message',
  'teams_send_staged_reply',
  'start_call',
  'create_macos_calendar_event',
  'terminal_command',
  'create_code_project',
  'claude_code_project',
  'codex_code_project',
  'run_workflow',
  'start_workflow',
  'run_specialist',
  'openai_generate_image',
  'set_thermostat_temperature',
  'start_code_sentinel_monitor',
  'start_design_agent',
  'heal_jasper_failure',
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
  'confirm_email_action',
  'disconnect_email_account',
  'run_workflow_template',
  'confirm_closure_action',
  'delete_memory_record',
  'export_memory_records',
  'set_memory_storage_root',
  'add_memory_connector',
  'update_memory_connector',
  'remove_memory_connector',
  'revoke_connector',
  'restore_connector',
  'export_lifelog_session',
  'delete_lifelog_session',
  'export_audit_events',
  'set_action_permission',
  'set_kill_switch',
  'reset_local_data',
  'permanently_delete_local_data',
  'check_local_account_auth',
  'save_provider_credential',
  'delete_provider_credential',
  'verify_mobile_pairing_code',
  'approve_staged_action',
  'write_file',
]);

const MEDIUM_RISK_ACTIONS = new Set([
  // Not a dispatchable action: the audit entry for each tool step a helper
  // runs by itself. Low-risk actions are not recorded, so it must be medium.
  'helper_tool_step',
  'open_app',
  'call_extension_tool',
  'sub_agent',
  'browser_action',
  'mac_control',
  'list_files',
  'read_file',
  'save_model_routes',
  'test_model_route',
  'ai_complete',
  'open_url',
  'run_shortcut',
  'wave_start_recording',
  'create_memory',
  'save_conversation_session_memory',
  'add_todo',
  'set_reminder',
  'complete_todo',
  'complete_reminder',
  'save_meeting',
  'openai_vision',
  'openai_web_search',
  'claude_web_search',
  'openai_meeting_summary',
  'draft_email_reply',
  'stage_email_action',
  'teams_stage_reply',
  'restart_local_agent',
  'capture_native_context',
  'submit_native_prompt',
  'start_vision_session',
  'stop_vision_session',
  'start_gesture_control',
  'stop_gesture_control',
  'start_workflow_recording',
  'record_workflow_step',
  'stop_workflow_recording',
  'start_lifelog_session',
  'append_lifelog_event',
  'stop_lifelog_session',
  'check_connector',
  'build_closure_queue',
  'stage_closure_action',
  'update_memory_record',
  'archive_memory_record',
  'connect_memories',
  'disconnect_memories',
  'create_doc',
  'update_doc',
  'export_docx',
  'ingest_wave_session',
  'sync_wave_sessions',
  'create_mobile_pairing_code',
]);

// Actions whose handlers implement their own two-phase stage/confirm flow: the
// un-confirmed call only stages in memory (no external write) and the write
// itself happens on a second call with confirmed: true. Shared with the
// permission gate in competitiveExpansion.mjs, and used here so the staging
// step does not consume a rate token meant to bound actual writes.
export const STAGED_CONFIRMATION_ACTIONS = new Set([
  'add_memory_connector',
  'update_memory_connector',
  'send_message',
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
]);

// Actions that stay usable while a local data deletion is pending, so the user
// can inspect, pause, cancel and recover Jasper. localAgent.mjs pauses every
// other action, and the permission gate in competitiveExpansion.mjs builds its
// unreadable-permissions recovery set from this one.
export const OFFBOARDING_RECOVERY_ACTIONS = new Set([
  'local_data_inventory',
  'cancel_local_data_deletion',
  'restart_local_agent',
  'security_status',
  'set_kill_switch',
  'collect_support_bundle',
  'trust_center_status',
  'list_audit_events',
]);

const KILL_SWITCH_ALLOWED_ACTIONS = new Set([
  'cancel_local_data_deletion',
  'security_status',
  'runtime_status',
  'collect_support_bundle',
  'local_data_inventory',
  'provider_credentials_status',
  'capability_profile_status',
  'profile_setup_guide',
  'profile_setup_diagnostics',
  'model_routes_status',
  'list_mac_commands',
  'gesture_control_status',
  'stop_gesture_control',
  'trust_center_status',
  'list_audit_events',
  'export_audit_events',
  'set_kill_switch',
]);

export function createLocalAgentSecurity({
  env = process.env,
  killSwitch = createKillSwitchStore({ env }),
  host = '127.0.0.1',
  allowedOrigins = [],
  rateCaps = DEFAULT_RATE_CAPS,
  now = () => Date.now(),
} = {}) {
  const buckets = new Map();
  const normalizedCaps = normalizeCaps(rateCaps);
  const startedAt = new Date(now()).toISOString();
  const executions = actionExecutionContext;
  const activeExecutions = new Set();
  let stopGeneration = 0;
  killSwitch.subscribe?.(active => {
    if (!active) return;
    stopGeneration += 1;
    for (const current of activeExecutions) {
      if (!KILL_SWITCH_ALLOWED_ACTIONS.has(current.action)) current.controller.abort();
    }
  });

  function checkExecution(action, generation = stopGeneration) {
    const normalizedAction = String(action || '').trim();
    if (!normalizedAction) {
      return {
        allowed: false,
        status: 'invalid_action',
        httpStatus: 400,
        message: 'Missing local agent action.',
      };
    }

    if ((killSwitch.isActive() || generation !== stopGeneration) && !KILL_SWITCH_ALLOWED_ACTIONS.has(normalizedAction)) {
      return {
        allowed: false,
        status: 'kill_switch_active',
        httpStatus: 423,
        risk: classifyActionRisk(normalizedAction),
        message: 'JASPER kill switch is active. Local-agent tool calls are blocked.',
      };
    }
    return { allowed: true, status: 'allowed', risk: classifyActionRisk(normalizedAction) };
  }

  const assertExecution = assertActionExecution;

  async function runAction(action, perform) {
    const parent = executions.getStore();
    const current = { owner: buckets, action, generation: parent?.owner === buckets ? parent.generation : stopGeneration, controller: new AbortController() };
    current.assertActive = () => {
      const decision = checkExecution(action, current.generation);
      if (!decision.allowed) throw Object.assign(new Error(decision.message), { securityDecision: decision });
    };
    const decision = checkExecution(action, current.generation);
    if (!decision.allowed) return { ok: false, ...decision };
    activeExecutions.add(current);
    return executions.run(current, async () => {
      try {
        const result = await perform();
        assertExecution();
        return result;
      } catch (error) {
        const stopped = checkExecution(action, current.generation);
        if (!stopped.allowed) return { ok: false, ...stopped };
        throw error;
      } finally {
        activeExecutions.delete(current);
      }
    });
  }

  function beforeAction(action, args = {}) {
    const generation = stopGeneration;
    return { ...admitAction(action, args), recheck: () => checkExecution(action, generation) };
  }

  function admitAction(action, args = {}) {
    const execution = checkExecution(action);
    if (!execution.allowed) return execution;
    const normalizedAction = String(action || '').trim();

    // Cancelling pending authorization cannot remove connected accounts and
    // must not exhaust (or be blocked by) the account-removal quota. Permission
    // policy/confirmation and the kill switch still apply independently.
    if (normalizedAction === 'disconnect_email_account' && args?.cancelPendingOnly === true) {
      return { allowed: true, status: 'allowed', risk: classifyActionRisk(normalizedAction) };
    }
    // Turning the kill switch on is the emergency stop and turning it off needs
    // the user at the dashboard, so neither spends nor hits a quota. Permission
    // changes that only tighten are exempt too, so a revocation is never cut off.
    if (normalizedAction === 'set_kill_switch' || (normalizedAction === 'set_action_permission' && onlyTightensPermissions(args))) {
      return { allowed: true, status: 'allowed', risk: classifyActionRisk(normalizedAction) };
    }
    const cap = normalizedCaps.get(normalizedAction);
    if (!cap) {
      return {
        allowed: true,
        status: 'allowed',
        risk: classifyActionRisk(normalizedAction),
      };
    }

    const bucket = getBucket(normalizedAction);
    const cutoff = now() - cap.windowMs;
    while (bucket.length && bucket[0] <= cutoff) bucket.shift();

    if (bucket.length >= cap.limit) {
      return {
        allowed: false,
        status: 'rate_limited',
        httpStatus: 429,
        risk: classifyActionRisk(normalizedAction),
        message: `${cap.label || normalizedAction} reached the local safety cap. Try again later or restart the local agent if this was intentional.`,
        limit: cap.limit,
        windowMs: cap.windowMs,
      };
    }

    // The staging step of a stage/confirm action performs no external write;
    // only the confirmed call spends quota, so a completed write costs one
    // token instead of two.
    const isStagingCall = STAGED_CONFIRMATION_ACTIONS.has(normalizedAction) && args?.confirmed !== true;
    if (isStagingCall) {
      return {
        allowed: true,
        status: 'allowed',
        risk: classifyActionRisk(normalizedAction),
        remaining: cap.limit - bucket.length,
        limit: cap.limit,
        windowMs: cap.windowMs,
      };
    }

    const consumedAt = now();
    bucket.push(consumedAt);
    return {
      allowed: true,
      status: 'allowed',
      risk: classifyActionRisk(normalizedAction),
      remaining: cap.limit - bucket.length,
      limit: cap.limit,
      windowMs: cap.windowMs,
      // Lets the caller return the token if a later gate (permission policy)
      // rejects the action, so rejected requests do not burn quota.
      refund: () => {
        const index = bucket.lastIndexOf(consumedAt);
        if (index >= 0) bucket.splice(index, 1);
      },
    };
  }

  function status() {
    const killSwitchOn = killSwitch.isActive();
    const localhostOnly = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    const originCount = Array.isArray(allowedOrigins) ? allowedOrigins.length : [...allowedOrigins].length;
    const injectionCoverage = getInjectionGateCoverage();
    const redactionCoverage = getRedactionCoverage();
    const subprocessCoverage = getSubprocessEnvCoverage();
    const signals = [
      {
        id: 'kill-switch',
        label: 'Kill switch',
        state: killSwitchOn ? 'active' : 'off',
        severity: killSwitchOn ? 'critical' : 'ok',
        scoreDelta: killSwitchOn ? -100 : 0,
      },
      {
        id: 'local-agent-bind',
        label: 'Local-only bind',
        state: localhostOnly ? host : `non-local host: ${host}`,
        severity: localhostOnly ? 'ok' : 'critical',
        scoreDelta: localhostOnly ? 0 : -40,
      },
      {
        id: 'origin-allowlist',
        label: 'Origin allowlist',
        state: `${originCount} allowed origins`,
        severity: originCount > 0 ? 'ok' : 'warning',
        scoreDelta: originCount > 0 ? 0 : -10,
      },
      {
        id: 'rate-limits',
        label: 'Action rate limits',
        state: `${normalizedCaps.size} capped actions`,
        severity: normalizedCaps.size > 0 ? 'ok' : 'warning',
        scoreDelta: normalizedCaps.size > 0 ? 0 : -15,
      },
      {
        id: 'injection-gate',
        label: 'Untrusted-content gate',
        state: `${injectionCoverage.actions.length} actions, ${injectionCoverage.patterns.length} patterns`,
        severity: 'ok',
        scoreDelta: 0,
      },
      {
        id: 'log-redaction',
        label: 'Secret redaction',
        state: `${redactionCoverage.length} pattern families`,
        severity: 'ok',
        scoreDelta: 0,
      },
      {
        id: 'subprocess-env',
        label: 'Subprocess environment presets',
        state: `${subprocessCoverage.presets.length} presets`,
        severity: 'ok',
        scoreDelta: 0,
      },
      {
        id: 'openai-key',
        label: 'OpenAI key',
        state: env.OPENAI_API_KEY ? 'configured' : 'not configured',
        severity: env.OPENAI_API_KEY ? 'info' : 'warning',
        scoreDelta: 0,
      },
      {
        id: 'gemini-key',
        label: 'Gemini key',
        state: env.GEMINI_API_KEY || env.API_KEY ? 'configured' : 'not configured',
        severity: env.GEMINI_API_KEY || env.API_KEY ? 'info' : 'warning',
        scoreDelta: 0,
      },
    ];

    const score = clamp(100 + signals.reduce((sum, signal) => sum + Number(signal.scoreDelta || 0), 0), 0, 100);
    return {
      ok: !killSwitchOn && score >= 70,
      score,
      color: score >= 85 ? 'green' : score >= 60 ? 'amber' : 'red',
      killSwitch: killSwitchOn,
      killSwitchState: killSwitch.status(),
      host,
      startedAt,
      rateLimits: [...normalizedCaps.entries()].map(([action, cap]) => ({
        action,
        limit: cap.limit,
        windowMs: cap.windowMs,
        used: getBucket(action).filter(timestamp => timestamp > now() - cap.windowMs).length,
      })),
      signals: signals.map(({ scoreDelta, ...signal }) => signal),
    };
  }

  function publicSummary() {
    const current = status();
    return {
      score: current.score,
      color: current.color,
      killSwitch: current.killSwitch,
      rateLimitedActions: normalizedCaps.size,
      untrustedActions: getInjectionGateCoverage().actions.length,
    };
  }

  function getBucket(action) {
    if (!buckets.has(action)) buckets.set(action, []);
    return buckets.get(action);
  }

  return {
    beforeAction,
    checkExecution,
    runAction,
    assertExecution,
    status,
    publicSummary,
    sanitizeForLog: redact,
  };
}

export function classifyActionRisk(action) {
  const normalizedAction = String(action || '').trim();
  if (HIGH_RISK_ACTIONS.has(normalizedAction)) return 'high';
  if (MEDIUM_RISK_ACTIONS.has(normalizedAction)) return 'medium';
  return 'low';
}

function onlyTightensPermissions(args = {}) {
  const entries = Array.isArray(args?.actions) ? args.actions : [args];
  return entries.length > 0 && entries.every(entry => entry?.policy === 'disabled');
}

function normalizeCaps(rateCaps) {
  const entries = rateCaps instanceof Map ? [...rateCaps.entries()] : Object.entries(rateCaps || {});
  return new Map(entries.map(([action, cap]) => [
    String(action),
    {
      limit: Math.max(1, Number(cap.limit || 1)),
      windowMs: Math.max(1000, Number(cap.windowMs || HOUR_MS)),
      label: String(cap.label || action),
    },
  ]));
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
