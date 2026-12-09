import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { Readable } from 'node:stream';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import vm from 'node:vm';
import ts from 'typescript';
import { promisify } from 'node:util';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { shutdownBudget } = require('../server/shutdownBudget.cjs');
const { stopOwnedStartupHelper } = require('../desktop/helperStartup.cjs');
const releaseIdentity = require('../desktop/releaseIdentity.cjs');
const macArtifacts = process.argv.includes('--mac-artifacts');
if (process.argv.slice(2).some(argument => argument !== '--mac-artifacts')) throw new Error('Unknown update smoke option.');
if (macArtifacts && process.platform !== 'darwin') throw new Error('Mac artifact acceptance requires macOS (ditto/plutil).');
import policy from '../desktop/updatePolicy.cjs';
import { DesktopUpdates, waitForOwnedHelper, safeError, createVersionedMacUpdater } from '../desktop/updates.cjs';
const run = promisify(execFile);
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-update-smoke-'));
const config = { schema: 'jasper.updates.v1', enabled: true, channel: 'beta', teamId: 'AAAAAAAAAA',
  bundleId: 'org.fixture.jasper', appBundleName: 'Jasper Alpha.app', dataSchema: 1,
  feeds: { beta: 'https://updates.fixture.org/beta/', stable: 'https://updates.fixture.org/stable/' } };
const context = { config, currentVersion: '0.1.0-beta.1', arch: 'arm64', systemVersion: '24.0.0' };
const freshInfo = () => ({ version: '0.1.0-beta.2', files: [{ url: 'Jasper-0.1.0-beta.2-arm64.zip', size: 12, sha512: Buffer.alloc(64, 1).toString('base64') }],
  releaseNotes: 'Synthetic release notes.', minimumSystemVersion: '23.0.0', jasper: {
    schema: 'jasper.updateRelease.v1', channel: 'beta', platform: 'darwin', arch: 'arm64',
    dataSchema: 1, minimumAppVersion: '0.1.0-beta.1', sourceCommit: 'a'.repeat(40) } });
let cases = 0;
async function test(name, fn) { await fn(); cases++; console.log(`PASS ${name}`); }
const fail = (fn, code) => assert.throws(fn, error => error.code === code);
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const mainSource = await fs.readFile(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
const mainAst = ts.createSourceFile('main.cjs', mainSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
assert.equal(mainAst.parseDiagnostics.length, 0, 'The actual desktop main must parse');
const mainFunction = name => {
  const matches = mainAst.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.equal(matches.length, 1, `Locate the real ${name} function`);
  return matches[0];
};
const startupStatements = mainFunction('start').body.statements;
const updateState = startupStatements.filter(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(item => ts.isIdentifier(item.name) && item.name.text === 'updateHelperShutdownStarted'));
const updateRegistration = startupStatements.filter(node => ts.isExpressionStatement(node)
  && ts.isBinaryExpression(node.expression) && node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken
  && ts.isIdentifier(node.expression.left) && node.expression.left.text === 'desktopUpdates'
  && ts.isNewExpression(node.expression.right) && node.expression.right.expression.getText(mainAst) === 'DesktopUpdates');
assert.equal(updateState.length, 1, 'Locate update shutdown state');
assert.equal(updateRegistration.length, 1, 'Locate the real update registration');
const fixtureSource = [...['ensureLocalAgent', 'localAgentChildAlive', 'stopAll'].map(mainFunction), ...updateState, ...updateRegistration]
  .map(node => node.getText(mainAst)).join('\n');
function mainUpdateFixture(overrides = {}) {
  // Execute the real registration closures and recovery/quit functions, without
  // importing Electron, running app startup or touching an actual helper/profile.
  const observed = { watchdogs: 0, spawns: 0, cleared: 0, waitBudgets: [], quitChildren: [], rejections: [] };
  const budget = shutdownBudget({}); // No host .env or personal timeout settings.
  const sandbox = { app: { isQuitting: false }, appRoot: '/fixture', uiUrl: 'http://127.0.0.1:1', uiPort: 1, logsDir: temp,
    dialog: {}, createVersionedMacUpdater() {}, shutdownBudget: () => budget,
    waitForOwnedHelper: (child, timeoutMs) => {
      assert.equal(timeoutMs, budget.supervisorMs, 'Update shutdown must receive the shared supervisor budget');
      observed.waitBudgets.push(timeoutMs);
      return waitForOwnedHelper(child, 30); // Only shorten the disposable fixture clock.
    },
    stopOwnedStartupHelper: (child, options) => {
      assert(options.graceMs > 0 && options.graceMs <= budget.supervisorMs, 'Quit passes the remaining shared deadline to each owned child');
      observed.quitChildren.push(child);
      return stopOwnedStartupHelper(child, { graceMs: 100, killWaitMs: 100 });
    },
    UpdateError: policy.UpdateError, releaseIdentity, agentRecovery: { canAttempt: () => true }, agentIdentityFailureReason: null,
    readinessReporter: { reject: reason => observed.rejections.push(reason) },
    macSpeech: { reset() {} },
    DesktopUpdates: class { constructor(options) { return options; } }, desktopUpdates: null, agentRestartTimer: 1,
    ownsLocalAgent: true, localAgent: null, barehandsHelper: null, barehandsStarting: null, barehandsRenderWindow: null, staticServer: null, agentLogFd: null,
    setTimeout, clearTimeout,
    activeAgentPort: 1, agentLogPath: null, log() {}, clearInterval() { observed.cleared++; },
    startAgentWatchdog() { observed.watchdogs++; }, waitForAgentHealth: async () => false,
    spawnLocalAgent() { observed.spawns++; return null; }, ...overrides };
  const bindings = vm.runInNewContext(`${fixtureSource}\n({ options: desktopUpdates, ensureLocalAgent, localAgentChildAlive, stopAll })`, sandbox);
  return { ...bindings, sandbox, observed };
}
async function disposableChild(onTerm = 'process.exit(0)') {
  const child = spawn(process.execPath, ['-e', `${onTerm === null ? '' : `process.on('SIGTERM', () => { ${onTerm} });`}process.stdout.write('ready\\n');setInterval(() => {}, 1000)`],
    { env: { HOME: temp, PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe'] });
  await once(child.stdout, 'data');
  return child;
}
async function cleanChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit'); child.kill('SIGKILL'); await exit; // Only disposable fixture teardown.
}
function fixture(overrides = {}) {
  const updater = new EventEmitter();
  updater.checks = 0; updater.downloads = 0; updater.installs = 0; updater.closedProxies = 0;
  updater.closeServerIfExists = () => { updater.closedProxies++; };
  updater.netSession = { webRequest: { onBeforeRequest(_filter, handler) { updater.requestFilter = handler; } }, closeAllConnections: async () => {} };
  updater.setFeedURL = value => { updater.feed = value; };
  const result = { isUpdateAvailable: true, updateInfo: freshInfo(), cancellationToken: { cancel() { this.cancelled = true; } } };
  updater.checkForUpdates = async () => { updater.checks++; return result; };
  updater.downloadUpdate = async token => { updater.downloads++; assert.equal(token, result.cancellationToken); updater.emit('update-downloaded', { downloadedFile: '/synthetic/update.zip' }); return []; };
  updater.quitAndInstall = () => { updater.installs++; };
  let stopped = 0, restored = 0, verified = 0;
  const controller = new DesktopUpdates({ app: { isPackaged: true, getVersion: () => context.currentVersion }, appRoot: '/Synthetic.app/Contents/Resources/app',
    config, platform: 'darwin', arch: context.arch, systemVersion: context.systemVersion,
    dialog: { showMessageBox: async () => ({ response: 1 }) }, createUpdater: () => updater,
    readIdentity: () => ({ version: context.currentVersion, dirty: false }),
    preflight: async () => {}, verify: async () => { verified++; },
    stopHelpers: async () => { stopped++; }, restoreHelpers: async () => { restored++; }, ...overrides });
  return { controller, updater, result, counts: () => ({ stopped, restored, verified }) };
}
async function pinnedFixture(fn) {
  const profile = await fs.mkdtemp(path.join(temp, 'pinned-profile-'));
  const native = new EventEmitter();
  const observed = { checks: 0, installs: 0, requests: [], profile };
  native.setFeedURL = value => { observed.feed = value; };
  native.checkForUpdates = () => { observed.checks++; };
  native.quitAndInstall = () => { observed.installs++; };
  const session = { webRequest: { onBeforeRequest() {} }, closeAllConnections: async () => {} };
  const electron = {
    autoUpdater: native, session: { fromPartition: () => session },
    net: { request: options => {
      // The actual pinned ElectronHttpExecutor reaches this OS boundary; no
      // external socket can be opened and no app's Electron profile is loaded.
      observed.requests.push(structuredClone({ ...options, session: undefined }));
      const request = new EventEmitter();
      request.abort = request.destroy = () => {};
      request.setTimeout = () => {};
      request.end = () => setImmediate(() => {
        const response = Readable.from([Buffer.from(JSON.stringify(observed.info || freshInfo()))]);
        response.statusCode = 200; response.headers = { 'content-type': 'application/json' };
        request.emit('response', response);
      });
      return request;
    } },
  };
  const originalLoad = Module._load;
  let updater;
  try {
    Module._load = function (name, ...args) { return name === 'electron' ? electron : originalLoad.call(this, name, ...args); };
    updater = createVersionedMacUpdater({ getVersion: () => '0.1.0', getName: () => 'Jasper Fixture', isPackaged: true,
      getPath: () => profile, whenReady: async () => {}, quit() {}, once() {} }, context.currentVersion);
    updater.logger = null;
    await fn({ updater, native, observed });
  } finally {
    updater?.cancelNativeInstall?.();
    updater?.closeServerIfExists(); updater?.server?.closeAllConnections?.();
    Module._load = originalLoad;
  }
}

try {
  await test('configuration is disabled by default and requires both trusted channels', () => {
    fail(() => policy.validateConfig({ ...config, enabled: false }), 'configuration');
    for (const value of ['', 'http://updates.fixture.org/', 'https://127.0.0.1/', 'https://updates.invalid/',
      'https://user:pass@updates.fixture.org/', 'https://updates.fixture.org/?token=a', 'https://updates.fixture.org/no-slash']) {
      fail(() => policy.validateConfig({ ...config, feeds: { ...config.feeds, beta: value } }), 'configuration');
    }
    fail(() => policy.validateConfig({ ...config, teamId: '' }), 'configuration');
    fail(() => policy.validateConfig({ ...config, feeds: { beta: config.feeds.beta, stable: config.feeds.beta } }), 'configuration');
    assert.equal(policy.feedFor(config, 'arm64'), 'https://updates.fixture.org/beta/darwin/arm64/');
  });
  await test('feed authority blocks cross-host, cross-channel and insecure redirects', () => {
    const feed = policy.feedFor(config, 'arm64');
    assert.equal(policy.allowedRequest(`${feed}beta-mac.yml`, feed), true);
    for (const url of ['http://updates.fixture.org/beta/darwin/arm64/a.zip', 'https://other.fixture.org/a.zip',
      'https://updates.fixture.org/stable/darwin/arm64/a.zip', 'https://updates.fixture.org/beta/darwin/arm64/../x64/a.zip',
      'https://updates.fixture.org.evil.org/beta/darwin/arm64/a.zip']) assert.equal(policy.allowedRequest(url, feed), false);
  });
  await test('metadata rejects downgrade, wrong channel, architecture and data schema', () => {
    policy.validateUpdate(freshInfo(), context);
    for (const [change, code] of [
      [info => { info.version = '0.1.0-beta.0'; }, 'downgrade'], [info => { info.jasper.channel = 'stable'; }, 'architecture'],
      [info => { info.jasper.arch = 'x64'; }, 'architecture'], [info => { info.jasper.dataSchema = 2; }, 'data-compatibility'],
      [info => { info.jasper.minimumAppVersion = '0.1.0-beta.3'; }, 'data-compatibility'],
      [info => { info.minimumSystemVersion = '25.0.0'; }, 'system'], [info => { info.files[0].url = 'https://evil.fixture.org/a.zip'; }, 'archive'],
      [info => { info.files[0].sha512 = 'bad'; }, 'archive'], [info => { info.releaseNotes = ''; }, 'notes'],
    ]) { const info = freshInfo(); change(info); fail(() => policy.validateUpdate(info, context), code); }
    const stable = { ...config, channel: 'stable' };
    fail(() => policy.validateUpdate(freshInfo(), { ...context, config: stable }), 'channel');
  });
  await test('platform preflight requires verified matching Developer ID and notarization', async () => {
    const calls = [];
    const runner = async (file, args) => { calls.push([file, args]); return { stdout: '', stderr: file.endsWith('spctl')
      ? 'source=Notarized Developer ID' : `TeamIdentifier=${config.teamId}\nIdentifier=${config.bundleId}\nAuthority=Developer ID Application: Fixture` }; };
    await policy.signaturePreflight('/Synthetic.app', config, runner);
    assert.equal(calls.length, 3);
    await assert.rejects(policy.signaturePreflight('/Synthetic.app', config, async () => ({ stdout: '', stderr: 'TeamIdentifier=BAD' })), { code: 'signature' });
    await assert.rejects(policy.signaturePreflight('/Synthetic.app', config, async (file, args) => file.endsWith('spctl')
      ? { stdout: '', stderr: 'source=Developer ID' } : runner(file, args)), { code: 'notarization' });
  });
  if (macArtifacts) {
    await test('bounded many-file XML/binary ZIP inspection rejects tampering, unsafe entries and an older actual application', async () => {
      const app = path.join(temp, config.appBundleName);
      const appRoot = path.join(app, 'Contents/Resources/app');
      await fs.mkdir(path.join(appRoot, 'desktop'), { recursive: true }); await fs.mkdir(path.join(appRoot, 'dist'));
      const identity = { schema: 'jasper.buildIdentity.v2', version: '0.1.0-beta.2', sourceCommit: 'a'.repeat(40), sourceDigest: 'b'.repeat(64), dirty: false };
      const indexBytes = Buffer.from('<!doctype html><p>Synthetic UI</p>');
      identity.files = [{ path: 'index.html', bytes: indexBytes.length, sha256: crypto.createHash('sha256').update(indexBytes).digest('hex') }];
      await fs.mkdir(path.join(appRoot, 'dist/assets'));
      for (let index = 0; index < 1000; index++) {
        const relative = `assets/f${String(index).padStart(4, '0')}.js`;
        const bytes = Buffer.from(index === 0 ? '' : `export const value = ${index};`);
        await fs.writeFile(path.join(appRoot, 'dist', relative), bytes);
        identity.files.push({ path: relative, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
      }
      identity.bundleDigest = crypto.createHash('sha256').update(JSON.stringify(identity.files)).digest('hex');
      await fs.writeFile(path.join(appRoot, 'dist/index.html'), indexBytes);
      await fs.writeFile(path.join(appRoot, 'dist/build-identity.json'), JSON.stringify(identity));
      await fs.writeFile(path.join(appRoot, 'desktop/update-config.json'), JSON.stringify(config));
      await fs.writeFile(path.join(appRoot, 'package.json'), JSON.stringify({ version: identity.version }));
      await fs.writeFile(path.join(app, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Jasper Alpha</string><key>CFBundleShortVersionString</key><string>0.1.0</string><key>CFBundleVersion</key><string>0.1.0</string><key>JasperReleaseVersion</key><string>${identity.version}</string><key>CFBundleIdentifier</key><string>${config.bundleId}</string></dict></plist>`);
      await fs.mkdir(path.join(app, 'Contents/MacOS'));
      const executable = Buffer.alloc(8 * 1024 ** 2); executable.writeUInt32LE(0xfeedfacf, 0); executable.writeUInt32LE(0x0100000c, 4);
      await fs.writeFile(path.join(app, 'Contents/MacOS/Jasper Alpha'), executable);
      const zip = path.join(temp, 'update.zip');
      await run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', app, zip]);
      const info = freshInfo(); info.files[0].sha512 = await policy.fileDigest(zip); info.files[0].size = (await fs.stat(zip)).size;
      const started = performance.now();
      await policy.verifyDownloadedArchive(zip, info, context);
      console.log(`  Verified ${identity.files.length} UI members in ${Math.round(performance.now() - started)}ms (synthetic XML fixture, not signed artifact acceptance).`);
      const yauzl = require('yauzl');
      const openMember = yauzl.ZipFile.prototype.openReadStreamPromise;
      let executableBytesRead = 0;
      let actual;
      try {
        yauzl.ZipFile.prototype.openReadStreamPromise = async function (entry, ...args) {
          const stream = await openMember.call(this, entry, ...args);
          if (entry.fileName.endsWith('/Contents/MacOS/Jasper Alpha')) {
            const iterator = stream[Symbol.asyncIterator].bind(stream);
            stream[Symbol.asyncIterator] = async function* () { for await (const chunk of { [Symbol.asyncIterator]: iterator }) { executableBytesRead += chunk.length; yield chunk; } };
          }
          return stream;
        };
        actual = await policy.archiveIdentity(zip, config, () => { throw new Error('Per-member unzip processes must not be used'); });
      } finally { yauzl.ZipFile.prototype.openReadStreamPromise = openMember; }
      assert(executableBytesRead >= 32 && executableBytesRead <= 128 * 1024, 'Only a bounded header chunk, not the 8MiB executable, is consumed');
      await run('/usr/bin/plutil', ['-convert', 'binary1', path.join(app, 'Contents/Info.plist')]);
      assert.equal((await fs.readFile(path.join(app, 'Contents/Info.plist'))).subarray(0, 8).toString(), 'bplist00');
      await fs.rm(zip);
      await run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', app, zip]);
      info.files[0].sha512 = await policy.fileDigest(zip); info.files[0].size = (await fs.stat(zip)).size;
      await policy.verifyDownloadedArchive(zip, info, context);
      const zipBytes = (await fs.readFile(zip)).toString('latin1');
      for (const [name, from, to] of [
        ['duplicate', 'assets/f0001.js', 'assets/f0002.js'],
        ['traversal', `${config.appBundleName}/`, `../${'x'.repeat(config.appBundleName.length - 3)}/`],
      ]) {
        assert.equal(from.length, to.length);
        assert(zipBytes.includes(from));
        const invalid = path.join(temp, `${name}.zip`);
        await fs.writeFile(invalid, Buffer.from(zipBytes.replaceAll(from, to), 'latin1'));
        await assert.rejects(policy.archiveIdentity(invalid, config));
      }
      const cancellation = new AbortController();
      const cancelTimer = setTimeout(() => cancellation.abort(new policy.UpdateError('fixture-cancel', 'Synthetic cancellation')), 5);
      try {
        await assert.rejects(policy.archiveIdentity(zip, config, undefined, { signal: cancellation.signal }), { code: 'fixture-cancel' });
        await assert.rejects(policy.fileDigest(zip, 'sha512', { signal: cancellation.signal }), { name: 'AbortError' });
      } finally { clearTimeout(cancelTimer); }
      await assert.rejects(policy.verifyDownloadedArchive(zip, info, context, async () => ({ ...actual,
        plist: { ...actual.plist, CFBundleShortVersionString: '0.1.0-beta.0' } })), { code: 'identity' });
      await assert.rejects(policy.verifyDownloadedArchive(zip, info, context, async () => ({ ...actual, binaryArch: 'x64' })), { code: 'architecture' });
      await assert.rejects(policy.verifyDownloadedArchive(zip, info, context, async () => ({ ...actual,
        plist: { ...actual.plist, JasperReleaseVersion: '0.1.0-beta.0' } })), { code: 'identity' });
      await assert.rejects(policy.verifyDownloadedArchive(zip, info, context, async () => ({ ...actual,
        nextConfig: { ...actual.nextConfig, enabled: false } })), error => error.code === 'incoming-configuration' && /downloaded release does not include/.test(error.message));
      await fs.appendFile(zip, 'tamper');
      await assert.rejects(policy.verifyDownloadedArchive(zip, info, context), { code: 'checksum' });
      await fs.writeFile(path.join(appRoot, 'dist/index.html'), '<p>changed UI</p>');
      await fs.rm(zip);
      await run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', app, zip]);
      info.files[0].sha512 = await policy.fileDigest(zip); info.files[0].size = (await fs.stat(zip)).size;
      await assert.rejects(policy.verifyDownloadedArchive(zip, info, context), { code: 'identity' });
    });

  } else {
    console.log('SKIP native ZIP/plist inspection: run npm run test:desktop-updates:mac on macOS.');
  }
  await test('preflight has an independent budget and cancellation stops its subprocess', async () => {
    const slow = fixture({ checkTimeout: 5, preflightTimeout: 100, preflight: async () => new Promise(resolve => setTimeout(resolve, 20)) });
    assert.equal((await slow.controller.check()).status, 'available', 'slow valid preflight must not consume metadata time');
    assert(policy.SIGNATURE_PREFLIGHT_BUDGET_MS > 70000);
    for (const outcome of ['cancel', 'timeout']) {
      let child, exited;
      const started = deferred();
      const runner = (_file, _args, options) => new Promise((resolve, reject) => {
        assert(options.signal, 'real preflight must forward an abort signal to every subprocess');
        // Only a sleeping Node fixture is launched, never codesign or spctl.
        child = execFile(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options,
          (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));
        exited = new Promise(resolve => child.once('exit', resolve));
        started.resolve();
      });
      const f = fixture({ preflightTimeout: outcome === 'timeout' ? 10 : 1000,
        preflight: (appPath, config, _runner, options) => policy.signaturePreflight(appPath, config, runner, options) });
      const active = f.controller.check(); await started.promise;
      if (outcome === 'cancel') f.controller.cancel();
      await active; await exited;
      assert.equal(f.controller.operation, null); assert.equal(f.controller.state.status, 'cancelled'); assert.equal(f.updater.checks, 0);
      if (outcome === 'timeout') assert.match(f.controller.state.message, /timed out/);
      assert(child.signalCode || child.exitCode !== null, 'cancelled verification subprocess must exit');
    }
  });
  await test('metadata rollback is current but downloaded downgrades and invalid contracts remain blocked', async () => {
    const f = fixture(); f.result.isUpdateAvailable = false; f.result.updateInfo.version = '0.1.0-beta.0';
    assert.equal((await f.controller.check()).status, 'current');
    assert.equal(f.updater.downloads, 0);
    fail(() => policy.validateUpdate(f.result.updateInfo, context), 'downgrade');
    f.result.updateInfo.jasper.arch = 'x64';
    assert.equal((await f.controller.check()).status, 'error', 'older metadata still validates trust/data/architecture');
    const rollout = freshInfo(); rollout.stagingPercentage = 50;
    fail(() => policy.validateUpdate(rollout, context), 'rollout');
  });
  await test('pinned older-feed comparison returns current through the real provider and support predicate', () => pinnedFixture(async ({ updater, observed }) => {
    observed.info = freshInfo(); observed.info.version = '0.1.0-beta.0';
    const f = fixture({ createUpdater: () => updater });
    assert.equal((await f.controller.check()).status, 'current');
    assert.equal(observed.requests.length, 1); assert.equal(observed.checks, 0);
    assert.equal(updater.allowDowngrade, false);
    assert.equal((await f.controller.download()).status, 'current');
  }));
  await test('pinned metadata transport never reads, persists or sends a staging identifier', () => pinnedFixture(async ({ updater, observed }) => {
    let stagingCalls = 0;
    updater.getOrCreateStagingUserId = () => { stagingCalls++; throw new Error('Do not access a persistent identifier'); };
    updater.requestHeaders = { 'X-User-Staging-Id': 'SYNTHETIC_STABLE_ID' };
    updater.setFeedURL({ provider: 'generic', url: policy.feedFor(config, context.arch) });
    await updater.getUpdateInfoAndProvider(); await updater.getUpdateInfoAndProvider();
    assert.equal(stagingCalls, 0); assert.equal(observed.requests.length, 2);
    for (const request of observed.requests) {
      assert(!Object.keys(request.headers || {}).some(name => name.toLowerCase() === 'x-user-staging-id'));
      assert(!JSON.stringify(request).includes('SYNTHETIC_STABLE_ID'));
    }
    assert.equal(await fs.stat(path.join(observed.profile, '.updaterId')).catch(() => null), null);
    assert.equal(updater.httpExecutor.constructor.name, 'ElectronHttpExecutor');
  }));
  await test('pinned native install timeout restores helper and cannot install on a late event', () => pinnedFixture(async ({ updater, native, observed }) => {
    const f = fixture({ createUpdater: () => updater, installTimeout: 10 });
    updater.checkForUpdates = async () => f.result;
    updater.downloadUpdate = async () => {
      await updater.updateDownloaded({ url: new URL('https://updates.fixture.org/update.zip'), info: { size: 12 } },
        { ...freshInfo(), downloadedFile: path.join(temp, 'never-opened-native.zip') });
      return [];
    };
    await f.controller.check(); await f.controller.download();
    assert.equal(updater.server.listening, true); assert.equal(observed.checks, 0);
    await f.controller.install(); assert.equal(observed.checks, 1);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(f.controller.state.status, 'error'); assert.equal(f.counts().restored, 1);
    assert.match(f.controller.state.message, /handoff in time/); assert.equal(updater.server.listening, false);
    native.emit('update-downloaded'); native.emit('error', new Error('late native error'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(observed.installs, 0); assert.equal(f.counts().restored, 1);
  }));
  await test('a synchronous pinned native error removes its new listener and recovers once', () => pinnedFixture(async ({ updater, native, observed }) => {
    const f = fixture({ createUpdater: () => updater });
    updater.checkForUpdates = async () => f.result;
    updater.downloadUpdate = async () => {
      await updater.updateDownloaded({ url: new URL('https://updates.fixture.org/update.zip'), info: { size: 12 } },
        { ...freshInfo(), downloadedFile: path.join(temp, 'never-opened-error.zip') });
      return [];
    };
    await f.controller.check(); await f.controller.download();
    const listeners = native.listenerCount('update-downloaded');
    native.checkForUpdates = () => native.emit('error', new Error('Synthetic synchronous handoff failure'));
    await f.controller.install();
    assert.equal(f.controller.state.status, 'error'); assert.equal(f.counts().restored, 1);
    assert.equal(native.listenerCount('update-downloaded'), listeners);
    native.emit('update-downloaded');
    assert.equal(observed.installs, 0); assert.equal(updater.server.listening, false);
  }));
  for (const outcome of ['cancel', 'reject']) {
    await test(`pinned Squirrel proxy closes after ${outcome}, including open loopback connections`, () => pinnedFixture(async ({ updater, observed }) => {
      const wait = deferred();
      const f = fixture({ createUpdater: () => updater, verify: async () => {
        await wait.promise;
        if (outcome === 'reject') throw new policy.UpdateError('checksum', 'Rejected fixture');
      } });
      updater.checkForUpdates = async () => f.result;
      const served = deferred();
      updater.downloadUpdate = async () => {
        await updater.updateDownloaded({ url: new URL('https://updates.fixture.org/update.zip'), info: { size: 12 } },
          { ...freshInfo(), downloadedFile: path.join(temp, 'never-opened-proxy.zip') });
        served.resolve(); return [];
      };
      await f.controller.check(); const download = f.controller.download(); await served.promise;
      const socket = net.connect(Number(new URL(observed.feed.url).port), '127.0.0.1');
      socket.on('error', error => assert.equal(error.code, 'ECONNRESET', 'closing an abandoned proxy may reset its idle connection'));
      try {
        await once(socket, 'connect');
        const closed = new Promise(resolve => socket.once('close', resolve));
        if (outcome === 'cancel') f.controller.cancel();
        wait.resolve(); await download; await closed;
      } finally { socket.destroy(); }
      assert.equal(updater.server.listening, false); assert.equal(observed.checks, 0);
      assert.equal(f.controller.state.status, outcome === 'cancel' ? 'cancelled' : 'error');
    }));
  }
  await test('a pinned proxy created after cancellation is closed before releasing the operation', () => pinnedFixture(async ({ updater, observed }) => {
    const delayed = deferred();
    const f = fixture({ createUpdater: () => updater });
    updater.checkForUpdates = async () => f.result;
    updater.downloadUpdate = async () => {
      await delayed.promise;
      await updater.updateDownloaded({ url: new URL('https://updates.fixture.org/update.zip'), info: { size: 12 } },
        { ...freshInfo(), downloadedFile: path.join(temp, 'never-opened-late.zip') });
      assert.equal(updater.server.listening, true); return [];
    };
    await f.controller.check(); const active = f.controller.download(); f.controller.cancel();
    assert(f.controller.operation); delayed.resolve(); await active;
    assert.equal(updater.server.listening, false); assert.equal(observed.checks, 0);
    assert.equal(f.controller.operation, null); assert.equal(f.controller.state.status, 'cancelled');
    assert.equal(f.counts().verified, 0);
  }));
  await test('download verification receives cancellation and cannot leave the operation locked', async () => {
    const started = deferred();
    const f = fixture({ verify: async (_file, _info, _context, _inspect, { signal }) => {
      started.resolve();
      await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } });
    await f.controller.check(); const active = f.controller.download(); await started.promise;
    f.controller.cancel(); await active;
    assert.equal(f.controller.operation, null); assert.equal(f.controller.state.status, 'cancelled');
    assert.equal(f.updater.installs, 0); assert(f.updater.closedProxies > 0);
  });
  await test('development/unsigned builds never create an updater or make requests', async () => {
    const { controller, updater } = fixture({ app: { isPackaged: false, getVersion: () => context.currentVersion } });
    assert.equal((await controller.check()).status, 'error'); assert.equal(updater.checks, 0);
    const failed = fixture({ preflight: async () => { throw new policy.UpdateError('signature', 'Unsigned app'); } });
    await failed.controller.check(); assert.equal(failed.updater.checks, 0);
  });
  await test('installed signed SemVer is used and invalid local identity makes no requests', async () => {
    const f = fixture({ app: { isPackaged: true, getVersion: () => '0.1.0' } });
    await f.controller.check(); assert.equal(f.controller.context.currentVersion, '0.1.0-beta.1');
    const bad = fixture({ readIdentity: () => { throw new Error('changed UI'); } });
    assert.equal((await bad.controller.check()).status, 'error'); assert.equal(bad.updater.checks, 0);
  });
  await test('check, manual download, verified identity and install are distinct actions', async () => {
    const { controller, updater, counts } = fixture();
    assert.equal((await controller.check()).status, 'available'); assert.equal(updater.downloads, 0);
    assert.equal(updater.autoDownload, false); assert.equal(updater.autoInstallOnAppQuit, false); assert.equal(updater.allowDowngrade, false);
    let denied; updater.requestFilter({ url: 'https://evil.fixture.org/a.zip' }, result => { denied = result.cancel; }); assert.equal(denied, true);
    assert.equal((await controller.download()).status, 'downloaded'); assert.equal(updater.installs, 0);
    await controller.check(); assert.equal(updater.checks, 1); // a staged download cannot be overwritten
    await controller.install(); assert.equal(updater.installs, 1); assert.deepEqual(counts(), { stopped: 1, restored: 0, verified: 2 });
    await controller.install(); assert.equal(updater.installs, 1);
  });
  await test('cancelled checks ignore late completion and cannot overlap', async () => {
    const { controller, updater } = fixture(); const pending = deferred();
    updater.checkForUpdates = () => { updater.checks++; return pending.promise; };
    const active = controller.check(); await new Promise(resolve => setImmediate(resolve));
    controller.cancel(); await controller.check(); assert.equal(updater.checks, 1);
    pending.resolve({ updateInfo: freshInfo(), isUpdateAvailable: true }); await active;
    assert.equal(controller.state.status, 'cancelled'); assert.equal(updater.downloads, 0);
  });
  await test('cancelled downloads never become installable after late events', async () => {
    const { controller, updater, result } = fixture(); const pending = deferred();
    await controller.check(); updater.downloadUpdate = () => pending.promise;
    const active = controller.download(); controller.cancel();
    assert.equal(result.cancellationToken.cancelled, true);
    updater.emit('update-downloaded', { downloadedFile: '/late/update.zip' }); pending.resolve(['/late/update.zip']); await active;
    await controller.install(); assert.equal(updater.installs, 0); assert.equal(controller.state.status, 'cancelled');
  });
  await test('timeout remains cancelled even when a network result arrives later', async () => {
    const { controller, updater } = fixture({ checkTimeout: 5 }); const pending = deferred();
    updater.checkForUpdates = () => pending.promise;
    const active = controller.check(); await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(controller.state.status, 'cancelled'); assert.match(controller.state.message, /timed out/);
    pending.resolve({ updateInfo: freshInfo(), isUpdateAvailable: true }); await active;
    assert.equal(controller.state.status, 'cancelled');
  });
  await test('bad archive, metadata and network errors cannot report success', async () => {
    const f = fixture({ verify: async () => { throw new policy.UpdateError('checksum', 'Damaged download'); } });
    await f.controller.check(); await f.controller.download(); assert.equal(f.controller.state.status, 'error');
    await f.controller.install(); assert.equal(f.updater.installs, 0);
    const network = fixture(); network.updater.checkForUpdates = async () => { throw new Error('secret-token/private/path'); };
    await network.controller.check(); assert.equal(network.controller.state.status, 'error'); assert.doesNotMatch(network.controller.state.message, /secret-token/);
  });
  await test('helper shutdown failure blocks installation and recovers current helper', async () => {
    const f = fixture({ stopHelpers: async () => { throw new policy.UpdateError('helper-stop', 'Still writing'); } });
    await f.controller.check(); await f.controller.download(); await f.controller.install();
    assert.equal(f.updater.installs, 0); assert.equal(f.counts().restored, 1); assert.equal(f.controller.state.status, 'error');
  });
  await test('pre-install verification timeout aborts reads without stopping or restarting a healthy helper', async () => {
    let verifications = 0;
    const f = fixture({ downloadTimeout: 10, verify: async (_file, _info, _context, _inspect, { signal }) => {
      if (++verifications === 1) return;
      await new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } });
    await f.controller.check(); await f.controller.download();
    // Keep the isolated process alive while the unref'ed application watchdog runs.
    const hold = setTimeout(() => {}, 1000);
    try { await f.controller.install(); } finally { clearTimeout(hold); }
    assert.equal(f.controller.state.status, 'error'); assert.match(f.controller.state.message, /has not started the native installation/);
    assert.equal(f.updater.installs, 0); assert.equal(f.counts().stopped, 0); assert.equal(f.counts().restored, 0);
  });
  await test('native signature errors recover helper and require reopening before another attempt', async () => {
    const f = fixture(); await f.controller.check(); await f.controller.download(); await f.controller.install();
    f.updater.emit('error', { code: 'ERR_UPDATER_INVALID_SIGNATURE' }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.counts().restored, 1); assert.equal(f.controller.state.status, 'error');
    await f.controller.check(); assert.equal(f.updater.checks, 1);
  });
  await test('feed notes are bounded and normalized below an authored pre-signature warning', async () => {
    let shown;
    const f = fixture({ dialog: { showMessageBox: async options => { shown = options; return { response: options.cancelId }; } } });
    for (const notes of ['\u0007\u202ESynthetic feed notes\r\n\n\n' + 'Text '.repeat(2700), ('Line\u2028').repeat(100)]) {
      f.result.updateInfo.releaseNotes = notes;
      await f.controller.check(); await f.controller.show();
      assert.equal(f.controller.state.status, 'available');
      assert(shown.detail.length < 2200); assert.doesNotMatch(shown.detail, /[\u0007\u202E\r]/);
      assert.doesNotMatch(shown.detail, /\n\n\n/); assert(shown.detail.split('\n').length <= 17);
      assert(shown.detail.startsWith('Updates install only after you choose Install and Restart'));
      assert.match(shown.detail, /not yet authenticated by the application signature/); assert.match(shown.detail, /Notes shortened/);
      assert.equal(f.updater.downloads, 0); assert.equal(f.updater.installs, 0);
    }
  });
  await test('an incoming disabled update channel has a distinct downloaded-release rejection', async () => {
    const archive = path.join(temp, 'incoming-policy-fixture'); await fs.writeFile(archive, 'synthetic archive boundary');
    const info = freshInfo(); info.files[0].size = (await fs.stat(archive)).size; info.files[0].sha512 = await policy.fileDigest(archive);
    const inspected = { binaryArch: 'arm64', nextConfig: config, packageInfo: { version: info.version },
      identity: { schema: 'jasper.buildIdentity.v2', version: info.version, sourceCommit: info.jasper.sourceCommit, sourceDigest: 'b'.repeat(64), dirty: false },
      plist: { JasperReleaseVersion: info.version, CFBundleShortVersionString: '0.1.0', CFBundleVersion: '0.1.0', CFBundleIdentifier: config.bundleId } };
    await policy.verifyDownloadedArchive(archive, info, context, async () => inspected);
    await assert.rejects(policy.verifyDownloadedArchive(archive, info, context, async () => ({ ...inspected, nextConfig: { ...config, enabled: false } })),
      error => error.code === 'incoming-configuration' && /downloaded release does not include/.test(error.message));
  });
  await test('native watchdog recovery is surfaced after an already-open dialog is dismissed', async () => {
    const oldDialog = deferred(); const recovered = deferred(); const shown = [];
    const f = fixture({ installTimeout: 5, restoreHelpers: async () => { throw new Error('fixture recovery failure'); },
      dialog: { showMessageBox: async options => { shown.push(options); if (shown.length === 1) return oldDialog.promise; recovered.resolve(); return { response: options.cancelId }; } } });
    await f.controller.check(); await f.controller.download(); await f.controller.install();
    const dialog = f.controller.show();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(shown.length, 1); assert.match(f.controller.state.message, /could not recover/);
    oldDialog.resolve({ response: 0 }); // Close/Escape on the installing dialog.
    await dialog; await recovered.promise;
    assert.equal(shown.length, 2); assert.equal(shown[1].type, 'error');
    assert.match(shown[1].detail, /could not recover/); assert.match(shown[1].detail, /Quit and reopen/);
  });
  await test('real main update closures stop only graceful owned helpers and always restore supervision', async () => {
    const child = await disposableChild();
    try {
      const f = mainUpdateFixture({ localAgent: child });
      await f.options.stopHelpers(); assert.equal(child.exitCode, 0); assert.equal(child.signalCode, null);
      assert.deepEqual(f.observed.waitBudgets, [shutdownBudget({}).supervisorMs]);
      assert.equal(f.sandbox.app.isQuitting, true);
      await assert.rejects(f.options.restoreHelpers(), /Helper recovery failed/);
      assert.equal(f.observed.watchdogs, 1); assert.equal(f.sandbox.app.isQuitting, false);
    } finally { await cleanChild(child); }
    const signalOnly = await disposableChild(null);
    try {
      const f = mainUpdateFixture({ localAgent: signalOnly });
      await assert.rejects(f.options.stopHelpers(), { code: 'helper-stop' });
      assert.equal(signalOnly.signalCode, 'SIGTERM');
      await assert.rejects(f.options.restoreHelpers(), /Helper recovery failed/); assert.equal(f.observed.watchdogs, 1);
    } finally { await cleanChild(signalOnly); }
    const stopping = await disposableChild('/* intentionally keep the fixture alive */');
    try {
      const f = mainUpdateFixture({ localAgent: stopping });
      await assert.rejects(f.options.stopHelpers(), { code: 'helper-stop' });
      assert.equal(stopping.killed, true); assert.equal(stopping.signalCode, null);
      await assert.rejects(f.options.restoreHelpers(), /previous helper is still stopping/);
      assert.equal(f.observed.watchdogs, 1); assert.equal(f.observed.spawns, 0);
      await f.ensureLocalAgent('/fixture', 'http://127.0.0.1:1', 1, temp);
      assert.equal(f.observed.spawns, 0, 'a signalled but live writer must not be replaced');
    } finally { await cleanChild(stopping); }
    const evaluation = await disposableChild(null);
    try {
      const f = mainUpdateFixture({ barehandsHelper: evaluation });
      await assert.rejects(f.options.stopHelpers(), { code: 'unsupported-helper' });
      assert.equal(evaluation.killed, false); assert.equal(f.sandbox.app.isQuitting, false); assert.equal(f.observed.cleared, 0);
      await f.options.restoreHelpers(); assert.equal(f.observed.spawns, 0);
    } finally { await cleanChild(evaluation); }
    const external = await disposableChild();
    try {
      const f = mainUpdateFixture({ localAgent: external, ownsLocalAgent: false });
      await f.options.stopHelpers(); assert.equal(external.killed, false, 'unowned helper must never receive an update signal');
    } finally { await cleanChild(external); }
  });
  await test('combined recovery and identity guards remain active during update helper restoration', async () => {
    const blocked = mainUpdateFixture({ agentRecovery: { canAttempt: () => false } });
    assert.equal(await blocked.ensureLocalAgent('/fixture', 'http://127.0.0.1:1', 1, temp), false);
    assert.equal(blocked.observed.spawns, 0);
    const invalid = mainUpdateFixture({ spawnLocalAgent() { throw Object.assign(new Error('Synthetic stale UI'), { code: 'ui_inventory_mismatch' }); } });
    await invalid.options.stopHelpers();
    await assert.rejects(invalid.options.restoreHelpers(), /Helper recovery failed/);
    assert.deepEqual(invalid.observed.rejections, ['build_mismatch']);
    assert.equal(invalid.observed.watchdogs, 1);
  });
  await test('native cleanup failures cannot interrupt cancellation or the real quit handler', async () => {
    const f = fixture(); const pending = deferred();
    f.updater.checkForUpdates = () => pending.promise;
    const active = f.controller.check(); await new Promise(resolve => setImmediate(resolve));
    Object.defineProperty(f.updater, 'netSession', { get() { throw new Error('fixture disposed session'); } });
    f.updater.closeServerIfExists = () => { throw new Error('fixture closed proxy'); };
    assert.equal(f.controller.cancel().status, 'cancelled'); pending.resolve(f.result); await active;
    const child = await disposableChild('setTimeout(() => process.exit(0), 20)');
    const evaluation = await disposableChild('setTimeout(() => process.exit(0), 40)');
    try {
      let windowClosed = false, serverClosed = false;
      const assertDrained = () => {
        for (const owned of [child, evaluation]) {
          assert.equal(owned.exitCode, 0, 'Window and server cleanup follow both owned helper drains');
          assert.equal(owned.signalCode, null, 'Both disposable helpers exit cleanly');
        }
      };
      const main = mainUpdateFixture({ localAgent: child, barehandsHelper: evaluation,
        barehandsRenderWindow: { isDestroyed: () => false, destroy() { assertDrained(); windowClosed = true; } },
        staticServer: { close() { assertDrained(); serverClosed = true; } },
      });
      main.sandbox.desktopUpdates = { cancel() { throw new Error('fixture quit cleanup failure'); } };
      await main.stopAll();
      assertDrained();
      assert.deepEqual(main.observed.quitChildren, [child, evaluation], 'Each distinct owned child drains exactly once');
      assert.equal(windowClosed, true); assert.equal(serverClosed, true); assert.equal(main.sandbox.app.isQuitting, true);
    } finally { await cleanChild(child); await cleanChild(evaluation); }
  });
  await test('only owned helper clean exit permits update; timeouts never force-kill', async () => {
    const child = new EventEmitter(); child.exitCode = null; child.signalCode = null; const signals = [];
    child.kill = signal => { signals.push(signal); setImmediate(() => child.emit('exit', 0, null)); return true; };
    await waitForOwnedHelper(child); assert.deepEqual(signals, ['SIGTERM']);
    child.kill = signal => { signals.push(signal); return true; };
    await assert.rejects(waitForOwnedHelper(child, 5), { code: 'helper-stop' }); assert.deepEqual(signals, ['SIGTERM', 'SIGTERM']);
    child.kill = () => { setImmediate(() => child.emit('exit', null, 'SIGTERM')); return true; };
    await assert.rejects(waitForOwnedHelper(child), { code: 'helper-stop' });
  });
  await test('native dialog defaults to Later and never installs on dismiss', async () => {
    let shown;
    const f = fixture({ dialog: { showMessageBox: async options => { shown = options; return { response: options.cancelId }; } } });
    await f.controller.check(); await f.controller.download(); await f.controller.show();
    assert.equal(shown.buttons[shown.defaultId], 'Later'); assert.equal(f.updater.installs, 0);
    assert.match(shown.detail, /install only after you choose Install and Restart/);
    assert.doesNotMatch(safeError(new Error('private')), /private/);
  });
  await test('Close and Escape are non-destructive in every dialog state', async () => {
    let shown;
    const f = fixture({ dialog: { showMessageBox: async options => { shown = options; return { response: options.cancelId }; } } });
    for (const status of ['idle', 'checking', 'downloading', 'available', 'downloaded', 'current', 'error', 'installing']) {
      f.controller.state = { status, message: 'Fixture state' };
      f.controller.operation = ['checking', 'downloading'].includes(status) ? { cancelled: false } : null;
      await f.controller.show();
      assert(['Close', 'Later'].includes(shown.buttons[shown.defaultId]), status);
      assert.equal(shown.defaultId, shown.cancelId);
      assert.equal(f.controller.operation?.cancelled || false, false, 'dismiss must not abort work');
    }
    assert.equal(f.updater.installs, 0); f.controller.operation = null;
  });
  await test('pinned MacUpdater leaves native staging untouched until explicit install', async () => {
    const native = new EventEmitter(); let checks = 0, installs = 0;
    native.setFeedURL = () => {}; native.checkForUpdates = () => { checks++; }; native.quitAndInstall = () => { installs++; };
    const originalLoad = Module._load;
    let adapter;
    try {
      Module._load = function (name, ...args) { return name === 'electron' ? { autoUpdater: native } : originalLoad.call(this, name, ...args); };
      adapter = createVersionedMacUpdater({ getVersion: () => '0.1.0', getName: () => 'Jasper Fixture', isPackaged: true,
        getPath: () => temp, whenReady: async () => {}, quit: () => {}, once: () => {} }, context.currentVersion);
      assert.equal(adapter.app.version, '0.1.0-beta.1');
      assert.equal(adapter.currentVersion.version, '0.1.0-beta.1');
      assert.equal(adapter.httpExecutor.constructor.name, 'ElectronHttpExecutor');
    } finally { Module._load = originalLoad; }
    adapter.logger = null; adapter.autoDownload = false; adapter.autoInstallOnAppQuit = false;
    try {
      adapter.allowPrerelease = true; adapter.allowDowngrade = false;
      adapter.isUserWithinRollout = async () => true; adapter.isUpdateSupported = () => true;
      assert.equal(await adapter.isUpdateAvailable(freshInfo()), true, 'Beta2 advances beta1 even when native versions are equal');
      assert.equal(await adapter.isUpdateAvailable({ ...freshInfo(), version: '0.1.0-beta.0' }), false);
      await adapter.updateDownloaded({ url: new URL('https://updates.fixture.org/beta/update.zip'), info: { size: 12 } },
        { ...freshInfo(), downloadedFile: path.join(temp, 'never-opened-native-fixture.zip') });
      assert.equal(checks, 0); assert.equal(installs, 0);
      adapter.quitAndInstall(); assert.equal(checks, 1); assert.equal(installs, 0);
      native.emit('update-downloaded'); assert.equal(installs, 1);
    } finally { adapter.closeServerIfExists(); }
  });
  await test('readiness command fails closed without owner configuration', async () => {
    await assert.rejects(run(process.execPath, ['scripts/update-feed.mjs']), error => error.code === 1 && /Update readiness blocked/.test(error.stderr));
  });
  console.log(`${cases} desktop update checks passed; native network/signatures were mocked; pinned adapter staging ran in a disposable fixture. Mac archive inspection: ${macArtifacts ? 'passed' : 'not run'}.`);
} finally { await fs.rm(temp, { recursive: true, force: true }); }
