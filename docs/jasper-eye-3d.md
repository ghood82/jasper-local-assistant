# Jasper 3D eye and remembered Orb mode

Status: local completion candidate; no merge or runtime release is implied. This replaces the old handoff's inaccurate "shipped" label.

The eye is a glowing Jarvis-style cyber eye on a pure black disc, matched to the user's reference video: concentric electric-cyan HUD bands, two hot orange arcs hugging an electric-blue fibrous iris with a fiery orange corona, and a large black pupil. There is no glass-dome highlight and no permanent horizontal flare line; a blink leaves a thin glowing slit. The previous photoreal human eye (sclera, eyelids, tear meniscus, window reflection) has been removed. VoiceFirstOrbMode keeps its compatibility fallback when the 3D renderer cannot initialize or loses context.

## Look
Both WebGL renderers paint the whole eye procedurally in one fragment shader, `JASPER_EYE_GLSL` in `components/ProfessionalJasperEye.tsx`, on a single full-frame quad. It works in polar coordinates around the eye centre (outer HUD radius = 1) and is driven by uniforms: time, gaze offset, blink, pupil size, audio level, an energy level (speaking/thinking), an error tint and an accumulated ring-rotation clock.

- **HUD**: five or six concentric cyan bands of different weight and brightness (radius 0.72–0.98): a fine inner line, a thick main band with a white-hot core cut into three long arcs, a medium band of counter-rotating arcs, a thin line with fine and coarse tick marks, an outer ring of dashes and faint outermost sweeps. Segment lengths are hashed per cell so they look hand-laid. A deep-blue fill, a slowly moving sheen and an in-shader haze tie the bands together; each band rotates at its own speed and direction.
- **Orange arcs**: two ≈110–130° arcs just outside the iris (upper-left and lower-right) with a hot yellow-white core, an orange body and a deep ember haze. They taper to fine tails, orbit slowly and lean with the gaze. They are laid over the iris rather than added, so they stay orange.
- **Iris**: vivid electric blue made from three scales of angle-stretched periodic value noise (radial fibres), brighter cyan-white streaks, jagged lightning-like strands whose angle jitters with radius, and a ragged outer edge that darkens toward the socket. The fibres flow very slowly outward.
- **Corona**: a dense fiery orange/amber fibrous band around the pupil with a ragged boundary, blending into the blue.
- **Pupil**: large, deep black and soft-edged. It dilates while listening, contracts while speaking or thinking and with audio level, and narrows a little in camera/vision mode.
- **Highlights**: none on the pupil and no horizontal line across the eye. The only horizontal mark is the thin slit a blink leaves.
- **Glow**: in JasperEye3D, an `UnrealBloomPass` blooms the bright cores (ring highlights and arcs); the flat renderer relies on the in-shader glow. The eye is an opaque black disc with glow spilling past its rim. The error state tints rings and arcs red.

## Motion
`EyeBehavior` (shared by both WebGL renderers) drives:

- glances every 1.5–4 s with smooth easing: the iris and pupil translate off-centre (up to ~20% of the iris radius, slightly foreshortened along the gaze), following the pointer while it moves, and glancing up and aside while thinking; plus a tiny drift
- blinks every 4–9 s (occasionally a double blink): the iris squeezes vertically into a thin glowing horizontal slit and reopens in ~180 ms
- a continuous ring/arc rotation clock that runs ~1.7× faster at full speaking/thinking energy, while rings and arcs brighten with energy
- slow breathing, so the eye is never frozen, and a blink on the bigger glances

### Voice

The eye has no mouth, so the orange corona stands in for one. `EyeBehavior` turns Jasper's voice level into a pulse that follows each syllable and levels itself against the loudest recent sound, so quiet and loud voices (and either provider) use the full range.

- **Each syllable**: the corona flares outward and hotter, the pupil tightens, the orange arcs lift and brighten. The HUD bands push outward and brighten a beat later, and in JasperEye3D the bloom swells with them.
- **Stressed words**: the eye widens briefly and a ripple of light runs outward through the bands.
- **Sentences**: the pupil opens for an instant before the first word of a new sentence; a blink and a small exhale close it, and the gaze comes back to you.
- **Your voice** (only in a live conversation, and only while Jasper is not the one talking): the bands draw inward with a softer glow, ripples run inward, and the pupil opens. When you stop, the eye nods. If you cut Jasper off, it blinks, widens and looks at you.
- **Transcript**: when the transcript panel is open, a new line draws a short glance toward it, at most once every few seconds.
- **Left alone**: every 15–40 s it takes a slow look around, stretches (the rings spin up and settle) or blinks slowly.

Both voice services measure loudness with the same meter (`utils/voiceMeter.ts`: RMS of about 20 ms of the output waveform). OpenAI Realtime speech reaches its audio element as a WebRTC stream, and Chromium hands a `MediaElementSource` silence for those, so that service also taps the stream itself (`createStreamVoiceTap`) for the level; the tap is not connected to the speakers. The microphone level and interruptions reach the eye through `utils/eyeSignals.ts`, read once per frame, so they cost no React renders. Only a loudness number and a counter are kept.

To watch all of this without a live call, enable developer mode (`localStorage.setItem('jasper.devMode', '1')`) and open Orb mode with `?voice-demo=speaking` (Jasper only) or `?voice-demo=conversation` (you talk, Jasper answers, you cut in). The demo plays a speech-shaped loudness pattern; it makes no sound and uses no microphone.

Under prefers-reduced-motion, including the legacy `addListener` and static media-query variants, blinks, glances, drift, rotation, fibre flow and every voice reaction above stop. The corona holds a steady glow while Jasper speaks; only the slow state changes of pupil, glow and tint remain.

The Simplified visuals (2D) preference, the no-WebGL path, the dashboard hero (`JarvisOrb`) and the dashboard voice bar use `RealisticEyeCSS` (in `components/JarvisOrb.tsx`). It draws the same look with CSS only and scales from 48 px to full screen via container query units: a black disc (so it also reads on the light dashboard), cyan bands as radial-gradient rings segmented by conic-gradient masks with a cyan drop-shadow glow, two orange arcs as one masked radial band, an iris of mixed-period repeating-conic-gradient fibres over blue radial gradients, a masked orange corona, and a black pupil. Bands and arcs rotate with CSS animations, the iris group translates for gaze (random glances and pointer following) and scales to a slit for blinks. While Jasper speaks, the whole eye and its corona scale with the voice level; it has none of the other voice reactions. All of it stops under reduced motion.

## Files
- `components/JasperEye3D.tsx`: React wrapper and three.js scene (one full-frame shader quad, composer + bloom).
- `components/ProfessionalJasperEye.tsx`: shared eye shader (`JASPER_EYE_GLSL`) and a dependency-free single-quad WebGL eye (Presence and fallback).
- `components/eyeBehavior.ts`: `EyeBehavior` and its loudness envelope. No React or WebGL, so `npm run test:eye-behavior` drives it with a scripted clock.
- `utils/voiceMeter.ts`, `utils/eyeSignals.ts`: the shared loudness meter and the microphone/interruption signals.
- `utils/syntheticSpeech.ts`, `hooks/useVoiceDemo.ts`: the `?voice-demo` patterns.
- `components/JarvisOrb.tsx`: `RealisticEyeCSS` and the dashboard eye button.
- `components/FloatingEyeOverlay.tsx`: desktop overlay. It falls back from 3D to the WebGL eye and then to the CSS eye.
- `@types/three@0.184.1`: pinned development types for the runtime and postprocessing modules; no hand-written ambient declarations.
- `components/VoiceFirstOrbMode.tsx`: consumer and compatibility handling. Orb mode uses the `jx jx-scheme-dark` design tokens: a frosted header, a collapsible frosted activity card, one round mic button, a single hint line and a hands-free switch.
- `utils/orbModePreference.ts`: remembered Orb/dashboard selection, with explicit URL overrides taking precedence even when storage is unavailable.
- `docs/design/jasper-eye-reference.png`: earlier design reference; the current look follows the user's cyber-eye reference video.

Three.js 0.184.0 is an explicit runtime dependency in the lockfile. The consumer has the same audio/activity/processing/visual props as the old eye. The optional `blinkSignal` and `error` props are additive. The preference key is `jasper.orbMode`; it stores only the view selection.

## Resource lifetime
The renderer disposes geometry, materials, bloom render targets, composer buffers, observers, animation frames, and input listeners on unmount. Partial initialization and lost graphics context also release allocated resources. Layout adapts to the canvas, caps pixel count, and avoids rasterizing off-screen canvases. Quiet rendering (including an armed but silent wake listener, after audio/processing energy settles) and reduced-motion rendering are capped at 30 redraws per second; reduced motion also reduces ambient movement and responds to preference changes during the session. Each cleanup continues independently if another resource throws.

## Validation and release boundary
Run `npm run test:orb-mode`, `npm run test:eye-behavior`, typecheck, build, and `npm run test:eye-ui`. Browser tests use synthetic state without starting voice or accessing the local agent. Real speech/audio reactivity and the installed desktop runtime remain acceptance checks for the separately approved release. Old standalone tester/backup files are preserved in the original checkout and are not needed by the application.


## September 7 review remediation

Reviewed original HEAD: `3d8b9923d1ea379356d315429254f700e9e8ddf9`; initial work stays on that base until the final PR79 dependency is merged. The scope is view persistence, rendering lifetime, graphics preferences and isolated browser tests. Camera, microphone, vision consent and provider/server actions are unchanged. The stopping point is a local validated commit and exact-SHA review queue entry; no public release is implied.

Leaving Orb through Settings, Alerts, supported voice/tool routes, or setup routes now saves the dashboard view through the same setter as Exit. This deliberately retains the existing model-driven SET_ORB_MODE preference behavior: voice/tool requests can select the next launch view. This is only a view preference and cannot grant device/provider access. An explicit URL selection continues to override saved state.

The ordinary Orb toolbar offers **Simplified visuals** without developer mode. It remembers `jasper.simplifiedOrb` as `0`/`1` and switches only the graphics renderer; denied storage still permits a session-only switch. Existing automatic 2D fallback on renderer failure remains. The optional pinned Three bloom material is guarded: if unavailable, the scene renders without bloom, with a visible reduced-effects message. Cleanup still disposes all other resources even if a pass or geometry throws.

Vite explicitly prebundles Three and the three imported postprocessing entrypoints to avoid first-entry dependency discovery during a cold development session. Matching-minor Three types replace permissive local declarations. The dependency adds seven development-only packages (types and their transitive dependencies); the pinned Three runtime version stays unchanged. The full Three package remains in native packaged node_modules as before: signed-artifact size delta is an acceptance check, not a claimed optimization.

The current committed browser runner requests software graphics explicitly and uses synthetic audio state. Earlier ignored-runner evidence did not establish the graphics backend and should not be read as a software-renderer result. All non-fixture network traffic and camera/microphone/screen APIs are blocked. A controlled animation clock tests redraw scheduling; an explicit media-query change event under that clock verifies the registered preference listener. This is not a measurement of battery, thermal behavior, real microphone reactivity, lowest-spec Mac performance or signed-install rendering. Those remain device/release acceptance checks.


## Second-review remediation and reproducible checks

`npm run test:eye-ui` now owns a Vite fixture server and temporary cache, loads
neither project configuration nor `.env` files, and starts a disposable Chromium
profile with test-only `--use-gl=angle --use-angle=swiftshader
--enable-unsafe-swiftshader`. Service workers are blocked so network/device
mocks remain authoritative. These flags do not change the desktop app or any
user browser settings. Node 22 and the installed Playwright Chromium are needed;
CI already installs both. The existing Presence CI job calls this command as
its own step. Eye cases are removed from `test:presence-e2e` to avoid running
graphics assertions twice under different browser configurations. No hosted
Linux CI execution has been observed for this candidate.

When graphics fails automatically, **Simplified visuals** reports pressed/2D,
is disabled, and is described by a visible recovery message. Exit and reopen
Orb to retry 3D. Automatic fallback does not overwrite the user's saved graphics
preference. A developer override also reports 2D and disables the control.

An unattached bloom pass is disposed immediately and receives no subsequent
resizes. Composer construction owns its supplied target from allocation until
successful adoption; render-pass cleanup also survives failed attachment.
Modern and legacy reduced-motion listeners are released through their matching
API; with neither listener API available, the initial preference still applies.
Changing an inline unavailable callback no longer recreates the renderer.

Controlled redraw counts verify scheduling with real `VoiceFirstOrbMode` props
and a synthetic armed listener. Browser checks also cover failed WebGL context
creation, context loss, partial composer construction, repeated teardown,
optional bloom, callback changes and ordinary view preferences. They do not
prove physical GPU compatibility, visual fidelity, accessibility with a native
screen reader, real microphone response, battery/thermal behavior or signed
package rendering. The reference screenshot remains manual evidence, not a
pixel-comparison baseline. Model/tool-driven Orb preference persistence remains
an explicit behavior accepted for integration, not a device permission.

The committed runner also exposed StrictMode effect replay reusing a released
canvas. Each effect now allocates a fresh canvas within the React-owned host and
removes only that canvas at teardown, so delayed loss events from the old context
cannot force the new renderer into fallback. Both replay and the full-app toggle
pass in the isolated browser suite.
