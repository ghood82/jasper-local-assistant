import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { readGeminiCliLogin } from './ai/geminiCli.mjs';

export const CODEX_ANSWER_VERSION = 'codex-cli 0.174.0';

export const LOCAL_CLI_ACCOUNT_IDS = {
  'chatgpt-subscription': 'codex-cli',
  'claude-subscription': 'claude-code',
  'gemini-subscription': 'gemini-cli',
};

const definitions = [
  { id: 'codex-cli', command: 'codex', args: ['login', 'status'], configKey: 'CODEX_HOME' },
  { id: 'claude-code', command: 'claude', args: ['--restricted', 'auth', 'status'], configKey: 'CLAUDE_CONFIG_DIR' },
  { id: 'gemini-cli', command: 'gemini', args: ['--version'], configKey: 'GEMINI_CLI_HOME' },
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
      if (result?.loggedIn === false) return false;
      if (result?.loggedIn !== true) return null;
      return result.authMethod ? result.authMethod === 'claude.ai' : null;
    } catch { return null; }
  }
  if (/^Not logged in\.?$/im.test(text)) return false;
  if (/error|not authenticated|login required/i.test(text)) return null;
  if (/^Logged in using an API key\b/im.test(text)) return false;
  return /^Logged in using ChatGPT\b/im.test(text) ? true : null;
}

export async function requirePlanLogin(provider, command, env, runCliMetadata) {
  const args = provider === 'codex' ? ['login', 'status'] : ['--restricted', 'auth', 'status'];
  const status = await runCliMetadata(command, args, { env, timeout: 5000, maxBuffer: 64 * 1024 })
    .catch(() => null);
  const output = provider === 'codex' ? `${status?.stdout || ''}\n${status?.stderr || ''}` : status?.stdout;
  if (parseLocalAccountStatus(provider, output) !== true) {
    const command = provider === 'codex' ? 'codex login' : 'claude auth login';
    throw new Error(`A subscription login is required. Run \`${command}\` and choose your plan account.`);
  }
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

export function createLocalAccountAuthMonitor({
  runCommand,
  source = process.env,
  resolveCommand = command => resolveLocalAccountCommand(command, source),
  now = Date.now,
  fsImpl = fs,
} = {}) {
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
        const options = {
          timeout: 4500, maxBuffer: 64 * 1024,
          env: localAccountProbeEnv(definition.command, source),
        };
        if (definition.command === 'codex') {
          const version = await runCommand(executable, ['--version'], options);
          if (version.stdout?.trim() !== CODEX_ANSWER_VERSION) throw new Error('Unsupported Codex version.');
        }
        const result = await runCommand(executable, definition.args, options).catch(error => {
          // Both auth commands may exit 1 for a successfully checked, signed-out account.
          if (error.code === 1) return error;
          throw error;
        });
        const signedIn = definition.command === 'gemini'
          ? (/^0\.72\.[1-9]\d*$/.test(String(result.stdout).trim()) ? await readGeminiCliLogin(source, fsImpl) : null)
          : parseLocalAccountStatus(definition.command, definition.command === 'claude'
            ? result.stdout : `${result.stdout || ''}\n${result.stderr || ''}`);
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
