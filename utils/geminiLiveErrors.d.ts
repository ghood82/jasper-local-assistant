import type { VoiceProviderMode } from '../services/liveVoiceTypes';
import type { VisualData } from '../types';
export const GEMINI_LIVE_MODEL_UNAVAILABLE_TITLE: string;
export function isGeminiVoiceProvider(provider: VoiceProviderMode): boolean;
export function isGeminiLiveModelUnavailableError(error: unknown): boolean;
export function getGeminiLiveModelUnavailableNotice(error: unknown, provider: VoiceProviderMode): VisualData | null;
export function isGeminiLiveModelUnavailableNotice(data: unknown): boolean;
export function buildGeminiLiveModelUnavailableMessage(provider: VoiceProviderMode): string;
