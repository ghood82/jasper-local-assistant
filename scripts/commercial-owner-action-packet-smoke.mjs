import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCommercialOwnerActionPacket,
  commercialOwnerActionPacketMarkdown,
  parseCommercialOwnerActionPacketArgs,
  writeCommercialOwnerActionPacket,
} from './commercial-owner-action-packet.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-owner-action-packet-smoke-'));

try {
  const evidencePath = path.join(tempRoot, 'alpha.evidence.json');
  const manifestPath = path.join(tempRoot, 'alpha.manifest.json');
  const paidBetaPath = path.join(tempRoot, 'paid-beta.json');
  const hostPreflightPath = path.join(tempRoot, 'host-preflight.json');
  const googlePath = path.join(tempRoot, 'google-oauth.md');
  const thirdPartyPath = path.join(tempRoot, 'third-party.md');
  const outPath = path.join(tempRoot, 'owner-actions.md');
  const jsonPath = path.join(tempRoot, 'owner-actions.json');

  await writeBlockedInputs({ evidencePath, manifestPath, paidBetaPath, hostPreflightPath, googlePath, thirdPartyPath });
  const blocked = await buildCommercialOwnerActionPacket({
    evidencePath,
    manifestPath,
    paidBetaPath,
    hostPreflightPath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
  });
  assert.equal(blocked.ready, false);
  assert.equal(blocked.artifact.kind, 'dmg');
  assert.equal(blocked.artifact.fileName, 'Jasper Alpha-darwin-arm64.dmg');
  assert.equal(blocked.artifact.fallbackFileName, 'Jasper Alpha-darwin-arm64.zip');
  assert.equal(blocked.actions.length, 7);
  assert.equal(blocked.ownerBrief.nextActions.length, 4);
  assert.match(blocked.ownerBrief.summary, /4 outside-owner handoff\(s\) and 2 release-engineer gate\(s\)/);
  assert.match(blocked.ownerBrief.distributionModel, /direct-download Mac app/);
  assert.match(blocked.ownerBrief.handoffNote, /commercial release packet has already been generated/);
  assert(blocked.ownerBrief.doNotSend.some(item => /OAuth tokens/.test(item)));
  assert(blocked.ownerBrief.nextActions.some(action => action.id === 'clean_mac_install' && action.send.includes('release/alpha/Jasper Alpha-clean-install-tester-packet.zip')));
  assert(blocked.ownerBrief.nextActions.some(action => action.id === 'direct_download_hosting' && action.askFor.some(item => /Public HTTPS URL/.test(item))));
  assert(blocked.ownerBrief.nextActions.some(action => action.id === 'direct_download_hosting' && /HOSTING-START-HERE\.html/.test(action.plainRequest)));
  assert(blocked.ownerBrief.nextActions.some(action => action.id === 'direct_download_hosting' && action.askFor.some(item => /HOSTING-START-HERE\.html/.test(item))));
  assert(blocked.actions.some(action => action.id === 'direct_download_hosting' && action.status === 'blocked'));
  assert(blocked.actions.some(action => action.id === 'google_oauth' && action.nextAction.askFor.some(item => /Authorized redirect URI/.test(item))));
  assert(blocked.actions.some(action => action.id === 'manifest_blockers' && action.status === 'blocked'));
  assert(blocked.actions.some(action => action.commands.includes('npm run release:commercial-blockers:sync')));
  const blockedMarkdown = commercialOwnerActionPacketMarkdown(blocked);
  assert.match(blockedMarkdown, /Jasper Commercial Owner Action Packet/);
  assert.match(blockedMarkdown, /Plain-Language Release Owner Brief/);
  assert.match(blockedMarkdown, /Handoff note: The Send files paths assume the commercial release packet has already been generated/);
  assert.match(blockedMarkdown, /Do These Next/);
  assert.match(blockedMarkdown, /Do Not Send/);
  assert.match(blockedMarkdown, /Do not ask a normal tester to run npm, Node, Terminal, or developer tools/);
  assert.match(blockedMarkdown, /Send to: Nontechnical Mac tester/);
  assert.match(blockedMarkdown, /Ask them to return:/);
  assert.match(blockedMarkdown, /Validator result from VALIDATE-CHECKLIST\.html showing PASS/);
  assert.match(blockedMarkdown, /Artifact kind: dmg/);
  assert.match(blockedMarkdown, /Zip fallback: Jasper Alpha-darwin-arm64\.zip/);
  assert.match(blockedMarkdown, /Complete clean-Mac install evidence/);
  assert.match(blockedMarkdown, /Release Engineer Command Appendix/);
  assert.match(blockedMarkdown, /These commands are for Jasper release engineering, not for normal testers/);
  assert.match(blockedMarkdown, /release:alpha:mac:sign-preflight/);
  assert.match(blockedMarkdown, /security find-identity -p codesigning -v/);
  assert.match(blockedMarkdown, /Publish and verify the direct-download site/);
  assert.match(blockedMarkdown, /Jasper Alpha-direct-download-site\.zip/);
  assert.match(blockedMarkdown, /HOSTING-START-HERE\.html/);
  assert.match(blockedMarkdown, /release:direct-download:site-archive-check/);
  assert.match(blockedMarkdown, /release:direct-download:host-check/);
  assert.match(blockedMarkdown, /npm run release:paid-beta:report/);
  assert.match(blockedMarkdown, /users do not need Terminal to approve it/);
  assert.match(blockedMarkdown, /npm run release:paid-beta:preflight/);
  const ownerFacingMarkdown = blockedMarkdown.split('## Release Engineer Command Appendix')[0];
  assert.doesNotMatch(ownerFacingMarkdown, /`npm run/);
  assert.doesNotMatch(ownerFacingMarkdown, /security find-identity -p codesigning -v/);
  assert.doesNotMatch(ownerFacingMarkdown, /xcrun notarytool/);
  assert.doesNotMatch(ownerFacingMarkdown, /Pass --base-url/);
  assert.match(ownerFacingMarkdown, /Ask the release engineer to validate the returned checklist/);
  assert.match(ownerFacingMarkdown, /Ask the release engineer to perform the signing preflight/);
  assert.match(ownerFacingMarkdown, /Ask the release engineer to run the hard paid-beta preflight/);
  const written = await writeCommercialOwnerActionPacket(blocked, { outPath, jsonPath });
  assert.equal(JSON.parse(await fs.readFile(written.jsonPath, 'utf8')).schema, 'jasper.commercialOwnerActionPacket.v1');
  assert.equal(JSON.parse(await fs.readFile(written.jsonPath, 'utf8')).ownerBrief.nextActions[0].id, 'clean_mac_install');
  assert.match(await fs.readFile(written.outPath, 'utf8'), /Current Paid-Beta Blockers/);

  await writeReadyInputs({ evidencePath, manifestPath, paidBetaPath, hostPreflightPath, googlePath, thirdPartyPath }, {
    hostDmgSha256: '0'.repeat(64),
  });
  const staleHost = await buildCommercialOwnerActionPacket({
    evidencePath,
    manifestPath,
    paidBetaPath,
    hostPreflightPath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
  });
  const staleDirectDownloadAction = staleHost.actions.find(action => action.id === 'direct_download_hosting');
  assert.equal(staleHost.ready, false);
  assert.equal(staleDirectDownloadAction.status, 'blocked');
  assert(staleDirectDownloadAction.issues.some(issue => /primary artifact SHA-256/i.test(issue)));
  assert.match(staleDirectDownloadAction.currentState, /does not match the current release artifact/i);

  await writeReadyInputs({ evidencePath, manifestPath, paidBetaPath, hostPreflightPath, googlePath, thirdPartyPath });
  const ready = await buildCommercialOwnerActionPacket({
    evidencePath,
    manifestPath,
    paidBetaPath,
    hostPreflightPath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.artifact.kind, 'dmg');
  assert.equal(ready.blockerCount, 0);
  assert(ready.actions.every(action => action.status === 'ready'));
  assert.equal(ready.ownerBrief.nextActions.length, 0);
  assert.match(commercialOwnerActionPacketMarkdown(ready), /Run the final paid-beta preflight/);

  const parsed = parseCommercialOwnerActionPacketArgs([
    '--arch=x64',
    `--out=${outPath}`,
    `--json=${jsonPath}`,
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.outPath, outPath);
  assert.equal(parsed.jsonPath, jsonPath);

  console.log(JSON.stringify({
    ok: true,
    blockedActionCount: blocked.actions.length,
    readyActionCount: ready.actions.length,
    outPath,
    jsonPath,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function writeBlockedInputs({ evidencePath, manifestPath, paidBetaPath, hostPreflightPath, googlePath, thirdPartyPath }) {
  await fs.writeFile(evidencePath, JSON.stringify({
    schema: 'jasper.alphaReleaseEvidence.v1',
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
      dmg: {
        fileName: 'Jasper Alpha-darwin-arm64.dmg',
        sha256: 'd'.repeat(64),
        sizeBytes: 456,
        primaryDirectDownload: true,
      },
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    manualEvidence: {
      cleanMacInstall: {
        result: 'MISSING',
        valid: false,
        summary: 'No completed clean-Mac checklist was supplied.',
      },
    },
  }, null, 2), 'utf8');
  await fs.writeFile(manifestPath, JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    zip: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
      sizeBytes: 123,
    },
    dmg: {
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: 'd'.repeat(64),
      sizeBytes: 456,
      primaryDirectDownload: true,
    },
    commercialBlockers: [
      'Clean-Mac human install evidence still required before widening alpha.',
      'Signing and notarization are required before paid beta.',
      'Jasper-owned Google OAuth production setup and verification are required before Gmail is broadly enabled.',
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(paidBetaPath, JSON.stringify({
    schema: 'jasper.paidBetaReadiness.v1',
    ready: false,
    artifact: {
      kind: 'dmg',
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: 'd'.repeat(64),
      sizeBytes: 456,
      fallbackFileName: 'Jasper Alpha-darwin-arm64.zip',
      fallbackSha256: 'a'.repeat(64),
    },
    fallbackArtifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    blockers: [
      'Clean-Mac install checklist has not passed validation.',
      'Release manifest still declares commercial blockers.',
      'App artifact is not verified as Developer ID signed and notarized.',
      'Hosted direct-download preflight is not ready.',
      'Jasper-owned Google OAuth production setup is not ready.',
    ],
    artifactSigning: {
      status: 'unsigned-or-invalid',
      ready: false,
      summary: 'Packaged app is not yet proven Developer ID signed and notarized for paid beta.',
    },
  }, null, 2), 'utf8');
  await fs.writeFile(hostPreflightPath, JSON.stringify({
    schema: 'jasper.directDownloadHostPreflight.v1',
    ready: false,
    baseUrl: '',
    artifactVerification: 'sha256',
    issueCount: 1,
    issues: ['Hosted direct-download base URL is required. Pass --base-url=https://...'],
    summary: 'Hosted direct-download preflight found 1 issue(s).',
  }, null, 2), 'utf8');
  await fs.writeFile(googlePath, [
    '# Jasper Gmail OAuth Production Readiness',
    '',
    '- Status: requires production setup',
    '- Jasper-owned Google Cloud project name: pending',
  ].join(os.EOL), 'utf8');
  await fs.writeFile(thirdPartyPath, [
    '# Jasper Alpha Third-Party Review',
    '',
    '### mapbox-gl',
    '- Status: not applicable',
    '- Reason: mapbox-gl is not shipped in the runtime dependency graph.',
  ].join(os.EOL), 'utf8');
}

async function writeReadyInputs({ evidencePath, manifestPath, paidBetaPath, hostPreflightPath, googlePath, thirdPartyPath }, overrides = {}) {
  const zipSha256 = 'c'.repeat(64);
  const dmgSha256 = 'e'.repeat(64);
  const sourceCommit = 'd'.repeat(40);
  const hostDmgSha256 = overrides.hostDmgSha256 || dmgSha256;
  const hostZipSha256 = overrides.hostZipSha256 || zipSha256;
  await fs.writeFile(evidencePath, JSON.stringify({
    schema: 'jasper.alphaReleaseEvidence.v1',
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: zipSha256,
      dmg: {
        fileName: 'Jasper Alpha-darwin-arm64.dmg',
        sha256: dmgSha256,
        sizeBytes: 456,
        primaryDirectDownload: true,
      },
    },
    source: {
      gitCommit: sourceCommit,
      gitBranch: 'main',
    },
    manualEvidence: {
      cleanMacInstall: {
        result: 'PASS',
        valid: true,
        summary: 'Clean-install checklist reports PASS with all required evidence complete.',
      },
    },
  }, null, 2), 'utf8');
  await fs.writeFile(manifestPath, JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    zip: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: zipSha256,
      sizeBytes: 123,
    },
    dmg: {
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: dmgSha256,
      sizeBytes: 456,
      primaryDirectDownload: true,
    },
    signing: {
      status: 'developer-id-notarized',
      gatekeeperAccepted: true,
    },
    commercialBlockers: [],
  }, null, 2), 'utf8');
  await fs.writeFile(paidBetaPath, JSON.stringify({
    schema: 'jasper.paidBetaReadiness.v1',
    ready: true,
    artifact: {
      kind: 'dmg',
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: dmgSha256,
      sizeBytes: 456,
      fallbackFileName: 'Jasper Alpha-darwin-arm64.zip',
      fallbackSha256: zipSha256,
    },
    fallbackArtifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: zipSha256,
    },
    source: {
      gitCommit: sourceCommit,
      gitBranch: 'main',
    },
    blockers: [],
    artifactSigning: {
      status: 'developer-id-notarized',
      ready: true,
      summary: 'Packaged app is Developer ID signed and accepted by Gatekeeper.',
    },
    hostPreflight: {
      ready: true,
      baseUrl: 'https://download.jasper.example/releases/alpha/Jasper%20Alpha-download-page/',
      artifactVerification: 'sha256',
      source: {
        gitCommit: sourceCommit,
        gitBranch: 'main',
      },
      artifact: {
        fileName: 'Jasper Alpha-darwin-arm64.dmg',
        sha256: dmgSha256,
        sizeBytes: 456,
      },
      fallbackArtifact: {
        fileName: 'Jasper Alpha-darwin-arm64.zip',
        sha256: zipSha256,
        sizeBytes: 123,
      },
      issueCount: 0,
      issues: [],
      summary: 'Hosted direct-download page, policy pages, manifest, artifacts, checksums, and evidence match the local release packet.',
    },
  }, null, 2), 'utf8');
  await fs.writeFile(hostPreflightPath, JSON.stringify({
    schema: 'jasper.directDownloadHostPreflight.v1',
    ready: true,
    baseUrl: 'https://download.jasper.example/releases/alpha/Jasper%20Alpha-download-page/',
    artifactVerification: 'sha256',
    source: {
      gitCommit: sourceCommit,
      gitBranch: 'main',
    },
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: hostDmgSha256,
      sizeBytes: 456,
    },
    fallbackArtifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: hostZipSha256,
      sizeBytes: 123,
    },
    issueCount: 0,
    issues: [],
    summary: 'Hosted direct-download page, policy pages, manifest, artifacts, checksums, and evidence match the local release packet.',
  }, null, 2), 'utf8');
  await fs.writeFile(googlePath, readyGoogleOAuthReview(), 'utf8');
  await fs.writeFile(thirdPartyPath, readyThirdPartyReview(), 'utf8');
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
