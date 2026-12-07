// Jasper's screen settings: setup progress, voice choice, layout and the like.
// The dashboard keeps them in the browser, but a browser can forget its site
// data when the window closes (a privacy setting, a managed profile). This keeps
// a copy with Jasper, so the dashboard can put them back at the next start.
// Nothing here is a secret: keys and tokens are stored elsewhere (the Keychain).
import fs from 'node:fs/promises';

export const UI_SETTINGS_FILE = 'ui-settings.json';

// Only Jasper's own setting names, and the Work Brain's ("nwm.").
const KEY_PATTERN = /^(?:jasper[-_.:]|jarvis_|nwm\.)[A-Za-z0-9._:-]{1,80}$/;
// Not settings: a rolling log, the Work Brain's offline copy of a whole map, and
// the marker a live voice session refreshes every few seconds.
const SKIPPED_KEYS = new Set(['jasper-diagnostics-log', 'nwm.graph.v1', 'jasper-active-voice-session-lock']);
export const UI_SETTINGS_LIMITS = Object.freeze({ keys: 200, valueChars: 200_000, totalChars: 2_000_000 });

export function isUiSettingKey(key) {
  return typeof key === 'string' && KEY_PATTERN.test(key) && !SKIPPED_KEYS.has(key);
}

function cleanValues(source) {
  const values = {};
  if (!source || typeof source !== 'object' || Array.isArray(source)) return values;
  for (const [key, value] of Object.entries(source)) {
    if (isUiSettingKey(key) && typeof value === 'string' && value.length <= UI_SETTINGS_LIMITS.valueChars) values[key] = value;
  }
  return values;
}

export function createUiSettingsStore({ filePath, writeFile }) {
  let queue = Promise.resolve();

  // Read from the file every time: it is small, and a data reset can remove it
  // while Jasper is running.
  async function load() {
    try {
      return cleanValues(JSON.parse(await fs.readFile(filePath, 'utf8'))?.values);
    } catch (error) {
      // A missing or unreadable file means nothing is saved yet. It is replaced
      // by the next save.
      return {};
    }
  }

  const read = load;

  // Saves the given settings and forgets the removed ones. A setting that does
  // not fit (wrong name, too long, no room left) is skipped, never an error:
  // the dashboard keeps working from its own copy.
  function apply({ set, remove } = {}) {
    const run = async () => {
      const next = await load();
      const skipped = [];
      let changed = false;
      for (const key of Array.isArray(remove) ? remove.slice(0, UI_SETTINGS_LIMITS.keys) : []) {
        if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(next, key)) { delete next[key]; changed = true; }
      }
      const entries = set && typeof set === 'object' && !Array.isArray(set) ? Object.entries(set).slice(0, UI_SETTINGS_LIMITS.keys) : [];
      let total = Object.values(next).reduce((sum, value) => sum + value.length, 0);
      for (const [key, value] of entries) {
        const had = Object.prototype.hasOwnProperty.call(next, key);
        const fits = isUiSettingKey(key) && typeof value === 'string' && value.length <= UI_SETTINGS_LIMITS.valueChars
          && (had || Object.keys(next).length < UI_SETTINGS_LIMITS.keys)
          && total - (had ? next[key].length : 0) + value.length <= UI_SETTINGS_LIMITS.totalChars;
        if (!fits) { skipped.push(String(key).slice(0, 80)); continue; }
        if (had && next[key] === value) continue;
        total += value.length - (had ? next[key].length : 0);
        next[key] = value;
        changed = true;
      }
      if (changed) {
        await writeFile(filePath, `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), values: next }, null, 2)}\n`, { mode: 0o600 });
      }
      return { saved: Object.keys(next).length, changed, skipped };
    };
    const result = queue.then(run, run);
    queue = result.catch(() => undefined);
    return result;
  }

  return { read, apply };
}
