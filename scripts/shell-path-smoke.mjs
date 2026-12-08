// Smoke checks for finding the person's own command-line tools from the app.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { userToolPath, mergePaths } = require('../desktop/shellPath.cjs');

assert.equal(mergePaths('/a:/b', ['/b', '/c'], '', 'relative:.'), '/a:/b:/c', 'absolute entries once each, in order');

const finderEnv = { PATH: '/usr/bin:/bin', HOME: '/Users/tester', SHELL: '/bin/zsh' };
let asked;
const found = await userToolPath({ env: finderEnv, run: (shell, args, _options, done) => {
  asked = { shell, args };
  done(null, 'welcome banner\n__JASPER_PATH__/Users/tester/.nvm/bin:/usr/bin__JASPER_PATH__');
} });
assert.equal(asked.shell, '/bin/zsh');
assert.equal(asked.args[0], '-ilc');
assert.ok(found.startsWith('/Users/tester/.nvm/bin:/usr/bin:/bin:'), 'the shell PATH comes first');
assert.ok(found.split(':').includes('/Users/tester/.local/bin'));

const fallback = await userToolPath({ env: finderEnv, run: () => { throw new Error('no shell'); } });
assert.ok(fallback.split(':').includes('/opt/homebrew/bin'), 'common folders survive a broken shell');
assert.ok(fallback.startsWith('/usr/bin:/bin:'));

// A real shell, with a throwaway profile that adds a folder.
if (process.platform === 'darwin') {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-shell-path-'));
  await fs.writeFile(path.join(home, '.zshrc'), 'export PATH="/opt/from-zshrc:$PATH"\n');
  const real = await userToolPath({ env: { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/zsh' } });
  assert.ok(real.split(':').includes('/opt/from-zshrc'), 'reads the real shell profile');
  await fs.rm(home, { recursive: true, force: true });
}

const main = await fs.readFile(new URL('../desktop/main.cjs', import.meta.url), 'utf8');
assert.match(main, /if \(app\.isPackaged && process\.platform === 'darwin'\) \{\n    process\.env\.PATH = await userToolPath\(\);/);

console.log('Shell path checks passed: the packaged app finds the tools the person installed.');
