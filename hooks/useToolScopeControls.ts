import { useCallback, useEffect, useMemo, useState } from 'react';
import { RISK_GROUPS } from '../components/AdminControlsPanel';
import { notify, useOwnedConfirmation } from '../components/Notifications';
import { executeLocalAgentAction } from '../utils/computerAgent';
import {
  TOOL_SCOPE_EFFECTS,
  TOOL_SCOPE_GROUP_IDS,
  TOOL_SCOPE_PRESETS,
  activeToolScope,
  planToolScope,
  readPermissionSnapshot,
  type PermissionSnapshot,
} from '../utils/toolScope';

export interface ToolScopeControl {
  id: string;
  active: boolean;
  onClick: () => Promise<void>;
}

export interface ToolScopeState {
  controls: ToolScopeControl[];
  /** True once the live permissions are known; then no active control means they match no tile. */
  ready: boolean;
}

const TILE_NAMES: Record<string, string> = {
  'local-plus-connectors': 'Local + connectors',
  'local-only-tools': 'Local tools only',
  'connectors-only': 'Connectors only',
};

const scopeGroups = RISK_GROUPS.filter(group => TOOL_SCOPE_GROUP_IDS.includes(group.id));

/**
 * Live controls for the Tools page tiles. Returns no controls when the saved
 * permissions can't be read, so the tiles show a note instead of guessing.
 */
export function useToolScopeControls(enabled: boolean): ToolScopeState {
  const { confirm } = useOwnedConfirmation(enabled);
  const [snapshot, setSnapshot] = useState<PermissionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setSnapshot(readPermissionSnapshot(await executeLocalAgentAction('list_connectors', {}, 15000)));
    } catch {
      setSnapshot(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const apply = useCallback(async (presetId: string) => {
    if (!snapshot || snapshot.unknown) return;
    const plan = planToolScope(presetId, scopeGroups, snapshot.policyFor);
    if (!plan.changes.length) return;
    const lines = [
      ...plan.turnsOn.map(id => TOOL_SCOPE_EFFECTS[id].on),
      ...plan.turnsOff.map(id => TOOL_SCOPE_EFFECTS[id].off),
      'You can fine-tune both in Settings › Privacy & permissions › Admin Controls.',
    ];
    const approved = await confirm({
      title: `Switch to ${TILE_NAMES[presetId] || presetId}?`,
      message: lines.join(' '),
      confirmLabel: 'Switch',
      tone: plan.turnsOn.length ? 'danger' : undefined,
    });
    if (!approved) return;
    try {
      await executeLocalAgentAction('set_action_permission', {
        actions: plan.changes,
        reason: `Mac control set to ${TILE_NAMES[presetId] || presetId}`,
        updatedBy: 'local-admin',
      }, 12000, { dashboard: true });
      notify({ kind: 'success', message: `Switched to ${TILE_NAMES[presetId] || presetId}.` });
    } catch (error: any) {
      // Say why: turning a permission on needs Mac authentication from the
      // packaged app, and that refusal should read as one.
      notify({ kind: 'error', title: "Couldn't switch", message: error?.message || 'The local agent did not accept the change.' });
    } finally {
      await refresh();
    }
  }, [confirm, refresh, snapshot]);

  return useMemo(() => {
    if (!enabled) return { controls: [], ready: false };
    // While loading, the tiles wait quietly: nothing is selected and picks do nothing yet.
    if (loading) return { controls: Object.keys(TOOL_SCOPE_PRESETS).map(id => ({ id, active: false, onClick: async () => undefined })), ready: false };
    if (!snapshot || snapshot.unknown) return { controls: [], ready: false };
    const live = activeToolScope(scopeGroups, snapshot.policyFor);
    return { controls: Object.keys(TOOL_SCOPE_PRESETS).map(id => ({ id, active: id === live, onClick: () => apply(id) })), ready: true };
  }, [apply, enabled, loading, snapshot]);
}
