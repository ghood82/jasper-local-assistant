import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCommercialHandoffArchive,
  parseCommercialHandoffArchiveArgs,
} from './commercial-handoff-archive.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-commercial-handoff-archive-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const handoffDir = path.join(releaseRoot, 'Jasper Alpha-commercial-handoff');
  const archivePath = path.join(releaseRoot, 'Jasper Alpha-commercial-handoff.zip');
  const checksumPath = path.join(releaseRoot, 'Jasper Alpha-commercial-handoff.sha256');
  const reportPath = path.join(releaseRoot, 'Jasper Alpha-commercial-handoff.archive.json');
  await seedHandoff(handoffDir);

  const calls = [];
  const output = await buildCommercialHandoffArchive({
    releaseRoot,
    runCommand: async (command, args, options) => {
      calls.push({ command, args, cwd: options.cwd });
      await fs.writeFile(args.at(-1), `fake zip for ${args.at(-2)}`, 'utf8');
    },
  });

  assert.equal(output.archivePath, archivePath);
  assert.equal(output.checksumPath, checksumPath);
  assert.equal(output.reportPath, reportPath);
  assert.equal(output.ready, false);
  assert.equal(output.blockerCount, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'ditto');
  assert.deepEqual(calls[0].args.slice(0, 4), ['-c', '-k', '--norsrc', '--keepParent']);
  assert.equal(calls[0].args[4], 'Jasper Alpha-commercial-handoff');
  assert.equal(calls[0].args[5], archivePath);
  assert.equal(calls[0].cwd, releaseRoot);

  const expectedHash = crypto.createHash('sha256').update('fake zip for Jasper Alpha-commercial-handoff').digest('hex');
  assert.equal(output.sha256, expectedHash);
  assert.equal(await fs.readFile(checksumPath, 'utf8'), `${expectedHash}  Jasper Alpha-commercial-handoff.zip${os.EOL}`);

  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  assert.equal(report.schema, 'jasper.commercialHandoffArchive.v1');
  assert.equal(report.ready, false);
  assert.deepEqual(report.blockers, ['Clean-Mac install checklist has not passed validation.']);
  assert.equal(report.archive.fileName, 'Jasper Alpha-commercial-handoff.zip');
  assert.equal(report.archive.sha256, expectedHash);
  assert.equal(report.archive.checksumFileName, 'Jasper Alpha-commercial-handoff.sha256');
  assert.equal(report.handoff.directoryName, 'Jasper Alpha-commercial-handoff');
  assert.equal(report.handoff.fileCount, 3);
  assert.equal(report.handoff.copiedEntryCount, 2);
  assert.equal(report.handoff.sourceCommit, 'b'.repeat(40));
  assert.equal(report.handoff.appArtifact, 'Jasper Alpha-darwin-arm64.zip');
  assert.equal(report.handoff.dmgArtifact, 'Jasper Alpha-darwin-arm64.dmg');
  assert.equal(report.handoff.dmgArtifactSha256, 'd'.repeat(64));
  assert.equal(report.handoff.primaryDirectDownload, 'dmg');
  assert.match(report.handoff.manifestSha256, /^[a-f0-9]{64}$/);

  await assert.rejects(
    () => buildCommercialHandoffArchive({
      releaseRoot,
      requireReady: true,
      runCommand: async () => {},
    }),
    /not paid-beta ready/,
  );

  await assert.rejects(
    () => buildCommercialHandoffArchive({
      releaseRoot,
      archivePath: path.join(handoffDir, 'bad.zip'),
      runCommand: async () => {},
    }),
    /must be outside the handoff folder/,
  );

  await assert.rejects(
    () => buildCommercialHandoffArchive({
      releaseRoot,
      archivePath,
      checksumPath: archivePath,
      runCommand: async () => {},
    }),
    /must be distinct files/,
  );

  const parsed = parseCommercialHandoffArchiveArgs([
    `--release-root=${releaseRoot}`,
    `--handoff-dir=${handoffDir}`,
    `--archive=${archivePath}`,
    `--checksum=${checksumPath}`,
    `--report=${reportPath}`,
    '--require-ready',
  ]);
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.handoffDir, handoffDir);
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

async function seedHandoff(handoffDir) {
  await fs.mkdir(path.join(handoffDir, 'artifact'), { recursive: true });
  await fs.mkdir(path.join(handoffDir, 'user-docs'), { recursive: true });
  await fs.writeFile(path.join(handoffDir, 'README-FIRST.md'), '# Handoff\n', 'utf8');
  await fs.writeFile(path.join(handoffDir, 'artifact', 'Jasper Alpha-darwin-arm64.zip'), 'app zip', 'utf8');
  await fs.writeFile(path.join(handoffDir, 'artifact', 'Jasper Alpha-darwin-arm64.dmg'), 'app dmg', 'utf8');
  await fs.writeFile(path.join(handoffDir, 'user-docs', 'Jasper Alpha Setup Guide.txt'), 'setup guide', 'utf8');
  await fs.writeFile(path.join(handoffDir, 'commercial-handoff-manifest.json'), JSON.stringify({
    schema: 'jasper.commercialHandoffBundle.v1',
    ready: false,
    blockers: ['Clean-Mac install checklist has not passed validation.'],
    copiedEntryCount: 2,
    fileCount: 3,
    artifact: {
      fileName: 'Jasper Alpha-darwin-arm64.zip',
      sha256: 'a'.repeat(64),
      dmgFileName: 'Jasper Alpha-darwin-arm64.dmg',
      dmgSha256: 'd'.repeat(64),
      primaryDirectDownload: 'dmg',
      sourceCommit: 'b'.repeat(40),
      sourceBranch: 'main',
    },
  }, null, 2), 'utf8');
}
