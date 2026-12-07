/**
 * The Settings › Mac control tiles are presets over two real permissions from
 * Settings › Privacy & permissions › Admin Controls: Mac Control (Jasper changing this Mac) and External Writes
 * (Jasper sending or changing things in other accounts).
 *
 * A tile only says which of the two are on. Turning one off sets its actions
 * to Off; turning one on restores its secure defaults. A permission that is
 * already on keeps the finer choices made in Admin Controls.
 */

export type ScopePolicy = 'disabled' | 'askEveryTime' | 'allowWhenUserInitiated';

export interface ScopeGroup {
  id: string;
  label: string;
  actions: string[];
  defaultPolicies: Record<string, ScopePolicy>;
}

export const MAC_CONTROL_GROUP = 'mac-control';
export const EXTERNAL_WRITES_GROUP = 'external-writes';

/** Which permission groups each Tools tile turns on. Groups not listed are turned off. */
export const TOOL_SCOPE_PRESETS: Record<string, string[]> = {
  'local-plus-connectors': [MAC_CONTROL_GROUP, EXTERNAL_WRITES_GROUP],
  'local-only-tools': [MAC_CONTROL_GROUP],
  'connectors-only': [EXTERNAL_WRITES_GROUP],
};

export const TOOL_SCOPE_GROUP_IDS = [MAC_CONTROL_GROUP, EXTERNAL_WRITES_GROUP];

/** What each group does, in words for the confirmation. */
export const TOOL_SCOPE_EFFECTS: Record<string, { on: string; off: string }> = {
  [MAC_CONTROL_GROUP]: {
    on: 'Mac Control turns on: Jasper can change volume, apps, windows, typing, and settings when you ask.',
    off: "Mac Control turns off: Jasper won't change anything on this Mac.",
  },
  [EXTERNAL_WRITES_GROUP]: {
    on: 'External Writes turns on, asking every time: Jasper can send messages, write calendar events, and update Wave after you approve.',
    off: "External Writes turns off: Jasper won't send messages, write calendar events, or update other accounts.",
  },
};

export type PolicyLookup = (action: string) => ScopePolicy | undefined;

export interface PermissionSnapshot {
  /** True when the saved permissions could not be read; nothing may be changed then. */
  unknown: boolean;
  policyFor: PolicyLookup;
}

/**
 * Reads the `list_connectors` reply the same way Admin Controls does. Saved
 * permissions that are unreadable never fall back to defaults, since they may
 * hold revocations.
 */
export function readPermissionSnapshot(result: any): PermissionSnapshot {
  const unreadableFiles = Array.isArray(result?.unreadableFiles) ? result.unreadableFiles : [];
  const connectors = Array.isArray(result?.connectors) ? result.connectors : [];
  const unknown = !result
    || result.policies === null
    || unreadableFiles.length > 0
    || connectors.some((connector: any) => connector?.permissionsUnreadable);
  const saved: Record<string, { policy?: ScopePolicy }> = result?.policies || {};
  const fromConnectors: Record<string, ScopePolicy> = {};
  for (const connector of connectors) {
    for (const [action, policy] of Object.entries(connector?.actionPolicies || {})) {
      fromConnectors[action] = policy as ScopePolicy;
    }
  }
  return { unknown, policyFor: action => saved[action]?.policy || fromConnectors[action] };
}

function policyOf(group: ScopeGroup, action: string, lookup: PolicyLookup): ScopePolicy {
  return lookup(action) || group.defaultPolicies[action] || 'allowWhenUserInitiated';
}

/** A group is on unless every one of its actions is Off. */
export function isGroupOn(group: ScopeGroup, lookup: PolicyLookup): boolean {
  return group.actions.some(action => policyOf(group, action, lookup) !== 'disabled');
}

/** The tile matching the live permissions, or '' when none does. */
export function activeToolScope(groups: ScopeGroup[], lookup: PolicyLookup): string {
  const on = new Set(groups.filter(group => isGroupOn(group, lookup)).map(group => group.id));
  for (const [presetId, wanted] of Object.entries(TOOL_SCOPE_PRESETS)) {
    if (TOOL_SCOPE_GROUP_IDS.every(id => on.has(id) === wanted.includes(id))) return presetId;
  }
  return '';
}

export interface ToolScopePlan {
  changes: { action: string; policy: ScopePolicy }[];
  turnsOn: string[];
  turnsOff: string[];
}

/** The permission changes a tile makes from the live permissions. */
export function planToolScope(presetId: string, groups: ScopeGroup[], lookup: PolicyLookup): ToolScopePlan {
  const wanted = TOOL_SCOPE_PRESETS[presetId];
  const plan: ToolScopePlan = { changes: [], turnsOn: [], turnsOff: [] };
  if (!wanted) return plan;
  for (const group of groups) {
    if (!TOOL_SCOPE_GROUP_IDS.includes(group.id)) continue;
    const shouldBeOn = wanted.includes(group.id);
    if (isGroupOn(group, lookup) === shouldBeOn) continue;
    (shouldBeOn ? plan.turnsOn : plan.turnsOff).push(group.id);
    for (const action of group.actions) {
      plan.changes.push({ action, policy: shouldBeOn ? group.defaultPolicies[action] || 'askEveryTime' : 'disabled' });
    }
  }
  return plan;
}
