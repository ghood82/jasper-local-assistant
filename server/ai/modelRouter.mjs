// Model router: lets the user pick any AI provider and model for each part of
// Jasper ("component"). Realtime voice keeps its own picker because only a few
// providers stream speech; everything that is "text (and images) in, text out"
// comes through here.
//
// A component with no saved route keeps Jasper's original built-in behavior, so
// nothing changes until the user chooses something.

import Anthropic from '@anthropic-ai/sdk';
import { answerWithGoogleLogin } from './geminiAccount.mjs';
import { resolveLocalAccountCommand } from '../localAccountAuth.mjs';
import { spawn as nodeSpawn } from 'node:child_process';
import nodeFs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const MODEL_PROVIDERS = {
  openai: {
    id: 'openai', label: 'OpenAI', kind: 'openai-chat', baseUrl: 'https://api.openai.com/v1',
    keyProvider: 'openai', defaultModel: 'gpt-5.5', vision: true,
    suggestions: ['gpt-5.5', 'gpt-5-mini', 'gpt-4.1-mini'],
  },
  anthropic: {
    id: 'anthropic', label: 'Claude (Anthropic)', kind: 'anthropic',
    keyProvider: 'anthropic', defaultModel: 'claude-opus-5', vision: true,
    suggestions: ['claude-opus-5', 'claude-sonnet-5', 'claude-haiku-4-5', 'claude-fable-5-1'],
  },
  // Runs through the Claude Code CLI the user signed in to on this Mac, so
  // requests count against their Claude plan instead of an API key.
  'claude-subscription': {
    id: 'claude-subscription', label: 'Claude (your Claude subscription)', kind: 'claude-cli',
    keyProvider: null, defaultModel: 'opus', vision: true, local: true, command: 'claude',
    suggestions: ['opus', 'sonnet', 'haiku'],
  },
  // Runs through the Codex CLI signed in with the user's ChatGPT account, so
  // requests count against their ChatGPT plan. "default" lets Codex pick the
  // model. If the plan can't answer (signed out, limit reached), the part of
  // Jasper that asked falls back to its built-in OpenAI-key path.
  'chatgpt-subscription': {
    id: 'chatgpt-subscription', label: 'ChatGPT (your ChatGPT subscription)', kind: 'codex-cli',
    keyProvider: null, defaultModel: 'default', vision: true, local: true, command: 'codex',
    fallsBackToBuiltIn: true,
    suggestions: ['default'],
  },
  'gemini-account': {
    id: 'gemini-account', label: 'Gemini (your Google CLI login)', kind: 'antigravity-cli',
    keyProvider: null, local: true, vision: false, command: 'agy', defaultModel: 'gemini-4-neon-medium',
    suggestions: ['gemini-4-neon-medium', 'gemini-4-neon-high', 'gemini-4-carbon-medium'],
  },
  gemini: {
    id: 'gemini', label: 'Google Gemini', kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    keyProvider: 'gemini', defaultModel: 'gemini-3.8-flash', vision: true,
    suggestions: ['gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.1-pro-preview'],
  },
  openrouter: {
    id: 'openrouter', label: 'OpenRouter (hundreds of models)', kind: 'openai-chat', baseUrl: 'https://openrouter.ai/api/v1',
    keyProvider: 'openrouter', defaultModel: 'anthropic/claude-sonnet-5', vision: true,
    suggestions: ['anthropic/claude-sonnet-5', 'openai/gpt-5.5', 'google/gemini-3.1-pro-preview', 'meta-llama/llama-4-maverick', 'deepseek/deepseek-chat'],
  },
  groq: {
    id: 'groq', label: 'Groq (very fast)', kind: 'openai-chat', baseUrl: 'https://api.groq.com/openai/v1',
    keyProvider: 'groq', defaultModel: 'llama-3.3-70b-versatile', vision: false,
    suggestions: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
  },
  ollama: {
    id: 'ollama', label: 'Ollama (on this Mac)', kind: 'openai-chat', baseUrl: 'http://127.0.0.1:11434/v1',
    keyProvider: null, defaultModel: 'llama3.1:8b', vision: true, local: true,
    suggestions: ['llama3.1:8b', 'qwen2.5:14b', 'llava:13b', 'gemma3:12b'],
  },
  lmstudio: {
    id: 'lmstudio', label: 'LM Studio (on this Mac)', kind: 'openai-chat', baseUrl: 'http://127.0.0.1:1234/v1',
    keyProvider: null, defaultModel: 'local-model', vision: true, local: true,
    suggestions: ['local-model'],
  },
  custom: {
    id: 'custom', label: 'Custom OpenAI-compatible', kind: 'openai-chat', baseUrl: '',
    keyProvider: 'openai_compatible', defaultModel: '', vision: true,
    suggestions: [],
  },
};

// The parts of Jasper that can use any model. `default` describes what runs
// when the user hasn't picked anything.
export const MODEL_COMPONENTS = {
  brain: { label: 'Quick answers', description: 'Answers questions you type into the ⌘J command bar when a voice session is not running.', default: 'None (start voice to ask)', needsVision: false },
  vision: { label: 'Eyes', description: 'Looks at your camera or screen when you ask "what am I looking at?"', default: 'OpenAI or Gemini, based on your tool mode', needsVision: true },
  meetings: { label: 'Meeting notes', description: 'Cleans up meeting transcripts and pulls out action items.', default: 'OpenAI text model', needsVision: false },
  calls: { label: 'Call helper', description: 'Suggests what to say during a live phone call.', default: 'OpenAI text model', needsVision: false },
  memory: { label: 'Memory', description: 'Summarizes conversations into long-term memory.', default: 'OpenAI text model (or a simple summary)', needsVision: false },
  workBrain: { label: 'Work brain', description: 'Reads your meetings and documents into the Work Brain, answers its Ask box, and writes its documents.', default: 'Claude, if a Claude key is saved', needsVision: false },
  streamChat: { label: 'Stream chat', description: 'Checks and drafts short replies to stream chat comments you pick or allow. It never gets tools, images or the whole chat.', default: 'None (stream replies stay off until you pick a model)', needsVision: false },
};

export const MODEL_COMPONENT_IDS = Object.keys(MODEL_COMPONENTS);

const MAX_MODEL_NAME = 160;
const REQUEST_TIMEOUT_MS = 110000;
const MAX_OUTPUT_TOKENS = 16000;

function isLoopbackUrl(url) {
  return ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname) || url.hostname.endsWith('.localhost');
}

// HTTPS anywhere, or plain HTTP only for software running on this Mac.
export function normalizeBaseUrl(value) {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch { throw new Error('The base URL is not a valid web address.'); }
  if (url.username || url.password) throw new Error('Put keys in the key field, not in the base URL.');
  if (url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackUrl(url))) return url.toString().replace(/\/+$/, '');
  throw new Error('Use an https:// address, or http:// only for software on this Mac (localhost).');
}

// A provider with a saved key always talks to its own address, so a route can
// never send that key somewhere else. Only Custom and the on-this-Mac
// providers, which hold no cloud key, take a different address.
function takesCustomBaseUrl(definition) {
  return definition.kind !== 'antigravity-cli' && (definition.id === 'custom' || !definition.keyProvider);
}

export function normalizeRoute(input) {
  if (!input || typeof input !== 'object') return null;
  const provider = String(input.provider || '').trim().toLowerCase();
  if (!provider || provider === 'default') return null;
  const definition = MODEL_PROVIDERS[provider];
  if (!definition) throw new Error(`Unknown AI provider "${input.provider}".`);
  const model = String(input.model || definition.defaultModel || '').trim();
  if (!model) throw new Error(`${definition.label} needs a model name.`);
  if (model.length > MAX_MODEL_NAME || /[\s"'`]/.test(model)) throw new Error('That model name has characters Jasper cannot send.');
  if (definition.kind === 'antigravity-cli' && !/^gemini-[\w.-]+$/i.test(model)) throw new Error('Choose a Gemini model from agy models.');
  const route = { provider, model };
  if (input.baseUrl && !takesCustomBaseUrl(definition)) {
    throw new Error(`${definition.label} always uses its own address. To use a different address, choose Custom OpenAI-compatible.`);
  }
  if (provider === 'custom' || input.baseUrl) {
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    if (provider === 'custom' && !baseUrl) throw new Error('A custom provider needs a base URL.');
    if (baseUrl) route.baseUrl = baseUrl;
  }
  return route;
}

export function normalizeRoutes(input = {}) {
  const routes = {};
  for (const id of MODEL_COMPONENT_IDS) {
    // One saved route Jasper no longer accepts must not hide the others; that
    // part falls back to its default until the user picks again.
    let route = null;
    try { route = normalizeRoute(input?.[id]); } catch { route = null; }
    if (route) routes[id] = route;
  }
  return routes;
}

// One plain sentence for people, whatever the provider said.
export function friendlyProviderError(error, label = 'The AI provider') {
  const status = error instanceof Anthropic.APIError ? error.status : error?.status;
  if (error instanceof Anthropic.AuthenticationError || status === 401 || status === 403) return `${label} rejected the key. Check it in Settings > AI Models.`;
  if (error instanceof Anthropic.RateLimitError || status === 429) return `${label} is busy or out of credit right now. Try again in a minute.`;
  if (error instanceof Anthropic.NotFoundError || status === 404) return `${label} doesn't have that model. Pick another one in Settings > AI Models.`;
  if (error instanceof Anthropic.BadRequestError || status === 400) return `${label} couldn't use that request: ${String(error?.error?.error?.message || error?.message || '').slice(0, 160)}`;
  if (error instanceof Anthropic.APIConnectionError) return `Jasper couldn't reach ${label}. Check your internet connection.`;
  if (typeof status === 'number' && status >= 500) return `${label} is having trouble right now. Try again shortly.`;
  return error instanceof Error ? error.message : String(error);
}

function textFromOpenAIChat(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) return content.map(part => part?.text || '').join('').trim();
  return '';
}

function textFromGemini(payload) {
  const parts = payload?.candidates?.[0]?.content?.parts || [];
  return parts.map(part => part?.text || '').join('').trim();
}

function requireProviderText(text, label, stopReason) {
  if (text) return text;
  const reason = String(stopReason || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  throw new Error(`${label} returned no text (stop reason: ${reason}). Check the model and output token budget.`);
}

// Only what the Claude Code CLI needs to find its own sign-in. API keys are
// left out on purpose: Claude Code prefers ANTHROPIC_API_KEY over the
// subscription login.
export function claudeCliEnv(source = process.env) {
  const env = {};
  for (const name of ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']) {
    if (source[name]) env[name] = source[name];
  }
  return env;
}

// Only what the Codex CLI needs to find its own ChatGPT sign-in. OpenAI keys
// are left out so the plan is used, never the pay-per-use key.
export function codexCliEnv(source = process.env) {
  const env = {};
  for (const name of ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS']) {
    if (source[name]) env[name] = source[name];
  }
  return env;
}

// Codex is an agent; for Jasper it should only answer from the text it gets.
const CODEX_ANSWER_ONLY = 'Answer using only the text and any images given here. Do not run commands, read or write files, or browse. Reply with the answer only.';

export function createModelRouter({
  readRoutes,
  writeRoutes,
  getApiKey,
  fetchImpl = globalThis.fetch,
  createAnthropicClient = (options) => new Anthropic(options),
  timeoutMs = REQUEST_TIMEOUT_MS,
  getAnthropicWorkspaceId = () => process.env.ANTHROPIC_WORKSPACE_ID || '',
  spawnImpl = nodeSpawn,
  claudeCommand = process.env.JASPER_CLAUDE_CLI || 'claude',
  codexCommand = process.env.JASPER_CODEX_CLI || 'codex',
  fsImpl = nodeFs,
  tmpDir = () => os.tmpdir(),
  onRouteFallback = () => {},
} = {}) {
  async function routes() {
    try { return normalizeRoutes(await readRoutes()); } catch { return {}; }
  }

  async function routeFor(component) {
    return (await routes())[component] || null;
  }

  async function postJson(url, body, headers) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal: controller.signal });
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error(`The AI provider did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
      if (/ECONNREFUSED|fetch failed/i.test(String(error?.cause?.code || error?.message))) {
        throw new Error(`Jasper could not reach ${new URL(url).host}. If it runs on this Mac, make sure it's open.`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = payload?.error?.message || payload?.error || payload?.message;
      const error = new Error(`${typeof message === 'string' ? message : 'The AI provider returned an error'} (${response.status}).`);
      error.status = response.status;
      error.error = { error: { message: typeof message === 'string' ? message : '' } };
      throw error;
    }
    return payload;
  }

  async function keyFor(definition) {
    if (!definition.keyProvider) return '';
    const key = String(await getApiKey(definition.keyProvider) || '').trim();
    if (!key && !definition.local) throw new Error(`${definition.label} isn't set up yet. Add its key in Settings > AI Models.`);
    return key;
  }

  async function callOpenAIChat(definition, route, { system, prompt, images, maxTokens }) {
    const baseUrl = route.baseUrl || definition.baseUrl;
    const key = await keyFor(definition);
    const userContent = images.length
      ? [{ type: 'text', text: prompt }, ...images.map(image => ({ type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.data}` } }))]
      : prompt;
    const body = {
      model: route.model,
      messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: userContent }],
      // Reasoning models on the native OpenAI host, whichever provider entry
      // routes there (custom included), reject max_tokens.
      ...(new URL(baseUrl).hostname === 'api.openai.com' && /^(gpt-5(?:[.-]|$)|o[1-9])/.test(route.model)
        ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
    };
    const headers = key ? { Authorization: `Bearer ${key}` } : {};
    if (definition.id === 'openrouter') Object.assign(headers, { 'HTTP-Referer': 'https://github.com/ghood82/jasper-local-assistant', 'X-Title': 'Jasper' });
    const payload = await postJson(`${baseUrl}/chat/completions`, body, headers);
    return requireProviderText(textFromOpenAIChat(payload), definition.label, payload?.choices?.[0]?.finish_reason);
  }

  async function callAnthropic(definition, route, { system, prompt, images, maxTokens }) {
    const workspaceId = String(await getAnthropicWorkspaceId() || '').trim();
    if (workspaceId && !/^wrkspc_[a-zA-Z0-9]+$/.test(workspaceId)) throw new Error('ANTHROPIC_WORKSPACE_ID must be the intended Claude workspace ID (wrkspc_...).');
    const client = createAnthropicClient({ ...(workspaceId ? { defaultHeaders: { 'anthropic-workspace-id': workspaceId } } : {}), apiKey: await keyFor(definition), timeout: timeoutMs, fetch: fetchImpl, ...(route.baseUrl ? { baseURL: route.baseUrl } : {}) });
    const content = [
      ...images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } })),
      { type: 'text', text: prompt },
    ];
    // Opus 5 and Fable 5.1 can decline a request on safety grounds; the
    // server-side fallback retries on another model instead of failing.
    const useFallbacks = /^claude-(opus-5|fable-5-1)$/.test(route.model);
    const request = {
      model: route.model,
      max_tokens: maxTokens,
      ...(system ? { system } : {}),
      messages: [{ role: 'user', content }],
      ...(useFallbacks ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } : {}),
    };
    const response = useFallbacks ? await client.beta.messages.create(request) : await client.messages.create(request);
    if (response.stop_reason === 'refusal') throw new Error('Claude declined that request.');
    return requireProviderText((response.content || []).filter(block => block.type === 'text').map(block => block.text).join('').trim(), definition.label, response.stop_reason);
  }

  async function callClaudeCli(definition, route, { system, prompt, images }) {
    // stream-json input carries images as normal content blocks.
    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--model', route.model,
      '--tools', '',
      '--strict-mcp-config',
      '--no-session-persistence',
      '--system-prompt', system || 'You are Jasper, a helpful assistant. Answer directly.',
    ];
    const stdout = await new Promise((resolve, reject) => {
      let child;
      try {
        child = spawnImpl(claudeCommand, args, { env: claudeCliEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (error) {
        reject(error);
        return;
      }
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        child.kill('SIGTERM');
        reject(new Error(`${definition.label} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`));
      }, timeoutMs);
      child.stdout.on('data', chunk => { if (out.length < 4 * 1024 * 1024) out += chunk; });
      child.stderr.on('data', chunk => { if (err.length < 64 * 1024) err += chunk; });
      child.on('error', error => {
        clearTimeout(timer);
        reject(error?.code === 'ENOENT'
          ? new Error('Claude Code is not installed on this Mac. Install it, run `claude auth login`, then try again.')
          : error);
      });
      child.on('close', code => {
        clearTimeout(timer);
        if (out.trim()) resolve(out);
        else reject(new Error(code === 0 ? `${definition.label} returned nothing.` : (err.trim().split('\n').pop() || `Claude Code exited with code ${code}.`)));
      });
      const content = [
        ...images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } })),
        { type: 'text', text: prompt },
      ];
      child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
    });
    // One JSON event per line; the answer is in the final "result" event.
    let payload = null;
    for (const line of stdout.split('\n')) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        if (event?.type === 'result') payload = event;
      } catch { /* skip partial or non-JSON lines */ }
    }
    if (!payload) throw new Error(`${definition.label} sent an answer Jasper couldn't read.`);
    if (payload?.is_error) {
      const detail = String(payload.result || payload.subtype || '');
      if (/log ?in|auth|credential|api key/i.test(detail)) throw new Error('Claude Code is not signed in. Run `claude auth login` in Terminal, then try again.');
      if (/limit|quota|usage/i.test(detail)) throw new Error(`Your Claude plan's usage limit was reached. ${detail.slice(0, 160)}`);
      throw new Error(`${definition.label}: ${detail.slice(0, 200) || 'Claude Code reported an error.'}`);
    }
    return requireProviderText(String(payload?.result || '').trim(), definition.label, payload?.stop_reason || payload?.subtype);
  }

  async function callCodexCli(definition, route, { system, prompt, images }) {
    // Each call gets an empty folder of its own: Codex works there read-only,
    // and writes its final answer to a file Jasper reads back.
    const dir = await fsImpl.mkdtemp(path.join(tmpDir(), 'jasper-codex-'));
    try {
      const answerPath = path.join(dir, 'answer.txt');
      const imagePaths = [];
      for (const [index, image] of images.entries()) {
        const file = path.join(dir, `image-${index + 1}.${image.mimeType.split('/')[1].replace('jpeg', 'jpg')}`);
        await fsImpl.writeFile(file, Buffer.from(image.data, 'base64'));
        imagePaths.push(file);
      }
      const args = [
        'exec',
        '--ephemeral',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--sandbox', 'read-only',
        '-C', dir,
        '--output-last-message', answerPath,
        ...(route.model && route.model !== 'default' ? ['-m', route.model] : []),
        '-',
        // Last, because --image takes every file that follows it.
        ...(imagePaths.length ? ['--image', ...imagePaths] : []),
      ];
      const input = [CODEX_ANSWER_ONLY, system, prompt].filter(Boolean).join('\n\n');
      const { code, out, err } = await new Promise((resolve, reject) => {
        let child;
        try {
          child = spawnImpl(codexCommand, args, { cwd: dir, env: codexCliEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
        } catch (error) {
          reject(error);
          return;
        }
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => {
          child.kill('SIGTERM');
          reject(new Error(`${definition.label} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`));
        }, timeoutMs);
        child.stdout.on('data', chunk => { if (stdout.length < 256 * 1024) stdout += chunk; });
        child.stderr.on('data', chunk => { if (stderr.length < 64 * 1024) stderr += chunk; });
        child.on('error', error => {
          clearTimeout(timer);
          reject(error?.code === 'ENOENT'
            ? new Error('Codex is not installed on this Mac. Install it, run `codex login`, then try again.')
            : error);
        });
        child.on('close', exitCode => { clearTimeout(timer); resolve({ code: exitCode, out: stdout, err: stderr }); });
        child.stdin.end(input);
      });
      const answer = String(await fsImpl.readFile(answerPath, 'utf8').catch(() => '')).trim();
      if (answer && code === 0) return answer;
      // Codex echoes the request into its log, so only its error lines are
      // read: words in the user's own text must not look like a sign-in error.
      const errorLines = `${err}\n${out}`.split('\n').map(line => line.trim()).filter(line => /\berror\b|^\[?err/i.test(line));
      const detail = errorLines.join('\n');
      if (/not logged in|log ?in|sign ?in|unauthori[sz]ed|\b401\b/i.test(detail)) throw new Error('Codex is not signed in to ChatGPT. Run `codex login` in Terminal, then try again.');
      if (/usage limit|rate limit|quota|\b429\b/i.test(detail)) throw new Error('Your ChatGPT plan\'s usage limit was reached. Try again after it resets.');
      if (answer) return answer;
      const lastLine = errorLines.pop() || '';
      throw new Error(code === 0 ? `${definition.label} returned nothing.` : `${definition.label}: ${lastLine.slice(0, 200) || `Codex exited with code ${code}.`}`);
    } finally {
      await fsImpl.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function callGemini(definition, route, { system, prompt, images, maxTokens }) {
    const key = await keyFor(definition);
    const baseUrl = route.baseUrl || definition.baseUrl;
    const body = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: prompt }, ...images.map(image => ({ inlineData: { mimeType: image.mimeType, data: image.data } }))] }],
      generationConfig: { maxOutputTokens: maxTokens },
    };
    const url = `${baseUrl}/models/${encodeURIComponent(route.model)}:generateContent`;
    const payload = await postJson(url, body, { 'x-goog-api-key': key });
    return requireProviderText(textFromGemini(payload), definition.label, payload?.candidates?.[0]?.finishReason || payload?.promptFeedback?.blockReason);
  }

  async function completeWithRoute(route, { system = '', prompt, images = [], maxTokens = MAX_OUTPUT_TOKENS } = {}) {
    const definition = MODEL_PROVIDERS[route.provider];
    const text = String(prompt || '').trim();
    if (!text) throw new Error('Nothing to send to the AI model.');
    const cleanImages = (Array.isArray(images) ? images : [])
      .map(image => ({ mimeType: String(image?.mimeType || 'image/jpeg'), data: String(image?.data || image?.imageBase64 || '') }))
      .filter(image => image.data && /^image\/(png|jpeg|webp|gif)$/.test(image.mimeType));
    const options = { system: String(system || ''), prompt: text, images: cleanImages, maxTokens: Math.max(64, Math.min(MAX_OUTPUT_TOKENS, Number(maxTokens) || MAX_OUTPUT_TOKENS)) };
    try {
      if (definition.kind === 'anthropic') return await callAnthropic(definition, route, options);
      if (definition.kind === 'claude-cli') return await callClaudeCli(definition, route, options);
      if (definition.kind === 'codex-cli') return await callCodexCli(definition, route, options);
      if (definition.kind === 'antigravity-cli') return await answerWithGoogleLogin(route, options, timeoutMs);
      if (definition.kind === 'gemini') return await callGemini(definition, route, options);
      return await callOpenAIChat(definition, route, options);
    } catch (error) {
      throw new Error(friendlyProviderError(error, definition.label));
    }
  }

  // Runs `component` on the user's chosen model, or returns null so the caller
  // can keep its built-in path.
  async function completeIfRouted(component, request) {
    const route = await routeFor(component);
    if (!route) return null;
    try {
      const text = await completeWithRoute(route, request);
      return { text, route };
    } catch (error) {
      // A plan that can't answer hands the job back to the built-in path
      // (the OpenAI key) instead of failing the user's request.
      if (!MODEL_PROVIDERS[route.provider]?.fallsBackToBuiltIn) throw error;
      onRouteFallback({ component, provider: route.provider, reason: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  async function status() {
    const saved = await routes();
    const providers = [];
    for (const definition of Object.values(MODEL_PROVIDERS)) {
      let configured = Boolean(definition.local || definition.id === 'custom');
      if (definition.kind === 'antigravity-cli') configured = Boolean(await resolveLocalAccountCommand(definition.command));
      if (definition.keyProvider && !definition.local) {
        try { configured = Boolean(String(await getApiKey(definition.keyProvider) || '').trim()); } catch { configured = false; }
      }
      const { id, label, defaultModel, suggestions, vision } = definition;
      providers.push({ id, label, defaultModel, suggestions, vision, local: Boolean(definition.local), configured, keyProvider: definition.keyProvider });
    }
    return {
      ok: true,
      message: 'AI model choices loaded.',
      providers,
      components: MODEL_COMPONENT_IDS.map(id => ({ id, ...MODEL_COMPONENTS[id], route: saved[id] || null })),
    };
  }

  async function save(input = {}) {
    const current = await routes();
    const updates = input.routes && typeof input.routes === 'object' ? input.routes : { [input.component]: input.route ?? input };
    const next = { ...current };
    for (const [component, value] of Object.entries(updates)) {
      if (!MODEL_COMPONENTS[component]) throw new Error(`Unknown Jasper component "${component}".`);
      const route = normalizeRoute(value);
      if (route?.provider === 'gemini-account' && MODEL_COMPONENTS[component].needsVision) {
        throw new Error('Google CLI login accepts text. Choose an image-capable provider for Eyes.');
      }
      if (route) next[component] = route; else delete next[component];
    }
    await writeRoutes(next);
    return { ...(await status()), message: 'AI model choices saved.' };
  }

  async function test(input = {}) {
    const route = normalizeRoute(input.route || input) || await routeFor(String(input.component || ''));
    if (!route) return { ok: false, message: 'Pick a provider first.' };
    const started = Date.now();
    try {
      const text = await completeWithRoute(route, { prompt: 'Reply with exactly: Jasper is online.', maxTokens: 64 });
      return { ok: true, message: `${MODEL_PROVIDERS[route.provider].label} answered in ${Date.now() - started} ms.`, reply: text.slice(0, 200), route };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error), route };
    }
  }

  async function complete(input = {}) {
    const component = String(input.component || 'brain');
    if (!MODEL_COMPONENTS[component]) return { ok: false, message: `Unknown Jasper component "${component}".` };
    const routed = await completeIfRouted(component, input);
    if (!routed) return { ok: false, status: 'not_routed', message: `No model is chosen for ${MODEL_COMPONENTS[component].label}; Jasper uses its built-in default.` };
    return { ok: true, message: 'Done.', text: routed.text, provider: routed.route.provider, model: routed.route.model };
  }

  return { status, save, test, complete, completeIfRouted, completeWithRoute, routeFor };
}
