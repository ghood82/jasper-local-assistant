import assert from 'node:assert/strict';
import { backupSearchRoute, searchCliReferences } from '../server/cliReferenceSearch.mjs';

const requests = [];
const summaries = [];
const route = { provider: 'gemini-subscription', model: 'default' };
const router = {
  routeFor: async component => { assert.equal(component, 'brain'); return route; },
  completeWithRoute: async (selected, args) => {
    assert.equal(selected, route);
    summaries.push(args);
    return '{"answer":"Fixture planets have two moons.","citations":[2,2]}';
  },
};
const payload = { query: { pages: [
  { index: 2, pageid: 42, title: 'Planet', extract: 'A fixture planet has two moons.', url: 'https://unused.example' },
  { index: 1, pageid: 7, title: 'Moon', extract: 'Fixture moon definition.' },
] } };
const fetchImpl = async (url, options) => {
  requests.push(String(url));
  assert.equal(url.origin, 'https://en.wikipedia.org');
  assert.equal(url.searchParams.get('gsrsearch'), 'fixture question');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);
  return Response.json(payload);
};
assert.equal(await backupSearchRoute(false, router, 'gemini-subscription'), route);
assert.deepEqual(await backupSearchRoute(true, router, 'openai'), { provider: 'openai' });
await assert.rejects(backupSearchRoute(false, router, 'openai'), /provider changed/);
await assert.rejects(backupSearchRoute(true, router, 'gemini-subscription'), /provider changed/);
assert.equal(requests.length, 0);
const result = await searchCliReferences('  fixture\nquestion  ', router, fetchImpl);
assert.equal(requests.length, 1);
assert.equal(summaries.length, 1);
assert.equal(JSON.parse(summaries[0].prompt).articles[1].extract, payload.query.pages[0].extract);
assert.deepEqual(result.sources, [{ title: 'Planet', url: 'https://en.wikipedia.org/?curid=42' }]);
assert.equal(result.text, 'I searched English Wikipedia. Fixture planets have two moons.');
assert.equal(result.provider, route.provider);

for (const selected of [null, { provider: 'custom' }, { provider: 'openai' }, { provider: 'chatgpt-subscription', needsSetup: true }]) {
  await assert.rejects(searchCliReferences('fixture question', { routeFor: async () => selected }, fetchImpl), /selected CLI login/);
}
assert.equal(requests.length, 1, 'other routes trigger no public lookup');
for (const [response, message] of [
  [new Response('rate limit', { status: 429 }), /unavailable/],
  [Response.json({ error: { code: 'maxlag' } }), /could not complete/],
  [Response.json({ query: { pages: [] } }), /no reference article/],
  [new Response(' '.repeat(64 * 1024)), /too large/],
]) {
  await assert.rejects(searchCliReferences('fixture', router, async () => response), message);
}
assert.equal(summaries.length, 1, 'only retrieved extracts are summarized');
for (const reply of ['{"answer":"Unverified","citations":[3]}', '{"answer":"","citations":[]}', 'plain model output']) {
  await assert.rejects(searchCliReferences('fixture question', { ...router, completeWithRoute: async () => reply }, fetchImpl), /support an answer|unreadable/);
}
let tries = 0;
await assert.rejects(searchCliReferences('fixture question', { ...router, completeWithRoute: async () => {
  tries++;
  throw new Error('fixture CLI quota');
} }, fetchImpl), /fixture CLI quota/);
assert.equal(tries, 1);
console.log('CLI reference search, source attribution, and failure handling passed.');
