import { boundText, MAX_COMMENT_CHARS } from './chatEvent.mjs';
import { contentFlags } from './filter.mjs';

export const MAX_JUDGE_CONTEXT_CHARS = 600;

const systemClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: id => clearTimeout(id),
};

export function runWithTimeout(task, { clock = systemClock, timeoutMs, signal } = {}) {
  const controller = new AbortController();
  let timer = null;
  let onAbort = null;
  const outcome = new Promise(resolve => {
    onAbort = () => {
      resolve({ aborted: true });
      controller.abort();
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    timer = clock.setTimeout(() => {
      resolve({ timedOut: true });
      controller.abort();
    }, timeoutMs);
    Promise.resolve()
      .then(() => (controller.signal.aborted ? new Promise(() => {}) : task(controller.signal)))
      .then(value => resolve({ value }), error => resolve({ error }));
  });
  return outcome.finally(() => {
    clock.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  });
}

export function summarizeContext({ title = '', topic = '', facts = [] } = {}) {
  const parts = [];
  if (title) parts.push(`Stream: ${boundText(title, 100)}.`);
  if (topic) parts.push(`Topic: ${boundText(topic, 200)}.`);
  const approved = (Array.isArray(facts) ? facts : []).map(fact => boundText(fact, 120)).filter(Boolean);
  if (approved.length) parts.push(`Host-approved facts: ${boundText(approved.join('; '), 280)}`);
  return boundText(parts.join(' '), MAX_JUDGE_CONTEXT_CHARS);
}

export function createSafetyJudge({ judge, clock = systemClock, timeoutMs = 4000 } = {}) {
  return {
    async assess({ text, context }, { signal } = {}) {
      const comment = boundText(text, MAX_COMMENT_CHARS);
      const local = contentFlags(comment);
      if (local.hold) return { verdict: 'unsafe', reason: local.hold };
      if (typeof judge !== 'function') return { verdict: 'uncertain', reason: 'judge_unavailable' };
      const input = { comment: { text: comment }, context: summarizeContext(context), tools: [] };
      const result = await runWithTimeout(judgeSignal => judge(input, { signal: judgeSignal }), { clock, timeoutMs, signal });
      if (result.aborted) return { verdict: 'failed', reason: 'aborted' };
      if (result.timedOut) return { verdict: 'failed', reason: 'judge_timeout' };
      if ('error' in result) return { verdict: 'failed', reason: 'judge_error' };
      const verdict = result.value && typeof result.value === 'object' ? result.value.verdict : undefined;
      if (verdict === 'safe') return { verdict: 'safe', reason: null };
      if (verdict === 'unsafe') return { verdict: 'unsafe', reason: 'judge_unsafe' };
      return { verdict: 'uncertain', reason: 'judge_uncertain' };
    },
  };
}
