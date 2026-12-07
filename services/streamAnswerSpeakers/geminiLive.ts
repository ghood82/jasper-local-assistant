import { LazyJarvisService } from '../lazyJarvisService.ts';
import { createLiveVoiceAnswerAdapter, type LiveVoiceAnswerConfig } from './liveVoice.ts';

type GeminiLiveAnswerConfig = Pick<LiveVoiceAnswerConfig, 'credential' | 'voiceName' | 'geminiLiveModel' | 'createInput' | 'maxSpeechMs'>
  & Partial<Pick<LiveVoiceAnswerConfig, 'createService'>>
  & { voiceProviderMode?: 'gemini-live' | 'gemini-live-31' };

export function createGeminiLiveAnswerAdapter(config: GeminiLiveAnswerConfig) {
  return createLiveVoiceAnswerAdapter({
    createService: () => new LazyJarvisService(),
    voiceProviderMode: 'gemini-live',
    ...config,
  });
}
