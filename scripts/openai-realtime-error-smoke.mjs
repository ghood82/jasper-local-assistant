import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {
  buildOpenAIRealtimeModelUnavailableMessage,
  buildOpenAIRealtimeQuotaMessage,
  getOpenAIRealtimeErrorMessage,
  isOpenAIRealtimeModelUnavailableError,
  isOpenAIRealtimeProvider,
  isOpenAIRealtimeQuotaError,
  resolveOpenAIRealtimeFallbackModel,
} from '../utils/openAIRealtimeErrors.js';

const pastedSdpError = 'OpenAI Realtime SDP negotiation failed (HTTP 429): You exceeded your current quota, please check your plan and billing details.';

assert.equal(isOpenAIRealtimeQuotaError(pastedSdpError), true);
assert.equal(isOpenAIRealtimeQuotaError(new Error(pastedSdpError)), true);
assert.equal(isOpenAIRealtimeQuotaError({ message: pastedSdpError }), true);
assert.equal(isOpenAIRealtimeQuotaError('OpenAI Realtime SDP negotiation failed: microphone permission denied'), false);
assert.equal(isOpenAIRealtimeQuotaError('OpenAI Realtime SDP negotiation failed (HTTP 401): invalid api key'), false);

assert.equal(isOpenAIRealtimeProvider('openai-realtime'), true);
assert.equal(isOpenAIRealtimeProvider('openai-realtime-elevenlabs'), true);
assert.equal(isOpenAIRealtimeProvider('gemini-live'), false);

assert.match(
  buildOpenAIRealtimeQuotaMessage('openai-realtime-elevenlabs'),
  /OpenAI \+ ElevenLabs cannot connect/,
);
assert.match(
  buildOpenAIRealtimeQuotaMessage('openai-realtime'),
  /OpenAI Realtime cannot connect/,
);
assert.match(buildOpenAIRealtimeQuotaMessage('openai-realtime'), /out of credits/, 'quota message says plainly what is wrong');
assert.match(buildOpenAIRealtimeQuotaMessage('openai-realtime'), /Google Live/, 'quota message offers the working alternative');
assert.equal(getOpenAIRealtimeErrorMessage(new Error('quota')), 'quota');

const openAIRealtimeSource = await fs.readFile('services/openAIRealtimeService.ts', 'utf8');
assert.match(
  openAIRealtimeSource,
  /createResponse:\s*!this\.wakeOnly\s*&&\s*!this\.transcriptionOnly\s*&&\s*!useNewJarvisCue/,
  'OpenAI wake listener must not create model responses for ambient speech; local transcript matching handles wake words',
);
assert.match(openAIRealtimeSource, /OpenAI Realtime Ownership Warning:/, 'overlapping response requests should be attributable in diagnostics');
assert.match(openAIRealtimeSource, /origin: 'server_vad_or_tool'/, 'automatic Realtime responses should have an explicit trace origin');
assert.match(openAIRealtimeSource, /input_audio_buffer\.speech_started/);
assert.match(openAIRealtimeSource, /input_audio_buffer\.speech_stopped/);

// Model-access failures must be recognised for either Realtime model, because
// the rollback model is the one that fails once the default has been refused.
const localAgentSuffix = ' (action=openai_realtime_client_secret, requestId=req-1)';
for (const model of ['gpt-realtime-2.1', 'gpt-realtime-2']) {
  assert.equal(
    isOpenAIRealtimeModelUnavailableError(`The model \`${model}\` does not exist or you do not have access to it.${localAgentSuffix}`),
    true,
    `${model} access failure should be classified as model-unavailable`,
  );
  assert.equal(
    isOpenAIRealtimeModelUnavailableError(new Error(`Project proj_1 does not have access to model ${model}.${localAgentSuffix}`)),
    true,
  );
  assert.equal(
    isOpenAIRealtimeModelUnavailableError(`Your organization must be verified to use the model ${model}.${localAgentSuffix}`),
    true,
  );
  assert.equal(
    isOpenAIRealtimeModelUnavailableError(`You do not have permission to use model ${model}.${localAgentSuffix}`),
    true,
  );
}

// Failures that merely mention Realtime must not be rerouted to model access.
assert.equal(isOpenAIRealtimeModelUnavailableError(pastedSdpError), false);
assert.equal(isOpenAIRealtimeModelUnavailableError('OpenAI Realtime SDP negotiation failed: microphone permission denied'), false);
assert.equal(isOpenAIRealtimeModelUnavailableError('Incorrect api key provided for gpt-realtime-2.1'), false);
assert.equal(isOpenAIRealtimeModelUnavailableError('The JASPER Local Agent did not return an OpenAI Realtime client secret.'), false);
assert.equal(isOpenAIRealtimeModelUnavailableError(''), false);

assert.match(
  buildOpenAIRealtimeModelUnavailableMessage('openai-realtime', { attemptedModels: ['gpt-realtime-2.1', 'gpt-realtime-2'], usedFallback: true }),
  /OpenAI Realtime cannot start.*rollback model \(gpt-realtime-2\)/s,
);
assert.match(
  buildOpenAIRealtimeModelUnavailableMessage('openai-realtime-elevenlabs'),
  /OpenAI \+ ElevenLabs cannot start/,
);

// A refused default model rolls back to the configured fallback...
const modelRefused = new Error(`The model \`gpt-realtime-2.1\` does not exist or you do not have access to it.${localAgentSuffix}`);
assert.equal(
  resolveOpenAIRealtimeFallbackModel('gpt-realtime-2.1', 'gpt-realtime-2', modelRefused),
  'gpt-realtime-2',
);
// ...but never onto the model that was just refused,
assert.equal(resolveOpenAIRealtimeFallbackModel('gpt-realtime-2', 'gpt-realtime-2', modelRefused), '');
// never with no fallback configured,
assert.equal(resolveOpenAIRealtimeFallbackModel('gpt-realtime-2.1', '', modelRefused), '');
// and never for failures a different model cannot fix.
for (const unrelated of [
  pastedSdpError,
  'OpenAI Realtime SDP negotiation failed: microphone permission denied',
  'Incorrect api key provided for gpt-realtime-2.1',
  'The JASPER Local Agent did not return an OpenAI Realtime client secret.',
]) {
  assert.equal(resolveOpenAIRealtimeFallbackModel('gpt-realtime-2.1', 'gpt-realtime-2', unrelated), '');
}

// The connect path must run that rollback itself instead of dead-ending on a
// model this OpenAI account cannot reach.
assert.match(openAIRealtimeSource, /private async mintClientSecret\(/, 'client secret minting should be centralised so it can retry');
assert.match(
  openAIRealtimeSource,
  /resolveOpenAIRealtimeFallbackModel\(\s*requestedModel,\s*configuredFallback,/,
  'the configured rollback model must actually be read at connect time',
);
assert.match(openAIRealtimeSource, /if \(!fallbackModel\) throw withOpenAIRealtimeAttemptDetails/, 'connect must still fail when no rollback applies');
assert.match(openAIRealtimeSource, /started on rollback model/, 'a successful rollback should be visible in the session log');

const single = buildOpenAIRealtimeModelUnavailableMessage('openai-realtime', { attemptedModels: ['gpt-realtime-2'], usedFallback: false });
assert.doesNotMatch(single, /retried|rollback model|no Realtime model/);
assert.match(single, /Attempted: gpt-realtime-2/);
assert.doesNotMatch(buildOpenAIRealtimeModelUnavailableMessage('openai-realtime', 'gpt-realtime-2'), /retried|rollback model/);
console.log('OpenAI Realtime error handling checks passed.');
