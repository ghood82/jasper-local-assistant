import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { desktopTestGitEnv } from './desktop-test-env.cjs';
const require = createRequire(import.meta.url);
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run this entry point with npm run test:desktop-e2e.');
const env = desktopTestGitEnv(process.env);
for (const args of [[npm, 'run', 'build'], [require.resolve('@playwright/test/cli'), 'test', ...process.argv.slice(2)]]) {
  const result = spawnSync(process.execPath, args, { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
