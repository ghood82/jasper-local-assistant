import crypto from 'node:crypto';
import { PLATFORMS, boundText, dedupeKey, validateChatEvent } from './chatEvent.mjs';
import { createAnswerBudget } from './rateLimiter.mjs';
import { createSendGate, STREAM_SEND_ACTION } from './sendGate.mjs';

export const GRANT_CATEGORIES = Object.freeze(['question', 'greeting', 'other']);
export const GRANT_DEFAULTS = Object.freeze({
  categories: Object.freeze(['question']), maxPerMinute: 2, maxPerHour: 20, maxTotal: 50, perAuthorCooldownMs: 5 * 60_000, durationMs: 60 * 60_000,
});
export const GRANT_LIMITS = Object.freeze({
  maxPerMinute: [1, 6], maxPerHour: [1, 60], maxTotal: [1, 200], perAuthorCooldownMs: [60_000, 24 * 3_600_000], durationMs: [60_000, 4 * 3_600_000],
});

const DEFAULTS = {
  answerTtlMs: 90_000, ackTimeoutMs: 8_000, disconnectGraceMs: 10_000, consentTtlMs: 120_000, speechTtlMs: 60_000, maxJudgeFailures: 3, maxComments: 300, maxDrafts: 200,
};
const TEXT_STOPS = new Set(['send_unconfirmed', 'send_failed', 'destination_changed', 'account_changed', 'account_unreadable', 'capability_unsupported', 'bridge_disconnected', 'composer_unavailable', 'blocking_element']);
const SPEECH_STOPS = new Set(['destination_changed', 'capability_unsupported', 'bridge_disconnected']);
const OPEN_DRAFT_STATES = new Set(['selected', 'drafted', 'awaiting_host', 'approved', 'authorized']);
const WAITING_DRAFT_STATES = new Set(['awaiting_host', 'approved', 'authorized']);
const SEND_FAILURE_STOPS = { composer_missing: 'composer_unavailable', composer_disabled: 'composer_unavailable', blocking_element: 'blocking_element', destination_mismatch: 'destination_changed', account_mismatch: 'account_changed' };
const GATE_STOPS = { destination_mismatch: 'destination_changed', not_connected: 'bridge_disconnected', capability_unsupported: 'capability_unsupported' };

const fail = error => ({ ok: false, error });
const digest = value => crypto.createHash('sha256').update(String(value)).digest();
const cleanLabel = value => (typeof value === 'string' && value.trim() ? boundText(value, 200) : null);

function parseGrantSettings({ scope = 'text', categories = GRANT_DEFAULTS.categories, ...numbers } = {}) {
  if (scope !== 'text' && scope !== 'speech') return null;
  if (!Array.isArray(categories) || !categories.length || categories.some(category => !GRANT_CATEGORIES.includes(category))) return null;
  const parsed = { scope, categories: [...new Set(categories)] };
  for (const [key, [min, max]] of Object.entries(GRANT_LIMITS)) {
    const value = numbers[key] ?? GRANT_DEFAULTS[key];
    if (!Number.isSafeInteger(value) || value < min || value > max) return null;
    parsed[key] = value;
  }
  return parsed;
}

function grantSummary(grant) {
  if (!grant) return null;
  const { used, remaining } = grant.budget.snapshot();
  return {
    scope: grant.scope, platform: grant.platform, streamId: grant.streamId, destinationFingerprint: grant.destinationFingerprint, accountLabel: grant.accountLabel,
    categories: [...grant.categories], maxPerMinute: grant.maxPerMinute, maxPerHour: grant.maxPerHour, maxTotal: grant.maxTotal,
    perAuthorCooldownMs: grant.perAuthorCooldownMs, expiresAt: grant.expiresAt, platformRiskAck: grant.platformRiskAck, used, remaining,
  };
}

export function createAutopilot({ clock, killSignal, filter, dedupe, safetyJudge, drafter, transport, options = {} }) {
  const config = { ...DEFAULTS };
  for (const [key, value] of Object.entries(options)) if (key in DEFAULTS && value !== undefined) config[key] = value;
  const now = () => clock.now();

  let textMode = 'off';
  let stoppedReason = null;
  const speech = { on: false, selection: 'manual', stoppedReason: null };
  let paused = false;
  let killLatched = false;
  const grants = { text: null, speech: null };
  const grantTimers = { text: null, speech: null };
  let consent = null;
  const connector = { connected: false, platform: null, destination: null, account: null, capability: 'unknown', missing: [] };
  let disconnectTimer = null;
  let context = { title: '', topic: '', facts: [] };
  const comments = new Map();
  const drafts = new Map();
  const jobs = new Map();
  const sendQueue = [];
  const sentDraftIds = new Set();
  let sending = null;
  let autoJob = null;
  let autoTimer = null;
  let sendTimer = null;
  let judgeFailures = 0;
  const counts = { received: 0, invalid: 0, duplicate: 0, candidate: 0, ignored: {}, held: {}, sent: 0, spoken: 0 };
  const listeners = new Set();

  const streamId = () => (connector.platform && connector.destination ? `${connector.platform}:${connector.destination}` : null);
  const gate = createSendGate({
    now: clock.now,
    killSignal,
    readIdentity: () => ({ connected: connector.connected, capability: connector.capability, streamId: streamId(), destination: connector.destination, account: connector.account }),
  });

  function emit(event) {
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch {
        continue;
      }
    }
  }
  const changed = reason => emit({ type: 'update', reason });
  const bump = (bucket, key) => { counts[bucket][key] = (counts[bucket][key] || 0) + 1; };

  function sendToTransport(command) {
    try {
      transport.send(command);
      return true;
    } catch {
      return false;
    }
  }

  function killActive() {
    const active = killSignal.isActive();
    if (active && !killLatched) {
      killLatched = true;
      forceOff('kill_switch', { includeSpeech: true });
    } else if (!active) {
      killLatched = false;
    }
    return active;
  }

  function connectorProblem() {
    if (!connector.connected) return 'not_connected';
    if (connector.capability !== 'ok') return 'capability_unsupported';
    if (!connector.destination) return 'destination_unknown';
    return null;
  }

  function closeDraft(draft, state, reason) {
    draft.state = state;
    draft.reason = reason;
    jobs.get(draft.id)?.abort();
    const queued = sendQueue.indexOf(draft.id);
    if (queued >= 0) sendQueue.splice(queued, 1);
    if (state === 'held') {
      const comment = comments.get(draft.commentId);
      if (comment) Object.assign(comment, { status: 'held', reason });
      bump('held', reason);
    }
  }

  function returnToHost(draft, reason) {
    const queued = sendQueue.indexOf(draft.id);
    if (queued >= 0) sendQueue.splice(queued, 1);
    Object.assign(draft, { state: 'awaiting_host', reason, targets: [], authorizedBy: null, grantId: null });
  }

  function clearTimer(timer) {
    if (timer !== null) clock.clearTimeout(timer);
    return null;
  }

  function dropGrant(scope) {
    grantTimers[scope] = clearTimer(grantTimers[scope]);
    grants[scope] = null;
    if (consent?.preview.scope === scope) consent = null;
  }

  function endTextGrant(reason, { stopped }) {
    dropGrant('text');
    if (textMode === 'automatic') textMode = 'approve';
    stoppedReason = stopped ? reason : null;
    for (const id of [...sendQueue]) {
      const draft = drafts.get(id);
      if (draft?.authorizedBy === 'grant') returnToHost(draft, reason);
    }
    changed(reason);
  }

  function endSpeechGrant(reason) {
    dropGrant('speech');
    speech.selection = 'manual';
    speech.stoppedReason = reason;
    changed(reason);
  }

  function abortInFlightSend(reason) {
    if (!sending) return;
    const draft = drafts.get(sending.draftId);
    clock.clearTimeout(sending.timer);
    sending = null;
    if (draft) Object.assign(draft, { state: 'needs_reconciliation', reason });
    sendToTransport({ type: 'stop' });
  }

  function stopCondition(reason) {
    if (TEXT_STOPS.has(reason)) {
      abortInFlightSend(reason);
      if (textMode === 'automatic') endTextGrant(reason, { stopped: true });
      else if (textMode === 'approve') textMode = 'off';
      if (consent?.preview.scope === 'text') consent = null;
      for (const id of [...sendQueue]) returnToHost(drafts.get(id), reason);
      if (connector.connected) sendToTransport({ type: 'stop' });
    }
    if (SPEECH_STOPS.has(reason) && grants.speech) endSpeechGrant(reason);
    changed(reason);
  }

  function forceOff(reason, { includeSpeech }) {
    abortInFlightSend(reason);
    for (const draft of drafts.values()) if (OPEN_DRAFT_STATES.has(draft.state)) closeDraft(draft, 'discarded', reason);
    sendQueue.length = 0;
    if (textMode === 'automatic') stoppedReason = reason;
    dropGrant('text');
    textMode = 'off';
    if (includeSpeech) {
      dropGrant('speech');
      Object.assign(speech, { on: false, selection: 'manual' });
      consent = null;
      emit({ type: 'speech_cancel' });
    }
    autoTimer = clearTimer(autoTimer);
    sendTimer = clearTimer(sendTimer);
    if (connector.connected) sendToTransport({ type: 'stop' });
    changed(reason);
  }

  function sweep() {
    const at = now();
    for (const comment of comments.values()) {
      if (comment.status === 'candidate' && at - comment.observedAtMs > config.answerTtlMs) Object.assign(comment, { status: 'expired', reason: 'expired' });
    }
    for (const draft of drafts.values()) if (WAITING_DRAFT_STATES.has(draft.state) && at >= draft.expiresAt) closeDraft(draft, 'expired', 'expired');
  }

  function trim(map, max, keep) {
    for (const [key, value] of map) {
      if (map.size <= max) break;
      if (!keep(value)) map.delete(key);
    }
  }

  function speak(draft) {
    if (draft.spoken) return;
    draft.spoken = true;
    counts.spoken += 1;
    emit({ type: 'speak', item: { id: draft.id, text: draft.finalText, priority: draft.origin === 'host' ? 'host-requested' : 'normal', expiresAt: now() + config.speechTtlMs } });
  }

  function authorize(draft, targets, by) {
    Object.assign(draft, { targets, authorizedBy: by, state: by === 'grant' ? 'authorized' : 'approved', reason: null });
    if (targets.includes('text')) {
      const grant = by === 'grant' ? grants.text : null;
      draft.grantId = grant?.id ?? null;
      draft.expectedDestination = grant ? grant.destinationFingerprint : connector.destination;
      draft.expectedAccount = grant ? grant.accountLabel : connector.account;
      sendQueue.push(draft.id);
    }
    if (targets.includes('speech')) {
      if (by === 'grant') grants.speech.budget.record(draft.authorId);
      speak(draft);
      if (by === 'grant' && grants.speech.budget.exhausted()) endSpeechGrant('budget_exhausted');
    }
    changed('authorized');
    pumpSends();
  }

  function grantCovers(grant, draft) {
    const comment = comments.get(draft.commentId);
    if (!grant || !comment || grant.streamId !== draft.streamId || !grant.categories.includes(comment.category) || now() >= grant.expiresAt) return false;
    const budget = grant.budget.check(draft.authorId);
    return budget.ok || (grant.scope === 'text' && budget.reason === 'per_minute');
  }

  function afterDrafted(draft) {
    if (draft.origin === 'auto' && !paused) {
      const targets = [];
      if (textMode === 'automatic' && grantCovers(grants.text, draft)) targets.push('text');
      if (speech.on && grantCovers(grants.speech, draft)) targets.push('speech');
      if (targets.length) return authorize(draft, targets, 'grant');
    }
    draft.state = 'awaiting_host';
    changed('draft');
  }

  function stopForJudgeFailures() {
    judgeFailures = 0;
    if (grants.text) endTextGrant('judge_failures', { stopped: true });
    if (grants.speech) endSpeechGrant('judge_failures');
  }

  function proceeding(draft, signal) {
    if (signal.aborted || draft.state !== 'selected') return false;
    if (killActive()) return false;
    if (now() >= draft.expiresAt) {
      closeDraft(draft, 'expired', 'expired');
      return false;
    }
    return true;
  }

  async function runPipeline(draft, comment, signal) {
    const verdict = await safetyJudge.assess({ text: comment.text, context }, { signal });
    if (!proceeding(draft, signal)) return;
    if (verdict.verdict === 'failed') {
      judgeFailures += 1;
      closeDraft(draft, 'held', verdict.reason);
      if (judgeFailures >= config.maxJudgeFailures) stopForJudgeFailures();
      changed('held');
      return;
    }
    judgeFailures = 0;
    if (verdict.verdict !== 'safe') {
      closeDraft(draft, 'held', verdict.reason);
      changed('held');
      return;
    }
    const answer = await drafter.draft({ text: comment.text, context, platform: comment.platform }, { signal });
    if (!proceeding(draft, signal)) return;
    if (!answer.ok) {
      closeDraft(draft, 'held', answer.reason);
      changed('held');
      return;
    }
    Object.assign(draft, { finalText: answer.text, state: 'drafted' });
    afterDrafted(draft);
  }

  function startDraft(comment, origin) {
    const id = `draft_${digest(comment.id).toString('hex').slice(0, 20)}`;
    const draft = {
      id, commentId: comment.id, streamId: comment.streamId, platform: comment.platform, authorId: comment.authorId, origin,
      state: 'selected', reason: null, finalText: null, targets: [], authorizedBy: null, grantId: null,
      expectedDestination: null, expectedAccount: null, expiresAt: comment.observedAtMs + config.answerTtlMs, spoken: false,
    };
    drafts.set(id, draft);
    trim(drafts, config.maxDrafts, value => OPEN_DRAFT_STATES.has(value.state) || value.state === 'sending' || value.state === 'needs_reconciliation');
    Object.assign(comment, { status: 'selected', draftId: id });
    const controller = new AbortController();
    jobs.set(id, controller);
    if (origin === 'auto') autoJob = id;
    runPipeline(draft, comment, controller.signal)
      .catch(() => { if (draft.state === 'selected') closeDraft(draft, 'held', 'pipeline_error'); })
      .finally(() => {
        jobs.delete(id);
        if (autoJob === id) autoJob = null;
        pumpAuto();
      });
    changed('selected');
    return draft;
  }

  function pumpAuto() {
    autoTimer = clearTimer(autoTimer);
    if (autoJob || paused || sending || sendQueue.length || killActive()) return;
    const scopes = [textMode === 'automatic' ? grants.text : null, speech.on ? grants.speech : null].filter(Boolean);
    if (!scopes.length) return;
    sweep();
    let retryAt = Infinity;
    for (const comment of comments.values()) {
      if (comment.status !== 'candidate') continue;
      for (const grant of scopes) {
        if (grant.streamId !== comment.streamId || !grant.categories.includes(comment.category)) continue;
        const budget = grant.budget.check(comment.authorId);
        if (budget.ok) {
          startDraft(comment, 'auto');
          return;
        }
        if (budget.reason === 'total' || budget.reason === 'per_hour') {
          if (grant.scope === 'text') endTextGrant('budget_exhausted', { stopped: true });
          else endSpeechGrant('budget_exhausted');
          pumpAuto();
          return;
        }
        retryAt = Math.min(retryAt, budget.retryAt);
      }
    }
    if (Number.isFinite(retryAt)) autoTimer = clock.setTimeout(pumpAuto, Math.max(0, retryAt - now()));
  }

  function onAckTimeout(draftId) {
    if (sending?.draftId !== draftId) return;
    sending = null;
    const draft = drafts.get(draftId);
    Object.assign(draft, { state: 'needs_reconciliation', reason: 'ack_timeout' });
    stopCondition('send_unconfirmed');
  }

  function pumpSends() {
    sendTimer = clearTimer(sendTimer);
    while (!sending && !paused && sendQueue.length) {
      if (killActive()) return;
      const draft = drafts.get(sendQueue[0]);
      if (!draft || (draft.state !== 'approved' && draft.state !== 'authorized')) {
        sendQueue.shift();
        continue;
      }
      const grant = draft.authorizedBy === 'grant' ? grants.text : null;
      const verdict = gate.authorize({ action: STREAM_SEND_ACTION, draft, grant, alreadySent: sentDraftIds.has(draft.id) });
      if (!verdict.ok) {
        if (verdict.reason === 'kill_switch_active') return;
        if (verdict.reason === 'per_minute') {
          sendTimer = clock.setTimeout(pumpSends, Math.max(0, verdict.retryAt - now()));
          return;
        }
        if (verdict.reason === 'expired') closeDraft(draft, 'expired', 'expired');
        else if (verdict.reason === 'total' || verdict.reason === 'per_hour') endTextGrant('budget_exhausted', { stopped: true });
        else if (verdict.reason === 'grant_expired') endTextGrant('grant_expired', { stopped: true });
        else if (verdict.reason === 'account_mismatch') stopCondition(connector.account ? 'account_changed' : 'account_unreadable');
        else if (GATE_STOPS[verdict.reason]) stopCondition(GATE_STOPS[verdict.reason]);
        else if (draft.authorizedBy === 'grant' && verdict.reason !== 'already_sent') returnToHost(draft, verdict.reason);
        else closeDraft(draft, 'failed', verdict.reason);
        continue;
      }
      sendQueue.shift();
      draft.state = 'sending';
      sentDraftIds.add(draft.id);
      grant?.budget.record(draft.authorId);
      filter.rememberSent(draft.finalText);
      sending = { draftId: draft.id, timer: clock.setTimeout(() => onAckTimeout(draft.id), config.ackTimeoutMs) };
      changed('sending');
      if (!sendToTransport(verdict.command)) {
        if (sending?.draftId === draft.id) {
          clock.clearTimeout(sending.timer);
          sending = null;
          Object.assign(draft, { state: 'needs_reconciliation', reason: 'transport_error' });
          stopCondition('send_unconfirmed');
        }
        return;
      }
      if (grant && grants.text === grant && grant.budget.exhausted()) endTextGrant('budget_exhausted', { stopped: true });
    }
  }

  function applyAccount(label) {
    const next = cleanLabel(label);
    const previous = connector.account;
    connector.account = next;
    filter.setOwnAccount(next);
    if (previous && next !== previous) stopCondition(next ? 'account_changed' : 'account_unreadable');
  }

  function applyCapabilities(capabilities) {
    const ok = capabilities?.status === 'ok';
    const missing = Array.isArray(capabilities?.missing)
      ? capabilities.missing.filter(item => typeof item === 'string').slice(0, 20).map(item => boundText(item, 60))
      : [];
    connector.capability = ok ? 'ok' : 'unsupported';
    connector.missing = ok ? [] : missing;
    if (ok) return;
    if (missing.some(item => item.startsWith('blocking'))) stopCondition('blocking_element');
    else if (missing.includes('composer')) stopCondition('composer_unavailable');
    else stopCondition('capability_unsupported');
  }

  function applyDestination(destination) {
    const next = cleanLabel(destination);
    if (connector.destination !== null && next !== connector.destination) stopCondition('destination_changed');
    connector.destination = next;
  }

  function publicComment(comment) {
    const { id, eventId, platform, displayName, text, category, status, reason, flags, observedAt, draftId } = comment;
    return { id, eventId, platform, displayName, text, category, status, reason, flags: [...flags], observedAt, draftId };
  }

  function publicDraft(draft) {
    const { id, commentId, origin, state, reason, finalText, targets, expiresAt, spoken } = draft;
    return { id, commentId, origin, state, reason, finalText, targets: [...targets], expiresAt, spoken };
  }

  return Object.freeze({
    attach({ platform, destination, account, capabilities } = {}) {
      killActive();
      if (!PLATFORMS.includes(platform)) return fail('invalid_platform');
      disconnectTimer = clearTimer(disconnectTimer);
      connector.connected = true;
      if (connector.platform && connector.platform !== platform) stopCondition('destination_changed');
      connector.platform = platform;
      applyDestination(destination);
      if (account !== undefined) applyAccount(account);
      applyCapabilities(capabilities);
      changed('attach');
      return { ok: true, streamId: streamId() };
    },

    detach() {
      if (!connector.connected) return { ok: true };
      connector.connected = false;
      stopCondition('bridge_disconnected');
      disconnectTimer = clearTimer(disconnectTimer);
      disconnectTimer = clock.setTimeout(() => {
        disconnectTimer = null;
        if (!connector.connected) forceOff('bridge_disconnected', { includeSpeech: false });
      }, config.disconnectGraceMs);
      return { ok: true };
    },

    destinationChanged({ destination } = {}) {
      applyDestination(destination);
      changed('destination');
      return { ok: true, streamId: streamId() };
    },

    accountChanged({ label } = {}) {
      applyAccount(label);
      changed('account');
      return { ok: true };
    },

    capabilitiesChanged(capabilities) {
      applyCapabilities(capabilities);
      changed('capabilities');
      return { ok: true };
    },

    ingest(raw) {
      killActive();
      const checked = validateChatEvent(raw);
      if (!checked.ok) {
        counts.invalid += 1;
        return { ok: false, error: 'invalid_event', problems: checked.problems };
      }
      const { event } = checked;
      if (!connector.connected || event.streamId !== streamId()) {
        counts.invalid += 1;
        return fail('wrong_stream');
      }
      const id = dedupeKey(event);
      if (!dedupe.admit(event)) {
        counts.duplicate += 1;
        return { ok: true, status: 'duplicate', reason: null, commentId: id };
      }
      counts.received += 1;
      const verdict = filter.classify(event);
      comments.set(id, {
        id, eventId: event.id, streamId: event.streamId, platform: event.platform, authorId: event.authorId, displayName: event.displayName,
        text: event.text, observedAt: event.observedAt, observedAtMs: Math.min(Date.parse(event.observedAt), now()),
        category: verdict.category, status: verdict.verdict, reason: verdict.reason, flags: verdict.flags, draftId: null,
      });
      trim(comments, config.maxComments, value => value.status === 'selected');
      if (verdict.verdict === 'candidate') counts.candidate += 1;
      else bump(verdict.verdict, verdict.reason);
      changed('comment');
      if (verdict.verdict === 'candidate') pumpAuto();
      return { ok: true, status: verdict.verdict, reason: verdict.reason, commentId: id };
    },

    sendResult({ draftId, outcome, reason } = {}) {
      const draft = drafts.get(draftId);
      if (!draft) return fail('unknown_draft');
      if (!['confirmed', 'unconfirmed', 'failed'].includes(outcome)) return fail('invalid_outcome');
      if (draft.state !== 'sending' || sending?.draftId !== draftId) {
        draft.lateOutcome = outcome;
        return fail('not_sending');
      }
      clock.clearTimeout(sending.timer);
      sending = null;
      if (outcome === 'confirmed') {
        draft.state = 'sent';
        counts.sent += 1;
        changed('sent');
        pumpSends();
        pumpAuto();
        return { ok: true };
      }
      if (outcome === 'unconfirmed') {
        Object.assign(draft, { state: 'needs_reconciliation', reason: 'send_unconfirmed' });
        stopCondition('send_unconfirmed');
        return { ok: true };
      }
      const failure = typeof reason === 'string' && /^[a-z_]{1,40}$/.test(reason) ? reason : 'unknown';
      Object.assign(draft, { state: 'failed', reason: failure });
      stopCondition(SEND_FAILURE_STOPS[failure] ?? 'send_failed');
      return { ok: true };
    },

    setTextMode(mode) {
      if (!['off', 'approve', 'automatic'].includes(mode)) return fail('invalid_mode');
      if (mode === 'automatic') return fail('automatic_requires_consent');
      if (mode === 'off') {
        killActive();
        abortInFlightSend('text_off');
        if (textMode === 'automatic') endTextGrant(null, { stopped: false });
        textMode = 'off';
        if (consent?.preview.scope === 'text') consent = null;
        for (const id of [...sendQueue]) returnToHost(drafts.get(id), 'text_off');
        changed('text_mode');
        return { ok: true, textMode };
      }
      if (killActive()) return fail('kill_switch_active');
      if (textMode === 'automatic') endTextGrant(null, { stopped: false });
      if (textMode === 'off') {
        const problem = connectorProblem();
        if (problem) return fail(problem);
        textMode = 'approve';
        changed('text_mode');
      }
      return { ok: true, textMode };
    },

    setSpeech(on) {
      if (typeof on !== 'boolean') return fail('invalid_speech');
      if (on) {
        if (killActive()) return fail('kill_switch_active');
        Object.assign(speech, { on: true, stoppedReason: null });
      } else {
        dropGrant('speech');
        Object.assign(speech, { on: false, selection: 'manual' });
        emit({ type: 'speech_cancel' });
      }
      changed('speech');
      return { ok: true, speech: speech.on };
    },

    setSpeechSelection(selection) {
      if (selection === 'auto-within-scope') return fail('speech_auto_requires_consent');
      if (selection !== 'manual') return fail('invalid_selection');
      if (grants.speech) endSpeechGrant(null);
      return { ok: true, selection: speech.selection };
    },

    prepareConsent(settings) {
      const parsed = parseGrantSettings(settings);
      if (!parsed) return fail('invalid_grant_settings');
      if (killActive()) return fail('kill_switch_active');
      if (parsed.scope === 'text') {
        if (textMode === 'automatic') return fail('automatic_already_active');
        if (textMode !== 'approve') return fail('consent_requires_approve_mode');
      } else {
        if (!speech.on) return fail('consent_requires_speech_on');
        if (grants.speech) return fail('speech_auto_already_active');
      }
      const problem = connectorProblem();
      if (problem) return fail(problem);
      if (parsed.scope === 'text' && !connector.account) return fail('account_unknown');
      const { durationMs, ...rest } = parsed;
      const preview = {
        scope: parsed.scope, platform: connector.platform, streamId: streamId(), destinationFingerprint: connector.destination, accountLabel: connector.account,
        categories: rest.categories, maxPerMinute: rest.maxPerMinute, maxPerHour: rest.maxPerHour, maxTotal: rest.maxTotal, perAuthorCooldownMs: rest.perAuthorCooldownMs,
        expiresAt: now() + durationMs, requiresPlatformRiskAck: parsed.scope === 'text' && connector.platform === 'tiktok',
      };
      consent = { token: crypto.randomBytes(24).toString('base64url'), preview, expiresAt: now() + config.consentTtlMs };
      changed('consent');
      return { ok: true, token: consent.token, preview: { ...preview, categories: [...preview.categories] } };
    },

    commitConsent({ token, platformRiskAck } = {}) {
      if (killActive()) return fail('kill_switch_active');
      if (!consent || typeof token !== 'string' || !crypto.timingSafeEqual(digest(token), digest(consent.token))) return fail('consent_invalid');
      if (now() >= consent.expiresAt) {
        consent = null;
        return fail('consent_expired');
      }
      const { preview } = consent;
      if (preview.requiresPlatformRiskAck && platformRiskAck !== true) return fail('platform_risk_ack_required');
      consent = null;
      const { scope } = preview;
      if (scope === 'text' && textMode !== 'approve') return fail('consent_requires_approve_mode');
      if (scope === 'speech' && !speech.on) return fail('consent_requires_speech_on');
      if (connectorProblem() || streamId() !== preview.streamId || (scope === 'text' && connector.account !== preview.accountLabel)) return fail('consent_stale');
      if (now() >= preview.expiresAt) return fail('consent_expired');
      const grant = {
        ...preview, id: `grant_${crypto.randomBytes(9).toString('base64url')}`, platformRiskAck: platformRiskAck === true,
        budget: createAnswerBudget({ now: clock.now, maxPerMinute: preview.maxPerMinute, maxPerHour: preview.maxPerHour, maxTotal: preview.maxTotal, perAuthorCooldownMs: preview.perAuthorCooldownMs }),
      };
      grants[scope] = grant;
      grantTimers[scope] = clock.setTimeout(() => {
        if (grants[scope] !== grant) return;
        if (scope === 'text') endTextGrant('grant_expired', { stopped: true });
        else endSpeechGrant('grant_expired');
      }, preview.expiresAt - now());
      judgeFailures = 0;
      if (scope === 'text') {
        textMode = 'automatic';
        stoppedReason = null;
      } else {
        Object.assign(speech, { selection: 'auto-within-scope', stoppedReason: null });
      }
      changed('consent');
      pumpAuto();
      return { ok: true, grant: grantSummary(grant) };
    },

    selectComment(commentId) {
      if (killActive()) return fail('kill_switch_active');
      const comment = comments.get(commentId);
      if (!comment) return fail('unknown_comment');
      sweep();
      if (comment.status === 'selected') return fail('already_selected');
      if (comment.status === 'expired') return fail('expired');
      if (comment.status !== 'candidate') return fail('not_candidate');
      if (comment.streamId !== streamId()) return fail('stream_changed');
      if (textMode === 'off' && !speech.on) return fail('no_output_enabled');
      if (paused) return fail('paused');
      return { ok: true, draftId: startDraft(comment, 'host').id };
    },

    approveDraft(draftId) {
      if (killActive()) return fail('kill_switch_active');
      const draft = drafts.get(draftId);
      if (!draft) return fail('unknown_draft');
      sweep();
      if (draft.state === 'expired') return fail('expired');
      if (draft.state !== 'awaiting_host') return fail('illegal_draft_transition');
      if (paused) return fail('paused');
      const targets = [];
      if (textMode !== 'off') targets.push('text');
      if (speech.on && !draft.spoken) targets.push('speech');
      if (!targets.length) return fail('no_output_enabled');
      if (targets.includes('text')) {
        const problem = connectorProblem() ?? (connector.account ? null : 'account_unknown') ?? (draft.streamId === streamId() ? null : 'stream_changed');
        if (problem) return fail(problem);
      }
      authorize(draft, targets, 'host');
      return { ok: true };
    },

    discardDraft(draftId) {
      const draft = drafts.get(draftId);
      if (!draft) return fail('unknown_draft');
      if (!OPEN_DRAFT_STATES.has(draft.state)) return fail('illegal_draft_transition');
      closeDraft(draft, 'discarded', 'host_discarded');
      changed('discarded');
      return { ok: true };
    },

    reconcileDraft(draftId, resolution) {
      if (resolution !== 'sent' && resolution !== 'discarded') return fail('invalid_resolution');
      const draft = drafts.get(draftId);
      if (!draft) return fail('unknown_draft');
      if (draft.state !== 'needs_reconciliation') return fail('illegal_draft_transition');
      Object.assign(draft, { state: resolution, reason: 'host_reconciled' });
      if (resolution === 'sent') counts.sent += 1;
      changed('reconciled');
      return { ok: true };
    },

    setPaused(value) {
      paused = value === true;
      if (paused) {
        if (sending) stopCondition('send_unconfirmed');
        if (connector.connected) sendToTransport({ type: 'stop' });
      }
      changed('paused');
      if (!paused) {
        pumpSends();
        pumpAuto();
      }
      return { ok: true, paused };
    },

    setContext({ title = '', topic = '', facts = [] } = {}) {
      context = {
        title: boundText(title, 100),
        topic: boundText(topic, 200),
        facts: (Array.isArray(facts) ? facts : []).slice(0, 8).map(fact => boundText(fact, 120)).filter(Boolean),
      };
      changed('context');
      return { ok: true };
    },

    stopAll() {
      forceOff('stop_all', { includeSpeech: true });
      return { ok: true };
    },

    refresh() {
      if (!killActive()) {
        sweep();
        pumpSends();
        pumpAuto();
      }
      return { ok: true };
    },

    status() {
      killActive();
      sweep();
      return {
        streamId: streamId(),
        textMode,
        autopilot: { active: textMode === 'automatic', stoppedReason },
        speech: { ...speech },
        paused,
        killSwitch: killSignal.isActive(),
        connector: { ...connector, missing: [...connector.missing] },
        grants: { text: grantSummary(grants.text), speech: grantSummary(grants.speech) },
        consentPending: consent ? { scope: consent.preview.scope, expiresAt: consent.expiresAt } : null,
        context: { ...context, facts: [...context.facts] },
        counts: { ...counts, ignored: { ...counts.ignored }, held: { ...counts.held } },
        sending: sending?.draftId ?? null,
        queue: [...sendQueue],
        comments: [...comments.values()].slice(-100).map(publicComment),
        drafts: [...drafts.values()].slice(-100).map(publicDraft),
      };
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}
