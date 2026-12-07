const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const SCHEMA = 'jasper.buildIdentity.v2';
const BUILD_FILE = 'build-identity.json';
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?(?:\+[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/;
const SOURCE_FIELDS = ['version', 'sourceCommit', 'dirty', 'sourceDigest'];
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const FAILURE_CAUSES = new Set(['source_size_limit', 'source_root_mismatch', 'source_unavailable', 'source_changed', 'metadata_missing', 'metadata_invalid',
  'package_invalid', 'version_mismatch', 'ui_unreadable', 'ui_unsupported', 'ui_index_missing', 'ui_inventory_mismatch', 'distribution_assets']);
function identityError(cause, message = 'Jasper build identity or UI file digests are missing or invalid. Rebuild or reinstall the app.') {
  const error = new Error(message);
  error.code = FAILURE_CAUSES.has(cause) ? cause : 'metadata_invalid';
  return error;
}
function identityFailureCause(error) { return FAILURE_CAUSES.has(error?.code) ? error.code : null; }

function sourceIdentity(root) {
  try { return sourceIdentityUnchecked(root); }
  catch (error) {
    if (identityFailureCause(error)) throw error;
    throw identityError('source_unavailable', 'Jasper UI builds require Git, a readable full checkout with a committed HEAD, and readable source files within the Git diff/time limits. Restore those prerequisites, then run npm run build. Standalone helpers can run without Git, but that does not produce a distributable UI build.');
  }
}
// This digest detects staleness on the same machine. Git configuration/filters
// can affect it; it is not a reproducible cross-machine build attestation.
function sourceIdentityUnchecked(root) {
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', timeout: 10000, maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  if (fs.realpathSync(git('rev-parse', '--show-toplevel').trim()) !== fs.realpathSync(root)) {
    throw identityError('source_root_mismatch', 'Build from the Jasper repository root, not a directory inside another repository.');
  }
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const sourceCommit = git('rev-parse', 'HEAD').trim();
  const status = git('status', '--porcelain', '--untracked-files=all');
  const digest = crypto.createHash('sha256');
  const add = value => { const bytes = Buffer.from(String(value)); digest.update(`${bytes.length}:`).update(bytes); };
  add(sourceCommit);
  add(git('diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD'));
  let untrackedBytes = 0;
  for (const name of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean).sort()) {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file);
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error('Unsupported untracked source file type.');
    add(name);
    add(stat.isSymbolicLink() ? 'symlink' : `file:${stat.mode & 0o111}`);
    const size = stat.isSymbolicLink() ? Buffer.byteLength(fs.readlinkSync(file)) : stat.size;
    untrackedBytes += size;
    if (size > 16 * 1024 * 1024 || untrackedBytes > 64 * 1024 * 1024) {
      throw identityError('source_size_limit', 'Untracked source exceeds the 16 MiB per-file or 64 MiB total limit. Move unrelated files outside the checkout or explicitly ignore them before building.');
    }
    if (stat.isSymbolicLink()) {
      const bytes = Buffer.from(fs.readlinkSync(file));
      digest.update(`${bytes.length}:`).update(bytes);
    } else {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const buffer = Buffer.alloc(64 * 1024);
        digest.update(`${size}:`);
        let count = 0, read;
        while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
          count += read;
          if (count > size) throw identityError('source_changed');
          digest.update(buffer.subarray(0, read));
        }
        if (count !== size) throw identityError('source_changed');
      } finally { fs.closeSync(fd); }
    }
  }
  const value = { schema: SCHEMA, version, sourceCommit, dirty: Boolean(status.trim()), sourceDigest: digest.digest('hex') };
  if (!validIdentity(value)) throw new Error('Invalid source identity.');
  return value;
}

function validIdentity(value) {
  return value?.schema === SCHEMA && typeof value.version === 'string' && value.version.length <= 100 && VERSION_PATTERN.test(value.version)
    && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.sourceCommit) && typeof value.dirty === 'boolean'
    && /^[a-f0-9]{64}$/.test(value.sourceDigest);
}

function sameIdentity(left, right) {
  return validIdentity(left) && validIdentity(right) && SOURCE_FIELDS.every(key => left[key] === right[key]);
}

// These digests detect stale/changed UI files, not publisher authenticity. Signing
// and notarization must independently authenticate the complete native artifact.
function bundleFiles(distRoot) {
  if (!fs.lstatSync(distRoot).isDirectory()) throw identityError('ui_unsupported');
  const files = [];
  const visit = (directory, prefix = '') => {
    for (const name of fs.readdirSync(directory).sort()) {
      const relative = prefix + name;
      if (relative === BUILD_FILE) continue;
      const file = path.join(directory, name);
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) visit(file, `${relative}/`);
      else if (stat.isFile()) files.push({ path: relative, bytes: stat.size, sha256: hash(fs.readFileSync(file)) });
      else throw identityError('ui_unsupported');
    }
  };
  visit(distRoot);
  if (!files.some(file => file.path === 'index.html')) throw identityError('ui_index_missing');
  return files;
}

function writeBuiltIdentity(root, source, distRoot = path.join(root, 'dist')) {
  if (!validIdentity(source) || !sameIdentity(source, sourceIdentity(root))) throw new Error('Jasper source changed during the UI build. Rebuild it.');
  const files = bundleFiles(distRoot);
  const built = { ...source, bundleDigest: hash(JSON.stringify(files)), files };
  const output = path.join(distRoot, BUILD_FILE);
  const temp = `${output}.${process.pid}.tmp`;
  try { fs.writeFileSync(temp, `${JSON.stringify(built)}\n`, { flag: 'wx' }); fs.renameSync(temp, output); }
  finally { try { fs.unlinkSync(temp); } catch {} }
  return built;
}

function identitySummary(value) {
  if (!validIdentity(value)) return null;
  return { schema: value.schema, ...Object.fromEntries(SOURCE_FIELDS.map(key => [key, value[key]])),
    ...(/^[a-f0-9]{64}$/.test(value.bundleDigest) ? { bundleDigest: value.bundleDigest } : {}) };
}

function readBuiltIdentity(root, { distribution = false } = {}) {
  let cause = 'metadata_missing';
  try {
    const distRoot = path.join(root, 'dist');
    const metadataPath = path.join(distRoot, BUILD_FILE);
    const stat = fs.lstatSync(metadataPath);
    cause = 'metadata_invalid';
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw identityError(cause);
    const identity = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
    if (!validIdentity(identity) || !Array.isArray(identity.files)) throw identityError(cause);
    cause = 'package_invalid';
    const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
    if (identity.version !== version) throw identityError('version_mismatch');
    cause = 'ui_unreadable';
    const files = bundleFiles(distRoot);
    if (JSON.stringify(identity.files) !== JSON.stringify(files) || identity.bundleDigest !== hash(JSON.stringify(files))) {
      throw identityError('ui_inventory_mismatch');
    }
    if (distribution && files.some(file => /^barehands(?:\/|$)/i.test(file.path))) throw identityError('distribution_assets',
      'Evaluation-only Barehands assets cannot be packaged. Disable evaluation in the build configuration and run npm run build before packaging.');
    return identitySummary(identity);
  } catch (error) {
    throw identityFailureCause(error) ? error : identityError(cause);
  }
}

function runtimeIdentity(root, packaged = false) {
  return packaged ? readBuiltIdentity(root) : sourceIdentity(root);
}

function agentRuntimeIdentity(root, packaged = false) {
  if (packaged) return { build: readBuiltIdentity(root), diagnostic: null };
  try { return { build: sourceIdentity(root), diagnostic: null }; }
  catch { return { build: null, diagnostic: 'source_identity_unavailable' }; }
}

function assertFreshBuild(root, options) {
  const built = readBuiltIdentity(root, options);
  if (!sameIdentity(built, sourceIdentity(root))) throw identityError('source_changed', 'Jasper UI build is stale. Run npm run build after the latest edit or commit before launching the static desktop, Electron tests, or packaging.');
  return built;
}

function desktopSpawnIdentity(root, { packaged = false, devServer = false, expected } = {}) {
  const current = packaged ? readBuiltIdentity(root) : devServer ? sourceIdentity(root) : assertFreshBuild(root);
  if (!sameIdentity(expected, current) || (expected?.bundleDigest && expected.bundleDigest !== current.bundleDigest)) {
    throw identityError('source_changed', 'The app and helper source or build differ. Quit Jasper, rebuild if using source, then reopen the same app.');
  }
  // A source helper reports source identity only. Static UI inventory remains a
  // separate startup binding and is reverified above on every spawn.
  if (!packaged) { const { bundleDigest: _bundle, ...source } = current; return source; }
  return current;
}

function nativeVersion(version) {
  const match = VERSION_PATTERN.exec(String(version));
  if (!match) throw new Error('Jasper release version must have numeric major.minor.patch and an optional prerelease suffix.');
  return match.slice(1, 4).join('.');
}

// Public diagnostic metadata is not an authentication token. Readiness does not
// authorize actions and cannot defend against a hostile process running as the user.
function readinessRejection(payload, expected, instanceId) {
  if (!instanceId) return 'missing_instance';
  if (!validIdentity(expected)) return 'expected_identity_unavailable';
  if (payload?.diagnostic === 'source_identity_unavailable') return 'source_identity_unavailable';
  if (payload?.ok !== true || payload?.service !== 'JASPER Local Agent') return 'invalid_service';
  if (payload.instanceId !== instanceId) return 'instance_mismatch';
  if (!validIdentity(payload.build)) return 'helper_identity_unavailable';
  if (!sameIdentity(payload.build, expected) || (expected.bundleDigest && expected.bundleDigest !== payload.build.bundleDigest)) return 'build_mismatch';
  return null;
}
function readyPayloadMatches(payload, expected, instanceId) { return readinessRejection(payload, expected, instanceId) === null; }

module.exports = { BUILD_FILE, sourceIdentity, runtimeIdentity, agentRuntimeIdentity, readBuiltIdentity, writeBuiltIdentity,
  assertFreshBuild, desktopSpawnIdentity, identityFailureCause, identitySummary, sameIdentity, readyPayloadMatches, readinessRejection, nativeVersion, SOURCE_FIELDS };
