/**
 * The map panel draws a real street map: MapLibre (open source) rendering
 * OpenFreeMap tiles, which need no account or key. When that map cannot be
 * shown (no WebGL, offline, the tile service down), the panel shows the
 * built-in coordinate grid instead, so a place request always shows something.
 *
 * Plain JavaScript so the smoke tests can import it without a TypeScript step.
 */

/** Streets, labels and 3D buildings, served by OpenFreeMap's public instance. */
export const STREET_MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

/** How long a place may sit on screen with nothing drawn before the grid stands in. */
export const STREET_MAP_LOAD_TIMEOUT_MS = 12000;

/** How many tiles may fail, with nothing yet drawn, before the grid stands in. */
export const STREET_MAP_FAILED_TILE_LIMIT = 4;

/**
 * The state of one attempt to show a place. A map that is already running
 * starts its next place with `styleReady` true.
 */
export const createStreetMapHealth = (styleReady = false) => ({ styleReady, failedTiles: 0, settled: false });

/**
 * Decides what the panel shows after something happens to the street map:
 * 'street' once the place has drawn, 'grid' when it cannot be shown, and null
 * while that is undecided or already decided. `health` is updated in place.
 *
 * Events: `style` (the style arrived), `error` (with `tile` set when a map
 * tile failed), `unsupported` (the map could not be created), `drawn` (a
 * look at the screen) and `timeout` (the place has been on screen for
 * STREET_MAP_LOAD_TIMEOUT_MS). `drawnFeatures` is how many map features are on
 * screen; it is read only when the verdict depends on it.
 */
export function judgeStreetMap(health, event) {
  if (health.settled) return null;
  const settle = (verdict) => {
    health.settled = true;
    return verdict;
  };

  switch (event?.type) {
    case 'style':
      health.styleReady = true;
      return null;
    case 'error':
      // Before the style arrives, the style is the only thing that can fail,
      // and without it there is no map. (MapLibre fires the style event as soon
      // as the style itself has loaded and only then fetches sprites, glyphs and
      // tiles, so their errors always come after it.)
      if (!health.styleReady) return settle('grid');
      // After that only failed tiles count, and only while nothing has drawn:
      // a missing icon or font still leaves a usable map.
      if (!event.tile || event.drawnFeatures > 0) return null;
      health.failedTiles += 1;
      return health.failedTiles >= STREET_MAP_FAILED_TILE_LIMIT ? settle('grid') : null;
    case 'unsupported':
      return settle('grid');
    case 'drawn':
      // Nothing on screen yet is not a failure; only time or failed tiles are.
      return event.drawnFeatures > 0 ? settle('street') : null;
    case 'timeout':
      // A style with no tiles behind it is an empty canvas, not a map.
      return settle(event.drawnFeatures > 0 ? 'street' : 'grid');
    default:
      return null;
  }
}
