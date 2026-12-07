import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDirectDownloadSiteArchive,
  parseDirectDownloadSiteArchiveArgs,
} from './direct-download-site-archive.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-direct-download-site-archive-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const siteDir = path.join(releaseRoot, 'Jasper Alpha-direct-download-site');
  const archivePath = path.join(releaseRoot, 'Jasper Alpha-direct-download-site.zip');
  const checksumPath = path.join(releaseRoot, 'Jasper Alpha-direct-download-site.sha256');
  const reportPath = path.join(releaseRoot, 'Jasper Alpha-direct-download-site.archive.json');
  await seedSite(siteDir, { ready: true });

  const calls = [];
  const output = await buildDirectDownloadSiteArchive({
    releaseRoot,
    runCommand: async (command, args, options) => {
      calls.push({ command, args, cwd: options.cwd });
      await fs.writeFile(args.at(-1), `fake zip for ${args.at(-2)}`, 'utf8');
    },
  });

  assert.equal(output.archivePath, archivePath);
  assert.equal(output.checksumPath, checksumPath);
  assert.equal(output.reportPath, reportPath);
  assert.equal(output.ready, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'ditto');
  assert.deepEqual(calls[0].args.slice(0, 4), ['-c', '-k', '--norsrc', '--keepParent']);
  assert.equal(calls[0].args[4], 'Jasper Alpha-direct-download-site');
  assert.equal(calls[0].args[5], archivePath);
  assert.equal(calls[0].cwd, releaseRoot);

  const expectedHash = crypto.createHash('sha256').update('fake zip for Jasper Alpha-direct-download-site').digest('hex');
  assert.equal(output.sha256, expectedHash);
  assert.equal(await fs.readFile(checksumPath, 'utf8'), `${expectedHash}  Jasper Alpha-direct-download-site.zip${os.EOL}`);

  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  assert.equal(report.schema, 'jasper.directDownloadSiteArchive.v1');
  assert.equal(report.ready, true);
  assert.equal(report.archive.fileName, 'Jasper Alpha-direct-download-site.zip');
  assert.equal(report.archive.sha256, expectedHash);
  assert.equal(report.archive.checksumFileName, 'Jasper Alpha-direct-download-site.sha256');
  assert.equal(report.site.directoryName, 'Jasper Alpha-direct-download-site');
  assert.equal(report.site.fileCount, 15);
  assert.equal(report.site.copiedEntryCount, 8);
  assert.equal(report.site.sourceCommit, 'b'.repeat(40));
  assert.equal(report.site.primaryArtifact, 'Jasper Alpha-darwin-arm64.dmg');
  assert.equal(report.site.primaryArtifactSha256, 'd'.repeat(64));
  assert.equal(report.site.fallbackArtifact, 'Jasper Alpha-darwin-arm64.zip');
  assert.equal(report.site.fallbackArtifactSha256, 'a'.repeat(64));
  assert.equal(report.site.downloadPageBasePath, 'Jasper Alpha-download-page/');
  assert.match(report.site.recommendedHostCheckCommand, /release:direct-download:host-check/);
  assert.match(report.site.manifestSha256, /^[a-f0-9]{64}$/);

  await seedSite(siteDir, { ready: false });
  await assert.rejects(
    () => buildDirectDownloadSiteArchive({
      releaseRoot,
      requireReady: true,
      runCommand: async () => {},
    }),
    /not ready/,
  );

  await assert.rejects(
    () => buildDirectDownloadSiteArchive({
      releaseRoot,
      archivePath: path.join(siteDir, 'bad.zip'),
      runCommand: async () => {},
    }),
    /must be outside the direct-download site bundle folder/,
  );

  await assert.rejects(
    () => buildDirectDownloadSiteArchive({
      releaseRoot,
      archivePath,
      checksumPath: archivePath,
      runCommand: async () => {},
    }),
    /must be distinct files/,
  );

  const parsed = parseDirectDownloadSiteArchiveArgs([
    `--release-root=${releaseRoot}`,
    `--site-dir=${siteDir}`,
    `--archive=${archivePath}`,
    `--checksum=${checksumPath}`,
    `--report=${reportPath}`,
    '--require-ready',
  ]);
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.siteDir, siteDir);
  assert.equal(parsed.archivePath, archivePath);
  assert.equal(parsed.checksumPath, checksumPath);
  assert.equal(parsed.reportPath, reportPath);
  assert.equal(parsed.requireReady, true);

  console.log(JSON.stringify({
    ok: true,
    archivePath: output.archivePath,
    checksumPath: output.checksumPath,
    reportPath: output.reportPath,
    sha256: output.sha256,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function seedSite(siteDir, { ready }) {
  await fs.rm(siteDir, { recursive: true, force: true });
  await fs.mkdir(path.join(siteDir, 'Jasper Alpha-download-page'), { recursive: true });
  await fs.writeFile(path.join(siteDir, 'HOSTING.md'), '# Hosting\n', 'utf8');
  await fs.writeFile(path.join(siteDir, 'HOSTING-START-HERE.html'), '<!doctype html><title>Hosting</title>', 'utf8');
  await fs.writeFile(path.join(siteDir, 'Jasper Alpha-download-page', 'index.html'), '<!doctype html><title>Jasper</title>', 'utf8');
  await fs.writeFile(path.join(siteDir, 'Jasper Alpha-darwin-arm64.dmg'), 'app dmg', 'utf8');
  await fs.writeFile(path.join(siteDir, 'Jasper Alpha-darwin-arm64.zip'), 'app zip', 'utf8');
  await fs.writeFile(path.join(siteDir, 'direct-download-site-manifest.json'), JSON.stringify({
    schema: 'jasper.directDownloadSiteBundle.v1',
    ready,
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: 'd'.repeat(64),
    },
    fallbackArtifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
    },
    downloadPageBasePath: 'Jasper Alpha-download-page/',
    recommendedHostCheckCommand: 'npm run release:direct-download:host-check -- --base-url=https://download.jasper.test/releases/alpha/Jasper%20Alpha-download-page/',
    fileCount: 15,
    copiedEntryCount: 8,
  }, null, 2), 'utf8');
}
