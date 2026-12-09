import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const loginMessage = 'Sign in to Gemini CLI with a Google account licensed for Gemini Code Assist Standard or Enterprise. Personal Google AI plans use Antigravity CLI.';
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

function accountDirectory(source) {
  const root = source.GEMINI_CLI_HOME || source.HOME;
  return root && path.isAbsolute(root) ? path.join(root, '.gemini') : null;
}

// Gemini accepts JSON with comments. Preserve quoted text when removing comments.
function parseSettings(text) {
  return JSON.parse(text.replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, token => token.startsWith('"') ? token : ' '));
}

// This is cached evidence. Only the provider can verify entitlement or revocation.
export async function readGeminiCliLogin(source = process.env, fsImpl = fs) {
  const dir = accountDirectory(source);
  if (!dir) return null;
  try {
    const settings = parseSettings(await fsImpl.readFile(path.join(dir, 'settings.json'), 'utf8'));
    if (settings.security?.auth?.selectedType !== 'oauth-personal') return false;
    return (await fsImpl.stat(path.join(dir, 'oauth_creds.json'))).isFile();
  } catch (error) {
    return error.code === 'ENOENT' ? false : null;
  }
}

function providerError(detail) {
  if (/quota|usage limit|429/i.test(detail)) return new Error('Your Google Code Assist quota has been reached.');
  if (/auth|log.?in|credential|license|eligib|401|403/i.test(detail)) return new Error(loginMessage);
  return new Error('Gemini CLI could not complete this request. Check your Code Assist access, Cloud project, and model in Terminal.');
}

// ACP carries typed image and text blocks. Its normal client never grants the
// model filesystem, terminal, or permission callbacks from Jasper.
function runCli(command, args, options, spawnImpl, timeoutMs, blocks) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command, args, { ...options, stdio: [blocks ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let lineBuffer = '', stderr = '', answer = '', sessionId = '';
    let bytes = 0, expected = 1, complete = false, failure;
    const stop = error => {
      if (failure || complete) return;
      failure = error;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop(new Error('Gemini CLI did not finish before the timeout.')), timeoutMs);
    function send(id, method, params) {
      expected = id;
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }
    function receive(message) {
      if (message.method) {
        const update = message.params?.update;
        if (message.id !== undefined || update?.sessionUpdate === 'tool_call') {
          throw new Error('Gemini CLI requested an action in an answer-only session.');
        }
        if (message.method === 'session/update' && sessionId && message.params?.sessionId === sessionId &&
            update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
          answer += update.content.text;
        }
        return;
      }
      if (message.id !== expected) throw new Error('Unexpected Gemini CLI protocol response.');
      if (message.error) throw providerError(String(message.error.message || ''));
      const result = message.result;
      if (expected === 1) {
        if (result?.protocolVersion !== 1 || (blocks.some(block => block.type === 'image') && !result.agentCapabilities?.promptCapabilities?.image)) {
          throw new Error('The installed Gemini CLI does not support this answer format.');
        }
        send(2, 'session/new', { cwd: options.cwd, mcpServers: [] });
      } else if (expected === 2) {
        sessionId = result?.sessionId;
        if (!sessionId || typeof sessionId !== 'string') throw new Error('Gemini CLI did not open an answer session.');
        send(3, 'session/prompt', { sessionId, prompt: blocks });
      } else {
        if (result?.stopReason !== 'end_turn' || !answer.trim()) throw new Error('Gemini CLI returned no complete answer.');
        complete = true;
        child.stdin.end();
        child.kill('SIGKILL');
      }
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', text => {
      if (failure || complete) return;
      bytes += Buffer.byteLength(text);
      if (bytes > 4 * 1024 * 1024) return stop(new Error('Gemini CLI returned too much output.'));
      lineBuffer += text;
      if (!blocks) return;
      let lineEnd;
      while ((lineEnd = lineBuffer.indexOf('\n')) !== -1 && !failure && !complete) {
        const line = lineBuffer.slice(0, lineEnd).trim();
        lineBuffer = lineBuffer.slice(lineEnd + 1);
        if (!line) continue;
        try { receive(JSON.parse(line)); } catch (error) {
          stop(error instanceof SyntaxError ? new Error('Gemini CLI sent an unreadable response.') : error);
        }
      }
    });
    child.stderr.on('data', text => { stderr = (stderr + text).slice(-8192); });
    child.once('error', error => {
      clearTimeout(timer);
      reject(new Error(error.code === 'ENOENT' ? 'Install Gemini CLI 0.72.1 (or a newer 0.72 patch) to use Google Code Assist.' : 'Could not start Gemini CLI.'));
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      if (blocks && complete) return resolve(answer.trim());
      if (!blocks && code === 0) return resolve(lineBuffer.trim());
      reject(providerError(stderr));
    });
    if (blocks) {
      child.stdin.on('error', () => {}); // The process's close event supplies the failure.
      send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
    }
  });
}

export async function callGeminiCli({
  route, system = '', prompt, images = [], spawnImpl = spawn, fsImpl = fs,
  tmpDir = os.tmpdir, timeoutMs = 90000, geminiCommand = 'gemini', source = process.env,
}) {
  // Keep the installation's management policy intact. An administrator's settings
  // take precedence over user settings and may load other programs at startup.
  const systemDir = process.platform === 'darwin' ? '/Library/Application Support/GeminiCli'
    : process.platform === 'win32' ? 'C:\\ProgramData\\gemini-cli' : '/etc/gemini-cli';
  const systemSettings = source.GEMINI_CLI_SYSTEM_SETTINGS_PATH || path.join(systemDir, 'settings.json');
  const systemDefaults = source.GEMINI_CLI_SYSTEM_DEFAULTS_PATH || path.join(path.dirname(systemSettings), 'system-defaults.json');
  for (const file of new Set([systemSettings, systemDefaults, path.join(systemDir, 'settings.json'), path.join(systemDir, 'system-defaults.json')])) {
    try {
      await fsImpl.stat(file);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new Error('Gemini CLI system settings could not be checked.');
    }
    throw new Error('This Mac has managed Gemini CLI settings. Jasper cannot guarantee answer-only sessions for this configuration.');
  }
  if (!(await readGeminiCliLogin(source, fsImpl))) throw new Error(loginMessage);

  const temp = await fsImpl.mkdtemp(path.join(tmpDir(), 'jasper-gemini-'));
  try {
    const profile = path.join(temp, 'profile');
    const configuration = path.join(profile, '.gemini');
    const cwd = path.join(temp, 'input');
    await fsImpl.mkdir(configuration, { recursive: true });
    await fsImpl.mkdir(cwd);
    const env = {
      PATH: source.PATH, GEMINI_CLI_HOME: profile, NO_BROWSER: '1',
      GEMINI_CLI_NO_RELAUNCH: 'true', CI: 'true',
    };
    for (const key of ['LANG', 'LC_ALL', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT_ID']) {
      if (source[key]) env[key] = source[key];
    }
    // Stop the CLI's upward .env search in this private, empty workspace.
    await fsImpl.writeFile(path.join(cwd, '.env'), '', { mode: 0o600 });
    const settings = {
      tools: { core: [] }, mcpServers: {}, hooksConfig: { enabled: false },
      security: { auth: { selectedType: 'oauth-personal', enforcedType: 'oauth-personal' } },
      general: { enableAutoUpdate: false, enableAutoUpdateNotification: false },
      billing: { overageStrategy: 'never' }, telemetry: { enabled: false },
    };
    await fsImpl.writeFile(path.join(configuration, 'settings.json'), JSON.stringify(settings), { mode: 0o600 });
    const version = await runCli(geminiCommand, ['--version'], { cwd, env }, spawnImpl, Math.min(timeoutMs, 10000));
    if (!/^0\.72\.[1-9]\d*$/.test(version)) {
      throw new Error('Jasper supports the answer-only settings in Gemini CLI 0.72.1 and later 0.72 patches. Check gemini --version.');
    }
    // The Gemini CLI's OAuth client supports a credential-file fallback. Jasper
    // never reads its contents or puts a token in argv, settings, or the environment.
    env.GOOGLE_APPLICATION_CREDENTIALS = path.join(accountDirectory(source), 'oauth_creds.json');

    const policy = path.join(profile, 'answer-only.toml');
    await fsImpl.writeFile(policy, '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n', { mode: 0o600 });
    // Prefixing the first block prevents ACP's leading slash-command parser
    // from interpreting request text. No resource links or @file syntax are used.
    const blocks = [{ type: 'text', text: ['Answer the following request.', system, prompt].filter(Boolean).join('\n\n') }];
    for (const image of images) {
      if (!imageTypes.has(image.mimeType) || typeof image.data !== 'string') throw new Error('Unsupported attachment for Gemini CLI.');
      blocks.push({ type: 'image', mimeType: image.mimeType, data: image.data });
    }
    const args = [
      '--acp', '--skip-trust', '--extensions', 'none',
      '--allowed-mcp-server-names', 'jasper-disabled-' + randomUUID(), '--policy', policy,
    ];
    if (route.model && route.model !== 'default') args.push('--model', route.model);
    return await runCli(geminiCommand, args, { cwd, env }, spawnImpl, timeoutMs, blocks);
  } finally {
    await fsImpl.rm(temp, { recursive: true, force: true });
  }
}
