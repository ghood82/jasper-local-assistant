import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  buildAlphaPkgCommand,
  componentPlist,
  createAlphaPkg,
  parseAlphaPkgArgs,
  postinstallScript,
} from './alpha-pkg.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-alpha-pkg-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const outputName = 'Jasper Alpha-darwin-arm64';
  const packagedOutputDir = path.join(releaseRoot, outputName);
  const appPath = path.join(packagedOutputDir, 'Jasper Alpha.app');
  const manifestPath = path.join(releaseRoot, `${outputName}.manifest.json`);
  const pkgPath = path.join(releaseRoot, `${outputName}.pkg`);
  const pkgChecksumPath = path.join(releaseRoot, `${outputName}.pkg.sha256`);

  await fs.mkdir(appPath, { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    product: 'Jasper Alpha',
    channel: 'controlled-alpha',
    package: {
      version: '1.2.3',
    },
    distribution: {
      primaryArtifact: 'dmg',
      fallbackArtifact: 'zip',
    },
    zip: {
      fileName: `${outputName}.zip`,
      sha256: 'a'.repeat(64),
    },
    dmg: {
      fileName: `${outputName}.dmg`,
      sha256: 'd'.repeat(64),
      primaryDirectDownload: true,
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
  }, null, 2), 'utf8');

  const script = postinstallScript({ installLocation: '/Applications' });
  assert.match(script, /launchctl asuser/);
  assert.match(script, /\/Applications\/Jasper Alpha\.app/);
  assert.match(script, /\/usr\/bin\/open/);
  const trickyInstallLocation = `/Applications/Owner's \`literal\` $(printf unexpected)`;
  const trickyScript = postinstallScript({ installLocation: trickyInstallLocation });
  // Run only the generated assignment and a printf, never the installer actions.
  const assignment = trickyScript.split('\n')[1];
  const resolvedAppPath = execFileSync('/bin/sh', ['-c', `${assignment}\nprintf '%s' "$APP_PATH"`], { encoding: 'utf8' });
  assert.equal(resolvedAppPath, `${trickyInstallLocation}/Jasper Alpha.app`);
  // Execute the complete generated control flow with native commands replaced by
  // inert shell stubs. No real installer, account lookup, launchctl or open runs.
  for (const consoleUser of ['', 'root', 'fixture-user']) {
    for (const uid of ['', '0', 'invalid', '501']) {
      const launchLog = path.join(tempRoot, `launch-${consoleUser || 'empty'}-${uid || 'empty'}`);
      const stubbed = script
        .replace('/usr/bin/stat -f %Su /dev/console', `printf '%s' '${consoleUser}'`)
        .replace('/usr/bin/id -u "$LOGGED_IN_USER"', `printf '%s' '${uid}'`)
        .replace('/bin/launchctl asuser "$USER_ID" /usr/bin/sudo -u "$LOGGED_IN_USER" /usr/bin/open "$APP_PATH" >/dev/null 2>&1 &', `printf '%s' "$USER_ID:$LOGGED_IN_USER:$APP_PATH" > '${launchLog}'`);
      assert.doesNotMatch(stubbed, /\/(?:usr\/bin\/open|bin\/launchctl|usr\/bin\/sudo)/, 'Every launch invocation must be covered by the inert stub.');
      execFileSync('/bin/sh', ['-c', stubbed], { env: { PATH: '/usr/bin:/bin' } });
      const launched = await fs.readFile(launchLog, 'utf8').catch(() => '');
      assert.equal(launched, consoleUser === 'fixture-user' && uid === '501' ? `501:fixture-user:/Applications/Jasper Alpha.app` : '');
    }
  }

  const plist = componentPlist({ appRelativePath: 'Applications/Jasper Alpha.app' });
  assert.match(plist, /BundleIsRelocatable/);
  assert.match(plist, /<false\/>/);
  assert.match(plist, /Applications\/Jasper Alpha\.app/);

  const payloadRoot = path.join(tempRoot, 'payload');
  const componentPlistPath = path.join(tempRoot, 'components.plist');
  const command = buildAlphaPkgCommand({
    payloadRoot,
    componentPlistPath,
    pkgPath,
    scriptsDir: path.join(tempRoot, 'scripts'),
    packageInstallLocation: '/',
    identifier: 'tools.jasper.alpha',
    version: '1.2.3',
  });
  assert.equal(command.command, 'pkgbuild');
  assert.deepEqual(command.args.slice(0, 2), ['--root', payloadRoot]);
  assert(!command.args.includes('--component'));
  assert(command.args.includes('--component-plist'));
  assert(command.args.includes(componentPlistPath));
  assert(command.args.includes('--install-location'));
  assert(command.args.includes('/'));
  assert(command.args.includes('--scripts'));
  assert.equal(command.args.at(-1), pkgPath);

  const runOrder = [];
  const result = await createAlphaPkg({
    packagedOutputDir,
    manifestPath,
    pkgPath,
    pkgChecksumPath,
    installLocation: '/Applications',
    identifier: 'tools.jasper.alpha',
    allowNonMac: true,
  }, async step => {
    runOrder.push(step.id);
    assert.equal(step.command, 'pkgbuild');
    assert.equal(step.args.at(-1), pkgPath);
    const rootIndex = step.args.indexOf('--root');
    assert(rootIndex >= 0);
    const stagedApp = path.join(step.args[rootIndex + 1], 'Applications', 'Jasper Alpha.app');
    const stagedAppStat = await fs.stat(stagedApp);
    assert.equal(stagedAppStat.isDirectory(), true);
    const plistIndex = step.args.indexOf('--component-plist');
    assert(plistIndex >= 0);
    const plistText = await fs.readFile(step.args[plistIndex + 1], 'utf8');
    assert.match(plistText, /BundleIsRelocatable/);
    assert.match(plistText, /<false\/>/);
    await fs.writeFile(pkgPath, 'synthetic pkg payload', 'utf8');
  });

  assert.equal(result.ok, true);
  assert.equal(result.fileName, `${outputName}.pkg`);
  assert.equal(result.autoLaunch, true);
  assert.equal(result.sha256.length, 64);
  assert.deepEqual(runOrder, ['create_pkg']);

  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  assert.equal(manifest.distribution.primaryArtifact, 'dmg');
  assert.equal(manifest.distribution.fallbackArtifact, 'zip');
  assert.equal(manifest.distribution.installerCandidateArtifact, 'pkg');
  assert.equal(manifest.pkg.candidateOnly, true);
  assert.equal(manifest.pkg.nativeInstallVerified, false);
  assert.equal(manifest.distribution.installerArtifact, undefined);
  assert.equal(manifest.pkg.fileName, `${outputName}.pkg`);
  assert.equal(manifest.pkg.checksumFileName, `${outputName}.pkg.sha256`);
  assert.equal(manifest.pkg.sha256, result.sha256);
  assert.equal(manifest.pkg.installLocation, '/Applications');
  assert.equal(manifest.pkg.packageInstallLocation, '/');
  assert.equal(manifest.pkg.payloadAppRelativePath, 'Applications/Jasper Alpha.app');
  assert.equal(manifest.pkg.rootPayload, true);
  assert.equal(manifest.pkg.bundleRelocatable, false);
  assert.equal(manifest.pkg.launchesAppAfterInstall, true);
  assert.equal(manifest.pkg.opensStartupSetupFlow, true);

  const checksumText = await fs.readFile(pkgChecksumPath, 'utf8');
  assert(checksumText.includes(result.sha256));
  assert(checksumText.includes(`${outputName}.pkg`));

  const dryRun = await createAlphaPkg({
    packagedOutputDir,
    manifestPath,
    pkgPath,
    pkgChecksumPath,
    dryRun: true,
  });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.commands[0].id, 'create_pkg');

  const parsed = parseAlphaPkgArgs([
    '--arch=x64',
    `--release-root=${releaseRoot}`,
    '--identifier=tools.jasper.test',
    '--install-location=/Applications',
    '--version=9.9.9',
    '--no-auto-launch',
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.outputName, 'Jasper Alpha-darwin-x64');
  assert.equal(parsed.identifier, 'tools.jasper.test');
  assert.equal(parsed.version, '9.9.9');
  assert.equal(parsed.autoLaunch, false);
  assert.equal(path.basename(parsed.pkgPath), 'Jasper Alpha-darwin-x64.pkg');

  console.log(JSON.stringify({
    ok: true,
    pkgPath,
    pkgChecksumPath,
    sha256: result.sha256,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
