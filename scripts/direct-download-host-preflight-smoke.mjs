import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  buildDirectDownloadHostPreflight,
  parseDirectDownloadHostPreflightArgs,
  writeDirectDownloadHostPreflight,
} from './direct-download-host-preflight.mjs';
import {
  buildDirectDownloadPage,
  writeDirectDownloadPage,
} from './direct-download-page.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-direct-download-host-preflight-smoke-'));
let server;

try {
  const releaseRoot = path.join(tempRoot, 'release', 'alpha');
  const iconPath = path.join(tempRoot, 'icon.svg');
  const manifestPath = path.join(releaseRoot, 'Jasper Alpha-download-page', 'download-page-manifest.json');
  const outPath = path.join(tempRoot, 'host-preflight.json');
  await seedReleaseRoot(releaseRoot, iconPath);

  const page = await buildDirectDownloadPage({
    arch: 'arm64',
    releaseRoot,
    iconPath,
  });
  const output = await writeDirectDownloadPage(page);
  assert.equal(output.manifestPath, manifestPath);

  server = await startStaticServer(releaseRoot);
  const baseUrl = `http://127.0.0.1:${server.address().port}/Jasper%20Alpha-download-page/`;

  const ready = await buildDirectDownloadHostPreflight({
    baseUrl,
    manifestPath,
    allowHttp: true,
    timeoutMs: 5_000,
  });
  assert.equal(ready.schema, 'jasper.directDownloadHostPreflight.v1');
  assert.equal(ready.ready, true);
  assert.equal(ready.artifactVerification, 'sha256');
  assert.equal(ready.issueCount, 0);
  assert(ready.checks.some(check => check.id === 'primary_artifact_sha256' && check.ok));
  assert(ready.checks.some(check => check.id === 'fallback_artifact_sha256' && check.ok));
  assert(ready.checks.some(check => check.id === 'hosted_manifest_paths_public' && check.ok));
  assert(ready.checks.some(check => check.ok
    && /gmail-data-use\.html contains required text/i.test(check.summary)
    && /gmail\.readonly/i.test(check.summary)));

  const writtenPath = await writeDirectDownloadHostPreflight(ready, outPath);
  const written = JSON.parse(await fs.readFile(writtenPath, 'utf8'));
  assert.equal(written.ready, true);
  assert.equal(written.artifact.sha256, ready.artifact.sha256);

  const httpNotAllowed = await buildDirectDownloadHostPreflight({
    baseUrl,
    manifestPath,
    allowHttp: false,
    timeoutMs: 5_000,
  });
  assert.equal(httpNotAllowed.ready, false);
  assert(httpNotAllowed.issues.some(issue => /must use HTTPS/i.test(issue)));

  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.paths.htmlPath = output.htmlPath;
  await fs.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}${os.EOL}`, 'utf8');
  const pathLeak = await buildDirectDownloadHostPreflight({
    baseUrl,
    manifestPath,
    allowHttp: true,
    timeoutMs: 5_000,
  });
  assert.equal(pathLeak.ready, false);
  assert(pathLeak.issues.some(issue => /local filesystem paths/i.test(issue)));

  const parsed = parseDirectDownloadHostPreflightArgs([
    '--base-url=https://download.jasper.test/releases/alpha/Jasper%20Alpha-download-page/',
    '--manifest=/tmp/download-page-manifest.json',
    '--out=/tmp/host-preflight.json',
    '--allow-http',
    '--allow-not-ready',
    '--skip-artifact-hash',
    '--timeout-ms=1234',
  ]);
  assert.equal(parsed.baseUrl, 'https://download.jasper.test/releases/alpha/Jasper%20Alpha-download-page/');
  assert.equal(parsed.manifestPath, '/tmp/download-page-manifest.json');
  assert.equal(parsed.outPath, '/tmp/host-preflight.json');
  assert.equal(parsed.allowHttp, true);
  assert.equal(parsed.allowNotReady, true);
  assert.equal(parsed.skipArtifactHash, true);
  assert.equal(parsed.timeoutMs, 1234);

  console.log(JSON.stringify({
    ok: true,
    baseUrl,
    checkCount: ready.checks.length,
    outPath: writtenPath,
  }, null, 2));
} finally {
  if (server) await closeServer(server);
  await fs.rm(tempRoot, { recursive: true, force: true });
}

async function seedReleaseRoot(releaseRoot, iconPath) {
  await fs.mkdir(releaseRoot, { recursive: true });
  await fs.writeFile(iconPath, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#2457d6"/></svg>', 'utf8');

  const outputName = 'Jasper Alpha-darwin-arm64';
  const zipPayload = Buffer.from('synthetic hosted Jasper zip payload');
  const dmgPayload = Buffer.from('synthetic hosted Jasper dmg payload');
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

function contentType(filePath) {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.json')) return 'application/json; charset=utf-8';
  if (filePath.endsWith('.sha256') || filePath.endsWith('.md')) return 'text/plain; charset=utf-8';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  return 'application/octet-stream';
}
