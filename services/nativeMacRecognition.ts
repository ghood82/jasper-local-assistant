interface NativeSpeechEvent {
  id: string;
  type: 'ready' | 'partial' | 'final' | 'end' | 'error';
  text: string;
}
export interface NativeSpeechBridge {
  enableMacVoice(): Promise<boolean>;
  startMacVoice(id: string): Promise<void>;
  stopMacVoice(id: string): Promise<void>;
  onMacVoice(callback: (message: NativeSpeechEvent) => void): () => void;
}

export function nativeSpeechBridge(): NativeSpeechBridge | undefined {
  const desktop = (window as Window & { jasperDesktop?: Partial<NativeSpeechBridge> }).jasperDesktop;
  return desktop?.startMacVoice ? desktop as NativeSpeechBridge : undefined;
}

// Called synchronously by a voice button, before loading the lazy service.
export function enableNativeVoiceFromClick() {
  void nativeSpeechBridge()?.enableMacVoice().catch(() => undefined);
}

export class NativeMacRecognition {
  continuous = true;
  interimResults = true;
  lang = 'en-US';
  onstart: (() => void) | null = null;
  onresult: ((event: { resultIndex: number; results: { isFinal: boolean; 0: { transcript: string } }[] }) => void) | null = null;
  onerror: ((event: { error: string; message?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  private id = '';
  private removeListener?: () => void;

  start() {
    const bridge = nativeSpeechBridge();
    if (!bridge) throw new Error('Native speech is unavailable.');
    const id = crypto.randomUUID();
    this.id = id;
    this.removeListener = bridge.onMacVoice(message => {
      if (this.id !== id || message.id !== id) return;
      if (message.type === 'ready') this.onstart?.();
      else if (message.type === 'end') { this.abort(); this.onend?.(); }
      else if (message.type === 'error') this.onerror?.({ error: 'native', message: message.text });
      else this.onresult?.({ resultIndex: 0, results: [{ isFinal: message.type === 'final', 0: { transcript: message.text } }] });
    });
    void bridge.startMacVoice(id).catch(() => {
      if (this.id === id) this.onerror?.({ error: 'native', message: 'Click Start voice or Start wake listening to start the Mac speech helper.' });
    });
  }

  abort() {
    const id = this.id;
    this.id = '';
    this.removeListener?.();
    this.removeListener = undefined;
    if (id) void nativeSpeechBridge()?.stopMacVoice(id).catch(() => undefined);
  }
}
