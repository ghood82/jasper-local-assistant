import assert from 'node:assert/strict';
import {
  getHudHeadlines,
  mergeHeadlineStories,
  parseFeedXml,
} from '../server/hudHeadlines.mjs';

const rssFixture = `<?xml version="1.0"?>
<rss version="2.0">
  <channel>
    <title>Tech Test</title>
    <item>
      <title>OpenAI ships a new AI agent for work</title>
      <link>https://example.com/openai-agent</link>
      <pubDate>Tue, 26 May 2026 10:00:00 GMT</pubDate>
      <description><![CDATA[The launch focuses on agentic workflows.]]></description>
    </item>
    <item>
      <title>Sports scores from last night</title>
      <link>https://example.com/sports</link>
      <description>Not relevant.</description>
    </item>
  </channel>
</rss>`;

const atomFixture = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Research Test</title>
  <entry>
    <title>Anthropic releases new model safety notes</title>
    <link href="https://example.com/anthropic-safety" rel="alternate" />
    <updated>2026-05-26T11:00:00Z</updated>
    <summary>Model governance and AI safety update.</summary>
  </entry>
</feed>`;

const parsedRss = parseFeedXml(rssFixture, { feedUrl: 'https://example.com/rss' });
assert.equal(parsedRss.length, 2);
assert.equal(parsedRss[0].source, 'Tech Test');
assert.equal(parsedRss[0].title, 'OpenAI ships a new AI agent for work');

const parsedAtom = parseFeedXml(atomFixture, { feedUrl: 'https://example.com/atom' });
assert.equal(parsedAtom.length, 1);
assert.equal(parsedAtom[0].url, 'https://example.com/anthropic-safety');

const merged = mergeHeadlineStories([parsedRss, parsedAtom, [parsedRss[0]]], { topic: 'ai', limit: 8 });
assert.equal(merged.length, 2, 'filters non-AI stories and dedupes repeated URLs');
assert.deepEqual(merged.map(story => story.title), [
  'OpenAI ships a new AI agent for work',
  'Anthropic releases new model safety notes',
]);

let fetchCount = 0;
const fetchImpl = async (url) => {
  fetchCount += 1;
  if (String(url).includes('broken')) throw new Error('network down');
  return {
    ok: true,
    text: async () => rssFixture,
  };
};

const env = { JASPER_NEWS_RSS_URLS: 'https://example.com/rss,https://example.com/broken' };
const first = await getHudHeadlines({
  topic: 'ai',
  limit: 8,
  env,
  fetchImpl,
  now: () => 1000,
});
assert.equal(first.ok, true);
assert.equal(first.stale, false);
assert.equal(first.stories.length, 1);
assert.match(first.message, /Some feeds failed/);

const second = await getHudHeadlines({
  topic: 'ai',
  limit: 8,
  env,
  fetchImpl: async () => {
    throw new Error('all feeds down');
  },
  now: () => 2000,
});
assert.equal(second.ok, true);
assert.equal(second.stale, false, 'fresh cache is returned until the five minute refresh window expires');
assert.equal(second.stories.length, 1);
assert.equal(fetchCount, 2);

const stale = await getHudHeadlines({
  topic: 'ai',
  limit: 8,
  env,
  fetchImpl: async () => {
    throw new Error('all feeds down');
  },
  now: () => 1000 + (6 * 60 * 1000),
});
assert.equal(stale.ok, true);
assert.equal(stale.stale, true);
assert.equal(stale.stories.length, 1);

console.log('hud-headlines-smoke: ok');
