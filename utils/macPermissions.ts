import { useEffect, useSyncExternalStore } from 'react';

// Shared state for the guided Microphone, Camera and Screen Recording flow.
// Setup's Mac access step, the Mac permissions panel, and Setup's Test camera
// and Test screen buttons all read and write the same results.
export type MediaPermissionKind = 'microphone' | 'camera' | 'screen';
export type MacPermissionNext = 'done' | 'settings' | 'relaunch';
export type MacPermissionResult = {
  kind: MediaPermissionKind;
  status: string;
  ok: boolean;
  next: MacPermissionNext;
  message: string;
  reset?: boolean;
  openedSettings?: boolean;
};
type MacPermissionBridge = {
  macPermissions: () => Promise<Record<string, string> | null>;
  requestMacPermission: (kind: MediaPermissionKind) => Promise<MacPermissionResult>;
  openMacPermission: (id: string) => Promise<void>;
  relaunch: () => Promise<void>;
};
export type MacPermissionState = {
  checked: boolean;
  statuses: Partial<Record<MediaPermissionKind, string>>;
  results: Partial<Record<MediaPermissionKind, MacPermissionResult>>;
  busy: MediaPermissionKind | '';
};

export const MEDIA_PERMISSIONS: ReadonlyArray<{ kind: MediaPermissionKind; label: string; description: string }> = [
  { kind: 'microphone', label: 'Microphone', description: 'Talk to Jasper.' },
  { kind: 'camera', label: 'Camera', description: 'Preview or inspect the camera when you ask.' },
  { kind: 'screen', label: 'Screen Recording', description: 'Take a snapshot of your screen when you ask.' },
];

export const macPermissionBridge = (): MacPermissionBridge | undefined => {
  const desktop = (window as any).jasperDesktop;
  return desktop?.macPermissions && desktop?.requestMacPermission ? desktop : undefined;
};

let state: MacPermissionState = { checked: false, statuses: {}, results: {}, busy: '' };
// Set once the user asks for Screen Recording in this app session. macOS only
// applies a new screen grant to a fresh process, so a later "granted" reading
// means Jasper should offer Quit & Reopen.
let screenRequested = false;
const listeners = new Set<() => void>();
const publish = (next: Partial<MacPermissionState>) => {
  state = { ...state, ...next };
  listeners.forEach(listener => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const snapshot = () => state;

const relaunchResult = (): MacPermissionResult => ({
  kind: 'screen', status: 'granted', ok: false, next: 'relaunch',
  message: 'Screen Recording is on. Quit and reopen Jasper to finish.',
});

// Electron prefixes main-process errors; keep only the sentence for the user.
const plainMessage = (error: unknown) => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
  : 'macOS could not ask for this permission.';

// Bumped whenever a request finishes, so a status read that started earlier
// cannot overwrite the newer answer.
let generation = 0;
let refreshing: Promise<void> | undefined;
export function refreshMacPermissions(): Promise<void> {
  const bridge = macPermissionBridge();
  if (!bridge) return Promise.resolve();
  const started = generation;
  refreshing ??= bridge.macPermissions().then(value => {
    if (started !== generation) return;
    const statuses: MacPermissionState['statuses'] = {};
    for (const { kind } of MEDIA_PERMISSIONS) if (typeof value?.[kind] === 'string') statuses[kind] = value[kind];
    const results = { ...state.results };
    for (const { kind } of MEDIA_PERMISSIONS) {
      // A row that was waiting on System Settings moves on once macOS agrees.
      if (statuses[kind] === 'granted' && results[kind]?.next === 'settings') {
        if (kind === 'screen') results.screen = relaunchResult();
        else delete results[kind];
      }
    }
    if (screenRequested && statuses.screen === 'granted' && !results.screen?.ok) results.screen = relaunchResult();
    publish({ checked: true, statuses, results });
  }).catch(() => publish({ checked: true, statuses: {} })).finally(() => { refreshing = undefined; });
  return refreshing;
}

// Runs the native request (or the stale-denial reset) for one permission.
// Returns null when there is no desktop bridge, so a browser keeps its own flow.
export async function requestMacAccess(kind: MediaPermissionKind): Promise<MacPermissionResult | null> {
  const bridge = macPermissionBridge();
  if (!bridge) return null;
  if (state.busy) throw new Error('Finish the open macOS request first.');
  publish({ busy: kind });
  let result: MacPermissionResult;
  try {
    result = await bridge.requestMacPermission(kind);
  } catch (error) {
    result = { kind, status: state.statuses[kind] || 'unknown', ok: false, next: 'settings', message: plainMessage(error) };
  }
  if (kind === 'screen' && !result.ok) screenRequested = true;
  generation++;
  publish({ busy: '', results: { ...state.results, [kind]: result }, statuses: { ...state.statuses, [kind]: result.status } });
  void Promise.resolve(refreshing).then(() => refreshMacPermissions());
  return result;
}

export async function openMacPermissionSettings(kind: MediaPermissionKind) {
  await macPermissionBridge()?.openMacPermission(kind);
}

export async function relaunchJasper() {
  await macPermissionBridge()?.relaunch();
}

// Live statuses, refreshed when the window regains focus or becomes visible.
export function useMacPermissions(): MacPermissionState {
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void refreshMacPermissions(); };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
