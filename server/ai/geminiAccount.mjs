import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { localAccountProbeEnv } from '../localAccountAuth.mjs';

const run = promisify(execFile);
const settings = JSON.stringify({ permissions: { deny: [
  'read_file(*)', 'write_file(*)', 'command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)',
] } });

function accountError(detail) {
  if (/unauthenticated|authentication required|not (?:logged|signed) in|please (?:log|sign) in|login required/i.test(detail)) {
    return new Error('Open Terminal, run agy, and sign in with Google. Then test Gemini in Jasper again.');
  }
  if (/quota|resource.exhausted|rate.limit|usage limit|\b429\b/i.test(detail)) {
    return new Error('Your Google account has reached its Gemini usage limit. Try again after it resets.');
  }
  if (/model.*(?:unavailable|unknown|invalid|not found|not available)|unknown model/i.test(detail)) {
    return new Error('That Gemini model is unavailable for this Google account. Run agy models to see your choices.');
  }
  return new Error('Antigravity CLI could not complete the Gemini request. Check your connection and try Test again.');
}

function finalResult(stdout) {
  for (const line of String(stdout || '').trim().split('\n').reverse()) {
    try {
      const event = JSON.parse(line);
      if (event.event === 'result') return event.result;
    } catch { /* Progress lines do not contain the final answer. */ }
  }
  return null;
}

export async function answerWithGoogleLogin(route, { system, prompt, images }, timeoutMs) {
  if (images.length) throw new Error('Google CLI login accepts text. Choose an image-capable provider for this feature.');
  if (!/^gemini-[\w.-]+$/i.test(route.model)) throw new Error('Choose a Gemini model from agy models.');
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'jasper-gemini-'));
  try {
    const args = [
      '--model', route.model, '--mode', 'plan', '--sandbox', '--disable-slash-commands',
      '--settings', settings, '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--print-timeout', `${timeoutMs}ms`,
    ];
    const completion = run('agy', args, {
      cwd, env: localAccountProbeEnv('agy'), timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
    });
    // The user text goes through stdin as one turn, including when it contains newlines or slashes.
    const content = ['Answer directly using only the supplied text. Do not use tools.', system, prompt].filter(Boolean).join('\n\n');
    completion.child.stdin.on('error', () => { /* An early CLI exit is reported by execFile below. */ });
    completion.child.stdin.end(JSON.stringify({ event: 'user', message: { content } }) + '\n');
    let stdout;
    try {
      ({ stdout } = await completion);
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Install Google Antigravity CLI, run agy in Terminal, and sign in with Google.');
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('The Gemini CLI reply was too large. Try a shorter request.');
      if (error.killed) throw new Error('Gemini did not finish before the Jasper request timed out.');
      throw accountError(finalResult(error.stdout)?.error || error.stderr || '');
    }
    const result = finalResult(stdout);
    if (result?.status !== 'SUCCESS') throw accountError(result?.error || '');
    const text = typeof result.response === 'string' ? result.response.trim() : '';
    if (!text) throw new Error('Gemini returned an empty answer. Try Test again.');
    return text;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
