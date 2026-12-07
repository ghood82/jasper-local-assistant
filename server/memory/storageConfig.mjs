// Jasper app-level configuration for memory storage.
//
// Lives OUTSIDE the memory vault (default ~/.jasper/config.json) because the
// vault location itself is one of the settings. Environment variables always
// win over the config file so existing JASPER_OBSIDIAN_VAULT/JASPER_MEMORY_ROOT
// setups keep working unchanged.

import fs from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { redactUrlSecrets } from '../security/urlRedaction.mjs';
import os from 'node:os';
import path from 'node:path';
import { createTransactionQueue } from '../storageTransactions.mjs';
import { assertActionExecution } from '../security/executionContext.mjs';
const configTransactions = createTransactionQueue();

export const DEFAULT_STORAGE_ROOT = '~/Documents/JASPER';

export function expandHome(value) {
  const raw = String(value || '').trim();
  if (!raw) return raw;
  if (raw === '~') return os.homedir();
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2));
  return raw;
}

export function appConfigDir(env = process.env) {
  return expandHome(env.JASPER_APP_CONFIG_DIR || '~/.jasper');
}

export function appConfigPath(env = process.env) {
  return path.join(appConfigDir(env), 'config.json');
}

export async function loadAppConfig(env = process.env) {
  try {
    const raw = await fs.readFile(appConfigPath(env), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Jasper app configuration could not be read; refusing to replace it.');
  }
}

export const appConfigRevision = config => createHash('sha256').update(JSON.stringify(config)).digest('hex');

export async function saveAppConfig(patch, env = process.env, { expectedRevision } = {}) {
  return configTransactions.run(appConfigPath(env), async () => {
  const dir = appConfigDir(env);
  await fs.mkdir(dir, { recursive: true });
  const existing = await loadAppConfig(env);
  if (expectedRevision !== undefined && appConfigRevision(existing) !== expectedRevision) throw new Error('Storage configuration changed. Review and confirm the new details again.');
  const merged = { ...existing, ...patch, updatedAt: new Date().toISOString() };
  const filePath = appConfigPath(env);
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  try {
    assertActionExecution();
    await fs.writeFile(tempPath, JSON.stringify(merged, null, 2), { mode: 0o600 });
    assertActionExecution();
    await fs.rename(tempPath, filePath);
  } finally {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
  }
  await fs.chmod(filePath, 0o600).catch(() => undefined);
  return merged;
  });
}

// Precedence: explicit vault env > config file > process-scoped packaged default > standalone default.
export function resolveStorageRoot(config = {}, env = process.env) {
  if (String(env.JASPER_OBSIDIAN_VAULT || '').trim()) {
    return { root: expandHome(env.JASPER_OBSIDIAN_VAULT), source: 'env:JASPER_OBSIDIAN_VAULT', envOverride: true };
  }
  if (String(env.JASPER_MEMORY_ROOT || '').trim()) {
    return { root: expandHome(env.JASPER_MEMORY_ROOT), source: 'env:JASPER_MEMORY_ROOT', envOverride: true };
  }
  if (String(config.storageRoot || '').trim()) {
    return { root: expandHome(config.storageRoot), source: 'config', envOverride: false };
  }
  const packaged = String(env.JASPER_PACKAGED_STORAGE_ROOT || '').trim();
  if (packaged) {
    const root = expandHome(packaged);
    if (!path.isAbsolute(root)) throw new Error('Packaged Jasper storage default must be an absolute path.');
    return { root, source: 'packaged-default', envOverride: false };
  }
  return { root: expandHome(DEFAULT_STORAGE_ROOT), source: 'default', envOverride: false };
}

export async function detectObsidianVault(root) {
  try {
    const stat = await fs.stat(path.join(String(root || ''), '.obsidian'));
    return stat.isDirectory();
  } catch {
    return false;
  }
}

function isPathInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// Preview passes probe:false for a read-only path check. Committed staging may
// create the destination and briefly probe writability; reattachment waits until
// startup owns the destination before probing it.
export async function validateStorageRootCandidate(candidate, currentRoot, { probe = true } = {}) {
  const root = expandHome(candidate);
  if (!root || !path.isAbsolute(root)) {
    return { ok: false, message: 'Provide an absolute path (or ~/ path) for the new memory storage root.' };
  }
  async function canonical(candidatePath) {
    try { return await fs.realpath(candidatePath); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(candidatePath);
      if (parent === candidatePath) return candidatePath;
      return path.join(await canonical(parent), path.basename(candidatePath));
    }
  }
  const resolved = await canonical(path.resolve(root));
  const current = currentRoot ? await canonical(path.resolve(expandHome(currentRoot))) : '';
  if (current && resolved === current) {
    return { ok: false, message: 'That is already the current memory storage root.' };
  }
  if (current && isPathInside(current, resolved)) {
    return { ok: false, message: 'The new root cannot be inside the current memory storage root.' };
  }
  if (current && isPathInside(resolved, current)) {
    return { ok: false, message: 'The new root cannot contain the current memory storage root.' };
  }
  if (probe) try {
    await fs.mkdir(resolved, { recursive: true });
    const probe = path.join(resolved, `.jasper-write-probe-${randomUUID()}`);
    await fs.writeFile(probe, 'ok');
    await fs.unlink(probe);
  } catch (error) {
    return { ok: false, message: `The new root is not writable: ${error instanceof Error ? error.message : String(error)}` };
  }
  return {
    ok: true,
    root: resolved,
    isObsidianVault: await detectObsidianVault(resolved),
  };
}

// ---------------------------------------------------------------------------
// External memory connector configuration (stored alongside the storage root).
// The built-in OB1 connector stays env-configured; entries here describe
// user-added remote MCP memory servers.
// ---------------------------------------------------------------------------

export const isMemoryConnectorKeyEnv = name => /^JASPER_MEMORY_CONNECTOR_[A-Z0-9_]{1,96}$/.test(String(name || ''));

export const MEMORY_CONNECTOR_SYNC_MODES = ['off', 'mirror', 'mirror+search'];

export const MEMORY_CONNECTOR_PRESETS = {
  'ob1-compatible': {
    label: 'Open Brain compatible MCP memory server',
    tools: { capture: 'capture_thought', search: 'search_thoughts', list: 'list_thoughts', stats: 'thought_stats' },
    captureArg: 'content',
  },
  custom: {
    label: 'Custom MCP memory server',
    tools: { capture: 'capture_thought', search: 'search_thoughts', list: 'list_thoughts', stats: 'thought_stats' },
    captureArg: 'content',
  },
};

export function normalizeMemoryConnectorConfig(entry = {}) {
  const preset = MEMORY_CONNECTOR_PRESETS[String(entry.preset || '').trim()] ? String(entry.preset).trim() : 'ob1-compatible';
  const presetDefaults = MEMORY_CONNECTOR_PRESETS[preset];
  const syncMode = MEMORY_CONNECTOR_SYNC_MODES.includes(String(entry.syncMode || '').trim())
    ? String(entry.syncMode).trim()
    : 'off';
  const tools = { ...presetDefaults.tools, ...(entry.tools && typeof entry.tools === 'object' ? entry.tools : {}) };
  return {
    id: String(entry.id || '').trim(),
    name: String(entry.name || '').trim() || 'External memory',
    type: 'mcp-memory',
    preset,
    url: String(entry.url || '').trim(),
    // Prefer accessKeyEnv (name of an env var) so the secret never sits in the
    // config file; accessKey is the fallback for users without env access.
    accessKeyEnv: String(entry.accessKeyEnv || '').trim(),
    accessKey: String(entry.accessKey || '').trim(),
    syncMode,
    enabled: entry.enabled !== false,
    tools,
    captureArg: String(entry.captureArg || presetDefaults.captureArg || 'content').trim(),
    timeoutMs: Number.isFinite(Number(entry.timeoutMs)) && Number(entry.timeoutMs) > 0
      ? Math.min(Number(entry.timeoutMs), 60_000)
      : 12_000,
    createdAt: entry.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export function listMemoryConnectorConfigs(config = {}) {
  const entries = Array.isArray(config.memoryConnectors) ? config.memoryConnectors : [];
  return entries.map(normalizeMemoryConnectorConfig).filter(entry => entry.id);
}

export function resolveConnectorAccessKey(entry = {}, env = process.env) {
  if (entry.accessKeyEnv) return isMemoryConnectorKeyEnv(entry.accessKeyEnv) ? String(env[entry.accessKeyEnv] || '').trim() : '';
  return String(entry.accessKey || '').trim();
}

export function publicMemoryConnectorConfig(entry = {}) {
  const { accessKey, ...rest } = entry;
  return { ...rest, url: redactUrlSecrets(rest.url), hasAccessKey: Boolean(accessKey || rest.accessKeyEnv) };
}
