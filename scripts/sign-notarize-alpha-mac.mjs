import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseRoot = path.join(projectRoot, 'release', 'alpha');
const appName = 'Jasper Alpha';

export function parseSignNotarizeArgs(argv = [], env = process.env) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  const arch = values.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const outputName = `${appName}-darwin-${arch}`;
  return {
    arch,
    outputName,
    appPath: values.get('--app') || path.join(releaseRoot, outputName, `${appName}.app`),
    zipPath: values.get('--zip') || path.join(releaseRoot, `${outputName}.zip`),
    manifestPath: values.get('--manifest') || path.join(releaseRoot, `${outputName}.manifest.json`),
    checksumPath: values.get('--checksum') || path.join(releaseRoot, `${outputName}.sha256`),
    entitlementsPath: values.get('--entitlements') || path.join(projectRoot, 'build', 'entitlements.mac.plist'),
    identity: values.get('--identity') || env.JASPER_DEVELOPER_ID_APPLICATION || '',
    notaryProfile: values.get('--notary-profile')
      || values.get('--keychain-profile')
      || env.JASPER_NOTARYTOOL_PROFILE
      || '',
    notaryZipPath: values.get('--notary-zip') || '',
    dryRun: flags.has('--dry-run'),
    preflight: flags.has('--preflight'),
    allowNotReady: flags.has('--allow-not-ready'),
    keepNotaryZip: flags.has('--keep-notary-zip'),
  };
}

export async function signNotarizeAlphaMac(options = {}, runner = runCommand) {
  // Only block real command execution off-macOS; preflight is read-only and
  // injected runners (tests) never reach the real codesign/notary tooling.
  if (process.platform !== 'darwin' && !options.dryRun && !options.preflight && runner === runCommand) {
    throw new Error('Developer ID signing and notarization must run on macOS.');
  }

  const appPath = path.resolve(options.appPath);
  const zipPath = path.resolve(options.zipPath);
  const manifestPath = path.resolve(options.manifestPath);
  const checksumPath = path.resolve(options.checksumPath);
  const entitlementsPath = path.resolve(options.entitlementsPath || '');
  const appStat = await fs.stat(appPath).catch(() => null);
  const manifest = await readJson(manifestPath, 'release manifest');
  const preflight = options.preflight || options.dryRun
    ? await buildSigningPreflight({
        appPath,
        appExists: Boolean(appStat?.isDirectory?.()),
        identity: options.identity || '',
        notaryProfile: options.notaryProfile || '',
        runner,
      })
    : null;

  if (options.preflight) {
    return {
      ok: preflight.ready,
      preflightOnly: true,
      appPath,
      zipPath,
      manifestPath,
      checksumPath,
      preflight,
      commercialBlockers: manifest.commercialBlockers || [],
      commands: [],
    };
  }

  if (!appStat?.isDirectory?.()) {
    throw new Error(`Missing packaged app at ${appPath}. Run npm run package:alpha:mac first.`);
  }
  const identity = options.identity
    || (options.dryRun ? 'Developer ID Application: Jasper Example (TEAMID)' : await firstDeveloperIdIdentity(runner));
  if (!identity) {
    throw new Error('Missing Developer ID Application identity. Pass --identity="Developer ID Application: ..." or set JASPER_DEVELOPER_ID_APPLICATION.');
  }
  const notaryProfile = options.notaryProfile || (options.dryRun ? 'JASPER_NOTARY_PROFILE' : '');
  if (!notaryProfile) {
    throw new Error('Missing notarytool keychain profile. Pass --notary-profile=PROFILE or set JASPER_NOTARYTOOL_PROFILE.');
  }

  const notaryZipPath = path.resolve(options.notaryZipPath || path.join(
    os.tmpdir(),
    `${path.basename(appPath, '.app').replace(/\s+/g, '-')}-${Date.now()}-notary.zip`,
  ));
  const appDir = path.dirname(appPath);
  const outputParentDir = path.dirname(appDir);
  const outputName = path.basename(appDir);
  const commandLog = [];
  const plannedSteps = [
    {
      id: 'codesign_native_host_approval',
      command: 'codesign',
      args: ['--force', '--options', 'runtime', '--timestamp', '--sign', identity,
        path.join(appPath, 'Contents/Resources/app/desktop/native/jasper-host-approval')],
    },
    {
      id: 'codesign_native_mac_speech',
      command: 'codesign',
      args: ['--force', '--options', 'runtime', '--timestamp', '--sign', identity,
        '--entitlements', path.join(projectRoot, 'build/mac-speech-entitlements.plist'),
        path.join(appPath, 'Contents/Resources/app/desktop/native/jasper-mac-speech')],
    },
    {
      id: 'codesign_app',
      command: 'codesign',
      args: [
        '--force',
        '--deep',
        '--options',
        'runtime',
        '--timestamp',
        '--sign',
        identity,
        ...(await fileExists(entitlementsPath) ? ['--entitlements', entitlementsPath] : []),
        appPath,
      ],
    },
    {
      id: 'verify_codesign',
      command: 'codesign',
      args: ['--verify', '--deep', '--strict', '--verbose=2', appPath],
    },
    {
      id: 'zip_for_notary',
      command: 'ditto',
      args: ['-c', '-k', '--norsrc', '--keepParent', path.basename(appPath), notaryZipPath],
      cwd: appDir,
    },
    {
      id: 'notary_submit',
      command: 'xcrun',
      args: [
        'notarytool',
        'submit',
        notaryZipPath,
        '--keychain-profile',
        notaryProfile,
        '--wait',
        '--output-format',
        'json',
      ],
      parseJson: true,
    },
    {
      id: 'staple_app',
      command: 'xcrun',
      args: ['stapler', 'staple', appPath],
    },
    {
      id: 'validate_staple',
      command: 'xcrun',
      args: ['stapler', 'validate', appPath],
    },
    {
      id: 'gatekeeper_assess',
      command: 'spctl',
      args: ['-a', '-vv', '--type', 'execute', appPath],
    },
    {
      id: 'rebuild_distribution_zip',
      command: 'ditto',
      args: ['-c', '-k', '--norsrc', '--keepParent', outputName, zipPath],
      cwd: outputParentDir,
    },
  ];

  if (options.dryRun) {
    return {
      ok: true,
      dryRun: true,
      appPath,
      zipPath,
      manifestPath,
      checksumPath,
      notaryZipPath,
      identity,
      notary: {
        skipped: true,
        status: 'dry-run',
        submissionId: '',
        summary: 'Dry run only. No codesigning, notarization, stapling, zipping, or manifest mutation was performed.',
      },
      preflight,
      commercialBlockers: manifest.commercialBlockers || [],
      commands: plannedSteps.map(step => ({
        id: step.id,
        command: step.command,
        args: redactArgs(step.args || []),
        cwd: step.cwd || projectRoot,
      })),
    };
  }

  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'codesign_native_host_approval'));
  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'codesign_native_mac_speech'));
  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'codesign_app'));
  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'verify_codesign'));
  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'zip_for_notary'));

  const notaryResult = await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'notary_submit'));
  const notary = normalizeNotaryResult(notaryResult.stdoutJson || {}, notaryResult.stdout || '');
  if (!notary.accepted) {
    throw new Error(`Apple notarization did not return Accepted status: ${notary.summary}`);
  }

  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'staple_app'));
  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'validate_staple'));
  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'gatekeeper_assess'));
  await runStep(runner, commandLog, plannedSteps.find(step => step.id === 'rebuild_distribution_zip'));

  const updatedManifest = await updateManifestAfterSigning({
    manifest,
    manifestPath,
    checksumPath,
    zipPath,
    appPath,
    identity,
    entitlementsPath: await fileExists(entitlementsPath) ? entitlementsPath : '',
    notary,
  });

  if (!options.keepNotaryZip) {
    await fs.rm(notaryZipPath, { force: true }).catch(() => {});
  }

  return {
    ok: true,
    appPath,
    zipPath,
    manifestPath,
    checksumPath,
    notaryZipPath: options.keepNotaryZip ? notaryZipPath : '',
    identity,
    notary,
    zipSha256: updatedManifest.zip.sha256,
    commercialBlockers: updatedManifest.commercialBlockers || [],
    commands: commandLog,
  };
}

async function updateManifestAfterSigning({
  manifest,
  manifestPath,
  checksumPath,
  zipPath,
  appPath,
  identity,
  entitlementsPath,
  notary,
}) {
  const [zipSha256, zipStats, appStats] = await Promise.all([
    fileSha256(zipPath),
    fs.stat(zipPath),
    fs.stat(appPath),
  ]);
  const commercialBlockers = Array.isArray(manifest.commercialBlockers)
    ? manifest.commercialBlockers.filter(blocker => !/signing|notarization/i.test(blocker))
    : [];
  const updatedManifest = {
    ...manifest,
    generatedAt: new Date().toISOString(),
    zip: {
      ...(manifest.zip || {}),
      fileName: path.basename(zipPath),
      relativePath: path.relative(projectRoot, zipPath).split(path.sep).join('/'),
      sizeBytes: zipStats.size,
      sha256: zipSha256,
    },
    app: {
      ...(manifest.app || {}),
      bundleName: path.basename(appPath),
      relativePath: path.relative(projectRoot, appPath).split(path.sep).join('/'),
      modifiedAt: appStats.mtime?.toISOString?.() || '',
    },
    signing: {
      status: 'developer-id-notarized',
      identity,
      hardenedRuntime: true,
      timestamp: true,
      entitlements: entitlementsPath ? path.relative(projectRoot, entitlementsPath).split(path.sep).join('/') : '',
      notaryStatus: notary.status,
      notarySubmissionId: notary.submissionId,
      stapled: true,
      gatekeeperAccepted: true,
      signedAt: new Date().toISOString(),
    },
    commercialBlockers,
  };
  await fs.writeFile(manifestPath, `${JSON.stringify(updatedManifest, null, 2)}${os.EOL}`, 'utf8');
  await fs.writeFile(checksumPath, `${zipSha256}  ${path.basename(zipPath)}${os.EOL}`, 'utf8');
  return updatedManifest;
}

async function buildSigningPreflight({ appPath, appExists, identity, notaryProfile, runner }) {
  const [identityResult, notarytoolResult] = await Promise.all([
    runner({
      id: 'find_identity',
      command: 'security',
      args: ['find-identity', '-v', '-p', 'codesigning'],
    }).catch(error => commandResultFromError(error)),
    runner({
      id: 'notarytool_version',
      command: 'xcrun',
      args: ['notarytool', '--version'],
    }).catch(error => commandResultFromError(error)),
  ]);
  const identityText = `${identityResult.stdout || ''}${os.EOL}${identityResult.stderr || ''}`;
  const identities = parseCodeSigningIdentities(identityText);
  const developerIdIdentities = identities.filter(item => /Developer ID Application/i.test(item.name));
  const appleDevelopmentIdentities = identities.filter(item => /Apple Development/i.test(item.name));
  const requestedIdentity = String(identity || '').trim();
  const requestedIdentityIsDeveloperId = requestedIdentity ? /Developer ID Application/i.test(requestedIdentity) : false;
  const requestedIdentityAvailable = requestedIdentity
    ? developerIdIdentities.some(item => item.name === requestedIdentity)
    : false;
  const developerIdAvailable = requestedIdentity
    ? requestedIdentityIsDeveloperId && requestedIdentityAvailable
    : developerIdIdentities.length > 0;
  const notarytoolAvailable = Boolean(notarytoolResult.ok);
  const notaryProfileConfigured = Boolean(String(notaryProfile || '').trim());
  const issues = [];

  if (!appExists) {
    issues.push(`Packaged app was not found at ${appPath}. Run npm run package:alpha:mac first.`);
  }
  if (!developerIdAvailable) {
    issues.push('Developer ID Application identity is not available in the current keychain.');
  }
  if (!developerIdIdentities.length && appleDevelopmentIdentities.length) {
    issues.push('Only Apple Development identities are available; paid beta requires a Developer ID Application identity.');
  }
  if (requestedIdentity && !requestedIdentityIsDeveloperId) {
    issues.push('Requested signing identity is not a Developer ID Application identity.');
  }
  if (requestedIdentityIsDeveloperId && !requestedIdentityAvailable) {
    issues.push('Requested Developer ID Application identity was not found in the current keychain.');
  }
  if (!notarytoolAvailable) {
    issues.push('Apple notarytool is not available from xcrun.');
  }
  if (!notaryProfileConfigured) {
    issues.push('Notarytool keychain profile is not configured. Pass --notary-profile=PROFILE or set JASPER_NOTARYTOOL_PROFILE.');
  }

  return {
    ready: issues.length === 0,
    appPath,
    appExists,
    platform: process.platform,
    developerIdApplicationIdentityCount: developerIdIdentities.length,
    appleDevelopmentIdentityCount: appleDevelopmentIdentities.length,
    requestedIdentityProvided: Boolean(requestedIdentity),
    requestedIdentityIsDeveloperId,
    requestedIdentityAvailable,
    notarytoolAvailable,
    notarytoolVersion: String(notarytoolResult.stdout || notarytoolResult.stderr || '').trim(),
    notaryProfileConfigured,
    issueCount: issues.length,
    issues,
    summary: issues.length
      ? `Signing/notarization preflight found ${issues.length} issue(s).`
      : 'Developer ID signing and notarization prerequisites are available.',
  };
}

function parseCodeSigningIdentities(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(line => {
      const match = line.match(/^\s*\d+\)\s+([A-Fa-f0-9]+)\s+"([^"]+)"/);
      return match ? { hash: match[1], name: match[2] } : null;
    })
    .filter(Boolean);
}

function commandResultFromError(error) {
  return {
    ok: false,
    stdout: error.stdout || '',
    stderr: error.stderr || error.message || '',
  };
}

async function firstDeveloperIdIdentity(runner) {
  const result = await runner({
    id: 'find_identity',
    command: 'security',
    args: ['find-identity', '-v', '-p', 'codesigning'],
  }).catch(() => ({ stdout: '' }));
  return String(result.stdout || '')
    .split(/\r?\n/)
    .map(line => line.match(/"([^"]*Developer ID Application[^"]*)"/i)?.[1] || '')
    .find(Boolean) || '';
}

async function runStep(runner, commandLog, step) {
  const result = await runner(step);
  commandLog.push({
    id: step.id,
    command: step.command,
    args: redactArgs(step.args || []),
    cwd: step.cwd || projectRoot,
  });
  return result || {};
}

function normalizeNotaryResult(json, stdout) {
  const status = String(json.status || '').trim();
  const accepted = /^accepted$/i.test(status);
  const submissionId = String(json.id || json.submissionId || '').trim();
  return {
    skipped: false,
    accepted,
    status: status || 'unknown',
    submissionId,
    summary: status
      ? `Apple notarytool returned ${status}${submissionId ? ` for ${submissionId}` : ''}.`
      : `Apple notarytool returned unrecognized output: ${String(stdout || '').slice(0, 500)}`,
  };
}

function redactArgs(args) {
  return args.map((arg, index) => {
    const previous = args[index - 1] || '';
    if (previous.startsWith('--') && /profile|password|key/i.test(previous)) return '[redacted]';
    return arg;
  });
}

async function fileExists(filePath) {
  if (!filePath) return false;
  return Boolean(await fs.stat(filePath).catch(() => null));
}

async function readJson(filePath, label) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`Could not read ${label} at ${filePath}: ${error.message}`);
  }
}

async function fileSha256(filePath) {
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
      cwd: step.cwd || projectRoot,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr.on('data', chunk => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) {
        const trimmedStdout = stdout.trim();
        let stdoutJson;
        if (step.parseJson && trimmedStdout) {
          try {
            stdoutJson = JSON.parse(trimmedStdout);
          } catch (error) {
            reject(Object.assign(new Error(`${step.command} returned invalid JSON: ${error.message}`), {
              stdout: trimmedStdout,
              stderr: stderr.trim(),
              code,
            }));
            return;
          }
        }
        resolve({
          ok: true,
          stdout: trimmedStdout,
          stderr: stderr.trim(),
          stdoutJson,
        });
      } else {
        reject(Object.assign(new Error(`${step.command} ${(step.args || []).join(' ')} exited with code ${code}`), {
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          code,
        }));
      }
    });
  });
}

async function main() {
  const options = parseSignNotarizeArgs(process.argv.slice(2));
  const result = await signNotarizeAlphaMac(options);
  console.log(JSON.stringify({
    ok: result.ok,
    appPath: result.appPath,
    zipPath: result.zipPath,
    manifestPath: result.manifestPath,
    checksumPath: result.checksumPath,
    zipSha256: result.zipSha256,
    notary: result.notary,
    preflight: result.preflight,
    commercialBlockers: result.commercialBlockers,
    commands: result.commands,
  }, null, 2));
  if (result.preflightOnly && !result.preflight?.ready && !options.allowNotReady) {
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
