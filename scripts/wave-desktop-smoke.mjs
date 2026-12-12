import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

const {
  getWaveDesktopStatus,
  openWaveAppByName,
  waveStartRecording,
} = await import('../server/orchestration/waveDesktopClient.mjs');

function notFound(candidate) {
  const error = new Error(`ENOENT: ${candidate}`);
  error.code = 'ENOENT';
  throw error;
}

const appOnlyAccess = async candidate => {
  if (candidate === '/tmp/Wave.app') return;
  notFound(candidate);
};

const appStatus = await getWaveDesktopStatus({
  env: {
    PATH: '/tmp/bin',
    WAVE_APP_PATH: '/tmp/Wave.app',
  },
  access: appOnlyAccess,
});

assert.equal(appStatus.app.installed, true, 'Wave app should be detected from WAVE_APP_PATH.');
assert.equal(appStatus.cli.installed, false, 'Wave CLI should not be detected when missing from PATH.');
assert(appStatus.startStrategies.includes('open_app_manual_start'), 'Wave app fallback should be available.');

const dryRun = await waveStartRecording({ dryRun: true }, {
  env: {
    PATH: '/tmp/bin',
    WAVE_APP_PATH: '/tmp/Wave.app',
  },
  access: appOnlyAccess,
  execFilePromise: async () => {
    throw new Error('dry run should not execute commands');
  },
});

assert.equal(dryRun.ok, true, 'Dry run should succeed when the Wave app is installed.');
assert.equal(dryRun.startMethod, 'open_app_manual_start', 'Dry run should report the manual app fallback.');
assert.equal(dryRun.recordingStarted, false, 'Manual app fallback should not claim recording started.');

const systemDesktop = '/Applications/Wave AI Desktop.app';
const userDesktop = path.join(os.homedir(), 'Applications', 'Wave AI Desktop.app');
const legacyApp = '/Applications/Wave.app';
const customApp = '/tmp/Renamed Wave.app';
for (const [available, override, expected, bundleId] of [
  [[systemDesktop], '', systemDesktop, 'com.ma.waveapp.desktop'],
  [[userDesktop], '', userDesktop, 'com.ma.waveapp.desktop'],
  [[legacyApp], '', legacyApp, 'com.ma.waveapp'],
  [[legacyApp, systemDesktop], '', systemDesktop, 'com.ma.waveapp.desktop'],
  [[systemDesktop, customApp], customApp, customApp, ''],
  [[systemDesktop, customApp], customApp + '/', customApp, ''],
  [[systemDesktop], '/missing/Wave.app', systemDesktop, 'com.ma.waveapp.desktop'],
]) {
  const calls = [];
  const result = await waveStartRecording({}, {
    env: { PATH: '', WAVE_APP_PATH: override },
    access: async candidate => { if (!available.includes(candidate)) notFound(candidate); },
    execFilePromise: async (command, args) => { calls.push([command, args]); },
  });
  assert.equal(result.waveDesktop.app.path, expected);
  assert.equal(result.waveDesktop.app.bundleId, bundleId);
  assert.deepEqual(calls, [['open', ['-a', expected]]]);
  assert.equal(result.requiresManualStart, true);
  assert.equal(result.recordingStarted, false);
}

const openCalls = [];
const appLaunch = {
  env: {},
  access: async candidate => { if (candidate !== systemDesktop) notFound(candidate); },
  execFilePromise: async (command, args) => { openCalls.push([command, args]); },
};
const waveNames = ['Wave', 'the Wave app', 'Wave Desktop', 'Wave AI', 'Wave AI Desktop.app'];
for (const name of waveNames) {
  assert.equal((await openWaveAppByName(name, appLaunch)).app.path, systemDesktop);
}
assert.equal(await openWaveAppByName('Wave Link', appLaunch), null);
assert.deepEqual(openCalls, waveNames.map(() => ['open', ['-a', systemDesktop]]));

const missing = await getWaveDesktopStatus({ env: {}, access: notFound });
assert.equal(missing.ready, false);
assert.equal(missing.app.installed, false);

const shortcutCalls = [];
const shortcutResult = await waveStartRecording({}, {
  env: {
    PATH: '/tmp/bin',
    WAVE_START_RECORDING_SHORTCUT: 'JASPER Start Wave Recording',
  },
  access: async candidate => notFound(candidate),
  execFilePromise: async (command, args) => {
    shortcutCalls.push({ command, args });
    return { stdout: '', stderr: '' };
  },
});

assert.equal(shortcutResult.ok, true, 'Configured Shortcut path should succeed when the command runs.');
assert.equal(shortcutResult.startMethod, 'shortcut', 'Configured Shortcut should be preferred before app fallback.');
assert.equal(shortcutResult.recordingStarted, false, 'Shortcut should not claim recording started unless configured.');
assert.deepEqual(shortcutCalls, [{ command: 'shortcuts', args: ['run', 'JASPER Start Wave Recording'] }]);

const shortcutFallbackCalls = [];
const shortcutFallbackResult = await waveStartRecording({}, {
  env: {
    PATH: '/tmp/bin',
    WAVE_START_RECORDING_SHORTCUT: 'JASPER Start Wave Recording',
  },
  access: async candidate => notFound(candidate),
  execFilePromise: async (command, args) => {
    shortcutFallbackCalls.push({ command, args });
    if (command === 'shortcuts') throw new Error('Shortcuts helper unavailable');
    return { stdout: '', stderr: '' };
  },
});

assert.equal(shortcutFallbackResult.ok, true, 'Shortcuts URL fallback should succeed when CLI helper fails.');
assert.equal(shortcutFallbackResult.startMethod, 'shortcut_url', 'Shortcuts URL fallback should be reported.');
assert.equal(shortcutFallbackResult.requiresManualStart, true, 'URL fallback should not claim recording started by default.');
assert.deepEqual(shortcutFallbackCalls, [
  { command: 'shortcuts', args: ['run', 'JASPER Start Wave Recording'] },
  { command: 'open', args: ['shortcuts://run-shortcut?name=JASPER+Start+Wave+Recording'] },
]);

const cliCalls = [];
const cliResult = await waveStartRecording({}, {
  env: {
    PATH: '/tmp/bin',
    WAVE_CLI_BIN: 'wave',
    WAVE_CLI_START_RECORDING_ARGS: '["recordings","start"]',
    WAVE_API_TOKEN: 'wave_api_smoke',
  },
  access: async candidate => {
    if (candidate === '/tmp/bin/wave') return;
    notFound(candidate);
  },
  execFilePromise: async (command, args, options = {}) => {
    cliCalls.push({ command, args, apiKey: options.env?.WAVE_API_KEY });
    return { stdout: '', stderr: '' };
  },
});

assert.equal(cliResult.ok, true, 'Configured CLI path should succeed when the command runs.');
assert.equal(cliResult.startMethod, 'cli', 'Configured CLI should be preferred first.');
assert.deepEqual(cliCalls, [{ command: '/tmp/bin/wave', args: ['recordings', 'start'], apiKey: 'wave_api_smoke' }]);

console.log('Wave desktop smoke checks passed.');
