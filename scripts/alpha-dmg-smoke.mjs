import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildAlphaDmgCommand,
  createAlphaDmg,
  parseAlphaDmgArgs,
} from './alpha-dmg.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-alpha-dmg-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const outputName = 'Jasper Alpha-darwin-arm64';
  const packagedOutputDir = path.join(releaseRoot, outputName);
  const appPath = path.join(packagedOutputDir, 'Jasper Alpha.app');
  const manifestPath = path.join(releaseRoot, `${outputName}.manifest.json`);
  const dmgPath = path.join(releaseRoot, `${outputName}.dmg`);
  const dmgChecksumPath = path.join(releaseRoot, `${outputName}.dmg.sha256`);
  await fs.mkdir(appPath, { recursive: true });
  await fs.writeFile(path.join(packagedOutputDir, 'Jasper Alpha Install Notes.txt'), 'install notes', 'utf8');
  await fs.writeFile(manifestPath, JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    product: 'Jasper Alpha',
    channel: 'controlled-alpha',
    zip: {
      fileName: `${outputName}.zip`,
      relativePath: `release/alpha/${outputName}.zip`,
      sizeBytes: 123,
      sha256: 'a'.repeat(64),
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

  const command = buildAlphaDmgCommand({
    packagedOutputDir,
    dmgPath,
    volumeName: 'Jasper Alpha',
    format: 'UDZO',
  });
  assert.equal(command.command, 'hdiutil');
  assert.deepEqual(command.args.slice(0, 2), ['create', '-volname']);
  assert(command.args.includes(packagedOutputDir));
  assert.equal(command.args.at(-1), dmgPath);

  const runOrder = [];
  const result = await createAlphaDmg({
    packagedOutputDir,
    manifestPath,
    dmgPath,
    dmgChecksumPath,
    volumeName: 'Jasper Alpha',
    format: 'UDZO',
    allowNonMac: true,
  }, async step => {
    runOrder.push(step.id);
    assert.equal(step.command, 'hdiutil');
    assert.equal(step.args.at(-1), dmgPath);
    await fs.writeFile(dmgPath, 'synthetic dmg payload', 'utf8');
  });

  assert.equal(result.ok, true);
  assert.equal(result.fileName, `${outputName}.dmg`);
  assert.equal(result.sha256.length, 64);
  assert.deepEqual(runOrder, ['create_dmg']);

  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  assert.equal(manifest.distribution.primaryArtifact, 'dmg');
  assert.equal(manifest.distribution.fallbackArtifact, 'zip');
  assert.equal(manifest.dmg.fileName, `${outputName}.dmg`);
  assert.equal(manifest.dmg.checksumFileName, `${outputName}.dmg.sha256`);
  assert.equal(manifest.dmg.sha256, result.sha256);
  assert.equal(manifest.dmg.primaryDirectDownload, true);
  assert.equal(manifest.zip.fileName, `${outputName}.zip`);
  assert(manifest.commercialBlockers.some(blocker => /signing and notarization/i.test(blocker)));

  const checksumText = await fs.readFile(dmgChecksumPath, 'utf8');
  assert(checksumText.includes(result.sha256));
  assert(checksumText.includes(`${outputName}.dmg`));

  const dryRun = await createAlphaDmg({
    packagedOutputDir,
    manifestPath,
    dmgPath,
    dmgChecksumPath,
    dryRun: true,
  });
  assert.equal(dryRun.ok, true);
  assert.equal(dryRun.dryRun, true);
  assert.equal(dryRun.commands[0].id, 'create_dmg');

  const parsed = parseAlphaDmgArgs([
    '--arch=x64',
    `--release-root=${releaseRoot}`,
    '--volname=Jasper Test',
    '--format=UDRO',
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.outputName, 'Jasper Alpha-darwin-x64');
  assert.equal(parsed.volumeName, 'Jasper Test');
  assert.equal(parsed.format, 'UDRO');
  assert.equal(path.basename(parsed.dmgPath), 'Jasper Alpha-darwin-x64.dmg');

  console.log(JSON.stringify({
    ok: true,
    dmgPath,
    dmgChecksumPath,
    sha256: result.sha256,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
