export type HomeIntercomReplyStatus = 'waiting' | 'hearing' | 'finishing';

export interface HomeIntercomReplyOptions {
  signal?: AbortSignal;
  onStatus?: (status: HomeIntercomReplyStatus) => void;
  waitForSpeechMs?: number;
  maxRecordingMs?: number;
  silenceMs?: number;
}
export class HomeIntercomNoSpeechError extends Error {
  constructor(message = 'No spoken reply was heard.') {
    super(message);
    this.name = 'HomeIntercomNoSpeechError';
  }
}

export function computeHomeIntercomRms(samples: Uint8Array) {
  if (!samples.length) return 0;
  let sum = 0;
  for (const sample of samples) {
    const normalized = (sample - 128) / 128;
    sum += normalized * normalized;
  }
  return Math.sqrt(sum / samples.length);
}

export function chooseHomeIntercomMimeType() {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return '';
  return [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ].find(type => MediaRecorder.isTypeSupported(type)) || '';
}

export async function recordHomeIntercomReply(options: HomeIntercomReplyOptions = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access is unavailable in this browser.');
  }
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('Reply recording is unavailable in this browser.');
  }

  const waitForSpeechMs = Math.max(3000, options.waitForSpeechMs || 9000);
  const maxRecordingMs = Math.max(waitForSpeechMs + 1000, options.maxRecordingMs || 22000);
  const silenceMs = Math.max(700, options.silenceMs || 1500);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
  });

  const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioContextClass) {
    stream.getTracks().forEach(track => track.stop());
    throw new Error('Audio level detection is unavailable in this browser.');
  }

  const audioContext = new AudioContextClass();
  const source = audioContext.createMediaStreamSource(stream);
  const analyser = audioContext.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0.35;
  source.connect(analyser);

  const mimeType = chooseHomeIntercomMimeType();
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  const chunks: BlobPart[] = [];
  const samples = new Uint8Array(analyser.fftSize);
  const startedAt = performance.now();
  let voiceStarted = false;
  let voiceStartedAt = 0;
  let silenceStartedAt = 0;
  let noiseFloor = 0.01;
  let frameId = 0;
  let settled = false;
  let stopReason: 'speech_complete' | 'no_speech' | 'max_duration' | 'aborted' = 'no_speech';

  options.onStatus?.('waiting');

  return await new Promise<Blob>((resolve, reject) => {
    const cleanup = () => {
      if (frameId) window.cancelAnimationFrame(frameId);
      options.signal?.removeEventListener('abort', abort);
      try { source.disconnect(); } catch {}
      try { analyser.disconnect(); } catch {}
      stream.getTracks().forEach(track => track.stop());
      void audioContext.close().catch(() => undefined);
    };

    const finish = (reason: typeof stopReason) => {
      if (settled) return;
      settled = true;
      stopReason = reason;
      options.onStatus?.('finishing');
      if (recorder.state !== 'inactive') recorder.stop();
      else recorder.onstop?.(new Event('stop'));
    };

    const abort = () => finish('aborted');

    recorder.ondataavailable = event => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    recorder.onerror = event => {
      cleanup();
      reject(new Error((event as any).error?.message || 'Reply recording failed.'));
    };
    recorder.onstop = () => {
      cleanup();
      if (stopReason === 'aborted') {
        reject(new DOMException('Reply recording was cancelled.', 'AbortError'));
        return;
      }
      if (!voiceStarted || stopReason === 'no_speech') {
        reject(new HomeIntercomNoSpeechError());
        return;
      }
      const blob = new Blob(chunks, { type: recorder.mimeType || mimeType || 'audio/webm' });
      if (blob.size < 256) {
        reject(new Error('The recorded reply was empty.'));
        return;
      }
      resolve(blob);
    };

    const sample = (time: number) => {
      if (settled) return;
      analyser.getByteTimeDomainData(samples);
      const rms = computeHomeIntercomRms(samples);
      const elapsed = time - startedAt;

      if (!voiceStarted && elapsed < 650) {
        noiseFloor = Math.max(0.006, (noiseFloor * 0.86) + (rms * 0.14));
      }
      const voiceThreshold = Math.max(0.032, noiseFloor * 2.8);
      const silenceThreshold = Math.max(0.018, voiceThreshold * 0.62);

      if (!voiceStarted && rms >= voiceThreshold) {
        voiceStarted = true;
        voiceStartedAt = time;
        silenceStartedAt = 0;
        options.onStatus?.('hearing');
      } else if (voiceStarted) {
        if (rms <= silenceThreshold && time - voiceStartedAt > 600) {
          if (!silenceStartedAt) silenceStartedAt = time;
          if (time - silenceStartedAt >= silenceMs) {
            finish('speech_complete');
            return;
          }
        } else {
          silenceStartedAt = 0;
        }
      }

      if (!voiceStarted && elapsed >= waitForSpeechMs) {
        finish('no_speech');
        return;
      }
      if (elapsed >= maxRecordingMs) {
        finish('max_duration');
        return;
      }
      frameId = window.requestAnimationFrame(sample);
    };

    options.signal?.addEventListener('abort', abort, { once: true });
    recorder.start(250);
    frameId = window.requestAnimationFrame(sample);
  });
}
