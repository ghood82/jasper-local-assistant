import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildAlphaReleaseEvidence, writeAlphaReleaseEvidence } from './alpha-release-evidence.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-alpha-release-evidence-smoke-'));

try {
  const zipPath = path.join(tempRoot, 'Jasper Alpha-darwin-arm64.zip');
  const manifestPath = path.join(tempRoot, 'Jasper Alpha-darwin-arm64.manifest.json');
  const checksumPath = path.join(tempRoot, 'Jasper Alpha-darwin-arm64.sha256');
  const inventoryPath = path.join(tempRoot, 'Jasper Alpha-darwin-arm64', 'Jasper Alpha Dependency Inventory.json');
  const reviewPath = path.join(tempRoot, 'third-party-review.md');
  const checklistPath = path.join(tempRoot, 'completed-clean-install.txt');
  const evidenceJsonPath = path.join(tempRoot, 'evidence.json');
  const evidenceMarkdownPath = path.join(tempRoot, 'evidence.md');

  await fs.mkdir(path.dirname(inventoryPath), { recursive: true });
  await fs.writeFile(zipPath, 'synthetic alpha zip payload', 'utf8');
  const zipSha256 = crypto.createHash('sha256').update('synthetic alpha zip payload').digest('hex');
  const zipStats = await fs.stat(zipPath);
  await fs.writeFile(checksumPath, `${zipSha256}  ${path.basename(zipPath)}${os.EOL}`, 'utf8');
  await fs.writeFile(manifestPath, `${JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    product: 'Jasper Alpha',
    channel: 'controlled-alpha',
    source: {
      gitCommit: 'a'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    zip: {
      fileName: path.basename(zipPath),
      sizeBytes: zipStats.size,
      sha256: zipSha256,
    },
    gates: {
      privacyScan: 'passed',
      packageSmokeCommand: 'npm run smoke:alpha:mac',
      releaseAuditCommand: 'npm run release:audit',
    },
    includedEvidence: [
      'Jasper Alpha Install Notes.txt',
      'Jasper Alpha Setup Guide.txt',
      'Jasper Alpha Clean Install Checklist.txt',
      'Jasper Alpha Dependency Inventory.json',
      'Jasper Alpha Dependency Notices.txt',
    ],
    commercialBlockers: [
      'Signing and notarization are required before paid beta.',
    ],
  }, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(inventoryPath, `${JSON.stringify({
    schema: 'jasper.releaseDependencyInventory.v1',
    summary: {
      totalPackages: 3,
      reviewRequiredCount: 1,
      prohibitedLicenseCount: 0,
    },
    packages: [],
  }, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(reviewPath, [
    '# Review',
    '### mapbox-gl',
    '- Status: not applicable',
    '- Reason: mapbox-gl is not shipped in the runtime dependency graph.',
    '',
  ].join(os.EOL), 'utf8');

  const missingEvidence = await buildAlphaReleaseEvidence({
    zipPath,
    manifestPath,
    checksumPath,
    dependencyInventoryPath: inventoryPath,
    thirdPartyReviewPath: reviewPath,
    outPath: evidenceJsonPath,
    markdownPath: evidenceMarkdownPath,
    releaseBranch: 'main',
    skipSigningPreflight: true,
  });
  assert.equal(missingEvidence.readiness.controlledAlphaAutomatedReady, true);
  assert.equal(missingEvidence.readiness.wideningAlphaReady, false);
  assert.equal(missingEvidence.manualEvidence.cleanMacInstall.result, 'MISSING');
  assert.match(missingEvidence.readiness.nextRequiredManualEvidence, /Clean Install Checklist/);

  await fs.writeFile(checklistPath, [
    'Jasper Alpha Clean Install Checklist',
    '',
    'Tester:',
    '- Name: Test User',
    '- Email or team: Alpha QA',
    '- Date: 2026-06-04',
    '- Mac model: MacBook Pro M3',
    '- macOS version: 15.5',
    '- DMG filename: Jasper Alpha-darwin-arm64.dmg',
    '- Zip fallback filename, if used:',
    '',
    'Download and open:',
    '[x] Downloaded the primary DMG from the shared Jasper alpha link.',
    '[x] Opened the DMG and saw Jasper Alpha.app, or used the zip fallback only if the DMG was unavailable.',
    '[x] Opened Jasper Alpha.app without Terminal.',
    '[x] Confirmed no Node or developer tools were required.',
    '',
    'Setup surfaces:',
    '[x] Settings > Model Access is visible.',
    '[x] Settings > Admin Controls is visible.',
    '[x] Settings > Uninstall & Data is visible.',
    '[x] Gmail setup does not ask the user to create Google Cloud credentials.',
    '',
    'Result:',
    '- Overall result: PASS',
    '- Blocking issue: None',
    '',
  ].join(os.EOL), 'utf8');
  const passingEvidence = await buildAlphaReleaseEvidence({
    zipPath,
    manifestPath,
    checksumPath,
    dependencyInventoryPath: inventoryPath,
    thirdPartyReviewPath: reviewPath,
    cleanInstallChecklistPath: checklistPath,
    outPath: evidenceJsonPath,
    markdownPath: evidenceMarkdownPath,
    releaseBranch: 'main',
    skipSigningPreflight: true,
  });
  await writeAlphaReleaseEvidence(passingEvidence);
  assert.equal(passingEvidence.manualEvidence.cleanMacInstall.result, 'PASS');
  assert.equal(passingEvidence.manualEvidence.cleanMacInstall.valid, true);
  assert.equal(passingEvidence.readiness.wideningAlphaReady, true);
  assert.equal(passingEvidence.readiness.paidBetaReady, false);
  const evidenceMarkdown = await fs.readFile(evidenceMarkdownPath, 'utf8');
  assert.match(evidenceMarkdown, /Clean-Mac checklist valid: YES/);
  assert.match(evidenceMarkdown, /Clean-Mac checklist items: 8\/8/);
  assert.match(evidenceMarkdown, /Widen alpha ready: YES/);
  assert.equal(JSON.parse(await fs.readFile(evidenceJsonPath, 'utf8')).schema, 'jasper.alphaReleaseEvidence.v1');

  console.log(JSON.stringify({
    ok: true,
    evidenceJsonPath,
    evidenceMarkdownPath,
    missingCleanInstallBlocksWidening: true,
    passingCleanInstallAllowsWidening: true,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
