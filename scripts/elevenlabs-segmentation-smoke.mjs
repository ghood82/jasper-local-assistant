import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ELEVENLABS_FAST_VOICE_VALUE,
  ELEVENLABS_SPAM_CALLER_VOICE_VALUE,
  ELEVENLABS_SMOOTH_VOICE_VALUE,
  findElevenLabsSegmentCut,
  getElevenLabsLatencyModeForVoice,
  getElevenLabsSegmentationConfig,
  isElevenLabsVoiceName,
  takeElevenLabsSegment,
} from '../utils/elevenLabsSegmentation.js';

const singleFinal = takeElevenLabsSegment('Yes.', { latencyMode: 'fast', final: true });
assert.equal(singleFinal.segment, 'Yes.');
assert.equal(singleFinal.rest, '');

const multi = takeElevenLabsSegment('First sentence. Second sentence.', { latencyMode: 'fast' });
assert.equal(multi.segment, 'First sentence.');
assert.equal(multi.rest, 'Second sentence.');

const decimal = takeElevenLabsSegment('The value is 3.14 today. Next sentence.', { latencyMode: 'fast' });
assert.equal(decimal.segment, 'The value is 3.14 today.');
assert.equal(decimal.rest, 'Next sentence.');

const abbreviation = takeElevenLabsSegment('Mr. Smith is ready. Next sentence.', { latencyMode: 'fast' });
assert.equal(abbreviation.segment, 'Mr. Smith is ready.');
assert.equal(abbreviation.rest, 'Next sentence.');

const standardTerminalBoundary = findElevenLabsSegmentCut('Ready.', { latencyMode: 'standard' });
assert.equal(standardTerminalBoundary, 6, 'standard mode now speaks complete terminal sentences');
assert.equal(
  findElevenLabsSegmentCut('I am still waiting for the rest of this thought', { latencyMode: 'standard', force: true }),
  -1,
  'standard timer flush should not cut a short unfinished thought',
);

const fastTerminalBoundary = takeElevenLabsSegment('Ready.', { latencyMode: 'fast' });
assert.equal(fastTerminalBoundary.segment, 'Ready.');

const forcedFast = takeElevenLabsSegment(
  'This phrase has enough words to be flushed by the timer',
  { latencyMode: 'fast', force: true },
);
assert.equal(forcedFast, null, 'fast timer should not cut short unfinished thoughts');

const longUnfinished = takeElevenLabsSegment(
  'This response is long enough that it can be safely split at a word boundary even before the model reaches a final period because otherwise the user would wait too long for any audio to start',
  { latencyMode: 'fast', force: true },
);
assert(longUnfinished.segment.length >= 40, 'long unfinished text can still be chunked');
assert(!longUnfinished.segment.endsWith('audio'), 'long chunk should leave remaining text when possible');

assert.equal(getElevenLabsSegmentationConfig('standard').flushWaitMs, 650);
assert.equal(getElevenLabsSegmentationConfig('fast').flushWaitMs, 320);
assert.equal(getElevenLabsSegmentationConfig('fast').maxChunkChars, 120);

assert.equal(isElevenLabsVoiceName('ElevenLabs'), true);
assert.equal(isElevenLabsVoiceName('Jarvis (British)'), true);
assert.equal(isElevenLabsVoiceName(ELEVENLABS_SMOOTH_VOICE_VALUE), true);
assert.equal(isElevenLabsVoiceName(ELEVENLABS_FAST_VOICE_VALUE), true);
assert.equal(isElevenLabsVoiceName(ELEVENLABS_SPAM_CALLER_VOICE_VALUE), true);
assert.equal(isElevenLabsVoiceName('Schedar'), false);
assert.equal(getElevenLabsLatencyModeForVoice(ELEVENLABS_FAST_VOICE_VALUE), 'fast');
assert.equal(getElevenLabsLatencyModeForVoice(ELEVENLABS_SMOOTH_VOICE_VALUE), 'standard');
assert.equal(getElevenLabsLatencyModeForVoice(ELEVENLABS_SPAM_CALLER_VOICE_VALUE), 'standard');
assert.equal(getElevenLabsLatencyModeForVoice('ElevenLabs'), 'standard');

const openAIRealtimeServiceSource = readFileSync(new URL('../services/openAIRealtimeService.ts', import.meta.url), 'utf8');
assert.match(
  openAIRealtimeServiceSource,
  /const playbackSlot = this\.reserveElevenLabsPlaybackSlot\(\);[\s\S]*playbackGate: playbackSlot\.gate,[\s\S]*releasePlaybackSlot: playbackSlot\.release,/,
  'OpenAI + ElevenLabs should reserve playback order before async TTS requests race',
);
assert.match(
  openAIRealtimeServiceSource,
  /const previousPlayback = playbackGate \|\| this\.elevenLabsPlaybackTail\.catch\(\(\) => undefined\);/,
  'OpenAI + ElevenLabs playback should honor a reserved queue gate',
);

console.log('ElevenLabs segmentation smoke checks passed.');
