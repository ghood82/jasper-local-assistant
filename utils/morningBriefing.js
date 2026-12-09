import { normalizeVoiceCommand } from './wakePhrases.js';

export function localDateKey(timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function hasDeliverableMorningBriefing(briefing) {
  if (!briefing || typeof briefing !== 'object') return false;
  const briefingText = String(briefing.briefingText || '').trim();
  const storyCount = Array.isArray(briefing.stories) ? briefing.stories.length : 0;
  return Boolean(briefingText) && (briefing.status === 'ready' || storyCount > 0);
}

export function isRecoverableGeneratedMorningBriefing(briefing) {
  return briefing?.status === 'failed' && hasDeliverableMorningBriefing(briefing);
}

export function recoverGeneratedMorningBriefing(briefing, warning = '') {
  if (!isRecoverableGeneratedMorningBriefing(briefing)) return false;
  const existingWarning = String(briefing.postGenerationWarning || '').trim();
  const nextWarning = String(warning || briefing.error || '').trim();
  briefing.status = 'ready';
  briefing.error = '';
  if (nextWarning && !existingWarning) {
    briefing.postGenerationWarning = nextWarning;
  }
  return true;
}

export function shouldSkipMorningWakeRoutine(briefing, attemptedDateKey, todayKey) {
  return Boolean(briefing?.introPlayedAt) || Boolean(todayKey && attemptedDateKey === todayKey);
}

export function isMorningBriefingNewsReadRequest(text) {
  const normalized = normalizeVoiceCommand(text);
  if (!normalized) return false;

  const hasNewsTarget = /\b(news|headlines|headline highlights)\b/.test(normalized);
  const hasReadIntent = /\b(read|give|get|pull|start|run|do|play|tell|continue|hit|recap)\b/.test(normalized);
  return hasNewsTarget && hasReadIntent;
}

export function isMorningBriefingReadRequest(text) {
  const normalized = normalizeVoiceCommand(text);
  if (!normalized) return false;

  if (/\b(ai|morning)\s+(briefing|brief|headlines|news)\b/.test(normalized)) return true;
  if (/\b(ai news|headline highlights)\b/.test(normalized)) return true;

  const hasBriefingTarget = /\b(briefing|brief|headlines)\b/.test(normalized);
  const hasReadIntent = /\b(read|give|get|pull|start|run|do|play|tell|continue|hit|recap)\b/.test(normalized);
  return hasBriefingTarget && hasReadIntent;
}

export function isMorningBriefingChoiceAcceptance(text) {
  const normalized = normalizeVoiceCommand(text);
  if (!normalized) return false;
  if (isMorningBriefingReadRequest(normalized)) return true;

  return /^(yes|yeah|yep|yup|sure|ok|please|do it|go ahead|continue|read it|read them|give it|give them|hit it|lets do it|let's do it|sounds good)\b/.test(normalized);
}

export function summarizeMorningHeadlineTitle(title) {
  return String(title || '')
    .replace(/\s*[-–|]\s*(OpenAI|Anthropic|Google|DeepMind|Perplexity|Genspark|Midjourney|xAI|Grok|The Verge|TechCrunch|VentureBeat|MIT Technology Review).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function trimTrailingSoftWord(value) {
  return String(value || '')
    .replace(/[,:;—-]\s*$/, '')
    .replace(/\s+(and|or|but|with|for|to|of|in|on|at|by|from|into|about|amid|amidst|as|while)$/i, '')
    .trim();
}

export function compactMorningHeadlineTitle(title) {
  const cleanTitle = summarizeMorningHeadlineTitle(title);
  if (!cleanTitle) return '';

  const words = cleanTitle.split(/\s+/).filter(Boolean);
  if (words.length <= 18 && cleanTitle.length <= 150) return cleanTitle;

  const firstClause = cleanTitle.split(/\s*[,;:]\s*/)[0]?.trim();
  if (firstClause) {
    const clauseWords = firstClause.split(/\s+/).filter(Boolean);
    if (clauseWords.length >= 4 && clauseWords.length <= 18 && firstClause.length <= 150) {
      return trimTrailingSoftWord(firstClause);
    }
  }

  return trimTrailingSoftWord(words.slice(0, 18).join(' '));
}

export function cleanMorningBriefingJoke(value) {
  const cleaned = String(value || '')
    .replace(/^(joke|aside):\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[“"]|[”"]$/g, '');
  const firstSentence = cleaned.match(/^.+?[.!?](?:\s|$)/)?.[0]?.trim() || cleaned;
  const words = firstSentence.split(/\s+/).filter(Boolean);
  if (words.length > 24) return '';
  return trimTrailingSoftWord(firstSentence);
}

function headlineTopic(title) {
  const cleanTitle = summarizeMorningHeadlineTitle(title);
  const explicitNames = cleanTitle.match(/\b(OpenAI|Anthropic|Google|DeepMind|Gemini|Meta|Microsoft|NVIDIA|DeepSeek|Perplexity|Genspark|Midjourney|xAI|Grok|Apple|Amazon|Pope Leo XIV)\b/g);
  if (explicitNames?.length) return explicitNames[0];
  return cleanTitle.split(/\s+/).filter(Boolean).slice(0, 2).join(' ');
}

export function fallbackMorningBriefingAside(stories = []) {
  const topics = Array.from(new Set(
    stories
      .map(story => headlineTopic(story?.title))
      .filter(Boolean)
  )).slice(0, 4);

  if (topics.length >= 3) {
    return `Today's AI desk is juggling ${topics.slice(0, -1).join(', ')}, and ${topics.at(-1)} without pretending that is a normal sentence.`;
  }
  if (topics.length === 2) {
    return `Today's AI desk has ${topics[0]} and ${topics[1]} sharing the spotlight, which is one way to keep the humans busy.`;
  }
  if (topics.length === 1) {
    return `Today's AI desk is mostly circling ${topics[0]}, so at least the chaos has a name.`;
  }
  return 'The AI desk has updates ready, and for once the headline pile arrived with a label.';
}

export function composeMorningBriefingText(value, stories = [], generatedJoke = '') {
  const text = String(value || '')
    .replace(/^(good\s+(?:morning|afternoon|evening)(?:,\s*(?:sir|chief))?\.?\s*)/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  const headlineTitles = stories
    .map(story => compactMorningHeadlineTitle(story?.title))
    .filter(Boolean)
    .slice(0, 5);

  const joke = cleanMorningBriefingJoke(generatedJoke) || fallbackMorningBriefingAside(stories);

  if (headlineTitles.length >= 2) {
    const lead = headlineTitles.length === 2
      ? `Headlines: ${headlineTitles[0]}; and ${headlineTitles[1]}.`
      : `Headlines: ${headlineTitles.slice(0, -1).join('; ')}; and ${headlineTitles.at(-1)}.`;
    return `${lead} ${joke}`;
  }

  if (!text) return `Headlines are still forming, but AI news is moving quickly today. ${joke}`;

  const firstSentence = text.match(/^.+?[.!?](?:\s|$)/)?.[0]?.trim() || text;
  const words = firstSentence.split(/\s+/).filter(Boolean);
  const maxFirstSentenceWords = 35;
  const clippedWords = words.slice(0, maxFirstSentenceWords);
  const clipped = trimTrailingSoftWord(
    clippedWords.join(' ')
      .replace(/\s+(while|because|though|although|unless|despite)\s+\S+(?:\s+\S+){0,4}$/i, '')
  );
  const briefing = /[.!?]$/.test(clipped) ? clipped : `${clipped}.`;

  return `${briefing} ${joke}`;
}

function looksLikeHtmlPayload(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) return true;
  const head = new TextDecoder('utf-8', { fatal: false })
    .decode(new Uint8Array(buffer, 0, Math.min(96, buffer.byteLength)))
    .trimStart();
  return /^<!doctype\s+html\b|^<html\b/i.test(head);
}

export async function readOptionalMorningAudioBuffer(response) {
  if (!response || response.status === 404) return null;
  if (!response.ok) throw new Error(`Morning intro audio request failed (${response.status}).`);
  const contentType = String(response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
  if (contentType === 'text/html' || contentType === 'application/xhtml+xml') {
    return null;
  }
  const buffer = await response.arrayBuffer();
  if (!buffer || buffer.byteLength === 0 || looksLikeHtmlPayload(buffer)) return null;
  return buffer;
}
