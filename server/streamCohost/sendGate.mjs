export const STREAM_SEND_ACTION = 'stream_send';

const SENDABLE_STATES = new Set(['approved', 'authorized']);
const refuse = reason => ({ ok: false, reason });

export function createSendGate({ now = Date.now, killSignal, readIdentity }) {
  return Object.freeze({
    authorize({ action, draft, grant, alreadySent = false }) {
      if (action !== STREAM_SEND_ACTION) return refuse('action_not_allowed');
      if (killSignal.isActive()) return refuse('kill_switch_active');
      if (!draft || typeof draft.finalText !== 'string' || !draft.finalText) return refuse('no_authorized_text');
      if (!SENDABLE_STATES.has(draft.state) || !draft.targets?.includes('text')) return refuse('draft_not_authorized');
      if (draft.authorizedBy !== 'host' && draft.authorizedBy !== 'grant') return refuse('draft_not_authorized');
      if (alreadySent) return refuse('already_sent');
      if (now() >= draft.expiresAt) return refuse('expired');

      const identity = readIdentity() || {};
      if (!identity.connected) return refuse('not_connected');
      if (identity.capability !== 'ok') return refuse('capability_unsupported');
      if (!identity.destination || identity.destination !== draft.expectedDestination || identity.streamId !== draft.streamId) return refuse('destination_mismatch');
      if (!identity.account || identity.account !== draft.expectedAccount) return refuse('account_mismatch');

      if (draft.authorizedBy === 'grant') {
        if (!grant || grant.scope !== 'text' || grant.id !== draft.grantId || grant.streamId !== draft.streamId
          || grant.destinationFingerprint !== identity.destination || grant.accountLabel !== identity.account) {
          return refuse('grant_mismatch');
        }
        if (now() >= grant.expiresAt) return refuse('grant_expired');
        const budget = grant.budget.check(draft.authorId);
        if (!budget.ok) return { ok: false, reason: budget.reason, retryAt: budget.retryAt };
      }

      return {
        ok: true,
        command: { type: 'send', draftId: draft.id, text: draft.finalText, expectedDestination: identity.destination, expectedAccount: identity.account },
      };
    },
  });
}
