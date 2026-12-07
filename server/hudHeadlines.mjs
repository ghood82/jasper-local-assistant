import crypto from 'node:crypto';
import { XMLParser } from 'fast-xml-parser';
import { redact } from './security/logRedact.mjs';

export const HUD_HEADLINES_REFRESH_MS = 5 * 60 * 1000;

const DEFAULT_AI_NEWS_FEEDS = [
  'https://techcrunch.com/feed/',
  'https://venturebeat.com/category/ai/feed',
  'https://www.technologyreview.com/feed/',
];

const AI_KEYWORD_RE = /\b(ai|a\.i\.|artificial intelligence|machine learning|deep learning|llm|large language|foundation model|openai|anthropic|claude|gemini|deepmind|google ai|microsoft ai|copilot|meta ai|llama|nvidia|xai|grok|perplexity|mistral|agentic|ai agent|robotics)\b/i;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  cdataPropName: '#cdata',
  trimValues: true,
});

const cache = new Map();

const asArray = (value) => {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
};

const textFromNode = (value) => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    return String(value['#cdata'] || value['#text'] || value['@_href'] || value.href || '').trim();
  }
  return '';
};

export const cleanHeadlineText = (value) => textFromNode(value)
  .replace(/<[^>]*>/g, ' ')
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
  .replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/\s+/g, ' ')
  .trim();

const sourceFromFeed = (feedUrl, channelTitle = '') => {
  const explicit = cleanHeadlineText(channelTitle);
  if (explicit) return explicit.replace(/\s+-\s+Latest.*$/i, '').slice(0, 80);
  try {
    return new URL(feedUrl).hostname.replace(/^www\./, '');
  } catch {
    return 'AI news';
  }
};

const linkFromRssItem = (item) => {
  const direct = textFromNode(item?.link);
  if (direct) return direct;
  const guid = textFromNode(item?.guid);
  if (/^https?:\/\//i.test(guid)) return guid;
  return '';
};

const linkFromAtomEntry = (entry) => {
  const links = asArray(entry?.link);
  const alternate = links.find(link => !link?.['@_rel'] || link?.['@_rel'] === 'alternate') || links[0];
  return textFromNode(alternate);
};

const publishedFromItem = (item) => cleanHeadlineText(item?.pubDate || item?.published || item?.updated || item?.['dc:date']);

const storyId = (url, title, source) => (
  crypto.createHash('sha1').update(`${url || ''}\n${title}\n${source}`).digest('hex').slice(0, 16)
);

export function parseFeedXml(xml, { feedUrl = '', sourceFallback = '' } = {}) {
  const parsed = parser.parse(xml || '');
  const rssChannel = parsed?.rss?.channel;
  const atomFeed = parsed?.feed;

  if (rssChannel) {
    const source = sourceFromFeed(feedUrl, rssChannel.title || sourceFallback);
    return asArray(rssChannel.item)
      .map(item => {
        const title = cleanHeadlineText(item?.title);
        const url = linkFromRssItem(item);
        return {
          id: storyId(url, title, source),
          title,
          source,
          url,
          publishedAt: publishedFromItem(item),
          summary: cleanHeadlineText(item?.description || item?.summary || item?.['content:encoded']).slice(0, 260),
        };
      })
      .filter(story => story.title && story.url);
  }

  if (atomFeed) {
    const source = sourceFromFeed(feedUrl, atomFeed.title || sourceFallback);
    return asArray(atomFeed.entry)
      .map(entry => {
        const title = cleanHeadlineText(entry?.title);
        const url = linkFromAtomEntry(entry);
        return {
          id: storyId(url, title, source),
          title,
          source,
          url,
          publishedAt: publishedFromItem(entry),
          summary: cleanHeadlineText(entry?.summary || entry?.content).slice(0, 260),
        };
      })
      .filter(story => story.title && story.url);
  }

  return [];
}

export function mergeHeadlineStories(feedStoryGroups, { topic = 'ai', limit = 8 } = {}) {
  const seen = new Set();
  const merged = [];
  const normalizedLimit = Math.max(1, Math.min(20, Number(limit) || 8));

  for (const story of feedStoryGroups.flat()) {
    const relevanceText = `${story.title} ${story.summary || ''}`;
    if (topic === 'ai' && !AI_KEYWORD_RE.test(relevanceText)) continue;
    const key = (story.url || story.title).toLowerCase().replace(/[?#].*$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(story);
    if (merged.length >= normalizedLimit) break;
  }

  return merged;
}

export function resolveHudNewsFeedUrls(env = process.env) {
  const configured = String(env.JASPER_NEWS_RSS_URLS || '')
    .split(',')
    .map(url => url.trim())
    .filter(Boolean);
  return configured.length ? configured : DEFAULT_AI_NEWS_FEEDS;
}

export async function getHudHeadlines({
  topic = 'ai',
  limit = 8,
  env = process.env,
  now = () => Date.now(),
  fetchImpl = globalThis.fetch,
} = {}) {
  const key = `${topic}:${limit}`;
  const cached = cache.get(key);
  const currentTime = now();

  if (cached && cached.nextRefreshAtMs > currentTime) {
    return cached.response;
  }

  if (typeof fetchImpl !== 'function') {
    const fallback = cached?.response || {
      ok: true,
      topic,
      refreshedAt: new Date(currentTime).toISOString(),
      nextRefreshAt: new Date(currentTime + HUD_HEADLINES_REFRESH_MS).toISOString(),
      stale: true,
      stories: [],
      message: 'Fetch is unavailable in this runtime.',
    };
    return { ...fallback, stale: true };
  }

  const feedUrls = resolveHudNewsFeedUrls(env);
  const failures = [];
  const storyGroups = await Promise.all(feedUrls.map(async feedUrl => {
    try {
      const response = await fetchImpl(feedUrl, {
        headers: {
          'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.2',
          'User-Agent': 'JASPER-HUD/1.0 (+local workspace assistant)',
        },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return parseFeedXml(await response.text(), { feedUrl });
    } catch (error) {
      failures.push(`${feedUrl}: ${redact(error instanceof Error ? error.message : String(error), 200)}`);
      return [];
    }
  }));

  const stories = mergeHeadlineStories(storyGroups, { topic, limit });
  const refreshedAtMs = currentTime;
  const response = {
    ok: true,
    topic,
    refreshedAt: new Date(refreshedAtMs).toISOString(),
    nextRefreshAt: new Date(refreshedAtMs + HUD_HEADLINES_REFRESH_MS).toISOString(),
    stale: false,
    stories,
    ...(failures.length ? { message: `Some feeds failed: ${failures.slice(0, 2).join('; ')}` } : {}),
  };

  if (stories.length || !cached) {
    cache.set(key, {
      nextRefreshAtMs: refreshedAtMs + HUD_HEADLINES_REFRESH_MS,
      response,
    });
    return response;
  }

  return {
    ...cached.response,
    stale: true,
    message: failures.length ? `Using cached headlines. ${failures.slice(0, 2).join('; ')}` : 'Using cached headlines.',
  };
}
