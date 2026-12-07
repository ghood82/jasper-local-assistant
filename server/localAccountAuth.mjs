import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';

const definitions = [
  { id: 'codex-cli', command: 'codex', args: ['login', 'status'], configKey: 'CODEX_HOME' },
  { id: 'claude-code', command: 'claude', args: ['auth', 'status'], configKey: 'CLAUDE_CONFIG_DIR' },
];
const SAFE_ENV_KEYS = ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR'];

export function localAccountProbeEnv(command, source = process.env) {
  const configKey = definitions.find(item => item.command === command)?.configKey;
  return Object.fromEntries([...SAFE_ENV_KEYS, configKey].filter(key => key && source[key] !== undefined).map(key => [key, source[key]]));
}

export function parseLocalAccountStatus(command, output) {
  const text = String(output || '').trim();
  if (command === 'claude') {
    try {
      const result = JSON.parse(text);
      return typeof result?.loggedIn === 'boolean' ? result.loggedIn : null;
    } catch { return null; }
  }
  if (/^Not logged in\.?$/im.test(text)) return false;
  if (/error|not authenticated|login required/i.test(text)) return null;
  return /^Logged in using (?:ChatGPT|an API key)(?:\b|$)/im.test(text) ? true : null;
}

// Detect executables using filesystem metadata, never a shell or third-party CLI.
export async function resolveLocalAccountCommand(command, source = process.env) {
  for (const directory of String(source.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(directory)) continue;
    const candidate = path.join(directory, command);
    try {
      await fs.access(candidate, constants.X_OK);
      if ((await fs.stat(candidate)).isFile()) return candidate;
    } catch { /* absent or inaccessible */ }
  }
  return '';
}

export function createLocalAccountAuthMonitor({ runCommand, source = process.env, resolveCommand = command => resolveLocalAccountCommand(command, source), now = Date.now } = {}) {
  const cached = new Map();
  const ttlMs = 5 * 60 * 1000;
  async function read({ probe = false, confirmed = false } = {}) {
    if (probe && !confirmed) throw new Error('Checking CLI login requires explicit confirmation. The CLI may contact its provider using its own local account.');
    const statuses = await Promise.all(definitions.map(async definition => {
      const executable = await resolveCommand(definition.command).catch(() => '');
      const base = { installed: Boolean(executable), signedIn: false, statusChecked: false, statusUnavailable: false, checkedAt: '' };
      if (!executable) { cached.delete(definition.id); return [definition.id, base]; }
      if (!probe) {
        const previous = cached.get(definition.id);
        return [definition.id, previous && previous.executable === executable && now() - previous.time < ttlMs ? { ...previous.status, cached: true } : base];
      }
      let status;
      try {
        const { stdout, stderr } = await runCommand(executable, definition.args, {
          timeout: 4500, maxBuffer: 64 * 1024,
          env: localAccountProbeEnv(definition.command, source),
        });
        const signedIn = parseLocalAccountStatus(definition.command, definition.command === 'claude' ? stdout : `${stdout || ''}\n${stderr || ''}`);
        status = { ...base, signedIn: signedIn === true, statusChecked: signedIn !== null, statusUnavailable: signedIn === null, checkedAt: new Date(now()).toISOString() };
      } catch {
        status = { ...base, statusUnavailable: true, checkedAt: new Date(now()).toISOString() };
      }
      cached.set(definition.id, { executable, time: now(), status });
      return [definition.id, status];
    }));
    return Object.fromEntries(statuses);
  }
  return { status: () => read(), probe: args => read({ probe: true, confirmed: args?.confirmed === true }) };
}
