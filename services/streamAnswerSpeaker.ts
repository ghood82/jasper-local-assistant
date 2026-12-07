export type StreamAnswerPriority = 'normal' | 'host-requested';
export type StreamAnswerOutcome = 'spoken' | 'expired' | 'cancelled' | 'busy';

export interface StreamAnswerItem {
  id: string;
  text: string;
  priority: StreamAnswerPriority;
  expiresAt: number;
}

export interface StreamAnswerStatus {
  state: 'idle' | 'speaking' | 'paused' | 'unavailable';
  queued: number;
  reason?: string;
}

export interface StreamAnswerSpeaker {
  speak(item: StreamAnswerItem): Promise<StreamAnswerOutcome>;
  cancel(id?: string): void;
  pause(paused: boolean): void;
  status(): StreamAnswerStatus;
}

export type StreamAnswerOutput = { sinkId: string | null } | { blocked: string };

export interface StreamAnswerVoiceAdapter {
  readonly canTargetSink: boolean;
  play(text: string, options: { signal: AbortSignal; sinkId: string | null }): Promise<void>;
  close(): Promise<void>;
}

export interface StreamAnswerBusySignals {
  hostSpeaking(): boolean;
  jasperSpeaking(): boolean;
  callAssistActive(): boolean;
  meetingRecording(): boolean;
}

export interface StreamAnswerClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface StreamAnswerSpeakerOptions {
  adapter: StreamAnswerVoiceAdapter;
  isBusy: StreamAnswerBusySignals;
  isKillSwitchActive: () => boolean;
  output?: () => StreamAnswerOutput;
  clock?: StreamAnswerClock;
  pollMs?: number;
  onChange?: (status: StreamAnswerStatus) => void;
}

export interface ControlledStreamAnswerSpeaker extends StreamAnswerSpeaker {
  refresh(): void;
  close(): Promise<void>;
}

export const STREAM_ANSWER_QUEUE_MAX = 3;
export const STREAM_ANSWER_TTL_MS = 60_000;

const BUSY_REASONS: Array<[keyof StreamAnswerBusySignals, string]> = [
  ['hostSpeaking', 'Busy: the host is speaking.'],
  ['jasperSpeaking', 'Busy: Jasper is in a turn with the host.'],
  ['callAssistActive', 'Busy: Call Assist is active.'],
  ['meetingRecording', 'Busy: a meeting is being recorded.'],
];
const SINK_UNSUPPORTED = 'This voice cannot play to the broadcast device. Choose Private or another voice.';

const systemClock: StreamAnswerClock = {
  now: () => Date.now(),
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: handle => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface Entry {
  id: string;
  text: string;
  priority: StreamAnswerPriority;
  expiresAt: number;
  seq: number;
  resolve: (outcome: StreamAnswerOutcome) => void;
}

const outranks = (a: Entry, b: Entry) => (
  Number(b.priority === 'host-requested') - Number(a.priority === 'host-requested') || b.seq - a.seq
);

export function createStreamAnswerSpeaker(options: StreamAnswerSpeakerOptions): ControlledStreamAnswerSpeaker {
  const { adapter, isBusy, isKillSwitchActive } = options;
  const output = options.output || (() => ({ sinkId: null }));
  const clock = options.clock || systemClock;
  const pollMs = options.pollMs ?? 250;
  let queue: Entry[] = [];
  let current: { entry: Entry; controller: AbortController; sinkId: string | null } | null = null;
  let paused = false;
  let closed = false;
  let seq = 0;
  let timer: unknown = null;
  let lastError = '';
  let failedSink: { sinkId: string; reason: string } | null = null;

  const busyReason = () => BUSY_REASONS.find(([key]) => isBusy[key]())?.[1] || '';
  const route = (): { sinkId: string | null } | { blocked: string } => {
    const target = output();
    if ('sinkId' in target && failedSink?.sinkId === target.sinkId) return { blocked: failedSink.reason };
    failedSink = null;
    if ('blocked' in target) return target;
    return target.sinkId !== null && !adapter.canTargetSink ? { blocked: SINK_UNSUPPORTED } : target;
  };

  const enqueue = (entry: Entry) => {
    queue.push(entry);
    queue.sort(outranks);
    while (queue.length > STREAM_ANSWER_QUEUE_MAX) queue.pop()!.resolve('busy');
  };

  const interrupt = (requeue: boolean) => {
    if (!current) return;
    const { entry, controller } = current;
    current = null;
    controller.abort();
    if (!requeue) entry.resolve('cancelled');
    else if (entry.expiresAt > clock.now()) enqueue(entry);
    else entry.resolve('expired');
  };

  const clearQueue = (outcome: StreamAnswerOutcome) => {
    const dropped = queue;
    queue = [];
    dropped.forEach(entry => entry.resolve(outcome));
  };

  const start = (entry: Entry, sinkId: string | null) => {
    queue = queue.filter(queued => queued !== entry);
    const controller = new AbortController();
    const playing = { entry, controller, sinkId };
    current = playing;
    lastError = '';
    const finish = (outcome: StreamAnswerOutcome, error?: unknown) => {
      if (current !== playing) return;
      current = null;
      if (sinkId !== null && error instanceof Error && error.name === 'AudioSinkError') {
        failedSink = { sinkId, reason: `${error.message} Answers are held: choose Private, or check the device and pick Broadcast again.` };
        enqueue(entry);
      } else {
        if (error) lastError = `The last answer was not spoken: ${error instanceof Error ? error.message : String(error)}`;
        entry.resolve(outcome);
      }
      pump();
    };
    adapter.play(entry.text, { signal: controller.signal, sinkId }).then(
      () => finish('spoken'),
      error => finish('cancelled', error),
    );
  };

  function pump() {
    if (timer !== null) clock.clearTimeout(timer);
    timer = null;
    if (closed) return;
    if (isKillSwitchActive()) {
      interrupt(false);
      clearQueue('cancelled');
    } else {
      const now = clock.now();
      queue.filter(entry => entry.expiresAt <= now).forEach(entry => entry.resolve('expired'));
      queue = queue.filter(entry => entry.expiresAt > now);
      const target = route();
      const blocked = paused || 'blocked' in target || Boolean(busyReason());
      if (current && (blocked || ('sinkId' in target && target.sinkId !== current.sinkId))) interrupt(true);
      if (!current && !blocked && queue.length && 'sinkId' in target) start(queue[0], target.sinkId);
      if (current || queue.length) timer = clock.setTimeout(pump, pollMs);
    }
    options.onChange?.(status());
  }

  function status(): StreamAnswerStatus {
    const queued = queue.length;
    if (isKillSwitchActive()) return { state: 'unavailable', queued, reason: 'The kill switch is on.' };
    if (paused) return { state: 'paused', queued };
    if (current) return { state: 'speaking', queued };
    const target = route();
    if ('blocked' in target) return { state: 'unavailable', queued, reason: target.blocked };
    const reason = (queued ? busyReason() : '') || lastError;
    return reason ? { state: 'idle', queued, reason } : { state: 'idle', queued };
  }

  return {
    speak(item) {
      return new Promise<StreamAnswerOutcome>(resolve => {
        const now = clock.now();
        const text = item.text.trim();
        if (closed || isKillSwitchActive() || !text) return resolve('cancelled');
        if (item.expiresAt <= now) return resolve('expired');
        if (current?.entry.id === item.id || queue.some(entry => entry.id === item.id)) return resolve('busy');
        failedSink = null;
        let settled = false;
        enqueue({
          id: item.id,
          text,
          priority: item.priority,
          expiresAt: Math.min(item.expiresAt, now + STREAM_ANSWER_TTL_MS),
          seq: ++seq,
          resolve: outcome => { if (!settled) { settled = true; resolve(outcome); } },
        });
        pump();
      });
    },
    cancel(id) {
      const matches = (entry: Entry) => id === undefined || entry.id === id;
      const dropped = queue.filter(matches);
      queue = queue.filter(entry => !matches(entry));
      dropped.forEach(entry => entry.resolve('cancelled'));
      if (current && matches(current.entry)) interrupt(false);
      pump();
    },
    pause(next) {
      paused = next;
      pump();
    },
    status,
    refresh: () => pump(),
    async close() {
      closed = true;
      if (timer !== null) clock.clearTimeout(timer);
      timer = null;
      interrupt(false);
      clearQueue('cancelled');
      await adapter.close();
    },
  };
}

const UNSAFE_NAME = /[@<>{}[\]`\\/:#]|https?|www\.|\.[a-z]{2,}\b|\d{3,}/i;

export function spokenAnswerText(finalText: string, attribution?: { enabled: boolean; displayName: string }) {
  const answer = finalText.trim();
  const name = attribution?.enabled ? attribution.displayName.trim() : '';
  return name && name.length <= 32 && !UNSAFE_NAME.test(name) ? `To ${name}: ${answer}` : answer;
}
