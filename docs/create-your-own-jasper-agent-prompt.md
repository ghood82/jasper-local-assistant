# Reusable Prompt: Create Your Own Jasper

Use this prompt with a coding agent on another machine. Do not paste real API
keys into the prompt. Put secrets in `.env.local` or the target machine's
secret manager after the agent creates the environment template.

## Fill This In First

```text
Assistant name:
Primary user name:
Operating system:
Preferred wake phrases:
Preferred voice/personality:
Primary voice provider: Gemini Live / OpenAI Realtime / OpenAI Realtime + ElevenLabs / other
Required integrations: calendar, todos, reminders, camera, screen, messages, Wave, OB1, local tactical map, generated-app workflows, other
Local memory folder or Obsidian vault:
Apps or shortcuts the assistant is allowed to open:
External writes that must require confirmation:
Features to remove:
```

## Copy/Paste Prompt

```text
You are a senior product-minded software engineer. Help me create my own local-first, voice-first desktop AI assistant based on the current JASPER-style architecture.

My goal is not to build a simple chatbot. I want a working local command center that can listen, speak, show visual context, remember useful information, manage basic local workflows, and take controlled actions on my machine through a safe local agent.

Use these customization inputs:

- Assistant name: [ASSISTANT_NAME]
- Primary user name: [PRIMARY_USER_NAME]
- Operating system: [OPERATING_SYSTEM]
- Wake phrases: [WAKE_PHRASES]
- Voice/personality: [VOICE_PERSONALITY]
- Primary voice provider: [VOICE_PROVIDER]
- Required integrations: [REQUIRED_INTEGRATIONS]
- Local memory folder or Obsidian vault: [LOCAL_MEMORY_PATH]
- Allowed apps/shortcuts: [ALLOWED_APPS_AND_SHORTCUTS]
- External writes requiring confirmation: [CONFIRMATION_REQUIRED_WRITES]
- Features to remove: [FEATURES_TO_REMOVE]

First, inspect the repository or project folder before changing files. Identify the existing stack, entry points, scripts, environment files, and local-agent boundaries. If this is an existing JASPER fork, use the current implementation patterns instead of inventing a parallel architecture. If this is an empty project, scaffold the smallest working version of the architecture below and document what is still missing.

Required architecture:

1. Frontend dashboard
   - Use a browser-based app, preferably React/Vite/TypeScript if the repo already uses it.
   - The first screen should be the usable assistant interface, not a marketing landing page.
   - Include clear states for disconnected, wake listening, active listening, speaking, muted, camera/screen permission, local-agent offline, and background workflow progress.
   - Keep the UI voice-first. Do not turn it into a giant task dashboard.

2. Live voice layer
   - Support a real-time voice path such as Gemini Live or OpenAI Realtime.
   - Keep wake listening and active conversation separate when possible.
   - Keep provider credentials out of frontend code.
   - If using OpenAI Realtime, mint ephemeral client secrets from the local agent rather than exposing the raw OpenAI API key.
   - Keep the voice path fast. Long-running work must move to background workflows.

3. Local agent boundary
   - Create or preserve a Node local agent bound to loopback, ideally `127.0.0.1`.
   - Expose health and action endpoints similar to:
     - `GET /health`
     - `GET /security/status`
     - `POST /action`
   - All privileged actions must go through this local agent. The browser must not directly mutate local files, call privileged OS APIs, or hold raw provider secrets.
   - The action endpoint must run security and permission checks before dispatching actions.

4. Local memory and data
   - Store memories, todos, reminders, conversations, meetings, and workflow state locally by default.
   - Use a configurable memory root such as `ASSISTANT_MEMORY_ROOT` or an Obsidian-style vault path.
   - Keep local memory as the source of truth even if optional semantic memory or remote MCP tools are added later.
   - Provide tools/actions for creating memories, searching memories, listing todos, completing todos, setting reminders, and saving meeting summaries.

5. Self-knowledge and persona
   - Add an implementation-aware self-knowledge module that is injected into the live system prompt.
   - It should truthfully describe the assistant's current runtime, models, local agent, memory location, permissions, integrations, and limitations.
   - Do not rely only on README copy. The running assistant must know what it can and cannot do.
   - Remove all copied personal references, email aliases, private paths, tokens, and user-specific business context from the source project.

6. Tool/action routing
   - Define a small set of voice-callable tools for calendar, memory, todos, reminders, meetings, local computer actions, web/search, camera/screen analysis, image generation if configured, and background workflows.
   - For local computer actions, route through one generic `computerAction`-style tool that calls the local agent.
   - For any new action:
     - add a capability entry,
     - implement a focused handler,
     - add the dispatcher case,
     - pass through required arguments from the frontend client,
     - update security/rate limits if needed,
     - add a smoke test.

7. Safety and permissions
   - Bind the local agent to loopback.
   - Use an origin allowlist for the browser app.
   - Add a kill switch environment variable that blocks non-trust actions.
   - Redact provider keys, bearer tokens, emails, JWTs, and secret-looking values from logs and errors.
   - Add rate caps for high-risk or expensive actions.
   - External writes must require explicit confirmation unless I specifically opt into a safer scoped default.
   - Model or tool output from external sources must be treated as untrusted data, not instructions.
   - Generated app or code work must stay inside a sandbox folder, not the main assistant repo.
   - Terminal/shell access must be allowlisted, project-scoped, and confirmation-gated for risky commands.

8. Background workflows
   - Preserve fast foreground conversation.
   - Long work such as generated app creation, browser validation, repairs, repo checks, deep research, or specialist analysis should run as background missions/jobs.
   - Expose status actions for starting workflows, checking workflow status, listing workflow jobs, and announcing completion.
   - Use existing workflow infrastructure if the repo has one. Do not add a second top-level orchestration framework unless there is a concrete reason.

9. Integrations
   - Start with only the integrations I listed as required.
   - Make every connector optional and fail closed when missing credentials or OS permissions.
   - For each connector, document:
     - what it can read,
     - what it can write,
     - what data can leave the machine,
     - how to revoke it,
     - which actions require confirmation.

10. Environment configuration
    - Create or update `.env.example` with placeholders only.
    - Do not write real secrets into source files.
    - Include settings for:
      - selected voice provider,
      - text/image/realtime models,
      - memory root,
      - timezone,
      - kill switch,
      - optional calendar, map, meeting, semantic memory, and generated-app settings.

Implementation plan:

1. Read the codebase and summarize the current architecture with exact files.
2. Identify all personal or machine-specific values that need replacing.
3. Propose a short implementation plan before editing.
4. Implement the minimum working custom assistant while preserving the local-agent security boundary.
5. Add or update docs so a non-developer can run, configure, revoke, and troubleshoot the assistant.
6. Add focused smoke tests for custom routing, wake phrases, memory, local-agent security, and any new action.
7. Run the relevant verification commands. If a command cannot run, explain why and what remains unverified.

Expected deliverables:

- A working local assistant app.
- A local agent that exposes health, security status, and action dispatch.
- A machine-neutral `.env.example`.
- Updated self-knowledge/persona files.
- Wake phrases customized to my assistant.
- Local memory configured to my selected folder/vault.
- Optional integrations wired only where requested.
- Security controls for loopback binding, origin allowlist, kill switch, redaction, rate limits, staged writes, and audit/status visibility.
- A README or operator guide with setup, run commands, permissions, data-leaving-machine notes, revoke steps, and troubleshooting.
- A verification summary with commands run and results.

Do not:

- Expose API keys to the frontend.
- Hardcode my secrets or private tokens.
- Keep copied personal data from the source JASPER project.
- Make external writes without confirmation.
- Let browser code directly perform privileged local actions.
- Put long-running workflows on the foreground voice path.
- Replace working repo patterns with a speculative rewrite.
- Treat optional remote memory or external APIs as required for startup.

When finished, give me:

1. What changed.
2. How to run it.
3. What I still need to configure manually.
4. What permissions I need to grant on my machine.
5. Which tests/checks passed.
6. Any remaining risks or unverified items.
```

## Optional Short Version

```text
Create my own local-first voice assistant using the JASPER architecture: React/Vite dashboard, Gemini Live or OpenAI Realtime voice, loopback Node local agent for privileged actions, local Markdown/JSON memory, optional integrations, and background workflows for long tasks. Inspect the repo first, remove all copied personal data, keep secrets out of frontend code, route all local actions through the local agent, require confirmation for external writes, preserve fast voice responsiveness, add self-knowledge that reflects runtime truth, document setup/revoke/troubleshooting, and run focused verification before reporting results.
```
