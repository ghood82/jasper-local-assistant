// Voice-first Mac control.
//
// Every command is a small, typed recipe that turns validated arguments into
// one or more `execFile` steps (never a shell string). User-provided text only
// reaches AppleScript through escapeAppleScriptString, and file paths are
// confined to the user's home folder. Commands that are hard to undo (power,
// logout, emptying the Trash) return `confirmation_required` until the caller
// repeats the request with `confirmed: true`, which is how the voice model asks
// "Are you sure?" before acting.

import os from 'node:os';
import path from 'node:path';
import { escapeAppleScriptString } from '../appleScriptStrings.mjs';

const MAX_TYPED_TEXT = 2000;
const MAX_SPOKEN_TEXT = 1000;
const MAX_SEARCH_RESULTS = 20;

const osa = (script) => ({ file: 'osascript', args: ['-e', script] });
// Block form so multi-line bodies (repeat loops) are valid AppleScript.
const sysEvents = (body) => osa(`tell application "System Events"\n${body}\nend tell`);
// Parenthesized because multi-line text becomes `"a" & return & "b"`, which
// must be one expression for keystroke/display notification.
const str = (value) => `("${escapeAppleScriptString(value)}")`;
// App names must stay literal so AppleScript can load that app's terms
// ("next track", "playpause"). requireAppName already refuses newlines.
const lit = (value) => `"${escapeAppleScriptString(value)}"`;

// Mac virtual key codes for keys that `keystroke` cannot express.
const KEY_CODES = {
  return: 36, enter: 76, tab: 48, space: 49, delete: 51, backspace: 51, forwarddelete: 117,
  escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126,
  home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100,
  f9: 101, f10: 109, f11: 103, f12: 111,
};

const MODIFIERS = {
  cmd: 'command down', command: 'command down', '⌘': 'command down',
  shift: 'shift down', '⇧': 'shift down',
  opt: 'option down', option: 'option down', alt: 'option down', '⌥': 'option down',
  ctrl: 'control down', control: 'control down', '⌃': 'control down',
  fn: 'function down',
};

// System Settings panes reachable by URL. Keys are what people say.
const SETTINGS_PANES = {
  'full disk access': 'com.apple.preference.security?Privacy_AllFiles',
  'files and folders': 'com.apple.preference.security?Privacy_FilesAndFolders',
  'accessibility permission': 'com.apple.preference.security?Privacy_Accessibility',
  'screen recording': 'com.apple.preference.security?Privacy_ScreenCapture',
  'automation': 'com.apple.preference.security?Privacy_Automation',
  general: 'com.apple.systempreferences.GeneralSettings',
  wifi: 'com.apple.wifi-settings-extension',
  'wi-fi': 'com.apple.wifi-settings-extension',
  bluetooth: 'com.apple.BluetoothSettings',
  network: 'com.apple.Network-Settings.extension',
  notifications: 'com.apple.Notifications-Settings.extension',
  sound: 'com.apple.Sound-Settings.extension',
  focus: 'com.apple.Focus-Settings.extension',
  'screen time': 'com.apple.Screen-Time-Settings.extension',
  appearance: 'com.apple.Appearance-Settings.extension',
  accessibility: 'com.apple.Accessibility-Settings.extension',
  'control center': 'com.apple.ControlCenter-Settings.extension',
  siri: 'com.apple.Siri-Settings.extension',
  'privacy': 'com.apple.settings.PrivacySecurity.extension',
  'privacy & security': 'com.apple.settings.PrivacySecurity.extension',
  'desktop & dock': 'com.apple.Desktop-Settings.extension',
  dock: 'com.apple.Desktop-Settings.extension',
  displays: 'com.apple.Displays-Settings.extension',
  display: 'com.apple.Displays-Settings.extension',
  wallpaper: 'com.apple.Wallpaper-Settings.extension',
  battery: 'com.apple.Battery-Settings.extension',
  'lock screen': 'com.apple.Lock-Screen-Settings.extension',
  'touch id': 'com.apple.Touch-ID-Settings.extension',
  users: 'com.apple.Users-Groups-Settings.extension',
  keyboard: 'com.apple.Keyboard-Settings.extension',
  mouse: 'com.apple.Mouse-Settings.extension',
  trackpad: 'com.apple.Trackpad-Settings.extension',
  printers: 'com.apple.Print-Scan-Settings.extension',
  'software update': 'com.apple.Software-Update-Settings.extension',
  storage: 'com.apple.settings.Storage',
  'time machine': 'com.apple.Time-Machine-Settings.extension',
  sharing: 'com.apple.Sharing-Settings.extension',
  'date & time': 'com.apple.Date-Time-Settings.extension',
};

const MEDIA_APPS = new Set(['Music', 'Spotify', 'TV', 'Podcasts']);

class MacCommandError extends Error {}

function fail(message) {
  throw new MacCommandError(message);
}

function requireText(value, label, max) {
  const text = String(value ?? '').trim();
  if (!text) fail(`${label} is required.`);
  if (text.length > max) fail(`${label} must be ${max} characters or fewer.`);
  return text;
}

function requireAppName(value) {
  const name = requireText(value, 'An app name', 120);
  if (/[\r\n]/.test(name)) fail('An app name must be a single line.');
  return name;
}

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.round(Math.max(min, Math.min(max, number)));
}

function boolArg(value, label) {
  if (value === true || value === false) return value;
  const text = String(value ?? '').trim().toLowerCase();
  if (['on', 'true', 'yes', 'enable', 'enabled', '1'].includes(text)) return true;
  if (['off', 'false', 'no', 'disable', 'disabled', '0'].includes(text)) return false;
  if (!text || text === 'toggle') return 'toggle';
  fail(`${label} must be on, off, or toggle.`);
}

// Resolves a path the user spoke into an absolute path inside their home
// folder. Anything that escapes home (/etc, ../../, symlink-ish tricks through
// "..") is refused before it reaches `open` or `mdfind`.
export function resolveHomePath(value, { homeDir = os.homedir() } = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) fail('A file or folder path is required.');
  const aliases = {
    home: '~', desktop: '~/Desktop', documents: '~/Documents', downloads: '~/Downloads',
    pictures: '~/Pictures', music: '~/Music', movies: '~/Movies', applications: '/Applications',
  };
  const aliased = aliases[raw.toLowerCase()] ?? raw;
  if (aliased === '/Applications') return aliased;
  let expanded = aliased;
  if (expanded === '~') expanded = homeDir;
  else if (expanded.startsWith('~/')) expanded = path.join(homeDir, expanded.slice(2));
  else if (!path.isAbsolute(expanded)) expanded = path.join(homeDir, expanded);
  const resolved = path.resolve(expanded);
  const relative = path.relative(homeDir, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    fail('Jasper can only open files and folders inside your home folder.');
  }
  return resolved;
}

// Turns "cmd+shift+4" or "command option escape" into a System Events call.
export function parseKeyCombo(value) {
  const raw = requireText(value, 'A key combination', 60).toLowerCase();
  const parts = raw.split(/[\s+-]+/).filter(Boolean);
  const modifiers = [];
  let key = '';
  for (const part of parts) {
    if (MODIFIERS[part]) {
      if (!modifiers.includes(MODIFIERS[part])) modifiers.push(MODIFIERS[part]);
    } else if (!key) {
      key = part;
    } else {
      fail(`"${value}" has more than one non-modifier key.`);
    }
  }
  if (!key) fail(`"${value}" needs a key to press, not just modifiers.`);
  const using = modifiers.length ? ` using {${modifiers.join(', ')}}` : '';
  if (KEY_CODES[key] !== undefined) return `key code ${KEY_CODES[key]}${using}`;
  if ([...key].length !== 1) fail(`Jasper doesn't know the key "${key}".`);
  return `keystroke ${str(key)}${using}`;
}

function volumeScript(level) {
  return osa(`set volume output volume ${level} without output muted`);
}

function tileScript(side) {
  // Uses the Finder desktop bounds for the main screen, leaving room for the menu bar.
  const frames = {
    left: '{0, 25}, {w div 2, h - 25}',
    right: '{w div 2, 25}, {w div 2, h - 25}',
    top: '{0, 25}, {w, (h - 25) div 2}',
    bottom: '{0, 25 + (h - 25) div 2}, {w, (h - 25) div 2}',
    full: '{0, 25}, {w, h - 25}',
    center: '{w div 6, 25 + h div 8}, {w * 2 div 3, (h - 25) * 3 div 4}',
  };
  const frame = frames[side];
  if (!frame) fail('Side must be left, right, top, bottom, full, or center.');
  const [position, size] = frame.split('}, {').map((part) => part.replace(/[{}]/g, ''));
  return osa([
    'tell application "Finder" to set b to bounds of window of desktop',
    'set w to item 3 of b',
    'set h to item 4 of b',
    'tell application "System Events"',
    '  set p to first application process whose frontmost is true',
    '  tell front window of p',
    `    set position to {${position}}`,
    `    set size to {${size}}`,
    '  end tell',
    'end tell',
  ].join('\n'));
}

// Each command: what it does (for the voice model and the UI), how risky it is,
// and a `plan` that validates args and returns execFile steps.
export const MAC_COMMANDS = {
  // ── Sound ───────────────────────────────────────────────────────────────
  set_volume: {
    category: 'sound', label: 'Set volume', risk: 'low',
    description: 'Set output volume from 0 to 100.',
    params: { level: 'number 0-100' },
    plan: (a) => {
      const level = clampInt(a.level ?? a.value, 0, 100, NaN);
      if (!Number.isFinite(level)) fail('A volume level from 0 to 100 is required.');
      return { steps: [volumeScript(level)], say: `Volume set to ${level} percent.` };
    },
  },
  volume_up: {
    category: 'sound', label: 'Volume up', risk: 'low',
    description: 'Raise volume by a step (default 10).',
    params: { step: 'number 1-50 (optional)' },
    plan: (a) => {
      const step = clampInt(a.step, 1, 50, 10);
      return { steps: [osa(`set volume output volume ((output volume of (get volume settings)) + ${step}) without output muted`)], say: 'Turned it up.' };
    },
  },
  volume_down: {
    category: 'sound', label: 'Volume down', risk: 'low',
    description: 'Lower volume by a step (default 10).',
    params: { step: 'number 1-50 (optional)' },
    plan: (a) => {
      const step = clampInt(a.step, 1, 50, 10);
      return { steps: [osa(`set volume output volume ((output volume of (get volume settings)) - ${step})`)], say: 'Turned it down.' };
    },
  },
  mute: {
    category: 'sound', label: 'Mute', risk: 'low', description: 'Mute sound output.',
    plan: () => ({ steps: [osa('set volume with output muted')], say: 'Muted.' }),
  },
  unmute: {
    category: 'sound', label: 'Unmute', risk: 'low', description: 'Unmute sound output.',
    plan: () => ({ steps: [osa('set volume without output muted')], say: 'Sound is back on.' }),
  },
  get_volume: {
    category: 'sound', label: 'Current volume', risk: 'low', description: 'Report the current volume and mute state.',
    plan: () => ({ steps: [osa('get volume settings')], say: null }),
  },

  // ── Media ───────────────────────────────────────────────────────────────
  media: {
    category: 'media', label: 'Media control', risk: 'low',
    description: 'Play, pause, skip, or go back in Music, Spotify, TV, or Podcasts.',
    params: { action: 'play | pause | playpause | next | previous', app: 'Music | Spotify | TV | Podcasts (default Music)' },
    plan: (a) => {
      const app = String(a.app || 'Music').trim();
      const properApp = [...MEDIA_APPS].find((name) => name.toLowerCase() === app.toLowerCase());
      if (!properApp) fail('Media control works with Music, Spotify, TV, or Podcasts.');
      const verbs = { play: 'play', pause: 'pause', playpause: 'playpause', toggle: 'playpause', next: 'next track', skip: 'next track', previous: 'previous track', back: 'previous track' };
      const verb = verbs[String(a.action || 'playpause').toLowerCase()];
      if (!verb) fail('Media action must be play, pause, playpause, next, or previous.');
      return { steps: [osa(`tell application ${lit(properApp)} to ${verb}`)], say: null };
    },
  },
  now_playing: {
    category: 'media', label: "What's playing", risk: 'low', description: 'Say the current track in Music or Spotify.',
    params: { app: 'Music | Spotify (default Music)' },
    plan: (a) => {
      const app = String(a.app || 'Music').toLowerCase() === 'spotify' ? 'Spotify' : 'Music';
      // AppleScript's one-line `if … then …` cannot take an `else`, so this needs the block form.
      return { steps: [osa(`tell application ${lit(app)}\nif player state is playing then\nreturn (name of current track) & " by " & (artist of current track)\nelse\nreturn "Nothing is playing"\nend if\nend tell`)], say: null };
    },
  },

  // ── Apps ────────────────────────────────────────────────────────────────
  codex_draft: {
    category: 'apps', label: 'Open Codex', risk: 'medium', description: 'Open the Codex composer with an optional draft.',
    params: { text: 'optional draft up to 2000 characters' },
    plan: (a) => {
      const text = a.text ? requireText(a.text, 'Draft text', MAX_TYPED_TEXT) : '';
      const url = new URL('codex://threads/new');
      if (text) url.searchParams.set('prompt', text);
      return {
        steps: [{ file: '/usr/bin/open', args: ['-b', 'com.openai.codex', url.href] }],
        say: text ? 'Opened your draft in Codex for review.' : 'Opened Codex.',
      };
    },
  },
  focus_app: {
    category: 'apps', label: 'Switch to app', risk: 'low', description: 'Bring an app to the front (opens it if needed).',
    params: { appName: 'string' },
    plan: (a) => {
      const name = requireAppName(a.appName || a.name);
      return { steps: [osa(`tell application ${lit(name)} to activate`)], say: `Here's ${name}.` };
    },
  },
  hide_app: {
    category: 'apps', label: 'Hide app', risk: 'low', description: 'Hide an app’s windows.',
    params: { appName: 'string' },
    plan: (a) => {
      const name = requireAppName(a.appName || a.name);
      return { steps: [sysEvents(`set visible of application process ${lit(name)} to false`)], say: `${name} is hidden.` };
    },
  },
  hide_others: {
    category: 'apps', label: 'Hide other apps', risk: 'low', description: 'Hide every app except the one in front.',
    plan: () => ({ steps: [sysEvents('set visible of every application process whose frontmost is false to false')], say: 'Cleared the clutter.' }),
  },
  quit_app: {
    category: 'apps', label: 'Quit app', risk: 'medium', description: 'Quit an app normally (it can still ask to save).',
    params: { appName: 'string' },
    plan: (a) => {
      const name = requireAppName(a.appName || a.name);
      if (/^(finder|jasper|electron)$/i.test(name)) fail(`Jasper won't quit ${name}.`);
      return { steps: [osa(`tell application ${lit(name)} to quit`)], say: `Quit ${name}.` };
    },
  },
  list_running_apps: {
    category: 'apps', label: 'Running apps', risk: 'low', description: 'List the apps that are open.',
    plan: () => ({ steps: [sysEvents('get name of every application process whose background only is false')], say: null }),
  },
  frontmost_app: {
    category: 'apps', label: 'Front app', risk: 'low', description: 'Name the app in front.',
    plan: () => ({ steps: [sysEvents('get name of first application process whose frontmost is true')], say: null }),
  },

  // ── Windows ─────────────────────────────────────────────────────────────
  tile_window: {
    category: 'windows', label: 'Arrange window', risk: 'low',
    description: 'Move the front window to the left, right, top, bottom, center, or fill the screen.',
    params: { side: 'left | right | top | bottom | center | full' },
    plan: (a) => ({ steps: [tileScript(String(a.side || a.position || 'full').toLowerCase())], say: null }),
  },
  minimize_window: {
    category: 'windows', label: 'Minimize window', risk: 'low', description: 'Minimize the front window.',
    plan: () => ({ steps: [sysEvents('keystroke "m" using {command down}')], say: null }),
  },
  fullscreen_window: {
    category: 'windows', label: 'Full screen', risk: 'low', description: 'Toggle full screen for the front window.',
    plan: () => ({ steps: [sysEvents('keystroke "f" using {control down, command down}')], say: null }),
  },
  close_window: {
    category: 'windows', label: 'Close window', risk: 'medium', description: 'Close the front window (apps still ask to save).',
    plan: () => ({ steps: [sysEvents('keystroke "w" using {command down}')], say: null }),
  },
  mission_control: {
    category: 'windows', label: 'Mission Control', risk: 'low', description: 'Show all windows.',
    plan: () => ({ steps: [{ file: 'open', args: ['-a', 'Mission Control'] }], say: null }),
  },
  show_desktop: {
    category: 'windows', label: 'Show desktop', risk: 'low', description: 'Move windows aside to show the desktop.',
    plan: () => ({ steps: [sysEvents('key code 103')], say: null }),
  },

  // ── Keyboard ────────────────────────────────────────────────────────────
  type_text: {
    category: 'keyboard', label: 'Type text', risk: 'medium',
    description: 'Type text into whatever is focused, as if on the keyboard.',
    params: { text: `string up to ${MAX_TYPED_TEXT} chars` },
    plan: (a) => {
      const text = requireText(a.text, 'Text to type', MAX_TYPED_TEXT);
      return { steps: [sysEvents(`keystroke ${str(text)}`)], say: null };
    },
  },
  press_keys: {
    category: 'keyboard', label: 'Press keys', risk: 'medium',
    description: 'Press a key or shortcut, like "cmd+s", "return", or "cmd+shift+4".',
    params: { keys: 'string' },
    plan: (a) => ({ steps: [sysEvents(parseKeyCombo(a.keys || a.combo || a.key))], say: null }),
  },

  // ── Clipboard ───────────────────────────────────────────────────────────
  get_clipboard: {
    category: 'clipboard', label: 'Read clipboard', risk: 'medium', description: 'Read the text on the clipboard.',
    plan: () => ({ steps: [{ file: 'pbpaste', args: [] }], say: null }),
  },
  set_clipboard: {
    category: 'clipboard', label: 'Copy to clipboard', risk: 'low', description: 'Put text on the clipboard.',
    params: { text: 'string' },
    plan: (a) => {
      const text = requireText(a.text, 'Clipboard text', 20000);
      return { steps: [osa(`set the clipboard to ${str(text)}`)], say: 'Copied.' };
    },
  },

  // ── Appearance & display ───────────────────────────────────────────────
  dark_mode: {
    category: 'display', label: 'Dark mode', risk: 'low', description: 'Turn dark mode on, off, or toggle it.',
    params: { enabled: 'on | off | toggle' },
    plan: (a) => {
      const value = boolArg(a.enabled ?? a.state, 'Dark mode');
      const expression = value === 'toggle' ? 'not dark mode' : String(value);
      return { steps: [sysEvents(`tell appearance preferences to set dark mode to ${expression}`)], say: null };
    },
  },
  brightness: {
    category: 'display', label: 'Brightness', risk: 'low', description: 'Nudge screen brightness up or down.',
    params: { direction: 'up | down', steps: 'number 1-16 (optional)' },
    plan: (a) => {
      const direction = String(a.direction || 'up').toLowerCase();
      if (!['up', 'down'].includes(direction)) fail('Brightness direction must be up or down.');
      const count = clampInt(a.steps, 1, 16, 2);
      const code = direction === 'up' ? 144 : 145;
      return { steps: [sysEvents(`repeat ${count} times\nkey code ${code}\nend repeat`)], say: null };
    },
  },
  sleep_display: {
    category: 'display', label: 'Sleep display', risk: 'low', description: 'Turn the screen off (the Mac keeps running).',
    plan: () => ({ steps: [{ file: 'pmset', args: ['displaysleepnow'] }], say: 'Goodnight, screen.' }),
  },
  lock_screen: {
    category: 'display', label: 'Lock screen', risk: 'low', description: 'Lock the Mac.',
    plan: () => ({ steps: [sysEvents('keystroke "q" using {control down, command down}')], say: 'Locked.' }),
  },
  screensaver: {
    category: 'display', label: 'Screen saver', risk: 'low', description: 'Start the screen saver.',
    plan: () => ({ steps: [{ file: 'open', args: ['-a', 'ScreenSaverEngine'] }], say: null }),
  },
  take_screenshot: {
    category: 'display', label: 'Screenshot', risk: 'low',
    description: 'Save a screenshot to the Desktop. Mode "screen" (default), "window" (click a window), or "selection" (drag an area).',
    params: { mode: 'screen | window | selection' },
    plan: (a, ctx) => {
      const mode = String(a.mode || 'screen').toLowerCase();
      const flags = { screen: ['-x'], window: ['-x', '-w'], selection: ['-x', '-i'] }[mode];
      if (!flags) fail('Screenshot mode must be screen, window, or selection.');
      const stamp = new Date(ctx.now()).toISOString().replace(/[:.]/g, '-');
      const file = path.join(ctx.homeDir, 'Desktop', `Jasper Screenshot ${stamp}.png`);
      return { steps: [{ file: 'screencapture', args: [...flags, file] }], say: 'Screenshot saved to your Desktop.', path: file };
    },
  },

  // ── Network & power status ─────────────────────────────────────────────
  wifi: {
    category: 'system', label: 'Wi-Fi', risk: 'medium', description: 'Turn Wi-Fi on or off.',
    params: { enabled: 'on | off' },
    plan: (a) => {
      const value = boolArg(a.enabled ?? a.state, 'Wi-Fi');
      if (value === 'toggle') fail('Say whether Wi-Fi should be on or off.');
      // `en0` is a placeholder; run() swaps in the real Wi-Fi device name.
      return { steps: [{ file: 'networksetup', args: ['-setairportpower', 'en0', value ? 'on' : 'off'] }], say: `Wi-Fi ${value ? 'on' : 'off'}.`, resolveWifiDevice: true };
    },
  },
  battery_status: {
    category: 'system', label: 'Battery', risk: 'low', description: 'Report battery level and charging state.',
    plan: () => ({ steps: [{ file: 'pmset', args: ['-g', 'batt'] }], say: null }),
  },
  open_settings: {
    category: 'system', label: 'Open System Settings', risk: 'low',
    description: `Open a System Settings pane: ${Object.keys(SETTINGS_PANES).join(', ')}.`,
    params: { pane: 'string' },
    plan: (a) => {
      const key = String(a.pane || 'general').trim().toLowerCase();
      const pane = SETTINGS_PANES[key];
      if (!pane) fail(`Jasper doesn't know the "${a.pane}" settings pane.`);
      return { steps: [{ file: 'open', args: [`x-apple.systempreferences:${pane}`] }], say: null };
    },
  },

  // ── Files ───────────────────────────────────────────────────────────────
  open_path: {
    category: 'files', label: 'Open file or folder', risk: 'low',
    description: 'Open a file or folder in your home folder (e.g. "Downloads", "~/Documents/Taxes").',
    params: { path: 'string' },
    plan: (a, ctx) => {
      const target = resolveHomePath(a.path || a.folder || a.file, ctx);
      return { steps: [{ file: 'open', args: [target] }], say: null, path: target };
    },
  },
  reveal_in_finder: {
    category: 'files', label: 'Show in Finder', risk: 'low', description: 'Select a file in Finder.',
    params: { path: 'string' },
    plan: (a, ctx) => {
      const target = resolveHomePath(a.path || a.file, ctx);
      return { steps: [{ file: 'open', args: ['-R', target] }], say: null, path: target };
    },
  },
  find_files: {
    category: 'files', label: 'Find files', risk: 'low',
    description: 'Search your home folder with Spotlight by file name.',
    params: { query: 'string' },
    plan: (a, ctx) => {
      const query = requireText(a.query || a.name, 'A search term', 200);
      return { steps: [{ file: 'mdfind', args: ['-onlyin', ctx.homeDir, '-name', query] }], say: null, limitLines: MAX_SEARCH_RESULTS };
    },
  },

  // ── Speech & notifications ─────────────────────────────────────────────
  notify: {
    category: 'system', label: 'Show notification', risk: 'low', description: 'Show a macOS notification banner.',
    params: { title: 'string', message: 'string' },
    plan: (a) => {
      const message = requireText(a.message || a.text, 'A notification message', 500);
      const title = String(a.title || 'Jasper').slice(0, 120);
      return { steps: [osa(`display notification ${str(message)} with title ${lit(title.replace(/[\r\n]+/g, ' '))}`)], say: null };
    },
  },
  say_aloud: {
    category: 'system', label: 'Speak with Mac voice', risk: 'low', description: 'Speak text with the built-in Mac voice.',
    params: { text: 'string' },
    plan: (a) => ({ steps: [{ file: 'say', args: [requireText(a.text, 'Text to speak', MAX_SPOKEN_TEXT)] }], say: null }),
  },

  // ── Power (always confirmed) ───────────────────────────────────────────
  sleep_mac: {
    category: 'power', label: 'Sleep Mac', risk: 'high', confirm: true, description: 'Put the Mac to sleep.',
    plan: () => ({ steps: [{ file: 'pmset', args: ['sleepnow'] }], say: 'Going to sleep.' }),
  },
  restart_mac: {
    category: 'power', label: 'Restart Mac', risk: 'high', confirm: true, description: 'Restart the Mac (apps can still ask to save).',
    plan: () => ({ steps: [osa('tell application "System Events" to restart')], say: 'Restarting. See you in a minute.' }),
  },
  shut_down_mac: {
    category: 'power', label: 'Shut down Mac', risk: 'high', confirm: true, description: 'Shut the Mac down (apps can still ask to save).',
    plan: () => ({ steps: [osa('tell application "System Events" to shut down')], say: 'Shutting down. Goodbye.' }),
  },
  log_out: {
    category: 'power', label: 'Log out', risk: 'high', confirm: true, description: 'Log out of this Mac account.',
    plan: () => ({ steps: [osa('tell application "System Events" to log out')], say: 'Logging out.' }),
  },
  empty_trash: {
    category: 'files', label: 'Empty Trash', risk: 'high', confirm: true, description: 'Permanently delete everything in the Trash.',
    plan: () => ({ steps: [osa('tell application "Finder" to empty trash')], say: 'Trash emptied.' }),
  },
};

export const MAC_COMMAND_IDS = Object.keys(MAC_COMMANDS);

export function listMacCommands() {
  return MAC_COMMAND_IDS.map((id) => {
    const { category, label, risk, description, params = {}, confirm = false } = MAC_COMMANDS[id];
    return { id, category, label, risk, description, params, requiresConfirmation: confirm };
  });
}

// Pure planning step: validate and describe, without running anything.
export function planMacCommand(command, args = {}, { homeDir = os.homedir(), now = () => Date.now() } = {}) {
  const id = String(command || '').trim().toLowerCase();
  const spec = MAC_COMMANDS[id];
  if (!spec) {
    return { ok: false, status: 'unknown_command', message: `Unknown Mac command "${command}". Try one of: ${MAC_COMMAND_IDS.join(', ')}.` };
  }
  try {
    const plan = spec.plan(args || {}, { homeDir, now });
    return { ok: true, command: id, label: spec.label, risk: spec.risk, requiresConfirmation: Boolean(spec.confirm), ...plan };
  } catch (error) {
    if (error instanceof MacCommandError) return { ok: false, status: 'invalid_arguments', command: id, message: error.message };
    throw error;
  }
}

export function parseWifiDevice(listing) {
  const match = String(listing || '').match(/Hardware Port:\s*(?:Wi-Fi|AirPort)\s*\n\s*Device:\s*(\S+)/i);
  return match && /^[a-z0-9]+$/i.test(match[1]) ? match[1] : '';
}

function friendlyMacError(error) {
  const text = String(error?.stderr || error?.message || error || '');
  if (/-1743|not authori[sz]ed|Not authorised to send Apple events/i.test(text)) {
    return 'macOS blocked this. Open System Settings > Privacy & Security > Automation and allow Jasper to control that app.';
  }
  if (/-1719|assistive access|accessibility/i.test(text)) {
    return 'Jasper needs Accessibility permission for this. Open System Settings > Privacy & Security > Accessibility and turn Jasper on.';
  }
  if (/com\.openai\.codex|LSApplicationNotFound/i.test(text)) return 'Install the ChatGPT desktop app with Codex on this Mac, then ask me to open Codex again.';
  if (/-1728|Can.t get application|isn.t running|Application isn.t running/i.test(text)) {
    return 'That app isn\'t open right now.';
  }
  if (/ENOENT/.test(text)) return 'That macOS tool is not available on this Mac.';
  return text.split('\n')[0].slice(0, 300) || 'The Mac command failed.';
}

export function createMacControl({
  execFileAsync,
  platform = process.platform,
  homeDir = os.homedir(),
  now = () => Date.now(),
  timeoutMs = 15000,
} = {}) {
  async function run(args = {}) {
    const command = args.command || args.action;
    const plan = planMacCommand(command, args, { homeDir, now });
    if (!plan.ok) return plan;

    if (plan.requiresConfirmation && args.confirmed !== true) {
      return {
        ok: false,
        status: 'confirmation_required',
        requiresConfirmation: true,
        command: plan.command,
        message: `${plan.label} needs a yes first. Ask the user to confirm, then call again with confirmed: true.`,
      };
    }

    if (platform !== 'darwin') {
      return { ok: false, status: 'unsupported_platform', command: plan.command, message: 'Mac control needs macOS.' };
    }

    const outputs = [];
    try {
      if (plan.resolveWifiDevice) {
        const { stdout } = await execFileAsync('networksetup', ['-listallhardwareports'], { timeout: timeoutMs, maxBuffer: 64 * 1024 });
        const device = parseWifiDevice(stdout);
        if (!device) return { ok: false, status: 'mac_command_failed', command: plan.command, message: 'Jasper could not find a Wi-Fi adapter on this Mac.' };
        plan.steps = plan.steps.map(step => ({ ...step, args: step.args.map(arg => (arg === 'en0' ? device : arg)) }));
      }
      for (const step of plan.steps) {
        const { stdout } = await execFileAsync(step.file, step.args, { timeout: timeoutMs, maxBuffer: 512 * 1024 });
        outputs.push(String(stdout || '').trim());
      }
    } catch (error) {
      return { ok: false, status: 'mac_command_failed', command: plan.command, message: friendlyMacError(error) };
    }

    let output = outputs.filter(Boolean).join('\n');
    if (plan.limitLines) {
      const lines = output.split('\n').filter(Boolean);
      output = lines.slice(0, plan.limitLines).join('\n');
      if (lines.length > plan.limitLines) output += `\n…and ${lines.length - plan.limitLines} more.`;
    }
    return {
      ok: true,
      command: plan.command,
      message: plan.say || output || `${plan.label} done.`,
      ...(output ? { output: output.slice(0, 8000) } : {}),
      ...(plan.path ? { path: plan.path } : {}),
    };
  }

  return { run, list: listMacCommands };
}
