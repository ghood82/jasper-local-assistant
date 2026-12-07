# OB1 / Open Brain Setup For Jasper

This guide prepares Jasper to use OB1 as the long-term semantic memory layer.
Jasper still saves local memory first. When OB1 is configured, Jasper mirrors
searchable memory, todo, reminder, meeting, and calendar summaries into OB1.

OB1 is one of Jasper's external memory connectors. For choosing where local
memories are stored (including an Obsidian vault) and for connecting
third-party MCP memory servers, see `docs/external-memory-setup.md`.

Reviewed OB1 commit: `42ccebdc9fb497571077041dd33bb89f4714b169`.

## Jasper Runtime Variables

Add these to your local runtime environment, usually `.env.local`. Do not commit
real secrets.

```bash
# Required for core OB1 memory MCP
OB1_MCP_URL=https://YOUR_PROJECT_REF.supabase.co/functions/v1/open-brain-mcp
OB1_MCP_ACCESS_KEY=your-generated-mcp-access-key

# Optional. Default is mirror when OB1 is configured.
# Values: mirror, ask, off
JASPER_OB1_MIRROR_MODE=mirror

# Optional. Default is 12000.
OB1_MCP_TIMEOUT_MS=12000

# Optional OB1 Family Calendar extension
OB1_CALENDAR_MCP_URL=https://YOUR_PROJECT_REF.supabase.co/functions/v1/family-calendar-mcp
OB1_CALENDAR_MCP_ACCESS_KEY=your-generated-mcp-access-key
```

`OB1_MCP_URL` may also include `?key=...`, but Jasper sends the key as both a
query parameter and MCP access headers for compatibility.

## Supabase Setup

1. Create or choose a Supabase project.
2. Save these values somewhere private:
   - Project ref
   - Project URL
   - Secret key or service role key
3. Open the Supabase SQL editor.
4. Run the SQL from the OB1 getting-started guide:
   - Enable `vector`
   - Create `thoughts`
   - Create vector, metadata, and date indexes
   - Create `match_thoughts`
   - Enable RLS
   - Grant `service_role` access
   - Add `content_fingerprint` and `upsert_thought`
5. Confirm the `thoughts` table has:
   - `id uuid`
   - `content text`
   - `embedding vector(1536)`
   - `metadata jsonb`
   - `created_at`
   - `updated_at`

## OpenRouter Setup

1. Create an OpenRouter account.
2. Create an API key.
3. Make sure the key can call:
   - `openai/text-embedding-3-small`
   - `openai/gpt-4o-mini`
4. In the Supabase CLI, set:

```bash
supabase secrets set OPENROUTER_API_KEY=your-openrouter-key
```

OpenRouter is separate from Jasper's Gemini/OpenAI runtime provider. It is used
by OB1's Edge Function for embeddings and metadata extraction.

## MCP Access Key

Generate one random MCP access key and reuse it for core OB1 and extensions.

```bash
openssl rand -hex 32
```

Set it in Supabase:

```bash
supabase secrets set MCP_ACCESS_KEY=your-generated-mcp-access-key
```

Jasper needs the same value in `OB1_MCP_ACCESS_KEY`.

## Deploy Core OB1 MCP

1. Install and authenticate the Supabase CLI.
2. Link the project:

```bash
supabase link --project-ref YOUR_PROJECT_REF
```

3. Create the Edge Function:

```bash
supabase functions new open-brain-mcp
```

4. Replace the generated function with OB1's `server/index.ts` and
   `server/deno.json`.
5. Deploy without Supabase JWT verification:

```bash
supabase functions deploy open-brain-mcp --no-verify-jwt
```

6. Test the MCP endpoint with Jasper after adding `.env.local` values:

```bash
npm run agent
```

Then ask Jasper for `orchestration_status` or use `computerAction` action
`ob1_thought_stats`.

## Family Calendar Extension

Use this only when you are ready to replace Google-calendar-first behavior with
the OB1 extension.

1. Run `extensions/family-calendar/schema.sql` in the same Supabase project.
2. Generate a `DEFAULT_USER_ID`:

```bash
uuidgen | tr '[:upper:]' '[:lower:]'
```

3. Set it in Supabase:

```bash
supabase secrets set DEFAULT_USER_ID=your-generated-user-id
```

4. Deploy the extension as:

```bash
supabase functions deploy family-calendar-mcp --no-verify-jwt
```

5. Add `OB1_CALENDAR_MCP_URL` and `OB1_CALENDAR_MCP_ACCESS_KEY` to `.env.local`.

Jasper exposes the extension through `computerAction` action
`ob1_family_calendar`. The initial supported tools are:

- `add_family_member`
- `add_activity`
- `get_week_schedule`
- `search_activities`
- `add_important_date`
- `get_upcoming_dates`

## Migration Notes

- Local Jasper memory remains the source of truth until OB1 is stable.
- OB1 captures standalone searchable thoughts, not raw operational logs.
- Terminal stdout/stderr is stored locally in `.jasper-autonomy/logs/terminal-commands.jsonl`.
- OB1 receives only durable terminal findings when explicitly captured.
- Meetings mirror summaries, action items, decisions, and links to local sources.
- Raw meeting transcripts stay local unless explicitly captured.
- Messages are not mirrored automatically; Jasper should save message-derived facts or tasks only when asked.
- Todos and reminders mirror both creation and completion events.
- Calendar creation mirrors a searchable summary into OB1 memory.
