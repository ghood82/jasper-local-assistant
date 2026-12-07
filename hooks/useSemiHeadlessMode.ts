import { useCallback, useEffect, useState } from 'react';

export const SEMI_HEADLESS_STORAGE_KEY = 'jasper.semiHeadlessMode.v2';
export const AIR_GLASS_STORAGE_KEY = 'jasper.airGlassVisible.v2';

const readFlag = (key: string, fallback: boolean) => {
  if (typeof window === 'undefined') return fallback;
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === null) return fallback;
    return stored === 'true';
  } catch {
    return fallback;
  }
};

const writeFlag = (key: string, value: boolean) => {
  try {
    window.localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // Preference persistence is best-effort.
  }
};

const isEditableTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === 'INPUT'
    || target.tagName === 'TEXTAREA'
    || target.tagName === 'SELECT'
    || target.isContentEditable;
};

type RequestedDashboardView = 'memory' | null;

type Store = {
  isSemiHeadless: boolean;
  isGlassVisible: boolean;
  requestedDashboardView: RequestedDashboardView;
  requestSeq: number;
};

const listeners = new Set<() => void>();
let subscriberCount = 0;
let store: Store = {
  isSemiHeadless: false,
  isGlassVisible: false,
  requestedDashboardView: null,
  requestSeq: 0,
};
let hydrated = false;

const hydrate = () => {
  if (hydrated || typeof window === 'undefined') return;
  const enabled = Boolean((import.meta as any).env?.JASPER_BAREHANDS_EVALUATION)
    || (window as any).__JASPER_RUNTIME_CONFIG__?.barehandsEvaluation === true;
  store = {
    ...store,
    isSemiHeadless: enabled && readFlag(SEMI_HEADLESS_STORAGE_KEY, false),
    isGlassVisible: enabled && readFlag(AIR_GLASS_STORAGE_KEY, true),
  };
  hydrated = true;
  syncDocumentClasses();
};

const syncDocumentClasses = () => {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const runtime = (window as any).__JASPER_RUNTIME_CONFIG__ || {};
  const desktop = Boolean(runtime.packaged || /Electron/i.test(navigator.userAgent || ''));
  root.classList.toggle('jasper-semi-headless', store.isSemiHeadless);
  root.classList.toggle('jasper-overlay-shell', desktop && runtime.barehandsEvaluation === true);
};

const emit = () => {
  syncDocumentClasses();
  listeners.forEach(listener => listener());
};

const setSemiHeadlessValue = (next: boolean) => {
  hydrate();
  const enabled = Boolean((import.meta as any).env?.JASPER_BAREHANDS_EVALUATION)
    || (window as any).__JASPER_RUNTIME_CONFIG__?.barehandsEvaluation === true;
  if (next && !enabled) return;
  store = {
    ...store,
    isSemiHeadless: next,
    isGlassVisible: next ? true : store.isGlassVisible,
  };
  writeFlag(SEMI_HEADLESS_STORAGE_KEY, next);
  if (next) writeFlag(AIR_GLASS_STORAGE_KEY, true);
  emit();
};

const setGlassVisibleValue = (next: boolean) => {
  hydrate();
  store = { ...store, isGlassVisible: next };
  writeFlag(AIR_GLASS_STORAGE_KEY, next);
  emit();
};

const openMemoryValue = () => {
  hydrate();
  store = {
    ...store,
    isSemiHeadless: false,
    requestedDashboardView: 'memory',
    requestSeq: store.requestSeq + 1,
  };
  writeFlag(SEMI_HEADLESS_STORAGE_KEY, false);
  emit();
};

let lastToggleAt = 0;

const toggleSemiHeadlessValue = () => {
  const now = Date.now();
  if (now - lastToggleAt < 100) return;
  lastToggleAt = now;
  setSemiHeadlessValue(!store.isSemiHeadless);
};

let unsubscribeDesktopToggle = () => {};

const subscribeDesktopToggle = () => {
  const desktop = (window as Window & {
    jasperDesktop?: { onToggleDashboard?: (callback: () => void) => () => void };
  }).jasperDesktop;
  if (typeof desktop?.onToggleDashboard !== 'function') return;
  unsubscribeDesktopToggle();
  unsubscribeDesktopToggle = desktop.onToggleDashboard(() => {
    toggleSemiHeadlessValue();
  });
};

const onKeyDown = (event: KeyboardEvent) => {
  if (!(event.metaKey || event.ctrlKey) || isEditableTarget(event.target)) return;

  if (event.code === 'Backslash' || event.key === '\\') {
    event.preventDefault();
    toggleSemiHeadlessValue();
    return;
  }

  if (event.shiftKey && (event.key === 'G' || event.key === 'g' || event.code === 'KeyG')) {
    event.preventDefault();
    setGlassVisibleValue(!store.isGlassVisible);
  }
};

export function useSemiHeadlessMode() {
  hydrate();
  const [, setTick] = useState(0);

  useEffect(() => {
    const listener = () => setTick(value => value + 1);
    listeners.add(listener);
    subscriberCount += 1;
    if (subscriberCount === 1 && typeof window !== 'undefined') {
      window.addEventListener('keydown', onKeyDown);
      subscribeDesktopToggle();
      syncDocumentClasses();
    }
    return () => {
      listeners.delete(listener);
      subscriberCount -= 1;
      if (subscriberCount === 0 && typeof window !== 'undefined') {
        window.removeEventListener('keydown', onKeyDown);
        unsubscribeDesktopToggle();
        unsubscribeDesktopToggle = () => {};
        document.documentElement.classList.remove('jasper-semi-headless');
      }
    };
  }, []);

  const setSemiHeadless = useCallback((next: boolean) => {
    setSemiHeadlessValue(next);
  }, []);

  const setGlassVisible = useCallback((next: boolean) => {
    setGlassVisibleValue(next);
  }, []);

  const toggleSemiHeadless = useCallback(() => {
    toggleSemiHeadlessValue();
  }, []);

  const toggleGlass = useCallback(() => {
    setGlassVisibleValue(!store.isGlassVisible);
  }, []);

  const consumeDashboardRequest = useCallback((sequence: number) => {
    if (store.requestSeq !== sequence || !store.requestedDashboardView) return;
    store = { ...store, requestedDashboardView: null };
    emit();
  }, []);

  const openMemory = useCallback(() => {
    openMemoryValue();
  }, []);

  return {
    isSemiHeadless: store.isSemiHeadless,
    isGlassVisible: store.isGlassVisible,
    consumeDashboardRequest,
    requestedDashboardView: store.requestedDashboardView,
    requestSeq: store.requestSeq,
    setSemiHeadless,
    setGlassVisible,
    toggleSemiHeadless,
    toggleGlass,
    openMemory,
  };
}
