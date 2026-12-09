# Jasper update channel

## Unsigned builds: GitHub release notice

Builds without an enabled signed feed (including the unsigned GitHub betas) use
`desktop/releaseNotice.cjs` instead of the updater below. A packaged build
checks `https://api.github.com/repos/ghood82/jasper-local-assistant/releases`
20 seconds after start-up if a check is due, once a day while Jasper stays open,
and whenever the tester chooses
**Check for Updates…**. If a published (non-draft) release has a newer
SemVer tag such as `v0.1.0-beta.2`, Jasper shows its notes with **Download**
and **Later**. **Download** opens that release's `.dmg` for the Mac's
architecture in the browser. If no matching or universal installer is available,
**View Release** opens the release page. Jasper itself downloads and
installs nothing, and opens only links inside that repository's releases. A
failed background check stays quiet. Development builds never check in the
background. GitHub sees the request's IP address and the `Jasper-Update-Check`
user agent.

To ship an update: raise `version` in `package.json`, build the DMGs, and
publish a GitHub release tagged `v<version>` with the DMGs attached.

## Signed builds: in-app updater

Status: local engineering candidate for the free beta. Feed configuration remains disabled. There is no hosted feed, signed update artifact, real upgrade/recovery result, or public promotion approval in this change.

## User behavior

Open **Jasper Alpha → Check for Updates…** in the macOS application menu. Jasper checks only after **Check for Updates** is selected. A successful check displays plain release notes and offers **Download Update**. Reopen Updates during a request to cancel it or see download progress. Downloads do not install on ordinary quit or relaunch. **Install and Restart** is a separate action; finish conversations and jobs first. The dialog defaults to Later/Close.

Before native installation Jasper checks the cached ZIP size/hash and the application’s release version, source identity, channel, signing identity configuration, architecture metadata and data contract. The owned local agent must report a clean exit after SIGTERM. An active Barehands evaluation helper blocks installation before any helper is stopped: evaluation is unavailable in packaged builds and has no graceful update/recovery contract. A signal-only exit is never accepted as a clean writer shutdown. Jasper never force-kills it for an update. macOS then checks the downloaded application signature through Squirrel; rejection is an error, not a successful install. If native verification fails or its handoff takes longer than three minutes, Jasper closes its proxy, revokes its restart callback, attempts to restore the current helper, and displays recovery guidance. Late native events cannot invoke Jasper’s restart callback after this failure. Another update attempt requires quitting and reopening Jasper. A helper recovery error also instructs the user to reopen the current version. Supervised retries resume even if immediate recovery fails; a still-stopping writer is never replaced before its actual exit. Recovery guidance is queued if another update dialog is already open and is shown after it closes, including Close/Escape.

The explicit **Install and Restart** action authorizes native staging. Electron exposes no cancellation API for that native operation: it can finish staging after a timeout even though Jasper’s restart callback has been revoked. The timeout does not prove whether macOS finished staging or replaced the app; verify the version after reopening. Do not force-stop a native installation that is still progressing.

Current-app signature preflight has a separate 75-second budget, derived from its three subprocess limits (30 + 10 + 30 seconds) plus five seconds of overhead. The metadata network check then gets 30 seconds of its own. Cancel aborts in-flight signature subprocesses with SIGTERM and interrupts archive reads and the dedicated network connections; the operation stays locked until that work settles. Download and pre-install verification have ten-minute outer limits. Archive inspection has its own bounded, inventory-scaled deadline described below. These limits still need cold-cache timing acceptance on supported signed Macs.

Only the native application menu can request updates. There is no renderer update IPC, timer, environment-variable override or download-on-startup path. Development, unsupported-platform and unsigned/unnotarized installations cannot contact a feed. The updater does not change credentials, vault paths or data. It does not enable connectors or other experimental capabilities.

## Mechanism and trust boundaries

This uses pinned `electron-updater@6.8.9` with `autoDownload=false` and `autoInstallOnAppQuit=false`, backed by Electron’s native macOS updater. Bare Electron `autoUpdater.checkForUpdates()` downloads automatically and a staged update applies at next launch, which does not provide the desired user-controlled staging boundary. The pinned adapter defers native staging until `quitAndInstall()`; this exact setting must be rechecked when upgrading the dependency. [Electron autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater), [electron-builder source](https://github.com/electron-userland/electron-builder/tree/master/packages/electron-updater).

The signed application embeds `desktop/update-config.json`. It names an Apple Team ID, bundle identifier, data-compatibility contract, and separate beta/stable feed roots. The current `enabled:false` and blank identities/hosts fail closed. Configuration is an input to a reviewed, newly signed release; editing an installed signed bundle is not a supported setup path. Secrets are never embedded here. Signing ownership and hosting still require the owner’s authorization.

The updater’s dedicated Electron network session allows HTTPS requests only under the selected architecture/channel feed directory. Cross-origin, cross-channel, HTTP and loopback redirects are denied; a separate CDN host is not supported in this initial contract. Relative archive references must resolve inside that directory. The pinned updater opens a private loopback proxy and sets the native feed URL when the download completes, before Jasper’s archive inspection. Squirrel is only asked to fetch it after explicit **Install and Restart**. Cancellation, rejected verification, abandoned downloads on quit, and failed installation close that proxy and its active connections. This local native handoff is separate from the external feed session. We keep App Transport Security enabled and do not set `NSAllowsArbitraryLoads`.

Jasper replaces the dependency’s lazy staging identifier before its first access and removes `x-user-staging-id` from final request headers. It neither reads nor creates `.updaterId`, and does not delete any pre-existing user file. Staged rollout metadata is unsupported and rejected; no persistent install identifier is needed. The dependency can still add a per-request cache-busting nonce, and a hosting service can observe normal request metadata such as IP addresses. These checks are not anonymous networking. The regression fixture captures requests from the pinned provider and real Electron HTTP executor at its mocked OS boundary.

Release notes are unauthenticated feed content displayed before the downloaded application signature is checked. Jasper labels this boundary, removes control/directional characters, limits notes to 1,600 characters and 12 lines with an explicit shortening marker, and keeps its fixed install/restart warning first. Treat the notes as release information, never as authority to share credentials or follow support instructions.

SHA-512 detects damaged or mismatched downloads; it does not independently authenticate a compromised feed. Publisher authentication is the platform code signature, matched against the currently signed application. The current app must pass strict/deep codesign verification, match the embedded Team ID and bundle ID, and be accepted as a Notarized Developer ID application by Gatekeeper before a check. ZIP members are inspected without extraction, with bounded output, and duplicate/path-traversal entries are rejected. Jasper hashes every declared `dist/` member and reads selected identity/config/plist fields; it does not independently hash `desktop/main.cjs`, `server/localAgent.mjs`, or packaged `node_modules` against source. Integrity of those sealed runtime resources is delegated to macOS code-signature verification. The real platform must still reject wrong-signer/tampered artifacts in artifact acceptance.

A reviewed update signed by the same publisher can intentionally move future beta/stable feed roots. The incoming configuration must have `enabled:true` and retain channel, Team ID, bundle identity and data contract, and its feed roots must remain valid HTTPS roots, but their hosts need not equal the previous build’s hosts. An incoming build with updates disabled is rejected with a downloaded-release configuration message; distributing such a transition requires the release owner’s trusted installer. The current update request remains confined to the current signed feed. Any host migration must be part of the owner-approved, signed release; it is not a runtime setting or an authority granted to unsigned metadata.

Beta and stable are distinct signed build channels. The user cannot switch between them in this implementation. A stable build rejects prereleases; a beta build accepts beta or final versions in its own feed. Neither permits a downgrade. A valid older feed after metadata rollback reports that the installed app is current and offers no download; download and install still reject older versions. Metadata and the actual signed bundle must agree on release version; publishing an older ZIP under newer metadata is rejected. Metadata must also match platform/architecture, source SHA, minimum Darwin system version and `dataSchema` contract. `dataSchema:1` denotes the baseline compatibility contract for this first beta, not proof that every storage subsystem shares one schema number. Future storage format changes require a reviewed migration/recovery design before changing this contract. The updater performs no data migrations itself.

## Owner intake and local preparation

Before enabling a channel, the release owner supplies these non-secret values:

- Approved beta and stable HTTPS roots, each ending in `/`, controlled by the publisher; no credentials, URL query secrets or redirects outside its channel directory.
- Developer ID Application Team ID and the final bundle identifier used by the packaging/signing lane.
- The target single architecture (`arm64` or `x64`), supported minimum Darwin version, baseline data contract and previous supported application version.
- Approved plain release notes including data format and recovery limitations.
- Signed/notarized candidate built from the exact reviewed release source, and permission to host/promote it later.

Run the read-only configuration preflight:

```sh
npm run release:updates:preflight
```

It currently exits nonzero because the owner inputs are absent. Even a structurally valid configuration is not reported ready without an actual signed artifact and required inputs.

Once the owner has supplied the values, include the finalized config in the reviewed source, rebuild and sign/notarize the candidate using the existing packaging/signing pipeline. Do not retrofit config into a signed bundle. `package-alpha-mac.mjs` copies the cache-only `desktop/app-update.yml` into `Contents/Resources/app-update.yml`; feed authority remains in the signed config.

Prepare a local update payload using actual paths and the chosen compatibility values:

```sh
node scripts/update-feed.mjs \
  --config=/absolute/path/to/reviewed/desktop/update-config.json \
  --app='/absolute/path/to/signed/Jasper Alpha.app' \
  --arch=arm64 \
  --minimum-app-version=0.1.0-beta.1 \
  --minimum-system-version=24.0.0 \
  --notes=/absolute/path/to/approved-release-notes.txt \
  --output=/absolute/path/to/new-local-feed-directory
```

The version/system numbers above are syntax examples, not a declared supported Mac matrix. `minimum-system-version` uses Darwin kernel semver (`uname -r`), as required by electron-updater, not macOS marketing version. The candidate must be newer than `minimum-app-version`. The command checks the signed bundle, matching embedded config and actual binary architecture, then creates a ZIP containing exactly the `.app` at its root. The general installer ZIP may include notes/parent directories and is not interchangeable with this update ZIP. The output directory must be new; an existing feed is never overwritten. No host upload or signing credential change is performed.

The command writes the ZIP, `beta-mac.yml` or `latest-mac.yml` (JSON-compatible YAML), and `preparation.json`. The report expressly leaves hosted-feed acceptance, real signed upgrade/recovery and public promotion unpassed. The channel document belongs at `<feed-root>/darwin/<arch>/`; the ZIP belongs beside it. Publish immutable versioned ZIPs first and promote metadata only after hosted bytes and target artifact acceptance are approved. Do not expose an unsigned fixture feed to testers.

## Release acceptance still required

Use two separately signed, notarized builds from the same approved publisher in isolated installed-app profiles, with synthetic data and owner-approved network/device use. Retain source SHA, bundle identity, file hashes, macOS/architecture and screenshots or logs of the result.

Before replacement, extract the generated update ZIP into a new disposable directory and run `codesign --verify --deep --strict` and `spctl --assess --type execute --verbose=2` against the extracted `.app`. Record the results and matching identity/hash: this is required evidence that the exact `ditto --norsrc` ZIP round-trip preserves its signature and notarization. Run cold-cache current-app preflight timing on the slowest supported Mac, and record real UI file count/bytes, archive inspection elapsed time and the size of `Contents/MacOS/<CFBundleExecutable>`. Header inspection no longer imposes a launcher-size cap. The locally cached Electron executable measured 33,968 bytes during engineering checks; this is not a packaged Jasper artifact measurement. The unsigned synthetic fixtures below do not satisfy these gates.

1. Install the previous supported build; check shows the new version and accurate notes without downloading. Cancel/close leaves the current version running.
2. Cancel download and interrupt network access; no install or restart occurs. Retry checks/downloads cleanly. Quit and reopen after download without selecting Install; the old version remains active.
3. Install explicitly; the owned helper exits cleanly, new shell/helper source identities match, and synthetic memories/settings/export remain intact. Exercise sleep/wake and offline restart.
4. Reject modified ZIP bytes, wrong publisher signature, wrong bundle, wrong channel/architecture, false newer metadata wrapping an older app, unsupported system/data schema and required intermediate-version bypass.
5. Rehearse helper shutdown timeout, native signature rejection, native handoff with no completion/error event, and helper recovery. Confirm the three-minute watchdog restores the helper or gives an explicit recovery error, prevents a later Jasper restart callback, and requires reopening before retry. Preserve current writes and the previous trusted artifact; a failed attempt must not report a new version. Record any late native staging and the actual version after reopening.
6. Exercise feed outage and blocked redirects. Hosted checksum must match the prepared ZIP. The release owner demonstrates metadata rollback/promotion under the same channel and an incident rollback plan.

Reverting feed metadata stops offering a bad release to older clients; it does not downgrade clients already updated. Recovery for those clients is a higher-version corrective release with compatible data. Never overwrite the vault with a pre-update copy. Returning to an older executable requires a separately reviewed, explicit recovery procedure with proved compatibility and preserved newer writes. Keep previous trusted installers and release manifests, and document any forward-only format transition.

## Local evidence

`npm run test:desktop-updates` covers policy, controller transitions, cancelled/late work, mocked native errors and signatures, independent preflight timing with a cancellable disposable child, helper shutdown, every dialog state, and the pinned provider/HTTP executor/native adapter. It tests persistent identifier suppression, older-feed behavior, revoked late install callbacks, bounded untrusted notes, recovery behind an open dialog, real main-process stop/restore/quit closures with disposable children, and real private-proxy teardown including an open loopback socket. The default verify chain is portable. Before Mac release acceptance, also run `npm run test:desktop-updates:mac`; it adds a disposable 1,001-UI-member ZIP with an 8 MiB synthetic executable whose header-only read is measured, incoming disabled-channel rejection, binary/XML plists, unsafe ZIP entries, hash/identity rejection and interrupted reads, and fails if requested on a non-Mac host. No real update feed, provider account, personal runtime, camera/microphone, signed replacement or public upload is involved. These tests do not replace the real signed-artifact acceptance above. Production dependency inventory and existing desktop startup/build-identity tests run with the pinned dependency changes.

## Release identity and beta versions

The updater reads full SemVer from the verified Jasper build identity and supplies it to the pinned MacUpdater adapter. Numeric Apple bundle fields retain major.minor.patch, while JasperReleaseVersion retains the full beta version. Both app policy and the upstream updater compare the full version before offering an update; a beta.2 update must be newer than beta.1 even when their Apple fields match. The custom adapter installs the standard Electron HTTP executor because the pinned dependency omits it for an injected AppAdapter.

Downloaded UI inventory and file digests are checked directly inside the ZIP, along with archive checksum, metadata, native fields and signing identity. Pinned [yauzl 3.4.0](https://github.com/thejoshwolfe/yauzl) reads one lazy central-directory pass and bounded member streams, instead of spawning one unzip process per file. The inventory permits at most 5,000 files and 256 MiB total UI bytes; archive directory records are bounded to 32 MiB and fewer than 80,000 entries. Inspection starts with 60 seconds, then receives 250 ms per declared MiB and 5 ms per declared file (at most 149 seconds total). Both XML and binary plists remain raw bytes through `plutil`. Only the first 32 decoded executable bytes are retained for Mach-O architecture checks; its stream is closed as soon as that header is complete. The complete ZIP hash and native signature still cover executable integrity. The full archive hash and all UI hashes are re-read before install; a file-stat cache cannot substitute for this check. These checks do not establish publisher authenticity; native code-signature and notarization checks remain separate.

Squirrel's server response format permits replacement with equal native versions ([upstream server contract](https://github.com/Squirrel/Squirrel.Mac#server-support)); electron-updater uses that format for its local install handoff. An actual signed beta-to-beta replacement still requires acceptance on a disposable Mac. No signed installer, configured feed or native replacement has been exercised here.
