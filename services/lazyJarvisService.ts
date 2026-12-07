import type { ElevenLabsVoiceConfig, JarvisConnectOptions, JarvisDisconnectInfo, LiveVoiceService } from './liveVoiceTypes';
import type { JarvisService } from './jarvisService';

// Defers loading jarvisService (and the @google/genai SDK it pulls in) until a
// Gemini voice session actually connects, keeping both out of the main bundle.
// Mirrors LazyOpenAIRealtimeService, including the superseded-delegate and
// cancelled-during-startup handling.
export class LazyJarvisService implements LiveVoiceService {
  private delegate: JarvisService | null = null;
  private generation = 0;
  private inputMuted = false;
  private inputGated = false;
  private outputMuted = false;

  async connect(
    credential: string,
    voiceName: string,
    elevenLabsConfig: ElevenLabsVoiceConfig | null,
    onLog: (msg: string, source: any) => void,
    onToolCall: (name: string, args: any) => Promise<any>,
    onDisconnect: (info?: JarvisDisconnectInfo) => void,
    onAudioLevel?: (level: number) => void,
    onTranscript?: (role: 'user' | 'assistant', text: string) => void,
    onAssistantSpeechComplete?: () => void,
    options?: JarvisConnectOptions,
  ) {
    const generation = ++this.generation;
    onLog('Gemini Live: loading voice runtime…', 'SYSTEM');
    const { JarvisService } = await import('./jarvisService');
    if (generation !== this.generation) throw new Error('Gemini Live connection was cancelled before startup.');
    const service = new JarvisService();
    const superseded = this.delegate;
    this.delegate = service;
    if (superseded) void superseded.disconnect('superseded by newer connect').catch(() => undefined);
    service.setInputMuted(this.inputMuted);
    service.setInputGated(this.inputGated);
    service.setOutputMuted(this.outputMuted);
    const result = await service.connect(credential, voiceName, elevenLabsConfig, onLog, onToolCall, onDisconnect, onAudioLevel, onTranscript, onAssistantSpeechComplete, options);
    if (generation !== this.generation) {
      void service.disconnect('cancelled during startup').catch(() => undefined);
      throw new Error('Gemini Live connection was cancelled during startup.');
    }
    return result;
  }

  async disconnect(reason?: string) {
    this.generation += 1;
    const service = this.delegate;
    this.delegate = null;
    await service?.disconnect(reason);
  }

  isAssistantAudioActive() { return this.delegate?.isAssistantAudioActive() || false; }
  setInputMuted(muted: boolean) { this.inputMuted = muted; this.delegate?.setInputMuted(muted); }
  setInputGated(gated: boolean) { this.inputGated = gated; this.delegate?.setInputGated(gated); }
  setOutputMuted(muted: boolean) { this.outputMuted = muted; this.delegate?.setOutputMuted(muted); }
  stopVideoStream() { this.delegate?.stopVideoStream(); }
  speakScripted(text: string) { return this.delegate?.speakScripted(text) || false; }
  speakText(text: string) { return this.delegate?.speakText(text) || false; }
  suppressGenericAssistantOutput(ms?: number, reason?: string) { this.delegate?.suppressGenericAssistantOutput(ms, reason); }
  sendTextCommand(text: string) { return this.delegate?.sendTextCommand(text) || false; }
}
