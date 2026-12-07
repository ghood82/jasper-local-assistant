import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCommercialEvidenceKit,
  parseCommercialEvidenceKitArgs,
  validateCommercialEvidenceKitOutDir,
  writeCommercialEvidenceKit,
} from './commercial-evidence-kit.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-commercial-evidence-kit-smoke-'));

try {
  const evidencePath = path.join(tempRoot, 'alpha.evidence.json');
  const manifestPath = path.join(tempRoot, 'alpha.manifest.json');
  const paidBetaPath = path.join(tempRoot, 'paid-beta.json');
  const hostPreflightPath = path.join(tempRoot, 'host-preflight.json');
  const googlePath = path.join(tempRoot, 'google-oauth.md');
  const thirdPartyPath = path.join(tempRoot, 'third-party.md');
  const outDir = path.join(tempRoot, 'kit');

  await writeBlockedInputs({ evidencePath, manifestPath, paidBetaPath, hostPreflightPath, googlePath, thirdPartyPath });
  const blocked = await buildCommercialEvidenceKit({
    evidencePath,
    manifestPath,
    paidBetaPath,
    hostPreflightPath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
  });
  assert.equal(blocked.schema, 'jasper.commercialEvidenceKit.v1');
  assert.equal(blocked.ready, false);
  assert.equal(blocked.files.length, 12);
  assert(blocked.files.some(file => file.fileName === 'README-FIRST.md'));
  assert(blocked.files.some(file => file.fileName === 'START-HERE.html'));
  assert(blocked.files.some(file => file.fileName === '00-owner-request-messages.md'));
  assert(blocked.files.some(file => file.fileName === '01-clean-mac-start-here.html'));
  assert(blocked.files.some(file => file.fileName === '01-clean-mac-install-checklist.txt'));
  assert(blocked.files.some(file => file.fileName === '02-apple-signing-start-here.html'));
  assert(blocked.files.some(file => file.fileName === '03-google-oauth-start-here.html'));
  assert(blocked.files.some(file => file.fileName === '04-direct-download-hosting-evidence.md'));

  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, '04-mapbox-commercial-review-evidence.md'), 'stale form', 'utf8');
  await fs.writeFile(path.join(outDir, '05-release-engineer-final-preflight.md'), 'stale form', 'utf8');
  await fs.mkdir(path.join(outDir, 'obsolete-subdir'), { recursive: true });
  await fs.writeFile(path.join(outDir, 'obsolete-subdir', 'old.txt'), 'stale nested file', 'utf8');

  const written = await writeCommercialEvidenceKit(blocked, { outDir });
  const kitJson = JSON.parse(await fs.readFile(written.jsonPath, 'utf8'));
  assert.equal(kitJson.files.length, 12);
  assert.equal(await exists(path.join(outDir, '04-mapbox-commercial-review-evidence.md')), false);
  assert.equal(await exists(path.join(outDir, '05-release-engineer-final-preflight.md')), false);
  assert.equal(await exists(path.join(outDir, 'obsolete-subdir', 'old.txt')), false);
  assert.match(await fs.readFile(path.join(outDir, 'README-FIRST.md'), 'utf8'), /Do Not Include Secrets/);
  assert.match(await fs.readFile(path.join(outDir, 'README-FIRST.md'), 'utf8'), /Artifact kind: dmg/);
  assert.match(await fs.readFile(path.join(outDir, 'README-FIRST.md'), 'utf8'), /START-HERE\.html/);
  assert.match(await fs.readFile(path.join(outDir, 'README-FIRST.md'), 'utf8'), /00-owner-request-messages/);
  assert.match(await fs.readFile(path.join(outDir, 'README-FIRST.md'), 'utf8'), /01-clean-mac-start-here/);
  assert.match(await fs.readFile(path.join(outDir, 'README-FIRST.md'), 'utf8'), /04-direct-download-hosting-evidence/);
  assert.match(await fs.readFile(path.join(outDir, 'README-FIRST.md'), 'utf8'), /02-apple-signing-start-here/);
  assert.match(await fs.readFile(path.join(outDir, 'README-FIRST.md'), 'utf8'), /03-google-oauth-start-here/);
  const startHereHtml = await fs.readFile(path.join(outDir, 'START-HERE.html'), 'utf8');
  assert.match(startHereHtml, /Jasper commercial evidence kit/);
  assert.match(startHereHtml, /Open These Files/);
  assert.match(startHereHtml, /Owner request messages/);
  assert.match(startHereHtml, /01-clean-mac-start-here\.html/);
  assert.match(startHereHtml, /01-clean-mac-install-checklist\.txt/);
  assert.match(startHereHtml, /02-apple-signing-start-here\.html/);
  assert.match(startHereHtml, /02-apple-signing-notarization-evidence\.md/);
  assert.match(startHereHtml, /03-google-oauth-start-here\.html/);
  assert.match(startHereHtml, /03-google-oauth-production-evidence\.md/);
  assert.match(startHereHtml, /04-direct-download-hosting-evidence\.md/);
  assert.match(startHereHtml, /Do These Next/);
  assert.match(startHereHtml, /Send to: Nontechnical Mac tester/);
  assert.match(startHereHtml, /Send to: Apple Developer account owner/);
  assert.match(startHereHtml, /Send to: Jasper web host owner/);
  assert.match(startHereHtml, /Privacy Rules/);
  assert(!startHereHtml.includes(tempRoot));
  assert(!startHereHtml.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(startHereHtml));
  const requestMessages = await fs.readFile(path.join(outDir, '00-owner-request-messages.md'), 'utf8');
  assert.match(requestMessages, /Jasper Owner Request Messages/);
  assert.match(requestMessages, /Copy one message at a time/);
  assert.match(requestMessages, /Path note: file paths use the generated `release\/alpha\/` layout/);
  assert.match(requestMessages, /Jasper clean-Mac install test evidence needed/);
  assert.match(requestMessages, /To: Nontechnical Mac tester/);
  assert.match(requestMessages, /release\/alpha\/Jasper Alpha-clean-install-tester-packet\.zip/);
  assert.match(requestMessages, /Jasper Developer ID signing and notarization evidence needed/);
  assert.match(requestMessages, /To: Apple Developer account owner/);
  assert.match(requestMessages, /Jasper direct-download hosting evidence needed/);
  assert.match(requestMessages, /Public HTTPS URL/);
  assert.match(requestMessages, /Jasper Google OAuth production evidence needed/);
  assert.match(requestMessages, /http:\/\/127\.0\.0\.1:8787\/oauth\/gmail\/callback/);
  assert.match(requestMessages, /Please do not send:/);
  assert.match(requestMessages, /OAuth client secrets/);
  const cleanMacStart = await fs.readFile(path.join(outDir, '01-clean-mac-start-here.html'), 'utf8');
  assert.match(cleanMacStart, /Clean-Mac install test handoff/);
  assert.match(cleanMacStart, /Prove Jasper Installs For A Normal Mac User/);
  assert.match(cleanMacStart, /Jasper Alpha-clean-install-tester-packet\.zip/);
  assert.match(cleanMacStart, /01-clean-mac-install-checklist\.txt/);
  assert.match(cleanMacStart, /VALIDATE-CHECKLIST\.html/);
  assert.match(cleanMacStart, /Do Not Collect Secrets/);
  assert.match(cleanMacStart, /does not upload files or contact Jasper/);
  assert(!cleanMacStart.includes(tempRoot));
  assert(!cleanMacStart.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(cleanMacStart));
  const cleanMacChecklist = await fs.readFile(path.join(outDir, '01-clean-mac-install-checklist.txt'), 'utf8');
  assert.match(cleanMacChecklist, /Jasper Alpha Clean Install Checklist/);
  assert.match(cleanMacChecklist, /DMG filename/);
  assert.match(cleanMacChecklist, /Return rules:/);
  assert.match(cleanMacChecklist, /A PASS return must include tester name, email or team/);
  assert.match(cleanMacChecklist, /Blocking issue: None or N\/A/);
  assert.match(cleanMacChecklist, /Do not include API keys, OAuth tokens/);
  assert.match(cleanMacChecklist, /Downloaded the primary DMG/);
  assert.match(cleanMacChecklist, /Settings > Clean Install Evidence is visible/);
  assert.match(cleanMacChecklist, /Zip fallback: Jasper Alpha-darwin-arm64\.zip/);
  const appleSigningEvidence = await fs.readFile(path.join(outDir, '02-apple-signing-notarization-evidence.md'), 'utf8');
  const appleSigningStart = await fs.readFile(path.join(outDir, '02-apple-signing-start-here.html'), 'utf8');
  assert.match(appleSigningStart, /Apple Developer ID handoff/);
  assert.match(appleSigningStart, /Sign And Notarize Jasper/);
  assert.match(appleSigningStart, /not going through the Mac App Store/);
  assert.match(appleSigningStart, /Developer ID Application certificate/);
  assert.match(appleSigningStart, /xcrun notarytool store-credentials jasper-notary/);
  assert.match(appleSigningStart, /release:alpha:mac:sign-notarize/);
  assert.match(appleSigningStart, /02-apple-signing-notarization-evidence\.md/);
  assert.match(appleSigningStart, /Do Not Collect Secrets/);
  assert.match(appleSigningStart, /does not upload files or contact Jasper/);
  assert(!appleSigningStart.includes(tempRoot));
  assert(!appleSigningStart.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(appleSigningStart));
  assert.match(appleSigningEvidence, /direct-download Mac app/);
  assert.match(appleSigningEvidence, /not a Mac App Store submission/);
  assert.match(appleSigningEvidence, /Apple Development certificates are not sufficient/);
  assert.match(appleSigningEvidence, /release:alpha:mac:sign-preflight/);
  assert.match(appleSigningEvidence, /Users should be able to open Jasper without Terminal/);
  assert.match(appleSigningEvidence, /security find-identity -p codesigning -v/);
  assert.match(appleSigningEvidence, /Manifest signing status:/);
  assert.match(appleSigningEvidence, /App Store Connect API private key/);
  const googleOAuthStart = await fs.readFile(path.join(outDir, '03-google-oauth-start-here.html'), 'utf8');
  assert.match(googleOAuthStart, /Google OAuth production handoff/);
  assert.match(googleOAuthStart, /Make Gmail Connect Work For Normal Users/);
  assert.match(googleOAuthStart, /Jasper-owned public Google OAuth app/);
  assert.match(googleOAuthStart, /Users should not create Google Cloud projects/);
  assert.match(googleOAuthStart, /http:\/\/127\.0\.0\.1:8787\/oauth\/gmail\/callback/);
  assert.match(googleOAuthStart, /https:\/\/www\.googleapis\.com\/auth\/gmail\.readonly/);
  assert.match(googleOAuthStart, /gmail-data-use\.html/);
  for (const fileName of ['index.html', 'privacy.html', 'terms.html', 'gmail-data-use.html', 'support.html', 'policy-host-verification.json', 'policy-page-manifest.json']) assert(googleOAuthStart.includes(fileName), `Google handoff must name ${fileName}`);
  assert.match(googleOAuthStart, /--policy-only/);
  assert.match(googleOAuthStart, /Policy-only hosted verification is manual/);
  assert.match(googleOAuthStart, /Only when separately publishing the app download site/);
  assert.match(googleOAuthStart, /No installer publication is required/);
  assert.match(googleOAuthStart, /release:direct-download:host-check/);
  assert.match(googleOAuthStart, /GMAIL CONNECTED/);
  assert.match(googleOAuthStart, /03-google-oauth-production-evidence\.md/);
  assert.match(googleOAuthStart, /Do Not Collect Secrets/);
  assert.match(googleOAuthStart, /does not upload files or contact Jasper/);
  assert(!googleOAuthStart.includes(tempRoot));
  assert(!googleOAuthStart.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(googleOAuthStart));
  const googleOAuthEvidence = await fs.readFile(path.join(outDir, '03-google-oauth-production-evidence.md'), 'utf8');
  assert.match(googleOAuthEvidence, /http:\/\/127\.0\.0\.1:8787\/oauth\/gmail\/callback/);
  assert.match(googleOAuthEvidence, /Commercial OAuth app: Jasper-owned public Google OAuth app/);
  assert.match(googleOAuthEvidence, /Jasper is a formatting label, not a required legal-entity name or proof of ownership/);
  assert.match(googleOAuthEvidence, /record who reviewed control.*date.*evidence reference/);
  assert.match(googleOAuthEvidence, /^- Production ownership attestation:$/m, 'the generated form must not invent an attestation');
  assert.match(googleOAuthEvidence, /Consent status label before the first semicolon must be Production, In production, or Published/);
  assert.match(googleOAuthEvidence, /checker lints evidence wording/);
  assert.match(googleOAuthEvidence, /Normal user responsibility: approve access in Google only/);
  assert.match(googleOAuthEvidence, /Jasper supports PKCE when no client secret is configured/);
  assert.match(googleOAuthEvidence, /https:\/\/www\.googleapis\.com\/auth\/gmail\.readonly/);
  assert.match(googleOAuthEvidence, /Generated Policy Page Starting Point/);
  assert.match(googleOAuthEvidence, /Policy preparation can precede any app release/);
  assert.match(googleOAuthEvidence, /policy-host-verification\.json/);
  assert.match(googleOAuthEvidence, /`index\.html` \(homepage\)/);
  assert.match(googleOAuthEvidence, /`support\.html`/);
  assert.match(googleOAuthEvidence, /artifact host-check command below applies only if separately distributing/);
  assert.match(googleOAuthEvidence, /Jasper Alpha-direct-download-site\.zip/);
  assert.match(googleOAuthEvidence, /release:direct-download:site-archive-check/);
  assert.match(googleOAuthEvidence, /Jasper Alpha-download-page\/`/);
  assert.match(googleOAuthEvidence, /`privacy\.html`/);
  assert.match(googleOAuthEvidence, /`terms\.html`/);
  assert.match(googleOAuthEvidence, /`gmail-data-use\.html`/);
  assert.match(googleOAuthEvidence, /Generated policy pages reviewed and approved:\s*$/m);
  assert.match(googleOAuthEvidence, /Hosted direct-download preflight report:\s*$/m);
  assert.match(googleOAuthEvidence, /release:direct-download:host-check/);
  assert.match(googleOAuthEvidence, /Test account result:\s*$/m);
  const hostingEvidence = await fs.readFile(path.join(outDir, '04-direct-download-hosting-evidence.md'), 'utf8');
  assert.match(hostingEvidence, /Direct-Download Hosting Evidence/);
  assert.match(hostingEvidence, /Jasper itself still runs locally on the user Mac/);
  assert.match(hostingEvidence, /Jasper Alpha-direct-download-site\.zip/);
  assert.match(hostingEvidence, /release:direct-download:site-archive-check/);
  assert.match(hostingEvidence, /without `--skip-artifact-hash`/);
  assert.match(hostingEvidence, /Hosted direct-download preflight result:/);
  assert.match(hostingEvidence, /release:direct-download:host-check/);
  assert.match(await fs.readFile(path.join(outDir, '05-mapbox-commercial-review-evidence.md'), 'utf8'), /mapboxStatus: not-applicable/);
  assert.match(await fs.readFile(path.join(outDir, '06-release-engineer-final-preflight.md'), 'utf8'), /Direct-download site bundle is hosted/);

  await writeReadyInputs({ evidencePath, manifestPath, paidBetaPath, hostPreflightPath, googlePath, thirdPartyPath });
  const ready = await buildCommercialEvidenceKit({
    evidencePath,
    manifestPath,
    paidBetaPath,
    hostPreflightPath,
    googleOAuthReviewPath: googlePath,
    thirdPartyReviewPath: thirdPartyPath,
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.blockerCount, 0);
  assert(ready.files.every(file => file.content.includes('Open issues: none') || ['README-FIRST.md', 'START-HERE.html'].includes(file.fileName)));
  const readyStartHere = ready.files.find(file => file.fileName === 'START-HERE.html');
  assert.match(readyStartHere.content, /All outside-owner handoffs are ready/);
  const readyMessages = ready.files.find(file => file.fileName === '00-owner-request-messages.md');
  assert.match(readyMessages.content, /No Outside Owner Requests/);

  const parsed = parseCommercialEvidenceKitArgs([
    '--arch=x64',
    `--out-dir=${outDir}`,
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.outDir, outDir);
  assert.equal(validateCommercialEvidenceKitOutDir(outDir), path.resolve(outDir));
  assert.throws(
    () => validateCommercialEvidenceKitOutDir(process.cwd()),
    /project root/,
  );
  assert.throws(
    () => validateCommercialEvidenceKitOutDir(path.join(process.cwd(), 'release', 'alpha')),
    /release root/,
  );

  console.log(JSON.stringify({
    ok: true,
    blockedFileCount: blocked.files.length,
    readyFileCount: ready.files.length,
    outDir,
    jsonPath: written.jsonPath,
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

async function writeReadyInputs({ evidencePath, manifestPath, paidBetaPath, hostPreflightPath, googlePath, thirdPartyPath }) {
  const zipSha256 = 'c'.repeat(64);
  const dmgSha256 = 'e'.repeat(64);
  const sourceCommit = 'd'.repeat(40);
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

async function exists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
