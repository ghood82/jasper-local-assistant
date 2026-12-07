export const GEMINI_LIVE_MODEL_UNAVAILABLE_TITLE = 'Google Live model unavailable';

export const isGeminiVoiceProvider = provider => ['gemini-live', 'gemini-live-31', 'gemini-live-35-elevenlabs'].includes(provider);

export function isGeminiLiveModelUnavailableError(error) {
  const message = typeof error === 'string' ? error : String(error?.message || '');
  if (/api.?key|authentication|quota|billing|rate.limit|network|timed? ?out|timeout|service unavailable|internal error/i.test(message)) return false;
  // Match the model's identity/entitlement itself. Setup fields can be rejected
  // while naming the model; those still need the existing reduced-setup retry.
  const model = String.raw`(?:models/[\w.-]+|gemini[\w.-]+|(?:this |the )?model(?:\s+["']?gemini[\w.-]+["']?)?)`;
  return new RegExp(String.raw`\b${model}\s+(?:is\s+|was\s+)?(?:not found|does not exist|doesn't exist|not (?:available|enabled)(?:\s+(?:for|to)\b)|not supported for bidiGenerateContent)`, 'i').test(message)
    || /\bpermission denied for (?:this |the )?model\b/i.test(message)
    || /\baccess denied (?:for|to) (?:this |the )?model\b/i.test(message)
    || /\b(?:do|does) not have access to (?:this |the )?model\b/i.test(message)
    || /\bmodels\/[\w.-]+.*\bnot found for (?:this |the )?API version\b/i.test(message);
}

export function getGeminiLiveModelUnavailableNotice(error, provider) {
  if (!isGeminiVoiceProvider(provider) || !isGeminiLiveModelUnavailableError(error)) return null;
  return { type: 'info', info: { title: GEMINI_LIVE_MODEL_UNAVAILABLE_TITLE, description: buildGeminiLiveModelUnavailableMessage(provider) } };
}

export const isGeminiLiveModelUnavailableNotice = data => data?.type === 'info' && data.info?.title === GEMINI_LIVE_MODEL_UNAVAILABLE_TITLE;

export function buildGeminiLiveModelUnavailableMessage(provider) {
  const recovery = provider === 'gemini-live'
    ? 'Check this Google project’s model access or choose another provider in Model Settings.'
    : 'Check this Google project’s model access. You can manually choose Google Live 2.5 in Model Settings and try again; that model also requires access on your project.';
  return `Google Live could not use the selected model with this API project. ${recovery} Jasper left your saved voice choice unchanged.`;
}
