import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-build-refusal-'));
const flags = ['JASPER_EXPOSE_CLIENT_PROVIDER_KEYS', 'JASPER_EXPOSE_CLIENT_OAUTH_CONFIG', 'JASPER_EXPOSE_CLIENT_MAPBOX_CONFIG'];
try {
  for (const mode of ['production', 'staging']) {
    for (const flag of flags) {
      await assert.rejects(execFileAsync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--mode', mode, '--outDir', path.join(root, 'dist')], {
        cwd: process.cwd(), timeout: 15000,
        env: { PATH: process.env.PATH, [flag]: '1' },
      }), error => {
        assert.match(String(error.stderr), /Refusing to build: unset client provider\/OAuth\/Mapbox exposure flags/);
        return true;
      });
      await assert.rejects(fs.access(path.join(root, 'dist')));
    }
  }
  console.log('All three client-exposure flags are rejected before production and custom-mode build output.');
} finally { await fs.rm(root, { recursive: true, force: true }); }
