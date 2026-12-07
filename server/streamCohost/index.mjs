import { createAnswerDrafter } from './answerDrafter.mjs';
import { createAutopilot } from './autopilot.mjs';
import { createDedupe } from './dedupe.mjs';
import { createChatFilter } from './filter.mjs';
import { createKillSignal } from './killSignal.mjs';
import { createSafetyJudge } from './safetyJudge.mjs';

export { GRANT_CATEGORIES, GRANT_DEFAULTS, GRANT_LIMITS } from './autopilot.mjs';
export { MAX_COMMENT_CHARS, PLATFORMS, fallbackEventId, validateChatEvent } from './chatEvent.mjs';
export { PLATFORM_MAX_ANSWER_CHARS } from './answerDrafter.mjs';
export { STREAM_SEND_ACTION } from './sendGate.mjs';

const systemClock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: id => clearTimeout(id),
});

export function createStreamCohost({ killSwitch, transport, judge, complete, clock = systemClock, options = {} } = {}) {
  if (typeof transport?.send !== 'function') throw new TypeError('createStreamCohost needs a transport with send(command)');
  const answerTtlMs = options.answerTtlMs ?? 90_000;
  return createAutopilot({
    clock,
    killSignal: createKillSignal(killSwitch),
    filter: createChatFilter({ now: clock.now, answerTtlMs }),
    dedupe: createDedupe({ now: clock.now }),
    safetyJudge: createSafetyJudge({ judge, clock, timeoutMs: options.judgeTimeoutMs }),
    drafter: createAnswerDrafter({ complete, clock, timeoutMs: options.draftTimeoutMs }),
    transport,
    options: { ...options, answerTtlMs },
  });
}
