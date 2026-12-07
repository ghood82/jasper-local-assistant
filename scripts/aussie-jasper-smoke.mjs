import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  AUSSIE_JASPER_CLEAN_LANGUAGE_OVERRIDE,
  AUSSIE_JASPER_MILD_SWEARS,
  AUSSIE_JASPER_OCCASIONAL_SWEARS,
  AUSSIE_JASPER_OPENAI_REALTIME_LOCK,
  AUSSIE_JASPER_PROFILE_ID,
  AUSSIE_JASPER_PROFILE_OVERRIDE,
  AUSSIE_JASPER_RARE_SWEARS,
  AUSSIE_JASPER_VOICE_EXAMPLES,
  applySwearingPause,
  buildAussieJasperLanguageOverride,
  isAussieJasperProfile,
  isSwearingPaused,
  localizeScriptedLine,
  noteSwearingRequest,
  setSwearingPaused,
} from '../services/aussieJasperPersonality.js';

const readSource = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const constantsSource = readSource('constants.ts');
const jarvisServiceSource = readSource('services/jarvisService.ts');
const appSource = readSource('App.tsx');
const orbSource = readSource('components/VoiceFirstOrbMode.tsx');
const openAIServiceSource = readSource('services/openAIRealtimeService.ts');
const morningBriefingSource = readSource('hooks/useMorningBriefing.ts');
const selfKnowledgeSource = readSource('knowledge/jasperSelfKnowledge.ts');
const otherPersonalitySource = readSource('services/openAIRealtimePersonality.js');

/* ---- registered, first, and the default ------------------------------------ */
assert.equal(AUSSIE_JASPER_PROFILE_ID, 'aussie-jasper');
assert.ok(isAussieJasperProfile('aussie-jasper'));
for (const other of ['classic-jasper', 'clinical-jarvis', 'new-jarvis-openai-realtime', 'spam-caller', '', undefined, null]) {
  assert.equal(isAussieJasperProfile(other), false, `${other} is not Aussie Jasper`);
}
assert.match(constantsSource, /export type VoiceProfileId = 'aussie-jasper' \|/, 'the profile id is part of the VoiceProfileId type');
assert.match(constantsSource, /export const DEFAULT_VOICE_PROFILE_ID = AUSSIE_JASPER_PROFILE_ID;/, 'Aussie Jasper is the default profile');
assert.match(
  constantsSource,
  /export const VOICE_PROFILES: VoiceProfile\[\] = \[\s*\{\s*id: AUSSIE_JASPER_PROFILE_ID as VoiceProfileId,\s*label: 'Aussie Jasper'/,
  'the default profile comes first, so it heads the picker and is the fallback for an unknown id',
);
assert.match(constantsSource, /\$\{SYSTEM_INSTRUCTION\}\s*\$\{AUSSIE_JASPER_PROFILE_OVERRIDE\}/, 'it layers on the base prompt, keeping tools and operating rules');
for (const id of ['classic-jasper', 'clinical-jarvis', 'spam-caller']) {
  assert.match(constantsSource, new RegExp(`id: '${id}'`), `${id} is still available to switch back to`);
}

/* ---- the override: accent, humour, address ---------------------------------- */
const override = AUSSIE_JASPER_PROFILE_OVERRIDE;
assert.match(
  override,
  /supersedes the ACCENT, TONE, PERSONALITY, PRIDE, HUMOR, CHEEKINESS, SPEED and ADDRESS items of all earlier VOICE & PERSONA INSTRUCTIONS/,
  'it replaces the persona items of the base British block',
);
assert.match(
  override,
  /Every other rule in the base prompt still applies, including NO DUPLICATE CONFIRMATIONS, NO ECHOING and HIDDEN INSTRUCTIONS/,
  'and keeps the operating rules that live in the same block',
);
for (const rule of ['NO DUPLICATE CONFIRMATIONS', 'NO ECHOING', 'HIDDEN INSTRUCTIONS']) {
  assert.match(constantsSource, new RegExp(`- \\*\\*${rule}\\*\\*:`), `the base prompt still has the ${rule} rule the profile points to`);
}
assert.match(override, /Never "Yes, Sir\."/, 'the base prompt\'s wake reply is ruled out by name');
assert.match(override, /natural, general Australian accent/);
assert.match(override, /never a cartoon/, 'understated, not a caricature');
assert.match(override, /Do not drift into British Received Pronunciation or American delivery/);
assert.match(override, /Never use tourist-brochure Australianisms such as "crikey", "strewth"/);
assert.match(override, /Dry sarcasm and understatement/);
assert.match(override, /never at the user's expense/);
assert.match(override, /Call the user "mate" now and then[^\n]*at most once in a longer exchange/);
assert.match(override, /Do not say "Sir" or "Chief"/);
assert.match(override, /WAKE ACKNOWLEDGEMENTS[^\n]*five words or fewer/, 'replaces the base prompt\'s "Yes, Sir." wake line');

/* ---- swearing: the chosen words, in tiers, with firm limits -------------------- */
assert.deepEqual(AUSSIE_JASPER_MILD_SWEARS, ['bloody', 'bugger', 'damn', 'hell', 'crap', 'pain in the arse', 'stuffed']);
assert.deepEqual(AUSSIE_JASPER_OCCASIONAL_SWEARS, ['shit', 'bullshit']);
assert.deepEqual(AUSSIE_JASPER_RARE_SWEARS, ['fuck', 'fucked', 'fucking']);
assert.match(override, /\*\*EVERYDAY\*\*: bloody, bugger, damn, hell, crap, pain in the arse, stuffed\./);
assert.match(override, /\*\*NOW AND THEN\*\*: shit, bullshit\./);
assert.match(override, /\*\*RARE\*\*: fuck, fucked, fucking\. Only when something has properly gone wrong/, 'the strongest words are explicitly rare');
assert.match(override, /Most replies have no swearing at all/);
assert.match(override, /Never more than one swear word in a reply, and never in two replies running/);
assert.match(override, /Swear at situations and things only/);
assert.match(override, /NEVER swear at the user\./);
assert.match(override, /NEVER swear at or about any person or group\./);
assert.match(override, /NEVER use a swear word as an insult\./);
assert.match(override, /Nothing sexual, hateful or slur-like, ever\./);
// Clean in anything that leaves Jasper's conversation with the user.
assert.match(override, /KEEP IT COMPLETELY CLEAN/);
assert.match(override, /writing or sending anything on the user's behalf: emails, messages, documents/);
assert.match(override, /speaking to, or in front of, anyone other than the user: phone calls, call assistance, announcements, intercom messages, meetings/);
assert.match(override, /the topic is serious: health, safety, money trouble, grief, bad news, security warnings/);
assert.match(override, /the user sounds stressed, upset or short on time/);
assert.match(override, /If the user asks you to tone it down or stop swearing, stop at once, without comment, and stay stopped until they say you can swear again/);
assert.match(override, /\*\*ONLY THESE WORDS\*\*: The three lists above are the whole vocabulary\. Use no other swear words and no stronger ones\./,
  'the chosen words are the only ones allowed');
// The prompt must not itself model a swear word that is off the list.
const allowed = [...AUSSIE_JASPER_MILD_SWEARS, ...AUSSIE_JASPER_OCCASIONAL_SWEARS, ...AUSSIE_JASPER_RARE_SWEARS];
for (const offList of ['piss', 'arsehole', 'bastard', 'dickhead', 'wanker', 'cunt', 'prick']) {
  assert.ok(!allowed.includes(offList));
  assert.doesNotMatch(`${override}\n${AUSSIE_JASPER_OPENAI_REALTIME_LOCK}`, new RegExp(`\\b${offList}`, 'i'), `"${offList}" is not in the vocabulary and not in the prompt`);
}
// The vocabulary lives in this profile only: not in the base prompt or the other profiles.
for (const [name, source] of [['constants.ts', constantsSource], ['openAIRealtimePersonality.js', otherPersonalitySource]]) {
  for (const word of [...AUSSIE_JASPER_OCCASIONAL_SWEARS, ...AUSSIE_JASPER_RARE_SWEARS, 'bloody', 'bugger']) {
    assert.doesNotMatch(source, new RegExp(`\\b${word}\\b`, 'i'), `${name} does not contain "${word}"`);
  }
}

// The examples practise what the rules preach: no swearing at people, at most
// one swear word a line, and most lines have none.
const swears = [...AUSSIE_JASPER_MILD_SWEARS, ...AUSSIE_JASPER_OCCASIONAL_SWEARS, ...AUSSIE_JASPER_RARE_SWEARS];
const swearCount = line => swears.filter(word => new RegExp(`\\b${word}\\b`, 'i').test(line)).length;
assert.ok(AUSSIE_JASPER_VOICE_EXAMPLES.every(line => swearCount(line) <= 1), 'no example has more than one swear word');
assert.ok(
  AUSSIE_JASPER_VOICE_EXAMPLES.filter(line => swearCount(line) === 0).length > AUSSIE_JASPER_VOICE_EXAMPLES.length / 2,
  'most examples have no swearing',
);
assert.ok(AUSSIE_JASPER_VOICE_EXAMPLES.every(line => !/\b(Sir|Chief)\b/.test(line)), 'no example says Sir or Chief');
assert.ok(AUSSIE_JASPER_VOICE_EXAMPLES.every(line => !AUSSIE_JASPER_RARE_SWEARS.some(word => new RegExp(`\\b${word}\\b`, 'i').test(line))),
  'the examples do not model the rarest words, so they stay rare');

/* ---- the OpenAI Realtime lock ----------------------------------------------- */
const lock = AUSSIE_JASPER_OPENAI_REALTIME_LOCK;
assert.match(lock, /## OPENAI REALTIME PERSONA LOCK/);
assert.match(lock, /SPEAK IN A NATURAL, GENERAL AUSTRALIAN ACCENT AT ALL TIMES/);
assert.doesNotMatch(lock, /REFINED BRITISH RECEIVED PRONUNCIATION ACCENT AT ALL TIMES|unmistakably British RP/, 'the lock must not demand a British accent');
assert.match(lock, /SWEARING IS OCCASIONAL AND AIMED ONLY AT SITUATIONS AND THINGS\. Never at the user, never at or about any person/);
assert.match(lock, /KEEP IT CLEAN in anything written or sent for the user, when speaking to or in front of anyone else, and on serious topics/);
assert.match(lock, /drop the jokes and the swearing/);
assert.match(lock, /Never "Sir" or "Chief"/);
assert.match(
  jarvisServiceSource,
  /if \(isAussieJasperProfile\(voiceProfileId\)\) return AUSSIE_JASPER_OPENAI_REALTIME_LOCK;[\s\S]*SPEAK IN A REFINED BRITISH RECEIVED PRONUNCIATION ACCENT AT ALL TIMES/,
  'Aussie Jasper gets its own lock before the British one can apply',
);
assert.match(
  jarvisServiceSource,
  /isGeminiLiveLike && isNewJarvisOpenAIRealtimeProfile\(voiceProfileId\)\s*\? CLASSIC_JASPER_PROFILE_ID/,
  'New Jarvis on Google Live still falls back to the classic British profile, not to the new default',
);

/* ---- canned lines: "mate" in the greeting only, once ------------------------- */
const say = line => localizeScriptedLine(line, 'aussie-jasper');
assert.equal(say('Good morning, Sir.'), 'Good morning, mate.');
assert.equal(say('Good evening, Chief.'), 'Good evening, mate.');
assert.equal(say('Headlines first, Sir?'), 'Headlines first?', 'outside a greeting the address term is dropped, not swapped');
assert.equal(say('Want me to dive deeper into any of those, Sir?'), 'Want me to dive deeper into any of those?');
assert.equal(
  say("I'm gathering your AI news, Sir. Naturally, the machines have been busy."),
  "I'm gathering your AI news. Naturally, the machines have been busy.",
);
assert.equal(say('Image saved to your downloads folder, Sir.'), 'Image saved to your downloads folder.');
assert.equal(say('Good morning, Mr. Morgan.'), 'Good morning, Mr. Morgan.', 'a name is left alone');
assert.equal(say('Your Chief of Staff brief is ready.'), 'Your Chief of Staff brief is ready.', 'only an address term changes');
assert.equal(say('Sir Humphrey called.'), 'Sir Humphrey called.');
assert.equal(say(null), '');
for (const other of ['classic-jasper', 'clinical-jarvis', 'new-jarvis-openai-realtime', 'spam-caller', undefined]) {
  assert.equal(localizeScriptedLine('Good morning, Sir. Headlines first, Sir?', other), 'Good morning, Sir. Headlines first, Sir?', `${other} keeps its own address terms`);
}

// Every morning greeting the app can compose says "mate" at most once.
const literals = block => [...block.matchAll(/'((?:[^'\\]|\\.)*)'/g)].map(match => match[1]);
const choiceLines = literals(appSource.match(/const MORNING_CHOICE_LINES = \[([\s\S]*?)\];/)[1]);
const salutationBlock = appSource.match(/const salutation = pickRandom\(\[([\s\S]*?)\]\);/)[1];
const salutations = [...salutationBlock.matchAll(/`\$\{greetingForCurrentTime\(\)\}, ([^`]*)`/g)].map(match => `Good morning, ${match[1]}`);
assert.ok(choiceLines.length >= 5 && salutations.length >= 2, 'found the canned greeting parts in App.tsx');
assert.ok(choiceLines.some(line => /, Sir\?/.test(line)) && salutations.some(line => /, Sir\./.test(line)), 'and they still address the user as Sir for the British profiles');
for (const salutation of salutations) {
  for (const choice of choiceLines) {
    const spoken = say(`${salutation} Your calendar appears to have room to breathe today. ${choice}`);
    assert.ok((spoken.match(/\bmate\b/g) || []).length <= 1, `"mate" at most once: ${spoken}`);
    assert.doesNotMatch(spoken, /\b(Sir|Chief)\b/, `no Sir or Chief left: ${spoken}`);
  }
}
// Every canned "Sir" line in the morning routine and the save-image replies is
// one the localiser handles.
const cannedSirLines = [
  ...literals(morningBriefingSource).filter(line => /\bSir\b/.test(line)),
  ...[...morningBriefingSource.matchAll(/"([^"\n]*\bSir\b[^"\n]*)"/g)].map(match => match[1]),
  ...[...appSource.matchAll(/localizeCannedLine\("([^"]*)"\)/g)].map(match => match[1]),
];
assert.ok(cannedSirLines.length >= 6, `found the canned Sir lines (${cannedSirLines.length})`);
for (const line of cannedSirLines) {
  assert.doesNotMatch(say(line), /\b(Sir|Chief)\b/, `localised: ${line}`);
  assert.ok((say(line).match(/\bmate\b/g) || []).length <= 1);
}
assert.equal((morningBriefingSource.match(/localizeLine\(/g) || []).length, 4, 'the four canned briefing lines go through localizeLine');
assert.match(morningBriefingSource, /formatMorningBriefingForSpeech\(briefing\.briefingText, localizeLine\)/, 'only the follow-up question is localised, never the briefing content');
assert.match(appSource, /localizeLine: localizeCannedLine/, 'the morning routine localises its canned lines');
assert.match(appSource, /return localizeCannedLine\(pickNonRepeatingMorningGreeting\(/, 'the morning greeting is localised where it is composed');

// The short replies to a bare "Hey Jasper" are Jasper's own lines too.
const wakeLines = [...appSource.match(/const WAKE_ACKNOWLEDGEMENTS = \[[\s\S]*?\];/)[0].matchAll(/'([^'\n]*)'/g)].map(match => match[1]);
assert.ok(wakeLines.length >= 4, `found the wake replies (${wakeLines.length})`);
for (const line of wakeLines) assert.doesNotMatch(say(line), /\b(Sir|Chief)\b/, `localised: ${line}`);
assert.match(appSource, /localizeCannedLine\(pickNonRepeatingWakeAcknowledgement\(\)\)/, 'the wake reply is localised where it is composed');

// Any other quoted "Sir" in App.tsx would be a canned line that escaped: the
// only ones allowed are the greeting parts above and the wake replies.
const greetingParts = [
  appSource.match(/const WAKE_ACKNOWLEDGEMENTS = \[[\s\S]*?\];/)[0],
  appSource.match(/const MORNING_CHOICE_LINES = \[[\s\S]*?\];/)[0],
  appSource.match(/const salutation = pickRandom\(\[[\s\S]*?\]\);/)[0],
];
const elsewhere = greetingParts.reduce((source, part) => source.replace(part, ''), appSource);
const strays = elsewhere.split('\n').filter(line => /["'`][^"'`\n]*,\s*(?:Sir|Chief)\b[^"'`\n]*["'`]/.test(line) && !/localizeCannedLine\(/.test(line));
assert.deepEqual(strays, [], 'every canned line that addresses the user goes through localizeCannedLine');

// Relayed text is never rewritten: the generic speaker does not localise.
assert.match(appSource, /const spoken = serviceRef\.current\?\.speakScripted\(text\);/, 'speakScripted passes text through as written');
assert.doesNotMatch(appSource, /speakScripted\(localize/, 'reminders, intercom messages and news are spoken verbatim');

/* ---- "stop swearing" outlasts the voice connection ------------------------------ */
const ask = (text, { paused, ...options } = {}) => {
  if (paused !== undefined) setSwearingPaused(paused);
  return noteSwearingRequest(text, options);
};
const expectEach = (list, paused, expected, why) => {
  for (const text of list) {
    assert.equal(ask(text, { paused }), expected, `${why}: "${text}"`);
    assert.equal(isSwearingPaused(), expected === 'paused' ? true : expected === 'resumed' ? false : paused, `state after: "${text}"`);
  }
};

setSwearingPaused(false);
assert.equal(buildAussieJasperLanguageOverride('aussie-jasper'), '', 'nothing extra while swearing is allowed');

// Ordinary talk changes nothing, in either state. "Discuss" contains "cuss"
// and "recurse" contains "curse"; neither is about swearing.
const ordinaryTalk = [
  'What is the weather?', 'I swear I sent that email', 'Read me the headlines', 'Turn the volume down', 'Stop the music', 'Tell me a joke',
  'No, I swear I sent it', "I don't want to discuss it.", "We haven't discussed pricing yet.", "Let's not discuss that now.", 'No discussion needed.',
  'Stop discussing it and book the flight.', 'The function does not recurse.', 'Change the language, please.',
  'Keep it clean and simple in the summary.', 'Tone it down a notch on the brightness.', 'Language settings are in preferences.',
  'The percussion section stopped.', 'No concussion, thankfully.', '', '   ',
  // Things you say to an assistant that drafts text.
  'Take that draft and clean it up.', 'Can you clean it up a bit?', 'This list is a mess, clean it up.',
  'That email is too harsh, tone it down.', "Don't use that word, use customer instead.",
  'Stop using that language, switch the script to Python.', "I'm swearing off sugar this month.",
];
expectEach(ordinaryTalk, false, null, 'not a request');
expectEach(ordinaryTalk, true, null, 'not a request while paused');

// Turning it off is easy: any of these does it.
expectEach([
  'Stop swearing', 'Jasper, no swearing please', "don't swear", 'Don\u2019t swear.', 'Quit cursing', 'Watch your language',
  'Mind your language, mate', 'Keep it clean', 'Keep it clean, please.', 'Can you tone it down', 'Can you tone it down?',
  'Language, Jasper', 'Jasper, language.', 'Language!', 'Enough of the swearing', 'Enough with the swearing.', 'Stop the swearing.',
  'Cut the swearing.', 'Quit the swearing, Jasper.', 'Can you not swear in front of the kids?', 'No cursing.', 'No profanity.',
  'No bad language.', 'I told you to stop swearing again.', 'No swearing again today.', 'no swearing, the kids are here',
  'Stop using that language.', 'No f-bombs please.', 'Stop saying shit.', "Please don't use that word.", 'Could you swear less?',
  'You swear too much.', 'Turn off the swearing.', 'Swearing off.', 'Go easy on the swearing.',
  // Generic phrases count when they are the whole sentence.
  'Tone it down.', 'Tone it down a little.', 'Jasper, tone it down please.', 'Language, Jasper.', 'Keep it PG.',
  'Keep it family friendly.', 'No more F words.', 'Hey, not in front of the kids.', 'No bad words.',
  // A temporary ban, phrased the natural way, must not cancel itself.
  'Stop swearing. Wait until I say you can swear again.',
  'No swearing, we have guests. After they leave you can swear again.',
  'Jasper, no swearing please. I will tell you when you can swear again.',
  // A stop request anywhere in what was said wins.
  'You can swear again. Actually, no, stop swearing.',
  'No more swearing unless I say you can swear.',
], false, 'paused', 'a request to stop');
assert.equal(ask('Stop swearing'), null, 'asking again changes nothing');

// Turning it back on is narrow. Talk about swearing, conditions, questions,
// reported speech and negations never lift a pause.
expectEach([
  "I'll tell you when you can swear again.", 'Wait until I say you can swear again.', 'After they leave you can swear again.',
  'When the kids are in bed, you can swear again.', 'Tomorrow you can swear again.', 'Once the call is over you can swear.',
  'He asked whether you can swear.', 'Tell me when swearing is allowed.', 'Remind me to tell Sam you can swear now.',
  'Write a note: you may curse.', 'Not yet. Later you can swear again.', 'Who said you can swear', 'Is swearing back on',
  "Don't start swearing again.", "You can't swear again until the kids have gone.", 'I said stop swearing again.',
  'No swearing again today.', 'If you start swearing I will switch you off.', 'I do not want you swearing again.',
  'Is swearing back on?', 'You can swear by that brand, apparently.', 'Can you swear again?', 'You can swear again?',
  'Start swearing', 'Swear again', 'It is not okay to swear.', 'You may not swear.', 'Swearing is not fine.',
  'No more swearing unless I say you can swear.', 'Stop swearing. Wait until I say you can swear again.',
  'No swearing, we have guests. After they leave you can swear again.',
  'Stop swearing. Oh, never mind. You can swear again.',
  // A condition followed by a full stop is still a condition.
  'When the kids are in bed. You can swear again.', "I'll let you know. You can swear again.",
  'After they leave. You can swear again.', 'Sure. When they leave. You can swear again.',
  // Too roundabout to count; the owner can say it plainly.
  "I don't think it's a great idea, but sure, you can swear again.",
], true, null, 'not a clear permission');

// A sentence that is nothing but the permission does lift it.
expectEach([
  'You can swear again', 'You can swear again.', "It's fine to swear", 'It\u2019s okay to swear again.', 'Swearing is fine', 'Feel free to swear',
  'Swearing back on', 'Okay Jasper, you can swear again now.', 'Go ahead and swear if you like.', 'Never mind, you can swear again.',
  'No worries, you can swear again.', 'You are allowed to swear again.', 'You can start swearing again.', 'Resume swearing.',
  'Okay. You can swear again.', 'Alright mate, swearing is fine again.',
  'It is fine to swear again.', 'You can swear again, thanks.', 'You can swear again please.',
  'Add a reminder. You can swear again.',
], true, 'resumed', 'a clear permission');
assert.equal(ask('You can swear again'), null, 'permission when already allowed changes nothing');

// Words that may not be the owner speaking to Aussie Jasper can turn it off but not on.
assert.equal(ask('you can swear again', { paused: true, allowResume: false }), null, 'another profile\'s session cannot lift the pause');
assert.equal(isSwearingPaused(), true);
assert.equal(ask('no swearing', { paused: false, allowResume: false }), 'paused', 'but it can still turn swearing off');

// An utterance delivered in pieces is read together.
setSwearingPaused(false);
assert.equal(noteSwearingRequest('Jasper stop', { now: 1_000 }), null);
assert.equal(noteSwearingRequest('swearing please', { now: 2_500 }), 'paused', 'a stop request split across pieces is found');
setSwearingPaused(false);
assert.equal(noteSwearingRequest('Jasper stop', { now: 1_000 }), null);
assert.equal(noteSwearingRequest('swearing is what sailors do', { now: 9_000 }), null, 'pieces far apart are not joined');
setSwearingPaused(true);
assert.equal(noteSwearingRequest('after they leave', { now: 20_000 }), null);
assert.equal(noteSwearingRequest('you can swear again', { now: 21_000 }), null, 'the tail of a longer sentence is not a permission');
assert.equal(isSwearingPaused(), true);
setSwearingPaused(true);
assert.equal(noteSwearingRequest('After they leave.', { now: 24_000 }), null);
assert.equal(noteSwearingRequest('You can swear again.', { now: 25_000 }), null, 'nor is a sentence that follows a condition');
assert.equal(isSwearingPaused(), true);
setSwearingPaused(true);
assert.equal(noteSwearingRequest('the meeting is at three', { now: 60_000 }), null);
assert.equal(noteSwearingRequest('you can swear again', { now: 62_000 }), null, 'held back by unfinished talk just before it');
assert.equal(noteSwearingRequest('you can swear again', { now: 67_000 }), 'resumed', 'but repeating it a few seconds later works');
setSwearingPaused(true);
assert.equal(noteSwearingRequest('you can', { now: 80_000 }), null);
assert.equal(noteSwearingRequest('swear again', { now: 81_000 }), 'resumed', 'a permission split across pieces counts');
setSwearingPaused(true);
assert.equal(noteSwearingRequest("What's the weather?", { now: 30_000 }), null);
assert.equal(noteSwearingRequest('You can swear again.', { now: 32_000 }), 'resumed', 'a permission after an earlier, finished sentence counts');
setSwearingPaused(true);
assert.equal(noteSwearingRequest('after they leave', { now: 40_000 }), null);
assert.equal(noteSwearingRequest('you can swear again', { now: 50_000 }), 'resumed', 'and so does one said well after other talk');

// While paused, every later connection is told so, and this profile's
// instructions are rebuilt with nothing in them that models swearing.
setSwearingPaused(true);
assert.equal(buildAussieJasperLanguageOverride('aussie-jasper'), AUSSIE_JASPER_CLEAN_LANGUAGE_OVERRIDE);
assert.match(AUSSIE_JASPER_CLEAN_LANGUAGE_OVERRIDE, /Do not swear at all, not even mildly, and do not use stand-ins for swear words/);
assert.match(AUSSIE_JASPER_CLEAN_LANGUAGE_OVERRIDE, /until the user says "you can swear again"/);
assert.match(AUSSIE_JASPER_CLEAN_LANGUAGE_OVERRIDE, /If the user asks why you are not swearing, tell them they asked for clean language/, 'a pause is never a mystery');
const basePrompt = 'BASE PROMPT: rules about tools, calendars and what the hell else.';
const composed = `${AUSSIE_JASPER_OPENAI_REALTIME_LOCK}\n\n${basePrompt}\n\n${AUSSIE_JASPER_PROFILE_OVERRIDE}`;
const pausedText = applySwearingPause('aussie-jasper', composed);
assert.ok(pausedText.includes(basePrompt), 'the base prompt is passed through untouched');
const ownText = pausedText.replace(basePrompt, '');
for (const word of allowed) {
  assert.doesNotMatch(ownText, new RegExp(`\\b${word}\\b`, 'i'), `the paused instructions do not contain "${word}"`);
}
assert.doesNotMatch(ownText, /## Swearing\n/, 'the vocabulary section is removed while paused');
assert.doesNotMatch(ownText, /SWEARING IS OCCASIONAL/);
assert.match(ownText, /natural, general Australian accent/, 'the rest of the profile is kept');
assert.match(ownText, /KEEP IT CLEAN in anything written or sent for the user/);
assert.match(ownText, /"Yeah, nah, that meeting's moved to three\."/, 'clean examples are kept');
for (const other of ['classic-jasper', 'clinical-jarvis', 'new-jarvis-openai-realtime', 'spam-caller', undefined]) {
  assert.equal(applySwearingPause(other, composed), composed, `${other}'s instructions are never rewritten`);
  assert.equal(buildAussieJasperLanguageOverride(other), '', `${other} gets no Aussie Jasper text`);
}
setSwearingPaused(false);
assert.equal(applySwearingPause('aussie-jasper', composed), composed, 'nothing is removed while swearing is allowed');

// Every path that builds instructions for a conversation goes through one function.
assert.match(
  jarvisServiceSource,
  /const persona = applySwearingPause\(\s*effectiveVoiceProfileId,[\s\S]{0,300}systemInstruction\}`,\s*\);\s*return `\$\{persona\}\s*\$\{buildAussieJasperLanguageOverride\(effectiveVoiceProfileId\)\}/,
  'the instructions are rebuilt and the rule restated for every connection',
);
assert.match(jarvisServiceSource, /: buildLiveSystemInstruction\(options\.voiceProfileId, options\.voiceProviderMode \|\| 'gemini-live'\)/, 'Google Live builds its instructions with it');
assert.match(openAIServiceSource, /buildLiveSystemInstruction\(/, 'OpenAI Realtime builds its instructions the same way');
assert.match(appSource, /systemInstruction: buildLiveSystemInstruction\(selectedVoiceProfileId, 'gemini-live-35-elevenlabs'\)/, 'and so does the hybrid path');

// The request is caught however it arrives: live speech, a command spoken
// with the wake phrase, or typed.
assert.match(appSource, /if \(role === 'user'\) noteLanguageRequest\(text\);/, 'live speech');
assert.match(appSource, /const sendTextCommand = \(text: string\) => \{[\s\S]{0,260}noteLanguageRequest\(text\);/, 'wake-phrase and typed commands');
assert.match(
  appSource,
  /noteSwearingRequest\(text, \{\s*allowResume: isAussieJasperProfile\(selectedVoiceProfileIdRef\.current\),\s*\}\)/,
  'only words spoken to Aussie Jasper can turn swearing back on',
);
assert.match(appSource, /setSwearingOff\(change === 'paused'\);/, 'the app tracks the pause for display');
assert.match(appSource, /useState\(\(\) => isSwearingPaused\(\)\)/, 'starting from the real state, not from "on"');
assert.match(appSource, /notifyInfo\(\s*change === 'paused'\s*\? 'Jasper will keep it clean\. Say "you can swear again" to turn it back on\.'/, 'and announces it, with the way back');
assert.match(appSource, /swearingOff && isAussieJasperProfile\(selectedVoiceProfile\.id\)\s*\? `\$\{selectedVoiceProfile\.accent\} · swearing off`/, 'and the Orb screen shows it');

/* ---- acknowledgements and self-knowledge ------------------------------------- */
for (const [name, source] of [['jarvisService', jarvisServiceSource], ['openAIRealtimeService', openAIServiceSource]]) {
  assert.match(source, /'no worries',\s*'too easy',\s*\];/, `${name} treats this profile's bare acknowledgements like "no problem"`);
  assert.match(source, /\( sir\| mate\)\?/, `${name} recognises "mate" on a bare acknowledgement`);
  assert.doesNotMatch(source, /genericAcknowledgements = \[[^\]]*'(done|sorted)'/, `${name} does not swallow final-state replies such as "Done."`);
  assert.doesNotMatch(source, /genericAcknowledgements = \[[^\]]*'(yeah|yep)'/, `${name} does not cut off a reply that opens with "Yeah, nah"`);
}
assert.match(selfKnowledgeSource, /The default profile is Aussie Jasper/, 'Jasper knows which profile is the default');
assert.doesNotMatch(selfKnowledgeSource, /baseline profile is Classic Jasper/);

/* ---- the Orb screen describes the selected profile --------------------------- */
assert.doesNotMatch(orbSource, /British RP, fast, useful-first/, 'the Orb screen no longer calls every profile British');
assert.match(orbSource, /lines=\{\[selectedVoiceProfileLabel, selectedVoiceProfileAccent\]\}/);
assert.match(appSource, /selectedVoiceProfileAccent=\{[\s\S]{0,160}: selectedVoiceProfile\.accent\}/, 'the Orb screen is given the selected profile\'s accent');

console.log('Aussie Jasper smoke checks passed.');
