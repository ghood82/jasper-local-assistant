import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { DEFAULT_WAKE_COMMAND_GRACE_MS, WakeHandoffCoordinator, shouldAcknowledgeBareWake } from '../utils/wakeHandoff.js';

assert.equal(DEFAULT_WAKE_COMMAND_GRACE_MS, 1400);

const inline = new WakeHandoffCoordinator();
const inlineDecision = inline.begin('read my calendar');
assert.deepEqual(inlineDecision, { kind: 'handoff', command: 'read my calendar', sequence: 1 });
assert.equal(inline.acceptFollowup('send it again').kind, 'ignored', 'an inline command must hand off only once');
assert.equal(inline.expire(inlineDecision.sequence).kind, 'ignored', 'an inline command must not also expire into a second handoff');

const paused = new WakeHandoffCoordinator();
const collectDecision = paused.begin('');
assert.equal(collectDecision.kind, 'collect');
const pausedDecision = paused.acceptFollowup('  what is next on my calendar?  ');
assert.deepEqual(pausedDecision, { kind: 'handoff', command: 'what is next on my calendar?', sequence: collectDecision.sequence });
assert.equal(paused.acceptFollowup('duplicate').kind, 'ignored', 'a paused command must hand off only once');

const bare = new WakeHandoffCoordinator();
const bareCollect = bare.begin('');
const bareDecision = bare.expire(bareCollect.sequence);
assert.deepEqual(bareDecision, { kind: 'handoff', command: '', sequence: bareCollect.sequence });
assert.equal(bare.expire(bareCollect.sequence).kind, 'ignored', 'a bare wake phrase must expire only once');

const stale = new WakeHandoffCoordinator();
const staleCollect = stale.begin('');
stale.reset();
assert.equal(stale.expire(staleCollect.sequence).kind, 'ignored', 'stale timers must not hand off a reset wake session');

const appSource = await fs.readFile(new URL('../App.tsx', import.meta.url), 'utf8');
const wakeStart = appSource.indexOf('const startWakeListener = async () =>');
const wakeEnd = appSource.indexOf('const toggleWakeListener', wakeStart);
assert.ok(wakeStart > 0 && wakeEnd > wakeStart, 'wake listener source block should be discoverable');
const wakeBlock = appSource.slice(wakeStart, wakeEnd);
assert.match(wakeBlock, /WakeHandoffCoordinator|wakeHandoffCoordinatorRef/);
assert.match(wakeBlock, /onUserSpeechStart:[\s\S]*wakeSpeechActiveRef\.current = true/);
assert.match(wakeBlock, /onUserSpeechEnd:[\s\S]*wakeSpeechActiveRef\.current = false/);
assert.match(appSource, /wakeSpeechActiveRef\.current \? 10_000 : DEFAULT_WAKE_COMMAND_GRACE_MS/);
assert.match(appSource, /initializeJarvis\(\{ runMorningRoutine: false \}\)/);
assert.match(appSource, /morning briefing remains silent until requested/i);
assert.doesNotMatch(wakeBlock, /morningBriefing\.runWakeRoutine\(/, 'bare wake must not autoplay the morning routine');
// A bare "Hey Jasper" gets one short spoken word. It must never compete with
// the user: not when a request came with the wake phrase, not while they talk.
assert.equal(shouldAcknowledgeBareWake({ command: '', connected: true }), true, 'a bare wake is acknowledged');
assert.equal(shouldAcknowledgeBareWake({ command: '   ', connected: true }), true, 'blank text is not a request');
assert.equal(shouldAcknowledgeBareWake({ command: 'read my calendar', connected: true }), false, 'a wake with a request goes straight to the request');
assert.equal(shouldAcknowledgeBareWake({ command: '', connected: true, userSpeaking: true }), false, 'never talk over the user');
assert.equal(shouldAcknowledgeBareWake({ command: '', connected: false }), false, 'nothing to say without a voice session');
assert.equal(shouldAcknowledgeBareWake({ command: '', connected: true, voiceProfileId: 'spam-caller' }), false, 'the spam-caller voice has its own opening');
assert.equal(shouldAcknowledgeBareWake(), false);
assert.doesNotMatch(wakeBlock, /pickNonRepeatingWakeAcknowledgement\(/, 'the wake listener itself must not speak');
const handoffStart = appSource.indexOf('const completeWakeHandoff = async (');
const handoffEnd = appSource.indexOf('const scheduleWakeCommandGrace', handoffStart);
assert.ok(handoffStart > 0 && handoffEnd > handoffStart, 'wake hand-off source block should be discoverable');
const handoffBlock = appSource.slice(handoffStart, handoffEnd);
assert.equal(handoffBlock.match(/pickNonRepeatingWakeAcknowledgement\(/g)?.length, 1, 'the hand-off acknowledges in exactly one place');
assert.match(handoffBlock, /shouldAcknowledgeBareWake\(\{[\s\S]*userSpeaking: hostSpeakingRef\.current[\s\S]*\}\) \? localizeCannedLine\(pickNonRepeatingWakeAcknowledgement\(\)\) : ''/, 'the acknowledgement is gated and uses the profile wording');
assert.match(handoffBlock, /Boolean\(acknowledgement\) && speakScripted\(acknowledgement\)/, 'nothing is spoken unless the gate allowed it');
assert.ok(handoffBlock.indexOf('return sendTextCommand(command)') < handoffBlock.indexOf('shouldAcknowledgeBareWake('), 'a request is sent before any acknowledgement is considered');
assert.doesNotMatch(handoffBlock, /morningBriefing\.runWakeRoutine\(/, 'the hand-off must not autoplay the morning routine');
assert.doesNotMatch(wakeBlock, /preloadMorningWakeContext\(/, 'arming wake must not start briefing and headline work');

const capabilitySource = await fs.readFile(new URL('../components/CapabilityControlCenter.tsx', import.meta.url), 'utf8');
assert.match(capabilitySource, /<FieldLabel>Hands-free<\/FieldLabel>/);
assert.match(capabilitySource, /Listening for 'Hey Jasper'/);
assert.match(capabilitySource, /aria-pressed=\{Boolean\(wakeControl\.active\)\}/);

const realtimeSource = await fs.readFile(new URL('../services/openAIRealtimeService.ts', import.meta.url), 'utf8');
assert.match(realtimeSource, /input_audio_buffer\.speech_started[\s\S]*userSpeechStartCallback\?\.\(\)/);
assert.match(realtimeSource, /input_audio_buffer\.speech_stopped[\s\S]*userSpeechEndCallback\?\.\(\)/);

const liveVoiceTypesSource = await fs.readFile(new URL('../services/liveVoiceTypes.ts', import.meta.url), 'utf8');
assert.match(liveVoiceTypesSource, /onUserSpeechStart\?: \(\) => void/);
assert.match(liveVoiceTypesSource, /onUserSpeechEnd\?: \(\) => void/);

console.log('wake handoff lifecycle checks passed');
