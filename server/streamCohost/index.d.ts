export type StreamPlatform = 'youtube' | 'tiktok' | 'fixture';
export type ChatRole = 'host' | 'moderator' | 'member' | 'paid' | 'self';
export type TextMode = 'off' | 'approve' | 'automatic';
export type SpeechSelection = 'manual' | 'auto-within-scope';
export type GrantScope = 'text' | 'speech';
export type GrantCategory = 'question' | 'greeting' | 'other';
export type CommentStatus = 'candidate' | 'ignored' | 'held' | 'selected' | 'expired';
export type DraftState =
  | 'selected' | 'drafted' | 'awaiting_host' | 'approved' | 'authorized' | 'sending'
  | 'sent' | 'needs_reconciliation' | 'failed' | 'held' | 'discarded' | 'expired';
export type StopReason =
  | 'send_unconfirmed' | 'send_failed' | 'destination_changed' | 'account_changed' | 'account_unreadable'
  | 'capability_unsupported' | 'bridge_disconnected' | 'composer_unavailable' | 'blocking_element'
  | 'budget_exhausted' | 'grant_expired' | 'judge_failures' | 'kill_switch' | 'stop_all';

export interface ChatEvent {
  v: 1;
  seq: number;
  streamId: string;
  platform: StreamPlatform;
  id: string;
  idKind: 'native' | 'fallback';
  authorId: string;
  displayName: string;
  text: string;
  observedAt: string;
  platformTime?: string;
  roles: ChatRole[];
  self: boolean;
  backfill: boolean;
}

export type Result<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string; problems?: string[] };

export interface GrantSettings {
  scope?: GrantScope;
  categories?: GrantCategory[];
  maxPerMinute?: number;
  maxPerHour?: number;
  maxTotal?: number;
  perAuthorCooldownMs?: number;
  durationMs?: number;
}

export interface ConsentPreview {
  scope: GrantScope;
  platform: StreamPlatform;
  streamId: string;
  destinationFingerprint: string;
  accountLabel: string | null;
  categories: GrantCategory[];
  maxPerMinute: number;
  maxPerHour: number;
  maxTotal: number;
  perAuthorCooldownMs: number;
  expiresAt: number;
  requiresPlatformRiskAck: boolean;
}

export interface GrantSummary extends Omit<ConsentPreview, 'requiresPlatformRiskAck'> {
  platformRiskAck: boolean;
  used: number;
  remaining: number;
}

export interface StreamComment {
  id: string;
  eventId: string;
  platform: StreamPlatform;
  displayName: string;
  text: string;
  category: GrantCategory | null;
  status: CommentStatus;
  reason: string | null;
  flags: string[];
  observedAt: string;
  draftId: string | null;
}

export interface StreamDraft {
  id: string;
  commentId: string;
  origin: 'host' | 'auto';
  state: DraftState;
  reason: string | null;
  finalText: string | null;
  targets: Array<'text' | 'speech'>;
  expiresAt: number;
  spoken: boolean;
}

export interface StreamCohostStatus {
  streamId: string | null;
  textMode: TextMode;
  autopilot: { active: boolean; stoppedReason: StopReason | null };
  speech: { on: boolean; selection: SpeechSelection; stoppedReason: StopReason | null };
  paused: boolean;
  killSwitch: boolean;
  connector: {
    connected: boolean;
    platform: StreamPlatform | null;
    destination: string | null;
    account: string | null;
    capability: 'ok' | 'unsupported' | 'unknown';
    missing: string[];
  };
  grants: { text: GrantSummary | null; speech: GrantSummary | null };
  consentPending: { scope: GrantScope; expiresAt: number } | null;
  context: { title: string; topic: string; facts: string[] };
  counts: {
    received: number;
    invalid: number;
    duplicate: number;
    candidate: number;
    ignored: Record<string, number>;
    held: Record<string, number>;
    sent: number;
    spoken: number;
  };
  sending: string | null;
  queue: string[];
  comments: StreamComment[];
  drafts: StreamDraft[];
}

export interface SpeechItem {
  id: string;
  text: string;
  priority: 'normal' | 'host-requested';
  expiresAt: number;
}

export type StreamCohostEvent =
  | { type: 'update'; reason: string | null }
  | { type: 'speak'; item: SpeechItem }
  | { type: 'speech_cancel' };

export type BridgeCommand =
  | { type: 'send'; draftId: string; text: string; expectedDestination: string; expectedAccount: string }
  | { type: 'stop' };

export interface ConnectorCapabilities {
  status: 'ok' | 'unsupported';
  /** 'composer' stops with composer_unavailable; any entry starting with 'blocking' (CAPTCHA, rate-limit notice, chat disabled) stops with blocking_element. */
  missing?: string[];
}

export interface StreamCohost {
  attach(hello: { platform: StreamPlatform; destination: string | null; account?: string | null; capabilities: ConnectorCapabilities }): Result<{ streamId: string | null }>;
  detach(info?: { reason?: string }): Result;
  destinationChanged(change: { destination: string | null }): Result<{ streamId: string | null }>;
  accountChanged(change: { label: string | null }): Result;
  capabilitiesChanged(capabilities: ConnectorCapabilities): Result;
  ingest(event: unknown): Result<{ status: CommentStatus | 'duplicate'; reason: string | null; commentId: string }>;
  /** reason 'composer_missing' | 'composer_disabled' | 'blocking_element' | 'destination_mismatch' | 'account_mismatch' maps to the matching stop; anything else is send_failed. */
  sendResult(result: { draftId: string; outcome: 'confirmed' | 'unconfirmed' | 'failed'; reason?: string }): Result;
  setTextMode(mode: TextMode): Result<{ textMode: TextMode }>;
  setSpeech(on: boolean): Result<{ speech: boolean }>;
  setSpeechSelection(selection: SpeechSelection): Result<{ selection: SpeechSelection }>;
  prepareConsent(settings?: GrantSettings): Result<{ token: string; preview: ConsentPreview }>;
  commitConsent(commit: { token: string; platformRiskAck?: boolean }): Result<{ grant: GrantSummary }>;
  selectComment(commentId: string): Result<{ draftId: string }>;
  approveDraft(draftId: string): Result;
  discardDraft(draftId: string): Result;
  reconcileDraft(draftId: string, resolution: 'sent' | 'discarded'): Result;
  setPaused(paused: boolean): Result<{ paused: boolean }>;
  setContext(context: { title?: string; topic?: string; facts?: string[] }): Result;
  stopAll(): Result;
  refresh(): Result;
  status(): StreamCohostStatus;
  subscribe(listener: (event: StreamCohostEvent) => void): () => void;
}

export interface StreamCohostClock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface JudgeInput {
  comment: { text: string };
  context: string;
  tools: [];
}

export interface AnswerRequest {
  instructions: string;
  input: string;
  maxOutputChars: number;
  tools: [];
}

export interface CreateStreamCohostOptions {
  killSwitch: { isActive(): boolean };
  transport: { send(command: BridgeCommand): void };
  judge?: (input: JudgeInput, options: { signal: AbortSignal }) => Promise<{ verdict: 'safe' | 'unsafe' | 'uncertain'; reason?: string }>;
  complete?: (request: AnswerRequest, options: { signal: AbortSignal }) => Promise<string>;
  clock?: StreamCohostClock;
  options?: {
    answerTtlMs?: number;
    ackTimeoutMs?: number;
    disconnectGraceMs?: number;
    consentTtlMs?: number;
    speechTtlMs?: number;
    maxJudgeFailures?: number;
    judgeTimeoutMs?: number;
    draftTimeoutMs?: number;
  };
}

export function createStreamCohost(options: CreateStreamCohostOptions): StreamCohost;
export function validateChatEvent(input: unknown): { ok: true; event: ChatEvent } | { ok: false; error: 'invalid_event'; problems: string[] };
export function fallbackEventId(input: { platform: StreamPlatform; authorId: string; text: string; platformTime?: string }): string;

export const STREAM_SEND_ACTION: 'stream_send';
export const PLATFORMS: readonly StreamPlatform[];
export const MAX_COMMENT_CHARS: 500;
export const PLATFORM_MAX_ANSWER_CHARS: Readonly<Record<StreamPlatform, number>>;
export const GRANT_CATEGORIES: readonly GrantCategory[];
export const GRANT_DEFAULTS: Readonly<Required<Omit<GrantSettings, 'scope'>>>;
export const GRANT_LIMITS: Readonly<Record<'maxPerMinute' | 'maxPerHour' | 'maxTotal' | 'perAuthorCooldownMs' | 'durationMs', readonly [number, number]>>;
