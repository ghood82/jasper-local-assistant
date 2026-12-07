import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const readSource = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const appSource = readSource('App.tsx');
const orbSource = readSource('components/VoiceFirstOrbMode.tsx');
const visualDisplaySource = readSource('components/VisualDisplay.tsx');
const gestureControlSource = readSource('components/GestureControlPanel.tsx');

assert.match(
  orbSource,
  /onDismissVisual: \(\) => void;/,
  'Orb mode should require a visual-only dismissal action.',
);
assert.match(
  orbSource,
  /onClick=\{onDismissVisual\}\s+aria-label="Close display overlay"/,
  'The visual overlay should expose a labeled close button.',
);
assert.match(
  orbSource,
  /aria-label="Close display overlay"[\s\S]{0,500}z-\[60\]/,
  'The close button should remain above the processing overlay.',
);
const closeButtonZ = Number(orbSource.match(/aria-label="Close display overlay"[\s\S]{0,500}z-\[(\d+)\]/)?.[1]);
const processingOverlayZ = Number(visualDisplaySource.match(/ProcessingOverlay[\s\S]{0,300}z-(\d+)/)?.[1]);
assert.ok(closeButtonZ > processingOverlayZ, 'The close button z-index should exceed the processing overlay z-index.');
assert.match(
  visualDisplaySource,
  /reserveHeaderActionSpace \? 'pr-16' : 'pr-5'/,
  'Only Orb mode should reserve display-header room for the close button.',
);
assert.match(
  appSource,
  /onDismissVisual=\{clearMainViewport\}/,
  'The overlay close button should clear the main viewport without exiting Orb mode.',
);
assert.match(
  appSource,
  /const orbModeHasVisual = isSimpleOrbMode && shouldShowVisualInOrbMode\(visualData\);/,
  'Processing alone should not create an overlay that cannot be dismissed.',
);
assert.match(
  appSource,
  /if \(visualDataRef\.current\.type !== 'none' \|\| activeHudSegment !== 'map'\) \{[\s\S]*event\.preventDefault\(\);[\s\S]*clearMainViewport\(\);[\s\S]*return;/,
  'Escape should dismiss visual content before the Orb exit path runs.',
);
const escapeHandlerStart = appSource.indexOf('const handleKeyDown = (event: KeyboardEvent) => {');
const escapeHandlerEnd = appSource.indexOf("window.addEventListener('keydown', handleKeyDown, { capture: true });");
assert.ok(escapeHandlerStart >= 0 && escapeHandlerEnd > escapeHandlerStart, 'The Orb Escape handler test must remain tightly scoped.');
assert.match(
  appSource.slice(escapeHandlerStart, escapeHandlerEnd),
  /clearMainViewport\(\);\s+return;\s+}\s+setOrbModeEnabled\(false\);/,
  'A second Escape with no visual content should still exit Orb mode.',
);
assert.match(
  appSource,
  /addEventListener\('keydown', handleKeyDown, \{ capture: true \}\)/,
  'Orb Escape handling should run before sibling bubble listeners.',
);
assert.match(
  gestureControlSource,
  /event\.key === 'Escape' && !event\.defaultPrevented/,
  'Gesture control should remain armed when Orb consumes Escape to dismiss content.',
);

console.log('Orb display overlay dismissal smoke checks passed.');
