import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  createStreamAnswerSpeaker,
  type ControlledStreamAnswerSpeaker,
  type StreamAnswerBusySignals,
  type StreamAnswerStatus,
  type StreamAnswerVoiceAdapter,
} from '../services/streamAnswerSpeaker';
import { createLocalTtsAnswerAdapter } from '../services/streamAnswerSpeakers/localTts';
import { createAudioRouter, type AudioRouteStatus } from '../utils/audioRouting';
import {
  createStreamCohostClient,
  streamErrorMessage,
  type ConsentPreview,
  type SpeechItem,
  type StreamBridgePlatform,
  type StreamControlRequest,
  type StreamSnapshot,
} from '../utils/streamCohostClient';

export interface StreamAnswerVoiceChoice {
  id: string;
  label: string;
  create: () => StreamAnswerVoiceAdapter;
}

export interface StreamCohostOptions {
  enabled: boolean;
  busy: StreamAnswerBusySignals;
  realtimeVoice?: StreamAnswerVoiceChoice | null;
  /** Stops provider upload during Private playback while retaining local host detection. */
  gateHostInput?: (gated: boolean) => void;
}

export interface StreamCohostView {
  connection: 'connecting' | 'online' | 'offline';
  snapshot: StreamSnapshot | null;
  route: AudioRouteStatus;
  speaker: StreamAnswerStatus;
  voices: Array<{ id: string; label: string }>;
  voiceId: string;
  stopped: boolean;
  pending: string | null;
  message: { tone: 'info' | 'error'; text: string } | null;
  consent: { token: string; preview: ConsentPreview } | null;
  pairing: { code: string; expiresAt: number } | null;
  played: string[];
}

const LOCAL_VOICE: StreamAnswerVoiceChoice = {
  id: 'local',
  label: 'Local speech (no cost, Private only)',
  create: () => createLocalTtsAnswerAdapter(),
};

const STOPPED_MESSAGE = 'Stopped. Nothing is spoken, drafted or sent until you turn a mode back on.';
const sameSpeakerStatus = (a: StreamAnswerStatus, b: StreamAnswerStatus) => a.state === b.state && a.queued === b.queued && a.reason === b.reason;
const consentFits = (preview: ConsentPreview, { status, bridge }: StreamSnapshot) => !status.killSwitch && status.textMode === 'approve'
  && preview.streamId === status.streamId
  && preview.destinationFingerprint === bridge.destination?.fingerprint
  && preview.accountLabel === status.connector.account;
const stamped = (snapshot: StreamSnapshot): snapshot is StreamSnapshot & { epoch: string; revision: number } => (
  snapshot.epoch !== undefined && snapshot.revision !== undefined
);

function createStreamCohostController(options: () => StreamCohostOptions) {
  const client = createStreamCohostClient();
  const router = createAudioRouter();
  const listeners = new Set<() => void>();
  let speaker: ControlledStreamAnswerSpeaker | null = null;
  let gated = false;
  let view: StreamCohostView = {
    connection: 'connecting',
    snapshot: null,
    route: router.status(),
    speaker: { state: 'idle', queued: 0 },
    voices: [LOCAL_VOICE],
    voiceId: LOCAL_VOICE.id,
    stopped: false,
    pending: null,
    message: null,
    consent: null,
    pairing: null,
    played: [],
  };

  const update = (patch: Partial<StreamCohostView>) => {
    view = { ...view, ...patch };
    listeners.forEach(listener => listener());
  };
  const voiceChoices = () => {
    const realtime = options().realtimeVoice;
    return realtime ? [LOCAL_VOICE, realtime] : [LOCAL_VOICE];
  };

  const gate = () => {
    const next = view.speaker.state === 'speaking' && view.route.state === 'private';
    if (next === gated) return;
    gated = next;
    options().gateHostInput?.(next);
  };

  const buildSpeaker = () => {
    const previous = speaker;
    const choice = voiceChoices().find(voice => voice.id === view.voiceId) || LOCAL_VOICE;
    const created: ControlledStreamAnswerSpeaker = createStreamAnswerSpeaker({
      adapter: choice.create(),
      isBusy: {
        hostSpeaking: () => options().busy.hostSpeaking(),
        jasperSpeaking: () => options().busy.jasperSpeaking(),
        callAssistActive: () => options().busy.callAssistActive(),
        meetingRecording: () => options().busy.meetingRecording(),
      },
      isKillSwitchActive: () => Boolean(view.snapshot?.status.killSwitch),
      output: () => router.speechOutput(),
      onChange: status => {
        if (speaker !== created) return;
        if (!sameSpeakerStatus(status, view.speaker)) update({ speaker: status });
        gate();
      },
    });
    speaker = created;
    void previous?.close();
    created.pause(Boolean(view.snapshot?.status.paused));
  };

  // Snapshot order. Only the event stream, one ordered connection to the live helper, may move the
  // panel to another helper runtime; a status or control reply must come from the runtime shown and
  // be newer than the snapshot shown. Unstamped snapshots, from helpers without ordering, are
  // followed only until a stamped one has been shown. Anything else is dropped before it has any effect.
  let shown: { epoch: string; revision: number } | null = null;
  const replaced = new Set<string>();
  const admit = (snapshot: StreamSnapshot, live: boolean) => {
    if (!stamped(snapshot)) return shown === null;
    const { epoch, revision } = snapshot;
    if (replaced.has(epoch)) return false;
    if (shown?.epoch === epoch) {
      if (revision <= shown.revision) return false;
    } else if (shown) {
      if (!live) return false;
      replaced.add(shown.epoch);
    }
    shown = { epoch, revision };
    return true;
  };
  const fromShownRuntime = (snapshot: StreamSnapshot | null) => (
    snapshot !== null && (stamped(snapshot) ? snapshot.epoch === shown?.epoch : shown === null)
  );

  const applySnapshot = (snapshot: StreamSnapshot | null, live = false) => {
    if (!snapshot || !admit(snapshot, live)) return;
    const { status } = snapshot;
    const consent = view.consent && consentFits(view.consent.preview, snapshot) ? view.consent : null;
    const played = snapshot.status.streamId === view.snapshot?.status.streamId
      ? view.played.filter(id => status.drafts.some(draft => draft.id === id)) : [];
    update({ snapshot, consent, played });
    if (status.killSwitch || !status.speech.on) speaker?.cancel();
    if (status.killSwitch) client.abortPending();
    speaker?.pause(status.paused);
  };

  const run = async (label: string, request: StreamControlRequest, { abortable = true } = {}) => {
    update({ pending: label, message: null });
    const reply = await client.control(request, { abortable });
    applySnapshot(reply.snapshot);
    if (view.pending === label) update({ pending: null });
    if (reply.ok === false && reply.error !== 'aborted') update({ message: { tone: 'error', text: streamErrorMessage(reply.error) } });
    return reply;
  };

  const speak = (item: SpeechItem) => {
    const status = view.snapshot?.status;
    if (view.stopped || !speaker || !status?.speech.on || status.killSwitch) return;
    const streamId = status.streamId;
    void speaker.speak(item).then(outcome => {
      if (outcome === 'spoken' && view.snapshot?.status.streamId === streamId && !view.played.includes(item.id)) {
        update({ played: [...view.played, item.id] });
      }
    });
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getView: () => view,

    start() {
      let closed = false;
      const refresh = () => client.status().then(
        snapshot => {
          if (closed) return;
          applySnapshot(snapshot);
          update({ connection: snapshot ? 'online' : 'offline' });
        },
        () => { if (!closed) update({ connection: 'offline' }); },
      );
      buildSpeaker();
      const unsubscribeRoute = router.subscribe(route => {
        update({ route });
        speaker?.refresh();
        gate();
      });
      const closeEvents = client.events({
        snapshot: snapshot => {
          applySnapshot(snapshot, true);
          if (view.connection !== 'online') update({ connection: 'online' });
        },
        speak,
        speechCancel: () => speaker?.cancel(),
        connection: open => {
          if (open) {
            void refresh();
            return;
          }
          speaker?.cancel();
          update({ connection: 'offline' });
        },
      });
      return () => {
        closed = true;
        closeEvents();
        unsubscribeRoute();
        client.abortPending();
        router.choosePrivate();
        const current = speaker;
        speaker = null;
        void current?.close();
        if (gated) {
          gated = false;
          options().gateHostInput?.(false);
        }
      };
    },

    syncVoices() {
      const voices = voiceChoices();
      const keep = voices.some(voice => voice.id === view.voiceId);
      update({ voices: voices.map(({ id, label }) => ({ id, label })), ...(keep ? {} : { voiceId: LOCAL_VOICE.id }) });
      if (!keep && speaker) buildSpeaker();
    },

    chooseVoice(voiceId: string) {
      if (voiceId === view.voiceId || !voiceChoices().some(voice => voice.id === voiceId)) return;
      update({ voiceId });
      if (speaker) buildSpeaker();
    },

    hostSpeechChanged: () => speaker?.refresh(),

    async stopAll() {
      update({ stopped: true, consent: null, message: { tone: 'info', text: STOPPED_MESSAGE } });
      speaker?.cancel();
      client.abortPending();
      const reply = await run('stop_all', { action: 'stop_all' }, { abortable: false });
      update({
        message: reply.ok === true
          ? { tone: 'info', text: STOPPED_MESSAGE }
          : { tone: 'error', text: `Answers are stopped here, but the helper did not confirm Stop all: ${streamErrorMessage(reply.error)}` },
      });
    },

    async setTextMode(mode: 'off' | 'approve') {
      const reply = await run('text_mode', { action: 'text_mode', mode });
      if (reply.ok && mode === 'approve') update({ stopped: false });
    },

    async requestAutomatic() {
      const reply = await run('automatic', { action: 'prepare_consent', settings: { scope: 'text' } });
      if (!reply.ok || typeof reply.data.token !== 'string' || !reply.data.preview) return;
      const consent = { token: reply.data.token, preview: reply.data.preview as ConsentPreview };
      // Offered only by the runtime shown, and only while it still fits what is shown (a newer snapshot may have arrived first).
      if (fromShownRuntime(reply.snapshot) && view.snapshot && consentFits(consent.preview, view.snapshot)) update({ consent });
    },

    async confirmAutomatic(platformRiskAck: boolean) {
      const consent = view.consent;
      if (!consent) return;
      const reply = await run('automatic', { action: 'commit_consent', token: consent.token, ...(platformRiskAck ? { platformRiskAck: true } : {}) });
      if (reply.ok === true || reply.error !== 'platform_risk_ack_required') update({ consent: null });
    },

    cancelAutomatic: () => update({ consent: null }),

    async setSpeech(on: boolean) {
      if (!on) speaker?.cancel();
      const reply = await run('speech', { action: 'speech', on });
      if (reply.ok && on) update({ stopped: false });
    },

    async setPaused(paused: boolean) {
      speaker?.pause(paused);
      await run('pause', { action: 'pause', paused });
    },

    select: (commentId: string) => run(`select:${commentId}`, { action: 'select', commentId }),
    approve: (draftId: string) => run(`approve:${draftId}`, { action: 'approve', draftId }),
    discard: (draftId: string) => run(`discard:${draftId}`, { action: 'discard', draftId }),
    reconcile: (draftId: string, resolution: 'sent' | 'discarded') => run(`reconcile:${draftId}`, { action: 'reconcile', draftId, resolution }),

    async pair() {
      const reply = await run('pair', { action: 'pair' });
      if (reply.ok && typeof reply.data.code === 'string') {
        update({ pairing: { code: reply.data.code, expiresAt: Number(reply.data.expiresAt) || Date.now() } });
      }
    },

    async revoke() {
      update({ pairing: null });
      await run('revoke', { action: 'revoke' });
    },

    confirmDestination: (fingerprint: string) => run('confirm_destination', { action: 'confirm_destination', fingerprint }),
    acknowledgePlatform: (platform: StreamBridgePlatform) => run('acknowledge_platform', { action: 'acknowledge_platform', platform }),

    choosePrivate: () => router.choosePrivate(),
    async chooseBroadcast(outputId?: string) {
      update({ pending: 'route' });
      await router.chooseBroadcast(outputId);
      update({ pending: null });
    },
    async checkRoute() {
      update({ pending: 'route' });
      await router.checkRoute();
      update({ pending: null });
    },
  };
}

export type StreamCohostController = ReturnType<typeof createStreamCohostController>;

export function useStreamCohost(options: StreamCohostOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [controller] = useState(() => createStreamCohostController(() => optionsRef.current));
  useEffect(() => (options.enabled ? controller.start() : undefined), [controller, options.enabled]);
  const realtimeId = options.realtimeVoice?.id;
  const realtimeLabel = options.realtimeVoice?.label;
  useEffect(() => controller.syncVoices(), [controller, realtimeId, realtimeLabel]);
  return controller;
}

export const useStreamCohostView = (controller: StreamCohostController) => useSyncExternalStore<StreamCohostView>(controller.subscribe, controller.getView);
