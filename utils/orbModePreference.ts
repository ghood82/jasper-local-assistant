export const ORB_MODE_STORAGE_KEY = 'jasper.orbMode';

export const resolveInitialOrbMode = (search: string, storedPreference: string | null) => {
  const params = new URLSearchParams(search);
  const hasUrlOverride = params.has('voice-ui') || params.has('orb');

  if (hasUrlOverride) {
    return params.get('voice-ui') === '1' || params.get('orb') === '1';
  }

  return storedPreference === '1';
};

export const readInitialOrbMode = () => {
  if (typeof window === 'undefined') return false;

  let storedPreference: string | null = null;
  try {
    storedPreference = window.localStorage.getItem(ORB_MODE_STORAGE_KEY);
  } catch {
    // An explicit URL selection still works when browser storage is unavailable.
  }
  return resolveInitialOrbMode(window.location.search, storedPreference);
};

export const persistOrbMode = (enabled: boolean) => {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(ORB_MODE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Preference persistence is best-effort; the current session still updates.
  }
};

// This preference affects graphics only; it grants no camera or audio access.
export const SIMPLIFIED_ORB_STORAGE_KEY = 'jasper.simplifiedOrb';
export const readSimplifiedOrb = () => {
  try { return window.localStorage.getItem(SIMPLIFIED_ORB_STORAGE_KEY) === '1'; }
  catch { return false; }
};
export const persistSimplifiedOrb = (enabled: boolean) => {
  try { window.localStorage.setItem(SIMPLIFIED_ORB_STORAGE_KEY, enabled ? '1' : '0'); }
  catch { /* A storage refusal must not prevent switching the current view. */ }
};
