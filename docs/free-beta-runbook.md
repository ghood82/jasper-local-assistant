# Jasper free-beta finish line runbook

Status as of 2026-09-14: the source is complete for the invited free beta.
Every PR through #93 is merged, there are no open PRs or issues, the hosted
Verify workflow is green on `main`, and `npm run typecheck`,
`npm run test:security` and `npm run build` pass on the current head.

What remains is not code. It is a short list of owner decisions, one signed
build, and one clean-Mac test. This runbook puts those in order, names who
does each one, and gives the exact commands. It does not change any gate; the
existing scripts still decide readiness.

## Done

- Free beta contract recorded: users supply their own AI provider access; no
  billing, entitlement server or Jasper-funded inference.
- First-run setup, voice, memory, Trust Center, offline Help, support
  diagnostics, offboarding/deletion, release identity checks and the
  disabled-by-default updater are in `main` with regression coverage.
- Release tooling exists for packaging, DMG, evidence packets, tester packets,
  policy pages, owner-action packets and the paid-beta preflight gate.
- Third-party commercial review reports `not-applicable` (no Mapbox runtime
  dependency) and the runtime dependency audit reports zero findings.

## Left, in order

| # | Item | Who | Needs a Mac? | Blocks |
|---|------|-----|--------------|--------|
| 1 | Owner decisions (fill `docs/owner-policy.template.json`) | Product owner | No | Policy pages, public wording |
| 2 | Decide whether Gmail ships in the first beta | Product owner | No | Whether step 6 exists at all |
| 3 | Developer ID certificate + notarytool profile | Apple account owner | Yes | Signed build, updater, Gatekeeper |
| 4 | Build, sign, notarize, package tester kit | Release engineer | Yes | Clean-Mac test |
| 5 | Clean-Mac install test with returned checklist | One nontechnical tester | Yes | Widening the beta |
| 6 | Google production OAuth (only if Gmail ships) | Google app owner | No | Gmail in the beta |
| 7 | Hosting (only for Gmail policy URLs or in-app updates) | Host owner | No | Public availability |
| 8 | Real-device acceptance passes at the release SHA | Release engineer | Yes | Release notes claims |

For an invited beta on a manually shared installer, steps 1 through 5 are the
critical path. Steps 6 and 7 are only required for public availability, Gmail,
or the in-app updater. The hard `release:paid-beta:preflight` gate still counts
hosting and Google OAuth as blockers, so expect it to fail until those are
either completed or the beta scope excludes them.

## Step 1: owner decisions

Copy `docs/owner-policy.template.json` somewhere outside the repo and
fill every field. Empty fields and placeholders such as `TBD` or `pending` are
treated as blockers by the generator. Then render the policy draft:

```bash
npm run release:direct-download:page -- --policy-only --owner-config=/path/to/owner-policy.json --out-dir=/path/to/empty/jasper-policy-draft
```

The legal/privacy reviewer reads all five pages. After actual approval, record
their name, ISO timestamp and the manifest `publication.contentSha256` in the
`review` block, then regenerate into a new empty directory. Never backdate or
placeholder a review.

## Step 2: Gmail in or out

Recommendation: out for the first invited beta. Keeping Gmail in requires a
Jasper-owned production Google Cloud project, a verified domain, hosted privacy
and terms pages, Google verification for restricted scopes, and a real
test-account consent proof. The checklist in
`docs/compliance/jasper-alpha-google-oauth-production.md` currently has 22 open
items. Removing Gmail from the beta scope is a product decision and a separate
change; this runbook does not make it.

## Step 3: Apple signing identity

On the release Mac, the Apple account owner installs a `Developer ID
Application` certificate in the login keychain and stores a notary profile:

```bash
security find-identity -p codesigning -v
xcrun notarytool store-credentials jasper-notary
npm run release:alpha:mac:sign-preflight -- --allow-not-ready
```

The last validation pass found zero valid identities, so this is the first
real blocker. Fill `docs/compliance/jasper-alpha-signing-notarization.md` as
evidence comes back. Do not put Apple credentials in the repo.

## Step 4: build, sign, notarize, package

On the release Mac, from a clean `main` checkout:

```bash
npm run release:alpha:mac:full
npm run release:alpha:mac:sign-notarize -- --identity="Developer ID Application: <Name> (<TEAMID>)" --notary-profile=jasper-notary
npm run release:clean-install:packet
npm run release:clean-install:archive
npm run release:commercial:packet
```

`release:alpha:mac:full` packages the app, creates the DMG, runs the package
smoke, writes evidence and runs the dependency audit. `sign-notarize` signs
with hardened runtime, submits to Apple, staples, verifies with `spctl`, and
clears the signing blocker in the manifest only after the artifact verifies.
The tester archive `Jasper Alpha-clean-install-tester-packet.zip` is the only
thing a tester should receive.

Unsigned beta (owner decision, 2026-12-08): until a Developer ID certificate
exists, invited testers may receive the unsigned DMG from a GitHub release on
the public repository. Testers open it with System Settings → Privacy &
Security → Open Anyway (see the README). Unsigned builds learn about new
releases through the GitHub release notice (`desktop/releaseNotice.cjs`), not
the signed in-app updater.

## Step 5: clean-Mac test

Send the tester archive and the copy-ready message from
`release/alpha/Jasper Alpha-commercial-evidence-kit/00-owner-request-messages.md`
to one nontechnical tester with a fresh or near-fresh Mac. They return the
completed checklist and the validator result. Then:

```bash
npm run release:clean-install:check -- --checklist=/path/to/completed-checklist.txt
npm run release:alpha:mac:full -- --clean-install-checklist=/path/to/completed-checklist.txt
npm run release:commercial:packet
npm run release:paid-beta:report
```

Keep the returned checklist outside the repo until it is reviewed for private
data.

## Step 6: Google production OAuth (only if Gmail ships)

Follow `docs/compliance/jasper-alpha-google-oauth-production.md`. The
evidence form is generated at
`release/alpha/Jasper Alpha-commercial-evidence-kit/03-google-oauth-production-evidence.md`.
Verify with:

```bash
npm run release:google-oauth:check
```

## Step 7: hosting (only if needed)

Bundled Help means the invited beta needs no website. Hosting becomes required
for Google policy URLs, a public download page, or the in-app updater. When it
is required:

```bash
npm run release:direct-download:site-archive-check
# upload release/alpha/Jasper Alpha-direct-download-site.zip unchanged, then:
npm run release:direct-download:host-check -- --base-url=https://YOUR-DOMAIN/path/to/Jasper%20Alpha-download-page/
```

The updater stays disabled (`desktop/update-config.json` has `enabled:false`)
until the owner supplies feed roots, Team ID and bundle ID and a signed
upgrade is accepted on a disposable Mac. `npm run release:updates:preflight`
currently exits nonzero for that reason and that is expected.

## Step 8: real-device acceptance

Before release notes claim a feature, run the evidence rows in
`docs/jasper-free-beta-launch.md` on a supported Mac at the release SHA:
microphone and provider interruption, stop, network loss, sleep/wake, multiple
displays, VoiceOver, denied-permission recovery. Record machine, OS, SHA and
artifact hash with each result. Also run the manual denied-state checks in
`docs/jasper-productization-readiness.md` and
`npm run test:desktop-updates:mac`.

## Final gate

Only after every applicable owner action is ready:

```bash
npm run release:commercial-blockers:sync
npm run release:paid-beta:preflight
```

Share the installer with invited testers only after the preflight exits 0, or
after the owner explicitly accepts a narrower invited-beta scope that excludes
hosting and Google OAuth.

## What cannot be done from a Linux or CI session

- Signing and notarization need macOS, Xcode command line tools and the
  owner's Apple identity.
- The clean-Mac test needs a real second Mac and a real person.
- Owner decisions, legal review and Google review are human approvals.
- The GitHub Actions unsigned build requires a human to press "Run workflow";
  the integration token cannot dispatch it.
