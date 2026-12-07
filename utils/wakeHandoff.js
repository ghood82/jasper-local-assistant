export const DEFAULT_WAKE_COMMAND_GRACE_MS = 1400;

const cleanCommand = value => String(value || '').replace(/\s+/g, ' ').trim();

// A bare "Hey Jasper" (no request with it) gets one short spoken word, so the
// user knows Jasper heard them. Never when a request came with the wake phrase,
// and never while the user is talking: that would talk over them.
export function shouldAcknowledgeBareWake({ command = '', connected = false, userSpeaking = false, voiceProfileId = '' } = {}) {
  return Boolean(connected) && !userSpeaking && !cleanCommand(command) && voiceProfileId !== 'spam-caller';
}

export class WakeHandoffCoordinator {
  constructor() {
    this.sequence = 0;
    this.phase = 'idle';
  }

  begin(inlineCommand = '') {
    this.sequence += 1;
    const command = cleanCommand(inlineCommand);
    if (command) {
      this.phase = 'handoff';
      return { kind: 'handoff', command, sequence: this.sequence };
    }

    this.phase = 'collecting';
    return { kind: 'collect', command: '', sequence: this.sequence };
  }

  acceptFollowup(command) {
    if (this.phase !== 'collecting') return { kind: 'ignored', command: '', sequence: this.sequence };
    const cleaned = cleanCommand(command);
    if (!cleaned) return { kind: 'collect', command: '', sequence: this.sequence };
    this.phase = 'handoff';
    return { kind: 'handoff', command: cleaned, sequence: this.sequence };
  }

  expire(sequence = this.sequence) {
    if (sequence !== this.sequence || this.phase !== 'collecting') {
      return { kind: 'ignored', command: '', sequence: this.sequence };
    }
    this.phase = 'handoff';
    return { kind: 'handoff', command: '', sequence: this.sequence };
  }

  isCollecting() {
    return this.phase === 'collecting';
  }

  reset() {
    this.sequence += 1;
    this.phase = 'idle';
  }
}
