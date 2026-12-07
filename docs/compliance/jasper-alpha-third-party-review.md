# Jasper Alpha Third-Party Review

Last updated: 2026-06-05

This file tracks third-party dependency and service items that need explicit
commercial review before a paid beta or broad public release.

## Current Alpha Gate

- `npm run release:dependency-inventory` generates
  `release/alpha/Jasper Alpha Dependency Inventory.json` and
  `release/alpha/Jasper Alpha Dependency Notices.txt`.
- `npm run test:release-inventory` fails on unknown licenses or prohibited
  license inventory states.
- `npm run smoke:alpha:mac` verifies that the downloadable alpha zip includes
  the dependency inventory and notices.
- `npm run release:audit` runs the runtime dependency audit gate.
- `npm run release:third-party:check -- --allow-not-ready` writes a
  machine-readable third-party commercial readiness report without failing while
  owner actions remain incomplete.
- `npm run release:paid-beta:preflight` reads this file and fails paid beta
  readiness until `release:third-party:check` reports `ready: true`.
- Current alpha status: `npm audit --omit=dev --audit-level=low` reports zero
  vulnerabilities after removing unused optional Mastra runtime dependencies.

## Manual Review Queue

### mapbox-gl

- Package: `mapbox-gl`
- Current version:
- Package license field:
- Evidence file:
- Status: not applicable
- Reason: Jasper no longer ships `mapbox-gl`; the map surface renders without
  the Mapbox SDK, Mapbox style URL, or Mapbox access token. See `maplibre-gl`
  below for the renderer that replaced it.
- Required owner action before paid beta: none while `package.json` and
  `package-lock.json` do not include `mapbox-gl`.
- Product implication: paid beta no longer needs a Mapbox account, token
  strategy, billing owner, domain/app restriction review, or Mapbox terms review.
- Runtime dependency check: `package.json` does not include `mapbox-gl`.
- Lockfile check: `package-lock.json` does not include `node_modules/mapbox-gl`.
- Owner: Release engineer
- Ready-state edit: if `mapbox-gl` or another commercial-review map SDK is
  reintroduced, restore this section to `requires commercial review` and run
  `npm run release:third-party:check -- --allow-not-ready`.

### maplibre-gl

- Package: `maplibre-gl`
- Current version: 6.13.0
- Package license field: BSD-3-Clause
- Evidence file: `node_modules/maplibre-gl/LICENSE.txt`
- Status: requires owner review
- Section added: 2026-10-06
- Reason: the map surface renders a street map with MapLibre GL JS, the
  open-source fork of the Mapbox renderer. It needs no account, token, or
  billing owner, and its license passes the dependency inventory gate. The
  package and its 24 transitive packages are all MIT, ISC, BSD-2-Clause,
  BSD-3-Clause, or `MIT OR Apache-2.0`.
- Tile service: map styles, tiles, fonts, and icons load from OpenFreeMap's
  public instance at `tiles.openfreemap.org`. As published on
  <https://openfreemap.org/> on 2026-10-06: no registration or API key,
  commercial use allowed, no request limits, no SLA, and the credit
  "OpenFreeMap © OpenMapTiles Data from OpenStreetMap" is required. Jasper
  shows that credit on the map.
- Data sent: showing a place requests its map tiles, so the tile service
  receives the area being viewed and the user's IP address. In a measured run
  the requests were plain GETs with ordinary browser headers (user agent, and
  the app's local address as Referer and Origin) and no query string, body,
  cookie, account, identifier, or key. The bundled Help names the tile
  service and says it receives the area viewed and the IP address.
- Fallback: when the map cannot be drawn (offline, service down, no WebGL),
  the surface shows the local coordinate view, which needs no network.
- Required owner action before paid beta: decide whether a public tile
  instance with no SLA is acceptable for paying users, or whether to self-host
  OpenFreeMap or contract a tile provider; confirm the OpenFreeMap and
  OpenStreetMap terms; add the tile service to the subprocessor list below
  when that list is written.
- Gate coverage: `npm run release:third-party:check` checks `mapbox-gl` only.
  It does not block on this item.
- Owner: Release engineer

Primary references:

- Release dependency inventory:
  `npm run test:release-inventory`
- Third-party readiness gate:
  `npm run release:third-party:check`

## Remaining Release Work

- Formal legal/license review for the manual review queue.
- Keep the runtime audit clean as dependencies change.
- Document third-party service subprocessors once Jasper Cloud, telemetry,
  billing, and support flows are finalized.
