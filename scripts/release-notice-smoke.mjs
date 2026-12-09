// Smoke checks for the GitHub release notice used by unsigned builds.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ReleaseNotice, newestRelease, trustedReleaseUrl, cleanNotes, CHECK_INTERVAL_MS } = require('../desktop/releaseNotice.cjs');

const repo = 'ghood82/jasper-local-assistant';
const page = tag => `https://github.com/${repo}/releases/tag/${tag}`;
const asset = (tag, name) => ({ name, browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}` });
const release = (tag, extra = {}) => ({ tag_name: tag, html_url: page(tag), draft: false, body: `Notes for ${tag}`, assets: [], ...extra });

// Only this repository's release links are trusted.
assert.equal(trustedReleaseUrl(page('v1.0.0'), repo), page('v1.0.0'));
for (const bad of [
  'http://github.com/ghood82/jasper-local-assistant/releases/tag/v1',
  'https://github.com/someone-else/jasper-local-assistant/releases/tag/v1',
  'https://evil.example/ghood82/jasper-local-assistant/releases/tag/v1',
  'https://github.com/ghood82/jasper-local-assistant/releases/../../evil',
  'https://github.com/ghood82/jasper-local-assistant/releases/tag/v1?x=1',
  'https://user:pass@github.com/ghood82/jasper-local-assistant/releases/tag/v1',
  'not a url',
]) assert.equal(trustedReleaseUrl(bad, repo), null, bad);

// The newest newer release wins; drafts, older versions and bad tags do not.
const releases = [
  release('v0.1.0-beta.1'),
  release('v0.1.0-beta.3', { draft: true }),
  release('v0.1.0-beta.2', { assets: [asset('v0.1.0-beta.2', 'Jasper Alpha-darwin-arm64.dmg'), asset('v0.1.0-beta.2', 'Jasper Alpha-darwin-x64.dmg')] }),
  release('not-a-version'),
  release('v0.0.9'),
  release('v9.9.9', { html_url: 'https://evil.example/release' }),
];
const found = newestRelease(releases, { currentVersion: '0.1.0-beta.1', repo, arch: 'arm64' });
assert.equal(found.version, '0.1.0-beta.2');
assert.equal(found.page, page('v0.1.0-beta.2'));
assert.match(found.installer, /darwin-arm64\.dmg$/, 'the installer for this Mac is chosen');
assert.equal(newestRelease(releases, { currentVersion: '0.1.0-beta.1', repo, arch: 'x64' }).installer.endsWith('x64.dmg'), true);
const armOnly = release('v0.2.0', { assets: [asset('v0.2.0', 'Jasper-Alpha-arm64.dmg')] });
const onIntel = { currentVersion: '0.1.0', repo, arch: 'x64' };
assert.equal(newestRelease([armOnly], onIntel).installer, null, 'Intel falls back to the release page for an arm64-only release');
const universal = release('v0.2.0', { assets: [...armOnly.assets, asset('v0.2.0', 'Jasper-Alpha-universal.dmg')] });
assert.match(newestRelease([universal], onIntel).installer, /universal\.dmg$/);
assert.match(newestRelease([universal], { ...onIntel, arch: 'arm64' }).installer, /arm64\.dmg$/);
assert.equal(newestRelease(releases, { currentVersion: '0.1.0-beta.2', repo, arch: 'arm64' }), null, 'nothing newer');
assert.equal(newestRelease([release('v0.1.0')], { currentVersion: '0.1.0-beta.9', repo, arch: 'arm64' }).version, '0.1.0', 'a final release beats its betas');
assert.equal(newestRelease([release('v0.2.0', { assets: [{ name: 'x.dmg', browser_download_url: 'https://evil.example/x.dmg' }] })],
  { currentVersion: '0.1.0', repo, arch: 'arm64' }).installer, null, 'a foreign download falls back to the release page');
assert.equal(newestRelease(releases, { currentVersion: 'garbage', repo, arch: 'arm64' }), null);
assert.equal(cleanNotes('a\u202eb\n\n\n\nc'), 'ab\n\nc', 'notes lose control characters and extra blank lines');

// The notice itself, with a fake GitHub, dialog and browser.
const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-release-notice-'));
let now = 1_000_000_000_000;
let fetches = 0;
let reply = () => ({ ok: true, status: 200, json: async () => releases });
const shown = [];
const opened = [];
let answer = 0;
const notice = new ReleaseNotice({
  app: {}, repo, currentVersion: '0.1.0-beta.1', stateDir, arch: 'arm64', now: () => now,
  fetch: async (url, options) => {
    fetches += 1;
    assert.equal(url, `https://api.github.com/repos/${repo}/releases?per_page=30`);
    assert.equal(options.redirect, 'error');
    return reply();
  },
  dialog: { showMessageBox: async options => { shown.push(options); return { response: answer }; } },
  shell: { openExternal: async url => { opened.push(url); } },
});

let result = await notice.checkInBackground();
assert.equal(result.version, '0.1.0-beta.2');
assert.equal(shown.at(-1).message, 'Jasper 0.1.0-beta.2 is available');
assert.deepEqual(shown.at(-1).buttons, ['Download', 'Later']);
assert.match(shown.at(-1).detail, /You have 0\.1\.0-beta\.1/);
assert.match(opened.at(-1), /releases\/download\/v0\.1\.0-beta\.2\/Jasper%20Alpha-darwin-arm64\.dmg$/, 'Download opens the installer');

result = await notice.checkInBackground();
assert.equal(result, null, 'the background check runs at most once a day');
assert.equal(fetches, 1);

now += CHECK_INTERVAL_MS + 1;
answer = 1;
await notice.checkInBackground();
assert.equal(fetches, 2, 'a day later it checks again');
assert.equal(opened.length, 1, 'Later opens nothing');

now += CHECK_INTERVAL_MS + 1;
reply = () => { throw new Error('offline'); };
const shownBefore = shown.length;
assert.equal(await notice.checkInBackground(), null, 'a failed background check stays quiet');
assert.equal(shown.length, shownBefore);

// The menu check always answers.
await notice.checkNow();
assert.equal(shown.at(-1).message, 'Jasper couldn’t check for updates');
reply = () => ({ ok: true, status: 200, json: async () => [release('v0.1.0-beta.1')] });
await notice.checkNow();
assert.equal(shown.at(-1).message, 'Jasper is up to date');
reply = () => ({ ok: false, status: 403, json: async () => ({}) });
await notice.checkNow();
assert.equal(shown.at(-1).message, 'Jasper couldn’t check for updates', 'a GitHub error is reported, not treated as up to date');

// Launch Services can fail after the tester chooses Download.
reply = () => ({ ok: true, json: async () => releases });
answer = 0;
notice.shell.openExternal = async () => { throw new Error('No browser available'); };
await notice.checkNow();
assert.match(shown.at(-1).message, /browser/i);
assert.ok(shown.at(-1).detail.includes(found.page));

// Reopening partway through the day waits only for the remaining time. Leaving
// Jasper open triggers subsequent checks, and quitting clears the pending timer.
let pending = null;
const timers = {
  setTimeout(callback, delay) { pending = { callback, delay }; return pending; },
  clearTimeout(timer) { assert.equal(timer, pending); pending = null; },
};
const stop = notice.startBackgroundChecks(timers);
const advance = async () => {
  const timer = pending;
  now += timer.delay;
  await timer.callback();
};
answer = 1;
const beforeScheduled = fetches;
now += CHECK_INTERVAL_MS / 2;
assert.equal(pending.delay, 20_000);
await advance();
assert.equal(fetches, beforeScheduled);
assert.equal(pending.delay, CHECK_INTERVAL_MS / 2 - 20_000);
await advance();
assert.equal(fetches, beforeScheduled + 1);
assert.equal(pending.delay, CHECK_INTERVAL_MS);
await advance();
assert.equal(fetches, beforeScheduled + 2);
const showDialog = notice.dialog.showMessageBox;
notice.dialog.showMessageBox = async options => {
  now += CHECK_INTERVAL_MS + 1;
  return showDialog(options);
};
await advance();
assert.equal(pending.delay, 0, 'a check that became due while Later was displayed runs after dismissal');
notice.dialog.showMessageBox = showDialog;
await advance();
assert.equal(pending.delay, CHECK_INTERVAL_MS);
stop();
assert.equal(pending, null);

// Desktop wiring: the menu uses the notice unless signed updates are enabled,
// and only packaged unsigned builds check in the background.
const main = await fs.readFile(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
assert.match(main, /label: 'Check for Updates…', click: \(\) => \{ void showUpdates\(\); \}/);
assert.match(main, /if \(await signedUpdatesEnabled\(lastAppRoot\)\) await desktopUpdates\?\.show\(\);\s+else await releaseNotice\?\.checkNow\(\);/);
assert.match(main, /if \(app\.isPackaged && !\(await signedUpdatesEnabled\(appRoot\)\)\) \{/);

assert.match(main, /app\.once\('before-quit', releaseNotice\.startBackgroundChecks\(\)\)/);

await fs.rm(stateDir, { recursive: true, force: true });
console.log('Release notice checks passed: newest GitHub release, trusted links only, daily quiet check, Download opens the installer.');
