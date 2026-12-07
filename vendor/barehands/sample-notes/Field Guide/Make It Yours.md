# Make It Yours

On Jasper the board is already mounted in the Electron overlay. The helper is `vendor/barehands/server.py`. No second Chrome window is the product.

## The config (`vendor/barehands/barehands.json`)

Electron rewrites this on launch:

- **Sample** — these notes (`vendor/barehands/sample-notes`)
- **Memories** — `~/Documents/JASPER` (unchanged Jasper notes)
- **Props** — `vendor/barehands/media` (the airlock)

Edit extra orbs only if you also change `desktop/main.cjs` (`spawnBarehandsHelper`), or they will be overwritten next launch.

## Ideas

- A weather or clock card Jasper posts every morning
- Meeting notes that bloom when a call starts
- Drop a GLB in `media/holo/` and force-pull a hologram

The license asks only that you credit barehands (CC BY-NC-SA 4.0) and keep your own version open under the same terms. Jasper remains the product.
