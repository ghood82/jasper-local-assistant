# External Memory And Storage Setup For Jasper

Jasper's Memory Vault is local-first: Markdown plus JSON indexes in a folder
you control. This guide covers the two ways to take that further:

1. **Choose where memories live** — point the vault at any folder, including an
   existing Obsidian vault.
2. **Connect external memory services** — mirror (and optionally search)
   memories through OB1/Open Brain or any compatible remote MCP memory server
   (Mem0, OpenMemory, Zep-style services, or self-hosted).

The local vault is always the source of truth. External services are mirror
targets and additional search sources. External calls start after local persistence and have a bounded wait; failed
mirrors retry from a local queue.

## Choose Where Memories Are Stored

Resolution order for the storage root:

1. `JASPER_OBSIDIAN_VAULT` environment variable (wins over everything)
2. `JASPER_MEMORY_ROOT` environment variable
3. `storageRoot` in the app config file (`~/.jasper/config.json`), set from the
   dashboard with explicit confirmation
4. Process-scoped packaged default (`JASPER_PACKAGED_STORAGE_ROOT`), when supplied
5. Default for a standalone agent: `~/Documents/JASPER`

The desktop shell supplies `userData/storage` as a process-scoped default; it
does not persist that default into shared app configuration on first launch.
An existing saved location wins, and the packaged app can stage a location change.
An environment override explicitly supplied by the operator still takes priority.

When an environment variable is set, the dashboard shows the location as
locked; unset the variable and restart the agent to manage it from the UI.

### Switching From The Dashboard

Open the Product Expansion widget, Memory tab, Memory Storage panel. Enter the
new folder (an Obsidian vault is detected automatically via its `.obsidian/`
folder) and pick a mode:

- **Adopt** — keep the folder's existing files and index any Markdown already
  there (up to 500 notes, 1 MiB each). Existing Jasper-managed folder names
  are refused to prevent collisions. Original notes stay untouched; Jasper
  creates managed copies for editing, linking, archiving, and deletion.
- **Migrate** — copy the current vault's memories, todos, meetings,
  conversations, sources, wiki pages, and indexes into the new folder, then
  re-point all record paths.
- **Fresh** — start the new folder empty.

Confirming schedules the change for the next local-agent startup. The running
agent continues reading and writing its current folder until you restart it.
Migration then copies the latest records before any runtime stores or background
workers initialize. Migrate and Fresh require an empty destination (an existing
`.obsidian` settings folder is allowed). Only path metadata is remapped; note
content is preserved.

The previous folder is never deleted. Copying and validation happen before the
config pointer changes. If a move fails, the old folder stays active and the
dashboard reports the failure. A partial destination or temporary copy is kept
for inspection; choose a new empty destination to retry. No automatic restart
is performed.

By voice: "Where are my memories stored?", then "Store my memories in my
Obsidian vault at ~/Documents/Vault" — Jasper stages the change and asks you to
confirm a mode, then restart the local agent when ready.

Startup reserves the agent's HTTP port before applying a move and holds ownership
of its app-config directory, runtime store, and active vault. A second agent
sharing those stores is refused even on another port. A previous-version agent
using the same port is also detected before any migration. Stop every previous
agent using the vault before upgrading; older versions on other ports cannot
participate in this ownership protocol. The endpoint returns 503 until startup
finishes.

Config and runtime claims remain in their respective `.jasper-agent-owner.lock`
directories. Vault claims live outside the vault in a fixed per-user, machine-local
registry: `~/Library/Application Support/Jasper/vault-locks/` on macOS, or
`~/.local/state/jasper/vault-locks/` elsewhere. Each filename is the SHA-256 of the
canonical vault path, followed by `.lock`. All app-config and runtime profiles
share this registry; selecting another config or a symlink alias cannot bypass
an active local claim. Keep this registry local, outside cloud-sync configuration.
It excludes local processes, not writers on another machine; avoid concurrent
writes to a synced vault from multiple machines.

Normal termination removes owned claims. After a crash or forced kill, startup
deliberately refuses an existing or incomplete lock.
Use its `owner.json` PID and the reported directory to investigate, stop any
remaining agent or supervisor that uses the same config/runtime/vault, and verify
that no process can still write there. Only then manually remove that exact lock
directory and restart. Never remove a lock merely because its PID looks stale;
PID reuse and surviving processes make that an insufficient safety check. Do not
delete the vault, app config, or runtime store. A successful move keeps its old
vault claim until that agent exits, alongside the new vault claim.

A `.jasper-agent-owner.lock` left inside a vault by an older Jasper version is
always refused with a distinct legacy/cloud-sync message, even if its hostname
or PID belongs to another machine. Stop agents and supervisors on every synced
machine, wait for sync to settle, verify no writer remains, and remove only that
exact legacy lock. New versions do not create or remove locks inside the vault.
Do not automatically delete a lock that reappears through sync.

The packaged app stops automatic helper restarts immediately after a recognized
ownership refusal and shows the reported lock, log location and manual recovery
steps. Other repeated helper exits stop after three failures with backoff.
Reopen Jasper only after investigating the cause; it never reclaims locks.

A crash during migration may also leave
`<app-config-directory>/storage-migration.lock` (normally
`~/.jasper/storage-migration.lock`). The storage panel reports this exact path.
Quit Jasper, stop all relevant helpers and supervisors, and confirm that no
migration is running before removing only this lock. Preserve the original
vault, any `storage-migration-*` staging folder, and the partial destination.
Choose a new empty destination before retrying; never clear a destination to
force the move. Ownership locks from the same crash must be investigated too.


## Connect OB1 / Open Brain (Built In)

OB1 stays environment-configured; see `docs/ob1-setup.md`. In short:

```bash
OB1_MCP_URL="https://your-ob1-edge-function-url"
OB1_MCP_ACCESS_KEY="your-access-key"
JASPER_OB1_MIRROR_MODE="mirror"   # mirror | ask | off
```

OB1 appears in the Memory tab's External Memory list and in Connections with
its current sync mode.

## Connect A Third-Party MCP Memory Server

An HTTPS MCP server (or loopback HTTP server) that exposes capture/search-style tools can be a memory
connector. The default tool mapping matches Open Brain-compatible servers
(`capture_thought`, `search_thoughts`, `list_thoughts`, `thought_stats`) and
can be overridden per connector for other servers.

### From The Dashboard

Memory tab → External Memory → fill name, MCP server URL, access key, and a
sync mode:

- **Mirror** — new memories, todos, reminders, meetings, and calendar summaries
  are captured into the service.
- **Mirror + Search** — additionally, memory searches merge results from the
  service as bounded untrusted quoted data. Items flagged by Jasper's injection
  screen are omitted; the screen is not a guarantee that all hostile content is detected.
- **Off** — configured but inactive.

Adding a connector requires explicit confirmation because memory content
(titles, bodies, tags) leaves the machine when mirroring or searching.

### Dashboard Confirmation

Open Jasper's Memory settings to add or update a connector. Review the exact endpoint, sync mode and credential source in the confirmation dialog. Model-supplied `confirmed: true` cannot apply these changes. The dashboard receives a one-time, five-minute approval bound to those settings and the current configuration revision. This separates model tool calls from user setup; it does not protect against independently authorized shell/computer control or arbitrary local processes.

Environment references must use the dedicated `JASPER_MEMORY_CONNECTOR_` namespace, for example `JASPER_MEMORY_CONNECTOR_MEM0_KEY`. Generic provider variables such as `OPENAI_API_KEY` are rejected, including in old saved connector entries. Keep URL credentials and secret query parameters out of endpoints; use the access-key field. User-added MCP requests put keys in headers and refuse redirects. Legacy built-in OB1 transport remains separate.

Related actions: `list_memory_connectors`, `update_memory_connector` (enable,
disable, sync mode), `remove_memory_connector`, `check_connector` (live
read-only round trip), `get_memory_storage_config`.

## Governance

- Every memory connector appears in the Connections registry with risk level
  high, a leaves-machine disclosure, setup/revoke steps, and health checks.
- `revoke_connector` disables future mirror/search requests and aborts pending
  requests; content already received by a remote server cannot be recalled. Re-enable it in Memory settings after reviewing the endpoint and sync mode.
- Records carry `mirroredTo` provenance (which connectors hold a copy), shown
  in the Memory tab and the memory neural map.
- Failed mirrors land in `.jasper/connector-mirror-queue.json` and retry with
  exponential backoff; queue status is part of `list_memory_connectors`.
- Connector key-like arguments are redacted before audit persistence and again
  for audit listing/export, including historical entries.
- Governed storage/connector actions are recorded in the audit trail; link
  edits also update the memory log. Retry status is available from the queue.

## Inventory And Local Reset

Local data inventory includes the app-config file and directory. The default
reset selection includes **App configuration and external memory connectors**:
it removes the saved vault pointer, pending move and custom connector settings.
Custom connector calls are blocked and pending requests aborted; literal keys
are erased before the config file is placed in the reset archive. Restart is
required before configuring custom connectors again. The active config ownership
lock remains held until helper shutdown, so reset cannot admit a second writer.
A reset does not revoke credentials at an external service or delete copies that
service already received. Inspect other selected targets and the reset archive
before treating any local reset as permanent deletion.

## Connecting Memories To Each Other

Independent of external services, records can be explicitly linked:

- Voice: "Connect my project goals to my current work", "Link that to the Acme
  meeting" ("that" resolves to the most recently saved or retrieved memory).
- Dashboard: Memory tab → Connect… on any record, then name the other record.
- API: `connect_memories` / `disconnect_memories` with `from`/`to` as ids,
  titles, or phrases; ambiguous matches return `needsDisambiguation` and a list
  of titles, kinds and IDs in the UI and assistant response, with no link mutation.

Links are bidirectional and stored in both records' `relatedMemoryIds`. Memory
topic pages render current links and connection notes as `[[wiki-links]]` in a
`### Connections` section inside Jasper's protected generated region. Subsequent
edits regenerate that section and preserve text outside the region. Other record
kinds receive a best-effort historical `## Connections` append; their JSON link
list remains authoritative. All such Markdown writes use the shared per-file
transaction queue.

Archive preserves durable link IDs while hiding archived records from active
link summaries. Explicit disconnect and confirmed deletion remove link IDs.
Archive does not promise an unarchive command in the current UI.

Local regressions cover disposable vaults, a loopback MCP stub and a mocked
Electron boundary. Real packaged storage-picker/recovery acceptance and sync
client behavior on a clean Mac remain release checks; no real provider or
Obsidian instance is exercised by these tests.

The packaged app and a standalone helper share `~/.jasper/config.json` unless an explicit config directory is configured. A first packaged launch uses its process-scoped default without saving a shared storage pointer; explicit environment roots still take precedence. If app configuration is reset while local records are retained, the reset response and manifest record the previous vault path and instruct the user to restart and check Memory settings. If its path already matches, no reattachment is needed. Otherwise enter that unchanged retained path, select Reattach, confirm the exact preview, and restart once more. Adopt is for a folder without Jasper-managed data and cannot recover an existing Jasper vault. Files are retained, even if the default folder shown after restart is empty.

Storage changes use the same dashboard-only, one-time consent endpoint as connector changes. A model-supplied `confirmed: true` cannot schedule a move or cancel one. Preview states the current root, canonical destination, mode and write implications; approval commits only that captured proposal and rechecks configuration revision and local permissions. Preview does not create a destination directory. Reattach changes only the next-start pointer to an existing managed vault, retaining both vaults and all ownership checks; it does not move or remap a manually relocated vault and never reclaims a lock. The next startup claims the destination before any write probe or runtime store initialization.

Adopt consent discloses up to three managed copies per Markdown note (500-note limit / up to 1500 copies) plus indexes, preserving original notes. Failed pending changes remain visible with their failure reason. Use Cancel pending move in Memory settings to clear the pending configuration after confirmation; partial destination files and ownership/migration locks are preserved. A new destination is not created by a preview or by a rejected destination-mode validation.

Archive/delete first read all related indexes strictly under their existing ordered locks. An unreadable index blocks the action before tracked files or the primary index change. A subsequent cross-index write failure is returned as a maintenance warning after successful primary persistence, with stale related links disclosed. Off connectors are inactive even for Check; no credentialed request is sent until the user explicitly enables a working sync mode.

Remote MCP responses are capped at 1 MiB while streaming. The assistant receives at most six external items with bounded source/title/content, not the raw response. Archive/delete removes local mirror retry payloads; if that cleanup fails, the successful primary result includes a maintenance warning. This does not delete copies already accepted by a remote service.
