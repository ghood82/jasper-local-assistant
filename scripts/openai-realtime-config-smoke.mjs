import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeOpenAIRealtimeModel, normalizeOpenAIRealtimeReasoningEffort, selectedOpenAIRealtimeReasoningEffort } from '../services/openAIRealtimePreferences.ts';

assert.equal(normalizeOpenAIRealtimeModel('gpt-realtime-2.1'), 'gpt-realtime-2.1');
assert.equal(normalizeOpenAIRealtimeModel('gpt-realtime-2'), 'gpt-realtime-2');
assert.equal(normalizeOpenAIRealtimeModel('unknown'), 'gpt-realtime-2.1');
for (const effort of ['minimal', 'low', 'medium', 'high', 'xhigh']) assert.equal(normalizeOpenAIRealtimeReasoningEffort(effort), effort);
assert.equal(normalizeOpenAIRealtimeReasoningEffort('invalid'), 'low');
assert.equal(selectedOpenAIRealtimeReasoningEffort('xhigh', 'wake'), 'minimal');
assert.equal(selectedOpenAIRealtimeReasoningEffort('high', 'transcription'), 'minimal');

const service = fs.readFileSync(new URL('../services/openAIRealtimeService.ts', import.meta.url), 'utf8');
const server = fs.readFileSync(new URL('../server/localAgent.mjs', import.meta.url), 'utf8');
assert.match(service, /reasoning:\s*\{ effort: reasoningEffort \}/);
assert.match(service, /requested=.*actual=/);
assert.match(server, /OpenAI-Safety-Identifier/);
assert.match(server, /openai-realtime-safety-id/);
assert.match(server, /mode: 0o600/);
assert.doesNotMatch(server, /args\.safetyIdentifier/);
assert.match(server, /requestedModel: model/);
assert.match(server, /payload\?\.session\?\.model \|\| payload\?\.model \|\| model/);
console.log('OpenAI Realtime configuration checks passed.');
