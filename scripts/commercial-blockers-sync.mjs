import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readGoogleOAuthReadiness } from './google-oauth-production-readiness.mjs';
import { readThirdPartyCommercialReadiness } from './third-party-commercial-readiness.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';

const blockerRules = [
  {
    id: 'clean_mac_install',
    label: 'Clean-Mac install checklist',
    pattern: /clean[- ]mac|human install|widening alpha/i,
    ready: readiness => readiness.cleanMacInstallReady,
  },
  {
    id: 'developer_id_signing',
    label: 'Developer ID signing and notarization',
    pattern: /signing|notarization|notarized|developer id/i,
    ready: readiness => readiness.signingReady,
  },
  {
    id: 'google_oauth',
    label: 'Jasper-owned Google OAuth production setup',
    pattern: /google|gmail|oauth/i,
    ready: readiness => readiness.googleOAuthReady,
  },
  {
    id: 'third_party_commercial_review',
    label: 'Third-party commercial/legal review',
    pattern: /mapbox|third[- ]party|commercial\/legal review/i,
    ready: readiness => readiness.thirdPartyReady,
  },
];

export function parseCommercialBlockerSyncArgs(argv = []) {
  const flags = new Set(argv);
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
    manifestPath: values.get('--manifest') || path.join(releaseRoot, `${outputName}.manifest.json`),
    evidencePath: values.get('--evidence') || path.join(releaseRoot, `${outputName}.evidence.json`),
    googleOAuthReviewPath: values.get('--google-oauth-review')
      || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-google-oauth-production.md'),
    thirdPartyReviewPath: values.get('--third-party-review')
      || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-third-party-review.md'),
    outPath: values.get('--out') || path.join(releaseRoot, `${appName}-commercial-blockers-sync.json`),
    dryRun: flags.has('--dry-run'),
    allowNotReady: flags.has('--allow-not-ready'),
  };
}

export async function syncCommercialBlockers(options = {}) {
  const arch = options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = `${appName}-darwin-${arch}`;
  const manifestPath = path.resolve(options.manifestPath || path.join(releaseRoot, `${outputName}.manifest.json`));
  const evidencePath = path.resolve(options.evidencePath || path.join(releaseRoot, `${outputName}.evidence.json`));
  const googleOAuthReviewPath = options.googleOAuthReviewPath
    || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-google-oauth-production.md');
  const thirdPartyReviewPath = options.thirdPartyReviewPath
    || path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-third-party-review.md');
  const [manifest, evidence, googleOAuth, thirdParty] = await Promise.all([
    readJson(manifestPath, 'release manifest'),
    readJson(evidencePath, 'alpha release evidence').catch(() => ({})),
    readGoogleOAuthReadiness(googleOAuthReviewPath),
    readThirdPartyCommercialReadiness(thirdPartyReviewPath),
  ]);

  const existingBlockers = Array.isArray(manifest.commercialBlockers)
    ? manifest.commercialBlockers
    : [];
  const readiness = {
    cleanMacInstallReady: evidence.manualEvidence?.cleanMacInstall?.result === 'PASS'
      && evidence.manualEvidence?.cleanMacInstall?.valid === true,
    signingReady: manifest.signing?.status === 'developer-id-notarized'
      && manifest.signing?.gatekeeperAccepted === true,
    googleOAuthReady: googleOAuth.ready === true,
    thirdPartyReady: thirdParty.ready === true,
  };

  const removedBlockers = [];
  const remainingBlockers = [];
  const blockerDecisions = existingBlockers.map(blocker => {
    const rule = blockerRules.find(candidate => candidate.pattern.test(blocker));
    if (!rule) {
      remainingBlockers.push(blocker);
      return {
        blocker,
        ruleId: 'unknown',
        label: 'Unknown blocker',
        removed: false,
        ready: false,
        reason: 'No known release evidence rule matched this blocker.',
      };
    }
    const ready = Boolean(rule.ready(readiness));
    if (ready) removedBlockers.push(blocker);
    else remainingBlockers.push(blocker);
    return {
      blocker,
      ruleId: rule.id,
      label: rule.label,
      removed: ready,
      ready,
      reason: ready
        ? `${rule.label} evidence is ready.`
        : `${rule.label} evidence is not ready.`,
    };
  });

  const updatedManifest = {
    ...manifest,
    generatedAt: new Date().toISOString(),
    commercialBlockers: remainingBlockers,
    commercialBlockerSync: {
      syncedAt: new Date().toISOString(),
      evidencePath: path.relative(projectRoot, evidencePath).split(path.sep).join('/'),
      removedCount: removedBlockers.length,
      remainingCount: remainingBlockers.length,
    },
  };

  if (!options.dryRun) {
    await fs.writeFile(manifestPath, `${JSON.stringify(updatedManifest, null, 2)}${os.EOL}`, 'utf8');
  }

  return {
    schema: 'jasper.commercialBlockerSync.v1',
    generatedAt: new Date().toISOString(),
    dryRun: Boolean(options.dryRun),
    ready: remainingBlockers.length === 0,
    manifestPath,
    evidencePath,
    readiness,
    googleOAuth: {
      ready: googleOAuth.ready === true,
      status: googleOAuth.status || '',
      issueCount: googleOAuth.issues?.length || 0,
    },
    thirdParty: {
      ready: thirdParty.ready === true,
      mapboxStatus: thirdParty.mapboxStatus || '',
      issueCount: thirdParty.issues?.length || 0,
    },
    removedBlockers,
    remainingBlockers,
    blockerDecisions,
    summary: remainingBlockers.length
      ? `${remainingBlockers.length} commercial blocker(s) remain in the release manifest.`
      : 'Release manifest commercial blockers are clear.',
  };
}

export async function writeCommercialBlockerSyncReport(report, outPath) {
  const resolvedOutPath = path.resolve(outPath);
  await fs.mkdir(path.dirname(resolvedOutPath), { recursive: true });
  await fs.writeFile(resolvedOutPath, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return resolvedOutPath;
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

async function main() {
  const options = parseCommercialBlockerSyncArgs(process.argv.slice(2));
  const report = await syncCommercialBlockers(options);
  const outPath = await writeCommercialBlockerSyncReport(report, options.outPath);
  console.log(JSON.stringify({
    ok: report.ready,
    ready: report.ready,
    dryRun: report.dryRun,
    removedCount: report.removedBlockers.length,
    remainingCount: report.remainingBlockers.length,
    remainingBlockers: report.remainingBlockers,
    output: outPath,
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
