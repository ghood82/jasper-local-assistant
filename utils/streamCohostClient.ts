import type { ConsentPreview, GrantSettings, SpeechItem, StreamCohostStatus } from '../server/streamCohost/index';
import { dashboardAuthorityHeaders, LOCAL_AGENT_URL } from './computerAgent';

export type StreamBridgePlatform = 'youtube' | 'tiktok';

export interface StreamBridgeStatus {
  extensionId: string;
  paired: boolean;
  pairing: { expiresAt: number } | null;
  extensionConnected: boolean;
  destination: { platform: StreamBridgePlatform; fingerprint: string; confirmed: boolean } | null;
  selectorsVersion: string | null;
  platformAcks: Record<StreamBridgePlatform, boolean>;
  connector: { experimental: true; permission: 'unverified' };
}

export interface StreamSnapshot {
  status: StreamCohostStatus;
  bridge: StreamBridgeStatus;
  /** The helper runtime that took the snapshot and its place in that runtime's order; helpers from before ordering send neither. */
  epoch?: string;
  revision?: number;
}

export type StreamControlRequest =
  | { action: 'text_mode'; mode: 'off' | 'approve' }
  | { action: 'speech'; on: boolean }
  | { action: 'pause'; paused: boolean }
  | { action: 'prepare_consent'; settings: GrantSettings }
  | { action: 'commit_consent'; token: string; platformRiskAck?: boolean }
  | { action: 'select'; commentId: string }
  | { action: 'approve' | 'discard'; draftId: string }
  | { action: 'reconcile'; draftId: string; resolution: 'sent' | 'discarded' }
  | { action: 'stop_all' | 'pair' | 'revoke' }
  | { action: 'confirm_destination'; fingerprint: string }
  | { action: 'acknowledge_platform'; platform: StreamBridgePlatform };

export type StreamControlReply =
  | { ok: true; data: Record<string, unknown>; snapshot: StreamSnapshot | null }
  | { ok: false; error: string; snapshot: StreamSnapshot | null };

export interface StreamEventHandlers {
  snapshot(snapshot: StreamSnapshot): void;
  speak(item: SpeechItem): void;
  speechCancel(): void;
  connection(open: boolean): void;
}

export type { ConsentPreview, SpeechItem, StreamCohostStatus };

export const STREAM_COHOST_FLAG_KEY = 'jasper.streamCohost';
const CONTROL_TIMEOUT_MS = 15_000;
const EVENTS_RETRY_MS = 5_000;

export function readStreamCohostEnabled() {
  try {
    const flag = new URLSearchParams(window.location.search).get('stream');
    if (flag === '1' || flag === '0') return flag === '1';
    return window.localStorage.getItem(STREAM_COHOST_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

const asSnapshot = (value: any): StreamSnapshot | null => {
  if (!(value && typeof value.status?.textMode === 'string' && value.bridge && typeof value.bridge.paired === 'boolean')) return null;
  const stamped = typeof value.epoch === 'string' && Number.isSafeInteger(value.revision);
  return { status: value.status, bridge: value.bridge, ...(stamped ? { epoch: value.epoch, revision: value.revision } : {}) };
};

const parse = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

export function createStreamCohostClient(baseUrl = LOCAL_AGENT_URL) {
  const pending = new Set<AbortController>();

  return {
    async status(): Promise<StreamSnapshot | null> {
      const response = await fetch(`${baseUrl}/stream/status`, { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
      return response.ok ? asSnapshot(await response.json().catch(() => null)) : null;
    },

    async control(request: StreamControlRequest, { abortable = true } = {}): Promise<StreamControlReply> {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), CONTROL_TIMEOUT_MS);
      if (abortable) pending.add(controller);
      try {
        const response = await fetch(`${baseUrl}/stream/control`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...await dashboardAuthorityHeaders() },
          body: JSON.stringify(request),
          signal: controller.signal,
        });
        const body = await response.json().catch(() => ({}));
        const snapshot = asSnapshot(body);
        if (response.ok && body?.ok === true) return { ok: true, data: body, snapshot };
        return { ok: false, error: typeof body?.error === 'string' ? body.error : `http_${response.status}`, snapshot };
      } catch {
        return { ok: false, error: controller.signal.aborted ? 'aborted' : 'agent_unreachable', snapshot: null };
      } finally {
        window.clearTimeout(timer);
        pending.delete(controller);
      }
    },

    abortPending() {
      const count = pending.size;
      pending.forEach(controller => controller.abort());
      pending.clear();
      return count;
    },

    events(handlers: StreamEventHandlers) {
      let source: EventSource | null = null;
      let retry: number | undefined;
      let closed = false;
      const open = () => {
        const current = new EventSource(`${baseUrl}/stream/events`);
        source = current;
        // A replaced or closed connection is never heard again, even for callbacks it had already queued.
        const live = () => !closed && source === current;
        current.addEventListener('status', event => {
          const snapshot = live() ? asSnapshot(parse((event as MessageEvent).data)) : null;
          if (snapshot) handlers.snapshot(snapshot);
        });
        current.addEventListener('speak', event => {
          const item = live() ? parse((event as MessageEvent).data)?.item : null;
          if (item && typeof item.id === 'string' && typeof item.text === 'string') handlers.speak(item);
        });
        current.addEventListener('speech_cancel', () => { if (live()) handlers.speechCancel(); });
        current.onopen = () => { if (live()) handlers.connection(true); };
        current.onerror = () => {
          if (!live()) return;
          handlers.connection(false);
          if (current.readyState === 2) retry = window.setTimeout(open, EVENTS_RETRY_MS);
        };
      };
      open();
      return () => {
        closed = true;
        window.clearTimeout(retry);
        source?.close();
      };
    },
  };
}

export type StreamCohostClient = ReturnType<typeof createStreamCohostClient>;

const ERROR_MESSAGES: Record<string, string> = {
  kill_switch_active: 'The kill switch is on. Turn it off in Admin Controls, then turn stream chat back on yourself.',
  not_connected: 'The browser extension is not connected. Open your chat tab and choose “Use this tab for Jasper”.',
  extension_not_connected: 'The browser extension is not connected. Open your chat tab and choose “Use this tab for Jasper”.',
  capability_unsupported: 'Jasper cannot use this chat page right now (see what is missing above). Sending stays off.',
  destination_unknown: 'Jasper cannot tell which stream this chat belongs to yet.',
  destination_unconfirmed: 'Confirm the destination above first.',
  destination_mismatch: 'The chat tab changed. Check the destination and confirm it again.',
  platform_ack_required: 'Read and accept the platform notice above first.',
  account_unknown: 'Jasper cannot read the posting account on the chat page, so it cannot send.',
  consent_requires_approve_mode: 'Turn on Approve first; Automatic builds on it.',
  automatic_requires_consent: 'Automatic needs your confirmation for this stream.',
  automatic_already_active: 'Automatic is already on for this stream.',
  consent_invalid: 'That confirmation is no longer valid. Start again.',
  consent_expired: 'That confirmation expired. Start again.',
  consent_stale: 'The stream or account changed while you were confirming. Start again.',
  platform_risk_ack_required: 'Tick the TikTok risk acknowledgement to continue.',
  no_output_enabled: 'Turn on Approve or spoken answers first.',
  paused: 'Stream chat is paused. Resume first.',
  expired: 'That comment or draft has expired.',
  already_selected: 'That comment is already being answered.',
  not_candidate: 'That comment cannot be answered.',
  illegal_draft_transition: 'That draft has already changed.',
  stream_changed: 'The stream changed since this comment arrived.',
  unknown_comment: 'That comment is no longer in the list.',
  unknown_draft: 'That draft is no longer in the list.',
  dashboard_required: 'The helper refused: this control must come from the Jasper dashboard.',
  agent_unreachable: 'The Jasper helper is not reachable.',
  aborted: 'Cancelled by Stop all.',
};

export const streamErrorMessage = (code: string) => ERROR_MESSAGES[code] || `The helper refused (${code.replace(/_/g, ' ')}).`;

const REASON_LABELS: Record<string, string> = {
  injection: 'looks like instructions to Jasper',
  personal_data: 'contains personal details',
  link: 'contains a link',
  sensitive_term: 'sensitive topic',
  self: 'your own message',
  own_echo: 'echo of a message Jasper sent',
  backfill: 'from before Jasper joined',
  stale: 'too old to answer',
  empty: 'empty',
  author_cooldown: 'same viewer again too soon',
  duplicate: 'duplicate',
  spam: 'looks like spam',
  global_rate: 'chat is moving too fast',
  judge_unavailable: 'no safety check available',
  judge_timeout: 'the safety check timed out',
  judge_error: 'the safety check failed',
  judge_unsafe: 'the safety check said unsafe',
  judge_uncertain: 'the safety check was unsure',
  pipeline_error: 'drafting failed',
  drafter_unavailable: 'no answer model available',
  drafter_timeout: 'drafting timed out',
  drafter_error: 'drafting failed',
  drafter_declined: 'the model chose not to answer',
  drafter_bad_output: 'the draft was unusable',
  drafter_output_unsafe: 'the draft looked unsafe',
  echoes_comment: 'the draft repeated the comment',
  expired: 'expired',
  host_discarded: 'discarded by you',
  host_reconciled: 'checked by you',
  ack_timeout: 'no sign the message posted',
  transport_error: 'the extension could not take it',
  text_off: 'text replies turned off',
  send_unconfirmed: 'a message was not confirmed as posted',
  send_failed: 'a message failed to post',
  destination_changed: 'the destination changed',
  account_changed: 'the posting account changed',
  account_unreadable: 'the posting account could not be read',
  capability_unsupported: 'the chat page is not supported',
  bridge_disconnected: 'the extension disconnected',
  composer_unavailable: 'the chat box is missing or disabled',
  composer_missing: 'the chat box is missing',
  composer_disabled: 'the chat box is disabled',
  blocking_element: 'the page shows a block (CAPTCHA, rate limit or chat disabled)',
  budget_exhausted: 'the reply budget is used up',
  grant_expired: 'the Automatic permission expired',
  judge_failures: 'safety checks kept failing',
  kill_switch: 'the kill switch',
  stop_all: 'Stop all',
};

export const streamReasonLabel = (reason: string | null | undefined) => (
  reason ? REASON_LABELS[reason] || reason.replace(/_/g, ' ') : ''
);
