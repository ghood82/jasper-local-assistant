import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseCommercialBlockerSyncArgs,
  syncCommercialBlockers,
  writeCommercialBlockerSyncReport,
} from './commercial-blockers-sync.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-commercial-blockers-sync-smoke-'));

try {
  const manifestPath = path.join(tempRoot, 'Jasper Alpha-darwin-arm64.manifest.json');
  const evidencePath = path.join(tempRoot, 'Jasper Alpha-darwin-arm64.evidence.json');
  const googlePath = path.join(tempRoot, 'google-oauth.md');
  const thirdPartyPath = path.join(tempRoot, 'third-party.md');
  const outPath = path.join(tempRoot, 'sync.json');
  const knownBlockers = [
    'Clean-Mac human install evidence still required before widening alpha.',
    'Signing and notarization are required before paid beta.',
    'Jasper-owned Google OAuth production setup and verification are required before Gmail is broadly enabled.',
  ];

  await fs.writeFile(manifestPath, JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    commercialBlockers: knownBlockers,
  }, null, 2), 'utf8');
  await fs.writeFile(evidencePath, JSON.stringify({
    schema: 'jasper.alphaReleaseEvidence.v1',
    manualEvidence: {
      cleanMacInstall: {
        result: 'MISSING',
        valid: false,
      },
    },
  }, null, 2), 'utf8');
  await fs.writeFile(googlePath, pendingGoogleOAuthReview(), 'utf8');
  await fs.writeFile(thirdPartyPath, pendingThirdPartyReview(), 'utf8');

  const notReady = await syncCommercialBlockers({
    manifestPath,
    evidencePath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
    dryRun: true,
  });
  assert.equal(notReady.ready, false);
  assert.equal(notReady.removedBlockers.length, 0);
  assert.deepEqual(notReady.remainingBlockers, knownBlockers);
  assert.deepEqual(JSON.parse(await fs.readFile(manifestPath, 'utf8')).commercialBlockers, knownBlockers);

  await fs.writeFile(evidencePath, JSON.stringify({
    schema: 'jasper.alphaReleaseEvidence.v1',
    manualEvidence: {
      cleanMacInstall: {
        result: 'PASS',
        valid: true,
      },
    },
  }, null, 2), 'utf8');
  await fs.writeFile(manifestPath, JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    signing: {
      status: 'developer-id-notarized',
      gatekeeperAccepted: true,
    },
    commercialBlockers: [
      ...knownBlockers,
      'Human approval from a pilot customer is required before enterprise rollout.',
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(googlePath, readyGoogleOAuthReview(), 'utf8');
  await fs.writeFile(thirdPartyPath, readyThirdPartyReview(), 'utf8');

  const unknownPreserved = await syncCommercialBlockers({
    manifestPath,
    evidencePath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
  });
  assert.equal(unknownPreserved.ready, false);
  assert.equal(unknownPreserved.removedBlockers.length, 3);
  assert.deepEqual(unknownPreserved.remainingBlockers, [
    'Human approval from a pilot customer is required before enterprise rollout.',
  ]);
  assert.deepEqual(JSON.parse(await fs.readFile(manifestPath, 'utf8')).commercialBlockers, unknownPreserved.remainingBlockers);

  await fs.writeFile(manifestPath, JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    signing: {
      status: 'developer-id-notarized',
      gatekeeperAccepted: true,
    },
    commercialBlockers: knownBlockers,
  }, null, 2), 'utf8');
  const ready = await syncCommercialBlockers({
    manifestPath,
    evidencePath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
  });
  const writtenPath = await writeCommercialBlockerSyncReport(ready, outPath);
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.remainingBlockers, []);
  assert.equal(JSON.parse(await fs.readFile(writtenPath, 'utf8')).schema, 'jasper.commercialBlockerSync.v1');

  const parsed = parseCommercialBlockerSyncArgs([
    '--arch=x64',
    '--dry-run',
    '--allow-not-ready',
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.allowNotReady, true);

  console.log(JSON.stringify({
    ok: true,
    notReadyRemainingCount: notReady.remainingBlockers.length,
    unknownRemainingCount: unknownPreserved.remainingBlockers.length,
    readyRemainingCount: ready.remainingBlockers.length,
    outPath,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

function pendingGoogleOAuthReview() {
  return [
    '# Jasper Gmail OAuth Production Readiness',
    '',
    '- Status: requires production setup',
    '- Jasper-owned Google Cloud project name: pending',
  ].join(os.EOL);
}

function readyGoogleOAuthReview() {
  return [
    '# Jasper Gmail OAuth Production Readiness',
    '',
    '- Status: production ready',
    '- Jasper-owned Google Cloud project name: Jasper Production',
    '- OAuth consent screen publishing status: production / verified',
    '- Domain ownership status: jasper.example verified in Search Console',
    '- Production OAuth client ID owner: Jasper Inc production Google Cloud project',
    '- Production ownership attestation: Synthetic fixture reviewer confirmed production project and client control for this Jasper release on 2026-06-01; reference https://jasper.example/ownership-review',
    '- Authorized redirect URI list: http://127.0.0.1:8787/oauth/gmail/callback',
    '- Gmail scopes requested: https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/gmail.modify, https://www.googleapis.com/auth/gmail.compose, https://www.googleapis.com/auth/gmail.send',
    '- Scope justification document: https://jasper.example/security/google-oauth-scope-justification',
    '- Privacy policy URL: https://jasper.example/privacy',
    '- Terms URL: https://jasper.example/terms',
    '- Verification Center request or approval link: https://console.cloud.google.com/apis/credentials/consent?project=jasper-production approved',
    '- Restricted-scope security assessment status, if applicable: completed by Google-approved assessor on 2026-06-01',
    '- Test account result: real Google redirect with code/state returned GMAIL CONNECTED for approved beta test account',
    '- Date approved: 2026-06-01',
    '- Owner: Jasper Release Owner',
  ].join(os.EOL);
}

function pendingThirdPartyReview() {
  return [
    '# Jasper Alpha Third-Party Review',
    '',
    '### mapbox-gl',
    '- Status: not applicable',
    '- Reason: mapbox-gl is not shipped in the runtime dependency graph.',
  ].join(os.EOL);
}

function readyThirdPartyReview() {
  return [
    '# Jasper Alpha Third-Party Review',
    '',
    '### mapbox-gl',
    '- Status: not applicable',
    '- Reason: mapbox-gl is not shipped in the runtime dependency graph.',
    '- Owner: Release engineer',
  ].join(os.EOL);
}
