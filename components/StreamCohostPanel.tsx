import React, { useEffect, useId, useRef, useState } from 'react';
import { useStreamCohostView, type StreamCohostController, type StreamCohostView } from '../hooks/useStreamCohost';
import { streamReasonLabel, type ConsentPreview, type StreamCohostStatus } from '../utils/streamCohostClient';

type Comment = StreamCohostStatus['comments'][number];
type Draft = StreamCohostStatus['drafts'][number];

const PLATFORM_LABELS: Record<string, string> = { youtube: 'YouTube', tiktok: 'TikTok', fixture: 'Test page' };
const CATEGORY_LABELS: Record<string, string> = { question: 'questions', greeting: 'greetings', other: 'other comments' };
const MISSING_LABELS: Record<string, string> = {
  messages: 'the chat message list',
  message_list: 'the chat message list',
  composer: 'the chat box',
  send_button: 'the send button',
  account: 'the posting account name',
};

const chip = 'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold leading-none';
const smallButton = 'inline-flex h-7 items-center rounded-full px-2.5 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)] disabled:cursor-not-allowed disabled:opacity-45';
const quietButton = `${smallButton} bg-[var(--jx-fill)] text-[color:var(--jx-label)] hover:bg-[var(--jx-fill-strong)]`;
const sectionClass = 'border-t-[0.5px] border-[color:var(--jx-separator)] px-3 py-2.5 first:border-t-0';
const caption = 'text-[12px] leading-snug text-[color:var(--jx-label-secondary)]';
const heading = 'text-[12px] font-semibold uppercase tracking-wide text-[color:var(--jx-label-tertiary)]';

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const platformLabel = (platform: string | null | undefined) => (platform ? PLATFORM_LABELS[platform] || platform : '');
const missingLabel = (item: string) => MISSING_LABELS[item] || item.replace(/_/g, ' ');

function describe(comment: Comment, draft: Draft | undefined, played: boolean) {
  if (draft) {
    switch (draft.state) {
      case 'sent': return { label: 'Answered', tone: 'var(--jx-green)', reason: null };
      case 'needs_reconciliation': return { label: 'Check the chat', tone: 'var(--jx-orange)', reason: draft.reason };
      case 'awaiting_host': return { label: 'Draft ready', tone: 'var(--jx-accent)', reason: null };
      case 'selected':
      case 'drafted': return { label: 'Drafting', tone: 'var(--jx-label-secondary)', reason: null };
      case 'approved':
      case 'authorized':
        if (!draft.targets.includes('text') && draft.spoken) return { label: played ? 'Answered aloud' : 'Answer dispatched', tone: played ? 'var(--jx-green)' : 'var(--jx-label-secondary)', reason: null };
        return { label: 'Approved', tone: 'var(--jx-accent)', reason: null };
      case 'sending': return { label: 'Sending', tone: 'var(--jx-accent)', reason: null };
      case 'held': return { label: 'Held', tone: 'var(--jx-orange)', reason: draft.reason };
      case 'failed': return { label: 'Not sent', tone: 'var(--jx-red)', reason: draft.reason };
      case 'discarded': return { label: 'Discarded', tone: 'var(--jx-label-tertiary)', reason: draft.reason };
      case 'expired': return { label: 'Expired', tone: 'var(--jx-label-tertiary)', reason: null };
    }
  }
  switch (comment.status) {
    case 'ignored': return { label: 'Ignored', tone: 'var(--jx-label-tertiary)', reason: comment.reason };
    case 'held': return { label: 'Held', tone: 'var(--jx-orange)', reason: comment.reason };
    case 'expired': return { label: 'Expired', tone: 'var(--jx-label-tertiary)', reason: null };
    case 'selected': return { label: 'Drafting', tone: 'var(--jx-label-secondary)', reason: null };
    default: return { label: 'New', tone: 'var(--jx-label)', reason: null };
  }
}

function summary(view: StreamCohostView) {
  const status = view.snapshot?.status;
  if (status?.killSwitch) return 'Kill switch on';
  if (view.connection === 'offline') return 'Helper offline';
  if (!status) return 'Connecting';
  const waiting = status.drafts.filter(draft => draft.state === 'awaiting_host' || draft.state === 'needs_reconciliation').length;
  const mode = status.textMode === 'automatic' ? 'Automatic' : status.textMode === 'approve' ? 'Approve' : 'Text off';
  return waiting ? `${mode} · ${waiting} waiting` : mode;
}

const ConsentCard: React.FC<{ preview: ConsentPreview; busy: boolean; onConfirm: (ack: boolean) => void; onCancel: () => void }> = ({ preview, busy, onConfirm, onCancel }) => {
  const titleId = useId();
  const [ack, setAck] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const platform = platformLabel(preview.platform);
  const rows: Array<[string, string]> = [
    ['Platform', `${platform} (experimental, permission unverified)`],
    ['Destination', preview.destinationFingerprint],
    ['Posting account', preview.accountLabel || 'Unknown'],
    ['Comment types', preview.categories.map(category => CATEGORY_LABELS[category] || category).join(', ')],
    ['Rate limits', `${preview.maxPerMinute} a minute, ${preview.maxPerHour} an hour, ${preview.maxTotal} in total; ${Math.round(preview.perAuthorCooldownMs / 60_000)} min between replies to one viewer`],
    ['Expires', `${clock(preview.expiresAt)} (this stream only)`],
  ];
  return (
    <div ref={ref} tabIndex={-1} role="dialog" aria-labelledby={titleId} className="mt-2 rounded-[12px] border-[0.5px] border-[color:var(--jx-separator)] bg-[var(--jx-fill)] p-3 focus-visible:outline-none">
      <h3 id={titleId} className="text-[13px] font-semibold text-[color:var(--jx-label)]">Turn on Automatic replies for this stream?</h3>
      <p className={`${caption} mt-1`}>Jasper will post answers to safe, selected comments without asking each time, only within these limits. It stops on any doubt, and every new stream needs this again.</p>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[12px]">
        {rows.map(([term, value]) => (
          <React.Fragment key={term}>
            <dt className="text-[color:var(--jx-label-tertiary)]">{term}</dt>
            <dd className="min-w-0 break-words text-[color:var(--jx-label)]">{value}</dd>
          </React.Fragment>
        ))}
      </dl>
      {preview.requiresPlatformRiskAck && (
        <label className="mt-2 flex items-start gap-2 text-[12px] leading-snug text-[color:var(--jx-label)]">
          <input type="checkbox" checked={ack} onChange={event => setAck(event.target.checked)} className="mt-0.5" />
          <span>I understand TikTok has not approved automated posting. This is experimental, my account could be restricted, and I accept that risk for this stream.</span>
        </label>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" disabled={busy || (preview.requiresPlatformRiskAck && !ack)} onClick={() => onConfirm(ack)} className={`${smallButton} bg-[var(--jx-accent)] text-white`}>
          Turn on Automatic
        </button>
        <button type="button" onClick={onCancel} className={quietButton}>Cancel</button>
      </div>
    </div>
  );
};

export const StreamCohostPanel: React.FC<{ controller: StreamCohostController }> = ({ controller }) => {
  const view: StreamCohostView = useStreamCohostView(controller);
  const [open, setOpen] = useState(false);
  const status = view.snapshot?.status;
  const bridge = view.snapshot?.bridge;
  const connector = status?.connector;
  const killSwitch = Boolean(status?.killSwitch);
  const offline = view.connection !== 'online' || !status || !bridge;
  const locked = killSwitch || offline;
  const destination = bridge?.destination || null;
  const platform = destination?.platform || connector?.platform || null;
  const acknowledged = destination ? bridge?.platformAcks[destination.platform] === true : false;
  const readyToReply = Boolean(connector?.connected && connector.capability === 'ok' && destination?.confirmed);
  const route = view.route;
  const speaker = view.speaker;
  const busy = (label: string) => view.pending === label;
  const drafts = new Map((status?.drafts || []).map(draft => [draft.id, draft]));
  const comments = (status?.comments || []).slice(-12).reverse();
  const blocking = (connector?.missing || []).filter(item => item.startsWith('blocking'));
  const missing = (connector?.missing || []).filter(item => !item.startsWith('blocking'));
  const notices: string[] = [];
  if (killSwitch) notices.push('The kill switch is on: nothing is drafted, spoken or sent. Turn it off in Admin Controls, then turn modes back on yourself.');
  else if (view.connection === 'offline') notices.push('The Jasper helper is not reachable, or it does not have stream chat yet. Spoken answers are stopped here; text replies may still be running on the helper. Reconnect and use Stop all to confirm they are stopped.');
  if (status?.paused) notices.push('Paused: nothing is spoken or sent until you resume.');
  if (status?.autopilot.stoppedReason && status.textMode !== 'automatic') notices.push(`Automatic stopped: ${streamReasonLabel(status.autopilot.stoppedReason)}.`);
  const speakerLine = speaker.state === 'speaking'
    ? `Speaking an answer${speaker.queued ? ` (${speaker.queued} waiting)` : ''}`
    : speaker.state === 'paused'
      ? 'Spoken answers paused'
      : speaker.state === 'unavailable'
        ? `Spoken answers unavailable: ${speaker.reason || 'unknown reason'}`
        : speaker.reason
          ? `${speaker.reason}${speaker.queued ? ` (${speaker.queued} waiting)` : ''}`
          : speaker.queued ? `${speaker.queued} answer${speaker.queued === 1 ? '' : 's'} waiting` : 'No answer playing';

  const textModeButton = (mode: 'off' | 'approve' | 'automatic', label: string, disabled: boolean, onClick: () => void) => (
    <button
      type="button"
      aria-pressed={status?.textMode === mode}
      disabled={disabled}
      onClick={onClick}
      className={`${smallButton} ${status?.textMode === mode ? 'bg-[var(--jx-accent)] text-white' : 'bg-[var(--jx-fill)] text-[color:var(--jx-label)] hover:bg-[var(--jx-fill-strong)]'}`}
    >
      {label}
    </button>
  );

  return (
    <section
      aria-label="Stream chat"
      data-testid="stream-cohost-panel"
      className={`jx-material pointer-events-auto fixed z-[48] flex flex-col overflow-hidden rounded-[18px] shadow-[var(--jx-shadow-float)] ${
        open
          ? 'bottom-[188px] left-3 right-3 top-[68px] md:left-auto md:right-4 md:top-[72px] md:w-[340px] lg:bottom-24'
          : 'right-3 top-[68px] md:right-4 md:top-[72px]'
      }`}
    >
      <div className="flex shrink-0 items-center gap-1.5 py-1.5 pl-3 pr-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(value => !value)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-full text-left text-[13px] font-semibold text-[color:var(--jx-label)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--jx-accent)]"
        >
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ background: locked ? 'var(--jx-label-tertiary)' : status?.textMode === 'automatic' ? 'var(--jx-orange)' : 'var(--jx-green)' }} />
          Stream chat
          <span className="jx-chip truncate font-medium">{summary(view)}</span>
        </button>
        <button
          type="button"
          onClick={() => void controller.stopAll()}
          className={`${smallButton} shrink-0 bg-[var(--jx-red)] text-white hover:opacity-90`}
        >
          Stop all
        </button>
      </div>

      {open && (
        <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden border-t-[0.5px] border-[color:var(--jx-separator)]">
          <div role="status" aria-live="polite" className="empty:hidden">
            {[...notices, ...(view.message ? [view.message.text] : [])].map(text => (
              <p key={text} className="border-b-[0.5px] border-[color:var(--jx-separator)] px-3 py-2 text-[12px] leading-snug text-[color:var(--jx-label)]" style={{ background: 'color-mix(in srgb, var(--jx-orange) 14%, transparent)' }}>{text}</p>
            ))}
          </div>

          <section aria-label="Chat connector" className={sectionClass}>
            <div className="flex flex-wrap items-center gap-1.5">
              {(platform ? [platform] : ['youtube', 'tiktok']).map(name => (
                <span key={name} className={`${chip} bg-[var(--jx-fill-strong)] text-[color:var(--jx-label)]`}>{platformLabel(name)}</span>
              ))}
              <span className={chip} style={{ background: 'color-mix(in srgb, var(--jx-orange) 20%, transparent)', color: 'var(--jx-orange)' }}>Experimental, permission unverified</span>
            </div>
            {bridge && (
              <div className="mt-2 space-y-1.5">
                {bridge.paired ? (
                  <div className="flex items-center justify-between gap-2">
                    <p className={caption}>
                      {bridge.extensionConnected ? 'Extension paired and connected.' : 'Extension paired, not connected: open your chat tab and choose “Use this tab for Jasper”.'}
                    </p>
                    <button type="button" disabled={busy('revoke')} onClick={() => void controller.revoke()} className={quietButton}>Revoke</button>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <p className={caption}>Extension not paired.</p>
                    <button type="button" disabled={locked || busy('pair')} onClick={() => void controller.pair()} className={quietButton}>Pair extension</button>
                  </div>
                )}
                {!bridge.paired && view.pairing && (
                  <p className={caption}>
                    Enter <strong className="font-mono text-[14px] tracking-wider text-[color:var(--jx-label)]">{view.pairing.code}</strong> in the Jasper Stream Bridge extension options before {clock(view.pairing.expiresAt)}.
                  </p>
                )}
                {connector?.capability === 'unsupported' && (
                  <p className="text-[12px] leading-snug text-[color:var(--jx-red)]">
                    {blocking.length
                      ? 'The chat page shows a block (CAPTCHA, rate limit or chat disabled). Jasper will not work around it; deal with it in the tab yourself. Sending is off.'
                      : `Jasper cannot use this chat page: it cannot find ${missing.length ? missing.map(missingLabel).join(', ') : 'what it needs'}. Sending is off. Reload the chat tab; if this keeps happening the page layout may have changed${bridge.selectorsVersion ? ` (selectors ${bridge.selectorsVersion})` : ''}.`}
                  </p>
                )}
                {destination && !acknowledged && (
                  <div className="space-y-1.5">
                    <p className={caption}>
                      {platformLabel(destination.platform)} has not approved reading or posting chat this way, so it is experimental and its permission is unverified. Your account could be restricted. Jasper never solves CAPTCHAs or works around limits.
                    </p>
                    <button type="button" disabled={locked || busy('acknowledge_platform')} onClick={() => void controller.acknowledgePlatform(destination.platform)} className={quietButton}>
                      I understand, use {platformLabel(destination.platform)}
                    </button>
                  </div>
                )}
                {destination && acknowledged && (
                  destination.confirmed ? (
                    <p className={caption}>Destination confirmed: <span className="break-all text-[color:var(--jx-label)]">{destination.fingerprint}</span></p>
                  ) : (
                    <div className="space-y-1.5">
                      <p className={caption}>Is this your stream? <span className="break-all text-[color:var(--jx-label)]">{destination.fingerprint}</span></p>
                      <button type="button" disabled={locked || busy('confirm_destination')} onClick={() => void controller.confirmDestination(destination.fingerprint)} className={quietButton}>Confirm destination</button>
                    </div>
                  )
                )}
                {connector?.connected && <p className={caption}>{connector.account ? <>Posting as <span className="text-[color:var(--jx-label)]">{connector.account}</span></> : 'Posting account unknown, so Jasper cannot send.'}</p>}
              </div>
            )}
          </section>

          <section aria-label="Reply modes" className={sectionClass}>
            <h3 className={heading}>Text replies</h3>
            <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="Text replies">
              {textModeButton('off', 'Off', locked || busy('text_mode'), () => void controller.setTextMode('off'))}
              {textModeButton('approve', 'Approve', locked || !readyToReply || busy('text_mode'), () => void controller.setTextMode('approve'))}
              {textModeButton('automatic', 'Automatic', locked || !readyToReply || status?.textMode !== 'approve' || busy('automatic'), () => void controller.requestAutomatic())}
            </div>
            {!readyToReply && !locked && <p className={`${caption} mt-1`}>Pair the extension, choose your chat tab and confirm the destination to turn on replies.</p>}
            {readyToReply && status?.textMode === 'off' && <p className={`${caption} mt-1`}>Automatic needs Approve first, then your confirmation for this stream.</p>}
            {status?.grants.text && (
              <p className={`${caption} mt-1`}>Automatic until {clock(status.grants.text.expiresAt)}: {status.grants.text.remaining} replies left.</p>
            )}
            {view.consent && (
              <ConsentCard
                key={view.consent.token}
                preview={view.consent.preview}
                busy={busy('automatic')}
                onConfirm={ack => void controller.confirmAutomatic(ack)}
                onCancel={controller.cancelAutomatic}
              />
            )}
            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                aria-pressed={Boolean(status?.speech.on)}
                disabled={locked || busy('speech')}
                onClick={() => void controller.setSpeech(!status?.speech.on)}
                className={`${smallButton} ${status?.speech.on ? 'bg-[var(--jx-accent)] text-white' : 'bg-[var(--jx-fill)] text-[color:var(--jx-label)] hover:bg-[var(--jx-fill-strong)]'}`}
              >
                Speak answers
              </button>
              <button
                type="button"
                aria-pressed={Boolean(status?.paused)}
                disabled={locked || busy('pause')}
                onClick={() => void controller.setPaused(!status?.paused)}
                className={quietButton}
              >
                {status?.paused ? 'Resume' : 'Pause'}
              </button>
            </div>
            <p className={`${caption} mt-1`} data-testid="stream-speaker-status">{speakerLine}</p>
          </section>

          <section aria-label="Answer audio" className={sectionClass}>
            <h3 className={heading}>Where answers play</h3>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5" role="group" aria-label="Where answers play">
              <button type="button" aria-pressed={route.state === 'private'} onClick={controller.choosePrivate} className={`${smallButton} ${route.state === 'private' ? 'bg-[var(--jx-accent)] text-white' : 'bg-[var(--jx-fill)] text-[color:var(--jx-label)]'}`}>Private</button>
              <button type="button" aria-pressed={route.state !== 'private'} disabled={busy('route')} onClick={() => void controller.chooseBroadcast()} className={`${smallButton} ${route.state !== 'private' ? 'bg-[var(--jx-accent)] text-white' : 'bg-[var(--jx-fill)] text-[color:var(--jx-label)]'}`}>Broadcast</button>
              {(route.state === 'broadcast-unverified' || route.state === 'broadcast-route-ready') && (
                <button type="button" disabled={busy('route')} onClick={() => void controller.checkRoute()} className={quietButton}>Check route</button>
              )}
            </div>
            {route.state !== 'private' && route.devices.length > 0 && (
              <label className={`${caption} mt-2 flex items-center gap-2`}>
                Broadcast output
                <select value={route.outputId || ''} disabled={busy('route')} onChange={event => void controller.chooseBroadcast(event.target.value)} className="min-w-0 flex-1 rounded-md bg-[var(--jx-fill)] px-2 py-1 text-[12px] text-[color:var(--jx-label)]">
                  {!route.outputId && <option value="">Choose an output</option>}
                  {route.devices.map(device => <option key={device.outputId} value={device.outputId}>{device.label}</option>)}
                </select>
              </label>
            )}
            <p className="mt-1.5 text-[12px] font-medium text-[color:var(--jx-label)]" data-testid="stream-route-label">{route.label}{route.device ? ` · ${route.device}` : ''}</p>
            {route.notice && <p className={`${caption} mt-0.5`}>{route.notice}</p>}
            {(route.state === 'broadcast-unavailable' || route.state === 'broadcast-unverified') && (
              <ol className={`${caption} mt-1 list-decimal space-y-0.5 pl-4`} aria-label="Broadcast setup steps">
                {route.steps.map(step => <li key={step}>{step}</li>)}
              </ol>
            )}
            <label className={`${caption} mt-2 flex items-center gap-2`}>
              Answer voice
              <select value={view.voiceId} onChange={event => controller.chooseVoice(event.target.value)} className="min-w-0 flex-1 rounded-md bg-[var(--jx-fill)] px-2 py-1 text-[12px] text-[color:var(--jx-label)]">
                {view.voices.map(voice => <option key={voice.id} value={voice.id}>{voice.label}</option>)}
              </select>
            </label>
          </section>

          <section aria-label="Comments" className={sectionClass}>
            <h3 className={heading}>Comments</h3>
            {status && (
              <p className={`${caption} mt-1`}>
                {status.counts.received} read · {Object.values(status.counts.held).reduce((sum, count) => sum + count, 0)} held · {Object.values(status.counts.ignored).reduce((sum, count) => sum + count, 0)} ignored · {status.counts.sent} sent · {status.counts.spoken} speech requests
              </p>
            )}
            {comments.length === 0 ? (
              <p className={`${caption} mt-1.5`}>New comments appear here. Jasper answers only the ones you pick, or, in Automatic, safe ones within your limits.</p>
            ) : (
              <ul className="mt-1.5 space-y-2" aria-label="Stream comments">
                {comments.map(item => {
                  const itemDraft = item.draftId ? drafts.get(item.draftId) : undefined;
                  const state = describe(item, itemDraft, view.played.includes(itemDraft?.id || ''));
                  return (
                    <li key={item.id} className="rounded-[10px] bg-[var(--jx-fill)] px-2.5 py-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-[12px] font-semibold text-[color:var(--jx-label)]">{item.displayName}</span>
                        <span className={`${chip} shrink-0`} style={{ color: state.tone, background: 'var(--jx-fill-strong)' }}>{state.label}</span>
                      </div>
                      <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-snug text-[color:var(--jx-label)]">{item.text}</p>
                      {state.reason && <p className={`${caption} mt-0.5`}>Reason: {streamReasonLabel(state.reason)}</p>}
                      {itemDraft?.finalText && ['awaiting_host', 'approved', 'authorized', 'sending', 'sent', 'needs_reconciliation'].includes(itemDraft.state) && (
                        <p className="mt-1 border-l-2 border-[color:var(--jx-accent)] pl-2 text-[12px] leading-snug text-[color:var(--jx-label)]">{itemDraft.finalText}</p>
                      )}
                      {!itemDraft && item.status === 'candidate' && (
                        <div className="mt-1.5">
                          <button type="button" disabled={locked || busy(`select:${item.id}`)} onClick={() => void controller.select(item.id)} className={quietButton}>Answer</button>
                        </div>
                      )}
                      {itemDraft?.state === 'awaiting_host' && (
                        <div className="mt-1.5 flex gap-1.5">
                          <button type="button" disabled={locked || busy(`approve:${itemDraft.id}`)} onClick={() => void controller.approve(itemDraft.id)} className={`${smallButton} bg-[var(--jx-accent)] text-white`}>Approve</button>
                          <button type="button" disabled={busy(`discard:${itemDraft.id}`)} onClick={() => void controller.discard(itemDraft.id)} className={quietButton}>Discard</button>
                        </div>
                      )}
                      {itemDraft?.state === 'needs_reconciliation' && (
                        <div className="mt-1.5 space-y-1">
                          <p className={caption}>Jasper could not confirm this posted. Look at the chat, then tell Jasper:</p>
                          <div className="flex gap-1.5">
                            <button type="button" disabled={busy(`reconcile:${itemDraft.id}`)} onClick={() => void controller.reconcile(itemDraft.id, 'sent')} className={quietButton}>It posted</button>
                            <button type="button" disabled={busy(`reconcile:${itemDraft.id}`)} onClick={() => void controller.reconcile(itemDraft.id, 'discarded')} className={quietButton}>It did not post</button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </section>
  );
};
