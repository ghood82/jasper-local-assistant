# Jasper

Jasper is a local-first AI assistant dashboard for Mac-focused personal
automation. It combines a React/Vite browser UI, live voice providers, and a
Node local agent that performs privileged actions only from `127.0.0.1`.

Jasper began as an accessibility-focused tool: a way to reduce the friction of
using a computer by making voice, context, memory, and local actions easier to
coordinate. It is an experimental developer project, not a certified assistive
technology or medical device.

Jasper is published under the Apache License 2.0. The public source lives at
<https://github.com/ghood82/jasper-local-assistant>. The npm package remains
marked `private` to prevent accidental package publication.

## What Is In This Repo

- React/Vite dashboard for voice, visual context, memory, workflows, and local
  control panels.
- Node local agent on `http://127.0.0.1:8787` for Mac integrations, memory,
  documents, generated-app workflows, provider calls, and connector status.
- Voice support for Gemini Live, OpenAI Realtime, and optional ElevenLabs
  routes.
- Local-first data storage under `~/Documents/JASPER` by default, or an
  explicitly configured vault/root.
- Security gates for localhost origin checks, provider key handling, rate caps,
  action controls, kill switch behavior, and secret redaction.

## Highlights

- **Voice-first Mac control.** Say "turn it down", "put Safari on the left",
  "skip this song", "type running late", or "lock my Mac". Jasper runs about 40
  typed Mac commands. Sleep, restart, shut down, log out, and emptying the
  Trash always ask first.
- **Any AI, per component.** Settings > AI Models lets you choose Claude,
  OpenAI, Gemini, OpenRouter, Groq, Ollama, LM Studio, or any OpenAI-compatible
  endpoint separately for quick answers, vision, meeting notes, the call
  helper, and memory.
- **⌘J command bar.** Press ⌘J (or `/`) anywhere to ask Jasper or run a Mac
  command instantly. It works in orb mode too.

New here? Start with `docs/CODEBASE_MAP.md`.

## Install The Beta App

Beta testers can install Jasper without building it:

1. Open the [latest release](https://github.com/ghood82/jasper-local-assistant/releases)
   and download the `.dmg`. The beta runs on Macs with Apple silicon (M1 and
   later).
2. Open the `.dmg` and drag **Jasper Alpha** into **Applications**.
3. Open Jasper from Applications. The beta is not signed by Apple, so macOS
   says it can't verify Jasper and won't open it. Click **Done**.
4. Open **System Settings → Privacy & Security**, scroll down to the message
   about Jasper Alpha, and click **Open Anyway**. Confirm with your password.
   You only need to do this once per version.
5. Jasper's setup asks for your AI provider key and walks you through the
   macOS permissions it needs.

**Updates:** Jasper checks this repository once a day and from
**Jasper Alpha → Check for Updates…**. When a new version is out it shows
what changed and a **Download** button. Open the downloaded `.dmg`, drag
Jasper into Applications, choose **Replace**, then repeat step 4. Your
settings and memory stay on your Mac.

## Quick Start

To run Jasper from source instead:

Prerequisites:

- Node.js 20 or newer.
- macOS for local Mac integrations.
- At least one provider key for the model or voice route you want to use.

Run Jasper locally:

```bash
npm install
cp .env.example .env.local
npm run dev
```

Then open the Vite URL shown in the terminal, usually
`http://127.0.0.1:3000/`.

`npm run dev` starts both the browser app and the Jasper local agent. Use
`npm run dev:vite` only when you intentionally want the browser app without
local-agent features.

## Habit Coach

Open **Tasks → Habit Coach** and select **Learn routines on this device**. Opening Calendar, adding a todo, and completing a todo in the dashboard are the three supported signals. Jasper counts each activity once per local day. After at least three days at similar hours, a high-confidence routine appears in the review queue. Approve the proposed reminder, checklist, or schedule suggestion to enable it.

On a Mac with proactive watch enabled, Jasper can show one Habit Coach banner per day during the routine’s usual hour. Ask Jasper to turn on proactive watch if you want background notices. An approved rule skips its nudge if you already did the activity that day. Give feedback in Tasks, pause an individual habit, or use quiet mode to silence all habit notices. Ignored and dismissed suggestions lower confidence and delay the next nudge.

The local helper saves activity codes and coarse times, rule choices, and feedback under its runtime directory. The settings offer 7, 30, or 90 days of history. Approved rules survive history expiry. Habit Coach has no external sync transport. Its banners use macOS notifications and its review history stays in Jasper.

For development, run `npm run dev`. The dashboard calendar and todo callbacks in `App.tsx` are the initial adapters. To replace one with another local integration, map a successful user interaction to the corresponding `recordHabitSignal` code. Keep titles, identifiers, and content out of that interface. The detector in `server/proactive/habitCoach.mjs` accepts an injectable clock and local store path. Run `npm run test:proactive-watch` to exercise several days in a temporary profile, or `npx playwright test tests/e2e/habit-coach.spec.ts` for the dashboard flow.

## Configuration

The normal setup path is Settings > Model Access in the app. Developers can also
copy `.env.example` to `.env.local` and set keys there.

Never commit real provider keys, OAuth secrets, local memory exports, runtime
logs, generated apps, release archives, or personal machine state.

Common settings:

```bash
JASPER_AI_PROVIDER=gemini
JASPER_DEFAULT_VOICE_PROVIDER=gemini-live-31
GEMINI_API_KEY=
OPENAI_API_KEY=
ELEVENLABS_API_KEY=
JASPER_KILL_SWITCH=false
```

Optional integrations include Google OAuth, Wave MCP/API, Mapbox, Code
Sentinel, Obsidian-backed storage, and local Wave desktop launch support. See
`.env.example` and the docs under `docs/` for the current knobs.

## Security Model

The browser UI should not hold raw privileged secrets in production builds. The
local agent is the privileged boundary:

- It binds to `127.0.0.1`.
- It checks a localhost origin allowlist.
- It applies action-level controls before local-agent tool calls.
- It redacts secrets from diagnostics and logs.
- It supports `JASPER_KILL_SWITCH=true` as an emergency stop.

Check local posture while the agent is running:

```bash
curl http://127.0.0.1:8787/security/status
npm run test:security
```

Report sensitive issues using the process in `SECURITY.md`.

## Public Fork Guidance

If you fork Jasper or make a derivative public build, start here:

- `docs/how-to-create-your-own-jasper.md`
- `docs/create-your-own-jasper-agent-prompt.md`
- `docs/building-your-own-jarvis-complete-guide.md`
- `docs/PUBLIC_REPO_READINESS.md`

To take the current source to an invited free beta, follow
`docs/free-beta-runbook.md`.

At minimum, replace personal defaults in `constants.ts`,
`knowledge/jasperSelfKnowledge.ts`, `utils/wakePhrases.js`, `App.tsx`, and
`server/localAgent.mjs` before distributing a build.

## Useful Commands

```bash
npm run dev
npm run agent
npm run typecheck
npm run test:security
npm run build
npm run verify
```

`npm run verify` is the broad local regression gate and may take longer than the
narrow checks above.

Desktop source launch uses `npm run desktop`, which builds before opening
Electron. Run `npm run test:desktop-e2e` for the isolated Electron shell tests;
this entry point also builds first. A direct `electron .` or Playwright Electron
spec invocation requires `npm run build` after the latest source edit or commit.
Static desktop and packaged launches deliberately fail closed on stale assets.
Vite development-server mode supports UI hot reload. Restart the desktop after edits before a helper restart so both processes use a fresh matching source snapshot. Packaged apps refuse development-server URLs.

UI builds and packaging require Git, a full readable checkout with a committed
HEAD, and a diff within the identity check's 32 MiB/10-second Git command limits.
Untracked inputs are limited to 16 MiB per file and 64 MiB total, streamed in bounded chunks; build from the repository root.
Git-less source archives support the standalone helper with unavailable build
identity; they do not produce a distributable UI build. Source digests detect
same-machine staleness and may vary with Git configuration across machines.

## Local Agent Security Notes

Use Settings > Admin Controls to review or change higher-risk local
capabilities such as terminal actions, Jasper self-repair, visual/background
capture, external writes, and provider-data actions.

Use Settings > Uninstall & Data to review Jasper-owned local state and archive
or reset selected data groups before uninstalling or handing off a Mac.

## Mobile PWA

The browser app is installable as a lightweight PWA shell. For a phone or
external device, serve Jasper over HTTPS through a trusted tunnel or reverse
proxy before installing it. Mobile microphone access and Add to Home Screen both
require HTTPS.

## Home Intercom

Home Intercom lets a paired phone send a short message to Jasper while away from
home. Jasper speaks the message through the Mac, listens for one spoken reply,
and returns that reply as private audio on the phone.

Keep the normal Jasper browser UI open with microphone permission, then start the
remote endpoint:

```bash
npm run home-intercom:remote
npm run home-intercom:status
npm run home-intercom:stop
```

The launcher requires an authenticated `ngrok` installation. The public page is
protected by Google sign-in plus a rotating six-digit Jasper pairing code. Only
the dedicated Home Intercom gateway on `127.0.0.1:8791` is tunneled; the Jasper
local agent on `127.0.0.1:8787` remains private. Messages and reply audio stay in
process memory, expire automatically, and are not added to Jasper memory.

## License

Apache License 2.0. See `LICENSE`.

`vendor/barehands` is a third-party helper by Jared Rhodenizer under
CC BY-NC-SA 4.0 (noncommercial). See `vendor/barehands/NOTICE`. Packaged builds
leave it out unless Barehands evaluation is turned on.
