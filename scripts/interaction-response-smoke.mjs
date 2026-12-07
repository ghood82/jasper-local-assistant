import assert from 'node:assert/strict';
import { assertInteractionCompleted, interactionSources, interactionText } from '../server/ai/interactionResponse.mjs';

const citations = [
  { type: 'url_citation', url: 'https://openai.com/news', title: 'OpenAI news' },
  { type: 'url_citation', url: 'https://openai.com/news', title: 'Duplicate' },
  { type: 'url_citation', url: 'https://anthropic.com/news' },
  { type: 'url_citation', url: 'not a url' },
  { type: 'url_citation' },
  { type: 'file_citation', url: 'https://ignored.example' },
];
const expectedSources = [
  { title: 'OpenAI news', url: 'https://openai.com/news' },
  { title: 'anthropic.com', url: 'https://anthropic.com/news' },
  { title: 'not a url', url: 'not a url' },
];

// Shape 1: flat `outputs` (thoughts and search calls are ignored).
const flat = {
  status: 'completed',
  outputs: [
    { type: 'thought' },
    { type: 'google_search_call', id: 'c1' },
    { type: 'text', text: 'Headlines. ', annotations: citations },
    { type: 'text', text: '___JSON_START___{}___JSON_END___' },
  ],
};
// Shape 2: `steps[].content` on model_output steps.
const stepped = {
  status: 'completed',
  steps: [
    { type: 'thought' },
    { type: 'google_search_call', content: [{ type: 'text', text: 'must be ignored' }] },
    { type: 'model_output', content: [{ type: 'text', text: 'Headlines. ', annotations: citations }] },
    { type: 'model_output', content: [{ type: 'text', text: '___JSON_START___{}___JSON_END___' }] },
  ],
};
for (const [name, interaction] of [['outputs', flat], ['steps', stepped]]) {
  assert.equal(interactionText(interaction), 'Headlines. ___JSON_START___{}___JSON_END___', `${name}: text`);
  assert.deepEqual(interactionSources(interaction), expectedSources, `${name}: sources`);
}

// Empty and malformed responses never throw.
for (const value of [undefined, null, {}, { outputs: 'x', steps: 'y' }, { steps: [null, { type: 'model_output' }] }]) {
  assert.equal(interactionText(value), '');
  assert.deepEqual(interactionSources(value), []);
}

// Sources are capped at 12.
const many = { outputs: [{ type: 'text', text: 'x', annotations: Array.from({ length: 20 }, (_, i) => ({ type: 'url_citation', url: `https://example.com/${i}` })) }] };
assert.equal(interactionSources(many).length, 12);

// Only a completed (or status-less) interaction is usable.
assertInteractionCompleted({ status: 'completed' });
assertInteractionCompleted({});
for (const status of ['incomplete', 'failed', 'cancelled', 'in_progress', 'requires_action']) {
  assert.throws(() => assertInteractionCompleted({ status }), new RegExp(`status "${status}"`));
}

console.log('Interaction response smoke checks passed.');
