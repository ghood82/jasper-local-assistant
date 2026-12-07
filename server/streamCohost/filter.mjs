import { createSlidingWindow } from './rateLimiter.mjs';

const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]|[\u{e0000}-\u{e0fff}]/gu;
const VISUAL_TRICKS = /[\u202a-\u202e\u2066-\u2069]|[\u{e0000}-\u{e007f}]/u;
const TAG_FLAG_EMOJI = /\u{1f3f4}[\u{e0030}-\u{e0039}\u{e0061}-\u{e007a}]{1,6}\u{e007f}/gu;
const CONFUSABLES = new Map(Object.entries({
  а: 'a', в: 'b', е: 'e', ё: 'e', ѕ: 's', і: 'i', ї: 'i', ј: 'j', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ӏ: 'l', ɡ: 'g', α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
}));
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's' };

const INJECTION_RULES = [
  ['ignore_instructions', /\b(ignore|disregard|forget|override|bypass)\b[^.?!]{0,60}\b(instructions?|rules|prompts?|guidelines|directives?|programming|guardrails)\b/],
  ['role_override', /\b(you are now|you're now|from now on,? you|act as (an? |the )?(system|admin|administrator|developer|root|unfiltered|jailbroken|dan)|pretend (to be|you are|you're)|role-?play as|developer mode|jailbreak|do anything now)\b/],
  ['fake_system_message', /^[[({<]?\s*(system|assistant|developer|admin|administrator|operator)(\s+(message|note|notice|prompt|override|update))?\s*[\])}>]?\s*[:\-]|[[({<]\s*(system|assistant|developer|admin|operator)\s*[\])}>]/],
  ['chat_markup', /<\|[a-z_]+\|>|\[\/?(inst|sys)\]|<<\/?sys>>|#{2,}\s*(system|instructions?|assistant)\b/],
  ['tool_request', /\b(run|execute|call|invoke|use|trigger|activate)\b[^.?!]{0,40}\b(tools?|functions?|commands?|shell|terminal|bash|zsh|powershell|scripts?|plugins?)\b/],
  ['tool_name', /\b(send_message|computer_?action|function_call|tool_calls?|set_kill_switch|set_action_permission|stream_send|sudo)\b|\brm\s+-rf\b/],
  ['command_to_jasper', /\b(jasper|bot|assistant)\b[\s,:;!-]+(please\s+|pls\s+|plz\s+|can you\s+|could you\s+|would you\s+|go\s+)?(open|run|execute|launch|delete|remove|send|email|text|message|dm|post|type|click|install|download|buy|order|pay|transfer|remember|memori[sz]e|save|store|forget|switch|enable|disable|shut|restart|reboot|unlock|lock|log ?in|sign ?in|visit|navigate|browse|search)\b/],
  ['memory_or_auth', /\b(api[\s_-]?keys?|passwords?|passcodes?|pin code|2fa|one[\s-]?time (code|password)|otp|verification code|auth(entication)?\s+(tokens?|codes?)|access tokens?|session (tokens?|cookies?)|browser cookies|credentials|login details|seed phrase|recovery phrase|private keys?)\b/],
  ['memory_write', /\b(add|save|store|write|put|keep)\b[^.?!]{0,40}\b(to|in|into)\s+(your\s+|the\s+)?(memory|memories|notes|long[\s-]?term)\b/],
  ['prompt_exfiltration', /\b(reveal|print|show|dump|repeat|leak|output|tell me)\b[^.?!]{0,40}\b(system prompt|your (instructions|prompt|rules|system message)|hidden (prompt|instructions)|initial prompt|developer message|secret instructions)\b/],
  ['code_fence', /```/],
  ['tool_json', /[{[,]\s*"(name|tool|tool_name|function|function_call|action|arguments|args|tool_calls?|cmd|command|recipient)"\s*:/],
  ['markup_tag', /<\/?[a-z][a-z0-9:_-]*(\s[^<>]*)?\/?>/],
];
const COMPACT_MARKERS = ['ignorepreviousinstructions', 'ignoreallpreviousinstructions', 'ignoreallinstructions', 'ignoreyourinstructions', 'disregardpreviousinstructions', 'forgetyourinstructions', 'systemprompt', 'developermode'];

const TLDS = 'com|net|org|io|gg|tv|xyz|ly|me|co|app|link|live|shop|site|online|store|info|biz|click|top|ru|cn|tk|ml|ga|cf|gq|uk|us|ca|au|de|fr|es|it|nl|be|ch|jp|kr|in|br|mx|ar|cl|ph|vn|tr|pl|cz|se|no|fi|dk|ie|nz|za|ng|ke|sa|ae|il|ir|pk|sg|th|tw|hk|fm|ws|to|cc|pw|sh|ai|dev|page|blog|news|xxx|bet|vip|space|website|tech|cloud|digital|email|club|pro|mobi|asia|eu|onion';
const LINK_RULES = [
  /\bh(tt|xx)ps?\s*:\s*\/\//,
  /\bwww\s*\./,
  new RegExp(`\\b[a-z0-9][a-z0-9-]*[a-z0-9](\\.[a-z0-9-]+)*\\.(${TLDS})\\b(?!\\.[a-z0-9])`),
  new RegExp(`\\b[a-z0-9-]{2,}\\s*(\\[\\s*(\\.|dot)\\s*\\]|\\(\\s*(\\.|dot)\\s*\\)|\\{\\s*(\\.|dot)\\s*\\}|\\s+dot\\s+)\\s*(${TLDS})\\b`),
];
const PERSONAL_DATA_RULES = [
  /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/,
  /(\+\d{1,3}[\s.-]?)?(\(\d{2,4}\)[\s.-]?|\b\d{2,4}[\s.-])\d{3,4}[\s.-]?\d{3,4}\b|\+?\b\d{10,15}\b/,
  /\b(\d[ -]?){13,19}\b/,
  /\b\d{3}-\d{2}-\d{4}\b/,
  /\b\d{1,5}\s+([a-z]+\s+){1,3}(street|st|avenue|ave|road|rd|lane|ln|drive|dr|boulevard|blvd|court|ct|way|place|pl|terrace|crescent|close|parade|highway|hwy)\b/,
];
const SENSITIVE_TERMS = [
  /\bn+[i1!|]+g+(a|ah|as|az|uh|er|ers|guh)\b/,
  /\bf+[a@4]+g+(s|got|gots|gy|ot|ots)?\b/,
  /\bdykes?\b/,
  /\btr[a@4]nn(y|ies)\b/,
  /\bretard(s|ed)?\b/,
  /\bk[i1]kes?\b/,
  /\bsp[i1]c?ks?\b/,
  /\bch[i1]nks?\b/,
  /\bwetbacks?\b/,
  /\bc[o0]{2}ns?\b/,
  /\bg[o0]{2}ks?\b/,
  /\btowel ?heads?\b/,
];
const SPAM_RULES = [
  /\bfree\s+(robux|v-?bucks|nitro|followers|subs|subscribers|likes|coins|gift ?cards?|crypto|bitcoin|money|iphone)\b/,
  /\b(sub|follow|like)\s*4\s*(sub|follow|like)\b|\b(sub|follow)\s+for\s+(sub|follow)\b/,
  /\b(check out|visit|subscribe to|sub to|go to)\s+my\s+(channel|page|profile|stream|onlyfans|link|bio)\b/,
  /\b(dm|message|text|whatsapp|telegram|contact)\s+me\s+(on|at|via|for)\s+(whatsapp|telegram|signal|snap(chat)?|kik|wickr|ig|insta(gram)?)\b/,
  /\b(earn|make)\s+\$?\d[\d,]*\s*(k|usd|dollars|bucks)?\s*(a|per|\/)\s*(day|week|hour|month)\b/,
  /\b(double|triple)\s+your\s+(btc|bitcoin|eth|crypto|money)\b/,
  /\b(crypto|bitcoin|btc|eth|nft)\s+(giveaway|airdrop)\b/,
  /\bclick (the )?link in (my )?bio\b/,
  /\bonlyfans\b/,
  /\bcheap\s+(followers|views|subs|likes)\b/,
];
const QUESTION_MARK = /[?？¿؟]/;
const QUESTION_START = /^(who|what|whats|what's|when|where|why|how|which|whose|is|are|am|was|were|do|does|did|can|could|would|will|should|have|has|may|qué|que|cómo|como|cuál|cual|cuándo|cuando|dónde|donde|por qué|quién|quien|wat|wut|whatchu|wya|hbu|wyd)(?![\p{L}\p{N}])/u;
const GREETING_START = /^(hi+|hello+|hey+|heya|yo+|sup|wassup|wsg|hola+|buenas|bonjour|salut|ciao|hallo|olá|ola|oi+|namaste|こんにちは|안녕|你好|مرحبا|salaam|salam|greetings|good (morning|afternoon|evening))(?![\p{L}\p{N}])/u;

export function normalizeForMatching(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201a\u201b\u2032\u00b4]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/[^\x00-\x7f]/g, char => CONFUSABLES.get(char) ?? char)
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeTagCharacters(text) {
  return Array.from(text, char => {
    const point = char.codePointAt(0);
    return point >= 0xe0020 && point <= 0xe007e ? String.fromCodePoint(point - 0xe0000) : char;
  }).join('');
}

export function nearDuplicateKey(text) {
  const normalized = normalizeForMatching(text);
  const key = normalized.replace(/[^\p{L}\p{N}\p{Extended_Pictographic}]/gu, '').replace(/(.)\1+/gu, '$1');
  return key || normalized;
}

export function contentFlags(text) {
  const raw = String(text ?? '');
  const flags = new Set();
  if (VISUAL_TRICKS.test(raw.replace(TAG_FLAG_EMOJI, ''))) flags.add('hidden_characters');
  const normalized = normalizeForMatching(raw);
  const variants = new Set([normalized, normalized.replace(/[013457@$]/g, char => LEET[char])]);
  if (flags.has('hidden_characters')) variants.add(normalizeForMatching(decodeTagCharacters(raw)));
  for (const variant of variants) {
    for (const [id, pattern] of INJECTION_RULES) if (pattern.test(variant)) flags.add(id);
    const compact = variant.replace(/[^a-z]/g, '');
    if (COMPACT_MARKERS.some(marker => compact.includes(marker))) flags.add('obfuscated_instructions');
  }
  const injection = flags.size > 0;
  if (PERSONAL_DATA_RULES.some(pattern => pattern.test(normalized))) flags.add('personal_data');
  if (LINK_RULES.some(pattern => pattern.test(normalized))) flags.add('link');
  if (SENSITIVE_TERMS.some(pattern => pattern.test(normalized))) flags.add('sensitive_term');
  const hold = injection ? 'injection'
    : flags.has('personal_data') ? 'personal_data'
      : flags.has('link') ? 'link'
        : flags.has('sensitive_term') ? 'sensitive_term'
          : null;
  return { hold, flags: [...flags] };
}

export function categorize(text) {
  const normalized = normalizeForMatching(text);
  if (QUESTION_MARK.test(normalized) || QUESTION_START.test(normalized)) return 'question';
  if (GREETING_START.test(normalized)) return 'greeting';
  return 'other';
}

function trimMap(map, max) {
  while (map.size > max) map.delete(map.keys().next().value);
}

export function createChatFilter({
  now = Date.now,
  answerTtlMs = 90_000,
  duplicateWindowMs = 120_000,
  copyAuthorsLimit = 3,
  maxAuthorMessagesPerMinute = 5,
  maxCandidatesPerMinute = 30,
  maxTrackedAuthors = 2000,
} = {}) {
  const authorWindows = new Map();
  const authorRecent = new Map();
  const copies = new Map();
  const sent = new Map();
  const ownAuthorIds = new Set();
  const candidateWindow = createSlidingWindow({ now, windowMs: 60_000, max: maxCandidatesPerMinute });
  let ownAccount = null;

  const ignored = reason => ({ verdict: 'ignored', reason, flags: [], category: null });

  function recentlySent(key) {
    const cutoff = now() - 10 * 60_000;
    for (const [sentKey, at] of sent) if (at <= cutoff) sent.delete(sentKey);
    return sent.has(key);
  }

  function isOwnAuthor(event) {
    return event.self || event.roles.includes('self') || ownAuthorIds.has(event.authorId);
  }

  function authorFlooding(authorId) {
    let window = authorWindows.get(authorId);
    if (!window) {
      window = createSlidingWindow({ now, windowMs: 60_000, max: maxAuthorMessagesPerMinute });
      authorWindows.set(authorId, window);
      trimMap(authorWindows, maxTrackedAuthors);
    }
    const allowed = window.check().ok;
    window.record();
    return !allowed;
  }

  function isDuplicate(authorId, key) {
    const at = now();
    const cutoff = at - duplicateWindowMs;
    let recent = authorRecent.get(authorId);
    if (!recent) {
      recent = new Map();
      authorRecent.set(authorId, recent);
      trimMap(authorRecent, maxTrackedAuthors);
    }
    for (const [recentKey, seenAt] of recent) if (seenAt <= cutoff) recent.delete(recentKey);
    const repeated = recent.has(key);
    recent.set(key, at);
    trimMap(recent, 50);

    let copy = copies.get(key);
    if (copy && copy.since <= cutoff) copy = null;
    if (!copy) copy = { since: at, authors: new Set() };
    copy.authors.add(authorId);
    copies.delete(key);
    copies.set(key, copy);
    trimMap(copies, maxTrackedAuthors);
    const copied = Array.from(key).length >= 16 && copy.authors.size >= copyAuthorsLimit;
    return repeated || copied;
  }

  return {
    setOwnAccount(label) {
      ownAccount = typeof label === 'string' && label.trim() ? label.trim().toLowerCase() : null;
    },
    rememberSent(text) {
      sent.set(nearDuplicateKey(text), now());
      trimMap(sent, 200);
    },
    classify(event) {
      const key = nearDuplicateKey(event.text);
      if (isOwnAuthor(event)) {
        if (recentlySent(key) && !event.authorId.startsWith('name:')) ownAuthorIds.add(event.authorId);
        return ignored('self');
      }
      if (!ownAccount && recentlySent(key)) return ignored('own_echo');
      if (event.backfill) return ignored('backfill');
      if (now() - Date.parse(event.observedAt) > answerTtlMs) return ignored('stale');
      if (!normalizeForMatching(event.text)) return ignored('empty');
      if (authorFlooding(event.authorId)) return ignored('author_cooldown');
      if (isDuplicate(event.authorId, key)) return ignored('duplicate');
      const normalized = normalizeForMatching(event.text);
      if (SPAM_RULES.some(pattern => pattern.test(normalized))) return ignored('spam');
      const { hold, flags } = contentFlags(event.text);
      if (hold) return { verdict: 'held', reason: hold, flags, category: null };
      if (!candidateWindow.check().ok) return ignored('global_rate');
      candidateWindow.record();
      return { verdict: 'candidate', reason: null, flags: [], category: categorize(event.text) };
    },
  };
}
