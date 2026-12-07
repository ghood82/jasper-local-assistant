import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';
const defaultManifestPath = path.join(releaseRoot, `${appName}-download-page`, 'download-page-manifest.json');
const defaultOutPath = path.join(releaseRoot, `${appName}-direct-download-host-preflight.json`);
const localPathPattern = /(?:\/Users\/|\/var\/folders\/|[A-Z]:\\Users\\)/i;
const secretValuePattern = /(?:\.env\.local|client_secret\s*[:=]|refresh_token\s*[:=]|sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{20,})/i;

const pageChecks = [
  {
    id: 'index',
    fileName: 'index.html',
    requiredText: [
      'Download Jasper for Mac',
      'Local-first Mac assistant',
      'privacy.html',
      'terms.html',
      'gmail-data-use.html',
    ],
  },
  {
    id: 'privacy',
    fileName: 'privacy.html',
    requiredText: [
      'Jasper Alpha Privacy Notice',
      'direct-download Mac app',
      'does not sell Gmail data',
      'Google Account permissions',
    ],
  },
  {
    id: 'terms',
    fileName: 'terms.html',
    requiredText: [
      'Jasper Alpha Terms',
      'not distributed through the Mac App Store',
      'should not ask normal users to create Google Cloud projects',
      'Risky Capabilities',
    ],
  },
  {
    id: 'gmail_data_use',
    fileName: 'gmail-data-use.html',
    requiredText: [
      'Jasper Alpha Gmail Data Use',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/gmail.send',
      'Revoke Jasper access from your Google Account permissions page',
    ],
  },
];

export function parseDirectDownloadHostPreflightArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  return {
    baseUrl: values.get('--base-url') || values.get('--url') || '',
    manifestPath: path.resolve(values.get('--manifest') || defaultManifestPath),
    outPath: path.resolve(values.get('--out') || defaultOutPath),
    allowHttp: flags.has('--allow-http'),
    allowNotReady: flags.has('--allow-not-ready'),
    skipArtifactHash: flags.has('--skip-artifact-hash'),
    timeoutMs: Number(values.get('--timeout-ms') || 30_000),
  };
}

export async function buildDirectDownloadHostPreflight(options = {}) {
  const checks = [];
  const issues = [];
  const generatedAt = new Date().toISOString();
  const manifestPath = path.resolve(options.manifestPath || defaultManifestPath);
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30_000;
  let localManifest = {};

  try {
    localManifest = await readJson(manifestPath);
    record(checks, issues, 'local_manifest_readable', true, 'Local direct-download manifest is readable.', { manifestPath });
  } catch (error) {
    record(checks, issues, 'local_manifest_readable', false, `Local direct-download manifest could not be read: ${error.message}`, { manifestPath });
    return buildReport({ generatedAt, options, manifestPath, localManifest, checks, issues });
  }

  const baseUrlResult = normalizeBaseUrl(options.baseUrl || '');
  if (!baseUrlResult.ok) {
    record(checks, issues, 'base_url_valid', false, baseUrlResult.issue, { baseUrl: options.baseUrl || '' });
    return buildReport({ generatedAt, options, manifestPath, localManifest, checks, issues });
  }

  const baseUrl = baseUrlResult.url;
  record(checks, issues, 'base_url_valid', true, 'Hosted direct-download base URL is valid.', { baseUrl: baseUrl.href });
  if (baseUrl.protocol !== 'https:' && options.allowHttp !== true) {
    record(checks, issues, 'base_url_https', false, 'Hosted direct-download base URL must use HTTPS.', { baseUrl: baseUrl.href });
  } else {
    record(checks, issues, 'base_url_https', true, options.allowHttp === true && baseUrl.protocol === 'http:'
      ? 'HTTP base URL accepted for local smoke testing only.'
      : 'Hosted direct-download base URL uses HTTPS.', { baseUrl: baseUrl.href });
  }

  for (const pageCheck of pageChecks) {
    await verifyPage({ pageCheck, baseUrl, checks, issues, timeoutMs });
  }

  await verifyHostedManifest({ localManifest, baseUrl, checks, issues, timeoutMs });

  const artifactEntries = [
    ['primary_artifact', localManifest.artifact],
    ['fallback_artifact', localManifest.fallbackArtifact],
  ].filter(([, artifact]) => artifact?.href && artifact?.sha256);

  for (const [id, artifact] of artifactEntries) {
    await verifyArtifact({ id, artifact, baseUrl, checks, issues, timeoutMs, skipArtifactHash: options.skipArtifactHash === true });
  }

  return buildReport({ generatedAt, options, manifestPath, localManifest, checks, issues, baseUrl });
}

export async function writeDirectDownloadHostPreflight(report, outPath = defaultOutPath) {
  const resolvedOutPath = path.resolve(outPath);
  await fs.mkdir(path.dirname(resolvedOutPath), { recursive: true });
  await fs.writeFile(resolvedOutPath, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return resolvedOutPath;
}

async function verifyPage({ pageCheck, baseUrl, checks, issues, timeoutMs }) {
  const url = new URL(pageCheck.fileName, ensureTrailingSlash(baseUrl)).href;
  const text = await fetchText({ url, id: `${pageCheck.id}_page`, label: `${pageCheck.fileName} page`, checks, issues, timeoutMs });
  if (!text) return;

  for (const requiredText of pageCheck.requiredText) {
    const ok = text.includes(requiredText);
    record(
      checks,
      issues,
      `${pageCheck.id}_contains_${slug(requiredText)}`,
      ok,
      ok
        ? `${pageCheck.fileName} contains required text: ${requiredText}`
        : `${pageCheck.fileName} is missing required text: ${requiredText}`,
      { url, requiredText },
    );
  }
  verifyNoLocalOrSecretLeak({ id: `${pageCheck.id}_safe_content`, label: pageCheck.fileName, text, url, checks, issues });
}

async function verifyHostedManifest({ localManifest, baseUrl, checks, issues, timeoutMs }) {
  const url = new URL('download-page-manifest.json', ensureTrailingSlash(baseUrl)).href;
  const text = await fetchText({ url, id: 'hosted_manifest', label: 'download-page-manifest.json', checks, issues, timeoutMs });
  if (!text) return;
  verifyNoLocalOrSecretLeak({ id: 'hosted_manifest_safe_content', label: 'download-page-manifest.json', text, url, checks, issues });

  let hostedManifest;
  try {
    hostedManifest = JSON.parse(text);
    record(checks, issues, 'hosted_manifest_json', true, 'Hosted download-page manifest is valid JSON.', { url });
  } catch (error) {
    record(checks, issues, 'hosted_manifest_json', false, `Hosted download-page manifest is not valid JSON: ${error.message}`, { url });
    return;
  }

  compareValue(checks, issues, 'manifest_schema', hostedManifest.schema, localManifest.schema, 'Hosted manifest schema matches local manifest.');
  compareValue(checks, issues, 'manifest_source_commit', hostedManifest.source?.gitCommit, localManifest.source?.gitCommit, 'Hosted manifest source commit matches local manifest.');
  compareArtifact(checks, issues, 'primary_artifact', hostedManifest.artifact, localManifest.artifact);
  compareArtifact(checks, issues, 'fallback_artifact', hostedManifest.fallbackArtifact, localManifest.fallbackArtifact);
  compareValue(checks, issues, 'privacy_policy_file', hostedManifest.policyPages?.privacy?.fileName, localManifest.policyPages?.privacy?.fileName, 'Hosted manifest privacy page matches local manifest.');
  compareValue(checks, issues, 'terms_policy_file', hostedManifest.policyPages?.terms?.fileName, localManifest.policyPages?.terms?.fileName, 'Hosted manifest terms page matches local manifest.');
  compareValue(checks, issues, 'gmail_data_use_policy_file', hostedManifest.policyPages?.gmailDataUse?.fileName, localManifest.policyPages?.gmailDataUse?.fileName, 'Hosted manifest Gmail data-use page matches local manifest.');

  const pathValues = Object.values(hostedManifest.paths || {});
  const pathValuesArePublic = pathValues.length > 0 && pathValues.every(value => {
    const textValue = String(value || '');
    return textValue && !path.isAbsolute(textValue) && !localPathPattern.test(textValue);
  });
  record(
    checks,
    issues,
    'hosted_manifest_paths_public',
    pathValuesArePublic,
    pathValuesArePublic
      ? 'Hosted manifest paths are public-relative filenames.'
      : 'Hosted manifest paths must be public-relative filenames, not local filesystem paths.',
    { paths: hostedManifest.paths || {} },
  );
}

async function verifyArtifact({ id, artifact, baseUrl, checks, issues, timeoutMs, skipArtifactHash }) {
  const artifactUrl = new URL(artifact.href, ensureTrailingSlash(baseUrl)).href;
  if (skipArtifactHash) {
    await verifyArtifactMetadata({ id, artifact, artifactUrl, checks, issues, timeoutMs });
  } else {
    await verifyArtifactHash({ id, artifact, artifactUrl, checks, issues, timeoutMs });
  }

  if (artifact.checksumHref) {
    const checksumUrl = new URL(artifact.checksumHref, ensureTrailingSlash(baseUrl)).href;
    const checksumText = await fetchText({ url: checksumUrl, id: `${id}_checksum`, label: `${artifact.fileName} checksum`, checks, issues, timeoutMs });
    if (checksumText) {
      record(
        checks,
        issues,
        `${id}_checksum_contains_sha256`,
        checksumText.includes(artifact.sha256),
        checksumText.includes(artifact.sha256)
          ? `${artifact.fileName} checksum contains the expected SHA-256.`
          : `${artifact.fileName} checksum does not contain the expected SHA-256.`,
        { url: checksumUrl, expectedSha256: artifact.sha256 },
      );
    }
  }

  if (artifact.evidenceHref) {
    const evidenceUrl = new URL(artifact.evidenceHref, ensureTrailingSlash(baseUrl)).href;
    const evidenceText = await fetchText({ url: evidenceUrl, id: `${id}_evidence`, label: `${artifact.fileName} release evidence`, checks, issues, timeoutMs });
    if (evidenceText) {
      record(
        checks,
        issues,
        `${id}_evidence_contains_sha256`,
        evidenceText.includes(artifact.sha256),
        evidenceText.includes(artifact.sha256)
          ? `${artifact.fileName} release evidence contains the expected SHA-256.`
          : `${artifact.fileName} release evidence does not contain the expected SHA-256.`,
        { url: evidenceUrl, expectedSha256: artifact.sha256 },
      );
    }
  }
}

async function verifyArtifactMetadata({ id, artifact, artifactUrl, checks, issues, timeoutMs }) {
  const response = await fetchResponse({ url: artifactUrl, id, label: artifact.fileName, checks, issues, timeoutMs, method: 'HEAD' });
  if (!response) return;
  const contentLength = Number(response.headers.get('content-length') || '0');
  record(
    checks,
    issues,
    `${id}_content_length`,
    !artifact.sizeBytes || contentLength === artifact.sizeBytes,
    !artifact.sizeBytes || contentLength === artifact.sizeBytes
      ? `${artifact.fileName} hosted content length matches local manifest.`
      : `${artifact.fileName} hosted content length does not match local manifest.`,
    { url: artifactUrl, expectedSizeBytes: artifact.sizeBytes || 0, contentLength },
  );
}

async function verifyArtifactHash({ id, artifact, artifactUrl, checks, issues, timeoutMs }) {
  const response = await fetchResponse({ url: artifactUrl, id, label: artifact.fileName, checks, issues, timeoutMs });
  if (!response) return;
  const buffer = Buffer.from(await response.arrayBuffer());
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  record(
    checks,
    issues,
    `${id}_sha256`,
    sha256 === artifact.sha256,
    sha256 === artifact.sha256
      ? `${artifact.fileName} hosted bytes match local manifest SHA-256.`
      : `${artifact.fileName} hosted bytes do not match local manifest SHA-256.`,
    { url: artifactUrl, expectedSha256: artifact.sha256, actualSha256: sha256 },
  );
  record(
    checks,
    issues,
    `${id}_size`,
    !artifact.sizeBytes || buffer.byteLength === artifact.sizeBytes,
    !artifact.sizeBytes || buffer.byteLength === artifact.sizeBytes
      ? `${artifact.fileName} hosted byte size matches local manifest.`
      : `${artifact.fileName} hosted byte size does not match local manifest.`,
    { url: artifactUrl, expectedSizeBytes: artifact.sizeBytes || 0, actualSizeBytes: buffer.byteLength },
  );
}

async function fetchText({ url, id, label, checks, issues, timeoutMs }) {
  const response = await fetchResponse({ url, id, label, checks, issues, timeoutMs });
  if (!response) return '';
  return response.text();
}

async function fetchResponse({ url, id, label, checks, issues, timeoutMs, method = 'GET' }) {
  try {
    const response = await fetchWithTimeout(url, { method }, timeoutMs);
    const ok = response.ok;
    record(
      checks,
      issues,
      `${id}_${method.toLowerCase()}_status`,
      ok,
      ok
        ? `${label} responded with HTTP ${response.status}.`
        : `${label} responded with HTTP ${response.status}.`,
      { url, method, status: response.status },
    );
    return ok ? response : null;
  } catch (error) {
    record(checks, issues, `${id}_${method.toLowerCase()}_status`, false, `${label} could not be fetched: ${error.message}`, { url, method });
    return null;
  }
}

async function fetchWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function buildReport({ generatedAt, options, manifestPath, localManifest, checks, issues, baseUrl }) {
  const uniqueIssues = [...new Set(issues)];
  return {
    schema: 'jasper.directDownloadHostPreflight.v1',
    generatedAt,
    ready: uniqueIssues.length === 0,
    baseUrl: baseUrl?.href || options.baseUrl || '',
    manifestPath,
    artifactVerification: options.skipArtifactHash === true ? 'metadata-only' : 'sha256',
    source: localManifest.source || {},
    artifact: localManifest.artifact || {},
    fallbackArtifact: localManifest.fallbackArtifact || null,
    policyPages: localManifest.policyPages || {},
    issueCount: uniqueIssues.length,
    issues: uniqueIssues,
    checks,
    summary: uniqueIssues.length === 0
      ? 'Hosted direct-download page, policy pages, manifest, artifacts, checksums, and evidence match the local release packet.'
      : `Hosted direct-download preflight found ${uniqueIssues.length} issue(s).`,
  };
}

function compareArtifact(checks, issues, id, hosted, local) {
  if (!hosted && !local) {
    record(checks, issues, `${id}_matches_manifest`, true, `${id} is not present in either manifest.`);
    return;
  }
  if (!hosted || !local) {
    record(checks, issues, `${id}_matches_manifest`, false, `${id} is missing from one manifest.`, { hosted: hosted || null, local: local || null });
    return;
  }
  compareValue(checks, issues, `${id}_kind`, hosted.kind, local.kind, `${id} kind matches local manifest.`);
  compareValue(checks, issues, `${id}_file_name`, hosted.fileName, local.fileName, `${id} filename matches local manifest.`);
  compareValue(checks, issues, `${id}_sha256`, hosted.sha256, local.sha256, `${id} SHA-256 matches local manifest.`);
  compareValue(checks, issues, `${id}_size`, hosted.sizeBytes, local.sizeBytes, `${id} size matches local manifest.`);
  compareValue(checks, issues, `${id}_href`, hosted.href, local.href, `${id} href matches local manifest.`);
}

function compareValue(checks, issues, id, actual, expected, successSummary) {
  const ok = actual === expected;
  record(
    checks,
    issues,
    id,
    ok,
    ok ? successSummary : `${id} mismatch between hosted and local manifest.`,
    { expected, actual },
  );
}

function verifyNoLocalOrSecretLeak({ id, label, text, url, checks, issues }) {
  const localPathFound = localPathPattern.test(text);
  const secretFound = secretValuePattern.test(text);
  record(
    checks,
    issues,
    `${id}_no_local_paths`,
    !localPathFound,
    !localPathFound ? `${label} does not expose local filesystem paths.` : `${label} exposes local filesystem paths.`,
    { url },
  );
  record(
    checks,
    issues,
    `${id}_no_secret_values`,
    !secretFound,
    !secretFound ? `${label} does not expose obvious secret values.` : `${label} exposes obvious secret values.`,
    { url },
  );
}

function record(checks, issues, id, ok, summary, details = {}) {
  const check = { id, ok, summary, ...details };
  checks.push(check);
  if (!ok) issues.push(summary);
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, 'utf8'));
}

function normalizeBaseUrl(value) {
  if (!value) return { ok: false, issue: 'Hosted direct-download base URL is required. Pass --base-url=https://...' };
  try {
    const url = new URL(value);
    if (url.pathname.endsWith('/index.html')) return { ok: true, url: new URL('./', url) };
    return { ok: true, url };
  } catch (error) {
    return { ok: false, issue: `Hosted direct-download base URL is invalid: ${error.message}` };
  }
}

function ensureTrailingSlash(url) {
  const value = url instanceof URL ? url.href : String(url || '');
  return value.endsWith('/') ? value : `${value}/`;
}

function slug(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
}

async function main() {
  const options = parseDirectDownloadHostPreflightArgs(process.argv.slice(2));
  const report = await buildDirectDownloadHostPreflight(options);
  const output = await writeDirectDownloadHostPreflight(report, options.outPath);
  console.log(JSON.stringify({
    ok: report.ready,
    ready: report.ready,
    baseUrl: report.baseUrl,
    artifactVerification: report.artifactVerification,
    issueCount: report.issueCount,
    issues: report.issues,
    output,
  }, null, 2));
  if (!report.ready && options.allowNotReady !== true) {
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
