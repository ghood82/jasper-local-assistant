import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

export function parseCommercialReleasePacketArgs(argv = []) {
  const flags = new Set(argv);
  const values = new Map(argv
    .filter(arg => arg.startsWith('--') && arg.includes('='))
    .map(arg => {
      const [key, ...value] = arg.split('=');
      return [key, value.join('=')];
    }));
  return {
    arch: values.get('--arch') || (process.arch === 'arm64' ? 'arm64' : 'x64'),
    releaseBranch: values.get('--release-branch') || 'main',
    cleanInstallChecklistPath: values.get('--clean-install-checklist') || '',
    hostBaseUrl: values.get('--host-base-url') || '',
    hostAllowHttp: flags.has('--host-allow-http'),
    hostSkipArtifactHash: flags.has('--host-skip-artifact-hash'),
    requireReady: flags.has('--require-ready'),
    writeManifest: flags.has('--write-manifest'),
  };
}

export function buildCommercialReleasePacketCommands(options = {}) {
  const arch = options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64');
  const releaseBranch = options.releaseBranch || 'main';
  const allowNotReady = options.requireReady !== true;

  const commands = [
    {
      id: 'google_oauth_readiness',
      label: 'Generate Google OAuth production readiness report',
      command: 'node',
      args: [
        'scripts/google-oauth-production-readiness.mjs',
        ...(allowNotReady ? ['--allow-not-ready'] : []),
      ],
    },
    {
      id: 'third_party_readiness',
      label: 'Generate third-party commercial readiness report',
      command: 'node',
      args: [
        'scripts/third-party-commercial-readiness.mjs',
        ...(allowNotReady ? ['--allow-not-ready'] : []),
      ],
    },
    {
      id: 'package_alpha',
      label: 'Build direct-download alpha package',
      command: 'npm',
      args: ['run', 'package:alpha:mac', '--', `--arch=${arch}`],
    },
    {
      id: 'alpha_dmg',
      label: 'Generate direct-download DMG artifact',
      command: 'npm',
      args: ['run', 'release:alpha:mac:dmg', '--', `--arch=${arch}`],
    },
    {
      id: 'alpha_evidence',
      label: 'Refresh alpha release evidence after DMG generation',
      command: 'node',
      args: [
        'scripts/alpha-release-evidence.mjs',
        `--arch=${arch}`,
        `--release-branch=${releaseBranch}`,
        ...(options.cleanInstallChecklistPath ? [`--clean-install-checklist=${options.cleanInstallChecklistPath}`] : []),
      ],
    },
    {
      id: 'commercial_blockers_sync',
      label: options.writeManifest
        ? 'Sync release manifest commercial blockers'
        : 'Dry-run release manifest commercial blocker sync',
      command: 'node',
      args: [
        'scripts/commercial-blockers-sync.mjs',
        `--arch=${arch}`,
        ...(options.writeManifest ? [] : ['--dry-run']),
        ...(allowNotReady ? ['--allow-not-ready'] : []),
      ],
    },
  ];

  if (options.hostBaseUrl) {
    commands.push(
      ...directDownloadCommands({ arch, staging: true }),
      hostPreflightCommand({ options, allowNotReady }),
      ...readinessAndHandoffCommands({ arch, releaseBranch, allowNotReady, requireReady: options.requireReady === true, afterHostedPreflight: true }),
      ...directDownloadCommands({ arch, staging: false, refresh: true }),
    );
  } else {
    commands.push(
      ...directDownloadCommands({ arch, staging: true }),
      missingHostPreflightCommand({ allowNotReady }),
      ...readinessAndHandoffCommands({ arch, releaseBranch, allowNotReady, requireReady: options.requireReady === true }),
      ...directDownloadCommands({ arch }),
    );
  }

  return commands;
}

function readinessAndHandoffCommands({ arch, releaseBranch, allowNotReady, requireReady, afterHostedPreflight = false }) {
  return [
    {
      id: 'paid_beta_report',
      label: afterHostedPreflight
        ? 'Generate paid-beta readiness report after hosted preflight'
        : 'Generate paid-beta readiness report',
      command: 'node',
      args: [
        'scripts/paid-beta-readiness.mjs',
        `--arch=${arch}`,
        `--release-branch=${releaseBranch}`,
        ...(allowNotReady ? ['--allow-not-ready'] : []),
      ],
    },
    {
      id: 'owner_actions_packet',
      label: 'Generate commercial owner-action packet',
      command: 'npm',
      args: ['run', 'release:owner-actions:packet', '--', `--arch=${arch}`],
    },
    {
      id: 'commercial_evidence_kit',
      label: 'Generate commercial evidence kit',
      command: 'npm',
      args: ['run', 'release:commercial-evidence:kit', '--', `--arch=${arch}`],
    },
    {
      id: 'clean_install_tester_packet',
      label: 'Generate clean-install tester packet',
      command: 'npm',
      args: ['run', 'release:clean-install:packet', '--', `--arch=${arch}`],
    },
    {
      id: 'clean_install_tester_archive',
      label: 'Generate clean-install tester archive',
      command: 'npm',
      args: ['run', 'release:clean-install:archive'],
    },
    {
      id: 'commercial_handoff_bundle',
      label: 'Generate commercial handoff folder',
      command: 'npm',
      args: ['run', 'release:commercial-handoff:bundle', '--', `--arch=${arch}`],
    },
    {
      id: 'commercial_handoff_archive',
      label: 'Generate commercial handoff archive',
      command: 'npm',
      args: [
        'run',
        'release:commercial-handoff:archive',
        ...(requireReady ? ['--', '--require-ready'] : []),
      ],
    },
  ];
}

function directDownloadCommands({ arch, staging = false, refresh = false }) {
  const commands = [
    {
      id: staging ? 'direct_download_page_staging' : 'direct_download_page',
      label: staging
        ? 'Generate direct-download page for hosted preflight'
        : refresh
          ? 'Refresh direct-download page after final paid-beta evidence'
          : 'Generate direct-download page',
      command: 'npm',
      args: ['run', 'release:direct-download:page', '--', `--arch=${arch}`],
    },
    {
      id: staging ? 'direct_download_site_bundle_staging' : 'direct_download_site_bundle',
      label: staging
        ? 'Generate host-ready direct-download site bundle for hosted preflight'
        : refresh
          ? 'Refresh host-ready direct-download site bundle after final paid-beta evidence'
          : 'Generate host-ready direct-download site bundle',
      command: 'npm',
      args: ['run', 'release:direct-download:site', '--', `--arch=${arch}`],
    },
  ];
  if (!staging) {
    commands.push({
      id: 'direct_download_site_archive',
      label: refresh
        ? 'Archive refreshed host-ready direct-download site bundle'
        : 'Archive host-ready direct-download site bundle',
      command: 'npm',
      args: ['run', 'release:direct-download:site-archive'],
    }, {
      id: 'direct_download_site_archive_preflight',
      label: refresh
        ? 'Preflight refreshed direct-download site archive locally'
        : 'Preflight direct-download site archive locally',
      command: 'npm',
      args: ['run', 'release:direct-download:site-archive-check'],
    });
  }
  return commands;
}

function hostPreflightCommand({ options, allowNotReady }) {
  return {
    id: 'direct_download_host_preflight',
    label: 'Verify hosted direct-download page',
    command: 'npm',
    args: [
      'run',
      'release:direct-download:host-check',
      '--',
      `--base-url=${options.hostBaseUrl}`,
      ...(options.hostAllowHttp ? ['--allow-http'] : []),
      ...(options.hostSkipArtifactHash ? ['--skip-artifact-hash'] : []),
      ...(allowNotReady ? ['--allow-not-ready'] : []),
    ],
  };
}

function missingHostPreflightCommand({ allowNotReady }) {
  return {
    id: 'direct_download_host_preflight_missing_url',
    label: 'Refresh hosted direct-download preflight without hosted URL',
    command: 'npm',
    args: [
      'run',
      'release:direct-download:host-check',
      '--',
      ...(allowNotReady ? ['--allow-not-ready'] : []),
    ],
  };
}

export async function runCommercialReleasePacket(options = {}, runner = runCommand) {
  const commands = buildCommercialReleasePacketCommands(options);
  const startedAt = Date.now();
  const steps = [];

  for (const step of commands) {
    const stepStartedAt = Date.now();
    console.log(`${os.EOL}==> ${step.label}`);
    await runner(step);
    steps.push({
      id: step.id,
      label: step.label,
      command: [step.command, ...step.args].join(' '),
      elapsedMs: Date.now() - stepStartedAt,
    });
  }

  return {
    ok: true,
    arch: options.arch || (process.arch === 'arm64' ? 'arm64' : 'x64'),
    releaseBranch: options.releaseBranch || 'main',
    cleanInstallChecklistPath: options.cleanInstallChecklistPath || '',
    hostBaseUrl: options.hostBaseUrl || '',
    requireReady: options.requireReady === true,
    writeManifest: options.writeManifest === true,
    steps,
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
  const options = parseCommercialReleasePacketArgs(process.argv.slice(2));
  const result = await runCommercialReleasePacket(options);
  console.log(`${os.EOL}${JSON.stringify(result, null, 2)}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
