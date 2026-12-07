import React from 'react';
import {
  persistOpenAIRealtimePreferences,
  selectedOpenAIRealtimeModel,
  selectedOpenAIRealtimeReasoningEffort,
  type OpenAIRealtimeModel,
  type OpenAIRealtimeReasoningEffort,
} from '../../services/openAIRealtimePreferences';

const elevatedEfforts: readonly OpenAIRealtimeReasoningEffort[] = ['medium', 'high', 'xhigh'];

export const OpenAIRealtimePreferences: React.FC = () => {
  const [model, setModel] = React.useState<OpenAIRealtimeModel>(() => selectedOpenAIRealtimeModel());
  const [effort, setEffort] = React.useState<OpenAIRealtimeReasoningEffort>(() => selectedOpenAIRealtimeReasoningEffort());

  const save = (nextModel: OpenAIRealtimeModel, nextEffort: OpenAIRealtimeReasoningEffort) => {
    setModel(nextModel);
    setEffort(nextEffort);
    persistOpenAIRealtimePreferences(nextModel, nextEffort);
  };

  return (
    <section aria-labelledby="openai-realtime-preferences-title" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="openai-realtime-preferences-title" className="text-base font-semibold text-slate-950">OpenAI Realtime</h2>
          <p className="mt-1 text-sm leading-6 text-slate-600">Choose the model and reasoning used when the next OpenAI voice session starts.</p>
        </div>
        <span className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700">Voice model</span>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <label className="grid gap-2 text-sm font-medium text-slate-700">
          Realtime model
          <select
            aria-label="Realtime model"
            className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-slate-950 outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            onChange={event => save(event.target.value as OpenAIRealtimeModel, effort)}
            value={model}
          >
            <option value="gpt-realtime-2.1">GPT-Realtime-2.1 — default</option>
            <option value="gpt-realtime-2">GPT-Realtime-2 — rollback</option>
          </select>
        </label>

        <label className="grid gap-2 text-sm font-medium text-slate-700">
          Reasoning effort
          <select
            aria-label="Realtime reasoning effort"
            className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-slate-950 outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            onChange={event => save(model, event.target.value as OpenAIRealtimeReasoningEffort)}
            value={effort}
          >
            <option value="minimal">Minimal — fastest</option>
            <option value="low">Low — Jasper default</option>
            <option value="medium">Medium — more deliberate</option>
            <option value="high">High — complex tasks</option>
            <option value="xhigh">XHigh — maximum reasoning</option>
          </select>
        </label>
      </div>

      {elevatedEfforts.includes(effort) && (
        <p role="status" className="mt-4 rounded-xl border border-amber-200/25 bg-amber-200/10 px-4 py-3 text-sm leading-6 text-amber-100">
          Medium and above can increase response time and usage cost.
        </p>
      )}
    </section>
  );
};
