// Jasper's own settings (setup progress, voice choice, layout) live in the
// browser. A browser can forget its site data when the window closes, which
// sent people through setup again on every start. This keeps a copy with
// Jasper's helper: restoreUiSettings() puts it back before the app starts, and
// every later change is saved as it happens.
//
// The browser's value wins when it has one; the helper's copy only fills in
// what the browser is missing.
import { LOCAL_AGENT_URL, dashboardAuthorityHeaders } from './computerAgent';

// Keep in step with server/uiSettingsStore.mjs.
const KEY_PATTERN = /^(?:jasper[-_.:]|jarvis_|nwm\.)[A-Za-z0-9._:-]{1,80}$/;
const SKIPPED_KEYS = new Set(['jasper-diagnostics-log', 'nwm.graph.v1', 'jasper-active-voice-session-lock']);
const MAX_VALUE_CHARS = 200_000;

const RESTORE_WAIT_MS = 1500;
const RESTORE_TRY_GAP_MS = 300;
const FETCH_TIMEOUT_MS = 1200;
const LATE_RESTORE_TRIES = 12;
const SAVE_DELAY_MS = 400;
const RETRY_DELAY_MS = 5000;
const MAX_FAILED_SAVES = 5;
const KEEPALIVE_BODY_LIMIT = 60_000;

export const isUiSettingKey = (key: unknown): key is string =>
  typeof key === 'string' && KEY_PATTERN.test(key) && !SKIPPED_KEYS.has(key);

type Saved = Record<string, string>;

const pendingSet = new Map<string, string>();
const pendingRemove = new Set<string>();
let saveTimer = 0;
let failedSaves = 0;
let saving = false;
let quiet = false; // true while this module itself writes to storage

function queue(key: string, value: string | null) {
  if (quiet || !isUiSettingKey(key)) return;
  if (value === null) { pendingSet.delete(key); pendingRemove.add(key); }
  else if (value.length <= MAX_VALUE_CHARS) { pendingRemove.delete(key); pendingSet.set(key, value); }
  else return;
  failedSaves = 0;
  scheduleSave(SAVE_DELAY_MS);
}

function scheduleSave(delay: number) {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => { void save(); }, delay);
}

async function save(leaving = false) {
  if (saving || (!pendingSet.size && !pendingRemove.size)) return;
  window.clearTimeout(saveTimer);
  const set = Object.fromEntries(pendingSet);
  const remove = [...pendingRemove];
  pendingSet.clear();
  pendingRemove.clear();
  saving = true;
  try {
    const body = JSON.stringify({ set, remove });
    const response = await fetch(`${LOCAL_AGENT_URL}/ui-settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await dashboardAuthorityHeaders()) },
      body,
      keepalive: leaving && body.length <= KEEPALIVE_BODY_LIMIT,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    failedSaves = 0;
  } catch {
    // Keep what was not changed again in the meantime, and try later.
    for (const [key, value] of Object.entries(set)) if (!pendingSet.has(key) && !pendingRemove.has(key)) pendingSet.set(key, value);
    for (const key of remove) if (!pendingSet.has(key)) pendingRemove.add(key);
    failedSaves += 1;
  } finally {
    saving = false;
  }
  if ((pendingSet.size || pendingRemove.size) && failedSaves < MAX_FAILED_SAVES) scheduleSave(failedSaves ? RETRY_DELAY_MS : SAVE_DELAY_MS);
}

// Stands in for localStorage when the browser refuses to store anything at all.
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() { return items.size; },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => (items.has(String(key)) ? items.get(String(key))! : null),
    setItem(key: string, value: string) { items.set(String(key), String(value)); queue(String(key), String(value)); },
    removeItem(key: string) { if (items.delete(String(key))) queue(String(key), null); },
    clear() { for (const key of [...items.keys()]) { items.delete(key); queue(key, null); } },
  } as Storage;
}

function usableStorage(): { storage: Storage; real: boolean } {
  try {
    const storage = window.localStorage;
    storage.getItem('jasper.orbMode');
    return { storage, real: true };
  } catch {
    const storage = memoryStorage();
    try { Object.defineProperty(window, 'localStorage', { configurable: true, value: storage }); } catch { /* the app falls back to its defaults */ }
    return { storage, real: false };
  }
}

// Saves every change made to the real localStorage from now on: by this page
// (setItem and friends) and by other pages that share it, such as the Work Brain.
function watch(storage: Storage) {
  const proto = Storage.prototype;
  const { setItem, removeItem, clear } = proto;
  proto.setItem = function (this: Storage, key: string, value: string) {
    setItem.call(this, key, value);
    if (this === storage) queue(String(key), String(value));
  };
  proto.removeItem = function (this: Storage, key: string) {
    removeItem.call(this, key);
    if (this === storage) queue(String(key), null);
  };
  proto.clear = function (this: Storage) {
    const keys = this === storage ? Object.keys(storage) : [];
    clear.call(this);
    for (const key of keys) queue(key, null);
  };
  window.addEventListener('storage', event => {
    if (event.storageArea === storage && event.key !== null) queue(event.key, event.newValue);
  });
}

// A helper that answers "no" (an older helper, or one that does not accept this
// page) will not change its mind, so that is not worth waiting or retrying for.
class Refused extends Error {}

async function fetchSaved(headers: Record<string, string>): Promise<Saved> {
  // A helper that accepts the request but never answers must not keep the app from starting.
  const response = await fetch(`${LOCAL_AGENT_URL}/ui-settings`, { headers, cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (response.status >= 400 && response.status < 500) throw new Refused(`HTTP ${response.status}`);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  const values = body && typeof body.values === 'object' && body.values ? body.values : {};
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => isUiSettingKey(key) && typeof value === 'string')) as Saved;
}

// Fills in what the browser is missing, then saves what Jasper's copy is missing.
function reconcile(storage: Storage, saved: Saved): Set<string> {
  const restored = new Set<string>();
  quiet = true;
  try {
    for (const [key, value] of Object.entries(saved)) {
      try {
        if (storage.getItem(key) !== null) continue;
        storage.setItem(key, value);
        restored.add(key);
      } catch { /* storage is full or refused this one */ }
    }
  } finally {
    quiet = false;
  }
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!isUiSettingKey(key)) continue;
    const value = storage.getItem(key);
    if (value !== null && saved[key] !== value) queue(key, value);
  }
  return restored;
}

// The app can already be mounted when the helper first becomes reachable.
let lateRestoredKeys = new Set<string>();
const restoreListeners = new Set<() => void>();

export function watchRestoredUiSetting(key: string, reread: () => void): () => void {
  const refresh = () => { if (lateRestoredKeys.has(key)) reread(); };
  restoreListeners.add(refresh);
  refresh(); // Also cover a restore between rendering and subscribing.
  return () => { restoreListeners.delete(refresh); };
}

const pause = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));

let started = false;

// Call once, before the app renders. It never throws, and without a helper to
// talk to (no dashboard key) it does nothing.
export async function restoreUiSettings(): Promise<void> {
  if (typeof window === 'undefined' || started) return;
  started = true;
  let headers: Record<string, string> = {};
  try { headers = await dashboardAuthorityHeaders(); } catch { headers = {}; }
  if (!headers['X-Jasper-Dashboard']) return;

  const { storage, real } = usableStorage();
  // In a browser the helper may still be starting, so give it a moment. The
  // desktop app keeps its own storage and starts its own helper: never hold it up.
  const deadline = Date.now() + ((window as any).jasperDesktop ? 0 : RESTORE_WAIT_MS);
  let saved: Saved | null = null;
  while (!saved) {
    try { saved = await fetchSaved(headers); }
    catch (error) {
      if (error instanceof Refused) return;
      if (Date.now() + RESTORE_TRY_GAP_MS >= deadline) break;
      await pause(RESTORE_TRY_GAP_MS);
    }
  }

  if (real) watch(storage);
  window.addEventListener('pagehide', () => { void save(true); });
  if (saved) { reconcile(storage, saved); return; }

  // The helper was not answering yet. Let the app start, and catch up when it does.
  void (async () => {
    for (let attempt = 0; attempt < LATE_RESTORE_TRIES; attempt += 1) {
      await pause(RETRY_DELAY_MS);
      try {
        lateRestoredKeys = reconcile(storage, await fetchSaved(headers));
        for (const refresh of restoreListeners) refresh();
        return;
      }
      catch (error) { if (error instanceof Refused) return; }
    }
  })();
}
