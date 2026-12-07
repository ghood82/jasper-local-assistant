import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultReviewPath = path.join(projectRoot, 'docs', 'compliance', 'jasper-alpha-third-party-review.md');
const defaultOutPath = path.join(projectRoot, 'release', 'alpha', 'Jasper Alpha-third-party-readiness.json');
const packageJsonPath = path.join(projectRoot, 'package.json');
const mapboxPackageName = 'mapbox-gl';
const requiredMapboxEvidenceFields = [
  'Production Mapbox account owner',
  'Billing owner',
  'Production public token owner',
  'Production public token scope list',
  'Token restriction strategy',
  'Domain/app restriction status',
  'Terms review owner',
  'Terms review decision or approval link',
  'Approved feature scope',
  'Date approved',
  'Owner',
];
const placeholderPattern = /^(?:pending|todo|tbd|unknown|missing|none|not set|not-set|n\/a|na|not applicable|if applicable|-|_)$/i;

export function parseThirdPartyCommercialReadinessArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));

  return {
    reviewPath: values.get('--review') || values.get('--third-party-review') || defaultReviewPath,
    outPath: values.get('--out') || defaultOutPath,
    allowNotReady: flags.has('--allow-not-ready'),
  };
}

export async function readThirdPartyCommercialReadiness(reviewPath = defaultReviewPath, options = {}) {
  const resolvedReviewPath = path.resolve(reviewPath);
  const text = await fs.readFile(resolvedReviewPath, 'utf8').catch(() => '');
  const packageJson = await readPackageJson(options.packageJsonPath || packageJsonPath);
  const expectedMapboxVersion = normalizeVersion(packageJson.dependencies?.[mapboxPackageName] || '');

  if (!expectedMapboxVersion) {
    return {
      schema: 'jasper.thirdPartyCommercialReadiness.v1',
      generatedAt: new Date().toISOString(),
      reviewPath: resolvedReviewPath,
      ready: true,
      mapboxStatus: 'not-applicable',
      mapbox: {
        package: mapboxPackageName,
        currentVersion: '',
        expectedVersion: '',
        evidence: {},
        tokenScopes: [],
        missingEvidence: [],
        issues: [],
      },
      issues: [],
      summary: 'Mapbox commercial review is not required because mapbox-gl is not a runtime dependency.',
    };
  }

  if (!text) {
    return missingReport(resolvedReviewPath, expectedMapboxVersion);
  }

  return parseThirdPartyCommercialReadinessText(text, {
    reviewPath: resolvedReviewPath,
    expectedMapboxVersion,
  });
}

export function parseThirdPartyCommercialReadinessText(text, options = {}) {
  const mapboxSection = sectionForHeading(text, 'mapbox-gl');
  if (!mapboxSection) {
    return missingReport(options.reviewPath || '', options.expectedMapboxVersion || '', [
      'mapbox-gl review section was not found.',
    ]);
  }

  const status = normalizeStatus(readField(mapboxSection, 'Status') || 'unknown');
  const currentVersion = normalizeVersion(readField(mapboxSection, 'Current version'));
  const evidence = Object.fromEntries(requiredMapboxEvidenceFields.map(label => [label, readField(mapboxSection, label)]));
  const missingEvidence = requiredMapboxEvidenceFields.filter(label => isPlaceholderValue(evidence[label]));
  const issues = [];

  if (status !== 'approved') {
    issues.push(`mapbox-gl status is ${status || 'unknown'}; expected approved.`);
  }
  for (const label of missingEvidence) {
    issues.push(`${label} is missing or still a placeholder.`);
  }

  if (options.expectedMapboxVersion && currentVersion !== options.expectedMapboxVersion) {
    issues.push(`mapbox-gl current version ${currentVersion || 'missing'} does not match package.json ${options.expectedMapboxVersion}.`);
  }

  const tokenScopes = splitList(evidence['Production public token scope list']);
  if (!tokenScopes.includes('styles:read') || !tokenScopes.includes('fonts:read')) {
    issues.push('Production public token scope list must include styles:read and fonts:read.');
  }
  if (tokenScopes.some(scope => /:write$|tokens:|uploads:|tilesets:|datasets:write|user:write|secret|sk\./i.test(scope))) {
    issues.push('Production public token scope list includes write, token-management, upload, or secret-token risk.');
  }

  const tokenStrategy = evidence['Token restriction strategy'];
  const restrictionStatus = evidence['Domain/app restriction status'];
  if (!/distinct|production|environment/i.test(tokenStrategy)) {
    issues.push('Token restriction strategy must describe a distinct production token strategy.');
  }
  if (!/restricted|approved exception|documented exception|direct-download exception/i.test(restrictionStatus)) {
    issues.push('Domain/app restriction status must record restrictions or an approved direct-download exception.');
  }

  const termsReview = evidence['Terms review decision or approval link'];
  if (!looksApprovedOrLinked(termsReview)) {
    issues.push('Terms review decision or approval link must include an approval/link signal.');
  }

  const dedupedIssues = [...new Set(issues)];
  const ready = status === 'approved' && dedupedIssues.length === 0;
  return {
    schema: 'jasper.thirdPartyCommercialReadiness.v1',
    generatedAt: new Date().toISOString(),
    reviewPath: options.reviewPath ? path.resolve(options.reviewPath) : '',
    ready,
    mapboxStatus: ready ? 'approved' : status,
    mapbox: {
      package: mapboxPackageName,
      currentVersion,
      expectedVersion: options.expectedMapboxVersion || '',
      evidence,
      tokenScopes,
      missingEvidence,
      issues: dedupedIssues,
    },
    issues: dedupedIssues,
    summary: ready
      ? 'Mapbox commercial review, account ownership, token strategy, and terms evidence are ready.'
      : `Mapbox commercial readiness is ${status}; ${dedupedIssues.length} issue(s) remain.`,
  };
}

export async function writeThirdPartyCommercialReadinessReport(report, outPath = defaultOutPath) {
  const resolvedOutPath = path.resolve(outPath);
  await fs.mkdir(path.dirname(resolvedOutPath), { recursive: true });
  await fs.writeFile(resolvedOutPath, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return resolvedOutPath;
}

async function readPackageJson(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return { dependencies: {} };
  }
}

function missingReport(reviewPath, expectedMapboxVersion, extraIssues = []) {
  const issues = extraIssues.length
    ? extraIssues
    : [`Third-party commercial review document was not found at ${reviewPath}.`];
  return {
    schema: 'jasper.thirdPartyCommercialReadiness.v1',
    generatedAt: new Date().toISOString(),
    reviewPath,
    ready: false,
    mapboxStatus: 'missing',
    mapbox: {
      package: mapboxPackageName,
      currentVersion: '',
      expectedVersion: expectedMapboxVersion || '',
      evidence: {},
      tokenScopes: [],
      missingEvidence: requiredMapboxEvidenceFields,
      issues,
    },
    issues,
    summary: 'Mapbox commercial readiness document or section was not found.',
  };
}

function sectionForHeading(text, heading) {
  const escaped = escapeRegExp(heading);
  const headingPattern = new RegExp(`^###\\s+${escaped}\\s*$`, 'im');
  const match = headingPattern.exec(text);
  if (!match) return '';
  const rest = text.slice(match.index + match[0].length);
  const nextHeadingIndex = rest.search(/^#{2,3}\s+/m);
  return (nextHeadingIndex === -1 ? rest : rest.slice(0, nextHeadingIndex)).trim();
}

function readField(text, label) {
  const pattern = new RegExp(`^[ \\t]*-[ \\t]*${escapeRegExp(label)}:[ \\t]*([^\\r\\n]*)[ \\t]*$`, 'im');
  return (text.match(pattern)?.[1] || '').trim();
}

function normalizeStatus(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[`'"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeVersion(value) {
  return String(value || '')
    .trim()
    .replace(/^[`'"~^<>=\s]+/g, '')
    .replace(/[`'"\s]+$/g, '');
}

function splitList(value) {
  return String(value || '')
    .split(/[,;\s]+/)
    .map(cleanListToken)
    .filter(Boolean);
}

function cleanListToken(value) {
  return String(value || '')
    .trim()
    .replace(/^[`'"(<[]+/g, '')
    .replace(/[`'">)\].,;]+$/g, '');
}

function isPlaceholderValue(value) {
  const normalized = String(value || '').trim();
  return !normalized || placeholderPattern.test(normalized);
}

function looksApprovedOrLinked(value) {
  const text = String(value || '').trim();
  return !isPlaceholderValue(text) && (/https:\/\/|approved|accepted|complete|reviewed/i.test(text));
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function main() {
  const options = parseThirdPartyCommercialReadinessArgs(process.argv.slice(2));
  const report = await readThirdPartyCommercialReadiness(options.reviewPath);
  const outPath = await writeThirdPartyCommercialReadinessReport(report, options.outPath);
  console.log(JSON.stringify({
    ok: report.ready,
    ready: report.ready,
    mapboxStatus: report.mapboxStatus,
    issueCount: report.issues.length,
    issues: report.issues,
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
