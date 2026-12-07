// Mirrors server/mac/macControl.mjs. scripts/mac-control-smoke.mjs checks the
// two lists stay in sync.
export const MAC_COMMAND_IDS = [
  'set_volume', 'volume_up', 'volume_down', 'mute', 'unmute', 'get_volume',
  'media', 'now_playing',
  'focus_app', 'hide_app', 'hide_others', 'quit_app', 'list_running_apps', 'frontmost_app',
  'tile_window', 'minimize_window', 'fullscreen_window', 'close_window', 'mission_control', 'show_desktop',
  'type_text', 'press_keys',
  'get_clipboard', 'set_clipboard',
  'dark_mode', 'brightness', 'sleep_display', 'lock_screen', 'screensaver', 'take_screenshot',
  'wifi', 'battery_status', 'open_settings',
  'open_path', 'reveal_in_finder', 'find_files',
  'notify', 'say_aloud',
  'sleep_mac', 'restart_mac', 'shut_down_mac', 'log_out', 'empty_trash',
] as const;

export type MacCommandId = typeof MAC_COMMAND_IDS[number];

export type QuickMacCommand = {
  command: MacCommandId;
  args: Record<string, unknown>;
  label: string;
  hint: string;
};

const SIDE_WORDS: Record<string, string> = {
  left: 'left', right: 'right', top: 'top', bottom: 'bottom', center: 'center', centre: 'center', full: 'full', fill: 'full', maximize: 'full', maximise: 'full',
};

// Recognizes short, unambiguous phrases so the command bar can act instantly
// without a round trip to a model. Anything else goes to Jasper as a question.
export function matchQuickMacCommand(input: string): QuickMacCommand | null {
  const text = String(input || '').trim().toLowerCase().replace(/[.!?]+$/, '');
  if (!text || text.length > 80) return null;
  let match: RegExpMatchArray | null;

  if ((match = text.match(/^(?:set )?(?:the )?volume (?:to )?(\d{1,3})\s*%?$/))) {
    const level = Math.min(100, Number(match[1]));
    return { command: 'set_volume', args: { level }, label: `Set volume to ${level}%`, hint: 'Sound' };
  }
  if (/^(?:turn (?:it|the volume) up|volume up|louder)$/.test(text)) return { command: 'volume_up', args: {}, label: 'Turn volume up', hint: 'Sound' };
  if (/^(?:turn (?:it|the volume) down|volume down|quieter|softer)$/.test(text)) return { command: 'volume_down', args: {}, label: 'Turn volume down', hint: 'Sound' };
  if (/^(?:mute|silence|shh+|be quiet)$/.test(text)) return { command: 'mute', args: {}, label: 'Mute sound', hint: 'Sound' };
  if (/^unmute$/.test(text)) return { command: 'unmute', args: {}, label: 'Unmute sound', hint: 'Sound' };

  if (/^(?:play|pause|play\/pause|resume)(?: music)?$/.test(text)) return { command: 'media', args: { action: 'playpause' }, label: 'Play / pause music', hint: 'Media' };
  if (/^(?:next|skip)(?: (?:song|track))?$/.test(text)) return { command: 'media', args: { action: 'next' }, label: 'Next track', hint: 'Media' };
  if (/^(?:previous|last|go back)(?: (?:song|track))?$/.test(text)) return { command: 'media', args: { action: 'previous' }, label: 'Previous track', hint: 'Media' };
  if (/^what(?:'s| is) playing$/.test(text)) return { command: 'now_playing', args: {}, label: "What's playing?", hint: 'Media' };

  if ((match = text.match(/^(?:turn )?(dark|light) mode(?: on)?$/)) || (match = text.match(/^(?:go|switch to) (dark|light)$/))) {
    const dark = match[1] === 'dark';
    return { command: 'dark_mode', args: { enabled: dark ? 'on' : 'off' }, label: dark ? 'Turn on Dark Mode' : 'Turn on Light Mode', hint: 'Display' };
  }
  if (/^toggle dark mode$/.test(text)) return { command: 'dark_mode', args: { enabled: 'toggle' }, label: 'Toggle Dark Mode', hint: 'Display' };
  if (/^(?:brighter|brightness up)$/.test(text)) return { command: 'brightness', args: { direction: 'up' }, label: 'Brighter', hint: 'Display' };
  if (/^(?:dimmer|darker|brightness down)$/.test(text)) return { command: 'brightness', args: { direction: 'down' }, label: 'Dimmer', hint: 'Display' };
  if (/^lock(?: (?:my )?(?:screen|mac|computer))?$/.test(text)) return { command: 'lock_screen', args: {}, label: 'Lock screen', hint: 'Display' };
  if (/^(?:take a )?screen ?shot$/.test(text)) return { command: 'take_screenshot', args: {}, label: 'Take a screenshot', hint: 'Display' };

  if ((match = text.match(/^(?:put (?:this|it|the window) (?:on the )?|move (?:this|it|the window) (?:to the )?|snap )?(left|right|top|bottom|center|centre|full|fill|maximi[sz]e)(?: half| side| screen)?$/))) {
    const side = SIDE_WORDS[match[1]];
    return { command: 'tile_window', args: { side }, label: side === 'full' ? 'Fill the screen' : `Move window to the ${side}`, hint: 'Windows' };
  }
  if (/^(?:minimi[sz]e|hide this window)$/.test(text)) return { command: 'minimize_window', args: {}, label: 'Minimize window', hint: 'Windows' };
  if (/^(?:full ?screen)$/.test(text)) return { command: 'fullscreen_window', args: {}, label: 'Toggle full screen', hint: 'Windows' };
  if (/^(?:hide (?:everything|other apps|others)|focus|declutter|clean up)$/.test(text)) return { command: 'hide_others', args: {}, label: 'Hide other apps', hint: 'Windows' };
  if (/^(?:show (?:the )?desktop)$/.test(text)) return { command: 'show_desktop', args: {}, label: 'Show desktop', hint: 'Windows' };
  if (/^mission control$/.test(text)) return { command: 'mission_control', args: {}, label: 'Mission Control', hint: 'Windows' };

  if ((match = text.match(/^quit ([a-z0-9 .&'-]{2,40})$/))) {
    const appName = titleCase(match[1]);
    return { command: 'quit_app', args: { appName }, label: `Quit ${appName}`, hint: 'Apps' };
  }
  if ((match = text.match(/^(?:switch to|go to|focus) ([a-z0-9 .&'-]{2,40})$/))) {
    const appName = titleCase(match[1]);
    return { command: 'focus_app', args: { appName }, label: `Switch to ${appName}`, hint: 'Apps' };
  }
  if ((match = text.match(/^open (?:my )?(downloads|documents|desktop|pictures|music|movies|home|applications)(?: folder)?$/))) {
    return { command: 'open_path', args: { path: match[1] }, label: `Open ${titleCase(match[1])}`, hint: 'Files' };
  }
  if ((match = text.match(/^(?:find|search for) (?:files? (?:named |called )?)?(.{2,60})$/))) {
    return { command: 'find_files', args: { query: match[1] }, label: `Find files named "${match[1]}"`, hint: 'Files' };
  }
  if (/^(?:battery|how(?:'s| is) my battery|battery level)$/.test(text)) return { command: 'battery_status', args: {}, label: 'Battery status', hint: 'System' };
  if ((match = text.match(/^(?:turn )?wi-?fi (on|off)$/)) || (match = text.match(/^turn (on|off) (?:the )?wi-?fi$/))) {
    return { command: 'wifi', args: { enabled: match[1] }, label: `Turn Wi-Fi ${match[1]}`, hint: 'System' };
  }
  if ((match = text.match(/^(?:open )?(sound|bluetooth|wi-?fi|display|displays|battery|keyboard|trackpad|notifications|focus|privacy|appearance) settings$/))) {
    const pane = match[1].replace('wi-fi', 'wifi');
    return { command: 'open_settings', args: { pane }, label: `Open ${titleCase(match[1])} settings`, hint: 'System' };
  }
  return null;
}

function titleCase(value: string) {
  return value.replace(/\b([a-z])/g, (letter) => letter.toUpperCase());
}
