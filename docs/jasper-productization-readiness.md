# Jasper Productization Readiness

This document is the buyer/operator checklist for the local-first competitive expansion surfaces.

## Local By Default

- Jasper local-agent binds to loopback and uses the existing action security, rate limits, origin allowlist, injection gate, and audit path.
- Local artifacts stay under the configured Jasper storage root: memories, todos, reminders, meetings, lifelog sessions, workflow templates, audit exports, and Memory Vault exports.
- Native context capture is read-only by default. Clipboard capture requires an explicit `includeClipboard: true` request.
- Screen and camera context are off by default. Analysis is allowed only through an explicit one-shot user request or an active Vision Session.

## Data That Can Leave The Machine

- OpenAI/Gemini actions can send prompts, transcripts, images, or screen/camera frames for the requested task.
- Wave and OB1 actions call their configured APIs only when the connector is configured and the user initiates the action.
- Google Calendar uses the browser-managed OAuth connection when enabled.
- ElevenLabs receives text for speech synthesis only when ElevenLabs output is selected.

## Revocation

- Immediate shutdown: turn on the Trust Center kill switch. It blocks non-trust local-agent actions.
- Jasper-side revoke: use Connections > Revoke to disable all actions for a connector.
- Jasper-side restore: use Connections > Restore to remove local deny rules and return that connector to secure defaults.
- Provider-side revoke: remove API keys from `.env.local`, restart the local agent, and revoke/rotate tokens in the provider account.
- macOS revoke: remove Camera, Screen Recording, Calendar, Accessibility, Automation, and Full Disk Access permissions in System Settings.

## Permission Defaults

- Connector reads default to `allowWhenUserInitiated`.
- Connector writes default to `askEveryTime` in the registry and should either stage internally or require `confirmed: true`.
- Explicit `disabled` policies fail closed before the action handler runs.
- Explicit `askEveryTime` policies return `confirmation_required` unless the request includes `confirmed: true`.
- Restoring a connector removes local overrides; it does not recreate provider credentials or macOS permissions.

## Manual Acceptance Checks

- Native helper: hotkey opens/focuses Jasper, frontmost app/window metadata works with Accessibility allowed, denied permissions report limited metadata, clipboard capture only happens when explicitly requested.
- Vision Sessions: Screen Recording denied returns an explicit permission error, camera denied leaves the session visible but inactive, TTL expiry marks sessions expired, Stop clears active indicators.
- Connections: missing config, permission-required, disabled, restored, connected, and write-confirmation states are visible.
- Workflow templates: seed or teach a workflow, stage/run it, and verify workflow job/audit surfaces reflect the run.
- Lifelog: start, append a note, stop, export, and delete a session; verify the local artifact path is tracked.
- Closure Queue: build, stage, confirm, dismiss, and rebuild; dismissed items should not reappear and confirmed items should preserve status.
- Memory Vault: filter records, inspect provenance, export, archive, hard-delete a memory, and verify related links/source files are removed where tracked.
- Security: kill switch blocks non-trust actions, disabled connector actions fail closed, prompt-injection flagged content cannot trigger writes.
