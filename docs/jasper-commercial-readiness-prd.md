# Jasper Commercial Readiness PRD

Last updated: 2026-06-05

## Summary

Jasper should become a commercially installable Mac-first personal AI command
center that a nontechnical user can set up without Terminal, repository access,
manual `.env.local` edits, or Google Cloud registration.

The target commercial setup is:

1. Download Jasper from the Jasper website.
2. Install a direct-download Mac app.
3. Create or sign in to a Jasper account.
4. Complete a guided setup wizard.
5. Approve provider and macOS permissions.
6. Start using voice, memory, inbox, calendar, meetings, local actions, and
   governed connectors.

The product must preserve Jasper's current local-first safety model: sensitive
local actions remain user-initiated, external writes remain staged or
confirmation-gated, and users can see, revoke, and export what Jasper stores.

## Current State

Jasper currently works as a powerful developer-run local app:

- Vite/React browser UI on localhost.
- Node local agent bound to `127.0.0.1`.
- LaunchAgent support for local-agent startup.
- Trust Center, connector readiness, action policies, kill switch, audit events,
  and untrusted-content gating.
- Local memory, todos, reminders, meetings, documents, workflow jobs, generated
  app workflows, Wave, OB1, Gmail, Mac Calendar, Messages, Teams, OpenAI,
  Gemini, ElevenLabs, and local-computer actions.

The main commercial blockers are:

- Setup still depends on developer concepts such as `.env.local`, local scripts,
  provider keys, and Google Cloud configuration.
- The app is not packaged as a signed, notarized, auto-updating Mac product.
- Early downloadable alpha builds may show macOS security warnings, but there is
  not yet a clear user-safe installer path for handling those warnings.
- Secrets and OAuth client details need a production credential strategy instead
  of local ad hoc setup.
- Gmail and Google Workspace features use sensitive/restricted OAuth scopes and
  require production OAuth compliance, verification, and possibly security
  assessment depending on final architecture.
- Permission recovery and diagnostics exist, but need to become a first-run
  customer experience.

## Problem

Users want a Jarvis-like assistant that can see context, remember useful things,
handle meetings, triage email, manage tasks, and safely act on their computer.
The current Jasper proves the capability, but the setup path is still built for
the builder, not a buyer.

Commercial readiness means the user should never need to understand:

- Node, npm, Vite, or local ports.
- Google Cloud OAuth clients.
- Redirect URI mismatch errors.
- API enablement pages.
- `.env.local` secrets.
- LaunchAgent installation.
- Whether a connector status is stale.

Jasper must absorb that complexity into product, setup, diagnostics, packaging,
and support.

## Goals

- Make Jasper installable by a nontechnical Mac user in under 10 minutes.
- Make all core capabilities discoverable through guided setup and repair.
- Make connector setup user-owned at the approval layer, not developer-owned at
  the cloud-console layer.
- Keep local-first operation as a clear product advantage.
- Provide a commercial security and privacy posture that can support public beta,
  paid pilot, and broader release.
- Create a repeatable release process with signing, notarization, update,
  rollback, and regression gates.
- Cover the full customer lifecycle: install, update, support recovery,
  uninstall/offboarding, account deletion, and subscription cancellation.

## Non-Goals

- Do not make every existing experimental feature part of v1 commercial launch.
- Do not require Jasper Cloud to store user email, screen, or meeting content for
  the default product.
- Do not provide unlimited Jasper-funded model usage as the default commercial
  assumption. Users must connect their own supported AI account or API key before
  model-backed features run.
- Do not remove advanced bring-your-own-key setup. Make user-owned AI access a
  required setup path, then present advanced options only when they add risk or
  complexity.
- Do not remove terminal, self-modification, or background capture from the
  product plan. They must be governed by explicit user/admin toggles, visible
  status, and audit logs.
- Do not ship through the Mac App Store or depend on Apple in-app purchase in
  this stage. Distribution should be direct website download.
- Do not promise Windows or Linux support in the first commercial release.

## Target Users

### Primary: Solo Operator

A founder, consultant, creator, executive, or technical operator who wants a
local-first assistant for voice, memory, inbox, meetings, task capture, and
computer help.

### Secondary: Power User / Developer

A technical user who wants to configure providers, add local project folders,
use generated-app workflows, connect Wave/OB1, and customize behavior.

### Future: Managed Team Admin

An admin who wants policy control over connectors, model providers, retention,
and external data movement for a small team.

## Product Principles

- Local first: local data stays local unless a user-initiated feature needs an
  external provider.
- Progressive permissioning: ask only when needed, explain why, and offer revoke.
- No technical setup burden: normal users approve access, they do not register
  apps or paste secrets.
- User-owned AI access: Jasper should support account-based provider connections
  where official flows exist and API-key setup where account auth is unavailable
  or inappropriate.
- Visible control: Trust Center, connector states, audit events, and kill switch
  stay first-class.
- Confirmation for writes: sending, posting, modifying, deleting, or launching
  risky local actions must remain staged or confirmed.
- Repair over blame: when setup breaks, Jasper should say what is wrong and offer
  a one-click repair or exact next user approval step.

## Commercial Packaging Requirements

### Direct Download Mac Distribution

Jasper must ship as a direct-download Mac application from a Jasper-controlled
website, not through the Mac App Store for this stage.

For the earliest controlled alpha, Jasper may ship as an unsigned or
unnotarized DMG/ZIP/PKG that triggers normal macOS security warnings. This is
acceptable only while the user audience is small, supportable, and explicitly
aware that the app is an early direct-download build.

For paid private beta and broader release, the target install artifact should be
a signed and notarized DMG or PKG. A trusted signed auto-update channel may
update an existing install, but the first install path should remain a normal
internet download that a nontechnical Mac user can open and run.

Important distinction: Apple notarization and Gatekeeper compatibility are
not required for the earliest controlled alpha if users accept the security
warning flow. They remain the commercial target before paid or wider public
distribution. Mac App Store review, sandboxing for App Store policy, and Apple
in-app purchase are not part of this stage.

Required behavior:

- Bundle frontend assets and the local agent.
- Start local agent automatically as a login item or managed helper.
- Expose a menu bar item or dock app for status, restart, quit, and diagnostics.
- Run without a developer terminal.
- Detect stale helper versions and repair them.
- Log install/update failures in a user-shareable diagnostics bundle.
- Verify local-agent loopback binding and origin allowlist after launch.

Release gate:

- Controlled alpha: fresh Mac install works from the downloaded artifact even if
  the user must approve a macOS security warning.
- Controlled alpha: install instructions explain the expected warning in plain
  language and do not require Terminal.
- Paid beta and launch: `codesign --verify` passes.
- Paid beta and launch: `spctl --assess` passes.
- Paid beta and launch: Apple notarization succeeds and ticket is stapled.
- Paid beta and launch: the app launches through normal macOS Gatekeeper flow
  without App Store installation.
- No release-critical path depends on Mac App Store review or Apple in-app
  purchase.

### Updates

Jasper needs an update channel before paid external users:

- Stable, beta, and internal channels.
- Signed update artifacts.
- Rollback path for broken local-agent/UI versions.
- Versioned migration runner for local data and connector manifests.
- User-visible release notes focused on changed permissions and new connectors.

## First-Run Setup Wizard

The setup wizard is the most important commercial feature.

### Required Flow

1. Welcome and product positioning.
2. Privacy model: what stays local and what may leave for AI/provider actions.
3. Jasper account sign-in or local-only trial mode.
4. AI access setup:
   - Connect existing provider account where supported.
   - Add API key where provider account auth is not available.
   - Explain provider billing, quota, and data movement before enabling.
5. Microphone and voice provider setup.
6. Local-agent health check.
7. macOS permissions:
   - Microphone
   - Camera
   - Screen Recording
   - Accessibility
   - Automation
   - Calendar
   - Full Disk Access where needed
8. Connector setup:
   - Gmail / Google Workspace
   - Google Calendar or Mac Calendar
   - Wave
   - OpenAI
   - Gemini
   - ElevenLabs
   - OB1
   - Messages
   - Teams
9. Risk-control toggles:
   - Terminal actions
   - Self-modification
   - Background capture
   - External writes
10. Trust Center review.
11. Test command.
12. Finish with "Jasper is ready" and recommended first actions.

### Setup States

Every setup item must expose:

- `not-started`
- `needs-user-approval`
- `needs-provider-login`
- `needs-owner-configuration`
- `checking`
- `ready`
- `limited`
- `failed`
- `revoked`

### Repair Requirements

Each setup item must include:

- Plain-language issue.
- Technical issue for support.
- One-click retry where possible.
- Exact external approval step where user action is unavoidable.
- Provider-side revoke link where relevant.
- "Skip for now" without blocking unrelated features.

## Authentication And Credential Strategy

### Normal Commercial Mode

Users should not create OAuth clients. Users must connect model access before
AI-backed features run.

Jasper-owned setup should provide:

- Verified Jasper-owned public Google OAuth project and clients.
- Jasper-managed connector registry.
- Public app home page, privacy policy, terms, and support email.
- Provider setup status surfaced in the app.

Sensitive local tokens should be stored in macOS Keychain where possible. Local
files may store non-secret state, encrypted metadata, and indexes.

### User-Owned AI Access

User-owned AI access is mandatory for model-backed functionality. Jasper should
support two setup routes:

1. Account-based connection.
2. API-key connection.

Account-based connection is preferred when a provider offers a legitimate,
supportable auth path that does not require Jasper to scrape a consumer web
session. Examples include a user-authenticated Codex CLI/session, Claude account
or CLI path where supported, and other official desktop or OAuth flows.

API-key connection remains available for providers and features that are
intended to be API-driven, such as OpenAI API, Gemini API, ElevenLabs, Wave,
and OB1.

The setup wizard must explain which route is available for each provider:

- "Connect account" for account-based access.
- "Add API key" for API-driven access.
- "Not supported yet" when the provider does not offer a safe official route.

Jasper Cloud may manage license entitlement and setup metadata, but it should
not be assumed to provide shared model credentials for the default commercial
release.

### Advanced Provider Mode

Power users may configure:

- OpenAI API key.
- Gemini API key.
- ElevenLabs API key.
- Wave token.
- OB1 endpoint and access key.
- Custom Google OAuth client details for forks, local developer testing, and
  support reproduction only. This is not the commercial Gmail path.
- Local provider CLIs or account-backed developer tools such as Codex or Claude
  where the provider supports that mode.

Advanced provider mode must warn users that they are responsible for provider
setup, billing, quota, account terms, and policy compliance.

## Google And Gmail Requirements

Jasper's Gmail functionality is commercially valuable but policy-sensitive.

Required decisions:

- Use a Jasper-owned public Google OAuth app as the commercial default.
- Use a separate Jasper-owned Google Cloud project for production.
- Use verified app branding, support email, home page, privacy policy, and terms.
- Own and verify all domains used in OAuth consent configuration.
- Request the minimum Gmail scopes for each feature tier.
- Submit production OAuth scopes for verification before public release.
- Keep testing and production OAuth clients separate.
- Enable Gmail API and Calendar API in the production project.
- Do not let self-owned, tester-owned, or developer-owned OAuth clients satisfy
  commercial readiness.

Selected Gmail experience:

1. The user clicks "Connect Gmail" in Jasper.
2. Google shows the Jasper consent screen for the Jasper-owned public OAuth app.
3. The user approves access or cancels.
4. Google redirects back to Jasper's local callback on the user's Mac.
5. Jasper stores local token state on that Mac and reports `GMAIL CONNECTED`.

The public client ID can ship through Jasper-owned app configuration. Client
secrets, refresh tokens, authorization codes, Gmail content, and private Google
console screenshots must not ship in the app or support/evidence packets.

The current Gmail feature set requests these scopes:

- `gmail.readonly`
- `gmail.modify`
- `gmail.compose`
- `gmail.send`

These support digest, thread review, classification, draft/reply staging, and
confirmed sends. The launch plan should split Gmail into permission tiers:

- Tier 1: read-only digest and search.
- Tier 2: draft and compose.
- Tier 3: confirmed send and mailbox modification.

Acceptance criteria:

- A normal user can click "Connect Gmail" and approve access without seeing a
  redirect mismatch, Google Cloud setup page, or unverified-app warning in the
  commercial production flow.
- `email_status`, `check_connector`, and Product Expansion UI all report the
  same connected state.
- Gmail setup states distinguish app-owner setup needed, user approval needed,
  redirect URI mismatch, and connected without asking normal users to create
  Google Cloud credentials.
- A summary-only Gmail read succeeds after setup without exposing message content
  in diagnostics.
- Revoke removes local token access and points to Google provider-side revoke.

## Jasper Cloud Requirements

Jasper Cloud should exist only where it materially improves commercial setup and
support.

### Required For V1

- Account identity.
- License/subscription entitlement.
- Production OAuth app ownership metadata.
- Update manifest and release channels.
- Remote feature flags.
- Connector registry metadata.
- Provider capability registry showing whether each AI provider supports account
  connection, API-key setup, both, or neither.
- Support diagnostic upload by explicit user action.

### Optional After V1

- Team admin policies.
- Managed provider billing for future plans, if the business chooses to offer
  Jasper-funded model usage.
- Encrypted backup/sync of selected local state.
- Shared memory/team spaces.
- Remote workflow templates marketplace.

### Must Not Be Required For Local Core

Jasper should still open and run local core features if Jasper Cloud is down,
provided the local install and local credentials are healthy.

## Commercial Operations Requirements

Commercial readiness is not only packaging. Jasper needs enough operating
surface for a customer to buy, recover, cancel, get help, and leave cleanly.

### Billing And Entitlement

- Support trial, paid, cancelled, expired, and grace-period entitlement states.
- Show account and plan state inside Jasper without exposing payment details.
- Support account recovery for users who reinstall or move to a new Mac.
- Define device/session limits and a self-serve way to deactivate old devices.
- Provide invoice/receipt access through the billing provider.
- Document refund, cancellation, renewal, and tax handling before paid beta.
- Use a direct web billing provider for this stage, not Apple in-app purchase.

### Support Operations

- Provide a support entry point from the app.
- Define severity levels for setup failures, data-access issues, billing
  failures, and security incidents.
- Maintain support playbooks for install failure, permission failure, connector
  failure, provider quota failure, local-agent failure, and account recovery.
- Allow support diagnostics upload only by explicit user action.
- Define diagnostics retention, deletion, and access controls.
- Support must not require the user to paste API keys, OAuth tokens, email
  content, screenshots, or terminal logs into chat.

### Release And Incident Operations

- Maintain release notes for every commercial build.
- Provide a status page or status endpoint before broad launch.
- Define rollback criteria for broken updates, connector outages, and local-agent
  regressions.
- Define customer communication templates for outages, security notices, and
  forced updates.
- Track known issues by release channel.

## Privacy, Security, And Compliance Requirements

### User Data Controls

Users must be able to:

- See connected accounts and scopes.
- See recent sensitive actions.
- Revoke a connector.
- Disable an action.
- Export local memory and audit records.
- Delete local memory records.
- Turn on kill switch.
- Understand when screen, camera, email, or meetings leave the machine.

### Secret Handling

- No provider secrets in frontend bundles.
- No secrets in logs.
- No secrets in crash reports.
- No committed secrets.
- Prefer Keychain for local secrets.
- Redact provider errors before display.

### Permission Defaults

- Reads: user-initiated by default.
- Writes: `askEveryTime` by default.
- Terminal actions: controlled by an explicit toggle, default off for normal
  users and governed by admin policy for managed users.
- Self-modification: controlled by an explicit toggle, default off for normal
  users and governed by admin policy for managed users.
- Background capture: controlled by an explicit toggle plus visible active state,
  default off.
- Screen/camera sessions: explicit start, visible active state, TTL, and stop.
- Clipboard: never captured unless explicitly requested.

### Telemetry And Diagnostics Consent

- Product telemetry must be opt-in or clearly disclosed during setup.
- Telemetry must not include screen images, camera frames, microphone audio,
  email subjects/bodies, meeting transcripts, clipboard contents, API keys, OAuth
  tokens, or raw prompts containing private user data.
- Diagnostic bundles must use an allowlist, not a redact-after-collection model.
- Users must see what categories are included before upload.
- Users must be able to delete local diagnostics bundles.
- Jasper Cloud must publish retention periods for diagnostics, telemetry,
  support tickets, account records, and billing records.
- Support staff access to diagnostics must be logged and limited to support need.

### Commercial Security Artifacts

Before paid beta:

- Privacy Policy.
- Terms of Service.
- Security overview.
- Data processing/subprocessor page.
- Connector scope matrix.
- Incident contact.
- Vulnerability disclosure email.
- Internal secure release checklist.

Before broad public launch:

- Third-party security review for local-agent/action boundary.
- Google OAuth verification for sensitive/restricted scopes.
- Security assessment if Google policy requires it for the final Gmail
  architecture.
- Signed and notarized release pipeline.

### Dependency And Licensing

Before paid beta:

- Maintain a dependency inventory for app, server/local-agent, and packaging
  layers.
- Produce an SBOM or equivalent dependency export for commercial builds.
- Review open-source licenses and ship required notices.
- Pin production dependencies and document update cadence.
- Run dependency vulnerability scanning in release gates.
- Document third-party services and subprocessors used by Jasper Cloud,
  connectors, telemetry, billing, and support.

Controlled-alpha progress:

- `npm run release:dependency-inventory` generates a lockfile-based dependency
  inventory and notices file.
- `npm run package:alpha:mac` includes those files in the packaged app folder
  and zip fallback; `npm run release:alpha:mac:dmg` carries the same files into
  the primary direct-download DMG.
- `npm run package:alpha:mac` includes the full plain-language
  `Jasper Alpha Setup Guide.txt` so a downloader can complete setup without
  repo access.
- `npm run package:alpha:mac` also includes a `Jasper Alpha Clean Install
  Checklist.txt` file for nontechnical tester evidence.
- Settings > Clean Install Evidence lets a release tester refresh local runtime
  status, attach a redacted diagnostics bundle path, and download a
  validator-compatible clean-install checklist from inside Jasper.
- `npm run package:alpha:mac` writes a release manifest and SHA-256 checksum next
  to the zip so every shared alpha artifact can be traced by version, commit,
  architecture, size, hash, included evidence, and remaining commercial blockers.
- `npm run release:alpha:mac:dmg` creates the direct-download DMG from the
  packaged alpha folder, writes a DMG checksum, and updates the same release
  manifest with a `dmg` section. The DMG is the primary user install artifact;
  the zip remains the smoke-test and fallback artifact.
- `npm run smoke:alpha:mac` verifies the extracted zip includes the setup guide,
  clean-install checklist, inventory, and notices, verifies the release
  manifest/checksum match the zip SHA-256, and fails on unknown or prohibited
  license inventory states.
- `npm run release:alpha:mac:check` repeats the alpha package smoke as a
  share-ready gate and requires the release manifest source to point at a clean
  `main` commit.
- `npm run release:alpha:mac:evidence` writes JSON and Markdown release
  evidence packets next to the zip. The packet records zip and DMG hashes,
  automated gate status, clean-Mac checklist status, signing/notarization
  preflight, and third-party commercial-review state.
- `npm run release:clean-install:check -- --checklist=/path/to/completed-checklist.txt`
  validates completed clean-Mac evidence before it is accepted for widening
  alpha. It requires tester metadata, every checklist item marked complete,
  `Overall result: PASS`, and no unresolved blocking issue.
- `npm run release:alpha:mac:full` is the share-prep operator gate. It runs
  packaging, DMG generation, package smoke, clean-source share gate, evidence
  generation, and runtime dependency audit in order, with an optional completed
  clean-Mac checklist path.
- `npm run release:alpha:mac:sign-preflight` checks the release Mac for the
  packaged app, Developer ID Application identity, notarytool availability, and
  notary keychain profile configuration without signing anything or exposing
  Apple secrets.
- `npm run release:alpha:mac:sign-notarize` is the paid-beta signing operator
  gate. It signs the packaged Electron app with hardened runtime, submits a
  notary zip with `notarytool`, staples and validates the ticket, verifies
  Gatekeeper acceptance, rebuilds the distribution zip, updates the release
  manifest/checksum, and removes the signing/notarization manifest blocker only
  after the artifact is verified.
- `npm run release:google-oauth:check` validates the Jasper-owned Google OAuth
  production evidence file before paid beta. It requires the production Google
  Cloud project, consent screen, domain ownership, redirect URI, current Gmail
  scopes, scope justification, HTTPS privacy/terms URLs, verification evidence,
  restricted-scope assessment status, owner/date fields, and a real Google
  redirect result that reaches `GMAIL CONNECTED`.
- `npm run release:third-party:check` validates third-party commercial review
  evidence before paid beta. If the shipped dependency graph contains a
  provider that needs commercial review, the gate requires owner, billing,
  credential strategy, restriction/exception, terms approval, approved feature
  scope, owner/date, and version-alignment evidence. If the dependency is not
  shipped, the report records `not-applicable` instead of requiring account
  setup.
- `npm run release:owner-actions:packet` writes one commercial owner-action
  packet next to the artifact. It consolidates paid-beta blockers into
  owner-specific steps for clean-Mac evidence, Developer ID signing and
  notarization, Google OAuth, third-party readiness, manifest blocker sync, and final
  preflight.
- `npm run release:commercial-evidence:kit` writes a shareable evidence kit for
  the non-developer owner actions. It includes a README, a clean-Mac checklist
  template that feeds `release:clean-install:check`, and separate forms for
  Apple Developer ID signing/notarization, Google OAuth production setup,
  direct-download hosting, third-party readiness, and final release-engineer
  preflight.
- `npm run release:clean-install:packet` writes
  `release/alpha/Jasper Alpha-clean-install-tester-packet/` for a
  nontechnical clean-Mac tester. It includes only the primary DMG, zip fallback,
  checksums, setup guide, install notes, clean-install checklist, return
  instructions, and a relative-path manifest. It explicitly tells testers not
  to use Terminal, Node, developer tools, source-repo files, or private data in
  returned evidence.
- `npm run release:clean-install:archive` zips that focused tester packet into
  `Jasper Alpha-clean-install-tester-packet.zip`, writes a SHA-256 file, and
  emits `Jasper Alpha-clean-install-tester-packet.archive.json` so the release
  owner can send one narrow archive instead of the full commercial handoff.
- `npm run release:commercial:packet` runs the full commercial handoff sequence
  after `release:alpha:mac:full`: Google OAuth report, third-party report, DMG
  generation, alpha evidence refresh, blocker-sync dry run, paid-beta report,
  owner-action packet, evidence kit, clean-install tester packet, clean-install
  tester archive, handoff folder, handoff archive, static direct-download page,
  and host-ready direct-download site bundle. Default mode is non-failing while
  owner blockers remain; pass `-- --arch=x64` when packaging an Intel build, and use
  `-- --require-ready --write-manifest` only for the final hard paid-beta
  readiness pass after evidence is complete. After the site bundle is hosted,
  pass `-- --host-base-url=https://.../Jasper%20Alpha-download-page/` to include
  hosted preflight as the final packet step.
- `npm run release:direct-download:page` writes
  `release/alpha/Jasper Alpha-download-page/index.html`,
  `privacy.html`, `terms.html`, `gmail-data-use.html`, and
  `download-page-manifest.json` from the current artifact manifest, evidence,
  and commercial handoff report. When a DMG exists, the page uses it as the
  primary Mac download and keeps the zip fallback visible for tester workflows.
  This creates the hostable Jasper-controlled website page required for
  direct-download distribution and gives the Google OAuth owner starting pages
  for privacy, terms, and Gmail scope/data-use publication. The public manifest
  uses relative filenames only so it does not leak local build-machine paths.
- `npm run release:direct-download:site` writes
  `release/alpha/Jasper Alpha-direct-download-site/` as the upload-ready website
  folder for direct-download distribution. It copies the download-page folder,
  primary DMG, zip fallback, checksums, release manifest, and release evidence
  into one relative layout, then writes `HOSTING.md` and
  `direct-download-site-manifest.json`. The release owner should upload the
  contents unchanged to a Jasper-controlled HTTPS website before running the
  hosted preflight.
- `npm run release:direct-download:site-archive` zips the upload-ready website
  folder into `Jasper Alpha-direct-download-site.zip`, writes a SHA-256 file,
  and emits `Jasper Alpha-direct-download-site.archive.json` with the expected
  hosted artifact file names, SHA-256 values, source commit, and host-check
  command. Use this archive when the web host owner needs a single file to
  upload and extract unchanged.
- `npm run release:direct-download:site-archive-check` extracts
  `Jasper Alpha-direct-download-site.zip` into a temporary local folder, serves
  it over localhost, and runs the same page, manifest, artifact, checksum, and
  evidence validation used by the hosted preflight. It writes
  `Jasper Alpha-direct-download-site.archive-preflight.json`. This is the
  archive integrity gate before upload; it does not replace the Jasper HTTPS
  hosted preflight.
- `npm run release:direct-download:host-check -- --base-url=https://.../Jasper%20Alpha-download-page/`
  validates the hosted direct-download folder after publication. It fetches the
  hosted download page, privacy page, terms page, Gmail data-use page, public
  manifest, DMG, zip fallback, checksums, and release evidence, then verifies
  the hosted artifact bytes match the local manifest SHA-256 values. Use
  `--skip-artifact-hash` only for quick diagnostics, not final paid-beta
  evidence. The paid-beta readiness gate consumes
  `release/alpha/Jasper Alpha-direct-download-host-preflight.json` and fails
  until this hosted report is `ready: true`, uses SHA-256 artifact
  verification, and matches the current release file names, DMG SHA-256, zip
  fallback SHA-256, and source commit. Re-run the hosted check after every
  rebuilt release artifact.
- `npm run release:commercial-handoff:bundle` writes the release-owner handoff
  folder. It copies the current app DMG, zip fallback, checksums, user setup
  docs, release reports, owner-action packet, and evidence kit into one folder
  with a manifest and per-file hashes so testers and account owners can receive
  the right files without browsing the source repo.
- `npm run release:commercial-handoff:archive` zips the release-owner handoff
  folder into `Jasper Alpha-commercial-handoff.zip` and writes a SHA-256 file
  plus `Jasper Alpha-commercial-handoff.archive.json` so the whole owner/tester
  packet can be sent as one downloadable file.
- `npm run release:commercial:packet -- --host-base-url=https://...` rebuilds
  the Mac package first so the release manifest source commit matches the
  current checkout, creates the DMG, stages the download page/site bundle, runs
  the hosted preflight, then regenerates the paid-beta report and downstream
  owner-action, evidence-kit, handoff, download page, site-bundle,
  site-archive, and local site-archive preflight outputs so hosted evidence is
  consumed by the final readiness artifacts.
- `npm run release:commercial-blockers:sync` updates the release manifest from
  current evidence. It clears only known blockers whose evidence is ready and
  preserves unknown blockers for manual review.
- `npm run release:paid-beta:report` writes a non-failing paid-beta readiness
  packet for the current artifact. `npm run release:paid-beta:preflight` is the
  hard paid-beta gate and fails until clean-Mac evidence, signing/notarization,
  hosted direct-download verification, Jasper-owned Google OAuth production
  setup, any required third-party commercial review, and release manifest blocker
  cleanup are complete.
- `npm run release:audit` runs a runtime dependency audit gate. The
  direct-download alpha currently has zero `npm audit --omit=dev` findings after
  removing unused optional Mastra runtime dependencies.
- `npm run test:support-diagnostics` launches an isolated local agent with fake
  provider secrets and a fake Gmail account, creates a support diagnostics
  bundle, and fails if sentinel secrets, Gmail addresses, email body content, or
  credential-bearing keys appear in the bundle.
- `npm run test:offboarding` launches an isolated local agent, seeds Jasper-owned
  provider setup, Gmail token files, local records, runtime state, generated
  apps, and exports, then verifies reset confirmation, archive manifest
  generation, provider-key removal, and source-file cleanup.
- `docs/compliance/jasper-alpha-third-party-review.md` tracks manual
  commercial review items before paid beta. The map renderer is MapLibre GL JS
  with OpenFreeMap tiles and a dependency-free coordinate fallback. `mapbox-gl`
  is not shipped, so the release gate records Mapbox as not applicable; the
  tile service is tracked there as an owner review item.
- `docs/compliance/jasper-alpha-signing-notarization.md` tracks Developer ID
  signing and notarization owner actions.
- `docs/compliance/jasper-alpha-google-oauth-production.md` tracks the
  Jasper-owned Google OAuth production app and Gmail verification owner actions;
  the release gate consumes it through `npm run release:google-oauth:check`.
- Paid beta still needs formal legal review, vulnerability scanning policy, and
  a signed/notarized release pipeline. New dependency advisories must be triaged
  before paid beta.

## Feature Scope By Release

### Release 0: Commercial Alpha

Purpose: prove installation and setup on machines that are not the developer's.

Included:

- Direct-download Mac build; signing/notarization optional for this controlled
  alpha if users can approve the expected macOS warning without Terminal.
- Bundled clean-install checklist for fresh-Mac pass/fail evidence.
- Setup wizard.
- Local-agent auto-start.
- Trust Center.
- Mandatory user-owned AI access setup.
- Voice provider setup.
- Local memory/tasks/reminders.
- Mac Calendar.
- Camera/screen sessions.
- OpenAI/Gemini account-or-key provider setup.
- Terminal/self-modification/background-capture toggles, default off.
- Diagnostics bundle.

Excluded or advanced-only:

- Gmail send/modify.
- Public billing.

Exit criteria:

- 10 clean installs on fresh or near-fresh Macs.
- A user can get through any macOS security warning with clear instructions and
  no engineering intervention.
- 90% setup completion without engineering intervention.
- No secret leakage in logs or diagnostics.

### Release 1: Paid Private Beta

Purpose: prove value with external users under support control.

Included:

- Notarized Mac app.
- Auto-update beta channel.
- Jasper account and license check.
- Jasper-managed Google OAuth test/production path.
- Gmail read-only digest.
- Wave setup.
- Account-based AI provider connections where official/provider-supported flows
  are available.
- Meeting memory.
- Product Expansion setup diagnostics.
- Polished admin controls for toggles, connector policy, provider access, and
  external writes.
- Support diagnostics upload.

Exit criteria:

- Google OAuth app approved for the scopes used in beta.
- Gmail read-only digest works for approved beta users.
- Support can diagnose setup issues from logs without accessing private content.
- No user needs to edit `.env.local`.

### Release 2: Commercial Launch

Purpose: sell Jasper as a Mac-first AI command center.

Included:

- Public website.
- Direct-download DMG/PKG install flow.
- Subscription billing.
- Stable update channel.
- Gmail tiered permissions.
- Confirmed email sends.
- Teams/Messages setup diagnostics.
- Memory Vault export/delete.
- Admin-ready security documentation and polished admin controls.

Exit criteria:

- Public production Google OAuth verification complete.
- Signed/notarized release pipeline automated.
- Full regression suite passes in CI.
- Fresh install and upgrade tests pass.
- Support playbooks complete.

### Release 3: Team / Pro

Purpose: expand beyond individual operators.

Included:

- Team policies and admin console.
- Managed connector controls.
- Managed risk toggles for terminal, self-modification, background capture, and
  external writes.
- Managed provider-access policies for account auth and API-key auth.
- Shared workflow templates.
- Optional encrypted sync.
- Admin audit export.
- Device/session management.

## Functional Requirements

### Installer And Runtime

- Install Jasper into `/Applications`.
- Register helper/login item.
- Start UI and local agent from the app.
- Show local-agent status in the app menu.
- Restart local agent from UI.
- Detect port conflicts and repair.
- Do not require Terminal.

### Uninstall And Offboarding

- Provide a plain-language uninstall/offboarding flow.
- Remove the app, helper/login item, launch agents, cached updater files, and
  local-agent runtime files.
- Offer separate choices to keep or delete local memory, local audit records,
  connector state, provider configuration, and generated assets.
- Remove commercial-mode secrets from Keychain when the user chooses full
  offboarding.
- Revoke local connector tokens and link to provider-side revoke pages where the
  provider requires external confirmation.
- Deactivate the device/session in Jasper Cloud when the user is signed in.
- Provide account deletion and data deletion instructions from the app and the
  account portal.
- Verify reinstall after uninstall does not inherit stale helper state unless the
  user intentionally kept local data.

### Setup Wizard

- Run automatically on first launch.
- Resume if interrupted.
- Allow skipping optional features.
- Store setup status per connector.
- Recheck setup status after external approvals.
- Provide setup completion score.

### Connectors

- Every connector must have manifest metadata:
  - name
  - provider
  - category
  - scopes
  - setup steps
  - revoke steps
  - health checks
  - data that leaves machine
  - actions
  - default action policy
- Connector health must derive from live provider/token state where possible.
- UI and backend must agree on connector readiness.

### Trust Center

- Show kill switch.
- Show active capture sessions.
- Show connected accounts.
- Show action policies.
- Show recent sensitive actions.
- Show export/revoke/delete controls.

### Admin Controls

Admin controls must be polished enough for power users at v1 and team admins in
later releases.

Required controls:

- AI provider access:
  - allowed account-based providers
  - allowed API-key providers
  - default provider routing
  - provider availability and quota state
- Connector policies:
  - enable/disable connector
  - read policy
  - write policy
  - revoke and restore
  - required confirmation level
- Risk toggles:
  - terminal actions
  - self-modification
  - background capture
  - screen capture
  - camera capture
  - external writes
- Data controls:
  - local retention
  - export
  - delete
  - diagnostic sharing
  - cloud sync, if enabled
- Audit controls:
  - recent sensitive actions
  - policy changes
  - connector changes
  - provider auth changes
  - diagnostics generated

Admin UX requirements:

- Show current state, owner, last changed time, and blast radius for each policy.
- Use plain-language labels with expandable technical detail.
- Offer safe defaults and a one-click restore-to-default action.
- Require explicit confirmation for policies that increase write or capture
  capability.
- Keep individual local controls available even when team/admin cloud is down.

### Diagnostics

- Generate local diagnostics bundle:
  - app version
  - local-agent version
  - OS version
  - permission matrix
  - connector statuses
  - redacted recent errors
  - action policy summary
  - update channel
- Must not include:
  - API keys
  - OAuth tokens
  - email subjects/body
  - screen images
  - meeting transcripts
  - clipboard content

### Compatibility And QA Matrix

Commercial builds must be tested against a published matrix before each paid
release:

- Supported macOS versions.
- Apple Silicon and Intel, if Intel remains supported.
- Fresh install, upgrade, downgrade-block, uninstall, reinstall, and account
  recovery.
- Offline startup, Jasper Cloud outage, provider outage, provider quota failure,
  and expired entitlement.
- Permission denied, permission revoked, and permission repair states for
  microphone, camera, screen recording, accessibility, notifications, calendar,
  contacts, and files.
- Sleep/wake, login/startup, multiple displays, no camera, no microphone, and
  Bluetooth audio changes.
- Common enterprise controls where feasible: managed devices, blocked login
  items, restricted screen recording, and restricted network access.

## UX Requirements

The commercial product should feel like a native assistant, not a developer
dashboard.

Required surfaces:

- First-run setup wizard.
- Menu bar status.
- Trust Center.
- Connector Center.
- Admin Controls.
- Voice readiness panel.
- Permission repair panel.
- AI provider access panel.
- Support diagnostics export.
- Release notes/update prompt.

Product language:

- Use "Connect Gmail", not "configure OAuth client".
- Use "Approve access in Google", not "paste client secret".
- Use "Connect your AI account" or "Add API key", not "configure model backend".
- Use "Screen access is off", not "Screen Recording permission missing".
- Use "Jasper can stage this, but you approve before it sends", not "askEveryTime".
- Use "Terminal actions are off" and a clear toggle, not hidden developer-only
  behavior.

### Accessibility And Inclusive UX

- Setup, Trust Center, Admin Controls, connector flows, and permission repair
  must be usable by keyboard.
- Core controls must have accessible names and visible focus states.
- VoiceOver must announce connection state, permission state, active capture
  state, and destructive/offboarding choices.
- Text contrast must pass WCAG AA for primary text, secondary text, controls,
  warnings, and disabled states.
- Motion should respect reduced-motion settings.
- Error and repair messages must not rely on color alone.
- Setup copy must be readable without developer knowledge.

## Metrics

Commercial setup metrics:

- Install success rate.
- Time to ready.
- Setup wizard completion rate.
- Connector connect success rate.
- AI provider account/API-key connect success rate.
- Permission failure recovery rate.
- OAuth failure rate by provider.
- First successful voice interaction.
- First successful useful action.
- Support tickets per install.

Product value metrics:

- Daily active users.
- Voice sessions per active user.
- Gmail digest usage.
- Meeting/memory captures.
- Tasks/reminders created.
- Confirmed actions executed.
- Trust Center visits and revokes.
- Risk toggles enabled and disabled.

Reliability metrics:

- Local-agent uptime.
- Startup time.
- Wake readiness time.
- Provider error rate.
- Update failure rate.
- Crash-free sessions.
- Support contact rate by setup step.
- Diagnostic upload rate and resolution rate.
- Cancellation and refund reasons.

## Acceptance Criteria

Jasper is commercially ready for a private paid beta when:

- A nontechnical user can install and set up Jasper without Terminal.
- The app can be downloaded from a Jasper-controlled website and installed
  without the Mac App Store.
- Hosted direct-download preflight is `ready: true` for the Jasper-controlled
  HTTPS site bundle, download folder, policy pages, primary DMG, zip fallback,
  checksums, release evidence, and the current release artifact SHA-256/source
  commit values.
- The app is signed and notarized for paid beta. Earlier controlled-alpha builds
  may show macOS security warnings if the warning path is documented and tested.
- The local agent starts at login and can self-report health.
- Setup wizard handles all core permissions and connectors.
- User-owned AI access can be connected through either an account-based provider
  flow or an API-key provider flow before model-backed features run.
- Gmail connect works without user-created Google Cloud credentials.
- At least one real Gmail read succeeds after user approval.
- Trust Center accurately reports connected, limited, disabled, and revoked
  states.
- Admin controls expose connector policies, provider access, and risk toggles.
- Terminal, self-modification, and background capture can be enabled or disabled
  by explicit toggle and are visible in audit/policy surfaces.
- Secrets are stored outside `.env.local` in commercial mode.
- A redacted diagnostics bundle can be generated.
- Support has a setup failure playbook.
- Telemetry and diagnostics consent, retention, deletion, and support access
  controls are implemented.
- Dependency inventory, license notices, and vulnerability scan gates are in
  place for commercial builds.
- Accessibility pass covers setup, Trust Center, connector setup, and Admin
  Controls.
- Compatibility matrix passes for the supported Mac targets and failure states.
- Full local regression suite passes.
- Fresh install, upgrade, uninstall, reinstall, and offboarding tests pass.

Jasper is commercially ready for broad public launch when:

- Google OAuth production verification is complete for shipped scopes.
- Any required restricted-scope security assessment is complete or the shipped
  architecture qualifies for an exception.
- Hosted direct-download preflight is `ready: true` for the Jasper-controlled
  HTTPS site bundle, download folder, policy pages, current DMG SHA-256, zip
  fallback SHA-256, and source commit.
- Update pipeline is automated and signed.
- Billing, entitlement, and account recovery work.
- Privacy, terms, security, and subprocessor pages are live.
- Release, rollback, incident, and support processes are documented.
- Account deletion, data deletion, cancellation, refund, and device
  deactivation flows are self-serve or clearly supported.

## Risks And Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Google restricted-scope verification delays launch | Gmail features blocked | Launch Gmail in tiers; start verification early; ship non-Gmail core first |
| macOS permission friction hurts setup | Users abandon install | Guided wizard, repair steps, menu bar status, and clear explanations |
| Local agent perceived as unsafe | Buyer trust reduced | Trust Center, visible actions, kill switch, confirmation gates, security docs |
| Secrets leak through diagnostics | Severe security incident | Keychain storage, redaction tests, diagnostics allowlist |
| Packaging breaks current dev workflow | Slows product iteration | Keep dev mode separate from commercial packaged mode |
| Provider auth route is unclear | Setup abandonment | Show account-based versus API-key options per provider with clear support status |
| Provider costs surprise users | Churn/support burden | Mandatory user-owned AI setup, usage dashboard, quota status, and BYOK/account warnings |
| Risk toggles are misunderstood | Unsafe actions or fear of product | Plain-language toggles, visible active state, audit logs, and restore defaults |
| Feature surface feels overwhelming | Low activation | Profile-based setup: Core, Operator, Creator, Developer, Privacy First |
| Unsupported account-auth assumptions for Codex/Claude | Broken setup or policy risk | Ship only official provider-supported auth routes; keep capability registry explicit |
| Diagnostics accidentally include private content | Trust and compliance failure | Allowlist diagnostics fields, preview categories before upload, and enforce retention/deletion |
| Uninstall leaves helper, token, or launch-agent residue | Customer trust and security risk | Add uninstall/offboarding tests to release gates |
| Accessibility gaps block users during setup | Failed activation and support burden | Include keyboard, VoiceOver, contrast, and reduced-motion checks before paid beta |
| Billing/support process is immature | Paid users get stuck | Define entitlement states, support severity, account recovery, cancellation, and refund flows before charging |
| App Store assumptions creep into the plan | Delays and policy mismatch | Keep this stage direct-download only; exclude App Store review and Apple in-app purchase from release gates |

## Open Decisions

- Product name for commercial release: Jasper, J.A.S.P.E.R., Jarvis, or new brand.
- Which account-based AI provider connections ship first: Codex, Claude, both,
  or another official provider route.
- Whether Jasper ever offers managed model billing, or remains fully
  user-owned-AI-access by default.
- Whether Gmail tokens stay only local or use a Jasper Cloud broker.
- Default launch state for terminal, self-modification, and background-capture
  toggles by profile.
- Whether commercial launch starts as Mac-only or includes iOS/PWA companion.
- Which admin controls ship for individual Pro versus team/admin releases.

## External Requirements References

- Apple notarization: https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution
- Google OAuth production compliance: https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance
- Google restricted scope verification: https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Gmail API scopes: https://developers.google.com/workspace/gmail/api/auth/scopes
- Google OAuth app audience/testing limits: https://support.google.com/cloud/answer/15549945

## Recommended Implementation Plan

1. Add commercial-mode configuration boundary.
2. Add user-owned AI access model with provider capability registry.
3. Add Keychain-backed secret/token store.
4. Build first-run setup wizard.
5. Build uninstall/offboarding flow and account/device deactivation path.
6. Build admin controls for provider access, connector policy, and risk toggles.
7. Build telemetry consent, diagnostics preview, retention, and deletion
   controls.
8. Build direct-download alpha packaging prototype, with signing/notarization
   optional at first.
9. Add dependency inventory, license notices, SBOM/export, and vulnerability
   scanning to release gates.
10. Add production OAuth project and verification packet.
11. Add signed/notarized direct-download packaging and updater before paid beta.
12. Run fresh-Mac install, upgrade, uninstall, reinstall, accessibility, and
   compatibility matrix tests.
13. Recruit controlled private beta users.
14. Convert setup failures into repair flows before widening release.

Immediate next release step: run `npm run release:commercial:packet` after each
`npm run release:alpha:mac:full` run so the DMG, zip fallback, paid-beta
blockers, owner evidence, downloadable handoff archive, hostable direct-download
page, policy pages, upload-ready `Jasper Alpha-direct-download-site/` bundle,
and upload-ready `Jasper Alpha-direct-download-site.zip` archive stay
synchronized without asking non-developers to inspect the repo.
For a controlled-alpha web publish, upload and extract the site archive
unchanged only after `npm run release:direct-download:site-archive-check`
returns ready=true, run
`npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/`
and attach the ready report to the direct-download hosting and Google OAuth
evidence packets.
For a paid-beta candidate, first rerun
`npm run release:alpha:mac:full` with
`--clean-install-checklist=/path/to/completed-checklist.txt` after the first
fresh-Mac install pass, regenerate the commercial packet, upload the refreshed
site archive, rerun the hosted preflight, then run
`npm run release:paid-beta:report` so hosted-download readiness is reflected in
the paid-beta gate.
