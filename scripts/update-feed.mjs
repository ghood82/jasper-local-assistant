import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import policy from '../desktop/updatePolicy.cjs';
import releaseIdentity from '../desktop/releaseIdentity.cjs';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const options = Object.fromEntries(process.argv.slice(2).map(arg => {
  const match = /^--([a-z-]+)=(.+)$/.exec(arg);
  if (!match) throw new Error('Use --name=value arguments. See docs/jasper-updates.md.');
  return [match[1], match[2]];
}));
for (const key of Object.keys(options)) {
  if (!['config', 'app', 'arch', 'minimum-app-version', 'minimum-system-version', 'notes', 'output'].includes(key)) throw new Error(`Unknown option: ${key}`);
}

try {
  const config = JSON.parse(await fs.readFile(options.config || path.join(root, 'desktop/update-config.json'), 'utf8'));
  policy.validateConfig(config);
  policy.requireUpdate(options.app && options.arch && options['minimum-app-version'] && options['minimum-system-version'] && options.notes && options.output,
    'intake', 'Configuration is structurally valid. Artifact acceptance still requires --app, --arch, --minimum-app-version, --minimum-system-version, --notes and --output. No feed was generated.');
  policy.requireUpdate(process.platform === 'darwin', 'platform', 'Signed update preparation must run on macOS.');
  const appPath = path.resolve(options.app);
  policy.requireUpdate(path.basename(appPath) === config.appBundleName, 'identity', 'The application bundle name does not match the update configuration.');
  await policy.signaturePreflight(appPath, config);
  const appRoot = path.join(appPath, 'Contents/Resources/app');
  const packagedConfig = JSON.parse(await fs.readFile(path.join(appRoot, 'desktop/update-config.json'), 'utf8'));
  policy.requireUpdate(JSON.stringify(packagedConfig) === JSON.stringify(config), 'configuration', 'The signed application does not contain the selected update configuration. Rebuild and sign the reviewed source; do not modify a signed bundle.');
  const identity = releaseIdentity.readBuiltIdentity(appRoot);
  const plist = JSON.parse((await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(appPath, 'Contents/Info.plist')])).stdout);
  const architectures = (await run('/usr/bin/lipo', ['-archs', path.join(appPath, 'Contents/MacOS', plist.CFBundleExecutable)])).stdout.trim().split(/\s+/);
  policy.requireUpdate(architectures.length === 1 && architectures[0] === (options.arch === 'x64' ? 'x86_64' : options.arch), 'architecture', 'The application binary architecture does not match this feed. Universal/Rosetta cross-architecture updates need separate acceptance.');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-update-feed-'));
  try {
    const fileName = `Jasper-${identity.version}-darwin-${options.arch}.zip`;
    policy.requireUpdate(/^[A-Za-z0-9.+-]+\.zip$/.test(fileName), 'version', 'Invalid archive version.');
    const zip = path.join(temporary, fileName);
    await run('/usr/bin/ditto', ['-c', '-k', '--norsrc', '--keepParent', appPath, zip], { timeout: 120000 });
    const info = { version: identity.version,
      files: [{ url: fileName, sha512: await policy.fileDigest(zip), size: (await fs.stat(zip)).size }],
      releaseDate: new Date().toISOString(), releaseNotes: await fs.readFile(options.notes, 'utf8'),
      minimumSystemVersion: options['minimum-system-version'],
      jasper: { schema: 'jasper.updateRelease.v1', channel: config.channel, platform: 'darwin', arch: options.arch,
        sourceCommit: identity.sourceCommit, dataSchema: config.dataSchema, minimumAppVersion: options['minimum-app-version'] } };
    await policy.verifyDownloadedArchive(zip, info, { config, currentVersion: options['minimum-app-version'], arch: options.arch, systemVersion: os.release() });
    const output = path.resolve(options.output);
    await fs.mkdir(path.dirname(output), { recursive: true });
    // Never overwrite a previous feed/artifact during local preparation.
    await fs.mkdir(output);
    const channelFile = config.channel === 'stable' ? 'latest-mac.yml' : 'beta-mac.yml';
    await fs.copyFile(zip, path.join(output, fileName), (await import('node:fs')).constants.COPYFILE_EXCL);
    // JSON is a YAML subset and is read by electron-updater's generic provider.
    await fs.writeFile(path.join(output, channelFile), `${JSON.stringify(info, null, 2)}\n`, { flag: 'wx' });
    await fs.writeFile(path.join(output, 'preparation.json'), `${JSON.stringify({ schema: 'jasper.updatePreparation.v1',
      preparedAt: new Date().toISOString(), sourceCommit: identity.sourceCommit, version: identity.version,
      architecture: options.arch, channel: config.channel, intendedFeed: policy.feedFor(config, options.arch),
      signatureAndNotarization: 'passed-local-platform-checks', archiveSha512: info.files[0].sha512,
      hostedFeedAcceptance: 'not-run', signedUpgradeAcceptance: 'not-run', downgradeRecoveryAcceptance: 'not-run',
      readyForPublicPromotion: false }, null, 2)}\n`, { flag: 'wx' });
    console.log(`Prepared local feed artifacts at ${output}. Hosting, an actual signed upgrade/recovery rehearsal and release approval remain required.`);
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
} catch (error) {
  console.error(`Update readiness blocked: ${policy.UpdateError && error instanceof policy.UpdateError ? error.message : 'Artifact preparation failed. Check the selected paths and signed release inputs.'}`);
  process.exitCode = 1;
}
