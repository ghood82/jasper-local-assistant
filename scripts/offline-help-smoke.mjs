import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import help from '../desktop/offlineHelp.cjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'desktop/help');
const files = help.helpPaths(directory);
const indexUrl = pathToFileURL(files.index).href;
const cssUrl = pathToFileURL(files.style).href;
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-offline-help-'));
let count = 0;
async function test(name, fn) { await fn(); console.log(`PASS ${name}`); count++; }
function event(details = {}) { return { prevented: false, preventDefault() { this.prevented = true; }, ...details }; }
function fixture(dir = directory) {
  const windows = [], errors = [], partitions = [];
  const helpSession = new EventEmitter();
  helpSession.webRequest = { onBeforeRequest(_filter, callback) { helpSession.beforeRequest = callback; } };
  for (const name of ['setPermissionRequestHandler', 'setPermissionCheckHandler', 'setDevicePermissionHandler', 'setDisplayMediaRequestHandler']) {
    helpSession[name] = handler => { helpSession[name + 'Value'] = handler; };
  }
  class Window extends EventEmitter {
    constructor(options) { super(); this.options = options; this.destroyed = false; this.loads = []; this.webContents = new EventEmitter(); this.webContents.getURL = () => this.currentUrl || '';
      this.webContents.setWindowOpenHandler = handler => { this.openHandler = handler; }; windows.push(this); }
    isDestroyed() { return this.destroyed; }
    async loadFile(file, options) { this.loads.push({ file, options }); this.currentUrl = `${pathToFileURL(file).href}#${options.hash}`; }
    show() { this.shown = true; }
    focus() { this.focused = true; }
    close() { this.destroy(); }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const api = help.createOfflineHelp({ BrowserWindow: Window,
    session: { fromPartition(name, options) { partitions.push({ name, options }); return helpSession; } },
    dialog: { showErrorBox(...args) { errors.push(args); } }, directory: dir });
  return { api, windows, errors, partitions, helpSession };
}
try {
  await test('only bundled HTML, stylesheet and named sections are allowed', () => {
    assert.equal(help.allowedHelpUrl(indexUrl, files), true);
    assert.equal(help.allowedHelpUrl(`${indexUrl}#data-use`, files, { navigation: true }), true);
    assert.equal(help.allowedHelpUrl(cssUrl, files), true);
    for (const url of [cssUrl, 'https://example.invalid/', 'http://127.0.0.1:8787/', 'data:text/html,hello',
      'javascript:alert(1)', 'file:///etc/passwd', `${indexUrl}?private=yes`, `${indexUrl}#unknown`,
      pathToFileURL(path.join(directory, '../main.cjs')).href]) {
      assert.equal(help.allowedHelpUrl(url, files, { navigation: true }), false, url);
    }
  });
  await test('native help window has no page scripts, preload, privileges or persistent session', async () => {
    const f = fixture(); const window = await f.api.open('data-use');
    assert.equal(f.windows.length, 1); assert.equal(window.loads[0].options.hash, 'data-use');
    assert.equal(window.shown, true); assert.equal(window.focused, true);
    assert.equal(f.partitions[0].name.startsWith('persist:'), false); assert.equal(f.partitions[0].options.cache, false);
    const preferences = window.options.webPreferences;
    assert.equal(preferences.javascript, false); assert.equal(preferences.nodeIntegration, false);
    assert.equal(preferences.sandbox, true); assert.equal(preferences.contextIsolation, true);
    assert.equal(preferences.webSecurity, true); assert.equal(preferences.webviewTag, false);
    assert.equal(preferences.preload, undefined); assert.equal(preferences.devTools, false);
    assert.equal(preferences.spellcheck, false); assert.equal(preferences.navigateOnDragDrop, false);
    await f.api.open('support'); assert.equal(f.windows.length, 1); assert.equal(window.loads.at(-1).options.hash, 'support');
    const loadCount = window.loads.length; await f.api.open('support'); assert.equal(window.loads.length, loadCount);
    await f.api.open('https://example.invalid/'); assert.equal(window.loads.at(-1).options.hash, 'start');
  });
  await test('network, permissions, download, popup and frame escapes are rejected', async () => {
    const f = fixture(); const window = await f.api.open();
    for (const url of ['https://example.invalid/', 'http://127.0.0.1:8787/', 'file:///etc/passwd']) {
      let result; f.helpSession.beforeRequest({ url }, value => { result = value; }); assert.deepEqual(result, { cancel: true });
    }
    let result; f.helpSession.beforeRequest({ url: cssUrl }, value => { result = value; }); assert.deepEqual(result, { cancel: false });
    let permission; f.helpSession.setPermissionRequestHandlerValue(null, 'media', value => { permission = value; }); assert.equal(permission, false);
    assert.equal(f.helpSession.setPermissionCheckHandlerValue(), false); assert.equal(f.helpSession.setDevicePermissionHandlerValue(), false);
    f.helpSession.setDisplayMediaRequestHandlerValue({}, value => { permission = value; }); assert.deepEqual(permission, {});
    const download = event(); f.helpSession.emit('will-download', download); assert.equal(download.prevented, true);
    assert.deepEqual(window.openHandler({ url: indexUrl }), { action: 'deny' });
    for (const [name, details] of [['will-navigate', { url: 'https://example.invalid/' }],
      ['will-frame-navigate', { url: indexUrl, isMainFrame: false }], ['will-redirect', { url: indexUrl }], ['will-attach-webview', {}]]) {
      const attempted = event(details); window.webContents.emit(name, attempted); assert.equal(attempted.prevented, true, name);
    }
    const internal = event({ url: `${indexUrl}#support`, isMainFrame: true });
    window.webContents.emit('will-frame-navigate', internal); assert.equal(internal.prevented, false);
  });
  await test('Escape closes only help and simultaneous opens use one window', async () => {
    const f = fixture(); await Promise.all([f.api.open('start'), f.api.open('support')]);
    assert.equal(f.windows.length, 1); const window = f.windows[0];
    assert.equal(window.loads.at(-1).options.hash, 'support');
    const escape = event(); window.webContents.emit('before-input-event', escape, { type: 'keyDown', key: 'Escape' });
    assert.equal(escape.prevented, true); assert.equal(window.isDestroyed(), true);
    await f.api.open(); assert.equal(f.windows.length, 2);
  });
  await test('missing assets give a local error without a website fallback', async () => {
    const f = fixture(path.join(temporary, 'missing')); assert.equal(await f.api.open(), null);
    assert.equal(f.windows.length, 0); assert.equal(f.partitions.length, 0); assert.equal(f.errors.length, 1);
    assert.doesNotMatch(f.errors[0].join(' '), /https?:/);
  });
  await test('packaged resource layout resolves offline assets without a dev server', async () => {
    const packagedHelp = path.join(temporary, 'Jasper Alpha.app/Contents/Resources/app/desktop/help');
    await fs.mkdir(packagedHelp, { recursive: true });
    for (const file of ['index.html', 'help.css']) await fs.copyFile(path.join(directory, file), path.join(packagedHelp, file));
    const f = fixture(packagedHelp); const window = await f.api.open('data-use');
    assert.equal(window.loads[0].file, path.join(packagedHelp, 'index.html')); assert.equal(f.errors.length, 0);
  });
  await test('later asset failure preserves already loaded Help', async () => {
    const dir = path.join(temporary, 'later-failure'); await fs.mkdir(dir);
    for (const name of ['index.html', 'help.css']) await fs.copyFile(path.join(directory, name), path.join(dir, name));
    const f = fixture(dir); const window = await f.api.open();
    await fs.rm(path.join(dir, 'help.css'));
    assert.equal(await f.api.open('support'), null); assert.equal(window.isDestroyed(), false); assert.equal(window.shown, true);
    assert.equal(f.errors.length, 1);
  });
  await test('closing main quits even while Help remains open', async () => {
    const f = fixture(); const helpWindow = await f.api.open();
    const mainWindow = new EventEmitter(); let quits = 0;
    help.quitWithMainWindow(mainWindow, { quit() { quits++; } });
    mainWindow.emit('closed'); assert.equal(quits, 1); assert.equal(helpWindow.isDestroyed(), false);
    const source = await fs.readFile(path.join(root, 'desktop/main.cjs'), 'utf8');
    const start = source.slice(source.indexOf('async function start() {'));
    const menuIndex = start.indexOf('installApplicationMenu();'), setupIndex = start.indexOf('createSetupWindowIfNeeded()');
    assert(menuIndex >= 0 && setupIndex >= 0 && menuIndex < setupIndex, 'Jasper menu must precede any setup window');
    assert.equal(start.match(/installApplicationMenu\(\);/g)?.length, 1);
    assert.match(source, /quitWithMainWindow\(mainWindow, app\)/);
  });
  await test('packaging refuses missing or non-regular Help assets', async () => {
    await help.assertHelpAssets(root);
    const absent = path.join(temporary, 'missing-package');
    await assert.rejects(help.assertHelpAssets(absent), /Bundled Help.*index.html/);
    await fs.mkdir(path.join(absent, 'desktop/help'), { recursive: true });
    await fs.symlink(files.index, path.join(absent, 'desktop/help/index.html'));
    await fs.copyFile(files.style, path.join(absent, 'desktop/help/help.css'));
    await assert.rejects(help.assertHelpAssets(absent), /regular/);
    await fs.unlink(path.join(absent, 'desktop/help/index.html'));
    await fs.writeFile(path.join(absent, 'desktop/help/index.html'), '');
    await assert.rejects(help.assertHelpAssets(absent), /complete/);
    await fs.writeFile(path.join(absent, 'desktop/help/index.html'), 'x'.repeat(150));
    await assert.rejects(help.assertHelpAssets(absent), /complete/);
    const html = await fs.readFile(files.index, 'utf8');
    for (const [component, labels] of [['OffboardingPanel', ['Uninstall & Data', 'Archive selected data', 'Permanently delete selected data', 'Schedule permanent deletion', 'Cancel pending deletion']], ['AdminControlsPanel', ['Admin Controls', 'Create local diagnostics']]]) {
      const source = await fs.readFile(path.join(root, `components/${component}.tsx`), 'utf8');
      for (const label of labels) { assert(source.includes(label)); assert(html.replaceAll('&amp;', '&').includes(label)); }
    }
    assert(!html.includes('controls controls'));
    assert(!html.includes('About menu'));
    const packager = await fs.readFile(path.join(root, 'scripts/package-alpha-mac.mjs'), 'utf8');
    assert(packager.includes('--ignore=^/tests($|/)'));
    assert(packager.includes('/^tests(?:\\/|$)/'));
  });
  if (process.argv.includes('--browser')) await test('offline browser renders factual guidance, keyboard topics and narrow layouts', async () => {
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true, viewport: { width: 420, height: 740 } });
      await context.route('**/*', async route => {
        const url = route.request().url();
        if (help.allowedHelpUrl(url, files)) await route.continue(); else await route.abort();
      });
      const page = await context.newPage();
      await page.goto(indexUrl);
      assert.match(await page.title(), /Jasper Help/);
      assert.equal(await page.locator('script, iframe, form, img, video, audio, object, embed').count(), 0);
      assert.equal(await page.locator('link[rel="stylesheet"]').count(), 1);
      assert.match(await page.locator('#data-use').innerText(), /not a final operator privacy notice/);
      assert.match(await page.locator('#support').innerText(), /contact and response schedule have not been configured/);
      assert.match(await page.locator('#data-controls').innerText(), /archive is not permanent deletion/);
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '#start');
      await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
      assert.equal(new URL(page.url()).hash, '#data-use');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.emulateMedia({ colorScheme: 'dark' });
      assert.equal(await page.locator('html').evaluate(element => getComputedStyle(element).backgroundColor), 'rgb(21, 33, 43)');
      await context.close();
    } finally { await browser.close(); }
  });
  console.log(`${count} offline-help checks passed. No Jasper runtime or external site was launched. Electron window hooks used fakes; --browser separately enables isolated offline Chromium acceptance.`);
} finally { await fs.rm(temporary, { recursive: true, force: true }); }
