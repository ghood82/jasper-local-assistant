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

export function parseCleanInstallTesterPacketArgs(argv = []) {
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
    outDir: path.resolve(values.get('--out-dir') || path.join(releaseRoot, `${appName}-clean-install-tester-packet`)),
    artifactPath: path.resolve(values.get('--artifact') || path.join(releaseRoot, `${outputName}.zip`)),
    checksumPath: path.resolve(values.get('--checksum') || path.join(releaseRoot, `${outputName}.sha256`)),
    dmgPath: path.resolve(values.get('--dmg') || path.join(releaseRoot, `${outputName}.dmg`)),
    dmgChecksumPath: path.resolve(values.get('--dmg-checksum') || path.join(releaseRoot, `${outputName}.dmg.sha256`)),
    manifestPath: path.resolve(values.get('--manifest') || path.join(releaseRoot, `${outputName}.manifest.json`)),
    evidenceJsonPath: path.resolve(values.get('--evidence-json') || path.join(releaseRoot, `${outputName}.evidence.json`)),
    paidBetaJsonPath: path.resolve(values.get('--paid-beta-json') || path.join(releaseRoot, `${appName}-paid-beta-readiness.json`)),
    packagedOutputDir: path.resolve(values.get('--packaged-output') || path.join(releaseRoot, outputName)),
  };
}

export async function buildCleanInstallTesterPacket(options = {}) {
  const releaseRoot = path.resolve(options.releaseRoot || defaultReleaseRoot);
  const arch = options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = options.outputName || `${appName}-darwin-${arch}`;
  const paths = {
    outDir: path.resolve(options.outDir || path.join(releaseRoot, `${appName}-clean-install-tester-packet`)),
    artifactPath: path.resolve(options.artifactPath || path.join(releaseRoot, `${outputName}.zip`)),
    checksumPath: path.resolve(options.checksumPath || path.join(releaseRoot, `${outputName}.sha256`)),
    dmgPath: path.resolve(options.dmgPath || path.join(releaseRoot, `${outputName}.dmg`)),
    dmgChecksumPath: path.resolve(options.dmgChecksumPath || path.join(releaseRoot, `${outputName}.dmg.sha256`)),
    manifestPath: path.resolve(options.manifestPath || path.join(releaseRoot, `${outputName}.manifest.json`)),
    evidenceJsonPath: path.resolve(options.evidenceJsonPath || path.join(releaseRoot, `${outputName}.evidence.json`)),
    paidBetaJsonPath: path.resolve(options.paidBetaJsonPath || path.join(releaseRoot, `${appName}-paid-beta-readiness.json`)),
    packagedOutputDir: path.resolve(options.packagedOutputDir || path.join(releaseRoot, outputName)),
  };

  const [manifest, evidence, paidBeta] = await Promise.all([
    readJson(paths.manifestPath, 'release manifest'),
    readJson(paths.evidenceJsonPath, 'alpha release evidence').catch(() => ({})),
    readJson(paths.paidBetaJsonPath, 'paid-beta readiness report').catch(() => ({})),
  ]);

  const primaryDirectDownload = manifest.dmg?.fileName ? 'dmg' : 'zip';
  const artifact = {
    primaryDirectDownload,
    fileName: primaryDirectDownload === 'dmg'
      ? manifest.dmg?.fileName || path.basename(paths.dmgPath)
      : manifest.zip?.fileName || path.basename(paths.artifactPath),
    sha256: primaryDirectDownload === 'dmg'
      ? manifest.dmg?.sha256 || evidence.artifact?.dmg?.sha256 || ''
      : manifest.zip?.sha256 || evidence.artifact?.sha256 || '',
    zipFallbackFileName: manifest.zip?.fileName || evidence.artifact?.fileName || path.basename(paths.artifactPath),
    zipFallbackSha256: manifest.zip?.sha256 || evidence.artifact?.sha256 || '',
    sourceCommit: manifest.source?.gitCommit || evidence.source?.gitCommit || paidBeta.source?.gitCommit || '',
    sourceBranch: manifest.source?.gitBranch || evidence.source?.gitBranch || paidBeta.source?.gitBranch || '',
    sourceDirty: manifest.source?.dirty ?? null,
  };

  const entries = [
    ...(primaryDirectDownload === 'dmg'
      ? [
          fileEntry('app_dmg', paths.dmgPath, `artifact/${path.basename(paths.dmgPath)}`, 'Primary direct-download Mac DMG for the clean-install test.'),
          fileEntry('dmg_sha256', paths.dmgChecksumPath, `artifact/${path.basename(paths.dmgChecksumPath)}`, 'Primary DMG checksum.'),
        ]
      : []),
    fileEntry('zip_fallback', paths.artifactPath, `artifact/${path.basename(paths.artifactPath)}`, primaryDirectDownload === 'dmg'
      ? 'Zip fallback for the clean-install test if the DMG is unavailable.'
      : 'Primary zip artifact for the clean-install test.'),
    fileEntry('zip_sha256', paths.checksumPath, `artifact/${path.basename(paths.checksumPath)}`, 'Zip artifact checksum.'),
    ...testerDocEntries(paths.packagedOutputDir),
  ];

  return {
    schema: 'jasper.cleanInstallTesterPacket.v1',
    generatedAt: new Date().toISOString(),
    product: appName,
    arch,
    readyForCleanInstallTest: Boolean(artifact.fileName && artifact.sha256 && artifact.zipFallbackFileName && artifact.zipFallbackSha256),
    artifact,
    blockers: firstNonEmptyArray([
      paidBeta.blockers,
      evidence.readiness?.blockers,
      manifest.commercialBlockers,
    ]),
    entries,
    paths,
  };
}

export async function writeCleanInstallTesterPacket(packet, options = {}) {
  const outDir = path.resolve(options.outDir || packet.paths.outDir);
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  const cleanInstallChecklistEntry = packet.entries.find(entry => entry.id === 'clean_install_checklist');
  const cleanInstallChecklistTemplate = cleanInstallChecklistEntry
    ? await readTextIfExists(cleanInstallChecklistEntry.source)
    : '';

  await fs.writeFile(path.join(outDir, 'START-HERE.html'), cleanInstallStartHereHtml(packet), 'utf8');
  await fs.writeFile(path.join(outDir, 'FILL-CHECKLIST.html'), cleanInstallChecklistFillerHtml(packet, cleanInstallChecklistTemplate), 'utf8');
  await fs.writeFile(path.join(outDir, 'README-CLEAN-INSTALL-TESTER.md'), cleanInstallTesterReadme(packet), 'utf8');
  await fs.writeFile(path.join(outDir, 'RETURN-INSTRUCTIONS.txt'), returnInstructions(packet), 'utf8');
  await fs.writeFile(path.join(outDir, 'VALIDATE-CHECKLIST.html'), cleanInstallChecklistValidatorHtml(packet), 'utf8');

  const copied = [];
  for (const entry of packet.entries) {
    const sourceExists = await exists(entry.source);
    if (!sourceExists) {
      if (entry.required) throw new Error(`Missing required clean-install tester packet input for ${entry.id}: ${entry.source}`);
      continue;
    }
    const target = safeJoin(outDir, entry.target);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(entry.source, target);
    copied.push({ ...entry, copiedTo: target });
  }

  const files = await Promise.all((await listFiles(outDir))
    .filter(filePath => path.basename(filePath) !== 'clean-install-tester-packet.json')
    .map(async filePath => {
      const stat = await fs.stat(filePath);
      return {
        relativePath: path.relative(outDir, filePath).split(path.sep).join('/'),
        sizeBytes: stat.size,
        sha256: await sha256File(filePath),
      };
    }));

  const manifest = {
    schema: packet.schema,
    generatedAt: packet.generatedAt,
    product: packet.product,
    arch: packet.arch,
    readyForCleanInstallTest: packet.readyForCleanInstallTest,
    artifact: packet.artifact,
    blockers: packet.blockers,
    copiedEntryCount: copied.length,
    fileCount: files.length,
    testerReturn: {
      startHere: 'START-HERE.html',
      localFiller: 'FILL-CHECKLIST.html',
      localValidator: 'VALIDATE-CHECKLIST.html',
      required: [
        'Completed Jasper Alpha Clean Install Checklist.txt with every passed item marked [x].',
        'Overall result set to PASS or FAIL.',
        'Blocking issue set to None or N/A for a pass.',
      ],
      optional: [
        'Redacted screenshot with private information hidden.',
        'Redacted diagnostics bundle path or request id.',
      ],
      forbidden: [
        'API keys',
        'OAuth tokens',
        'refresh tokens',
        'authorization codes',
        'Gmail content',
        'screenshots with private data',
        'local memory files',
      ],
    },
    files,
  };
  const manifestPath = path.join(outDir, 'clean-install-tester-packet.json');
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}${os.EOL}`, 'utf8');
  return { outDir, manifestPath, fileCount: files.length, copiedEntryCount: copied.length };
}

function fileEntry(id, source, target, description) {
  return {
    id,
    kind: 'file',
    source,
    target,
    required: true,
    description,
  };
}

function testerDocEntries(packagedOutputDir) {
  return [
    ['install_notes', 'Jasper Alpha Install Notes.txt'],
    ['setup_guide', 'Jasper Alpha Setup Guide.txt'],
    ['clean_install_checklist', 'Jasper Alpha Clean Install Checklist.txt'],
  ].map(([id, fileName]) => fileEntry(
    id,
    path.join(packagedOutputDir, fileName),
    `docs/${fileName}`,
    `Tester document: ${fileName}`,
  ));
}

function cleanInstallTesterReadme(packet) {
  const primaryLabel = packet.artifact.primaryDirectDownload === 'dmg' ? 'Primary DMG' : 'Primary zip';
  return [
    '# Jasper Alpha Clean Install Tester Packet',
    '',
    `Generated: ${packet.generatedAt}`,
    `Product: ${packet.product}`,
    `Architecture: ${packet.arch}`,
    `${primaryLabel}: ${packet.artifact.fileName || 'unknown'}`,
    `Primary SHA-256: ${packet.artifact.sha256 || 'unknown'}`,
    `Zip fallback: ${packet.artifact.zipFallbackFileName || 'unknown'}`,
    `Zip fallback SHA-256: ${packet.artifact.zipFallbackSha256 || 'unknown'}`,
    `Source: ${packet.artifact.sourceBranch || 'unknown'} ${packet.artifact.sourceCommit || ''}`.trim(),
    '',
    '## What This Is',
    '',
    'This packet is for one clean-Mac install test of Jasper Alpha.',
    'Use it to prove that a normal Mac user can download, open, approve, set up, and remove Jasper without the source repo or developer setup.',
    '',
    'Open `START-HERE.html` first. It gives the tester a step-by-step install path with the app artifact, setup docs, checklist filler, validator, and return rules in the order they should be used.',
    '',
    '## What To Use',
    '',
    `1. Open \`artifact/${packet.artifact.fileName || 'Jasper Alpha.dmg'}\` first.`,
    `2. Use \`artifact/${packet.artifact.zipFallbackFileName || 'Jasper Alpha.zip'}\` only if the DMG is unavailable or the release owner asks you to test the fallback.`,
    '3. Read `docs/Jasper Alpha Install Notes.txt` and `docs/Jasper Alpha Setup Guide.txt` while testing.',
    '4. Fill out `FILL-CHECKLIST.html` as you go, or edit `docs/Jasper Alpha Clean Install Checklist.txt` only if the browser filler is unavailable.',
    '',
    '## Tester Rules',
    '',
    '- Do not use Terminal.',
    '- Do not install Node, npm, Xcode, command line tools, or other developer tools.',
    '- Do not use a Jasper source-code checkout.',
    '- Do not edit app files or run repo commands.',
    '- If macOS blocks the app, use the normal right-click Open or System Settings > Privacy & Security > Open Anyway flow.',
    '- If something fails, leave the failed checklist item unchecked and describe the blocking issue.',
    '',
    '## Return Exactly This',
    '',
    '- The completed clean-install checklist downloaded from `FILL-CHECKLIST.html` or filled in manually from the bundled text checklist.',
    '- A PASS result from `VALIDATE-CHECKLIST.html`, or the validation issues it reports.',
    '- Optional redacted screenshot if it helps explain a failure.',
    '- Optional redacted diagnostics bundle path or request id if Jasper generated one.',
    '',
    '## Validate Before Returning',
    '',
    '1. Open `VALIDATE-CHECKLIST.html` in a browser.',
    '2. Choose the completed `Jasper Alpha Clean Install Checklist.txt` file.',
    '3. Send the checklist back only after the page reports PASS, or include the listed validation issues if it reports FAIL.',
    '',
    'For a PASS return, the checklist must include tester name, email or team, date, Mac model, macOS version, the DMG or zip filename tested, every applicable checklist item marked `[x]`, `Overall result: PASS`, and `Blocking issue: None` or `N/A`.',
    '',
    '## Do Not Include Private Data',
    '',
    '- Do not include API keys, OAuth tokens, refresh tokens, authorization codes, Gmail message bodies, screenshots with private data, or local memory files.',
    '- Redact account names, mailbox content, personal files, calendar contents, and provider secrets before sending evidence back.',
    '',
    '## Current Commercial Blockers',
    '',
    ...(packet.blockers.length ? packet.blockers.map(blocker => `- ${blocker}`) : ['- None listed in the current release manifest.']),
    '',
  ].join(os.EOL);
}

function returnInstructions(packet) {
  return [
    'Jasper Alpha Clean Install Tester Return Instructions',
    '',
    `Primary artifact: ${packet.artifact.fileName || 'unknown'}`,
    `Primary SHA-256: ${packet.artifact.sha256 || 'unknown'}`,
    `Zip fallback: ${packet.artifact.zipFallbackFileName || 'unknown'}`,
    `Zip fallback SHA-256: ${packet.artifact.zipFallbackSha256 || 'unknown'}`,
    '',
    'Return:',
    '- Completed Jasper Alpha Clean Install Checklist.txt downloaded from FILL-CHECKLIST.html or filled in manually.',
    '- PASS result from VALIDATE-CHECKLIST.html, or the validation issues it reports.',
    '- Optional redacted screenshot or diagnostics path if something failed.',
    '',
    'A pass requires:',
    '- Every checklist item marked [x].',
    '- Overall result: PASS.',
    '- Blocking issue: None or N/A.',
    '- Tester name, email or team, date, Mac model, macOS version, and tested file name.',
    '',
    'Do not return:',
    '- API keys.',
    '- OAuth tokens, refresh tokens, or authorization codes.',
    '- Gmail content.',
    '- Screenshots with private account data.',
    '- Local memory files.',
    '',
  ].join(os.EOL);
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

function cleanInstallStartHereHtml(packet) {
  const primaryFileName = packet.artifact.fileName || 'Jasper Alpha.dmg';
  const zipFileName = packet.artifact.zipFallbackFileName || 'Jasper Alpha.zip';
  const primaryTarget = `artifact/${primaryFileName}`;
  const zipTarget = `artifact/${zipFileName}`;
  const sourceCommit = packet.artifact.sourceCommit
    ? String(packet.artifact.sourceCommit).slice(0, 7)
    : '';
  const sourceLabel = [packet.artifact.sourceBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const phases = [
    {
      title: 'Install Jasper',
      body: 'Open the DMG first. If macOS warns you, use the normal right-click Open or System Settings approval flow.',
      links: [
        startHereLink({
          href: primaryTarget,
          label: `Open ${primaryFileName}`,
          description: 'Primary app installer for this test.',
          primary: true,
        }),
        startHereLink({
          href: zipTarget,
          label: `Fallback: ${zipFileName}`,
          description: 'Use only if the DMG is unavailable or requested.',
        }),
      ],
    },
    {
      title: 'Follow setup in the app',
      body: 'The Setting up Jasper window appears first and prepares the local app automatically. When it completes, Jasper Setup opens and walks through AI access, voice, permissions, connectors, safety defaults, and review one step at a time.',
      links: [
        startHereLink({
          href: 'docs/Jasper Alpha Install Notes.txt',
          label: 'Install notes',
          description: 'Opening, macOS security prompts, and quitting Jasper.',
        }),
        startHereLink({
          href: 'docs/Jasper Alpha Setup Guide.txt',
          label: 'Setup guide',
          description: 'Extra detail only if a setup step is confusing.',
        }),
      ],
    },
    {
      title: 'Record the test while you go',
      body: 'Use the checklist filler as the source of truth. Do not use Terminal, developer tools, source repo files, or private data.',
      links: [
        startHereLink({
          href: 'FILL-CHECKLIST.html',
          label: 'Fill checklist',
          description: 'Local browser form that downloads a validator-ready checklist.',
          primary: true,
        }),
        startHereLink({
          href: 'docs/Jasper Alpha Clean Install Checklist.txt',
          label: 'Clean-install checklist',
          description: 'Plain text fallback if the browser filler is unavailable.',
        }),
      ],
    },
    {
      title: 'Validate and return',
      body: 'Validate the downloaded checklist before sending it back. Return only the checklist, validation result, and redacted evidence if something failed.',
      links: [
        startHereLink({
          href: 'VALIDATE-CHECKLIST.html',
          label: 'Validate checklist',
          description: 'Runs locally in the browser and does not upload anything.',
        }),
        startHereLink({
          href: 'RETURN-INSTRUCTIONS.txt',
          label: 'Return instructions',
          description: 'Exactly what to send back and what not to include.',
        }),
      ],
    },
  ];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Start Here - Jasper Alpha Clean Install Test</title>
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
      width: min(980px, calc(100% - 24px));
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
    p { margin: 0; color: var(--muted); }
    p + p { margin-top: 10px; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      overflow-wrap: anywhere;
    }
    .summary { max-width: 760px; margin-top: 16px; font-size: 17px; }
    .meta {
      display: grid;
      gap: 8px;
      margin-top: 18px;
      color: var(--muted);
      font-size: 14px;
    }
    .setup-flow {
      display: grid;
      gap: 12px;
    }
    .phase-card {
      display: grid;
      grid-template-columns: 38px minmax(0, 1fr);
      gap: 14px;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 16px;
    }
    .phase-number {
      display: grid;
      width: 34px;
      height: 34px;
      place-items: center;
      border-radius: 999px;
      background: var(--blue);
      color: #ffffff;
      font-weight: 900;
    }
    .phase-title {
      margin: 0;
      color: var(--ink);
      font-size: 17px;
      font-weight: 850;
    }
    .phase-links {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin-top: 12px;
    }
    .link-card {
      display: grid;
      gap: 6px;
      min-height: 92px;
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
    .steps {
      margin: 0;
      padding-left: 22px;
      color: var(--ink);
    }
    .steps li + li { margin-top: 8px; }
    .warning {
      margin-top: 16px;
      border: 1px solid #ffd98a;
      border-radius: 8px;
      background: var(--amber-bg);
      color: var(--amber);
      padding: 14px 16px;
      font-weight: 700;
    }
    @media (max-width: 760px) {
      main { width: min(100% - 16px, 760px); padding: 16px 0; }
      header, section, footer { padding: 20px; }
      .phase-card { grid-template-columns: 1fr; }
      .phase-links { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Jasper Alpha clean-install test</p>
        <h1>Start Here</h1>
        <p class="summary">Use this packet to prove Jasper can be installed and set up by a normal Mac user without Terminal, Node, npm, Xcode, command line tools, or the source repo.</p>
        <div class="meta">
          <div>Primary artifact: <code>${escapeHtml(primaryFileName)}</code></div>
          <div>Primary SHA-256: <code>${escapeHtml(packet.artifact.sha256 || 'unknown')}</code></div>
          <div>Source: <code>${escapeHtml(sourceLabel)}</code></div>
        </div>
      </header>
      <section>
        <h2>Follow These Steps In Order</h2>
        <div class="setup-flow">
          ${phases.map((phase, index) => `
            <div class="phase-card">
              <div class="phase-number">${index + 1}</div>
              <div>
                <h3 class="phase-title">${escapeHtml(phase.title)}</h3>
                <p>${escapeHtml(phase.body)}</p>
                <div class="phase-links">
                  ${phase.links.join(os.EOL)}
                </div>
              </div>
            </div>
          `).join(os.EOL)}
        </div>
      </section>
      <section>
        <h2>Rules For This Test</h2>
        <ol class="steps">
          <li>Open the primary DMG first. Use the zip only as a fallback.</li>
          <li>Wait for Setting up Jasper to complete, then follow the in-app setup wizard one step at a time while filling out the checklist filler.</li>
          <li>Do not use Terminal or developer tools. If a step requires them, mark the checklist as failed.</li>
          <li>Download the completed checklist, then open the checklist validator and choose that file.</li>
          <li>Return the completed checklist plus the validator result. Include only redacted screenshots or diagnostics if something failed.</li>
        </ol>
        <div class="warning">Do not send API keys, OAuth tokens, authorization codes, Gmail content, screenshots with private data, local memory files, or personal files.</div>
      </section>
      <footer>
        This page is local to the tester packet. Opening it does not upload files or contact Jasper.
      </footer>
    </article>
  </main>
</body>
</html>
`;
}

function cleanInstallChecklistFillerHtml(packet, checklistTemplate) {
  const sourceCommit = packet.artifact.sourceCommit
    ? String(packet.artifact.sourceCommit).slice(0, 7)
    : '';
  const sourceLabel = [packet.artifact.sourceBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const sourceTemplateText = checklistTemplate && checklistTemplate.trim()
    ? checklistTemplate
    : '';
  const templateText = extractChecklistItems(sourceTemplateText).length
    ? sourceTemplateText
    : fallbackCleanInstallChecklistTemplate(packet);
  const templateLines = templateText.split(/\r?\n/);
  const checklistItems = extractChecklistItems(templateText);
  const artifact = {
    fileName: packet.artifact.fileName || 'Jasper Alpha.dmg',
    sha256: packet.artifact.sha256 || '',
    zipFallbackFileName: packet.artifact.zipFallbackFileName || 'Jasper Alpha.zip',
    sourceLabel,
  };

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Fill Checklist - Jasper Alpha Clean Install Test</title>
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
      font-size: clamp(32px, 6vw, 52px);
      line-height: 1;
      letter-spacing: 0;
    }
    h2 { margin: 0 0 12px; font-size: 20px; letter-spacing: 0; }
    p { margin: 0; color: var(--muted); }
    p + p { margin-top: 10px; }
    code, textarea {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      overflow-wrap: anywhere;
    }
    .summary { max-width: 780px; margin-top: 16px; font-size: 17px; }
    .meta {
      display: grid;
      gap: 8px;
      margin-top: 18px;
      color: var(--muted);
      font-size: 14px;
    }
    .form-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 14px;
    }
    label {
      display: grid;
      gap: 6px;
      color: var(--ink);
      font-weight: 800;
    }
    label span {
      color: var(--muted);
      font-size: 13px;
      font-weight: 600;
    }
    input, select, textarea {
      width: 100%;
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 11px 12px;
      color: var(--ink);
      background: #ffffff;
      font: inherit;
    }
    textarea {
      min-height: 96px;
      resize: vertical;
    }
    .checklist {
      display: grid;
      gap: 10px;
      margin-top: 14px;
    }
    .item {
      display: grid;
      grid-template-columns: 22px 1fr;
      gap: 10px;
      align-items: start;
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 12px;
      background: #f8fbff;
      font-weight: 650;
    }
    .item input { width: 18px; height: 18px; margin: 2px 0 0; }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
    }
    button {
      border: 1px solid var(--blue);
      border-radius: 8px;
      padding: 11px 14px;
      color: #ffffff;
      background: var(--blue);
      font: inherit;
      font-weight: 850;
      cursor: pointer;
    }
    button.secondary {
      color: var(--blue-dark);
      background: #eef4ff;
    }
    .result {
      display: none;
      margin-top: 16px;
      border-radius: 8px;
      padding: 16px;
      border: 1px solid var(--line);
      font-weight: 700;
    }
    .result.pass {
      display: block;
      color: var(--green);
      background: var(--green-bg);
      border-color: #9de5bd;
    }
    .result.fail {
      display: block;
      color: var(--red);
      background: var(--red-bg);
      border-color: #f2aaa4;
    }
    .warning {
      margin-top: 16px;
      border: 1px solid #ffd98a;
      border-radius: 8px;
      background: var(--amber-bg);
      color: var(--amber);
      padding: 14px 16px;
      font-weight: 750;
    }
    @media (max-width: 760px) {
      main { width: min(100% - 16px, 760px); padding: 16px 0; }
      header, section, footer { padding: 20px; }
      .form-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Jasper Alpha clean-install evidence</p>
        <h1>Fill Checklist</h1>
        <p class="summary">Use this local page while testing Jasper. It creates the same text checklist the release validator expects, without Terminal, developer tools, or manual checkbox editing.</p>
        <div class="meta">
          <div>Primary artifact: <code>${escapeHtml(artifact.fileName)}</code></div>
          <div>Primary SHA-256: <code>${escapeHtml(artifact.sha256 || 'unknown')}</code></div>
          <div>Source: <code>${escapeHtml(sourceLabel)}</code></div>
        </div>
      </header>
      <section>
        <h2>Tester Details</h2>
        <div class="form-grid">
          <label>Name <input id="testerName" autocomplete="name"></label>
          <label>Email or team <input id="testerTeam" autocomplete="organization"></label>
          <label>Date <input id="testDate" type="date"></label>
          <label>Mac model <input id="macModel" placeholder="MacBook Pro, Mac mini, etc."></label>
          <label>macOS version <input id="macosVersion" placeholder="macOS 15.5, etc."></label>
          <label>DMG filename <input id="dmgFileName" value="${escapeHtml(artifact.fileName)}"></label>
          <label>Zip fallback filename, if used <input id="zipFileName" placeholder="${escapeHtml(artifact.zipFallbackFileName)}"></label>
          <label>Overall result
            <select id="overallResult">
              <option value="PASS">PASS</option>
              <option value="FAIL">FAIL</option>
            </select>
          </label>
        </div>
        <div class="form-grid" style="margin-top:14px">
          <label>Blocking issue <input id="blockingIssue" value="None"></label>
          <label>Confusing step <input id="confusingStep" placeholder="None, or describe the confusing step"></label>
        </div>
        <label style="margin-top:14px">Screenshot or diagnostic bundle path, if any <input id="diagnosticPath" placeholder="Redacted path or request id only"></label>
        <label style="margin-top:14px">Notes <textarea id="notes" placeholder="Keep this short. Do not paste account data, email contents, keys, tokens, or private screenshots."></textarea></label>
      </section>
      <section>
        <h2>Checklist Items</h2>
        <p>Check each item only after it passes or is not applicable on this Mac.</p>
        <div class="actions" style="margin-top:14px">
          <button id="markAllButton" type="button" class="secondary">Mark all passed</button>
          <button id="clearAllButton" type="button" class="secondary">Clear all</button>
        </div>
        <div id="checklistItems" class="checklist"></div>
      </section>
      <section>
        <h2>Download And Validate</h2>
        <div class="actions">
          <button id="downloadButton" type="button">Download completed checklist</button>
          <button id="previewButton" type="button" class="secondary">Preview checklist text</button>
        </div>
        <div id="result" class="result" role="status" aria-live="polite"></div>
        <textarea id="preview" readonly style="display:none;margin-top:16px;min-height:280px"></textarea>
        <div class="warning">This page runs locally in your browser. It does not upload files or contact Jasper. Do not include API keys, OAuth tokens, authorization codes, Gmail content, screenshots with private data, local memory files, or personal files.</div>
      </section>
      <footer>
        After downloading the checklist, open <code>VALIDATE-CHECKLIST.html</code> and choose the downloaded file before sending it back.
      </footer>
    </article>
  </main>
  <script>
    const templateLines = ${jsonForHtml(templateLines)};
    const checklistItems = ${jsonForHtml(checklistItems)};
    const artifact = ${jsonForHtml(artifact)};
    const itemContainer = document.getElementById('checklistItems');
    const result = document.getElementById('result');
    const preview = document.getElementById('preview');
    const checkedItems = new Set();

    document.getElementById('testDate').value = new Date().toISOString().slice(0, 10);
    document.getElementById('overallResult').addEventListener('change', syncResultDefaults);
    document.getElementById('markAllButton').addEventListener('click', () => {
      checklistItems.forEach(item => checkedItems.add(item));
      renderItems();
      renderValidation();
    });
    document.getElementById('clearAllButton').addEventListener('click', () => {
      checkedItems.clear();
      renderItems();
      renderValidation();
    });
    document.getElementById('downloadButton').addEventListener('click', downloadChecklist);
    document.getElementById('previewButton').addEventListener('click', () => {
      preview.style.display = preview.style.display === 'none' ? 'block' : 'none';
      preview.value = buildChecklistText();
      renderValidation();
    });
    ['testerName', 'testerTeam', 'testDate', 'macModel', 'macosVersion', 'dmgFileName', 'zipFileName', 'overallResult', 'blockingIssue', 'confusingStep', 'diagnosticPath', 'notes'].forEach(id => {
      document.getElementById(id).addEventListener('input', renderValidation);
    });

    renderItems();
    renderValidation();

    function renderItems() {
      itemContainer.innerHTML = checklistItems.map((item, index) => {
        const checked = checkedItems.has(item);
        return '<label class="item"><input type="checkbox" data-index="' + index + '"' + (checked ? ' checked' : '') + '><span>' + escapeHtml(item) + '</span></label>';
      }).join('');
      itemContainer.querySelectorAll('input[type="checkbox"]').forEach(input => {
        input.addEventListener('change', event => {
          const item = checklistItems[Number(event.target.dataset.index)];
          if (event.target.checked) checkedItems.add(item);
          else checkedItems.delete(item);
          renderValidation();
        });
      });
    }

    function syncResultDefaults() {
      const resultValue = field('overallResult');
      const blockingIssue = document.getElementById('blockingIssue');
      if (resultValue === 'PASS' && (!blockingIssue.value || blockingIssue.value === 'Describe the blocker')) {
        blockingIssue.value = 'None';
      }
      if (resultValue === 'FAIL' && blockingIssue.value === 'None') {
        blockingIssue.value = 'Describe the blocker';
      }
      renderValidation();
    }

    function buildChecklistText() {
      const resultValue = field('overallResult') || 'FAIL';
      const blockingIssue = field('blockingIssue') || (resultValue === 'PASS' ? 'None' : 'Describe the blocker');
      const values = {
        'Name': field('testerName'),
        'Email or team': field('testerTeam'),
        'Date': field('testDate'),
        'Mac model': field('macModel'),
        'macOS version': field('macosVersion'),
        'DMG filename': field('dmgFileName') || artifact.fileName,
        'Zip fallback filename, if used': field('zipFileName'),
        'Starting condition': 'no Jasper repo, no Node requirement, no Terminal steps.',
        'Overall result': resultValue,
        'Blocking issue': blockingIssue,
        'Confusing step': field('confusingStep') || 'None',
        'Screenshot or diagnostic bundle path, if any': field('diagnosticPath'),
        'Notes': field('notes'),
      };
      return templateLines.map(line => {
        const metadata = line.match(/^(\\s*-\\s*)([^:]+):\\s*(.*)$/);
        if (metadata && Object.prototype.hasOwnProperty.call(values, metadata[2].trim())) {
          const key = metadata[2].trim();
          return metadata[1] + key + ': ' + singleLine(values[key]);
        }
        const checkbox = line.match(/^(\\s*)\\[( |x|X)\\]\\s+(.+?)\\s*$/);
        if (checkbox) {
          const label = checkbox[3].trim();
          return checkbox[1] + '[' + (checkedItems.has(label) ? 'x' : ' ') + '] ' + label;
        }
        return line;
      }).join('\\n') + '\\n';
    }

    function downloadChecklist() {
      const text = buildChecklistText();
      preview.value = text;
      const blob = new Blob([text], { type: 'text/plain' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'Jasper Alpha Clean Install Checklist.txt';
      document.body.appendChild(link);
      link.click();
      URL.revokeObjectURL(link.href);
      link.remove();
      renderValidation('Downloaded checklist. Open VALIDATE-CHECKLIST.html and choose that file before sending it back.');
    }

    function renderValidation(extraMessage = '') {
      const issues = [];
      [
        ['testerName', 'Name'],
        ['testerTeam', 'Email or team'],
        ['testDate', 'Date'],
        ['macModel', 'Mac model'],
        ['macosVersion', 'macOS version'],
        ['dmgFileName', 'DMG filename'],
      ].forEach(([id, label]) => {
        if (!field(id)) issues.push(label + ' is required.');
      });
      if (field('overallResult') === 'PASS') {
        if (checkedItems.size !== checklistItems.length) issues.push('PASS requires every checklist item to be checked.');
        if (!/^(none|n\\/a|na|not applicable)$/i.test(field('blockingIssue'))) {
          issues.push('PASS requires Blocking issue to be None or N/A.');
        }
      }
      if (field('overallResult') === 'FAIL' && !field('blockingIssue')) {
        issues.push('FAIL requires a blocking issue.');
      }
      if (issues.length) {
        result.className = 'result fail';
        result.innerHTML = '<strong>Needs attention before PASS:</strong><ul>' + issues.map(issue => '<li>' + escapeHtml(issue) + '</li>').join('') + '</ul>' + (extraMessage ? '<p>' + escapeHtml(extraMessage) + '</p>' : '');
        return;
      }
      result.className = 'result pass';
      result.innerHTML = '<strong>Checklist fields look ready.</strong><p>Download the checklist, then validate it with VALIDATE-CHECKLIST.html before sending it back.</p>' + (extraMessage ? '<p>' + escapeHtml(extraMessage) + '</p>' : '');
    }

    function field(id) {
      return String(document.getElementById(id).value || '').trim();
    }

    function singleLine(value) {
      return String(value || '').replace(/[\\r\\n]+/g, ' ').trim();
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
  </script>
</body>
</html>
`;
}

function extractChecklistItems(templateText) {
  return String(templateText || '')
    .split(/\r?\n/)
    .map(line => line.match(/^\s*\[(?: |x|X)\]\s+(.+?)\s*$/))
    .filter(Boolean)
    .map(match => match[1].trim());
}

function fallbackCleanInstallChecklistTemplate(packet) {
  return [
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
    `[ ] Opened ${packet.artifact.fileName || 'Jasper Alpha.app'} without using Terminal.`,
    '[ ] Completed the guided first-run setup wizard without developer tools.',
    '[ ] Confirmed setup, permissions, diagnostics, privacy, and uninstall surfaces are understandable.',
    '',
    'Result:',
    '- Overall result: PASS / FAIL',
    '- Blocking issue:',
    '- Confusing step:',
    '- Screenshot or diagnostic bundle path, if any:',
    '- Notes:',
  ].join(os.EOL);
}

function cleanInstallChecklistValidatorHtml(packet) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Jasper Alpha Clean Install Checklist Validator</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #111827;
      --muted: #52637a;
      --line: #d9e2ef;
      --panel: #ffffff;
      --page: #edf3fa;
      --blue: #2457d6;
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
      width: min(920px, calc(100% - 24px));
      margin: 0 auto;
      padding: 32px 0;
    }
    .shell {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 8px;
      box-shadow: 0 18px 42px rgba(28, 48, 74, 0.10);
      overflow: hidden;
    }
    header, section, footer {
      padding: 26px 30px;
      border-bottom: 1px solid var(--line);
    }
    footer { border-bottom: 0; color: var(--muted); }
    .eyebrow {
      color: var(--blue);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.14em;
      margin: 0 0 8px;
      text-transform: uppercase;
    }
    h1 {
      margin: 0;
      font-size: clamp(32px, 6vw, 52px);
      line-height: 1;
      letter-spacing: 0;
    }
    h2 { margin: 0 0 12px; font-size: 20px; letter-spacing: 0; }
    p { margin: 0; color: var(--muted); }
    p + p { margin-top: 10px; }
    .summary { max-width: 760px; margin-top: 16px; font-size: 17px; }
    .meta {
      display: grid;
      gap: 8px;
      margin-top: 18px;
      color: var(--muted);
      font-size: 14px;
    }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      overflow-wrap: anywhere;
    }
    .drop {
      display: grid;
      gap: 12px;
      border: 1px dashed #9ab4dc;
      border-radius: 8px;
      background: #f8fbff;
      padding: 22px;
    }
    input[type="file"] {
      width: 100%;
      max-width: 520px;
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 12px;
      background: white;
      color: var(--ink);
    }
    .result {
      display: none;
      margin-top: 18px;
      border-radius: 8px;
      padding: 18px;
      border: 1px solid var(--line);
    }
    .result.pass {
      display: block;
      color: var(--green);
      background: var(--green-bg);
      border-color: #9de5bd;
    }
    .result.fail {
      display: block;
      color: var(--red);
      background: var(--red-bg);
      border-color: #f2aaa4;
    }
    .result.pending {
      display: block;
      color: var(--amber);
      background: var(--amber-bg);
      border-color: #ffd98a;
    }
    .result-title {
      font-weight: 900;
      margin-bottom: 8px;
      color: currentColor;
    }
    ul {
      margin: 10px 0 0;
      padding-left: 22px;
      color: inherit;
    }
    li + li { margin-top: 6px; }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      margin-top: 16px;
    }
    .tile {
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 14px;
      background: #f8fbff;
    }
    .tile-label {
      color: var(--blue);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      margin-bottom: 4px;
    }
    .tile strong {
      display: block;
      overflow-wrap: anywhere;
    }
    @media (max-width: 720px) {
      main { width: min(100% - 16px, 720px); padding: 16px 0; }
      header, section, footer { padding: 20px; }
      .grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Local clean-install evidence</p>
        <h1>Checklist Validator</h1>
        <p class="summary">Choose a completed Jasper Alpha clean-install checklist. This page runs entirely in this browser and does not upload the file anywhere.</p>
        <div class="meta">
          <div>Release source: <code>${escapeHtml(packet.artifact.sourceBranch || 'unknown')} ${escapeHtml(packet.artifact.sourceCommit || '')}</code></div>
          <div>Primary artifact: <code>${escapeHtml(packet.artifact.fileName || 'unknown')}</code></div>
          <div>Primary SHA-256: <code>${escapeHtml(packet.artifact.sha256 || 'unknown')}</code></div>
        </div>
      </header>
      <section>
        <h2>Validate Returned Checklist</h2>
        <div class="drop">
          <p>Select the completed <strong>Jasper Alpha Clean Install Checklist.txt</strong> file before sending it back to the release owner.</p>
          <input id="checklistFile" type="file" accept=".txt,.md,text/plain">
        </div>
        <div id="result" class="result pending" role="status" aria-live="polite">
          <div class="result-title">Waiting for checklist</div>
          <p>No file selected yet.</p>
        </div>
      </section>
      <section>
        <h2>Pass Requirements</h2>
        <div class="grid">
          <div class="tile">
            <div class="tile-label">Metadata</div>
            <strong>Name, team, date, Mac model, macOS version, and tested file name.</strong>
          </div>
          <div class="tile">
            <div class="tile-label">Checklist</div>
            <strong>Every checklist item must be marked [x].</strong>
          </div>
          <div class="tile">
            <div class="tile-label">Result</div>
            <strong>Overall result must be PASS and blocking issue must be None or N/A.</strong>
          </div>
        </div>
      </section>
      <footer>
        Do not include API keys, OAuth tokens, Gmail message bodies, screenshots with private data, or local memory files when returning evidence.
      </footer>
    </article>
  </main>
  <script>
    const requiredMetadata = ['Name', 'Email or team', 'Date', 'Mac model', 'macOS version'];
    const artifactMetadataKeys = ['DMG filename', 'Zip fallback filename, if used', 'Zip filename', 'Download filename', 'Artifact filename'];
    const sensitiveEvidenceRules = [
      { label: 'OpenAI-style API key', scope: 'global', pattern: /sk-[A-Za-z0-9_-]{20,}/ },
      { label: 'Google API key', scope: 'global', pattern: /AIza[0-9A-Za-z_-]{20,}/ },
      { label: 'OAuth client secret value', scope: 'global', pattern: new RegExp('client' + '_secret\\\\s*[:=]\\\\s*\\\\S+', 'i') },
      { label: 'OAuth refresh token value', scope: 'global', pattern: new RegExp('refresh' + '_token\\\\s*[:=]\\\\s*\\\\S+', 'i') },
      { label: 'OAuth access token value', scope: 'global', pattern: new RegExp('access' + '_token\\\\s*[:=]\\\\s*\\\\S+', 'i') },
      { label: 'authorization code value', scope: 'global', pattern: /authorization(?:\\s+code)?\\s*[:=]\\s*\\S{8,}/i },
      { label: 'API key value', scope: 'global', pattern: /api[_\\s-]?key\\s*[:=]\\s*\\S{8,}/i },
      { label: 'unredacted local user path', scope: 'global', pattern: /\\/Users\\/(?!REDACTED\\b|redacted\\b|\\[redacted\\]|<redacted>)[^\\s)]+/i },
      { label: 'environment file reference', scope: 'returned-field', pattern: /(^|[/\\s])\\.env(?:\\.local)?(?:\\b|$)/i },
      { label: 'mailbox or Gmail content reference', scope: 'returned-field', pattern: /\\b(?:gmail|mailbox|email)\\s+(?:message\\s+bod(?:y|ies)|content|export|screenshot)\\b/i },
      { label: 'local memory file reference', scope: 'returned-field', pattern: /\\b(?:local\\s+memor(?:y|ies)|memory\\s+file|memory\\s+export|\\.jasper-autonomy)\\b/i },
      { label: 'private screenshot reference', scope: 'returned-field', pattern: /\\bscreenshot\\b.*\\b(?:private|account|mailbox|email|calendar|personal)\\b/i },
    ];
    const fileInput = document.getElementById('checklistFile');
    const result = document.getElementById('result');

    fileInput.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      if (!file) {
        renderPending('No file selected yet.');
        return;
      }
      try {
        const text = await file.text();
        renderReport(parseChecklist(text), file.name);
      } catch (error) {
        renderFail(['Could not read checklist file: ' + error.message]);
      }
    });

    function parseChecklist(text) {
      const lines = String(text || '').split(/\\r?\\n/);
      const metadata = {};
      const checkboxItems = [];
      const returnedFieldTargets = [];
      let overallResult = 'UNKNOWN';
      let blockingIssue = '';

      lines.forEach((line, index) => {
        const metadataMatch = line.match(/^\\s*-\\s*([^:]+):\\s*(.*)$/);
        if (metadataMatch) {
          const key = metadataMatch[1].trim();
          const value = metadataMatch[2].trim();
          returnedFieldTargets.push({
            lineNumber: index + 1,
            text: key + ': ' + value,
          });
          if (requiredMetadata.includes(key) || artifactMetadataKeys.includes(key)) metadata[key] = value;
          if (/^Overall result$/i.test(key)) overallResult = normalizeResult(value);
          if (/^Blocking issue$/i.test(key)) blockingIssue = value;
        }

        const checkboxMatch = line.match(/^\\s*\\[( |x|X)\\]\\s+(.+?)\\s*$/);
        if (checkboxMatch) {
          checkboxItems.push({
            checked: checkboxMatch[1].toLowerCase() === 'x',
            label: checkboxMatch[2].trim(),
          });
        }
      });

      const missingMetadata = requiredMetadata.filter(key => !metadata[key]);
      const artifactMetadata = artifactMetadataKeys
        .map(key => ({ key, value: metadata[key] || '' }))
        .find(item => item.value);
      const uncheckedItems = checkboxItems.filter(item => !item.checked);
      const sensitiveEvidence = findSensitiveEvidence(lines, returnedFieldTargets);
      const issues = [];
      if (!/Jasper Alpha Clean Install Checklist/i.test(text)) issues.push('Checklist title is missing.');
      if (!checkboxItems.length) issues.push('Checklist has no checkbox evidence.');
      if (uncheckedItems.length) issues.push(uncheckedItems.length + ' checklist item(s) are not marked complete.');
      if (missingMetadata.length) issues.push('Missing tester metadata: ' + missingMetadata.join(', ') + '.');
      if (!artifactMetadata) issues.push('Missing artifact metadata: record the DMG filename or zip fallback filename tested.');
      if (overallResult !== 'PASS') issues.push('Overall result is ' + overallResult + '; expected PASS.');
      if (overallResult === 'PASS' && !blockingIssue) issues.push('PASS checklist must list Blocking issue: None or N/A.');
      if (overallResult === 'PASS' && blockingIssue && !/^(none|n\\/a|na|not applicable)$/i.test(blockingIssue)) {
        issues.push('PASS checklist still lists a blocking issue.');
      }
      if (sensitiveEvidence.length) {
        issues.push('Returned checklist includes sensitive evidence: ' + formatSensitiveEvidence(sensitiveEvidence) + '. Remove or redact it before returning evidence.');
      }

      return {
        valid: issues.length === 0,
        result: overallResult,
        checkboxCount: checkboxItems.length,
        checkedCount: checkboxItems.filter(item => item.checked).length,
        uncheckedItems: uncheckedItems.map(item => item.label),
        missingMetadata,
        artifact: artifactMetadata || null,
        blockingIssue,
        sensitiveEvidence,
        issues,
      };
    }

    function normalizeResult(value) {
      const normalized = String(value || '').trim().toUpperCase();
      if (/^PASS\\b/.test(normalized)) return 'PASS';
      if (/^FAIL\\b/.test(normalized)) return 'FAIL';
      return normalized || 'UNKNOWN';
    }

    function findSensitiveEvidence(lines, returnedFieldTargets) {
      const matches = [];
      const seen = new Set();
      const targets = lines.map((line, index) => ({
        lineNumber: index + 1,
        text: line,
        scope: 'global',
      })).concat(returnedFieldTargets.map(target => ({
        lineNumber: target.lineNumber,
        text: target.text,
        scope: 'returned-field',
      })));

      targets.forEach(target => {
        sensitiveEvidenceRules.forEach(rule => {
          if (rule.scope !== target.scope || !rule.pattern.test(target.text)) return;
          const key = rule.label + ':' + target.lineNumber;
          if (seen.has(key)) return;
          seen.add(key);
          matches.push({
            label: rule.label,
            lineNumber: target.lineNumber,
          });
        });
      });

      return matches;
    }

    function formatSensitiveEvidence(matches) {
      return matches.map(match => match.label + ' on line ' + match.lineNumber).join('; ');
    }

    function renderReport(report, fileName) {
      if (report.valid) {
        renderPass([
          'File: ' + fileName,
          'Checked items: ' + report.checkedCount + '/' + report.checkboxCount,
          'Artifact field: ' + report.artifact.key + ' = ' + report.artifact.value,
          'Blocking issue: ' + report.blockingIssue,
        ]);
        return;
      }
      const detail = report.issues.slice();
      if (report.uncheckedItems.length) {
        detail.push('Unchecked items: ' + report.uncheckedItems.join('; '));
      }
      renderFail(detail);
    }

    function renderPending(message) {
      result.className = 'result pending';
      result.innerHTML = '<div class="result-title">Waiting for checklist</div><p>' + escapeHtml(message) + '</p>';
    }

    function renderPass(items) {
      result.className = 'result pass';
      result.innerHTML = '<div class="result-title">PASS: checklist can be returned</div>' + renderList(items);
    }

    function renderFail(items) {
      result.className = 'result fail';
      result.innerHTML = '<div class="result-title">FAIL: fix the checklist before returning it</div>' + renderList(items);
    }

    function renderList(items) {
      return '<ul>' + items.map(item => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>';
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
  </script>
</body>
</html>
`;
}

function firstNonEmptyArray(arrays) {
  for (const value of arrays) {
    if (Array.isArray(value) && value.length) return value;
  }
  return [];
}

function jsonForHtml(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

async function readTextIfExists(filePath) {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return '';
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
    throw new Error(`Refusing to write outside clean-install tester packet directory: ${relativePath}`);
  }
  return target;
}

function isParentOrSame(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function main() {
  const options = parseCleanInstallTesterPacketArgs(process.argv.slice(2));
  const packet = await buildCleanInstallTesterPacket(options);
  const output = await writeCleanInstallTesterPacket(packet, options);
  console.log(JSON.stringify({
    ok: true,
    readyForCleanInstallTest: packet.readyForCleanInstallTest,
    artifact: packet.artifact,
    blockerCount: packet.blockers.length,
    blockers: packet.blockers,
    output,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
