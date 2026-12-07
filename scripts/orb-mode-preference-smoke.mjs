import assert from 'node:assert/strict';
import { resolveInitialOrbMode, readInitialOrbMode, persistOrbMode, readSimplifiedOrb, persistSimplifiedOrb } from '../utils/orbModePreference.ts';

const cases = [
  { search: '', stored: null, expected: false, label: 'new users start on the dashboard' },
  { search: '', stored: '1', expected: true, label: 'a saved Orb selection survives relaunch' },
  { search: '', stored: '0', expected: false, label: 'a saved dashboard selection survives relaunch' },
  { search: '?orb=1', stored: '0', expected: true, label: 'the Orb URL flag overrides storage' },
  { search: '?voice-ui=1', stored: '0', expected: true, label: 'the voice UI URL flag overrides storage' },
  { search: '?orb=0', stored: '1', expected: false, label: 'an explicit dashboard URL override wins' },
  { search: '?voice-ui=0&orb=1', stored: '0', expected: true, label: 'either positive legacy flag enables Orb mode' },
];

for (const testCase of cases) {
  assert.equal(
    resolveInitialOrbMode(testCase.search, testCase.stored),
    testCase.expected,
    testCase.label,
  );
}

const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
try {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location: { search: '?orb=1' },
    get localStorage() { throw new Error('Storage unavailable'); },
  } });
  assert.equal(readInitialOrbMode(), true, 'URL override survives denied storage');
  assert.doesNotThrow(() => persistOrbMode(true));
  assert.equal(readSimplifiedOrb(), false);
  assert.doesNotThrow(() => persistSimplifiedOrb(true));
} finally {
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else delete globalThis.window;
}
const stored = new Map();
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: { getItem: key => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) } } });
try {
  persistSimplifiedOrb(true); assert.equal(readSimplifiedOrb(), true);
  persistSimplifiedOrb(false); assert.equal(readSimplifiedOrb(), false);
  stored.set('jasper.simplifiedOrb', 'corrupt'); assert.equal(readSimplifiedOrb(), false);
} finally {
  if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
  else delete globalThis.window;
}
console.log('orb mode preference smoke passed.');
