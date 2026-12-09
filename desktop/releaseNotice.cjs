// Tells testers when a newer Jasper is published on GitHub and offers a
// Download button. It never downloads or installs anything itself: the button
// opens the release's installer in the browser, and the tester replaces the app.
//
// This is the update path for unsigned builds. The signed in-app updater
// (updates.cjs) needs a Developer ID signature that these builds do not have.

const fs = require('node:fs/promises');
const path = require('node:path');
const semver = require('semver');

const DEFAULT_REPO = 'ghood82/jasper-local-assistant';
const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const STATE_FILE = 'release-notice.json';

function cleanNotes(notes) {
  const normalized = String(notes || '').replace(/\r\n?|\u2028|\u2029/g, '\n')
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n').trim();
  const lines = normalized.split('\n');
  const characters = Array.from(lines.slice(0, 12).join('\n'));
  const clipped = lines.length > 12 || characters.length > 1200;
  return `${characters.slice(0, 1200).join('')}${clipped ? '\n…' : ''}`;
}

const versionOf = tag => semver.valid(semver.clean(String(tag || ''), { loose: false }) || '');

// Only links inside this repository's releases are ever opened.
function trustedReleaseUrl(value, repo) {
  let url;
  try { url = new URL(String(value)); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.search || url.hash) return null;
  const prefix = `/${repo}/releases/`;
  if (!url.pathname.startsWith(prefix) || url.pathname.includes('..')) return null;
  return url.href;
}

function pickInstaller(release, repo, arch) {
  const installers = (Array.isArray(release.assets) ? release.assets : [])
    .filter(asset => /\.dmg$/i.test(asset?.name || '') && trustedReleaseUrl(asset.browser_download_url, repo));
  for (const target of [arch, 'universal']) {
    const matches = installers.filter(asset => asset.name.toLowerCase().split(/[^a-z0-9]+/).includes(target));
    if (matches.length === 1) return trustedReleaseUrl(matches[0].browser_download_url, repo);
  }
  return null;
}

// Returns the newest published release that is newer than `currentVersion`,
// or null. Drafts never count; betas do, because testers run betas.
function newestRelease(releases, { currentVersion, repo, arch }) {
  const current = semver.valid(currentVersion);
  if (!current || !Array.isArray(releases)) return null;
  let best = null;
  for (const release of releases) {
    if (!release || release.draft) continue;
    const version = versionOf(release.tag_name);
    const page = trustedReleaseUrl(release.html_url, repo);
    if (!version || !page || !semver.gt(version, current)) continue;
    if (best && !semver.gt(version, best.version)) continue;
    best = { version, page, installer: pickInstaller(release, repo, arch), notes: cleanNotes(release.body) };
  }
  return best;
}

class ReleaseNotice {
  constructor({ app, dialog, shell, fetch = globalThis.fetch, repo = DEFAULT_REPO, currentVersion,
    stateDir, arch = process.arch, now = () => Date.now(), timeoutMs = 15000, log = () => {} }) {
    Object.assign(this, { app, dialog, shell, fetch, repo, currentVersion, stateDir, arch, now, timeoutMs, log });
    this.checking = null;
    this.dialogOpen = false;
  }

  async readState() {
    try { return JSON.parse(await fs.readFile(path.join(this.stateDir, STATE_FILE), 'utf8')) || {}; }
    catch { return {}; }
  }

  async writeState(state) {
    try {
      await fs.mkdir(this.stateDir, { recursive: true });
      await fs.writeFile(path.join(this.stateDir, STATE_FILE), `${JSON.stringify(state)}\n`, 'utf8');
    } catch (error) { this.log('Could not save the update check time.', { message: error.message }); }
  }

  async fetchNewest() {
    const response = await this.fetch(`https://api.github.com/repos/${this.repo}/releases?per_page=30`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Jasper-Update-Check', 'X-GitHub-Api-Version': '2022-11-28' },
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return newestRelease(await response.json(), { currentVersion: this.currentVersion, repo: this.repo, arch: this.arch });
  }

  // Resume from the persisted check time after a restart, then keep checking
  // while Jasper stays open. Only one timeout is pending at a time.
  startBackgroundChecks(timers = globalThis) {
    let stopped = false;
    let timer;
    const schedule = delay => {
      timer = timers.setTimeout(tick, delay);
      timer.unref?.();
    };
    const tick = async () => {
      const startedAt = this.now();
      let delay = CHECK_INTERVAL_MS;
      try {
        await this.checkInBackground();
        const state = await this.readState();
        // An overdue timestamp from before this tick means persistence failed.
        // Use the attempt time in that case so a disk error cannot cause a retry loop.
        const savedAt = Number(state.lastCheck);
        const checkedAt = savedAt > startedAt - CHECK_INTERVAL_MS ? savedAt : startedAt;
        delay = Math.max(0, Math.min(CHECK_INTERVAL_MS, checkedAt + CHECK_INTERVAL_MS - this.now()));
      } catch (error) {
        this.log('Background update notice failed.', { message: error.message });
      }
      if (!stopped) schedule(delay);
    };
    schedule(20_000);
    return () => {
      stopped = true;
      timers.clearTimeout(timer);
    };
  }

  // Background check: at most once a day, quiet when nothing is new or the
  // check fails. Shows the notice only for a version not yet announced today.
  async checkInBackground() {
    if (this.checking) return this.checking;
    this.checking = (async () => {
      const state = await this.readState();
      const age = this.now() - Number(state.lastCheck);
      if (age >= 0 && age < CHECK_INTERVAL_MS) return null;
      let release = null;
      try { release = await this.fetchNewest(); }
      catch (error) { this.log('Update check failed.', { message: error.message }); }
      await this.writeState({ ...state, lastCheck: this.now() });
      if (release && !this.app.isQuitting) await this.offer(release);
      return release;
    })().finally(() => { this.checking = null; });
    return this.checking;
  }

  // "Check for Updates…" from the menu: always checks and always answers.
  async checkNow() {
    let release;
    try { release = await this.fetchNewest(); }
    catch (error) {
      this.log('Update check failed.', { message: error.message });
      return this.message('Jasper couldn’t check for updates', 'Check your internet connection and try again.', 'warning');
    }
    await this.writeState({ ...(await this.readState()), lastCheck: this.now() });
    if (!release) return this.message('Jasper is up to date', `You have the newest version (${this.currentVersion}).`);
    return this.offer(release);
  }

  async message(message, detail, type = 'info') {
    if (this.dialogOpen) return null;
    this.dialogOpen = true;
    try { await this.dialog.showMessageBox({ type, title: 'Jasper Updates', message, detail, buttons: ['OK'], noLink: true }); }
    finally { this.dialogOpen = false; }
    return null;
  }

  async offer(release) {
    if (this.dialogOpen) return release;
    this.dialogOpen = true;
    let response;
    try {
      const steps = release.installer
        ? 'After it downloads, open it, then drag Jasper into Applications and choose Replace. Your settings and memory are kept.'
        : 'Open the release page to check which downloads are available for your Mac.';
      response = await this.dialog.showMessageBox({
        type: 'info', title: 'Jasper Updates', message: `Jasper ${release.version} is available`,
        detail: `You have ${this.currentVersion}.\n\n${release.notes ? `${release.notes}\n\n` : ''}${steps}`,
        buttons: [release.installer ? 'Download' : 'View Release', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
      });
    } finally { this.dialogOpen = false; }
    if (response?.response === 0) {
      const url = release.installer || release.page;
      if (trustedReleaseUrl(url, this.repo)) {
        try {
          await this.shell.openExternal(url);
        } catch (error) {
          this.log('Could not open the release in the browser.', { message: error.message });
          await this.message('Jasper couldn’t open your browser', `Open this release page in your browser:\n${release.page}`, 'warning');
        }
      }
    }
    return release;
  }
}

module.exports = { ReleaseNotice, newestRelease, trustedReleaseUrl, cleanNotes, DEFAULT_REPO, CHECK_INTERVAL_MS };
