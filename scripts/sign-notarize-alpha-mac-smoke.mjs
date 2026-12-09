import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseSignNotarizeArgs, signNotarizeAlphaMac } from './sign-notarize-alpha-mac.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-sign-notarize-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const outputName = 'Jasper Alpha-darwin-arm64';
  const outputDir = path.join(releaseRoot, outputName);
  const appPath = path.join(outputDir, 'Jasper Alpha.app');
  const manifestPath = path.join(releaseRoot, `${outputName}.manifest.json`);
  const checksumPath = path.join(releaseRoot, `${outputName}.sha256`);
  const zipPath = path.join(releaseRoot, `${outputName}.zip`);
  const entitlementsPath = path.join(tempRoot, 'entitlements.plist');

  await fs.mkdir(path.join(appPath, 'Contents'), { recursive: true });
  await fs.writeFile(path.join(appPath, 'Contents', 'Info.plist'), 'synthetic app', 'utf8');
  await fs.writeFile(zipPath, 'unsigned zip', 'utf8');
  await fs.writeFile(entitlementsPath, '<plist version="1.0"><dict></dict></plist>', 'utf8');
  await fs.writeFile(manifestPath, `${JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    product: 'Jasper Alpha',
    channel: 'controlled-alpha',
    zip: {
      fileName: path.basename(zipPath),
      relativePath: path.relative(tempRoot, zipPath),
      sizeBytes: 12,
      sha256: '0'.repeat(64),
    },
    app: {
      bundleName: 'Jasper Alpha.app',
      relativePath: path.relative(tempRoot, appPath),
    },
    commercialBlockers: [
      'Clean-Mac human install evidence still required before widening alpha.',
      'Signing and notarization are required before paid beta.',
    ],
  }, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(checksumPath, `${'0'.repeat(64)}  ${path.basename(zipPath)}${os.EOL}`, 'utf8');

  const commands = [];
  const runner = async step => {
    commands.push(step);
    if (step.id === 'zip_for_notary') {
      await fs.writeFile(step.args.at(-1), 'notary zip', 'utf8');
    }
    if (step.id === 'rebuild_distribution_zip') {
      await fs.writeFile(step.args.at(-1), 'signed distribution zip', 'utf8');
    }
    if (step.id === 'notary_submit') {
      return {
        ok: true,
        stdout: JSON.stringify({ id: 'notary-submission-1', status: 'Accepted' }),
        stdoutJson: { id: 'notary-submission-1', status: 'Accepted' },
      };
    }
    return { ok: true, stdout: '', stderr: '' };
  };

  const parsed = parseSignNotarizeArgs([
    '--arch=x64',
    '--identity=Developer ID Application: Jasper Test (TEAMID1234)',
    '--notary-profile=jasper-notary',
    '--preflight',
    '--allow-not-ready',
  ], {});
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.notaryProfile, 'jasper-notary');
  assert.equal(parsed.preflight, true);
  assert.equal(parsed.allowNotReady, true);

  const preflightCommands = [];
  const notReadyPreflight = await signNotarizeAlphaMac({
    appPath,
    zipPath,
    manifestPath,
    checksumPath,
    entitlementsPath,
    preflight: true,
  }, async step => {
    preflightCommands.push(step.id);
    if (step.id === 'find_identity') {
      return {
        ok: true,
        stdout: '  1) ABCDEF1234567890 "Apple Development: test@example.com (TEAMID1234)"\n     1 valid identities found',
        stderr: '',
      };
    }
    if (step.id === 'notarytool_version') {
      return { ok: true, stdout: 'notarytool 2.0.0', stderr: '' };
    }
    return { ok: true, stdout: '', stderr: '' };
  });
  assert.equal(notReadyPreflight.ok, false);
  assert.equal(notReadyPreflight.preflightOnly, true);
  assert.deepEqual(preflightCommands.sort(), ['find_identity', 'notarytool_version'].sort());
  assert.equal(notReadyPreflight.preflight.appleDevelopmentIdentityCount, 1);
  assert.equal(notReadyPreflight.preflight.developerIdApplicationIdentityCount, 0);
  assert.equal(notReadyPreflight.preflight.notarytoolAvailable, true);
  assert.equal(notReadyPreflight.preflight.notaryProfileConfigured, false);
  assert(notReadyPreflight.preflight.issues.some(issue => /Developer ID Application identity/i.test(issue)));
  assert(notReadyPreflight.preflight.issues.some(issue => /Only Apple Development/i.test(issue)));
  assert(notReadyPreflight.preflight.issues.some(issue => /Notarytool keychain profile/i.test(issue)));

  const result = await signNotarizeAlphaMac({
    appPath,
    zipPath,
    manifestPath,
    checksumPath,
    entitlementsPath,
    identity: 'Developer ID Application: Jasper Test (TEAMID1234)',
    notaryProfile: 'jasper-notary',
  }, runner);

  assert.equal(result.ok, true);
  assert.equal(result.notary.status, 'Accepted');
  assert.equal(result.notary.submissionId, 'notary-submission-1');
  assert.deepEqual(commands.map(command => command.id), [
    'codesign_native_host_approval',
    'codesign_native_mac_speech',
    'codesign_app',
    'verify_codesign',
    'zip_for_notary',
    'notary_submit',
    'staple_app',
    'validate_staple',
    'gatekeeper_assess',
    'rebuild_distribution_zip',
  ]);

  const nativeAuthSignature = commands.find(command => command.id === 'codesign_native_host_approval');
  assert.equal(nativeAuthSignature.args.at(-1), path.join(appPath, 'Contents/Resources/app/desktop/native/jasper-host-approval'));
  assert(nativeAuthSignature.args.includes('runtime'));
  assert(nativeAuthSignature.args.includes('Developer ID Application: Jasper Test (TEAMID1234)'));
  const codesign = commands.find(command => command.id === 'codesign_app');
  assert(codesign.args.includes('--options'));
  assert(codesign.args.includes('runtime'));
  assert(codesign.args.includes('--timestamp'));
  assert(codesign.args.includes('--entitlements'));

  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  assert.equal(manifest.signing.status, 'developer-id-notarized');
  assert.equal(manifest.signing.hardenedRuntime, true);
  assert.equal(manifest.signing.stapled, true);
  assert.equal(manifest.signing.gatekeeperAccepted, true);
  assert.equal(manifest.signing.notarySubmissionId, 'notary-submission-1');
  assert(!manifest.commercialBlockers.some(blocker => /signing|notarization/i.test(blocker)));
  assert.match(await fs.readFile(checksumPath, 'utf8'), /Jasper Alpha-darwin-arm64\.zip/);

  console.log(JSON.stringify({
    ok: true,
    commandCount: commands.length,
    zipSha256: result.zipSha256,
    remainingCommercialBlockers: manifest.commercialBlockers.length,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
