import React, { useSyncExternalStore } from 'react';

/**
 * How loud Jasper's own voice is right now, 0..1.
 *
 * It changes on every animation frame while Jasper talks. Keeping it in
 * App state re-rendered the whole app 60 times a second, which made the Orb
 * stutter. Only the parts that animate with the voice subscribe here, so
 * nothing else re-renders.
 */

let level = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLiveVoiceLevel() {
  return level;
}

export function setLiveVoiceLevel(value: number) {
  const next = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  if (next === level) return;
  level = next;
  for (const listener of [...listeners]) listener();
}

/** The current level; re-renders on every change. */
export function useLiveVoiceLevel(): number {
  return useSyncExternalStore(subscribe, getLiveVoiceLevel, getLiveVoiceLevel);
}

/** Whether the level is above `threshold`; re-renders only when that flips. */
export function useLiveVoiceLevelAbove(threshold: number): boolean {
  const above = () => level > threshold;
  return useSyncExternalStore(subscribe, above, above);
}

/** Renders `children` with the current level, so only this subtree follows the voice. */
export function LiveVoiceLevel({ children }: { children: (level: number) => React.ReactNode }) {
  return <>{children(useLiveVoiceLevel())}</>;
}
