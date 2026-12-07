import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildDirectDownloadHostPreflight } from './direct-download-host-preflight.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const appName = 'Jasper Alpha';
const defaultReleaseRoot = path.join(projectRoot, 'release', 'alpha');

export function parseDirectDownloadSiteArchivePreflightArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const releaseRoot = path.resolve(values.get('--release-root') || defaultReleaseRoot);
  return {
    releaseRoot,
    archivePath: path.resolve(values.get('--archive') || path.join(releaseRoot, `${appName}-direct-download-site.zip`)),
    archiveReportPath: path.resolve(values.get('--archive-report') || path.join(releaseRoot, `${appName}-direct-download-site.archive.json`)),
    outPath: path.resolve(values.get('--out') || path.join(releaseRoot, `${appName}-direct-download-site.archive-preflight.json`)),
    extractRoot: values.get('--extract-root') ? path.resolve(values.get('--extract-root')) : '',
    keepExtracted: flags.has('--keep-extracted'),
    allowNotReady: flags.has('--allow-not-ready'),
    skipArtifactHash: flags.has('--skip-artifact-hash'),
    timeoutMs: Number(values.get('--timeout-ms') || 30_000),
  };
}

export async function buildDirectDownloadSiteArchivePreflight(options = {}) {
  const releaseRoot = path.resolve(options.releaseRoot || defaultReleaseRoot);
  const archivePath = path.resolve(options.archivePath || path.join(releaseRoot, `${appName}-direct-download-site.zip`));
  const archiveReportPath = path.resolve(options.archiveReportPath || path.join(releaseRoot, `${appName}-direct-download-site.archive.json`));
  const outPath = path.resolve(options.outPath || path.join(releaseRoot, `${appName}-direct-download-site.archive-preflight.json`));
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 30_000;
  const checks = [];
  const issues = [];
  let staticServer = null;
  let extractRoot = '';
  let createdExtractRoot = false;

  try {
    const archiveStat = await fs.stat(archivePath).catch(error => {
      record(checks, issues, 'archive_exists', false, `Direct-download site archive is missing: ${archivePath}`);
      throw error;
    });
    record(checks, issues, 'archive_exists', archiveStat.isFile(), 'Direct-download site archive exists.', { archivePath });

    const archiveSha256 = await sha256File(archivePath);
    const archiveReport = await readJson(archiveReportPath, 'direct-download site archive report')
      .catch(error => {
        record(checks, issues, 'archive_report_readable', false, `Direct-download site archive report is missing or unreadable: ${error.message}`, { archiveReportPath });
        return {};
      });
    if (archiveReport.schema) {
      record(checks, issues, 'archive_report_readable', true, 'Direct-download site archive report is readable.', { archiveReportPath });
      record(
        checks,
        issues,
        'archive_report_sha256_matches',
        normalizeSha(archiveReport.archive?.sha256) === normalizeSha(archiveSha256),
        normalizeSha(archiveReport.archive?.sha256) === normalizeSha(archiveSha256)
          ? 'Archive SHA-256 matches the archive report.'
          : 'Archive SHA-256 does not match the archive report.',
        { expectedSha256: archiveReport.archive?.sha256 || '', actualSha256: archiveSha256 },
      );
    }

    if (options.extractRoot) {
      extractRoot = path.resolve(options.extractRoot);
      await fs.rm(extractRoot, { recursive: true, force: true });
      await fs.mkdir(extractRoot, { recursive: true });
    } else {
      extractRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-direct-download-site-archive-preflight-'));
      createdExtractRoot = true;
    }

    if (process.platform === 'darwin') {
      await run('ditto', ['-x', '-k', archivePath, extractRoot]);
    } else {
      // ditto is macOS-only; unzip extracts the same archive layout elsewhere.
      await run('unzip', ['-o', '-q', archivePath, '-d', extractRoot]);
    }
    const siteDir = await locateExtractedSiteDir(extractRoot);
    record(checks, issues, 'archive_extracts', Boolean(siteDir), 'Direct-download site archive extracts successfully.', { extractRoot, siteDir });

    const pageManifestPath = path.join(siteDir, `${appName}-download-page`, 'download-page-manifest.json');
    const pageManifestStat = await fs.stat(pageManifestPath).catch(() => null);
    record(
      checks,
      issues,
      'download_page_manifest_exists',
      pageManifestStat?.isFile?.() === true,
      pageManifestStat?.isFile?.() === true
        ? 'Extracted archive contains the download-page manifest.'
        : 'Extracted archive is missing the download-page manifest.',
      { pageManifestPath },
    );

    staticServer = await startStaticServer(siteDir);
    const baseUrl = `http://127.0.0.1:${staticServer.address().port}/${encodeURIComponent(`${appName}-download-page`)}/`;
    const hostPreflight = await buildDirectDownloadHostPreflight({
      baseUrl,
      manifestPath: pageManifestPath,
      allowHttp: true,
      skipArtifactHash: options.skipArtifactHash === true,
      timeoutMs,
    });
    record(
      checks,
      issues,
      'local_host_preflight_ready',
      hostPreflight.ready === true,
      hostPreflight.ready === true
        ? 'Extracted archive passes local host preflight.'
        : hostPreflight.summary || 'Extracted archive failed local host preflight.',
      { baseUrl, issueCount: hostPreflight.issueCount || 0 },
    );

    const allIssues = [...new Set([...issues, ...(hostPreflight.ready === true ? [] : hostPreflight.issues || [])])];

    return {
      schema: 'jasper.directDownloadSiteArchivePreflight.v1',
      generatedAt: new Date().toISOString(),
      ready: issues.length === 0 && hostPreflight.ready === true,
      archive: {
        fileName: path.basename(archivePath),
        path: archivePath,
        sizeBytes: archiveStat.size,
        sha256: archiveSha256,
        reportPath: archiveReportPath,
        reportSha256: archiveReport.archive?.sha256 || '',
      },
      extraction: {
        extractRoot,
        siteDir,
        preservedParentFolder: path.basename(siteDir) === `${appName}-direct-download-site`,
        kept: options.keepExtracted === true,
      },
      localHostPreflight: {
        ready: hostPreflight.ready === true,
        baseUrl,
        manifestPath: pageManifestPath,
        artifactVerification: hostPreflight.artifactVerification || '',
        issueCount: hostPreflight.issueCount || 0,
        issues: hostPreflight.issues || [],
        summary: hostPreflight.summary || '',
      },
      checks,
      issueCount: allIssues.length,
      issues: allIssues,
      summary: issues.length === 0 && hostPreflight.ready === true
        ? 'Direct-download site archive extracts locally and passes the full local host preflight.'
        : 'Direct-download site archive preflight found issue(s).',
      output: {
        json: outPath,
      },
    };
  } finally {
    if (staticServer) await closeServer(staticServer);
    if (createdExtractRoot && options.keepExtracted !== true) {
      await fs.rm(extractRoot, { recursive: true, force: true });
    }
  }
}

export async function writeDirectDownloadSiteArchivePreflight(report, outPath = report.output?.json) {
  const resolvedOutPath = path.resolve(outPath);
  await fs.mkdir(path.dirname(resolvedOutPath), { recursive: true });
  await fs.writeFile(resolvedOutPath, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return resolvedOutPath;
}

async function locateExtractedSiteDir(extractRoot) {
  const expected = path.join(extractRoot, `${appName}-direct-download-site`);
  const expectedStat = await fs.stat(expected).catch(() => null);
  if (expectedStat?.isDirectory?.()) return expected;

  const directManifest = path.join(extractRoot, 'direct-download-site-manifest.json');
  const directManifestStat = await fs.stat(directManifest).catch(() => null);
  if (directManifestStat?.isFile?.()) return extractRoot;

  const entries = await fs.readdir(extractRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(extractRoot, entry.name);
    const manifestStat = await fs.stat(path.join(candidate, 'direct-download-site-manifest.json')).catch(() => null);
    if (manifestStat?.isFile?.()) return candidate;
  }
  throw new Error(`Could not find extracted ${appName}-direct-download-site folder under ${extractRoot}.`);
}

function startStaticServer(rootDir) {
  const root = path.resolve(rootDir);
  const staticServer = http.createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
      const pathname = requestUrl.pathname === '/' ? '/index.html' : requestUrl.pathname;
      const filePath = path.resolve(root, `.${decodeURIComponent(pathname)}`);
      if (!filePath.startsWith(`${root}${path.sep}`) && filePath !== root) {
        response.writeHead(403);
        response.end('forbidden');
        return;
      }
      const stat = await fs.stat(filePath);
      response.writeHead(200, {
        'content-length': stat.size,
        'content-type': contentType(filePath),
      });
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      response.end(await fs.readFile(filePath));
    } catch {
      response.writeHead(404);
      response.end('not found');
    }
  });
  return new Promise(resolve => {
    staticServer.listen(0, '127.0.0.1', () => resolve(staticServer));
  });
}

function closeServer(staticServer) {
  return new Promise((resolve, reject) => {
    staticServer.close(error => (error ? reject(error) : resolve()));
  });
}

function contentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  if (extension === '.html') return 'text/html; charset=utf-8';
  if (extension === '.json') return 'application/json; charset=utf-8';
  if (extension === '.svg') return 'image/svg+xml';
  if (extension === '.txt' || extension === '.md' || extension === '.sha256') return 'text/plain; charset=utf-8';
  if (extension === '.zip') return 'application/zip';
  if (extension === '.dmg') return 'application/octet-stream';
  return 'application/octet-stream';
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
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

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', ...options });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} failed with exit code ${code}`));
    });
  });
}

function normalizeSha(value) {
  return String(value || '').trim().toLowerCase();
}

function record(checks, issues, id, ok, summary, details = {}) {
  checks.push({ id, ok, summary, ...details });
  if (!ok) issues.push(summary);
}

async function main() {
  const options = parseDirectDownloadSiteArchivePreflightArgs(process.argv.slice(2));
  const report = await buildDirectDownloadSiteArchivePreflight(options);
  const output = await writeDirectDownloadSiteArchivePreflight(report, options.outPath);
  console.log(JSON.stringify({
    ok: report.ready,
    ready: report.ready,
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
