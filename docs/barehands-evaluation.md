# Barehands evaluation

The restored board and Python helper are based on Jared Rhodenizer's
[Barehands](https://github.com/jaredrhod/barehands), whose included NOTICE declares
CC BY-NC-SA 4.0. Keep those notices. This integration remains noncommercial
evaluation only; it is not approval to include Barehands in a paid Jasper release.

The evaluation is disabled by default. For an owner-authorized local evaluation,
build with `JASPER_ENABLE_BAREHANDS_EVALUATION=1 npm run build`, then launch the
unpackaged desktop with the same environment variable. It remains disabled in a
packaged application. Cmd/Ctrl+Backslash toggles the evaluation overlay. The board
still waits for **Enable camera and hands** before loading its camera frame and
starting the helper. Changing the environment or allowing the camera are runtime
actions, separate from this source completion.

The desktop launches the fixed `/usr/bin/python3` interpreter with a private
configuration and random launch token. The child binds loopback port zero and
reports its actual port plus a random readiness nonce over its owned stdout pipe.
No bearer token is sent to a port probe. Missing Python, invalid readiness, early
exit and shutdown fail closed. The helper starts only after explicit camera or
OBS render action. IPC accepts the trusted main frame with exact origin checks.

OBS opens a separate app-owned, sandboxed window with an ephemeral session, no
preload, no device permissions, no external requests and no window navigation.
The primary token stays in that owned window's temporary fragment; it is never
passed to the OS default browser. Helper requests reject foreign Host/Origin
values; scene, notes, media and commands require authentication. CLI helpers
require explicitly set `JASPER_BAREHANDS_API_URL` and `JASPER_BAREHANDS_TOKEN`;
absent credentials fail before making a request. An unavailable stage returns
404 rather than serving the helper directory.

The helper reads Sample notes and a dedicated
`<desktop userData>/barehands-evaluation/notes` directory. It does not mount the
profile storage root or an external vault. Existing notes are not moved or copied.
Its generated `config.json` remains in `barehands-evaluation`; optional
`mood.json` and `wave.json` are read from that same directory. Scene state and
commands remain in memory. Notes exclude hidden files, instructions named
CLAUDE.md, symlinks and paths outside their configured roots. Media stays under
the helper's media directory. Scene state expires after 30 seconds without a
tracker, and command/payload sizes are bounded. These evaluation files require
explicit offboarding inventory treatment; this change does not delete them.

Every gesture mode requires an acknowledged agent session before camera,
tracking or commands start. A denied or uncertain request has no local fallback.
Flick-right shows a pending save; only a successful `create_memory` response with
a memory ID shows **Remembered**. Save and undo replies are correlated per card.
Undo targets that acknowledged memory, even when another card was saved later.
Denied or missing replies report an unconfirmed/unknown result. Check Jasper
before retrying an unknown write; server-side idempotency across app restarts is
not provided. Pending results are not retained after closing the board. One board
instance accepts up to 128 save requests before it must be reopened.

Ordinary `npm run build` excludes `vendor/barehands/ui`, including its model and
WASM files. Every build also emits `dist/jasper-evaluation-policy.json` with
schema `jasper.evaluation-policy.v1` and the same evaluation boolean that feeds
the renderer's build flag. Packaging requires an explicit false policy and no
stage assets before changing package outputs. Missing, corrupt or true policy
rejects packaging, including an evaluation bundle whose stage file was removed.
Run an ordinary build to replace stale evaluation output. This metadata is a
build-consistency check, not cryptographic artifact integrity. The release
identity lane must include it in the emitted-asset manifest. Evaluation remains
disabled in a packaged application regardless of a saved preference.

Unknown desktop main-process exceptions/rejections now produce a generic error
dialog and close Jasper after bounded owned-process shutdown. Owned local-agent
and evaluation helpers receive SIGTERM concurrently, then SIGKILL if the shared
supervisor grace expires; their exit receipts precede successful shutdown. The
fatal ceiling includes the supervisor grace plus six seconds for escalation and
exit confirmation. Normal Quit waits for the same drain and offers an explicit
choice if a helper does not confirm exit. Only known network error codes with
network syscalls retain narrow transient handling. Unknown rejected work is not
safe to resume automatically: expected operational failures belong in local
catch/recovery handlers. Release integration retains PR72's full stopping UI,
shared budget and drain, adding the evaluation child to it. Normal-build burn-in
remains a release acceptance check.

Asset provenance: the vendored vision bundle is byte-identical to the installed
`@mediapipe/tasks-vision@0.10.35` bundle; the three WASM binaries are also identical.
The loader JS differs only in whitespace. This package's metadata declares
Apache-2.0; that does not relicense Barehands. The local hand model was preserved
from the original Jasper commit (its earlier worker referenced Google's MediaPipe
hand-landmarker float16/1 model URL); commercial model provenance was not newly
approved. All restored copies stay within the evaluation directory. The stage's
Three imports use the installed pinned Three 0.184.0 package, and evaluation
builds include its LICENSE.

Validation for the review remediation uses temporary files, real disposable
loopback helpers, mocked desktop/process and camera APIs, and isolated browser
fixtures. `npm run test:barehands` covers the helper, file jails, launch handshake,
package policy, save acknowledgements, fatal shutdown and tracker cleanup;
`npm run test:barehands-ui` starts a private test server without loading project
.env and blocks nonfixture network/device activity. The separate
`npm run test:barehands-assets` enables only the harness's local vendored assets
and runs the two existing real-stage/local-model cases: synthetic canvas model
inference and explicit camera action followed by a mocked permission denial.
Only the test server's exact origin is allowed; no device is opened. Neither
browser command changes the normal build/package evaluation flag. They do not prove physical
hand tracking, macOS camera permission, native cursor control, OBS capture,
signed packaging or a clean-Mac installation. Those require separate acceptance.
Claude exact-SHA review remains required before push.
