// Memory connector manager.
//
// The local Markdown/JSON vault is always the canonical memory store. External
// memory services are mirror targets and additional search sources, never the
// source of truth. Built-in connector: OB1/Open Brain (env-configured, exact
// legacy behavior). User-added connectors: generic remote MCP memory servers
// configured in the app config file.
//
// Invariant: no external call may block or fail a local save. Mirror writes
// race a timeout; failures and timeouts land in a persisted retry queue.

import path from 'node:path';
import { createHash } from 'node:crypto';
import { hasUrlSecrets } from '../security/urlRedaction.mjs';
import { createTransactionQueue, isActiveRecord } from '../storageTransactions.mjs';
import {
  ob1Search,
  ob1Capture,
  ob1ThoughtStats,
  isOB1Configured,
  shouldMirrorToOB1,
  getOB1AdapterStatus,
  callRemoteMcpTool,
} from '../orchestration/ob1Client.mjs';
import {
  listMemoryConnectorConfigs,
  normalizeMemoryConnectorConfig,
  publicMemoryConnectorConfig,
  resolveConnectorAccessKey,
  isMemoryConnectorKeyEnv,
  MEMORY_CONNECTOR_SYNC_MODES,
  MEMORY_CONNECTOR_PRESETS,
} from './storageConfig.mjs';

const MIRROR_QUEUE_FILE = 'connector-mirror-queue.json';
const MAX_MIRROR_ATTEMPTS = 8;
const BASE_RETRY_DELAY_MS = 60_000;

function normalizeExternalItems(rawText, connectorId) {
  const text = String(rawText || '').trim();
  if (!text) return [];
  try {
    const parsed = JSON.parse(text);
    const rows = Array.isArray(parsed?.results) ? parsed.results : Array.isArray(parsed) ? parsed : [];
    return rows.slice(0, 25).map((item, index) => ({
      id: String(item?.id || item?.thought_id || `${connectorId}-${index}`),
      title: String(item?.title || item?.topic || item?.type || `Result ${index + 1}`).slice(0, 160),
      content: String(item?.content || item?.text || item?.summary || '').slice(0, 2000),
      category: String(item?.type || item?.topic || 'external'),
      source: connectorId,
    }));
  } catch {
    return [{
      id: `${connectorId}-text`,
      title: text.split('\n')[0]?.slice(0, 160) || 'External result',
      content: text.slice(0, 4000),
      category: 'external',
      source: connectorId,
    }];
  }
}

export function createMemoryConnectorManager({
  env = process.env,
  loadAppConfig,
  saveAppConfig,
  getIndexDir,
  formatRecord,
  scanUntrustedText,
  readIndex,
  writeIndex,
  withIndexTransaction = createTransactionQueue().run,
  syncMemoryRecordFiles,
  readJsonFile,
  writeJsonFile,
  createId,
  mirrorTimeoutMs = 2500,
  log = () => undefined,
}) {
  const operations = createTransactionQueue();
  const inFlight = new Map();
  const blockedConnectors = new Set();
  let resetStarted = false;
  function cancelConnector(id) {
    for (const controller of inFlight.get(id) || []) controller.abort();
  }
  async function remoteCall(entry, tool, args) {
    if (resetStarted || blockedConnectors.has(entry.id)) return { ok: false, message: 'Memory connector is disabled or being updated.' };
    const invalid = validateConnector(entry);
    if (invalid || !entry.enabled || entry.syncMode === 'off') return { ok: false, message: invalid || 'This memory connector is disabled or Off.' };
    const controller = new AbortController();
    if (!inFlight.has(entry.id)) inFlight.set(entry.id, new Set());
    inFlight.get(entry.id).add(controller);
    try {
      return await callRemoteMcpTool({ url: entry.url, accessKey: resolveConnectorAccessKey(entry, env), label: entry.name, timeoutMs: entry.timeoutMs, signal: controller.signal }, tool, args);
    } finally {
      inFlight.get(entry.id)?.delete(controller);
      if (!inFlight.get(entry.id)?.size) inFlight.delete(entry.id);
    }
  }
  function validateConnector(entry) {
    try {
      const url = new URL(entry.url);
      const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
      if (url.username || url.password || !['http:', 'https:'].includes(url.protocol) || (url.protocol === 'http:' && !loopback)) return 'Use HTTPS (or loopback HTTP) without embedded URL credentials.';
    } catch { return 'Provide a valid memory connector URL.'; }
    if (hasUrlSecrets(entry.url)) return 'Remove credentials and fragments from the URL; use the access key field or a dedicated environment reference.';
    if (entry.accessKeyEnv && !isMemoryConnectorKeyEnv(entry.accessKeyEnv)) return 'accessKeyEnv must use the dedicated JASPER_MEMORY_CONNECTOR_ namespace (uppercase letters, digits and underscores only).';
    if (entry.id === 'ob1') return 'The built-in ob1 connector id is reserved.';
    if (!resolveConnectorAccessKey(entry, env)) return 'Provide an access key or accessKeyEnv.';
    return '';
  }
  function queuePath() {
    return path.join(getIndexDir(), MIRROR_QUEUE_FILE);
  }

  // -------------------------------------------------------------------------
  // Connector descriptors
  // -------------------------------------------------------------------------

  function ob1Descriptor() {
    const status = getOB1AdapterStatus();
    return {
      id: 'ob1',
      name: 'OB1 / Open Brain',
      type: 'ob1',
      builtIn: true,
      configured: status.configured,
      enabled: status.configured,
      // Legacy behavior preserved exactly: writes mirror only when
      // JASPER_OB1_MIRROR_MODE allows it; search is used whenever configured.
      mirrorEnabled: shouldMirrorToOB1(),
      searchEnabled: isOB1Configured(),
      syncMode: !status.configured ? 'off' : (shouldMirrorToOB1() ? 'mirror+search' : 'search'),
      setupHint: 'Configure OB1_MCP_URL and OB1_MCP_ACCESS_KEY.',
    };
  }

  async function configuredDescriptors() {
    const config = await loadAppConfig(env);
    return listMemoryConnectorConfigs(config).map(entry => ({
      ...publicMemoryConnectorConfig(entry),
      builtIn: false,
      configured: Boolean(entry.url && resolveConnectorAccessKey(entry, env)),
      mirrorEnabled: !validateConnector(entry) && entry.enabled && entry.syncMode !== 'off',
      searchEnabled: !validateConnector(entry) && entry.enabled && entry.syncMode === 'mirror+search',
      _raw: entry,
    }));
  }

  async function listConnectors() {
    const external = await configuredDescriptors();
    return [ob1Descriptor(), ...external.map(({ _raw, ...rest }) => rest)];
  }

  async function findConnector(id) {
    const target = String(id || '').trim();
    if (!target) return null;
    if (target === 'ob1') return ob1Descriptor();
    const external = await configuredDescriptors();
    return external.find(entry => entry.id === target) || null;
  }

  // -------------------------------------------------------------------------
  // Config mutations (user-added MCP memory connectors)
  // -------------------------------------------------------------------------

  const configRevision = config => createHash('sha256').update(JSON.stringify(config.memoryConnectors || [])).digest('hex');
  async function prepareConnector(action, args = {}) {
    if (!['add_memory_connector', 'update_memory_connector'].includes(action)) return { ok: false, message: 'Unsupported connector change.' };
    const config = await loadAppConfig(env);
    const existing = listMemoryConnectorConfigs(config).find(entry => entry.id === args.id);
    if (action === 'update_memory_connector' && !existing) return { ok: false, message: 'Connector no longer exists.' };
    const candidate = normalizeMemoryConnectorConfig({ ...(action === 'update_memory_connector' ? existing : {}), ...args });
    const invalid = validateConnector(candidate);
    if (invalid) return { ok: false, message: invalid };
    return { ok: true, args: structuredClone(args), revision: configRevision(config), preview: publicMemoryConnectorConfig(candidate) };
  }
  function stale(config, revision) {
    return revision !== undefined && configRevision(config) !== revision;
  }

  async function addConnector(args = {}, revision) {
    return operations.run('config', async () => {
    if (resetStarted) return { ok: false, message: 'Memory connectors were reset. Restart Jasper before adding or changing connectors.' };
    const url = String(args.url || '').trim();
    if (!url) return { ok: false, message: 'add_memory_connector requires a server "url".' };
    if (!/^https?:\/\//i.test(url)) return { ok: false, message: 'Memory connector URL must start with http:// or https://.' };
    const entry = normalizeMemoryConnectorConfig({
      ...args,
      id: String(args.id || '').trim() || createId('memconn'),
    });
    const invalid = validateConnector(entry);
    if (invalid) return { ok: false, message: invalid };
    if (!resolveConnectorAccessKey(entry, env)) {
      return { ok: false, message: 'Provide an "accessKey", or "accessKeyEnv" naming an environment variable that holds the key.' };
    }
    const config = await loadAppConfig(env);
    if (stale(config, revision)) return { ok: false, message: 'Connector configuration changed. Review and confirm the new details again.' };
    const existing = listMemoryConnectorConfigs(config);
    if (existing.some(item => item.id === entry.id)) {
      return { ok: false, message: `A memory connector with id "${entry.id}" already exists.` };
    }
    await saveAppConfig({ memoryConnectors: [...existing, entry] }, env);
    blockedConnectors.delete(entry.id);
    return {
      ok: true,
      message: `Added external memory connector "${entry.name}" (${entry.syncMode}). Memory content will be sent to this service when mirroring${entry.syncMode === 'mirror+search' ? ' and searching' : ''}.`,
      connector: publicMemoryConnectorConfig(entry),
    };    });
  }

  async function updateConnector(args = {}, revision) {
    return operations.run('config', async () => {
    if (resetStarted) return { ok: false, message: 'Memory connectors were reset. Restart Jasper before adding or changing connectors.' };
    const id = String(args.id || '').trim();
    if (!id) return { ok: false, message: 'update_memory_connector requires an "id".' };
    if (id === 'ob1') return { ok: false, message: 'OB1 is configured through environment variables (OB1_MCP_URL, OB1_MCP_ACCESS_KEY, JASPER_OB1_MIRROR_MODE).' };
    if (args.syncMode !== undefined && !MEMORY_CONNECTOR_SYNC_MODES.includes(String(args.syncMode))) {
      return { ok: false, message: `syncMode must be one of: ${MEMORY_CONNECTOR_SYNC_MODES.join(', ')}.` };
    }
    const config = await loadAppConfig(env);
    if (stale(config, revision)) return { ok: false, message: 'Connector configuration changed. Review and confirm the new details again.' };
    const entries = listMemoryConnectorConfigs(config);
    const index = entries.findIndex(entry => entry.id === id);
    if (index < 0) return { ok: false, message: `No memory connector found with id "${id}".` };
    const updated = normalizeMemoryConnectorConfig({ ...entries[index], ...args, id });
    const invalid = validateConnector(updated);
    if (invalid) return { ok: false, message: invalid };
    blockedConnectors.add(id);
    cancelConnector(id);
    entries[index] = updated;
    await saveAppConfig({ memoryConnectors: entries }, env);
    if (updated.enabled && updated.syncMode !== 'off') blockedConnectors.delete(id);
    return { ok: true, message: `Updated memory connector "${updated.name}".`, connector: publicMemoryConnectorConfig(updated) };    });
  }

  async function removeConnector(args = {}) {
    return operations.run('config', async () => {
    if (resetStarted) return { ok: false, message: 'Memory connectors were reset. Restart Jasper before adding or changing connectors.' };
    const id = String(args.id || '').trim();
    if (!id) return { ok: false, message: 'remove_memory_connector requires an "id".' };
    if (id === 'ob1') return { ok: false, message: 'OB1 is built in; disable it by unsetting OB1_MCP_URL/OB1_MCP_ACCESS_KEY or setting JASPER_OB1_MIRROR_MODE=off.' };
    const config = await loadAppConfig(env);
    const entries = listMemoryConnectorConfigs(config);
    const remaining = entries.filter(entry => entry.id !== id);
    if (remaining.length === entries.length) return { ok: false, message: `No memory connector found with id "${id}".` };
    blockedConnectors.add(id);
    cancelConnector(id);
    await saveAppConfig({ memoryConnectors: remaining }, env);
    await mutateQueue(items => items.filter(item => item.connectorId !== id));
    return { ok: true, message: `Removed memory connector "${id}". No further memory content will be sent to it.` };    });
  }

  // -------------------------------------------------------------------------
  // Connector operations
  // -------------------------------------------------------------------------

  async function captureWith(descriptor, content) {
    if (descriptor.id === 'ob1') {
      return ob1Capture({ content });
    }
    const entry = descriptor._raw || descriptor;
    return remoteCall(entry, entry.tools.capture, { [entry.captureArg]: content });
  }

  async function searchWith(descriptor, query, limit) {
    const entry = descriptor._raw || descriptor;
    const called = await remoteCall(entry, entry.tools.search, { query, limit });
    if (!called.ok) return { ok: false, connectorId: entry.id, message: called.message };
    const items = normalizeExternalItems(called.text, entry.id).map(item => ({
      ...item, injectionFindings: scanUntrustedText?.(`${item.title}\n${item.content}`)?.matches || [],
    }));
    return {
      ok: true,
      connectorId: entry.id,
      connectorName: entry.name,
      text: String(called.text || '').slice(0, 4000),
      items,
      injectionFindings: items.flatMap(item => item.injectionFindings),
      untrusted: true,
    };
  }

  async function checkConnector(id) {
    const descriptor = await findConnector(id);
    if (!descriptor) return { ok: false, message: `No memory connector found with id "${id}".` };
    const startedAt = Date.now();
    if (!descriptor.enabled || descriptor.syncMode === 'off') return { ok: false, message: 'This memory connector is disabled or Off; no request was sent.' };
    if (descriptor.id === 'ob1') {
      const stats = await ob1ThoughtStats();
      return { ok: stats.ok, message: stats.ok ? `OB1 responded in ${Date.now() - startedAt}ms.` : stats.message, latencyMs: Date.now() - startedAt, connectorId: 'ob1' };
    }
    const entry = descriptor._raw;
    if (!descriptor.enabled) return { ok: false, message: 'This memory connector is disabled.' };
    const called = await remoteCall(entry, entry.tools.stats || entry.tools.list, entry.tools.stats ? {} : { limit: 1 });
    return {
      ok: called.ok,
      message: called.ok ? `${entry.name} responded in ${Date.now() - startedAt}ms.` : called.message,
      latencyMs: Date.now() - startedAt,
      connectorId: entry.id,
    };
  }

  // -------------------------------------------------------------------------
  // Mirror fan-out + persisted retry queue
  // -------------------------------------------------------------------------

  async function readQueue() {
    const items = await readJsonFile(queuePath());
    return Array.isArray(items) ? items : [];
  }

  async function mutateQueue(mutator) {
    return operations.run('queue', async () => {
      const items = await readQueue();
      const next = mutator(items) || items;
      await writeJsonFile(queuePath(), next);
      return next;
    });
  }

  async function enqueueRetry({ connectorId, kind, indexName, recordId, content, event, error }) {
    const enqueue = () => mutateQueue(items => {
      const withoutDupes = items.filter(item => !(item.connectorId === connectorId && item.recordId === recordId && item.event === event));
      return [...withoutDupes, {
        id: createId('mirror'),
        connectorId,
        kind,
        indexName,
        recordId,
        content,
        event,
        attempts: 1,
        lastError: String(error || ''),
        nextAttemptAt: new Date(Date.now() + BASE_RETRY_DELAY_MS).toISOString(),
        createdAt: new Date().toISOString(),
      }];
    });
    try {
      if (!indexName || !recordId) return; // A retry requires a canonical live record.
      await withIndexTransaction(indexName, async () => {
        const record = (await readIndex(indexName, { strict: true })).find(item => item.id === recordId);
        if (record && isActiveRecord(record)) await enqueue();
      });
    } catch (queueError) { log(`Memory mirror queue write failed: ${queueError instanceof Error ? queueError.message : queueError}`); }
  }

  async function discardRecordRetries(recordId) {
    await mutateQueue(items => items.filter(item => item.recordId !== recordId));
  }

  async function markRecordMirrored(indexName, recordId, connectorId) {
    if (!indexName || !recordId) return;
    try {
      await withIndexTransaction(indexName, async () => {
      const records = await readIndex(indexName, { strict: true });
      const index = records.findIndex(record => String(record.id || '') === String(recordId));
      if (index < 0) return;
      const previous = structuredClone(records);
      const mirroredTo = new Set(Array.isArray(records[index].mirroredTo) ? records[index].mirroredTo : []);
      if (mirroredTo.has(connectorId)) return;
      mirroredTo.add(connectorId);
      records[index] = { ...records[index], mirroredTo: [...mirroredTo] };
      if (indexName === 'memories') await syncMemoryRecordFiles?.(records, previous);
      await writeIndex(indexName, records);
      });
    } catch (error) {
      log(`Could not persist mirroredTo for ${indexName}/${recordId}: ${error instanceof Error ? error.message : error}`);
    }
  }

  // Mirrors a vault record to every enabled mirror connector. Returns within
  // mirrorTimeoutMs per connector; slow/failed mirrors continue in the
  // background or fall into the retry queue. The "ob1" entry preserves the
  // exact legacy result shape for existing callers.
  async function mirrorRecord(kind, record = {}, event = 'saved', { indexName = '' } = {}) {
    const content = formatRecord(kind, record, event);
    const descriptors = [ob1Descriptor(), ...(await configuredDescriptors().catch(() => []))];
    const results = await Promise.all(descriptors.map(async descriptor => {
      if (!descriptor.mirrorEnabled) return { connectorId: descriptor.id, ok: false, skipped: true, reason: 'Mirroring is disabled or not configured.' };
      const mirrorPromise = captureWith(descriptor, content)
        .then(result => ({ connectorId: descriptor.id, ok: result.ok === true, skipped: false, message: result.message }))
        .catch(error => ({ connectorId: descriptor.id, ok: false, skipped: false, message: error.message }));
      let timer;
      const timeout = new Promise(resolve => {
        timer = setTimeout(() => resolve({ connectorId: descriptor.id, ok: false, skipped: false, pending: true, timeoutMs: mirrorTimeoutMs }), mirrorTimeoutMs);
      });
      const result = await Promise.race([mirrorPromise, timeout]);
      clearTimeout(timer);
      const persist = async final => {
        if (final.ok) await markRecordMirrored(indexName, record.id, descriptor.id);
        else await enqueueRetry({ connectorId: descriptor.id, kind, indexName, recordId: record.id, content, event, error: final.message });
      };
      if (result.pending) mirrorPromise.then(persist).catch(() => undefined);
      else await persist(result);
      return result;
    }));
    const succeeded = results.filter(result => result.ok).map(result => result.connectorId);
    if (succeeded.length) record.mirroredTo = [...new Set([...(record.mirroredTo || []), ...succeeded])];
    return {
      ob1Mirror: results.find(result => result.connectorId === 'ob1'),
      connectorMirrors: results,
      mirroredTo: succeeded,
      attempted: descriptors.filter(item => item.mirrorEnabled).map(item => item.id),
    };
  }

  async function processMirrorQueue() {
    return operations.run('drain', async () => {
    const now = Date.now();
    const items = await readQueue();
    if (!items.length) return { ok: true, processed: 0, remaining: 0 };
    const due = items.filter(item => !item.nextAttemptAt || Date.parse(item.nextAttemptAt) <= now);
    if (!due.length) return { ok: true, processed: 0, remaining: items.length };

    const survivors = [];
    let processed = 0;
    for (const item of due) {
      const descriptor = await findConnector(item.connectorId);
      if (!descriptor || !descriptor.mirrorEnabled) {
        processed += 1;
        continue;
      }
      const current = item.indexName && item.recordId ? (await readIndex(item.indexName, { strict: true })).find(record => record.id === item.recordId) : null;
      if (!current || !isActiveRecord(current)) { processed += 1; continue; }
      const result = await captureWith(descriptor, formatRecord(item.kind, current, item.event)).catch(error => ({ ok: false, message: error instanceof Error ? error.message : String(error) }));
      if (result.ok) {
        processed += 1;
        await markRecordMirrored(item.indexName, item.recordId, item.connectorId);
      } else if ((item.attempts || 1) >= MAX_MIRROR_ATTEMPTS) {
        processed += 1;
        log(`Memory mirror to ${item.connectorId} for ${item.recordId} dropped after ${MAX_MIRROR_ATTEMPTS} attempts: ${result.message}`);
      } else {
        const attempts = (item.attempts || 1) + 1;
        survivors.push({
          ...item,
          attempts,
          lastError: String(result.message || ''),
          nextAttemptAt: new Date(now + BASE_RETRY_DELAY_MS * 2 ** Math.min(attempts, 6)).toISOString(),
        });
      }
    }
    const dueIds = new Set(due.map(item => item.id));
    const remaining = await mutateQueue(latest => [...latest.filter(item => !dueIds.has(item.id)), ...survivors.filter(item => latest.some(current => current.id === item.id))]);
    return { ok: true, processed, remaining: remaining.length };
    });
  }

  // Searches every enabled external connector other than OB1 (OB1 keeps its
  // dedicated legacy path inside searchMemories). Results are untrusted input.
  async function searchExternal(query, limit = 8) {
    const trimmed = String(query || '').trim();
    if (!trimmed) return [];
    const descriptors = await configuredDescriptors().catch(() => []);
    const searchable = descriptors.filter(descriptor => descriptor.searchEnabled && descriptor.configured);
    if (!searchable.length) return [];
    return Promise.all(searchable.map(descriptor => (
      searchWith(descriptor, trimmed, limit).catch(error => ({
        ok: false,
        connectorId: descriptor.id,
        message: error instanceof Error ? error.message : String(error),
      }))
    )));
  }

  async function resetForOffboarding() {
    resetStarted = true;
    for (const id of inFlight.keys()) cancelConnector(id);
    return operations.run('config', async () => {
      // Erase literal credentials before the remaining configuration is archived.
      // Keep the storage pointer until the reset moves that file; this process
      // continues using its already captured vault until restart.
      const config = await loadAppConfig(env);
      if (config.memoryConnectors) await saveAppConfig({ memoryConnectors: [] }, env);
    });
  }

  async function queueStatus() {
    const items = await readQueue();
    return { size: items.length, items: items.slice(0, 20).map(({ content, lastError, ...metadata }) => metadata) };
  }

  return {
    listConnectors,
    prepareConnector,
    findConnector,
    addConnector,
    updateConnector,
    removeConnector,
    checkConnector,
    mirrorRecord,
    processMirrorQueue,
    searchExternal,
    queueStatus,
    discardRecordRetries,
    resetForOffboarding,
    presets: MEMORY_CONNECTOR_PRESETS,
  };
}
