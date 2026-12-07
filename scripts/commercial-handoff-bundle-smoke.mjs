import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCommercialHandoffBundle,
  parseCommercialHandoffBundleArgs,
  writeCommercialHandoffBundle,
} from './commercial-handoff-bundle.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-commercial-handoff-bundle-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const outputName = 'Jasper Alpha-darwin-arm64';
  const packagedOutputDir = path.join(releaseRoot, outputName);
  const evidenceKitDir = path.join(releaseRoot, 'Jasper Alpha-commercial-evidence-kit');
  const cleanInstallTesterPacketDir = path.join(releaseRoot, 'Jasper Alpha-clean-install-tester-packet');
  await seedReleaseRoot({ releaseRoot, packagedOutputDir, evidenceKitDir, cleanInstallTesterPacketDir, outputName });

  const bundle = await buildCommercialHandoffBundle({ releaseRoot, arch: 'arm64' });
  assert.equal(bundle.schema, 'jasper.commercialHandoffBundle.v1');
  assert.equal(bundle.ready, false);
  assert.equal(bundle.artifact.sha256, 'a'.repeat(64));
  assert.equal(bundle.artifact.dmgSha256, 'd'.repeat(64));
  assert.equal(bundle.artifact.primaryDirectDownload, 'dmg');
  assert(bundle.entries.some(entry => entry.id === 'app_dmg'));
  assert(bundle.entries.some(entry => entry.id === 'dmg_sha256'));
  assert(bundle.entries.some(entry => entry.id === 'app_zip'));
  assert(bundle.entries.some(entry => entry.id === 'commercial_evidence_kit'));
  assert(bundle.entries.some(entry => entry.id === 'clean_install_tester_packet'));

  const output = await writeCommercialHandoffBundle(bundle);
  const startHereHtml = await fs.readFile(path.join(output.outDir, 'START-HERE.html'), 'utf8');
  const readme = await fs.readFile(path.join(output.outDir, 'README-FIRST.md'), 'utf8');
  assert.match(startHereHtml, /Jasper commercial handoff/);
  assert.match(startHereHtml, /Start Here/);
  assert.match(startHereHtml, /3 outside-owner handoff\(s\) and 2 release-engineer gate\(s\) remain before paid beta/);
  assert.match(startHereHtml, /direct-download Mac app/);
  assert.match(startHereHtml, /Controlled alpha/);
  assert.match(startHereHtml, /Widening alpha/);
  assert.match(startHereHtml, /Paid beta/);
  assert.match(startHereHtml, /artifact\/Jasper%20Alpha-darwin-arm64\.dmg/);
  assert.match(startHereHtml, /owner-actions\/Jasper%20Alpha-commercial-owner-action-packet\.md/);
  assert.match(startHereHtml, /owner-actions\/Jasper%20Alpha-commercial-evidence-kit\/00-owner-request-messages\.md/);
  assert.match(startHereHtml, /tester-packet\/Jasper%20Alpha-clean-install-tester-packet\/START-HERE\.html/);
  assert.match(startHereHtml, /owner-actions\/Jasper%20Alpha-commercial-evidence-kit\/02-apple-signing-start-here\.html/);
  assert.match(startHereHtml, /Apple signing start page/);
  assert.match(startHereHtml, /owner-actions\/Jasper%20Alpha-commercial-evidence-kit\/03-google-oauth-start-here\.html/);
  assert.match(startHereHtml, /Google OAuth start page/);
  assert.match(startHereHtml, /owner-actions\/Jasper%20Alpha-commercial-evidence-kit\/04-direct-download-hosting-evidence\.md/);
  assert.match(startHereHtml, /release-evidence\/Jasper%20Alpha-paid-beta-readiness\.html/);
  assert.match(startHereHtml, /Paid-beta readiness page/);
  assert.match(startHereHtml, /Send to: Nontechnical Mac tester/);
  assert.match(startHereHtml, /Send to: Apple Developer account owner/);
  assert.match(startHereHtml, /Send to: Jasper web host owner/);
  assert.match(startHereHtml, /HOSTING-START-HERE\.html/);
  assert.match(startHereHtml, /Do not add Apple passwords, certificate private material, OAuth client secrets/);
  assert.match(startHereHtml, /Opening it does not upload files or contact Jasper/);
  assert.doesNotMatch(startHereHtml, /b{40}/);
  assert(!startHereHtml.includes(tempRoot));
  assert(!startHereHtml.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(startHereHtml));
  assert.match(readme, /Open `START-HERE\.html` first/);
  assert.match(readme, /What To Send/);
  assert.match(readme, /Primary DMG/);
  assert.match(readme, /Do Not Include Secrets/);
  assert.match(readme, /05-mapbox-commercial-review-evidence\.md/);
  assert.doesNotMatch(readme, /04-mapbox-commercial-review-evidence\.md/);
  assert.match(readme, /Jasper web host owner/);
  assert.match(readme, /Jasper Alpha-direct-download-site\.zip/);
  assert.match(readme, /HOSTING-START-HERE\.html/);
  assert.match(readme, /release:direct-download:host-check/);
  assert(await exists(path.join(output.outDir, 'artifact', `${outputName}.dmg`)));
  assert(await exists(path.join(output.outDir, 'artifact', `${outputName}.zip`)));
  assert(await exists(path.join(output.outDir, 'START-HERE.html')));
  assert(await exists(path.join(output.outDir, 'owner-actions', 'Jasper Alpha-commercial-evidence-kit', 'README-FIRST.md')));
  assert(await exists(path.join(output.outDir, 'owner-actions', 'Jasper Alpha-commercial-evidence-kit', '00-owner-request-messages.md')));
  assert(await exists(path.join(output.outDir, 'owner-actions', 'Jasper Alpha-commercial-evidence-kit', '02-apple-signing-start-here.html')));
  assert(await exists(path.join(output.outDir, 'owner-actions', 'Jasper Alpha-commercial-evidence-kit', '03-google-oauth-start-here.html')));
  assert(await exists(path.join(output.outDir, 'tester-packet', 'Jasper Alpha-clean-install-tester-packet', 'START-HERE.html')));
  assert(await exists(path.join(output.outDir, 'tester-packet', 'Jasper Alpha-clean-install-tester-packet', 'FILL-CHECKLIST.html')));
  assert(await exists(path.join(output.outDir, 'tester-packet', 'Jasper Alpha-clean-install-tester-packet', 'README-CLEAN-INSTALL-TESTER.md')));
  assert(await exists(path.join(output.outDir, 'user-docs', 'Jasper Alpha Setup Guide.txt')));
  assert(await exists(path.join(output.outDir, 'release-evidence', 'Jasper Alpha-paid-beta-readiness.html')));

  const manifest = JSON.parse(await fs.readFile(output.manifestPath, 'utf8'));
  assert.equal(manifest.schema, 'jasper.commercialHandoffBundle.v1');
  assert.equal(manifest.ready, false);
  assert.equal(manifest.artifact.sha256, 'a'.repeat(64));
  assert.equal(manifest.artifact.dmgSha256, 'd'.repeat(64));
  assert.equal(manifest.startHere, 'START-HERE.html');
  assert.equal(manifest.ownerBrief.nextActions.length, 3);
  assert(manifest.files.some(file => file.relativePath === `artifact/${outputName}.dmg`));
  assert(manifest.files.some(file => file.relativePath === `artifact/${outputName}.zip`));
  assert(manifest.files.some(file => file.relativePath === 'START-HERE.html'));
  assert(manifest.files.some(file => file.relativePath === 'owner-actions/Jasper Alpha-commercial-evidence-kit/02-apple-signing-start-here.html'));
  assert(manifest.files.some(file => file.relativePath === 'owner-actions/Jasper Alpha-commercial-evidence-kit/03-google-oauth-start-here.html'));
  assert(manifest.files.some(file => file.relativePath === 'release-evidence/Jasper Alpha-paid-beta-readiness.html'));
  assert(manifest.files.some(file => file.relativePath === 'tester-packet/Jasper Alpha-clean-install-tester-packet/START-HERE.html'));
  assert(manifest.files.some(file => file.relativePath === 'tester-packet/Jasper Alpha-clean-install-tester-packet/FILL-CHECKLIST.html'));
  assert(manifest.files.some(file => file.relativePath === 'tester-packet/Jasper Alpha-clean-install-tester-packet/README-CLEAN-INSTALL-TESTER.md'));
  assert(manifest.files.every(file => /^[a-f0-9]{64}$/.test(file.sha256)));

  const skippedArtifact = await buildCommercialHandoffBundle({
    releaseRoot,
    arch: 'arm64',
    includeArtifact: false,
    outDir: path.join(releaseRoot, 'Jasper Alpha-commercial-handoff-no-artifact'),
  });
  assert(!skippedArtifact.entries.some(entry => entry.id === 'app_zip'));
  assert(!skippedArtifact.entries.some(entry => entry.id === 'app_dmg'));
  const skippedOutput = await writeCommercialHandoffBundle(skippedArtifact);
  assert(!(await exists(path.join(skippedOutput.outDir, 'artifact', `${outputName}.zip`))));
  assert(!(await exists(path.join(skippedOutput.outDir, 'artifact', `${outputName}.dmg`))));
  assert(await exists(path.join(skippedOutput.outDir, 'artifact', `${outputName}.sha256`)));

  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-paid-beta-readiness.json'), JSON.stringify({
    schema: 'jasper.paidBetaReadiness.v1',
    ready: false,
    blockers: [],
  }, null, 2), 'utf8');
  const ownerFallback = await buildCommercialHandoffBundle({
    releaseRoot,
    arch: 'arm64',
    includeArtifact: false,
  });
  assert.deepEqual(ownerFallback.blockers, ['Clean-Mac install checklist has not passed validation.']);

  const parsed = parseCommercialHandoffBundleArgs([
    '--arch=x64',
    `--release-root=${releaseRoot}`,
    '--skip-artifact',
    '--paid-beta-html=/tmp/paid-beta.html',
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.includeArtifact, false);
  assert.equal(parsed.paidBetaHtmlPath, '/tmp/paid-beta.html');

  console.log(JSON.stringify({
    ok: true,
    copiedEntryCount: output.copiedEntryCount,
    fileCount: output.fileCount,
    outDir: output.outDir,
    skippedArtifactFileCount: skippedOutput.fileCount,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function seedReleaseRoot({ releaseRoot, packagedOutputDir, evidenceKitDir, cleanInstallTesterPacketDir, outputName }) {
  await fs.mkdir(releaseRoot, { recursive: true });
  await fs.mkdir(packagedOutputDir, { recursive: true });
  await fs.mkdir(evidenceKitDir, { recursive: true });
  await fs.mkdir(cleanInstallTesterPacketDir, { recursive: true });
  await fs.writeFile(path.join(releaseRoot, `${outputName}.zip`), 'synthetic app zip', 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.sha256`), `${'a'.repeat(64)}  ${outputName}.zip${os.EOL}`, 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.dmg`), 'synthetic app dmg', 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.dmg.sha256`), `${'d'.repeat(64)}  ${outputName}.dmg${os.EOL}`, 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.manifest.json`), JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    zip: {
      fileName: `${outputName}.zip`,
      sha256: 'a'.repeat(64),
    },
    dmg: {
      fileName: `${outputName}.dmg`,
      checksumFileName: `${outputName}.dmg.sha256`,
      sha256: 'd'.repeat(64),
      primaryDirectDownload: true,
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    commercialBlockers: [
      'Clean-Mac human install evidence still required before widening alpha.',
      'Signing and notarization are required before paid beta.',
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.evidence.json`), JSON.stringify({
    schema: 'jasper.alphaReleaseEvidence.v1',
    artifact: {
      fileName: `${outputName}.zip`,
      sha256: 'a'.repeat(64),
      dmg: {
        fileName: `${outputName}.dmg`,
        sha256: 'd'.repeat(64),
      },
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    readiness: {
      controlledAlphaAutomatedReady: true,
      wideningAlphaReady: false,
      paidBetaReady: false,
    },
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.evidence.md`), '# Alpha Evidence\n\nNot ready.\n', 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-paid-beta-readiness.json'), JSON.stringify({
    schema: 'jasper.paidBetaReadiness.v1',
    ready: false,
    artifact: {
      fileName: `${outputName}.zip`,
      sha256: 'a'.repeat(64),
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    blockers: [
      'Clean-Mac install checklist has not passed validation.',
      'App artifact is not verified as Developer ID signed and notarized.',
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-paid-beta-readiness.md'), '# Paid Beta Readiness\n\nBlocked.\n', 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-paid-beta-readiness.html'), '<!doctype html><title>Paid Beta Readiness</title><h1>Blocked</h1>', 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-commercial-owner-action-packet.json'), JSON.stringify({
    schema: 'jasper.commercialOwnerActionPacket.v1',
    ready: false,
    artifact: {
      fileName: `${outputName}.zip`,
      sha256: 'a'.repeat(64),
      sourceCommit: 'b'.repeat(40),
      sourceBranch: 'main',
    },
    blockers: ['Clean-Mac install checklist has not passed validation.'],
    ownerBrief: {
      summary: '3 outside-owner handoff(s) and 2 release-engineer gate(s) remain before paid beta. Start with outside owners.',
      distributionModel: 'Jasper is a direct-download Mac app. The app and local agent run on the user Mac; cloud accounts are used only for connected services.',
      nextActions: [
        {
          id: 'clean_mac_install',
          title: 'Complete clean-Mac install evidence',
          status: 'blocked',
          audience: 'Nontechnical Mac tester',
          plainRequest: 'Install Jasper from the clean-install tester packet and return a passing checklist.',
          send: ['release/alpha/Jasper Alpha-clean-install-tester-packet.zip'],
          askFor: ['Completed checklist and validator PASS result'],
        },
        {
          id: 'developer_id_signing',
          title: 'Sign and notarize the direct-download Mac artifact',
          status: 'blocked',
          audience: 'Apple Developer account owner',
          plainRequest: 'Provide Developer ID and notary evidence for this direct-download Mac app.',
          send: ['docs/compliance/jasper-alpha-signing-notarization.md'],
          askFor: ['Developer ID Application identity name and Team ID'],
        },
        {
          id: 'direct_download_hosting',
          title: 'Publish and verify the direct-download site',
          status: 'blocked',
          audience: 'Jasper web host owner',
          plainRequest: 'Open HOSTING-START-HERE.html from the direct-download site archive, upload it unchanged, and return the public download-page URL.',
          send: ['release/alpha/Jasper Alpha-direct-download-site.zip'],
          askFor: ['Confirmation that HOSTING-START-HERE.html was reviewed before upload', 'Public HTTPS URL'],
        },
      ],
    },
    recommendedOrder: [
      'clean_mac_install',
      'developer_id_signing',
      'direct_download_hosting',
      'manifest_blockers',
      'paid_beta_preflight',
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-commercial-owner-action-packet.md'), '# Owner Actions\n\nBlocked.\n', 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-google-oauth-readiness.json'), JSON.stringify({
    schema: 'jasper.googleOAuthProductionReadiness.v1',
    ready: false,
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-third-party-readiness.json'), JSON.stringify({
    schema: 'jasper.thirdPartyCommercialReadiness.v1',
    ready: false,
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-commercial-blockers-sync.json'), JSON.stringify({
    schema: 'jasper.commercialBlockerSync.v1',
    ready: false,
    remainingBlockers: ['Clean-Mac human install evidence still required before widening alpha.'],
  }, null, 2), 'utf8');

  await fs.writeFile(path.join(evidenceKitDir, 'commercial-evidence-kit.json'), JSON.stringify({
    schema: 'jasper.commercialEvidenceKit.v1',
    ready: false,
    artifact: {
      fileName: `${outputName}.zip`,
      sha256: 'a'.repeat(64),
      sourceCommit: 'b'.repeat(40),
      sourceBranch: 'main',
    },
    blockers: ['Clean-Mac install checklist has not passed validation.'],
    files: [],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(evidenceKitDir, 'README-FIRST.md'), '# Evidence Kit\n\nDo not include secrets.\n', 'utf8');
  await fs.writeFile(path.join(evidenceKitDir, '00-owner-request-messages.md'), '# Owner Request Messages\n\nDo not include secrets.\n', 'utf8');
  await fs.writeFile(path.join(evidenceKitDir, '01-clean-mac-install-checklist.txt'), 'Jasper Alpha Clean Install Checklist\n\n- Overall result: FAIL\n', 'utf8');
  await fs.writeFile(path.join(evidenceKitDir, '02-apple-signing-start-here.html'), '<!doctype html><title>Apple Signing</title><h1>Sign And Notarize Jasper</h1>\n', 'utf8');
  await fs.writeFile(path.join(evidenceKitDir, '02-apple-signing-notarization-evidence.md'), '# Apple Signing Evidence\n\nDo not include secrets.\n', 'utf8');
  await fs.writeFile(path.join(evidenceKitDir, '03-google-oauth-start-here.html'), '<!doctype html><title>Google OAuth</title><h1>Make Gmail Connect Work For Normal Users</h1>\n', 'utf8');
  await fs.writeFile(path.join(cleanInstallTesterPacketDir, 'README-CLEAN-INSTALL-TESTER.md'), '# Tester Packet\n\nDo not include secrets.\n', 'utf8');
  await fs.writeFile(path.join(cleanInstallTesterPacketDir, 'START-HERE.html'), '<!doctype html><title>Start Here</title><h1>Start Here</h1>\n', 'utf8');
  await fs.writeFile(path.join(cleanInstallTesterPacketDir, 'FILL-CHECKLIST.html'), '<!doctype html><title>Fill Checklist</title><h1>Fill Checklist</h1>\n', 'utf8');
  await fs.writeFile(path.join(cleanInstallTesterPacketDir, 'RETURN-INSTRUCTIONS.txt'), 'Return completed checklist only.\n', 'utf8');
  await fs.writeFile(path.join(cleanInstallTesterPacketDir, 'clean-install-tester-packet.json'), JSON.stringify({
    schema: 'jasper.cleanInstallTesterPacket.v1',
    readyForCleanInstallTest: true,
  }, null, 2), 'utf8');

  for (const fileName of [
    'Jasper Alpha Install Notes.txt',
    'Jasper Alpha Setup Guide.txt',
    'Jasper Alpha Clean Install Checklist.txt',
    'Jasper Alpha Dependency Inventory.json',
    'Jasper Alpha Dependency Notices.txt',
  ]) {
    await fs.writeFile(path.join(packagedOutputDir, fileName), `${fileName}${os.EOL}`, 'utf8');
  }
}

async function exists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
