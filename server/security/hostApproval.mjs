import { AsyncLocalStorage } from 'node:async_hooks';
import { requestsKillSwitchOff } from './killSwitchStore.mjs';
const approvals = new AsyncLocalStorage();
export const withHostApproval = (action, args, perform) => approvals.run(JSON.stringify({ action, args }), perform);
export const hasHostApproval = (action, args) => approvals.getStore() === JSON.stringify({ action, args });

const ORDINARY_APPS = new Set([
  'calendar', 'calculator', 'chrome', 'google chrome', 'discord', 'facetime', 'finder',
  'mail', 'maps', 'messages', 'microsoft teams', 'music', 'notes', 'photos', 'safari',
  'settings', 'system settings', 'slack', 'spotify', 'teams', 'wave', 'zoom', 'zoom.us',
]);
const KEYBOARD_EXECUTION = new Set(['type_text', 'press_keys', 'open_path', 'minimize_window', 'fullscreen_window', 'close_window', 'show_desktop']);
const ordinaryApp = args => ORDINARY_APPS.has(String(args.appName || args.name || '').trim().toLowerCase());

const SCRIPT_EXECUTION = new Set([
  'terminal_command', 'run_shortcut', 'set_thermostat_temperature', 'wave_start_recording',
  'codex_code_project', 'claude_code_project', 'browser_validate_code_project', 'run_workflow', 'start_workflow',
  'heal_jasper_failure', 'start_design_agent', 'start_jasper_ui',
  'restart_jasper_ui', 'code_sentinel_check', 'start_code_sentinel_monitor',
]);

export function hostApprovalUnavailable() {
  return {
    ok: false,
    status: 'host_approval_unavailable',
    message: 'This action needs native Mac authentication. Open a signed, packaged Jasper desktop app with its bundled authentication helper. Browser/development builds, missing helpers and unsupported Macs cannot authorize it. Your Mac handles its password; Jasper never collects it. Nothing was executed. A dashboard key or confirmed:true is not approval.',
  };
}

export function requiresHostApproval(action, args = {}) {
  if (action === 'restore_connector' || (action === 'set_kill_switch' && requestsKillSwitchOff(args))) return true;
  if (action === 'start_gesture_control') return String(args.mode || 'in_app').trim() === 'native';
  if (action === 'start_workflow' && args.workflow === 'workflow_template') return false;
  if (SCRIPT_EXECUTION.has(action)) return true;
  if (action === 'open_app') return !ordinaryApp(args);
  if (action === 'mac_control') {
    const command = String(args.command || args.action || '').trim().toLowerCase();
    return KEYBOARD_EXECUTION.has(command) || (['focus_app', 'quit_app'].includes(command) && !ordinaryApp(args));
  }
  return false;
}
