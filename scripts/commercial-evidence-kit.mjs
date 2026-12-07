import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  buildCommercialOwnerActionPacket,
  parseCommercialOwnerActionPacketArgs,
} from './commercial-owner-action-packet.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';

export function parseCommercialEvidenceKitArgs(argv = []) {
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  return {
    ...parseCommercialOwnerActionPacketArgs(argv),
    outDir: values.get('--out-dir') || path.join(releaseRoot, `${appName}-commercial-evidence-kit`),
  };
}

export async function buildCommercialEvidenceKit(options = {}) {
  const packet = await buildCommercialOwnerActionPacket(options);
  const actions = new Map(packet.actions.map(action => [action.id, action]));
  const mapboxAction = actions.get('mapbox_review') || {};
  const mapboxNotApplicable = mapboxAction.status === 'ready'
    && /not shipped|not required|not-applicable/i.test(`${mapboxAction.title || ''} ${mapboxAction.currentState || ''} ${mapboxAction.doneWhen || ''}`);
  const files = [
    evidenceFile('README-FIRST.md', 'Commercial readiness evidence kit README', 'Release owner', commercialEvidenceKitReadme(packet)),
    evidenceFile('START-HERE.html', 'Browser-first commercial evidence kit start page', 'Release owner', [commercialEvidenceKitStartHereHtml(packet)]),
    evidenceFile('00-owner-request-messages.md', 'Copy-ready owner request messages', 'Release owner', ownerRequestMessages(packet)),
    evidenceFile('01-clean-mac-start-here.html', 'Browser-first clean-Mac install test handoff page', 'Release tester', [cleanMacStartHereHtml(packet, actions.get('clean_mac_install'))]),
    evidenceFile('01-clean-mac-install-checklist.txt', 'Clean-Mac install checklist', 'Release tester', cleanMacChecklistTemplate(packet, actions.get('clean_mac_install'))),
    evidenceFile('02-apple-signing-start-here.html', 'Browser-first Apple signing and notarization start page', 'Apple Developer account owner / release engineer', [appleSigningStartHereHtml(packet, actions.get('developer_id_signing'))]),
    evidenceFile('02-apple-signing-notarization-evidence.md', 'Apple signing and notarization evidence form', 'Apple Developer account owner / release engineer', appleSigningEvidenceForm(packet, actions.get('developer_id_signing'))),
    evidenceFile('03-google-oauth-start-here.html', 'Browser-first Google OAuth production setup start page', 'Google Cloud/OAuth app owner', [googleOAuthStartHereHtml(packet, actions.get('google_oauth'))]),
    evidenceFile('03-google-oauth-production-evidence.md', 'Google OAuth production evidence form', 'Google Cloud/OAuth app owner', googleOAuthEvidenceForm(packet, actions.get('google_oauth'))),
    evidenceFile('04-direct-download-hosting-evidence.md', 'Direct-download hosting evidence form', 'Release owner / web host owner', directDownloadHostingEvidenceForm(packet, actions.get('direct_download_hosting'))),
    evidenceFile(
      '05-mapbox-commercial-review-evidence.md',
      mapboxNotApplicable ? 'Third-party commercial review not applicable' : 'Mapbox commercial review evidence form',
      mapboxNotApplicable ? 'Release engineer' : 'Mapbox account owner / legal reviewer',
      mapboxEvidenceForm(packet, mapboxAction),
    ),
    evidenceFile('06-release-engineer-final-preflight.md', 'Release engineer final preflight form', 'Release engineer', finalPreflightForm(packet, actions)),
  ];

  return {
    schema: 'jasper.commercialEvidenceKit.v1',
    generatedAt: new Date().toISOString(),
    ready: packet.ready,
    artifact: packet.artifact,
    blockerCount: packet.blockerCount,
    blockers: packet.blockers,
    recommendedOrder: packet.recommendedOrder,
    files,
  };
}

export async function writeCommercialEvidenceKit(kit, options = {}) {
  const outDir = validateCommercialEvidenceKitOutDir(options.outDir || path.join(releaseRoot, `${appName}-commercial-evidence-kit`));
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  for (const file of kit.files) {
    await fs.writeFile(path.join(outDir, file.fileName), file.content, 'utf8');
  }
  const jsonPath = path.join(outDir, 'commercial-evidence-kit.json');
  const serializable = {
    ...kit,
    outputDir: outDir,
    files: kit.files.map(file => ({
      fileName: file.fileName,
      title: file.title,
      owner: file.owner,
      path: path.join(outDir, file.fileName),
    })),
  };
  await fs.writeFile(jsonPath, `${JSON.stringify(serializable, null, 2)}${os.EOL}`, 'utf8');
  return { outDir, jsonPath, files: serializable.files };
}

export function validateCommercialEvidenceKitOutDir(outDir) {
  const resolved = path.resolve(outDir);
  if (isParentOrSame(resolved, projectRoot)) {
    throw new Error(`Commercial evidence kit output directory cannot be the project root or a parent of it: ${resolved}`);
  }
  if (isParentOrSame(resolved, releaseRoot)) {
    throw new Error(`Commercial evidence kit output directory cannot be the release root or a parent of it: ${resolved}`);
  }
  return resolved;
}

function evidenceFile(fileName, title, owner, content) {
  return {
    fileName,
    title,
    owner,
    content: normalizeLines(content),
  };
}

function commercialEvidenceKitReadme(packet) {
  return [
    '# Jasper Commercial Readiness Evidence Kit',
    '',
    `Generated: ${packet.generatedAt}`,
    `Ready for paid beta: ${packet.ready ? 'YES' : 'NO'}`,
    `Artifact kind: ${packet.artifact.kind || 'unknown'}`,
    `Artifact: ${packet.artifact.fileName || 'unknown'}`,
    `SHA-256: ${packet.artifact.sha256 || 'unknown'}`,
    ...(packet.artifact.fallbackFileName
      ? [
          `Zip fallback: ${packet.artifact.fallbackFileName}`,
          `Zip fallback SHA-256: ${packet.artifact.fallbackSha256 || 'unknown'}`,
        ]
      : []),
    `Source: ${packet.artifact.sourceBranch || 'unknown'} ${packet.artifact.sourceCommit || ''}`.trim(),
    '',
    '## What This Is',
    '',
    'This folder turns Jasper paid-beta blockers into owner-specific evidence forms.',
    'Open `START-HERE.html` first for a browser page that routes each owner to the right file.',
    'Send each numbered file to the owner named in that file. They should complete the fields and return the file or the requested proof to the release engineer.',
    '',
    '## Current Blockers',
    '',
    ...(packet.blockers.length ? packet.blockers.map(blocker => `- ${blocker}`) : ['- None']),
    '',
    '## Files To Complete',
    '',
    '- `START-HERE.html`: browser-first routing page for the release owner.',
    '- `00-owner-request-messages.md`: copy-ready messages for outside owners and testers.',
    '- `01-clean-mac-start-here.html`: browser-first route for the clean-Mac tester handoff.',
    '- `01-clean-mac-install-checklist.txt`: fresh or near-fresh Mac install proof from a tester.',
    '- `02-apple-signing-start-here.html`: browser-first Apple signing route for the Apple Developer account owner.',
    '- `02-apple-signing-notarization-evidence.md`: Developer ID signing and notarization evidence.',
    '- `03-google-oauth-start-here.html`: browser-first route for Jasper-owned Google OAuth production setup.',
    '- `03-google-oauth-production-evidence.md`: Jasper-owned Google OAuth production setup evidence.',
    '- `04-direct-download-hosting-evidence.md`: Jasper-controlled HTTPS download-site publication and hash-verification evidence.',
    '- `05-mapbox-commercial-review-evidence.md`: Mapbox not-shipped proof, or Mapbox account/token/legal evidence if the dependency is reintroduced.',
    '- `06-release-engineer-final-preflight.md`: final release engineer validation steps after evidence is complete.',
    '',
    '## Do Not Include Secrets',
    '',
    '- Do not paste Apple passwords, app-specific passwords, private keys, certificate private material, Google OAuth client secrets, refresh tokens, API keys, third-party secret tokens, Gmail content, screenshots with private data, or local user data.',
    '- Evidence should use owner names, status, approval links, request IDs, public URLs, command results, and redacted screenshots where needed.',
    '',
    '## Final Validation',
    '',
    'After the owners return evidence, update the referenced compliance files and run:',
    '',
    '```bash',
    'npm run release:clean-install:check -- --checklist=/path/to/completed-clean-install-checklist.txt',
    'npm run release:alpha:mac:full -- --clean-install-checklist=/path/to/completed-clean-install-checklist.txt',
    'npm run release:alpha:mac:sign-preflight -- --allow-not-ready',
    'npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: Jasper Team (TEAMID)" --notary-profile=jasper-notary',
    'npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/',
    'npm run release:google-oauth:check',
    'npm run release:third-party:check',
    'npm run release:commercial-blockers:sync',
    'npm run release:paid-beta:preflight',
    '```',
    '',
    'Only share with paid beta users after `release:paid-beta:preflight` exits 0.',
    '',
  ];
}

function commercialEvidenceKitStartHereHtml(packet) {
  const sourceCommit = packet.artifact.sourceCommit ? String(packet.artifact.sourceCommit).slice(0, 7) : '';
  const sourceLabel = [packet.artifact.sourceBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const blockers = Array.isArray(packet.blockers) ? packet.blockers : [];
  const nextActions = Array.isArray(packet.ownerBrief?.nextActions) ? packet.ownerBrief.nextActions : [];
  const fileLinks = [
    {
      href: '00-owner-request-messages.md',
      label: 'Owner request messages',
      description: 'Copy-ready messages for testers, Apple, hosting, Google OAuth, and other owners.',
    },
    {
      href: '01-clean-mac-start-here.html',
      label: 'Clean-Mac start page',
      description: 'Browser page for the tester packet, checklist, validator, return rules, and privacy boundaries.',
    },
    {
      href: '01-clean-mac-install-checklist.txt',
      label: 'Clean-Mac install checklist',
      description: 'Tester evidence that Jasper installs without Terminal or developer tooling.',
    },
    {
      href: '02-apple-signing-start-here.html',
      label: 'Apple signing start page',
      description: 'Browser page for Developer ID, notary profile, safe evidence, and validation commands.',
    },
    {
      href: '02-apple-signing-notarization-evidence.md',
      label: 'Apple signing evidence',
      description: 'Developer ID, notarization, stapling, codesign, and Gatekeeper proof.',
    },
    {
      href: '03-google-oauth-start-here.html',
      label: 'Google OAuth start page',
      description: 'Browser page for production OAuth setup, policy URLs, Gmail scopes, and real redirect proof.',
    },
    {
      href: '03-google-oauth-production-evidence.md',
      label: 'Google OAuth evidence form',
      description: 'Production Google OAuth evidence fields for the compliance file.',
    },
    {
      href: '04-direct-download-hosting-evidence.md',
      label: 'Hosting evidence',
      description: 'HTTPS download-site publication and hosted preflight proof.',
    },
    {
      href: '05-mapbox-commercial-review-evidence.md',
      label: 'Third-party review evidence',
      description: 'Mapbox not-shipped proof or commercial review evidence if reintroduced.',
    },
    {
      href: '06-release-engineer-final-preflight.md',
      label: 'Final release preflight',
      description: 'Release engineer checklist after owner evidence is returned.',
    },
  ];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Start Here - Jasper Evidence Kit</title>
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
      font-size: clamp(30px, 6vw, 50px);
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
    .summary { max-width: 820px; margin-top: 16px; font-size: 17px; }
    .meta {
      display: grid;
      gap: 8px;
      margin-top: 18px;
      color: var(--muted);
      font-size: 14px;
    }
    .status-grid, .link-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
    }
    .status, .link-card, .action {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 16px;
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
    .link-card {
      display: grid;
      gap: 6px;
      min-height: 116px;
      color: var(--muted);
      text-decoration: none;
    }
    .link-card:hover {
      border-color: #9ab4dc;
      color: var(--ink);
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
    .blockers li {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 12px 14px;
      color: var(--muted);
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
    @media (max-width: 860px) {
      main { width: min(100% - 16px, 860px); padding: 16px 0; }
      header, section, footer { padding: 20px; }
      .status-grid, .link-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Jasper commercial evidence kit</p>
        <h1>Start Here</h1>
        <p class="summary">${escapeHtml(packet.ownerBrief?.summary || 'Route each evidence form to the right owner, collect proof, then run paid-beta readiness again.')}</p>
        <div class="meta">
          <div>Artifact: <code>${escapeHtml(packet.artifact.fileName || 'unknown')}</code></div>
          <div>SHA-256: <code>${escapeHtml(packet.artifact.sha256 || 'unknown')}</code></div>
          ${packet.artifact.fallbackFileName ? `<div>Zip fallback: <code>${escapeHtml(packet.artifact.fallbackFileName)}</code></div>` : ''}
          <div>Source: <code>${escapeHtml(sourceLabel || 'unknown')}</code></div>
        </div>
        <div class="status-grid" aria-label="Commercial readiness">
          <div class="status">
            <span class="status-label">Paid beta</span>
            <strong class="status-value ${packet.ready ? 'yes' : 'no'}">${packet.ready ? 'YES' : 'NO'}</strong>
          </div>
          <div class="status">
            <span class="status-label">Open blockers</span>
            <strong class="status-value ${blockers.length ? 'no' : 'yes'}">${blockers.length}</strong>
          </div>
          <div class="status">
            <span class="status-label">Owner routes</span>
            <strong class="status-value">${nextActions.length}</strong>
          </div>
        </div>
      </header>
      <section>
        <h2>Open These Files</h2>
        <div class="link-grid">
          ${fileLinks.map(link => `<a class="link-card" href="${escapeHtml(link.href)}">
            <span class="link-label">${escapeHtml(link.label)}</span>
            <span>${escapeHtml(link.description)}</span>
          </a>`).join('\n          ')}
        </div>
      </section>
      <section>
        <h2>Do These Next</h2>
        ${nextActions.length ? `<div class="actions">${nextActions.map((action, index) => ownerActionCard(action, index)).join('\n')}</div>` : '<p>All outside-owner handoffs are ready. Run the final release preflight.</p>'}
      </section>
      <section>
        <h2>Current Blockers</h2>
        ${blockers.length ? `<ul class="blockers">${blockers.map(blocker => `<li>${escapeHtml(blocker)}</li>`).join('\n')}</ul>` : '<p>No current paid-beta blockers in this evidence kit.</p>'}
      </section>
      <section>
        <h2>Privacy Rules</h2>
        <div class="warning">Do not add Apple passwords, certificate private material, OAuth client secrets, authorization codes, refresh tokens, provider API keys, Gmail content, screenshots with private data, local memory files, or personal files to this folder.</div>
      </section>
      <footer>
        This page is local to the evidence kit. Opening it does not upload files or contact Jasper.
      </footer>
    </article>
  </main>
</body>
</html>
`;
}

function ownerActionCard(action, index) {
  const targetFile = formFileForActionId(action.id);
  return `<article class="action">
  <h3>${index + 1}. ${escapeHtml(action.title || action.id || 'Owner action')}</h3>
  <div class="action-meta">Send to: ${escapeHtml(action.audience || 'Owner')}</div>
  <p>${escapeHtml(action.plainRequest || 'Complete the matching evidence form and return it to the release engineer.')}</p>
  ${targetFile ? `<div class="action-meta">Open file: <a href="${escapeHtml(targetFile)}">${escapeHtml(targetFile)}</a></div>` : ''}
  ${Array.isArray(action.send) && action.send.length ? `<div class="action-meta">Send files:</div><ul>${action.send.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : ''}
  ${Array.isArray(action.askFor) && action.askFor.length ? `<div class="action-meta">Ask them to return:</div><ul>${action.askFor.map(item => `<li>${escapeHtml(item)}</li>`).join('')}</ul>` : ''}
</article>`;
}

function formFileForActionId(id) {
  switch (id) {
    case 'clean_mac_install':
      return '01-clean-mac-start-here.html';
    case 'developer_id_signing':
      return '02-apple-signing-start-here.html';
    case 'google_oauth':
      return '03-google-oauth-start-here.html';
    case 'direct_download_hosting':
      return '04-direct-download-hosting-evidence.md';
    case 'mapbox_review':
      return '05-mapbox-commercial-review-evidence.md';
    case 'manifest_blockers':
    case 'paid_beta_preflight':
      return '06-release-engineer-final-preflight.md';
    default:
      return '';
  }
}

function ownerRequestMessages(packet) {
  const nextActions = packet.ownerBrief?.nextActions || [];
  const outsideActions = nextActions.filter(action => !['manifest_blockers', 'paid_beta_preflight'].includes(action.id));
  const messages = outsideActions.map(action => ownerRequestMessage(packet, action));
  return [
    '# Jasper Owner Request Messages',
    '',
    `Generated: ${packet.generatedAt}`,
    `Ready for paid beta: ${packet.ready ? 'YES' : 'NO'}`,
    `Source: ${packet.artifact.sourceBranch || 'unknown'} ${packet.artifact.sourceCommit || ''}`.trim(),
    '',
    '## How To Use',
    '',
    'Copy one message at a time and send it to the named owner after `npm run release:commercial:packet` completes.',
    'Attach only the files listed in that message. Do not attach the source repository, `.env` files, API keys, OAuth tokens, local mailbox data, local memory files, or screenshots containing private data.',
    'Ask each owner to return the listed proof, not credentials or private secrets.',
    'Path note: file paths use the generated `release/alpha/` layout. If you are working from `Jasper Alpha-commercial-handoff.zip`, find the same file names under `artifact/`, `owner-actions/`, or `tester-packet/`; the direct-download site archive is generated next to the handoff archive.',
    '',
    ...(messages.length
      ? messages.flat()
      : [
          '## No Outside Owner Requests',
          '',
          'Open issues: none',
          '',
          'All outside-owner handoffs are ready. The release engineer should run the final preflight gates listed in `06-release-engineer-final-preflight.md`.',
          '',
        ]),
  ];
}

function ownerRequestMessage(packet, action) {
  const subject = ownerRequestSubject(action.id, action.title);
  const context = ownerRequestContext(action.id, action.title);
  const safeSend = action.send?.length ? action.send : ['See the matching evidence form in this kit.'];
  const askFor = action.askFor?.length ? action.askFor : [action.plainRequest || 'Return the completed evidence form.'];
  const afterReturn = action.afterReturn?.length ? action.afterReturn : ['Return the completed evidence to the Jasper release engineer.'];
  return [
    `## ${subject}`,
    '',
    `To: ${action.audience}`,
    `Subject: ${subject}`,
    '',
    'Message:',
    '',
    `Hi - I need your help with Jasper commercial readiness for ${context}.`,
    '',
    action.plainRequest || 'Please complete the requested evidence and send it back to the Jasper release engineer.',
    '',
    'Files or links I am sending:',
    ...safeSend.map(item => `- ${item}`),
    '',
    'Please return:',
    ...askFor.map(item => `- ${item}`),
    '',
    'Please do not send:',
    '- passwords, private keys, exported certificates, OAuth client secrets, authorization codes, refresh tokens, API keys, mailbox contents, local memory files, or screenshots with private data',
    '',
    'After you send the evidence back, the release engineer will:',
    ...afterReturn.map(item => `- ${item}`),
    '',
    `Artifact under review: ${packet.artifact.fileName || 'unknown'}`,
    `Artifact SHA-256: ${packet.artifact.sha256 || 'unknown'}`,
    ...(packet.artifact.fallbackFileName
      ? [
          `Zip fallback: ${packet.artifact.fallbackFileName}`,
          `Zip fallback SHA-256: ${packet.artifact.fallbackSha256 || 'unknown'}`,
        ]
      : []),
    '',
  ];
}

function ownerRequestContext(id, title) {
  switch (id) {
    case 'clean_mac_install':
      return 'the clean-Mac install test';
    case 'developer_id_signing':
      return 'Developer ID signing and notarization';
    case 'direct_download_hosting':
      return 'direct-download hosting';
    case 'google_oauth':
      return 'Google OAuth production setup';
    default:
      return title || 'this release gate';
  }
}

function ownerRequestSubject(id, title) {
  switch (id) {
    case 'clean_mac_install':
      return 'Jasper clean-Mac install test evidence needed';
    case 'developer_id_signing':
      return 'Jasper Developer ID signing and notarization evidence needed';
    case 'direct_download_hosting':
      return 'Jasper direct-download hosting evidence needed';
    case 'google_oauth':
      return 'Jasper Google OAuth production evidence needed';
    default:
      return `Jasper commercial readiness evidence needed: ${title}`;
  }
}

function directDownloadHostingEvidenceForm(packet, action = {}) {
  return [
    '# Direct-Download Hosting Evidence',
    '',
    `Owner: ${action.owner || 'Release owner / web host owner'}`,
    `Current state: ${action.currentState || 'Unknown'}`,
    'Target evidence file: `release/alpha/Jasper Alpha-direct-download-host-preflight.json`',
    '',
    '## Distribution Boundary',
    '',
    '- Jasper Alpha is distributed as a direct-download Mac app from a Jasper-controlled HTTPS website.',
    '- The website hosts static files only. Jasper itself still runs locally on the user Mac after download.',
    '- The hosted files must match the local release manifest SHA-256 values before the URL is used for paid beta.',
    '',
    '## Owner Setup Checklist',
    '',
    '- [ ] `npm run release:commercial:packet` has generated the latest `release/alpha/Jasper Alpha-direct-download-site.zip` archive.',
    '- [ ] `npm run release:direct-download:site-archive-check` returns ready=true for the exact archive before upload.',
    '- [ ] `Jasper Alpha-direct-download-site.zip` was uploaded to the Jasper-controlled HTTPS host and extracted unchanged.',
    '- [ ] The nested `Jasper Alpha-download-page/` folder is reachable as a public HTTPS URL.',
    '- [ ] `privacy.html`, `terms.html`, and `gmail-data-use.html` are reachable from the same hosted folder.',
    '- [ ] The primary DMG, zip fallback, checksum files, and release evidence files are reachable at the relative links in the hosted manifest.',
    '- [ ] The hosted preflight was run without `--skip-artifact-hash` for final paid-beta evidence.',
    '',
    '## Evidence Fields',
    '',
    '- Hosted download-page URL:',
    '- Hosted privacy URL:',
    '- Hosted terms URL:',
    '- Hosted Gmail data-use URL:',
    '- Hosted DMG URL:',
    `- DMG SHA-256: ${packet.artifact.sha256 || ''}`,
    ...(packet.artifact.fallbackFileName
      ? [`- Zip fallback SHA-256: ${packet.artifact.fallbackSha256 || ''}`]
      : []),
    '- Hosted direct-download preflight result:',
    '- Hosted direct-download preflight report path:',
    '- Date approved:',
    '- Owner:',
    '',
    '## Safe Evidence',
    '',
    '- Include public HTTPS URLs, command output showing `ready: true`, artifact file names, artifact SHA-256 values, approval date, and owner.',
    '- Do not include `.env.local`, API keys, OAuth secrets, refresh tokens, mailbox data, local memory files, private screenshots, or local user data.',
    '',
    '## Done When',
    '',
    action.doneWhen || 'The hosted direct-download preflight report is ready=true and verifies hosted pages, manifest, artifacts, checksums, and release evidence.',
    '',
    '## Validation Commands',
    '',
    '```bash',
    'npm run release:commercial:packet',
    'npm run release:direct-download:site-archive-check',
    'npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/',
    'npm run release:paid-beta:report',
    '```',
    '',
    openIssues(action),
  ];
}

function cleanMacStartHereHtml(packet, action = {}) {
  const issues = Array.isArray(action.issues) ? action.issues : [];
  const sourceCommit = packet.artifact.sourceCommit ? String(packet.artifact.sourceCommit).slice(0, 7) : '';
  const sourceLabel = [packet.artifact.sourceBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const testerSteps = [
    'Send the focused clean-install tester packet, not the source repo or the full commercial handoff.',
    'Use a fresh or near-fresh Mac profile with no Jasper repo checkout and no developer setup.',
    'Open START-HERE.html inside the tester packet before opening the app artifact.',
    'Install from the primary DMG. Use the zip fallback only if the release owner asks for it or the DMG is unavailable.',
    'Fill out the bundled clean-install checklist while testing.',
    'Open VALIDATE-CHECKLIST.html locally and return the checklist only after PASS, or return the listed FAIL issues.',
  ];
  const returnProof = [
    'Completed Jasper Alpha Clean Install Checklist.txt',
    'Validator result from VALIDATE-CHECKLIST.html showing PASS, or the listed FAIL issues',
    'Mac model, macOS version, date, tester name, and tester email or team',
    'Optional redacted screenshot of macOS warnings or setup failures',
    'Optional redacted diagnostics bundle path or request id if Jasper generated one',
  ];
  const commands = [
    'npm run release:clean-install:check -- --checklist=/path/to/completed-clean-install-checklist.txt',
    'npm run release:alpha:mac:full -- --clean-install-checklist=/path/to/completed-clean-install-checklist.txt --release-branch=main',
    'npm run release:commercial:packet',
    'npm run release:paid-beta:report',
  ];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Clean-Mac Install Test - Jasper Commercial Evidence</title>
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
      --red-bg: #fff1f0;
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
      font-size: clamp(30px, 6vw, 50px);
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
    .summary { max-width: 820px; margin-top: 16px; font-size: 17px; }
    .grid, .two-col {
      display: grid;
      gap: 12px;
    }
    .grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      margin-top: 20px;
    }
    .two-col { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .card, .issue, .command, .link-card {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 14px 16px;
    }
    .label {
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .value {
      display: block;
      margin-top: 5px;
      font-size: 18px;
      font-weight: 900;
    }
    .no { color: var(--red); }
    .yes { color: var(--green); }
    .list {
      display: grid;
      gap: 10px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .list ul {
      margin: 8px 0 0;
      padding-left: 20px;
      color: var(--muted);
    }
    .issue {
      border-color: #ffc9c4;
      background: var(--red-bg);
      color: #7a271a;
    }
    .command {
      background: #ffffff;
      color: var(--ink);
    }
    .link-card {
      display: block;
      color: var(--blue-dark);
      font-weight: 800;
      text-decoration: none;
    }
    .link-card span {
      display: block;
      margin-top: 6px;
      color: var(--muted);
      font-weight: 500;
    }
    .warning {
      border: 1px solid #ffd98a;
      border-radius: 8px;
      background: var(--amber-bg);
      color: #5c3b00;
      padding: 14px 16px;
      font-weight: 700;
    }
    a { color: var(--blue-dark); font-weight: 800; }
    @media (max-width: 860px) {
      main { width: min(100% - 16px, 860px); padding: 16px 0; }
      header, section, footer { padding: 20px; }
      .grid, .two-col { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Clean-Mac install test handoff</p>
        <h1>Prove Jasper Installs For A Normal Mac User</h1>
        <p class="summary">Use this page to route the clean-install test without asking the tester to use Terminal, install Node, clone the repo, create Google Cloud credentials, or handle developer setup.</p>
        <div class="grid">
          <div class="card">
            <span class="label">Current state</span>
            <span class="value ${action.status === 'ready' ? 'yes' : 'no'}">${escapeHtml(action.status === 'ready' ? 'READY' : 'BLOCKED')}</span>
          </div>
          <div class="card">
            <span class="label">Artifact</span>
            <span class="value">${escapeHtml(packet.artifact.fileName || 'unknown')}</span>
          </div>
          <div class="card">
            <span class="label">Source</span>
            <span class="value">${escapeHtml(sourceLabel || 'unknown')}</span>
          </div>
        </div>
      </header>
      <section>
        <h2>What To Send The Tester</h2>
        <div class="two-col">
          <a class="link-card" href="../Jasper%20Alpha-clean-install-tester-packet.zip">
            Jasper Alpha-clean-install-tester-packet.zip
            <span>Focused packet for a nontechnical tester. Use this instead of sending the source repo or the full handoff folder.</span>
          </a>
          <a class="link-card" href="01-clean-mac-install-checklist.txt">
            01-clean-mac-install-checklist.txt
            <span>Evidence-kit copy of the checklist fields and return rules.</span>
          </a>
        </div>
        <p class="summary">If this page is opened from <code>Jasper Alpha-commercial-handoff</code>, the top-level handoff page also links to <code>tester-packet/Jasper Alpha-clean-install-tester-packet/START-HERE.html</code>.</p>
      </section>
      <section>
        <h2>Tester Flow</h2>
        <ul class="list">
          ${testerSteps.map((step, index) => `<li class="card"><strong>${index + 1}. ${escapeHtml(step)}</strong></li>`).join('')}
        </ul>
      </section>
      <section>
        <h2>Return Proof</h2>
        <ul class="list">
          ${returnProof.map(item => `<li class="card">${escapeHtml(item)}</li>`).join('')}
        </ul>
      </section>
      <section>
        <h2>Current Open Issues</h2>
        ${issues.length
          ? `<ul class="list">${issues.map(issue => `<li class="issue">${escapeHtml(issue)}</li>`).join('')}</ul>`
          : '<div class="card"><strong class="yes">Open issues: none</strong></div>'}
      </section>
      <section>
        <h2>Release Engineer Commands After Return</h2>
        <ul class="list">
          ${commands.map(command => `<li class="command"><code>${escapeHtml(command)}</code></li>`).join('')}
        </ul>
      </section>
      <section>
        <h2>Do Not Collect Secrets</h2>
        <div class="warning">Do not ask the tester to send API keys, OAuth tokens, authorization codes, refresh tokens, Gmail content, screenshots with private data, local memory files, .env files, personal documents, or account credentials.</div>
      </section>
      <footer>
        This page is local to the commercial evidence kit. Opening it does not upload files or contact Jasper.
      </footer>
    </article>
  </main>
</body>
</html>
`;
}

function cleanMacChecklistTemplate(packet, action = {}) {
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
    `Artifact under test: ${packet.artifact.fileName || 'unknown'}`,
    `Artifact kind: ${packet.artifact.kind || 'unknown'}`,
    `SHA-256: ${packet.artifact.sha256 || 'unknown'}`,
    ...(packet.artifact.fallbackFileName
      ? [
          `Zip fallback: ${packet.artifact.fallbackFileName}`,
          `Zip fallback SHA-256: ${packet.artifact.fallbackSha256 || 'unknown'}`,
        ]
      : []),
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
    '[ ] Jasper window opened within 30 seconds.',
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
    '- Overall result: FAIL',
    '- Blocking issue:',
    '- Confusing step:',
    '- Screenshot or diagnostic bundle path, if any:',
    '- Notes:',
    '',
    openIssues(action),
  ];
}

function appleSigningStartHereHtml(packet, action = {}) {
  const issues = Array.isArray(action.issues) ? action.issues : [];
  const sourceCommit = packet.artifact.sourceCommit ? String(packet.artifact.sourceCommit).slice(0, 7) : '';
  const sourceLabel = [packet.artifact.sourceBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const commands = [
    'npm run release:alpha:mac:sign-preflight -- --allow-not-ready',
    'security find-identity -p codesigning -v',
    'xcrun notarytool store-credentials jasper-notary',
    'npm run release:alpha:mac:full',
    'npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: Jasper Team (TEAMID)" --notary-profile=jasper-notary',
    'npm run release:paid-beta:report',
  ];
  const returnedProof = [
    'Developer ID Application identity common name and Team ID',
    'Notary keychain profile name, without Apple account credentials',
    'Notary submission ID and accepted result',
    'Stapler validation result',
    'codesign verification result',
    'Gatekeeper spctl acceptance result',
    'Current artifact name and SHA-256',
  ];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Apple Signing - Jasper Commercial Evidence</title>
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
      font-size: clamp(30px, 6vw, 50px);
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
    .summary { max-width: 820px; margin-top: 16px; font-size: 17px; }
    .grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
      margin-top: 20px;
    }
    .card, .issue, .command {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 14px 16px;
    }
    .label {
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .value {
      display: block;
      margin-top: 5px;
      font-size: 18px;
      font-weight: 900;
    }
    .no { color: var(--red); }
    .yes { color: var(--green); }
    .list {
      display: grid;
      gap: 10px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .issue {
      border-color: #ffc9c4;
      background: var(--red-bg);
      color: #7a271a;
    }
    .command {
      background: #ffffff;
      color: var(--ink);
    }
    .two-col {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 12px;
    }
    .warning {
      border: 1px solid #ffd98a;
      border-radius: 8px;
      background: var(--amber-bg);
      color: #5c3b00;
      padding: 14px 16px;
      font-weight: 700;
    }
    a { color: var(--blue-dark); font-weight: 800; }
    @media (max-width: 860px) {
      main { width: min(100% - 16px, 860px); padding: 16px 0; }
      header, section, footer { padding: 20px; }
      .grid, .two-col { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Apple Developer ID handoff</p>
        <h1>Sign And Notarize Jasper</h1>
        <p class="summary">Use this page to unblock the direct-download Mac artifact. Jasper is not going through the Mac App Store at this stage; paid beta needs Developer ID signing, notarization, stapling, and Gatekeeper acceptance.</p>
        <div class="grid">
          <div class="card">
            <span class="label">Current state</span>
            <span class="value no">${escapeHtml(action.status === 'ready' ? 'READY' : 'BLOCKED')}</span>
          </div>
          <div class="card">
            <span class="label">Artifact</span>
            <span class="value">${escapeHtml(packet.artifact.fileName || 'unknown')}</span>
          </div>
          <div class="card">
            <span class="label">Source</span>
            <span class="value">${escapeHtml(sourceLabel || 'unknown')}</span>
          </div>
        </div>
      </header>
      <section>
        <h2>What The Apple Owner Must Provide</h2>
        <div class="two-col">
          <div class="card">
            <h3>Required setup</h3>
            <ul>
              <li>Jasper Apple Developer Program team access.</li>
              <li>A Developer ID Application certificate for that team.</li>
              <li>The certificate and private key installed only on the release Mac or locked CI signing keychain.</li>
              <li>A notarytool keychain profile such as <code>jasper-notary</code>.</li>
            </ul>
          </div>
          <div class="card">
            <h3>Returned proof</h3>
            <ul>
              ${returnedProof.map(item => `<li>${escapeHtml(item)}</li>`).join('')}
            </ul>
          </div>
        </div>
      </section>
      <section>
        <h2>Current Open Issues</h2>
        ${issues.length
          ? `<ul class="list">${issues.map(issue => `<li class="issue">${escapeHtml(issue)}</li>`).join('')}</ul>`
          : '<div class="card"><strong class="yes">Open issues: none</strong></div>'}
      </section>
      <section>
        <h2>Validation Commands</h2>
        <ul class="list">
          ${commands.map(command => `<li class="command"><code>${escapeHtml(command)}</code></li>`).join('')}
        </ul>
      </section>
      <section>
        <h2>Evidence Form</h2>
        <p>After signing evidence is returned, copy the approved fields into <a href="02-apple-signing-notarization-evidence.md">02-apple-signing-notarization-evidence.md</a> and then into <code>docs/compliance/jasper-alpha-signing-notarization.md</code> before running paid-beta readiness again.</p>
      </section>
      <section>
        <h2>Do Not Collect Secrets</h2>
        <div class="warning">Do not send or store Apple account passwords, app-specific passwords, App Store Connect API private keys, certificate private keys, exported .p12 files, keychain exports, Developer Portal cookies, provider API keys, OAuth secrets, or local user data.</div>
      </section>
      <footer>
        This page is local to the commercial evidence kit. Opening it does not upload files or contact Jasper.
      </footer>
    </article>
  </main>
</body>
</html>
`;
}

function appleSigningEvidenceForm(packet, action = {}) {
  return [
    '# Apple Signing And Notarization Evidence',
    '',
    `Owner: ${action.owner || 'Apple Developer account owner / release engineer'}`,
    `Current state: ${action.currentState || 'Unknown'}`,
    'Target evidence file: `docs/compliance/jasper-alpha-signing-notarization.md`',
    '',
    '## Distribution Boundary',
    '',
    '- Jasper Alpha is a direct-download Mac app at this stage, not a Mac App Store submission.',
    `- Primary artifact under test: ${packet.artifact.fileName || 'unknown'} (${packet.artifact.kind || 'unknown'}).`,
    ...(packet.artifact.fallbackFileName
      ? [`- Zip fallback for smoke tests and recovery: ${packet.artifact.fallbackFileName}.`]
      : []),
    '- The app runs locally on the user Mac; cloud AI providers and OAuth connectors are used only when the user connects them.',
    '- Paid beta requires a Developer ID Application certificate owned by Jasper. Apple Development certificates are not sufficient for downloadable commercial distribution.',
    '- Users should be able to open Jasper without Terminal or developer tools after Gatekeeper accepts the signed, notarized artifact.',
    '',
    '## Owner Setup Checklist',
    '',
    '- [ ] Jasper Apple Developer Program team and Team ID are confirmed.',
    '- [ ] `npm run release:alpha:mac:sign-preflight -- --allow-not-ready` has been run and any missing Developer ID/notary profile issues are resolved.',
    '- [ ] Developer ID Application certificate is created or confirmed for the Jasper team.',
    '- [ ] Certificate and private key are installed only in the release Mac login keychain or locked CI signing keychain.',
    '- [ ] Notary credentials are stored in a macOS keychain profile named `jasper-notary`.',
    '- [ ] `security find-identity -p codesigning -v` shows a `Developer ID Application` identity for Jasper.',
    '- [ ] `build/entitlements.mac.plist` matches the Electron hardened-runtime requirements.',
    '- [ ] The real signing flow is run after the release artifact is rebuilt.',
    '- [ ] Notary result is accepted, the ticket is stapled, and Gatekeeper assessment accepts the app.',
    '',
    '## Evidence Fields',
    '',
    '- Artifact tested:',
    '- Artifact SHA-256:',
    '- Architecture:',
    '- App bundle path:',
    '- Apple Developer team owner:',
    '- Apple Developer Team ID:',
    '- Developer ID Application certificate common name:',
    '- Certificate expiration date:',
    '- Build machine or CI runner:',
    '- Notary keychain profile name:',
    '- Hardened runtime status:',
    '- Notary submission ID:',
    '- Notary result:',
    '- Staple result:',
    '- `codesign --verify --deep --strict` result:',
    '- `spctl -a -vv --type execute` result:',
    '- Manifest signing status:',
    '- Paid-beta readiness report result:',
    '- Date approved:',
    '- Owner:',
    '',
    '## Safe Evidence',
    '',
    '- Include artifact name, artifact SHA-256, Team ID, certificate common name, certificate expiration date, notarization request ID, accepted notary result, stapler validation output, codesign verification output, Gatekeeper acceptance output, approval date, and owner.',
    '- Redact local usernames, home-directory paths, Apple account emails, and unrelated machine inventory if they appear in screenshots or logs.',
    '',
    '## Never Include',
    '',
    '- Apple account password.',
    '- Apple app-specific password.',
    '- App Store Connect API private key.',
    '- Certificate private key or exported `.p12` file.',
    '- Keychain export.',
    '- Developer portal session cookies.',
    '',
    '## Done When',
    '',
    action.doneWhen || 'The packaged app verifies with codesign, spctl accepts it, and the release manifest signing status is developer-id-notarized.',
    '',
    '## Validation Commands',
    '',
    '```bash',
    'npm run release:alpha:mac:sign-preflight -- --allow-not-ready',
    'npm run release:alpha:mac:sign-notarize -- --dry-run',
    'security find-identity -p codesigning -v',
    'xcrun notarytool store-credentials jasper-notary',
    'npm run release:alpha:mac:full',
    'npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: Jasper Team (TEAMID)" --notary-profile=jasper-notary',
    'npm run release:paid-beta:report',
    '```',
    '',
    openIssues(action),
  ];
}

function googleOAuthStartHereHtml(packet, action = {}) {
  const issues = Array.isArray(action.issues) ? action.issues : [];
  const sourceCommit = packet.artifact.sourceCommit ? String(packet.artifact.sourceCommit).slice(0, 7) : '';
  const sourceLabel = [packet.artifact.sourceBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const setupSteps = [
    'Use a Jasper-owned public Google OAuth app in a Jasper-owned production Google Cloud project. Normal users should only approve access in Google.',
    'Prepare the five policy-only pages independently of app artifacts: homepage, privacy, terms, Gmail data use and support (docs/jasper-free-beta-launch.md). After owner/legal review and explicit policy publication authorization, host only the approved HTML on Jasper-controlled HTTPS URLs.',
    'Record manual policy-host-verification.json evidence with each final URL, fetch timestamp, status and served SHA-256 matching the approved policy-page-manifest.json. Policy hosting does not approve an app release or Google verification.',
    'Configure the OAuth client with the exact packaged-app callback URI shown on this page.',
    'Record the Gmail scopes Jasper actually ships and attach scope justifications.',
    'Complete Google verification or security-assessment evidence where Google requires it.',
    'Run a real beta test account through Connect Gmail until Jasper reaches GMAIL CONNECTED.',
  ];
  const requiredScopes = [
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.modify',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.send',
  ];
  const returnedProof = [
    'Production Google Cloud project name and OAuth client owner',
    'Published consent screen status and verified domain status',
    'Authorized redirect URI list including http://127.0.0.1:8787/oauth/gmail/callback',
    'Hosted homepage, privacy, terms, Gmail data-use and support URLs',
    'policy-host-verification.json and matching approved policy-page-manifest.json; actual owner/legal approval retained separately',
    'Gmail scope justification link or approval evidence',
    'Google verification request, approval, or restricted-scope assessment status',
    'Real test-account result showing Google redirected back and Jasper reached GMAIL CONNECTED',
  ];
  const commands = [
    'npm run release:direct-download:page -- --policy-only --owner-config=/path/to/owner-policy.json --out-dir=/path/to/new-empty-policy-directory',
    'npm run release:google-oauth:check -- --allow-not-ready',
    'npm run release:google-oauth:check',
    'npm run release:paid-beta:report',
  ];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Google OAuth - Jasper Commercial Evidence</title>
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
      --red-bg: #fff1f0;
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
      font-size: clamp(30px, 6vw, 50px);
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
    .summary { max-width: 820px; margin-top: 16px; font-size: 17px; }
    .grid, .two-col {
      display: grid;
      gap: 12px;
    }
    .grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
      margin-top: 20px;
    }
    .two-col { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .card, .issue, .command {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 14px 16px;
    }
    .label {
      color: var(--muted);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .value {
      display: block;
      margin-top: 5px;
      font-size: 18px;
      font-weight: 900;
    }
    .no { color: var(--red); }
    .yes { color: var(--green); }
    .list {
      display: grid;
      gap: 10px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .card ul {
      margin: 8px 0 0;
      padding-left: 20px;
      color: var(--muted);
    }
    .issue {
      border-color: #ffc9c4;
      background: var(--red-bg);
      color: #7a271a;
    }
    .command {
      background: #ffffff;
      color: var(--ink);
    }
    .warning {
      border: 1px solid #ffd98a;
      border-radius: 8px;
      background: var(--amber-bg);
      color: #5c3b00;
      padding: 14px 16px;
      font-weight: 700;
    }
    a { color: var(--blue-dark); font-weight: 800; }
    @media (max-width: 860px) {
      main { width: min(100% - 16px, 860px); padding: 16px 0; }
      header, section, footer { padding: 20px; }
      .grid, .two-col { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <p class="eyebrow">Google OAuth production handoff</p>
        <h1>Make Gmail Connect Work For Normal Users</h1>
        <p class="summary">Use this page to finish the Jasper-owned public Google OAuth app. Users should not create Google Cloud projects, register redirect URIs, or paste OAuth configuration just to connect Gmail.</p>
        <div class="grid">
          <div class="card">
            <span class="label">Current state</span>
            <span class="value ${action.status === 'ready' ? 'yes' : 'no'}">${escapeHtml(action.status === 'ready' ? 'READY' : 'BLOCKED')}</span>
          </div>
          <div class="card">
            <span class="label">Required callback</span>
            <span class="value">127.0.0.1</span>
          </div>
          <div class="card">
            <span class="label">Source</span>
            <span class="value">${escapeHtml(sourceLabel || 'unknown')}</span>
          </div>
        </div>
      </header>
      <section>
        <h2>Production Setup Boundary</h2>
        <div class="two-col">
          <div class="card">
            <h3>User responsibility</h3>
            <ul>
              <li>Click Connect Gmail inside Jasper.</li>
              <li>Review the Google consent screen.</li>
              <li>Approve access only if comfortable.</li>
              <li>Revoke access later from Google account settings or Jasper offboarding.</li>
            </ul>
          </div>
          <div class="card">
            <h3>Jasper owner responsibility</h3>
            <ul>
              ${setupSteps.map(step => `<li>${escapeHtml(step)}</li>`).join('')}
            </ul>
          </div>
        </div>
      </section>
      <section>
        <h2>Required OAuth Values</h2>
        <div class="two-col">
          <div class="card">
            <h3>Callback URI</h3>
            <p><code>http://127.0.0.1:8787/oauth/gmail/callback</code></p>
          </div>
          <div class="card">
            <h3>Policy pages</h3>
            <ul>
              <li><code>index.html</code> (homepage)</li>
              <li><code>privacy.html</code></li>
              <li><code>terms.html</code></li>
              <li><code>gmail-data-use.html</code></li>
              <li><code>support.html</code></li>
            </ul>
            <p>Use a separate policy-only directory. Retain approved output unchanged; generate any revision in a new empty directory. No installer publication is required.</p>
          </div>
        </div>
      </section>
      <section>
        <h2>Gmail Scopes</h2>
        <ul class="list">
          ${requiredScopes.map(scope => `<li class="card"><code>${escapeHtml(scope)}</code></li>`).join('')}
        </ul>
      </section>
      <section>
        <h2>Returned Proof</h2>
        <ul class="list">
          ${returnedProof.map(item => `<li class="card">${escapeHtml(item)}</li>`).join('')}
        </ul>
      </section>
      <section>
        <h2>Current Open Issues</h2>
        ${issues.length
          ? `<ul class="list">${issues.map(issue => `<li class="issue">${escapeHtml(issue)}</li>`).join('')}</ul>`
          : '<div class="card"><strong class="yes">Open issues: none</strong></div>'}
      </section>
      <section>
        <h2>Validation Commands</h2>
        <p>Follow docs/jasper-free-beta-launch.md for draft preparation and actual approval. Policy-only hosted verification is manual; the app artifact host check does not validate this directory.</p>
        <ul class="list">
          ${commands.map(command => `<li class="command"><code>${escapeHtml(command)}</code></li>`).join('')}
        </ul>
        <p>Only when separately publishing the app download site, run <code>npm run release:direct-download:site-archive-check</code> and <code>npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/</code> against its matching artifact bundle. Those checks remain required for app distribution.</p>
      </section>
      <section>
        <h2>Evidence Form</h2>
        <p>After Google OAuth evidence is returned, copy the approved fields into <a href="03-google-oauth-production-evidence.md">03-google-oauth-production-evidence.md</a> and then into <code>docs/compliance/jasper-alpha-google-oauth-production.md</code> before running paid-beta readiness again.</p>
      </section>
      <section>
        <h2>Do Not Collect Secrets</h2>
        <div class="warning">Do not ask owners or testers to send OAuth client secrets, authorization codes, refresh tokens, Gmail message content, mailbox screenshots, provider API keys, cookies, browser sessions, local memory files, .env files, or screenshots with private data.</div>
      </section>
      <footer>
        This page is local to the commercial evidence kit. Opening it does not upload files or contact Jasper.
      </footer>
    </article>
  </main>
</body>
</html>
`;
}

function googleOAuthEvidenceForm(packet, action = {}) {
  return [
    '# Google OAuth Production Evidence',
    '',
    `Owner: ${action.owner || 'Google Cloud/OAuth app owner'}`,
    `Current state: ${action.currentState || 'Unknown'}`,
    'Target evidence file: `docs/compliance/jasper-alpha-google-oauth-production.md`',
    '',
    '## Production Setup Values',
    '',
    '- Product: Jasper Alpha direct-download Mac app.',
    '- Commercial OAuth app: Jasper-owned public Google OAuth app.',
    '- Normal user responsibility: approve access in Google only; users must not create Google Cloud projects, OAuth clients, client secrets, or redirect URIs.',
    '- OAuth redirect URI required by the packaged local agent: `http://127.0.0.1:8787/oauth/gmail/callback`.',
    '- OAuth flow: authorization code. Jasper supports PKCE when no client secret is configured; if a client secret is required for the chosen OAuth client type, store it only in the Jasper-owned secret path and do not bundle it in the app or evidence kit.',
    '- Gmail scopes requested by the shipped feature set:',
    '  - `https://www.googleapis.com/auth/gmail.readonly`',
    '  - `https://www.googleapis.com/auth/gmail.modify`',
    '  - `https://www.googleapis.com/auth/gmail.compose`',
    '  - `https://www.googleapis.com/auth/gmail.send`',
    '',
    '## Generated Policy Page Starting Point',
    '',
    'Policy preparation can precede any app release. Follow `docs/jasper-free-beta-launch.md` and run `npm run release:direct-download:page -- --policy-only --owner-config=/path/to/owner-policy.json --out-dir=/path/to/new-empty-policy-directory`. This produces `index.html` (homepage), `privacy.html`, `terms.html`, `gmail-data-use.html`, `support.html` and a separate `policy-page-manifest.json` without an installer.',
    'After actual owner/legal approval and explicit policy publication authorization, host only the approved five HTML pages. Retain `policy-host-verification.json` with each final URL, fetch timestamp, status and served SHA-256 matching the approved manifest. Preserve approved directories; revisions use a new empty directory. Keep actual approval evidence separately. Policy hosting is not app release approval or Google verification.',
    '',
    'Only for separately approved app distribution, the commercial packet also generates a host-ready `Jasper Alpha-direct-download-site.zip` archive that contains the app artifacts, checksums, release evidence, and static pages the release owner can review, approve, upload, and extract on a Jasper-controlled HTTPS site:',
    '',
    '- `Jasper Alpha-download-page/`: nested public download page folder for the download page, privacy page, terms page, Gmail data-use page, icon, and public manifest.',
    '- `privacy.html`: local-first privacy notice, provider/cloud behavior, diagnostics, deletion, and revocation.',
    '- `terms.html`: direct-download alpha terms, user-owned provider access, risky capability controls, and limitations.',
    '- `gmail-data-use.html`: Gmail scope justification, data-use rules, storage, diagnostics, sharing limits, and revocation.',
    '',
    'These files are a publication starting point. They do not make Google OAuth ready by themselves; the owner must host approved HTTPS URLs, complete Google verification, and attach real redirect proof.',
    'For that separate artifact-site publication only, run `npm run release:direct-download:site-archive-check` before upload to prove the archive extracts and passes local host validation. Then upload `Jasper Alpha-direct-download-site.zip` and extract it without changing its relative layout. After hosting it, run `npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/` to prove the hosted pages, manifest, artifacts, checksums, and release evidence match the local release packet.',
    '',
    '## Owner Setup Checklist',
    '',
    '- [ ] Jasper-owned Google Cloud project exists for production Gmail access.',
    '- [ ] OAuth consent screen is configured with Jasper production branding.',
    '- [ ] App domain ownership is verified where Google requires it.',
    '- [ ] Policy-only homepage, privacy, terms, Gmail data-use and support pages are reviewed, approved, and hosted on Jasper-controlled HTTPS URLs with matching manual policy-host verification.',
    '- [ ] If separately distributing an app artifact, hosted direct-download preflight is ready=true for its matching HTTPS download folder; this is not a prerequisite for policy-only publication.',
    '- [ ] HTTPS privacy policy and terms URLs are published and cover Gmail data use, storage, deletion, diagnostics, and revocation.',
    '- [ ] OAuth client is configured for the downloadable Mac app and includes the exact redirect URI above.',
    '- [ ] Scope justification covers read-only digest, labeling/state changes, draft creation, and user-approved send actions.',
    '- [ ] Google OAuth verification request or approval is recorded for sensitive/restricted scopes.',
    '- [ ] Restricted-scope security assessment status or approved exception is recorded if Google requires it.',
    '- [ ] A real beta test account reaches `GMAIL CONNECTED` after Google redirects back with `code` and `state`.',
    '- [ ] The test no longer shows `redirect_uri_mismatch`, access-blocked, unverified-app, testing-limit, or invalid-request errors.',
    '',
    '## Evidence Fields',
    '',
    'Identify the product using factual wording such as Actual project name (for Jasper) and Jasper (operated by <actual owner>). Jasper is a formatting label, not a required legal-entity name or proof of ownership. Replace placeholders with verified facts; do not invent an operator.',
    'Production ownership attestation: record who reviewed control of the named production project and OAuth client for this release, the date, and the evidence reference. The checker requires a non-placeholder entry but cannot authenticate its author or truth. Self-owned developer sandboxes, test clients and user forks cannot qualify by including Jasper in their names.',
    'Consent status label before the first semicolon must be Production, In production, or Published (case-insensitive). Optional slash or parenthesized suffixes are production, published, or verified; for example, Production / verified or In production (verified). Put additional details after a semicolon. No part may describe testing, internal, draft, non-production, pre-production, unpublished, unverified, pending, sandbox, test users, a closed group, a limited/restricted audience, a closed/private beta, test-only access, only approved/invited/allowlisted users, or negated production/published status.',
    'This checker lints evidence wording; the owner must independently verify the underlying Google records and real consent result.',
    '',
    '- Jasper-owned Google Cloud project name:',
    '- OAuth consent screen publishing status:',
    '- Domain ownership status:',
    '- Production OAuth client ID owner:',
    '- Production ownership attestation:',
    '- Authorized redirect URI list: http://127.0.0.1:8787/oauth/gmail/callback',
    '- Gmail scopes requested: https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/gmail.modify, https://www.googleapis.com/auth/gmail.compose, https://www.googleapis.com/auth/gmail.send',
    '- Generated policy pages reviewed and approved:',
    '- Policy-only hosted verification record and approved manifest:',
    '- Homepage URL:',
    '- Support URL:',
    '- Gmail data-use URL:',
    '- Hosted direct-download preflight report:',
    '- Scope justification document:',
    '- Privacy policy URL:',
    '- Terms URL:',
    '- Verification Center request or approval link:',
    '- Restricted-scope security assessment status, if applicable:',
    '- Test account result:',
    '- Date approved:',
    '- Owner:',
    '',
    '## Safe Evidence',
    '',
    '- Include approval links, publishing state, redirect URI list, policy URLs, scope justification links, redacted console screenshots, and a test result showing a real Google redirect with `code` and `state` reached `GMAIL CONNECTED`.',
    '- Do not include OAuth client secrets, refresh tokens, authorization codes, Gmail content, mailbox screenshots, or screenshots that expose private account data.',
    '',
    '## Done When',
    '',
    action.doneWhen || 'The Google OAuth readiness report is ready=true and a real Google redirect reaches GMAIL CONNECTED.',
    '',
    '## Validation Commands',
    '',
    'Policy-only hosting uses the manual hash record above. The artifact host-check command below applies only if separately distributing the app site.',
    '',
    '```bash',
    'npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/',
    'npm run release:google-oauth:check -- --allow-not-ready',
    'npm run release:google-oauth:check',
    '```',
    '',
    openIssues(action),
  ];
}

function mapboxEvidenceForm(packet, action = {}) {
  if (action.status === 'ready' && /not shipped|not required|not-applicable/i.test(`${action.title || ''} ${action.currentState || ''} ${action.doneWhen || ''}`)) {
    return [
      '# Third-Party Commercial Review Evidence',
      '',
      `Owner: ${action.owner || 'Release engineer'}`,
      `Current state: ${action.currentState || 'Third-party commercial review is not required.'}`,
      'Target evidence file: `release/alpha/Jasper Alpha-third-party-readiness.json`',
      '',
      '## Evidence Fields',
      '',
      '- mapboxStatus: not-applicable',
      '- Runtime dependency check: `package.json` does not include `mapbox-gl`.',
      '- Lockfile check: `package-lock.json` does not include `node_modules/mapbox-gl`.',
      '- Renderer: MapLibre GL JS (BSD-3-Clause) with OpenFreeMap tiles and a local coordinate fallback; no Mapbox SDK and no map-provider account or token is bundled.',
      '',
      '## Done When',
      '',
      action.doneWhen || 'The third-party commercial readiness report is ready=true and records mapboxStatus=not-applicable.',
      '',
      '## Validation Commands',
      '',
      '```bash',
      'npm run release:third-party:check',
      'npm run test:release-inventory',
      '```',
      '',
      openIssues(action),
    ];
  }

  return [
    '# Mapbox Commercial Review Evidence',
    '',
    `Owner: ${action.owner || 'Mapbox account owner / legal reviewer'}`,
    `Current state: ${action.currentState || 'Unknown'}`,
    'Target evidence file: `docs/compliance/jasper-alpha-third-party-review.md`',
    '',
    '## Evidence Fields',
    '',
    '- Production Mapbox account owner:',
    '- Billing owner:',
    '- Production public token owner:',
    '- Production public token scope list: styles:read, fonts:read',
    '- Token restriction strategy:',
    '- Domain/app restriction status:',
    '- Terms review owner:',
    '- Terms review decision or approval link:',
    '- Approved feature scope:',
    '- Date approved:',
    '- Owner:',
    '',
    '## Safe Evidence',
    '',
    '- Include account owner, billing owner, token scope list, restriction decision, terms approval link, and approved feature scope.',
    '- Do not include Mapbox secret tokens or unrelated account credentials. A public token value is not required for this evidence file.',
    '',
    '## Done When',
    '',
    action.doneWhen || 'The third-party commercial readiness report is ready=true with Mapbox account, token, billing, restriction, terms, and owner/date evidence.',
    '',
    '## Validation Commands',
    '',
    '```bash',
    'npm run release:third-party:check -- --allow-not-ready',
    'npm run release:third-party:check',
    '```',
    '',
    openIssues(action),
  ];
}

function finalPreflightForm(packet, actions) {
  const manifest = actions.get('manifest_blockers') || {};
  const paidBeta = actions.get('paid_beta_preflight') || {};
  const hosting = actions.get('direct_download_hosting') || {};
  const mapbox = actions.get('mapbox_review') || {};
  const mapboxNotApplicable = mapbox.status === 'ready'
    && /not shipped|not required|not-applicable/i.test(`${mapbox.title || ''} ${mapbox.currentState || ''} ${mapbox.doneWhen || ''}`);
  return [
    '# Release Engineer Final Preflight',
    '',
    `Artifact kind: ${packet.artifact.kind || 'unknown'}`,
    `Artifact: ${packet.artifact.fileName || 'unknown'}`,
    `SHA-256: ${packet.artifact.sha256 || 'unknown'}`,
    ...(packet.artifact.fallbackFileName
      ? [
          `Zip fallback: ${packet.artifact.fallbackFileName}`,
          `Zip fallback SHA-256: ${packet.artifact.fallbackSha256 || 'unknown'}`,
        ]
      : []),
    `Current state: ${paidBeta.currentState || 'Unknown'}`,
    '',
    '## Required Returned Evidence',
    '',
    '[ ] Completed clean-Mac install checklist validates as PASS.',
    '[ ] Apple signing/notarization evidence is copied into `docs/compliance/jasper-alpha-signing-notarization.md`.',
    '[ ] Direct-download site bundle is hosted on Jasper-controlled HTTPS and the hosted preflight report is `ready: true`.',
    '[ ] Google OAuth production evidence is copied into `docs/compliance/jasper-alpha-google-oauth-production.md`.',
    mapboxNotApplicable
      ? '[ ] Third-party readiness report proves `mapboxStatus=not-applicable` because Mapbox is not shipped.'
      : '[ ] Mapbox commercial review evidence is copied into `docs/compliance/jasper-alpha-third-party-review.md`.',
    '[ ] Release manifest commercial blockers are synced after the evidence gates pass.',
    '[ ] Paid-beta preflight exits 0.',
    '',
    '## Commands',
    '',
    '```bash',
    'npm run release:clean-install:check -- --checklist=/path/to/completed-clean-install-checklist.txt',
    'npm run release:alpha:mac:full -- --clean-install-checklist=/path/to/completed-clean-install-checklist.txt',
    'npm run release:alpha:mac:sign-preflight -- --allow-not-ready',
    'npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: Jasper Team (TEAMID)" --notary-profile=jasper-notary',
    'npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/',
    'npm run release:google-oauth:check',
    'npm run release:third-party:check',
    'npm run release:commercial-blockers:sync',
    'npm run release:paid-beta:preflight',
    '```',
    '',
    '## Manifest Blocker State',
    '',
    manifest.currentState || 'Unknown',
    '',
    openIssues(manifest),
    '',
    '## Direct-Download Hosting State',
    '',
    openIssues(hosting),
    '',
    '## Paid-Beta Preflight State',
    '',
    openIssues(paidBeta),
  ];
}

function openIssues(action = {}) {
  if (!Array.isArray(action.issues) || !action.issues.length) return 'Open issues: none';
  return [
    'Open issues:',
    ...action.issues.map(issue => `- ${issue}`),
  ].join(os.EOL);
}

function normalizeLines(lines) {
  return `${lines.flatMap(line => String(line).split(/\r?\n/)).join(os.EOL)}${os.EOL}`;
}

function isParentOrSame(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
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
  const options = parseCommercialEvidenceKitArgs(process.argv.slice(2));
  const kit = await buildCommercialEvidenceKit(options);
  const output = await writeCommercialEvidenceKit(kit, options);
  console.log(JSON.stringify({
    ok: kit.ready,
    ready: kit.ready,
    blockerCount: kit.blockerCount,
    blockers: kit.blockers,
    output,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
