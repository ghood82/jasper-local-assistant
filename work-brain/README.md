# Work Brain

The Work Brain is the Neural Work Map running inside Jasper.

- `source/neural-work-map.html`: the map exactly as it is published in Claude. This is the one file to update when the map gets a new feature.
- `../public/work-brain/index.html`: Jasper's copy. It is built from the source by `npm run build:work-brain`, so never edit it by hand.
- `../public/work-brain/bridge.js`: gives the page its storage, model, connector and file-save access through Jasper.

## When the map gets a new feature

1. Copy the newly published map over `source/neural-work-map.html`.
2. Run `npm run build:work-brain`.
3. Commit both files.

Jasper also adds an **Erase map** row to the Export box (`ERASE_HOOK` in `scripts/build-work-brain.mjs`). It saves a backup to Exports first, then removes everything. The map published in Claude does not have it.

CI runs `npm run check:work-brain-page`, which fails if the built copy doesn't match the source. If the build stops with "expected … found 0", the map changed text that Jasper adapts. Update `CHANGES` in `scripts/build-work-brain.mjs` to match.

## Jasper's on-screen controls

Jasper can work the map by voice: select a neuron, open Today, the Dashboard, To-dos, Notes, Insights, Agents or the Guide, change the layout, highlight, filter, search, reset the view and close things. The code is `jasper/controls.js`; the build places it inside the map's own script, and the map answers each command with what it actually did.

- The controls only look and navigate. Nothing in them adds, edits, deletes, imports, exports or sends. `npm run test:work-brain-controls` fails if that changes.
- A box with something being typed (Add neuron, Add a source and so on) is left alone; Jasper says it is open and waits.
- The controls call the map's own functions and buttons. If a new map version renames one, the build stops and names it. Update `jasper/controls.js` and `CONTROL_NEEDS` in `scripts/build-work-brain.mjs`.
- Jasper's wording for each answer is in `../utils/workBrainControl.js`. The browser test is `npm run test:work-brain-controls-e2e`.

## Live sync with the Claude map

**Off by default.** The Sync button only appears when Jasper is started with `JASPER_WORK_BRAIN_SYNC=1`, or once a token has been saved. In the Claude map, it is paused with `SYNC_ENABLED = false`.

The Work Brain and the Neural Work Map in Claude share changes through a Cloudflare D1 database named `work-brain-sync` in the user's own Cloudflare account. It has one table, `items(kind, id, data, updated, deleted, rev, origin)`, with one row per neuron, connection, note, idea, link or to-do.

- **Jasper** (`server/workBrain/brainSync.mjs`) tracks every changed item as it is saved. It pushes those changes and pulls the other side's changes about every minute, and 5 seconds after any change. It reaches Cloudflare with an API token that has the **D1 Edit** permission. The token is kept in the Keychain. Set it up from the **Sync** button at the top of the Work Brain.
- **The Claude map** does the same through the Cloudflare connector (`d1_database_query`, `d1_databases_list`). Inside Jasper, the map's own sync is off.
- **Rules:**
  - The newest edit of an item wins.
  - Deletes travel as tombstones.
  - The first sync sends everything, stamped with each item's creation time, so real edits on the other side are never overwritten by it.
  - Rows that aren't valid map items are ignored.
  - Agent rules (`graph/gov`) are not synced.
