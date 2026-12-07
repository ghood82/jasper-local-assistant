const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { createReadStream } = require('node:fs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const semver = require('semver');
const yauzl = require('yauzl');
const releaseIdentity = require('./releaseIdentity.cjs');
const run = promisify(execFile);
const MAX_ARCHIVE_BYTES = 2 * 1024 ** 3;
const SIGNATURE_PHASE_TIMEOUTS = [30000, 10000, 30000];
const SIGNATURE_PREFLIGHT_BUDGET_MS = SIGNATURE_PHASE_TIMEOUTS.reduce((sum, value) => sum + value, 0) + 5000;

class UpdateError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function requireUpdate(condition, code, message) {
  if (!condition) throw new UpdateError(code, message);
}
function httpsFeed(value) {
  let url;
  try { url = new URL(value); } catch { throw new UpdateError('configuration', 'The update feed is not configured.'); }
  requireUpdate(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash
    && (!url.port || url.port === '443') && /^[a-z0-9.-]+$/i.test(url.hostname)
    && url.hostname.includes('.') && !/^(?:[0-9.]+)$/.test(url.hostname)
    && !/(?:^|\.)(?:localhost|local|test|invalid|example)$/.test(url.hostname),
  'configuration', 'Updates require a public HTTPS feed without credentials, query parameters or redirects to another host.');
  requireUpdate(url.pathname.endsWith('/'), 'configuration', 'The update feed must end with a slash.');
  return url;
}
function validateConfig(config) {
  requireUpdate(config?.schema === 'jasper.updates.v1' && config.enabled === true, 'configuration',
    'Updates are not enabled in this build. Use the release owner’s trusted installer until a signed update channel is configured.');
  requireUpdate(['beta', 'stable'].includes(config.channel) && /^[A-Z0-9]{10}$/.test(config.teamId)
    && /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(config.bundleId)
    && /^[A-Za-z0-9 -]+\.app$/.test(config.appBundleName) && Number.isSafeInteger(config.dataSchema) && config.dataSchema > 0,
  'configuration', 'The signed update identity or data compatibility configuration is incomplete.');
  const beta = httpsFeed(config.feeds?.beta);
  const stable = httpsFeed(config.feeds?.stable);
  requireUpdate(beta.href !== stable.href, 'configuration', 'Beta and stable releases require separate feeds.');
  return config;
}
function feedFor(config, arch) {
  validateConfig(config);
  requireUpdate(['arm64', 'x64'].includes(arch), 'architecture', 'This Mac architecture has no supported update channel.');
  return new URL(`darwin/${arch}/`, config.feeds[config.channel]).href;
}
function allowedRequest(url, feed) {
  try {
    const target = new URL(url);
    const authority = new URL(feed);
    return target.protocol === 'https:' && target.origin === authority.origin && !target.username && !target.password
      && target.pathname.startsWith(authority.pathname);
  } catch { return false; }
}
function validateUpdate(info, { config, currentVersion, arch, systemVersion }, allowCurrent = false, { allowOlder = false } = {}) {
  validateConfig(config);
  requireUpdate(semver.valid(currentVersion) && semver.valid(info?.version), 'version', 'The update version is invalid.');
  requireUpdate(semver.gt(info.version, currentVersion) || (allowCurrent && (semver.eq(info.version, currentVersion) || (allowOlder && semver.lt(info.version, currentVersion)))),
    'downgrade', 'This update is older than the installed version. Downgrades are blocked to protect your data.');
  requireUpdate(info.stagingPercentage == null, 'rollout', 'This update uses a staged rollout that this channel does not support. No update was installed.');
  const prerelease = semver.prerelease(info.version);
  requireUpdate(config.channel === 'stable' ? !prerelease : !prerelease || prerelease[0] === 'beta',
    'channel', 'The release does not belong to this update channel.');
  const contract = info.jasper;
  requireUpdate(contract?.schema === 'jasper.updateRelease.v1' && contract.channel === config.channel
    && contract.arch === arch && contract.platform === 'darwin', 'architecture', 'The update targets another channel or Mac architecture.');
  requireUpdate(contract.dataSchema === config.dataSchema && semver.valid(contract.minimumAppVersion)
    && semver.gte(currentVersion, contract.minimumAppVersion), 'data-compatibility',
  'This update requires a different data format or an intermediate release. Contact support for a supported upgrade; your data has not changed.');
  requireUpdate(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(contract.sourceCommit), 'identity', 'The update has no valid source identity.');
  requireUpdate(semver.valid(info.minimumSystemVersion) && semver.valid(systemVersion)
    && semver.gte(systemVersion, info.minimumSystemVersion), 'system', 'This update requires a newer macOS version.');
  requireUpdate(typeof info.releaseNotes === 'string' && info.releaseNotes.trim().length > 0 && info.releaseNotes.length <= 16000,
    'notes', 'The update is missing release notes.');
  requireUpdate(Array.isArray(info.files) && info.files.length === 1, 'archive', 'The update must contain one signed application ZIP.');
  const file = info.files[0];
  const base = feedFor(config, arch);
  const artifact = new URL(file.url, base);
  requireUpdate(allowedRequest(artifact.href, base) && artifact.pathname.endsWith('.zip') && !artifact.search && !artifact.hash,
    'archive', 'The update archive is outside the trusted feed.');
  requireUpdate(typeof file.sha512 === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(file.sha512)
    && Number.isSafeInteger(file.size) && file.size > 0 && file.size <= MAX_ARCHIVE_BYTES,
    'archive', 'The update archive checksum or size is invalid.');
  return info;
}
async function signaturePreflight(appPath, config, runner = run, { signal } = {}) {
  validateConfig(config);
  try {
    await runner('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { timeout: SIGNATURE_PHASE_TIMEOUTS[0], signal, killSignal: 'SIGTERM' });
    const signature = await runner('/usr/bin/codesign', ['-dv', '--verbose=4', appPath], { timeout: SIGNATURE_PHASE_TIMEOUTS[1], signal, killSignal: 'SIGTERM' });
    const details = `${signature.stdout}\n${signature.stderr}`;
    requireUpdate(details.split('\n').includes(`TeamIdentifier=${config.teamId}`)
      && details.split('\n').includes(`Identifier=${config.bundleId}`)
      && /^Authority=Developer ID Application:/m.test(details), 'signature', 'The application signing identity does not match the trusted updater configuration.');
    const gatekeeper = await runner('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', appPath], { timeout: SIGNATURE_PHASE_TIMEOUTS[2], signal, killSignal: 'SIGTERM' });
    requireUpdate(/source=Notarized Developer ID/.test(`${gatekeeper.stdout}\n${gatekeeper.stderr}`),
      'notarization', 'macOS has not verified this application as a notarized Developer ID release.');
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof UpdateError) throw error;
    throw new UpdateError('signature', 'macOS could not verify the signed, notarized application. Reinstall from the trusted release source or contact support.');
  }
}
async function fileDigest(file, algorithm = 'sha512', { signal } = {}) {
  const digest = crypto.createHash(algorithm);
  for await (const chunk of createReadStream(file, { signal })) digest.update(chunk);
  return digest.digest('base64');
}
async function archiveIdentity(file, config, _runner = run, { signal: parentSignal } = {}) {
  // One central-directory pass and bounded member streams, never extraction or
  // one process per UI file. Non-dist runtime integrity belongs to the platform
  // code signature; this inventory is not an alternative to that signature.
  const started = Date.now();
  const deadlineAbort = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, deadlineAbort.signal]) : deadlineAbort.signal;
  let timer;
  const setBudget = totalMs => {
    clearTimeout(timer);
    timer = setTimeout(() => deadlineAbort.abort(new UpdateError('identity-timeout', 'The update identity check timed out. No update was installed.')),
      Math.max(1, started + totalMs - Date.now()));
  };
  setBudget(60000);
  let zip, activeStream, closed;
  const abortStream = () => activeStream?.destroy(signal.reason);
  signal.addEventListener('abort', abortStream);
  try {
    signal.throwIfAborted();
    zip = await yauzl.openPromise(file, { autoClose: false, lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
    closed = new Promise(resolve => zip.once('close', resolve));
    // Close errors after cancellation must not become an unhandled event.
    zip.on('error', () => {});
    signal.throwIfAborted();
    requireUpdate(zip.fileSize <= MAX_ARCHIVE_BYTES && zip.entryCount > 0 && zip.entryCount < 80000, 'archive', 'The update ZIP exceeds its size or application-entry limits.');
    const entries = new Map();
    let nameBytes = 0, directoryBytes = 0;
    await new Promise((resolve, reject) => {
      const finish = error => {
        zip.removeListener('entry', entry); zip.removeListener('error', fail); zip.removeListener('end', end);
        signal.removeEventListener('abort', abort);
        error ? reject(error) : resolve();
      };
      const fail = error => finish(error);
      const abort = () => finish(signal.reason);
      const end = () => finish();
      const entry = item => {
        try {
          signal.throwIfAborted();
          const name = item.fileName;
          nameBytes += Buffer.byteLength(name);
          directoryBytes += 46 + item.fileNameLength + item.extraFieldLength + item.fileCommentLength;
          requireUpdate(entries.size < 80000 && nameBytes <= 16 * 1024 ** 2 && directoryBytes <= 32 * 1024 ** 2 && !entries.has(name)
            && (name === `${config.appBundleName}/` || name.startsWith(`${config.appBundleName}/`))
            && !name.split('/').some(part => part === '..' || part === '.') && !/[\\\x00-\x1f\x7f]/.test(name),
          'archive', 'The update ZIP has unexpected or duplicate application entries.');
          entries.set(name, item);
          zip.readEntry();
        } catch (error) { finish(error); }
      };
      zip.on('entry', entry); zip.once('error', fail); zip.once('end', end);
      signal.addEventListener('abort', abort, { once: true });
      zip.readEntry();
    });
    const read = async (member, maxBytes = 128 * 1024, hashOnly = false) => {
      signal.throwIfAborted();
      const entry = entries.get(member);
      requireUpdate(entry && entry.uncompressedSize <= maxBytes, 'identity', 'The update is missing a bounded release identity member.');
      activeStream = await zip.openReadStreamPromise(entry);
      signal.throwIfAborted();
      const chunks = [], hash = crypto.createHash('sha256');
      let bytes = 0;
      for await (const chunk of activeStream) {
        signal.throwIfAborted();
        bytes += chunk.length;
        requireUpdate(bytes <= maxBytes, 'identity', 'The update member exceeds its declared limit.');
        if (hashOnly) hash.update(chunk); else chunks.push(chunk);
      }
      activeStream = null;
      return hashOnly ? { bytes, sha256: hash.digest('hex') } : Buffer.concat(chunks, bytes);
    };
    const root = `${config.appBundleName}/Contents/Resources/app/`;
    const identity = JSON.parse(await read(`${root}dist/build-identity.json`, 4 * 1024 ** 2));
    requireUpdate(releaseIdentity.identitySummary(identity) && Array.isArray(identity.files) && identity.files.length > 0 && identity.files.length <= 5000,
      'identity', 'The update is missing its UI file inventory.');
    const declaredPaths = identity.files.map(item => item?.path);
    const uiBytes = identity.files.reduce((total, item) => total + Number(item?.bytes), 0);
    requireUpdate(new Set(declaredPaths).size === declaredPaths.length && declaredPaths.includes('index.html')
      && identity.files.every(item => typeof item.path === 'string' && !item.path.startsWith('/') && !item.path.includes('\\')
        && !item.path.split('/').some(part => !part || part === '.' || part === '..') && item.path !== 'build-identity.json'
        && Number.isSafeInteger(item.bytes) && item.bytes >= 0 && item.bytes <= 32 * 1024 ** 2 && /^[a-f0-9]{64}$/.test(item.sha256))
      && uiBytes <= 256 * 1024 ** 2,
      'identity', 'The update has an invalid UI file inventory.');
    // Bounded extra time for declared bytes/files (maximum 149 seconds total).
    setBudget(60000 + Math.ceil(uiBytes / 1024 ** 2) * 250 + identity.files.length * 5);
    const actualPaths = [...entries.keys()].filter(name => name.startsWith(`${root}dist/`) && !name.endsWith('/') && name !== `${root}dist/build-identity.json`)
      .map(name => name.slice(`${root}dist/`.length));
    requireUpdate(JSON.stringify([...declaredPaths].sort()) === JSON.stringify(actualPaths.sort())
      && crypto.createHash('sha256').update(JSON.stringify(identity.files)).digest('hex') === identity.bundleDigest,
      'identity', 'The update UI inventory does not match its release metadata.');
    for (const item of identity.files) {
      const actual = await read(`${root}dist/${item.path}`, item.bytes, true);
      requireUpdate(actual.bytes === item.bytes && actual.sha256 === item.sha256,
        'identity', 'The update UI files have changed since this release was built.');
    }
    const nextConfig = JSON.parse(await read(`${root}desktop/update-config.json`));
    const packageInfo = JSON.parse(await read(`${root}package.json`));
    // Raw bytes preserve binary as well as XML plists through plutil stdin.
    const plistBytes = await read(`${config.appBundleName}/Contents/Info.plist`);
    const plist = await new Promise((resolve, reject) => {
      const child = execFile('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { timeout: 10000, maxBuffer: 128 * 1024, signal, killSignal: 'SIGTERM' }, (error, stdout) => {
        if (error) reject(error); else { try { resolve(JSON.parse(stdout)); } catch (err) { reject(err); } }
      });
      child.stdin.on('error', () => {}); // A cancelled subprocess can close stdin first.
      child.stdin.end(plistBytes);
    });
    requireUpdate(typeof plist.CFBundleExecutable === 'string' && /^[A-Za-z0-9 _-]+$/.test(plist.CFBundleExecutable),
      'identity', 'The update has an invalid application executable.');
    // Only the Mach-O header is needed here. The full archive has already been
    // hashed; macOS authenticates the executable. Do not buffer/decompress a
    // whole launcher or impose an unmeasured launcher-size compatibility cap.
    const executableEntry = entries.get(`${config.appBundleName}/Contents/MacOS/${plist.CFBundleExecutable}`);
    requireUpdate(executableEntry && executableEntry.uncompressedSize >= 32, 'architecture', 'The update is missing its Mac application header.');
    signal.throwIfAborted();
    activeStream = await zip.openReadStreamPromise(executableEntry);
    signal.throwIfAborted();
    const executable = Buffer.alloc(32);
    let headerBytes = 0;
    for await (const chunk of activeStream) {
      signal.throwIfAborted();
      headerBytes += chunk.copy(executable, headerBytes, 0, Math.min(chunk.length, 32 - headerBytes));
      if (headerBytes === 32) break; // Async iterator destroys/releases the member stream.
    }
    activeStream = null;
    requireUpdate(headerBytes === 32 && executable.readUInt32LE(0) === 0xfeedfacf,
      'architecture', 'The update executable is not a supported single-architecture Mac application.');
    const cpu = executable.readUInt32LE(4);
    const binaryArch = cpu === 0x0100000c ? 'arm64' : cpu === 0x01000007 ? 'x64' : null;
    return { identity, nextConfig, packageInfo, plist, binaryArch };
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abortStream);
    activeStream?.destroy();
    if (zip) { zip.close(); await closed; }
  }
}

async function verifyDownloadedArchive(file, info, context, inspect = archiveIdentity, { signal } = {}) {
  signal?.throwIfAborted();
  validateUpdate(info, context);
  const stat = await fs.lstat(file);
  requireUpdate(stat.isFile() && stat.size === info.files[0].size && await fileDigest(file, 'sha512', { signal }) === info.files[0].sha512,
    'checksum', 'The update download is damaged or has changed. It has not been installed. Check again to retry.');
  const { identity, nextConfig, packageInfo, plist, binaryArch } = await inspect(file, context.config, undefined, { signal });
  signal?.throwIfAborted();
  requireUpdate(binaryArch === context.arch, 'architecture', 'The downloaded application binary targets another Mac architecture.');
  const expected = context.config;
  requireUpdate(releaseIdentity.identitySummary(identity) && identity.dirty === false
    && identity.version === info.version && identity.sourceCommit === info.jasper.sourceCommit
    && /^[a-f0-9]{64}$/.test(identity.sourceDigest) && packageInfo.version === info.version
    && plist.JasperReleaseVersion === info.version
    && plist.CFBundleShortVersionString === releaseIdentity.nativeVersion(info.version)
    && plist.CFBundleVersion === releaseIdentity.nativeVersion(info.version) && plist.CFBundleIdentifier === expected.bundleId,
  'identity', 'The downloaded application does not match the advertised release. It has not been installed.');
  requireUpdate(nextConfig?.enabled === true, 'incoming-configuration',
    'The downloaded release does not include an enabled update channel. This updater requires an enabled channel in the incoming release; use the release owner’s trusted installer for that transition.');
  validateConfig(nextConfig);
  requireUpdate(['channel', 'teamId', 'bundleId', 'appBundleName', 'dataSchema'].every(key => nextConfig[key] === expected[key]),
    'data-compatibility', 'The downloaded application changes the update channel, signing identity or data format. Use a reviewed migration release instead.');
}
module.exports = { UpdateError, requireUpdate, validateConfig, feedFor, allowedRequest, validateUpdate,
  signaturePreflight, verifyDownloadedArchive, archiveIdentity, fileDigest, SIGNATURE_PREFLIGHT_BUDGET_MS };
