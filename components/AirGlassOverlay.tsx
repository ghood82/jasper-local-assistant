import { enqueueBoardCommand } from '../utils/barehands/boardBus';

export type AirGlassItemKind = 'file' | 'image' | 'note';

export interface AirGlassThrowInput {
  kind: AirGlassItemKind;
  title: string;
  body?: string;
  src?: string;
  href?: string;
  id?: string;
}

export interface AirGlassItem extends AirGlassThrowInput {
  id: string;
  x: number;
  y: number;
  scale: number;
  rotate: number;
  createdAt: number;
}

type GlassListener = (item: AirGlassItem) => void;

const listeners = new Set<GlassListener>();

const viewportSize = () => ({
  width: typeof window === 'undefined' ? 1440 : window.innerWidth,
  height: typeof window === 'undefined' ? 900 : window.innerHeight,
});

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const nextId = () => `glass-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const placeItem = (input: AirGlassThrowInput, index = 0): AirGlassItem => {
  const { width, height } = viewportSize();
  const jitterX = ((index % 3) - 1) * 220 + (Math.random() * 48 - 24);
  const jitterY = (index % 2 === 0 ? -1 : 1) * 70 + (Math.random() * 36 - 18);
  return {
    ...input,
    id: input.id || nextId(),
    x: clamp(width * 0.5 - 150 + jitterX, 24, Math.max(24, width - 340)),
    y: clamp(height * 0.34 + jitterY, 24, Math.max(24, height - 260)),
    scale: 1,
    rotate: 0,
    createdAt: Date.now(),
  };
};

export function throwOntoGlass(item: AirGlassThrowInput): AirGlassItem {
  const card = placeItem(item);
  if (item.kind === 'image' && item.src) {
    enqueueBoardCommand({ a: 'add_img', src: item.src, title: item.title });
  } else {
    enqueueBoardCommand({
      a: 'add_card',
      title: item.title,
      body: item.body || '',
    });
  }
  listeners.forEach(listener => listener(card));
  return card;
}

export function subscribeToGlassThrows(listener: GlassListener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

if (typeof window !== 'undefined') {
  window.throwOntoGlass = throwOntoGlass;
}

declare global {
  interface Window {
    throwOntoGlass?: typeof throwOntoGlass;
  }
}

/** Visible glass is the vendored barehands board. This export stays for imports. */
export const AirGlassOverlay = () => null;
