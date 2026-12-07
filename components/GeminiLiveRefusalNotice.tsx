import React from 'react';
import type { VoiceProviderMode } from '../services/liveVoiceTypes';
import { GEMINI_LIVE_MODEL_UNAVAILABLE_TITLE, buildGeminiLiveModelUnavailableMessage } from '../utils/geminiLiveErrors.js';

// Separate from the visual viewport: a weather/search result cannot hide an
// active voice block. Explicit retry/selection or successful recovery clears it.
export function GeminiLiveRefusalNotice({ provider, onOpenSettings }: {
  provider: VoiceProviderMode | null;
  onOpenSettings: () => void;
}) {
  if (!provider) return null;
  return (
    <section role="alert" aria-label={GEMINI_LIVE_MODEL_UNAVAILABLE_TITLE} className="mb-5 rounded-xl border border-amber-200/40 bg-slate-950/95 p-4 text-amber-100 shadow-xl">
      <h2 className="font-semibold">{GEMINI_LIVE_MODEL_UNAVAILABLE_TITLE}</h2>
      <p className="mt-2 text-sm leading-6 text-amber-100/80">{buildGeminiLiveModelUnavailableMessage(provider)}</p>
      <button type="button" onClick={onOpenSettings} className="mt-3 min-h-11 rounded-lg border border-amber-100/30 px-3 text-sm">Open Model Settings</button>
    </section>
  );
}
