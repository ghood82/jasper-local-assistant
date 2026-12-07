export const ELEVENLABS_FAST_VOICE_VALUE = 'ElevenLabs Fast';
export const ELEVENLABS_SMOOTH_VOICE_VALUE = 'ElevenLabs Smooth';
export const ELEVENLABS_SPAM_CALLER_VOICE_VALUE = 'Spam Caller (ElevenLabs)';

const ELEVENLABS_VOICE_VALUES = new Set([
  'ElevenLabs',
  'Jarvis (British)',
  ELEVENLABS_SMOOTH_VOICE_VALUE,
  ELEVENLABS_FAST_VOICE_VALUE,
  ELEVENLABS_SPAM_CALLER_VOICE_VALUE,
]);

const MODE_SETTINGS = {
  standard: {
    forceMinChars: 48,
    maxChunkChars: 180,
    flushWaitMs: 650,
    allowPhraseBreaks: false,
    allowTerminalSentenceBoundary: true,
  },
  fast: {
    forceMinChars: 40,
    maxChunkChars: 120,
    flushWaitMs: 320,
    allowPhraseBreaks: false,
    allowTerminalSentenceBoundary: true,
  },
};

const COMMON_ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'sr',
  'jr',
  'st',
  'vs',
  'etc',
  'approx',
  'no',
  'fig',
  'dept',
  'inc',
  'ltd',
  'co',
]);

const normalizeLatencyMode = mode => (mode === 'fast' ? 'fast' : 'standard');

export const isElevenLabsVoiceName = voiceName => (
  ELEVENLABS_VOICE_VALUES.has(String(voiceName || '').trim())
);

export const getElevenLabsLatencyModeForVoice = voiceName => (
  String(voiceName || '').trim() === ELEVENLABS_FAST_VOICE_VALUE ? 'fast' : 'standard'
);

export const getElevenLabsSegmentationConfig = mode => MODE_SETTINGS[normalizeLatencyMode(mode)];

const previousWord = (buffer, punctuationIndex) => {
  const left = buffer.slice(0, punctuationIndex).trimEnd();
  const match = left.match(/([A-Za-z]+)$/);
  return match ? match[1].toLowerCase() : '';
};

const isDecimalPoint = (buffer, index) => (
  buffer[index] === '.' && /\d/.test(buffer[index - 1] || '') && /\d/.test(buffer[index + 1] || '')
);

const isAbbreviationPoint = (buffer, index) => {
  if (buffer[index] !== '.') return false;
  const word = previousWord(buffer, index);
  if (COMMON_ABBREVIATIONS.has(word)) return true;
  const nearby = buffer.slice(Math.max(0, index - 8), index + 1).toLowerCase();
  return /\b(?:e\.g|i\.e|u\.s|u\.k|a\.m|p\.m)\.$/.test(nearby);
};

const sentenceBoundaryIndex = (buffer, allowTerminalBoundary) => {
  for (let index = 0; index < buffer.length; index += 1) {
    const char = buffer[index];
    if (char !== '.' && char !== '?' && char !== '!') continue;
    if (isDecimalPoint(buffer, index) || isAbbreviationPoint(buffer, index)) continue;

    let end = index + 1;
    while (end < buffer.length && /["')\]]/.test(buffer[end])) end += 1;

    if (end >= buffer.length) {
      if (allowTerminalBoundary) return end;
      continue;
    }

    if (/\s/.test(buffer[end])) return end;
  }

  return -1;
};

const phraseBoundaryIndex = buffer => {
  const match = buffer.match(/[,;:]\s+/);
  return match?.index === undefined ? -1 : match.index + match[0].length;
};

const wordBoundaryAtOrBefore = (buffer, maxIndex, minIndex) => {
  const lastSpace = buffer.lastIndexOf(' ', maxIndex);
  return lastSpace >= minIndex ? lastSpace + 1 : maxIndex;
};

export const findElevenLabsSegmentCut = (
  buffer,
  {
    latencyMode = 'standard',
    force = false,
    final = false,
  } = {},
) => {
  const text = String(buffer || '');
  if (!text.trim()) return -1;
  if (final) return text.length;

  const settings = getElevenLabsSegmentationConfig(latencyMode);
  const sentenceIndex = sentenceBoundaryIndex(text, settings.allowTerminalSentenceBoundary);
  if (sentenceIndex > 0) return sentenceIndex;

  if (settings.allowPhraseBreaks && text.length >= settings.forceMinChars) {
    const phraseIndex = phraseBoundaryIndex(text);
    if (phraseIndex > 0) return phraseIndex;
  }

  // Note: timer-driven force flushes intentionally do not cut unfinished
  // thoughts below maxChunkChars (see elevenlabs-segmentation-smoke.mjs);
  // they are spoken by the final flush when the turn completes.
  if (text.length >= settings.maxChunkChars) {
    return wordBoundaryAtOrBefore(text, settings.maxChunkChars, settings.forceMinChars);
  }

  return -1;
};

export const takeElevenLabsSegment = (
  buffer,
  options = {},
) => {
  const cutIndex = findElevenLabsSegmentCut(buffer, options);
  if (cutIndex <= 0) return null;

  const text = String(buffer || '');
  const segment = text.slice(0, cutIndex).trim();
  if (!segment) return null;

  const rest = text.slice(cutIndex).trimStart();
  return {
    segment,
    rest,
    cutIndex,
    reason: options.final
      ? 'final_flush'
      : options.force
        ? 'forced_flush'
        : 'boundary',
  };
};

export const normalizeElevenLabsStreamingLatency = value => {
  const trimmed = String(value || '').trim();
  if (!trimmed) return '';
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 4) return '';
  return String(parsed);
};
