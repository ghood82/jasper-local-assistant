# Jasper Memory Connectivity Plan

> **Candidate status (2026-09-05): synchronized on PR #82 storage integrity fixes. Local verification is recorded in the completion handoff; independent review and release remain separate gates.**
> Phase 1 (configurable storage root + Obsidian adoption), Phase 2
> (MemoryConnector abstraction over OB1 with retry queue and `mirroredTo`
> provenance), Phase 3 (generic MCP memory connector with registry
> governance), Phase 4 (`connect_memories`/`disconnect_memories` with anchor
> resolution and archive cleanup), and Phase 5 (Memory tab storage/connector
> panels, voice tool wiring, neural-map source badges, docs) are included in this candidate.
> Key modules: `server/memory/storageConfig.mjs`, `server/memory/storageMigration.mjs`,
> `server/memory/connectorManager.mjs`, plus changes in
> `server/localAgent.mjs`, `server/competitiveExpansion.mjs`,
> `server/security/actionSecurity.mjs`, `services/jarvisService.ts`,
> `constants.ts`, `App.tsx`, `components/ProductExpansionWidget.tsx`.
> Tests: `npm run test:memory-connectivity`
> (`scripts/memory-connectivity-smoke.mjs`). User docs:
> `docs/external-memory-setup.md`. Noted deviations from the original sketch:
> "migrate" copies rather than moves (old root untouched per the no-deletion
> rule); per-connector mirror writes are governed by explicit confirmed-add
> plus enable/disable and revoke rather than per-save `askEveryTime`; the
> neural map shows external connectors as sources/badges, drag-to-connect
> remains future polish.

## Goal

Let users control where Jasper's memories live and how they connect:

1. **Configurable storage location** — point the Memory Vault at any folder, including an existing Obsidian vault, from Settings instead of env vars.
2. **External memory connectors** — mirror and search memories through third-party memory services (OB1/Open Brain today; generic MCP memory servers and other tools next) with the same permission governance as every other Jasper connector.
3. **User-driven memory linking** — let users explicitly connect memory records to each other by voice or UI, instead of relying only on automatic linking at creation time.

Throughout, Jasper stays local-first: the Markdown + JSON vault on disk remains the canonical store. External services are mirror targets and additional search sources, never the source of truth.

## Non-Goals

- External services as the primary/canonical memory store. Local-first keeps search, linking, and the wiki layer working offline and avoids hard two-way sync problems.
- Per-category routing (e.g. "work memories go to Notion") — deferred until the connector layer proves out.
- Real-time collaborative/shared vaults.
- Bespoke adapters for every vendor. The generic MCP memory connector is the scaling mechanism; named adapters are added only on demand.

## Current Foundation

Already implemented:

- **Memory Vault** — Markdown files plus JSON indexes under a single storage root (`server/localAgent.mjs:111-119`): `Memories/`, `Todos/`, `Reminders/`, `Meetings/`, `Conversations/`, immutable `sources/`, the maintained `memory/` wiki layer, and `.jasper/` index metadata.
- **Storage root is already redirectable, but only via env** — `JASPER_OBSIDIAN_VAULT` or `JASPER_MEMORY_ROOT`, read once into a module-level constant at startup (`server/localAgent.mjs:111`). Pointing it at an Obsidian vault works today; there is no UI, no validation, no migration help, and a change requires an agent restart.
- **Automatic record linking** — `findRelatedMemories()` scores candidates by explicit hints, category, shared tags, token overlap, and title mentions (`server/localAgent.mjs:5021-5086`); `create_memory` writes bidirectional links into `relatedMemoryIds`/`relatedMemories` and a "Related Memories" section in both Markdown files (`server/localAgent.mjs:8403-8487`). Linking happens only at creation time; there is no user-facing connect/disconnect.
- **One hardcoded external memory backend: OB1/Open Brain** — remote MCP client with capture/search/list/stats/family-calendar actions, env-only config (`OB1_MCP_URL`, `OB1_MCP_ACCESS_KEY`), mirror-on-write controlled by `JASPER_OB1_MIRROR_MODE` (`mirror`/`ask`/`off`, `server/orchestration/ob1Client.mjs:423-426`), a mirror timeout (`OB1_MIRROR_TIMEOUT_MS`, `server/localAgent.mjs:157`), and a `mirroredToOB1` boolean on `MemoryVaultRecord` (`types.ts:170-199`). OB1 results already merge into the memory graph tagged by source (`getMemoryGraphOb1Items`, `server/localAgent.mjs:4534`).
- **Connector registry + governance UI** — `ConnectorRegistryEntry` (`types.ts:72-99`) carries setup/revoke steps, health checks, per-action `PermissionPolicy` (`disabled` / `askEveryTime` / `allowWhenUserInitiated`), risk level, and `leavesMachine` disclosures. Definitions live in `server/competitiveExpansion.mjs`; `list_connectors`, `list_connector_manifests`, `check_connector`, `revoke_connector`, `restore_connector` actions are exposed; manage UI exists in `components/ProductExpansionWidget.tsx`.
- **Voice tooling** — the `memoryAction` tool (declared in `services/jarvisService.ts:711` and mirrored for OpenAI Realtime in `services/openAIRealtimeService.ts`; described in `constants.ts:74`) currently supports `create_memory`, `search_memories`, `get_memory_context`, `update_memory_record`, `archive_memory_record`.
- **Memory neural map** — read-only graph visualization of records and their links (`/jasper-memory-neural.html`, wired in `App.tsx:100`).

## Target Architecture

```
                ┌────────────────────────────────────────────┐
                │            Jasper Local Agent              │
                │                                            │
 Voice/UI ────► │  memoryAction ──► Memory Vault (canonical) │
                │       │            Markdown + JSON indexes │
                │       │            at user-chosen root     │
                │       │            (default / Obsidian /   │
                │       │             any folder)            │
                │       ▼                                    │
                │  MemoryConnector interface                 │
                │   ├─ OB1/Open Brain adapter (existing)     │
                │   ├─ Generic MCP memory adapter (new)      │
                │   └─ Future named adapters (on demand)     │
                │       │                                    │
                │       └─ registered in connector registry  │
                │          (permissions, health, revoke,     │
                │           leavesMachine disclosures)       │
                └────────────────────────────────────────────┘
```

Sync semantics:

- **Write path** — saving a memory writes locally first and always succeeds locally. Enabled connectors receive a mirror fan-out with the existing timeout pattern; failures are queued for retry and surfaced as connector health, never as a failed save.
- **Read path** — search merges local results with results from connectors whose sync mode includes search, tagged by source (the OB1 graph merge is the model).
- **Provenance** — `mirroredToOB1: boolean` generalizes to `mirroredTo: string[]` of connector IDs, with an index migration.

## Phases

### Phase 1 — User-Configurable Storage Location

Make the storage root a runtime setting with a guided path for adopting an Obsidian vault.

Tasks:

1. **Runtime config file** at an app-level location outside the vault (e.g. `~/.jasper/config.json`), since the setting cannot live inside the storage it points to. Precedence: env vars (`JASPER_OBSIDIAN_VAULT`, `JASPER_MEMORY_ROOT`) override the config file, which overrides the `~/Documents/JASPER` default. Env override state is shown in the UI so users aren't confused by a setting that appears ignored.
2. **Apply root changes at startup** — save a pending move in app config; keep all current-process stores on their existing root. On the next agent startup, reserve the HTTP endpoint and claim config/runtime/active-vault ownership before validating and copying, then claim the destination before publishing it. Create stores and start background writers only afterward. The UI explicitly reports restart required. Duplicate processes fail closed; crash locks require explicit recovery after verifying all writers have stopped.
3. **New agent actions** — `get_memory_storage_config` and `set_memory_storage_root` with validation: path exists or is creatable, is writable, is not nested inside the current root (and vice versa), Obsidian vault detection via `.obsidian/`.
4. **Switch flow with three explicit modes**:
   - **Migrate** — move existing Markdown + indexes to the new root, then reindex and verify counts.
   - **Adopt in place** — keep the new root's existing files, scan/import Markdown into the indexes, leave non-Jasper files untouched. This is the Obsidian path: Jasper folders are created inside the vault and become Obsidian-visible notes with `[[wiki-links]]` intact.
   - **Start fresh** — initialize an empty structure at the new root; the old root is left untouched.
   No deletion of the old root in any mode.
5. **Settings UI** — a "Memory storage" section showing the current root, an Obsidian badge when detected, a change-location flow with the three modes, and migration progress/results. The Electron shell (`desktop/`) provides a native folder picker; browser/PWA mode falls back to a validated text path.
6. **Safety** — apply only on startup, preserve the old root and partial copies, reject populated migrate/fresh destinations and symlinks, block on corrupt durable JSON, and remap only path metadata. Staging never redirects an active writer.

Acceptance:

- A user can point Jasper at an Obsidian vault from Settings, pick "adopt in place", and see existing notes indexed plus new memories appear inside the vault — without touching env vars, after explicitly restarting the local agent.
- Switching back restores the prior behavior with no data loss in either location.

### Phase 2 — MemoryConnector Abstraction (Generalize OB1)

Introduce the pluggable interface and port OB1 onto it with zero behavior change.

Tasks:

1. **Interface** (new `server/memory/connectors/` module):
   ```js
   // MemoryConnector
   {
     id, name,                       // registry identity
     capabilities,                   // { capture, search, list, stats }
     syncMode,                       // 'off' | 'mirror' | 'mirror+search'
     async capture(record),          // mirror a vault record
     async search(query, opts),      // external search, source-tagged results
     async list(opts), async stats(),
     async health(),                 // feeds connector check actions
   }
   ```
2. **Port OB1** — wrap `server/orchestration/ob1Client.mjs` as the first `MemoryConnector`. Existing `ob1_*` actions and env vars keep working; `JASPER_OB1_MIRROR_MODE` maps onto the connector's `syncMode`.
3. **Generalize the write path** — replace the inline OB1 mirror call in `createMemory` (and conversation/meeting capture paths) with a fan-out over enabled connectors, preserving the timeout/non-blocking pattern. Add a simple retry queue persisted under `.jasper/` so missed mirrors recover on the next agent cycle.
4. **Record metadata migration** — `mirroredToOB1: boolean` → `mirroredTo: string[]` in `types.ts` and the JSON indexes, with a one-time index migration and read-compat for old records.
5. **Generalize the read path** — the memory graph and `search_memories` merge results from all `mirror+search` connectors, reusing the OB1 cache pattern (`memoryGraphOb1Cache`, 60s TTL).
6. **Connector config store** — per-connector settings (endpoint, key reference, syncMode, enabled) in the Phase 1 config file; secrets stay in env/keychain-style references rather than plaintext where the platform allows.

Acceptance:

- With only OB1 configured, behavior is byte-for-byte equivalent to today (mirror writes, merged graph items, `ob1_*` actions).
- Disabling the connector stops mirroring without affecting local saves; records show accurate `mirroredTo`.

### Phase 3 — Third-Party Connectors via Generic MCP Adapter

Tasks:

1. **Generic MCP memory connector** — user supplies a server URL + access key plus a small tool-mapping (which MCP tools implement capture/search/list/stats). Ship presets for common servers (Mem0, OpenMemory, Zep, self-hosted) so most users never edit the mapping. OB1 already proves the remote-MCP pattern; this generalizes it without per-vendor code.
2. **Registry entries** — every memory connector is registered in `server/competitiveExpansion.mjs` with: risk level `high`, explicit `leavesMachine` disclosure ("memory content is sent to <service> when mirroring/searching"), setup and revoke steps, health checks, and per-action policies. Mirror-write defaults to `askEveryTime` until the user opts in to `allowWhenUserInitiated`; search defaults to user-initiated.
3. **Injection hardening** — external search results pass through the existing injection gate (`server/security/injectionGate.mjs`) before reaching model context, since third-party memory content is untrusted input.
4. **Connector verification** — `check_connector` for memory connectors performs a read-only round trip (stats or 1-item list) and reports latency.

Acceptance:

- A user can add a Mem0/OpenMemory-style MCP server from Settings, see it in the connector registry with disclosures, mirror a new memory to it, and get its results source-tagged in memory search.
- Revoking the connector immediately stops all traffic to it.

### Phase 4 — User-Driven Memory Linking (connect_memories)

Tasks:

1. **Backend actions** — `connect_memories` / `disconnect_memories` in the memory action handler. Each side accepts an ID **or** a title/search query (voice users don't know IDs), resolved through the existing search path; an optional `note`/`relation` label. Reuses the bidirectional-link writer from `create_memory`: update `relatedMemoryIds`/`relatedMemories` in both index records and rewrite the "Related Memories" section in both Markdown files.
2. **Edge cases** — already-connected is idempotent success; an ambiguous query returns candidates instead of guessing; cross-kind links (memory ↔ meeting ↔ todo ↔ conversation) are supported since the record shape is shared; `archive_memory_record` cleans up dangling `relatedMemoryIds` on the other side (audit whether this is a latent bug today).
3. **Session anchor** — track a `lastTouchedMemoryId` per session in the agent so "connect *that* to my project plan" resolves the most recently created/retrieved record.
4. **Voice surface** — extend the `memoryAction` declarations (`services/jarvisService.ts`, `services/openAIRealtimeService.ts`) and the tool description (`constants.ts:74`) with the new actions and "link/connect X to Y" phrasing examples.
5. **UI surface** — memory view shows each record's "Related" list with a "Connect to…" search-as-you-type picker; optional follow-on: drag-to-connect edges in the neural map, persisting through the same action.
6. **Audit** — connections and disconnections logged like other memory mutations.

Acceptance:

- "Connect my project goals to my current work" links both records, updates both Markdown files' Related sections, and the link appears in the neural map.
- Disconnecting removes the link from both sides; archiving a record leaves no dangling references.

### Phase 5 — Unified Surfaces and Polish

Tasks:

1. **Settings: one "Memory" panel** — storage location (Phase 1) at top, connectors with add/configure/enable and per-connector sync mode below, linking preferences (auto-link aggressiveness) last.
2. **Voice routing** — "save this to Open Brain too", "search Mem0 for X", "where are my memories stored?" map to connector-scoped actions and the storage-config action.
3. **Memory view & neural map** — badge records by `mirroredTo`; render external-source results distinctly; surface connector health inline.
4. **Docs** — extend `docs/ob1-setup.md` into a general external-memory setup guide; new user setup (`docs/jasper-new-user-setup.md`) gains the storage-location step.

## Security & Privacy Invariants

- Local vault remains canonical; no external call can block or fail a local save.
- Memory content leaves the machine only through connectors the user enabled, with `leavesMachine` disclosures and per-action permission policies enforced by the existing registry machinery.
- External memory results are treated as untrusted input and pass the injection gate.
- Every storage-root change, migration, connector enable/revoke, and link mutation is audit-logged.
- Secrets are never written into the vault (which may be a synced Obsidian folder); they live in the app-level config/env only.

## Open Decisions

| Decision | Recommendation |
| --- | --- |
| Can an external service be the primary store? | No — mirror-only keeps offline behavior and avoids two-way sync conflicts. Revisit only with strong demand. |
| Per-category routing to different connectors? | Defer past Phase 5. |
| `ask` mirror mode (per-save confirmation)? | Keep: maps to `askEveryTime` action policy, consistent with the registry model. |
| Named vendor adapters (Notion, etc.)? | Only after the generic MCP adapter ships and demand is proven. |

## Sequencing & Effort

| Phase | Value shipped | Relative effort | Risk |
| --- | --- | --- | --- |
| 1 — Storage location | Obsidian vault support, the loudest ask | Medium (root-accessor sweep) | Migration/data safety |
| 2 — Connector abstraction | Architectural keystone, no visible change | Medium | Regression in OB1 path |
| 3 — Generic MCP connector | Third-party memory tools | Medium | Untrusted content, secrets |
| 4 — connect_memories | User-driven linking | Small–Medium | Index/Markdown consistency |
| 5 — Unified surfaces | Coherent UX | Small | — |

Phases 1 and 4 are independent of each other and of 2–3; if parallelizing, 1 and 4 can proceed simultaneously, while 3 strictly depends on 2.

## Testing

- Unit: storage-root validation/precedence, migration modes (migrate/adopt/fresh) against fixture vaults including a synthetic Obsidian vault, connector fan-out with simulated timeouts/failures, link/unlink bidirectionality and archive cleanup.
- Integration: end-to-end save → mirror → search-merge against a stub MCP memory server; root switch mid-session with verification of counts before/after.
- Regression: existing OB1 env-var setups must behave identically after Phase 2 (`docs/ob1-setup.md` walkthrough); wake/voice regression checklist unaffected.
