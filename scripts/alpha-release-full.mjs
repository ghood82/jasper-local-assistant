import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

export function parseAlphaReleaseFullArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));

  return {
    releaseBranch: values.get('--release-branch') || 'main',
    cleanInstallChecklistPath: values.get('--clean-install-checklist') || '',
    skipBuild: flags.has('--skip-build'),
    skipPackage: flags.has('--skip-package'),
    skipDmg: flags.has('--skip-dmg'),
    includePkgCandidate: flags.has('--include-pkg-candidate'),
    skipAudit: flags.has('--skip-audit'),
    skipSigningPreflight: flags.has('--skip-signing-preflight'),
  };
}

export function buildAlphaReleaseFullCommands(options = {}) {
  const commands = [];

  if (!options.skipPackage) {
    commands.push({
      id: 'package',
      label: 'Build direct-download alpha package',
      command: 'npm',
      args: [
        'run',
        'package:alpha:mac',
        ...(options.skipBuild ? ['--', '--skip-build'] : []),
      ],
    });
  }

  if (!options.skipDmg) {
    commands.push({
      id: 'dmg',
      label: 'Build direct-download alpha DMG',
      command: 'npm',
      args: ['run', 'release:alpha:mac:dmg'],
    });
  }

  if (options.includePkgCandidate) {
    commands.push({
      id: 'pkg',
      label: 'Build unverified installer PKG candidate (separate native acceptance required)',
      command: 'npm',
      args: ['run', 'release:alpha:mac:pkg'],
    });
  }

  commands.push({
    id: 'smoke',
    label: 'Smoke test packaged app with isolated profile',
    command: 'npm',
    args: ['run', 'smoke:alpha:mac'],
  });

  commands.push({
    id: 'share-gate',
    label: 'Verify artifact source is clean and share-ready',
    command: 'node',
    args: [
      'scripts/alpha-package-smoke.mjs',
      '--require-clean-source',
      `--release-branch=${options.releaseBranch || 'main'}`,
    ],
  });

  commands.push({
    id: 'evidence',
    label: 'Generate alpha release evidence packet',
    command: 'node',
    args: [
      'scripts/alpha-release-evidence.mjs',
      `--release-branch=${options.releaseBranch || 'main'}`,
      ...(options.cleanInstallChecklistPath ? [`--clean-install-checklist=${options.cleanInstallChecklistPath}`] : []),
      ...(options.skipSigningPreflight ? ['--skip-signing-preflight'] : []),
    ],
  });

  if (!options.skipAudit) {
    commands.push({
      id: 'audit',
      label: 'Run runtime dependency audit',
      command: 'npm',
      args: ['run', 'release:audit'],
    });
  }

  return commands;
}

export async function runAlphaReleaseFull(options = {}, runner = runCommand) {
  const commands = buildAlphaReleaseFullCommands(options);
  const results = [];
  const startedAt = Date.now();

  for (const step of commands) {
    const stepStartedAt = Date.now();
    console.log(`${os.EOL}==> ${step.label}`);
    await runner(step);
    results.push({
      id: step.id,
      label: step.label,
      command: [step.command, ...step.args].join(' '),
      elapsedMs: Date.now() - stepStartedAt,
    });
  }

  return {
    ok: true,
    releaseBranch: options.releaseBranch || 'main',
    cleanInstallChecklistPath: options.cleanInstallChecklistPath || '',
    steps: results,
    elapsedMs: Date.now() - startedAt,
  };
}

async function runCommand(step) {
  return new Promise((resolve, reject) => {
    const child = spawn(step.command, step.args, {
      cwd: projectRoot,
      env: process.env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', code => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${step.command} ${step.args.join(' ')} exited with code ${code}`));
    });
  });
}

async function main() {
  const options = parseAlphaReleaseFullArgs(process.argv.slice(2));
  const result = await runAlphaReleaseFull(options);
  console.log(`${os.EOL}${JSON.stringify(result, null, 2)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
