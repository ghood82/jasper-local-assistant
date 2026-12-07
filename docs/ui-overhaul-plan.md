# Jasper UI Overhaul Plan — "Jarvis feel, everyday-simple"

Status: Historical design plan; initial implementation is on `main` in commit `62a94ff` (PR #70).
Scope: Original 10-item UI analysis (2026-06-12).
Original branch: `claude/stoic-keller-nit63n`.

The sections below retain the original design and acceptance criteria; they are not a current completion checklist. Setup, notification/caption, and floating-display follow-ups are tracked in PRs #66, #68, and #79. Their local completion candidates, the restored eye/Orb preference, and actual validation are recorded in `docs/dev/features/`. A merged source change does not establish acceptance of every design criterion or prove the running app uses that code.

## North star

Two goals that must never trade against each other:

1. **High-tech Jarvis feel** — cinematic orb, glowing cyan HUD accents, smooth
   purposeful motion, an assistant that visibly *reacts* to you.
2. **Everyday-simple** — a brand-new user goes from download to first
   conversation in under 3 minutes, never sees a developer term they didn't
   ask for, and never hits a dead end without a button that fixes it.

Design principles applied throughout:

- **One spotlight**: the orb is the hero on every primary surface. Everything
  else supports it.
- **Plain words, glowing chrome**: the *style* is sci-fi; the *copy* is plain
  English. "Connect AI" not "Model Access". "Hands-free" not "Arm wake".
- **Progressive disclosure**: Ollama base URLs, model IDs, debug flags, and
  diagnostics exist — behind an "Advanced" fold, never on the default path.
- **Every error is a doorway**: error states always include the next action as
  a button, phrased in Jasper's voice ("I need a brain before I can listen —
  connect one here.").

---

## Phase 0 — Design tokens foundation (enables items 4, 7, 8)

Do this first; later phases consume these tokens.

### 0.1 Semantic color system — `tailwind.config.js`

Extend the theme with a small semantic palette built around the existing
cyan HUD identity (keeps the Jarvis look, kills the 6-color button chaos):

| Token | Value | Use |
|---|---|---|
| `jasper.primary` | cyan-400 `#22d3ee` | Primary actions, active states, orb accents |
| `jasper.primary-deep` | cyan-600 `#0891b2` | Hover/pressed |
| `jasper.success` | emerald-400 | Ready / connected / healthy |
| `jasper.warning` | amber-300 | Needs attention / pending |
| `jasper.danger` | red-400 | Errors, kill switch, destructive |
| `jasper.surface` / `surface-raised` | slate-950 / slate-900/80 | Card backgrounds |
| `jasper.line` | cyan-200/15 | Hairline borders (HUD feel) |
| `jasper.text` / `text-dim` | slate-100 / slate-400 | Body / secondary text — `text-dim` replaces all sub-4.5:1 combos like `text-white/38` |

### 0.2 Shared control primitives — new `components/ui/` directory

Small, dependency-free primitives so 450+ ad-hoc buttons converge:

- `components/ui/Button.tsx` — variants `primary | ghost | success | danger`,
  sizes `sm | md`. Bakes in `rounded-md`, the focus ring (0.3), and a subtle
  cyan glow on `primary` (Jarvis feel via `shadow-[0_0_12px]` token, defined
  once).
- `components/ui/Card.tsx` — `rounded-lg border border-jasper-line
  bg-jasper-surface-raised p-4`, optional `glow` prop for hero cards.
- `components/ui/Badge.tsx` — status chip: `ready | attention | off | error`,
  used by wizard steps, connector states, nav badges.
- `components/ui/Tooltip.tsx` — lightweight title-on-hover/focus wrapper for
  the "What's this?" copy (item 5 / setup jargon).

### 0.3 Global focus style — `index.css`

One rule, applied everywhere:

```css
:where(button, [role="button"], a, input, select, textarea, [tabindex]):focus-visible {
  outline: 2px solid #22d3ee;
  outline-offset: 2px;
  border-radius: 6px;
}
```

Cyan focus ring = accessibility fix that *adds* to the HUD aesthetic.

**Acceptance:** Tab through Overview, Settings, and the wizard — every
interactive element shows the cyan ring; no contrast pair below 4.5:1 in the
shell chrome.

---

## Phase 1 — Onboarding: download → talking in under 3 minutes (items 1, 2, 3)

### 1.1 Welcome step + provider choice — `components/FirstRunSetupWizard.tsx`

Restructure the wizard from a 6-item checklist into **Welcome → 3 required
steps → "You're live" → optional extras**:

- **New Step 0 "Welcome"**: full-bleed dark panel with the live orb (sleeping
  state) front and center. Copy: *"I'm Jasper. I need one AI brain to get
  started — pick whichever you already use."* Two big cards: **OpenAI** and
  **Google Gemini**, each with a one-line plain-English description and a
  **"Get a free key →"** button (`https://platform.openai.com/api-keys`,
  `https://aistudio.google.com/apikey`) opening in the browser. Third quiet
  link: "I'll use something else (advanced)".
- Choosing a provider pre-selects it in the key step (today's "OpenAI
  runtime"/"Google runtime" buttons at `FirstRunSetupWizard.tsx:250-271`
  become invisible plumbing).
- **Required path collapses to 3 steps**: ① Local helper (auto-checks with
  retry/backoff instead of a manual "Refresh" button), ② Connect AI (paste
  key, inline validation, "Get a key" link repeated next to the field),
  ③ Mic check (single "Let me hear you" button that requests mic permission
  with a pre-prompt explainer, then plays a short orb listening animation).
- **"You're live" screen**: orb wakes (listening state), copy *"Say 'Hey
  Jasper' or tap the orb."* Button: **Start talking**. Below it, a quiet
  "Optional extras" list (Gmail, Calendar, camera/screen, safety settings)
  that maps to today's steps 4-6 — each marked **Optional**, each completable
  later from Settings.
- Safety defaults (today's step 6) are **applied automatically** (safe
  terminal mode on) with a one-line notice, instead of being a required
  manual step. "Mark setup complete" gating (`FirstRunSetupWizard.tsx:399`)
  reduces to: helper up + key saved.

### 1.2 De-jargon the provider panel — `components/AiProviderSetupPanel.tsx`

- Rename surface: "Model Access" → **"Connect AI"** (here, in `App.tsx`
  references, and wizard labels).
- Each provider row (`:86-110`) gains `signupUrl` + a **"Get your key"**
  button; the key format hint becomes friendly: *"Starts with sk-… — paste
  the whole thing."*
- Wrap the entire "Local LLM And OpenAI-Compatible Routing" block, Base URL
  field, presets, and Text/Image/Realtime model selectors (`:359-424`) in a
  collapsed `<details>` titled **"Advanced — local models (Ollama, LM Studio,
  custom)"**. Default collapsed; remembers open state in localStorage.
- Replace the storage paragraph (`:309-312`) with one sentence: *"Your key is
  stored only on this Mac and never shared."* Move the long version into the
  Advanced fold.
- Add `Tooltip` copy to remaining technical labels (Voice ID → "The voice
  Jasper speaks with", etc.).

### 1.3 Errors become doorways — `App.tsx`

- Replace the `"Init Failed: Gemini is not set up…"` family (`App.tsx:~4703`,
  `~5361`, `~5739`) with a single `missingProviderNotice()` helper: *"I need
  an AI brain before I can listen."* + **[Connect AI]** button that opens the
  panel directly, + "Get a key" link. Same Jasper-voice treatment for the
  local-helper-down message (`App.tsx:4031-4045`): *"My local helper isn't
  responding — quitting and reopening Jasper usually fixes this."* with a
  **[Retry]** button.
- Pre-flight check: if the user taps the orb/mic with no key saved, open the
  Connect AI panel immediately instead of attempting init and logging a
  failure.
- Gmail-not-configured error becomes: *"Gmail isn't available in this build
  yet — the app owner needs to enable it. Everything else works without it."*

**Acceptance:** Fresh profile (cleared localStorage), no env vars: launch →
welcome → paste key → mic check → talking, with zero developer terms shown
and zero dead-end errors. With no key, tapping the orb opens Connect AI.

---

## Phase 2 — Plain-English navigation + full keyboard access (items 4, 5)

### 2.1 Rename nav and views — `JasperDashboardShell.tsx:109-177`

`NAV_GROUPS` and `VIEW_META` updates (IDs unchanged — no routing churn):

| Current | New | Notes |
|---|---|---|
| group "Change Jasper" | **Personalize** | |
| group "Safety And Spend" | **Trust & Costs** | |
| group "Power User" | **Troubleshooting** | "Activity" stays here; it's the support tool |
| view "Runtime" | **Health** | subtitle: "Is everything running? Check and restart here." |
| view "Brain" subtitle | "Choose which AI thinks for Jasper" | drop "local LLMs, reasoning routes" from default subtitle |
| view "Tools" subtitle | "What Jasper is allowed to do on this Mac" | |
| view "Trust" subtitle | "Approvals, privacy, and the kill switch" | |

- Add a `description` field per nav item, rendered as `Tooltip`/`title` on
  sidebar hover and as the one-line context paragraph at the top of each
  capability view (breadcrumb-style header: `Personalize / Talk`).
- Keep `viewSearchTerms` (`:179-202`) — append old names ("runtime",
  "power user", "model access") so command-palette muscle memory still works.

### 2.2 Keyboard & semantics sweep

- `JarvisOrb.tsx:122-128`: render root as `<button type="button">` with
  `aria-pressed={isActive}`; keep all inner layers. Remove `role="button"`.
  Wire `onClick`/`onKeyDown` from the existing wrapper in `App.tsx` /
  `JasperDashboardShell.tsx:?` (orb primary action prop already exists:
  `onOrbPrimaryAction`).
- Replace ad-hoc `<div onClick>` controls in `JasperDashboardShell.tsx`,
  `VoiceFirstOrbMode.tsx`, and `FloatingHudLayer.tsx` with `ui/Button`.
  Phase 0's global focus rule covers the rest automatically.
- Toggles (mute, wake, kill switch) get `aria-pressed`; panels get
  `aria-expanded` on their collapse buttons.
- `FloatingHudLayer.tsx:313-427`: add keyboard support — focusable widget,
  arrow keys nudge position, `Esc` minimizes. (Pointer drag stays.)

**Acceptance:** Complete a full session (wake Jasper, open 3 views, toggle
mute, dismiss HUD) using only the keyboard. Screen reader announces orb state
changes via the existing `aria` strings in `activityPalettes`.

---

## Phase 3 — Overview declutter + mobile dock fix (item 6)

### 3.1 Orb-centric Overview — `JasperDashboardShell.tsx:479-582`

Restructure `renderOverview` into a clear hierarchy:

- **Hero band** (top, full width): large orb (~1.4× scale wrapper), greeting
  ("Good evening, Alex"), one-line status (*"Listening for 'Hey Jasper' ·
  OpenAI connected"*), and a single primary CTA — **Talk to Jasper** (or
  **Finish setup** when incomplete, replacing the weak header Setup button as
  the main path).
- **Three glance cards** below: **Up Next** (next 2 events), **Priority
  Work** (top 3 tasks), **System** (provider + helper + mic in one compact
  `Badge` row — replaces the current 6 separate stat cards).
- **Recent Activity** collapses to a single-line ticker (latest log entry,
  HUD-styled monospace) that expands on click and links to the Activity view.

Net: 9 competing cards → 1 hero + 3 cards + 1 ticker.

### 3.2 Mobile/compact voice dock — `JasperDashboardShell.tsx:796-867`

- Target heights: ≤180px on `<sm`, ≤220px on `sm-lg` (today 292-440px;
  `pb-[440px]` paddings shrink to match).
- `<md`: dock reduces to **mic button + mini orb-state dot + wake toggle +
  expand chevron**. The metadata strip (Profile, Image, Screen age, Camera,
  Call, Recorder, Mic muted, Resetting) hides behind the chevron
  (slide-up sheet).
- Gesture panel moves out of the dock into the Vision capability view.
- Metadata text bumps from `text-xs` to `text-sm` where retained.

**Acceptance:** On a 375×667 viewport, Overview shows hero + at least one
full glance card without scrolling under the dock; main content region is
never shorter than 50% of viewport height.

---

## Phase 4 — Visual system unification (item 7)

Mechanical sweep, after Phases 1-3 so it lands on the new structure:

- Replace per-component tones (blue/green/amber/red/teal/neutral in
  `controlClass`/`statusDotClass` in `JasperDashboardShell.tsx`, plus
  `Widgets.tsx`, `Terminal.tsx`, `CapabilityControlCenter.tsx`) with the
  Phase 0 semantic tokens. Buttons: max 2 variants visible per panel.
- Spacing scale: cards `p-4`, panels `p-5`, dense rows `p-3` — fix the
  drift in `Widgets.tsx:39,114-127` and `Terminal.tsx:21-30`.
- Rounding: cards `rounded-lg`, buttons/inputs `rounded-md`; replace
  arbitrary `rounded-[8px]` in `VoiceFirstOrbMode.tsx:550` area.
- Hoist repeated inline glow shadows (`shadow-[0_0_18px_rgba(...)]` in
  `ProfessionalJasperEye.tsx:222-225`, `VoiceFirstOrbMode.tsx`) into two
  named utilities in `index.css`: `.glow-soft`, `.glow-strong`.
- Typography: `font-hud` (Rajdhani) reserved for headings/status chips,
  `font-mono` for logs/metrics only, default sans for body — document the
  rule at the top of `index.css`.

**Acceptance:** `grep -c 'shadow-\[0_0'` across components drops to ~0;
no raw `bg-blue-600`/`bg-teal-*` action buttons remain in the shell.

---

## Phase 5 — Orb personality: the Jarvis moments (item 8)

All in `components/JarvisOrb.tsx` (+ call sites in `App.tsx` /
`VoiceFirstOrbMode.tsx`). The orb's architecture (palette record + keyframes)
extends cleanly:

### 5.1 New micro-states

Extend `JarvisOrbActivity` and `activityPalettes`:

- **`error`**: brief red/rose palette, halo does a double-pulse then decays
  back to previous state after ~1.6s. Replaces nothing — triggered by the
  Phase 1 error helper so failures are *seen* on the orb, not just logged.
- **`confused`** ("didn't catch that"): current palette desaturated, the
  `82%` ring oscillates ±20° (`jasper-orb-confused-ring`) instead of
  spinning; bars drop to half height. Triggered on empty/failed transcription.
- **Wake spike**: not a state — a one-shot `jasper-orb-wake-pop` animation
  (scale 1 → 1.12 → 1 over 350ms with a bright halo flash) fired when the
  wake word lands, before `listening` engages. Implemented as a transient
  class toggled via a `wakePulse` prop/key.

### 5.2 Smooth transitions

- Today palettes snap because Tailwind gradient classes swap. Fix: render
  **two stacked shell gradient layers** and cross-fade opacity over 400ms on
  activity change (track `prevActivity` in state). Halo/ring colors get
  `transition-colors duration-500`.
- Bar heights already transition (`duration-75`); raise to `duration-150`
  with `ease-out` for a more fluid, less twitchy feel at low audio levels.
- All new animations join the existing `jasper-orb-animated` class so
  `prefers-reduced-motion` (`:162-167`) keeps disabling everything.

### 5.3 Idle life

- In `sleeping`, add a slow "breath drift": every ~8s one random bar group
  swells slightly (CSS `animation-delay` stagger, no JS timer). Cheap, makes
  the orb feel alive on the Overview hero even when nothing is happening.

**Acceptance:** Manual demo via existing `?voice-demo=` flag extended with
`error|confused|wake` values (debug-gated per Phase 6). State changes never
snap; reduced-motion users see static palette swaps only.

---

## Phase 6 — Discoverability + de-clutter (items 9, 10)

### 6.1 Voice-mode first-visit coach — `VoiceFirstOrbMode.tsx`

- One-time hint (localStorage flag `jasper.voiceHintSeen`): a HUD-styled
  caption fading in under the orb — *"Tap the orb to talk — or say 'Hey
  Jasper' anytime."* Auto-dismisses after 6s or on first interaction.
- Wake button (`:768-771`) becomes an explicit toggle: armed = filled cyan
  with pulsing dot + label **"Hands-free: ON"**; disarmed = ghost +
  **"Hands-free: OFF"**. `aria-pressed` wired (Phase 2 pattern).
- Collapsed activity panel (`:712-738`) shows a vertical "Activity · 3"
  label with the unread count instead of a bare 9px `<` strip; expands with
  a 200ms slide.

### 6.2 Debug surface cleanup

- Query flags (`?legacy-orb`, `?professional-orb`, `?voice-demo` —
  `VoiceFirstOrbMode.tsx:142-149`) only honored when
  `localStorage['jasper.devMode']==='1'`; toggle lives in Personalize →
  Advanced ("Developer mode") and is listed there with one-line docs.
- `Terminal.tsx:29` hardcoded `v42.1` → read from `package.json` version via
  a Vite define, and move it into the Advanced/diagnostics view footer.
- `Terminal.tsx`: add a source filter chip row (All / System / Jasper / You /
  Tools) using `ui/Badge` — colors already exist at `:15-18`.
- Rename the `trillion:mic-toggle` custom event (`VoiceFirstOrbMode.tsx:177`)
  to `jasper:mic-toggle` (alias-dispatch both for one release; grep call
  sites in `App.tsx`).
- FloatingHudLayer "R" refresh button (`:343-346`) folds into the widget's
  overflow menu.

**Acceptance:** No version strings, query-flag effects, or "trillion"
references reachable without dev mode; first-run voice mode shows the hint
exactly once.

---

## Sequencing & estimates

| Phase | Items | Est. | Depends on |
|---|---|---|---|
| 0 Tokens + primitives | 4, 7 (foundation) | 0.5 day | — |
| 1 Onboarding | 1, 2, 3 | 1-1.5 days | 0 |
| 2 Naming + keyboard | 4, 5 | 1 day | 0 |
| 3 Overview + dock | 6 | 1 day | 0, 2 |
| 4 Visual sweep | 7 | 0.5-1 day | 0-3 |
| 5 Orb personality | 8 | 1 day | 0 (parallel-safe with 1-4) |
| 6 Discoverability + cleanup | 9, 10 | 0.5 day | 2 |

Total: roughly 5.5-7 focused days. Each phase ships independently and is
demoable; recommended PR-per-phase on top of this branch.

## Verification per phase

- **Smoke**: existing scripts (`scripts/dashboard-routing-smoke.mjs`, wake
  regression checklist in `docs/wake-regression-checklist.md`) after Phases
  2-3; extend routing smoke with renamed labels.
- **First-run**: cleared-state walkthrough (no keys, no localStorage) after
  Phase 1 — must reach "You're live" with one key paste.
- **Keyboard**: tab-only session after Phase 2.
- **Mobile**: 375px and 768px viewport checks after Phase 3.
- **Motion**: `prefers-reduced-motion` spot-check after Phase 5.

## Risks / notes

- `App.tsx` is 6,370 lines; Phase 1 and 3 touch it. Keep changes surgical
  (new helpers + targeted edits), defer any file split — out of scope here.
- Renames (Phase 2) must not change `DashboardViewId` values or localStorage
  keys — labels only — to avoid breaking saved state and smoke scripts.
- Wizard restructure must preserve the existing localStorage completion flag
  semantics so current users aren't re-onboarded; only *new* (flag-absent)
  users see the Welcome step.
- Gmail/OAuth copy fix is copy-only; actual owner-side OAuth provisioning is
  tracked separately in `docs/compliance/jasper-alpha-google-oauth-production.md`.
