/**
 * Camera and screen questions are answered by Gemini when Jasper runs on the
 * Gemini runtime. When Gemini cannot serve a request (overloaded, over quota,
 * model withdrawn, network down), that same request is sent through the local
 * agent's vision action instead. That is OpenAI vision unless the owner has
 * saved a vision ("Eyes") route, in which case it is the routed provider; the
 * answer says which, so the user is told where the snapshot really went.
 *
 * Two limits keep this narrow:
 * - Only "the provider cannot serve this right now" counts. A request Gemini
 *   refused or rejected (bad input, a safety block, a bad key) is not passed
 *   to another provider.
 * - Gemini is tried first on every question. Nothing here remembers that
 *   Gemini was down, so a snapshot only goes elsewhere when that very request
 *   has just failed.
 *
 * Plain JavaScript so the smoke tests and the local agent can import it
 * without a TypeScript step.
 */

/** The HTTP status carried by an error, whichever field holds a number. */
const httpStatusOf = (error) => [error?.status, error?.code]
  .map(Number)
  .find(value => Number.isFinite(value) && value >= 400);

/**
 * Marks an error as Gemini having answered, just not with what was asked for:
 * a refusal, an empty reply. Such a request is never passed to another
 * provider, whatever its text contains.
 */
export const notAGeminiOutage = (error) => Object.assign(error, { geminiAnswered: true });

/** Why Gemini could not serve a request, or null if the failure is not one to fall back from. */
export function classifyGeminiVisionFailure(error, depth = 0) {
  if (error?.geminiAnswered) return null;
  const message = String(error?.message ?? error ?? '');
  const status = httpStatusOf(error);

  if (status) {
    if (status === 429) return 'quota';
    if (status === 503) return 'overloaded';
    if (status === 500 || status === 502 || status === 504) return 'unavailable';
    // A withdrawn or renamed model, not a missing file or other resource.
    if (status === 404 && /\bmodels?\b/i.test(message)) return 'unavailable';
    return null;
  }

  // No status survived: go by the API's own status names and stock phrases,
  // matched exactly so ordinary words ("internal policy", "unavailable in
  // your country") do not count.
  if (/\bRESOURCE_EXHAUSTED\b|exceeded your current quota/.test(message)) return 'quota';
  if (/\bUNAVAILABLE\b|model is overloaded|currently experiencing high demand/.test(message)) return 'overloaded';
  if (/"status":\s*"INTERNAL"|\bDEADLINE_EXCEEDED\b|502 Bad Gateway|504 Gateway Time-?out/.test(message)) return 'unavailable';
  if (/\bNOT_FOUND\b[\s\S]*\bmodels?\//.test(message) || /\bmodels\/[\w.-]+ is (?:no longer available|not found)/.test(message)) return 'unavailable';
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') return 'network';
  if (/^(?:TypeError: )?(?:Failed to fetch|fetch failed|NetworkError when attempting to fetch resource\.?)$/.test(message.trim())) return 'network';
  if (/\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND)\b/.test(message)) return 'network';
  // An error that wraps another is judged by what it wraps.
  const cause = error?.cause;
  return cause && cause !== error && depth < 3 ? classifyGeminiVisionFailure(cause, depth + 1) : null;
}

const FAILURE_LABELS = {
  quota: 'Gemini is over quota',
  overloaded: 'Gemini is overloaded',
  unavailable: 'Gemini is unavailable',
  network: 'Gemini could not be reached',
};

/** A short, plain description of a failure kind, for logs and on-screen notes. */
export const describeGeminiVisionFailure = (kind) => FAILURE_LABELS[kind] || 'Gemini is unavailable';

const PROVIDER_LABELS = {
  openai: 'OpenAI',
  'chatgpt-subscription': 'your ChatGPT subscription',
  anthropic: 'Anthropic',
  'claude-subscription': 'your Claude subscription',
  'gemini-subscription': 'your Google Gemini subscription',
  gemini: 'Gemini',
  google: 'Gemini',
  openrouter: 'OpenRouter',
  groq: 'Groq',
  ollama: 'Ollama',
  lmstudio: 'LM Studio',
  custom: 'your custom provider',
};

/** A display name for the provider the local agent's vision action used. */
export const describeVisionProvider = (provider) => {
  const id = String(provider || 'openai').trim().toLowerCase();
  return PROVIDER_LABELS[id] || id.replace(/[^\w .-]/g, '').slice(0, 40) || 'OpenAI';
};

/**
 * Answers a vision question with Gemini, falling back to the local agent's
 * vision action when Gemini cannot serve it.
 *
 * `askGemini` resolves to `{ text }`; `askAgent` to `{ text, model, provider }`.
 * The result always has `provider`. When the agent answered it also has
 * `fellBack: true` and `reason`: why Gemini did not.
 *
 * Web search falls back the same way; `what` names the kind of request in the
 * error raised when both providers fail.
 */
export async function answerVisionWithFallback({ askGemini, askAgent }, { what = 'vision' } = {}) {
  let geminiError;
  try {
    return { ...(await askGemini()), provider: 'gemini', fellBack: false };
  } catch (error) {
    geminiError = error;
  }

  const kind = classifyGeminiVisionFailure(geminiError);
  if (!kind) throw geminiError;

  try {
    const answer = await askAgent();
    return { ...answer, provider: String(answer?.provider || 'openai'), fellBack: true, reason: kind };
  } catch (agentError) {
    const failure = new Error(
      `${describeGeminiVisionFailure(kind)}, and the fallback ${what} request through the local agent also failed: ${agentError?.message || 'unknown error'}`,
    );
    failure.cause = geminiError;
    throw failure;
  }
}

const CAMERA_FAILURES = [
  [['NotAllowedError', 'PermissionDeniedError', 'SecurityError'], 'denied', 'Camera unavailable: camera access was denied. Allow camera access for Jasper, then ask again.'],
  [['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'], 'no-device', 'Camera unavailable: no camera was found.'],
  [['NotReadableError', 'TrackStartError', 'AbortError'], 'busy', 'Camera unavailable: the camera could not be started. Another app may be using it.'],
  [['TypeError'], 'unsupported', 'Camera unavailable: camera access is not available in this window.'],
];

/**
 * Why the camera could not be opened, from the error `getUserMedia` raised.
 * Every message starts "Camera unavailable" so no failure reads as a success.
 */
export function describeCameraFailure(error) {
  const name = String(error?.name || '');
  const known = CAMERA_FAILURES.find(([names]) => names.includes(name));
  if (known) return { kind: known[1], name, message: known[2] };
  return { kind: 'error', name, message: `Camera unavailable: the camera could not be opened${name ? ` (${name.replace(/[^\w]/g, '').slice(0, 40)})` : ''}.` };
}

export const VISION_IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const VISION_IMAGES_MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const VISION_IMAGES_MAX_COUNT = 6;

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const sniffImageType = (base64) => {
  const head = atob(base64.slice(0, 24));
  const byte = index => head.charCodeAt(index);
  if (byte(0) === 0xff && byte(1) === 0xd8 && byte(2) === 0xff) return 'image/jpeg';
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  return '';
};

/**
 * Checks the images given to the local agent's vision action before any of
 * them is sent to a provider: base64 JPEG, PNG or WebP, no more than
 * VISION_IMAGES_MAX_COUNT of them, each within VISION_IMAGE_MAX_BYTES and all
 * together within VISION_IMAGES_MAX_TOTAL_BYTES. The type is read from the
 * image itself, so a wrong label is corrected and a non-image is refused.
 *
 * Returns `{ ok: true, images: [{ imageBase64, mimeType, label, bytes }] }`
 * or `{ ok: false, message }` naming what was wrong.
 */
export function normalizeVisionImages(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) return { ok: false, message: 'Visual image data is required.' };
  if (list.length > VISION_IMAGES_MAX_COUNT) {
    return { ok: false, message: `Too many images: at most ${VISION_IMAGES_MAX_COUNT} can be analysed at once.` };
  }
  const images = [];
  let total = 0;
  for (const [index, entry] of list.entries()) {
    const which = `Image ${index + 1}`;
    const imageBase64 = String(entry?.imageBase64 || '')
      .replace(/^data:[^,]*;base64,/i, '')
      .replace(/\s+/g, '');
    if (!imageBase64) return { ok: false, message: `${which} has no image data.` };
    if (imageBase64.length % 4 !== 0 || !BASE64.test(imageBase64)) {
      return { ok: false, message: `${which} is not valid base64 image data.` };
    }
    const bytes = (imageBase64.length / 4) * 3 - (imageBase64.endsWith('==') ? 2 : imageBase64.endsWith('=') ? 1 : 0);
    if (bytes > VISION_IMAGE_MAX_BYTES) {
      return { ok: false, message: `${which} is too large to analyse (${(bytes / 1048576).toFixed(1)} MB; the limit is ${VISION_IMAGE_MAX_BYTES / 1048576} MB).` };
    }
    const mimeType = sniffImageType(imageBase64);
    if (!mimeType) return { ok: false, message: `${which} is not a JPEG, PNG or WebP image.` };
    total += bytes;
    if (total > VISION_IMAGES_MAX_TOTAL_BYTES) {
      return { ok: false, message: `The images are too large to analyse together (the limit is ${VISION_IMAGES_MAX_TOTAL_BYTES / 1048576} MB).` };
    }
    images.push({
      imageBase64,
      mimeType,
      label: String(entry?.label || '').replace(/\s+/g, ' ').trim().slice(0, 120) || which,
      bytes,
    });
  }
  return { ok: true, images };
}
