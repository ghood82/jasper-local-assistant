export type VoiceProviderMode =
  | 'gemini-live'
  | 'gemini-live-31'
  | 'gemini-live-35-elevenlabs'
  | 'openai-realtime'
  | 'openai-realtime-elevenlabs'
  | 'cli-voice';
export type ElevenLabsLatencyMode = 'standard' | 'fast';

export interface ElevenLabsVoiceConfig {
  apiKey: string;
  voiceId: string;
  latencyMode?: ElevenLabsLatencyMode;
}

export interface JarvisDisconnectInfo {
  unexpected: boolean;
  reason: 'manual' | 'closed' | 'error' | 'server';
  message?: string;
  recoverable?: boolean;
  retryDelayMs?: number;
  closeCode?: number;
  closeReason?: string;
  wasClean?: boolean;
  sessionMode?: 'active' | 'wake' | 'transcription';
  providerCloseKind?: 'unsupported' | 'internal';
  assistantAudioActive?: boolean;
}

export interface OpenAIModelFallbackInfo {
  requestedModel: string;
  actualModel: string;
}

export interface JarvisConnectOptions {
  onModelFallback?: (info: OpenAIModelFallbackInfo) => void;
  wakeOnly?: boolean;
  transcriptionOnly?: boolean;
  transcriptionLabel?: string;
  geminiLiveModel?: string;
  voiceProviderMode?: VoiceProviderMode;
  mediaStream?: MediaStream;
  onReady?: () => void;
  onUserSpeechActivity?: () => void;
  onUserSpeechStart?: () => void;
  onUserSpeechEnd?: () => void;
  voiceProfileId?: string;
  audioSinkId?: string;
}

export interface LiveVoiceService {
  connect(
    credential: string,
    voiceName: string,
    elevenLabsConfig: ElevenLabsVoiceConfig | null,
    onLog: (msg: string, source: any) => void,
    onToolCall: (name: string, args: any, turnSignal?: AbortSignal) => Promise<any>,
    onDisconnect: (info?: JarvisDisconnectInfo) => void,
    onAudioLevel?: (level: number) => void,
    onTranscript?: (role: 'user' | 'assistant', text: string) => void,
    onAssistantSpeechComplete?: () => void,
    options?: JarvisConnectOptions,
  ): Promise<any>;
  disconnect(reason?: string): Promise<void>;
  isAssistantAudioActive(): boolean;
  setInputMuted(muted: boolean): void;
  setInputGated(gated: boolean): void;
  setOutputMuted(muted: boolean): void;
  stopVideoStream(): void;
  speakScripted(text: string): boolean;
  speakText(text: string): boolean;
  suppressGenericAssistantOutput(ms?: number, reason?: string): void;
  sendTextCommand(text: string): boolean;
}

export class AudioSinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioSinkError';
  }
}

// Every output path must reach the chosen device, or the connect fails:
// falling back to the default speakers would put audio where the host did not choose.
export async function routeAudioOutput(targets: unknown[], sinkId: string) {
  for (const target of targets) {
    const output = target as { setSinkId?: (id: string) => Promise<void> } | null;
    if (typeof output?.setSinkId !== 'function') {
      throw new AudioSinkError('This voice cannot play to the chosen output device in this browser.');
    }
    try {
      await output.setSinkId(sinkId);
    } catch (error) {
      throw new AudioSinkError(`The chosen output device could not be used (${error instanceof Error ? error.message : String(error)}).`);
    }
  }
}
