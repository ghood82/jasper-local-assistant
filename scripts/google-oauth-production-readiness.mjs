import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultReviewPath = path.join(
  projectRoot,
  'docs',
  'compliance',
  'jasper-alpha-google-oauth-production.md',
);
const defaultOutPath = path.join(projectRoot, 'release', 'alpha', 'Jasper Alpha-google-oauth-readiness.json');
const requiredCallbackUri = 'http://127.0.0.1:8787/oauth/gmail/callback';
const expectedCurrentGmailScopes = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.send',
];
const knownGmailScopes = new Set([
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.addons.current.action.compose',
  'https://www.googleapis.com/auth/gmail.addons.current.message.action',
  'https://www.googleapis.com/auth/gmail.addons.current.message.metadata',
  'https://www.googleapis.com/auth/gmail.addons.current.message.readonly',
  'https://www.googleapis.com/auth/gmail.labels',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing',
]);
const restrictedGmailScopes = new Set([
  'https://mail.google.com/',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.insert',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.metadata',
  'https://www.googleapis.com/auth/gmail.settings.basic',
  'https://www.googleapis.com/auth/gmail.settings.sharing',
]);
const sensitiveGmailScopes = new Set([
  'https://www.googleapis.com/auth/gmail.addons.current.message.metadata',
  'https://www.googleapis.com/auth/gmail.addons.current.message.readonly',
  'https://www.googleapis.com/auth/gmail.send',
]);
const requiredEvidenceFields = [
  'Jasper-owned Google Cloud project name',
  'OAuth consent screen publishing status',
  'Domain ownership status',
  'Production OAuth client ID owner',
  'Production ownership attestation',
  'Authorized redirect URI list',
  'Gmail scopes requested',
  'Scope justification document',
  'Privacy policy URL',
  'Terms URL',
  'Verification Center request or approval link',
  'Restricted-scope security assessment status',
  'Test account result',
  'Date approved',
  'Owner',
];
const placeholderPattern = /^(?:pending|todo|tbd|unknown|missing|none|not set|not-set|n\/a|na|not applicable|if applicable|-|_)$/i;

export function parseGoogleOAuthReadinessArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));

  return {
    reviewPath: values.get('--review') || values.get('--google-oauth-review') || defaultReviewPath,
    outPath: values.get('--out') || defaultOutPath,
    allowNotReady: flags.has('--allow-not-ready'),
  };
}

export async function readGoogleOAuthReadiness(reviewPath = defaultReviewPath) {
  const resolvedReviewPath = path.resolve(reviewPath);
  const text = await fs.readFile(resolvedReviewPath, 'utf8').catch(() => '');
  if (!text) {
    return {
      schema: 'jasper.googleOAuthProductionReadiness.v1',
      generatedAt: new Date().toISOString(),
      reviewPath: resolvedReviewPath,
      status: 'missing',
      ready: false,
      evidence: {},
      scopes: [],
      missingEvidence: requiredEvidenceFields,
      issues: [`Google OAuth production readiness document was not found at ${resolvedReviewPath}.`],
      summary: 'Google OAuth production readiness document was not found.',
    };
  }
  return parseGoogleOAuthReadinessText(text, { reviewPath: resolvedReviewPath });
}

export function parseGoogleOAuthReadinessText(text, options = {}) {
  // Fenced examples are documentation, not owner evidence.
  let fence = '';
  const fencedLines = [];
  text = String(text).split(/\r?\n/).filter(line => {
    const marker = line.match(/^\s*(`{3,}|~{3,})/);
    if (!fence && marker) { fence = marker[1]; return false; }
    if (fence) {
      fencedLines.push(line);
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && line.trim() === marker[1]) fence = '';
      return false;
    }
    return true;
  }).join('\n');
  const status = normalizeStatus(readStatus(text) || 'unknown');
  const evidence = Object.fromEntries(requiredEvidenceFields.map(label => [label, readField(text, label)]));
  const scopes = extractScopes(evidence['Gmail scopes requested']);
  const missingEvidence = requiredEvidenceFields.filter(label => isMissingEvidence(label, evidence[label], scopes));
  const issues = [];
  if (fence) issues.push('Unterminated Markdown code fence: close it with the same marker and at least the opening length before submitting evidence.');

  if (status !== 'production-ready') {
    const hasUnfencedStatus = Boolean(fieldMatch(text, 'Status')) || /^[ \t]*Status:/im.test(text);
    const fenceHint = !hasUnfencedStatus && readStatus(fencedLines.join('\n')) ? ' The status appears only inside a fenced example; edit the unfenced - Status: line near the top of the document.' : '';
    issues.push(`Status is ${status || 'unknown'}; expected production-ready.${fenceHint}`);
  }
  for (const label of missingEvidence) {
    issues.push(!fieldMatch(text, label) && readField(fencedLines.join('\n'), label)
      ? `${label} was found only inside a fenced example; add actual owner evidence outside the fence.`
      : `${label} is missing or still a placeholder.`);
  }

  const projectName = evidence['Jasper-owned Google Cloud project name'];
  const clientOwner = evidence['Production OAuth client ID owner'];
  const consentStatus = evidence['OAuth consent screen publishing status'];
  const ownerEvidence = `${projectName} ${clientOwner}`;
  if (/(personal|user[- ]owned|tester[- ]owned|developer[- ]owned|developer sandbox|self[- ]owned|dev sandbox|test client|bring your own|\bBYO\b|fork-only|fork[- ]by[- ]user)/i.test(ownerEvidence)) {
    issues.push('Commercial Gmail readiness requires a Jasper-owned production Google Cloud project and OAuth client, not a user-owned or developer-owned OAuth app.');
  }
  if (!/\bjasper\b/i.test(clientOwner) || !/\bjasper\b/i.test(projectName)) {
    issues.push('Jasper-owned Google Cloud project and OAuth client ownership must be explicit in the evidence.');
  }
  const consentLabel = consentStatus.split(';', 1)[0].trim()
    .replace(/\s*\((production|published|verified)\)\s*$/i, ' / $1');
  if (!/^(?:(?:in\s+)?production|published)(?:\s*\/\s*(?:production|published|verified))*$/i.test(consentLabel)) {
    issues.push('OAuth consent screen must use a label before the first semicolon: Production, In production, or Published; optional slash or parenthesized suffixes are production, published, or verified. Put explanatory detail after a semicolon.');
  }
  const normalizedConsent = consentStatus.normalize('NFKC').replace(/\p{Dash_Punctuation}/gu, '-');
  const disqualifyingConsent = normalizedConsent.match(/\b(testing|internal|draft|unpublished|unverified|pending|sandbox)\b|\b(test users?|closed group|limited audience|restricted audience|closed beta|private beta|test[- ]only)\b|\bonly\s+(?:approved|invited|allowlisted)\s+users?\b|\b(non|pre)[- ]?production\b|\b(not|never)(?:\s+currently)?(?:\s+in)?\s+(production|published)\b/i);
  if (disqualifyingConsent) issues.push(`OAuth consent screen must have no disqualifying state; found: ${disqualifyingConsent[0]}.`);

  const redirectUris = splitList(evidence['Authorized redirect URI list']);
  if (!redirectUris.includes(requiredCallbackUri)) {
    issues.push(`Authorized redirect URI list must include ${requiredCallbackUri}.`);
  }
  if (!isHttpsUrl(evidence['Privacy policy URL'])) {
    issues.push('Privacy policy URL must be an HTTPS URL.');
  }
  if (!isHttpsUrl(evidence['Terms URL'])) {
    issues.push('Terms URL must be an HTTPS URL.');
  }

  const unknownScopes = scopes.filter(scope => !knownGmailScopes.has(scope));
  if (unknownScopes.length) {
    issues.push(`Gmail scopes requested include unknown or unsupported scopes: ${unknownScopes.join(', ')}.`);
  }
  const missingExpectedScopes = expectedCurrentGmailScopes.filter(scope => !scopes.includes(scope));
  if (missingExpectedScopes.length) {
    issues.push(`Current Gmail feature set is missing expected scopes: ${missingExpectedScopes.join(', ')}.`);
  }

  const usesRestrictedScopes = scopes.some(scope => restrictedGmailScopes.has(scope));
  const usesSensitiveScopes = scopes.some(scope => sensitiveGmailScopes.has(scope));
  const securityAssessment = evidence['Restricted-scope security assessment status'];
  if (usesRestrictedScopes && isPlaceholderValue(securityAssessment)) {
    issues.push('Restricted Gmail scopes require recorded security-assessment status or approved exception.');
  }
  if ((usesRestrictedScopes || usesSensitiveScopes) && !looksVerified(evidence['Verification Center request or approval link'])) {
    issues.push('Sensitive or restricted Gmail scopes require a Verification Center request or approval link.');
  }

  const testResult = evidence['Test account result'];
  if (!/GMAIL CONNECTED|real Google redirect|code\/state|code and state|connected Gmail/i.test(testResult)) {
    issues.push('Test account result must prove a real Google OAuth redirect and connected Gmail state.');
  }
  if (/redirect_uri_mismatch|access blocked|unverified app|testing[- ]limit|invalid request/i.test(testResult)) {
    issues.push('Test account result still includes an OAuth production error.');
  }

  const dedupedIssues = [...new Set(issues)];
  const ready = status === 'production-ready' && dedupedIssues.length === 0;
  return {
    schema: 'jasper.googleOAuthProductionReadiness.v1',
    generatedAt: new Date().toISOString(),
    reviewPath: options.reviewPath ? path.resolve(options.reviewPath) : '',
    status: ready ? 'production-ready' : status,
    ready,
    requiredCallbackUri,
    expectedCurrentGmailScopes,
    evidence,
    scopes,
    scopeClassifications: scopes.map(scope => ({
      scope,
      classification: restrictedGmailScopes.has(scope)
        ? 'restricted'
        : sensitiveGmailScopes.has(scope)
          ? 'sensitive'
          : 'non-sensitive-or-unknown',
    })),
    missingEvidence,
    issues: dedupedIssues,
    summary: ready
      ? 'Google OAuth production setup, Gmail scope verification, and real-user connection evidence are ready.'
      : `Google OAuth production readiness is ${status}; ${dedupedIssues.length} issue(s) remain.`,
  };
}

export async function writeGoogleOAuthReadinessReport(report, outPath = defaultOutPath) {
  const resolvedOutPath = path.resolve(outPath);
  await fs.mkdir(path.dirname(resolvedOutPath), { recursive: true });
  await fs.writeFile(resolvedOutPath, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return resolvedOutPath;
}

function readStatus(text) {
  const match = text.match(/^[ \t]*-[ \t]*Status:[ \t]*([^\r\n]+)[ \t]*$/im)
    || text.match(/^[ \t]*Status:[ \t]*([^\r\n]+)[ \t]*$/im);
  return match?.[1] || '';
}

function fieldMatch(text, label) {
  const escapedLabel = label === 'Restricted-scope security assessment status'
    ? `${escapeRegExp(label)}(?:, if applicable)?`
    : escapeRegExp(label);
  const pattern = new RegExp(`^[ \\t]*-[ \\t]*${escapedLabel}:[ \\t]*([^\\r\\n]*)[ \\t]*$`, 'im');
  return text.match(pattern);
}

function readField(text, label) {
  return (fieldMatch(text, label)?.[1] || '').trim();
}

function isMissingEvidence(label, value, scopes) {
  if (label === 'Restricted-scope security assessment status') {
    return scopes.some(scope => restrictedGmailScopes.has(scope)) && isPlaceholderValue(value);
  }
  return isPlaceholderValue(value);
}

function isPlaceholderValue(value) {
  const normalized = String(value || '').trim();
  return !normalized || placeholderPattern.test(normalized);
}

function normalizeStatus(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[`'"]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function splitList(value) {
  return String(value || '')
    .split(/[,;\s]+/)
    .map(cleanListToken)
    .filter(Boolean);
}

function extractScopes(value) {
  return splitList(value)
    .filter(item => /^https:\/\/(?:mail\.google\.com\/|www\.googleapis\.com\/auth\/gmail\.)/.test(item));
}

function isHttpsUrl(value) {
  return /^https:\/\/[^\s/$.?#].[^\s]*$/i.test(String(value || '').trim());
}

function looksVerified(value) {
  const text = String(value || '').trim();
  return !isPlaceholderValue(text) && (/https:\/\/|approved|submitted|request/i.test(text));
}

function cleanListToken(value) {
  return String(value || '')
    .trim()
    .replace(/^[`'"(<[]+/g, '')
    .replace(/[`'">)\].,;]+$/g, '');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function main() {
  const options = parseGoogleOAuthReadinessArgs(process.argv.slice(2));
  const report = await readGoogleOAuthReadiness(options.reviewPath);
  const outPath = await writeGoogleOAuthReadinessReport(report, options.outPath);
  console.log(JSON.stringify({
    ok: report.ready,
    ready: report.ready,
    status: report.status,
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
