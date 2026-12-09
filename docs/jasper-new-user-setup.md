# Jasper New User Setup Guide

Last updated December 9, 2026

This guide is for someone who downloaded Jasper for Mac and wants to get it
running without using Terminal or creating developer accounts.

## Before You Start

You need:

- A Mac with internet access.
- The approved Jasper DMG or zip supplied for your Mac if the
  release owner gives you one.
- A user-owned AI provider connection. Jasper needs either an approved account
  connection or an API key before voice/model-backed features can run.
- Optional accounts for Gmail, Wave, or ElevenLabs if you want those
  features.

You should not need:

- Node.js.
- Terminal.
- Google Cloud setup.
- A downloaded OAuth client secret.
- Help from support that asks you to paste API keys, OAuth tokens, or private
  email content into chat.

## Install Jasper

1. Open the approved Jasper DMG supplied for your Mac. If you were given the zip
   fallback instead, unzip it.
2. Drag `Jasper Alpha.app` to Applications, then open it from Applications.
3. The PKG is an unverified installer candidate, not an approved distribution
   artifact. Its installation and automatic launch require separate native testing.
4. If macOS blocks the app, right-click `Jasper Alpha.app` and choose Open.
5. Choose Open again when macOS asks for confirmation.
6. If macOS still blocks it, open System Settings > Privacy & Security and
   choose Open Anyway for Jasper Alpha.

The app opens Jasper in a native Mac window and starts its local helper on your
Mac. The helper listens only on `127.0.0.1`, which means it is local to your
computer.

On the first successful launch, the first visible window is **Setting up
Jasper**. It checks the bundled app files, prepares Jasper-owned local storage,
starts the local UI, chooses local runtime ports, and verifies the local helper.
After that completes, Jasper opens the dashboard. Future launches still check
the helper and runtime, but skip this startup progress window.

## Does Jasper Run Locally Or In The Cloud?

Jasper Alpha runs locally on your Mac.

Local to your Mac:

- The native Jasper app window.
- The Jasper UI server.
- The Jasper local helper.
- Local memories, logs, setup diagnostics, provider credential references,
  Gmail token files, and uninstall/reset archives.
- Local actions such as Mac app automation, local memory, local docs, and setup
  checks.

Cloud provider calls happen only when you connect and use external services:

- OpenAI, Gemini, ElevenLabs, Codex, Claude, Gmail, Wave, and similar
  services may receive the prompt, audio, image, email metadata, transcript, or
  other context needed for the feature you turned on.
- Jasper should tell you when provider setup is missing, connected, limited, or
  needs attention.
- The alpha app should not include another user's API keys, Gmail tokens, local
  memory, or personal data.

You do not need a Jasper cloud account for the alpha app to open and run local
setup checks. Future Jasper Cloud services may handle licensing, updates,
team/admin policy, diagnostics upload, or account-based provider setup, but
those should be clearly disclosed before use.

## First Launch Checklist

After Jasper opens:

1. Wait for the Setting up Jasper progress window to complete.
2. Open **Connect AI access**. Choose a CLI you already use on this Mac, confirm the login check, and apply it. You can also enter a provider API key.
3. Open **Test voice**. If Jasper selected Mac Voice, start the test and allow microphone and speech access when macOS asks. If on-device speech is unavailable, press **⌘J** to type a question.
4. In **Connect optional services**, connect the services you want or finish setup and return later.
5. If you are testing the release package, open Settings > Clean Install Evidence and download the tester checklist after setup.

If Jasper says the local helper is unavailable, quit Jasper and reopen it. If it
still does not recover, open the Jasper Setup panel and use Create diagnostics.

## Required: Connect AI Access

In **Connect AI access**, choose the account that should answer your questions. Applying a CLI login selects it for all seven model choices, including vision and meeting summaries. You can change individual choices later in **Settings > AI Models**.

- **Claude Code** uses a Claude account already signed in to the CLI.
- **Codex** uses a ChatGPT account signed in to Codex CLI 0.174.0.
- **Gemini CLI** uses an eligible Google Code Assist Standard or Enterprise account signed in to a supported 0.72 release. Personal Google plans that use Antigravity CLI have a different sign-in.
- **API key** lets you connect a provider directly. Jasper stores the key on this Mac using macOS Keychain when available. Cloud streaming voice and picture generation require their own supported provider keys.

With Mac Voice, speech recognition runs on your Mac and the selected provider receives the text needed to answer. Recognition depends on the on-device speech support available for your language.

Settings > Model Access also shows a Provider Access Routes section. That
section explains which route is available for each provider:

- Add API key: supported for API-driven providers such as OpenAI, Gemini, and
  ElevenLabs.
- Local account session: supported for local provider tools such as Codex CLI, Gemini CLI,
  or Claude Code when the user has installed and signed in to that tool outside
  Jasper.
- Connect account: shown as not supported yet when Jasper does not have an
  official, provider-supported account flow.

For this stage, user-owned AI access is mandatory. Jasper should not secretly
ship a developer's provider keys inside the app.

Jasper should not scrape consumer AI browser sessions or automate personal
ChatGPT, Codex, Claude, Gemini, or similar web accounts just to get model
access. If a provider does not offer an official account route, use API-key
setup or leave that route disabled.

Until AI access is connected, Jasper should keep model-backed routines idle and
show setup-needed messages instead of creating failed AI briefing or generation
artifacts.

## Recommended Permissions

Jasper may ask for macOS or browser permissions as you use features.

Only approve permissions for features you want:

| Permission | Needed for | What happens if it is off |
| --- | --- | --- |
| Microphone | Voice input, wake/listening mode, calls | Jasper cannot hear you |
| Speech Recognition | Mac Voice with local System Dictation | Use ⌘J to type a question |
| Camera | Camera vision requests | Jasper cannot inspect the camera view |
| Screen Recording | Screen understanding | Jasper cannot inspect what is on your display |
| Accessibility | Cursor/gesture/desktop control features | Jasper cannot control parts of the Mac UI |
| Automation | Opening or controlling Mac apps | Some local actions will fail |
| Calendar | Reading or writing local Mac calendars | Calendar features stay unavailable |

You can leave risky or advanced permissions off. Jasper should show the feature
as unavailable instead of failing silently.

## Optional: Connect Gmail

Use Gmail only if you want Jasper to read, classify, draft, or stage email
actions.

Jasper's intended commercial Gmail setup uses the Jasper-owned public Google
OAuth app. You should only approve access in Google; you should not create a
Google developer project or paste OAuth configuration.

1. Click Connect Gmail.
2. Sign in with Google in the browser window.
3. Review the permissions Google shows.
4. Approve only if you are comfortable with those permissions.
5. Return to Jasper and refresh connector status.

You should not have to create a Google Cloud project or register redirect URIs.
That is the app owner's job.

Jasper now reports three Gmail setup states:

- `Google app setup needed`: Jasper's app owner has not configured the Gmail
  OAuth app yet. There is nothing for a normal user to register.
- `Approval needed`: Jasper's Gmail connector is ready and Connect Gmail should
  open Google for user approval.
- `Connected`: Jasper has a local Gmail token for this Mac and can run Gmail
  features that you approve.

If Google shows `redirect_uri_mismatch`, `access blocked`, or "app setup is not
ready," the fix belongs to the Jasper app owner. Do not create your own Google
Cloud credentials just to use the app.

You can disconnect Gmail from Jasper on this Mac from the Inbox panel or through
Settings > Uninstall & Data. This removes Jasper's local Gmail token; it does
not delete messages from Gmail.

## Optional: Connect Local Mac Calendar

Jasper can read local calendars from the Mac Calendar app when permission is
granted.

Use plain calendar names such as:

- Personal
- Family
- iCloud
- Work
- Business
- Company

Avoid hardcoding private email addresses into setup instructions or support
tickets. Jasper should discover available calendars locally and let you choose
which ones to use.

## Optional: Connect Voice Extras

Jasper can use different voice paths depending on what is configured:

- Google Live voice requires Gemini access.
- OpenAI Realtime voice requires OpenAI access.
- ElevenLabs voice is optional and needs your ElevenLabs key and voice id.

If you do not connect ElevenLabs, Jasper should fall back to a supported native
voice path instead of blocking setup.

## Optional: Connect Wave, Local Map, And Other Services

These are optional:

- Wave: meeting search, transcript import, and meeting memory.
- Map view: street map for places and landmarks, using MapLibre with OpenFreeMap tiles (no account or key). It falls back to a coordinate display when the map service cannot be reached.
- OB1/Open Brain: optional shared memory or family-calendar workflows.
- HomeKit/Controller: thermostat control through local Mac automation.

Connect only what you actually use. Each connector should show whether it is
connected, limited, disabled, or needs attention.

## Optional: Choose Where Memories Are Stored

Jasper keeps memories as local Markdown and JSON, by default in
`~/Documents/JASPER`. You can change this at any time from the Product
Expansion widget's Memory tab — including pointing it at an existing Obsidian
vault, which Jasper detects automatically. Pick "Adopt" to index notes already
in the folder, "Migrate" to copy your existing Jasper memories over, or
"Fresh" to start empty; the old folder is never deleted. You can also mirror
memories to external memory services (OB1 or MCP memory servers) from the same
tab. Details: `docs/external-memory-setup.md`.

## Test Jasper

Run these checks after setup:

1. Say: "Jasper, what is your status?"
2. Ask a simple question.
3. Try one local action that does not change anything, such as reading today's
   calendar.
4. If you enabled screen access, ask Jasper what is on your screen.
5. If you connected Gmail, ask for a read-only email digest before trying any
   draft or staged action.

Jasper should ask before sending email, writing calendar events, running risky
terminal actions, or changing connected services.

## Admin Controls

Open Settings > Admin Controls to review risky Jasper capabilities:

- Terminal actions.
- Jasper self-repair.
- Visual capture.
- Background capture.
- External writes.
- Provider-backed analysis or generation.

Each group shows whether it is off, asks first, or runs when user-initiated.
Keep the default ask-first settings unless you understand the blast radius. Use
the kill switch for immediate shutdown of non-trust local-agent actions.

## Clean Install Evidence

Release testers can open Settings > Clean Install Evidence to record the clean
install result from inside Jasper. The panel checks local runtime status, can
create a redacted diagnostics bundle, downloads the checklist file, and validates
a returned checklist file before the release engineer uses it for widening
alpha.

## Uninstall And Local Data Reset

Open Settings > Uninstall & Data before deleting Jasper or handing the Mac to
someone else.

The panel shows Jasper-owned local data groups, including saved provider setup,
Gmail OAuth tokens, local memories and records, runtime logs, generated apps,
and optional exports. Select the groups you want to reset, type `RESET JASPER`,
and Jasper moves the selected data into a local offboarding archive. Provider
keys are removed from Jasper's local storage before the archive manifest is
written.

The release gate `npm run test:offboarding` verifies this flow in an isolated
temporary profile. It seeds provider setup, Gmail token files, local records,
runtime state, generated apps, and exports, then confirms Jasper rejects missing
or incorrect reset confirmation, archives selected data, removes provider keys,
and leaves the original seeded files cleared.

After the archive is created, quit Jasper and delete `Jasper Alpha.app` if you
are uninstalling. If you connected external accounts, also revoke Jasper from
the provider account page when you no longer want Jasper approved there.

## Troubleshooting

| Problem | What it means | What to do |
| --- | --- | --- |
| macOS says the app cannot be opened | The alpha is unsigned or unnotarized | Right-click the app, choose Open, then approve in Privacy & Security if needed |
| Local helper unavailable | Jasper's local helper has not started or crashed | Quit Jasper, reopen it, and wait 30 seconds |
| Microphone does not work | Microphone permission is off or another app owns the mic | Allow microphone access in System Settings, then restart Jasper |
| Screen requests fail | Screen Recording permission is off | Enable Screen Recording for Jasper, then restart Jasper |
| Gmail shows redirect mismatch | Jasper's Google OAuth app is not configured correctly | Contact the Jasper team; do not create Google Cloud credentials |
| AI replies fail | No AI provider is connected, quota is exhausted, or provider is down | Connect provider access or check provider billing/quota |
| A risky feature is unavailable | Admin or Trust Center toggle is off | Turn it on only if you understand the risk |

## Support Diagnostics

Open Jasper Setup and click Create diagnostics when support asks for a setup
report. Jasper creates a redacted JSON bundle with local-helper status,
provider readiness, connector setup states, macOS permission states, Trust
Center summary, and repair hints.

The diagnostics bundle is designed not to include API keys, OAuth tokens, Gmail
addresses, email bodies, meeting transcripts, screen contents, or screenshots.
The release gate `npm run test:support-diagnostics` verifies this with fake
provider secrets, a fake Gmail account, and private fixture content before the
alpha package is shared.
Review the file before sending it to support if you have any concern.

## Privacy And Control

Jasper should make these controls visible:

- Connected providers and connectors.
- What each connector can access.
- Whether risky features are on or off.
- A way to revoke local tokens.
- A way to export redacted diagnostics for support.
- A way to uninstall and reset local state.

Do not send support your API keys, OAuth tokens, private email content, meeting
transcripts, or screenshots with private information unless you intentionally
choose to share them.

## Current Alpha Limitation

The current alpha packaging can install and start without Node or Terminal, but
full nontechnical setup still requires product work:

- Account-based provider sign-in where each provider supports it.
- Fuller setup-state repair screens for every optional connector.
- A Jasper-managed Google OAuth app for Gmail.

Until those are finished, the app can be tested by controlled alpha users, but it
is not yet ready for a broad "download and fully set up yourself" launch.
