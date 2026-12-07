import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as visionFallback from '../utils/visionFallback.js';

const {
  VISION_IMAGE_MAX_BYTES,
  VISION_IMAGES_MAX_COUNT,
  VISION_IMAGES_MAX_TOTAL_BYTES,
  answerVisionWithFallback,
  classifyGeminiVisionFailure,
  describeCameraFailure,
  describeGeminiVisionFailure,
  describeVisionProvider,
  normalizeVisionImages,
} = visionFallback;

const apiError = (status, statusText, message) => Object.assign(
  new Error(JSON.stringify({ error: { code: status, message, status: statusText } })),
  { name: 'ApiError', status },
);

// The three responses Gemini actually gave when the reference work was written.
const overloaded = () => apiError(503, 'UNAVAILABLE', 'This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.');
const overQuota = () => apiError(429, 'RESOURCE_EXHAUSTED', 'You exceeded your current quota, please check your plan and billing details.');
const modelGone = () => apiError(404, 'NOT_FOUND', 'This model models/gemini-2.5-flash is no longer available to new users.');

/* ---- which failures count -------------------------------------------------- */
assert.equal(classifyGeminiVisionFailure(overloaded()), 'overloaded');
assert.equal(classifyGeminiVisionFailure(overQuota()), 'quota');
assert.equal(classifyGeminiVisionFailure(modelGone()), 'unavailable');
assert.equal(classifyGeminiVisionFailure(apiError(500, 'INTERNAL', 'An internal error has occurred.')), 'unavailable');
assert.equal(classifyGeminiVisionFailure(apiError(504, 'DEADLINE_EXCEEDED', 'Deadline expired.')), 'unavailable');
assert.equal(classifyGeminiVisionFailure(new TypeError('Failed to fetch')), 'network');
assert.equal(classifyGeminiVisionFailure(new Error('fetch failed')), 'network');
assert.equal(classifyGeminiVisionFailure(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })), 'network');
assert.equal(classifyGeminiVisionFailure(new Error('connect ECONNREFUSED 142.250.0.1:443')), 'network');
// The same failures when only the text survives.
assert.equal(classifyGeminiVisionFailure(new Error('got status: 503 Service Unavailable. {"error":{"status":"UNAVAILABLE"}}')), 'overloaded');
assert.equal(classifyGeminiVisionFailure(new Error('{"error":{"status":"RESOURCE_EXHAUSTED","message":"You exceeded your current quota"}}')), 'quota');
assert.equal(classifyGeminiVisionFailure(new Error('{"error":{"code":500,"status": "INTERNAL"}}')), 'unavailable');
assert.equal(classifyGeminiVisionFailure('NOT_FOUND: models/gemini-9 is not found for API version v1beta'), 'unavailable');
// A numeric code counts when the status field holds a name.
assert.equal(classifyGeminiVisionFailure({ status: 'UNAVAILABLE', code: 503, message: 'x' }), 'overloaded');
// An error that wraps an outage is judged by what it wraps, but not forever.
assert.equal(classifyGeminiVisionFailure(Object.assign(new Error('wrapped'), { cause: new TypeError('Failed to fetch') })), 'network');
{
  const selfWrapped = new Error('loop');
  selfWrapped.cause = selfWrapped;
  assert.equal(classifyGeminiVisionFailure(selfWrapped), null);
}

// A request Gemini rejected or refused is not handed to another provider.
for (const refused of [
  apiError(400, 'INVALID_ARGUMENT', 'Unable to process input image.'),
  apiError(401, 'UNAUTHENTICATED', 'API key not valid.'),
  apiError(403, 'PERMISSION_DENIED', 'Permission denied.'),
  apiError(404, 'NOT_FOUND', 'File not found.'),
  apiError(408, 'REQUEST_TIMEOUT', 'Request timed out.'),
  apiError(413, 'PAYLOAD_TOO_LARGE', 'Request too large.'),
  // A name in `status` must not hide a numeric code that says "rejected".
  { status: 'INVALID_ARGUMENT', code: 400, message: 'Blocked by internal policy.' },
  // A status code decides when there is one, whatever words the message uses.
  apiError(400, 'INVALID_ARGUMENT', 'Request exceeded quota of 20 images; rate limit applies; UNAVAILABLE.'),
  new Error('The response was blocked due to SAFETY.'),
  // Ordinary words that happen to resemble status names.
  new Error('This feature is unavailable in your country.'),
  new Error('Blocked: internal policy violation.'),
  new Error('Vision is rate limited by your administrator policy'),
  new Error('The request timed out waiting for the camera.'),
  new Error('Network settings are managed by your organisation.'),
  // A failed load of the SDK is not Gemini being unreachable.
  new TypeError('Failed to fetch dynamically imported module: http://localhost:3000/node_modules/.vite/deps/@google_genai.js'),
  new Error('Camera access denied.'),
  new Error('Camera unavailable: no camera was found.'),
  new Error(''),
  null,
  undefined,
]) {
  assert.equal(classifyGeminiVisionFailure(refused), null, `no fallback for: ${refused?.message ?? refused}`);
}
// Gemini answered, just not usefully: never an outage, whatever the words say.
assert.equal(classifyGeminiVisionFailure(visionFallback.notAGeminiOutage(new Error('UNAVAILABLE'))), null);
assert.equal(classifyGeminiVisionFailure(visionFallback.notAGeminiOutage(Object.assign(new Error('x'), { status: 429 }))), null);

assert.equal(describeGeminiVisionFailure('quota'), 'Gemini is over quota');
assert.equal(describeGeminiVisionFailure('overloaded'), 'Gemini is overloaded');
assert.equal(describeGeminiVisionFailure('unavailable'), 'Gemini is unavailable');
assert.equal(describeGeminiVisionFailure('network'), 'Gemini could not be reached');
assert.equal(describeGeminiVisionFailure(undefined), 'Gemini is unavailable');

/* ---- naming where the snapshot went ----------------------------------------- */
// The local agent's vision action is OpenAI unless the owner saved a vision
// route; the label has to follow what the agent says it used.
assert.equal(describeVisionProvider('openai'), 'OpenAI');
assert.equal(describeVisionProvider(undefined), 'OpenAI', 'the agent reports no provider when it used OpenAI directly');
assert.equal(describeVisionProvider('anthropic'), 'Anthropic');
assert.equal(describeVisionProvider('Gemini'), 'Gemini');
assert.equal(describeVisionProvider('openrouter'), 'OpenRouter');
assert.equal(describeVisionProvider('ollama'), 'Ollama');
assert.equal(describeVisionProvider('lmstudio'), 'LM Studio');
assert.equal(describeVisionProvider('custom'), 'your custom provider');
assert.equal(describeVisionProvider('acme-vision'), 'acme-vision', 'an unknown provider is named as the agent named it');
assert.equal(describeVisionProvider('<b>x</b>'), 'bxb', 'and never rendered as markup');

/* ---- answering with the fallback ------------------------------------------- */
const harness = ({ gemini, agent }) => {
  const calls = [];
  return {
    calls,
    ask: () => answerVisionWithFallback({
      askGemini: async () => { calls.push('gemini'); return gemini(); },
      askAgent: async () => { calls.push('agent'); return agent(); },
    }),
  };
};
const geminiAnswer = () => ({ text: 'A red mug on a desk.' });
const openaiAnswer = () => ({ text: 'A red mug.', model: 'gpt-5.5', provider: 'openai' });

// Gemini healthy: nothing else is contacted.
{
  const { calls, ask } = harness({ gemini: geminiAnswer, agent: openaiAnswer });
  assert.deepEqual(await ask(), { text: 'A red mug on a desk.', provider: 'gemini', fellBack: false });
  assert.deepEqual(await ask(), { text: 'A red mug on a desk.', provider: 'gemini', fellBack: false });
  assert.deepEqual(calls, ['gemini', 'gemini'], 'no image goes anywhere else while Gemini works');
}

// Gemini cannot serve the request: the local agent answers that request, and says who answered.
for (const [failure, reason] of [[overloaded, 'overloaded'], [overQuota, 'quota'], [modelGone, 'unavailable'], [() => new TypeError('Failed to fetch'), 'network']]) {
  const { calls, ask } = harness({ gemini: () => { throw failure(); }, agent: openaiAnswer });
  assert.deepEqual(await ask(), { text: 'A red mug.', model: 'gpt-5.5', provider: 'openai', fellBack: true, reason });
  assert.deepEqual(calls, ['gemini', 'agent']);
}

// The answer carries the provider the agent actually used, so a saved vision
// route is not reported as OpenAI.
{
  const routed = harness({ gemini: () => { throw overloaded(); }, agent: () => ({ text: 'A mug.', model: 'claude-opus-5', provider: 'anthropic' }) });
  assert.deepEqual(await routed.ask(), { text: 'A mug.', model: 'claude-opus-5', provider: 'anthropic', fellBack: true, reason: 'overloaded' });
  const unlabelled = harness({ gemini: () => { throw overloaded(); }, agent: () => ({ text: 'A mug.', model: 'gpt-5.5' }) });
  assert.equal((await unlabelled.ask()).provider, 'openai', 'no provider from the agent means it used OpenAI directly');
}

// Nothing is remembered between questions. Gemini is tried first every time,
// so a snapshot only goes elsewhere when that very request has just failed,
// and the moment Gemini recovers it answers again.
{
  let healthy = false;
  const { calls, ask } = harness({ gemini: () => { if (!healthy) throw overQuota(); return geminiAnswer(); }, agent: openaiAnswer });
  assert.equal((await ask()).fellBack, true);
  assert.equal((await ask()).fellBack, true);
  assert.deepEqual(calls, ['gemini', 'agent', 'gemini', 'agent'], 'Gemini is asked first on every question, even straight after a failure');
  healthy = true;
  assert.deepEqual(await ask(), { text: 'A red mug on a desk.', provider: 'gemini', fellBack: false });
  assert.deepEqual(calls, ['gemini', 'agent', 'gemini', 'agent', 'gemini'], 'and answers again as soon as it can');
}
assert.doesNotMatch(readFileSync(new URL('../utils/visionFallback.js', import.meta.url), 'utf8'), /^(?:let|var)\s/m, 'no module-level "Gemini is down" state to drift or to be set from elsewhere');

// A request Gemini rejected is reported as it is and never forwarded.
for (const rejected of [
  apiError(400, 'INVALID_ARGUMENT', 'Unable to process input image.'),
  apiError(403, 'PERMISSION_DENIED', 'Permission denied.'),
  new Error('The response was blocked due to SAFETY.'),
]) {
  const { calls, ask } = harness({ gemini: () => { throw rejected; }, agent: openaiAnswer });
  await assert.rejects(ask, error => error === rejected);
  assert.deepEqual(calls, ['gemini'], `the image is not sent anywhere else: ${rejected.message}`);
}
// An empty Gemini answer is an answer, not a failure.
{
  const { calls, ask } = harness({ gemini: () => ({ text: '' }), agent: openaiAnswer });
  assert.deepEqual(await ask(), { text: '', provider: 'gemini', fellBack: false });
  assert.deepEqual(calls, ['gemini']);
}

// Both down: one clear error that names the fallback attempt and keeps the
// original, with the agent asked once. No description is made up.
{
  const geminiError = overloaded();
  const { calls, ask } = harness({ gemini: () => { throw geminiError; }, agent: () => { throw new Error('OpenAI is not set up.'); } });
  await assert.rejects(ask, error => {
    assert.equal(error.message, 'Gemini is overloaded, and the fallback vision request through the local agent also failed: OpenAI is not set up.');
    assert.equal(error.cause, geminiError);
    return true;
  });
  assert.deepEqual(calls, ['gemini', 'agent']);
}

/* ---- why the camera could not open ------------------------------------------ */
const domError = (name, message = 'x') => Object.assign(new Error(message), { name });
for (const [name, kind, words] of [
  ['NotAllowedError', 'denied', /access was denied/],
  ['SecurityError', 'denied', /access was denied/],
  ['NotFoundError', 'no-device', /no camera was found/],
  ['OverconstrainedError', 'no-device', /no camera was found/],
  ['NotReadableError', 'busy', /could not be started/],
  ['AbortError', 'busy', /could not be started/],
  ['TypeError', 'unsupported', /not available in this window/],
  ['WeirdError', 'error', /could not be opened \(WeirdError\)/],
  ['', 'error', /could not be opened\.$/],
]) {
  const described = describeCameraFailure(domError(name));
  assert.equal(described.kind, kind, name);
  assert.match(described.message, /^Camera unavailable: /, `${name}: every camera failure says the camera is unavailable`);
  assert.match(described.message, words, name);
  assert.equal(described.name, name);
}
assert.equal(describeCameraFailure(undefined).kind, 'error');
assert.doesNotMatch(describeCameraFailure(domError('<img src=x>')).message, /</, 'an odd error name is not rendered as markup');
assert.doesNotMatch(describeCameraFailure(domError('NotAllowedError', 'secret device label')).message, /secret device label/, 'browser error text, which can name devices, is not repeated');

/* ---- images given to the vision action -------------------------------------- */
const JPEG = '/9j/4AAAAAAAAAAAAAAAAAAAAAAAAAAA';
const PNG = 'iVBORw0KGgoAAAAAAAAAAAAAAAAAAAAA';
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 \0\0\0\0').toString('base64');
const GIF = Buffer.from('GIF89a\0\0\0\0\0\0\0\0\0\0\0\0').toString('base64');
const HTML = Buffer.from('<html><body>x</body></html>').toString('base64');
{
  const normalized = normalizeVisionImages([
    { imageBase64: JPEG, mimeType: 'image/jpeg', label: 'Camera  snapshot' },
    { imageBase64: `data:image/png;base64,${PNG}` },
    { imageBase64: WEBP, mimeType: 'image/jpeg' },
  ]);
  assert.equal(normalized.ok, true, normalized.message);
  assert.deepEqual(normalized.images.map(image => image.mimeType), ['image/jpeg', 'image/png', 'image/webp'], 'the type comes from the image, not the label it was given');
  assert.deepEqual(normalized.images.map(image => image.label), ['Camera snapshot', 'Image 2', 'Image 3']);
  assert.equal(normalized.images[0].bytes, 24);
  assert.equal(normalized.images[1].imageBase64, PNG, 'a data URL prefix is taken off');
}
for (const [entries, message] of [
  [[], /image data is required/],
  [undefined, /image data is required/],
  [[{ imageBase64: '' }], /^Image 1 has no image data\.$/],
  [[{ imageBase64: GIF, mimeType: 'image/gif' }], /^Image 1 is not a JPEG, PNG or WebP image\.$/],
  [[{ imageBase64: HTML, mimeType: 'image/jpeg' }], /^Image 1 is not a JPEG, PNG or WebP image\.$/],
  [[{ imageBase64: JPEG }, { imageBase64: 'not base64!' }], /^Image 2 is not valid base64 image data\.$/],
  [[{ imageBase64: `${JPEG}A` }], /not valid base64/],
  [Array.from({ length: VISION_IMAGES_MAX_COUNT + 1 }, () => ({ imageBase64: JPEG })), /Too many images: at most 6/],
]) {
  const refused = normalizeVisionImages(entries);
  assert.equal(refused.ok, false);
  assert.match(refused.message, message);
  assert.equal(refused.images, undefined, 'nothing is passed on when one image is refused');
}
{
  const bytesToBase64Length = bytes => Math.ceil(bytes / 3) * 4;
  const jpegOfLength = length => `${JPEG}${'A'.repeat(length - JPEG.length)}`;
  assert.equal(normalizeVisionImages([{ imageBase64: jpegOfLength(bytesToBase64Length(VISION_IMAGE_MAX_BYTES) - 4) }]).ok, true, 'just under the limit is analysed');
  const tooBig = normalizeVisionImages([{ imageBase64: jpegOfLength(bytesToBase64Length(VISION_IMAGE_MAX_BYTES) + 4) }]);
  assert.equal(tooBig.ok, false);
  assert.match(tooBig.message, /^Image 1 is too large to analyse \(8\.0 MB; the limit is 8 MB\)\.$/);
  const each = jpegOfLength(bytesToBase64Length(VISION_IMAGE_MAX_BYTES) - 4);
  const together = normalizeVisionImages([{ imageBase64: each }, { imageBase64: each }, { imageBase64: each }]);
  assert.equal(together.ok, false);
  assert.match(together.message, new RegExp(`too large to analyse together \\(the limit is ${VISION_IMAGES_MAX_TOTAL_BYTES / 1048576} MB\\)`));
}

// The local agent's vision action checks every image this way before any provider sees it.
assert.match(
  readFileSync(new URL('../server/localAgent.mjs', import.meta.url), 'utf8'),
  /const checked = normalizeVisionImages\(Array\.isArray\(args\.images\)[\s\S]{0,300}?if \(!checked\.ok\) return \{ ok: false, message: checked\.message \};/,
);

const agentSource = readFileSync(new URL('../server/localAgent.mjs', import.meta.url), 'utf8');
const visionHandlerSource = agentSource.slice(agentSource.indexOf('async function openAIVision('), agentSource.indexOf('\nasync function openAIWebSearch('));
const responseReaderSource = agentSource.slice(agentSource.indexOf('function textFromOpenAIResponse('), agentSource.indexOf('\nfunction imageFromOpenAIResponse('));
const createAgentVision = (modelRouter, openAIJson) => new Function(
  'normalizeVisionImages', 'modelRouter', 'openAIJson', 'currentOpenAITextModel',
  `${responseReaderSource}\n${visionHandlerSource}\nreturn openAIVision;`,
)(normalizeVisionImages, modelRouter, openAIJson, () => 'fixture-vision-model');

{
  const vision = createAgentVision({ completeIfRouted: async () => null }, async () => ({ output: [] }));
  const result = await vision({ question: 'Describe this image.', imageBase64: PNG });
  assert.equal(result.ok, false, 'the real agent vision handler must not invent successful analysis for an empty provider response');
  assert.match(result.message, /No visual analysis was returned/);
  assert.equal(result.text, undefined);
}

{
  const vision = createAgentVision({ completeIfRouted: async () => ({ text: ' \n ', route: { provider: 'fixture', model: 'fixture-model' } }) }, async () => { throw new Error('No unrequested fallback'); });
  const result = await vision({ question: 'Describe this image.', imageBase64: PNG });
  assert.equal(result.ok, false, 'an empty routed vision answer must not be reported as analysis');
  assert.match(result.message, /No visual analysis was returned/);
  assert.equal(result.text, undefined);
}

for (const routed of [false, true]) {
  const question = '  Keep "these words"\nand this whitespace.  \n';
  let providerCalls = 0;
  const assertPrompt = prompt => assert.ok(prompt.includes(`User question: ${question}\nImages:`), 'the real agent preserves the supplied upload question verbatim');
  const vision = createAgentVision({ completeIfRouted: async (purpose, request) => {
    assert.equal(purpose, 'vision');
    assertPrompt(request.prompt);
    assert.deepEqual(request.images, [{ mimeType: 'image/png', data: PNG }]);
    if (!routed) return null;
    providerCalls += 1;
    return { text: 'A red mug.', route: { provider: 'fixture', model: 'fixture-model' } };
  } }, async (endpoint, request) => {
    assert.equal(endpoint, 'responses');
    assertPrompt(request.input[0].content[0].text);
    assert.equal(request.input[0].content[1].image_url, `data:image/png;base64,${PNG}`);
    providerCalls += 1;
    return { output: [{ type: 'message', content: [{ type: 'output_text', text: 'A red mug.' }] }] };
  });
  const result = await vision({ question, imageBase64: PNG });
  assert.equal(result.ok, true);
  assert.equal(result.text, 'A red mug.');
  assert.equal(result.model, routed ? 'fixture-model' : 'fixture-vision-model');
  assert.equal(providerCalls, 1);
}

console.log('Vision fallback smoke checks passed.');
