import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';

export function parseDirectDownloadSiteBundleArgs(argv = []) {
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const arch = values.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const resolvedReleaseRoot = path.resolve(values.get('--release-root') || releaseRoot);
  const outputName = `${appName}-darwin-${arch}`;
  return {
    arch,
    releaseRoot: resolvedReleaseRoot,
    outDir: path.resolve(values.get('--out-dir') || path.join(resolvedReleaseRoot, `${appName}-direct-download-site`)),
    downloadPageDir: path.resolve(values.get('--download-page-dir') || path.join(resolvedReleaseRoot, `${appName}-download-page`)),
    manifestPath: path.resolve(values.get('--manifest') || path.join(resolvedReleaseRoot, `${outputName}.manifest.json`)),
    evidenceJsonPath: path.resolve(values.get('--evidence-json') || path.join(resolvedReleaseRoot, `${outputName}.evidence.json`)),
  };
}

export async function buildDirectDownloadSiteBundle(options = {}) {
  const releaseRootPath = path.resolve(options.releaseRoot || releaseRoot);
  const arch = options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outDir = path.resolve(options.outDir || path.join(releaseRootPath, `${appName}-direct-download-site`));
  const downloadPageDir = path.resolve(options.downloadPageDir || path.join(releaseRootPath, `${appName}-download-page`));
  const pageManifestPath = path.join(downloadPageDir, 'download-page-manifest.json');
  const releaseManifestPath = path.resolve(options.manifestPath || path.join(releaseRootPath, `${appName}-darwin-${arch}.manifest.json`));
  const evidenceJsonPath = path.resolve(options.evidenceJsonPath || path.join(releaseRootPath, `${appName}-darwin-${arch}.evidence.json`));

  const [pageManifest, releaseManifest, releaseEvidence] = await Promise.all([
    readJson(pageManifestPath, 'direct-download page manifest'),
    readJson(releaseManifestPath, 'release manifest'),
    readJson(evidenceJsonPath, 'alpha release evidence').catch(() => ({})),
  ]);

  const artifactEntries = artifactFileEntries(pageManifest, releaseRootPath);
  const entries = [
    {
      id: 'download_page',
      kind: 'directory',
      source: downloadPageDir,
      target: `${appName}-download-page`,
      required: true,
      description: 'Static download page, privacy page, terms page, Gmail data-use page, public manifest, and icon.',
    },
    ...artifactEntries,
    {
      id: 'release_manifest',
      kind: 'file',
      source: releaseManifestPath,
      target: path.basename(releaseManifestPath),
      required: true,
      description: 'Machine-readable release manifest for support and evidence.',
    },
    {
      id: 'release_evidence_json',
      kind: 'file',
      source: evidenceJsonPath,
      target: path.basename(evidenceJsonPath),
      required: true,
      description: 'Machine-readable release evidence for support and audit.',
    },
  ];

  return {
    schema: 'jasper.directDownloadSiteBundle.v1',
    generatedAt: new Date().toISOString(),
    product: appName,
    arch,
    ready: pageManifest.ready?.controlledAlphaAutomatedReady === true,
    source: pageManifest.source || releaseManifest.source || releaseEvidence.source || {},
    artifact: pageManifest.artifact || {},
    fallbackArtifact: pageManifest.fallbackArtifact || null,
    policyPages: pageManifest.policyPages || {},
    downloadPageBasePath: `${appName}-download-page/`,
    recommendedHostCheckCommand: `npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/${encodeURIComponent(`${appName}-download-page`)}/`,
    paths: {
      releaseRoot: releaseRootPath,
      outDir,
      downloadPageDir,
      pageManifestPath,
      releaseManifestPath,
      evidenceJsonPath,
    },
    entries,
  };
}

export async function writeDirectDownloadSiteBundle(bundle, options = {}) {
  const outDir = path.resolve(options.outDir || bundle.paths.outDir);
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });

  const copied = [];
  for (const entry of bundle.entries) {
    const sourceExists = await exists(entry.source);
    if (!sourceExists) {
      if (entry.required) throw new Error(`Missing required site bundle input for ${entry.id}: ${entry.source}`);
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

  await fs.writeFile(path.join(outDir, 'HOSTING.md'), renderHostingReadme(bundle), 'utf8');
  await fs.writeFile(path.join(outDir, 'HOSTING-START-HERE.html'), renderHostingStartHereHtml(bundle), 'utf8');
  const files = await fileInventory(outDir, ['direct-download-site-manifest.json']);
  const manifest = {
    schema: bundle.schema,
    generatedAt: bundle.generatedAt,
    product: bundle.product,
    arch: bundle.arch,
    ready: bundle.ready,
    source: bundle.source,
    artifact: bundle.artifact,
    fallbackArtifact: bundle.fallbackArtifact,
    policyPages: bundle.policyPages,
    downloadPageBasePath: bundle.downloadPageBasePath,
    recommendedHostCheckCommand: bundle.recommendedHostCheckCommand,
    copiedEntryCount: copied.length,
    fileCount: files.length,
    files,
  };
  const manifestPath = path.join(outDir, 'direct-download-site-manifest.json');
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}${os.EOL}`, 'utf8');
  return { outDir, manifestPath, fileCount: files.length, copiedEntryCount: copied.length };
}

function artifactFileEntries(pageManifest, releaseRootPath) {
  const entries = [];
  const seenTargets = new Set();
  for (const [prefix, artifact] of [
    ['primary', pageManifest.artifact],
    ['fallback', pageManifest.fallbackArtifact],
  ]) {
    if (!artifact?.fileName) continue;
    addFile(entries, seenTargets, {
      id: `${prefix}_artifact`,
      source: path.join(releaseRootPath, artifact.fileName),
      target: artifact.fileName,
      description: artifact.kind === 'dmg'
        ? 'Primary direct-download Mac DMG.'
        : 'Zip fallback and automated smoke-test artifact.',
    });
    for (const [suffix, href, description] of [
      ['checksum', artifact.checksumHref, `${artifact.fileName} checksum.`],
      ['evidence', artifact.evidenceHref, `${artifact.fileName} release evidence.`],
    ]) {
      const fileName = fileNameFromHref(href);
      if (!fileName) continue;
      addFile(entries, seenTargets, {
        id: `${prefix}_${suffix}`,
        source: path.join(releaseRootPath, fileName),
        target: fileName,
        description,
      });
    }
  }
  return entries;
}

function addFile(entries, seenTargets, entry) {
  if (seenTargets.has(entry.target)) return;
  seenTargets.add(entry.target);
  entries.push({
    kind: 'file',
    required: true,
    ...entry,
  });
}

function fileNameFromHref(href) {
  if (!href) return '';
  try {
    return decodeURIComponent(path.posix.basename(new URL(href, 'https://download.jasper.invalid/site/').pathname));
  } catch {
    return decodeURIComponent(path.posix.basename(String(href)));
  }
}

function renderHostingReadme(bundle) {
  return [
    '# Jasper Direct-Download Site Bundle',
    '',
    `Generated: ${bundle.generatedAt}`,
    `Source: ${bundle.source.gitBranch || 'unknown'} ${bundle.source.gitCommit || ''}`.trim(),
    `Primary artifact: ${bundle.artifact.fileName || 'unknown'}`,
    `Primary SHA-256: ${bundle.artifact.sha256 || 'unknown'}`,
    ...(bundle.fallbackArtifact?.fileName
      ? [
          `Zip fallback: ${bundle.fallbackArtifact.fileName}`,
          `Zip fallback SHA-256: ${bundle.fallbackArtifact.sha256 || 'unknown'}`,
        ]
      : []),
    '',
    '## What To Upload',
    '',
    'Upload every file and folder in this directory to a Jasper-controlled HTTPS website without changing the relative layout.',
    'For a browser-first version of these instructions, open `HOSTING-START-HERE.html` before upload.',
    `The download page must be reachable at: \`https://YOUR-JASPER-DOMAIN/path/to/${encodeURIComponent(bundle.downloadPageBasePath).replace(/%2F$/i, '/')}\``,
    '',
    '## Required Layout',
    '',
    `- \`${bundle.downloadPageBasePath}\`: index, privacy, terms, Gmail data-use page, icon, and public page manifest.`,
    `- \`${bundle.artifact.fileName || 'Jasper Alpha-darwin-<arch>.dmg'}\`: primary app artifact.`,
    ...(bundle.fallbackArtifact?.fileName ? [`- \`${bundle.fallbackArtifact.fileName}\`: zip fallback artifact.`] : []),
    '- `*.sha256`: checksum files referenced by the download page.',
    '- `*.evidence.md`: release evidence referenced by the download page.',
    '',
    '## Validate Archive Before Upload',
    '',
    'If you are uploading the generated site archive, run this first:',
    '',
    '```bash',
    'npm run release:direct-download:site-archive-check',
    '```',
    '',
    'This extracts `Jasper Alpha-direct-download-site.zip` locally and proves the extracted copy can serve the same pages, manifest, artifacts, checksums, and evidence before the archive goes to the host.',
    '',
    '## Validate After Upload',
    '',
    'Run this from the Jasper repo after uploading:',
    '',
    '```bash',
    bundle.recommendedHostCheckCommand,
    '```',
    '',
    'The host check must return `ready: true` before treating this full app download as verified. Owner-approved policy-only pages can be published separately before app distribution; see docs/jasper-free-beta-launch.md.',
    '',
    '## Do Not Add Secrets',
    '',
    'Do not add `.env.local`, API keys, OAuth client secrets, refresh tokens, authorization codes, mailbox exports, local memories, private screenshots, or local user data to this folder before upload.',
    '',
  ].join(os.EOL);
}

function renderHostingStartHereHtml(bundle) {
  const sourceCommit = bundle.source.gitCommit ? String(bundle.source.gitCommit).slice(0, 7) : '';
  const sourceLabel = [bundle.source.gitBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const encodedBasePath = encodeURIComponent(bundle.downloadPageBasePath).replace(/%2F$/i, '/');
  const requiredFiles = [
    `${bundle.downloadPageBasePath}index.html`,
    `${bundle.downloadPageBasePath}privacy.html`,
    `${bundle.downloadPageBasePath}terms.html`,
    `${bundle.downloadPageBasePath}gmail-data-use.html`,
    bundle.artifact.fileName || 'Jasper Alpha-darwin-<arch>.dmg',
    ...(bundle.fallbackArtifact?.fileName ? [bundle.fallbackArtifact.fileName] : []),
    '*.sha256',
    '*.evidence.md',
    'direct-download-site-manifest.json',
  ];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Start Here - Jasper Direct-Download Hosting</title>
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
      --red: #b42318;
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
      width: min(1040px, calc(100% - 24px));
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
      font-size: clamp(30px, 6vw, 48px);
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
    .summary { max-width: 800px; margin-top: 16px; font-size: 17px; }
    .meta {
      display: grid;
      gap: 8px;
      margin-top: 18px;
      color: var(--muted);
      font-size: 14px;
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
    }
    .tile, .step {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 16px;
    }
    .tile strong {
      display: block;
      margin-top: 5px;
      color: var(--ink);
      font-size: 20px;
    }
    .tile-label {
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .steps {
      display: grid;
      gap: 12px;
      margin: 0;
      padding: 0;
      list-style: none;
      counter-reset: host-step;
    }
    .step {
      display: grid;
      gap: 8px;
      counter-increment: host-step;
    }
    .step h3::before {
      content: counter(host-step) ". ";
      color: var(--blue-dark);
    }
    ul {
      margin: 0;
      padding-left: 20px;
      color: var(--muted);
    }
    li + li { margin-top: 4px; }
    .command {
      display: block;
      margin-top: 8px;
      border: 1px solid #c7d7f2;
      border-radius: 8px;
      background: #f3f7ff;
      padding: 10px 12px;
      color: var(--blue-dark);
    }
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
      .grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Jasper direct-download hosting</p>
        <h1>Start Here</h1>
        <p class="summary">This folder is the static website package for Jasper Alpha. Upload it unchanged to a Jasper-controlled HTTPS host, then run the hosted preflight before sharing the URL.</p>
        <div class="meta">
          <div>Source: <code>${escapeHtml(sourceLabel || 'unknown')}</code></div>
          <div>Public download page path: <code>${escapeHtml(bundle.downloadPageBasePath)}</code></div>
          <div>Primary artifact: <code>${escapeHtml(bundle.artifact.fileName || 'unknown')}</code></div>
          <div>Primary SHA-256: <code>${escapeHtml(bundle.artifact.sha256 || 'unknown')}</code></div>
          ${bundle.fallbackArtifact?.fileName ? `<div>Zip fallback: <code>${escapeHtml(bundle.fallbackArtifact.fileName)}</code></div>` : ''}
        </div>
      </header>
      <section>
        <h2>Hosting Status</h2>
        <div class="grid">
          <div class="tile">
            <div class="tile-label">Local archive</div>
            <strong>${bundle.ready ? 'READY' : 'NOT READY'}</strong>
          </div>
          <div class="tile">
            <div class="tile-label">Hosted URL</div>
            <strong>REQUIRED</strong>
          </div>
          <div class="tile">
            <div class="tile-label">Paid beta</div>
            <strong>BLOCKED UNTIL HOST CHECK PASSES</strong>
          </div>
        </div>
      </section>
      <section>
        <h2>Do This</h2>
        <ol class="steps">
          <li class="step">
            <h3>Upload the whole folder</h3>
            <p>Upload every file and folder from this archive to the Jasper-controlled HTTPS host without renaming files or flattening folders.</p>
          </li>
          <li class="step">
            <h3>Keep this public path</h3>
            <p>The download page must be reachable at this shape after upload:</p>
            <code class="command">https://YOUR-JASPER-DOMAIN/path/to/${escapeHtml(encodedBasePath)}</code>
          </li>
          <li class="step">
            <h3>Return the hosted URL</h3>
            <p>Send the release engineer the public HTTPS URL for the <code>${escapeHtml(bundle.downloadPageBasePath)}</code> folder.</p>
          </li>
          <li class="step">
            <h3>Run hosted preflight</h3>
            <p>The release engineer must run this command and get <code>ready: true</code> before paid beta:</p>
            <code class="command">${escapeHtml(bundle.recommendedHostCheckCommand)}</code>
          </li>
        </ol>
      </section>
      <section>
        <h2>Required Files</h2>
        <ul>
          ${requiredFiles.map(file => `<li><code>${escapeHtml(file)}</code></li>`).join('\n          ')}
        </ul>
      </section>
      <section>
        <h2>Do Not Add</h2>
        <div class="warning">Do not add .env files, API keys, OAuth client secrets, refresh tokens, authorization codes, mailbox exports, local memories, private screenshots, or local user data to this folder before upload.</div>
      </section>
      <footer>
        This page is local to the hosting bundle. Opening it does not upload files or contact Jasper.
      </footer>
    </article>
  </main>
</body>
</html>
`;
}

async function fileInventory(root, excludeNames = []) {
  const excluded = new Set(excludeNames);
  const files = [];
  for (const filePath of await listFiles(root)) {
    if (excluded.has(path.basename(filePath))) continue;
    const stat = await fs.stat(filePath);
    files.push({
      relativePath: path.relative(root, filePath).split(path.sep).join('/'),
      sizeBytes: stat.size,
      sha256: await sha256File(filePath),
    });
  }
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return files;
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

function safeJoin(root, relativePath) {
  const target = path.resolve(root, relativePath);
  const relative = path.relative(path.resolve(root), target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Refusing to write outside direct-download site bundle: ${relativePath}`);
  }
  return target;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]));
}

async function main() {
  const options = parseDirectDownloadSiteBundleArgs(process.argv.slice(2));
  const bundle = await buildDirectDownloadSiteBundle(options);
  const output = await writeDirectDownloadSiteBundle(bundle, options);
  console.log(JSON.stringify({
    ok: true,
    ready: bundle.ready,
    artifact: bundle.artifact,
    fallbackArtifact: bundle.fallbackArtifact,
    output,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
