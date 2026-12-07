import { OPENAI_REALTIME_MODELS } from './openAIRealtimeModels.js';

export const OPENAI_REALTIME_QUOTA_ERROR_TITLE = 'OpenAI is out of credits';
export const OPENAI_REALTIME_MODEL_UNAVAILABLE_TITLE = 'OpenAI Realtime model access unavailable';

export function createOpenAIRealtimeConnectCancelled() {
  const error = new Error('OpenAI Realtime connection was cancelled.');
  error.name = 'OpenAIRealtimeConnectCancelled';
  return error;
}

export function isOpenAIRealtimeConnectCancelled(error) {
  return error?.name === 'OpenAIRealtimeConnectCancelled';
}

export function withOpenAIRealtimeAttemptDetails(error, attemptedModels, usedFallback) {
  const failure = new Error(getOpenAIRealtimeErrorMessage(error));
  failure.name = 'OpenAIRealtimeConnectFailed';
  failure.attemptedModels = [...new Set(attemptedModels)].filter(model => OPENAI_REALTIME_MODELS.includes(model));
  failure.usedFallback = usedFallback === true;
  return failure;
}

export function isOpenAIRealtimeProvider(provider) {
  return provider === 'openai-realtime' || provider === 'openai-realtime-elevenlabs';
}

export function getOpenAIRealtimeErrorMessage(error) {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && 'message' in error) {
    return String(error.message || '');
  }
  return String(error || '');
}

export function isOpenAIRealtimeQuotaError(error) {
  const message = getOpenAIRealtimeErrorMessage(error);
  return /\bHTTP\s*429\b/i.test(message)
    || /exceeded your current quota/i.test(message)
    || /check your plan and billing/i.test(message)
    || /\bquota\b/i.test(message)
    || /\bbilling\b/i.test(message);
}

// Any Realtime model id, not just the current default: the rollback model can
// be the one the account cannot reach, and the message then names that id.
const REALTIME_MODEL_MENTION = /gpt-realtime[\w.-]*|realtime model/i;
// OpenAI phrases "no access to this model" several ways, including the
// organization-verification wording used for limited-access preview models.
const REALTIME_MODEL_UNAVAILABLE_REASON = /does not exist|doesn.t exist|unavailable|unsupported|not supported|not found|no access|no permission|not permitted|(?:do|does) not have (?:access|permission)|must be verified/i;
// Failures that mention a model id but are not about model access at all.
const REALTIME_UNRELATED_FAILURE = /api key|authentication|network|timeout/i;

export function isOpenAIRealtimeModelUnavailableError(error) {
  const message = getOpenAIRealtimeErrorMessage(error);
  return REALTIME_MODEL_MENTION.test(message)
    && REALTIME_MODEL_UNAVAILABLE_REASON.test(message)
    && !isOpenAIRealtimeQuotaError(error)
    && !REALTIME_UNRELATED_FAILURE.test(message);
}

export function buildOpenAIRealtimeQuotaMessage(provider) {
  const providerLabel = provider === 'openai-realtime-elevenlabs'
    ? 'OpenAI + ElevenLabs'
    : 'OpenAI Realtime';
  return `${providerLabel} cannot connect because your OpenAI account is out of credits or has hit its spending limit. Add credits at platform.openai.com > Settings > Billing, then try again. Until then, switch Voice to Google Live.`;
}

export function buildOpenAIRealtimeModelUnavailableMessage(provider, error) {
  const providerLabel = provider === 'openai-realtime-elevenlabs' ? 'OpenAI + ElevenLabs' : 'OpenAI Realtime';
  const attempts = Array.isArray(error?.attemptedModels)
    ? [...new Set(error.attemptedModels)].filter(model => OPENAI_REALTIME_MODELS.includes(model)) : [];
  const attempted = attempts.length ? ` Attempted: ${attempts.join(', ')}.` : '';
  const rollback = error?.usedFallback === true && attempts.length > 1
    ? ` Jasper retried on the rollback model (${attempts.at(-1)}), which was also refused.` : '';
  return `${providerLabel} cannot start because OpenAI refused access to the requested model.${attempted}${rollback} Check this OpenAI project's model access, or choose another provider in Model Settings. Your saved model choice was left unchanged.`;
}

// Both Realtime models are limited-access, so an OpenAI project can be entitled
// to one and not the other. Returns the model a refused connect should retry
// on, or '' when retrying cannot help (same model, or a failure that is not
// about model access).
export function resolveOpenAIRealtimeFallbackModel(selectedModel, fallbackModel, error) {
  const selected = String(selectedModel || '').trim();
  const fallback = String(fallbackModel || '').trim();
  if (!fallback || fallback === selected) return '';
  if (!isOpenAIRealtimeModelUnavailableError(error)) return '';
  return fallback;
}
