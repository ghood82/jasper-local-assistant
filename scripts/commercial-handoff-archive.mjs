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

export function parseCommercialHandoffArchiveArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const releaseRoot = path.resolve(values.get('--release-root') || defaultReleaseRoot);
  const handoffDir = path.resolve(values.get('--handoff-dir') || path.join(releaseRoot, `${appName}-commercial-handoff`));
  const archivePath = path.resolve(values.get('--archive') || path.join(releaseRoot, `${appName}-commercial-handoff.zip`));
  return {
    releaseRoot,
    handoffDir,
    archivePath,
    checksumPath: path.resolve(values.get('--checksum') || path.join(releaseRoot, `${appName}-commercial-handoff.sha256`)),
    reportPath: path.resolve(values.get('--report') || path.join(releaseRoot, `${appName}-commercial-handoff.archive.json`)),
    manifestPath: path.resolve(values.get('--manifest') || path.join(handoffDir, 'commercial-handoff-manifest.json')),
    requireReady: flags.has('--require-ready'),
  };
}

export async function buildCommercialHandoffArchive(options = {}) {
  const releaseRoot = path.resolve(options.releaseRoot || defaultReleaseRoot);
  const handoffDir = path.resolve(options.handoffDir || path.join(releaseRoot, `${appName}-commercial-handoff`));
  const archivePath = path.resolve(options.archivePath || path.join(releaseRoot, `${appName}-commercial-handoff.zip`));
  const checksumPath = path.resolve(options.checksumPath || path.join(releaseRoot, `${appName}-commercial-handoff.sha256`));
  const reportPath = path.resolve(options.reportPath || path.join(releaseRoot, `${appName}-commercial-handoff.archive.json`));
  const manifestPath = path.resolve(options.manifestPath || path.join(handoffDir, 'commercial-handoff-manifest.json'));
  const runCommand = options.runCommand || run;

  await statRequiredDirectory(handoffDir, 'commercial handoff folder');
  const manifest = await readJson(manifestPath, 'commercial handoff manifest');
  if (options.requireReady && manifest.ready !== true) {
    throw new Error(`Commercial handoff archive is not paid-beta ready: ${(manifest.blockers || []).join('; ') || 'unknown blocker'}`);
  }

  if (isParentOrSame(handoffDir, archivePath) || isParentOrSame(handoffDir, checksumPath) || isParentOrSame(handoffDir, reportPath)) {
    throw new Error('Archive, checksum, and report outputs must be outside the handoff folder.');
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

  await runCommand('ditto', ['-c', '-k', '--norsrc', '--keepParent', path.basename(handoffDir), archivePath], {
    cwd: path.dirname(handoffDir),
  });

  const archiveStat = await fs.stat(archivePath);
  const handoffSizeBytes = await directorySizeBytes(handoffDir);
  const archiveSha256 = await sha256File(archivePath);
  const manifestSha256 = await sha256File(manifestPath);
  await fs.writeFile(checksumPath, `${archiveSha256}  ${path.basename(archivePath)}${os.EOL}`, 'utf8');

  const report = {
    schema: 'jasper.commercialHandoffArchive.v1',
    generatedAt: new Date().toISOString(),
    ready: manifest.ready === true,
    blockers: Array.isArray(manifest.blockers) ? manifest.blockers : [],
    archive: {
      fileName: path.basename(archivePath),
      path: archivePath,
      sizeBytes: archiveStat.size,
      sha256: archiveSha256,
      checksumFileName: path.basename(checksumPath),
    },
    handoff: {
      directoryName: path.basename(handoffDir),
      path: handoffDir,
      manifestPath,
      manifestSha256,
      fileCount: manifest.fileCount || 0,
      copiedEntryCount: manifest.copiedEntryCount || 0,
      sourceCommit: manifest.artifact?.sourceCommit || '',
      sourceBranch: manifest.artifact?.sourceBranch || '',
      appArtifact: manifest.artifact?.fileName || '',
      appArtifactSha256: manifest.artifact?.sha256 || '',
      dmgArtifact: manifest.artifact?.dmgFileName || '',
      dmgArtifactSha256: manifest.artifact?.dmgSha256 || '',
      primaryDirectDownload: manifest.artifact?.primaryDirectDownload || (manifest.artifact?.dmgFileName ? 'dmg' : 'zip'),
      folderSizeBytes: handoffSizeBytes,
    },
  };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return {
    archivePath,
    checksumPath,
    reportPath,
    ready: report.ready,
    blockerCount: report.blockers.length,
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
    if (error.code === 'ENOENT') throw new Error(`Missing ${label}: ${dirPath}. Run npm run release:commercial-handoff:bundle first.`);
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
  const options = parseCommercialHandoffArchiveArgs(process.argv.slice(2));
  const output = await buildCommercialHandoffArchive(options);
  console.log(JSON.stringify({
    ok: true,
    ready: output.ready,
    blockerCount: output.blockerCount,
    output,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
