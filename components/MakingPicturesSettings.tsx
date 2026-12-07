import React, { useCallback, useEffect, useState } from 'react';
import { executeLocalAgentAction } from '../utils/computerAgent';
import { friendlyAgentError } from '../utils/macControl';
import { playEarcon } from '../utils/earcons';
import {
  IMAGE_PREFERENCES_EVENT,
  getImageProvider,
  getImageSize,
  setImageProvider,
  setImageSize,
  type ImageProvider,
  type ImageSize,
} from '../utils/imagePreferences';

// Same key App.tsx uses for the AI mode (OpenAI or Google).
const AI_RUNTIME_MODE_STORAGE_KEY = 'jasper-ai-runtime-mode';
const IMAGE_ACTION = 'openai_generate_image';

type Approval = 'askEveryTime' | 'allowWhenUserInitiated' | 'disabled';
type ApprovalState = { state: 'loading' } | { state: 'unknown' } | { state: 'ready'; policy: Approval };

const APPROVAL_LABELS: Record<Approval, string> = {
  askEveryTime: 'Ask me first, every time',
  allowWhenUserInitiated: 'Make it when I ask',
  disabled: 'Off',
};

function aiModeIsGoogle(): boolean {
  try { return window.localStorage.getItem(AI_RUNTIME_MODE_STORAGE_KEY) === 'google'; } catch { return false; }
}

// The saved policy for picture making, read the way Admin Controls reads it.
// Never guess: when the saved permissions can't be read, the control locks.
function policyFrom(result: any): Approval | null {
  if (!result || result.policies === null || (Array.isArray(result.unreadableFiles) && result.unreadableFiles.length)) return null;
  const explicit = result.policies?.[IMAGE_ACTION]?.policy;
  const fromConnector = (Array.isArray(result.connectors) ? result.connectors : [])
    .map((connector: any) => connector?.actionPolicies?.[IMAGE_ACTION])
    .find(Boolean);
  const policy = explicit || fromConnector || 'askEveryTime';
  return policy === 'allowWhenUserInitiated' || policy === 'disabled' ? policy : 'askEveryTime';
}

type Props = {
  // From the helper's model status: whether an OpenAI or Gemini key is saved.
  hasOpenAIKey: boolean;
  hasGeminiKey: boolean;
};

export function MakingPicturesSettings({ hasOpenAIKey, hasGeminiKey }: Props) {
  const [provider, setProvider] = useState<ImageProvider>(() => getImageProvider());
  const [size, setSize] = useState<ImageSize>(() => getImageSize());
  const [approval, setApproval] = useState<ApprovalState>({ state: 'loading' });
  const [note, setNote] = useState<{ tone: 'green' | 'orange'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const sync = () => { setProvider(getImageProvider()); setSize(getImageSize()); };
    window.addEventListener(IMAGE_PREFERENCES_EVENT, sync);
    return () => window.removeEventListener(IMAGE_PREFERENCES_EVENT, sync);
  }, []);

  const loadApproval = useCallback(async () => {
    try {
      const policy = policyFrom(await executeLocalAgentAction('list_connectors', {}, 15000));
      setApproval(policy ? { state: 'ready', policy } : { state: 'unknown' });
    } catch {
      setApproval({ state: 'unknown' });
    }
  }, []);

  useEffect(() => { void loadApproval(); }, [loadApproval]);

  const google = provider === 'gemini' || (provider === 'auto' && aiModeIsGoogle());
  const missingKey = google ? !hasGeminiKey : !hasOpenAIKey;

  const chooseApproval = async (policy: Approval) => {
    setBusy(true);
    setNote(null);
    try {
      // Tightening saves straight away. Loosening is checked by the helper,
      // which may show a Mac approval prompt first.
      await executeLocalAgentAction('set_action_permission', {
        actions: [{ action: IMAGE_ACTION, policy }],
        reason: 'Making pictures set from Settings › AI Models',
        updatedBy: 'local-admin',
      }, 60000, { dashboard: true });
      setNote({ tone: 'green', text: 'Saved.' });
      playEarcon('success', 0.04);
    } catch (error) {
      setNote({ tone: 'orange', text: friendlyAgentError(error) });
      playEarcon('attention', 0.05);
    } finally {
      setBusy(false);
      await loadApproval();
    }
  };

  return (
    <div className="px-5 pb-5" data-testid="making-pictures">
      <h3 className="jx-headline mb-1">Making pictures</h3>
      <p className="jx-caption mb-3">When you ask Jasper to make or change a picture. Each picture is charged to the key below.</p>
      <div className="overflow-hidden rounded-[14px]" style={{ background: 'var(--jx-fill)' }}>
        <div className="jx-row flex-wrap">
          <div className="min-w-[180px] flex-1">
            <div className="jx-headline">Made by</div>
            <div className="jx-caption">“Follow AI mode” uses OpenAI in OpenAI mode and Google in Google mode.</div>
          </div>
          <select
            className="jx-select sm:w-[320px]"
            aria-label="Who makes pictures"
            value={provider}
            onChange={event => { const next = event.target.value as ImageProvider; setProvider(next); setImageProvider(next); setNote({ tone: 'green', text: 'Saved.' }); }}
          >
            <option value="auto">Follow AI mode (now {aiModeIsGoogle() ? 'Google' : 'OpenAI'})</option>
            <option value="openai">OpenAI (your OpenAI key){hasOpenAIKey ? '' : ' — needs a key'}</option>
            <option value="gemini">Google Gemini (your Gemini key){hasGeminiKey ? '' : ' — needs a key'}</option>
          </select>
        </div>
        {missingKey && (
          <div className="jx-row">
            <span className="jx-chip jx-chip-orange" style={{ whiteSpace: 'normal' }}>
              {google ? 'No Gemini key is saved, so pictures won’t work. Add one in Model Access or choose OpenAI.' : 'No OpenAI key is saved, so pictures won’t work. Add one in Model Access.'}
            </span>
          </div>
        )}
        <div className="jx-row flex-wrap">
          <div className="min-w-[180px] flex-1">
            <div className="jx-headline">Size</div>
            <div className="jx-caption">Bigger pictures take longer and cost more.</div>
          </div>
          <select
            className="jx-select sm:w-[320px]"
            aria-label="Picture size"
            value={size}
            onChange={event => { const next = event.target.value as ImageSize; setSize(next); setImageSize(next); setNote({ tone: 'green', text: 'Saved.' }); }}
          >
            <option value="1K">1K</option>
            <option value="2K">2K</option>
            <option value="4K">4K</option>
          </select>
        </div>
        <div className="jx-row flex-wrap">
          <div className="min-w-[180px] flex-1">
            <div className="jx-headline">Before making one</div>
            <div className="jx-caption">For pictures made with your OpenAI key. “Ask me first” means Jasper checks with you before each one.</div>
          </div>
          <select
            className="jx-select sm:w-[320px]"
            aria-label="Before making a picture"
            value={approval.state === 'ready' ? approval.policy : ''}
            disabled={busy || approval.state !== 'ready'}
            onChange={event => void chooseApproval(event.target.value as Approval)}
          >
            {approval.state !== 'ready' && <option value="">{approval.state === 'loading' ? 'Checking…' : 'Couldn’t read this setting'}</option>}
            {(Object.keys(APPROVAL_LABELS) as Approval[]).map(policy => (
              <option key={policy} value={policy}>{APPROVAL_LABELS[policy]}</option>
            ))}
          </select>
        </div>
        {note && (
          <div className="jx-row">
            <span role="status" className={`jx-chip jx-chip-${note.tone}`} style={{ whiteSpace: 'normal' }}>{note.text}</span>
          </div>
        )}
      </div>
    </div>
  );
}
