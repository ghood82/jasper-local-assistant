import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDirectDownloadPage,
  writeDirectDownloadPage,
} from './direct-download-page.mjs';
import {
  buildDirectDownloadSiteArchive,
} from './direct-download-site-archive.mjs';
import {
  buildDirectDownloadSiteArchivePreflight,
  parseDirectDownloadSiteArchivePreflightArgs,
  writeDirectDownloadSiteArchivePreflight,
} from './direct-download-site-archive-preflight.mjs';
import {
  buildDirectDownloadSiteBundle,
  writeDirectDownloadSiteBundle,
} from './direct-download-site-bundle.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-direct-download-site-archive-preflight-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const iconPath = path.join(tempRoot, 'icon.svg');
  const outPath = path.join(releaseRoot, 'archive-preflight.json');
  const extractRoot = path.join(tempRoot, 'extracted');
  await seedReleaseRoot(releaseRoot, iconPath);

  const page = await buildDirectDownloadPage({
    arch: 'arm64',
    releaseRoot,
    iconPath,
  });
  await writeDirectDownloadPage(page);

  const bundle = await buildDirectDownloadSiteBundle({
    arch: 'arm64',
    releaseRoot,
  });
  await writeDirectDownloadSiteBundle(bundle);

  const archive = await buildDirectDownloadSiteArchive({ releaseRoot });
  const preflight = await buildDirectDownloadSiteArchivePreflight({
    releaseRoot,
    outPath,
    extractRoot,
    keepExtracted: true,
    timeoutMs: 5_000,
  });
  assert.equal(preflight.schema, 'jasper.directDownloadSiteArchivePreflight.v1');
  assert.equal(preflight.ready, true);
  assert.equal(preflight.archive.sha256, archive.sha256);
  assert.equal(preflight.extraction.kept, true);
  assert.equal(preflight.extraction.preservedParentFolder, true);
  assert.match(preflight.extraction.siteDir, /Jasper Alpha-direct-download-site$/);
  assert.equal(preflight.localHostPreflight.ready, true);
  assert.equal(preflight.localHostPreflight.issueCount, 0);
  assert(preflight.checks.some(check => check.id === 'archive_report_sha256_matches' && check.ok));
  assert(preflight.checks.some(check => check.id === 'local_host_preflight_ready' && check.ok));
  assert(await exists(path.join(extractRoot, 'Jasper Alpha-direct-download-site', 'Jasper Alpha-download-page', 'index.html')));
  assert(await exists(path.join(extractRoot, 'Jasper Alpha-direct-download-site', 'HOSTING-START-HERE.html')));

  const writtenPath = await writeDirectDownloadSiteArchivePreflight(preflight, outPath);
  const written = JSON.parse(await fs.readFile(writtenPath, 'utf8'));
  assert.equal(written.ready, true);
  assert.equal(written.archive.fileName, 'Jasper Alpha-direct-download-site.zip');

  const parsed = parseDirectDownloadSiteArchivePreflightArgs([
    `--release-root=${releaseRoot}`,
    `--archive=${archive.archivePath}`,
    `--archive-report=${archive.reportPath}`,
    `--out=${outPath}`,
    `--extract-root=${extractRoot}`,
    '--keep-extracted',
    '--allow-not-ready',
    '--skip-artifact-hash',
    '--timeout-ms=1234',
  ]);
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.archivePath, archive.archivePath);
  assert.equal(parsed.archiveReportPath, archive.reportPath);
  assert.equal(parsed.outPath, outPath);
  assert.equal(parsed.extractRoot, extractRoot);
  assert.equal(parsed.keepExtracted, true);
  assert.equal(parsed.allowNotReady, true);
  assert.equal(parsed.skipArtifactHash, true);
  assert.equal(parsed.timeoutMs, 1234);

  await fs.writeFile(archive.reportPath, JSON.stringify({
    schema: 'jasper.directDownloadSiteArchive.v1',
    archive: {
      sha256: '0'.repeat(64),
    },
  }, null, 2), 'utf8');
  const mismatchedReport = await buildDirectDownloadSiteArchivePreflight({
    releaseRoot,
    outPath,
    timeoutMs: 5_000,
  });
  assert.equal(mismatchedReport.ready, false);
  assert(mismatchedReport.issues.some(issue => /SHA-256 does not match/i.test(issue)));

  console.log(JSON.stringify({
    ok: true,
    archivePath: archive.archivePath,
    preflightReady: preflight.ready,
    outPath: writtenPath,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function seedReleaseRoot(releaseRoot, iconPath) {
  await fs.mkdir(releaseRoot, { recursive: true });
  await fs.writeFile(iconPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2457d6"/></svg>', 'utf8');

  const outputName = 'Jasper Alpha-darwin-arm64';
  const zipPayload = Buffer.from('synthetic archive preflight zip payload');
  const dmgPayload = Buffer.from('synthetic archive preflight dmg payload');
  const zipSha256 = sha256(zipPayload);
  const dmgSha256 = sha256(dmgPayload);

  await fs.writeFile(path.join(releaseRoot, `${outputName}.zip`), zipPayload);
  await fs.writeFile(path.join(releaseRoot, `${outputName}.dmg`), dmgPayload);
  await fs.writeFile(path.join(releaseRoot, `${outputName}.sha256`), `${zipSha256}  ${outputName}.zip${os.EOL}`, 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.dmg.sha256`), `${dmgSha256}  ${outputName}.dmg${os.EOL}`, 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.evidence.md`), [
    '# Jasper Alpha Release Evidence',
    '',
    `- ZIP SHA-256: ${zipSha256}`,
    `- DMG SHA-256: ${dmgSha256}`,
    '',
  ].join(os.EOL), 'utf8');

  await fs.writeFile(path.join(releaseRoot, `${outputName}.manifest.json`), JSON.stringify({
    product: 'Jasper Alpha',
    zip: {
      fileName: `${outputName}.zip`,
      sizeBytes: zipPayload.byteLength,
      sha256: zipSha256,
    },
    dmg: {
      fileName: `${outputName}.dmg`,
      checksumFileName: `${outputName}.dmg.sha256`,
      sizeBytes: dmgPayload.byteLength,
      sha256: dmgSha256,
      primaryDirectDownload: true,
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    commercialBlockers: [],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.evidence.json`), JSON.stringify({
    artifact: {
      fileName: `${outputName}.zip`,
      sizeBytes: zipPayload.byteLength,
      sha256: zipSha256,
      dmg: {
        fileName: `${outputName}.dmg`,
        sizeBytes: dmgPayload.byteLength,
        sha256: dmgSha256,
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
      paidBetaReady: true,
    },
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-paid-beta-readiness.json'), JSON.stringify({
    ready: true,
    blockers: [],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-commercial-handoff.archive.json'), JSON.stringify({
    archive: {
      fileName: 'Jasper Alpha-commercial-handoff.zip',
      sha256: 'c'.repeat(64),
    },
    blockers: [],
  }, null, 2), 'utf8');
}

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function exists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
