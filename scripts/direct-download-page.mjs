import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildFreeBetaPolicyDraft } from './free-beta-policy.mjs';
import { renderPolicyHtml } from './policy-html.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';
const iconSourcePath = path.join(projectRoot, 'public', 'jasper-pwa-icon.svg');
const policyPages = {
  privacy: {
    fileName: 'privacy.html',
    label: 'Privacy',
    title: 'Jasper Alpha Privacy Notice',
  },
  terms: {
    fileName: 'terms.html',
    label: 'Terms',
    title: 'Jasper Alpha Terms',
  },
  gmailDataUse: {
    fileName: 'gmail-data-use.html',
    label: 'Gmail Data Use',
    title: 'Jasper Alpha Gmail Data Use',
  },
};

export function parseDirectDownloadPageArgs(argv = []) {
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const arch = values.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = `${appName}-darwin-${arch}`;
  const resolvedReleaseRoot = path.resolve(values.get('--release-root') || releaseRoot);
  return {
    policyOnly: argv.includes('--policy-only'),
    allowBlocked: argv.includes('--allow-blocked'),
    ownerConfigPath: values.get('--owner-config') ? path.resolve(values.get('--owner-config')) : '',
    arch,
    releaseRoot: resolvedReleaseRoot,
    outDir: path.resolve(values.get('--out-dir') || path.join(resolvedReleaseRoot, argv.includes('--policy-only') ? 'Jasper-policy-draft' : `${appName}-download-page`)),
    downloadBaseUrl: values.get('--download-base-url') || '..',
    manifestPath: path.resolve(values.get('--manifest') || path.join(resolvedReleaseRoot, `${outputName}.manifest.json`)),
    evidencePath: path.resolve(values.get('--evidence') || path.join(resolvedReleaseRoot, `${outputName}.evidence.json`)),
    paidBetaPath: path.resolve(values.get('--paid-beta') || path.join(resolvedReleaseRoot, `${appName}-paid-beta-readiness.json`)),
    handoffArchivePath: path.resolve(values.get('--handoff-archive') || path.join(resolvedReleaseRoot, `${appName}-commercial-handoff.archive.json`)),
    iconPath: path.resolve(values.get('--icon') || iconSourcePath),
  };
}

export async function buildDirectDownloadPage(options = {}) {
  if (options.policyOnly) {
    const ownerConfig = options.ownerConfigPath
      ? await readJson(options.ownerConfigPath, 'public policy owner configuration')
      : {};
    return {
      ...buildFreeBetaPolicyDraft(ownerConfig),
      paths: {
        outDir: path.resolve(options.outDir || path.join(options.releaseRoot || releaseRoot, 'Jasper-policy-draft')),
        iconPath: path.resolve(options.iconPath || iconSourcePath),
      },
    };
  }
  const arch = options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const resolvedReleaseRoot = path.resolve(options.releaseRoot || releaseRoot);
  const outputName = `${appName}-darwin-${arch}`;
  const paths = {
    releaseRoot: resolvedReleaseRoot,
    outDir: path.resolve(options.outDir || path.join(resolvedReleaseRoot, `${appName}-download-page`)),
    manifestPath: path.resolve(options.manifestPath || path.join(resolvedReleaseRoot, `${outputName}.manifest.json`)),
    evidencePath: path.resolve(options.evidencePath || path.join(resolvedReleaseRoot, `${outputName}.evidence.json`)),
    paidBetaPath: path.resolve(options.paidBetaPath || path.join(resolvedReleaseRoot, `${appName}-paid-beta-readiness.json`)),
    handoffArchivePath: path.resolve(options.handoffArchivePath || path.join(resolvedReleaseRoot, `${appName}-commercial-handoff.archive.json`)),
    iconPath: path.resolve(options.iconPath || iconSourcePath),
  };

  const [manifest, evidence, paidBeta, handoffArchive] = await Promise.all([
    readJson(paths.manifestPath, 'release manifest'),
    readJson(paths.evidencePath, 'alpha release evidence').catch(() => ({})),
    readJson(paths.paidBetaPath, 'paid-beta readiness report').catch(() => ({})),
    readJson(paths.handoffArchivePath, 'commercial handoff archive report').catch(() => ({})),
  ]);

  const zipFileName = manifest.zip?.fileName || `${outputName}.zip`;
  const zipSha256 = manifest.zip?.sha256 || evidence.artifact?.sha256 || '';
  const zipSizeBytes = manifest.zip?.sizeBytes || 0;
  const zipArtifact = {
    kind: 'zip',
    label: 'Download Mac Zip',
    fileName: zipFileName,
    href: joinHref(normalizeDownloadBaseUrl(options.downloadBaseUrl || '..'), zipFileName),
    checksumHref: joinHref(normalizeDownloadBaseUrl(options.downloadBaseUrl || '..'), `${outputName}.sha256`),
    evidenceHref: joinHref(normalizeDownloadBaseUrl(options.downloadBaseUrl || '..'), `${outputName}.evidence.md`),
    sizeBytes: zipSizeBytes,
    sha256: zipSha256,
  };
  const dmgArtifact = manifest.dmg?.fileName
    ? {
        kind: 'dmg',
        label: 'Download Mac DMG',
        fileName: manifest.dmg.fileName,
        href: joinHref(normalizeDownloadBaseUrl(options.downloadBaseUrl || '..'), manifest.dmg.fileName),
        checksumHref: joinHref(
          normalizeDownloadBaseUrl(options.downloadBaseUrl || '..'),
          manifest.dmg.checksumFileName || `${outputName}.dmg.sha256`,
        ),
        evidenceHref: zipArtifact.evidenceHref,
        sizeBytes: manifest.dmg.sizeBytes || 0,
        sha256: manifest.dmg.sha256 || '',
      }
    : null;
  const blockers = firstNonEmptyArray([
    paidBeta.blockers,
    handoffArchive.blockers,
    manifest.commercialBlockers,
  ]);
  const controlledAlphaReady = evidence.readiness?.controlledAlphaAutomatedReady === true;
  const paidBetaReady = paidBeta.ready === true && blockers.length === 0;
  const primaryArtifact = dmgArtifact || zipArtifact;

  return {
    schema: 'jasper.directDownloadPage.v1',
    generatedAt: new Date().toISOString(),
    product: appName,
    arch,
    audience: paidBetaReady ? 'paid-beta' : 'controlled-alpha',
    ready: {
      controlledAlphaAutomatedReady: controlledAlphaReady,
      paidBetaReady,
    },
    artifact: primaryArtifact,
    fallbackArtifact: dmgArtifact ? zipArtifact : null,
    source: {
      gitCommit: manifest.source?.gitCommit || evidence.source?.gitCommit || '',
      gitBranch: manifest.source?.gitBranch || evidence.source?.gitBranch || '',
      dirty: manifest.source?.dirty ?? evidence.source?.dirty ?? null,
    },
    commercial: {
      ready: paidBetaReady,
      blockerCount: blockers.length,
      blockers,
      handoffArchiveFileName: handoffArchive.archive?.fileName || '',
      handoffArchiveSha256: handoffArchive.archive?.sha256 || '',
    },
    policyPages,
    paths,
  };
}

export async function writeDirectDownloadPage(page, options = {}) {
  const outDir = path.resolve(options.outDir || page.paths.outDir);
  if (page.policyOnly) return writePolicyDraft(page, outDir);
  // Policy evidence has its own lifecycle. Even a malformed or symlinked marker
  // must stop legacy cleanup; never delete policy output to create an app site.
  const policyMarker = await fs.lstat(path.join(outDir, 'policy-page-manifest.json'))
    .catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (policyMarker) throw new Error('Download output directory contains policy output; choose a separate directory for the artifact site.');
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  const iconTargetPath = path.join(outDir, 'jasper-pwa-icon.svg');
  if (await exists(page.paths.iconPath)) {
    await fs.copyFile(page.paths.iconPath, iconTargetPath);
  }
  const htmlPath = path.join(outDir, 'index.html');
  const privacyPath = path.join(outDir, page.policyPages.privacy.fileName);
  const termsPath = path.join(outDir, page.policyPages.terms.fileName);
  const gmailDataUsePath = path.join(outDir, page.policyPages.gmailDataUse.fileName);
  const manifestPath = path.join(outDir, 'download-page-manifest.json');
  await fs.writeFile(htmlPath, renderDownloadHtml(page, await exists(iconTargetPath)), 'utf8');
  await fs.writeFile(privacyPath, renderPrivacyHtml(page, await exists(iconTargetPath)), 'utf8');
  await fs.writeFile(termsPath, renderTermsHtml(page, await exists(iconTargetPath)), 'utf8');
  await fs.writeFile(gmailDataUsePath, renderGmailDataUseHtml(page, await exists(iconTargetPath)), 'utf8');
  await fs.writeFile(manifestPath, `${JSON.stringify({
    ...page,
    paths: {
      htmlPath: 'index.html',
      privacyPath: page.policyPages.privacy.fileName,
      termsPath: page.policyPages.terms.fileName,
      gmailDataUsePath: page.policyPages.gmailDataUse.fileName,
      manifestPath: 'download-page-manifest.json',
      iconPath: await exists(iconTargetPath) ? 'jasper-pwa-icon.svg' : '',
    },
  }, null, 2)}${os.EOL}`, 'utf8');
  return {
    outDir,
    htmlPath,
    privacyPath,
    termsPath,
    gmailDataUsePath,
    manifestPath,
    iconPath: await exists(iconTargetPath) ? iconTargetPath : '',
  };
}

async function writePolicyDraft(page, outDir) {
  // A draft must never overwrite an artifact download site or remove unrelated files.
  const directoryStat = await fs.lstat(outDir).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (directoryStat && !directoryStat.isDirectory()) throw new Error('Policy output must be a regular directory, not a symlink.');
  await fs.mkdir(outDir, { recursive: true });
  const priorEntries = await fs.readdir(outDir);
  const allowed = new Set(['policy-page-manifest.json', ...Object.values(page.policyPages).map(item => item.fileName)]);
  const unrelated = priorEntries.filter(name => !allowed.has(name));
  if (unrelated.length) {
    throw new Error(`Policy output directory contains unrelated files: ${unrelated.map(name => JSON.stringify(name)).join(', ')}. Move those files or choose an empty policy-only directory.`);
  }
  if (priorEntries.length && !priorEntries.includes('policy-page-manifest.json')) {
    throw new Error('Policy output directory is not a generated policy draft; choose an empty directory.');
  }
  // Only generated regular files may be replaced. Never follow a destination symlink.
  for (const name of priorEntries) {
    if (!(await fs.lstat(path.join(outDir, name))).isFile()) throw new Error('Policy output contains a non-regular file.');
  }
  if (priorEntries.length) {
    const previous = await readJson(path.join(outDir, 'policy-page-manifest.json'), 'previous policy manifest');
    if (previous.schema !== 'jasper.policyPages.v1' || previous.policyOnly !== true) throw new Error('Policy output is not a recognized generated policy draft.');
    if (previous.publication?.ownerReviewComplete === true) throw new Error('Policy output is already owner-approved; preserve it and choose a new empty directory for any regeneration.');
  }
  // Trusted input: buildFreeBetaPolicyDraft supplies the approval state. This
  // checks renderer/writer drift, not the reviewer's identity or legal approval.
  // Validate all rendered bytes before replacing any mutable draft output.
  const rendered = Object.entries(page.policyContent).map(([key, content]) => {
    const fileName = page.policyPages[key].fileName;
    const html = renderPolicyHtml(page, false, { ...content, key });
    const sha256 = createHash('sha256').update(html).digest('hex');
    const expected = page.publication.renderedFiles.filter(file => file.fileName === fileName);
    const hashKey = page.publication.ownerReviewComplete ? 'publicationSha256' : 'draftSha256';
    if (expected.length !== 1 || sha256 !== expected[0][hashKey]) {
      throw new Error(`Policy output hash mismatch for ${fileName}; regenerate and review the exact rendered content.`);
    }
    return { fileName, html, sha256 };
  });
  if (rendered.length !== page.publication.renderedFiles.length) throw new Error('Policy output file set differs from reviewed content.');
  for (const { fileName, html } of rendered) await fs.writeFile(path.join(outDir, fileName), html, 'utf8');
  const files = rendered.map(({ fileName, sha256 }) => ({ fileName, sha256 }));
  const { paths, policyContent, ...publicManifest } = page;
  const manifestPath = path.join(outDir, 'policy-page-manifest.json');
  await fs.writeFile(manifestPath, `${JSON.stringify({ ...publicManifest, files }, null, 2)}${os.EOL}`, 'utf8');
  return { outDir, htmlPath: path.join(outDir, 'index.html'), manifestPath, policyOnly: true };
}

function renderDownloadHtml(page, hasIcon) {
  const statusLabel = page.ready.paidBetaReady ? 'Paid Beta Ready' : 'Controlled Alpha';
  const statusCopy = page.ready.paidBetaReady
    ? 'Signed release evidence is ready for paid beta distribution.'
    : 'This build is for a small supported alpha audience and may show normal macOS security warnings.';
  const archLabel = page.arch === 'arm64' ? 'Apple Silicon' : 'Intel Mac';
  const packageLabel = page.artifact.kind === 'dmg' ? 'DMG' : 'zip';
  const fallbackButton = page.fallbackArtifact
    ? `<a class="button secondary" href="${escapeAttribute(page.fallbackArtifact.href)}" download>Zip Fallback</a>`
    : '';
  const blockers = page.commercial.blockers.length
    ? page.commercial.blockers.map(blocker => `<li>${escapeHtml(blocker)}</li>`).join('')
    : '<li>No commercial blockers recorded.</li>';
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(page.product)} Mac Download</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #101828;
      --muted: #52637a;
      --line: #d9e2ef;
      --panel: #ffffff;
      --page: #edf3fa;
      --blue: #2457d6;
      --blue-dark: #173b93;
      --teal: #087f8f;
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
      width: min(1120px, calc(100% - 32px));
      margin: 0 auto;
      padding: 40px 0;
    }
    .hero {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 360px;
      gap: 24px;
      align-items: stretch;
      min-height: 420px;
    }
    .intro, .panel {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 8px;
      box-shadow: 0 18px 42px rgba(28, 48, 74, 0.10);
    }
    .intro {
      padding: 32px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 14px;
      margin-bottom: 28px;
    }
    .brand img, .brand-mark {
      width: 48px;
      height: 48px;
      border-radius: 12px;
      border: 1px solid #c9dbf5;
      background: #e9f2ff;
      padding: 8px;
    }
    .brand-mark {
      display: grid;
      place-items: center;
      color: var(--blue);
      font-weight: 800;
      letter-spacing: 0.08em;
    }
    .eyebrow {
      color: var(--blue);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      margin: 0 0 8px;
    }
    h1 {
      font-size: clamp(40px, 7vw, 72px);
      line-height: 0.95;
      letter-spacing: 0;
      margin: 0;
    }
    .summary {
      max-width: 680px;
      margin: 20px 0 0;
      font-size: 18px;
      color: var(--muted);
    }
    .download-row {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 32px;
    }
    .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      min-height: 48px;
      padding: 0 18px;
      border-radius: 8px;
      text-decoration: none;
      font-weight: 800;
      border: 1px solid transparent;
    }
    .button.primary {
      background: var(--blue);
      color: white;
      box-shadow: 0 12px 24px rgba(36, 87, 214, 0.24);
    }
    .button.primary:hover { background: var(--blue-dark); }
    .button.secondary {
      color: var(--ink);
      border-color: var(--line);
      background: #f8fbff;
    }
    .panel {
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 18px;
    }
    .status {
      border: 1px solid ${page.ready.paidBetaReady ? '#8ed7c9' : '#ffd98a'};
      background: ${page.ready.paidBetaReady ? '#eafaf5' : 'var(--amber-bg)'};
      color: ${page.ready.paidBetaReady ? '#086854' : 'var(--amber)'};
      border-radius: 8px;
      padding: 12px 14px;
      font-weight: 800;
    }
    .status span {
      display: block;
      color: var(--muted);
      font-weight: 600;
      margin-top: 4px;
      font-size: 13px;
    }
    .meta {
      display: grid;
      gap: 12px;
    }
    .meta-row {
      border-top: 1px solid var(--line);
      padding-top: 12px;
    }
    .meta-label {
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      margin-bottom: 4px;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 13px;
      overflow-wrap: anywhere;
    }
    .sections {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 16px;
      margin-top: 24px;
    }
    section {
      background: rgba(255, 255, 255, 0.74);
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 20px;
    }
    h2 {
      font-size: 18px;
      margin: 0 0 10px;
      letter-spacing: 0;
    }
    ol, ul {
      padding-left: 20px;
      margin: 0;
      color: var(--muted);
    }
    li + li { margin-top: 6px; }
    .wide {
      grid-column: 1 / -1;
    }
    .run-model {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 14px;
    }
    .run-model-item {
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 16px;
      background: #f8fbff;
    }
    .run-model-label {
      color: var(--blue);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      margin-bottom: 6px;
    }
    .run-model-item p {
      margin: 0;
      color: var(--muted);
    }
    .policy-links {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      margin-top: 20px;
      color: var(--muted);
      font-size: 14px;
    }
    .policy-links a {
      color: var(--blue);
      font-weight: 800;
      text-decoration: none;
    }
    .policy-links a:hover {
      text-decoration: underline;
    }
    @media (max-width: 860px) {
      main { width: min(100% - 20px, 680px); padding: 20px 0; }
      .hero, .sections, .run-model { grid-template-columns: 1fr; }
      .intro, .panel, section { padding: 20px; }
      h1 { font-size: 42px; }
    }
  </style>
</head>
<body>
  <main>
    <div class="hero">
      <div class="intro">
        <div>
          <div class="brand">
            ${hasIcon ? '<img src="jasper-pwa-icon.svg" alt="" aria-hidden="true">' : '<div class="brand-mark" aria-hidden="true">J</div>'}
            <div>
              <p class="eyebrow">Local-first Mac assistant</p>
              <strong>${escapeHtml(page.product)}</strong>
            </div>
          </div>
          <h1>Download Jasper for Mac</h1>
          <p class="summary">Install the ${escapeHtml(archLabel)} alpha ${escapeHtml(packageLabel)}, approve macOS permissions only for the features you want, and connect your own AI/provider accounts inside Jasper.</p>
        </div>
        <div class="download-row">
          <a class="button primary" href="${escapeAttribute(page.artifact.href)}" download>${escapeHtml(page.artifact.label)}</a>
          ${fallbackButton}
          <a class="button secondary" href="${escapeAttribute(page.artifact.checksumHref)}">${page.artifact.kind === 'dmg' ? 'DMG Checksum' : 'Checksum'}</a>
          <a class="button secondary" href="${escapeAttribute(page.artifact.evidenceHref)}">Release Evidence</a>
        </div>
      </div>
      <aside class="panel">
        <div class="status">
          ${escapeHtml(statusLabel)}
          <span>${escapeHtml(statusCopy)}</span>
        </div>
        <div class="meta">
          <div class="meta-row">
            <div class="meta-label">Build</div>
            <div>${escapeHtml(archLabel)} · ${formatBytes(page.artifact.sizeBytes)}</div>
          </div>
          <div class="meta-row">
            <div class="meta-label">SHA-256</div>
            <code>${escapeHtml(page.artifact.sha256 || 'Not recorded')}</code>
          </div>
          <div class="meta-row">
            <div class="meta-label">Source</div>
            <code>${escapeHtml(page.source.gitBranch || 'unknown')} ${escapeHtml((page.source.gitCommit || '').slice(0, 12))}</code>
          </div>
          <div class="meta-row">
            <div class="meta-label">Generated</div>
            <div>${escapeHtml(page.generatedAt)}</div>
          </div>
        </div>
      </aside>
    </div>

    <div class="sections">
      <section class="wide">
        <h2>Where Jasper Runs</h2>
        <div class="run-model">
          <div class="run-model-item">
            <div class="run-model-label">Local app</div>
            <p>Jasper installs and runs on your Mac. The app window, bundled UI, local agent, setup state, logs, and local memories stay on that Mac unless you choose to export or reset them.</p>
          </div>
          <div class="run-model-item">
            <div class="run-model-label">Local agent</div>
            <p>The local agent binds to localhost, normally <code>127.0.0.1</code>. It is not a Jasper-hosted cloud agent and is not exposed as a public internet service.</p>
          </div>
          <div class="run-model-item">
            <div class="run-model-label">Connected clouds</div>
            <p>AI providers, Gmail, Wave, and similar services are contacted only after you connect that provider or use a feature that needs it. Their own account terms still apply.</p>
          </div>
        </div>
      </section>
      <section>
        <h2>Install</h2>
        <ol>
          <li>Download and open the Mac ${escapeHtml(packageLabel)}${page.fallbackArtifact ? ', or use the zip fallback for tester workflows' : ''}.</li>
          <li>Drag <strong>Jasper Alpha.app</strong> to Applications, or open it from the mounted package.</li>
          <li>If macOS blocks launch, right-click the app and choose Open.</li>
        </ol>
      </section>
      <section>
        <h2>Privacy</h2>
        <ul>
          <li>Jasper runs its app, UI, local agent, logs, and local data on this Mac.</li>
          <li>No API keys, OAuth tokens, local mail, or local memories are included in the download.</li>
          <li>Cloud providers are contacted only for features you connect and use.</li>
          <li><a href="./${escapeAttribute(page.policyPages.privacy.fileName)}">Read the privacy notice</a>.</li>
        </ul>
      </section>
      <section>
        <h2>Setup</h2>
        <ul>
          <li>The package includes install notes, setup guide, dependency notices, and a clean-install checklist.</li>
          <li>Provider access is configured after install from Jasper settings.</li>
          <li>Diagnostics are redacted before sharing with support.</li>
          <li><a href="./${escapeAttribute(page.policyPages.gmailDataUse.fileName)}">Review Gmail data use</a> before connecting Google.</li>
        </ul>
      </section>
      <section class="wide">
        <h2>Commercial Readiness</h2>
        <p>${page.ready.paidBetaReady ? 'This artifact has no recorded paid-beta blockers.' : 'This page is safe for controlled-alpha packaging review, but the artifact is not ready for paid beta or broad public launch yet.'}</p>
        <ul>${blockers}</ul>
      </section>
    </div>
    <footer class="policy-links" aria-label="Jasper policy pages">
      <span>Policy pages:</span>
      <a href="./${escapeAttribute(page.policyPages.privacy.fileName)}">${escapeHtml(page.policyPages.privacy.label)}</a>
      <a href="./${escapeAttribute(page.policyPages.terms.fileName)}">${escapeHtml(page.policyPages.terms.label)}</a>
      <a href="./${escapeAttribute(page.policyPages.gmailDataUse.fileName)}">${escapeHtml(page.policyPages.gmailDataUse.label)}</a>
    </footer>
  </main>
</body>
</html>
`;
}

function renderPrivacyHtml(page, hasIcon) {
  return renderPolicyHtml(page, hasIcon, {
    key: 'privacy',
    eyebrow: 'Local-first privacy',
    intro: 'Jasper Alpha is a direct-download Mac app. The app, local agent, local setup state, local logs, and local data run on your Mac. Jasper contacts cloud services only when you connect and use provider or account features.',
    sections: [
      {
        title: 'What Runs Locally',
        items: [
          'The Jasper app, bundled UI, local agent, local logs, provider credential store, Gmail token store, local memories, and uninstall/reset flow run on the user Mac.',
          'The local agent binds to localhost, normally 127.0.0.1, and is not a Jasper-hosted cloud service.',
          'The download package must not include developer API keys, OAuth tokens, mailbox data, local memory files, or private user files.',
        ],
      },
      {
        title: 'When Cloud Providers Are Used',
        items: [
          'OpenAI, Gemini, ElevenLabs, Codex, Claude, Gmail, Wave, and similar providers may receive the prompts, audio, images, email metadata, transcripts, or context needed for features you enable.',
          'Provider access is configured after install with your own supported account or API key route.',
          'External providers process data under their own terms and privacy policies in addition to Jasper settings.',
        ],
      },
      {
        title: 'Gmail And Google Account Data',
        items: [
          'Jasper requests Gmail access only when you connect Google from Jasper.',
          'Gmail access is used for user-requested features such as inbox digest, message lookup, labels or state changes, draft creation, and user-approved sending.',
          'Jasper does not sell Gmail data, use Gmail data for advertising, or transfer Gmail data except as needed to provide user-enabled Jasper features.',
        ],
      },
      {
        title: 'Diagnostics And Support',
        items: [
          'Diagnostics are intended to describe app setup, local-agent reachability, release version, and provider readiness without including secrets.',
          'Do not send API keys, OAuth tokens, refresh tokens, authorization codes, Gmail message bodies, screenshots with private account data, or local memory files in support evidence.',
          'Support evidence should use redacted screenshots, request IDs, status text, and artifact hashes where possible.',
        ],
      },
      {
        title: 'Deletion And Revocation',
        items: [
          'You can disconnect Gmail in Jasper and revoke Jasper access from your Google Account permissions page.',
          'You can reset or remove Jasper-owned local data from Jasper settings before deleting the app.',
          'Deleting the app does not automatically revoke access from third-party providers; revoke provider access in those provider account settings when needed.',
        ],
      },
    ],
  });
}

function renderTermsHtml(page, hasIcon) {
  return renderPolicyHtml(page, hasIcon, {
    key: 'terms',
    eyebrow: 'Direct-download alpha terms',
    intro: 'These terms describe the controlled-alpha direct-download version of Jasper Alpha. Jasper is not distributed through the Mac App Store at this stage, and normal users should not need Terminal, Node, or developer console setup to install it.',
    sections: [
      {
        title: 'Alpha Use',
        items: [
          'Jasper Alpha is provided for controlled-alpha evaluation and may change, fail, or be withdrawn before paid beta or public release.',
          'The app may show normal macOS security warnings until the release artifact is Developer ID signed and notarized.',
          'Use Jasper only with accounts, data, and workflows you are authorized to connect.',
        ],
      },
      {
        title: 'Your Accounts And Keys',
        items: [
          'Some AI provider routes use your own API key or supported account connection.',
          'Jasper Gmail should use the Jasper-owned public Google OAuth app and should not ask normal users to create Google Cloud projects, OAuth clients, client secrets, or redirect URIs.',
          'Do not share provider API keys, OAuth tokens, refresh tokens, authorization codes, or private account credentials in diagnostics or support messages.',
        ],
      },
      {
        title: 'Local And Cloud Features',
        items: [
          'Jasper runs locally on your Mac, but connected provider features may send necessary prompts, files, metadata, messages, audio, images, or task context to external services.',
          'External services are governed by their own account terms, rate limits, billing, and privacy policies.',
          'If a provider connection is missing or not ready, Jasper should show a setup-needed state rather than asking a normal user to perform developer setup.',
        ],
      },
      {
        title: 'Risky Capabilities',
        items: [
          'Desktop automation, Terminal actions, screen inspection, camera, microphone, and external writes should be controlled by explicit user approvals or settings toggles.',
          'Only enable risky capabilities when you understand the action and trust the workflow.',
          'Jasper should present clear setup, approval, and offboarding paths for local permissions.',
        ],
      },
      {
        title: 'Support And Limitations',
        items: [
          'Jasper Alpha is not a substitute for professional, legal, medical, financial, security, or compliance advice.',
          'Support may ask for redacted release evidence, version details, local-agent status, or setup diagnostics to reproduce an issue.',
          'The release owner must complete clean-Mac install evidence, Apple signing/notarization, and Google OAuth production verification before paid beta.',
        ],
      },
    ],
  });
}

function renderGmailDataUseHtml(page, hasIcon) {
  return renderPolicyHtml(page, hasIcon, {
    key: 'gmailDataUse',
    eyebrow: 'Google OAuth scope use',
    intro: 'Jasper connects to Gmail only after you start the Google connection flow from Jasper and approve access in Google. The production Google OAuth setup must use the Jasper-owned public Google OAuth app so normal users only approve access and do not register developer credentials.',
    sections: [
      {
        title: 'Requested Gmail Scopes',
        items: [
          'https://www.googleapis.com/auth/gmail.readonly for inbox digest, message lookup, thread context, and email summaries.',
          'https://www.googleapis.com/auth/gmail.modify for user-requested label, read/unread, archive, and message-state workflows.',
          'https://www.googleapis.com/auth/gmail.compose for creating and updating drafts before a user reviews them.',
          'https://www.googleapis.com/auth/gmail.send for user-requested or user-approved sending workflows.',
        ],
      },
      {
        title: 'How Jasper Uses Gmail Data',
        items: [
          'Jasper uses Gmail metadata and message content only for Gmail features you enable, such as inbox triage, summaries, drafts, follow-ups, task extraction, and sending actions you request or approve.',
          'Jasper should not send mail or modify mailbox state without a user-requested workflow and visible product control for the action.',
          'Jasper does not use Gmail data for advertising and does not sell Gmail data.',
        ],
      },
      {
        title: 'Storage And Processing',
        items: [
          'Google OAuth tokens are stored in Jasper-owned local token storage on the Mac and are not bundled in the app download.',
          'Gmail-derived working context may be stored locally when needed for enabled Jasper features, user memory, task state, or auditability.',
          'If you enable AI provider workflows, relevant Gmail context may be sent to the connected model provider to perform the feature you requested.',
        ],
      },
      {
        title: 'Diagnostics And Human Access',
        items: [
          'Diagnostics should not include Gmail message bodies, OAuth tokens, refresh tokens, authorization codes, mailbox screenshots, or private account data.',
          'If support needs proof, use redacted setup status, connector state, artifact hashes, and Google consent or verification status without exposing mailbox contents.',
          'Do not paste Gmail content into support evidence unless you intentionally choose to share that content for troubleshooting.',
        ],
      },
      {
        title: 'Disconnect, Revoke, Delete',
        items: [
          'Disconnect Gmail from Jasper settings to stop Jasper from using the local Gmail connection.',
          'Revoke Jasper access from your Google Account permissions page to invalidate Google-side access.',
          'Use Jasper settings to reset or remove Jasper-owned local data before deleting the app.',
        ],
      },
    ],
  });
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

function normalizeDownloadBaseUrl(value) {
  if (!value || value === '.') return '.';
  return value.replace(/\/+$/, '');
}

function joinHref(baseUrl, fileName) {
  const encodedFile = encodeURIComponent(fileName).replace(/%2F/g, '/');
  if (baseUrl === '.') return encodedFile;
  return `${baseUrl}/${encodedFile}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'size unknown';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatPolicyDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return new Date().toISOString().slice(0, 10);
  return date.toISOString().slice(0, 10);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttribute(value) {
  return escapeHtml(value);
}

async function main() {
  const options = parseDirectDownloadPageArgs(process.argv.slice(2));
  const page = await buildDirectDownloadPage(options);
  const output = await writeDirectDownloadPage(page, options);
  const blocked = page.policyOnly && !page.publication.ownerReviewComplete;
  console.log(JSON.stringify({
    ok: !blocked,
    ...(page.policyOnly ? { blocked } : {}),
    ready: page.ready,
    audience: page.audience,
    blockerCount: page.policyOnly ? page.publication.blockers.length : page.commercial.blockerCount,
    ...(page.policyOnly ? { publication: page.publication } : {}),
    output,
  }, null, 2));
  if (blocked && !options.allowBlocked) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
