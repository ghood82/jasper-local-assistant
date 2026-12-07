import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STREET_MAP_FAILED_TILE_LIMIT,
  STREET_MAP_LOAD_TIMEOUT_MS,
  STREET_MAP_STYLE_URL,
  createStreetMapHealth,
  judgeStreetMap,
} from '../utils/streetMap.js';

/** Feeds events to one attempt and returns each verdict in turn. */
const verdictsFrom = (health, ...events) => events.map(event => judgeStreetMap(health, event));
const verdicts = (...events) => verdictsFrom(createStreetMapHealth(), ...events);
const style = { type: 'style' };
const seen = (type, drawnFeatures) => ({ type, drawnFeatures });
const failedTile = (drawnFeatures = 0) => ({ type: 'error', tile: true, drawnFeatures });

/* ---- the map draws ---------------------------------------------------------- */
assert.deepEqual(verdicts(style, seen('drawn', 240)), [null, 'street']);
// Slow, but there is a map on screen when time is up.
assert.deepEqual(verdicts(style, seen('timeout', 12)), [null, 'street']);
// Nothing on screen yet is not a failure: a look can come before the tiles do,
// and a panel that was hidden has not drawn anything.
assert.deepEqual(
  verdicts(style, seen('drawn', 0), seen('drawn', 0), seen('drawn', 31)),
  [null, null, null, 'street'],
);

/* ---- the map cannot be shown ------------------------------------------------ */
// No WebGL, or the map could not be created at all.
assert.deepEqual(verdicts({ type: 'unsupported' }), ['grid']);
// Offline, or the map service is down: the style never arrives.
assert.deepEqual(verdicts({ type: 'error' }), ['grid']);
assert.deepEqual(verdicts({ type: 'error', tile: false, drawnFeatures: 0 }), ['grid']);
// The style arrived but nothing drew in the time allowed.
assert.deepEqual(verdicts(style, seen('drawn', 0), seen('timeout', 0)), [null, null, 'grid']);
assert.deepEqual(verdicts(seen('timeout', 0)), ['grid'], 'a style that never arrives or fails still ends in the grid');

/* ---- failed tiles ----------------------------------------------------------- */
// With nothing drawn, a run of failed tiles means no map is coming.
assert.ok(STREET_MAP_FAILED_TILE_LIMIT >= 2, 'one failed tile is not an outage');
const tileFailures = Array.from({ length: STREET_MAP_FAILED_TILE_LIMIT }, () => failedTile());
assert.deepEqual(
  verdicts(style, ...tileFailures),
  [null, ...tileFailures.slice(1).map(() => null), 'grid'],
);
// Fewer than that waits for the map to draw or time out.
assert.deepEqual(verdicts(style, ...tileFailures.slice(1), seen('drawn', 90)).at(-1), 'street');
// Failed tiles on a map that has drawn something are gaps, not an outage.
assert.deepEqual(
  verdicts(style, ...Array.from({ length: STREET_MAP_FAILED_TILE_LIMIT * 3 }, () => failedTile(40))).filter(Boolean),
  [],
);
// A missing icon or font is not a failed tile, however often it happens.
assert.deepEqual(
  verdicts(style, ...Array.from({ length: STREET_MAP_FAILED_TILE_LIMIT * 3 }, () => ({ type: 'error', tile: false, drawnFeatures: 0 }))).filter(Boolean),
  [],
);

/* ---- one verdict per attempt ------------------------------------------------ */
assert.deepEqual(
  verdicts(style, seen('drawn', 240), { type: 'error' }, failedTile(), seen('timeout', 0), { type: 'unsupported' }),
  [null, 'street', null, null, null, null],
  'a place that has drawn is not swapped for the grid afterwards',
);
assert.deepEqual(
  verdicts({ type: 'error' }, style, seen('drawn', 240)),
  ['grid', null, null],
  'a place that was given up on does not come back mid-attempt',
);
assert.deepEqual(verdicts(undefined, {}, { type: 'something-else' }), [null, null, null]);

/* ---- the next place on a running map ---------------------------------------- */
// The style is already there, so a failed request is a failed tile or nothing.
assert.deepEqual(verdictsFrom(createStreetMapHealth(true), { type: 'error' }), [null]);
// The map service went down after the first place drew: the next place gets its own verdict.
assert.deepEqual(verdictsFrom(createStreetMapHealth(true), ...tileFailures).at(-1), 'grid');
assert.deepEqual(verdictsFrom(createStreetMapHealth(true), seen('drawn', 0), seen('timeout', 0)), [null, 'grid']);
assert.deepEqual(verdictsFrom(createStreetMapHealth(true), seen('drawn', 18)), ['street']);

/* ---- counting what is on screen only when it matters ------------------------ */
// Counting is the costly part. It must not happen for events that do not need it.
const uncounted = (type, tile = false) => ({
  type,
  tile,
  get drawnFeatures() {
    throw new Error(`${type} counted what is on screen`);
  },
});
const counted = (type, tile = false) => {
  const event = { type, tile, reads: 0, get drawnFeatures() { this.reads += 1; return 5; } };
  return event;
};
assert.deepEqual(verdicts(uncounted('style'), uncounted('error')), [null, null], 'an icon or font error does not count');
assert.deepEqual(verdicts(uncounted('error')), ['grid'], 'a failed style does not count');
assert.deepEqual(verdicts(uncounted('unsupported')), ['grid']);
{
  const health = createStreetMapHealth(true);
  const first = counted('drawn');
  assert.equal(judgeStreetMap(health, first), 'street');
  assert.equal(first.reads, 1);
  // Once the place is decided nothing is counted again, whatever arrives.
  assert.deepEqual(verdictsFrom(health, uncounted('drawn'), uncounted('timeout'), uncounted('error', true)), [null, null, null]);
  const tileError = counted('error', true);
  judgeStreetMap(createStreetMapHealth(true), tileError);
  assert.equal(tileError.reads, 1, 'a failed tile is weighed against what is on screen');
}

/* ---- the map service -------------------------------------------------------- */
const styleUrl = new URL(STREET_MAP_STYLE_URL);
assert.equal(styleUrl.protocol, 'https:');
assert.equal(styleUrl.hostname, 'tiles.openfreemap.org');
assert.equal(styleUrl.search, '', 'the map service needs no key, so the address carries none');
assert.ok(STREET_MAP_LOAD_TIMEOUT_MS >= 5000 && STREET_MAP_LOAD_TIMEOUT_MS <= 20000);

/* ---- wiring ----------------------------------------------------------------- */
const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
const viewport = read('../components/StreetMapViewport.tsx');
const packageJson = JSON.parse(read('../package.json'));

assert.ok(packageJson.dependencies['maplibre-gl'], 'the open-source map library is a runtime dependency');
assert.equal(packageJson.dependencies['mapbox-gl'], undefined, 'Mapbox stays out of the dependency graph');
assert.doesNotMatch(viewport, /mapbox|accessToken|access_token/i, 'the map uses no Mapbox code, style or token');

// The map data's licence requires its credit to stay on the map.
assert.match(viewport, /addControl\(new AttributionControl\(\{ compact: false \}\)/, 'the credit is shown expanded');
const creditRules = viewport.split('}').filter(rule => /maplibregl-ctrl/.test(rule.split('{')[0] || ''));
assert.ok(creditRules.length >= 2, 'the credit styling is still where this check looks');
for (const rule of creditRules) {
  assert.doesNotMatch(rule, /display:\s*none|visibility:\s*hidden|opacity:\s*0(?![.\d])|font-size:\s*0|(?:width|height):\s*0(?![.\d])/, 'the credit is not hidden by styling');
}

// The grid is the fallback, and the map library loads only when a map is shown.
assert.match(viewport, /if \(gridTarget === targetKey\) return <LocalMapViewport map=\{map\} \/>;/);
// Each new place on a running map is judged afresh, and a place that fell back
// is tried again when the connection returns.
assert.match(viewport, /attemptKey = key;\s*health = createStreetMapHealth\(true\);\s*shownMs = 0;\s*nextMap\.flyTo/);
// A new place asked for before the first has drawn is judged afresh, from an
// opening view over it, not on what drew at the earlier place.
assert.match(viewport, /if \(!arrived\) \{[\s\S]*?if \(key === attemptKey\) return;\s*attemptKey = key;\s*health = createStreetMapHealth\(health\.styleReady\);\s*shownMs = 0;\s*nextMap\.jumpTo\(openingView\(cameraRef\.current\)\);/);
// The grid is asked for by place, so a late verdict on an earlier place
// cannot send a new place to the grid.
assert.match(viewport, /onUnavailableRef\.current\(attemptKey\)/);
assert.match(viewport, /onUnavailable=\{key => setGridTarget\(key\)\}/);
assert.match(viewport, /window\.addEventListener\('online', retry\)/);
// A fallback is forgotten once another place is asked for, so going back to
// the place that failed is a fresh attempt too.
assert.match(viewport, /setGridTarget\(current => \(current === targetKey \? current : null\)\);\s*\}, \[targetKey\]\);/);
// A hidden page, a minimised panel and a map in flight say nothing about the place.
assert.match(viewport, /!document\.hidden && container\.offsetWidth > 0 && container\.offsetHeight > 0 && !nextMap\.isMoving\(\)/);
assert.match(viewport, /if \(health\.settled \|\| !settledOnPlace\(\)\) return;\s*shownMs \+= WATCH_INTERVAL_MS;/);
assert.match(
  read('../components/VisualDisplay.tsx'),
  /const StreetMapViewport = React\.lazy\(\(\) =>\s*import\('\.\/StreetMapViewport'\)/,
);
assert.doesNotMatch(read('../App.tsx'), /maplibre-gl/, 'the map library is not pulled into the main bundle');
// Without this the dev server reloads the page, and drops the voice session, the first time a map opens.
assert.match(read('../vite.config.ts'), /include: \[[^\]]*'maplibre-gl'/);

// The release evidence names the map library and its tile service.
const review = read('../docs/compliance/jasper-alpha-third-party-review.md');
assert.match(review, /### maplibre-gl/);
assert.match(review, /tiles\.openfreemap\.org/);

console.log('Street map smoke checks passed.');
