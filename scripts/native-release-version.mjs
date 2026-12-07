import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import identity from '../desktop/releaseIdentity.cjs';

// Packager writes appVersion to both plists and package.json. Keep the latter's
// SemVer for Jasper, and normalize only native metadata before archiving/signing.
export async function normalizeNativeVersions(appPath, releaseVersion) {
  const version = identity.nativeVersion(releaseVersion);
  const requestedRoot = path.resolve(appPath);
  if (!(await fs.lstat(requestedRoot)).isDirectory()) throw new Error('Invalid staged app directory');
  const root = await fs.realpath(requestedRoot);
  const plists = [];
  const visit = async directory => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue; // Never follow framework/app symlinks.
      const nested = path.join(directory, entry.name);
      if (entry.name.endsWith('.app')) plists.push(path.join(nested, 'Contents', 'Info.plist'));
      await visit(nested);
    }
  };
  plists.push(path.join(root, 'Contents', 'Info.plist'));
  // Helpers are the only additional native app bundles produced by packager.
  const frameworks = path.join(root, 'Contents', 'Frameworks');
  if ((await fs.lstat(frameworks).catch(() => null))?.isDirectory()) await visit(frameworks);
  for (const plist of plists) {
    if (!(await fs.realpath(plist)).startsWith(`${root}${path.sep}`) || !(await fs.lstat(plist)).isFile()) throw new Error('Invalid staged app plist');
    // This field is Jasper's SemVer authority; numeric native versions do not
    // encode prerelease order (beta.1 and beta.2 intentionally share 0.1.0).
    for (const [key, value] of [['CFBundleShortVersionString', version], ['CFBundleVersion', version], ['JasperReleaseVersion', releaseVersion]]) {
      try { execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :${key} ${value}`, plist], { stdio: 'pipe' }); }
      catch { execFileSync('/usr/libexec/PlistBuddy', ['-c', `Add :${key} string ${value}`, plist], { stdio: 'pipe' }); }
    }
  }
  return version;
}
