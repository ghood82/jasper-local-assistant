import assert from 'node:assert/strict';

const {
  getWaveDesktopStatus,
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
