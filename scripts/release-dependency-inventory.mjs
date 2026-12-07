import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultProjectRoot = path.resolve(__dirname, '..');

const REVIEW_LICENSE_PATTERNS = [
  /SEE LICENSE/i,
  /\bGPL\b/i,
  /\bGPL-/i,
  /\bLGPL\b/i,
  /\bLGPL-/i,
  /\bMPL\b/i,
  /\bMPL-/i,
  /\bEPL\b/i,
  /\bEPL-/i,
  /\bCDDL\b/i,
  /\bSSPL\b/i,
  /\bBUSL\b/i,
];

const PROHIBITED_LICENSE_PATTERNS = [
  /\bAGPL\b/i,
  /\bAGPL-/i,
  /\bSSPL\b/i,
  /\bBUSL\b/i,
];

const PERMISSIVE_LICENSE_PATTERNS = [
  /\b0BSD\b/i,
  /\bApache-2\.0\b/i,
  /\bBSD-2-Clause\b/i,
  /\bBSD-3-Clause\b/i,
  /\bBlueOak-1\.0\.0\b/i,
  /\bISC\b/i,
  /\bMIT\b/i,
  /\bUnlicense\b/i,
  /\bZlib\b/i,
];

const PACKAGE_LICENSE_REVIEW_NOTES = {
  'mapbox-gl': {
    status: 'requires-commercial-review',
    summary: 'Mapbox GL JS v2+ is governed by the Mapbox TOS and requires an active Mapbox account for authorized product use.',
    requiredAction: 'Confirm Jasper has a production Mapbox account, token, and terms review before paid beta or public distribution of map features.',
    evidenceFile: 'node_modules/mapbox-gl/LICENSE.txt',
  },
};

export async function buildReleaseDependencyInventory({
  projectRoot = defaultProjectRoot,
  generatedAt = new Date().toISOString(),
} = {}) {
  const packageJsonPath = path.join(projectRoot, 'package.json');
  const lockfilePath = path.join(projectRoot, 'package-lock.json');
  const packageJson = JSON.parse(await fs.readFile(packageJsonPath, 'utf8'));
  const lockfile = JSON.parse(await fs.readFile(lockfilePath, 'utf8'));
  const lockPackages = lockfile.packages || {};
  const rootDependencies = packageJson.dependencies || {};
  const rootDevDependencies = packageJson.devDependencies || {};

  const packages = Object.entries(lockPackages)
    .filter(([lockPath]) => lockPath.startsWith('node_modules/'))
    .map(([lockPath, entry]) => {
      const name = packageNameFromLockPath(lockPath, entry);
      const license = normalizeLicense(entry.license || entry.licenses || '');
      const reviewNote = PACKAGE_LICENSE_REVIEW_NOTES[name] || null;
      const directType = rootDependencies[name]
        ? 'runtime'
        : rootDevDependencies[name]
          ? 'development'
          : '';
      const reviewRequired = licenseNeedsManualReview(license);
      const prohibited = licenseLooksProhibited(license);
      return {
        name,
        version: String(entry.version || ''),
        license,
        direct: Boolean(directType),
        directType,
        devOnly: Boolean(entry.dev),
        optional: Boolean(entry.optional),
        bundled: Boolean(entry.inBundle),
        integrityPresent: Boolean(entry.integrity),
        packagePath: lockPath,
        resolvedHost: resolvedHost(entry.resolved),
        reviewRequired,
        prohibited,
        reviewNote,
      };
    })
    .filter(pkg => pkg.name && pkg.version)
    .sort((a, b) => `${a.name}@${a.version}:${a.packagePath}`.localeCompare(`${b.name}@${b.version}:${b.packagePath}`));

  const licenseCounts = sortedCounts(packages.map(pkg => pkg.license || 'UNKNOWN'));
  const reviewRequired = packages.filter(pkg => pkg.reviewRequired);
  const prohibited = packages.filter(pkg => pkg.prohibited);
  const unknownLicense = packages.filter(pkg => !pkg.license || pkg.license === 'UNKNOWN');

  const inventory = {
    schema: 'jasper.releaseDependencyInventory.v1',
    generatedAt,
    package: {
      name: packageJson.name || 'unknown',
      version: packageJson.version || '0.0.0',
      private: Boolean(packageJson.private),
    },
    source: {
      packageJson: 'package.json',
      packageLock: 'package-lock.json',
      lockfileVersion: lockfile.lockfileVersion || null,
    },
    summary: {
      totalPackages: packages.length,
      runtimePackages: packages.filter(pkg => !pkg.devOnly).length,
      devPackages: packages.filter(pkg => pkg.devOnly).length,
      directRuntimeDependencies: packages.filter(pkg => pkg.directType === 'runtime').length,
      directDevDependencies: packages.filter(pkg => pkg.directType === 'development').length,
      unknownLicenseCount: unknownLicense.length,
      reviewRequiredCount: reviewRequired.length,
      prohibitedLicenseCount: prohibited.length,
      licenseCounts,
      reviewRequiredLicenses: [...new Set(reviewRequired.map(pkg => pkg.license))].sort(),
      prohibitedLicenses: [...new Set(prohibited.map(pkg => pkg.license))].sort(),
    },
    packages,
  };

  assertReleaseDependencyInventory(inventory);
  return {
    inventory,
    notices: buildDependencyNotices(inventory),
  };
}

export function assertReleaseDependencyInventory(inventory) {
  if (inventory?.schema !== 'jasper.releaseDependencyInventory.v1') {
    throw new Error('Dependency inventory schema is missing or unsupported.');
  }
  if (!Array.isArray(inventory.packages) || inventory.packages.length === 0) {
    throw new Error('Dependency inventory did not include any packages.');
  }
  if (inventory.summary.unknownLicenseCount > 0) {
    throw new Error(`Dependency inventory has ${inventory.summary.unknownLicenseCount} packages without a license.`);
  }
  if (inventory.summary.prohibitedLicenseCount > 0) {
    throw new Error(`Dependency inventory has ${inventory.summary.prohibitedLicenseCount} prohibited-license packages.`);
  }
}

export function buildDependencyNotices(inventory) {
  const lines = [
    'Jasper Alpha Dependency Notices',
    '',
    'Generated from package-lock.json for the direct-download alpha package.',
    'This file is an engineering dependency and license inventory, not legal advice.',
    'Bundled third-party package license files remain inside Jasper Alpha.app/Contents/Resources/app/node_modules when provided by the package.',
    '',
    'Summary:',
    `- Total packages: ${inventory.summary.totalPackages}`,
    `- Runtime packages: ${inventory.summary.runtimePackages}`,
    `- Development-only packages in build environment: ${inventory.summary.devPackages}`,
    `- Packages requiring manual license review: ${inventory.summary.reviewRequiredCount}`,
    '',
    'License counts:',
    ...Object.entries(inventory.summary.licenseCounts).map(([license, count]) => `- ${license}: ${count}`),
    '',
  ];

  if (inventory.summary.reviewRequiredLicenses.length) {
    lines.push(
      'Manual review queue:',
      ...inventory.packages
        .filter(pkg => pkg.reviewRequired)
        .map(pkg => {
          const note = pkg.reviewNote
            ? ` | ${pkg.reviewNote.status}: ${pkg.reviewNote.summary} Action: ${pkg.reviewNote.requiredAction}`
            : '';
          return `- ${pkg.name}@${pkg.version} (${pkg.license})${note}`;
        }),
      '',
    );
  }

  lines.push(
    'Package inventory:',
    ...inventory.packages.map(pkg => {
      const direct = pkg.direct ? `direct ${pkg.directType}` : 'transitive';
      const runtime = pkg.devOnly ? 'development-only' : 'runtime';
      return `- ${pkg.name}@${pkg.version} | ${pkg.license} | ${direct} | ${runtime}`;
    }),
    '',
  );

  return lines.join(os.EOL);
}

function packageNameFromLockPath(lockPath, entry) {
  if (entry.name) return String(entry.name);
  const marker = 'node_modules/';
  const index = lockPath.lastIndexOf(marker);
  if (index === -1) return '';
  const parts = lockPath.slice(index + marker.length).split('/');
  if (parts[0]?.startsWith('@')) return `${parts[0]}/${parts[1] || ''}`;
  return parts[0] || '';
}

function normalizeLicense(value) {
  if (!value) return 'UNKNOWN';
  if (Array.isArray(value)) return value.map(normalizeLicense).join(' OR ');
  if (typeof value === 'object') return normalizeLicense(value.type || value.name || JSON.stringify(value));
  return String(value).trim() || 'UNKNOWN';
}

function sortedCounts(values) {
  return Object.fromEntries(
    [...values.reduce((map, value) => map.set(value, (map.get(value) || 0) + 1), new Map()).entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
}

function licenseHasPermissiveAlternative(license) {
  return PERMISSIVE_LICENSE_PATTERNS.some(pattern => pattern.test(license));
}

function licenseNeedsManualReview(license) {
  if (!license || license === 'UNKNOWN') return true;
  if (!REVIEW_LICENSE_PATTERNS.some(pattern => pattern.test(license))) return false;
  return !licenseHasPermissiveAlternative(license) || /SEE LICENSE/i.test(license);
}

function licenseLooksProhibited(license) {
  if (!PROHIBITED_LICENSE_PATTERNS.some(pattern => pattern.test(license))) return false;
  return !licenseHasPermissiveAlternative(license);
}

function resolvedHost(value) {
  if (!value) return '';
  try {
    return new URL(value).host;
  } catch {
    return '';
  }
}

function parseArgValue(name) {
  const prefix = `${name}=`;
  const found = process.argv.slice(2).find(arg => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : '';
}

async function runCli() {
  const outputDir = path.resolve(parseArgValue('--out-dir') || path.join(defaultProjectRoot, 'release', 'alpha'));
  const inventoryPath = path.resolve(parseArgValue('--inventory') || path.join(outputDir, 'Jasper Alpha Dependency Inventory.json'));
  const noticesPath = path.resolve(parseArgValue('--notices') || path.join(outputDir, 'Jasper Alpha Dependency Notices.txt'));
  const { inventory, notices } = await buildReleaseDependencyInventory({ projectRoot: defaultProjectRoot });
  await fs.mkdir(path.dirname(inventoryPath), { recursive: true });
  await fs.mkdir(path.dirname(noticesPath), { recursive: true });
  await fs.writeFile(inventoryPath, `${JSON.stringify(inventory, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(noticesPath, notices, 'utf8');
  console.log(JSON.stringify({
    ok: true,
    inventoryPath,
    noticesPath,
    totalPackages: inventory.summary.totalPackages,
    reviewRequiredCount: inventory.summary.reviewRequiredCount,
    prohibitedLicenseCount: inventory.summary.prohibitedLicenseCount,
  }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runCli();
}
