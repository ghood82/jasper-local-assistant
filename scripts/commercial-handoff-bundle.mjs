import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultReleaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';

export function parseCommercialHandoffBundleArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const arch = values.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const releaseRoot = path.resolve(values.get('--release-root') || defaultReleaseRoot);
  const outputName = `${appName}-darwin-${arch}`;
  return {
    arch,
    releaseRoot,
    outputName,
    includeArtifact: !flags.has('--skip-artifact'),
    requireReady: flags.has('--require-ready'),
    outDir: values.get('--out-dir') || path.join(releaseRoot, `${appName}-commercial-handoff`),
    artifactPath: values.get('--artifact') || path.join(releaseRoot, `${outputName}.zip`),
    checksumPath: values.get('--checksum') || path.join(releaseRoot, `${outputName}.sha256`),
    dmgPath: values.get('--dmg') || path.join(releaseRoot, `${outputName}.dmg`),
    dmgChecksumPath: values.get('--dmg-checksum') || path.join(releaseRoot, `${outputName}.dmg.sha256`),
    manifestPath: values.get('--manifest') || path.join(releaseRoot, `${outputName}.manifest.json`),
    evidenceJsonPath: values.get('--evidence-json') || path.join(releaseRoot, `${outputName}.evidence.json`),
    evidenceMarkdownPath: values.get('--evidence-md') || path.join(releaseRoot, `${outputName}.evidence.md`),
    paidBetaJsonPath: values.get('--paid-beta-json') || path.join(releaseRoot, `${appName}-paid-beta-readiness.json`),
    paidBetaMarkdownPath: values.get('--paid-beta-md') || path.join(releaseRoot, `${appName}-paid-beta-readiness.md`),
    paidBetaHtmlPath: values.get('--paid-beta-html') || path.join(releaseRoot, `${appName}-paid-beta-readiness.html`),
    ownerActionJsonPath: values.get('--owner-actions-json') || path.join(releaseRoot, `${appName}-commercial-owner-action-packet.json`),
    ownerActionMarkdownPath: values.get('--owner-actions-md') || path.join(releaseRoot, `${appName}-commercial-owner-action-packet.md`),
    evidenceKitDir: values.get('--evidence-kit') || path.join(releaseRoot, `${appName}-commercial-evidence-kit`),
    cleanInstallTesterPacketDir: values.get('--clean-install-tester-packet') || path.join(releaseRoot, `${appName}-clean-install-tester-packet`),
    googleOAuthJsonPath: values.get('--google-oauth-json') || path.join(releaseRoot, `${appName}-google-oauth-readiness.json`),
    thirdPartyJsonPath: values.get('--third-party-json') || path.join(releaseRoot, `${appName}-third-party-readiness.json`),
    blockerSyncJsonPath: values.get('--blocker-sync-json') || path.join(releaseRoot, `${appName}-commercial-blockers-sync.json`),
    packagedOutputDir: values.get('--packaged-output') || path.join(releaseRoot, outputName),
  };
}

export async function buildCommercialHandoffBundle(options = {}) {
  const releaseRoot = path.resolve(options.releaseRoot || defaultReleaseRoot);
  const arch = options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = options.outputName || `${appName}-darwin-${arch}`;
  const paths = {
    outDir: path.resolve(options.outDir || path.join(releaseRoot, `${appName}-commercial-handoff`)),
    artifactPath: path.resolve(options.artifactPath || path.join(releaseRoot, `${outputName}.zip`)),
    checksumPath: path.resolve(options.checksumPath || path.join(releaseRoot, `${outputName}.sha256`)),
    dmgPath: path.resolve(options.dmgPath || path.join(releaseRoot, `${outputName}.dmg`)),
    dmgChecksumPath: path.resolve(options.dmgChecksumPath || path.join(releaseRoot, `${outputName}.dmg.sha256`)),
    manifestPath: path.resolve(options.manifestPath || path.join(releaseRoot, `${outputName}.manifest.json`)),
    evidenceJsonPath: path.resolve(options.evidenceJsonPath || path.join(releaseRoot, `${outputName}.evidence.json`)),
    evidenceMarkdownPath: path.resolve(options.evidenceMarkdownPath || path.join(releaseRoot, `${outputName}.evidence.md`)),
    paidBetaJsonPath: path.resolve(options.paidBetaJsonPath || path.join(releaseRoot, `${appName}-paid-beta-readiness.json`)),
    paidBetaMarkdownPath: path.resolve(options.paidBetaMarkdownPath || path.join(releaseRoot, `${appName}-paid-beta-readiness.md`)),
    paidBetaHtmlPath: path.resolve(options.paidBetaHtmlPath || path.join(releaseRoot, `${appName}-paid-beta-readiness.html`)),
    ownerActionJsonPath: path.resolve(options.ownerActionJsonPath || path.join(releaseRoot, `${appName}-commercial-owner-action-packet.json`)),
    ownerActionMarkdownPath: path.resolve(options.ownerActionMarkdownPath || path.join(releaseRoot, `${appName}-commercial-owner-action-packet.md`)),
    evidenceKitDir: path.resolve(options.evidenceKitDir || path.join(releaseRoot, `${appName}-commercial-evidence-kit`)),
    cleanInstallTesterPacketDir: path.resolve(options.cleanInstallTesterPacketDir || path.join(releaseRoot, `${appName}-clean-install-tester-packet`)),
    googleOAuthJsonPath: path.resolve(options.googleOAuthJsonPath || path.join(releaseRoot, `${appName}-google-oauth-readiness.json`)),
    thirdPartyJsonPath: path.resolve(options.thirdPartyJsonPath || path.join(releaseRoot, `${appName}-third-party-readiness.json`)),
    blockerSyncJsonPath: path.resolve(options.blockerSyncJsonPath || path.join(releaseRoot, `${appName}-commercial-blockers-sync.json`)),
    packagedOutputDir: path.resolve(options.packagedOutputDir || path.join(releaseRoot, outputName)),
  };

  const [manifest, evidence, paidBeta, ownerAction, evidenceKit] = await Promise.all([
    readJson(paths.manifestPath, 'release manifest'),
    readJson(paths.evidenceJsonPath, 'alpha release evidence'),
    readJson(paths.paidBetaJsonPath, 'paid-beta readiness report'),
    readJson(paths.ownerActionJsonPath, 'commercial owner action packet'),
    readJson(path.join(paths.evidenceKitDir, 'commercial-evidence-kit.json'), 'commercial evidence kit manifest'),
  ]);

  const blockers = firstNonEmptyArray([
    paidBeta.blockers,
    ownerAction.blockers,
    evidenceKit.blockers,
    manifest.commercialBlockers,
  ]);
  const ready = paidBeta.ready === true
    && ownerAction.ready === true
    && evidenceKit.ready === true
    && evidence.readiness?.paidBetaReady === true
    && !blockers.length;
  const manifestDeclaresDmg = Boolean(manifest.dmg?.fileName);

  const entries = [
    ...(options.includeArtifact === false ? [] : [
      ...(manifestDeclaresDmg ? [{
        id: 'app_dmg',
        kind: 'file',
        source: paths.dmgPath,
        target: `artifact/${path.basename(paths.dmgPath)}`,
        required: true,
        description: 'Primary direct-download Mac DMG for user install.',
      }, {
        id: 'dmg_sha256',
        kind: 'file',
        source: paths.dmgChecksumPath,
        target: `artifact/${path.basename(paths.dmgChecksumPath)}`,
        required: true,
        description: 'Primary DMG checksum.',
      }] : []),
      {
      id: 'app_zip',
      kind: 'file',
      source: paths.artifactPath,
      target: `artifact/${path.basename(paths.artifactPath)}`,
      required: true,
      description: manifestDeclaresDmg
        ? 'Zip fallback and automated smoke-test artifact.'
        : 'Direct-download Mac app zip for clean-Mac testing.',
    }]),
    {
      id: 'sha256',
      kind: 'file',
      source: paths.checksumPath,
      target: `artifact/${path.basename(paths.checksumPath)}`,
      required: true,
      description: 'Artifact checksum.',
    },
    {
      id: 'release_manifest',
      kind: 'file',
      source: paths.manifestPath,
      target: `release-evidence/${path.basename(paths.manifestPath)}`,
      required: true,
      description: 'Release manifest.',
    },
    {
      id: 'alpha_evidence_json',
      kind: 'file',
      source: paths.evidenceJsonPath,
      target: `release-evidence/${path.basename(paths.evidenceJsonPath)}`,
      required: true,
      description: 'Machine-readable alpha release evidence.',
    },
    {
      id: 'alpha_evidence_markdown',
      kind: 'file',
      source: paths.evidenceMarkdownPath,
      target: `release-evidence/${path.basename(paths.evidenceMarkdownPath)}`,
      required: true,
      description: 'Human-readable alpha release evidence.',
    },
    {
      id: 'paid_beta_json',
      kind: 'file',
      source: paths.paidBetaJsonPath,
      target: `release-evidence/${path.basename(paths.paidBetaJsonPath)}`,
      required: true,
      description: 'Machine-readable paid-beta readiness report.',
    },
    {
      id: 'paid_beta_markdown',
      kind: 'file',
      source: paths.paidBetaMarkdownPath,
      target: `release-evidence/${path.basename(paths.paidBetaMarkdownPath)}`,
      required: true,
      description: 'Human-readable paid-beta readiness report.',
    },
    {
      id: 'paid_beta_html',
      kind: 'file',
      source: paths.paidBetaHtmlPath,
      target: `release-evidence/${path.basename(paths.paidBetaHtmlPath)}`,
      required: true,
      description: 'Browser-first paid-beta readiness report.',
    },
    {
      id: 'owner_action_json',
      kind: 'file',
      source: paths.ownerActionJsonPath,
      target: `owner-actions/${path.basename(paths.ownerActionJsonPath)}`,
      required: true,
      description: 'Machine-readable owner-action packet.',
    },
    {
      id: 'owner_action_markdown',
      kind: 'file',
      source: paths.ownerActionMarkdownPath,
      target: `owner-actions/${path.basename(paths.ownerActionMarkdownPath)}`,
      required: true,
      description: 'Human-readable owner-action packet.',
    },
    {
      id: 'commercial_evidence_kit',
      kind: 'directory',
      source: paths.evidenceKitDir,
      target: `owner-actions/${path.basename(paths.evidenceKitDir)}`,
      required: true,
      description: 'Owner/tester evidence forms.',
    },
    {
      id: 'clean_install_tester_packet',
      kind: 'directory',
      source: paths.cleanInstallTesterPacketDir,
      target: `tester-packet/${path.basename(paths.cleanInstallTesterPacketDir)}`,
      required: false,
      description: 'Focused clean-install tester packet for nontechnical Mac testers.',
    },
    {
      id: 'google_oauth_readiness',
      kind: 'file',
      source: paths.googleOAuthJsonPath,
      target: `release-evidence/${path.basename(paths.googleOAuthJsonPath)}`,
      required: true,
      description: 'Google OAuth production readiness report.',
    },
    {
      id: 'third_party_readiness',
      kind: 'file',
      source: paths.thirdPartyJsonPath,
      target: `release-evidence/${path.basename(paths.thirdPartyJsonPath)}`,
      required: true,
      description: 'Third-party commercial readiness report.',
    },
    {
      id: 'commercial_blocker_sync',
      kind: 'file',
      source: paths.blockerSyncJsonPath,
      target: `release-evidence/${path.basename(paths.blockerSyncJsonPath)}`,
      required: true,
      description: 'Release manifest blocker sync report.',
    },
    ...packagedUserDocEntries(paths.packagedOutputDir),
  ];

  return {
    schema: 'jasper.commercialHandoffBundle.v1',
    generatedAt: new Date().toISOString(),
    ready,
    artifact: {
      fileName: manifest.zip?.fileName || evidence.artifact?.fileName || paidBeta.artifact?.fileName || '',
      sha256: manifest.zip?.sha256 || evidence.artifact?.sha256 || paidBeta.artifact?.sha256 || '',
      dmgFileName: manifest.dmg?.fileName || evidence.artifact?.dmg?.fileName || '',
      dmgSha256: manifest.dmg?.sha256 || evidence.artifact?.dmg?.sha256 || '',
      primaryDirectDownload: manifest.dmg?.fileName ? 'dmg' : 'zip',
      sourceCommit: manifest.source?.gitCommit || evidence.source?.gitCommit || paidBeta.source?.gitCommit || '',
      sourceBranch: manifest.source?.gitBranch || evidence.source?.gitBranch || paidBeta.source?.gitBranch || '',
    },
    blockers,
    readiness: {
      controlledAlphaAutomatedReady: evidence.readiness?.controlledAlphaAutomatedReady === true,
      wideningAlphaReady: evidence.readiness?.wideningAlphaReady === true,
      paidBetaReady: paidBeta.ready === true,
    },
    ownerBrief: ownerAction.ownerBrief || null,
    recommendedOrder: ownerAction.recommendedOrder || [],
    paths,
    entries,
  };
}

export async function writeCommercialHandoffBundle(bundle, options = {}) {
  const outDir = path.resolve(options.outDir || bundle.paths.outDir);
  if (isParentOrSame(outDir, bundle.paths.evidenceKitDir)) {
    throw new Error(`Handoff output directory cannot contain the evidence kit source: ${outDir}`);
  }
  if (isParentOrSame(outDir, bundle.paths.cleanInstallTesterPacketDir)) {
    throw new Error(`Handoff output directory cannot contain the clean-install tester packet source: ${outDir}`);
  }
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  await fs.writeFile(path.join(outDir, 'START-HERE.html'), commercialHandoffStartHereHtml(bundle), 'utf8');
  await fs.writeFile(path.join(outDir, 'README-FIRST.md'), commercialHandoffReadme(bundle), 'utf8');

  const copied = [];
  for (const entry of bundle.entries) {
    const sourceExists = await exists(entry.source);
    if (!sourceExists) {
      if (entry.required) throw new Error(`Missing required handoff input for ${entry.id}: ${entry.source}`);
      continue;
    }

    const target = safeJoin(outDir, entry.target);
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (entry.kind === 'directory') {
      await fs.cp(entry.source, target, { recursive: true });
    } else {
      await fs.copyFile(entry.source, target);
    }
    copied.push({ ...entry, copiedTo: target });
  }

  const files = await Promise.all((await listFiles(outDir))
    .filter(filePath => path.basename(filePath) !== 'commercial-handoff-manifest.json')
    .map(async filePath => {
      const stat = await fs.stat(filePath);
      return {
        relativePath: path.relative(outDir, filePath).split(path.sep).join('/'),
        sizeBytes: stat.size,
        sha256: await sha256File(filePath),
      };
    }));

  const manifest = {
    schema: bundle.schema,
    generatedAt: bundle.generatedAt,
    ready: bundle.ready,
    artifact: bundle.artifact,
    blockers: bundle.blockers,
    readiness: bundle.readiness,
    startHere: 'START-HERE.html',
    ownerBrief: bundle.ownerBrief,
    recommendedOrder: bundle.recommendedOrder,
    outputDir: outDir,
    copiedEntryCount: copied.length,
    fileCount: files.length,
    files,
  };
  const manifestPath = path.join(outDir, 'commercial-handoff-manifest.json');
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}${os.EOL}`, 'utf8');
  return { outDir, manifestPath, fileCount: files.length, copiedEntryCount: copied.length };
}

function packagedUserDocEntries(packagedOutputDir) {
  return [
    'Jasper Alpha Install Notes.txt',
    'Jasper Alpha Setup Guide.txt',
    'Jasper Alpha Clean Install Checklist.txt',
    'Jasper Alpha Dependency Inventory.json',
    'Jasper Alpha Dependency Notices.txt',
  ].map(fileName => ({
    id: `user_doc_${fileName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`,
    kind: 'file',
    source: path.join(packagedOutputDir, fileName),
    target: `user-docs/${fileName}`,
    required: true,
    description: `Bundled user document: ${fileName}`,
  }));
}

function commercialHandoffReadme(bundle) {
  return [
    '# Jasper Commercial Handoff Bundle',
    '',
    `Generated: ${bundle.generatedAt}`,
    `Ready for paid beta: ${bundle.ready ? 'YES' : 'NO'}`,
    `Artifact: ${bundle.artifact.fileName || 'unknown'}`,
    `SHA-256: ${bundle.artifact.sha256 || 'unknown'}`,
    ...(bundle.artifact.dmgFileName
      ? [
          `Primary DMG: ${bundle.artifact.dmgFileName}`,
          `DMG SHA-256: ${bundle.artifact.dmgSha256 || 'unknown'}`,
        ]
      : []),
    `Source: ${bundle.artifact.sourceBranch || 'unknown'} ${bundle.artifact.sourceCommit || ''}`.trim(),
    '',
    '## What This Folder Is',
    '',
    'This is the release handoff folder for the current Jasper Alpha artifact.',
    'Open `START-HERE.html` first. It gives the release owner one browser page with the current blocker list, owner routes, evidence forms, and privacy rules.',
    'It keeps the app DMG/zip, checksums, user setup docs, release evidence, owner-action packet, and owner/tester evidence forms together so testers and account owners do not need to inspect the source repository.',
    '',
    '## Current Commercial Status',
    '',
    `- Controlled alpha automated ready: ${bundle.readiness.controlledAlphaAutomatedReady ? 'YES' : 'NO'}`,
    `- Widening alpha ready: ${bundle.readiness.wideningAlphaReady ? 'YES' : 'NO'}`,
    `- Paid beta ready: ${bundle.readiness.paidBetaReady ? 'YES' : 'NO'}`,
    '',
    '## Remaining Blockers',
    '',
    ...(bundle.blockers.length ? bundle.blockers.map(blocker => `- ${blocker}`) : ['- None']),
    '',
    '## Folder Map',
    '',
    '- `artifact/`: primary app DMG when available, zip fallback, and checksums for clean-Mac testing.',
    '- `user-docs/`: install notes, setup guide, clean-install checklist, and dependency notices bundled with the app.',
    '- `release-evidence/`: release manifest, evidence reports, paid-beta readiness report, browser readiness page, Google OAuth report, third-party readiness report, and blocker sync report.',
    '- `owner-actions/`: owner-action packet and evidence forms for clean-Mac testing, Apple signing/notarization, Google OAuth, third-party readiness, and final preflight.',
    '- `tester-packet/`: focused clean-install tester packet, when generated, with only app artifacts, setup docs, checklist, hashes, and return instructions.',
    '- Direct-download site archive: generated next to this handoff archive as `Jasper Alpha-direct-download-site.zip`, not inside this folder, so the app artifacts are not duplicated.',
    '',
    '## What To Send',
    '',
    '- Release tester: send `tester-packet/Jasper Alpha-clean-install-tester-packet/` when present. If it is missing, run `npm run release:clean-install:packet` and send that generated folder instead of the broader owner-action materials.',
    '- Apple Developer account owner: send `owner-actions/Jasper Alpha-commercial-evidence-kit/02-apple-signing-notarization-evidence.md`.',
    '- Jasper web host owner: send the separately generated `Jasper Alpha-direct-download-site.zip`, `Jasper Alpha-direct-download-site.sha256`, and `Jasper Alpha-direct-download-site.archive.json` from the release root. Tell them to open `HOSTING-START-HERE.html` after extracting the site archive. If you received only `Jasper Alpha-commercial-handoff.zip`, ask the release engineer for the direct-download site archive generated next to it.',
    '- Google Cloud/OAuth owner: send `owner-actions/Jasper Alpha-commercial-evidence-kit/03-google-oauth-production-evidence.md`.',
    '- Release engineer: verify `owner-actions/Jasper Alpha-commercial-evidence-kit/05-mapbox-commercial-review-evidence.md` records Mapbox as not shipped, or route it to legal only if Mapbox is reintroduced.',
    '- Release engineer: keep the full folder and run the final preflight only after evidence comes back.',
    '',
    '## Do Not Include Secrets',
    '',
    'Do not add Apple passwords, certificate private material, Google OAuth client secrets, refresh tokens, provider API keys, third-party secret tokens, Gmail content, screenshots with private data, or local user data to this folder.',
    '',
    '## Final Validation',
    '',
    'After owner evidence is returned and copied into the tracked compliance files, run:',
    '',
    '```bash',
    'npm run release:clean-install:check -- --checklist=/path/to/completed-clean-install-checklist.txt',
    'npm run release:alpha:mac:full -- --clean-install-checklist=/path/to/completed-clean-install-checklist.txt',
    'npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: Jasper Team (TEAMID)" --notary-profile=jasper-notary',
    'npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/',
    'npm run release:google-oauth:check',
    'npm run release:third-party:check',
    'npm run release:commercial-blockers:sync',
    'npm run release:paid-beta:preflight',
    '```',
    '',
  ].join(os.EOL);
}

function commercialHandoffStartHereHtml(bundle) {
  const sourceCommit = bundle.artifact.sourceCommit
    ? String(bundle.artifact.sourceCommit).slice(0, 7)
    : '';
  const sourceLabel = [bundle.artifact.sourceBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const nextActions = Array.isArray(bundle.ownerBrief?.nextActions) ? bundle.ownerBrief.nextActions : [];
  const blockers = Array.isArray(bundle.blockers) ? bundle.blockers : [];
  const primaryArtifactName = bundle.artifact.dmgFileName || bundle.artifact.fileName || 'Jasper Alpha artifact';
  const primaryArtifactSha = bundle.artifact.dmgSha256 || bundle.artifact.sha256 || 'unknown';
  const primaryArtifactHref = bundle.artifact.dmgFileName
    ? `artifact/${bundle.artifact.dmgFileName}`
    : `artifact/${bundle.artifact.fileName || ''}`;
  const links = [
    startHereLink({
      href: primaryArtifactHref,
      label: `Primary download: ${primaryArtifactName}`,
      description: 'Current Mac artifact under commercial review.',
      primary: true,
    }),
    startHereLink({
      href: 'owner-actions/Jasper Alpha-commercial-owner-action-packet.md',
      label: 'Owner action packet',
      description: 'Plain-language handoff for release owner, tester, Apple, web host, and Google OAuth owners.',
    }),
    startHereLink({
      href: 'owner-actions/Jasper Alpha-commercial-evidence-kit/00-owner-request-messages.md',
      label: 'Copy-ready owner messages',
      description: 'Messages to send without exposing the source repo, secrets, or private local data.',
    }),
    startHereLink({
      href: 'tester-packet/Jasper Alpha-clean-install-tester-packet/START-HERE.html',
      label: 'Clean-install tester start page',
      description: 'Send the tester packet, not this whole folder, to normal Mac testers.',
    }),
    startHereLink({
      href: 'owner-actions/Jasper Alpha-commercial-evidence-kit/02-apple-signing-start-here.html',
      label: 'Apple signing start page',
      description: 'Browser route for Developer ID, notarization, safe proof, and validation commands.',
    }),
    startHereLink({
      href: 'owner-actions/Jasper Alpha-commercial-evidence-kit/04-direct-download-hosting-evidence.md',
      label: 'Hosting evidence',
      description: 'Direct-download site publication and hosted SHA-256 verification evidence form.',
    }),
    startHereLink({
      href: 'owner-actions/Jasper Alpha-commercial-evidence-kit/03-google-oauth-start-here.html',
      label: 'Google OAuth start page',
      description: 'Browser route for production OAuth setup, policy URLs, Gmail scopes, and real redirect proof.',
    }),
    startHereLink({
      href: 'release-evidence/Jasper Alpha-paid-beta-readiness.html',
      label: 'Paid-beta readiness page',
      description: 'Browser-readable pass/fail state, owner proof, and verification commands for every paid-beta gate.',
    }),
  ];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Start Here - Jasper Commercial Handoff</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #111827;
      --muted: #52637a;
      --line: #d9e2ef;
      --panel: #ffffff;
      --page: #edf3fa;
      --blue: #2457d6;
      --blue-dark: #173fa6;
      --green: #087f5b;
      --green-bg: #e9f9f0;
      --red: #b42318;
      --red-bg: #fff1f0;
      --amber: #9a5b00;
      --amber-bg: #fff6df;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: var(--ink);
      background: linear-gradient(180deg, #f6f9fd 0%, var(--page) 100%);
      line-height: 1.5;
    }
    main {
      width: min(1080px, calc(100% - 24px));
      margin: 0 auto;
      padding: 32px 0;
    }
    .shell {
      overflow: hidden;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--panel);
      box-shadow: 0 18px 42px rgba(28, 48, 74, 0.10);
    }
    header, section, footer {
      padding: 26px 30px;
      border-bottom: 1px solid var(--line);
    }
    footer { border-bottom: 0; color: var(--muted); }
    .eyebrow {
      margin: 0 0 8px;
      color: var(--blue);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
    }
    h1 {
      margin: 0;
      font-size: clamp(32px, 6vw, 52px);
      line-height: 1;
      letter-spacing: 0;
    }
    h2 { margin: 0 0 12px; font-size: 20px; letter-spacing: 0; }
    h3 { margin: 0; font-size: 16px; letter-spacing: 0; }
    p { margin: 0; color: var(--muted); }
    p + p { margin-top: 10px; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      overflow-wrap: anywhere;
    }
    .summary { max-width: 780px; margin-top: 16px; font-size: 17px; }
    .meta, .status-grid {
      display: grid;
      gap: 10px;
      margin-top: 18px;
    }
    .meta { color: var(--muted); font-size: 14px; }
    .status-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .status {
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 14px;
      background: #f8fbff;
    }
    .status-label {
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .status-value {
      display: block;
      margin-top: 5px;
      font-size: 20px;
      font-weight: 900;
    }
    .yes { color: var(--green); }
    .no { color: var(--red); }
    .link-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    .link-card {
      display: grid;
      gap: 6px;
      min-height: 112px;
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 16px;
      color: var(--muted);
      background: #f8fbff;
      text-decoration: none;
    }
    .link-card:hover {
      border-color: #9ab4dc;
      color: var(--ink);
    }
    .link-card.primary {
      border-color: #8fb0ff;
      background: #eef4ff;
    }
    .link-label {
      color: var(--blue-dark);
      font-size: 15px;
      font-weight: 800;
    }
    .blockers, .actions {
      display: grid;
      gap: 10px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .blockers li, .action {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 14px 16px;
    }
    .action {
      display: grid;
      gap: 8px;
    }
    .action-meta {
      color: var(--muted);
      font-size: 14px;
    }
    .action ul {
      margin: 0;
      padding-left: 20px;
      color: var(--muted);
    }
    .action li + li { margin-top: 4px; }
    .warning {
      border: 1px solid #ffd98a;
      border-radius: 8px;
      background: var(--amber-bg);
      color: var(--amber);
      padding: 14px 16px;
      font-weight: 700;
    }
    @media (max-width: 800px) {
      main { width: min(100% - 16px, 800px); padding: 16px 0; }
      header, section, footer { padding: 20px; }
      .status-grid, .link-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Jasper commercial handoff</p>
        <h1>Start Here</h1>
        <p class="summary">${escapeHtml(bundle.ownerBrief?.summary || 'Use this folder to route the remaining commercial-readiness evidence before paid beta.')}</p>
        <div class="meta">
          <div>Distribution model: ${escapeHtml(bundle.ownerBrief?.distributionModel || 'Direct-download Mac app with local runtime and connected cloud services.')}</div>
          <div>Primary artifact: <code>${escapeHtml(primaryArtifactName)}</code></div>
          <div>Primary SHA-256: <code>${escapeHtml(primaryArtifactSha)}</code></div>
          <div>Source: <code>${escapeHtml(sourceLabel)}</code></div>
        </div>
        <div class="status-grid" aria-label="Commercial status">
          ${statusTile('Controlled alpha', bundle.readiness.controlledAlphaAutomatedReady)}
          ${statusTile('Widening alpha', bundle.readiness.wideningAlphaReady)}
          ${statusTile('Paid beta', bundle.readiness.paidBetaReady)}
        </div>
      </header>
      <section>
        <h2>Open These Files</h2>
        <div class="link-grid">
          ${links.join(os.EOL)}
        </div>
      </section>
      <section>
        <h2>Remaining Blockers</h2>
        <ul class="blockers">
          ${(blockers.length ? blockers : ['None']).map(blocker => `<li>${escapeHtml(blocker)}</li>`).join(os.EOL)}
        </ul>
      </section>
      <section>
        <h2>Do These Next</h2>
        ${nextActions.length ? `<div class="actions">${nextActions.map((action, index) => ownerActionCard(action, index)).join(os.EOL)}</div>` : '<p>All owner actions are ready. Run the final paid-beta preflight before sharing with users.</p>'}
      </section>
      <section>
        <h2>Privacy Rules</h2>
        <div class="warning">Do not add Apple passwords, certificate private material, OAuth client secrets, authorization codes, refresh tokens, provider API keys, Gmail content, screenshots with private data, local memory files, or personal files to this folder.</div>
      </section>
      <footer>
        This page is local to the commercial handoff folder. Opening it does not upload files or contact Jasper.
      </footer>
    </article>
  </main>
</body>
</html>
`;
}

function statusTile(label, passed) {
  return [
    '<div class="status">',
    `  <span class="status-label">${escapeHtml(label)}</span>`,
    `  <strong class="status-value ${passed ? 'yes' : 'no'}">${passed ? 'YES' : 'NO'}</strong>`,
    '</div>',
  ].join(os.EOL);
}

function ownerActionCard(action, index) {
  return [
    '<article class="action">',
    `  <h3>${index + 1}. ${escapeHtml(action.title || action.id || 'Owner action')}</h3>`,
    `  <div class="action-meta">Send to: ${escapeHtml(action.audience || 'Release owner')}</div>`,
    `  <p>${escapeHtml(action.plainRequest || 'Complete the requested evidence and return it to the release engineer.')}</p>`,
    ...(action.send?.length ? [
      '  <div class="action-meta">Send files:</div>',
      '  <ul>',
      ...action.send.map(item => `    <li>${escapeHtml(item)}</li>`),
      '  </ul>',
    ] : []),
    ...(action.askFor?.length ? [
      '  <div class="action-meta">Ask them to return:</div>',
      '  <ul>',
      ...action.askFor.map(item => `    <li>${escapeHtml(item)}</li>`),
      '  </ul>',
    ] : []),
    '</article>',
  ].join(os.EOL);
}

function hrefFor(relativePath) {
  return String(relativePath || '')
    .split('/')
    .map(part => encodeURIComponent(part))
    .join('/');
}

function startHereLink({ href, label, description, primary = false }) {
  return [
    `<a class="link-card${primary ? ' primary' : ''}" href="${hrefFor(href)}">`,
    `  <span class="link-label">${escapeHtml(label)}</span>`,
    `  <span>${escapeHtml(description)}</span>`,
    '</a>',
  ].join(os.EOL);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function firstNonEmptyArray(arrays) {
  for (const value of arrays) {
    if (Array.isArray(value) && value.length) return value;
  }
  return [];
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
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

async function listFiles(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(entryPath));
    if (entry.isFile()) files.push(entryPath);
  }
  return files;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function safeJoin(root, relativePath) {
  const target = path.resolve(root, relativePath);
  if (!isParentOrSame(root, target)) {
    throw new Error(`Refusing to write outside handoff output directory: ${relativePath}`);
  }
  return target;
}

function isParentOrSame(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function main() {
  const options = parseCommercialHandoffBundleArgs(process.argv.slice(2));
  const bundle = await buildCommercialHandoffBundle(options);
  if (options.requireReady && !bundle.ready) {
    console.error(JSON.stringify({
      ok: false,
      ready: false,
      blockers: bundle.blockers,
      message: 'Commercial handoff bundle is not paid-beta ready.',
    }, null, 2));
    process.exit(1);
  }
  const output = await writeCommercialHandoffBundle(bundle, options);
  console.log(JSON.stringify({
    ok: true,
    ready: bundle.ready,
    blockerCount: bundle.blockers.length,
    blockers: bundle.blockers,
    output,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
