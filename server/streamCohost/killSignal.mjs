export function createKillSignal(source) {
  return Object.freeze({
    isActive() {
      if (typeof source?.isActive !== 'function') return true;
      try {
        return source.isActive() !== false;
      } catch {
        return true;
      }
    },
  });
}
