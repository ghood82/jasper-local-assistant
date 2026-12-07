/**
 * One loudness meter for every voice path, so Jasper's eye pulses the same way
 * whichever provider is speaking.
 *
 * It reads the raw waveform and returns its RMS over roughly 20 ms. Unlike an
 * analyser's frequency data, the waveform is not averaged over time, so the
 * rise and fall of each syllable survives.
 */

/** Scales speech RMS (typically 0.05–0.2) into a useful 0..1 range. */
export const VOICE_LEVEL_GAIN = 3.8;

/**
 * Meter level above which Jasper counts as speaking. The status label, the
 * orb's voice-active flag and the eye all use it, so they agree.
 */
export const SPEAKING_LEVEL = 0.035;

/** RMS of a block of samples, scaled to the meter's 0..1 range. */
export function voiceLevelFromSamples(samples: ArrayLike<number>): number {
  const length = samples.length;
  if (!length) return 0;
  let sumSquares = 0;
  for (let index = 0; index < length; index += 1) {
    const sample = samples[index];
    sumSquares += sample * sample;
  }
  return Math.min(1, Math.sqrt(sumSquares / length) * VOICE_LEVEL_GAIN);
}

/**
 * Returns a function that reads the current loudness (0..1) of whatever is
 * playing through `analyser`. Call it once per animation frame.
 */
export function createVoiceLevelMeter(analyser: AnalyserNode, sampleRate: number): () => number {
  // About 20 ms of audio, whatever the output device's rate: long enough to
  // span a pitch period of a low voice, short enough to follow syllables.
  const wanted = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate * 0.02 : 960;
  analyser.fftSize = Math.max(256, Math.min(8192, 2 ** Math.ceil(Math.log2(wanted))));
  const floats = new Float32Array(analyser.fftSize);
  let bytes: Uint8Array | null = null;

  return () => {
    if (typeof analyser.getFloatTimeDomainData === 'function') {
      analyser.getFloatTimeDomainData(floats);
      return voiceLevelFromSamples(floats);
    }
    // Older WebKit has only the 8-bit waveform.
    if (typeof analyser.getByteTimeDomainData === 'function') {
      bytes ??= new Uint8Array(floats.length);
      analyser.getByteTimeDomainData(bytes);
      for (let index = 0; index < bytes.length; index += 1) {
        floats[index] = (bytes[index] - 128) / 128;
      }
      return voiceLevelFromSamples(floats);
    }
    return 0;
  };
}

export interface StreamVoiceTap {
  /** Current loudness (0..1) of the stream playing on `element`, or 0 if there is none or it is muted. */
  read(element: HTMLMediaElement): number;
  release(): void;
}

/**
 * Reads the loudness of a WebRTC voice stream that an audio element is
 * playing.
 *
 * Chromium plays such a stream directly and hands a MediaElementSource
 * silence, so a meter on the element's own Web Audio chain reads zero. This
 * taps the stream itself instead. The tap is not connected to the speakers,
 * so nothing is played twice.
 */
export function createStreamVoiceTap(context: AudioContext): StreamVoiceTap {
  let tapped: MediaStream | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let meter: (() => number) | null = null;

  const release = () => {
    try { source?.disconnect(); } catch { /* already gone with its context */ }
    source = null;
    meter = null;
    tapped = null;
  };

  return {
    read(element) {
      const stream = element.srcObject as MediaStream | null;
      if (!stream || typeof stream.getAudioTracks !== 'function') {
        if (tapped) release();
        return 0;
      }
      if (stream !== tapped) {
        // The stream is attached before its audio track; wait for the track.
        if (!stream.getAudioTracks().length) return 0;
        release();
        // Remembered even if the tap fails, so a browser that cannot do this
        // is not asked again on every frame.
        tapped = stream;
        try {
          source = context.createMediaStreamSource(stream);
          const analyser = context.createAnalyser();
          source.connect(analyser);
          meter = createVoiceLevelMeter(analyser, context.sampleRate);
        } catch {
          meter = null;
        }
      }
      // A muted element is silent to the listener, whatever the stream carries.
      return meter && !element.muted ? meter() : 0;
    },
    release,
  };
}
