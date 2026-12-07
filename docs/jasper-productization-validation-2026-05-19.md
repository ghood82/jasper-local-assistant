# Jasper Productization Validation - 2026-05-19

This records the live validation pass run against the local Jasper stack on May 19, 2026.

## Runtime Under Test

- Jasper UI: `http://127.0.0.1:3001/`
- Local agent: `http://127.0.0.1:8787/`
- Validation artifact: `/private/tmp/jasper-productization-validation.json`
- Browser screenshot: `/private/tmp/jasper-camera-permission-ui.png`

## Passed

- Local agent health returned `ok: true`.
- Trust Center returned `score: 100`, `killSwitch: false`, and `connectors: 9`.
- `native_context_status` returned the macOS permission matrix and read-only helper notes.
- `open_quick_panel` opened Jasper at `http://127.0.0.1:3001/`.
- `capture_native_context` captured the frontmost app/window without clipboard content.
- Explicit clipboard handoff worked only when `includeClipboard: true`; the captured text matched `pbpaste`. The validation did not overwrite the user's clipboard.
- `capture_screens` captured one monitor at `720x405`, confirming the current Screen Recording permission path is working.
- Screen Vision Session start/list/stop passed.
- Frontmost-window Vision Session fallback passed and correctly reported display-capture fallback.
- Camera Vision Session state start/stop passed at the local-agent model level.
- Connector checks passed for Wave, OpenAI, Gemini, ElevenLabs, and Local Computer Actions.
- `askEveryTime` policy enforcement blocked an unconfirmed `ob1_capture` before any write.
- OpenAI connector revoke/restore passed: actions failed closed while revoked, then secure defaults were restored.
- Browser QA loaded Jasper with no console errors.
- Full `npm run verify` passed outside the sandbox, including live Wave MCP/API/Desktop tests.

## Current Browser Camera State

- Browser permission query returned `prompt`.
- This means the app reaches the browser permission boundary, but camera grant/deny behavior still requires a real user click in the browser permission prompt.
- The automated pass did not force-grant or force-deny camera permissions because that would not validate the user's real Chrome/Atlas permission state.

## Current macOS Permission State

- Accessibility/frontmost app metadata is currently working.
- Screen Recording capture is currently working.
- The denied-permission paths were not toggled automatically. Changing macOS privacy permissions requires System Settings UI interaction and can interrupt the live Jasper/demo surface.
- If a release requires proof of denied states, run the manual denied checks in `docs/jasper-productization-readiness.md`.

## Signing And Notarization State

- `xcrun notarytool --version` is available: `1.1.0 (39)`.
- Local helper app found: `.jasper-autonomy/helpers/calendar/Jasper Calendar Helper.app`.
- Current helper signing is ad hoc: `Signature=adhoc`, `TeamIdentifier=not set`.
- `security find-identity -v -p codesigning` currently reports `0 valid identities found`.
- `spctl --assess` does not accept the helper in its current ad hoc state.

## Remaining Blockers

- Install a valid Apple `Developer ID Application` certificate in the login keychain before signing/notarizing the helper.
- Package the final native helper app artifact, then sign with hardened runtime and timestamp.
- Submit the signed artifact with `xcrun notarytool`, staple the ticket, and verify with `spctl`.
- Manually click browser camera Allow/Deny once to capture real camera permission behavior.
- Manually toggle macOS Accessibility and Screen Recording denied states only when it is acceptable to interrupt local permissions.
