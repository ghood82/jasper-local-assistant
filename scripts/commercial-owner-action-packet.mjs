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

export function parseCommercialOwnerActionPacketArgs(argv = []) {
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const arch = values.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = `${appName}-darwin-${arch}`;
  return {
    arch,
    evidencePath: values.get('--evidence') || path.join(releaseRoot, `${outputName}.evidence.json`),
    manifestPath: values.get('--manifest') || path.join(releaseRoot, `${outputName}.manifest.json`),
    paidBetaPath: values.get('--paid-beta') || path.join(releaseRoot, `${appName}-paid-beta-readiness.json`),
    hostPreflightPath: values.get('--host-preflight') || defaultHostPreflightPath,
    googleOAuthReviewPath: values.get('--google-oauth-review')
      || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-google-oauth-production.md'),
    thirdPartyReviewPath: values.get('--third-party-review')
      || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-third-party-review.md'),
    outPath: values.get('--out') || path.join(releaseRoot, `${appName}-commercial-owner-action-packet.md`),
    jsonPath: values.get('--json') || path.join(releaseRoot, `${appName}-commercial-owner-action-packet.json`),
  };
}

export async function buildCommercialOwnerActionPacket(options = {}) {
  const arch = options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = `${appName}-darwin-${arch}`;
  const evidencePath = path.resolve(options.evidencePath || path.join(releaseRoot, `${outputName}.evidence.json`));
  const manifestPath = path.resolve(options.manifestPath || path.join(releaseRoot, `${outputName}.manifest.json`));
  const paidBetaPath = path.resolve(options.paidBetaPath || path.join(releaseRoot, `${appName}-paid-beta-readiness.json`));
  const hostPreflightPath = path.resolve(options.hostPreflightPath || defaultHostPreflightPath);
  const googleOAuthReviewPath = options.googleOAuthReviewPath
    || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-google-oauth-production.md');
  const thirdPartyReviewPath = options.thirdPartyReviewPath
    || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-third-party-review.md');
  const [evidence, manifest, paidBeta, rawHostPreflight, googleOAuth, thirdParty] = await Promise.all([
    readJson(evidencePath, 'alpha release evidence').catch(() => ({})),
    readJson(manifestPath, 'release manifest').catch(() => ({})),
    readJson(paidBetaPath, 'paid beta readiness report').catch(() => ({})),
    readHostPreflight(hostPreflightPath),
    readGoogleOAuthReadiness(googleOAuthReviewPath),
    readThirdPartyCommercialReadiness(thirdPartyReviewPath),
  ]);

  const cleanInstallReady = evidence.manualEvidence?.cleanMacInstall?.result === 'PASS'
    && evidence.manualEvidence?.cleanMacInstall?.valid === true;
  const signingReady = paidBeta.artifactSigning?.status === 'developer-id-notarized'
    || (manifest.signing?.status === 'developer-id-notarized' && manifest.signing?.gatekeeperAccepted === true);
  const mapboxNotApplicable = thirdParty.mapboxStatus === 'not-applicable';
  const manifestBlockers = Array.isArray(manifest.commercialBlockers) ? manifest.commercialBlockers : [];
  const primaryArtifact = primaryReleaseArtifact(evidence, manifest, paidBeta);
  const hostPreflight = matchHostedDirectDownloadPreflight(
    rawHostPreflight,
    primaryArtifact,
    evidence.source || paidBeta.source || {},
  );

  const actions = [
    {
      id: 'clean_mac_install',
      title: 'Complete clean-Mac install evidence',
      owner: 'Release tester',
      status: cleanInstallReady ? 'ready' : 'blocked',
      currentState: evidence.manualEvidence?.cleanMacInstall?.summary || 'No passing clean-Mac install checklist is attached.',
      evidenceFile: 'Bundled Jasper Alpha Clean Install Checklist.txt completed on a fresh or near-fresh Mac.',
      commands: [
        'npm run release:clean-install:check -- --checklist=/path/to/completed-checklist.txt',
        'npm run release:alpha:mac:full -- --clean-install-checklist=/path/to/completed-checklist.txt',
      ],
      doneWhen: 'The clean-install report is PASS, valid=true, and the refreshed alpha evidence shows wideningAlphaReady can proceed.',
      issues: cleanInstallReady ? [] : ['Clean-Mac install checklist has not passed validation.'],
      nextAction: {
        audience: 'Nontechnical Mac tester',
        plainRequest: 'Install Jasper from the clean-install tester packet on a fresh or near-fresh Mac, complete the bundled checklist, and confirm the validator page reports PASS before sending it back.',
        send: [
          'release/alpha/Jasper Alpha-clean-install-tester-packet.zip',
        ],
        askFor: [
          'Completed Jasper Alpha Clean Install Checklist.txt',
          'Validator result from VALIDATE-CHECKLIST.html showing PASS, or the listed FAIL issues',
          'Any screenshots of macOS warnings or setup failures, with personal data redacted',
        ],
        afterReturn: [
          'Save the completed checklist outside the repo until it is reviewed for private data.',
          'Ask the release engineer to validate the returned checklist and attach it to the refreshed release evidence.',
          'Ask the release engineer to regenerate the commercial packet with the passing checklist evidence.',
        ],
      },
    },
    {
      id: 'developer_id_signing',
      title: 'Sign and notarize the direct-download Mac artifact',
      owner: 'Apple Developer account owner / release engineer',
      status: signingReady ? 'ready' : 'blocked',
      currentState: paidBeta.artifactSigning?.summary || 'Developer ID signed/notarized artifact is not verified.',
      evidenceFile: 'docs/compliance/jasper-alpha-signing-notarization.md',
      commands: [
        'npm run release:alpha:mac:sign-preflight -- --allow-not-ready',
        'npm run release:alpha:mac:sign-notarize -- --dry-run',
        'security find-identity -p codesigning -v',
        'xcrun notarytool store-credentials jasper-notary',
        'npm run release:alpha:mac:full',
        'npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: Jasper Team (TEAMID)" --notary-profile=jasper-notary',
        'npm run release:paid-beta:report',
      ],
      doneWhen: 'The direct-download app verifies with codesign, spctl accepts it, users do not need Terminal to approve it, and the manifest signing status is developer-id-notarized.',
      issues: signingReady ? [] : ['App artifact is not verified as Developer ID signed and notarized.'],
      nextAction: {
        audience: 'Apple Developer account owner',
        plainRequest: 'Use the Jasper Apple Developer account to provide a Developer ID Application signing identity and a notarytool profile for this direct-download Mac app.',
        send: [
          'docs/compliance/jasper-alpha-signing-notarization.md',
          'release/alpha/Jasper Alpha-darwin-arm64.dmg',
          'release/alpha/Jasper Alpha-darwin-arm64.sha256',
        ],
        askFor: [
          'Developer ID Application identity name and Team ID',
          'Configured notarytool profile name, without sharing Apple account credentials',
          'codesign, notary, stapling, and spctl evidence for the current DMG',
        ],
        afterReturn: [
          'Ask the release engineer to perform the signing preflight on the release Mac.',
          'Ask the release engineer to sign and notarize the current app artifact with the approved identity and notary profile.',
          'Ask the release engineer to regenerate paid-beta readiness after the signed/notarized artifact is built.',
        ],
      },
    },
    {
      id: 'direct_download_hosting',
      title: 'Publish and verify the direct-download site',
      owner: 'Release owner / web host owner',
      status: hostPreflight.ready ? 'ready' : 'blocked',
      currentState: hostPreflight.summary,
      evidenceFile: path.relative(projectRoot, hostPreflightPath).split(path.sep).join('/'),
      commands: [
        'npm run release:commercial:packet',
        'npm run release:direct-download:site-archive-check',
        'Upload release/alpha/Jasper Alpha-direct-download-site.zip to the Jasper-controlled HTTPS host and extract it without changing relative paths.',
        'npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/',
        'npm run release:paid-beta:report',
      ],
      doneWhen: 'The hosted direct-download preflight report is ready=true and verifies the hosted pages, manifest, DMG, zip fallback, checksums, and release evidence against the local manifest SHA-256 values.',
      issues: hostPreflight.ready ? [] : hostPreflight.issues,
      nextAction: {
        audience: 'Jasper web host owner',
        plainRequest: 'Open HOSTING-START-HERE.html from the direct-download site archive, upload the archive contents to a Jasper-controlled HTTPS host unchanged, and return the public download-page URL.',
        send: [
          'release/alpha/Jasper Alpha-direct-download-site.zip',
          'release/alpha/Jasper Alpha-direct-download-site.sha256',
          'release/alpha/Jasper Alpha-direct-download-site.archive.json',
        ],
        askFor: [
          'Confirmation that HOSTING-START-HERE.html was reviewed before upload',
          'Public HTTPS URL for the nested Jasper Alpha-download-page/ folder',
          'Confirmation that the archive was extracted without renaming files or changing relative paths',
          'Confirmation that privacy.html, terms.html, gmail-data-use.html, DMG, zip fallback, checksums, manifest, and evidence files are reachable',
        ],
        afterReturn: [
          'Ask the release engineer to verify the hosted URL against the current release manifest.',
          'Ask the release engineer to regenerate paid-beta readiness after the hosted preflight report is ready=true.',
        ],
      },
    },
    {
      id: 'google_oauth',
      title: 'Complete Jasper-owned Google OAuth production setup',
      owner: 'Google Cloud/OAuth app owner',
      status: googleOAuth.ready ? 'ready' : 'blocked',
      currentState: googleOAuth.summary,
      evidenceFile: 'docs/compliance/jasper-alpha-google-oauth-production.md',
      commands: [
        'npm run release:google-oauth:check -- --allow-not-ready',
        'npm run release:google-oauth:check',
      ],
      doneWhen: 'The Google OAuth readiness report is ready=true and a real Google redirect reaches GMAIL CONNECTED.',
      issues: googleOAuth.issues || [],
      nextAction: {
        audience: 'Google Cloud/OAuth app owner',
        plainRequest: 'Move Gmail OAuth to a Jasper-owned production Google Cloud project and prove a real test account can complete the Google redirect back to Jasper.',
        send: [
          'docs/compliance/jasper-alpha-google-oauth-production.md',
          'release/alpha/Jasper Alpha-commercial-evidence-kit/03-google-oauth-production-evidence.md',
          'Owner-approved HTTPS homepage, privacy, terms and Gmail data-use URLs; the policy-only page path can be hosted before any app artifact is released (docs/jasper-free-beta-launch.md)',
        ],
        askFor: [
          'Production Google Cloud project name and OAuth client owner',
          'Authorized redirect URI including http://127.0.0.1:8787/oauth/gmail/callback',
          'Published consent screen, verified domain, privacy URL, terms URL, Gmail scope justifications, and verification/security-assessment evidence where required',
          'Real test-account proof that the redirect reaches GMAIL CONNECTED',
        ],
        afterReturn: [
          'Ask the release engineer to record the production evidence in the Google OAuth compliance doc.',
          'Ask the release engineer to run the Google OAuth readiness check.',
          'Ask the release engineer to regenerate paid-beta readiness after Google OAuth readiness is ready=true.',
        ],
      },
    },
    {
      id: 'mapbox_review',
      title: mapboxNotApplicable ? 'Confirm Mapbox is not shipped' : 'Complete Mapbox commercial/legal review',
      owner: mapboxNotApplicable ? 'Release engineer' : 'Mapbox account owner / legal reviewer',
      status: thirdParty.ready ? 'ready' : 'blocked',
      currentState: thirdParty.summary,
      evidenceFile: mapboxNotApplicable
        ? 'release/alpha/Jasper Alpha-third-party-readiness.json'
        : 'docs/compliance/jasper-alpha-third-party-review.md',
      commands: [
        'npm run release:third-party:check -- --allow-not-ready',
        'npm run release:third-party:check',
      ],
      doneWhen: mapboxNotApplicable
        ? 'The third-party commercial readiness report is ready=true and records mapboxStatus=not-applicable.'
        : 'The third-party commercial readiness report is ready=true with Mapbox account, token, billing, restriction, terms, and owner/date evidence.',
      issues: thirdParty.issues || [],
      nextAction: {
        audience: mapboxNotApplicable ? 'Release engineer' : 'Mapbox account owner / legal reviewer',
        plainRequest: mapboxNotApplicable
          ? 'Keep the third-party report in the packet as evidence that Mapbox is not shipped in this alpha.'
          : 'Complete the commercial/legal review for the shipped Mapbox dependency before paid beta.',
        send: [
          mapboxNotApplicable
            ? 'release/alpha/Jasper Alpha-third-party-readiness.json'
            : 'docs/compliance/jasper-alpha-third-party-review.md',
        ],
        askFor: [
          mapboxNotApplicable
            ? 'No owner response required unless the runtime dependency graph changes.'
            : 'Account, billing, token restriction, terms, owner, and approval-date evidence.',
        ],
        afterReturn: [
          'Ask the release engineer to refresh the third-party readiness report if runtime dependencies change.',
        ],
      },
    },
    {
      id: 'manifest_blockers',
      title: 'Sync release manifest commercial blockers',
      owner: 'Release engineer',
      status: manifestBlockers.length === 0 ? 'ready' : 'blocked',
      currentState: manifestBlockers.length
        ? `${manifestBlockers.length} manifest commercial blocker(s) remain.`
        : 'Release manifest commercial blockers are clear.',
      evidenceFile: path.relative(projectRoot, manifestPath).split(path.sep).join('/'),
      commands: [
        'npm run release:commercial-blockers:sync -- --allow-not-ready',
        'npm run release:commercial-blockers:sync',
      ],
      doneWhen: 'The manifest commercialBlockers array is empty after the underlying evidence gates are ready.',
      issues: manifestBlockers,
      nextAction: {
        audience: 'Release engineer',
        plainRequest: 'Clear only the manifest blockers whose underlying evidence reports are ready.',
        send: [
          path.relative(projectRoot, manifestPath).split(path.sep).join('/'),
          'release/alpha/Jasper Alpha-paid-beta-readiness.json',
        ],
        askFor: [
          'Passing clean-Mac evidence, signed/notarized artifact evidence, hosted download preflight, and Google OAuth production readiness.',
        ],
        afterReturn: [
          'Ask the release engineer to sync the release manifest blockers.',
          'Ask the release engineer to regenerate the owner-action packet and paid-beta report.',
        ],
      },
    },
    {
      id: 'paid_beta_preflight',
      title: 'Run final paid-beta preflight',
      owner: 'Release engineer',
      status: paidBeta.ready ? 'ready' : 'blocked',
      currentState: paidBeta.ready
        ? 'Paid-beta preflight report is ready.'
        : `${paidBeta.blockers?.length || 0} paid-beta blocker(s) remain.`,
      evidenceFile: path.relative(projectRoot, paidBetaPath).split(path.sep).join('/'),
      commands: [
        'npm run release:paid-beta:report',
        'npm run release:paid-beta:preflight',
      ],
      doneWhen: 'Paid-beta readiness returns ready=true and the hard preflight exits 0.',
      issues: paidBeta.blockers || [],
      nextAction: {
        audience: 'Release engineer',
        plainRequest: 'Run the hard paid-beta gate only after every owner action is ready.',
        send: [
          'release/alpha/Jasper Alpha-paid-beta-readiness.json',
          'release/alpha/Jasper Alpha-commercial-owner-action-packet.md',
        ],
        askFor: [
          'No outside owner response required; this is the final release gate.',
        ],
        afterReturn: [
          'Ask the release engineer to run the hard paid-beta preflight.',
          'Only then share the direct-download URL with paid beta users.',
        ],
      },
    },
  ];
  const ownerBrief = buildOwnerBrief({ actions, primaryArtifact, hostPreflight });

  return {
    schema: 'jasper.commercialOwnerActionPacket.v1',
    generatedAt: new Date().toISOString(),
    ready: actions.every(action => action.status === 'ready'),
    artifact: {
      ...primaryArtifact,
      sourceCommit: evidence.source?.gitCommit || paidBeta.source?.gitCommit || '',
      sourceBranch: evidence.source?.gitBranch || paidBeta.source?.gitBranch || '',
    },
    inputs: {
      evidencePath,
      manifestPath,
      paidBetaPath,
      hostPreflightPath,
      googleOAuthReviewPath: path.resolve(googleOAuthReviewPath),
      thirdPartyReviewPath: path.resolve(thirdPartyReviewPath),
    },
    blockerCount: paidBeta.blockers?.length || actions.filter(action => action.status !== 'ready').length,
    blockers: paidBeta.blockers || actions.filter(action => action.status !== 'ready').map(action => action.title),
    ownerBrief,
    actions,
    recommendedOrder: [
      'clean_mac_install',
      'developer_id_signing',
      'direct_download_hosting',
      'google_oauth',
      'mapbox_review',
      'manifest_blockers',
      'paid_beta_preflight',
    ],
  };
}

function buildOwnerBrief({ actions = [], primaryArtifact = {}, hostPreflight = {} }) {
  const activeActions = actions.filter(action => action.status !== 'ready');
  const evidenceActions = activeActions.filter(action => !['manifest_blockers', 'paid_beta_preflight'].includes(action.id));
  const internalActions = activeActions.filter(action => ['manifest_blockers', 'paid_beta_preflight'].includes(action.id));
  const next = evidenceActions.length ? evidenceActions : internalActions;
  return {
    summary: activeActions.length
      ? `${evidenceActions.length} outside-owner handoff(s) and ${internalActions.length} release-engineer gate(s) remain before paid beta. Start with the outside-owner handoffs below, then run the release-engineer gates.`
      : 'All owner actions are ready. Run the final paid-beta preflight before sharing with users.',
    distributionModel: 'Jasper is a direct-download Mac app. The app and local agent run on the user Mac; the website is a static download host and cloud accounts are used only for connected services.',
    handoffNote: 'The Send files paths assume the commercial release packet has already been generated by the release engineer. If this owner-action packet was generated alone, regenerate the full commercial packet before sending handoffs so the tester packet, evidence kit, DMG, checksums, and site archive are current.',
    primaryArtifact: primaryArtifact.fileName || '',
    primaryArtifactSha256: primaryArtifact.sha256 || '',
    hostedDownloadUrl: hostPreflight.ready ? hostPreflight.baseUrl : '',
    doNotSend: [
      'Do not send the source repository, .env files, OAuth tokens, API keys, local memory files, mailbox data, or screenshots containing private data.',
      'Do not ask a normal tester to run npm, Node, Terminal, or developer tools.',
      'Do not mark a blocker ready from a verbal confirmation; require the evidence file or report listed in this packet.',
    ],
    nextActions: next.map(action => ({
      id: action.id,
      title: action.title,
      status: action.status,
      audience: action.nextAction?.audience || action.owner,
      plainRequest: action.nextAction?.plainRequest || action.doneWhen,
      send: action.nextAction?.send || [],
      askFor: action.nextAction?.askFor || [],
      afterReturn: action.nextAction?.afterReturn || [],
    })),
  };
}

function primaryReleaseArtifact(evidence = {}, manifest = {}, paidBeta = {}) {
  const dmg = manifest.dmg?.primaryDirectDownload !== false && (manifest.dmg?.fileName || evidence.artifact?.dmg?.fileName || paidBeta.artifact?.kind === 'dmg')
    ? {
        kind: 'dmg',
        fileName: manifest.dmg?.fileName || evidence.artifact?.dmg?.fileName || paidBeta.artifact?.fileName || '',
        sha256: manifest.dmg?.sha256 || evidence.artifact?.dmg?.sha256 || paidBeta.artifact?.sha256 || '',
        sizeBytes: manifest.dmg?.sizeBytes || evidence.artifact?.dmg?.sizeBytes || paidBeta.artifact?.sizeBytes || 0,
        fallbackFileName: manifest.zip?.fileName || evidence.artifact?.fileName || paidBeta.artifact?.fallbackFileName || '',
        fallbackSha256: manifest.zip?.sha256 || evidence.artifact?.sha256 || paidBeta.artifact?.fallbackSha256 || '',
      }
    : null;
  if (dmg) return dmg;
  return {
    kind: 'zip',
    fileName: manifest.zip?.fileName || evidence.artifact?.fileName || paidBeta.artifact?.fileName || '',
    sha256: manifest.zip?.sha256 || evidence.artifact?.sha256 || paidBeta.artifact?.sha256 || '',
    sizeBytes: manifest.zip?.sizeBytes || evidence.artifact?.sizeBytes || paidBeta.artifact?.sizeBytes || 0,
  };
}

async function readHostPreflight(hostPreflightPath) {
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
    };
  }
}

export async function writeCommercialOwnerActionPacket(packet, options = {}) {
  const jsonPath = path.resolve(options.jsonPath || path.join(releaseRoot, `${appName}-commercial-owner-action-packet.json`));
  const outPath = path.resolve(options.outPath || path.join(releaseRoot, `${appName}-commercial-owner-action-packet.md`));
  await fs.mkdir(path.dirname(jsonPath), { recursive: true });
  await fs.writeFile(jsonPath, `${JSON.stringify(packet, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(outPath, commercialOwnerActionPacketMarkdown(packet), 'utf8');
  return { jsonPath, outPath };
}

export function commercialOwnerActionPacketMarkdown(packet) {
  const lines = [
    '# Jasper Commercial Owner Action Packet',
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
    '## Plain-Language Release Owner Brief',
    '',
    packet.ownerBrief?.summary || 'No owner brief was generated.',
    '',
    `Distribution model: ${packet.ownerBrief?.distributionModel || 'Jasper is a direct-download Mac app with local runtime and connected cloud services.'}`,
    `Handoff note: ${packet.ownerBrief?.handoffNote || 'Run npm run release:commercial:packet before sending owner handoffs.'}`,
    '',
    ...(packet.ownerBrief?.nextActions?.length
      ? [
          '### Do These Next',
          '',
          ...packet.ownerBrief.nextActions.flatMap((action, index) => [
            `${index + 1}. ${action.title}`,
            `   - Send to: ${action.audience}`,
            `   - Ask: ${action.plainRequest}`,
            ...(action.send?.length ? ['   - Send files:', ...action.send.map(item => `     - ${item}`)] : []),
            ...(action.askFor?.length ? ['   - Ask them to return:', ...action.askFor.map(item => `     - ${item}`)] : []),
            ...(action.afterReturn?.length ? ['   - After it comes back:', ...action.afterReturn.map(item => `     - ${item}`)] : []),
            '',
          ]),
        ]
      : [
          '### Do These Next',
          '',
          '1. Run the final paid-beta preflight and keep the generated evidence with the release packet.',
          '',
        ]),
    '### Do Not Send',
    '',
    ...((packet.ownerBrief?.doNotSend || []).map(item => `- ${item}`)),
    '',
    '## Current Paid-Beta Blockers',
    '',
    ...(packet.blockers.length ? packet.blockers.map(blocker => `- ${blocker}`) : ['- None']),
    '',
    '## Owner Actions',
    '',
  ];

  for (const action of packet.actions) {
    lines.push(
      `### ${action.status === 'ready' ? 'READY' : 'BLOCKED'}: ${action.title}`,
      '',
      `- Owner: ${action.owner}`,
      `- Evidence: ${action.evidenceFile}`,
      `- Current state: ${action.currentState}`,
      `- Done when: ${action.doneWhen}`,
      `- Plain request: ${action.nextAction?.plainRequest || action.doneWhen}`,
      ...(action.nextAction?.send?.length ? ['- Send files:', ...action.nextAction.send.map(item => `  - ${item}`)] : []),
      ...(action.nextAction?.askFor?.length ? ['- Ask them to return:', ...action.nextAction.askFor.map(item => `  - ${item}`)] : []),
      ...(action.nextAction?.afterReturn?.length ? ['- After return:', ...action.nextAction.afterReturn.map(item => `  - ${item}`)] : []),
    );
    lines.push('');
  }

  lines.push(
    '## Release Engineer Command Appendix',
    '',
    'These commands are for Jasper release engineering, not for normal testers, paid-beta users, Apple account owners, Google account owners, or web-host owners.',
    '',
  );
  for (const action of packet.actions) {
    lines.push(
      `### ${action.title}`,
      '',
      `- Status: ${action.status}`,
      `- Current state: ${action.currentState}`,
      ...(action.issues.length ? ['- Open issues:', ...action.issues.map(issue => `  - ${issue}`)] : []),
      '- Commands:',
      ...action.commands.map(command => `- \`${command}\``),
      '',
    );
  }

  lines.push(
    '## Final Sequence',
    '',
    '1. Complete the owner actions above.',
    '2. Ask the release engineer to sync the manifest blockers after the underlying evidence reports are ready.',
    '3. Ask the release engineer to run the hard paid-beta preflight.',
    '4. Only share with paid beta users after the preflight exits 0.',
    '',
  );
  return lines.join(os.EOL);
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

async function main() {
  const options = parseCommercialOwnerActionPacketArgs(process.argv.slice(2));
  const packet = await buildCommercialOwnerActionPacket(options);
  const output = await writeCommercialOwnerActionPacket(packet, options);
  console.log(JSON.stringify({
    ok: packet.ready,
    ready: packet.ready,
    blockerCount: packet.blockerCount,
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
