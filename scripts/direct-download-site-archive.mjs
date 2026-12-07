import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const appName = 'Jasper Alpha';
const defaultReleaseRoot = path.join(projectRoot, 'release', 'alpha');

export function parseDirectDownloadSiteArchiveArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const releaseRoot = path.resolve(values.get('--release-root') || defaultReleaseRoot);
  const siteDir = path.resolve(values.get('--site-dir') || path.join(releaseRoot, `${appName}-direct-download-site`));
  const archivePath = path.resolve(values.get('--archive') || path.join(releaseRoot, `${appName}-direct-download-site.zip`));
  return {
    releaseRoot,
    siteDir,
    archivePath,
    checksumPath: path.resolve(values.get('--checksum') || path.join(releaseRoot, `${appName}-direct-download-site.sha256`)),
    reportPath: path.resolve(values.get('--report') || path.join(releaseRoot, `${appName}-direct-download-site.archive.json`)),
    manifestPath: path.resolve(values.get('--manifest') || path.join(siteDir, 'direct-download-site-manifest.json')),
    requireReady: flags.has('--require-ready'),
  };
}

export async function buildDirectDownloadSiteArchive(options = {}) {
  const releaseRoot = path.resolve(options.releaseRoot || defaultReleaseRoot);
  const siteDir = path.resolve(options.siteDir || path.join(releaseRoot, `${appName}-direct-download-site`));
  const archivePath = path.resolve(options.archivePath || path.join(releaseRoot, `${appName}-direct-download-site.zip`));
  const checksumPath = path.resolve(options.checksumPath || path.join(releaseRoot, `${appName}-direct-download-site.sha256`));
  const reportPath = path.resolve(options.reportPath || path.join(releaseRoot, `${appName}-direct-download-site.archive.json`));
  const manifestPath = path.resolve(options.manifestPath || path.join(siteDir, 'direct-download-site-manifest.json'));
  const runCommand = options.runCommand || run;

  await statRequiredDirectory(siteDir, 'direct-download site bundle folder');
  const manifest = await readJson(manifestPath, 'direct-download site manifest');
  if (options.requireReady && manifest.ready !== true) {
    throw new Error('Direct-download site archive is not ready; regenerate the site bundle after controlled-alpha gates pass.');
  }

  if (isParentOrSame(siteDir, archivePath) || isParentOrSame(siteDir, checksumPath) || isParentOrSame(siteDir, reportPath)) {
    throw new Error('Archive, checksum, and report outputs must be outside the direct-download site bundle folder.');
  }
  assertDistinctOutputPaths([archivePath, checksumPath, reportPath]);

  await Promise.all([
    fs.mkdir(path.dirname(archivePath), { recursive: true }),
    fs.mkdir(path.dirname(checksumPath), { recursive: true }),
    fs.mkdir(path.dirname(reportPath), { recursive: true }),
  ]);
  await fs.rm(archivePath, { force: true });
  await fs.rm(checksumPath, { force: true });
  await fs.rm(reportPath, { force: true });

  if (options.runCommand || process.platform === 'darwin') {
    await runCommand('ditto', ['-c', '-k', '--norsrc', '--keepParent', path.basename(siteDir), archivePath], {
      cwd: path.dirname(siteDir),
    });
  } else {
    // ditto is macOS-only; zip -r keeps the parent folder the same way.
    await runCommand('zip', ['-r', '-X', '-q', archivePath, path.basename(siteDir)], {
      cwd: path.dirname(siteDir),
    });
  }

  const archiveStat = await fs.stat(archivePath);
  const siteSizeBytes = await directorySizeBytes(siteDir);
  const archiveSha256 = await sha256File(archivePath);
  const manifestSha256 = await sha256File(manifestPath);
  await fs.writeFile(checksumPath, `${archiveSha256}  ${path.basename(archivePath)}${os.EOL}`, 'utf8');

  const report = {
    schema: 'jasper.directDownloadSiteArchive.v1',
    generatedAt: new Date().toISOString(),
    ready: manifest.ready === true,
    archive: {
      fileName: path.basename(archivePath),
      path: archivePath,
      sizeBytes: archiveStat.size,
      sha256: archiveSha256,
      checksumFileName: path.basename(checksumPath),
    },
    site: {
      directoryName: path.basename(siteDir),
      path: siteDir,
      manifestPath,
      manifestSha256,
      fileCount: manifest.fileCount || 0,
      copiedEntryCount: manifest.copiedEntryCount || 0,
      sourceCommit: manifest.source?.gitCommit || '',
      sourceBranch: manifest.source?.gitBranch || '',
      downloadPageBasePath: manifest.downloadPageBasePath || `${appName}-download-page/`,
      recommendedHostCheckCommand: manifest.recommendedHostCheckCommand || '',
      primaryArtifact: manifest.artifact?.fileName || '',
      primaryArtifactSha256: manifest.artifact?.sha256 || '',
      fallbackArtifact: manifest.fallbackArtifact?.fileName || '',
      fallbackArtifactSha256: manifest.fallbackArtifact?.sha256 || '',
      folderSizeBytes: siteSizeBytes,
    },
  };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return {
    archivePath,
    checksumPath,
    reportPath,
    ready: report.ready,
    sha256: archiveSha256,
    sizeBytes: archiveStat.size,
  };
}

async function statRequiredDirectory(dirPath, label) {
  try {
    const stat = await fs.stat(dirPath);
    if (!stat.isDirectory()) throw new Error(`${label} is not a directory: ${dirPath}`);
    return stat;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Missing ${label}: ${dirPath}. Run npm run release:direct-download:site first.`);
    throw error;
  }
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

async function directorySizeBytes(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  let total = 0;
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      total += await directorySizeBytes(entryPath);
    } else if (entry.isFile()) {
      total += (await fs.stat(entryPath)).size;
    }
  }
  return total;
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
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} failed with exit code ${code}`));
    });
  });
}

function assertDistinctOutputPaths(paths) {
  const normalized = paths.map(filePath => path.resolve(filePath));
  if (new Set(normalized).size !== normalized.length) {
    throw new Error('Archive, checksum, and report outputs must be distinct files.');
  }
}

function isParentOrSame(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function main() {
  const options = parseDirectDownloadSiteArchiveArgs(process.argv.slice(2));
  const output = await buildDirectDownloadSiteArchive(options);
  console.log(JSON.stringify({
    ok: true,
    ready: output.ready,
    output,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
