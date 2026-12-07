# Agent-First Jasper Without Losing Voice Responsiveness

## Goal

Make Jasper feel more agent-first in execution while preserving the current fast conversational voice experience.

The product rule is:

```text
Conversation stays on the foreground voice path.
Delegated agent work runs on a background mission path.
```

Jasper should respond quickly to the user first, then start longer work asynchronously when the request is actually a delegation.

## Safety Boundary

Current safety checkpoint:

- Branch: `codex-agent-first-voice-safe-prototype`
- Base commit when branch was created: `ec77ba5123ceee00bb36f4da856f9e2c84c8e26b`
- Dirty diff backup: `/private/tmp/jasper-pre-agent-first-prototype.patch`

Do not change the existing live voice providers in the first implementation pass:

- `services/jarvisService.ts`
- `services/openAIRealtimeService.ts`
- `services/liveVoiceTypes.ts`

Those files are part of the latency-sensitive path. Treat them as read-only unless a later voice-specific bug requires a focused fix.

## Existing Foundation

Jasper already has most of the background-agent primitives:

- `computerAction` can call local-agent actions.
- `start_workflow` already starts async workflow jobs.
- `get_workflow_status` already polls those jobs.
- `create_notification`, `claim_notifications`, and `complete_notification` already support durable voice announcements.
- `startWorkflowMonitor()` in `App.tsx` already speaks meaningful workflow status updates without blocking the voice session.
- Permission gates already exist through local-agent security, connector policies, staged writes, and confirmation-required responses.

This means the first agent-first layer should mostly be routing and presentation, not a new agent runtime.

## Proposed Architecture

### 1. Keep The Foreground Voice Loop Fast

The voice loop should only do work that can complete quickly:

- answer conversational questions
- acknowledge delegation
- ask a short clarification
- perform simple local commands
- start a background mission
- report already-available mission status

It should not wait for:

- file scans
- browser validation
- long research
- workflow chains
- specialist-agent analysis
- multi-tool planning
- external API retries

### 2. Add A Mission Handoff Layer

Add a small routing layer that detects delegation-style requests and converts them into background missions.

Examples:

- "Get me ready for my meeting"
- "Handle this for me"
- "Keep an eye on this"
- "Research this and tell me what matters"
- "Fix this but ask before changing anything"
- "Watch the repo and tell me if something breaks"

The handoff should return immediately with a short spoken response:

```text
I’ll start that in the background. I’ll ask before sending or changing anything.
```

Then the background path starts a workflow and lets the existing monitor/notification system report progress.

### 3. Store Mission State Separately From Conversation State

Add a local-agent mission store later, separate from the voice transcript:

```text
.jasper-autonomy/missions/
```

Initial mission fields:

- `id`
- `title`
- `status`
- `intent`
- `source`
- `createdAt`
- `updatedAt`
- `workflowJobId`
- `permissionLevel`
- `spokenSummary`
- `lastUpdate`
- `result`

The voice conversation should reference missions, but not become the mission database.

### 4. Use Existing Workflows First

For the first prototype, route only to existing or nearly-existing local-agent actions:

- meeting prep -> Wave/local memory/calendar reads
- generated app work -> `start_workflow`
- code/project monitoring -> `code_sentinel_*`
- closure/follow-up work -> closure queue actions
- local status checks -> `supervisor_status`, `orchestration_status`, `trust_center_status`

Avoid adding new agent frameworks until the routing layer proves useful.

## First Prototype Scope

Add only one narrow user-visible behavior:

```text
When Jasper hears a delegation request that maps cleanly to an existing async workflow,
it starts the workflow in the background and immediately speaks a short acknowledgement.
```

Suggested first route:

```text
User asks Jasper to create/build/check an app/tool/game/demo
-> start_workflow(agentic_app_creation)
-> startWorkflowMonitor(jobId)
-> spoken progress updates continue asynchronously
```

Why this route first:

- It already exists in the system prompt.
- It already has async workflow support.
- It already has monitor and notification wiring.
- It does not require changing voice provider internals.

Implemented in this branch:

- `utils/agentMissionRouter.ts` classifies only conservative app/tool/game/site/prototype build requests.
- `App.tsx` intercepts typed commands and Gemini 3.5 hybrid voice transcripts before the slower brain turn.
- Jasper speaks an immediate acknowledgement, then starts `start_workflow(agentic_app_creation)` in the background.
- Existing `startWorkflowMonitor()` continues to own spoken progress updates.
- `server/localAgent.mjs` keeps the generated-app Codex path on a Codex-CLI-compatible model by default, and retries with the compatibility model if a newer model is rejected by the installed CLI.
- Duplicate app/tool/game requests are single-flighted by a canonical workflow dedupe key, so repeated wake-word transcripts such as “uh create Frogger” and “Hey Jasper, create Frogger” reuse the same running workflow instead of spawning competing Codex builds.
- Workflow speech is milestone-only: Jasper should acknowledge start, speak meaningful stage/completion/failure updates, and avoid repeated “still building” polling announcements.
- Casual how-to questions such as “How do I build a React app?” stay conversational. The tool prompt tells the model not to start workflows for educational questions, and `App.tsx` blocks accidental `start_workflow(agentic_app_creation)` calls using the latest user utterance.
- `services/openAIRealtimeService.ts` and `services/liveVoiceTypes.ts` remain untouched by this prototype layer.
- `npm run test:agent-mission-handoff` guards the classifier, handoff wiring, and protected provider boundary.

## Implementation Order

1. Add a tiny delegation classifier in the UI layer.
   - Pure function.
   - No model call.
   - Conservative patterns only.
   - If uncertain, do nothing and let normal conversation continue.

2. Add a mission handoff function.
   - Builds the `computerAction` payload.
   - Calls the existing `start_workflow` path.
   - Starts the existing workflow monitor when a job id is returned.
   - Returns a short acknowledgement immediately.

3. Add a small mission status panel or reuse an existing Product Expansion/Workflow surface.
   - Show active/running/waiting/done.
   - Do not turn the main UI into a task dashboard.

4. Add smoke tests.
   - Delegation classifier does not catch normal chat.
   - App/tool creation request routes to async workflow.
   - No provider service files are changed.
   - Typecheck/build pass.

## Latency Rules

- No new model call before the first spoken acknowledgement.
- No workflow polling before the first spoken acknowledgement.
- No local-agent action over 1500ms should block the user without speech.
- No "plan everything" step on casual conversation.
- If the route is uncertain, keep the request conversational.
- If a background job starts, suppress duplicate generic assistant output and let the monitor speak meaningful updates.

## Rollback

If the prototype breaks:

1. Switch back to `main`.
2. Leave the prototype branch untouched for inspection.
3. Reapply the saved dirty diff if needed:

```bash
git apply /private/tmp/jasper-pre-agent-first-prototype.patch
```

No runtime code has to be restored from this document-only pass.

## Success Criteria

The prototype is successful only if:

- Jasper still answers normal voice conversation with the same perceived speed.
- Delegation requests receive an immediate spoken acknowledgement.
- Long work continues in the background.
- Jasper can report progress without interrupting ordinary conversation.
- Sensitive actions still require permission.
- The existing voice provider services remain untouched.
