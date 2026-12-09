import type { VoiceProviderMode } from '../services/liveVoiceTypes';

export const VOICE_PROVIDER_STORAGE_KEY = 'jasper-voice-provider-mode';
const providerValues = new Set<VoiceProviderMode>([
  'gemini-live', 'gemini-live-31', 'gemini-live-35-elevenlabs',
  'openai-realtime', 'openai-realtime-elevenlabs', 'cli-voice',
]);
const isProvider = (value: unknown): value is VoiceProviderMode =>
  typeof value === 'string' && providerValues.has(value as VoiceProviderMode);

export const resolveDefaultVoiceProvider = (configured: unknown): VoiceProviderMode =>
  isProvider(configured) ? configured : 'gemini-live-31';

export const resolveGoogleSetupVoiceProvider = (current: unknown, configured: unknown): VoiceProviderMode => {
  const isGoogle = (value: unknown): value is VoiceProviderMode => isProvider(value) && value.startsWith('gemini-live');
  // The current value already includes any valid saved choice. Onboarding must
  // not replace it with a different Gemini model just because Google was chosen.
  return isGoogle(current) ? current : isGoogle(configured) ? configured : 'gemini-live-31';
};

export const readInitialVoiceProvider = (
  defaultProvider: VoiceProviderMode,
  readStored: () => unknown = () => window.localStorage.getItem(VOICE_PROVIDER_STORAGE_KEY),
): VoiceProviderMode => {
  try {
    const stored = readStored();
    // A saved choice is explicit. Updating the app's default must not rewrite it.
    if (isProvider(stored)) return stored;
  } catch {
    // Storage may be unavailable; the configured default still works this session.
  }
  return defaultProvider;
};
