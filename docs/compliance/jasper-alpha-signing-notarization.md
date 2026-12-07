# Jasper Alpha Signing And Notarization

Last updated: 2026-06-05

This file tracks the direct-download Mac signing and notarization work required
before paid beta. Controlled alpha may remain unsigned or unnotarized if testers
can approve the expected macOS warning without Terminal.

- Status: missing Developer ID signed and notarized artifact

## Distribution Boundary

- Jasper Alpha is a direct-download Mac app at this stage, not a Mac App Store
  submission.
- The primary user artifact is the packaged DMG; the zip remains a fallback for
  release smoke tests and recovery.
- The app runs locally on the user's Mac. Cloud providers and OAuth connectors
  are used only when the user connects accounts or model providers.
- Paid beta requires a `Developer ID Application` certificate owned by Jasper's
  Apple Developer team. An `Apple Development` certificate is not sufficient for
  a downloadable commercial artifact.
- The current release evidence records zero `Developer ID Application`
  identities on the build Mac, so this gate remains blocked until the release
  Mac or CI runner has the correct certificate and notarization credentials.
- User outcome: the downloaded app should pass Gatekeeper assessment. Users may
  still see normal first-open macOS confirmation, but they should not need
  Terminal or developer tools to approve Jasper.

## Current Gate

- `npm run release:alpha:mac:evidence` records whether a Developer ID
  Application identity is available on the build Mac.
- `npm run release:alpha:mac:sign-preflight` checks the packaged app path,
  Developer ID Application identity availability, Apple Development identity
  count, notarytool availability, and whether a notary keychain profile was
  supplied. It does not sign, notarize, or mutate release artifacts.
- `npm run release:alpha:mac:sign-notarize` signs the packaged `.app` with
  hardened runtime, submits it with `notarytool`, staples the notary ticket,
  verifies Gatekeeper acceptance, rebuilds the distribution zip, and updates
  the release manifest/checksum when credentials are available.
- `npm run release:paid-beta:preflight` checks the packaged `.app` with
  `codesign` and `spctl` and fails until the artifact is verified as Developer
  ID signed and accepted by Gatekeeper.
- Signing and notarization are not Mac App Store review. This project stage is
  still direct-download from the internet.

Run the signing prerequisite preflight before using real credentials:

```bash
npm run release:alpha:mac:sign-preflight -- --allow-not-ready
```

Dry-run the operator flow after the preflight issues are resolved:

```bash
npm run release:alpha:mac:sign-notarize -- --dry-run
```

Confirm the release machine has the right certificate type:

```bash
security find-identity -p codesigning -v
```

Create the notary profile in the macOS keychain before the real signing run:

```bash
xcrun notarytool store-credentials jasper-notary
```

Run the real flow after `npm run release:alpha:mac:full` on the release Mac:

```bash
npm run release:alpha:mac:full
npm run release:alpha:mac:sign-preflight
npm run release:alpha:mac:sign-notarize -- \
  --identity="Developer ID Application: Jasper Team (TEAMID)" \
  --notary-profile=jasper-notary
npm run release:paid-beta:report
```

The notary profile should be created in the macOS keychain with
`xcrun notarytool store-credentials` so Apple credentials are not passed on the
command line or written into repo files.

## Required Owner Actions

1. Enroll or confirm access to the Apple Developer Program account that will own
   Jasper's Developer ID Application certificate and Team ID.
2. Create or confirm a valid Developer ID Application certificate for that team.
3. Install the certificate and private key only in the release Mac login
   keychain or a locked CI signing keychain.
4. Store notarization credentials in a keychain profile named `jasper-notary`.
   Use an App Store Connect API key or Apple ID app-specific password according
   to the Apple account owner's policy; do not put either value in repo files.
5. Confirm `build/entitlements.mac.plist` matches the Electron app's required
   hardened-runtime entitlements.
6. Ensure all bundled executable code is signed.
7. Submit the signed artifact to Apple's notary service with `notarytool`.
8. Review the notary log and fix any code-signing warnings or errors.
9. Staple the notarization ticket to the app or distribution artifact where
   applicable.
10. Verify the final direct-download artifact with `codesign` and Gatekeeper
   assessment before sharing with paid beta users.
11. Document certificate owner, renewal date, notary credential storage, and
   rollback procedure.

## Evidence To Attach Before Marking Ready

- Artifact tested:
- Artifact SHA-256:
- Architecture:
- App bundle path:
- Apple Developer team owner:
- Apple Developer Team ID:
- Developer ID Application certificate common name:
- Certificate expiration date:
- Build machine or CI runner:
- Notary keychain profile name:
- Hardened runtime status:
- Notary submission ID:
- Notary result:
- Staple result:
- `codesign --verify --deep --strict` result:
- `spctl -a -vv --type execute` result:
- Manifest signing status:
- Paid-beta readiness report result:
- Date approved:
- Owner:

## Safe Evidence

- Include the certificate common name, Team ID, certificate expiration date,
  notary submission ID, accepted result, stapler validation output, codesign
  verification output, Gatekeeper acceptance output, artifact name, artifact
  SHA-256, approval date, and owner.
- Redact local usernames, home-directory paths, Apple account emails, and any
  unrelated machine inventory if they appear in screenshots or logs.

## Never Include

- Apple account password.
- Apple app-specific password.
- App Store Connect API private key.
- Certificate private key or exported `.p12` file.
- Keychain export.
- Developer portal session cookies.

## Ready-State Edit

Only change the status to the exact phrase below after a paid-beta artifact is
signed, notarized, stapled when applicable, and accepted by Gatekeeper:

```text
- Status: Developer ID signed and notarized
```

## Primary References

- Apple notarizing macOS software before distribution:
  https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution
- Apple Developer ID:
  https://developer.apple.com/developer-id/
- Apple Developer ID support:
  https://developer.apple.com/support/developer-id/
