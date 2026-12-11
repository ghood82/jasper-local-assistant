import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { EventEmitter } from 'node:events';
import handoff from '../desktop/documentHandoff.cjs';
import { Document, Paragraph, TextRun, Packer } from 'docx';
import { DOMParser } from '@xmldom/xmldom';
import { createUserFiles } from '../server/files/userFiles.mjs';
import { dashboardCommand } from '../utils/dashboardRouting.ts';
import { matchDirectMacCommand, matchQuickMacCommand } from '../utils/macQuickCommands.ts';
import { planMacCommand } from '../server/mac/macControl.mjs';
import { requiresHostApproval } from '../server/security/hostApproval.mjs';
import { createSetupCliConsent } from '../server/setupCliConsent.mjs';
import permissions from '../desktop/macPermissions.cjs';
import snapshots from '../desktop/screenSnapshots.cjs';
import consentStore from '../desktop/localMacApprovalConsent.cjs';

assert.deepEqual(dashboardCommand('Jasper, navigate to the home screen.'), { operation: 'navigate', view: 'overview' });
assert.deepEqual(dashboardCommand('Take me to my calendar on the dashboard'), { operation: 'navigate', view: 'calendar' });
assert.deepEqual(dashboardCommand("What's on my dashboard?"), { operation: 'state' });
assert.equal(dashboardCommand('Open my home folder'), null);
assert.equal(dashboardCommand('When will I get home?'), null);
const draft = matchQuickMacCommand('Open Codex and type Review R&D / Stage #2?');
assert.equal(draft.command, 'codex_draft');
const [step] = planMacCommand(draft.command, draft.args).steps;
assert.deepEqual(step.args.slice(0, 2), ['-b', 'com.openai.codex']);
const url = new URL(step.args[2]);
assert.equal(url.href.split('?')[0], 'codex://threads/new');
assert.deepEqual([...url.searchParams], [['prompt', 'Review R&D / Stage #2?']]);
// Typed questions and wake-phrase commands skip the command bar menu, so only
// unambiguous Mac commands run without the brain. A web search stays a question.
for (const question of [
  'Search for the latest comet sighting',
  'Find a good pizza place nearby',
  'Find out how to file a tax extension',
  'Search for news about the Apollo files',
  'Find files about the merger',
]) assert.equal(matchDirectMacCommand(question), null, question);
assert.equal(matchQuickMacCommand('Search for the latest comet sighting').command, 'find_files');
assert.deepEqual(matchDirectMacCommand('Search for files named budget').args, { query: 'budget' });
assert.deepEqual(matchDirectMacCommand('find the file called scope draft').args, { query: 'scope draft' });
assert.deepEqual(matchDirectMacCommand('Find the file called “scope draft”').args, { query: 'scope draft' });
assert.equal(matchDirectMacCommand('mute').command, 'mute');
assert.equal(matchDirectMacCommand('Open Codex').command, 'codex_draft');
assert(requiresHostApproval('mac_control', { command: 'type_text' }));
assert(requiresHostApproval('mac_control', { command: 'open_path' }));

const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-desktop-docs-'));
try {
  const safeStorage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async value => Buffer.from('fixture:' + value),
    decryptStringAsync: async data => {
      assert.match(data.toString(), /^fixture:/);
      return { result: data.toString().slice('fixture:'.length) };
    },
  };
  const localApproval = consentStore.createLocalMacApprovalConsent(folder, safeStorage);
  assert.equal(await localApproval.matches('build-a'), false);
  await localApproval.save('build-a');
  const reopened = consentStore.createLocalMacApprovalConsent(folder, safeStorage);
  assert.equal(await reopened.matches('build-a'), true);
  assert.equal(await reopened.matches('build-b'), false);
  const approvalFile = path.join(folder, 'local-mac-approval');
  await fs.writeFile(approvalFile, 'invalid');
  assert.equal(await reopened.matches('build-a'), false);
  await reopened.save('build-a');
  await reopened.revoke();
  assert.equal(await localApproval.matches('build-a'), false);

  const download = path.join(folder, 'Downloads');
  const exports = path.join(folder, 'Documents', 'Jasper', 'Exports');
  const backup = path.join(folder, 'backups');
  await fs.mkdir(download);
  await fs.mkdir(exports, { recursive: true });
  const file = path.join(download, 'Review.docx');
  const original = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [
    new TextRun({ text: 'Alpha ', bold: true }), new TextRun({ text: 'budget report', italics: true }),
  ] })] }] }));
  await fs.writeFile(file, original);
  const calls = [];
  const docs = createUserFiles({ homeDir: folder, backupDir: backup, exportDir: exports, writeBlockedRoots: [path.dirname(exports)],
    platform: 'darwin', reviewOpen: async filename => assert.equal(filename, await fs.realpath(file)), run: async (...args) => { calls.push(args); return { stdout: '' }; } });
  const opened = await docs.readFile({ path: 'Downloads/Review.docx', openInApp: true });
  assert(opened.ok, opened.message);
  assert.deepEqual(calls[0].slice(0, 2), ['/usr/bin/open', ['-b', 'com.microsoft.Word', await fs.realpath(file)]]);
  assert.equal(opened.text, undefined);
  const edit = { path: 'Downloads/Review.docx', edit: true, findText: 'Alpha budget', replacement: 'New & approved' };
  const changed = await docs.writeFile(edit);
  assert(changed.ok, changed.message);
  assert((await fs.readFile(changed.backupPath)).equals(original));
  const after = await fs.readFile(file);
  const oldZip = await JSZip.loadAsync(original), newZip = await JSZip.loadAsync(after);
  for (const [name, part] of Object.entries(oldZip.files)) {
    if (!part.dir && name !== 'word/document.xml') assert.deepEqual(await part.async('nodebuffer'), await newZip.file(name).async('nodebuffer'), name);
  }
  const body = new DOMParser().parseFromString(await newZip.file('word/document.xml').async('string'), 'application/xml');
  assert.equal(body.documentElement.textContent, 'New & approved report');
  assert.equal(body.getElementsByTagName('w:b').length, 1);
  assert.equal(body.getElementsByTagName('w:i').length, 1);
  for (const findText of ['different', 'p']) {
    assert.equal((await docs.writeFile({ ...edit, findText })).ok, false);
    assert((await fs.readFile(file)).equals(after));
  }
  await fs.writeFile(path.join(exports, 'Exported.docx'), original);
  assert.equal((await docs.listFiles({ query: 'Exported.docx' })).total, 1);
  assert((await docs.writeFile({ ...edit, path: 'Jasper Exports/Exported.docx' })).ok);
} finally { await fs.rm(folder, { recursive: true, force: true }); }

let mode = 'ask', checks = 0, now = 0, allowed = true;
const consent = createSetupCliConsent({ authorize: async () => ({ allowed }), probe: async () => { checks++; },
  readPreference: async () => mode, savePreference: async value => { mode = value; }, now: () => now });
const origin = 'http://127.0.0.1:3001';
const auto = () => consent({ operation: 'automatic' }, origin);
assert.equal((await auto()).ok, false);
const grant = await consent({ operation: 'prepare', remember: true }, origin);
assert((await consent({ operation: 'commit', token: grant.token }, origin)).ok);
assert.equal(mode, 'enabled');
await auto();
assert.equal(checks, 1);
now += 300000;
await Promise.all([auto(), auto(), auto()]);
assert.equal(checks, 2);
now += 300000; allowed = false;
assert.equal((await auto()).ok, false);
assert.equal(checks, 2);
await consent({ operation: 'disable' }, origin);
assert.equal((await auto()).ok, false);

const parent = new EventEmitter(), child = new EventEmitter();
parent.connected = child.connected = true;
parent.send = data => queueMicrotask(() => child.emit('message', data));
child.send = data => queueMicrotask(() => parent.emit('message', data));
let nativeResponse = 0;
const previews = [];
handoff.attachHandoffReview(parent, { dialog: { showMessageBox: async (_window, options) => { previews.push(options); return { response: nativeResponse }; } },
  getWindow: () => ({ isDestroyed: () => false }) });
await assert.rejects(handoff.requestHandoffReview(child, 'codex', 'Review me', 'first'), /cancelled/);
assert.match(previews[0].detail, /Review me/);
nativeResponse = 1;
await handoff.requestHandoffReview(child, 'document', '/chosen/Board.docx', 'second');
assert.equal(previews[1].detail, '/chosen/Board.docx');
assert.equal(child.listenerCount('message'), 0);

let pane = '';
const prefs = { isTrustedAccessibilityClient: prompt => { assert.equal(prompt, false); return true; }, getMediaAccessStatus: () => 'granted' };
assert.equal(permissions.macPermissionStatus(prefs).disk, 'review');
await permissions.openMacPermission('disk', prefs, { openExternal: async value => { pane = value; } });
assert(pane.endsWith('?Privacy_AllFiles'));
await permissions.openMacPermission('calendars', prefs, { openExternal: async value => { pane = value; } });
assert(pane.endsWith('?Privacy_Calendars'));
await assert.rejects(permissions.openMacPermission('https://example.invalid', prefs, {}));
const thumbnail = { isEmpty: () => false, getSize: () => ({ width: 640, height: 480 }), toJPEG: () => Buffer.from([1, 2, 3]) };
let captures = 0;
const desktopCapturer = { getSources: async options => { captures++; assert.deepEqual(options.types, ['screen']); return [{ thumbnail }]; } };
const shot = await snapshots.capture({ desktopCapturer, systemPreferences: prefs }, { maxEdge: 1440, maxDisplays: 3 });
assert.equal(shot.screens[0].imageBase64, 'AQID');
await assert.rejects(snapshots.capture({ desktopCapturer, systemPreferences: { getMediaAccessStatus: () => 'denied' } }, {}), /Screen/);
assert.equal(captures, 1);

// Guided Mac permissions: fake systemPreferences, desktopCapturer, shell and
// command runner. Nothing here touches this Mac's real privacy settings.
const OWN_ID = 'com.electron.jasper-alpha';
function fakeMac({ status, afterReset = 'not-determined', afterRequest = 'granted', resetFails = false, images = true, bundle = OWN_ID } = {}) {
  const calls = [], opened = [], asked = [], logs = [];
  let current = { ...status };
  let captures = 0;
  const image = { isEmpty: () => !images, getSize: () => images ? { width: 320, height: 200 } : { width: 0, height: 0 } };
  const systemPreferences = {
    getMediaAccessStatus: kind => current[kind] || 'not-determined',
    askForMediaAccess: async kind => { asked.push(kind); current[kind] = afterRequest; return afterRequest === 'granted'; },
  };
  const desktopCapturer = { getSources: async options => {
    captures++;
    assert.deepEqual(options.types, ['screen']);
    if (current.screen !== 'granted') current.screen = afterRequest;
    return [{ thumbnail: image }];
  } };
  const run = async (file, args) => {
    calls.push([file, args]);
    if (resetFails) throw new Error('tccutil: No such bundle identifier');
    const kind = { Microphone: 'microphone', Camera: 'camera', ScreenCapture: 'screen' }[args[1]];
    if (kind) current[kind] = afterReset;
    return { stdout: 'Successfully reset', stderr: '' };
  };
  const deps = { systemPreferences, desktopCapturer, shell: { openExternal: async url => { opened.push(url); } }, run,
    bundleId: async () => bundle, log: message => logs.push(message) };
  return { deps, calls, opened, asked, logs, captures: () => captures, set: (kind, value) => { current[kind] = value; } };
}

// Not determined: the native request runs and nothing is reset.
for (const kind of ['microphone', 'camera']) {
  const mac = fakeMac({ status: Object.fromEntries([[kind, 'not-determined']]) });
  const result = await permissions.requestMacPermission(kind, mac.deps);
  assert.deepEqual(mac.asked, [kind]);
  assert.deepEqual(mac.calls, []);
  assert.deepEqual(mac.opened, []);
  assert.equal(result.ok, true);
  assert.equal(result.status, 'granted');
}
// Declined in the native prompt: never reported as success.
{
  const mac = fakeMac({ status: { microphone: 'not-determined' }, afterRequest: 'denied' });
  const result = await permissions.requestMacPermission('microphone', mac.deps);
  assert.equal(result.ok, false);
  assert.equal(result.next, 'settings');
}
// Denied: reset exactly that service for Jasper's own bundle id, then ask again.
for (const [kind, service] of [['microphone', 'Microphone'], ['camera', 'Camera']]) {
  const mac = fakeMac({ status: Object.fromEntries([[kind, 'denied']]) });
  const result = await permissions.requestMacPermission(kind, mac.deps);
  assert.deepEqual(mac.calls, [['/usr/bin/tccutil', ['reset', service, OWN_ID]]]);
  assert.deepEqual(mac.asked, [kind]);
  assert.equal(result.ok, true);
  assert.equal(result.reset, true);
  assert.deepEqual(mac.opened, []);
}
// The reset never names All, another service or another bundle.
{
  const mac = fakeMac({ status: { camera: 'denied' } });
  await permissions.requestMacPermission('camera', mac.deps);
  const [[file, args]] = mac.calls;
  assert.equal(file, '/usr/bin/tccutil');
  assert.equal(args.length, 3);
  assert(!args.includes('All'));
  await assert.rejects(permissions.requestMacPermission('All', mac.deps), /Unknown permission/);
  await assert.rejects(permissions.requestMacPermission('accessibility', mac.deps), /Unknown permission/);
  assert.equal(mac.calls.length, 1);
}
// Reset failure: open that exact pane, say one sentence, report no success.
for (const [kind, pane] of [['microphone', 'Privacy_Microphone'], ['camera', 'Privacy_Camera'], ['screen', 'Privacy_ScreenCapture']]) {
  const mac = fakeMac({ status: Object.fromEntries([[kind, 'denied']]), resetFails: true });
  const result = await permissions.requestMacPermission(kind, mac.deps);
  assert.equal(mac.calls.length, 1);
  assert.deepEqual(mac.opened, ['x-apple.systempreferences:com.apple.preference.security?' + pane]);
  assert.equal(result.ok, false);
  assert.equal(result.next, 'settings');
  assert.equal(result.openedSettings, true);
  assert.equal(result.message.split(/[.!?](\s|$)/).filter(part => part && part.trim()).length, 1, result.message);
  assert.deepEqual(mac.asked, []);
}
// A build with no identity of its own (dev Electron) never runs tccutil.
{
  const mac = fakeMac({ status: { camera: 'denied' }, bundle: '' });
  const result = await permissions.requestMacPermission('camera', mac.deps);
  assert.deepEqual(mac.calls, []);
  assert.deepEqual(mac.opened, ['x-apple.systempreferences:com.apple.preference.security?Privacy_Camera']);
  assert.equal(result.ok, false);
}
// Restricted by a profile: no reset, open the pane.
{
  const mac = fakeMac({ status: { camera: 'restricted' } });
  const result = await permissions.requestMacPermission('camera', mac.deps);
  assert.deepEqual(mac.calls, []);
  assert.equal(mac.opened.length, 1);
  assert.equal(result.ok, false);
}
// Screen Recording, stale denial: reset ScreenCapture, then a capture attempt
// is the native request. Success needs granted plus a real test image.
{
  const mac = fakeMac({ status: { screen: 'denied' }, afterReset: 'denied' });
  const result = await permissions.requestMacPermission('screen', mac.deps);
  assert.deepEqual(mac.calls, [['/usr/bin/tccutil', ['reset', 'ScreenCapture', OWN_ID]]]);
  assert(mac.captures() >= 2);
  assert.equal(result.ok, true);
  assert.equal(result.next, 'done');
}
// The user has not turned it on yet: guidance, not success.
{
  const mac = fakeMac({ status: { screen: 'denied' }, afterReset: 'denied', afterRequest: 'denied' });
  const result = await permissions.requestMacPermission('screen', mac.deps);
  assert.equal(result.ok, false);
  assert.equal(result.next, 'settings');
  assert.match(result.message, /Quit & Reopen/);
}
// Screen granted but this process cannot capture yet: offer Quit & Reopen.
{
  const mac = fakeMac({ status: { screen: 'granted' }, images: false });
  const result = await permissions.requestMacPermission('screen', mac.deps);
  assert.deepEqual(mac.calls, []);
  assert.equal(result.status, 'granted');
  assert.equal(result.ok, false);
  assert.equal(result.next, 'relaunch');
}
{
  const mac = fakeMac({ status: { screen: 'granted' } });
  assert.equal((await permissions.requestMacPermission('screen', mac.deps)).ok, true);
}
// Jasper's own bundle id comes from its own Info.plist, only when packaged.
{
  const reads = [];
  const run = async (file, args) => { reads.push([file, args]); return { stdout: OWN_ID + '\n' }; };
  const execPath = '/Applications/Jasper Alpha.app/Contents/MacOS/Jasper Alpha';
  assert.equal(await permissions.readOwnBundleId({ run, execPath, packaged: true }), OWN_ID);
  assert.deepEqual(reads, [['/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', '/Applications/Jasper Alpha.app/Contents/Info.plist']]]);
  assert.equal(await permissions.readOwnBundleId({ run, execPath, packaged: false }), '');
  assert.equal(await permissions.readOwnBundleId({ run, execPath: '/usr/local/bin/node', packaged: true }), '');
  assert.equal(await permissions.readOwnBundleId({ run: async () => ({ stdout: 'All; rm -rf /' }), execPath, packaged: true }), '');
  assert.equal(reads.length, 1);
}
console.log('Desktop navigation, Codex drafts, Word edits and backups, CLI consent, Mac privacy settings, guided Mac permissions and screen snapshots passed.');
