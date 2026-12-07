# Jasper Agent Orchestration Plan

## Goal

Add LangGraph, OB1/Open Brain, OpenAI Agents SDK, and future Mastra adapter support in a way that makes Jasper more reliable and extensible without replacing the existing Gemini Live voice loop or weakening the local-agent safety boundary.

The target architecture is:

- Gemini Live remains the voice/wake/audio layer.
- `server/localAgent.mjs` remains the only local action boundary.
- LangGraph becomes the durable workflow controller for multi-step jobs.
- OB1/Open Brain becomes the optional shared long-term memory layer.
- OpenAI Agents SDK provides OpenAI-native specialist agents for structured outputs, guardrails, and tracing.
- Mastra can be added later as a TypeScript agent workbench only if it earns its place and passes commercial dependency gates.

## Current Foundation

Already implemented:

- macOS LaunchAgent starts Jasper local agent automatically at login.
- Local agent supervises Jasper UI and generated app servers.
- Safe Terminal access is routed through allowlisted `terminal_command`.
- Generated app/tool/game/code project sandbox exists under `generated-apps/`.
- Codex is the default generated static project builder inside the sandbox; Claude Code remains available through the explicit `claude_code_project` fallback action.
- Generated apps can be served locally and smoke-tested.

Current dependency state:

- `@langchain/langgraph`
- `@langchain/core`
- `@openai/agents`
- `zod`
- `@ai-sdk/openai`

Mastra is intentionally not bundled in the direct-download alpha dependency
graph. The adapter registry can still report whether `@mastra/core` is installed
in a developer environment, but the commercial alpha should not carry unused
optional dependencies that add audit or licensing burden.

## Ownership Boundaries

### LangGraph: Workflow Controller

LangGraph owns multi-step workflow order, state, retry behavior, checkpoints, and approval gates.

Use it for:

- meeting transcript -> summary -> action items -> approval -> todos/reminders
- generated app -> serve -> smoke test -> repair request
- morning briefing -> gather inputs -> compose -> cache
- terminal investigation -> inspect -> propose -> confirm -> run
- future self-modification supervision

Do not use LangGraph for:

- every voice utterance
- wake detection
- simple one-shot tool calls
- direct local computer mutations

### OB1/Open Brain: Shared Long-Term Memory

OB1 owns optional shared semantic memory outside Jasper's current Obsidian/JSON memory.

Use it for:

- semantic search over saved memories
- cross-agent memory shared by Jasper, Codex, Claude Code, and other tools
- long-term project/person/preference retrieval
- importing external knowledge sources later

Do not make OB1 required for Jasper startup. If OB1 credentials are missing or the service is down, Jasper should fall back to the existing local memory system.

### OpenAI Agents SDK: OpenAI Specialist Layer

OpenAI Agents SDK owns OpenAI-native specialist tasks.

Use it for:

- strict meeting-summary extraction
- memory fact extraction
- terminal-command safety review
- generated-app critique
- briefing polish
- OpenAI tracing for these specialist runs

Do not use it to replace Gemini Live voice. Do not let OpenAI Agents directly call local computer actions. They return structured recommendations; the local agent executes only after policy checks.

### Mastra: Optional TypeScript Agent Workbench

Mastra is useful for TypeScript-native helper agents, workflows, evals, scoring, MCP wiring, and agent development ergonomics.

Use it after LangGraph/OpenAI/OB1 integration if:

- Jasper needs reusable helper agents with local developer ergonomics.
- We want eval/scorer workflows around generated apps.
- We want MCP tool workbench behavior.
- LangGraph alone becomes too low-level for day-to-day helper-agent development.

Do not introduce Mastra as a second top-level orchestrator. LangGraph remains the workflow controller.
Do not bundle Mastra in commercial alpha builds until a concrete shipped feature
needs it and the dependency/audit review is clean.

## Stage 1: Adapter Registry

Add a new server module:

```text
server/orchestration/adapters.mjs
```

Responsibilities:

- expose `getOrchestrationStatus()`
- detect installed packages with dynamic `import()`
- report environment readiness
- never throw on missing optional credentials
- keep all framework-specific code out of `localAgent.mjs`

Add local-agent action:

```json
{
  "action": "orchestration_status",
  "args": {}
}
```

Response shape:

```json
{
  "ok": true,
  "message": "Orchestration adapters checked.",
  "adapters": {
    "langGraph": { "installed": true, "ready": true },
    "openaiAgents": { "installed": true, "ready": false, "reason": "Missing OPENAI_API_KEY" },
    "ob1": { "configured": false, "ready": false },
    "mastra": { "installed": false, "enabled": false, "reason": "Optional package not bundled in alpha" }
  }
}
```

Acceptance criteria:

- Jasper can answer "what orchestration systems are available?"
- Missing API keys do not break startup.
- Build passes.

## Stage 2: LangGraph Workflow Shell

Add:

```text
server/orchestration/langGraphRuntime.mjs
```

Initial workflow:

```text
generated_app_check
```

Flow:

1. Load generated project manifest.
2. Serve project if needed.
3. Smoke test URL.
4. Return structured status.
5. If failed, produce a repair recommendation only. Do not edit yet.

Add local-agent action:

```json
{
  "action": "run_workflow",
  "args": {
    "workflow": "generated_app_check",
    "projectId": "codex-smoke-test"
  }
}
```

Response shape:

```json
{
  "ok": true,
  "workflow": "generated_app_check",
  "status": "passed",
  "steps": [
    { "id": "load_project", "status": "passed" },
    { "id": "serve_project", "status": "passed" },
    { "id": "smoke_test", "status": "passed" }
  ],
  "url": "http://127.0.0.1:4101/"
}
```

Acceptance criteria:

- Existing `serve_code_project` and `smoke_test_code_project` continue working.
- `run_workflow` is only used for multi-step flows.
- Workflow does not touch files.

## Stage 3: OpenAI Agents SDK Specialists

Add:

```text
server/orchestration/openaiSpecialists.mjs
```

Initial specialists:

- `meeting_extractor`
- `memory_fact_extractor`
- `generated_app_reviewer`
- `terminal_safety_reviewer`

Add local-agent action:

```json
{
  "action": "run_specialist",
  "args": {
    "specialist": "generated_app_reviewer",
    "input": {
      "projectId": "codex-smoke-test"
    }
  }
}
```

Rules:

- Use Zod schemas for outputs.
- Return structured JSON only.
- No local mutations.
- No direct Terminal use.
- If `OPENAI_API_KEY` is missing, return a clear unavailable status.

Acceptance criteria:

- Generated-app reviewer can inspect project files and return JSON findings.
- Meeting extractor can replace raw prompt parsing later without changing the UI response shape.
- Existing OpenAI image/vision paths remain untouched.

## Stage 4: OB1/Open Brain Adapter

Add:

```text
server/orchestration/ob1Client.mjs
```

Configuration:

```text
OB1_SUPABASE_URL
OB1_SUPABASE_ANON_KEY
OB1_THOUGHTS_TABLE=thoughts
```

Initial actions:

```json
{
  "action": "ob1_search",
  "args": { "query": "Jasper generated app preferences", "limit": 5 }
}
```

```json
{
  "action": "ob1_capture",
  "args": {
    "text": "User prefers generated apps to be served locally automatically.",
    "metadata": { "source": "jasper", "category": "preference" }
  }
}
```

Rules:

- OB1 is optional.
- No existing memory migration in this stage.
- Reads first, writes second.
- Existing Obsidian/JSON memory remains source of truth until OB1 proves reliable.

Acceptance criteria:

- Without credentials, actions return `ok: false` with a helpful setup message.
- With credentials, search/capture work without impacting existing memory.

## Stage 5: Mastra Workbench Evaluation

Add Mastra only if the first four stages show a concrete gap.

Candidate use:

- generated-app quality scorer
- reusable helper agents around app generation
- MCP workbench for future tools
- eval harness for generated app outputs

Initial Mastra action, if added:

```json
{
  "action": "mastra_score_generated_app",
  "args": { "projectId": "codex-smoke-test" }
}
```

Rules:

- Mastra does not own top-level routing.
- Mastra actions are called by LangGraph or explicit local-agent actions.
- Do not add Mastra Cloud dependency in local v1.

Acceptance criteria:

- Mastra produces useful scoring or helper behavior that is not already simpler in plain TypeScript.
- If it does not, leave Mastra installed but unused or remove it.

## Stage 6: Workflow Expansion

After the shells prove stable, add workflows in this order:

1. `generated_app_check`
2. `generated_app_repair_plan`
3. `meeting_to_actions`
4. `memory_capture_review`
5. `morning_briefing_pipeline`
6. `terminal_investigation`

Each workflow must:

- define clear input/output JSON
- avoid direct local mutations except through existing local-agent actions
- log steps
- support safe failure
- keep simple user requests off the workflow path

## Safety Rules

- The local agent remains the only local mutation boundary.
- No framework gets raw shell access.
- No framework writes outside its approved sandbox.
- No generated project may create `.env`, `.git`, `node_modules`, `dist`, `package-lock.json`, hidden files, shell scripts, or binary files.
- Terminal commands stay allowlisted.
- Messages/calls/files/reminders keep their existing confirmation and policy behavior.
- Missing optional services must degrade cleanly.

## Test Plan

Run after each stage:

```bash
node --check server/localAgent.mjs
npm run build
npm run test:autonomy
```

Runtime checks:

```bash
curl -s http://127.0.0.1:8787/health
curl -s -X POST http://127.0.0.1:8787/action \
  -H "Content-Type: application/json" \
  -d '{"action":"supervisor_status","args":{}}'
```

Stage-specific checks:

- `orchestration_status` reports all adapters.
- `run_workflow` can check a generated app.
- `run_specialist` returns schema-valid output.
- `ob1_search` and `ob1_capture` fail gracefully without credentials.
- `mastra_score_generated_app`, if added, proves useful before further investment.

## Rollback Plan

- Each adapter is optional and dynamically loaded.
- If a dependency causes runtime problems, disable the corresponding action first.
- Remove framework imports from adapter modules only; do not touch voice or local-agent core actions.
- Keep generated app, terminal, supervisor, and LaunchAgent features independent of this orchestration stack.

## Source References

- LangGraph JS install and overview: https://docs.langchain.com/oss/javascript/langgraph/install
- OpenAI Agents SDK TypeScript docs: https://openai.github.io/openai-agents-js/
- Mastra core/storage/workflow docs: https://mastra.ai/en/reference/core/mastra-class
- OB1/Open Brain repository: https://github.com/NateBJones-Projects/OB1
