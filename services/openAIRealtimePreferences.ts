import { OPENAI_REALTIME_MODELS as models } from '../utils/openAIRealtimeModels.js';

export type OpenAIRealtimeModel = 'gpt-realtime-2.1' | 'gpt-realtime-2';

export type OpenAIRealtimeReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export const OPENAI_REALTIME_MODELS = models as readonly OpenAIRealtimeModel[];
export const OPENAI_REALTIME_REASONING_EFFORTS: readonly OpenAIRealtimeReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'xhigh'];
export const OPENAI_REALTIME_MODEL_STORAGE_KEY = 'jasper-openai-realtime-model-v1';
export const OPENAI_REALTIME_REASONING_STORAGE_KEY = 'jasper-openai-realtime-reasoning-v1';

export const normalizeOpenAIRealtimeModel = (
  value: unknown,
  fallback: OpenAIRealtimeModel = 'gpt-realtime-2.1',
): OpenAIRealtimeModel => OPENAI_REALTIME_MODELS.includes(value as OpenAIRealtimeModel)
  ? value as OpenAIRealtimeModel
  : fallback;

export const normalizeOpenAIRealtimeReasoningEffort = (
  value: unknown,
  fallback: OpenAIRealtimeReasoningEffort = 'low',
): OpenAIRealtimeReasoningEffort => OPENAI_REALTIME_REASONING_EFFORTS.includes(value as OpenAIRealtimeReasoningEffort)
  ? value as OpenAIRealtimeReasoningEffort
  : fallback;

const safeStorageGet = (key: string) => {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const warnInvalidPreference = (label: string, value: unknown, fallback: string) => {
  if (value === undefined || value === null || value === '') return;
  console.warn(`OpenAI Realtime Diagnostics: invalid ${label} "${String(value)}"; using ${fallback}.`);
};

export const selectedOpenAIRealtimeModel = (configuredValue?: unknown): OpenAIRealtimeModel => {
  const value = safeStorageGet(OPENAI_REALTIME_MODEL_STORAGE_KEY) || configuredValue;
  const selected = normalizeOpenAIRealtimeModel(value);
  if (value && value !== selected) warnInvalidPreference('model', value, selected);
  return selected;
};

export const selectedOpenAIRealtimeReasoningEffort = (
  configuredValue?: unknown,
  sessionMode: 'active' | 'wake' | 'transcription' = 'active',
): OpenAIRealtimeReasoningEffort => {
  if (sessionMode !== 'active') return 'minimal';
  const value = safeStorageGet(OPENAI_REALTIME_REASONING_STORAGE_KEY) || configuredValue;
  const selected = normalizeOpenAIRealtimeReasoningEffort(value);
  if (value && value !== selected) warnInvalidPreference('reasoning effort', value, selected);
  return selected;
};

export const persistOpenAIRealtimePreferences = (
  model: OpenAIRealtimeModel,
  effort: OpenAIRealtimeReasoningEffort,
) => {
  try {
    window.localStorage.setItem(OPENAI_REALTIME_MODEL_STORAGE_KEY, model);
    window.localStorage.setItem(OPENAI_REALTIME_REASONING_STORAGE_KEY, effort);
  } catch {
    // Local provider settings remain the durable fallback when browser storage is unavailable.
  }
};
