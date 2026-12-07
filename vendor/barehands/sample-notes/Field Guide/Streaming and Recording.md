# Streaming and Recording (advanced)

On Jasper the **tracker** stays in the Electron overlay. The **render** page is the OBS page — do not put `role=render` on the overlay iframe.

## The two-page split

- **The tracker** (Jasper glass, already running) owns your camera and physics.
- **The render page** is camera-free and truly transparent; it mirrors the scene from the helper's state bus.

OBS browser source URL (copy from the **OBS** chip under the eye, or paste this):

`http://127.0.0.1:8794/stage.html?role=render&cursors=0&ss=2`

Drop that URL into an OBS **browser source** *over* your camera source. OBS composites the glass with real alpha.

## The knobs

- `&cursors=0`: hide the finger rings from the broadcast.
- `&ss=2` with a 3840×2160 browser source: 2× supersampled rendering.
- `&mirror=1`: if your OBS camera source is mirrored, this turns off the render page's default flip.
- **9:16 chip** (or `?portrait=1` on the overlay tracker): vertical capture for Shorts/TikTok. Shape a 9:16 OBS canvas; field note: vertical wants `&ss=3` (browser source 3240×5760).
- **4K / 720 chips** (or `?res=3840x2160` / `?res=1280x720` on the overlay tracker): capture resolution. Default overlay stays 1920×1080 landscape.

The render page flips X by default because OBS shows cameras un-mirrored while the tracker works in selfie space.
