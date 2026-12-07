import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCleanInstallChecklist } from './clean-install-checklist.mjs';
import { readThirdPartyCommercialReadiness } from './third-party-commercial-readiness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';

export async function buildAlphaReleaseEvidence(options = {}) {
  const arch = options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = `${appName}-darwin-${arch}`;
  const zipPath = path.resolve(options.zipPath || path.join(releaseRoot, `${outputName}.zip`));
  const dmgPath = path.resolve(options.dmgPath || path.join(releaseRoot, `${outputName}.dmg`));
  const manifestPath = path.resolve(options.manifestPath || zipPath.replace(/\.zip$/i, '.manifest.json'));
  const checksumPath = path.resolve(options.checksumPath || zipPath.replace(/\.zip$/i, '.sha256'));
  const dmgChecksumPath = path.resolve(options.dmgChecksumPath || path.join(path.dirname(zipPath), `${outputName}.dmg.sha256`));
  const evidenceJsonPath = path.resolve(options.outPath || zipPath.replace(/\.zip$/i, '.evidence.json'));
  const evidenceMarkdownPath = path.resolve(options.markdownPath || zipPath.replace(/\.zip$/i, '.evidence.md'));
  const dependencyInventoryPath = path.resolve(options.dependencyInventoryPath || path.join(
    path.dirname(zipPath),
    outputName,
    `${appName} Dependency Inventory.json`,
  ));
  const expectedReleaseBranch = options.releaseBranch || 'main';

  const [manifest, checksumText, zipSha256, zipStats, dependencyInventory] = await Promise.all([
    readJson(manifestPath, 'release manifest'),
    fs.readFile(checksumPath, 'utf8'),
    fileSha256(zipPath),
    fs.stat(zipPath),
    readJson(dependencyInventoryPath, 'dependency inventory'),
  ]);

  const manifestChecks = assertManifestMatchesArtifact({
    manifest,
    checksumText,
    zipPath,
    zipSha256,
    zipStats,
    expectedReleaseBranch,
    requireCleanSource: options.requireCleanSource !== false,
  });
  const dmgChecks = await assertOptionalDmgMatchesManifest({
    manifest,
    dmgPath,
    dmgChecksumPath,
  });

  const cleanMacInstall = await cleanMacInstallEvidence(options.cleanInstallChecklistPath);
  const signing = options.skipSigningPreflight
    ? { status: 'skipped', reason: 'skip-signing-preflight requested' }
    : await signingPreflight();
  const thirdPartyReview = await thirdPartyReviewStatus(options.thirdPartyReviewPath || path.join(
    projectRoot,
    'docs',
    'compliance',
    'jasper-alpha-third-party-review.md',
  ));

  const automatedReleaseReady = manifestChecks.every(check => check.status === 'passed')
    && dmgChecks.every(check => check.status === 'passed')
    && dependencyInventory?.schema === 'jasper.releaseDependencyInventory.v1'
    && Number(dependencyInventory?.summary?.prohibitedLicenseCount || 0) === 0;
  const cleanMacInstallPassed = cleanMacInstall.result === 'PASS' && cleanMacInstall.valid === true;
  const wideningAlphaReady = automatedReleaseReady && cleanMacInstallPassed;

  const manifestBlockers = Array.isArray(manifest.commercialBlockers) ? manifest.commercialBlockers : [];
  const manifestHasSigningBlocker = manifestBlockers.some(blocker => /signing|notarization/i.test(blocker));
  const manifestHasThirdPartyBlocker = manifestBlockers.some(blocker => /mapbox|third[- ]party|commercial\/legal review/i.test(blocker));
  const paidBetaBlockers = [
    ...manifestBlockers,
    ...(signing.developerIdApplicationIdentityCount > 0 || manifestHasSigningBlocker ? [] : ['Developer ID Application signing identity is missing.']),
    ...(thirdPartyReview.ready === true || manifestHasThirdPartyBlocker ? [] : ['Third-party commercial/legal review is still required.']),
  ].filter(Boolean);

  return {
    schema: 'jasper.alphaReleaseEvidence.v1',
    product: manifest.product || appName,
    channel: manifest.channel || 'controlled-alpha',
    generatedAt: new Date().toISOString(),
    artifact: {
      zipPath,
      manifestPath,
      checksumPath,
      evidenceJsonPath,
      evidenceMarkdownPath,
      fileName: path.basename(zipPath),
      sizeBytes: zipStats.size,
      sha256: zipSha256,
      dmg: dmgChecks.length
        ? {
            path: dmgPath,
            checksumPath: dmgChecksumPath,
            fileName: manifest.dmg?.fileName || path.basename(dmgPath),
            sizeBytes: manifest.dmg?.sizeBytes || 0,
            sha256: manifest.dmg?.sha256 || '',
            primaryDirectDownload: manifest.dmg?.primaryDirectDownload === true,
          }
        : null,
    },
    source: manifest.source,
    automatedGates: {
      manifestChecks,
      packageSmokeCommand: manifest.gates?.packageSmokeCommand || 'npm run smoke:alpha:mac',
      releaseShareCommand: 'npm run release:alpha:mac:check',
      releaseAuditCommand: manifest.gates?.releaseAuditCommand || 'npm run release:audit',
      privacyScan: manifest.gates?.privacyScan || 'unknown',
      dependencyInventory: {
        path: dependencyInventoryPath,
        schema: dependencyInventory.schema,
        totalPackages: dependencyInventory.summary?.totalPackages || 0,
        reviewRequiredCount: dependencyInventory.summary?.reviewRequiredCount || 0,
        prohibitedLicenseCount: dependencyInventory.summary?.prohibitedLicenseCount || 0,
      },
      dmgChecks,
    },
    manualEvidence: {
      cleanMacInstall,
    },
    signing,
    thirdPartyReview,
    includedEvidence: manifest.includedEvidence || [],
    readiness: {
      controlledAlphaAutomatedReady: automatedReleaseReady,
      wideningAlphaReady,
      paidBetaReady: paidBetaBlockers.length === 0 && cleanMacInstallPassed,
      paidBetaBlockers,
      nextRequiredManualEvidence: cleanMacInstallPassed
        ? ''
        : 'Complete every required item in Jasper Alpha Clean Install Checklist.txt on a fresh or near-fresh Mac and attach it to this evidence packet.',
    },
  };
}

export async function writeAlphaReleaseEvidence(evidence) {
  await fs.mkdir(path.dirname(evidence.artifact.evidenceJsonPath), { recursive: true });
  await fs.writeFile(evidence.artifact.evidenceJsonPath, `${JSON.stringify(evidence, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(evidence.artifact.evidenceMarkdownPath, evidenceMarkdown(evidence), 'utf8');
}

function assertManifestMatchesArtifact({
  manifest,
  checksumText,
  zipPath,
  zipSha256,
  zipStats,
  expectedReleaseBranch,
  requireCleanSource,
}) {
  const checks = [];
  const add = (id, passed, message) => {
    checks.push({ id, status: passed ? 'passed' : 'failed', message });
    if (!passed) throw new Error(message);
  };

  add('manifest_schema', manifest.schema === 'jasper.alphaReleaseManifest.v1', 'release manifest schema mismatch');
  add('zip_filename', manifest.zip?.fileName === path.basename(zipPath), 'release manifest zip fileName mismatch');
  add('zip_size', manifest.zip?.sizeBytes === zipStats.size, 'release manifest zip size mismatch');
  add('zip_sha256', manifest.zip?.sha256 === zipSha256, 'release manifest zip sha256 mismatch');
  add('checksum_sha256', checksumText.includes(zipSha256), 'release checksum did not include computed sha256');
  add('checksum_filename', checksumText.includes(path.basename(zipPath)), 'release checksum did not include zip filename');
  add('source_commit', /^[a-f0-9]{40}$/.test(String(manifest.source?.gitCommit || '')), 'release manifest source git commit was missing or invalid');
  if (requireCleanSource) {
    add('source_clean', manifest.source?.dirty === false, 'release manifest source must be clean for evidence generation');
    add('source_branch', manifest.source?.gitBranch === expectedReleaseBranch, `release manifest branch must be ${expectedReleaseBranch}`);
  }
  add('setup_guide_evidence', Array.isArray(manifest.includedEvidence) && manifest.includedEvidence.includes(`${appName} Setup Guide.txt`), 'release manifest did not include setup guide evidence');
  add('clean_install_evidence', Array.isArray(manifest.includedEvidence) && manifest.includedEvidence.includes(`${appName} Clean Install Checklist.txt`), 'release manifest did not include clean install checklist evidence');
  return checks;
}

async function assertOptionalDmgMatchesManifest({
  manifest,
  dmgPath,
  dmgChecksumPath,
}) {
  if (!manifest.dmg?.fileName) return [];

  const checks = [];
  const add = (id, passed, message) => {
    checks.push({ id, status: passed ? 'passed' : 'failed', message });
    if (!passed) throw new Error(message);
  };

  const [dmgSha256, dmgStats, checksumText] = await Promise.all([
    fileSha256(dmgPath),
    fs.stat(dmgPath),
    fs.readFile(dmgChecksumPath, 'utf8'),
  ]);

  add('dmg_filename', manifest.dmg.fileName === path.basename(dmgPath), 'release manifest DMG fileName mismatch');
  add('dmg_size', manifest.dmg.sizeBytes === dmgStats.size, 'release manifest DMG size mismatch');
  add('dmg_sha256', manifest.dmg.sha256 === dmgSha256, 'release manifest DMG sha256 mismatch');
  add('dmg_checksum_sha256', checksumText.includes(dmgSha256), 'DMG checksum did not include computed sha256');
  add('dmg_checksum_filename', checksumText.includes(path.basename(dmgPath)), 'DMG checksum did not include DMG filename');
  add('dmg_primary_download', manifest.dmg.primaryDirectDownload === true, 'release manifest DMG must be marked as primary direct download');
  return checks;
}

async function cleanMacInstallEvidence(checklistPath) {
  if (!checklistPath) {
    return {
      status: 'missing',
      result: 'MISSING',
      checklistPath: '',
      summary: 'No completed clean-Mac checklist was supplied.',
      valid: false,
      issues: [],
    };
  }
  const report = await readCleanInstallChecklist(checklistPath);
  return {
    status: 'provided',
    result: report.result,
    checklistPath: report.checklistPath,
    valid: report.valid,
    checkboxCount: report.checkboxCount,
    checkedCount: report.checkedCount,
    missingMetadata: report.missingMetadata,
    uncheckedItems: report.uncheckedItems,
    issues: report.issues,
    summary: report.summary,
  };
}

async function signingPreflight() {
  if (process.platform !== 'darwin') {
    return {
      status: 'unsupported-platform',
      platform: process.platform,
      notarytoolAvailable: false,
      validIdentityCount: 0,
      developerIdApplicationIdentityCount: 0,
      summary: 'Signing/notarization preflight only runs on macOS.',
    };
  }

  const notarytool = await runCapture('xcrun', ['notarytool', '--version']).catch(error => ({
    ok: false,
    stdout: '',
    stderr: error.message,
  }));
  const identities = await runCapture('security', ['find-identity', '-v', '-p', 'codesigning']).catch(error => ({
    ok: false,
    stdout: '',
    stderr: error.message,
  }));
  const identityText = `${identities.stdout || ''}${os.EOL}${identities.stderr || ''}`;
  const validIdentityMatch = identityText.match(/(\d+)\s+valid identities found/i);
  const validIdentityCount = Number(validIdentityMatch?.[1] || 0);
  const developerIdApplicationIdentityCount = identityText
    .split(/\r?\n/)
    .filter(line => /Developer ID Application/i.test(line))
    .length;

  return {
    status: developerIdApplicationIdentityCount > 0 ? 'ready-for-signing' : 'missing-developer-id',
    platform: process.platform,
    notarytoolAvailable: Boolean(notarytool.ok),
    notarytoolVersion: (notarytool.stdout || notarytool.stderr || '').trim(),
    validIdentityCount,
    developerIdApplicationIdentityCount,
    summary: developerIdApplicationIdentityCount > 0
      ? 'Developer ID Application identity is available.'
      : 'No Developer ID Application identity was found; paid beta signing/notarization remains blocked.',
  };
}

const thirdPartyReviewStatus = readThirdPartyCommercialReadiness;

function evidenceMarkdown(evidence) {
  const lines = [
    '# Jasper Alpha Release Evidence',
    '',
    `Generated: ${evidence.generatedAt}`,
    `Product: ${evidence.product}`,
    `Channel: ${evidence.channel}`,
    '',
    '## Artifact',
    '',
    `- Zip: ${evidence.artifact.zipPath}`,
    `- Size: ${evidence.artifact.sizeBytes} bytes`,
    `- SHA-256: ${evidence.artifact.sha256}`,
    ...(evidence.artifact.dmg
      ? [
          `- DMG: ${evidence.artifact.dmg.path}`,
          `- DMG size: ${evidence.artifact.dmg.sizeBytes} bytes`,
          `- DMG SHA-256: ${evidence.artifact.dmg.sha256}`,
          `- DMG primary direct download: ${yesNo(evidence.artifact.dmg.primaryDirectDownload)}`,
        ]
      : []),
    `- Manifest: ${evidence.artifact.manifestPath}`,
    `- Checksum: ${evidence.artifact.checksumPath}`,
    '',
    '## Source',
    '',
    `- Commit: ${evidence.source?.gitCommit || ''}`,
    `- Branch: ${evidence.source?.gitBranch || ''}`,
    `- Dirty: ${String(evidence.source?.dirty)}`,
    '',
    '## Automated Gates',
    '',
    `- Controlled alpha automated ready: ${yesNo(evidence.readiness.controlledAlphaAutomatedReady)}`,
    `- Package smoke: ${evidence.automatedGates.packageSmokeCommand}`,
    `- Release share gate: ${evidence.automatedGates.releaseShareCommand}`,
    `- Runtime dependency audit: ${evidence.automatedGates.releaseAuditCommand}`,
    `- Privacy scan: ${evidence.automatedGates.privacyScan}`,
    `- Dependency packages: ${evidence.automatedGates.dependencyInventory.totalPackages}`,
    `- Manual dependency reviews: ${evidence.automatedGates.dependencyInventory.reviewRequiredCount}`,
    `- Prohibited licenses: ${evidence.automatedGates.dependencyInventory.prohibitedLicenseCount}`,
    ...(evidence.automatedGates.dmgChecks?.length
      ? [
          '- DMG checks:',
          ...evidence.automatedGates.dmgChecks.map(check => `  - ${check.id}: ${check.status}`),
        ]
      : []),
    '',
    '## Manual Evidence',
    '',
    `- Clean-Mac install evidence: ${evidence.manualEvidence.cleanMacInstall.result}`,
    `- Clean-Mac checklist valid: ${yesNo(evidence.manualEvidence.cleanMacInstall.valid)}`,
    `- Clean-Mac checklist items: ${evidence.manualEvidence.cleanMacInstall.checkedCount || 0}/${evidence.manualEvidence.cleanMacInstall.checkboxCount || 0}`,
    `- Checklist path: ${evidence.manualEvidence.cleanMacInstall.checklistPath || '(not supplied)'}`,
    ...((evidence.manualEvidence.cleanMacInstall.issues || []).length
      ? [
          '- Clean-Mac checklist issues:',
          ...evidence.manualEvidence.cleanMacInstall.issues.map(issue => `  - ${issue}`),
        ]
      : []),
    '',
    '## Signing And Third-Party Review',
    '',
    `- Signing status: ${evidence.signing.status}`,
    `- Notarytool available: ${yesNo(evidence.signing.notarytoolAvailable)}`,
    `- Developer ID Application identities: ${evidence.signing.developerIdApplicationIdentityCount || 0}`,
    `- Third-party review: ${evidence.thirdPartyReview.mapboxStatus}`,
    '',
    '## Readiness',
    '',
    `- Widen alpha ready: ${yesNo(evidence.readiness.wideningAlphaReady)}`,
    `- Paid beta ready: ${yesNo(evidence.readiness.paidBetaReady)}`,
    '',
    'Remaining blockers:',
    ...evidence.readiness.paidBetaBlockers.map(blocker => `- ${blocker}`),
    '',
  ];
  if (evidence.readiness.nextRequiredManualEvidence) {
    lines.push('Next manual evidence:', `- ${evidence.readiness.nextRequiredManualEvidence}`, '');
  }
  return lines.join(os.EOL);
}

function yesNo(value) {
  return value ? 'YES' : 'NO';
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

async function fileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function runCapture(command, commandArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: projectRoot,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) {
        resolve({ ok: true, stdout: stdout.trim(), stderr: stderr.trim() });
      } else {
        reject(new Error(`${command} ${commandArgs.join(' ')} exited with code ${code}: ${stderr.trim()}`));
      }
    });
  });
}

function parseArgs(argv) {
  const args = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  return {
    arch: values.get('--arch'),
    zipPath: values.get('--zip'),
    dmgPath: values.get('--dmg'),
    manifestPath: values.get('--manifest'),
    checksumPath: values.get('--checksum'),
    dmgChecksumPath: values.get('--dmg-checksum'),
    outPath: values.get('--out'),
    markdownPath: values.get('--markdown'),
    dependencyInventoryPath: values.get('--dependency-inventory'),
    cleanInstallChecklistPath: values.get('--clean-install-checklist'),
    thirdPartyReviewPath: values.get('--third-party-review'),
    releaseBranch: values.get('--release-branch') || 'main',
    requireCleanSource: !args.has('--allow-dirty-source'),
    skipSigningPreflight: args.has('--skip-signing-preflight'),
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const evidence = await buildAlphaReleaseEvidence(options);
  await writeAlphaReleaseEvidence(evidence);
  console.log(JSON.stringify({
    ok: true,
    evidenceJsonPath: evidence.artifact.evidenceJsonPath,
    evidenceMarkdownPath: evidence.artifact.evidenceMarkdownPath,
    zipSha256: evidence.artifact.sha256,
    releaseSource: evidence.source,
    controlledAlphaAutomatedReady: evidence.readiness.controlledAlphaAutomatedReady,
    wideningAlphaReady: evidence.readiness.wideningAlphaReady,
    paidBetaReady: evidence.readiness.paidBetaReady,
    nextRequiredManualEvidence: evidence.readiness.nextRequiredManualEvidence,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
