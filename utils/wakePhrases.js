const WAKE_COMMAND_PREFIXES = ['please', 'can you', 'could you', 'would you'];
const EXPLICIT_WAKE_PHRASES = ['hey jasper', 'ok jasper', 'wake up jasper', 'jasper wake up', 'good morning wake up'];
const BARE_SLEEP_COMMANDS = ['go to sleep', 'stop listening', 'stand down', 'disconnect', 'shut down', 'goodbye'];
const DIRECTED_SLEEP_COMMANDS = [...BARE_SLEEP_COMMANDS, 'stop'];
const SLEEP_TRAILING_WORDS = ['please', 'now', 'for now', 'for a bit', 'for the night', 'until later', 'thanks', 'thank you'];

export const normalizeVoiceCommand = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/\bokay\b/g, 'ok')
    .replace(/[^\w\s']/g, ' ')
    .replace(/\bja\s+sper\b/g, 'jasper')
    .replace(/\bjas\s+per\b/g, 'jasper')
    .replace(/\bjasp\s+er\b/g, 'jasper')
    .replace(/\s+/g, ' ')
    .trim();

const stripCommandPrefix = (text) => {
  let command = text.trim();
  for (const prefix of WAKE_COMMAND_PREFIXES) {
    const pattern = new RegExp(`^${prefix}\\s+`, 'i');
    command = command.replace(pattern, '').trim();
  }
  return command;
};

const matchesSleepCommand = (command, commands) => {
  const normalized = stripCommandPrefix(command).trim();
  for (const phrase of commands) {
    if (normalized === phrase) return true;
    for (const trailing of SLEEP_TRAILING_WORDS) {
      if (normalized === `${phrase} ${trailing}`) return true;
    }
  }
  return false;
};

export const hasExplicitSleepCommand = (text) => {
  const normalized = normalizeVoiceCommand(text);
  if (!normalized) return false;

  if (matchesSleepCommand(normalized, BARE_SLEEP_COMMANDS)) return true;

  const directed = normalized.match(/^(?:(?:hey|hi|ok|yo)\s+)?jasper\s+(.+)$/);
  if (directed) {
    return matchesSleepCommand(directed[1], DIRECTED_SLEEP_COMMANDS);
  }

  for (const phrase of BARE_SLEEP_COMMANDS) {
    if (normalized === `${phrase} jasper`) return true;
  }

  return false;
};

// Whole-word match so "ok jasper" does not fire inside "book jasper" and
// "hey jasper" does not fire inside "hey jaspersons".
const wholePhraseIndex = (text, phrase) => {
  const match = new RegExp(`\\b${phrase}\\b`).exec(text);
  return match ? match.index : -1;
};

export const findWakeMatch = (text) => {
  const normalized = normalizeVoiceCommand(text);
  const explicit = EXPLICIT_WAKE_PHRASES
    .map(phrase => ({ phrase, index: wholePhraseIndex(normalized, phrase) }))
    .filter(item => item.index !== -1)
    .sort((a, b) => a.index - b.index || b.phrase.length - a.phrase.length)[0];

  if (explicit) {
    return {
      detected: true,
      phrase: explicit.phrase,
      index: explicit.index,
      endIndex: explicit.index + explicit.phrase.length,
      reason: 'explicit',
    };
  }

  const directed = normalized.match(/\bjasper\b/);
  if (!directed || directed.index === undefined) {
    return { detected: false, phrase: '', index: -1, endIndex: -1, reason: 'explicit' };
  }

  const before = normalized.slice(0, directed.index).trim();
  const after = normalized.slice(directed.index + directed[0].length).trim();
  const hasAddressPrefix = /(^|\s)(hey|hi|ok|yo)$/.test(before);
  const hasCommandAfterName = /^(wake up|what|when|where|who|why|how|open|start|stop|read|show|search|find|tell|set|add|remind|call|text|send|create|save|record|check|list|run|can you|could you|would you|please)\b/.test(after);
  const startsWithName = directed.index === 0 && after.length > 0;

  if (hasAddressPrefix || hasCommandAfterName || startsWithName) {
    return {
      detected: true,
      phrase: 'jasper',
      index: directed.index,
      endIndex: directed.index + directed[0].length,
      reason: 'jasper-directed',
    };
  }

  return { detected: false, phrase: '', index: -1, endIndex: -1, reason: 'explicit' };
};

export const commandAfterWakeMatch = (text, match = findWakeMatch(text)) => {
  if (!match.detected) return '';
  const normalized = normalizeVoiceCommand(text);
  let remainder = normalized.slice(match.endIndex).trim();
  remainder = remainder.replace(/^wake up\s*/i, '').trim();
  if (/^(good morning\s*)?(wake up)?$/.test(remainder)) return '';
  return stripCommandPrefix(remainder);
};
