import assert from 'node:assert/strict';
import { readInitialVoiceProvider, resolveDefaultVoiceProvider, resolveGoogleSetupVoiceProvider, VOICE_PROVIDER_STORAGE_KEY } from '../utils/voiceProviderPreference.ts';

for (const value of [undefined, null, '', 'not-a-provider']) {
  assert.equal(resolveDefaultVoiceProvider(value), 'gemini-live-31');
}
for (const value of ['gemini-live', 'gemini-live-31', 'gemini-live-35-elevenlabs', 'openai-realtime', 'openai-realtime-elevenlabs', 'cli-voice']) {
  assert.equal(resolveDefaultVoiceProvider(value), value, 'Valid deployment overrides remain supported');
  assert.equal(readInitialVoiceProvider('gemini-live-31', () => value), value, 'Saved choices survive a default change');
}
assert.equal(readInitialVoiceProvider('openai-realtime', () => 'gemini-live'), 'gemini-live', 'A new deployment default cannot reroute an existing Google choice');
assert.equal(readInitialVoiceProvider('gemini-live-31', () => null), 'gemini-live-31');
assert.equal(readInitialVoiceProvider('openai-realtime', () => 'unknown'), 'openai-realtime');
assert.equal(readInitialVoiceProvider('gemini-live-31', () => { throw new Error('Storage denied'); }), 'gemini-live-31');
for (const saved of ['gemini-live', 'gemini-live-31', 'gemini-live-35-elevenlabs']) {
  assert.equal(resolveGoogleSetupVoiceProvider(readInitialVoiceProvider('openai-realtime', () => saved), 'gemini-live-31'), saved);
}
assert.equal(resolveGoogleSetupVoiceProvider('openai-realtime', 'gemini-live-35-elevenlabs'), 'gemini-live-35-elevenlabs');
assert.equal(resolveGoogleSetupVoiceProvider('openai-realtime', 'gemini-live'), 'gemini-live');
assert.equal(resolveGoogleSetupVoiceProvider('openai-realtime', 'openai-realtime-elevenlabs'), 'gemini-live-31');
assert.equal(resolveGoogleSetupVoiceProvider('invalid', 'invalid'), 'gemini-live-31');

assert.equal(VOICE_PROVIDER_STORAGE_KEY, 'jasper-voice-provider-mode');
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
// This trap covers the reader only. Browser tests cover App startup and explicit
// first-run selection, including the actual localStorage persistence path.
try {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
    getItem(key) { assert.equal(key, 'jasper-voice-provider-mode'); return 'gemini-live'; },
    setItem() { throw new Error('Default selection must not write preferences'); },
  } } });
  assert.equal(readInitialVoiceProvider('gemini-live-31'), 'gemini-live');
} finally {
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else delete globalThis.window;
}
console.log('Voice provider default, Google onboarding and saved-choice regression checks passed.');
