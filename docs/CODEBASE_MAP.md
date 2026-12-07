# Jasper Codebase Map

A plain-English tour of how Jasper fits together. Paths are relative to the repo root.

## The three processes

| Process | Entry point | What it does |
|---|---|---|
| **Browser UI** (React + Vite + Tailwind) | `index.tsx` → `App.tsx` | Voice sessions, dashboard, orb mode, settings, the ⌘J command bar. |
| **Local agent** (Node, `127.0.0.1:8787`) | `server/localAgent.mjs` | The only process allowed to touch the Mac, files, keys, and AI providers. |
| **Desktop shell** (Electron) | `desktop/main.cjs` | Packages the UI and starts the helper; auto-updates, offline help, quit handling. |

## How a spoken request becomes an action

1. **Voice model**: Gemini Live (`services/jarvisService.ts`) or OpenAI Realtime (`services/openAIRealtimeService.ts`) hears the user. Both get the same tool list, `GEMINI_LIVE_FUNCTION_DECLARATIONS` in `services/jarvisService.ts`.
2. **Tool call**: `App.tsx` → `handleToolCall` → `handleToolCallCore` switches on `ToolName` (`types.ts`).
3. **Local agent**: `utils/computerAgent.ts` `executeLocalAgentAction()` POSTs `{action, args}` to `/action`.
4. **Two safety gates**:
   - `server/security/actionSecurity.mjs`: kill switch, rate caps, and risk level.
   - `server/competitiveExpansion.mjs` `beforeAction`: per-action policy (Off / Ask / On), set in Admin Controls.
5. **Dispatch**: `dispatchAction()` in `server/localAgent.mjs` runs the handler.

## Main areas

### Voice and presence
- `services/`: live voice providers, OpenAI Realtime preferences, and personality.
- `hooks/`: wake/session lifecycle, captions, meeting recorder, and morning briefing.
- `utils/wakePhrases.js`, `utils/voiceProviderPreference.ts`: wake words and the voice picker.
- `components/VoiceFirstOrbMode.tsx`: the full-screen orb ("voice-first") experience.
- `components/JasperEye3D.tsx` (three.js), `components/ProfessionalJasperEye.tsx` (shared eye shader, the `EyeBehavior` mood engine and a lightweight WebGL eye) and `components/JarvisOrb.tsx` (CSS eye): the Jarvis-style eye. It takes a `mood` (sleeping, listening, thinking, working, speaking, confused, error) and a wake pulse. See `docs/jasper-eye-3d.md`. The transcript panel (off by default, docks left) and its QA checklist are in `docs/transcript-panel-qa.md`.

### Dashboard shells
- `components/experience/JasperExperienceRoot.tsx` picks the shell. Classic is `components/JasperDashboardShell.tsx`; Presence is `components/experience/JasperPresenceShell.tsx`.
- `components/dashboardNavigation.ts` holds the Classic sidebar (9 daily links), the one Settings home's sections, and the search bar's page matching. Old view ids such as `voice` or `trust` open the matching Settings section.
- `components/CapabilityControlCenter.tsx`: capability views (voice, brain, tools, memory, trust, …).
- `components/experience/CommandBar.tsx`: **⌘J command bar**. It works everywhere, including orb mode.

### Mac control (voice-first OS)
- `server/mac/macControl.mjs`: a catalog of about 40 typed Mac commands (sound, media, apps, windows, keyboard, clipboard, display, Wi-Fi, files, System Settings, power). Every command runs through `execFile` (no shell). User text is escaped through `server/appleScriptStrings.mjs`, and paths are confined to the home folder. Power and Trash commands need `confirmed: true`.
- `server/files/userFiles.mjs`: the `list_files`, `read_file` and `write_file` actions behind the voice `files` tool (`utils/userFiles.ts`). Confined to Downloads, Documents and Desktop, checked again after following links; hidden files, secret-looking names and Jasper's own folders stay closed. Word, RTF and ODT are read with macOS `textutil`, PDF with PDFKit. Saving asks first (`write_file` is askEveryTime), never replaces a file without `overwrite`, and backs up what it replaces to `File Backups` in Jasper's data folder. Tested by `npm run test:user-files`.
- `utils/macControl.ts`: browser helper. `utils/macQuickCommands.ts`: instant phrase matching ("volume 30", "left half").
- Voice tool: `macControl` in `services/jarvisService.ts`, handled in `App.tsx`.
- Older Mac actions still live in `server/localAgent.mjs`: `open_app`, `open_url`, `run_shortcut`, FaceTime `start_call`, Messages, Teams compose, Calendar.app, the thermostat (`server/homekit/`), and gesture cursor control (`server/gesture/`).

### Connectors and plugins
- `server/extensions/extensionRegistry.mjs`: user-added tools. Connectors are MCP servers (a remote URL or a local command); plugins are JSON manifests whose tools are a saved prompt, one request to a fixed website, or a `JASPER` Shortcut. Each tool is On, Ask first or Off. Settings live in `~/.jasper/extensions.json`, plugins in `~/.jasper/plugins/<id>/plugin.json`, tokens in the Keychain.
- `server/extensions/mcpClient.mjs`: the small MCP client (Streamable HTTP and stdio, `tools/list` and `tools/call` only).
- `components/ConnectorsPanel.tsx`: Settings › Connections (Connectors & plugins). It talks to the dashboard-only `POST /extensions/manage` endpoint through `utils/extensions.ts`.
- Voice tool: `useConnector` in `services/jarvisService.ts` (list, then call), backed by the `list_extensions` and `call_extension_tool` actions.
- How-to and manifest format: `docs/connectors-and-plugins.md`. Tests: `scripts/extensions-smoke.mjs`.

### Dashboard settings that survive a restart
- The dashboard keeps its own settings (setup progress, voice choice, layout) in the browser's localStorage. A browser can forget those when the window closes.
- `server/uiSettingsStore.mjs` keeps a copy in `ui-settings.json` next to the provider settings. `GET`/`POST /ui-settings` in `server/localAgent.mjs` serve it to the dashboard only (this launch's dashboard key).
- `utils/uiSettingsSync.ts` puts the copy back before the app loads (`index.tsx`) and saves each later change. The browser's value wins when it has one.
- No secrets go in it. Tests: `scripts/ui-settings-smoke.mjs`.

### AI providers and models
- Realtime voice keeps its own picker (Gemini Live or OpenAI Realtime, optionally with ElevenLabs).
- `server/ai/modelRouter.mjs`: **per-component model router**.
  - Providers: OpenAI, Claude, Gemini, OpenRouter, Groq, Ollama, LM Studio, or any OpenAI-compatible endpoint.
  - Components: quick answers, vision, meeting notes, call helper, and memory.
  - Choices are saved in `model-routes.json` next to the provider settings.
- `components/AiModelsPanel.tsx`: Settings › AI & keys (AI Models).
- Provider keys: `PROVIDER_CREDENTIAL_DEFINITIONS` in `server/localAgent.mjs`, stored in the macOS Keychain. The UI is `components/AiProviderSetupPanel.tsx`; the registry is `server/providerAccessRegistry.mjs`.
- Specialists: `server/orchestration/`. This covers the OpenAI Agents SDK specialists, the LangGraph-style workflows, and the OB1/Wave clients.

### Memory, email, notifications
- `server/memory/`: storage root, migration, connectors, and consent.
- `server/email/gmailConnector.mjs`: Gmail command center, with stage-then-confirm writes.
- `server/notifications/notificationCenter.mjs`, `components/Notifications.tsx`: notifications.

### Safety and privacy
- `server/security/`: action gates, prompt-injection scanning, log redaction, and subprocess env scrubbing.
- `components/AdminControlsPanel.tsx`: per-capability On/Ask/Off. It now includes **Mac Control**.
- Offboarding: `server/offboardingDeletion.mjs`, `components/OffboardingPanel.tsx`.

### Design system
- `index.css`: the `--jx-*` Apple-style tokens (light and dark), plus `.jx-*` components: material, card, button, input, toggle, chip, and row.
- `utils/earcons.ts`: soft synthesized UI sounds. They can be turned off in Settings › Mac Control.
- The older `--hud-*` variables and the `jasper.*` Tailwind colors still style the legacy panels.

### Release and QA
- `scripts/*-smoke.mjs`: fast checks, all chained by `npm run verify`.
- `tests/e2e/`: Playwright suites.
- `scripts/alpha-*`, `scripts/commercial-*`, `scripts/direct-download-*`: packaging and release evidence.

## Adding a new Mac command
1. Add a recipe to `MAC_COMMANDS` in `server/mac/macControl.mjs`. It needs a label, category, risk, description, and a `plan()` that returns `execFile` steps.
2. Add its id to `MAC_COMMAND_IDS` in `utils/macQuickCommands.ts`, and mention it in the `macControlTool` description.
3. Run `npm run test:mac-control`. The test fails if those lists drift apart.
