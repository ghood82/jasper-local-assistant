import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildPaidBetaReadiness, parsePaidBetaReadinessArgs, writePaidBetaReadiness } from './paid-beta-readiness.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-paid-beta-readiness-smoke-'));

try {
  const evidencePath = path.join(tempRoot, 'alpha.evidence.json');
  const manifestPath = path.join(tempRoot, 'alpha.manifest.json');
  const googlePath = path.join(tempRoot, 'google-oauth.md');
  const thirdPartyPath = path.join(tempRoot, 'third-party.md');
  const hostPreflightPath = path.join(tempRoot, 'host-preflight.json');
  const outPath = path.join(tempRoot, 'paid-beta.json');
  const markdownPath = path.join(tempRoot, 'paid-beta.md');
  const htmlPath = path.join(tempRoot, 'paid-beta.html');
  const currentSourceStatus = {
    available: true,
    gitCommit: 'b'.repeat(40),
    gitBranch: 'main',
    dirty: false,
    summary: 'Synthetic clean main checkout.',
  };

  const baseEvidence = {
    schema: 'jasper.alphaReleaseEvidence.v1',
    product: 'Jasper Alpha',
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
      sizeBytes: 123,
      manifestPath,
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
      dirty: false,
    },
    readiness: {
      controlledAlphaAutomatedReady: true,
    },
    manualEvidence: {
      cleanMacInstall: {
        result: 'MISSING',
        valid: false,
        summary: 'No completed clean-Mac checklist was supplied.',
      },
    },
  };
  await fs.writeFile(evidencePath, JSON.stringify(baseEvidence, null, 2), 'utf8');
  await fs.writeFile(manifestPath, JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    app: {
      relativePath: 'release/alpha/Jasper Alpha-darwin-arm64/Jasper Alpha.app',
    },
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
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(googlePath, [
    '# Jasper Gmail OAuth Production Readiness',
    '',
    '- Status: requires production setup',
    '- Jasper-owned Google Cloud project name: pending',
    '- OAuth consent screen publishing status: pending',
    '- Domain ownership status: pending',
    '- Production OAuth client ID owner: pending',
    '- Authorized redirect URI list: http://127.0.0.1:8787/oauth/gmail/callback',
    '- Gmail scopes requested: pending',
    '- Scope justification document: pending',
    '- Privacy policy URL: pending',
    '- Terms URL: pending',
    '- Verification Center request or approval link: pending',
    '- Restricted-scope security assessment status, if applicable: pending',
    '- Test account result: pending',
    '- Date approved: pending',
    '- Owner: pending',
  ].join(os.EOL), 'utf8');
  await fs.writeFile(thirdPartyPath, [
    '# Third Party',
    '',
    '### mapbox-gl',
    '- Status: not applicable',
    '- Reason: mapbox-gl is not shipped in the runtime dependency graph.',
  ].join(os.EOL), 'utf8');
  await fs.writeFile(hostPreflightPath, JSON.stringify({
    schema: 'jasper.directDownloadHostPreflight.v1',
    ready: false,
    baseUrl: '',
    artifactVerification: 'sha256',
    issueCount: 1,
    issues: ['Hosted direct-download base URL is required. Pass --base-url=https://...'],
    summary: 'Hosted direct-download preflight found 1 issue(s).',
  }, null, 2), 'utf8');

  const notReady = await buildPaidBetaReadiness({
    evidencePath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
    hostPreflightPath,
    outPath,
    markdownPath,
    htmlPath,
    releaseBranch: 'main',
    currentSourceStatus,
    artifactSigning: {
      status: 'unsigned-or-invalid',
      ready: false,
      summary: 'Synthetic unsigned app.',
    },
  });
  assert.equal(notReady.ready, false);
  assert.equal(notReady.artifact.kind, 'dmg');
  assert.equal(notReady.artifact.fileName, 'Jasper Alpha-darwin-arm64.dmg');
  assert.equal(notReady.artifact.fallbackFileName, 'Jasper Alpha-darwin-arm64.zip');
  assert(notReady.blockers.some(blocker => /Clean-Mac/i.test(blocker)));
  assert(notReady.blockers.some(blocker => /commercial blockers/i.test(blocker)));
  assert(notReady.blockers.some(blocker => /Developer ID/i.test(blocker)));
  assert(notReady.blockers.some(blocker => /Hosted direct-download/i.test(blocker)));
  assert(notReady.blockers.some(blocker => /Google OAuth/i.test(blocker)));
  assert(!notReady.blockers.some(blocker => /Mapbox/i.test(blocker)));
  assert.deepEqual(
    notReady.evidenceIntake.map(item => item.checkId),
    [
      'clean_mac_install_passed',
      'manifest_paid_beta_blockers_cleared',
      'developer_id_signed_and_notarized',
      'hosted_direct_download_ready',
      'google_oauth_production_ready',
    ],
  );
  assert(notReady.evidenceIntake.every(item => Array.isArray(item.commands) && item.commands.length > 0));
  await writePaidBetaReadiness(notReady);
  const notReadyMarkdown = await fs.readFile(markdownPath, 'utf8');
  const notReadyHtml = await fs.readFile(htmlPath, 'utf8');
  assert.match(notReadyMarkdown, /## Evidence Intake/);
  assert.match(notReadyMarkdown, /Source freshness: current/);
  assert.match(notReadyMarkdown, /BLOCKED Clean-Mac install validation/);
  assert.match(notReadyMarkdown, /release:clean-install:check/);
  assert.match(notReadyMarkdown, /docs\/compliance\/jasper-alpha-signing-notarization\.md/);
  assert.match(notReadyMarkdown, /host-preflight\.json/);
  assert.match(notReadyMarkdown, /google-oauth\.md/);
  assert.match(notReadyMarkdown, /do not collect passwords, private keys, OAuth client secrets/);
  assert.doesNotMatch(notReadyMarkdown, /send .*secret/i);
  assert.doesNotMatch(notReadyMarkdown, /return .*secret/i);
  assert.match(notReadyHtml, /Jasper paid-beta readiness/);
  assert.match(notReadyHtml, /Not Ready Yet/);
  assert.match(notReadyHtml, /Clean-Mac install checklist has not passed validation/);
  assert.match(notReadyHtml, /Evidence Intake/);
  assert.match(notReadyHtml, /release:clean-install:check/);
  assert.match(notReadyHtml, /Jasper itself remains a direct-download Mac app/);
  assert.match(notReadyHtml, /does not upload files or contact Jasper/);
  assert.doesNotMatch(notReadyHtml, /\/Users\//);
  assert.doesNotMatch(notReadyHtml, /refresh_token|client_secret/i);

  await fs.writeFile(evidencePath, JSON.stringify({
    ...baseEvidence,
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
    app: {
      relativePath: 'release/alpha/Jasper Alpha-darwin-arm64/Jasper Alpha.app',
    },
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
    commercialBlockers: [],
  }, null, 2), 'utf8');
  await fs.writeFile(googlePath, [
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
  ].join(os.EOL), 'utf8');
  await fs.writeFile(thirdPartyPath, [
    '# Third Party',
    '',
    '### mapbox-gl',
    '- Status: not applicable',
    '- Reason: mapbox-gl is not shipped in the runtime dependency graph.',
    '- Owner: Release engineer',
  ].join(os.EOL), 'utf8');
  await fs.writeFile(hostPreflightPath, JSON.stringify({
    schema: 'jasper.directDownloadHostPreflight.v1',
    ready: true,
    baseUrl: 'https://download.jasper.example/releases/alpha/Jasper%20Alpha-download-page/',
    artifactVerification: 'sha256',
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: '0'.repeat(64),
      sizeBytes: 456,
    },
    fallbackArtifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
      sizeBytes: 123,
    },
    issueCount: 0,
    issues: [],
    summary: 'Hosted direct-download page, policy pages, manifest, artifacts, checksums, and evidence match the local release packet.',
  }, null, 2), 'utf8');

  const staleHostPreflight = await buildPaidBetaReadiness({
    evidencePath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
    hostPreflightPath,
    outPath,
    markdownPath,
    htmlPath,
    releaseBranch: 'main',
    currentSourceStatus,
    artifactSigning: {
      status: 'developer-id-notarized',
      ready: true,
      summary: 'Synthetic Developer ID notarized app.',
    },
  });
  assert.equal(staleHostPreflight.ready, false);
  assert.equal(staleHostPreflight.hostPreflight.ready, false);
  assert.equal(staleHostPreflight.hostPreflight.matchesReleaseArtifact, false);
  assert(staleHostPreflight.hostPreflight.releaseMatchIssues.some(issue => /primary artifact SHA-256/i.test(issue)));
  assert(staleHostPreflight.blockers.some(blocker => /Hosted direct-download/i.test(blocker)));

  await fs.writeFile(evidencePath, JSON.stringify({
    ...baseEvidence,
    source: {
      gitCommit: 'e'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    manualEvidence: {
      cleanMacInstall: {
        result: 'PASS',
        valid: true,
        summary: 'Clean-install checklist reports PASS with all required evidence complete.',
      },
    },
  }, null, 2), 'utf8');
  await fs.writeFile(hostPreflightPath, JSON.stringify({
    schema: 'jasper.directDownloadHostPreflight.v1',
    ready: true,
    baseUrl: 'https://download.jasper.example/releases/alpha/Jasper%20Alpha-download-page/',
    artifactVerification: 'sha256',
    source: {
      gitCommit: 'e'.repeat(40),
      gitBranch: 'main',
    },
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: 'd'.repeat(64),
      sizeBytes: 456,
    },
    fallbackArtifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
      sizeBytes: 123,
    },
    issueCount: 0,
    issues: [],
    summary: 'Hosted direct-download page, policy pages, manifest, artifacts, checksums, and evidence match the local release packet.',
  }, null, 2), 'utf8');
  const staleSource = await buildPaidBetaReadiness({
    evidencePath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
    hostPreflightPath,
    outPath,
    markdownPath,
    htmlPath,
    releaseBranch: 'main',
    currentSourceStatus,
    artifactSigning: {
      status: 'developer-id-notarized',
      ready: true,
      summary: 'Synthetic Developer ID notarized app.',
    },
  });
  assert.equal(staleSource.ready, false);
  assert.equal(staleSource.sourceFreshness.ready, false);
  assert(staleSource.sourceFreshness.issues.some(issue => /does not match current main commit/i.test(issue)));
  assert(staleSource.blockers.some(blocker => /current main commit/i.test(blocker)));
  assert(staleSource.evidenceIntake.some(item => item.checkId === 'artifact_source_current'));

  await fs.writeFile(evidencePath, JSON.stringify({
    ...baseEvidence,
    manualEvidence: {
      cleanMacInstall: {
        result: 'PASS',
        valid: true,
        summary: 'Clean-install checklist reports PASS with all required evidence complete.',
      },
    },
  }, null, 2), 'utf8');
  await fs.writeFile(hostPreflightPath, JSON.stringify({
    schema: 'jasper.directDownloadHostPreflight.v1',
    ready: true,
    baseUrl: 'https://download.jasper.example/releases/alpha/Jasper%20Alpha-download-page/',
    artifactVerification: 'sha256',
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: 'd'.repeat(64),
      sizeBytes: 456,
    },
    fallbackArtifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
      sizeBytes: 123,
    },
    issueCount: 0,
    issues: [],
    summary: 'Hosted direct-download page, policy pages, manifest, artifacts, checksums, and evidence match the local release packet.',
  }, null, 2), 'utf8');

  const ready = await buildPaidBetaReadiness({
    evidencePath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
    hostPreflightPath,
    outPath,
    markdownPath,
    htmlPath,
    releaseBranch: 'main',
    currentSourceStatus,
    artifactSigning: {
      status: 'developer-id-notarized',
      ready: true,
      summary: 'Synthetic Developer ID notarized app.',
    },
  });
  await writePaidBetaReadiness(ready);
  assert.equal(ready.ready, true);
  assert.equal(ready.artifact.kind, 'dmg');
  assert.equal(ready.hostPreflight.ready, true);
  assert.deepEqual(ready.blockers, []);
  assert.deepEqual(ready.evidenceIntake, []);
  assert.equal(JSON.parse(await fs.readFile(outPath, 'utf8')).schema, 'jasper.paidBetaReadiness.v1');
  assert.match(await fs.readFile(markdownPath, 'utf8'), /Ready: YES/);
  assert.match(await fs.readFile(markdownPath, 'utf8'), /Kind: dmg/);
  assert.match(await fs.readFile(markdownPath, 'utf8'), /Source freshness: current/);
  assert.match(await fs.readFile(markdownPath, 'utf8'), /Hosted Download/);
  assert.match(await fs.readFile(markdownPath, 'utf8'), /Zip fallback: Jasper Alpha-darwin-arm64\.zip/);
  assert.match(await fs.readFile(markdownPath, 'utf8'), /No failed paid-beta gates remain/);
  const readyHtml = await fs.readFile(htmlPath, 'utf8');
  assert.match(readyHtml, /Ready for Paid Beta/);
  assert.match(readyHtml, /No paid-beta blockers remain/);

  const parsed = parsePaidBetaReadinessArgs([
    '--arch=x64',
    '--allow-not-ready',
    '--skip-live-artifact-checks',
    '--host-preflight=/tmp/host.json',
    '--html=/tmp/paid-beta.html',
    '--clean-install-checklist=/tmp/completed-checklist.txt',
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.allowNotReady, true);
  assert.equal(parsed.skipLiveArtifactChecks, true);
  assert.equal(parsed.hostPreflightPath, '/tmp/host.json');
  assert.equal(parsed.htmlPath, '/tmp/paid-beta.html');
  assert.equal(parsed.cleanInstallChecklistPath, '/tmp/completed-checklist.txt');

  console.log(JSON.stringify({
    ok: true,
    notReadyBlockerCount: notReady.blockers.length,
    readyBlockerCount: ready.blockers.length,
    outPath,
    markdownPath,
    htmlPath,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
