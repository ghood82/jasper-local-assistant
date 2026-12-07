import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultReleaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';

export function parseAlphaDmgArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const arch = values.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const releaseRoot = path.resolve(values.get('--release-root') || defaultReleaseRoot);
  const outputName = values.get('--output-name') || `${appName}-darwin-${arch}`;
  return {
    arch,
    releaseRoot,
    outputName,
    packagedOutputDir: path.resolve(values.get('--packaged-output') || path.join(releaseRoot, outputName)),
    manifestPath: path.resolve(values.get('--manifest') || path.join(releaseRoot, `${outputName}.manifest.json`)),
    dmgPath: path.resolve(values.get('--dmg') || path.join(releaseRoot, `${outputName}.dmg`)),
    dmgChecksumPath: path.resolve(values.get('--dmg-checksum') || path.join(releaseRoot, `${outputName}.dmg.sha256`)),
    volumeName: values.get('--volname') || appName,
    format: values.get('--format') || 'UDZO',
    dryRun: flags.has('--dry-run'),
  };
}

export function buildAlphaDmgCommand(options = {}) {
  const volumeName = options.volumeName || appName;
  const format = options.format || 'UDZO';
  return {
    id: 'create_dmg',
    command: 'hdiutil',
    args: [
      'create',
      '-volname',
      volumeName,
      '-srcfolder',
      path.resolve(options.packagedOutputDir),
      '-ov',
      '-format',
      format,
      path.resolve(options.dmgPath),
    ],
  };
}

export async function createAlphaDmg(options = {}, runner = runCommand) {
  if (process.platform !== 'darwin' && !options.allowNonMac && !options.dryRun) {
    throw new Error('The Jasper Alpha DMG can only be built on macOS.');
  }

  const packagedOutputDir = path.resolve(options.packagedOutputDir);
  const manifestPath = path.resolve(options.manifestPath);
  const dmgPath = path.resolve(options.dmgPath);
  const dmgChecksumPath = path.resolve(options.dmgChecksumPath);
  const volumeName = options.volumeName || appName;
  const format = options.format || 'UDZO';

  const packageStat = await fs.stat(packagedOutputDir).catch(() => null);
  if (!packageStat?.isDirectory?.()) {
    throw new Error(`Missing packaged alpha folder at ${packagedOutputDir}. Run npm run package:alpha:mac first.`);
  }
  const manifest = await readJson(manifestPath, 'release manifest');
  const command = buildAlphaDmgCommand({
    packagedOutputDir,
    dmgPath,
    volumeName,
    format,
  });

  if (options.dryRun) {
    return {
      ok: true,
      dryRun: true,
      dmgPath,
      dmgChecksumPath,
      manifestPath,
      commands: [command],
    };
  }

  await fs.rm(dmgPath, { force: true });
  await fs.rm(dmgChecksumPath, { force: true });
  await fs.mkdir(path.dirname(dmgPath), { recursive: true });
  await runner(command);

  const [sha256, stats] = await Promise.all([
    fileSha256(dmgPath),
    fs.stat(dmgPath),
  ]);
  const checksumFileName = path.basename(dmgChecksumPath);
  const updatedManifest = {
    ...manifest,
    generatedAt: new Date().toISOString(),
    distribution: {
      ...(manifest.distribution || {}),
      primaryArtifact: 'dmg',
      fallbackArtifact: 'zip',
    },
    dmg: {
      fileName: path.basename(dmgPath),
      relativePath: path.relative(projectRoot, dmgPath).split(path.sep).join('/'),
      checksumFileName,
      checksumRelativePath: path.relative(projectRoot, dmgChecksumPath).split(path.sep).join('/'),
      sizeBytes: stats.size,
      sha256,
      volumeName,
      format,
      sourceFolder: path.basename(packagedOutputDir),
      primaryDirectDownload: true,
    },
  };

  await fs.writeFile(manifestPath, `${JSON.stringify(updatedManifest, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(dmgChecksumPath, `${sha256}  ${path.basename(dmgPath)}${os.EOL}`, 'utf8');

  return {
    ok: true,
    dmgPath,
    dmgChecksumPath,
    manifestPath,
    fileName: path.basename(dmgPath),
    sizeBytes: stats.size,
    sha256,
    commands: [command],
  };
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

function fileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function runCommand(step) {
  return new Promise((resolve, reject) => {
    const child = spawn(step.command, step.args || [], {
      cwd: projectRoot,
      env: process.env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) {
        resolve({ ok: true });
        return;
      }
      reject(new Error(`${step.command} ${(step.args || []).join(' ')} exited with code ${code}`));
    });
  });
}

async function main() {
  const options = parseAlphaDmgArgs(process.argv.slice(2));
  const result = await createAlphaDmg(options);
  console.log(JSON.stringify({
    ok: result.ok,
    dmgPath: result.dmgPath,
    dmgChecksumPath: result.dmgChecksumPath,
    manifestPath: result.manifestPath,
    fileName: result.fileName,
    sizeBytes: result.sizeBytes,
    sha256: result.sha256,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
