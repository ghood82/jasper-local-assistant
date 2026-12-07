import assert from 'node:assert/strict';
import {
  compactMorningHeadlineTitle,
  composeMorningBriefingText,
  fallbackMorningBriefingAside,
  hasDeliverableMorningBriefing,
  isMorningBriefingChoiceAcceptance,
  isMorningBriefingNewsReadRequest,
  isMorningBriefingReadRequest,
  localDateKey,
  recoverGeneratedMorningBriefing,
  shouldSkipMorningWakeRoutine,
} from '../utils/morningBriefing.js';

const generatedButPostLogFailed = {
  status: 'failed',
  error: 'Unknown system error -11: read',
  briefingText: 'Headlines: OpenAI; Anthropic; Google; NVIDIA; and xAI.',
  stories: [{ title: 'OpenAI' }, { title: 'Anthropic' }],
};

assert.equal(hasDeliverableMorningBriefing(generatedButPostLogFailed), true);
assert.equal(recoverGeneratedMorningBriefing(generatedButPostLogFailed), true);
assert.equal(generatedButPostLogFailed.status, 'ready');
assert.equal(generatedButPostLogFailed.error, '');
assert.match(generatedButPostLogFailed.postGenerationWarning, /system error/i);

assert.equal(
  hasDeliverableMorningBriefing({
    status: 'failed',
    error: 'Missing GEMINI_API_KEY',
    briefingText: '',
    stories: [],
  }),
  false,
  'real generation failures should stay failed',
);

const todayKey = '2026-05-16';
assert.equal(shouldSkipMorningWakeRoutine({ introPlayedAt: '2026-05-16T12:00:00Z' }, '', todayKey), true);
assert.equal(shouldSkipMorningWakeRoutine({ introPlayedAt: '' }, todayKey, todayKey), true);
assert.equal(shouldSkipMorningWakeRoutine({ introPlayedAt: '' }, '2026-05-15', todayKey), false);
assert.equal(localDateKey('America/Los_Angeles', new Date('2026-05-16T19:00:00Z')), '2026-05-16');
assert.equal(isMorningBriefingReadRequest("Let's do the AI briefing."), true);
assert.equal(isMorningBriefingReadRequest('Yeah, continue with the headlines.'), true);
assert.equal(isMorningBriefingReadRequest('Set the thermostat to 72 degrees.'), false);
assert.equal(isMorningBriefingNewsReadRequest('yes give me the news'), true);
assert.equal(isMorningBriefingNewsReadRequest('give me the news'), true);
assert.equal(isMorningBriefingNewsReadRequest('tell me the news'), true);
assert.equal(isMorningBriefingNewsReadRequest('read the news'), true);
assert.equal(isMorningBriefingNewsReadRequest('Set the thermostat to 72 degrees.'), false);
assert.equal(isMorningBriefingChoiceAcceptance('Go ahead, sorry.'), true);
assert.equal(isMorningBriefingChoiceAcceptance('Yeah.'), true);
assert.equal(isMorningBriefingChoiceAcceptance('yes give me the news'), true);
assert.equal(isMorningBriefingChoiceAcceptance('No, start work.'), false);

const storySet = [
  { title: 'Anthropic Plans Public Release of Mythos-Class AI Bug Finder, Citing Need for Safeguards' },
  { title: 'DeepSeek Permanently Slashes AI Model Prices by 75%, Intensifying Global Price War' },
  { title: 'Meta Culls 1,400 Seattle Jobs Amidst Company-Wide AI Restructuring' },
  { title: 'Google Cloud Unveils Gemini Enterprise Agent Platform for Building and Governing AI Agents' },
  { title: 'Pope Leo XIV Releases Extensive AI Encyclical, Urging Global Regulation and Human Control' },
];
const staleStaticJoke = 'Between defense deals and account security, AI is spending the day learning to lock the doors.';
const metaTitle = compactMorningHeadlineTitle(storySet[2].title);
assert.equal(metaTitle, 'Meta Culls 1,400 Seattle Jobs Amidst Company-Wide AI Restructuring');
assert.match(fallbackMorningBriefingAside(storySet), /Anthropic|DeepSeek|Meta|Google|Pope Leo XIV/);
assert.notEqual(fallbackMorningBriefingAside(storySet), staleStaticJoke);

const composedBriefing = composeMorningBriefingText('', storySet, Array(30).fill('extra').join(' '));
assert.match(composedBriefing, /Meta Culls 1,400 Seattle Jobs Amidst Company-Wide AI Restructuring/);
assert.doesNotMatch(composedBriefing, /Company-Wide;/);
assert.doesNotMatch(composedBriefing, /lock the doors/);

console.log('Morning briefing smoke checks passed.');
