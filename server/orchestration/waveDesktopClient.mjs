import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { redact } from '../security/logRedact.mjs';
import { withEnvKeys } from '../security/subprocessEnv.mjs';

import { guardExecution } from '../security/executionContext.mjs';
const execFileAsync = guardExecution(promisify(execFile));

const DEFAULT_WAVE_APP_NAME = 'Wave';
const WAVE_APP_DETAILS = {
  'Wave AI Desktop': { bundleId: 'com.ma.waveapp.desktop', urlSchemes: ['wavedesktop'], userActivityTypes: [], quickActions: [] },
  Wave: { bundleId: 'com.ma.waveapp', urlSchemes: ['wave-app'], userActivityTypes: ['com.ma.waveapp.startRecording'], quickActions: ['Start Recording'] },
};
const UNKNOWN_APP_DETAILS = { bundleId: '', urlSchemes: [], userActivityTypes: [], quickActions: [] };
const DEFAULT_WAVE_SHORTCUT = 'JASPER Start Wave Recording';
const DEFAULT_CLI_BIN = 'wave';
const DEFAULT_TIMEOUT_MS = 15_000;
const WAVE_CLI_DOCS_URL = 'https://api.wave.co/cli';

function cleanString(value) {
  return String(value || '').trim();
}

function appSearchPaths(env = process.env) {
  const configuredPath = cleanString(env.WAVE_APP_PATH).replace(/\/+$/, '');
  return [
    path.extname(configuredPath).toLowerCase() === '.app' ? path.resolve(configuredPath) : '',
    '/Applications/Wave AI Desktop.app',
    path.join(os.homedir(), 'Applications', 'Wave AI Desktop.app'),
    '/Applications/Wave.app',
    path.join(os.homedir(), 'Applications', 'Wave.app'),
  ].filter(Boolean);
}

async function canAccess(candidate, access = fs.access) {
  try {
    await access(candidate);
    return true;
  } catch {
    return false;
  }
}

function executableCandidates(bin, env = process.env) {
  if (!bin) return [];
  if (bin.includes('/')) return [bin];
  return String(env.PATH || '')
    .split(path.delimiter)
    .filter(Boolean)
    .map(dir => path.join(dir, bin));
}

async function resolveExecutable(bin, env = process.env, access = fs.access) {
  for (const candidate of executableCandidates(bin, env)) {
    if (await canAccess(candidate, access)) return candidate;
  }
  return '';
}

function parseArgv(raw) {
  const value = cleanString(raw);
  if (!value) return { ok: true, args: [] };

  if (value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      if (!Array.isArray(parsed) || parsed.some(item => typeof item !== 'string')) {
        return { ok: false, args: [], message: 'WAVE_CLI_START_RECORDING_ARGS must be a JSON string array or shell-like argument string.' };
      }
      return { ok: true, args: parsed };
    } catch (error) {
      return { ok: false, args: [], message: `WAVE_CLI_START_RECORDING_ARGS is invalid JSON: ${safeErrorMessage(error)}` };
    }
  }

  const args = [];
  const pattern = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|[^\s]+/g;
  for (const match of value.matchAll(pattern)) {
    args.push((match[1] || match[2] || match[0]).replace(/\\(["'\\])/g, '$1'));
  }
  return { ok: true, args };
}

function normalizeStartUrl(rawUrl) {
  const value = cleanString(rawUrl);
  if (!value) return { configured: false, valid: false, url: '' };

  try {
    const parsed = new URL(value);
    const scheme = parsed.protocol.replace(/:$/, '').toLowerCase();
    const allowed = ['wave-app', 'https'];
    if (!allowed.includes(scheme)) {
      return {
        configured: true,
        valid: false,
        url: '',
        message: 'WAVE_START_RECORDING_URL must use wave-app:// or https://.',
      };
    }
    return { configured: true, valid: true, url: parsed.toString() };
  } catch {
    return {
      configured: true,
      valid: false,
      url: '',
      message: 'WAVE_START_RECORDING_URL is not a valid URL.',
    };
  }
}

function safeErrorMessage(error) {
  return redact(error instanceof Error ? error.message : String(error));
}

export async function detectWaveApp(env = process.env, access = fs.access) {
  for (const candidate of appSearchPaths(env)) {
    if (await canAccess(candidate, access)) {
      const name = path.basename(candidate, path.extname(candidate));
      const details = Object.hasOwn(WAVE_APP_DETAILS, name) ? WAVE_APP_DETAILS[name] : UNKNOWN_APP_DETAILS;
      return {
        installed: true,
        name,
        path: candidate,
        ...details,
      };
    }
  }

  return {
    installed: false,
    name: DEFAULT_WAVE_APP_NAME,
    path: '',
    ...UNKNOWN_APP_DETAILS,
  };
}

async function openWaveDesktopApp(app, execFilePromise = execFileAsync, timeout = DEFAULT_TIMEOUT_MS) {
  await execFilePromise('open', ['-a', app.path], { timeout });
  return { ok: true, message: `Opened ${app.name}.`, app };
}

export async function openWaveAppByName(requested, { env = process.env, access = fs.access, execFilePromise = execFileAsync } = {}) {
  if (!/^(?:the\s+)?wave(?:\s+ai)?(?:\s+desktop)?(?:[.\s]+app)?$/i.test(cleanString(requested))) return null;
  const app = await detectWaveApp(env, access);
  return app.installed ? openWaveDesktopApp(app, execFilePromise) : null;
}

async function detectWaveCli(env = process.env, access = fs.access) {
  const configuredBin = cleanString(env.WAVE_CLI_BIN) || DEFAULT_CLI_BIN;
  const resolved = await resolveExecutable(configuredBin, env, access);
  return {
    installed: Boolean(resolved),
    bin: configuredBin,
    path: resolved,
    docsUrl: WAVE_CLI_DOCS_URL,
    packageName: '@waveai/cli',
    supportsJson: true,
  };
}

function startConfig(env = process.env) {
  const cliArgs = parseArgv(env.WAVE_CLI_START_RECORDING_ARGS);
  const shortcutName = cleanString(env.WAVE_START_RECORDING_SHORTCUT) || DEFAULT_WAVE_SHORTCUT;
  const deepLink = normalizeStartUrl(env.WAVE_START_RECORDING_URL);
  return {
    cliStart: {
      configured: Boolean(cleanString(env.WAVE_CLI_START_RECORDING_ARGS)),
      args: cliArgs.args,
      valid: cliArgs.ok,
      message: cliArgs.message || '',
    },
    shortcut: {
      configured: Boolean(cleanString(env.WAVE_START_RECORDING_SHORTCUT)),
      name: shortcutName,
      requiredPrefix: 'JASPER',
      startsRecordingAssumed: env.WAVE_SHORTCUT_STARTS_RECORDING === '1',
    },
    deepLink,
    timeoutMs: Number(env.WAVE_DESKTOP_TIMEOUT_MS || DEFAULT_TIMEOUT_MS),
  };
}

export async function getWaveDesktopStatus({ env = process.env, access = fs.access } = {}) {
  const [app, cli] = await Promise.all([
    detectWaveApp(env, access),
    detectWaveCli(env, access),
  ]);
  const config = startConfig(env);
  const warnings = [];

  if (config.cliStart.configured && !config.cliStart.valid) warnings.push(config.cliStart.message);
  if (config.cliStart.configured && !cli.installed) warnings.push('WAVE_CLI_START_RECORDING_ARGS is configured, but the wave CLI was not found on PATH.');
  if (config.deepLink.configured && !config.deepLink.valid) warnings.push(config.deepLink.message);

  const startStrategies = [];
  if (config.cliStart.configured && config.cliStart.valid) startStrategies.push('cli');
  if (config.shortcut.configured) startStrategies.push('shortcut');
  if (config.deepLink.configured && config.deepLink.valid) startStrategies.push('deep_link');
  if (app.installed) startStrategies.push('open_app_manual_start');

  return {
    mode: 'desktop',
    ready: app.installed || cli.installed || startStrategies.length > 0,
    app,
    cli,
    cliStart: config.cliStart,
    shortcut: config.shortcut,
    deepLink: config.deepLink,
    timeoutMs: config.timeoutMs,
    startStrategies,
    warnings,
    note: 'Wave API, MCP, and documented CLI commands do not expose a confirmed start-recording endpoint. Jasper can use a configured CLI command, configured JASPER Shortcut, configured Wave deep link, or open the Wave app for manual start.',
  };
}

function cliEnv(env = process.env) {
  return withEnvKeys(['WAVE_API_KEY', 'WAVE_API_TOKEN'], {
    WAVE_API_KEY: env.WAVE_API_KEY || env.WAVE_API_TOKEN || '',
  }, env);
}

function dryRunResponse(method, status, extra = {}) {
  return {
    ok: true,
    dryRun: true,
    message: `Wave recording launch dry run. Would use ${method}.`,
    startMethod: method,
    recordingStarted: false,
    recordingStartVerified: false,
    waveDesktop: status,
    ...extra,
  };
}

function shortcutsRunUrl(name) {
  const query = new URLSearchParams({ name });
  return `shortcuts://run-shortcut?${query.toString()}`;
}

function shortcutLaunchResult({ method, status, warnings, env = process.env }) {
  const assumesRecording = env.WAVE_SHORTCUT_STARTS_RECORDING === '1';
  return {
    ok: true,
    message: assumesRecording
      ? `Ran ${status.shortcut.name} to launch Wave recording.`
      : `Ran ${status.shortcut.name}. This shortcut opens Wave; start recording in Wave if it did not start automatically.`,
    startMethod: method,
    recordingStarted: assumesRecording,
    recordingStartVerified: false,
    requiresManualStart: !assumesRecording,
    warnings,
    waveDesktop: status,
  };
}

export async function waveDesktopStatus(options = {}) {
  return {
    ok: true,
    message: 'Wave desktop status checked.',
    waveDesktop: await getWaveDesktopStatus(options),
  };
}

export async function waveStartRecording(args = {}, {
  env = process.env,
  access = fs.access,
  execFilePromise = execFileAsync,
} = {}) {
  const status = await getWaveDesktopStatus({ env, access });
  const dryRun = args.dryRun === true || env.JASPER_WAVE_DESKTOP_DRY_RUN === '1';
  const warnings = [...(status.warnings || [])];
  const timeout = Number.isFinite(status.timeoutMs) ? status.timeoutMs : DEFAULT_TIMEOUT_MS;

  if (status.cliStart.configured && status.cliStart.valid) {
    if (!status.cli.installed) {
      warnings.push('The configured Wave CLI start command could not run because the wave CLI is not installed.');
    } else {
      if (dryRun) return dryRunResponse('cli', status, { command: status.cli.bin, args: status.cliStart.args });
      try {
        await execFilePromise(status.cli.path || status.cli.bin, status.cliStart.args, {
          timeout,
          env: cliEnv(env),
        });
        return {
          ok: true,
          message: 'Wave recording launch command ran through the Wave CLI.',
          startMethod: 'cli',
          recordingStarted: true,
          recordingStartVerified: false,
          warnings,
          waveDesktop: status,
        };
      } catch (error) {
        warnings.push(`Wave CLI start command failed: ${safeErrorMessage(error)}`);
      }
    }
  }

  if (status.shortcut.configured) {
    if (!status.shortcut.name.toLowerCase().startsWith('jasper')) {
      warnings.push('WAVE_START_RECORDING_SHORTCUT must start with JASPER.');
    } else {
      if (dryRun) return dryRunResponse('shortcut', status, { shortcutName: status.shortcut.name });
      try {
        await execFilePromise('shortcuts', ['run', status.shortcut.name], { timeout });
        return shortcutLaunchResult({ method: 'shortcut', status, warnings, env });
      } catch (error) {
        warnings.push(`Wave recording Shortcut failed: ${safeErrorMessage(error)}. Make sure the Shortcut exists and the Shortcuts app can run it.`);
        try {
          const url = shortcutsRunUrl(status.shortcut.name);
          await execFilePromise('open', [url], { timeout });
          warnings.push('Used the Shortcuts URL fallback because the shortcuts CLI helper failed.');
          return shortcutLaunchResult({ method: 'shortcut_url', status, warnings, env });
        } catch (urlError) {
          warnings.push(`Wave recording Shortcuts URL fallback failed: ${safeErrorMessage(urlError)}`);
        }
      }
    }
  }

  if (status.deepLink.configured && status.deepLink.valid) {
    if (dryRun) return dryRunResponse('deep_link', status, { url: status.deepLink.url });
    try {
      await execFilePromise('open', [status.deepLink.url], { timeout });
      return {
        ok: true,
        message: 'Opened the configured Wave recording link.',
        startMethod: 'deep_link',
        recordingStarted: true,
        recordingStartVerified: false,
        warnings,
        waveDesktop: status,
      };
    } catch (error) {
      warnings.push(`Wave recording link failed: ${safeErrorMessage(error)}`);
    }
  }

  if (status.app.installed) {
    if (dryRun) return dryRunResponse('open_app_manual_start', status, { appPath: status.app.path });
    try {
      await openWaveDesktopApp(status.app, execFilePromise, timeout);
      return {
        ok: true,
        message: 'Opened Wave. Automatic start recording is not configured, so start recording in the Wave window if it did not start automatically.',
        startMethod: 'open_app_manual_start',
        recordingStarted: false,
        recordingStartVerified: false,
        requiresManualStart: true,
        warnings,
        waveDesktop: status,
      };
    } catch (error) {
      warnings.push(`Opening Wave failed: ${safeErrorMessage(error)}`);
    }
  }

  return {
    ok: false,
    message: 'Wave recording could not be launched. Install Wave, or configure WAVE_CLI_START_RECORDING_ARGS, WAVE_START_RECORDING_SHORTCUT, or WAVE_START_RECORDING_URL.',
    recordingStarted: false,
    recordingStartVerified: false,
    requiresManualStart: true,
    warnings,
    waveDesktop: status,
  };
}
