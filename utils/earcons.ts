// Tiny synthesized UI sounds ("earcons"), in the spirit of macOS system sounds:
// short, soft, and never louder than speech. No audio files ship with Jasper;
// every sound is a few sine/triangle notes shaped with a quick envelope.

export type EarconName = 'wake' | 'listen' | 'success' | 'attention' | 'open' | 'close' | 'celebrate';

const STORAGE_KEY = 'jasper.sounds';

type Note = { frequency: number; start: number; duration: number; type?: OscillatorType; gain?: number };

const EARCONS: Record<EarconName, Note[]> = {
  // Two rising notes: "I'm here."
  wake: [
    { frequency: 880, start: 0, duration: 0.12 },
    { frequency: 1318.5, start: 0.08, duration: 0.2 },
  ],
  listen: [{ frequency: 1046.5, start: 0, duration: 0.09, gain: 0.6 }],
  // Major third up: done.
  success: [
    { frequency: 659.25, start: 0, duration: 0.1 },
    { frequency: 830.6, start: 0.07, duration: 0.18 },
  ],
  // Two soft low notes: needs you.
  attention: [
    { frequency: 440, start: 0, duration: 0.12, type: 'triangle' },
    { frequency: 392, start: 0.1, duration: 0.2, type: 'triangle' },
  ],
  open: [{ frequency: 1567.98, start: 0, duration: 0.06, gain: 0.45 }],
  close: [{ frequency: 1174.66, start: 0, duration: 0.06, gain: 0.4 }],
  // Arpeggio for fun moments.
  celebrate: [523.25, 659.25, 783.99, 1046.5, 1318.5].map((frequency, index) => ({ frequency, start: index * 0.07, duration: 0.22 })),
};

let context: AudioContext | null = null;

export function earconsEnabled(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setEarconsEnabled(enabled: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Private windows can refuse storage; sounds just stay at the default.
  }
  window.dispatchEvent(new CustomEvent('jasper-earcons-changed', { detail: { enabled } }));
}

export function playEarcon(name: EarconName, volume = 0.08) {
  if (typeof window === 'undefined' || !earconsEnabled()) return;
  const notes = EARCONS[name];
  if (!notes) return;
  try {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) return;
    context = context && context.state !== 'closed' ? context : new AudioContextClass();
    if (context.state === 'suspended') void context.resume();
    const now = context.currentTime + 0.01;
    for (const note of notes) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.type = note.type || 'sine';
      oscillator.frequency.setValueAtTime(note.frequency, now + note.start);
      const peak = volume * (note.gain ?? 1);
      gain.gain.setValueAtTime(0.0001, now + note.start);
      gain.gain.exponentialRampToValueAtTime(peak, now + note.start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.start + note.duration);
      oscillator.connect(gain).connect(context.destination);
      oscillator.start(now + note.start);
      oscillator.stop(now + note.start + note.duration + 0.02);
    }
  } catch {
    // Audio is decoration; never let it break the app.
  }
}
