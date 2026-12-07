import releaseIdentity from '../desktop/releaseIdentity.cjs';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultReleaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';

export function parseAlphaPkgArgs(argv = []) {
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
    pkgPath: path.resolve(values.get('--pkg') || path.join(releaseRoot, `${outputName}.pkg`)),
    pkgChecksumPath: path.resolve(values.get('--pkg-checksum') || path.join(releaseRoot, `${outputName}.pkg.sha256`)),
    identifier: values.get('--identifier') || 'tools.jasper.alpha',
    installLocation: values.get('--install-location') || '/Applications',
    version: values.get('--version') || '',
    dryRun: flags.has('--dry-run'),
    autoLaunch: !flags.has('--no-auto-launch'),
  };
}

export function buildAlphaPkgCommand(options = {}) {
  if (!options.payloadRoot) {
    throw new Error('Missing payloadRoot for Jasper Alpha PKG build.');
  }
  const args = [
    '--root',
    path.resolve(options.payloadRoot),
  ];
  if (options.componentPlistPath) {
    args.push('--component-plist', path.resolve(options.componentPlistPath));
  }
  args.push(
    '--install-location',
    options.packageInstallLocation || '/',
    '--identifier',
    options.identifier || 'tools.jasper.alpha',
    '--version',
    releaseIdentity.nativeVersion(options.version || '0.0.0'),
  );
  if (options.scriptsDir) args.push('--scripts', path.resolve(options.scriptsDir));
  args.push(path.resolve(options.pkgPath));
  return {
    id: 'create_pkg',
    command: 'pkgbuild',
    args,
  };
}

function installLocationRelativePath(installLocation = '/Applications') {
  const normalized = path.posix.resolve('/', String(installLocation || '/Applications'));
  if (normalized === '/') {
    throw new Error('Jasper Alpha app install location must not be the filesystem root.');
  }
  return normalized.slice(1);
}

async function stageAlphaPkgPayload({ appPath, payloadRoot, installLocation = '/Applications' }) {
  const appRelativePath = path.posix.join(installLocationRelativePath(installLocation), `${appName}.app`);
  const payloadAppPath = path.join(payloadRoot, ...appRelativePath.split('/'));
  await fs.rm(payloadRoot, { recursive: true, force: true });
  await fs.mkdir(path.dirname(payloadAppPath), { recursive: true });
  await fs.cp(appPath, payloadAppPath, {
    recursive: true,
    force: true,
    verbatimSymlinks: true,
  });
  return {
    appRelativePath,
    payloadAppPath,
  };
}

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function componentPlist({ appRelativePath }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<array>
  <dict>
    <key>RootRelativeBundlePath</key>
    <string>${xmlEscape(appRelativePath)}</string>
    <key>BundleIsRelocatable</key>
    <false/>
    <key>BundleIsVersionChecked</key>
    <false/>
    <key>BundleHasStrictIdentifier</key>
    <true/>
    <key>BundleOverwriteAction</key>
    <string>upgrade</string>
  </dict>
</array>
</plist>
`;
}

export function postinstallScript({ installLocation = '/Applications' } = {}) {
  const appPath = path.posix.join(installLocation, `${appName}.app`);
  return `#!/bin/sh
APP_PATH='${appPath.replaceAll("'", "'\"'\"'")}'
LOGGED_IN_USER="$(/usr/bin/stat -f %Su /dev/console 2>/dev/null || true)"

if [ -n "$LOGGED_IN_USER" ] && [ "$LOGGED_IN_USER" != "root" ]; then
  USER_ID="$(/usr/bin/id -u "$LOGGED_IN_USER" 2>/dev/null || true)"
  if [ "$USER_ID" -gt 0 ] 2>/dev/null; then
    /bin/launchctl asuser "$USER_ID" /usr/bin/sudo -u "$LOGGED_IN_USER" /usr/bin/open "$APP_PATH" >/dev/null 2>&1 &
    exit 0
  fi
fi

exit 0
`;
}

export async function createAlphaPkg(options = {}, runner = runCommand) {
  if (process.platform !== 'darwin' && !options.allowNonMac && !options.dryRun) {
    throw new Error('The Jasper Alpha PKG can only be built on macOS.');
  }

  const packagedOutputDir = path.resolve(options.packagedOutputDir);
  const appPath = path.join(packagedOutputDir, `${appName}.app`);
  const manifestPath = path.resolve(options.manifestPath);
  const pkgPath = path.resolve(options.pkgPath);
  const pkgChecksumPath = path.resolve(options.pkgChecksumPath);
  const manifest = await readJson(manifestPath, 'release manifest');
  const version = String(options.version || manifest.package?.version || '0.0.0');

  const appStat = await fs.stat(appPath).catch(() => null);
  if (!appStat?.isDirectory?.()) {
    throw new Error(`Missing packaged Jasper app at ${appPath}. Run npm run package:alpha:mac first.`);
  }

  let tempRoot = '';
  let scriptsDir = '';
  try {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-alpha-pkg-'));
    const payloadRoot = path.join(tempRoot, 'payload');
    const stagedPayload = await stageAlphaPkgPayload({
      appPath,
      payloadRoot,
      installLocation: options.installLocation,
    });
    const componentPlistPath = path.join(tempRoot, 'components.plist');
    await fs.writeFile(componentPlistPath, componentPlist({
      appRelativePath: stagedPayload.appRelativePath,
    }), 'utf8');

    if (options.autoLaunch !== false) {
      scriptsDir = path.join(tempRoot, 'scripts');
      await fs.mkdir(scriptsDir, { recursive: true });
      const postinstallPath = path.join(scriptsDir, 'postinstall');
      await fs.writeFile(postinstallPath, postinstallScript({ installLocation: options.installLocation }), 'utf8');
      await fs.chmod(postinstallPath, 0o755);
    }

    const command = buildAlphaPkgCommand({
      payloadRoot,
      componentPlistPath,
      pkgPath,
      scriptsDir,
      packageInstallLocation: '/',
      identifier: options.identifier,
      version,
    });

    if (options.dryRun) {
      return {
        ok: true,
        dryRun: true,
        pkgPath,
        pkgChecksumPath,
        manifestPath,
        autoLaunch: options.autoLaunch !== false,
        commands: [command],
      };
    }

    await fs.rm(pkgPath, { force: true });
    await fs.rm(pkgChecksumPath, { force: true });
    await fs.mkdir(path.dirname(pkgPath), { recursive: true });
    await runner(command);

    const [sha256, stats] = await Promise.all([
      fileSha256(pkgPath),
      fs.stat(pkgPath),
    ]);
    const updatedManifest = {
      ...manifest,
      generatedAt: new Date().toISOString(),
      distribution: {
        ...(manifest.distribution || {}),
        installerCandidateArtifact: 'pkg',
      },
      pkg: {
        candidateOnly: true,
        nativeInstallVerified: false,
        acceptanceNote: 'Build output only. Not covered by DMG/zip release acceptance; requires exact hash evidence and clean-Mac installer testing before distribution.',
        fileName: path.basename(pkgPath),
        relativePath: path.relative(projectRoot, pkgPath).split(path.sep).join('/'),
        checksumFileName: path.basename(pkgChecksumPath),
        checksumRelativePath: path.relative(projectRoot, pkgChecksumPath).split(path.sep).join('/'),
        sizeBytes: stats.size,
        sha256,
        identifier: options.identifier || 'tools.jasper.alpha',
        installLocation: options.installLocation || '/Applications',
        packageInstallLocation: '/',
        payloadAppRelativePath: stagedPayload.appRelativePath,
        rootPayload: true,
        bundleRelocatable: false,
        launchesAppAfterInstall: options.autoLaunch !== false,
        opensStartupSetupFlow: true,
      },
    };

    await fs.writeFile(manifestPath, `${JSON.stringify(updatedManifest, null, 2)}${os.EOL}`, 'utf8');
    await fs.writeFile(pkgChecksumPath, `${sha256}  ${path.basename(pkgPath)}${os.EOL}`, 'utf8');

    return {
      ok: true,
      pkgPath,
      pkgChecksumPath,
      manifestPath,
      fileName: path.basename(pkgPath),
      sizeBytes: stats.size,
      sha256,
      autoLaunch: options.autoLaunch !== false,
      commands: [command],
    };
  } finally {
    if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
  }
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
  const options = parseAlphaPkgArgs(process.argv.slice(2));
  const result = await createAlphaPkg(options);
  console.log(JSON.stringify({
    ok: result.ok,
    pkgPath: result.pkgPath,
    pkgChecksumPath: result.pkgChecksumPath,
    manifestPath: result.manifestPath,
    fileName: result.fileName,
    sizeBytes: result.sizeBytes,
    sha256: result.sha256,
    autoLaunch: result.autoLaunch,
  }, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
