import fs from 'node:fs';
import path from 'node:path';

const read = (file) => fs.readFileSync(path.resolve(file), 'utf8');

const appSource = read('App.tsx');
const hubSource = read('components/GlassDisplayHub.tsx');
const visualDisplaySource = read('components/VisualDisplay.tsx');
const jarvisServiceSource = read('services/jarvisService.ts');

// --- Glass display hub component contract ---

if (!/appearance="glass"/.test(hubSource)) {
  throw new Error('The Glass display hub must render VisualDisplay with the chromeless glass appearance.');
}

if (!/aria-label="Close display"/.test(hubSource)) {
  throw new Error('The Glass display hub must expose a labelled mouse-clickable close control.');
}

if (!/Minimize display hub/.test(hubSource) || !/Expand display hub/.test(hubSource)) {
  throw new Error('The Glass display hub must expose labelled minimize/expand controls.');
}

// Pointer, keyboard, iframe lifecycle, geometry and gesture behavior is exercised
// by the isolated browser spec. These source checks cover cross-file wiring.
const packageJson = JSON.parse(read('package.json'));
if (!packageJson.scripts['test:glass-display-ui']?.includes('glass-display-ui.mjs')
  || !packageJson.scripts['test:presence-e2e']?.includes('glass-display-hub.spec.ts')
  || !read('.github/workflows/verify.yml').includes('npm run test:presence-e2e')) {
  throw new Error('Glass behavior must have a self-starting local command and remain in the hosted browser gate.');
}

// --- Orb (Glass) mode wiring in App ---

if (!/const orbModeDockedVisual = orbModeHasVisual && cameraInspectionActive;/.test(appSource)
  || !/const orbModeFloatingVisual = orbModeHasVisual && !cameraInspectionActive;/.test(appSource)) {
  throw new Error('Orb Mode must split visuals: camera inspection stays docked full-view, everything else floats in the hub.');
}

if (!/hasVisual=\{orbModeDockedVisual\}/.test(appSource)) {
  throw new Error('The docked orb viewport must only engage for camera inspection now that other visuals float.');
}

if (!/\{orbModeFloatingVisual && \(/.test(appSource) || !/<GlassDisplayHub/.test(appSource)) {
  throw new Error('Orb Mode must mount the floating GlassDisplayHub for non-camera visuals.');
}

const orbTypesStart = appSource.indexOf('const ORB_MODE_VISUAL_TYPES = new Set<VisualData[\'type\']>([');
const orbTypesEnd = appSource.indexOf(']);', orbTypesStart);
if (orbTypesStart === -1 || orbTypesEnd === -1) {
  throw new Error('Could not locate the ORB_MODE_VISUAL_TYPES allowlist in App.tsx.');
}
const orbTypesBlock = appSource.slice(orbTypesStart, orbTypesEnd);
for (const type of ['weather', 'list', 'searching', 'info', 'map', 'memory_graph', 'youtube', 'image', 'image_grid', 'file_confirmation', 'camera_inspection']) {
  if (!orbTypesBlock.includes(`'${type}'`)) {
    throw new Error(`Glass view must support the '${type}' display type so it has parity with the dashboard display.`);
  }
}

if (!/GLASS_SAFE_DASHBOARD_VIEWS = new Set<DashboardViewId>\(\['display', 'vision'\]\)/.test(appSource)) {
  throw new Error('Display- and vision-bound voice intents must be declared Glass-safe.');
}

if (!/routeDashboardFromVoice\(view, 'voice intent'\)/.test(appSource)
  || !/routeDashboardFromVoice\(view, `tool:\$\{name\}`\)/.test(appSource)
  || !/routeDashboardTo\(view, reason, \{ exitOrbMode: false \}\)/.test(appSource)) {
  throw new Error('Voice and tool routing must prepare the dashboard view without ever exiting Orb mode.');
}

const openPalmStart = appSource.indexOf("if (event.command === 'open_palm')");
const openPalmEnd = appSource.indexOf("if (event.command === 'thumb_up')", openPalmStart);
if (openPalmStart === -1 || openPalmEnd === -1) {
  throw new Error('Could not locate the open_palm gesture handling in App.tsx.');
}
const openPalmBlock = appSource.slice(openPalmStart, openPalmEnd);
if (!/isSimpleOrbModeRef\.current && shouldShowVisualInOrbMode\(visualDataRef\.current\)/.test(openPalmBlock)
  || !/Display closed\./.test(openPalmBlock)) {
  throw new Error('An open palm in Glass view must close the floating display and stay in Glass.');
}
if (!/routeDashboardTo\('overview', 'gesture:open_palm', \{ exitOrbMode: true \}\)/.test(openPalmBlock)) {
  throw new Error('With no display open, open palm must keep its original return-to-overview behavior.');
}

if (!/case ToolName\.CLEAR_MAIN_VIEWPORT:/.test(appSource)) {
  throw new Error('The clearMainViewport voice tool must stay routed so Jasper can close the hub by voice.');
}

// --- VisualDisplay glass appearance ---

if (!/appearance\?: VisualDisplayAppearance;/.test(visualDisplaySource)
  || !/const isGlass = appearance === 'glass';/.test(visualDisplaySource)) {
  throw new Error('VisualDisplay must expose the glass appearance variant for the floating hub.');
}

if (!/root: 'relative flex h-full w-full flex-col overflow-hidden bg-transparent'/.test(visualDisplaySource)) {
  throw new Error('The glass appearance must not use the jasper-overview-panel class, whose !important rules force a white dashboard look.');
}

if (!/jasper-overview-panel relative flex h-full w-full flex-col/.test(visualDisplaySource)) {
  throw new Error('The classic dashboard appearance must keep the jasper-overview-panel styling.');
}

// --- Voice close phrases ---

if (!/close the display/.test(jarvisServiceSource)) {
  throw new Error('The clearMainViewport tool description must cover "close the display" so voice can dismiss the Glass hub.');
}

console.log('Glass display hub smoke checks passed.');
