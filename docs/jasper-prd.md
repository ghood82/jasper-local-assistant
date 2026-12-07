# Jasper Product Requirements Document

Last updated: 2026-09-05
Status: Requirements proposal; owner decisions in section 13 remain open
Scope: The Jasper product as a whole (v1 = first paid-beta-quality release)

## How This Document Relates To Existing Docs

This PRD defines *what Jasper is and what it must do*. It is the parent
document for the narrower plans already in the repo:

- `docs/jasper-commercial-readiness-prd.md` - packaging, distribution,
  installer, billing, OAuth verification, and release operations. This PRD
  does not restate those requirements; it references them.
- `docs/jasper-productization-readiness.md` - the buyer/operator posture
  checklist for local-first behavior.
- `docs/ui-overhaul-plan.md` and `docs/jasper-presence-audit.md` - presence
  and interface direction.
- `JASPER_FULL_REGRESSION_TEST_PLAN.md` - the manual regression gate that
  acceptance criteria below map onto.

This document proposes product intent; it does not override implemented security
controls or approved release gates. Resolve disagreements with narrower docs
before implementing the affected requirement. Open commercial choices in
section 13 require owner approval.

## 1. Summary

Jasper is a local-first, Mac-first personal AI operating layer. It gives one
person a single voice-and-screen presence that can see what they are working
on, remember what matters, and act on their machine and their accounts -
with local storage and explicit disclosure of the context sent to connected
providers.

Jasper is not a chatbot with plugins. The product thesis is that the
assistant runs *on the user's machine*, holds its state in the user's own
file system, and treats every action that leaves the machine or changes
something as a governed, visible, revocable event.

The v1 product is: a signed Mac app that a non-developer installs, connects
to their own AI provider account, and then uses all day by voice for
memory, calendar, email triage, meetings, tasks, documents, and safe local
computer control.

## 2. Problem

Three problems compound today:

1. **Assistants have no context.** Cloud assistants cannot see the screen,
   the local files, the running app, or the last three weeks of the user's
   actual work, so their help stays generic.
2. **Assistants that do have context are not trustworthy.** Anything with
   screen, microphone, mail, and shell access is a serious surface. Most
   products ask for that access with no visible policy, no audit trail, and
   no way to revoke one capability without losing the product.
3. **The tools that solve 1 and 2 are built for builders.** Jasper has
   packaged alpha and in-product setup paths, but a clean installation and
   production connector access still need acceptance evidence for people
   without developer tooling.

Jasper's job is to deliver deep local context *and* legible control *and* a
setup a non-developer can complete.

## 3. Vision And Positioning

**Vision:** the computer becomes conversational. A person speaks to Jasper
the way they would speak to a capable assistant sitting next to them, and
Jasper has the context to answer and the permission model to act.

**Positioning:** local-first personal AI command center for macOS.

Evaluate Jasper against cloud chat assistants, macOS assistants, automation
tools, meeting tools, and agent frameworks using the same criteria: voice
response, available local context, task completion, consent and revocation,
provider data disclosure, and setup effort. Comparative product claims need
current hands-on evidence before publication.

Jasper's defensible position is the combination: **live voice presence +
local context + local memory + a governed action layer**, with durable state
staying on the user's Mac and requested context sent to the selected provider.

## 4. Users And Jobs To Be Done

### 4.1 Primary: the solo operator

A founder, consultant, executive, creator, or senior IC who runs their own
day on a Mac. Technical enough to install an app and approve permissions;
not willing to maintain a dev environment.

Jobs:

- "Tell me what my day looks like and what I actually need to decide."
- "Remember this so I do not have to write it down."
- "Triage my inbox and draft the replies; I will approve them."
- "Capture this meeting and give me the commitments I made."
- "Look at what is on my screen and help me with it."
- "Do this on my machine so I do not have to click through it."

### 4.2 Secondary: the power user / developer

Wants provider choice, local project folders, generated-app workflows, code
tooling connectors (Codex CLI, Claude Code, Code Sentinel), and the ability
to customize Jasper's behavior and prompts.

### 4.3 Tertiary: the privacy-constrained professional

Therapist, lawyer, clinician, researcher. Will adopt only if a local-only
profile genuinely exists: local model or minimal-egress configuration,
explicit disclosure of everything that leaves the machine, and exportable
proof of what was stored.

### 4.4 Future: the small-team admin

Wants policy control over connectors, providers, retention, and external
writes for a handful of seats. Out of scope for v1; the permission model
must not foreclose it.

## 5. Product Principles

1. **Local first.** Data stays on the machine unless a user-initiated
   feature needs an external provider. Storage root defaults to
   `~/Documents/JASPER`.
2. **The local agent is the privileged boundary.** The browser UI holds no
   raw privileged secrets in production builds. Privileged work happens in
   the loopback-bound agent behind an origin allowlist.
3. **Reads are cheap, writes are confirmed.** Connector reads default to
   `allowWhenUserInitiated`. Writes default to `askEveryTime` and must be
   staged or explicitly confirmed.
4. **Progressive permissioning.** Ask at the moment of need, explain why,
   and offer revoke in the same surface.
5. **Visible control.** Trust Center, connector state, audit events, and the
   kill switch are first-class product surfaces, not settings trivia.
6. **Repair over blame.** When setup breaks, Jasper states what is wrong and
   offers a one-click repair or the exact next user approval step.
7. **No technical setup burden.** Users approve access; they do not register
   OAuth clients or paste secrets to reach core value.
8. **Presence, not a window.** Jasper is ambient - wake word, orb, HUD - and
   should feel like something present rather than an app to be opened.

## 6. Current Repository State

Source inventory checked against `main` at `da1fe2e` on 2026-09-05. These
surfaces exist in source; this is not deployment, hardware-test, or commercial
acceptance evidence. Open PRs and unpublished work are not counted as released.

Present in the repository:

- **Runtime:** React/Vite dashboard on localhost plus a Node local agent on
  `http://127.0.0.1:8787` exposing a single governed `/action` endpoint
  (the action catalog is the source of truth), `/health`, and `/security/status`.
- **Voice:** Gemini Live and OpenAI Realtime live-voice routes, optional
  ElevenLabs output, wake-phrase listener, voice profiles, presence shell.
- **Capability model:** a capability catalog (live voice, local agent,
  trust center, memory vault, vision, generated apps, workflow jobs,
  calendar, messaging, email, Wave meeting memory, documents, mobile
  companion, HomeKit) grouped into setup profiles (Core, Creator, Operator,
  Developer, Privacy First, Full) with per-capability readiness scoring.
- **Security:** origin allowlist, action-level permission policies, rate
  caps, prompt-injection gate, secret redaction in logs, audit events,
  `JASPER_KILL_SWITCH` emergency stop, connector revoke/restore.
- **Memory:** local memory records with provenance, memory graph, search,
  conversation-session memory, archive/hard-delete, export.
- **Context:** native context capture (frontmost app/window, clipboard only
  on explicit request), screen capture, camera vision sessions with TTL.
- **Operator surfaces:** Gmail connector with staged actions, macOS Calendar
  helper, Messages, Teams staged replies, todos, reminders, closure queue,
  morning briefing, meeting recorder, lifelog sessions.
- **Automation:** workflow templates, workflow jobs, recorded workflows,
  autonomy core, LangGraph orchestration, OpenAI specialists, Wave and OB1
  connectors, generated-app create/serve/validate/stop.
- **Mobile:** installable PWA shell, mobile pairing codes, Home Intercom
  gateway on `127.0.0.1:8791` behind Google sign-in plus a rotating pairing
  code.
- **Offboarding:** local data inventory, per-group archive/reset, uninstall
  panel.

Known gaps blocking a commercial v1 (detail in the commercial readiness
PRD): signed/notarized distribution and an update channel have no accepted
release evidence; production Google OAuth and commercial account/billing
decisions remain open. Setup, support diagnostics and offboarding have source
implementations, but require acceptance on a clean Mac for an external-user
release. Native signing/notarization is deferred in the current work plan; it
remains a proposed paid-beta gate rather than an active implementation task.

## 7. Scope

### 7.1 In scope for v1

Everything required for a non-developer on macOS to install Jasper, connect
their own AI provider, and use the Core and Operator profiles safely every
day: presence and live voice, memory, local context, calendar, email triage,
meetings, tasks, documents, governed local actions, trust surfaces, mobile
companion, onboarding, and offboarding.

### 7.2 Out of scope for v1

- Windows and Linux.
- Mac App Store distribution and Apple in-app purchase.
- Team/admin policy management and multi-seat.
- Jasper-funded model usage. Users bring their own provider account or key.
- Jasper Cloud storage of user email, screen, meeting, or memory content.
- Fully unattended autonomy. Autonomy stays proposal-and-approve in v1.
- Removing advanced surfaces (terminal, self-repair, background capture).
  They stay, gated behind explicit admin toggles.

## 8. Capability Requirements

Each capability states the user story, requirements, the data boundary
(what leaves the machine), and acceptance criteria. `MUST` is v1-blocking;
`SHOULD` is strongly desired but can slip.

### C1. Presence And Live Voice

*"I say Jasper's name and it is there."*

- MUST support at least one live-voice provider end to end (Gemini Live and
  OpenAI Realtime today) with provider selection in Settings.
- MUST support a wake phrase that starts a session without touching the
  keyboard, and an explicit sleep/stop that ends capture.
- MUST show unambiguous state at all times: idle, listening, thinking,
  speaking, error. Listening state must be visible from across the room.
- MUST fail loudly and recoverably: a dropped realtime socket surfaces a
  named error and a one-click reconnect, never silent deafness.
- MUST support barge-in - the user speaking interrupts Jasper's playback.
- SHOULD support voice profiles and an ElevenLabs output route.
- SHOULD degrade to text chat when no voice provider is configured.

Data boundary: audio and transcripts go to the selected voice provider
during an active session. Nothing is sent while asleep.

Acceptance: wake -> response begins in under 2.0s p50 on a supported Mac;
sleep verifiably stops capture (no provider traffic); the regression plan's
Wake Listener and Voice/Audio sections pass.

### C2. Local Agent Runtime

*"The powerful part runs on my machine."*

- MUST bind to `127.0.0.1` only and enforce a localhost origin allowlist.
- MUST expose health, runtime status, and security status endpoints.
- MUST start automatically with the user's session (login item or managed
  helper) and restart cleanly after crash or update.
- MUST detect a stale or mismatched agent version against the UI and offer
  repair rather than failing obscurely.
- MUST apply rate caps per action class.
- MUST keep all privileged provider credentials on the agent side in
  production builds.

Data boundary: none by itself.

Acceptance: `curl http://127.0.0.1:8787/health` returns ok after a fresh
install with no terminal use; killing the agent surfaces a UI banner with a
working restart control; `npm run test:security` passes.

### C3. Trust Center And Action Governance

*"I can see everything it can do, and stop it."*

- MUST provide a single Trust Center showing every connector, its setup
  state, risk level, whether it leaves the machine, and its current action
  policy.
- MUST support three policies per action: `disabled`, `askEveryTime`,
  `allowWhenUserInitiated`, with reads defaulting to user-initiated and
  writes defaulting to ask.
- MUST fail closed: a disabled policy blocks before the handler runs; an
  ask policy returns `confirmation_required` unless the request is
  explicitly confirmed.
- MUST provide connector revoke and restore, where restore returns secure
  defaults and does not silently recreate credentials or OS permissions.
- MUST provide a kill switch that blocks all non-trust actions immediately.
- MUST write an audit event for every action attempt, allowed or blocked,
  and support exporting the audit log.
- MUST redact secrets from logs, diagnostics, and support bundles.
- MUST gate untrusted content: text pulled from email, web, or documents
  cannot itself trigger a write action.
- SHOULD surface a plain-language "what Jasper did today" review.

Acceptance: with the kill switch on, every non-trust action returns a
blocked result and an audit event; a revoked connector's actions fail
closed; a prompt-injection-flagged email cannot trigger a send.

### C4. Memory Vault

*"It remembers what matters and I can see all of it."*

- MUST store memory records locally under the configured storage root with
  provenance (source, capture time, originating session).
- MUST support create, search, retrieve-context, update, archive, and hard
  delete, where hard delete also removes tracked links and source files.
- MUST support export of memory records to a portable file.
- MUST let the user browse and filter everything stored, with no hidden
  memory class.
- MUST persist conversation-session memory so a new session can continue a
  prior thread.
- SHOULD maintain a memory graph and surface related records during a
  conversation.
- SHOULD support retention rules per memory class.

Data boundary: record content is sent to the model provider when it is used
as context for a request. Storage is local.

Acceptance: a memory created by voice is retrievable by voice in a later
session; hard delete removes the record and its tracked artifacts; export
produces a file the user can open outside Jasper.

### C5. Vision And Local Context

*"Look at what I am looking at."*

- MUST keep screen and camera capture off by default.
- MUST support one-shot analysis of the screen or camera on explicit user
  request, and time-limited vision sessions with a visible active indicator
  and TTL expiry.
- MUST support read-only native context capture (frontmost app and window
  metadata), with clipboard content captured only on an explicit opt-in
  request.
- MUST return an explicit, actionable permission error when macOS Screen
  Recording, Camera, or Accessibility permission is missing - never a silent
  empty frame.
- MUST clear active-capture indicators when a session stops or expires.
- SHOULD support gesture control as an optional, off-by-default input.

Data boundary: captured frames and extracted context go to the selected
model provider for the requested analysis only.

Acceptance: denied macOS permissions produce named errors with a link to
the right System Settings pane; stopping a vision session removes the
indicator and blocks further frames.

### C6. Operator Surfaces: Calendar, Email, Messaging

*"Run my day without me clicking through five apps."*

Calendar:

- MUST read macOS Calendar events and create events on user request.
- MUST show which calendar an event will land on before writing.

Email (Gmail first):

- MUST support account connection through a production-verified OAuth flow
  that the user completes in-product (see commercial readiness PRD).
- MUST support digest read, thread read, and classification.
- MUST stage every outbound action - reply, send, archive, label - for
  explicit confirmation. No silent sends, ever.
- MUST support disconnecting an account and deleting its stored tokens.

Messaging:

- MUST support reading recent Messages and staging outbound messages behind
  confirmation.
- SHOULD support Teams staged replies where configured.

Data boundary: message and event content is sent to the model provider for
summarization, classification, and drafting on user request.

Acceptance: no outbound message or email can be sent without a confirmed
action; disconnecting an account removes its tokens from local state.

### C7. Meetings And Lifelog

*"Capture the meeting and tell me what I committed to."*

- MUST support meeting capture with idle/recording/paused/processing states
  and an unmistakable recording indicator.
- MUST produce a summary and extracted action items, and write them to
  memory and the task surfaces on user acceptance.
- MUST support lifelog sessions: start, append events, stop, summarize,
  export, delete, with the local artifact path visible to the user.
- SHOULD support the Wave connector for externally captured meeting memory
  and ingest those sessions into Jasper memory.
- MUST make consent and local law the user's explicit decision: Jasper
  states that recording may require the consent of others and never starts
  capture without a user action.

Acceptance: a recorded meeting yields a summary plus action items that can
be promoted to todos; deleting a lifelog session removes its local artifact.

### C8. Documents

- MUST support creating, listing, updating, and exporting local documents
  (including `.docx`) under the storage root.
- SHOULD support Obsidian-backed storage as an alternative vault root.

### C9. Tasks, Reminders, And The Daily Loop

- MUST support todos and reminders created by voice, listed on the
  dashboard, and completed by voice or click.
- MUST support a morning briefing that assembles calendar, tasks,
  reminders, and headlines, and can be replayed or reset.
- MUST support a closure queue that proposes end-of-day loose ends and
  supports stage, confirm, and dismiss, where dismissed items do not
  reappear.

Acceptance: the regression plan's Todos, Reminders, and Morning Routine
sections pass.

### C10. Local Computer Actions

*"Just do it on my machine."*

- MUST support opening apps and URLs, running Shortcuts, and system info.
- MUST treat terminal commands, Jasper self-repair/self-modification,
  background capture, external writes, and provider-data actions as
  high-risk capabilities that are individually toggleable in Admin Controls,
  default to off or ask, and are always audited.
- MUST never run a high-risk local action derived from untrusted content
  without explicit user confirmation naming the exact command.
- SHOULD support a diagnostics-backed self-repair path for known local-agent
  failure modes.

Acceptance: with terminal actions disabled, a terminal request is refused
with a clear explanation and an audit event; enabling it requires an
explicit Admin Controls toggle.

### C11. Workflows, Autonomy, And Generated Apps

- MUST support workflow templates and recorded workflows that a user can
  teach, review, stage, and run, with job status visible and every step
  audited.
- MUST keep autonomy proposal-and-approve in v1: Jasper may prepare and
  stage work, but a human confirms anything that writes externally or
  changes the machine.
- SHOULD support generated-app workflows (create, serve, validate, stop)
  and code-tooling connectors for the developer profile.
- SHOULD support multi-specialist orchestration where it measurably improves
  results, with the routing visible in logs.

Acceptance: a workflow run produces a job record and audit trail; no
autonomy path can complete an external write without confirmation.

### C12. Mobile Companion And Home Intercom

- MUST provide an installable PWA shell for a paired phone.
- MUST require a paired device to authenticate (Google sign-in plus a
  rotating six-digit pairing code) before it can reach Jasper.
- MUST expose only the dedicated intercom gateway externally; the local
  agent port stays private.
- MUST keep intercom messages and reply audio in process memory, expiring
  automatically, and never write them to Jasper memory.
- MUST require HTTPS through a trusted tunnel or reverse proxy for any
  non-localhost access.
- SHOULD support approving staged actions from the phone.

Acceptance: an unpaired device cannot reach any intercom endpoint; the
local agent port is not exposed by the intercom launcher.

### C13. HomeKit And Local Control

- SHOULD support reading and setting a configured HomeKit thermostat as the
  first local-control surface, behind confirmation for writes.

### C14. Onboarding And Capability Profiles

*"Ten minutes from download to first useful answer."*

- MUST let the user pick a profile (Core, Creator, Operator, Developer,
  Privacy First, Full) and set up only what that profile needs.
- MUST show per-capability readiness with the concrete missing item and a
  one-click or exactly-described next step.
- MUST complete provider setup in-product: account connection where an
  official flow exists, API key entry where it does not. No `.env.local`
  editing on the normal path.
- MUST request macOS permissions progressively, at the moment of first need,
  with a plain-language reason.
- MUST provide setup diagnostics that name the failure and the repair.
- MUST never leave the user at a dead end that requires a terminal.

Acceptance: a clean Mac with no developer tooling reaches a first
successful voice interaction in under 10 minutes without Terminal.

### C15. Offboarding

- MUST provide a local data inventory grouped by category with sizes and
  paths.
- MUST support archiving or resetting selected data groups.
- MUST support full uninstall guidance: remove app, helper, login item,
  local data, and instructions for revoking provider-side tokens and macOS
  permissions.

Acceptance: after a full reset, no Jasper-owned data remains under the
storage root and the inventory reports empty.

## 9. Non-Functional Requirements

### 9.1 Performance

Proposed v1 targets on a supported Apple Silicon Mac; to be validated and
adjusted after a measurement pass:

- Wake phrase to Jasper audible response: under 2.0s p50, under 3.5s p95.
- Dashboard cold load: under 3s.
- Local agent action round trip (local-only action): under 250ms p95.
- Memory search over 10k records: under 500ms p95.
- Idle CPU with the wake listener active: under 5% on one performance core.

### 9.2 Reliability

- A provider outage degrades one capability, not the app.
- The local agent recovers from crash without user intervention.
- Local writes are atomic; a crash mid-write must not corrupt the vault.
- Versioned migrations run for local data and connector manifests on update.

### 9.3 Security And Privacy

- Loopback binding, origin allowlist, rate caps, injection gate, redaction,
  audit, kill switch - all per section C3.
- No user email, screen, meeting, or memory content in any Jasper-operated
  cloud service for the default product.
- Telemetry and diagnostics are opt-in, redacted, and reviewable before
  send.
- Secrets never appear in the browser bundle, logs, or support bundles.

### 9.4 Accessibility

Jasper began as an accessibility tool; this is a requirement, not a
courtesy.

- MUST be fully operable by voice alone for the Core profile.
- MUST be fully operable by keyboard alone, with visible focus.
- MUST meet WCAG 2.1 AA contrast for all text and state indicators, and
  never encode state in color alone.
- MUST respect reduced-motion preferences in the presence/orb layer.
- MUST work with VoiceOver for primary flows.
- MUST NOT be presented as certified assistive technology or a medical
  device.

### 9.5 Compatibility

- macOS versions: current and one prior major release.
- Apple Silicon required for v1; Intel support is best-effort.
- Browsers for the dashboard: current Chrome/Chromium and Safari.

### 9.6 Observability

- User-visible: audit events, connector status, job status, session logs.
- Operator-visible: a redacted support bundle the user can generate and
  share, containing versions, permission matrix, connector states, and
  recent errors - never content or secrets.

## 10. Proposed Release Plan

These are proposed product milestones, not release assignments or approval to
merge, deploy, enable features, purchase services, or change provider accounts.

| Release | Audience | Gate |
| --- | --- | --- |
| R0 Controlled alpha | Hand-picked testers | Direct-download build installs on a clean Mac (macOS warning acceptable if documented in plain language); Core profile works; kill switch and audit verified |
| R1 Paid private beta | Paying early users | Signed + notarized build, update channel, in-product provider setup, production Google OAuth for Gmail, support bundle, offboarding, billing |
| R2 Commercial launch | Public | Full Operator profile, accessibility pass, published security posture, incident and rollback process, documented SLAs for support response |
| R3 Pro / team | Small teams | Admin policy over connectors and retention, multi-seat entitlement |

Packaging, signing, notarization, update-channel, billing, and OAuth
verification requirements are specified in
`docs/jasper-commercial-readiness-prd.md`.

## 11. Proposed Success Metrics

Targets below have no measured baseline yet. Collecting usage metrics requires
an approved, opt-in data plan; this document does not authorize telemetry.

Activation:

- Percentage of installs that complete setup and reach a first successful
  voice interaction. Target: 70% at R1.
- Median time from install to first successful interaction. Target: under
  10 minutes.

Engagement:

- Days active per week per user. Target: 4+ at R2.
- Voice sessions per active day. Target: 5+.
- Percentage of users with at least two connectors configured. Target: 60%.

Value:

- Memories created and later retrieved (retrieval rate is the real signal).
- Staged actions confirmed vs. abandoned - a high abandon rate means Jasper
  is drafting the wrong thing.
- Week-4 retention. Target: 40% at R2.

Trust:

- Percentage of users who open Trust Center at least once. Target: 50%.
- Kill-switch activations (investigate every one).
- Zero incidents of an unconfirmed external write.

Quality:

- Wake-word false accept and false reject rates.
- Local agent crash rate per active day.
- Percentage of sessions with a provider error surfaced to the user.

## 12. Risks And Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| An agent with screen, mail, and shell access is a high-value target | Severe | Loopback-only, origin allowlist, injection gate, write confirmation, per-action policy, audit, kill switch, published security posture |
| Prompt injection from email/web/docs drives a write | Severe | Untrusted-content gate blocks writes originating from untrusted text; writes require confirmation naming the exact effect |
| Google OAuth verification for restricted scopes is slow or denied | Blocks email capability at R1 | Start verification early; ship Gmail as a post-verification unlock; keep the rest of the Operator profile independent of it |
| Apple signing/notarization and Gatekeeper friction | Blocks non-developer install | Obtain Developer ID early; treat `codesign`/`spctl`/notarization as R1 release gates |
| Provider API breakage (realtime voice APIs move fast) | Core capability outage | Two live-voice providers, pinned models with fallback, contract tests (`test:openai-realtime`, `test:presence-contracts`) |
| Bring-your-own-key raises the activation bar | Lower conversion | Account-based connection where official flows exist; make key entry a guided 60-second step; show cost expectations honestly |
| Feature surface is very wide relative to team size | Quality dilution | Profiles gate what a user sees; R1 ships Core + Operator polished, everything else stays behind Developer/Full |
| Recording and capture raise legal/consent exposure | Legal | Never auto-record; explicit indicators; in-product consent language; local storage by default |
| Local-first limits cross-device value | Competitive | Mobile companion via paired intercom rather than cloud sync; revisit optional encrypted sync post-R2 |

## 13. Open Decisions

These remain owner decisions. Completing this document does not select a
commercial account model, provider default, price, or release date.

1. **Account layer.** Does R1 require a Jasper account for entitlement, or
   can licensing be device-local? Affects billing, support, and the "no
   cloud" story.
2. **Default provider.** Ship with Gemini or OpenAI as the recommended
   default, and what is the honest expected monthly cost we quote?
3. **Local model option.** Does Privacy First mean "minimal egress with a
   hosted provider" or "runs a local model"? The second is a much larger
   commitment and should be decided before we market the profile.
4. **Pricing.** One-time license, subscription, or subscription with a
   local-only tier? Bring-your-own-key changes what the subscription buys.
5. **Autonomy ceiling.** Which, if any, actions may run unattended after
   R2, and what evidence would justify raising the ceiling?
6. **Wave/OB1 dependency.** Are these first-class connectors for external
   users or developer-profile extras?
7. **Windows timing.** Non-goal for v1, but committing to "never" versus
   "after R2" changes architecture decisions in the local agent now.

## 14. References

- `README.md` - runtime, security model, quick start
- `docs/jasper-commercial-readiness-prd.md` - packaging and commercial ops
- `docs/jasper-productization-readiness.md` - local-first posture checklist
- `docs/jasper-new-user-setup.md` - current setup path
- `docs/ui-overhaul-plan.md`, `docs/jasper-presence-audit.md` - presence
- `JASPER_FULL_REGRESSION_TEST_PLAN.md` - manual regression gate
- `SECURITY.md` - vulnerability reporting
