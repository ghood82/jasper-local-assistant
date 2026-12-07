// How Jasper makes pictures. Kept in the browser like Jasper's other settings
// (the helper keeps a copy so they survive restarts), and shared by Settings ›
// AI Models, the camera panel and the voice tool.

export type ImageProvider = 'auto' | 'openai' | 'gemini';
export type ImageSize = '1K' | '2K' | '4K';

export const IMAGE_PROVIDER_KEY = 'jasper-image-provider';
export const IMAGE_SIZE_KEY = 'jasper-image-size';
export const IMAGE_PREFERENCES_EVENT = 'jasper:image-preferences';

const PROVIDERS: ImageProvider[] = ['auto', 'openai', 'gemini'];
const SIZES: ImageSize[] = ['1K', '2K', '4K'];

function read(key: string): string {
  try { return window.localStorage.getItem(key) || ''; } catch { return ''; }
}

function write(key: string, value: string) {
  try { window.localStorage.setItem(key, value); } catch { /* private mode: keep it for this visit */ }
  window.dispatchEvent(new CustomEvent(IMAGE_PREFERENCES_EVENT));
}

export function getImageProvider(): ImageProvider {
  const value = read(IMAGE_PROVIDER_KEY) as ImageProvider;
  return PROVIDERS.includes(value) ? value : 'auto';
}

export function setImageProvider(value: ImageProvider) {
  if (PROVIDERS.includes(value)) write(IMAGE_PROVIDER_KEY, value);
}

export function getImageSize(): ImageSize {
  const value = read(IMAGE_SIZE_KEY) as ImageSize;
  return SIZES.includes(value) ? value : '1K';
}

export function setImageSize(value: ImageSize) {
  if (SIZES.includes(value)) write(IMAGE_SIZE_KEY, value);
}

// "auto" follows the AI mode: OpenAI mode uses the OpenAI key, Google mode the Gemini key.
export function usesOpenAIForImages(provider: ImageProvider, openAIToolMode: boolean): boolean {
  return provider === 'openai' || (provider === 'auto' && openAIToolMode);
}

// The words Jasper hears back when a picture still needs the user's yes.
export const IMAGE_CONFIRMATION_REPLY = 'Making a picture needs the user’s yes each time, because it is charged to their OpenAI key (a few cents). Ask in one short sentence whether to make it. Only after a clear yes, call generateImage again with the same prompt and confirmed set to true. If they say no, drop it.';
