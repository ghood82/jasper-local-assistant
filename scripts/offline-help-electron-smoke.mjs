import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const executable = process.env.JASPER_ELECTRON_EXECUTABLE || require('electron');
const expectedVersion = require('electron/package.json').version;
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-offline-help-native-'));
try {
  await promisify(execFile)(executable, [path.join(root, 'tests/e2e/fixtures/offline-help-native.cjs')], {
    cwd: root, timeout: 40000, maxBuffer: 4 * 1024 * 1024,
    env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: temporary, TMPDIR: temporary,
      JASPER_HELP_FIXTURE_ROOT: temporary },
  });
  const result = JSON.parse(await fs.readFile(path.join(temporary, 'result.json'), 'utf8'));
  assert.equal(result.electronVersion, expectedVersion, 'Fixture must use this checkout’s pinned Electron version');
  assert.equal(result.quitObserved, true);
  for (const key of ['customMenuBeforeWindow', 'stylesheetLoaded', 'nativePreferencesRestricted', 'offAllowlistFileBlocked', 'loopbackRequestBlocked']) assert.equal(result[key], true);
  console.log(JSON.stringify({ ok: true, ...result }));
} finally { await fs.rm(temporary, { recursive: true, force: true }); }
