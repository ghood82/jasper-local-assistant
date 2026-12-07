# Bundled Mac Help and data-use guidance

Jasper is a standalone Mac app. It currently has no selected website or domain. The application’s **Help → Jasper Help** and **Help → Data Use and Privacy Guidance** commands read files bundled with the app, work without a network connection and do not need a Jasper account. Help is not a hosted website, web product or support submission service.

## Included scope

`desktop/help/index.html` and `help.css` contain getting-started instructions, provider cost/access clarification, voice and permission troubleshooting, factual local/provider data-use guidance, retained archive/export/disconnect distinctions, and deliberate local diagnostics sharing. The guide names missing operator/legal notices and monitored support contacts explicitly. It does not invent an operating entity, address, support schedule, retention duration, final legal terms or Google verification result.

`desktop/offlineHelp.cjs` opens one native window with an in-memory session. It loads only the exact bundled HTML and CSS and allows the named local topic anchors. Page JavaScript, Node access, preload, webviews, development tools, drag navigation, insecure content, popups, redirects, downloads and permissions are disabled or denied. No external link is opened. Page CSP also denies scripts, images, connections, forms, frames and objects. The window does not share the app’s persistent session or expose renderer IPC. Escape closes the Help window. Missing assets produce a local error without a website fallback.

The files live under `desktop/`, which the existing Mac packager includes; the guide has no dependency on the development UI server, `docs/`, external fonts or a provider account. There are no new npm dependencies. The isolated source tests copy the files into the expected packaged resource layout; they do not establish acceptance of a final signed installer.

## Owner work still needed

Before describing a public beta as ready, the owner must finalize the legal operator and actual data notices, audience, supported Mac/provider matrix, monitored support/privacy contacts, response commitments if any, and support-record handling. Review the exact guide against the shipped features and final storage/deletion behavior. Replace missing-details wording only after that information and approval exist. Guidance does not establish legal sufficiency or a staffed support operation.

The standalone app does not need a website to display Help. Two optional external release surfaces have separate requirements:

- If Google production OAuth is selected, Google requires a public homepage on a verified owned domain with links to privacy and terms. Local Help files cannot satisfy that URL requirement. Applicability, scopes, audience and vendor review must be resolved before access is enabled. [Google OAuth policy](https://developers.google.com/identity/protocols/oauth2/policies).
- An in-app updater needs hosted metadata and application artifacts. Those can be separate from a product website. The updater lane keeps its trusted feed configuration disabled until owner inputs and signed update acceptance exist. This lane selects no hosting service, domain or account.

The existing `--policy-only` page generator remains available for a later selected Google/public-policy publication path. Its hosted owner configuration requirements do not prevent local Help from opening. Generating a draft does not publish it, enable Google or authorize external infrastructure. The launch packet documents these distinctions in `docs/jasper-free-beta-launch.md`.

## Validation and remaining acceptance

`npm run test:offline-help` verifies exact resource/navigation boundaries, denied permissions/downloads/popups/subframes, sandbox settings, window reuse/close behavior, missing files, and the packaged directory layout using fake Electron surfaces. `npm run test:offline-help-browser` additionally opens an isolated Chromium instance using only bundled files with networking and page scripts disabled; it checks topic keyboard navigation, dark/narrow layout, disclosure text and absence of external requests. The browser command requires the existing Playwright Chromium runtime and remains separate from the dependency-light Node verify gate. No Jasper application, local agent, personal profile, device or provider is launched for these tests.

Before public acceptance, open both Help menu entries in the exact signed installer on a clean supported Mac while offline. Verify content and styling, keyboard/VoiceOver reading order, Escape/window close behavior, no provider or permission prompts, and that the guide matches the release’s real export/deletion/support controls. Record version/build, artifact hash, Mac/OS and screenshots. Actual packaged acceptance and owner/legal approval remain unpassed until then.

Rollback before release is a source revert. This lane changes no user data or credentials; reverting bundled help requires no data migration. Integrating with the updater/release-identity lanes requires preserving their separate additions to `desktop/main.cjs` and `package.json`.

## Review corrections and native fixture

Jasper installs its own menu before creating the first setup window, so bundled Help is available during setup and startup failures. Closing the main window quits Jasper even if Help remains open. A later asset-access failure preserves a Help window that already loaded successfully. The packager checks required regular Help files in both source and packaged resources. The Node gate dynamically loads Playwright only for its separate browser option.

`npm run test:offline-help-electron` exercises real Electron with a disposable profile and the actual Help controller/menu template. It checks restricted native preferences, a completed stylesheet request, a successful allowed-file read, rejection of an off-allowlist synthetic file and a loopback fixture request, and quit when main closes while Help is open. It launches no Jasper renderer, helper, account, provider or device. The executable must match the checkout's pinned Electron version; `JASPER_ELECTRON_EXECUTABLE` may point to an existing matching binary. This is development evidence; signed clean-Mac, visual/VoiceOver and full startup acceptance remain separate.

Release identity must be integrated before public distribution so About reports the approved release version. Download, policy/OAuth and update hosting retain a named domain/hosting owner role only if that external service is selected; the app's local Help requires no domain.
