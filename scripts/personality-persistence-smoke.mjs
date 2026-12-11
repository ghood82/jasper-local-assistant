import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  NEW_JARVIS_BANNED_OPENERS,
  NEW_JARVIS_OPENAI_REALTIME_PROFILE,
  NEW_JARVIS_OPENAI_REALTIME_PROFILE_ID,
  NEW_JARVIS_VOICE_EXAMPLES,
  buildOpenAIRealtimePersonalityResponseOverride,
  buildOpenAIRealtimeTonalCheckpoint,
  buildOpenAIRealtimeUserTextInput,
} from '../services/openAIRealtimePersonality.js';

const readSource = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const constantsSource = readSource('constants.ts');
const appSource = readSource('App.tsx');
const viteConfigSource = readSource('vite.config.ts');
const jarvisServiceSource = readSource('services/jarvisService.ts');
const openAIRealtimeServiceSource = readSource('services/openAIRealtimeService.ts');

assert.match(constantsSource, /export type VoiceProfileId = .*'spam-caller'/, 'VoiceProfileId should include spam-caller');
assert.match(constantsSource, /disableTools\?: boolean/, 'VoiceProfile should support disableTools');
assert.match(constantsSource, /id: 'spam-caller'/, 'Spam Caller profile should be registered');
assert.match(constantsSource, /label: 'Spam Caller'/, 'Spam Caller profile should have the expected label');
assert.match(constantsSource, /ELEVENLABS_SPAM_CALLER_VOICE_ID/, 'Spam Caller should support a dedicated ElevenLabs voice id');
assert.match(constantsSource, /voiceName: ELEVENLABS_SPAM_CALLER_VOICE_VALUE/, 'Spam Caller should prefer the ElevenLabs spam caller voice option');
assert.match(constantsSource, /disableTools: true/, 'Spam Caller should disable live-session tools');
assert.match(constantsSource, /ANTI-CARICATURE/, 'Spam Caller prompt should avoid stereotypical old-person performance');
assert.match(constantsSource, /NO REAL SENSITIVE DATA/, 'Spam Caller prompt should block sensitive data');
assert.match(constantsSource, /NO JASPER TOOLS/, 'Spam Caller prompt should block Jasper tools');
assert.match(constantsSource, /Never authorize purchases, transfers, refunds, subscriptions, gift cards/, 'Spam Caller prompt should block external commitments');
assert.match(constantsSource, /105 to 125 words per minute/, 'Spam Caller prompt should use realistic slow phone pacing');
assert.match(constantsSource, /NATURAL FIRST RESPONSE/, 'Spam Caller prompt should handle caller intros naturally');
assert.match(constantsSource, /GREETING RULE/, 'Spam Caller prompt should have a greeting-only rule');
assert.match(constantsSource, /If the caller only says a greeting/, 'Spam Caller prompt should not infer concern from greetings');
assert.match(constantsSource, /CALM PHONE CADENCE/, 'Spam Caller prompt should require calm phone cadence');
assert.match(constantsSource, /SUBTLE STALLING/, 'Spam Caller prompt should steer callers without revealing the strategy');
assert.match(constantsSource, /ONE QUESTION AT A TIME/, 'Spam Caller prompt should avoid interrogation-style replies');
assert.match(constantsSource, /Caller: "Hello there\." Reply: "Hi there\."/i, 'Spam Caller prompt should mirror greeting-only callers');
assert.match(constantsSource, /Hey there, George\. What's going on\?/, 'Spam Caller prompt should include a natural sheriff-call example');
assert.match(constantsSource, /DO NOT SOUND LIKE THIS AS AN OPENER/, 'Spam Caller prompt should explicitly ban unnatural opener lines');
assert.match(constantsSource, /Do not leap to guilt, panic, or immediate compliance/, 'Spam Caller prompt should avoid over-eager panic');
assert.doesNotMatch(constantsSource, /buy into the premise emotionally/, 'Spam Caller prompt should not force melodramatic fear responses');
assert.match(constantsSource, /voiceProfileAllowsTools = \(id: string \| undefined\) => !getVoiceProfile\(id\)\.disableTools/, 'voiceProfileAllowsTools should default existing profiles to tools allowed');
assert.equal(
  (constantsSource.match(/disableTools: true/g) || []).length,
  2,
  'Only Spam Caller and the hidden stream-answer voice should opt out of tools',
);
const voiceProfilesSource = constantsSource.slice(
  constantsSource.indexOf('export const VOICE_PROFILES'),
  constantsSource.indexOf('\n];', constantsSource.indexOf('export const VOICE_PROFILES')),
);
assert.match(voiceProfilesSource, /id: 'spam-caller'/, 'The VOICE_PROFILES slice should contain the picker profiles');
assert.doesNotMatch(voiceProfilesSource, /stream-answer/, 'The stream-answer voice should not be offered in the voice profile picker');
assert.match(jarvisServiceSource, /voiceProfileAllowsTools\(options\.voiceProfileId\)/, 'Google Live should gate tools by voice profile');
assert.match(openAIRealtimeServiceSource, /voiceProfileAllowsTools\(this\.currentVoiceProfileId\)/, 'OpenAI Realtime should gate tools by voice profile');
assert.match(jarvisServiceSource, /OPENAI REALTIME SPAM CALLER LOCK/, 'OpenAI style reinforcement should preserve Spam Caller voice');
assert.match(jarvisServiceSource, /calm, warm, middle-aged ordinary phone-call owner/, 'OpenAI style reinforcement should preserve the calm middle-aged phone-call persona');
assert.match(jarvisServiceSource, /Mirror the caller/, 'OpenAI style reinforcement should not infer urgency from greetings');
assert.match(jarvisServiceSource, /reply only with a warm greeting/, 'OpenAI style reinforcement should keep greeting replies simple');
assert.match(jarvisServiceSource, /Use one question at a time/, 'OpenAI style reinforcement should avoid interrogation-style replies');
assert.match(jarvisServiceSource, /Do not use "Is everything alright\?"/, 'OpenAI style reinforcement should ban concern as an opener');
assert.match(appSource, /ELEVENLABS_SPAM_CALLER_VOICE_ID/, 'App should read the dedicated Spam Caller ElevenLabs voice id');
assert.match(appSource, /ELEVENLABS_SPAM_CALLER_VOICE_VALUE/, 'App should expose the Spam Caller ElevenLabs voice label');
assert.match(appSource, /SPAM_CALLER_ELEVENLABS_PROVIDER: VoiceProviderMode = 'openai-realtime-elevenlabs'/, 'Spam Caller should force an ElevenLabs-capable live provider');
assert.match(appSource, /handleVoiceProviderChange\(SPAM_CALLER_ELEVENLABS_PROVIDER\)/, 'Spam Caller profile selection should switch away from native voice providers');
assert.match(appSource, /switching to OpenAI \+ ElevenLabs for the dedicated voice/, 'Spam Caller profile selection should log the provider switch');
assert.match(appSource, /Spam Caller Voice: using ELEVENLABS_SPAM_CALLER_VOICE_ID/, 'App should log when the dedicated Spam Caller voice id is used');
assert.match(appSource, /SPAM_CALLER_STARTUP_GREETING_DELAY_MS = 2000/, 'Spam Caller startup greeting should wait a couple seconds');
assert.match(appSource, /SPAM_CALLER_STARTUP_GREETING_TEXT = 'Hello\?'/, 'Spam Caller startup greeting should say hello');
assert.match(appSource, /playSpamCallerStartupGreeting\?: boolean/, 'Spam Caller startup greeting should be explicitly opt-in per connection');
assert.match(appSource, /const activeVoiceProfileId = selectedVoiceProfileIdRef\.current \|\| selectedVoiceProfileId/, 'Active voice should resolve the current profile from the live profile ref');
assert.match(appSource, /const isSpamCallerSession = activeVoiceProfileId === 'spam-caller'/, 'Spam Caller startup behavior should be based on the active connection profile');
assert.match(appSource, /voiceProfileId: activeVoiceProfileId/, 'Live session should receive the ref-resolved voice profile id');
assert.match(appSource, /scheduleSpamCallerStartupGreeting\(activeSessionId\)/, 'Spam Caller startup greeting should be scheduled after active session readiness');
assert.match(appSource, /const shouldPlaySpamCallerStartupGreeting = selectedVoiceProfileIdRef\.current === 'spam-caller'/, 'Orb initiation should use the live profile ref for Spam Caller startup greeting');
assert.match(appSource, /playSpamCallerStartupGreeting: shouldPlaySpamCallerStartupGreeting/, 'Orb initiation should request the Spam Caller startup greeting only for that profile');
assert.match(appSource, /if \(role === 'user'\) \{[\s\S]*clearSpamCallerStartupGreeting\(\);[\s\S]*lastUserRequestRef\.current/, 'A real caller transcript should cancel a pending Spam Caller startup greeting');
assert.match(appSource, /VOICE_SESSION_LOCK_KEY/, 'App should define a cross-tab voice session lock');
assert.match(appSource, /Another Jasper tab is already running/, 'App should block duplicate Jasper voice sessions from another tab');
assert.match(appSource, /addEventListener\('pagehide', releaseOnPageHide\)/, 'A reloaded or closed tab must release its own voice session lock');
assert.match(appSource, /Stop Call Assist before starting Jasper voice/, 'Spam Caller and active voice should be mutually exclusive with Call Assist');
assert.match(appSource, /acquireVoiceSessionLock\(isSpamCallerSession \? 'spam-caller' : 'active'\)/, 'Active voice should acquire the voice session lock');
assert.match(appSource, /acquireVoiceSessionLock\('wake'\)/, 'Wake listener should acquire the voice session lock');
assert.match(appSource, /acquireVoiceSessionLock\('call-assist'\)/, 'Call Assist should acquire the voice session lock');
assert.match(appSource, /releaseVoiceSessionLock\('call assist stopped'\)/, 'Call Assist should release the voice session lock when stopped');
assert.match(viteConfigSource, /process\.env\.ELEVENLABS_SPAM_CALLER_VOICE_ID/, 'Vite should expose the dedicated Spam Caller voice id to the browser bundle');
assert.match(openAIRealtimeServiceSource, /voice=\$\{this\.isElevenLabsMode \? \(voiceName \|\| 'ElevenLabs'\) : realtimeVoice\}/, 'OpenAI Realtime diagnostics should report the selected ElevenLabs voice label');

const userText = 'What is on my schedule today?';
const cleanUserInput = buildOpenAIRealtimeUserTextInput(userText);
assert.equal(cleanUserInput.content[0].text, userText);

const responseOverride = buildOpenAIRealtimePersonalityResponseOverride(
  NEW_JARVIS_OPENAI_REALTIME_PROFILE_ID,
  userText,
);
assert.ok(responseOverride, 'New Jarvis text turn should get a response override');
assert.match(buildOpenAIRealtimePersonalityResponseOverride(
  NEW_JARVIS_OPENAI_REALTIME_PROFILE_ID, 'What can you do?', 'Session product facts',
).instructions, /Session product facts/);
assert.equal(responseOverride.output_modalities[0], 'audio');
assert.match(responseOverride.instructions, /Banned openers:/);
assert.match(responseOverride.instructions, /Earn the smirk/i);
assert.match(responseOverride.instructions, /Affectionate, never cruel/);

for (const opener of ['Great question', 'Let me', 'Based on', 'Absolutely', 'Certainly', 'I understand']) {
  assert.ok(
    responseOverride.instructions.includes(opener),
    `cue should include banned opener: ${opener}`,
  );
}

for (const example of NEW_JARVIS_VOICE_EXAMPLES.slice(0, 5)) {
  assert.ok(
    responseOverride.instructions.includes(example),
    `cue should include profile example: ${example}`,
  );
}

for (const example of NEW_JARVIS_VOICE_EXAMPLES) {
  assert.ok(
    NEW_JARVIS_OPENAI_REALTIME_PROFILE.includes(example),
    `profile should include voice example: ${example}`,
  );
}

for (const opener of NEW_JARVIS_BANNED_OPENERS) {
  assert.ok(
    responseOverride.instructions.includes(opener),
    `cue should include banned opener from list: ${opener}`,
  );
}

for (const driftPhrase of ['Based on analysis', 'Certainly, Sir', 'Absolutely', 'Let me']) {
  assert.ok(
    NEW_JARVIS_OPENAI_REALTIME_PROFILE.includes(driftPhrase),
    `profile should include named drift phrase: ${driftPhrase}`,
  );
}

assert.equal(
  buildOpenAIRealtimePersonalityResponseOverride(NEW_JARVIS_OPENAI_REALTIME_PROFILE_ID, [
    { type: 'input_text', text: userText },
  ]),
  null,
  'block-list content should be skipped',
);
assert.equal(
  buildOpenAIRealtimePersonalityResponseOverride('classic-jasper', userText),
  null,
  'Classic Jasper should not get the OpenAI-only New Jarvis override',
);
assert.equal(
  cleanUserInput.content[0].text.includes('Voice check'),
  false,
  'stored/transcript user text must remain cue-free',
);

const checkpoint = buildOpenAIRealtimeTonalCheckpoint(NEW_JARVIS_OPENAI_REALTIME_PROFILE_ID);
assert.match(checkpoint, /New Jarvis tonal checkpoint/);
assert.match(checkpoint, /Could a default chatbot have written this/);

const sampleRealtimePayload = {
  sessionInstructions: `${NEW_JARVIS_OPENAI_REALTIME_PROFILE}\n${checkpoint}`,
  conversationItemCreate: {
    type: 'conversation.item.create',
    item: cleanUserInput,
  },
  responseCreate: {
    type: 'response.create',
    response: responseOverride,
  },
  storedHistoryPreview: {
    role: 'user',
    content: cleanUserInput.content[0].text,
  },
};

console.log(JSON.stringify(sampleRealtimePayload, null, 2));
console.log('Personality persistence smoke checks passed.');
