import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'jasper-log-rotation-')));
const DEFAULT_CAP = 10 * 1024 * 1024;
const failures = [];
const size = file => fs.statSync(file).size;
const exists = file => fs.existsSync(file);
// Sparse files reach the cap without writing megabytes of data.
const oversize = (file, bytes = DEFAULT_CAP + 1) => { fs.writeFileSync(file, ''); fs.truncateSync(file, bytes); };

async function check(name, run) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}: ${error.message.split('\n')[0]}`);
  }
}

await check('the rendered LaunchAgent plist throttles restarts and names its logs for rotation', async () => {
  const { stdout } = await execFileAsync(process.execPath, ['scripts/local-agent-launch-agent.mjs', 'render'], {
    cwd: repoRoot, env: { PATH: process.env.PATH, HOME: path.join(root, 'plist-home') },
  });
  assert.match(stdout, /<key>ThrottleInterval<\/key>\s*<integer>(\d+)<\/integer>/);
  assert.ok(Number(stdout.match(/<key>ThrottleInterval<\/key>\s*<integer>(\d+)<\/integer>/)[1]) >= 10);
  const logFiles = stdout.match(/<key>JASPER_AGENT_LOG_FILES<\/key>\s*<string>([^<]+)<\/string>/)?.[1];
  assert.ok(logFiles, 'JASPER_AGENT_LOG_FILES is set for the supervised agent');
  const out = stdout.match(/<key>StandardOutPath<\/key>\s*<string>([^<]+)<\/string>/)[1];
  const err = stdout.match(/<key>StandardErrorPath<\/key>\s*<string>([^<]+)<\/string>/)[1];
  assert.deepEqual(logFiles.split(path.delimiter), [out, err]);
});

await check('an oversized log rotates to a bounded set of files and the live file stays under the cap', async () => {
  const { rotateLogIfOversize } = require('../server/boundedLog.cjs');
  const file = path.join(root, 'helper', 'agent.log');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const limits = { maxBytes: 1000, keep: 2 };
  assert.equal(rotateLogIfOversize(file, limits), false, 'a missing log is not an error');
  fs.writeFileSync(file, 'x'.repeat(1000));
  assert.equal(rotateLogIfOversize(file, limits), false, 'a log at the cap is left alone');
  for (let round = 0; round < 4; round += 1) {
    fs.writeFileSync(file, `${'a'.repeat(4000)}tail-${round}`);
    assert.equal(rotateLogIfOversize(file, limits), true);
    assert.equal(size(file), 0);
    assert.ok(size(`${file}.1`) <= 1000);
    assert.ok(fs.readFileSync(`${file}.1`, 'utf8').endsWith(`tail-${round}`), 'the newest bytes are kept');
  }
  assert.ok(exists(`${file}.2`));
  assert.equal(exists(`${file}.3`), false, 'no more than keep rotated files');
});

await check('an append-mode writer keeps working after copy-then-truncate', async () => {
  const { rotateLogIfOversize } = require('../server/boundedLog.cjs');
  const file = path.join(root, 'append', 'agent.err.log');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'a');
  try {
    fs.writeSync(fd, 'b'.repeat(2000));
    assert.equal(rotateLogIfOversize(file, { maxBytes: 1000, keep: 1 }), true);
    fs.writeSync(fd, 'after rotation\n');
    assert.equal(fs.readFileSync(file, 'utf8'), 'after rotation\n', 'the writer continues at the new end with no gap');
  } finally { fs.closeSync(fd); }
});

await check('bounded appends rotate before a write would cross the cap', async () => {
  const { appendBoundedLog } = require('../server/boundedLog.cjs');
  const file = path.join(root, 'writer', 'app.log');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const limits = { maxBytes: 1000, keep: 2 };
  for (let line = 0; line < 200; line += 1) appendBoundedLog(file, `line ${String(line).padStart(4, '0')} ${'.'.repeat(40)}\n`, limits);
  assert.ok(size(file) <= 1000);
  assert.ok(size(`${file}.1`) <= 1000 && size(`${file}.2`) <= 1000);
  assert.equal(exists(`${file}.3`), false);
  assert.match(fs.readFileSync(file, 'utf8'), /line 0199/);
});

await check('a rotation that runs out of disk keeps rotated history, still caps the live log and backs off', async () => {
  const { appendBoundedLog, rotateLogIfOversize } = require('../server/boundedLog.cjs');
  const file = path.join(root, 'enospc', 'app.log');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const limits = { maxBytes: 1000, keep: 3 };
  const history = { 1: 'rotated-1\n', 2: 'rotated-2\n', 3: 'rotated-3\n' };
  for (const [index, text] of Object.entries(history)) fs.writeFileSync(`${file}.${index}`, text);
  const assertHistoryKept = label => {
    for (const [index, text] of Object.entries(history)) assert.equal(fs.readFileSync(`${file}.${index}`, 'utf8'), text, `${label}: ${path.basename(file)}.${index} is unchanged`);
    assert.equal(exists(`${file}.1.tmp`), false, `${label}: no partial copy is left behind`);
  };
  const { openSync, writeSync } = fs;
  const realNow = Date.now;
  const failingFds = new Set();
  let copyAttempts = 0;
  fs.openSync = (target, flags, ...rest) => {
    const fd = openSync(target, flags, ...rest);
    if (String(target).startsWith(`${file}.1`) && flags === 'w') { copyAttempts += 1; failingFds.add(fd); }
    return fd;
  };
  fs.writeSync = (fd, ...rest) => {
    if (failingFds.has(fd)) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    return writeSync(fd, ...rest);
  };
  try {
    let clock = realNow();
    Date.now = () => clock;
    for (let failure = 1; failure <= 3; failure += 1) {
      fs.writeFileSync(file, `${'a'.repeat(4000)}newest-${failure}`);
      assert.throws(() => rotateLogIfOversize(file, limits), { code: 'ENOSPC' });
      assertHistoryKept(`after failed copy ${failure}`);
      assert.equal(size(file), 0, 'the live log is truncated so the cap holds while the disk is full');
      assert.equal(copyAttempts, failure);
      for (let line = 0; line < 60; line += 1) appendBoundedLog(file, `line ${String(line).padStart(4, '0')} ${'.'.repeat(40)}\n`, limits);
      fs.writeFileSync(file, `${'b'.repeat(4000)}again`);
      assert.equal(rotateLogIfOversize(file, limits), false, 'rotation is not retried during the cooldown');
      assert.equal(copyAttempts, failure, 'log lines during the cooldown do not retry the copy');
      assertHistoryKept(`during cooldown ${failure}`);
      clock += 60 * 60 * 1000;
    }
    fs.openSync = openSync;
    fs.writeSync = writeSync;
    fs.writeFileSync(file, `${'c'.repeat(4000)}recovered`);
    assert.equal(rotateLogIfOversize(file, limits), true, 'rotation works again after the cooldown');
    assert.equal(size(file), 0);
    assert.ok(fs.readFileSync(`${file}.1`, 'utf8').endsWith('recovered'));
    assert.ok(size(`${file}.1`) <= 1000);
    assert.equal(fs.readFileSync(`${file}.2`, 'utf8'), history[1]);
    assert.equal(fs.readFileSync(`${file}.3`, 'utf8'), history[2]);
    assert.equal(exists(`${file}.4`), false);
    assert.equal(exists(`${file}.1.tmp`), false);
  } finally {
    fs.openSync = openSync;
    fs.writeSync = writeSync;
    Date.now = realNow;
  }
});

await check('the supervised agent rotates the launchd log files it was given at start', async () => {
  const dir = path.join(root, 'launchd-logs');
  await fsp.mkdir(dir, { recursive: true });
  const out = path.join(dir, 'local-agent.out.log');
  const err = path.join(dir, 'local-agent.err.log');
  oversize(out);
  fs.writeFileSync(err, 'small\n');
  const outFd = fs.openSync(out, 'a');
  const errFd = fs.openSync(err, 'a');
  const vault = path.join(root, 'agent-vault');
  // Test-only preload: the agent's five-minute log size check runs every 30 ms.
  const preload = path.join(root, 'fast-log-check.mjs');
  fs.writeFileSync(preload, 'const original = globalThis.setInterval; globalThis.setInterval = (callback, ms, ...args) => original(callback, ms === 300000 ? 30 : ms, ...args);\n');
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'server/localAgent.mjs'], {
    cwd: repoRoot,
    env: {
      PATH: process.env.PATH, NODE_ENV: 'test', HOME: path.join(root, 'agent-home'),
      JASPER_RUNTIME_ROOT: path.join(root, 'agent-runtime'), JASPER_HOME_INTERCOM_PORT: '0', JASPER_AGENT_PORT: '0',
      JASPER_MEMORY_ROOT: vault, JASPER_OBSIDIAN_VAULT: vault, JASPER_PROVIDER_CREDENTIAL_STORE: 'file',
      JASPER_SKIP_LOCAL_ENV: '1', JASPER_SKIP_GENERATED_APP_RESTORE: '1', JASPER_OB1_MIRROR_MODE: 'off',
      OB1_MCP_URL: '', OB1_MCP_ACCESS_KEY: '', JASPER_CODE_SENTINEL_AUTOSTART: '0', JASPER_AUTOSTART_UI: '0',
      JASPER_AGENT_LOG_FILES: [out, err].join(path.delimiter),
    },
    stdio: ['ignore', outFd, errFd],
  });
  fs.closeSync(outFd);
  fs.closeSync(errFd);
  const exited = once(child, 'exit');
  try {
    const started = Date.now();
    while (!fs.readFileSync(out, 'utf8').slice(-4096).includes('Local Agent listening')) {
      if (child.exitCode !== null || Date.now() - started > 20000) throw new Error('agent did not start');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(size(out) < 64 * 1024, `live stdout log is small after rotation (${size(out)} bytes)`);
    assert.ok(exists(`${out}.1`) && size(`${out}.1`) <= DEFAULT_CAP, 'the old content is kept as one capped rotated file');
    assert.equal(exists(`${err}.1`), false, 'a log under the cap is not rotated');
    assert.match(fs.readFileSync(err, 'utf8'), /^small\n/);
    oversize(out, DEFAULT_CAP + 4096);
    const grown = Date.now();
    while (size(out) > DEFAULT_CAP) {
      if (Date.now() - grown > 5000) throw new Error('the running agent did not rotate a log that grew past the cap');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(exists(`${out}.2`), 'the periodic check rotates again while the agent runs');
  } finally {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 8000))]);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
});

await check('Electron app.log and local-agent.log writers are bounded', async () => {
  const mainPath = path.join(repoRoot, 'desktop', 'main.cjs');
  const desktopRequire = createRequire(mainPath);
  const app = new EventEmitter();
  const launches = [];
  Object.assign(app, {
    isPackaged: true, commandLine: { appendSwitch() {} }, setName() {}, setPath() {},
    getPath: key => path.join(root, 'electron', key), whenReady: () => ({ then: () => ({ catch() {} }) }),
  });
  const context = vm.createContext({
    require: name => {
      if (name === 'electron') return { app, ipcMain: { handle() {}, on() {} }, dialog: { showErrorBox() {} } };
      if (name === './releaseIdentity.cjs') return { ...desktopRequire(name), desktopSpawnIdentity: () => ({}) };
      if (name === 'node:child_process') return { spawn: (...args) => {
        const child = new EventEmitter();
        Object.assign(child, { pid: 101, exitCode: null, signalCode: null, killed: false, stderr: new EventEmitter() });
        child.stdio = [null, null, child.stderr, new PassThrough(), new PassThrough()];
        launches.push(args);
        return child;
      } };
      if (name === 'node:http') return { get() { throw new Error('Unexpected test network request'); } };
      return desktopRequire(name);
    },
    __dirname: path.dirname(mainPath),
    process: Object.assign(new EventEmitter(), { env: { JASPER_NATIVE_AUTH_DISABLED: '1' }, execPath: process.execPath, platform: process.platform, resourcesPath: path.join(root, 'electron', 'resources') }),
    console: { log() {}, error() {} }, Buffer,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
  });
  const logsDir = path.join(root, 'electron', 'logs');
  await fsp.mkdir(logsDir, { recursive: true });
  vm.runInContext(fs.readFileSync(mainPath, 'utf8'), context, { filename: mainPath });
  context.fixtureLogsDir = logsDir;

  const appLog = path.join(logsDir, 'app.log');
  oversize(appLog);
  vm.runInContext(`appLogPath = ${JSON.stringify(appLog)}; log('Fixture line after an oversized app log.')`, context);
  assert.ok(size(appLog) < 1024, `app.log is rotated before it grows past the cap (${size(appLog)} bytes)`);
  assert.ok(size(`${appLog}.1`) <= DEFAULT_CAP);
  const nearlyFull = path.join(logsDir, 'nearly-full', 'app.log');
  await fsp.mkdir(path.dirname(nearlyFull));
  oversize(nearlyFull, DEFAULT_CAP - 8);
  vm.runInContext(`appLogPath = ${JSON.stringify(nearlyFull)}; log('A line that would cross the cap.')`, context);
  assert.ok(size(nearlyFull) < 1024, 'a write that would cross the cap rotates first');
  assert.ok(size(`${nearlyFull}.1`) <= DEFAULT_CAP);

  const agentLog = path.join(logsDir, 'local-agent.log');
  oversize(agentLog);
  vm.runInContext("localAgent = spawnLocalAgent(fixtureLogsDir, 'http://127.0.0.1:3001', 3001, fixtureLogsDir)", context);
  assert.equal(launches.length, 1);
  assert.ok(size(agentLog) < 1024, 'local-agent.log is rotated before the helper is given its descriptor');
  assert.equal(launches[0][2].env.JASPER_AGENT_LOG_FILES, agentLog, 'the helper keeps rotating the log it appends to, as the supervised agent check above proves');
  vm.runInContext('if (agentLogFd !== null) { fs.closeSync(agentLogFd); agentLogFd = null; }', context);
});

await fsp.rm(root, { recursive: true, force: true });
if (failures.length) {
  console.error(`Log rotation smoke failed: ${failures.length} check(s).`);
  process.exit(1);
}
console.log('Log rotation smoke passed: capped rotation, append-safe truncation, LaunchAgent throttle, supervised agent and Electron writers bounded.');
