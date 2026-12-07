/**
 * Web search through OpenAI's Responses API, used when the interface's own
 * Gemini search cannot serve. Kept apart from the local agent so the request
 * and the reading of the reply can be tested without starting it.
 *
 * What comes back is text from the open web: the caller must treat it as
 * untrusted (the agent lists this action in its injection gate).
 */

export const WEB_SEARCH_QUERY_MAX_LENGTH = 400;
export const WEB_SEARCH_MAX_SOURCES = 6;
// Short enough that the agent's injection screen reads all of it.
export const WEB_SEARCH_ANSWER_MAX_LENGTH = 4000;

/** The query as it will be sent: one line, bounded, or '' when there is nothing to search for. */
export const normalizeWebSearchQuery = (query) => String(query ?? '')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, WEB_SEARCH_QUERY_MAX_LENGTH);

/**
 * The Responses API request for one search. `tool_choice` makes the search
 * mandatory and `store: false` asks OpenAI not to keep the exchange. Pass
 * `reasoning: false` for a text model that rejects the reasoning setting.
 */
export function buildWebSearchRequest(query, model, { reasoning = true } = {}) {
  return {
    model,
    input: [
      'Search the web for the question below and answer it for someone who is listening, not reading.',
      'Use two to four plain sentences. No markdown, no lists, no links or site names in brackets.',
      'If the results do not answer it, say so.',
      '',
      `Question: ${normalizeWebSearchQuery(query)}`,
    ].join('\n'),
    tools: [{ type: 'web_search' }],
    tool_choice: 'required',
    store: false,
    // A spoken answer is waiting on this: look it up, do not deliberate.
    ...(reasoning ? { reasoning: { effort: 'low' } } : {}),
  };
}

/** True when the provider rejected the request because of its reasoning setting, not for any other reason. */
export const isUnsupportedReasoningError = (error) => {
  const message = String(error?.message || '');
  return /\breasoning(?:\.effort)?\b/i.test(message)
    && /\b(?:unsupported|not supported|unknown parameter|unrecognized|invalid parameter|does not support)\b/i.test(message);
};

export const isWebUrl = (value) => {
  try {
    return ['http:', 'https:'].includes(new URL(String(value)).protocol);
  } catch {
    return false;
  }
};

/** The spoken answer with any link markup the model added anyway taken back out. */
export const plainAnswer = (text) => String(text || '')
  // [label](https://…) and ([label](https://…)) become the label, or nothing for a bare citation.
  .replace(/\s*\(\[[^\]]*\]\(https?:\/\/(?:[^()\s]|\([^()\s]*\))+\)\)/g, '')
  .replace(/\[([^\]]*)\]\(https?:\/\/(?:[^()\s]|\([^()\s]*\))+\)/g, '$1')
  // The space a removed citation leaves before the full stop, not the one in ".NET".
  .replace(/[ \t]+([.,;:!?])(?=\s|$)/g, '$1')
  .replace(/\s+/g, ' ')
  .trim();

/**
 * Reads a Responses API reply into `{ text, sources }`. Sources are the
 * pages the answer cites: web addresses only, each once, in the order cited.
 */
export function readWebSearchResponse(response) {
  const texts = [];
  const sources = [];
  const seen = new Set();

  for (const item of response?.output || []) {
    if (item?.type !== 'message') continue;
    for (const content of item.content || []) {
      if (typeof content?.text === 'string') texts.push(content.text);
      for (const annotation of content?.annotations || []) {
        if (annotation?.type !== 'url_citation' || !isWebUrl(annotation.url)) continue;
        const url = String(annotation.url);
        if (seen.has(url)) continue;
        seen.add(url);
        sources.push({
          title: String(annotation.title || new URL(url).hostname).replace(/\s+/g, ' ').trim().slice(0, 140),
          url,
        });
      }
    }
  }

  const fallbackText = typeof response?.output_text === 'string' ? response.output_text : '';
  const answer = (texts.length ? texts.join(' ') : fallbackText).slice(0, WEB_SEARCH_ANSWER_MAX_LENGTH * 2);
  return {
    text: plainAnswer(answer).slice(0, WEB_SEARCH_ANSWER_MAX_LENGTH),
    sources: sources.slice(0, WEB_SEARCH_MAX_SOURCES),
  };
}
