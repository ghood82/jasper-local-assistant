import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildDirectDownloadPage,
  writeDirectDownloadPage,
} from './direct-download-page.mjs';
import {
  buildDirectDownloadHostPreflight,
} from './direct-download-host-preflight.mjs';
import {
  buildDirectDownloadSiteBundle,
  parseDirectDownloadSiteBundleArgs,
  writeDirectDownloadSiteBundle,
} from './direct-download-site-bundle.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-direct-download-site-bundle-smoke-'));
let server;

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const iconPath = path.join(tempRoot, 'icon.svg');
  await seedReleaseRoot(releaseRoot, iconPath);

  const page = await buildDirectDownloadPage({
    arch: 'arm64',
    releaseRoot,
    iconPath,
  });
  await writeDirectDownloadPage(page);

  const bundle = await buildDirectDownloadSiteBundle({
    arch: 'arm64',
    releaseRoot,
  });
  assert.equal(bundle.schema, 'jasper.directDownloadSiteBundle.v1');
  assert.equal(bundle.ready, true);
  assert.equal(bundle.downloadPageBasePath, 'Jasper Alpha-download-page/');
  assert.equal(bundle.artifact.fileName, 'Jasper Alpha-darwin-arm64.dmg');
  assert.equal(bundle.fallbackArtifact.fileName, 'Jasper Alpha-darwin-arm64.zip');
  assert(bundle.entries.some(entry => entry.id === 'download_page' && entry.kind === 'directory'));
  assert(bundle.entries.some(entry => entry.target === 'Jasper Alpha-darwin-arm64.dmg'));
  assert(bundle.entries.some(entry => entry.target === 'Jasper Alpha-darwin-arm64.zip'));
  assert(bundle.entries.some(entry => entry.target === 'Jasper Alpha-darwin-arm64.evidence.md'));

  const output = await writeDirectDownloadSiteBundle(bundle);
  assert(await exists(path.join(output.outDir, 'Jasper Alpha-download-page', 'index.html')));
  assert(await exists(path.join(output.outDir, 'Jasper Alpha-download-page', 'privacy.html')));
  assert(await exists(path.join(output.outDir, 'Jasper Alpha-darwin-arm64.dmg')));
  assert(await exists(path.join(output.outDir, 'Jasper Alpha-darwin-arm64.zip')));
  assert(await exists(path.join(output.outDir, 'Jasper Alpha-darwin-arm64.dmg.sha256')));
  assert(await exists(path.join(output.outDir, 'Jasper Alpha-darwin-arm64.sha256')));
  assert(await exists(path.join(output.outDir, 'HOSTING.md')));
  assert(await exists(path.join(output.outDir, 'HOSTING-START-HERE.html')));

  const siteManifestText = await fs.readFile(output.manifestPath, 'utf8');
  assert(!siteManifestText.includes(tempRoot));
  assert(!siteManifestText.includes('/Users/'));
  const siteManifest = JSON.parse(siteManifestText);
  assert.equal(siteManifest.schema, 'jasper.directDownloadSiteBundle.v1');
  assert.equal(siteManifest.downloadPageBasePath, 'Jasper Alpha-download-page/');
  assert(siteManifest.files.some(file => file.relativePath === 'Jasper Alpha-download-page/download-page-manifest.json'));
  assert(siteManifest.files.some(file => file.relativePath === 'Jasper Alpha-darwin-arm64.dmg'));
  assert(siteManifest.files.some(file => file.relativePath === 'HOSTING.md'));
  assert(siteManifest.files.some(file => file.relativePath === 'HOSTING-START-HERE.html'));

  const hostingReadme = await fs.readFile(path.join(output.outDir, 'HOSTING.md'), 'utf8');
  assert.match(hostingReadme, /Upload every file and folder in this directory/);
  assert.match(hostingReadme, /HOSTING-START-HERE\.html/);
  assert.match(hostingReadme, /Validate Archive Before Upload/);
  assert.match(hostingReadme, /release:direct-download:site-archive-check/);
  assert.match(hostingReadme, /release:direct-download:host-check/);
  assert.match(hostingReadme, /Do not add `\.env\.local`/);
  assert.match(hostingReadme, /refresh tokens/);
  assert.match(hostingReadme, /OAuth client secrets/);

  const hostingStartHereHtml = await fs.readFile(path.join(output.outDir, 'HOSTING-START-HERE.html'), 'utf8');
  assert.match(hostingStartHereHtml, /Jasper direct-download hosting/);
  assert.match(hostingStartHereHtml, /Upload the whole folder/);
  assert.match(hostingStartHereHtml, /Run hosted preflight/);
  assert.match(hostingStartHereHtml, /release:direct-download:host-check/);
  assert.match(hostingStartHereHtml, /Jasper Alpha-download-page\/index\.html/);
  assert.match(hostingStartHereHtml, /Do not add \.env files, API keys, OAuth client secrets/);
  assert(!hostingStartHereHtml.includes(tempRoot));
  assert(!hostingStartHereHtml.includes('/Users/'));
  assert(!/refresh_token|client_secret/i.test(hostingStartHereHtml));

  server = await startStaticServer(output.outDir);
  const baseUrl = `http://127.0.0.1:${server.address().port}/Jasper%20Alpha-download-page/`;
  const preflight = await buildDirectDownloadHostPreflight({
    baseUrl,
    manifestPath: path.join(output.outDir, 'Jasper Alpha-download-page', 'download-page-manifest.json'),
    allowHttp: true,
    timeoutMs: 5_000,
  });
  assert.equal(preflight.ready, true);
  assert.equal(preflight.issueCount, 0);
  assert(preflight.checks.some(check => check.id === 'primary_artifact_sha256' && check.ok));
  assert(preflight.checks.some(check => check.id === 'fallback_artifact_sha256' && check.ok));

  const parsed = parseDirectDownloadSiteBundleArgs([
    '--arch=x64',
    `--release-root=${releaseRoot}`,
    '--out-dir=/tmp/jasper-site',
    '--download-page-dir=/tmp/download-page',
    '--manifest=/tmp/release.manifest.json',
    '--evidence-json=/tmp/evidence.json',
  ]);
  assert.equal(parsed.arch, 'x64');
  assert.equal(parsed.releaseRoot, releaseRoot);
  assert.equal(parsed.outDir, '/tmp/jasper-site');
  assert.equal(parsed.downloadPageDir, '/tmp/download-page');
  assert.equal(parsed.manifestPath, '/tmp/release.manifest.json');
  assert.equal(parsed.evidenceJsonPath, '/tmp/evidence.json');

  console.log(JSON.stringify({
    ok: true,
    outDir: output.outDir,
    manifestPath: output.manifestPath,
    fileCount: output.fileCount,
    hostPreflightReady: preflight.ready,
  }, null, 2));
} finally {
  if (server) await closeServer(server);
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function seedReleaseRoot(releaseRoot, iconPath) {
  await fs.mkdir(releaseRoot, { recursive: true });
  await fs.writeFile(iconPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2457d6"/></svg>', 'utf8');

  const outputName = 'Jasper Alpha-darwin-arm64';
  const zipPayload = Buffer.from('synthetic site bundle zip payload');
  const dmgPayload = Buffer.from('synthetic site bundle dmg payload');
  const zipSha256 = sha256(zipPayload);
  const dmgSha256 = sha256(dmgPayload);

  await fs.writeFile(path.join(releaseRoot, `${outputName}.zip`), zipPayload);
  await fs.writeFile(path.join(releaseRoot, `${outputName}.dmg`), dmgPayload);
  await fs.writeFile(path.join(releaseRoot, `${outputName}.sha256`), `${zipSha256}  ${outputName}.zip${os.EOL}`, 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.dmg.sha256`), `${dmgSha256}  ${outputName}.dmg${os.EOL}`, 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.evidence.md`), [
    '# Jasper Alpha Release Evidence',
    '',
    `- ZIP SHA-256: ${zipSha256}`,
    `- DMG SHA-256: ${dmgSha256}`,
    '',
  ].join(os.EOL), 'utf8');

  await fs.writeFile(path.join(releaseRoot, `${outputName}.manifest.json`), JSON.stringify({
    product: 'Jasper Alpha',
    zip: {
      fileName: `${outputName}.zip`,
      sizeBytes: zipPayload.byteLength,
      sha256: zipSha256,
    },
    dmg: {
      fileName: `${outputName}.dmg`,
      checksumFileName: `${outputName}.dmg.sha256`,
      sizeBytes: dmgPayload.byteLength,
      sha256: dmgSha256,
      primaryDirectDownload: true,
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    commercialBlockers: [],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, `${outputName}.evidence.json`), JSON.stringify({
    artifact: {
      fileName: `${outputName}.zip`,
      sizeBytes: zipPayload.byteLength,
      sha256: zipSha256,
      dmg: {
        fileName: `${outputName}.dmg`,
        sizeBytes: dmgPayload.byteLength,
        sha256: dmgSha256,
        primaryDirectDownload: true,
      },
    },
    source: {
      gitCommit: 'b'.repeat(40),
      gitBranch: 'main',
      dirty: false,
    },
    readiness: {
      controlledAlphaAutomatedReady: true,
      paidBetaReady: true,
    },
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-paid-beta-readiness.json'), JSON.stringify({
    ready: true,
    blockers: [],
  }, null, 2), 'utf8');
  await fs.writeFile(path.join(releaseRoot, 'Jasper Alpha-commercial-handoff.archive.json'), JSON.stringify({
    archive: {
      fileName: 'Jasper Alpha-commercial-handoff.zip',
      sha256: 'c'.repeat(64),
    },
    blockers: [],
  }, null, 2), 'utf8');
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

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

async function exists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

function contentType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  if (filePath.endsWith('.sha256') || filePath.endsWith('.md')) return 'text/plain; charset=utf-8';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}
