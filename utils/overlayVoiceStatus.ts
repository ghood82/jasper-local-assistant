export type OverlayVoiceStatusKind = 'idle' | 'reply' | 'error';

export type OverlayVoiceStatus = {
  kind: OverlayVoiceStatusKind;
  text: string;
  at: number;
};

type OverlayVoiceStatusListener = (status: OverlayVoiceStatus) => void;

const listeners = new Set<OverlayVoiceStatusListener>();
let current: OverlayVoiceStatus = { kind: 'idle', text: '', at: 0 };

export const getOverlayVoiceStatus = () => current;

export const publishOverlayVoiceStatus = (kind: OverlayVoiceStatusKind, text = '') => {
  current = {
    kind,
    text: String(text || '').trim(),
    at: Date.now(),
  };
  listeners.forEach(listener => {
    try {
      listener(current);
    } catch {
      // Overlay status must never break voice.
    }
  });
};

export const subscribeOverlayVoiceStatus = (listener: OverlayVoiceStatusListener) => {
  listeners.add(listener);
  listener(current);
  return () => {
    listeners.delete(listener);
  };
};
