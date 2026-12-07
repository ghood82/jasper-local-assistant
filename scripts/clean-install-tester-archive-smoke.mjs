import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCleanInstallTesterArchive,
  parseCleanInstallTesterArchiveArgs,
} from './clean-install-tester-archive.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-clean-install-tester-archive-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const packetDir = path.join(releaseRoot, 'Jasper Alpha-clean-install-tester-packet');
  const archivePath = path.join(releaseRoot, 'Jasper Alpha-clean-install-tester-packet.zip');
  const checksumPath = path.join(releaseRoot, 'Jasper Alpha-clean-install-tester-packet.sha256');
  const reportPath = path.join(releaseRoot, 'Jasper Alpha-clean-install-tester-packet.archive.json');
  await seedPacket(packetDir, { readyForCleanInstallTest: true });

  const calls = [];
  const output = await buildCleanInstallTesterArchive({
    releaseRoot,
    runCommand: async (command, args, options) => {
      calls.push({ command, args, cwd: options.cwd });
      await fs.writeFile(args.at(-1), `fake zip for ${args.at(-2)}`, 'utf8');
    },
  });

  assert.equal(output.archivePath, archivePath);
  assert.equal(output.checksumPath, checksumPath);
  assert.equal(output.reportPath, reportPath);
  assert.equal(output.readyForCleanInstallTest, true);
  assert.equal(output.blockerCount, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'ditto');
  assert.deepEqual(calls[0].args.slice(0, 4), ['-c', '-k', '--norsrc', '--keepParent']);
  assert.equal(calls[0].args[4], 'Jasper Alpha-clean-install-tester-packet');
  assert.equal(calls[0].args[5], archivePath);
  assert.equal(calls[0].cwd, releaseRoot);

  const expectedHash = crypto.createHash('sha256').update('fake zip for Jasper Alpha-clean-install-tester-packet').digest('hex');
  assert.equal(output.sha256, expectedHash);
  assert.equal(await fs.readFile(checksumPath, 'utf8'), `${expectedHash}  Jasper Alpha-clean-install-tester-packet.zip${os.EOL}`);

  const report = JSON.parse(await fs.readFile(reportPath, 'utf8'));
  assert.equal(report.schema, 'jasper.cleanInstallTesterArchive.v1');
  assert.equal(report.readyForCleanInstallTest, true);
  assert.deepEqual(report.blockers, ['Clean-Mac install checklist has not passed validation.']);
  assert.equal(report.archive.fileName, 'Jasper Alpha-clean-install-tester-packet.zip');
  assert.equal(report.archive.sha256, expectedHash);
  assert.equal(report.archive.checksumFileName, 'Jasper Alpha-clean-install-tester-packet.sha256');
  assert.equal(report.packet.directoryName, 'Jasper Alpha-clean-install-tester-packet');
  assert.equal(report.packet.fileCount, 9);
  assert.equal(report.packet.copiedEntryCount, 7);
  assert.equal(report.packet.sourceCommit, 'b'.repeat(40));
  assert.equal(report.packet.primaryArtifact, 'Jasper Alpha-darwin-arm64.dmg');
  assert.equal(report.packet.primaryArtifactSha256, 'd'.repeat(64));
  assert.equal(report.packet.zipFallbackArtifact, 'Jasper Alpha-darwin-arm64.zip');
  assert.equal(report.packet.zipFallbackSha256, 'a'.repeat(64));
  assert.equal(report.packet.primaryDirectDownload, 'dmg');
  assert.match(report.packet.manifestSha256, /^[a-f0-9]{64}$/);

  await seedPacket(packetDir, { readyForCleanInstallTest: false });
  await assert.rejects(
    () => buildCleanInstallTesterArchive({
      releaseRoot,
      requireReady: true,
      runCommand: async () => {},
    }),
    /not ready/,
  );

  await assert.rejects(
    () => buildCleanInstallTesterArchive({
      releaseRoot,
      archivePath: path.join(packetDir, 'bad.zip'),
      runCommand: async () => {},
    }),
    /must be outside the clean-install tester packet folder/,
  );

  await assert.rejects(
    () => buildCleanInstallTesterArchive({
      releaseRoot,
      archivePath,
      checksumPath: archivePath,
      runCommand: async () => {},
    }),
    /must be distinct files/,
  );

  const parsed = parseCleanInstallTesterArchiveArgs([
    `--release-root=${releaseRoot}`,
    `--packet-dir=${packetDir}`,
    `--archive=${archivePath}`,
    `--checksum=${checksumPath}`,
    `--report=${reportPath}`,
    '--require-ready',
  ]);
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.packetDir, packetDir);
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

async function seedPacket(packetDir, { readyForCleanInstallTest }) {
  await fs.rm(packetDir, { recursive: true, force: true });
  await fs.mkdir(path.join(packetDir, 'artifact'), { recursive: true });
  await fs.mkdir(path.join(packetDir, 'docs'), { recursive: true });
  await fs.writeFile(path.join(packetDir, 'README-CLEAN-INSTALL-TESTER.md'), '# Tester Packet\n', 'utf8');
  await fs.writeFile(path.join(packetDir, 'RETURN-INSTRUCTIONS.txt'), 'Return completed checklist only.\n', 'utf8');
  await fs.writeFile(path.join(packetDir, 'artifact', 'Jasper Alpha-darwin-arm64.dmg'), 'app dmg', 'utf8');
  await fs.writeFile(path.join(packetDir, 'artifact', 'Jasper Alpha-darwin-arm64.zip'), 'app zip', 'utf8');
  await fs.writeFile(path.join(packetDir, 'docs', 'Jasper Alpha Clean Install Checklist.txt'), 'checklist', 'utf8');
  await fs.writeFile(path.join(packetDir, 'clean-install-tester-packet.json'), JSON.stringify({
    schema: 'jasper.cleanInstallTesterPacket.v1',
    readyForCleanInstallTest,
    blockers: ['Clean-Mac install checklist has not passed validation.'],
    copiedEntryCount: 7,
    fileCount: 9,
    artifact: {
      primaryDirectDownload: 'dmg',
      fileName: 'Jasper Alpha-darwin-arm64.dmg',
      sha256: 'd'.repeat(64),
      zipFallbackFileName: 'Jasper Alpha-darwin-arm64.zip',
      zipFallbackSha256: 'a'.repeat(64),
      sourceCommit: 'b'.repeat(40),
      sourceBranch: 'main',
    },
  }, null, 2), 'utf8');
}
