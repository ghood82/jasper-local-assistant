# OpenAI Realtime Audio Release Gate

Use this gate before changing Jasper's default OpenAI Realtime model, reasoning configuration, wake handoff, interruption behavior, or transcription setup.

## Prerequisites

- Jasper's local agent is healthy and has OpenAI configured.
- The agent is available at `http://127.0.0.1:8899`, or `JASPER_AGENT_URL` points to the active agent.
- macOS `say` and Homebrew `ffmpeg` are available.
- Never pass or print a long-lived OpenAI API key. The matrix requests short-lived client secrets through Jasper's existing local-agent action.

## Model Rollback

When OpenAI refuses the selected model for access reasons, the connect path retries client-secret minting once on `OPENAI_REALTIME_FALLBACK_MODEL`, provided it differs from the selected model. If the fallback is already selected, Jasper makes one attempt. Quota, API-key and unrelated failures are not retried. Jasper constructs the SDK session only after minting succeeds, using the returned model for both transport setup and initial session configuration. The saved model preference is never rewritten.

The failure message reports the requested models actually attempted; it does not infer account-wide entitlement. A rollback success is logged only when the explicit fallback attempt connects. A provider model alias alone is not evidence of a rollback. Stop or a newer voice attempt cancels obsolete work without clearing the newer caller's lock, state or service reference.

## Provider Matrix

Run:

```bash
npm run bench:openai-realtime-audio -- --latency-trials=20 --interruption-trials=20 --timeout-ms=30000
```

The paired matrix alternates model order and verifies:

- GPT-Realtime-2.1 p95 time to first audio is no more than 15% slower than Realtime-2.
- At least 95% exact capture across 20 names, emails, codes, dates, addresses, and mixed letter/number recordings.
- At least 95% interruption success for each model.
- No duplicate response creation after interruption or reconnect.
- Reconnect recovery completes on both models.
- Noise and long-pause resilience recordings are reported separately from the exact-capture denominator.

The recorded set uses two macOS voices because no single installed synthetic voice clearly renders every phrase. Expected text, aliases, case count, and thresholds remain fixed.

For a fast wiring check, use `--quick`. To isolate recorded input, use `--transcription-only`; `--transcript-case=id-one,id-two` narrows that mode while debugging a fixture.

## Electron Wake Matrix

Run the reproducible app-level matrix:

```bash
npm run test:live-wake-audio -- --fake-device
```

This launches isolated Electron instances and injects recorded speech through the browser microphone `MediaStream`. It must pass all three lifecycle paths:

- Inline: `Hey Jasper, what is two plus two?`
- Paused follow-up: `Hey Jasper`, short pause, then `what is three plus three?`
- Bare wake: `Hey Jasper`, followed by silence

For a real-microphone confirmation, run:

```bash
npm run test:live-wake-audio -- --human
```

Press Enter only after each printed `READY` prompt, then speak the displayed phrase.

## Reports

JSON and Markdown evidence is written to `bench-results/`, which is intentionally ignored because it contains machine-specific timings and generated transcripts. Review the report's `gates` object and keep the exact report path in the release record.

Archived local verification from 2026-07-22 (not re-run for the September completion candidates; these report paths and results are historical evidence):

- Provider report: `bench-results/openai-realtime-audio-matrix-2026-07-23T00-40-53-855Z.json`
- Provider result: all gates passed; 20/20 exact capture, 4/4 resilience, 20/20 interruptions for both models.
- Wake report: `bench-results/electron-live-wake-2026-07-23T00-30-57-046Z.json`
- Wake result: inline, paused follow-up, and bare wake all passed in Electron.

The offline `test:openai-realtime` gate drives the actual service and installed
OpenAI `RealtimeSession` SDK through selected-model and fallback minting. Only
provider requests, WebRTC transport, microphone and audio-context boundaries are
mocked; fetch is blocked. Assertions inspect the model delivered by the real SDK
to its transport and initial session configuration. The gate also executes the
actual App caller function bodies with isolated refs and UI/browser boundaries to
check active Stop/reconnect, wake handoff/restart and call-assist replacement.
Cancellation assertions require a distinct cancellation error, not any failure.

These offline tests do not prove provider entitlement, real WebRTC negotiation,
audio quality or a mounted Electron UI flow. The historical reports above are not
acceptance evidence for the September remediation. Fresh authorized live provider
and Mac audio acceptance remain required before release.

The September second remediation also checks same-epoch cancellation and provider
switch during CONNECTING, preserves teardown logs, and publishes a typed actual
rollback model notice. `npm run test:openai-fallback-ui` runs six isolated component
browser cases without an application server, microphone or provider. These cases
plus actual caller-function and production return-wiring checks cover local notice
behavior; they do not establish a full packaged App/provider session.
