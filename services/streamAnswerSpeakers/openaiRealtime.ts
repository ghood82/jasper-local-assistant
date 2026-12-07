import { LazyOpenAIRealtimeService } from '../lazyOpenAIRealtimeService.ts';
import { createLiveVoiceAnswerAdapter, type LiveVoiceAnswerConfig } from './liveVoice.ts';

type OpenAIRealtimeAnswerConfig = Pick<LiveVoiceAnswerConfig, 'voiceName' | 'createInput' | 'maxSpeechMs'>
  & Partial<Pick<LiveVoiceAnswerConfig, 'createService'>>;

export function createOpenAIRealtimeAnswerAdapter(config: OpenAIRealtimeAnswerConfig) {
  return createLiveVoiceAnswerAdapter({
    createService: () => new LazyOpenAIRealtimeService(),
    ...config,
    credential: '',
    voiceProviderMode: 'openai-realtime',
  });
}
