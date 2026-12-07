import type { StreamAnswerOutput } from '../services/streamAnswerSpeaker.ts';

export type AudioRouteState = 'private' | 'broadcast-unavailable' | 'broadcast-unverified' | 'broadcast-route-ready';

export const AUDIO_ROUTE_LABELS: Record<AudioRouteState, string> = {
  private: 'Private (active): answers play only on this computer',
  'broadcast-unavailable': 'Broadcast unavailable',
  'broadcast-unverified': 'Broadcast not verified',
  'broadcast-route-ready': 'Broadcast route ready',
};

export const BROADCAST_SETUP_STEPS = [
  'Install a virtual audio device or audio mixer yourself. Jasper does not install drivers.',
  'Choose Broadcast here and run the route check. It plays a short quiet tone on that device.',
  'In StreamYard or on your TikTok LIVE page, set the microphone to the same virtual device yourself. Jasper cannot see or change that setting.',
];

export interface BroadcastDevice {
  outputId: string;
  inputId: string;
  label: string;
}

export interface AudioRouteStatus {
  state: AudioRouteState;
  label: string;
  device?: string;
  notice?: string;
  steps: string[];
  devices: BroadcastDevice[];
  outputId?: string;
}

const TONE_HZ = 1_000;
const LISTEN_MS = 700;
const PAUSED = 'Answers are paused. Reconnect the device and run the check again, or choose Private.';

export const supportsSinkSelection = () => (
  typeof HTMLMediaElement !== 'undefined' && typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === 'function'
);

export async function listBroadcastDevices(): Promise<BroadcastDevice[]> {
  const devices = (await navigator.mediaDevices.enumerateDevices())
    .filter(device => device.deviceId && device.deviceId !== 'default' && device.deviceId !== 'communications');
  return devices.filter(device => device.kind === 'audiooutput').flatMap(output => {
    const input = devices.find(device => device.kind === 'audioinput'
      && ((output.groupId && device.groupId === output.groupId) || (output.label && device.label === output.label)));
    return input ? [{ outputId: output.deviceId, inputId: input.deviceId, label: output.label || 'Unnamed device' }] : [];
  });
}

async function toneReaches(device: BroadcastDevice) {
  const context = new AudioContext();
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  const toneOut = context.createMediaStreamDestination();
  const analyser = context.createAnalyser();
  const element = new Audio();
  let capture: MediaStream | null = null;
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      context.resume(),
      new Promise<never>((_, reject) => {
        readyTimer = setTimeout(() => reject(new Error('Route audio did not become ready.')), 2_000);
      }),
    ]);
    clearTimeout(readyTimer);
    if (context.state !== 'running') throw new Error('Route audio is not running.');
    oscillator.frequency.value = TONE_HZ;
    gain.gain.value = 0.1;
    oscillator.connect(gain).connect(toneOut);
    oscillator.start();
    await (element as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(device.outputId);
    element.srcObject = toneOut.stream;
    await element.play();
    capture = await navigator.mediaDevices.getUserMedia({
      audio: { deviceId: { exact: device.inputId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    analyser.fftSize = 2048;
    context.createMediaStreamSource(capture).connect(analyser);
    await new Promise(resolve => setTimeout(resolve, LISTEN_MS));
    const bins = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(bins);
    const levels = Array.from(bins, value => (Number.isFinite(value) ? value : -200));
    const toneBin = Math.round(TONE_HZ / (context.sampleRate / analyser.fftSize));
    const tone = Math.max(...levels.slice(toneBin - 2, toneBin + 3));
    const median = [...levels].sort((a, b) => a - b)[levels.length >> 1];
    return tone > -70 && tone - median > 25;
  } finally {
    clearTimeout(readyTimer);
    try { oscillator.stop(); } catch {}
    element.pause();
    element.srcObject = null;
    capture?.getTracks().forEach(track => track.stop());
    await context.close().catch(() => undefined);
  }
}

export function createAudioRouter() {
  let state: AudioRouteState = 'private';
  let device: BroadcastDevice | null = null;
  let devices: BroadcastDevice[] = [];
  let notice = '';
  let generation = 0;
  let stopWatching: (() => void) | null = null;
  const listeners = new Set<(status: AudioRouteStatus) => void>();

  const status = (): AudioRouteStatus => ({
    state,
    label: AUDIO_ROUTE_LABELS[state],
    ...(device ? { device: device.label } : {}),
    ...(notice ? { notice } : {}),
    steps: BROADCAST_SETUP_STEPS,
    devices,
    ...(device ? { outputId: device.outputId } : {}),
  });

  const set = (next: AudioRouteState, nextNotice = '', nextDevice = device) => {
    generation += 1;
    state = next;
    notice = nextNotice;
    device = nextDevice;
    if (next === 'private' || next === 'broadcast-unavailable' || !nextDevice) {
      stopWatching?.();
      stopWatching = null;
    }
    const snapshot = status();
    listeners.forEach(listener => listener(snapshot));
    return snapshot;
  };

  const lose = (why: string) => {
    if (state === 'broadcast-unverified' || state === 'broadcast-route-ready') set('broadcast-unavailable', `${why} ${PAUSED}`);
  };

  const watch = () => {
    stopWatching?.();
    let active = true;
    let permission: PermissionStatus | null = null;
    const onDeviceChange = () => {
      void listBroadcastDevices().then(pairs => {
        if (active && !pairs.some(pair => pair.outputId === device?.outputId && pair.inputId === device?.inputId)) {
          lose('The broadcast device disconnected or can no longer be seen.');
        }
      }, () => lose('Jasper can no longer list audio devices.'));
    };
    const onPermission = () => {
      if (active && permission?.state !== 'granted') lose('Microphone permission was turned off, so the broadcast device can no longer be checked.');
    };
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
    void navigator.permissions?.query({ name: 'microphone' as PermissionName }).then(result => {
      permission = result;
      if (active) result.addEventListener('change', onPermission);
    }, () => undefined);
    stopWatching = () => {
      active = false;
      navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange);
      permission?.removeEventListener('change', onPermission);
    };
  };

  return {
    status,
    subscribe(listener: (status: AudioRouteStatus) => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    choosePrivate: () => set('private', '', null),
    async chooseBroadcast(outputId?: string) {
      if (!supportsSinkSelection()) {
        return set('broadcast-unavailable', 'This browser cannot send audio to a chosen output device.', null);
      }
      set('broadcast-unverified', 'Listing audio devices. Answers are paused until the chosen route is checked.', null);
      const started = generation;
      const pairs = await listBroadcastDevices().catch(() => []);
      if (generation !== started) return status();
      devices = pairs;
      const chosen = pairs.find(pair => outputId === undefined || pair.outputId === outputId);
      if (!chosen) {
        return set('broadcast-unavailable', 'No output device with a matching input was found. A virtual audio device or mixer provides both; follow the setup steps, then try again.', null);
      }
      const snapshot = set('broadcast-unverified', `Run the route check before answers go to ${chosen.label}.`, chosen);
      watch();
      return snapshot;
    },
    async checkRoute() {
      if (!device || (state !== 'broadcast-unverified' && state !== 'broadcast-route-ready')) return status();
      const checking = device;
      const started = generation;
      let reached = false;
      let failure = `The test tone did not reach ${checking.label}'s input. Check the device and try again.`;
      try {
        reached = await toneReaches(checking);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'NotAllowedError') {
          failure = "Jasper needs microphone permission to listen to the chosen device's input for the check.";
        } else {
          failure = 'Audio for the route check could not start. Check your browser audio permission and try again.';
        }
      }
      if (generation !== started) return status();
      return reached
        ? set('broadcast-route-ready', `Route check passed on ${checking.label}: the test tone came back on its matching input. Jasper cannot tell whether that is a virtual device. Set StreamYard's or TikTok's microphone to it yourself; Jasper cannot see that setting.`)
        : set('broadcast-unverified', failure);
    },
    speechOutput(): StreamAnswerOutput {
      if (state === 'private') return { sinkId: null };
      if (state === 'broadcast-route-ready' && device) return { sinkId: device.outputId };
      return { blocked: notice || 'Broadcast is not verified. Run the route check or choose Private.' };
    },
    dispose() {
      stopWatching?.();
      stopWatching = null;
      listeners.clear();
    },
  };
}

export type AudioRouter = ReturnType<typeof createAudioRouter>;
