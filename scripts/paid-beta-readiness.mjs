import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readGoogleOAuthReadiness } from './google-oauth-production-readiness.mjs';
import { matchHostedDirectDownloadPreflight } from './release-host-preflight-match.mjs';
import { readThirdPartyCommercialReadiness } from './third-party-commercial-readiness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';
const defaultHostPreflightPath = path.join(releaseRoot, `${appName}-direct-download-host-preflight.json`);

export function parsePaidBetaReadinessArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const arch = values.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = `${appName}-darwin-${arch}`;
  const evidencePath = values.get('--evidence')
    || path.join(releaseRoot, `${outputName}.evidence.json`);
  return {
    arch,
    evidencePath,
    manifestPath: values.get('--manifest') || '',
    appPath: values.get('--app') || '',
    googleOAuthReviewPath: values.get('--google-oauth-review')
      || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-google-oauth-production.md'),
    thirdPartyReviewPath: values.get('--third-party-review')
      || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-third-party-review.md'),
    hostPreflightPath: values.get('--host-preflight') || defaultHostPreflightPath,
    outPath: values.get('--out') || path.join(releaseRoot, `${appName}-paid-beta-readiness.json`),
    markdownPath: values.get('--markdown') || path.join(releaseRoot, `${appName}-paid-beta-readiness.md`),
    htmlPath: values.get('--html') || path.join(releaseRoot, `${appName}-paid-beta-readiness.html`),
    releaseBranch: values.get('--release-branch') || 'main',
    cleanInstallChecklistPath: values.get('--clean-install-checklist') || values.get('--checklist') || '',
    allowNotReady: flags.has('--allow-not-ready'),
    skipLiveArtifactChecks: flags.has('--skip-live-artifact-checks'),
  };
}

export async function buildPaidBetaReadiness(options = {}) {
  const evidencePath = path.resolve(options.evidencePath || path.join(
    releaseRoot,
    `${appName}-darwin-${options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64')}.evidence.json`,
  ));
  const evidence = await readJson(evidencePath, 'alpha release evidence');
  const manifestPath = path.resolve(options.manifestPath || evidence.artifact?.manifestPath || '');
  const manifest = await readJson(manifestPath, 'alpha release manifest');
  const googleOAuth = await googleOAuthProductionStatus(path.resolve(options.googleOAuthReviewPath || path.join(
    projectRoot,
    'docs',
    'compliance',
    'jasper-alpha-google-oauth-production.md',
  )));
  const thirdPartyReview = await thirdPartyReviewStatus(path.resolve(options.thirdPartyReviewPath || path.join(
    projectRoot,
    'docs',
    'compliance',
    'jasper-alpha-third-party-review.md',
  )));
  const primaryArtifact = primaryReleaseArtifact(evidence, manifest);
  const hostPreflight = matchHostedDirectDownloadPreflight(
    await hostedDirectDownloadStatus(path.resolve(options.hostPreflightPath || defaultHostPreflightPath)),
    primaryArtifact,
    evidence.source || {},
  );
  const sourceFreshness = await releaseSourceFreshnessStatus(evidence, options);
  const artifactSigning = options.artifactSigning || (options.skipLiveArtifactChecks
    ? {
        status: 'skipped',
        ready: false,
        summary: 'Live artifact signing/notarization checks were skipped.',
      }
    : await artifactSigningStatus(evidence, manifest, options));

  const checks = [];
  addCheck(checks, {
    id: 'controlled_alpha_automated_ready',
    passed: evidence.readiness?.controlledAlphaAutomatedReady === true,
    blocker: 'Controlled-alpha automated release evidence is not ready.',
    detail: 'Requires package smoke, manifest/checksum, privacy scan, dependency inventory, and audit evidence.',
  });
  addCheck(checks, {
    id: 'clean_mac_install_passed',
    passed: evidence.manualEvidence?.cleanMacInstall?.result === 'PASS'
      && evidence.manualEvidence?.cleanMacInstall?.valid === true,
    blocker: 'Clean-Mac install checklist has not passed validation.',
    detail: evidence.manualEvidence?.cleanMacInstall?.summary || 'No clean-Mac install evidence was supplied.',
  });
  addCheck(checks, {
    id: 'artifact_source_clean_main',
    passed: evidence.source?.dirty === false && evidence.source?.gitBranch === (options.releaseBranch || 'main'),
    blocker: `Release artifact was not produced from clean ${options.releaseBranch || 'main'}.`,
    detail: `Source branch=${evidence.source?.gitBranch || ''}, dirty=${String(evidence.source?.dirty)}.`,
  });
  addCheck(checks, {
    id: 'artifact_source_current',
    passed: sourceFreshness.ready === true,
    blocker: `Release artifact was not produced from the current ${options.releaseBranch || 'main'} commit.`,
    detail: sourceFreshness.summary,
  });
  addCheck(checks, {
    id: 'manifest_paid_beta_blockers_cleared',
    passed: Array.isArray(manifest.commercialBlockers) && manifest.commercialBlockers.length === 0,
    blocker: 'Release manifest still declares commercial blockers.',
    detail: Array.isArray(manifest.commercialBlockers)
      ? manifest.commercialBlockers.join(' | ')
      : 'Release manifest did not include a commercialBlockers array.',
  });
  addCheck(checks, {
    id: 'developer_id_signed_and_notarized',
    passed: artifactSigning.status === 'developer-id-notarized',
    blocker: 'App artifact is not verified as Developer ID signed and notarized.',
    detail: artifactSigning.summary || artifactSigning.status,
  });
  addCheck(checks, {
    id: 'hosted_direct_download_ready',
    passed: hostPreflight.ready === true,
    blocker: 'Hosted direct-download preflight is not ready.',
    detail: hostPreflight.summary,
  });
  addCheck(checks, {
    id: 'google_oauth_production_ready',
    passed: googleOAuth.ready === true,
    blocker: 'Jasper-owned Google OAuth production setup is not ready.',
    detail: googleOAuth.summary,
  });
  addCheck(checks, {
    id: 'third_party_commercial_review_complete',
    passed: thirdPartyReview.ready === true,
    blocker: 'Third-party commercial/legal review is not complete.',
    detail: thirdPartyReview.summary,
  });

  const blockers = checks
    .filter(check => check.status !== 'passed')
    .map(check => check.blocker);
  const report = {
    schema: 'jasper.paidBetaReadiness.v1',
    product: evidence.product || appName,
    generatedAt: new Date().toISOString(),
    ready: blockers.length === 0,
    evidencePath,
    manifestPath,
    artifact: primaryArtifact,
    source: evidence.source || {},
    checks,
    blockers,
    sourceFreshness,
    artifactSigning,
    hostPreflight,
    googleOAuth,
    thirdPartyReview,
    output: {
      json: path.resolve(options.outPath || path.join(releaseRoot, `${appName}-paid-beta-readiness.json`)),
      markdown: path.resolve(options.markdownPath || path.join(releaseRoot, `${appName}-paid-beta-readiness.md`)),
      html: path.resolve(options.htmlPath || path.join(releaseRoot, `${appName}-paid-beta-readiness.html`)),
    },
  };
  report.evidenceIntake = paidBetaEvidenceIntake(report, {
    releaseBranch: options.releaseBranch || 'main',
    cleanInstallChecklistPath: options.cleanInstallChecklistPath || '',
    googleOAuthReviewPath: path.resolve(options.googleOAuthReviewPath || path.join(
      projectRoot,
      'docs',
      'compliance',
      'jasper-alpha-google-oauth-production.md',
    )),
    thirdPartyReviewPath: path.resolve(options.thirdPartyReviewPath || path.join(
      projectRoot,
      'docs',
      'compliance',
      'jasper-alpha-third-party-review.md',
    )),
  });
  return report;
}

export async function writePaidBetaReadiness(report) {
  await fs.mkdir(path.dirname(report.output.json), { recursive: true });
  await fs.mkdir(path.dirname(report.output.markdown), { recursive: true });
  await fs.mkdir(path.dirname(report.output.html), { recursive: true });
  await fs.writeFile(report.output.json, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(report.output.markdown, paidBetaReadinessMarkdown(report), 'utf8');
  await fs.writeFile(report.output.html, paidBetaReadinessHtml(report), 'utf8');
}

function addCheck(checks, check) {
  checks.push({
    id: check.id,
    status: check.passed ? 'passed' : 'failed',
    blocker: check.passed ? '' : check.blocker,
    detail: check.detail || '',
  });
}

async function artifactSigningStatus(evidence, manifest, options = {}) {
  if (process.platform !== 'darwin') {
    return {
      status: 'unsupported-platform',
      ready: false,
      platform: process.platform,
      summary: 'Developer ID signing and notarization checks must run on macOS.',
    };
  }

  const manifestAppPath = manifest.app?.relativePath || '';
  if (!options.appPath && !manifestAppPath) {
    return {
      status: 'missing-app',
      ready: false,
      appPath: '',
      summary: 'Release manifest did not identify a packaged app path for signing checks.',
    };
  }
  const appPath = path.resolve(options.appPath || path.join(projectRoot, manifestAppPath));
  const appStat = await fs.stat(appPath).catch(() => null);
  if (!appStat?.isDirectory?.()) {
    return {
      status: 'missing-app',
      ready: false,
      appPath,
      summary: `Could not find packaged app for signing check at ${appPath}.`,
    };
  }

  const codesignVerify = await runCapture('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath])
    .catch(error => commandFailure(error));
  const codesignDetails = await runCapture('codesign', ['-dv', '--verbose=4', appPath])
    .catch(error => commandFailure(error));
  const spctl = await runCapture('spctl', ['-a', '-vv', '--type', 'execute', appPath])
    .catch(error => commandFailure(error));
  const signingText = `${codesignDetails.stdout || ''}${os.EOL}${codesignDetails.stderr || ''}`;
  const spctlText = `${spctl.stdout || ''}${os.EOL}${spctl.stderr || ''}`;
  const developerId = /Authority=Developer ID Application/i.test(signingText);
  const accepted = spctl.ok === true && /accepted/i.test(spctlText);

  let status = 'unsigned-or-invalid';
  if (codesignVerify.ok && developerId && accepted) status = 'developer-id-notarized';
  else if (codesignVerify.ok && developerId) status = 'developer-id-signed-unaccepted';
  else if (codesignVerify.ok) status = 'signed-without-developer-id';

  return {
    status,
    ready: status === 'developer-id-notarized',
    appPath,
    codesignVerifyOk: Boolean(codesignVerify.ok),
    developerId,
    gatekeeperAccepted: accepted,
    summary: status === 'developer-id-notarized'
      ? 'Packaged app is Developer ID signed and accepted by Gatekeeper.'
      : 'Packaged app is not yet proven Developer ID signed and notarized for paid beta.',
    diagnostics: {
      codesignVerify: compactCommandResult(codesignVerify),
      codesignDetails: compactCommandResult(codesignDetails),
      spctl: compactCommandResult(spctl),
    },
    artifactSha256: primaryReleaseArtifact(evidence, manifest).sha256 || '',
  };
}

function primaryReleaseArtifact(evidence = {}, manifest = {}) {
  const dmg = manifest.dmg?.primaryDirectDownload !== false && (manifest.dmg?.fileName || evidence.artifact?.dmg?.fileName)
    ? {
        kind: 'dmg',
        fileName: manifest.dmg?.fileName || evidence.artifact?.dmg?.fileName || '',
        sha256: manifest.dmg?.sha256 || evidence.artifact?.dmg?.sha256 || '',
        sizeBytes: manifest.dmg?.sizeBytes || evidence.artifact?.dmg?.sizeBytes || 0,
        fallbackFileName: manifest.zip?.fileName || evidence.artifact?.fileName || '',
        fallbackSha256: manifest.zip?.sha256 || evidence.artifact?.sha256 || '',
      }
    : null;
  if (dmg) return dmg;
  return {
    kind: 'zip',
    fileName: manifest.zip?.fileName || evidence.artifact?.fileName || '',
    sha256: manifest.zip?.sha256 || evidence.artifact?.sha256 || '',
    sizeBytes: manifest.zip?.sizeBytes || evidence.artifact?.sizeBytes || 0,
  };
}

const googleOAuthProductionStatus = readGoogleOAuthReadiness;

const thirdPartyReviewStatus = readThirdPartyCommercialReadiness;

async function hostedDirectDownloadStatus(hostPreflightPath) {
  try {
    const report = await readJson(hostPreflightPath, 'hosted direct-download preflight report');
    return {
      ready: report.ready === true,
      baseUrl: report.baseUrl || '',
      issueCount: report.issueCount || report.issues?.length || 0,
      issues: report.issues || [],
      artifactVerification: report.artifactVerification || '',
      source: report.source || {},
      artifact: report.artifact || {},
      fallbackArtifact: report.fallbackArtifact || null,
      summary: report.ready === true
        ? report.summary || 'Hosted direct-download preflight is ready.'
        : report.summary || `Hosted direct-download preflight found ${report.issueCount || report.issues?.length || 0} issue(s).`,
      reportPath: hostPreflightPath,
    };
  } catch (error) {
    return {
      ready: false,
      baseUrl: '',
      issueCount: 1,
      issues: [`Hosted direct-download preflight report is missing or unreadable: ${error.message}`],
      artifactVerification: '',
      source: {},
      artifact: {},
      fallbackArtifact: null,
      summary: 'Hosted direct-download preflight has not passed for a Jasper-controlled HTTPS URL.',
      reportPath: hostPreflightPath,
    };
  }
}

function paidBetaReadinessMarkdown(report) {
  const lines = [
    '# Jasper Paid Beta Readiness',
    '',
    `Generated: ${report.generatedAt}`,
    `Ready: ${report.ready ? 'YES' : 'NO'}`,
    '',
    '## Artifact',
    '',
    `- Kind: ${report.artifact.kind || 'unknown'}`,
    `- File: ${report.artifact.fileName}`,
    `- SHA-256: ${report.artifact.sha256}`,
    ...(report.artifact.fallbackFileName
      ? [
          `- Zip fallback: ${report.artifact.fallbackFileName}`,
          `- Zip fallback SHA-256: ${report.artifact.fallbackSha256 || ''}`,
        ]
      : []),
    `- Evidence: ${report.evidencePath}`,
    `- Manifest: ${report.manifestPath}`,
    `- Source freshness: ${report.sourceFreshness?.ready ? 'current' : 'not current'}`,
    `- Source freshness detail: ${report.sourceFreshness?.summary || 'missing'}`,
    '',
    '## Hosted Download',
    '',
    `- Ready: ${report.hostPreflight.ready ? 'YES' : 'NO'}`,
    `- Base URL: ${report.hostPreflight.baseUrl || 'missing'}`,
    `- Verification: ${report.hostPreflight.artifactVerification || 'missing'}`,
    `- Report: ${report.hostPreflight.reportPath || 'missing'}`,
    '',
    '## Checks',
    '',
    ...report.checks.map(check => `- ${check.status === 'passed' ? 'PASS' : 'FAIL'} ${check.id}: ${check.detail}`),
    '',
    '## Blockers',
    '',
    ...(report.blockers.length ? report.blockers.map(blocker => `- ${blocker}`) : ['- None']),
    '',
    '## Evidence Intake',
    '',
    'Use this when owner or tester evidence comes back. Collect proof only; do not collect passwords, private keys, OAuth client secrets, authorization codes, refresh tokens, API keys, mailbox contents, local memory files, or private screenshots.',
    '',
    ...(report.evidenceIntake?.length
      ? report.evidenceIntake.flatMap(item => [
          `### ${item.status === 'passed' ? 'PASS' : 'BLOCKED'} ${item.title}`,
          '',
          `- Check: ${item.checkId}`,
          `- Current status: ${item.status}`,
          `- Source or target evidence: ${item.evidenceSource}`,
          `- Acceptable returned proof: ${item.acceptableProof}`,
          `- Update path: ${item.updatePath}`,
          '- Prove it with:',
          ...item.commands.map(command => `  - \`${command}\``),
          '',
        ])
      : ['- No failed paid-beta gates remain. Run `npm run release:paid-beta:preflight` one final time before sharing the download URL.', '']),
  ];
  return lines.join(os.EOL);
}

function paidBetaReadinessHtml(report) {
  const sourceCommit = report.source?.gitCommit ? String(report.source.gitCommit).slice(0, 7) : '';
  const sourceLabel = [report.source?.gitBranch || 'unknown', sourceCommit].filter(Boolean).join(' ');
  const failedChecks = (report.checks || []).filter(check => check.status !== 'passed');
  const evidenceIntake = Array.isArray(report.evidenceIntake) ? report.evidenceIntake : [];
  const blockerList = Array.isArray(report.blockers) ? report.blockers : [];

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Jasper Paid-Beta Readiness</title>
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
      width: min(1120px, calc(100% - 24px));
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
    .status-grid, .meta-grid {
      display: grid;
      gap: 12px;
      margin-top: 20px;
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
    .status, .meta {
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 14px;
      background: #f8fbff;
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
      font-size: 20px;
      font-weight: 900;
    }
    .yes { color: var(--green); }
    .no { color: var(--red); }
    .warn { color: var(--amber); }
    .blockers, .checks, .intake {
      display: grid;
      gap: 10px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .blockers li, .check, .intake-card {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: #f8fbff;
      padding: 14px 16px;
    }
    .check.passed {
      border-color: #bdebd2;
      background: var(--green-bg);
    }
    .check.failed {
      border-color: #ffc9c4;
      background: var(--red-bg);
    }
    .check-title {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      font-weight: 800;
    }
    .pill {
      border-radius: 999px;
      padding: 3px 9px;
      font-size: 11px;
      font-weight: 900;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .pill.pass { background: var(--green-bg); color: var(--green); }
    .pill.fail { background: var(--red-bg); color: var(--red); }
    .detail, .intake-meta {
      margin-top: 8px;
      color: var(--muted);
      font-size: 14px;
    }
    .intake-card {
      display: grid;
      gap: 10px;
    }
    .command-list {
      display: grid;
      gap: 8px;
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .command-list li {
      border: 1px solid var(--line);
      border-radius: 6px;
      background: #ffffff;
      padding: 10px 12px;
      color: var(--ink);
    }
    .warning {
      border: 1px solid #ffd98a;
      border-radius: 8px;
      background: var(--amber-bg);
      color: #5c3b00;
      padding: 14px 16px;
    }
    .empty {
      border: 1px solid #bdebd2;
      border-radius: 8px;
      background: var(--green-bg);
      color: var(--green);
      padding: 14px 16px;
      font-weight: 800;
    }
    @media (max-width: 800px) {
      header, section, footer { padding: 22px 18px; }
      .status-grid, .meta-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <main>
    <div class="shell">
      <header>
        <p class="eyebrow">Jasper paid-beta readiness</p>
        <h1>${escapeHtml(report.ready ? 'Ready for Paid Beta' : 'Not Ready Yet')}</h1>
        <p class="summary">This page turns the generated paid-beta gate report into owner-readable next steps. It is safe to open locally in a browser and does not upload files or contact Jasper.</p>
        <div class="status-grid">
          <div class="status">
            <span class="label">Paid beta</span>
            <span class="value ${report.ready ? 'yes' : 'no'}">${report.ready ? 'READY' : 'BLOCKED'}</span>
          </div>
          <div class="status">
            <span class="label">Blockers</span>
            <span class="value ${blockerList.length ? 'no' : 'yes'}">${blockerList.length}</span>
          </div>
          <div class="status">
            <span class="label">Failed gates</span>
            <span class="value ${failedChecks.length ? 'warn' : 'yes'}">${failedChecks.length}</span>
          </div>
          <div class="status">
            <span class="label">Source</span>
            <span class="value">${escapeHtml(sourceLabel || 'unknown')}</span>
          </div>
        </div>
        <div class="meta-grid">
          <div class="meta">
            <span class="label">Artifact</span>
            <p>${escapeHtml(report.artifact?.fileName || 'unknown')}</p>
          </div>
          <div class="meta">
            <span class="label">SHA-256</span>
            <p><code>${escapeHtml(report.artifact?.sha256 || 'unknown')}</code></p>
          </div>
          <div class="meta">
            <span class="label">Hosted URL</span>
            <p>${escapeHtml(report.hostPreflight?.baseUrl || 'missing')}</p>
          </div>
          <div class="meta">
            <span class="label">Generated</span>
            <p>${escapeHtml(report.generatedAt || 'unknown')}</p>
          </div>
        </div>
      </header>

      <section>
        <h2>Current Blockers</h2>
        ${blockerList.length
          ? `<ul class="blockers">${blockerList.map(blocker => `<li>${escapeHtml(blocker)}</li>`).join('')}</ul>`
          : '<div class="empty">No paid-beta blockers remain.</div>'}
      </section>

      <section>
        <h2>Gate Results</h2>
        <ul class="checks">
          ${(report.checks || []).map(check => `
            <li class="check ${check.status === 'passed' ? 'passed' : 'failed'}">
              <div class="check-title">
                <span class="pill ${check.status === 'passed' ? 'pass' : 'fail'}">${escapeHtml(check.status === 'passed' ? 'PASS' : 'FAIL')}</span>
                <span>${escapeHtml(check.id || 'unknown_check')}</span>
              </div>
              <div class="detail">${escapeHtml(check.detail || (check.status === 'passed' ? 'Passed.' : check.blocker || 'Failed.'))}</div>
            </li>
          `).join('')}
        </ul>
      </section>

      <section>
        <h2>Evidence Intake</h2>
        <p>Use these cards when owner or tester evidence comes back. Collect proof only; never collect passwords, private keys, OAuth client secrets, authorization codes, refresh tokens, API keys, mailbox contents, local memory files, or private screenshots.</p>
        ${evidenceIntake.length
          ? `<div class="intake">${evidenceIntake.map(item => `
              <article class="intake-card">
                <h3>${escapeHtml(item.title || item.checkId || 'Evidence item')}</h3>
                <div class="intake-meta">
                  <div><strong>Check:</strong> ${escapeHtml(item.checkId || '')}</div>
                  <div><strong>Current status:</strong> ${escapeHtml(item.status || '')}</div>
                  <div><strong>Evidence source:</strong> <code>${escapeHtml(item.evidenceSource || '')}</code></div>
                  <div><strong>Update path:</strong> <code>${escapeHtml(item.updatePath || '')}</code></div>
                  <div><strong>Acceptable proof:</strong> ${escapeHtml(item.acceptableProof || '')}</div>
                </div>
                <div>
                  <div class="label">Prove it with</div>
                  <ul class="command-list">
                    ${(item.commands || []).map(command => `<li><code>${escapeHtml(command)}</code></li>`).join('')}
                  </ul>
                </div>
              </article>
            `).join('')}</div>`
          : '<div class="empty">No failed gates remain. Run npm run release:paid-beta:preflight one final time before sharing the download URL.</div>'}
      </section>

      <section>
        <h2>Privacy Rule</h2>
        <div class="warning">This readiness page should contain release status, hashes, public URLs, owner names, and command results only. Do not add Apple passwords, certificate private material, Google OAuth client secrets, refresh tokens, provider API keys, Gmail content, screenshots with private data, or local user data.</div>
      </section>

      <footer>
        Jasper itself remains a direct-download Mac app. This page is evidence routing for the release owner; it is not a cloud control plane and it does not grant app permissions.
      </footer>
    </div>
  </main>
</body>
</html>
`;
}

function paidBetaEvidenceIntake(report, options = {}) {
  const checksById = new Map((report.checks || []).map(check => [check.id, check]));
  const releaseBranch = options.releaseBranch || 'main';
  const googleOAuthReviewPath = relativeProjectPath(options.googleOAuthReviewPath || path.join(
    projectRoot,
    'docs',
    'compliance',
    'jasper-alpha-google-oauth-production.md',
  ));
  const signingReviewPath = relativeProjectPath(path.join(
    projectRoot,
    'docs',
    'compliance',
    'jasper-alpha-signing-notarization.md',
  ));
  const thirdPartyReviewPath = relativeProjectPath(options.thirdPartyReviewPath || path.join(
    projectRoot,
    'docs',
    'compliance',
    'jasper-alpha-third-party-review.md',
  ));
  const hostPreflightPath = relativeProjectPath(report.hostPreflight?.reportPath || defaultHostPreflightPath);
  const evidencePath = relativeProjectPath(report.evidencePath || '');
  const manifestPath = relativeProjectPath(report.manifestPath || '');
  const cleanChecklistPath = options.cleanInstallChecklistPath
    ? relativeProjectPath(options.cleanInstallChecklistPath)
    : '/path/to/completed-clean-install-checklist.txt';

  const intake = [
    {
      checkId: 'controlled_alpha_automated_ready',
      title: 'Controlled-alpha automated release evidence',
      evidenceSource: evidencePath,
      acceptableProof: 'A regenerated alpha evidence report with package smoke, manifest/checksum, privacy scan, dependency inventory, and audit evidence all passing.',
      updatePath: evidencePath,
      commands: [
        `npm run release:alpha:mac:full -- --release-branch=${releaseBranch}`,
        'npm run release:paid-beta:report',
      ],
    },
    {
      checkId: 'clean_mac_install_passed',
      title: 'Clean-Mac install validation',
      evidenceSource: 'release/alpha/Jasper Alpha-clean-install-tester-packet.zip',
      acceptableProof: 'A completed clean-install checklist from a fresh or near-fresh Mac that validates as PASS.',
      updatePath: cleanChecklistPath,
      commands: [
        `npm run release:clean-install:check -- --checklist=${cleanChecklistPath}`,
        `npm run release:alpha:mac:full -- --clean-install-checklist=${cleanChecklistPath} --release-branch=${releaseBranch}`,
        'npm run release:paid-beta:report',
      ],
    },
    {
      checkId: 'artifact_source_clean_main',
      title: `Clean ${releaseBranch} release source`,
      evidenceSource: evidencePath,
      acceptableProof: `A release artifact generated from branch ${releaseBranch} with dirty=false in the alpha evidence report.`,
      updatePath: evidencePath,
      commands: [
        'git status --short --branch',
        `npm run release:commercial:packet -- --release-branch=${releaseBranch}`,
      ],
    },
    {
      checkId: 'artifact_source_current',
      title: `Current ${releaseBranch} release source`,
      evidenceSource: evidencePath,
      acceptableProof: `The alpha evidence source commit matches the current clean ${releaseBranch} checkout used for paid-beta release.`,
      updatePath: evidencePath,
      commands: [
        'git status --short --branch',
        'git rev-parse HEAD',
        `npm run release:commercial:packet -- --release-branch=${releaseBranch}`,
      ],
    },
    {
      checkId: 'manifest_paid_beta_blockers_cleared',
      title: 'Release manifest commercial blockers',
      evidenceSource: manifestPath,
      acceptableProof: 'All upstream gates pass, then the blocker sync removes paid-beta blockers from the release manifest.',
      updatePath: manifestPath,
      commands: [
        'npm run release:commercial-blockers:sync -- --allow-not-ready',
        'npm run release:commercial-blockers:sync',
        'npm run release:paid-beta:report',
      ],
    },
    {
      checkId: 'developer_id_signed_and_notarized',
      title: 'Developer ID signing and notarization',
      evidenceSource: signingReviewPath,
      acceptableProof: 'Developer ID Application identity, Team ID, notary profile name, notarization request ID, stapler validation, codesign verification, and Gatekeeper acceptance for the current artifact.',
      updatePath: signingReviewPath,
      commands: [
        'npm run release:alpha:mac:sign-preflight -- --allow-not-ready',
        'npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: Jasper Team (TEAMID)" --notary-profile=jasper-notary',
        'npm run release:paid-beta:report',
      ],
    },
    {
      checkId: 'hosted_direct_download_ready',
      title: 'Hosted direct-download preflight',
      evidenceSource: hostPreflightPath,
      acceptableProof: 'A Jasper-controlled HTTPS download-page URL whose hosted preflight returns ready=true and matches the local release manifest hashes.',
      updatePath: hostPreflightPath,
      commands: [
        'npm run release:direct-download:site-archive-check',
        'npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/',
        'npm run release:paid-beta:report',
      ],
    },
    {
      checkId: 'google_oauth_production_ready',
      title: 'Jasper-owned Google OAuth production setup',
      evidenceSource: googleOAuthReviewPath,
      acceptableProof: 'Production Google Cloud project ownership, published consent screen, verified domains, approved privacy/terms URLs, scope justification, verification/security-assessment status when required, and a real Google redirect that reaches GMAIL CONNECTED.',
      updatePath: googleOAuthReviewPath,
      commands: [
        'npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/',
        'npm run release:google-oauth:check',
        'npm run release:paid-beta:report',
      ],
    },
    {
      checkId: 'third_party_commercial_review_complete',
      title: 'Third-party commercial/legal review',
      evidenceSource: thirdPartyReviewPath,
      acceptableProof: 'A completed commercial review for any shipped third-party dependency requiring paid usage, or a not-shipped determination for dependencies absent from the runtime graph.',
      updatePath: thirdPartyReviewPath,
      commands: [
        'npm run release:third-party:check',
        'npm run release:paid-beta:report',
      ],
    },
  ];

  return intake
    .map(item => ({
      ...item,
      status: checksById.get(item.checkId)?.status || 'missing',
      blocker: checksById.get(item.checkId)?.blocker || '',
      detail: checksById.get(item.checkId)?.detail || '',
    }))
    .filter(item => item.status !== 'passed');
}

function relativeProjectPath(filePath) {
  if (!filePath) return 'missing';
  const absolutePath = path.resolve(filePath);
  const relativePath = path.relative(projectRoot, absolutePath);
  return relativePath && !relativePath.startsWith('..') && !path.isAbsolute(relativePath)
    ? relativePath
    : absolutePath;
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

async function releaseSourceFreshnessStatus(evidence = {}, options = {}) {
  const releaseBranch = options.releaseBranch || 'main';
  const current = options.currentSourceStatus || await currentSourceStatus();
  const artifact = evidence.source || {};
  const issues = [];

  if (!artifact.gitCommit) issues.push('Alpha release evidence is missing source git commit.');
  if (!artifact.gitBranch) issues.push('Alpha release evidence is missing source git branch.');
  if (artifact.dirty !== false) issues.push('Alpha release evidence was generated from a dirty checkout.');
  if (!current.available) issues.push(current.summary || 'Current git source could not be inspected.');
  if (current.available && current.gitBranch !== releaseBranch) {
    issues.push(`Current checkout branch is ${current.gitBranch || 'unknown'}; expected ${releaseBranch}.`);
  }
  if (current.available && current.dirty !== false) {
    issues.push('Current release checkout has uncommitted source changes.');
  }
  if (artifact.gitBranch && artifact.gitBranch !== releaseBranch) {
    issues.push(`Artifact source branch is ${artifact.gitBranch}; expected ${releaseBranch}.`);
  }
  if (current.available && artifact.gitCommit && current.gitCommit && artifact.gitCommit !== current.gitCommit) {
    issues.push(`Artifact source commit ${artifact.gitCommit} does not match current ${releaseBranch} commit ${current.gitCommit}.`);
  }

  return {
    ready: issues.length === 0,
    artifact: {
      gitCommit: artifact.gitCommit || '',
      gitBranch: artifact.gitBranch || '',
      dirty: artifact.dirty,
    },
    current,
    issues,
    summary: issues.length
      ? issues.join(' ')
      : `Artifact source matches current clean ${releaseBranch} commit ${artifact.gitCommit}.`,
  };
}

async function currentSourceStatus() {
  const [commit, branch, status] = await Promise.all([
    runCapture('git', ['rev-parse', 'HEAD']).catch(error => commandFailure(error)),
    runCapture('git', ['branch', '--show-current']).catch(error => commandFailure(error)),
    runCapture('git', ['status', '--porcelain']).catch(error => commandFailure(error)),
  ]);
  if (!commit.ok || !branch.ok || !status.ok) {
    return {
      available: false,
      gitCommit: commit.stdout || '',
      gitBranch: branch.stdout || '',
      dirty: null,
      summary: [
        commit.ok ? '' : compactCommandResult(commit).stderr || 'git rev-parse HEAD failed',
        branch.ok ? '' : compactCommandResult(branch).stderr || 'git branch --show-current failed',
        status.ok ? '' : compactCommandResult(status).stderr || 'git status --porcelain failed',
      ].filter(Boolean).join(' '),
    };
  }
  return {
    available: true,
    gitCommit: commit.stdout.trim(),
    gitBranch: branch.stdout.trim(),
    dirty: Boolean(status.stdout.trim()),
    summary: `Current checkout is ${branch.stdout.trim()} ${commit.stdout.trim()} dirty=${Boolean(status.stdout.trim())}.`,
  };
}

function runCapture(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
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
        reject(Object.assign(new Error(`${command} ${args.join(' ')} exited with code ${code}`), {
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          code,
        }));
      }
    });
  });
}

function commandFailure(error) {
  return {
    ok: false,
    stdout: error.stdout || '',
    stderr: error.stderr || error.message || '',
    code: error.code || 1,
  };
}

function compactCommandResult(result) {
  return {
    ok: Boolean(result.ok),
    code: result.code || 0,
    stdout: String(result.stdout || '').slice(0, 1000),
    stderr: String(result.stderr || '').slice(0, 1000),
  };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function main() {
  const options = parsePaidBetaReadinessArgs(process.argv.slice(2));
  const report = await buildPaidBetaReadiness(options);
  await writePaidBetaReadiness(report);
  console.log(JSON.stringify({
    ok: report.ready,
    ready: report.ready,
    blockerCount: report.blockers.length,
    blockers: report.blockers,
    output: report.output,
  }, null, 2));
  if (!report.ready && !options.allowNotReady) {
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
