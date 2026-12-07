import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import vm from 'node:vm';
import identity from '../desktop/releaseIdentity.cjs';
import diagnostics from '../desktop/readinessDiagnostics.cjs';
import recovery from '../desktop/agent-startup-recovery.cjs';
import { desktopTestGitEnv } from './desktop-test-env.cjs';
import { normalizeNativeVersions } from './native-release-version.mjs';
import { buildAlphaPkgCommand } from './alpha-pkg.mjs';

const projectRoot = path.resolve(import.meta.dirname, '..');
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-build-identity-'));
const fixture = path.join(root, 'checkout');
const env = { PATH: process.env.PATH, HOME: root, TMPDIR: root, LANG: 'en_US.UTF-8', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const savedEnv = Object.fromEntries(['HOME', 'TMPDIR', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'].map(key => [key, process.env[key]]));
for (const key of Object.keys(savedEnv)) process.env[key] = env[key];
const git = (...args) => execFileSync('git', ['-C', fixture, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { stdio: 'pipe', env });
let child;
try {
  await fs.mkdir(fixture);
  await fs.writeFile(path.join(fixture, 'package.json'), JSON.stringify({ version: '0.1.0-beta.1' }));
  await fs.writeFile(path.join(fixture, '.gitignore'), 'dist/\n');
  git('init'); git('add', 'package.json', '.gitignore');
  git('-c', 'user.name=Jasper Test', '-c', 'user.email=jasper@example.invalid', 'commit', '-m', 'fixture');
  const nested = path.join(fixture, 'nested');
  await fs.mkdir(nested);
  assert.throws(() => identity.sourceIdentity(nested), { code: 'source_root_mismatch' });
  await fs.rm(nested, { recursive: true });
  const oversized = path.join(fixture, 'large-untracked.bin');
  await fs.writeFile(oversized, ''); await fs.truncate(oversized, 16 * 1024 * 1024 + 1);
  assert.throws(() => identity.sourceIdentity(fixture), { code: 'source_size_limit' });
  await fs.unlink(oversized);
  const aggregate = Array.from({ length: 5 }, (_, index) => path.join(fixture, `aggregate-${index}.bin`));
  for (const file of aggregate) { await fs.writeFile(file, ''); await fs.truncate(file, 14 * 1024 * 1024); }
  assert.throws(() => identity.sourceIdentity(fixture), { code: 'source_size_limit' });
  await Promise.all(aggregate.map(file => fs.unlink(file)));
  // The same checkout differs across HOME/XDG even with global config disabled:
  // Git has implicit per-user ignore/attributes files. Pin both build and child.
  const customHome = path.join(root, 'configured-home');
  await fs.mkdir(path.join(customHome, '.config/git'), { recursive: true });
  await fs.writeFile(path.join(customHome, '.config/git/ignore'), 'scratch-source.mjs\n');
  await fs.writeFile(path.join(customHome, '.config/git/attributes'), 'package.json binary\n');
  const scratch = path.join(fixture, 'scratch-source.mjs');
  await fs.writeFile(scratch, 'export const value = 1;');
  await fs.writeFile(path.join(fixture, 'package.json'), JSON.stringify({ version: '0.1.0-beta.1', changed: true }));
  const sourceIn = settings => JSON.parse(execFileSync(process.execPath,
    ['-e', 'process.stdout.write(JSON.stringify(require(process.argv[1]).sourceIdentity(process.argv[2])))', path.join(projectRoot, 'desktop/releaseIdentity.cjs'), fixture],
    { env: settings, encoding: 'utf8' }));
  const plainEnv = { ...env, XDG_CONFIG_HOME: path.join(root, '.config') };
  const customEnv = { ...env, HOME: customHome, XDG_CONFIG_HOME: path.join(customHome, '.config') };
  assert.notEqual(sourceIn(plainEnv).sourceDigest, sourceIn(customEnv).sourceDigest, 'Reproduce HOME-dependent Git defaults despite GLOBAL=/dev/null');
  const fixed = sourceIn(desktopTestGitEnv(customEnv));
  assert.deepEqual(sourceIn(desktopTestGitEnv(plainEnv)), fixed);
  assert.deepEqual(sourceIn(desktopTestGitEnv({ ...customEnv, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.excludesFile', GIT_CONFIG_VALUE_0: path.join(customHome, '.config/git/ignore') })), fixed);
  await fs.writeFile(scratch, 'export const value = 2;');
  assert.notEqual(sourceIn(desktopTestGitEnv(customEnv)).sourceDigest, fixed.sourceDigest, 'Pinned tests must still detect changed untracked source bytes');
  await fs.unlink(scratch); git('checkout', '--', 'package.json');
  console.log('Reproduced HOME/XDG Git identity divergence; pinned build/child configuration matches and preserves change detection.');
  const source = identity.sourceIdentity(fixture);
  assert.equal(source.dirty, false);
  await fs.mkdir(path.join(fixture, 'dist', 'assets'), { recursive: true });
  await fs.writeFile(path.join(fixture, 'dist', 'index.html'), '<script src="assets/test.js"></script>');
  const asset = path.join(fixture, 'dist', 'assets', 'test.js');
  await fs.writeFile(asset, 'original');
  const fullBuild = identity.writeBuiltIdentity(fixture, source);
  const built = identity.identitySummary(fullBuild);
  assert.deepEqual(identity.assertFreshBuild(fixture), built);
  for (const mutation of ['change', 'add', 'delete', 'symlink']) {
    if (mutation === 'change') await fs.writeFile(asset, 'altered');
    if (mutation === 'add') await fs.writeFile(path.join(fixture, 'dist', 'extra.js'), 'extra');
    if (mutation === 'delete' || mutation === 'symlink') await fs.unlink(asset);
    if (mutation === 'symlink') await fs.symlink(path.join(fixture, 'package.json'), asset);
    assert.throws(() => identity.readBuiltIdentity(fixture), { code: mutation === 'symlink' ? 'ui_unsupported' : 'ui_inventory_mismatch' }, mutation);
    if (mutation === 'add') await fs.unlink(path.join(fixture, 'dist', 'extra.js'));
    if (mutation === 'symlink') await fs.unlink(asset);
    await fs.writeFile(asset, 'original');
  }
  const metadata = path.join(fixture, 'dist', identity.BUILD_FILE);
  for (const mutation of ['missing', 'malformed', 'version']) {
    if (mutation === 'missing') await fs.unlink(metadata);
    if (mutation === 'malformed') await fs.writeFile(metadata, '{');
    if (mutation === 'version') await fs.writeFile(metadata, JSON.stringify({ ...fullBuild, version: '0.1.0-beta.2' }));
    assert.throws(() => identity.readBuiltIdentity(fixture), { code: { missing: 'metadata_missing', malformed: 'metadata_invalid', version: 'version_mismatch' }[mutation] });
    await fs.writeFile(metadata, JSON.stringify(fullBuild));
  }
  // A cached/evaluation-mode output may be valid locally but cannot be shipped
  // with an inventory describing the subtree the packager excludes.
  await fs.mkdir(path.join(fixture, 'dist/barehands'));
  await fs.writeFile(path.join(fixture, 'dist/barehands/evaluation.js'), 'synthetic evaluation asset');
  identity.writeBuiltIdentity(fixture, source);
  identity.assertFreshBuild(fixture);
  assert.throws(() => identity.assertFreshBuild(fixture, { distribution: true }), { code: 'distribution_assets' });
  const staged = path.join(root, 'staged-app');
  await fs.mkdir(staged); await fs.copyFile(path.join(fixture, 'package.json'), path.join(staged, 'package.json'));
  await fs.cp(path.join(fixture, 'dist'), path.join(staged, 'dist'), { recursive: true });
  await fs.rm(path.join(staged, 'dist/barehands'), { recursive: true });
  assert.throws(() => identity.readBuiltIdentity(staged, { distribution: true }), { code: 'ui_inventory_mismatch' });
  await fs.rm(path.join(fixture, 'dist/barehands'), { recursive: true });
  identity.writeBuiltIdentity(fixture, source);
  const sourceOnly = identity.desktopSpawnIdentity(fixture, { expected: built });
  assert(!Object.hasOwn(sourceOnly, 'bundleDigest'));
  await fs.writeFile(asset, 'static files changed after startup');
  assert.throws(() => identity.desktopSpawnIdentity(fixture, { expected: built }), { code: 'ui_inventory_mismatch' });
  await fs.writeFile(asset, 'original');

  // Execute the actual shell readiness/ensure/watchdog functions. The boundary
  // replaces timers, child spawn and HTTP only; no Electron/user runtime starts.
  const desktopSource = await fs.readFile(path.join(projectRoot, 'desktop/main.cjs'), 'utf8');
  const devSelection = desktopSource.slice(desktopSource.indexOf('  const devUiUrl ='), desktopSource.indexOf('  let uiUrl;', desktopSource.indexOf('  const devUiUrl =')));
  assert(devSelection.includes('app.isPackaged'));
  assert.throws(() => vm.runInNewContext(devSelection, { app: { isPackaged: true }, process: { env: { JASPER_UI_DEV_URL: 'http://127.0.0.1:1234' } }, URL }), /not supported in a packaged/);
  vm.runInNewContext(devSelection, { app: { isPackaged: true }, process: { env: {} }, URL });
  vm.runInNewContext(devSelection, { app: { isPackaged: false }, process: { env: { JASPER_UI_DEV_URL: 'http://127.0.0.1:1234' } }, URL });
  const shellFunctions = desktopSource.slice(desktopSource.indexOf('async function isAgentHealthy('), desktopSource.indexOf('function applyMediaPermissions('));
  const spawnFunction = desktopSource.slice(desktopSource.indexOf('function spawnLocalAgent('), desktopSource.indexOf('async function waitForAgentHealth('));
  function shellFixture({ packaged = false } = {}) {
    let tick, active = false, clock = 1000, writes = 0;
    const errors = [], logs = [];
    const reporter = diagnostics.createReporter({ packaged, report(value) { writes++; diagnostics.writeDiagnostic(root, value); } });
    const world = vm.createContext({
      releaseIdentity: identity, readinessDiagnostics: diagnostics, readinessReporter: reporter,
      agentRecovery: recovery.createAgentStartupRecovery({ now: () => clock }),
      app: { isQuitting: false, isPackaged: packaged }, process: { env: {} },
      localAgent: null, ownsLocalAgent: false, startupBuildIdentity: built, expectedBuildIdentity: built, agentInstanceId: 'owned-helper',
      agentLogPath: null, agentRestartTimer: null, agentWatchdogInFlight: false, agentRestartFailures: 0, agentWatchdogResumeAt: 0, agentIdentityFailureReason: null,
      AGENT_WATCHDOG_MAX_BURST: 3, AGENT_WATCHDOG_BACKOFF_MS: 30000, AGENT_HEALTH_MAX_BYTES: 16384, HOST: '127.0.0.1', activeAgentPort: 1,
      Date: { now: () => clock }, Buffer, setTimeout, clearTimeout,
      setInterval(callback) { tick = callback; active = true; return 1; }, clearInterval() { active = false; },
      log: (...args) => logs.push(args), setSetupStep() {}, dialog: { showErrorBox: (...args) => errors.push(args) },
      waitForAgentHealth: async () => false, isTransientNetworkError: () => false,
    });
    vm.runInContext(spawnFunction + shellFunctions, world);
    return { world, errors, logs, reporter, writes: () => writes, active: () => active,
      advance(ms) { clock += ms; }, async tick() { if (active) await tick(); } };
  }
  await fs.writeFile(asset, 'changed after helper exit');
  const terminal = shellFixture();
  terminal.world.startAgentWatchdog(fixture, 'http://127.0.0.1:1', 1, root);
  for (let index = 0; index < 20; index++) { terminal.advance(5000); await terminal.tick(); }
  assert.equal(terminal.world.agentRestartFailures, 3);
  assert.equal(terminal.active(), false); assert.equal(terminal.errors.length, 1);
  assert.match(terminal.errors[0][1], /source or build differ/);
  assert.equal(terminal.logs.filter(args => args[0] === 'Jasper local agent could not start.').length, 3);
  await fs.writeFile(asset, 'original');
  const retry = shellFixture();
  retry.world.spawnLocalAgent = () => { throw new Error('synthetic spawn failure'); };
  retry.world.startAgentWatchdog(fixture, '', 1, root);
  for (let index = 0; index < 3; index++) await retry.tick();
  assert.equal(retry.world.agentRestartFailures, 3); assert.equal(retry.world.agentWatchdogResumeAt, 31000);
  await retry.tick(); assert.equal(retry.world.agentRestartFailures, 3, 'backoff must suppress repeated spawn work');
  retry.advance(30001); await retry.tick(); assert.equal(retry.world.agentRestartFailures, 4);
  for (const [cause, packaged] of [['source_unavailable', false], ['ui_unreadable', true]]) {
    const transient = shellFixture({ packaged });
    transient.world.spawnLocalAgent = () => { throw Object.assign(new Error('synthetic temporary identity read failure'), { code: cause }); };
    transient.world.startAgentWatchdog(fixture, '', 1, root);
    for (let index = 0; index < 3; index++) await transient.tick();
    assert.equal(transient.active(), true, `${cause} must keep supervised retry active`);
    assert.equal(transient.errors.length, 0);
    assert.equal(transient.world.agentWatchdogResumeAt, 31000);
    await transient.tick(); assert.equal(transient.world.agentRestartFailures, 3);
    transient.advance(30001); await transient.tick();
    assert.equal(transient.world.agentRestartFailures, 4);
    transient.world.isAgentHealthy = async () => true;
    transient.advance(30001); await transient.tick();
    assert.equal(transient.world.agentRestartFailures, 0);
  }
  const installedInvalid = shellFixture({ packaged: true });
  installedInvalid.world.spawnLocalAgent = () => { throw Object.assign(new Error('synthetic missing metadata'), { code: 'metadata_missing' }); };
  installedInvalid.world.startAgentWatchdog(fixture, '', 1, root);
  for (let index = 0; index < 3; index++) await installedInvalid.tick();
  assert.equal(installedInvalid.active(), false, 'Deterministic invalid identity still stops after the bounded burst');
  assert.equal(installedInvalid.errors.length, 1);
  assert.match(installedInvalid.errors[0][1], /reinstall the same trusted Jasper release/);
  assert.doesNotMatch(installedInvalid.errors[0][1], /Git|checkout/);
  assert.match(diagnostics.readDiagnostic(path.join(root, diagnostics.FILE_NAME), { packaged: true }).recovery, /reinstall/);
  assert.doesNotMatch(diagnostics.readDiagnostic(path.join(root, diagnostics.FILE_NAME), { packaged: true }).recovery, /Git|checkout/);
  const exceptional = shellFixture();
  exceptional.world.isAgentHealthy = async () => { throw new Error('synthetic unexpected poll failure'); };
  exceptional.world.startAgentWatchdog(fixture, '', 1, root);
  for (let index = 0; index < 3; index++) await exceptional.tick();
  assert.equal(exceptional.world.agentRestartFailures, 3); assert.equal(exceptional.world.agentWatchdogResumeAt, 31000);
  exceptional.world.app.isQuitting = true; exceptional.world.recordAgentRestartFailure();
  assert.equal(exceptional.world.agentRestartFailures, 3, 'late failures during quit must not reopen recovery UI');
  const readinessFixture = shellFixture(); let failReadiness = true;
  readinessFixture.world.localAgent = { exitCode: null, signalCode: null, killed: false };
  readinessFixture.world.http = { get() {
    const request = new EventEmitter(); request.destroy = () => {};
    queueMicrotask(() => {
      if (failReadiness) { request.emit('error', new Error('synthetic startup race')); return; }
      const response = new EventEmitter(); response.statusCode = 200; response.setEncoding = () => {};
      request.emit('response', response);
      response.emit('data', JSON.stringify({ ok: true, service: 'JASPER Local Agent', instanceId: 'owned-helper', build: built }));
      response.emit('end');
    }); return request;
  } };
  assert.equal(await readinessFixture.world.isAgentHealthy(), false);
  assert.equal(diagnostics.readDiagnostic(path.join(root, diagnostics.FILE_NAME)).reason, 'connection_error');
  failReadiness = false;
  assert.equal(await readinessFixture.world.isAgentHealthy(), true);
  assert.equal(diagnostics.readDiagnostic(path.join(root, diagnostics.FILE_NAME)), null);
  assert.equal(readinessFixture.reporter.last(), null);
  const resolvedWrites = readinessFixture.writes(); await readinessFixture.world.isAgentHealthy(); assert.equal(readinessFixture.writes(), resolvedWrites);
  const ready = { ok: true, service: 'JASPER Local Agent', build: built, instanceId: 'owned-helper' };
  assert(identity.readyPayloadMatches(ready, built, 'owned-helper'));
  assert.equal(identity.readinessRejection(ready, built, ''), 'missing_instance');
  assert.equal(identity.readinessRejection(ready, built, 'another-helper'), 'instance_mismatch');
  assert.equal(identity.readinessRejection({ ...ready, build: null }, built, 'owned-helper'), 'helper_identity_unavailable');
  assert.equal(identity.readinessRejection({ ...ready, build: { ...built, bundleDigest: '0'.repeat(64) } }, built, 'owned-helper'), 'build_mismatch');
  assert.equal(identity.readinessRejection({ diagnostic: 'source_identity_unavailable' }, built, 'owned-helper'), 'source_identity_unavailable');
  await fs.writeFile(path.join(fixture, 'package.json'), JSON.stringify({ version: '0.1.0-beta.1', modified: true }));
  assert.throws(() => identity.assertFreshBuild(fixture), /stale/);
  git('checkout', '--', 'package.json');
  const untracked = path.join(fixture, 'new-code.mjs');
  await fs.writeFile(untracked, 'export const answer = 1;');
  assert.throws(() => identity.assertFreshBuild(fixture), /stale/);
  assert.throws(() => identity.writeBuiltIdentity(fixture, source), /changed during/);
  const firstDirty = identity.sourceIdentity(fixture);
  await fs.writeFile(untracked, 'export const answer = 2;');
  const edited = identity.sourceIdentity(fixture);
  assert.notEqual(edited.sourceDigest, firstDirty.sourceDigest);
  await fs.chmod(untracked, 0o755);
  assert.notEqual(identity.sourceIdentity(fixture).sourceDigest, edited.sourceDigest);
  await fs.unlink(untracked);
  assert.deepEqual(identity.runtimeIdentity(fixture, true), built);

  const reports = [];
  const reporter = diagnostics.createReporter({ report: value => reports.push(value) });
  const mismatch = { ...built, sourceDigest: 'a'.repeat(64) };
  reporter.reject('build_mismatch', built, mismatch);
  reporter.reject('build_mismatch', built, mismatch);
  assert.equal(reports.length, 1, 'repeated readiness rejection is throttled');
  assert.deepEqual(reports[0].mismatchedFields, ['sourceDigest']);
  assert.match(reports[0].recovery, /Quit Jasper.*rebuild/i);
  diagnostics.writeDiagnostic(root, { ...reports[0], rawPayload: 'DO_NOT_INCLUDE', instanceId: 'DO_NOT_INCLUDE', recovery: 'DO_NOT_INCLUDE' });
  const diagnosticPath = path.join(root, diagnostics.FILE_NAME);
  const redacted = diagnostics.readDiagnostic(diagnosticPath);
  assert.equal(redacted.reason, 'build_mismatch');
  assert(!JSON.stringify(redacted).includes('DO_NOT_INCLUDE'));
  await fs.writeFile(diagnosticPath, '{bad json');
  assert.equal(diagnostics.readDiagnostic(diagnosticPath), null);
  await fs.unlink(diagnosticPath);
  await fs.symlink(path.join(fixture, 'package.json'), diagnosticPath);
  assert.equal(diagnostics.readDiagnostic(diagnosticPath), null);
  await fs.unlink(diagnosticPath);
  reporter.reset(); reporter.reject('timeout');
  assert.equal(reports.length, 2);

  assert.equal(identity.nativeVersion('0.1.0-beta.1'), '0.1.0');
  assert.equal(identity.nativeVersion('0.1.0-beta.2'), '0.1.0');
  for (const invalid of ['1.2', '1.2.03', '1.2.3 injected', '1.2.3-']) assert.throws(() => identity.nativeVersion(invalid));
  const command = buildAlphaPkgCommand({ payloadRoot: root, pkgPath: path.join(root, 'test.pkg'), version: '0.1.0-beta.1' });
  assert.equal(command.args[command.args.indexOf('--version') + 1], '0.1.0');
  if (process.platform === 'darwin') {
    const app = path.join(root, 'Fixture.app');
    const plistPaths = [path.join(app, 'Contents', 'Info.plist'), path.join(app, 'Contents', 'Frameworks', 'Fixture Helper.app', 'Contents', 'Info.plist')];
    for (const [index, plist] of plistPaths.entries()) {
      await fs.mkdir(path.dirname(plist), { recursive: true });
      await fs.writeFile(plist, `<?xml version="1.0"?><plist version="1.0"><dict>${index === 0 ? '<key>CFBundleVersion</key><string>0.1.0-beta.1</string><key>CFBundleShortVersionString</key><string>0.1.0-beta.1</string>' : ''}</dict></plist>`);
    }
    await normalizeNativeVersions(app, source.version);
    await normalizeNativeVersions(app, source.version);
    for (const plist of plistPaths) {
      for (const [key, expected] of [['CFBundleVersion', '0.1.0'], ['CFBundleShortVersionString', '0.1.0'], ['JasperReleaseVersion', source.version]]) {
        assert.equal(execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, plist], { encoding: 'utf8', env }).trim(), expected);
      }
    }
  }
  // Packaged runtime has no Git dependency; unknown source identity is tolerated
  // only by standalone helpers and never satisfies desktop readiness.
  await fs.rm(path.join(fixture, '.git'), { recursive: true });
  assert.throws(() => identity.sourceIdentity(fixture), error => error.code === 'source_unavailable' && /require Git.*checkout.*HEAD/.test(error.message));
  assert.deepEqual(identity.agentRuntimeIdentity(fixture), { build: null, diagnostic: 'source_identity_unavailable' });
  assert.deepEqual(identity.runtimeIdentity(fixture, true), built);
  await fs.writeFile(path.join(fixture, 'dist', identity.BUILD_FILE), '{}');
  assert.throws(() => identity.agentRuntimeIdentity(fixture, true), /invalid/);

  const listener = net.createServer();
  listener.listen(0, '127.0.0.1'); await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  child = spawn(process.execPath, [path.join(projectRoot, 'server/localAgent.mjs')], {
    cwd: fixture, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, PATH: '/nonexistent', NODE_ENV: 'test',
      JASPER_APP_ROOT: fixture, JASPER_RUNTIME_ROOT: path.join(root, 'runtime'), JASPER_APP_CONFIG_DIR: path.join(root, 'config'),
      JASPER_OBSIDIAN_VAULT: path.join(root, 'vault'), JASPER_PROVIDER_CREDENTIAL_STORE: 'file', JASPER_SKIP_LOCAL_ENV: '1',
      JASPER_AGENT_PORT: String(port), JASPER_HOME_INTERCOM_PORT: '0', JASPER_ALLOWED_ORIGINS: 'http://127.0.0.1:3001',
      JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0', JASPER_DISABLE_OB1_MIRROR: '1',
    },
  });
  let output = ''; child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  let health;
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && child.exitCode === null) {
    health = await fetch(`http://127.0.0.1:${port}/health`).then(response => response.json()).catch(() => null);
    if (health?.ok) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(health?.ok, true, `source-zip/no-Git helper did not stay available: ${output}`);
  assert.equal(health.build, null);
  assert.equal(health.buildDiagnostic, 'source_identity_unavailable');
  const unavailable = await fetch(`http://127.0.0.1:${port}/ready`).then(response => response.json());
  assert.equal(unavailable.ok, false);
  assert(!identity.readyPayloadMatches(unavailable, built, 'owned-helper'));
  const browser = await fetch(`http://127.0.0.1:${port}/ready`, { headers: { Origin: 'http://127.0.0.1:3001' } }).then(response => response.json());
  assert(!Object.hasOwn(browser, 'instanceId'));
  console.log('Release identity passed: asset/source changes, helper diagnostics, native metadata fixtures, and isolated live source-zip/no-Git startup.');
} finally {
  if (child && child.exitCode === null) {
    const exited = once(child, 'exit');
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await exited; clearTimeout(timer);
  }
  await fs.rm(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
}
