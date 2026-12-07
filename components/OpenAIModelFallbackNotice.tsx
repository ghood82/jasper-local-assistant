import React from 'react';
import type { OpenAIModelFallbackInfo } from '../services/liveVoiceTypes';

export function OpenAIModelFallbackNotice({ fallback, onDismiss }: {
  fallback: OpenAIModelFallbackInfo | null;
  onDismiss: () => void;
}) {
  const message = fallback
    ? `Voice is using ${fallback.actualModel} because ${fallback.requestedModel} could not start this session. Your saved model choice is unchanged.`
    : '';
  return (
    <>
    <p role="status" aria-label="OpenAI voice model updates" aria-live="polite" aria-atomic="true" className="sr-only">{message}</p>
    {fallback && <aside aria-label="OpenAI voice model notice" className="fixed left-4 right-4 top-4 z-[120] mx-auto flex max-w-xl items-start gap-4 rounded-xl border border-amber-300/40 bg-slate-950 p-4 text-sm text-slate-100 shadow-xl">
      <p className="min-w-0 flex-1 break-words">
        Voice is using <strong>{fallback.actualModel}</strong> because {fallback.requestedModel} could not start this session. Your saved model choice is unchanged.
      </p>
      <button type="button" onClick={onDismiss} className="shrink-0 rounded border border-slate-400 px-3 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300" aria-label="Dismiss model notice">Dismiss</button>
    </aside>}
    </>
  );
}
