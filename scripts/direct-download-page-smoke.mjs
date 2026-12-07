import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDirectDownloadPage,
  parseDirectDownloadPageArgs,
  writeDirectDownloadPage,
} from './direct-download-page.mjs';
import { buildFreeBetaPolicyDraft } from './free-beta-policy.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-direct-download-page-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const iconPath = path.join(tempRoot, 'icon.svg');
  await seedReleaseRoot(releaseRoot, iconPath);

  const page = await buildDirectDownloadPage({
    arch: 'arm64',
    releaseRoot,
    downloadBaseUrl: 'https://download.jasper.test/releases/alpha',
    iconPath,
  });
  assert.equal(page.schema, 'jasper.directDownloadPage.v1');
  assert.equal(page.product, 'Jasper Alpha');
  assert.equal(page.arch, 'arm64');
  assert.equal(page.audience, 'controlled-alpha');
  assert.equal(page.ready.controlledAlphaAutomatedReady, true);
  assert.equal(page.ready.paidBetaReady, false);
  assert.equal(page.commercial.blockerCount, 1);
  assert.equal(page.artifact.kind, 'dmg');
  assert.equal(page.artifact.href, 'https://download.jasper.test/releases/alpha/Jasper%20Alpha-darwin-arm64.dmg');
  assert.equal(page.artifact.checksumHref, 'https://download.jasper.test/releases/alpha/Jasper%20Alpha-darwin-arm64.dmg.sha256');
  assert.equal(page.artifact.evidenceHref, 'https://download.jasper.test/releases/alpha/Jasper%20Alpha-darwin-arm64.evidence.md');
  assert.equal(page.fallbackArtifact.kind, 'zip');
  assert.equal(page.fallbackArtifact.href, 'https://download.jasper.test/releases/alpha/Jasper%20Alpha-darwin-arm64.zip');
  assert.equal(page.commercial.handoffArchiveFileName, 'Jasper Alpha-commercial-handoff.zip');
  assert.equal(page.policyPages.privacy.fileName, 'privacy.html');
  assert.equal(page.policyPages.terms.fileName, 'terms.html');
  assert.equal(page.policyPages.gmailDataUse.fileName, 'gmail-data-use.html');

  const output = await writeDirectDownloadPage(page);
  const html = await fs.readFile(output.htmlPath, 'utf8');
  assert.match(html, /Download Jasper for Mac/);
  assert.match(html, /Controlled Alpha/);
  assert.match(html, /Apple Silicon/);
  assert.match(html, /This page is safe for controlled-alpha packaging review/);
  assert.match(html, /Jasper%20Alpha-darwin-arm64\.dmg/);
  assert.match(html, /DMG Checksum/);
  assert.match(html, /Zip Fallback/);
  assert.match(html, /Jasper%20Alpha-darwin-arm64\.zip/);
  assert.match(html, /Where Jasper Runs/);
  assert.match(html, /Jasper installs and runs on your Mac/);
  assert.match(html, /not a Jasper-hosted cloud agent/);
  assert.match(html, /AI providers, Gmail, Wave, and similar services are contacted only after you connect/);
  assert(!/Release-owner handoff archive|Jasper%20Alpha-commercial-handoff\.zip/.test(html));
  assert.match(html, /d{64}/);
  assert.match(html, /href="\.\/privacy\.html"/);
  assert.match(html, /href="\.\/terms\.html"/);
  assert.match(html, /href="\.\/gmail-data-use\.html"/);
  assert(!/\.env\.local|refresh_token|client_secret/i.test(html));
  assert(await exists(path.join(output.outDir, 'jasper-pwa-icon.svg')));
  assert(await exists(output.privacyPath));
  assert(await exists(output.termsPath));
  assert(await exists(output.gmailDataUsePath));

  const privacyHtml = await fs.readFile(output.privacyPath, 'utf8');
  assert.match(privacyHtml, /Jasper Alpha Privacy Notice/);
  assert.match(privacyHtml, /direct-download Mac app/);
  assert.match(privacyHtml, /contacts cloud services only when you connect/);
  assert.match(privacyHtml, /does not sell Gmail data/);
  assert(!/\.env\.local|refresh_token|client_secret/i.test(privacyHtml));

  const termsHtml = await fs.readFile(output.termsPath, 'utf8');
  assert.match(termsHtml, /Jasper Alpha Terms/);
  assert.match(termsHtml, /not distributed through the Mac App Store/);
  assert.match(termsHtml, /Jasper-owned public Google OAuth app/);
  assert.match(termsHtml, /should not ask normal users to create Google Cloud projects/);
  assert.match(termsHtml, /Risky Capabilities/);
  assert(!/\.env\.local|refresh_token|client_secret/i.test(termsHtml));

  const gmailDataUseHtml = await fs.readFile(output.gmailDataUsePath, 'utf8');
  assert.match(gmailDataUseHtml, /Jasper Alpha Gmail Data Use/);
  assert.match(gmailDataUseHtml, /Jasper-owned public Google OAuth app/);
  assert.match(gmailDataUseHtml, /https:\/\/www\.googleapis\.com\/auth\/gmail\.readonly/);
  assert.match(gmailDataUseHtml, /https:\/\/www\.googleapis\.com\/auth\/gmail\.modify/);
  assert.match(gmailDataUseHtml, /https:\/\/www\.googleapis\.com\/auth\/gmail\.compose/);
  assert.match(gmailDataUseHtml, /https:\/\/www\.googleapis\.com\/auth\/gmail\.send/);
  assert.match(gmailDataUseHtml, /user-requested or user-approved sending workflows/);
  assert.match(gmailDataUseHtml, /Revoke Jasper access from your Google Account permissions page/);
  assert(!/\.env\.local|refresh_token|client_secret/i.test(gmailDataUseHtml));

  const manifestText = await fs.readFile(output.manifestPath, 'utf8');
  assert(!manifestText.includes(tempRoot));
  assert(!manifestText.includes(output.outDir));
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.schema, 'jasper.directDownloadPage.v1');
  assert.equal(manifest.artifact.sha256, 'd'.repeat(64));
  assert.equal(manifest.fallbackArtifact.sha256, 'a'.repeat(64));
  assert.equal(manifest.commercial.handoffArchiveSha256, 'c'.repeat(64));
  assert.equal(manifest.paths.htmlPath, 'index.html');
  assert.equal(manifest.paths.privacyPath, 'privacy.html');
  assert.equal(manifest.paths.termsPath, 'terms.html');
  assert.equal(manifest.paths.gmailDataUsePath, 'gmail-data-use.html');
  assert.equal(manifest.paths.manifestPath, 'download-page-manifest.json');
  assert.equal(manifest.paths.iconPath, 'jasper-pwa-icon.svg');
  assert.equal(manifest.policyPages.gmailDataUse.fileName, 'gmail-data-use.html');

  const parsed = parseDirectDownloadPageArgs([
    '--arch=x64',
    `--release-root=${releaseRoot}`,
    '--download-base-url=/downloads/jasper',
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.downloadBaseUrl, '/downloads/jasper');
  assert.equal(path.basename(parsed.manifestPath), 'Jasper Alpha-darwin-x64.manifest.json');

  // Policy preparation must not require or expose an app artifact, private owner
  // notes or local source paths. An owner review is tied to the exact content.
  const policyOptions = parseDirectDownloadPageArgs(['--policy-only', `--release-root=${path.join(tempRoot, 'no-artifacts')}`]);
  const draft = await buildDirectDownloadPage(policyOptions);
  assert.equal(draft.publication.ownerReviewComplete, false);
  assert(draft.publication.blockers.length > 0);
  const draftOutput = await writeDirectDownloadPage(draft);
  const draftHome = await fs.readFile(draftOutput.htmlPath, 'utf8');
  assert.match(draftHome, /Draft for owner review/);
  assert.match(draftHome, /noindex,nofollow/);
  assert.match(draftHome, /free beta/);
  assert.doesNotMatch(draftHome, /href="[^"\n]*\.(?:zip|dmg|pkg)"/);
  assert.deepEqual((await fs.readdir(draftOutput.outDir)).sort(), ['gmail-data-use.html', 'index.html', 'policy-page-manifest.json', 'privacy.html', 'support.html', 'terms.html']);
  const owner = {
    operator: 'Synthetic owner <script>alert(1)</script>',
    publicBaseUrl: 'https://jasper.test/beta/', supportEmail: 'support@jasper.test', privacyEmail: 'synthetic-policy-fixture@gmail.com',
    audience: 'Invited synthetic testing audience', supportedMacs: 'Synthetic tested Mac matrix',
    supportAvailability: 'Synthetic staffed schedule', supportRetention: 'Synthetic approved support retention policy',
    websiteDataUse: 'Synthetic hosting logging and retention policy', effectiveDate: '2026-09-07',
    privateOwnerNote: 'PRIVATE_OWNER_NOTE_MUST_NOT_PUBLISH',
  };
  const proseDraft = buildFreeBetaPolicyDraft({ ...owner,
    supportRetention: 'Deletion requests pending verification follow the approved retention schedule.',
    websiteDataUse: 'Retention for unknown-origin logs follows the documented hosting policy.' });
  assert.equal(proseDraft.publication.blockers.length, 1, 'Ordinary prose must not become a placeholder blocker');
  const placeholderDraft = buildFreeBetaPolicyDraft({ ...owner, supportRetention: 'TBD' });
  assert(placeholderDraft.publication.blockers.some(message => message.includes('placeholder: TBD')));
  const ownerDraft = buildFreeBetaPolicyDraft(owner);
  assert.equal(ownerDraft.publication.blockers.length, 1, 'only exact-content owner review should remain');
  owner.review = { approvedBy: 'Synthetic reviewer', approvedAt: '2020-01-01T00:00:00Z', contentSha256: ownerDraft.publication.contentSha256 };
  const approvedPolicy = buildFreeBetaPolicyDraft(owner);
  assert.equal(approvedPolicy.publication.ownerReviewComplete, true);
  assert.equal(approvedPolicy.publication.appReleaseApproved, false);
  assert.equal(approvedPolicy.publication.hostedVerified, false);
  assert.equal(approvedPolicy.ready.publicBetaReady, false);
  assert.equal(buildFreeBetaPolicyDraft({ ...owner, supportRetention: 'Changed policy' }).publication.ownerReviewComplete, false);
  assert.equal(buildFreeBetaPolicyDraft({ ...owner, effectiveDate: '2026-99-99' }).publication.ownerReviewComplete, false);
  assert.equal(buildFreeBetaPolicyDraft({ ...owner, publicBaseUrl: 'javascript:alert(1)' }).publication.ownerReviewComplete, false);
  assert.equal(buildFreeBetaPolicyDraft({ ...owner, operator: 'pending' }).publication.ownerReviewComplete, false);
  for (const approvedBy of ['TBD', 'unassigned', 'N/A', 'TBA', 'YOUR_NAME', 'reviewer@example.com', 'reviewer@owner.invalid']) {
    assert.equal(buildFreeBetaPolicyDraft({ ...owner, review: { ...owner.review, approvedBy } }).publication.ownerReviewComplete, false, `Reject placeholder reviewer: ${approvedBy}`);
  }
  assert.equal(buildFreeBetaPolicyDraft({ ...owner, review: { ...owner.review,
    approvedAt: new Date(Date.now() + 86400000).toISOString() } }).publication.ownerReviewComplete, false, 'A future approval cannot be a completed review');
  const rendererFixture = path.join(tempRoot, 'renderer-review');
  await fs.mkdir(rendererFixture);
  await fs.copyFile(new URL('./free-beta-policy.mjs', import.meta.url), path.join(rendererFixture, 'free-beta-policy.mjs'));
  const rendererSource = await fs.readFile(new URL('./policy-html.mjs', import.meta.url), 'utf8');
  await fs.writeFile(path.join(rendererFixture, 'policy-html.mjs'), rendererSource.replace('Free beta with user-supplied AI access', 'Changed renderer-only public claim'));
  const changedTemplate = await import((await import('node:url')).pathToFileURL(path.join(rendererFixture, 'free-beta-policy.mjs')).href);
  assert.equal(changedTemplate.buildFreeBetaPolicyDraft(owner).publication.ownerReviewComplete, false, 'A renderer-only public text change invalidates approval');
  const ownerConfigPath = path.join(tempRoot, 'owner.json');
  await fs.writeFile(ownerConfigPath, JSON.stringify(owner));
  const approvedOutput = await writeDirectDownloadPage(await buildDirectDownloadPage({ ...policyOptions, ownerConfigPath }));
  for (const name of await fs.readdir(approvedOutput.outDir)) {
    const contents = await fs.readFile(path.join(approvedOutput.outDir, name), 'utf8');
    assert.doesNotMatch(contents, /PRIVATE_OWNER_NOTE_MUST_NOT_PUBLISH|<script>alert\(1\)<\/script>/);
    assert(!contents.includes(tempRoot));
    assert.doesNotMatch(contents, /Draft for owner review/);
  }
  const approvedManifest = JSON.parse(await fs.readFile(approvedOutput.manifestPath, 'utf8'));
  for (const file of approvedManifest.files) {
    assert.equal(createHash('sha256').update(await fs.readFile(path.join(approvedOutput.outDir, file.fileName))).digest('hex'), file.sha256, 'Independent hash of actual emitted bytes');
    assert.equal(file.sha256, approvedManifest.publication.renderedFiles.find(item => item.fileName === file.fileName).publicationSha256, 'Published bytes match approved HTML');
  }
  // Once promoted, approved directories preserve their exact evidence instance.
  const before = await Promise.all((await fs.readdir(approvedOutput.outDir)).sort().map(async name => [name, await fs.readFile(path.join(approvedOutput.outDir, name), 'utf8')]));
  await assert.rejects(writeDirectDownloadPage(draft), /already owner-approved.*new empty directory/);
  for (const [name, contents] of before) assert.equal(await fs.readFile(path.join(approvedOutput.outDir, name), 'utf8'), contents, 'Blocked regeneration must preserve approved bytes, including the manifest');
  await assert.rejects(writeDirectDownloadPage(page, { outDir: approvedOutput.outDir }), /contains policy output/);
  for (const [name, contents] of before) assert.equal(await fs.readFile(path.join(approvedOutput.outDir, name), 'utf8'), contents, 'Legacy generation must preserve approved policy bytes');
  const changedOwner = { ...owner, supportRetention: 'Synthetic revised retention policy' };
  changedOwner.review = { ...owner.review, contentSha256: buildFreeBetaPolicyDraft(changedOwner).publication.contentSha256 };
  const approvedRevision = buildFreeBetaPolicyDraft(changedOwner);
  assert.equal(approvedRevision.publication.ownerReviewComplete, true);
  for (const value of [approvedPolicy, approvedRevision, buildFreeBetaPolicyDraft({ ...owner, review: {} })]) {
    await assert.rejects(writeDirectDownloadPage(value, { outDir: approvedOutput.outDir }), /already owner-approved.*new empty directory/);
  }
  const blockedRegeneration = spawnSync(process.execPath, ['scripts/direct-download-page.mjs', '--policy-only', '--allow-blocked', `--out-dir=${approvedOutput.outDir}`],
    { cwd: path.resolve(import.meta.dirname, '..'), env: { PATH: process.env.PATH || '/usr/bin:/bin' }, encoding: 'utf8', timeout: 15000 });
  assert.equal(blockedRegeneration.error, undefined);
  assert.equal(blockedRegeneration.status, 1, 'Even allow-blocked cannot replace approved output');
  assert.match(blockedRegeneration.stderr, /already owner-approved/);
  assert.deepEqual((await fs.readdir(approvedOutput.outDir)).sort(), before.map(([name]) => name));
  for (const [name, contents] of before) assert.equal(await fs.readFile(path.join(approvedOutput.outDir, name), 'utf8'), contents, 'Every refused regeneration must preserve all approved bytes');
  await writeDirectDownloadPage(approvedRevision, { outDir: path.join(tempRoot, 'approved-revision') });

  // Hash drift guards still run on a mutable draft, before any page replacement.
  const hashGuardOut = path.join(tempRoot, 'hash-guard-draft');
  await writeDirectDownloadPage(draft, { outDir: hashGuardOut });
  const draftBefore = await Promise.all((await fs.readdir(hashGuardOut)).sort().map(async name => [name, await fs.readFile(path.join(hashGuardOut, name), 'utf8')]));
  await assert.rejects(writeDirectDownloadPage(page, { outDir: hashGuardOut }), /contains policy output/);
  const writerFixture = path.join(tempRoot, 'writer-drift'); await fs.mkdir(writerFixture);
  for (const name of ['free-beta-policy.mjs', 'policy-html.mjs']) await fs.copyFile(new URL(`./${name}`, import.meta.url), path.join(writerFixture, name));
  const writerSource = await fs.readFile(new URL('./direct-download-page.mjs', import.meta.url), 'utf8');
  const changedWriterSource = writerSource.replace('const html = renderPolicyHtml(page, false, { ...content, key });', 'const html = renderPolicyHtml(page, true, { ...content, key });');
  assert.notEqual(changedWriterSource, writerSource);
  await fs.writeFile(path.join(writerFixture, 'direct-download-page.mjs'), changedWriterSource);
  const changedWriter = await import((await import('node:url')).pathToFileURL(path.join(writerFixture, 'direct-download-page.mjs')).href);
  for (const ownerReviewComplete of [false, true]) {
    const value = { ...approvedPolicy, publication: { ...approvedPolicy.publication, ownerReviewComplete } };
    await assert.rejects(changedWriter.writeDirectDownloadPage(value, { outDir: hashGuardOut }), /Policy output hash mismatch/);
  }
  const changedContent = structuredClone(approvedPolicy); changedContent.policyContent.support.intro += ' Changed after approval.';
  await assert.rejects(writeDirectDownloadPage(changedContent, { outDir: hashGuardOut }), /Policy output hash mismatch for support.html/);
  const changedSet = structuredClone(approvedPolicy); changedSet.publication.renderedFiles.push({ fileName: 'missing.html' });
  await assert.rejects(writeDirectDownloadPage(changedSet, { outDir: hashGuardOut }), /file set differs/);
  for (const [name, contents] of draftBefore) assert.equal(await fs.readFile(path.join(hashGuardOut, name), 'utf8'), contents, 'Rejected write must preserve all existing draft bytes');

  // Compare the public claim with the exact connector declaration without loading
  // a connector, credential store or provider. Scope changes require policy edits.
  const connectorSource = ts.createSourceFile('gmailConnector.mjs', await fs.readFile(new URL('../server/email/gmailConnector.mjs', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
  let connectorScopes;
  function findScopes(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(connectorSource) === 'GMAIL_SCOPES') {
      assert(node.initializer && ts.isArrayLiteralExpression(node.initializer));
      connectorScopes = node.initializer.elements.map(item => { assert(ts.isStringLiteral(item)); return item.text.replace('https://www.googleapis.com/auth/', ''); });
    }
    ts.forEachChild(node, findScopes);
  }
  findScopes(connectorSource); assert(connectorScopes?.length);
  const renderedGmailPolicy = await fs.readFile(path.join(approvedOutput.outDir, 'gmail-data-use.html'), 'utf8');
  assert.match(renderedGmailPolicy, /synthetic-policy-fixture@gmail\.com/, 'A Gmail contact address is allowed and must not be interpreted as a scope');
  const scopeSection = renderedGmailPolicy.match(/<section>\s*<h2>Scope and feature review<\/h2>[\s\S]*?<\/section>/)?.[0];
  assert(scopeSection, 'The public scope review section must be present');
  const publicScopes = [...new Set(scopeSection.match(/gmail\.[a-z.]+/g))].sort();
  assert.deepEqual(publicScopes, [...connectorScopes].sort(), 'Public Gmail policy must name exactly the connector scope set');

  for (const mode of ['blocked', 'allow-blocked', 'approved']) {
    const argv = ['scripts/direct-download-page.mjs', '--policy-only', `--out-dir=${path.join(tempRoot, `cli-${mode}`)}`];
    if (mode === 'allow-blocked') argv.push('--allow-blocked');
    if (mode === 'approved') argv.push(`--owner-config=${ownerConfigPath}`);
    const result = spawnSync(process.execPath, argv, { cwd: path.resolve(import.meta.dirname, '..'), env: { PATH: process.env.PATH || '/usr/bin:/bin' }, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.error, undefined); assert.equal(result.status, mode === 'blocked' ? 1 : 0, result.stderr);
    const cli = JSON.parse(result.stdout); assert.equal(cli.ok, mode === 'approved'); assert.equal(cli.blocked, mode !== 'approved');
    assert.equal(cli.publication.appReleaseApproved, false); assert.equal(cli.publication.hostedVerified, false);
    assert(await exists(cli.output.htmlPath));
  }
  await fs.writeFile(path.join(approvedOutput.outDir, '.DS_Store'), 'synthetic incidental file');
  await assert.rejects(writeDirectDownloadPage(draft), /unrelated files:.*\.DS_Store/);
  await fs.rm(path.join(approvedOutput.outDir, '.DS_Store'));
  await fs.writeFile(path.join(approvedOutput.outDir, 'important.txt'), 'preserve');
  await assert.rejects(writeDirectDownloadPage(draft), /unrelated files/);
  assert.equal(await fs.readFile(path.join(approvedOutput.outDir, 'important.txt'), 'utf8'), 'preserve');
  const symlinkOut = path.join(tempRoot, 'policy-link');
  await fs.symlink(approvedOutput.outDir, symlinkOut);
  await assert.rejects(writeDirectDownloadPage(draft, { outDir: symlinkOut }), /not a symlink/);

  console.log(JSON.stringify({
    ok: true,
    outDir: output.outDir,
    htmlPath: output.htmlPath,
    manifestPath: output.manifestPath,
    blockerCount: page.commercial.blockerCount,
    policyOnlyDraftAndApproval: true,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function seedReleaseRoot(releaseRoot, iconPath) {
  await fs.mkdir(releaseRoot, { recursive: true });
  await fs.writeFile(iconPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2457d6"/></svg>', 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-darwin-arm64.manifest.json'), JSON.stringify({
    product: 'Jasper Alpha',
    zip: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sizeBytes: 216750340,
      sha256: 'a'.repeat(64),
    },
    dmg: {
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      checksumFileName: 'Jasper Alpha-darwin-arm64.dmg.sha256',
      sizeBytes: 218000000,
      sha256: 'd'.repeat(64),
      primaryDirectDownload: true,
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    commercialBlockers: [
      'Signing and notarization are required before paid beta.',
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-darwin-arm64.evidence.json'), JSON.stringify({
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    readiness: {
      controlledAlphaAutomatedReady: true,
      paidBetaReady: false,
    },
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-paid-beta-readiness.json'), JSON.stringify({
    ready: false,
    blockers: [
      'Signing and notarization are required before paid beta.',
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-commercial-handoff.archive.json'), JSON.stringify({
    archive: {
      fileName: 'Jasper Alpha-commercial-handoff.zip',
      sha256: 'c'.repeat(64),
    },
    blockers: [
      'Signing and notarization are required before paid beta.',
    ],
  }, null, 2), 'utf8');
}

async function exists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
