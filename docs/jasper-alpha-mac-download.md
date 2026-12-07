# Jasper Alpha Mac Download

Last updated: 2026-06-05

This guide is for the controlled alpha direct-download build. It is not a Mac
App Store build.

## What The User Downloads

The controlled-alpha package still creates a zip for smoke testing and fallback
support:

```bash
npm run package:alpha:mac
```

The PKG command prepares an installer candidate. Its synthetic smoke tests do
not prove native pkgbuild, Gatekeeper, install or auto-launch behavior. The PKG
is not a preferred or approved distribution artifact: the current release
evidence and clean-install tester path cover DMG/zip. Before sharing a PKG, add
exact-file checksum acceptance and complete a separate clean-Mac installer test.
The intended flow installs Jasper into Applications and launches startup setup.

```bash
npm run release:alpha:mac:pkg
```

The full release command creates a DMG for the accepted direct-download user
install flow:

```bash
npm run release:alpha:mac:full
```

The zip and DMG contain:

- `Jasper Alpha.app`
- `Jasper Alpha Install Notes.txt`
- `Jasper Alpha Setup Guide.txt`
- `Jasper Alpha Clean Install Checklist.txt`
- `Jasper Alpha Dependency Inventory.json`
- `Jasper Alpha Dependency Notices.txt`

The packaging command also creates artifact identity files next to the zip:

- `Jasper Alpha-darwin-<arch>.manifest.json`
- `Jasper Alpha-darwin-<arch>.sha256`

The DMG command updates the same manifest and creates:

- `Jasper Alpha-darwin-<arch>.dmg`
- `Jasper Alpha-darwin-<arch>.dmg.sha256`

The PKG command updates the same manifest and creates:

- `Jasper Alpha-darwin-<arch>.pkg`
- `Jasper Alpha-darwin-<arch>.pkg.sha256`

The full release gate creates release evidence files next to the zip:

- `Jasper Alpha-darwin-<arch>.evidence.json`
- `Jasper Alpha-darwin-<arch>.evidence.md`

The commercial packet command also creates a hostable static download page and a
single upload-ready site bundle:

- `Jasper Alpha-download-page/index.html`
- `Jasper Alpha-download-page/privacy.html`
- `Jasper Alpha-download-page/terms.html`
- `Jasper Alpha-download-page/gmail-data-use.html`
- `Jasper Alpha-download-page/download-page-manifest.json`
- `Jasper Alpha-download-page/jasper-pwa-icon.svg`
- `Jasper Alpha-direct-download-site/`

The public download page must explain the runtime model before the download
buttons: Jasper installs and runs on the user's Mac, the local agent binds to
localhost, and cloud providers are contacted only after the user connects them
or uses a provider-backed feature.

The PKG candidate is designed to launch Jasper after install; native installation and launch remain unverified. Jasper first opens a native
**Setting up Jasper** progress window, starts the local agent on `127.0.0.1`,
serves the built Jasper UI locally, and then opens the Jasper dashboard when
startup checks complete.

For the plain-language end-user setup flow, see
`docs/jasper-new-user-setup.md`. The package also includes that guide as
`Jasper Alpha Setup Guide.txt`, a short `Jasper Alpha Install Notes.txt` file
for first launch, and a `Jasper Alpha Clean Install Checklist.txt` file for
tester evidence.

## Local Vs Cloud Behavior

Short answer: Jasper Alpha runs locally on the user's Mac. It is not a Jasper
cloud app and it is not a Mac App Store app at this stage.

Jasper Alpha is local-first:

- The app, UI server, local agent, logs, provider credential store, Gmail token
  store, local memories, and uninstall/reset flow run on the user's Mac.
- The local agent binds to `127.0.0.1`, so it is reachable from the same Mac and
  not exposed as a public cloud service.
- Jasper does not require a Jasper-hosted cloud backend for alpha install,
  startup, local memory, local actions, setup diagnostics, or offboarding.

Jasper still uses cloud services when the user connects external providers:

- OpenAI, Gemini, ElevenLabs, Codex, Claude, Gmail, Wave, and similar
  connectors may receive the prompts, audio, images, email metadata,
  transcripts, or context needed for the specific feature the user enabled.
- Provider access is user-owned. The alpha package must not ship a developer's
  API keys, OAuth tokens, local mailbox data, or local memory files.
- If a provider setup is missing, Jasper should show a setup-needed state
  instead of asking normal users to create developer console credentials.
- Settings > Model Access must distinguish API-key routes,
  OpenAI-compatible endpoint routes, provider-supported local account/session
  routes, and unsupported account routes. Jasper should not scrape consumer AI
  browser sessions to reuse personal web accounts.

## Expected macOS Warning

For controlled alpha, the app may be unsigned or unnotarized. That means macOS
may show a warning the first time the user opens it.

Plain-language user flow:

1. Use the DMG selected by the release owner after its acceptance checks. The
   PKG is a candidate and is not part of this distribution path.
2. Open the downloaded DMG. If the release owner shared the zip fallback, unzip
   it instead.
3. Drag `Jasper Alpha.app` to Applications, or open it from the mounted DMG or
   unzipped folder.
4. If macOS blocks the app, right-click `Jasper Alpha.app` and choose Open.
5. Choose Open again when macOS asks for confirmation.
6. If macOS still blocks it, open System Settings > Privacy & Security and choose
   Open Anyway for Jasper Alpha.

This should not require Terminal.

## Alpha Package Rules

- Do not include `.env.local`.
- Do not include API keys, OAuth tokens, or local memory files.
- Do not depend on the Mac App Store.
- Do not require the user to install Node.
- Include Settings > Uninstall & Data so users can archive/reset Jasper-owned
  local state before deleting the app.
- Include the full plain-language setup guide so a downloader can understand
  local-vs-cloud behavior, provider setup, permissions, diagnostics, and
  offboarding without access to the repo.
- Include dependency inventory and dependency notices generated from
  `package-lock.json`.
- Include a release manifest and SHA-256 checksum next to the zip so support and
  testers can identify the exact artifact that was shared.
- Keep signing/notarization optional for controlled alpha only.
- Require signing/notarization before paid beta.

## Local Validation Checklist

Before sharing alpha artifacts:

1. Run `npm run release:alpha:mac:full` from `main`.
2. If a completed clean-Mac checklist is available, run
   `npm run release:alpha:mac:full -- --clean-install-checklist=/path/to/completed-checklist.txt`.
3. Confirm the command completed package, DMG, smoke, share-gate,
   evidence, and audit steps.
4. Run `npm run package:alpha:mac`, `npm run smoke:alpha:mac`,
   `npm run release:alpha:mac:dmg`,
   `npm run release:alpha:mac:check`, `npm run release:alpha:mac:evidence`,
   and `npm run release:audit` individually only when debugging a failed gate.
5. Confirm `release/alpha/Jasper Alpha-darwin-*/Jasper Alpha.app` exists.
6. Confirm `release/alpha/Jasper Alpha-darwin-*.dmg` exists.
7. Confirm `release/alpha/Jasper Alpha-darwin-*.dmg.sha256` exists.
8. Only with `--include-pkg-candidate`, confirm `release/alpha/Jasper Alpha-darwin-*.pkg` exists. This candidate is outside the default gate.
9. Only with `--include-pkg-candidate`, confirm `release/alpha/Jasper Alpha-darwin-*.pkg.sha256` exists.
10. Confirm `release/alpha/Jasper Alpha-darwin-*.zip` exists.
11. Confirm `release/alpha/Jasper Alpha-darwin-*.manifest.json` exists.
12. Confirm `release/alpha/Jasper Alpha-darwin-*.sha256` exists.
13. Confirm `release/alpha/Jasper Alpha-darwin-*.evidence.json` exists.
14. Confirm `release/alpha/Jasper Alpha-darwin-*.evidence.md` exists.
15. Confirm the package does not contain `.env.local`.
16. Confirm the package contains the setup guide, clean-install checklist,
   dependency inventory, and dependency notices.
17. Open the app locally.
18. Confirm the Jasper window opens.
19. Confirm the local agent health endpoint responds at the runtime-configured
   local-agent URL. In the normal case this is `http://127.0.0.1:8787/health`;
   if that port is busy, the packaged app may choose a fallback localhost port.
20. Open Settings > Uninstall & Data and confirm the local inventory loads.
21. Quit the app and confirm the packaged local-agent process stops.
22. For a real clean-Mac run, complete `Jasper Alpha Clean Install
    Checklist.txt` and attach it to the release evidence.
23. Before attaching the checklist, run
    `npm run release:clean-install:check -- --checklist=/path/to/completed-checklist.txt`
    and confirm it reports `valid: true`.

`npm run smoke:alpha:mac` extracts the zip into a temporary clean profile, blocks
the default local-agent port to prove fallback routing, launches the packaged
app, checks runtime config and `/health`, confirms no provider/Gmail credentials
are bundled, confirms the setup guide, clean-install checklist, dependency
inventory/notices are included, verifies the release manifest/checksum match the
zip SHA-256, then quits the app.

`npm run release:alpha:mac:check` is the share gate. It runs the same package
smoke, then fails if the release manifest was generated from a dirty worktree or
from a branch other than `main`.

`npm run release:alpha:mac:dmg` creates the direct-download DMG from the
packaged alpha folder, writes `Jasper Alpha-darwin-<arch>.dmg.sha256`, and
updates the release manifest with a `dmg` section. The zip remains the fallback
and smoke-test artifact.

`npm run release:alpha:mac:pkg` creates a macOS Installer package from the
packaged app folder, writes `Jasper Alpha-darwin-<arch>.pkg.sha256`, and
updates the release manifest with a `pkg` section. The unverified alpha PKG candidate is intended to install
`Jasper Alpha.app` into `/Applications` and launch it after install so the
native Setting up Jasper flow starts without Terminal, Node, npm, or source
repo work.

`npm run release:alpha:mac:evidence` writes the release evidence packet next to
the zip. The packet records automated gate status, zip and DMG hashes, source
commit, signing/notarization preflight, third-party commercial-review state, and
whether a completed clean-Mac checklist was supplied. Without a completed
checklist, it marks widening alpha as not ready while preserving the automated
release evidence.

`npm run release:clean-install:check -- --checklist=/path/to/completed-checklist.txt`
validates a completed clean-Mac checklist before it is accepted as release
evidence. The validator requires tester metadata, every checklist item marked
with `[x]`, `Overall result: PASS`, and no unresolved blocking issue.

`npm run release:alpha:mac:full` is the operator command for preparing alpha
artifacts to share. It runs packaging, DMG generation, package smoke,
clean-source share gate, evidence generation, and runtime dependency audit in
order. PKG generation is optional via `--include-pkg-candidate` and is not part of the default gate. It still does not replace the human clean-Mac checklist; pass the
completed checklist with
`--clean-install-checklist=/path/to/file.txt` when that evidence exists.

`npm run release:alpha:mac:sign-preflight -- --allow-not-ready` checks the
current release Mac for a packaged app, Developer ID Application identity,
notarytool availability, and notary keychain profile configuration without
signing anything or exposing Apple secrets. `npm run
release:alpha:mac:sign-notarize -- --dry-run` then prints the planned Developer
ID signing, notary submission, stapling, Gatekeeper verification, zip rebuild,
manifest update, and checksum update steps. With a real Developer ID Application
identity and keychain notary profile, run
`npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: Jasper Team (TEAMID)" --notary-profile=jasper-notary`
after `release:alpha:mac:full` to produce the signed/notarized direct-download
artifact required before paid beta.

`npm run release:google-oauth:check -- --allow-not-ready` writes the
Jasper-owned Google OAuth readiness report without failing while owner actions
remain incomplete. Run it without `--allow-not-ready` before paid beta; it must
prove the production Google project, consent screen, redirect URI, Gmail scopes,
verification/security-assessment evidence, HTTPS policy URLs, and a real Google
redirect that reaches `GMAIL CONNECTED`.

`npm run release:third-party:check -- --allow-not-ready` writes the third-party
commercial readiness report without failing while owner actions remain
incomplete. Run it without `--allow-not-ready` before paid beta; it must prove
required commercial-review evidence for any shipped dependency, or record that
the dependency is not shipped.

`npm run release:owner-actions:packet` writes a single commercial owner-action
packet next to the alpha artifact. Use it when the paid-beta report still has
blockers; it starts with a plain-language release-owner brief that says who to
send each handoff to, which files to send, what proof to ask for, and what not
to send. It also lists the owner, evidence file, exact commands, and open issues
for clean-Mac testing, Developer ID signing/notarization, Google OAuth,
third-party readiness, the release manifest, and final paid-beta preflight. Use
the brief as the nontechnical action list, then use the command section as the
release-engineer proof path after the outside evidence comes back. If you ran
only `release:owner-actions:packet`, run `npm run release:commercial:packet`
before sending handoffs so the tester packet, evidence kit, DMG, checksums, and
site archive named by the brief are all current.

`npm run release:commercial-evidence:kit` writes a plain-language evidence kit
next to the alpha artifact. Use it after the owner-action packet when the
remaining blockers need outside-owner input; it creates a README, copy-ready
outside-owner request messages, a validator compatible clean-Mac checklist
template, and separate evidence forms for Apple Developer ID
signing/notarization, Google OAuth production setup, direct-download hosting,
third-party commercial readiness, and final release-engineer preflight.

`npm run release:clean-install:packet` writes
`release/alpha/Jasper Alpha-clean-install-tester-packet/` for a nontechnical
Mac tester. It copies only the primary DMG, zip fallback, checksums, setup
guide, install notes, clean-install checklist, return instructions, and
`VALIDATE-CHECKLIST.html`. Send this focused packet for clean-Mac evidence
instead of the broader owner-action folder; it tells the tester not to use
Terminal, Node, developer tools, source repo files, or private data in returned
evidence. The validator runs entirely in the tester's browser, does not upload
the checklist, and mirrors the release gate for required metadata, completed
checkboxes, `Overall result: PASS`, and `Blocking issue: None` or `N/A`.

`npm run release:clean-install:archive` zips the focused tester packet into
`Jasper Alpha-clean-install-tester-packet.zip`, writes
`Jasper Alpha-clean-install-tester-packet.sha256`, and records archive evidence
in `Jasper Alpha-clean-install-tester-packet.archive.json`. Use this archive as
the file to send to a clean-Mac tester after `release:clean-install:packet`.

`npm run release:commercial:packet` runs the full commercial handoff sequence
after `release:alpha:mac:full`: Google OAuth report, third-party report, DMG
generation, alpha evidence refresh, blocker-sync dry run, paid-beta report,
owner-action packet, evidence kit, clean-install tester packet, clean-install
tester archive, handoff folder, handoff archive, static download page, and
host-ready direct-download site bundle. Paid-beta readiness intentionally runs
after the final DMG and evidence refresh so its artifact hash matches the
handoff archive. By default it keeps running while blockers remain so the
current owner/tester packet can still be sent. If the alpha app was packaged
with `--arch=x64`, run this command with `-- --arch=x64` too. After the site
bundle is hosted, pass
`-- --host-base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/`
to run the hosted preflight as the final packet step.

`npm run release:direct-download:page` writes
`release/alpha/Jasper Alpha-download-page/index.html` from the current release
manifest, evidence, and commercial handoff report. It also writes
`privacy.html`, `terms.html`, and `gmail-data-use.html` so the release owner has
hostable starting pages for the Google OAuth privacy, terms, and Gmail data-use
requirements. When the manifest contains a DMG, the page uses the DMG as the
primary Mac download and keeps the zip as a fallback link. The generated public
page includes a "Where Jasper Runs" section so a nontechnical user can
understand that the app and local agent run on the Mac, while connected cloud
services are used only for provider-backed features. The generated public
manifest uses relative filenames only; it must not expose local filesystem
paths. Owner approval, Google OAuth verification, and a real Google redirect
proof are still required before Gmail or paid beta can be marked production
ready.

`npm run release:direct-download:site` writes
`release/alpha/Jasper Alpha-direct-download-site/` as the upload-ready website
folder for a direct internet download. It copies the `Jasper Alpha-download-page/`
folder, the primary DMG, zip fallback, checksums, release manifest, and release
evidence into one relative layout, then writes `HOSTING.md` and
`direct-download-site-manifest.json`. Upload every file and folder inside that
site bundle unchanged to a Jasper-controlled HTTPS website.

`npm run release:direct-download:site-archive` zips that upload-ready website
folder into `Jasper Alpha-direct-download-site.zip`, writes
`Jasper Alpha-direct-download-site.sha256`, and records the expected hosted DMG,
zip fallback, source commit, and host-check command in
`Jasper Alpha-direct-download-site.archive.json`. Send this archive to the web
host owner when they need one file to upload and extract unchanged.

Before sending or uploading the archive, run the local archive preflight:

```bash
npm run release:direct-download:site-archive-check
```

This extracts `Jasper Alpha-direct-download-site.zip` into a temporary local
folder, serves it over localhost, and verifies the extracted pages, public
manifest, primary DMG, zip fallback, checksums, and release evidence. It writes
`release/alpha/Jasper Alpha-direct-download-site.archive-preflight.json`.
This proves the upload archive is internally valid; it does not replace the
public HTTPS host check.

After the site bundle is hosted, run the hosted preflight against the public
HTTPS download-page URL:

```bash
npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/
```

The default host check fetches the hosted download page, privacy page, terms
page, Gmail data-use page, public manifest, primary DMG, zip fallback,
checksums, and release evidence. It verifies the hosted artifacts match the
local manifest SHA-256 values and writes
`release/alpha/Jasper Alpha-direct-download-host-preflight.json`. Use
`--skip-artifact-hash` only for a quick metadata check; it is not enough for
final paid-beta evidence. `npm run release:paid-beta:report` and
`npm run release:paid-beta:preflight` treat this report as a paid-beta gate, so
the hosted preflight must be `ready: true` and must match the current release
artifact file names, DMG SHA-256, zip fallback SHA-256, and source commit before
the release is considered downloadable from the Jasper website. Re-run the host
check after every rebuilt DMG or zip; an older hosted-preflight report is not
valid for a newer artifact.

`npm run release:commercial-handoff:bundle` writes a single handoff folder next
to the alpha artifact. It copies the app DMG, zip fallback, checksums, user
setup docs, release evidence reports, owner-action packet, and commercial
evidence kit into one release-owner folder so testers and account owners can
receive the right files without browsing the source repo. When the focused
clean-install tester packet exists, the handoff bundle also includes it under
`tester-packet/` so release owners can send that narrower folder to testers.

`npm run release:commercial-handoff:archive` zips that handoff folder into
`Jasper Alpha-commercial-handoff.zip` and writes
`Jasper Alpha-commercial-handoff.sha256` plus
`Jasper Alpha-commercial-handoff.archive.json`. Use this after
`release:commercial-handoff:bundle` when the handoff needs to be sent as one
downloadable file.

`npm run release:commercial-blockers:sync -- --allow-not-ready` updates the
release manifest from the current evidence without failing while blockers
remain. Run it without `--allow-not-ready` only after clean-Mac evidence,
signing/notarization, Google OAuth, and third-party readiness are ready; it removes
only blockers whose evidence is actually ready and preserves unknown blockers.

`npm run release:paid-beta:report` writes a paid-beta readiness packet without
failing the shell when blockers remain. `npm run release:paid-beta:preflight` is
the hard paid-beta gate and should fail until clean-Mac evidence, signing and
notarization, hosted direct-download verification, Jasper-owned Google OAuth
production setup, third-party readiness, and manifest blocker cleanup are
complete.

When `npm run release:commercial:packet` is run with `--host-base-url=...`, it
rebuilds the Mac package first so the release manifest source commit matches the
current checkout, creates the DMG, stages the download page and site bundle,
runs the hosted preflight, then regenerates the paid-beta report, owner-action
packet, evidence kit, handoff archive, download page, and upload-ready site
bundle plus `Jasper Alpha-direct-download-site.zip`, then locally preflights the
site archive. Upload the refreshed final site archive after this run if the
paid-beta status or blocker copy changed.

The dependency inventory currently keeps third-party commercial review items
visible. See `docs/compliance/jasper-alpha-third-party-review.md` before sharing
the alpha with paid beta users.

## Clean-Mac Test

The final alpha test should happen on a Mac that does not have the repo checked
out. The tester should fill out the bundled `Jasper Alpha Clean Install
Checklist.txt` so the release has a pass/fail record instead of relying on a
verbal report. Before returning the checklist, the tester should open
`VALIDATE-CHECKLIST.html` from the tester packet and confirm the page reports
PASS. If it reports FAIL, the tester should return the listed validation issues
with the checklist.

Pass criteria:

- User can download and open the DMG package, with the zip fallback available
  for smoke-test reproduction.
- User can approve any macOS warning without Terminal.
- Jasper opens in a native window.
- Local agent starts without requiring Node installation.
- If `127.0.0.1:8787` is already busy, Jasper chooses a fallback local-agent
  port and the UI still connects through runtime config.
- No secrets or personal local data are present in the package.
- User can follow `Jasper Alpha Install Notes.txt` without developer help.
- User can follow `Jasper Alpha Setup Guide.txt` without opening the repo.
- User can open Settings > Clean Install Evidence and download the completed
  tester checklist from inside Jasper.
- User can validate the returned checklist file inside Settings > Clean Install
  Evidence before sending it back.
- User can find Settings > Uninstall & Data without Terminal.

### PKG acceptance remains pending

The full command may build a PKG candidate, but successful release evidence for
the DMG/zip does not approve that candidate. Its manifest records candidateOnly
and nativeInstallVerified=false. Before any PKG distribution, the release owner
must record its exact SHA-256 and source SHA, execute real pkgbuild, install on
a clean supported Mac, verify Gatekeeper behavior, /Applications placement,
non-root auto-launch, helper readiness and repeat-install behavior, and add that
artifact to the release evidence and tester packet. None of those native checks
was performed by the synthetic smoke test. No signing/notarization claim follows
from candidate construction.
