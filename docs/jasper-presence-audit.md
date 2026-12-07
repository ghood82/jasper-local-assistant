# Jasper Presence implementation audit

Date: 2026-07-22
Branch: `codex/jasper-ui-overhaul-v2`

Status update (2026-09-05): historical July audit. Presence source was merged in `38703c9`; the scores, bundle measurements and findings below describe that audit snapshot, not a current release assessment. The archived July provider and Electron wake passes are recorded in `openai-realtime-audio-gate.md`. They do not prove acceptance of the September completion candidates. Current-candidate hardware permissions, VoiceOver, active-session fallback and runtime acceptance remain unverified.

## Health score

| Dimension | Score | Evidence |
|---|---:|---|
| Accessibility | 3/4 | Semantic landmarks, one `h1`, skip link, labelled navigation, focus trapping/restoration, inert modal backgrounds, 44 px primary controls, reduced-motion support, and keyboard search are implemented. Browser coverage includes setup focus and 200% zoom. VoiceOver and measured contrast remain release gates. |
| Performance | 3/4 | Initial production JavaScript is 347.55 KB gzip, down from the audited 472 KB baseline. Realtime, the professional eye, orb mode, gestures, and classic HUD are lazy chunks. The Realtime chunk is still 611 KB minified and should be monitored on slower devices. |
| Responsive design | 4/4 | Automated journeys pass at 320, 375, 768, 1280, and 1440 px and at 200% zoom. The command dock remains in layout-safe fixed space with safe-area padding. |
| Theming | 3/4 | Presence has a cohesive charcoal/navy/teal palette and preserves semantic DOM. Some shell colors remain local Tailwind values rather than shared semantic tokens. |
| Anti-patterns | 4/4 | The primary surface removes provider telemetry, diagnostics, duplicate widgets, and oversized controls. The cinematic eye is isolated and purposeful rather than used for navigation or decoration. |
| **Total** | **17/20** | **Good — ready for controlled internal opt-in, not general release.** |

## Findings

### Historical P1 — Live Realtime acceptance requires an eligible API account

- Category: reliability / release evidence
- Impact: deterministic configuration tests prove model, reasoning, safety-header, fallback, and no-silent-fallback behavior, but they cannot prove real account entitlement, time-to-first-audio, interruption success, or alphanumeric capture.
- Recommendation: run the recorded-audio matrix against both `gpt-realtime-2.1` and the explicit `gpt-realtime-2` rollback before enabling Presence by default.

### Historical P1 — Electron and assistive-technology sign-off

- Category: accessibility / platform quality
- Impact: Chrome journeys cover DOM behavior, focus, narrow widths, and zoom, but do not prove Electron permission prompts, macOS VoiceOver announcements, camera ownership, or an active voice session surviving shell fallback.
- Recommendation: run the planned Electron journeys with microphone/camera permissions and VoiceOver before release.

### P2 — Realtime is isolated but remains a large on-demand chunk

- Location: `services/lazyOpenAIRealtimeService.ts`
- Category: performance
- Impact: it no longer affects initial load, but the first OpenAI voice start downloads a 173.69 KB gzip chunk.
- Recommendation: monitor cold-start time-to-first-audio and consider an idle preload only after the usable shell is interactive.

### P2 — Presence styling is not yet a shared token system

- Location: `components/experience/JasperPresenceShell.tsx`
- Category: theming / maintainability
- Impact: the visual system is cohesive, but future surfaces could drift because color and spacing values are local.
- Recommendation: extract semantic Presence tokens after the controlled rollout validates the direction.

### Historical P2 — Dependency advisory snapshot (superseded)

- Category: security
- Original impact: the July audit recorded 11 findings including development dependencies and 10 production-path findings. Those are historical counts.
- Subsequent source change: dependency remediation was merged as PR #78 at `da1fe2e` (Resolve all npm audit findings and refresh dependencies). Use the exact candidate lockfile and its current audit evidence when assessing dependency status; the July count is not a current finding.

## Positive findings

- Classic and Presence share the same runtime owner, view IDs, widget slots, provider IDs, storage keys, and approval controls.
- Returning to classic does not unmount the app-level voice/session state.
- GPT-Realtime-2.1 is the default for native and ElevenLabs-backed OpenAI sessions; wake and transcription modes force Minimal.
- The trusted local helper creates the per-install opaque safety identifier with mode `0600` and never returns or logs it.
- Authentication, quota, network, and permission failures do not silently select Realtime-2.
- Setup no longer equates core configuration with microphone readiness, and its slow-check recovery appears at three and twelve seconds.
- Presence browser journeys and the full repository verification gate pass.

## Release recommendation

Keep `JASPER_UI_SHELL_DEFAULT=classic` for the first checkpoint. Use `?ui=presence` for internal opt-in, then complete live Realtime audio evaluation, Electron/VoiceOver QA, and active-session fallback verification before changing the default.
