# Wave MCP and API Setup

Jasper can connect to Wave two ways:

- Wave MCP for quick assistant retrieval, meeting prep, semantic search, summaries, and transcripts.
- Wave Developer API for durable sync, writeback, folders, events, media, stats, bulk export, and webhooks.
- Wave desktop launch support for starting or opening Wave recording from Jasper.

Wave's MCP setup page is `https://api.wave.co/mcp`, but the actual MCP endpoint Jasper calls is:

```env
WAVE_MCP_URL=https://mcp.wave.co
```

The Developer API base URL is:

```env
WAVE_API_BASE_URL=https://api.wave.co/v1
```

## Routing Policy

Use MCP for in-the-moment assistant questions:

- Prep me for a meeting.
- Find this discussion.
- Summarize Wave meetings.
- Pull that transcript.
- What did we decide about a topic?

Use the API for durable workflows:

- Sync Wave meetings into Jasper memory.
- Save summaries, decisions, action items, and links locally.
- Write confirmed action items, notes, tags, title, or favorite status back to Wave.
- Read signed media URLs.
- Bulk export sessions.
- Organize sessions into folders.
- Poll and acknowledge the event feed.
- Manage webhooks.
- Build stats or Chief-of-Staff style meeting dashboards.

## MCP Token

Jasper currently uses Wave's static bearer-token path, not an interactive OAuth browser flow.

1. Open `https://app.wave.co/settings/integrations/mcp`.
2. Mint a static MCP token. Wave tokens normally start with `wave_mcp_`.
3. Add it to `.env.local`:

```env
WAVE_MCP_URL=https://mcp.wave.co
WAVE_MCP_ACCESS_TOKEN=wave_mcp_your_token_here
WAVE_MCP_TIMEOUT_MS=12000
```

## API Token

Create a Wave Developer API token at `https://app.wave.co/settings/integrations/api`.

Recommended read scopes:

```text
sessions:read
sessions:search
transcripts:read
media:read
account:read
events:read
```

Recommended write scopes if Jasper should manage Wave data after confirmation:

```text
sessions:write
folders:write
webhooks:manage
```

Do not grant `sessions:delete` unless deletion is intentionally added later.

Add the API token to `.env.local`:

```env
WAVE_API_BASE_URL=https://api.wave.co/v1
WAVE_API_TOKEN=wave_api_your_token_here
WAVE_API_TIMEOUT_MS=12000
```

## Wave Desktop Recording Launch

Wave's documented CLI is `@waveai/cli` at `https://api.wave.co/cli`. It supports session, folder, search, transcript, media, stats, bulk, webhook, login/logout, and config commands with `--json`.

As of this setup, the public API, MCP server, and documented CLI do not expose a confirmed `start recording` endpoint. Jasper therefore supports these launch paths, in order:

1. A configured Wave CLI start command, if Wave adds or documents one.
2. A configured macOS Shortcut whose name starts with `JASPER`.
3. A configured Wave deep link.
4. Opening the Wave desktop app so recording can be started manually.

Optional `.env.local` placeholders:

```bash
WAVE_CLI_BIN=wave
WAVE_CLI_START_RECORDING_ARGS=
WAVE_START_RECORDING_SHORTCUT=
WAVE_SHORTCUT_STARTS_RECORDING=
WAVE_START_RECORDING_URL=
WAVE_APP_PATH=/Applications/Wave.app
WAVE_DESKTOP_TIMEOUT_MS=15000
```

Use `WAVE_CLI_START_RECORDING_ARGS` only for a known Wave CLI start-recording command. Prefer a JSON string array, for example:

```bash
WAVE_CLI_START_RECORDING_ARGS=["recordings","start"]
```

If you create a Shortcut, use a name like `JASPER Start Wave Recording` and set:

```bash
WAVE_START_RECORDING_SHORTCUT=JASPER Start Wave Recording
```

If that Shortcut truly starts recording, set `WAVE_SHORTCUT_STARTS_RECORDING=1`. If it only opens Wave, leave that blank so Jasper does not claim recording started.

Ask Jasper to run `computerAction` action `wave_desktop_status` to check what launch paths are available, or `wave_start_recording` to launch Wave recording. If the result says manual start is required, Jasper opened Wave but did not confirm that recording started.

Restart the local agent with `npm run agent` or restart the combined dev process with `npm run dev`.

Ask Jasper to run `computerAction` action `wave_status` for MCP or `wave_api_status` for API.

## Smoke Tests

When `WAVE_MCP_ACCESS_TOKEN` or `WAVE_API_TOKEN` is configured, Jasper's Wave smoke tests call the live Wave endpoints by default:

```bash
npm run test:wave
npm run test:wave-api
```

For offline development only, explicitly skip the live network call:

```bash
JASPER_WAVE_SMOKE_SKIP_LIVE=1 npm run test:wave
JASPER_WAVE_API_SMOKE_SKIP_LIVE=1 npm run test:wave-api
```

## Exposed Jasper Actions

### MCP

- `wave_status`: checks whether Jasper sees the Wave MCP endpoint and token.
- `wave_search_sessions`: semantic search across Wave sessions. Inputs: `query`, optional `limit`, optional `folder`.
- `wave_list_sessions`: recent Wave sessions. Inputs: optional `limit`, `sessionType`, `since`, `cursor`, `folder`.
- `wave_list_folders`: folders in the authenticated Wave account.
- `wave_get_session`: metadata, summary, notes, and optionally transcript for a known `sessionId`.
- `wave_get_transcript`: transcript for a known `sessionId`, with `format` set to `segments`, `plain`, or `speaker_labeled`.

### API Reads

- `wave_api_status`: checks whether Jasper sees the Wave API base URL and token.
- `wave_api_account`: account/subscription/session-count information.
- `wave_api_list_sessions`: paginated session list, with optional folder/tag/type filters.
- `wave_api_get_session`: session metadata, summary, notes, tags, favorite, and action-item metadata.
- `wave_api_search_sessions`: API semantic search for workflow-shaped results.
- `wave_api_get_transcript`: transcript for a session id.
- `wave_api_get_action_items`: structured action items and current version.
- `wave_api_get_media`: signed audio/video URLs.
- `wave_api_stats`: aggregate session statistics for a date range.
- `wave_api_bulk_export`: export up to 50 session ids, optionally including transcripts.
- `wave_api_list_folders`: Wave folders.
- `wave_api_list_events`: event-feed items since the token cursor.
- `wave_api_list_webhooks`: configured webhooks.

### Ambient Memory

- `wave_memory_status`: shows whether Wave MCP/API is configured and lists recent Wave sessions imported into Jasper memory.
- `ingest_wave_session`: imports one Wave session by `sessionId` into Jasper meetings and memory using the speaker-labeled transcript. Pass `createTodos: true` only when the user wants Wave action items converted into Jasper todos.
- `sync_wave_sessions`: imports a bounded recent session list, deduping sessions that were already imported.

Jasper stores imported Wave sessions in the existing local memory/meeting vault and mirrors through the existing memory mirror path when configured. It does not create a separate ambient-memory database.

### Desktop Recording Launch

- `wave_desktop_status`: checks local Wave app, CLI, Shortcut, and deep-link launch configuration.
- `wave_start_recording`: starts through a configured Wave CLI command, configured JASPER Shortcut, configured Wave deep link, or opens Wave for manual start.

### API Writes

These actions require an explicit second call with `confirmed: true`:

- `wave_api_update_session`: title, notes, tags, favorite, or action_items.
- `wave_api_update_action_items`: structured action-item writeback.
- `wave_api_create_folder`: create a folder.
- `wave_api_add_session_to_folder`: add session membership.
- `wave_api_remove_session_from_folder`: remove session membership.
- `wave_api_ack_events`: advance the event-feed cursor after processing.
- `wave_api_create_webhook`: register a webhook.
- `wave_api_update_webhook`: change webhook URL, event list, or active state.
- `wave_api_delete_webhook`: delete a webhook.
- `wave_api_rotate_webhook_secret`: rotate signing secret.
- `wave_api_test_webhook`: send a test delivery.

Wave MCP is read-only. Wave API writes are confirmation-gated. Jasper's local meeting recorder and local meeting memory remain separate, and still use `meetingRecorder` and `memoryAction` unless the user specifically asks for Wave.
