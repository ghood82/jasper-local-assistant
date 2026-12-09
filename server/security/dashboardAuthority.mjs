import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { requestsKillSwitchOff } from './killSwitchStore.mjs';

export const DASHBOARD_AUTHORITY_HEADER = 'x-jasper-dashboard';
export const DASHBOARD_CAPABILITY_FD_ENV = 'JASPER_DASHBOARD_CAPABILITY_FD';
export const DASHBOARD_CAPABILITY_VITE_ENV = 'VITE_JASPER_DASHBOARD_CAPABILITY';
export const CLIENT_KEY_HEADER = 'x-jasper-client';
export const CLIENT_KEY_VITE_ENV = 'VITE_JASPER_CLIENT_KEY';
// Launchers (desktop/main.cjs and scripts/dev-with-agent.mjs) derive the same
// value, so keep this label and the HMAC in step with them.
const CLIENT_KEY_LABEL = 'jasper-client-key-v1';

// Every request from Jasper's own window carries this key, including model
// tool calls, so it proves where a request came from and nothing more. The
// dashboard key above it still decides what only the user may change.
export function clientKeyFor(dashboardCapability) {
  return createHmac('sha256', String(dashboardCapability)).update(CLIENT_KEY_LABEL).digest('base64url');
}

// Changes that need this launch's dashboard key. Nothing in the JSON arguments
// stands in for it.
const PERMISSION_CHANGE_ACTIONS = new Set(['set_action_permission', 'restore_connector']);
const CAPABILITY_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

// The desktop app or npm run dev generates the key and hands it to this
// process on an inherited pipe, so it is never in this process's environment,
// a file, or a response. Without a launcher key the agent keeps its own random
// key, which only a UI this agent starts receives.
let capability = randomBytes(32).toString('base64url');
let capabilitySource = 'generated';
// Only a launcher that handed over its key on the inherited pipe also gave the
// same key to the window it opened, so only then can every action require it.
let clientKeyRequired = false;

export function requiresLaunchClientKey() {
  return clientKeyRequired;
}

export function setDashboardCapability(value) {
  const next = String(value || '').trim();
  if (!CAPABILITY_PATTERN.test(next)) throw new Error('The dashboard key must be 32-256 URL-safe characters.');
  capability = next;
  capabilitySource = 'launcher';
}

export function readDashboardCapabilityFromLauncher(env = process.env) {
  const fdValue = env[DASHBOARD_CAPABILITY_FD_ENV];
  delete env[DASHBOARD_CAPABILITY_FD_ENV];
  if (fdValue === undefined) return { source: capabilitySource };
  if (!/^[1-9]\d*$/.test(fdValue) || !Number.isSafeInteger(Number(fdValue)) || Number(fdValue) < 3) {
    throw new Error('Invalid dashboard key descriptor. Restart Jasper from its launcher.');
  }
  const fd = Number(fdValue);
  try {
    setDashboardCapability(fs.readFileSync(fd, 'utf8'));
    clientKeyRequired = true;
    return { source: capabilitySource };
  } catch (error) {
    throw new Error(`Could not read the dashboard key from the launcher (${error?.code || 'invalid key'}). Restart Jasper from its launcher.`);
  } finally {
    try { fs.closeSync(fd); } catch {}
  }
}

// A launcher key stays with the launcher's own dashboard; only an agent that
// made its own key gives it to a UI it starts.
export function dashboardCapabilityForManagedUi() {
  return capabilitySource === 'generated' ? { [DASHBOARD_CAPABILITY_VITE_ENV]: capability } : {};
}

function sameSecret(value, secret) {
  const presented = Buffer.from(String(value || ''));
  const expected = Buffer.from(secret);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

function presentsCapability(value) {
  return sameSecret(value, capability);
}

// Refuses a local program that calls the agent directly: it has neither key.
// The dashboard key is accepted too because it is the stronger of the two.
// Like the dashboard key, this does not stop code that can read the window's
// copy, such as the dev server's scripts in npm run dev.
export function requireClientKey(req, action = '', args = {}) {
  if (!clientKeyRequired) return { allowed: true };
  // Stopping Jasper is always safe, so anything may turn the kill switch on.
  if (String(action || '').trim() === 'set_kill_switch' && !requestsKillSwitchOff(args)) return { allowed: true };
  const headers = req?.headers || {};
  if (sameSecret(headers[CLIENT_KEY_HEADER], clientKeyFor(capability)) || presentsCapability(headers[DASHBOARD_AUTHORITY_HEADER])) {
    return { allowed: true, authority: 'client' };
  }
  return {
    allowed: false,
    status: 'client_key_required',
    httpStatus: 403,
    risk: 'high',
    message: 'This request did not come from this launch of Jasper, so the local agent refused it. If you are using Jasper, restart it (the desktop app or npm run dev) so its window and the local agent share a key.',
  };
}

// Refuses other websites (Origin) and model tool calls (they never carry the
// key). It does not stop code running as this user that can drive the
// dashboard or read the dashboard's copy of the key, such as the dev server's
// scripts in npm run dev.
export function isDashboardRequest(req, allowedOrigins) {
  const origin = req?.headers?.origin || '';
  return Boolean(origin)
    && allowedOrigins.has(origin)
    && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(origin)
    && presentsCapability(req.headers[DASHBOARD_AUTHORITY_HEADER]);
}

const RESTART_HINT = 'If you made this change in Jasper, restart Jasper (the desktop app or npm run dev) so the dashboard and the local agent share a key.';

export function requireDashboardAuthority(action, args = {}, { dashboard = false } = {}) {
  if (dashboard === true) return { allowed: true, authority: 'dashboard' };
  const name = String(action || '').trim();
  if (PERMISSION_CHANGE_ACTIONS.has(name)) {
    return {
      allowed: false,
      status: 'permission_change_requires_dashboard',
      httpStatus: 403,
      risk: 'high',
      message: `${name} changes action permissions, so it needs this launch's dashboard key from Jasper Admin Controls or Connections; tool calls never carry it. ${RESTART_HINT}`,
    };
  }
  // Choosing where a part of Jasper sends its prompts is a settings change. A
  // tool call must not point one at another server, or try an address of its own.
  if (name === 'save_model_routes' || (name === 'test_model_route' && args && typeof args === 'object' && (args.route || args.provider || args.baseUrl))) {
    return {
      allowed: false,
      status: 'model_route_change_requires_dashboard',
      httpStatus: 403,
      risk: 'high',
      message: `${name} chooses which AI service receives Jasper's requests, so it needs this launch's dashboard key from Settings > AI Models; tool calls never carry it. ${RESTART_HINT}`,
    };
  }
  if (name === 'set_kill_switch' && requestsKillSwitchOff(args)) {
    return {
      allowed: false,
      status: 'kill_switch_disable_requires_dashboard',
      httpStatus: 403,
      risk: 'high',
      message: `Turning the kill switch off needs this launch's dashboard key from the Jasper dashboard; tool calls never carry it. Jasper can still turn it on. ${RESTART_HINT}`,
    };
  }
  return { allowed: true };
}
