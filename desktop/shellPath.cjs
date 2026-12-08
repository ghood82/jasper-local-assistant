// An app opened from Finder gets only the system PATH, so Jasper could not find
// tools the person installed themselves, such as `claude` and `codex`. This
// reads the PATH their login shell would use and adds the usual install folders.

const path = require('node:path');
const { execFile } = require('node:child_process');

const MARKER = '__JASPER_PATH__';

const commonToolDirs = home => [
  path.join(home, '.local/bin'),
  path.join(home, '.claude/local'),
  path.join(home, '.npm-global/bin'),
  path.join(home, '.bun/bin'),
  path.join(home, '.volta/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
];

function readShellPath({ shell, env, run = execFile, timeoutMs = 5000 }) {
  return new Promise(resolve => {
    try {
      // Interactive as well as login: tools such as nvm set PATH in .zshrc.
      const child = run(shell, ['-ilc', `printf '%s' "${MARKER}\${PATH}${MARKER}"`],
        { env, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 },
        (_error, stdout) => resolve(String(stdout || '').split(MARKER)[1] || ''));
      child?.stdin?.end();
    } catch { resolve(''); }
  });
}

function mergePaths(...lists) {
  const entries = lists.flatMap(list => (Array.isArray(list) ? list : String(list || '').split(':')));
  return [...new Set(entries.filter(entry => path.isAbsolute(entry)))].join(':');
}

async function userToolPath({ env = process.env, home, run, timeoutMs } = {}) {
  const shell = path.isAbsolute(env.SHELL || '') ? env.SHELL : '/bin/zsh';
  const fromShell = await readShellPath({ shell, env, run, timeoutMs });
  return mergePaths(fromShell, env.PATH, commonToolDirs(home || env.HOME || ''));
}

module.exports = { userToolPath, mergePaths };
