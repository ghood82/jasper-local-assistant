export class LocalSpeechActivity {
  speaking = false;
  private lastSpeechAt = 0;

  constructor(private onStart: () => void, private onEnd: () => void) {}

  update(rms: number, now = Date.now()) {
    if (rms >= 0.015) {
      this.lastSpeechAt = now;
      if (!this.speaking) {
        this.speaking = true;
        this.onStart();
      }
    } else if (this.speaking && now - this.lastSpeechAt >= 350) {
      this.reset();
    }
  }

  reset() {
    if (!this.speaking) return;
    this.speaking = false;
    this.onEnd();
  }
}
