// Things Jasper needs to know about the person using it. They are kept in this
// browser profile on this Mac and are never baked into the app.

export const USER_ADDRESS_STORAGE_KEY = 'jasper.userAddress';
export const WEATHER_LOCATION_STORAGE_KEY = 'jasper.weatherLocation';
export const PERSONAL_SETTINGS_CHANGED_EVENT = 'jasper:personal-settings-changed';

const MAX_ADDRESS_LENGTH = 40;
const MAX_LOCATION_LENGTH = 80;

const readStored = (key: string) => {
  if (typeof window === 'undefined') return '';
  try { return window.localStorage.getItem(key) || ''; } catch { return ''; }
};

const writeStored = (key: string, value: string) => {
  if (typeof window === 'undefined') return;
  try {
    if (value) window.localStorage.setItem(key, value); else window.localStorage.removeItem(key);
  } catch {
    // The setting lasts for this session only when browser storage is unavailable.
  }
  try { window.dispatchEvent(new Event(PERSONAL_SETTINGS_CHANGED_EVENT)); } catch { /* no listeners to tell */ }
};

// The name goes into spoken lines and the model's instructions, so it is kept
// to the characters a name or title uses.
export const cleanUserAddress = (value: unknown) => String(value ?? '')
  .replace(/[^\p{L}\p{M}\p{N} .'’-]/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, MAX_ADDRESS_LENGTH)
  .trim();

export const cleanWeatherLocation = (value: unknown) => String(value ?? '')
  .replace(/[^\p{L}\p{M}\p{N} .,'’-]/gu, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, MAX_LOCATION_LENGTH)
  .trim();

// What Jasper calls the user, or '' when they have not chosen anything.
export const readUserAddress = () => cleanUserAddress(readStored(USER_ADDRESS_STORAGE_KEY));
export const writeUserAddress = (value: string) => writeStored(USER_ADDRESS_STORAGE_KEY, cleanUserAddress(value));

export const readWeatherLocation = () => cleanWeatherLocation(readStored(WEATHER_LOCATION_STORAGE_KEY));
export const writeWeatherLocation = (value: string) => writeStored(WEATHER_LOCATION_STORAGE_KEY, cleanWeatherLocation(value));

// Jasper's built-in lines are written with "Sir". This swaps in the user's own
// choice, or drops the address when they have none: "Yes, Sir." -> "Yes."
export const applyUserAddress = (text: string, address = readUserAddress()) => String(text ?? '')
  .replace(/,\s*(?:Sir|Chief)\b/g, address ? `, ${address}` : '');

export const greetUser = (greeting: string, address = readUserAddress()) => (address ? `${greeting}, ${address}.` : `${greeting}.`);

// Added after Jasper's standing instructions, which use "Sir" throughout.
export const userAddressInstruction = (address = readUserAddress()) => (address
  ? `## HOW TO ADDRESS THE USER
The user asked to be called "${address}". Wherever these instructions say "Sir" or "Chief", use "${address}" instead, just as sparingly. Never call them Sir or Chief unless that is the name given here.`
  : `## HOW TO ADDRESS THE USER
The user has not chosen what to be called. Do not call them Sir, Chief, or any other title or name. Wherever these instructions or examples use "Sir" or "Chief", leave the address out: say "Yes." instead of "Yes, Sir."`);

export const systemTimeZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; }
};
