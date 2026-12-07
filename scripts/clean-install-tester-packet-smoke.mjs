import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildCleanInstallTesterPacket,
  parseCleanInstallTesterPacketArgs,
  writeCleanInstallTesterPacket,
} from './clean-install-tester-packet.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-clean-install-tester-packet-smoke-'));

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const outputName = 'Jasper Alpha-darwin-arm64';
  const packagedOutputDir = path.join(releaseRoot, outputName);
  await seedReleaseRoot({ releaseRoot, packagedOutputDir, outputName });

  const packet = await buildCleanInstallTesterPacket({ releaseRoot, arch: 'arm64' });
  assert.equal(packet.schema, 'jasper.cleanInstallTesterPacket.v1');
  assert.equal(packet.product, 'Jasper Alpha');
  assert.equal(packet.arch, 'arm64');
  assert.equal(packet.readyForCleanInstallTest, true);
  assert.equal(packet.artifact.primaryDirectDownload, 'dmg');
  assert.equal(packet.artifact.fileName, `${outputName}.dmg`);
  assert.equal(packet.artifact.sha256, 'd'.repeat(64));
  assert.equal(packet.artifact.zipFallbackFileName, `${outputName}.zip`);
  assert.equal(packet.artifact.zipFallbackSha256, 'a'.repeat(64));
  assert(packet.entries.some(entry => entry.id === 'app_dmg'));
  assert(packet.entries.some(entry => entry.id === 'dmg_sha256'));
  assert(packet.entries.some(entry => entry.id === 'zip_fallback'));
  assert(packet.entries.some(entry => entry.id === 'clean_install_checklist'));

  const output = await writeCleanInstallTesterPacket(packet);
  assert(await exists(path.join(output.outDir, 'START-HERE.html')));
  assert(await exists(path.join(output.outDir, 'FILL-CHECKLIST.html')));
  assert(await exists(path.join(output.outDir, 'README-CLEAN-INSTALL-TESTER.md')));
  assert(await exists(path.join(output.outDir, 'RETURN-INSTRUCTIONS.txt')));
  assert(await exists(path.join(output.outDir, 'VALIDATE-CHECKLIST.html')));
  assert(await exists(path.join(output.outDir, 'artifact', `${outputName}.dmg`)));
  assert(await exists(path.join(output.outDir, 'artifact', `${outputName}.dmg.sha256`)));
  assert(await exists(path.join(output.outDir, 'artifact', `${outputName}.zip`)));
  assert(await exists(path.join(output.outDir, 'artifact', `${outputName}.sha256`)));
  assert(await exists(path.join(output.outDir, 'docs', 'Jasper Alpha Clean Install Checklist.txt')));
  assert(await exists(path.join(output.outDir, 'docs', 'Jasper Alpha Setup Guide.txt')));
  assert(await exists(path.join(output.outDir, 'docs', 'Jasper Alpha Install Notes.txt')));
  assert(!(await exists(path.join(output.outDir, 'owner-actions'))));
  assert(!(await exists(path.join(output.outDir, 'Jasper Alpha-commercial-evidence-kit'))));

  const readme = await fs.readFile(path.join(output.outDir, 'README-CLEAN-INSTALL-TESTER.md'), 'utf8');
  assert.match(readme, /Open `START-HERE\.html` first/);
  assert.match(readme, /step-by-step install path/);
  assert.match(readme, /FILL-CHECKLIST\.html/);
  assert.match(readme, /downloaded from `FILL-CHECKLIST\.html`/);
  assert.match(readme, /Do not use Terminal/);
  assert.match(readme, /Do not install Node, npm, Xcode, command line tools, or other developer tools/);
  assert.match(readme, /Overall result: PASS/);
  assert.match(readme, /Blocking issue: None/);
  assert.match(readme, /VALIDATE-CHECKLIST\.html/);
  assert.match(readme, /Do not include API keys, OAuth tokens, refresh tokens, authorization codes, Gmail message bodies, screenshots with private data, or local memory files/);

  const returnInstructions = await fs.readFile(path.join(output.outDir, 'RETURN-INSTRUCTIONS.txt'), 'utf8');
  assert.match(returnInstructions, /Completed Jasper Alpha Clean Install Checklist/);
  assert.match(returnInstructions, /PASS result from VALIDATE-CHECKLIST\.html/);
  assert.match(returnInstructions, /Do not return/);
  assert.match(returnInstructions, /Gmail content/);

  const startHereHtml = await fs.readFile(path.join(output.outDir, 'START-HERE.html'), 'utf8');
  assert.match(startHereHtml, /Start Here/);
  assert.match(startHereHtml, /Follow These Steps In Order/);
  assert.match(startHereHtml, /Setting up Jasper window appears first/);
  assert.match(startHereHtml, /prepares the local app automatically/);
  assert.match(startHereHtml, /When it completes, Jasper Setup opens/);
  assert.match(startHereHtml, /one step at a time/);
  assert.match(startHereHtml, /Wait for Setting up Jasper to complete/);
  assert.match(startHereHtml, /normal Mac user without Terminal, Node, npm, Xcode, command line tools, or the source repo/);
  assert.match(startHereHtml, /artifact\/Jasper%20Alpha-darwin-arm64\.dmg/);
  assert.match(startHereHtml, /artifact\/Jasper%20Alpha-darwin-arm64\.zip/);
  assert.match(startHereHtml, /FILL-CHECKLIST\.html/);
  assert.match(startHereHtml, /Fill checklist/);
  assert.match(startHereHtml, /docs\/Jasper%20Alpha%20Clean%20Install%20Checklist\.txt/);
  assert.match(startHereHtml, /VALIDATE-CHECKLIST\.html/);
  assert.match(startHereHtml, /Source: <code>main bbbbbbb<\/code>/);
  assert.doesNotMatch(startHereHtml, /b{40}/);
  assert.match(startHereHtml, /Do not send API keys, OAuth tokens, authorization codes, Gmail content, screenshots with private data, local memory files, or personal files/);
  assert.match(startHereHtml, /Opening it does not upload files or contact Jasper/);
  assert(!startHereHtml.includes(tempRoot));
  assert(!startHereHtml.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(startHereHtml));

  const fillerHtml = await fs.readFile(path.join(output.outDir, 'FILL-CHECKLIST.html'), 'utf8');
  assert.match(fillerHtml, /Fill Checklist/);
  assert.match(fillerHtml, /without Terminal, developer tools, or manual checkbox editing/);
  assert.match(fillerHtml, /templateLines/);
  assert.match(fillerHtml, /Downloaded the primary DMG from the shared Jasper alpha link/);
  assert.match(fillerHtml, /downloadChecklist/);
  assert.match(fillerHtml, /Jasper Alpha Clean Install Checklist\.txt/);
  assert.match(fillerHtml, /VALIDATE-CHECKLIST\.html/);
  assert.match(fillerHtml, /Opening it does not upload|does not upload files|does not upload/i);
  assert.match(fillerHtml, /Do not include API keys, OAuth tokens, authorization codes, Gmail content, screenshots with private data, local memory files, or personal files/);
  assert(!fillerHtml.includes(tempRoot));
  assert(!fillerHtml.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(fillerHtml));

  const validatorHtml = await fs.readFile(path.join(output.outDir, 'VALIDATE-CHECKLIST.html'), 'utf8');
  assert.match(validatorHtml, /Checklist Validator/);
  assert.match(validatorHtml, /runs entirely in this browser and does not upload/);
  assert.match(validatorHtml, /requiredMetadata = \['Name', 'Email or team', 'Date', 'Mac model', 'macOS version'\]/);
  assert.match(validatorHtml, /PASS checklist must list Blocking issue: None or N\/A/);
  assert.match(validatorHtml, /Do not include API keys, OAuth tokens, Gmail message bodies/);
  assert.match(validatorHtml, /findSensitiveEvidence/);
  assert.match(validatorHtml, /Returned checklist includes sensitive evidence/);
  assert.match(validatorHtml, /OAuth client secret value/);
  assert.match(validatorHtml, /unredacted local user path/);
  assert(!validatorHtml.includes(tempRoot));
  assert(!validatorHtml.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(validatorHtml));

  const manifestText = await fs.readFile(output.manifestPath, 'utf8');
  assert(!manifestText.includes(tempRoot));
  assert(!manifestText.includes('/Users/'));
  assert(!manifestText.includes('owner-actions'));
  assert(!manifestText.includes('commercial-evidence-kit'));
  const manifest = JSON.parse(manifestText);
  assert.equal(manifest.schema, 'jasper.cleanInstallTesterPacket.v1');
  assert.equal(manifest.artifact.fileName, `${outputName}.dmg`);
  assert.equal(manifest.artifact.zipFallbackFileName, `${outputName}.zip`);
  assert.equal(manifest.testerReturn.startHere, 'START-HERE.html');
  assert.equal(manifest.testerReturn.localFiller, 'FILL-CHECKLIST.html');
  assert.equal(manifest.testerReturn.localValidator, 'VALIDATE-CHECKLIST.html');
  assert(manifest.files.some(file => file.relativePath === 'START-HERE.html'));
  assert(manifest.files.some(file => file.relativePath === 'FILL-CHECKLIST.html'));
  assert(manifest.files.some(file => file.relativePath === 'VALIDATE-CHECKLIST.html'));
  assert(manifest.files.some(file => file.relativePath === `artifact/${outputName}.dmg`));
  assert(manifest.files.some(file => file.relativePath === `artifact/${outputName}.zip`));
  assert(manifest.files.some(file => file.relativePath === 'docs/Jasper Alpha Clean Install Checklist.txt'));
  assert(manifest.files.every(file => /^[a-f0-9]{64}$/.test(file.sha256)));

  const parsed = parseCleanInstallTesterPacketArgs([
    '--arch=x64',
    `--release-root=${releaseRoot}`,
    `--out-dir=${path.join(releaseRoot, 'custom-packet')}`,
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.outDir, path.join(releaseRoot, 'custom-packet'));

  console.log(JSON.stringify({
    ok: true,
    copiedEntryCount: output.copiedEntryCount,
    fileCount: output.fileCount,
    outDir: output.outDir,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function seedReleaseRoot({ releaseRoot, packagedOutputDir, outputName }) {
  await fs.mkdir(releaseRoot, { recursive: true });
  await fs.mkdir(packagedOutputDir, { recursive: true });
  await fs.writeFile(path.join(releaseRoot, `${outputName}.zip`), 'synthetic app zip', 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.sha256`), `${'a'.repeat(64)}  ${outputName}.zip${os.EOL}`, 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.dmg`), 'synthetic app dmg', 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.dmg.sha256`), `${'d'.repeat(64)}  ${outputName}.dmg${os.EOL}`, 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.manifest.json`), JSON.stringify({
    schema: 'jasper.alphaReleaseManifest.v1',
    zip: {
      fileName: `${outputName}.zip`,
      sha256: 'a'.repeat(64),
    },
    dmg: {
      fileName: `${outputName}.dmg`,
      checksumFileName: `${outputName}.dmg.sha256`,
      sha256: 'd'.repeat(64),
      primaryDirectDownload: true,
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    commercialBlockers: [
      'Clean-Mac human install evidence still required before widening alpha.',
      'Signing and notarization are required before paid beta.',
    ],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.evidence.json`), JSON.stringify({
    schema: 'jasper.alphaReleaseEvidence.v1',
    artifact: {
      fileName: `${outputName}.zip`,
      sha256: 'a'.repeat(64),
      dmg: {
        fileName: `${outputName}.dmg`,
        sha256: 'd'.repeat(64),
      },
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    readiness: {
      controlledAlphaAutomatedReady: true,
      wideningAlphaReady: false,
      paidBetaReady: false,
    },
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-paid-beta-readiness.json'), JSON.stringify({
    schema: 'jasper.paidBetaReadiness.v1',
    ready: false,
    artifact: {
      fileName: `${outputName}.dmg`,
      sha256: 'd'.repeat(64),
      fallbackFileName: `${outputName}.zip`,
      fallbackSha256: 'a'.repeat(64),
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
    },
    blockers: [
      'Clean-Mac install checklist has not passed validation.',
      'App artifact is not verified as Developer ID signed and notarized.',
    ],
  }, null, 2), 'utf8');

  for (const fileName of [
    'Jasper Alpha Install Notes.txt',
    'Jasper Alpha Setup Guide.txt',
    'Jasper Alpha Clean Install Checklist.txt',
  ]) {
    const content = fileName === 'Jasper Alpha Clean Install Checklist.txt'
      ? [
          'Jasper Alpha Clean Install Checklist',
          '',
          'Tester:',
          '- Name:',
          '- Email or team:',
          '- Date:',
          '- Mac model:',
          '- macOS version:',
          '- DMG filename:',
          '- Zip fallback filename, if used:',
          '- Starting condition: no Jasper repo, no Node requirement, no Terminal steps.',
          '',
          'Download and open:',
          '[ ] Downloaded the primary DMG from the shared Jasper alpha link.',
          '[ ] Opened Jasper Alpha.app without Terminal.',
          '',
          'Result:',
          '- Overall result: PASS / FAIL',
          '- Blocking issue:',
          '- Confusing step:',
          '- Screenshot or diagnostic bundle path, if any:',
          '- Notes:',
          '',
        ].join(os.EOL)
      : `${fileName}${os.EOL}`;
    await fs.writeFile(path.join(packagedOutputDir, fileName), content, 'utf8');
  }
}

async function exists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}
