# How To Create Your Own Jasper

This guide explains how to build your own local-first voice assistant from the
current JASPER implementation in this repository. It is written for a developer
who wants to fork the project, replace the owner-specific setup, and end up
with a working assistant that can speak, listen, remember, show visual context,
and take local actions through a controlled local agent.

If you want to hand this work to another coding agent, use the copy/paste prompt
in `docs/create-your-own-jasper-agent-prompt.md`.

If you want a plain-language planning checklist, use
`docs/building-your-own-jarvis-complete-guide.md`.

JASPER is not just a React chat UI. The current implementation is a voice-first
Mac command center with four major pieces:

- A React/Vite dashboard in the browser.
- A live voice layer using Gemini Live or OpenAI Realtime.
- A Node local agent on `127.0.0.1:8787` for privileged local actions.
- A local-first memory and workflow layer backed by Markdown/JSON storage.

## 1. Understand The Architecture First

Use this map before changing anything:

| Area | Current files | What it owns |
| --- | --- | --- |
| Dashboard app | `App.tsx`, `components/*`, `hooks/*` | UI state, panels, orb mode, wake controls, workflow notifications, camera/screen UX |
| Gemini Live voice | `services/jarvisService.ts` | Gemini Live session, wake mode, active voice mode, Gemini tool declarations, live system prompt |
| OpenAI Realtime voice | `services/openAIRealtimeService.ts` | OpenAI Realtime WebRTC sessions, ephemeral secret request, optional ElevenLabs speech path |
| Runtime voice types | `services/liveVoiceTypes.ts` | Shared voice-provider/session contracts |
| Personality and defaults | `constants.ts` | model defaults, wake-only instruction, voice profiles, global system instruction |
| Self-knowledge | `knowledge/jasperSelfKnowledge.ts` | the implementation-aware description injected into the live prompt |
| Local action client | `utils/computerAgent.ts` | browser-to-local-agent fetch wrapper for `/action` |
| Wake phrases | `utils/wakePhrases.js` | wake-word normalization and matching |
| Local agent | `server/localAgent.mjs` | local HTTP server, action registry, Mac actions, memory, meetings, generated apps, provider calls |
| Security boundary | `server/security/*`, `server/competitiveExpansion.mjs` | kill switch, rate caps, origin allowlist, connector policies, audit events, redaction |
| Workflows | `server/orchestration/*`, `server/workflows/workflowJobs.mjs` | LangGraph workflow shell, async jobs, OpenAI specialists, generated-app checks |
| Generated app missions | `utils/agentMissionRouter.ts` | conservative routing of explicit build/create requests to async workflows |
| Data and memory | `~/Documents/JASPER` by default, or `JASPER_OBSIDIAN_VAULT` / `JASPER_MEMORY_ROOT` | memories, todos, reminders, conversations, meetings, briefing cache, workflow state |

High-level flow:

```text
User voice/browser input
  -> React dashboard
  -> Gemini Live or OpenAI Realtime voice session
  -> tool call
  -> utils/computerAgent.ts
  -> POST http://127.0.0.1:8787/action
  -> server/localAgent.mjs security and permission gates
  -> local files, Mac apps, provider APIs, workflows, or integrations
  -> result back to voice/UI
```

Keep that boundary intact. The browser should not hold raw privileged secrets
or directly mutate the machine. The local agent is the privileged boundary.

## 2. Fork And Run The Baseline

Prerequisites:

- Node.js compatible with the current Vite/React toolchain.
- macOS if you want the local Mac integrations.
- API keys for the voice/model providers you intend to use.

Start from a fork or private copy:

```bash
npm install
cp .env.example .env.local
npm run dev
```

`npm run dev` starts both the Vite app and the local agent. Use
`npm run dev:vite` only when you intentionally want the browser UI without
local-agent features.

Useful run modes:

```bash
npm run dev:gemini
npm run dev:openai
npm run agent
npm run build
npm run verify
```

Confirm the local agent is alive:

```bash
curl http://127.0.0.1:8787/health
curl http://127.0.0.1:8787/security/status
```

If actions fail with `Failed to fetch`, the usual cause is that the local agent
is not running on `127.0.0.1:8787`.

## 3. Configure The Environment

Start with `.env.local`. The practical minimum is one voice provider plus the
local agent.

Core settings:

```bash
GEMINI_API_KEY=...
OPENAI_API_KEY=...

JASPER_AI_PROVIDER=gemini
JASPER_DEFAULT_VOICE_PROVIDER=gemini-live-31

JASPER_TIMEZONE=America/Los_Angeles
JASPER_OBSIDIAN_VAULT=
JASPER_MEMORY_ROOT=
JASPER_KILL_SWITCH=false
```

Provider settings:

```bash
OPENAI_TEXT_MODEL=gpt-5.5
OPENAI_IMAGE_MODEL=gpt-image-1
OPENAI_REALTIME_MODEL=gpt-realtime-2.1
OPENAI_REALTIME_FALLBACK_MODEL=gpt-realtime-2
OPENAI_REALTIME_REASONING_EFFORT=low
OPENAI_REALTIME_VOICE=cedar

ELEVENLABS_API_KEY=
ELEVENLABS_VOICE_ID=
ELEVENLABS_TTS_MODEL=eleven_flash_v2_5
ELEVENLABS_OUTPUT_FORMAT=mp3_44100_128
ELEVENLABS_SPEED=1.0
```

The current runtime defaults in `constants.ts` and `server/localAgent.mjs` use
`gpt-image-1` if `OPENAI_IMAGE_MODEL` is not set. If your `.env.example` has
been changed for a newer image model test, choose the model your account and
SDK version support.

Optional integrations:

```bash
GOOGLE_CLIENT_ID=...
# Calendar only: explicit developer opt-in under npm run dev, never artifact builds.
JASPER_EXPOSE_CLIENT_OAUTH_CONFIG=1

WAVE_MCP_URL=https://mcp.wave.co
WAVE_MCP_ACCESS_TOKEN=...
WAVE_API_BASE_URL=https://api.wave.co/v1
WAVE_API_TOKEN=...

JASPER_CODE_SENTINEL_REPOS=/path/to/repo-a,/path/to/repo-b
JASPER_CODE_SENTINEL_AUTOSTART=0
```

For mobile/PWA use, serve through HTTPS. Browser microphone access and Add to
Home Screen require HTTPS on real devices.

## 4. Replace The Owner-Specific Pieces

Before you make a public or shared build, scrub the personal defaults.

Personalize these first:

- `constants.ts`: assistant name, system instruction, voice profiles, model
  defaults, wake-only instruction.
- `knowledge/jasperSelfKnowledge.ts`: what your assistant says it is, what it
  can do, where memory lives, what models and integrations it uses.
- `utils/wakePhrases.js`: wake phrases and normalization.
- `App.tsx`: default calendar labels, UI defaults, localStorage keys if you
  want a clean product namespace.
- `server/localAgent.mjs`: calendar aliases, built-in routines, app allowlists,
  generated-app settings, storage defaults, provider defaults.
- `README.md` and docs: any setup instructions that mention a specific owner,
  company, or local-only demo assumptions.

Run this after changing wake phrases:

```bash
npm run test:wake
```

The self-knowledge file matters because it is injected into the live system
prompt by `buildLiveSystemInstruction()` in `services/jarvisService.ts`. If you
only change README copy, the running assistant may still describe the old
implementation.

## 5. Choose Your Voice Path

The app separates the live voice transport from the tool/image provider.

Available voice-provider modes are defined by `VoiceProviderMode` and the
provider selection logic:

- `gemini-live`
- `gemini-live-31`
- `gemini-live-35-elevenlabs`
- `openai-realtime`
- `openai-realtime-elevenlabs`

Gemini path:

- Main implementation: `services/jarvisService.ts`.
- Uses Gemini Live for wake listening, active sessions, audio streaming, and
  Gemini-compatible tool declarations.
- Uses `GEMINI_LIVE_FUNCTION_DECLARATIONS` for callable tools.

OpenAI path:

- Main implementation: `services/openAIRealtimeService.ts`.
- Uses the local agent to mint an ephemeral OpenAI Realtime client secret.
- Does not expose the raw `OPENAI_API_KEY` to the browser.
- Can use native OpenAI audio or text output spoken through ElevenLabs.

When adding a new voice path, keep the interface in `services/liveVoiceTypes.ts`
small and compatible with the current app. Do not mix provider credentials into
frontend code.

## 6. Keep The Local Agent As The Action Boundary

Local actions go through `server/localAgent.mjs`. The current agent exposes:

- `GET /health`
- `GET /security/status`
- `GET /memory-graph`
- `POST /action`

The local agent binds to `127.0.0.1`, checks a localhost origin allowlist, runs
the local security gate, applies connector permissions, records audit events,
redacts sensitive errors, and then dispatches to `handleAction()`.

When adding a new action, use this pattern:

1. Define the action behavior and risk level. Decide whether it is read-only,
   local write, external write, or provider call.
2. Add a capability entry in the `capabilities` array in
   `server/localAgent.mjs`.
3. Implement a focused handler function in `server/localAgent.mjs` or a small
   module imported by it.
4. Add a `case` in `handleAction()`.
5. If it is callable by voice, add it to the `computerAction` action list in
   `services/jarvisService.ts`.
6. Pass through any required arguments in `utils/computerAgent.ts`.
7. For external connectors or writes, update `server/competitiveExpansion.mjs`
   so connector status, revoke/restore, and `askEveryTime` behavior stay
   honest.
8. For high-risk or rate-sensitive actions, update
   `server/security/actionSecurity.mjs`.
9. Add or extend a smoke test under `scripts/`.

Prefer staged writes for anything external:

```text
first call -> confirmed: false -> return confirmation_required or staged result
second call after explicit user confirmation -> confirmed: true -> perform write
```

## 7. Set Up Local Memory

By default, the local agent stores data under:

```text
~/Documents/JASPER
```

You can override that with:

```bash
JASPER_OBSIDIAN_VAULT=/path/to/your/vault
# or
JASPER_MEMORY_ROOT=/path/to/your/jasper-data
```

The current storage layout includes:

- `.jasper/memories.json`
- `.jasper/todos.json`
- `.jasper/reminders.json`
- `.jasper/conversations.json`
- `.jasper/meetings.json`
- `.jasper/morning-briefings.json`
- `memory/index.md`
- `memory/log.md`
- `memory/people`
- `memory/projects`
- `memory/decisions`
- `memory/meetings`
- `Memories`
- `Todos`
- `Reminders`
- `Meetings`
- `Morning Briefings`
- `Conversations`

The assistant uses `memoryAction`, `listTodos`, `meetingRecorder`, and
morning-briefing tools to reach this layer. Optional OB1/Open Brain can mirror
or search memory when configured, but local memory should remain the source of
truth for a personal build.

Memory tests to keep passing:

```bash
npm run test:conversation-memory
npm run test:memory-search
npm run test:morning
```

## 8. Decide Which Integrations Your Build Needs

Start small. A useful personal Jasper can run with voice, memory, todos,
calendar reads, screen/camera snapshots, and a few local app actions.

Common integration options:

| Integration | What to configure | Notes |
| --- | --- | --- |
| Google/Gemini | `GEMINI_API_KEY` | Needed for Gemini Live and Google/Gemini tool mode |
| OpenAI | `OPENAI_API_KEY`, model env vars | Needed for OpenAI Realtime, helper text, image generation, specialists |
| ElevenLabs | `ELEVENLABS_*` | Optional spoken voice layer |
| Google Calendar | `GOOGLE_CLIENT_ID`, `JASPER_EXPOSE_CLIENT_OAUTH_CONFIG=1` | Developer flow under `npm run dev` only; disabled in every artifact build. Public users can use Mac Calendar. |
| macOS Calendar | macOS Calendar permission | Local helper reads/writes Mac calendars |
| Messages | Full Disk Access for reads, Automation for sends | Keep sends staged/confirmed |
| Camera/screen | Browser Camera and macOS Screen Recording permission | One-shot analysis and explicit Vision Sessions are separate |
| Map view | none | MapLibre street map with OpenFreeMap tiles from `tiles.openfreemap.org` (no account or key), falling back to a dependency-free coordinate view; place lookup may use public Wikidata coordinates when coordinates are not supplied |
| Wave | `WAVE_MCP_*`, `WAVE_API_*`, optional desktop launch settings | Meeting search/transcripts and confirmed writeback |
| OB1/Open Brain | OB1 MCP env vars | Optional semantic/shared memory |
| Generated app workflows | local Codex CLI, optional Claude Code | Runs inside `generated-apps/`, not the main repo |

For Mac permissions, document the exact permission needed and make failure
messages explicit. Do not silently degrade sensitive integrations.

## 9. Preserve Voice Responsiveness

The current design rule is:

```text
Foreground conversation stays fast.
Long-running agent work runs in the background.
```

Use this split:

- Fast path: answer, ask a short clarification, run simple tool calls, start a
  background workflow.
- Background path: generated apps, browser validation, repairs, long research,
  workflow chains, code/project monitoring, specialist analysis.

The generated-app handoff is handled by `utils/agentMissionRouter.ts` and the
async workflow actions:

- `start_workflow`
- `get_workflow_status`
- `list_workflow_jobs`
- durable notifications from `server/workflows/workflowJobs.mjs`

This is important because the assistant should not hold a live voice turn open
while Codex, browser validation, or repair loops run.

## 10. Use Existing Workflows Before Adding New Agent Frameworks

The current orchestration layer already includes:

- LangGraph workflow shell in `server/orchestration/langGraphRuntime.mjs`.
- Async workflow job store in `server/workflows/workflowJobs.mjs`.
- OpenAI Agents SDK specialists in `server/orchestration/openaiSpecialists.mjs`.
- Adapter readiness checks in `server/orchestration/adapters.mjs`.

Existing workflows:

- `generated_app_check`
- `agentic_app_creation`
- `workflow_template` through Teach Jasper mode

Before adding another framework, expose a workflow through the existing local
agent boundary and make it observable through workflow status, notifications,
and audit events.

## 11. Keep Security Product-Grade

The current security posture is part of the product, not a side detail.

Keep these controls:

- Local agent binds to loopback.
- Frontend origins are allowlisted.
- `JASPER_KILL_SWITCH=true` blocks non-trust local-agent actions.
- Rate caps protect higher-risk actions.
- Provider and local-agent errors are redacted.
- Connector permissions can be `disabled`, `askEveryTime`, or
  `allowWhenUserInitiated`.
- External writes should require explicit confirmation.
- Screen, camera, Messages, Calendar, and Automation permissions are surfaced
  as permissions, not assumed.
- Generated app/code work stays inside `generated-apps/`.
- Terminal access remains scoped and allowlisted.

Useful checks:

```bash
npm run test:security
curl http://127.0.0.1:8787/security/status
```

Before shipping or sharing a fork:

- Remove personal email/calendar aliases.
- Confirm no third-party map SDK credentials or account-specific defaults are
  bundled unless your build intentionally ships that provider and has review
  evidence.
- Remove real provider keys from all files.
- Document what data can leave the machine for each connector.
- Test the kill switch.
- Test disabled connector behavior.

## 12. Verification Checklist

For a normal customization pass, run:

```bash
npm run typecheck
npm run test:security
npm run test:wake
npm run test:morning
npm run test:conversation-memory
npm run test:memory-search
npm run test:jasper-routing
npm run test:agent-mission-handoff
npm run build
```

For a broader release pass:

```bash
npm run verify
```

Manual smoke test:

1. Start `npm run dev`.
2. Open the app.
3. Check `http://127.0.0.1:8787/health`.
4. Arm wake listening.
5. Say your wake phrase.
6. Confirm the active voice session starts.
7. Ask for the current time.
8. Ask to list todos.
9. Save a test memory.
10. Search for that memory using different wording.
11. Trigger one read-only local action.
12. Trigger one staged write action and confirm it only writes after approval.
13. Test camera or screen only if the permission prompt and visible state are
    clear.
14. Run one async workflow, then confirm progress and completion are reported
    without blocking conversation.

Use `docs/wake-regression-checklist.md` after changing wake behavior, voice
startup, reset behavior, or morning briefing delivery.

## 13. Suggested Build Order For Your Own Assistant

Build in this order:

1. Get the unmodified fork running with `npm run dev`.
2. Replace identity, wake phrases, self-knowledge, and UI labels.
3. Configure one voice provider and prove wake plus active conversation.
4. Configure local memory in your chosen vault/root.
5. Add calendar/todo/reminder basics.
6. Add camera/screen analysis with explicit permission UX.
7. Add your first custom local action.
8. Add connector status/revoke/restore for any external service.
9. Add a smoke test for your custom action.
10. Add background workflows only after the fast voice path is stable.
11. Run `npm run verify`.
12. Write your own operator README with exact setup, permissions, and revoke
    steps.

The main engineering principle is simple: keep the assistant conversationally
fast, keep privileged actions behind the local agent, and make every memory,
connector, and workflow observable enough that a non-developer can recover it.
