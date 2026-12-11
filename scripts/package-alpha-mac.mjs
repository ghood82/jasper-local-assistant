import { normalizeNativeVersions } from './native-release-version.mjs';
import { assertBarehandsPackagingAllowed } from './barehands-package-policy.mjs';
import { buildNativeHostApproval, buildNativeMacSpeech } from './build-native-host-approval.mjs';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertHelpAssets } from '../desktop/offlineHelp.cjs';
import { buildReleaseDependencyInventory } from './release-dependency-inventory.mjs';
import releaseIdentity from '../desktop/releaseIdentity.cjs';
import { findPrivateMarkers } from './private-release-markers.mjs';
import { createWorkBrainScanner, isWorkBrainExempt, loadWorkBrainPhrases } from './work-brain-release-guard.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const packageJsonPath = path.join(projectRoot, 'package.json');
const packageJson = JSON.parse(await fs.readFile(packageJsonPath, 'utf8'));
const setupGuideSourcePath = path.join(projectRoot, 'docs', 'jasper-new-user-setup.md');

const args = new Set(process.argv.slice(2));
const skipBuild = args.has('--skip-build');
const archArg = [...args].find(arg => arg.startsWith('--arch='));
const arch = archArg?.split('=')[1] || (process.arch === 'arm64' ? 'arm64' : 'x64');
const appName = 'Jasper Alpha';
const outputName = `${appName}-darwin-${arch}`;
const outputDir = path.join(releaseRoot, outputName);
const appPath = path.join(outputDir, `${appName}.app`);
const packagedAppRoot = path.join(appPath, 'Contents', 'Resources', 'app');
const zipPath = path.join(releaseRoot, `${outputName}.zip`);
const dmgPath = path.join(releaseRoot, `${outputName}.dmg`);
const releaseManifestPath = path.join(releaseRoot, `${outputName}.manifest.json`);
const releaseChecksumPath = path.join(releaseRoot, `${outputName}.sha256`);
const dmgChecksumPath = path.join(releaseRoot, `${outputName}.dmg.sha256`);
const notesPath = path.join(outputDir, 'Jasper Alpha Install Notes.txt');
const setupGuidePath = path.join(outputDir, 'Jasper Alpha Setup Guide.txt');
const cleanInstallChecklistPath = path.join(outputDir, 'Jasper Alpha Clean Install Checklist.txt');
const dependencyInventoryPath = path.join(outputDir, 'Jasper Alpha Dependency Inventory.json');
const dependencyNoticesPath = path.join(outputDir, 'Jasper Alpha Dependency Notices.txt');

const releaseTextExtensions = new Set([
  '.cjs',
  '.css',
  '.html',
  '.js',
  '.json',
  '.map',
  '.mjs',
  '.plist',
  '.txt',
  '.webmanifest',
  '.xml',
  '.yml',
  '.yaml',
]);

const disallowedPackagedPathPatterns = [
  /^(?:vendor|dist)\/barehands(?:\/|$)/,
  /^\.env(?:\.|$)/,
  /^\.git(?:\/|$)/,
  /^\.context(?:\/|$)/,
  /^\.githooks(?:\/|$)/,
  /^\.jasper-autonomy(?:\/|$)/,
  /^App\.tsx$/,
  /^components(?:\/|$)/,
  /^constants\.ts$/,
  /^docs(?:\/|$)/,
  /^generated-apps(?:\/|$)/,
  /^hooks(?:\/|$)/,
  /^index\.(?:css|html|tsx)$/,
  /^knowledge(?:\/|$)/,
  /^scripts(?:\/|$)/,
  /^tests(?:\/|$)/,
  /^services(?:\/|$)/,
  /^utils\/.*\.ts$/,
  /^vite\.config\.ts$/,
];

if (process.env.JASPER_ENABLE_BAREHANDS_EVALUATION === '1') {
  throw new Error('Barehands is noncommercial evaluation only (CC BY-NC-SA 4.0). Build with evaluation disabled before packaging; commercial inclusion requires an owner licensing decision.');
}

if (process.platform !== 'darwin') {
  throw new Error('The alpha Mac package can only be built on macOS.');
}

if (!skipBuild) {
  await run('npm', ['run', 'build']);
}

await assertHelpAssets(projectRoot);
// Check after the build too: Vite may load evaluation flags from a mode file,
// and cached inventories must never describe assets the packager strips.
const buildIdentity = releaseIdentity.assertFreshBuild(projectRoot, { distribution: true });
const nativeVersion = releaseIdentity.nativeVersion(packageJson.version);
await assertBarehandsPackagingAllowed(path.join(projectRoot, 'dist'));

await fs.rm(outputDir, { recursive: true, force: true });
await fs.rm(zipPath, { force: true });
await fs.rm(dmgPath, { force: true });
await fs.rm(releaseManifestPath, { force: true });
await fs.rm(releaseChecksumPath, { force: true });
await fs.rm(dmgChecksumPath, { force: true });
await fs.mkdir(releaseRoot, { recursive: true });

const packagerBin = path.join(projectRoot, 'node_modules', '.bin', 'electron-packager');
await run(packagerBin, [
  '.',
  appName,
  '--platform=darwin',
  `--arch=${arch}`,
  `--out=${releaseRoot}`,
  '--overwrite',
  '--asar=false',
  `--extend-info=${path.join(projectRoot, 'build/mac-usage.plist')}`,
  '--prune=true',
  '--executable-name=Jasper Alpha',
  `--app-version=${packageJson.version || '0.0.0'}`,
  '--ignore=^/release($|/)',
  '--ignore=^/desktop/native/\\.build($|/)',
  '--ignore=^/vendor/barehands($|/)',
  '--ignore=^/dist/barehands($|/)',
  '--ignore=^/\\.claude($|/)',
  '--ignore=^/\\.context($|/)',
  '--ignore=^/\\.dev($|/)',
  '--ignore=^/\\.git($|/)',
  '--ignore=^/\\.githooks($|/)',
  '--ignore=^/\\.gstack($|/)',
  '--ignore=^/\\.jasper-autonomy($|/)',
  '--ignore=^/\\.env($|\\.)',
  '--ignore=^/Backlog($|/)',
  '--ignore=^/Complete($|/)',
  '--ignore=^/Inprogress($|/)',
  '--ignore=^/QA($|/)',
  '--ignore=^/docs($|/)',
  '--ignore=^/tests($|/)',
  '--ignore=^/generated-apps($|/)',
  '--ignore=^/node_modules/\\.cache($|/)',
  '--ignore=^/node_modules/\\.vite($|/)',
  '--ignore=^/App\\.tsx$',
  '--ignore=^/components($|/)',
  '--ignore=^/constants\\.ts$',
  '--ignore=^/hooks($|/)',
  '--ignore=^/index\\.(css|html|tsx)$',
  '--ignore=^/knowledge($|/)',
  '--ignore=^/metadata\\.json$',
  '--ignore=^/postcss\\.config\\.js$',
  '--ignore=^/scripts($|/)',
  '--ignore=^/services($|/)',
  '--ignore=^/tailwind\\.config\\.js$',
  '--ignore=^/tsconfig\\.json$',
  '--ignore=^/types\\.ts$',
  '--ignore=^/utils/.+\\.ts$',
  '--ignore=^/vite\\.config\\.ts$',
  '--ignore=^/workers($|/)',
  '--ignore=^/[^/]+\\.md$',
]);

await buildNativeHostApproval({ output: path.join(packagedAppRoot, 'desktop/native/jasper-host-approval'), arch });
await buildNativeMacSpeech({ output: path.join(packagedAppRoot, 'desktop/native/jasper-mac-speech'), arch });
await fs.copyFile(path.join(projectRoot, 'desktop', 'app-update.yml'), path.join(path.dirname(packagedAppRoot), 'app-update.yml'));
await assertHelpAssets(packagedAppRoot);
await normalizeNativeVersions(appPath, packageJson.version);
const packagedIdentity = releaseIdentity.readBuiltIdentity(packagedAppRoot, { distribution: true });
if (!releaseIdentity.sameIdentity(buildIdentity, packagedIdentity) || buildIdentity.bundleDigest !== packagedIdentity.bundleDigest) {
  throw new Error('Packaged Jasper UI inventory differs from the verified build. Do not distribute this artifact.');
}

const dependencyInventory = await buildReleaseDependencyInventory({ projectRoot });
await fs.writeFile(notesPath, installNotes(), 'utf8');
await fs.writeFile(setupGuidePath, await setupGuide(), 'utf8');
await fs.writeFile(cleanInstallChecklistPath, cleanInstallChecklist(), 'utf8');
await fs.writeFile(dependencyInventoryPath, `${JSON.stringify(dependencyInventory.inventory, null, 2)}${os.EOL}`, 'utf8');
await fs.writeFile(dependencyNoticesPath, dependencyInventory.notices, 'utf8');
await assertReleasePrivacy(packagedAppRoot);
// Packaging edits Info.plist after Electron's linker signature, which leaves
// the bundle's signature broken, and macOS calls a downloaded app with a
// broken signature "damaged" with no Open Anyway. Seal the whole bundle with
// an ad-hoc signature; Developer ID signing replaces it for signed releases.
// Swift's linker does not consistently sign this standalone executable. Its
// seal is checked separately during native approval on both architectures.
// JASPER_MAC_SIGN_IDENTITY names a local code-signing certificate (for example
// "Jasper Local Signing"). macOS ties privacy permissions such as Screen
// Recording to the signer, so a stable identity keeps them across rebuilds;
// an ad-hoc seal changes with every build. Unset, the seal stays ad hoc.
const signIdentity = String(process.env.JASPER_MAC_SIGN_IDENTITY || '').trim() || '-';
console.log(signIdentity === '-' ? 'Sealing Jasper ad hoc.' : `Signing Jasper with "${signIdentity}".`);
const approvalHelper = path.join(packagedAppRoot, 'desktop/native/jasper-host-approval');
await run('codesign', ['--force', '--digest-algorithm', 'sha256', '--sign', signIdentity, approvalHelper]);
await run('codesign', ['--verify', '--strict', approvalHelper]);
await run('codesign', ['--force', '--deep', '--sign', signIdentity, appPath]);
await run('codesign', ['--verify', '--deep', '--strict', appPath]);
await run('ditto', ['-c', '-k', '--norsrc', '--keepParent', outputName, zipPath], {
  cwd: releaseRoot,
});
// The DMG is made from this folder: give testers an Applications shortcut to
// drag Jasper onto. Added after the zip, which keeps only the app and notes.
await fs.rm(path.join(outputDir, 'Applications'), { force: true });
await fs.symlink('/Applications', path.join(outputDir, 'Applications'));

const releaseManifest = await buildReleaseManifest({ dependencyInventory });
await fs.writeFile(releaseManifestPath, `${JSON.stringify(releaseManifest, null, 2)}${os.EOL}`, 'utf8');
await fs.writeFile(releaseChecksumPath, `${releaseManifest.zip.sha256}  ${path.basename(zipPath)}${os.EOL}`, 'utf8');

console.log(`Built Jasper Alpha app: ${appPath}`);
console.log(`Built downloadable zip: ${zipPath}`);
console.log(`Built release manifest: ${releaseManifestPath}`);
console.log(`Built release checksum: ${releaseChecksumPath}`);
console.log('Controlled alpha note: this artifact may show macOS security warnings if it is not signed/notarized.');

function installNotes() {
  return [
    'Jasper Alpha Direct-Download Install Notes',
    '',
    'This is a controlled alpha build. It is intentionally distributed outside the Mac App Store.',
    '',
    'Install:',
    '1. Open the downloaded DMG. If you were given the zip fallback instead, unzip it.',
    '2. Drag Jasper Alpha.app to Applications, then open it from Applications.',
    '3. The PKG is an unverified installer candidate, not an approved distribution artifact.',
    '4. If macOS blocks the first launch, right-click Jasper Alpha.app, choose Open, then choose Open again.',
    '5. If macOS still blocks it, open System Settings > Privacy & Security and choose Open Anyway for Jasper Alpha.',
    '6. The first visible app window is Setting up Jasper. Wait while it prepares the app bundle, local storage, local UI, runtime config, and local helper.',
    '7. When Setting up Jasper completes, Jasper opens the dashboard and Jasper Setup opens automatically on first launch. Follow it one step at a time, then open Jasper Alpha Setup Guide.txt only if you need more detail.',
    '',
    'First setup:',
    '- Start with the Setting up Jasper progress window. It should complete without Terminal, Node, npm, Xcode, command line tools, or source repo files.',
    '- Then continue in Jasper Setup. It walks through AI access, voice, permissions, connectors, safety defaults, and first-use review one step at a time.',
    '- Save OpenAI or Gemini access directly in Jasper Setup before using model-backed features. Open full Model Access for ElevenLabs and advanced controls. Advanced users can also save an OpenAI-compatible base URL and model when the endpoint supports the Jasper feature they want to use.',
    '- Jasper stores provider keys locally on this Mac, using macOS Keychain when available.',
    '- Model Access shows whether each provider supports an API key, OpenAI-compatible endpoint route, local account/session route, or is not supported yet.',
    '- Jasper does not scrape consumer AI browser sessions to reuse personal web accounts for model access.',
    '- Open Settings > Clean Install Evidence if you are the release tester and need to download the completed tester checklist.',
    '- Open Settings > Admin Controls to review Terminal, self-repair, capture, external-write, and provider-data toggles.',
    '- Open Settings > Uninstall & Data to archive/reset Jasper-owned local data before deleting the app or handing off the Mac.',
    '- Approve Microphone only if you want voice input.',
    '- Approve Camera only if you want camera vision.',
    '- Approve Screen Recording only if you want Jasper to inspect your screen.',
    '- Approve Accessibility/Automation only if you want advanced desktop-control features.',
    '- Connect Gmail from inside Jasper only if the Jasper Google app is ready; you should not create Google Cloud credentials yourself.',
    '- If setup fails, open Jasper Setup and choose Create diagnostics. The bundle is redacted and should not include API keys, OAuth tokens, email bodies, screen contents, or screenshots.',
    '',
    'Quick test:',
    '1. Ask Jasper for status.',
    '2. Try a simple question.',
    '3. If a connector says setup is not ready, contact the Jasper team rather than creating developer credentials.',
    '',
    'Runtime behavior:',
    '- Jasper Alpha starts a local server on 127.0.0.1 and opens the Jasper UI in a native app window.',
    '- If the default local-agent port is busy, Jasper automatically chooses a fallback local port.',
    '- Jasper runs local-first on this Mac. Jasper does not need a Jasper-hosted cloud backend for the alpha app to open, store local state, or run local actions.',
    '- Cloud services are used only when you connect or configure external providers such as OpenAI, Gemini, ElevenLabs, Gmail, Wave, Codex, or Claude.',
    '- Provider prompts, audio, images, email metadata, transcripts, or other context may leave this Mac only for provider-backed features you enable and use.',
    '- Logs are written to ~/Library/Logs/Jasper Alpha.',
    '- Offboarding archives are written to ~/Documents/Jasper Offboarding when you use Settings > Uninstall & Data.',
    '- Close the Jasper Alpha window or quit the app to stop the packaged runtime.',
    '',
    'Security:',
    '- This package does not include .env.local or local provider secrets.',
    '- Provider access must be connected or configured by the user after install.',
    '- This alpha may show macOS security warnings until signing/notarization is added for paid beta.',
    '',
  ].join(os.EOL);
}

async function setupGuide() {
  const markdown = await fs.readFile(setupGuideSourcePath, 'utf8');
  return [
    'Jasper Alpha Setup Guide',
    '',
    'Bundled with the alpha download so users can set up Jasper without the source repository.',
    '',
    markdown,
    '',
  ].join(os.EOL).replace(/\r?\n/g, os.EOL);
}

function cleanInstallChecklist() {
  return [
    'Jasper Alpha Clean Install Checklist',
    '',
    'Use this checklist on a Mac that does not have the Jasper repo checked out. The goal is to prove a normal alpha user can install, approve, set up, and remove Jasper without Terminal or developer console work.',
    'For every item that passes or is not applicable on the tester Mac, change [ ] to [x]. Leave any failed item unchecked and set Overall result to FAIL.',
    'Before sending the file back, use Settings > Clean Install Evidence > Validate Returned File to confirm it passes the same release checklist rules.',
    '',
    'Return rules:',
    '- A PASS return must include tester name, email or team, date, Mac model, macOS version, and the DMG or zip filename tested.',
    '- A PASS return must have every checklist item marked [x], Overall result: PASS, and Blocking issue: None or N/A.',
    '- If any item fails, leave it unchecked, set Overall result: FAIL, describe the blocking issue, and attach diagnostics if available.',
    '- Do not include API keys, OAuth tokens, email bodies, screenshots with private data, or local memory files.',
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
    '[ ] Opened the DMG and saw Jasper Alpha.app, or used the zip fallback only if the DMG was unavailable.',
    '[ ] Opened Jasper Alpha.app from Applications, the mounted DMG, or the zip fallback folder.',
    '[ ] If macOS blocks the app, approved it with right-click Open or System Settings > Privacy & Security > Open Anyway.',
    '[ ] Did not use Terminal.',
    '[ ] Did not install Node or developer tools.',
    '',
    'Startup:',
    '[ ] The Setting up Jasper window appeared after opening the app.',
    '[ ] Setting up Jasper completed without Terminal, Node, npm, Xcode, command line tools, or source repo files.',
    '[ ] Jasper dashboard opened within 30 seconds after Setting up Jasper completed.',
    '[ ] Jasper reported a local-first runtime or local-agent-ready state.',
    '[ ] Jasper did not show a missing repo, missing source file, missing Node, or missing npm error.',
    '[ ] Jasper remained usable if another process already used the default local-agent port.',
    '',
    'Setup surfaces:',
    '[ ] Settings > Model Access is visible.',
    '[ ] Model Access distinguishes API-key routes, OpenAI-compatible endpoint routes, local account/session routes, and unsupported account routes.',
    '[ ] Settings > Clean Install Evidence is visible.',
    '[ ] Settings > Admin Controls is visible.',
    '[ ] Risky capabilities such as Terminal, self-repair, capture, external writes, and provider-data use are controlled by toggles.',
    '[ ] Settings > Uninstall & Data is visible.',
    '[ ] Product Expansion or connector setup shows clear setup-needed states instead of developer instructions.',
    '',
    'Provider and Gmail expectations:',
    '[ ] User can add their own supported AI provider key where available.',
    '[ ] User is not asked to create Google Cloud credentials.',
    '[ ] Gmail setup either connects through the Jasper Google app or clearly says Jasper must finish app-owner setup first.',
    '[ ] Unsupported consumer AI account routes do not claim Jasper can scrape browser sessions.',
    '',
    'Permissions:',
    '[ ] Microphone prompt appears only when voice input is enabled or used.',
    '[ ] Camera prompt appears only when camera vision is enabled or used.',
    '[ ] Screen Recording prompt appears only when screen inspection is enabled or used.',
    '[ ] Accessibility or Automation prompts appear only for desktop-control features.',
    '',
    'Diagnostics and privacy:',
    '[ ] Create diagnostics is visible when setup fails.',
    '[ ] Diagnostic bundle does not include API keys, OAuth tokens, email bodies, screenshots, or screen contents.',
    '[ ] Package does not include the tester or developer .env files, provider keys, OAuth tokens, local mailbox data, or local memories.',
    '',
    'Offboarding:',
    '[ ] User can open Settings > Uninstall & Data.',
    '[ ] User can archive or reset Jasper-owned local data before deleting the app.',
    '[ ] Quitting Jasper stops the packaged runtime.',
    '',
    'Result:',
    '- Overall result: PASS / FAIL',
    '- Blocking issue:',
    '- Confusing step:',
    '- Screenshot or diagnostic bundle path, if any:',
    '- Notes:',
    '',
  ].join(os.EOL);
}

async function buildReleaseManifest({ dependencyInventory }) {
  const [zipSha256, zipStats, appStats, gitCommit, gitBranch, gitStatus] = await Promise.all([
    fileSha256(zipPath),
    fs.stat(zipPath),
    fs.stat(appPath),
    runCapture('git', ['rev-parse', 'HEAD']).catch(() => ''),
    runCapture('git', ['branch', '--show-current']).catch(() => ''),
    runCapture('git', ['status', '--short']).catch(() => ''),
  ]);

  const shipsMapbox = dependencyInventory.inventory.packages
    .some(pkg => pkg.name === 'mapbox-gl' && pkg.directType === 'runtime');
  const commercialBlockers = [
    'Clean-Mac human install evidence still required before widening alpha.',
    'Signing and notarization are required before paid beta.',
    'Jasper-owned Google OAuth production setup and verification are required before Gmail is broadly enabled.',
    ...(shipsMapbox ? ['Mapbox commercial/legal review is required before paid beta.'] : []),
  ];

  return {
    schema: 'jasper.alphaReleaseManifest.v1',
    build: buildIdentity,
    product: 'Jasper Alpha',
    channel: 'controlled-alpha',
    generatedAt: new Date().toISOString(),
    package: {
      appName,
      outputName,
      version: String(packageJson.version || '0.0.0'),
      nativeVersion,
      platform: 'darwin',
      arch,
      electronVersion: String(packageJson.devDependencies?.electron || ''),
      unsignedOrUnnotarizedAllowedForControlledAlpha: true,
      paidBetaRequiresSigningAndNotarization: true,
    },
    source: {
      gitCommit: gitCommit.trim(),
      gitBranch: gitBranch.trim(),
      dirty: Boolean(gitStatus.trim()),
    },
    zip: {
      fileName: path.basename(zipPath),
      relativePath: path.relative(projectRoot, zipPath).split(path.sep).join('/'),
      sizeBytes: zipStats.size,
      sha256: zipSha256,
    },
    app: {
      bundleName: `${appName}.app`,
      relativePath: path.relative(projectRoot, appPath).split(path.sep).join('/'),
      createdAt: appStats.birthtime?.toISOString?.() || '',
      modifiedAt: appStats.mtime?.toISOString?.() || '',
    },
    includedEvidence: [
      'Jasper Alpha Install Notes.txt',
      'Jasper Alpha Setup Guide.txt',
      'Jasper Alpha Clean Install Checklist.txt',
      'Jasper Alpha Dependency Inventory.json',
      'Jasper Alpha Dependency Notices.txt',
    ],
    gates: {
      privacyScan: 'passed',
      dependencyInventorySchema: dependencyInventory.inventory.schema,
      dependencyPackageCount: dependencyInventory.inventory.summary?.totalPackages || 0,
      manualCommercialReviewCount: dependencyInventory.inventory.summary?.reviewRequiredCount || 0,
      packageSmokeCommand: 'npm run smoke:alpha:mac',
      releaseAuditCommand: 'npm run release:audit',
    },
    commercialBlockers,
  };
}

async function assertReleasePrivacy(root) {
  const files = await listFiles(root);
  const envValueChecks = await releaseEnvValueChecks();
  const findings = new Map();
  // The owner's Work Brain stays on this Mac: none of its people, projects or to-dos may ship.
  const findWorkBrain = createWorkBrainScanner(loadWorkBrainPhrases().phrases);

  const addFinding = (kind, relativePath) => {
    findings.set(`${kind}:${relativePath}`, { kind, relativePath });
  };

  for (const filePath of files) {
    const relativePath = path.relative(root, filePath).split(path.sep).join('/');
    if (disallowedPackagedPathPatterns.some(pattern => pattern.test(relativePath))) {
      addFinding('disallowed packaged source/dev path', relativePath);
    }

    if (!isReleaseTextFile(filePath)) continue;
    let text = '';
    try {
      text = await fs.readFile(filePath, 'utf8');
    } catch {
      continue;
    }

    for (const kind of findPrivateMarkers(text)) addFinding(kind, relativePath);
    if (!isWorkBrainExempt(relativePath)) {
      for (const hint of findWorkBrain(text)) addFinding(`Work Brain content ${hint}`, relativePath);
    }

    for (const { key, pattern } of envValueChecks) {
      if (pattern.test(text)) addFinding(`local env value embedded: ${key}`, relativePath);
    }
  }

  if (!findings.size) return;

  const lines = [...findings.values()]
    .sort((a, b) => `${a.kind}:${a.relativePath}`.localeCompare(`${b.kind}:${b.relativePath}`))
    .slice(0, 80)
    .map(finding => `- ${finding.kind} in ${finding.relativePath}`);

  throw new Error([
    'Jasper Alpha release privacy gate failed.',
    'The package still contains personal identifiers, local env values, or source/dev files.',
    ...lines,
  ].join(os.EOL));
}

async function listFiles(root) {
  const entries = [];
  async function walk(dir) {
    const children = await fs.readdir(dir, { withFileTypes: true });
    for (const child of children) {
      const fullPath = path.join(dir, child.name);
      if (child.isDirectory()) {
        await walk(fullPath);
      } else if (child.isFile()) {
        entries.push(fullPath);
      }
    }
  }
  await walk(root);
  return entries;
}

async function releaseEnvValueChecks() {
  const envPath = path.join(projectRoot, '.env.local');
  let text = '';
  try {
    text = await fs.readFile(envPath, 'utf8');
  } catch {
    return [];
  }

  const checks = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const separatorIndex = trimmed.indexOf('=');
    if (separatorIndex === -1) continue;
    const key = trimmed.slice(0, separatorIndex).trim();
    if (!/(?:KEY|TOKEN|SECRET|PASSWORD|CLIENT_ID|VOICE_ID)/.test(key)) continue;

    const rawValue = trimmed.slice(separatorIndex + 1).trim();
    const value = rawValue.replace(/^['"]|['"]$/g, '').trim();
    if (value.length < 12) continue;
    if (/^(?:YOUR_|REPLACE_|CHANGEME|TODO|EXAMPLE|PLACEHOLDER|undefined|null)/i.test(value)) continue;

    checks.push({
      key,
      pattern: new RegExp(escapeRegExp(value)),
    });
  }
  return checks;
}

function isReleaseTextFile(filePath) {
  return releaseTextExtensions.has(path.extname(filePath).toLowerCase());
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: options.cwd || projectRoot,
      env: process.env,
      stdio: 'inherit',
    });

    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} ${commandArgs.join(' ')} exited with code ${code}`));
    });
  });
}

function runCapture(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      cwd: options.cwd || projectRoot,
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
        resolve(stdout.trim());
        return;
      }
      reject(new Error(`${command} ${commandArgs.join(' ')} exited with code ${code}: ${stderr.trim()}`));
    });
  });
}
