import assert from 'node:assert/strict';
import { screenCaptureErrorMessage } from '../server/screenCaptureError.mjs';
import { execFileSync } from 'node:child_process';
import {
  MAC_COMMAND_IDS,
  createMacControl,
  listMacCommands,
  parseKeyCombo,
  parseWifiDevice,
  planMacCommand,
  resolveHomePath,
} from '../server/mac/macControl.mjs';
import { createLocalAgentSecurity } from '../server/security/actionSecurity.mjs';

const home = '/Users/tester';
const ctx = { homeDir: home, now: () => Date.UTC(2026, 8, 28, 12, 0, 0) };

// Catalog is complete and self-describing.
const catalog = listMacCommands();
assert.equal(catalog.length, MAC_COMMAND_IDS.length);
for (const entry of catalog) {
  assert(entry.label && entry.description && entry.category, `${entry.id} needs label, description, and category`);
  assert(['low', 'medium', 'high'].includes(entry.risk), `${entry.id} has a risk level`);
  if (entry.risk === 'high') assert.equal(entry.requiresConfirmation, true, `${entry.id} is high risk so it must need a yes first`);
}
for (const id of ['set_volume', 'media', 'quit_app', 'tile_window', 'type_text', 'press_keys', 'dark_mode', 'take_screenshot', 'open_settings', 'restart_mac', 'empty_trash']) {
  assert(MAC_COMMAND_IDS.includes(id), `${id} should exist`);
}

// Every step is execFile-style: a binary plus an argv array, never a shell string.
for (const id of MAC_COMMAND_IDS) {
  const sample = { level: 30, appName: 'Safari', text: 'hi', keys: 'cmd+s', side: 'left', pane: 'sound', path: 'Downloads', query: 'taxes', message: 'hi', enabled: 'on', direction: 'up', action: 'play' };
  const plan = planMacCommand(id, sample, ctx);
  assert(plan.ok, `${id} should plan with sample args: ${plan.message}`);
  for (const step of plan.steps) {
    assert.equal(typeof step.file, 'string');
    assert(Array.isArray(step.args));
    assert(!/^(sh|bash|zsh)$/.test(step.file), `${id} must not use a shell`);
  }
}

// Every AppleScript compiles. osacompile only parses, so nothing runs on the Mac.
if (process.platform === 'darwin') {
  const sample = { level: 30, appName: 'Safari', text: 'hi', keys: 'cmd+s', side: 'left', pane: 'sound', path: 'Downloads', query: 'taxes', message: 'hi', enabled: 'on', direction: 'up', action: 'play' };
  for (const id of MAC_COMMAND_IDS) {
    for (const step of planMacCommand(id, sample, ctx).steps.filter((s) => s.file === 'osascript')) {
      try {
        execFileSync('osacompile', ['-o', '/dev/null', ...step.args], { stdio: 'pipe' });
      } catch (error) {
        assert.fail(`${id} AppleScript does not compile: ${String(error.stderr || error.message).trim()}`);
      }
    }
  }
}

// Volume validates and clamps.
assert.equal(planMacCommand('set_volume', {}, ctx).ok, false);
assert.match(planMacCommand('set_volume', { level: 250 }, ctx).steps[0].args[1], /volume 100 /);

// User text is escaped before it reaches AppleScript.
const typed = planMacCommand('type_text', { text: 'say "hi" \\ bye' }, ctx);
assert.match(typed.steps[0].args[1], /keystroke \("say \\"hi\\" \\\\ bye"\)/);
const multiLine = planMacCommand('type_text', { text: 'line one\nline two' }, ctx);
assert.match(multiLine.steps[0].args[1], /keystroke \("line one" & return & "line two"\)/, 'multi-line typing stays one expression');
assert.match(planMacCommand('brightness', { direction: 'up', steps: 3 }, ctx).steps[0].args[1], /^tell application "System Events"\nrepeat 3 times\nkey code 144\nend repeat\nend tell$/);
const injected = planMacCommand('focus_app', { appName: 'Safari" to do shell script "rm -rf ~' }, ctx);
assert.ok(injected.ok);
assert(injected.steps[0].args[1].includes('Safari\\" to do shell script'), 'quotes inside app names must be escaped');
assert.equal(planMacCommand('focus_app', { appName: 'Safari\nquit' }, ctx).ok, false, 'multi-line app names are refused');
assert.equal(planMacCommand('type_text', { text: 'x'.repeat(2001) }, ctx).ok, false, 'typing is length-limited');

// Key combos.
assert.equal(parseKeyCombo('cmd+shift+4'), 'keystroke ("4") using {command down, shift down}');
assert.equal(parseKeyCombo('command option escape'), 'key code 53 using {command down, option down}');
assert.equal(parseKeyCombo('return'), 'key code 36');
assert.throws(() => parseKeyCombo('cmd+shift'), /needs a key/);
assert.throws(() => parseKeyCombo('a+b'), /more than one/);

// Paths stay inside the home folder.
assert.equal(resolveHomePath('Downloads', ctx), '/Users/tester/Downloads');
assert.equal(resolveHomePath('~/Documents/Taxes', ctx), '/Users/tester/Documents/Taxes');
assert.equal(resolveHomePath('downloads', ctx), '/Users/tester/Downloads');
assert.throws(() => resolveHomePath('/etc/passwd', ctx), /inside your home folder/);
assert.throws(() => resolveHomePath('~/../../etc', ctx), /inside your home folder/);
assert.equal(planMacCommand('open_path', { path: '/private/var' }, ctx).ok, false);

// Unknown things fail politely.
assert.equal(planMacCommand('format_disk', {}, ctx).status, 'unknown_command');
assert.equal(planMacCommand('open_settings', { pane: 'nope' }, ctx).ok, false);
assert.equal(planMacCommand('media', { app: 'Winamp' }, ctx).ok, false);
assert.equal(planMacCommand('quit_app', { appName: 'Finder' }, ctx).ok, false, 'Finder cannot be quit');

// Runtime: confirmation, platform gate, execution, friendly errors.
const calls = [];
const fakeExec = async (file, args) => {
  calls.push([file, ...args]);
  if (file === 'mdfind') return { stdout: Array.from({ length: 25 }, (_, i) => `/Users/tester/f${i}`).join('\n') };
  return { stdout: '' };
};
const mac = createMacControl({ execFileAsync: fakeExec, platform: 'darwin', homeDir: home, now: ctx.now });

const needsYes = await mac.run({ command: 'restart_mac' });
assert.equal(needsYes.status, 'confirmation_required');
assert.equal(calls.length, 0, 'nothing runs before the yes');
assert.equal((await mac.run({ command: 'restart_mac', confirmed: true })).ok, true);
assert.equal(calls.length, 1);

const volume = await mac.run({ command: 'set_volume', level: 40 });
assert.equal(volume.ok, true);
assert.equal(volume.message, 'Volume set to 40 percent.');

const found = await mac.run({ command: 'find_files', query: 'taxes' });
assert.equal(found.output.split('\n').length, 21, '20 results plus a "more" line');
assert.match(found.output, /and 5 more/);

const shot = await mac.run({ command: 'take_screenshot' });
assert.match(shot.path, /^\/Users\/tester\/Desktop\/Jasper Screenshot 2026-09-28T12-00-00-000Z\.png$/);

assert.equal(parseWifiDevice('Hardware Port: Ethernet\nDevice: en0\n\nHardware Port: Wi-Fi\nDevice: en1\n'), 'en1');
assert.equal(parseWifiDevice('Hardware Port: Ethernet\nDevice: en0\n'), '');
const wifiCalls = [];
const wifiMac = createMacControl({
  execFileAsync: async (file, args) => { wifiCalls.push([file, ...args]); return { stdout: file === 'networksetup' && args[0] === '-listallhardwareports' ? 'Hardware Port: Wi-Fi\nDevice: en7\n' : '' }; },
  platform: 'darwin', homeDir: home,
});
assert.equal((await wifiMac.run({ command: 'wifi', enabled: 'off' })).ok, true);
assert.deepEqual(wifiCalls.at(-1), ['networksetup', '-setairportpower', 'en7', 'off']);

const linux = createMacControl({ execFileAsync: fakeExec, platform: 'linux', homeDir: home });
assert.equal((await linux.run({ command: 'mute' })).status, 'unsupported_platform');

const denied = createMacControl({
  execFileAsync: async () => { const error = new Error('execution error: Not authorised to send Apple events to System Events. (-1743)'); throw error; },
  platform: 'darwin',
  homeDir: home,
});
const deniedResult = await denied.run({ command: 'hide_others' });
assert.equal(deniedResult.ok, false);
assert.match(deniedResult.message, /Privacy & Security > Automation/);

// Security gate knows about Mac control.
const security = createLocalAgentSecurity({ env: {} });
assert.equal(security.beforeAction('mac_control').risk, 'medium');
const killed = createLocalAgentSecurity({ env: { JASPER_KILL_SWITCH: 'true' } });
assert.equal(killed.beforeAction('mac_control').allowed, false, 'kill switch stops Mac control');

console.log(`Mac control smoke passed (${MAC_COMMAND_IDS.length} commands).`);

// Browser-side copies stay in sync with the server catalog, and the voice tool
// tells the model about every command.
const { readFile } = await import('node:fs/promises');
const { MAC_COMMAND_IDS: CLIENT_IDS, matchQuickMacCommand } = await import('../utils/macQuickCommands.ts');
assert.deepEqual([...CLIENT_IDS].sort(), [...MAC_COMMAND_IDS].sort(), 'utils/macQuickCommands.ts must list the same commands as the server');
const jarvisSource = await readFile(new URL('../services/jarvisService.ts', import.meta.url), 'utf8');
const toolBlock = jarvisSource.slice(jarvisSource.indexOf('const macControlTool'), jarvisSource.indexOf('const changeThemeTool'));
for (const id of MAC_COMMAND_IDS) assert(toolBlock.includes(id), `macControl voice tool should mention ${id}`);
assert(jarvisSource.includes('  macControlTool,\n'), 'macControl tool is registered with the voice models');

const quickCases = [
  ['volume 30', 'set_volume', { level: 30 }],
  ['Set the volume to 75%', 'set_volume', { level: 75 }],
  ['mute', 'mute', {}],
  ['next song', 'media', { action: 'next' }],
  ['dark mode', 'dark_mode', { enabled: 'on' }],
  ['light mode', 'dark_mode', { enabled: 'off' }],
  ['left half', 'tile_window', { side: 'left' }],
  ['put this on the right', 'tile_window', { side: 'right' }],
  ['take a screenshot', 'take_screenshot', {}],
  ['quit slack', 'quit_app', { appName: 'Slack' }],
  ['switch to safari', 'focus_app', { appName: 'Safari' }],
  ['open downloads', 'open_path', { path: 'downloads' }],
  ['wifi off', 'wifi', { enabled: 'off' }],
  ['sound settings', 'open_settings', { pane: 'sound' }],
  ['lock my mac', 'lock_screen', {}],
];
for (const [phrase, command, args] of quickCases) {
  const quick = matchQuickMacCommand(phrase);
  assert(quick, `"${phrase}" should be a quick command`);
  assert.equal(quick.command, command, phrase);
  assert.deepEqual(quick.args, args, phrase);
  assert(planMacCommand(quick.command, quick.args, ctx).ok, `"${phrase}" should plan on the server`);
}
for (const phrase of ['what is the weather tomorrow', 'tell me a joke', 'restart my mac', 'empty the trash', '']) {
  assert.equal(matchQuickMacCommand(phrase), null, `"${phrase}" should go to Jasper, not run instantly`);
}
console.log('Mac quick commands and voice tool are in sync.');

// Screen capture without permission: app users get the setting, not command output.
{
  const refused = { message: 'Command failed: screencapture -x /var/folders/x/monitor-1.jpg\ncould not create image from display' };
  const app = screenCaptureErrorMessage([refused, refused], { JASPER_ALPHA_APP: '1', JASPER_PACKAGED_APP: '1' });
  assert.match(app, /turn on Jasper Alpha, then quit and reopen/);
  assert.ok(!app.includes('npm') && !app.includes('/var/folders'));
  assert.match(screenCaptureErrorMessage([refused], { JASPER_ALPHA_APP: '1', JASPER_PACKAGED_APP: '0' }), /npm run agent\..*monitor-1\.jpg/);
}
