import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const TRUTHY = /^(1|true|yes|on)$/i;

export const isKillSwitchForcedByEnv = (env = {}) => TRUTHY.test(String(env?.JASPER_KILL_SWITCH || '').trim());

export const requestsKillSwitchOff = (args = {}) => args?.enabled === false || args?.active === false || args?.value === false;

async function writeFileAtomic(filePath, contents) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    const file = await fsp.open(tempPath, 'wx', 0o600);
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    await fsp.rename(tempPath, filePath);
    const directory = await fsp.open(path.dirname(filePath), 'r');
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch (error) {
    await fsp.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function readSaved(filePath) {
  const name = path.basename(filePath);
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: 'absent' };
    return { state: 'unreadable', problem: `Jasper could not read ${name} (${error?.code || 'read error'}), so the kill switch stays on.` };
  }
  try {
    const saved = JSON.parse(raw);
    if (saved && typeof saved === 'object' && !Array.isArray(saved) && typeof saved.enabled === 'boolean') {
      return { state: saved.enabled ? 'on' : 'off', updatedAt: typeof saved.updatedAt === 'string' ? saved.updatedAt : '' };
    }
  } catch {}
  return { state: 'unreadable', problem: `${name} is not a valid kill switch record, so the kill switch stays on.` };
}

// Precedence: JASPER_KILL_SWITCH truthy in the agent's environment at start
// forces the switch on for that run; otherwise the saved record applies (no
// record means off; an unreadable or invalid record means on). Without a file
// path the state lives only in env.JASPER_KILL_SWITCH for this process.
export function createKillSwitchStore({ filePath = '', env = process.env, writeFile = writeFileAtomic, now = () => new Date() } = {}) {
  const listeners = new Set();
  const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
  const publish = active => { for (const listener of listeners) { try { listener(active); } catch {} } };
  if (!filePath) {
    return {
      subscribe,
      isActive: () => isKillSwitchForcedByEnv(env),
      async setEnabled(enabled) {
        env.JASPER_KILL_SWITCH = enabled ? 'true' : 'false';
        publish(isKillSwitchForcedByEnv(env));
        return { ok: true, active: enabled, persisted: false };
      },
      status: () => ({ active: isKillSwitchForcedByEnv(env), source: 'environment', persisted: false }),
    };
  }

  const forcedByEnvironment = isKillSwitchForcedByEnv(env);
  let saved = readSaved(filePath);
  let unsavedEnable = false;
  let pendingEnables = 0;
  let queue = Promise.resolve();

  const isActive = () => forcedByEnvironment || pendingEnables > 0 || unsavedEnable || saved.state === 'on' || saved.state === 'unreadable';

  async function apply(enabled) {
    if (!enabled && forcedByEnvironment) {
      return {
        ok: false,
        status: 'kill_switch_forced_by_environment',
        active: true,
        message: 'The kill switch is forced on by JASPER_KILL_SWITCH in the local agent environment. Remove it and restart the agent to turn the kill switch off.',
      };
    }
    if (saved.state === (enabled ? 'on' : 'off') && !unsavedEnable) return { ok: true, active: isActive(), persisted: true };
    const record = { version: 1, enabled, updatedAt: now().toISOString() };
    try {
      await writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`);
    } catch (error) {
      if (enabled) {
        unsavedEnable = true;
        return {
          ok: true,
          active: true,
          persisted: false,
          status: 'kill_switch_not_saved',
          message: `Jasper kill switch is now active, but it could not be saved (${error?.code || 'write error'}). It will turn off if the local agent restarts.`,
        };
      }
      return {
        ok: false,
        status: 'kill_switch_save_failed',
        active: isActive(),
        persisted: false,
        message: `Jasper could not save the kill switch change (${error?.code || 'write error'}), so it stays on.`,
      };
    }
    saved = { state: enabled ? 'on' : 'off', updatedAt: record.updatedAt };
    unsavedEnable = false;
    return { ok: true, active: isActive(), persisted: true };
  }

  return {
    isActive,
    subscribe,
    setEnabled(enabled) {
      const enable = enabled === true;
      if (enable) {
        pendingEnables += 1;
        publish(true);
      }
      const next = queue.then(() => apply(enable)).finally(() => {
        if (enable) pendingEnables -= 1;
        publish(isActive());
      });
      queue = next.catch(() => undefined);
      return next;
    },
    status: () => ({
      active: isActive(),
      source: forcedByEnvironment ? 'environment' : 'saved',
      forcedByEnvironment,
      saved: saved.state,
      persisted: !unsavedEnable && pendingEnables === 0,
      ...(saved.updatedAt ? { updatedAt: saved.updatedAt } : {}),
      ...(saved.problem ? { problem: saved.problem } : {}),
    }),
  };
}
