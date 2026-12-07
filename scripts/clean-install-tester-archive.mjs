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

export function parseCleanInstallTesterArchiveArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const releaseRoot = path.resolve(values.get('--release-root') || defaultReleaseRoot);
  const packetDir = path.resolve(values.get('--packet-dir') || path.join(releaseRoot, `${appName}-clean-install-tester-packet`));
  const archivePath = path.resolve(values.get('--archive') || path.join(releaseRoot, `${appName}-clean-install-tester-packet.zip`));
  return {
    releaseRoot,
    packetDir,
    archivePath,
    checksumPath: path.resolve(values.get('--checksum') || path.join(releaseRoot, `${appName}-clean-install-tester-packet.sha256`)),
    reportPath: path.resolve(values.get('--report') || path.join(releaseRoot, `${appName}-clean-install-tester-packet.archive.json`)),
    manifestPath: path.resolve(values.get('--manifest') || path.join(packetDir, 'clean-install-tester-packet.json')),
    requireReady: flags.has('--require-ready'),
  };
}

export async function buildCleanInstallTesterArchive(options = {}) {
  const releaseRoot = path.resolve(options.releaseRoot || defaultReleaseRoot);
  const packetDir = path.resolve(options.packetDir || path.join(releaseRoot, `${appName}-clean-install-tester-packet`));
  const archivePath = path.resolve(options.archivePath || path.join(releaseRoot, `${appName}-clean-install-tester-packet.zip`));
  const checksumPath = path.resolve(options.checksumPath || path.join(releaseRoot, `${appName}-clean-install-tester-packet.sha256`));
  const reportPath = path.resolve(options.reportPath || path.join(releaseRoot, `${appName}-clean-install-tester-packet.archive.json`));
  const manifestPath = path.resolve(options.manifestPath || path.join(packetDir, 'clean-install-tester-packet.json'));
  const runCommand = options.runCommand || run;

  await statRequiredDirectory(packetDir, 'clean-install tester packet folder');
  const manifest = await readJson(manifestPath, 'clean-install tester packet manifest');
  if (options.requireReady && manifest.readyForCleanInstallTest !== true) {
    throw new Error(`Clean-install tester packet is not ready: ${(manifest.blockers || []).join('; ') || 'unknown blocker'}`);
  }

  if (isParentOrSame(packetDir, archivePath) || isParentOrSame(packetDir, checksumPath) || isParentOrSame(packetDir, reportPath)) {
    throw new Error('Archive, checksum, and report outputs must be outside the clean-install tester packet folder.');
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

  await runCommand('ditto', ['-c', '-k', '--norsrc', '--keepParent', path.basename(packetDir), archivePath], {
    cwd: path.dirname(packetDir),
  });

  const archiveStat = await fs.stat(archivePath);
  const packetSizeBytes = await directorySizeBytes(packetDir);
  const archiveSha256 = await sha256File(archivePath);
  const manifestSha256 = await sha256File(manifestPath);
  await fs.writeFile(checksumPath, `${archiveSha256}  ${path.basename(archivePath)}${os.EOL}`, 'utf8');

  const report = {
    schema: 'jasper.cleanInstallTesterArchive.v1',
    generatedAt: new Date().toISOString(),
    readyForCleanInstallTest: manifest.readyForCleanInstallTest === true,
    blockers: Array.isArray(manifest.blockers) ? manifest.blockers : [],
    archive: {
      fileName: path.basename(archivePath),
      path: archivePath,
      sizeBytes: archiveStat.size,
      sha256: archiveSha256,
      checksumFileName: path.basename(checksumPath),
    },
    packet: {
      directoryName: path.basename(packetDir),
      path: packetDir,
      manifestPath,
      manifestSha256,
      fileCount: manifest.fileCount || 0,
      copiedEntryCount: manifest.copiedEntryCount || 0,
      sourceCommit: manifest.artifact?.sourceCommit || '',
      sourceBranch: manifest.artifact?.sourceBranch || '',
      primaryDirectDownload: manifest.artifact?.primaryDirectDownload || '',
      primaryArtifact: manifest.artifact?.fileName || '',
      primaryArtifactSha256: manifest.artifact?.sha256 || '',
      zipFallbackArtifact: manifest.artifact?.zipFallbackFileName || '',
      zipFallbackSha256: manifest.artifact?.zipFallbackSha256 || '',
      folderSizeBytes: packetSizeBytes,
    },
  };
  await fs.writeFile(reportPath, `${JSON.stringify(report, null, 2)}${os.EOL}`, 'utf8');
  return {
    archivePath,
    checksumPath,
    reportPath,
    readyForCleanInstallTest: report.readyForCleanInstallTest,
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
    if (error.code === 'ENOENT') throw new Error(`Missing ${label}: ${dirPath}. Run npm run release:clean-install:packet first.`);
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
  const options = parseCleanInstallTesterArchiveArgs(process.argv.slice(2));
  const output = await buildCleanInstallTesterArchive(options);
  console.log(JSON.stringify({
    ok: true,
    readyForCleanInstallTest: output.readyForCleanInstallTest,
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
