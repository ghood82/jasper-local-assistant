const NON_ENGLISH_SCRIPT_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\u0400-\u04ff\u0600-\u06ff\u0900-\u097f]/;
const LATIN_DIACRITIC_RE = /[\u00c0-\u024f]/;

const COMMON_ENGLISH_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'but',
  'can',
  'do',
  'for',
  'from',
  'go',
  'have',
  'i',
  "i'm",
  'in',
  'is',
  'it',
  "it's",
  'me',
  'my',
  'not',
  'of',
  'on',
  'or',
  'right',
  'so',
  'that',
  "that's",
  'the',
  'this',
  'to',
  'we',
  'what',
  'which',
  'with',
  'you',
  // Common short conversational replies. Without these, the <=3 word
  // heuristic below deletes real lines like "Sounds good" or "Yes absolutely"
  // from meeting and call transcripts.
  'yes',
  'yeah',
  'yep',
  'okay',
  'ok',
  'sure',
  'good',
  'great',
  'fine',
  'thanks',
  'thank',
  'please',
  'hello',
  'hi',
  'hey',
  'bye',
  'sounds',
  'agreed',
  'agree',
  'got',
  'will',
  'was',
  'were',
  'they',
  'he',
  'she',
  'all',
  'one',
  'next',
  'done',
  'stop',
  'start',
  'wait',
  'now',
  'then',
  'here',
  'there',
  'well',
  'exactly',
  'absolutely',
  'perfect',
  'everyone',
  'question',
]);

const COMMON_NON_ENGLISH_NOISE = [
  'terima kasih',
  'fran denna',
  'från denna',
  'merci',
  'gracias',
  'danke',
  'grazie',
  'obrigado',
  'subtitles',
  '字幕',
];

const normalizeForLanguageFilter = (text: string) => (
  text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\w'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
);

const hasEnglishSignal = (text: string) => {
  const words = normalizeForLanguageFilter(text).split(/\s+/).filter(Boolean);
  if (words.some(word => COMMON_ENGLISH_WORDS.has(word))) return true;
  return /\b(i'm|i've|i'll|don't|can't|won't|that's|it's|we're|you're)\b/i.test(text);
};

export const isLikelyNonEnglishTranscriptNoise = (text: string) => {
  const trimmed = String(text || '').trim();
  if (!trimmed) return true;

  if (NON_ENGLISH_SCRIPT_RE.test(trimmed)) return true;

  const normalized = normalizeForLanguageFilter(trimmed);
  if (COMMON_NON_ENGLISH_NOISE.some(phrase => normalized.includes(normalizeForLanguageFilter(phrase)))) {
    return true;
  }

  const wordCount = normalized.split(/\s+/).filter(Boolean).length;
  if (wordCount <= 4 && LATIN_DIACRITIC_RE.test(trimmed) && !hasEnglishSignal(trimmed)) return true;
  if (wordCount <= 3 && !hasEnglishSignal(trimmed)) return true;

  return false;
};

export const filterTranscriptLines = (lines: string[]) => (
  lines
    .map(line => String(line || '').trim())
    .filter(Boolean)
    .filter(line => !isLikelyNonEnglishTranscriptNoise(line))
);
