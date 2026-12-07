// Cross-process ownership for local-agent stores. Never reclaim an existing lock
// automatically: a PID probe cannot prove another process has stopped writing.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import os from 'node:os';

// Shared by every config/runtime profile for this OS user. Never place these
// claims in the vault or derive the registry from JASPER_APP_CONFIG_DIR.
export function vaultOwnershipDirectory(root, home = os.homedir()) {
  const registry = process.platform === 'darwin'
    ? path.join(home, 'Library', 'Application Support', 'Jasper', 'vault-locks')
    : path.join(home, '.local', 'state', 'jasper', 'vault-locks');
  const canonical = fs.realpathSync(root);
  const relative = path.relative(canonical, registry);
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) {
    throw new Error('The vault cannot contain Jasper’s machine-local ownership registry. Choose a separate vault folder.');
  }
  return path.join(registry, `${createHash('sha256').update(canonical).digest('hex')}.lock`);
}

export function createAgentOwnership() {
  const claimed = new Map();
  function release() {
    for (const [directory, token] of [...claimed].reverse()) {
      try {
        const ownerPath = path.join(directory, 'owner.json');
        if (JSON.parse(fs.readFileSync(ownerPath, 'utf8')).token !== token) continue;
        fs.unlinkSync(ownerPath);
        fs.rmdirSync(directory);
      } catch { /* Never remove an ownership record we cannot identify. */ }
    }
    claimed.clear();
  }
  process.once('exit', release);
  for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(signal, () => {
      // A later-installed graceful shutdown handler owns termination when
      // present. Keep all claims until it actually exits, including its drain.
      if (process.listenerCount(signal) === 0) process.exit(exitCode);
    });
  }
  function claimDirectory(directory, metadata = {}) {
    fs.mkdirSync(path.dirname(directory), { recursive: true, mode: 0o700 });
    if (claimed.has(directory)) return;
    try { fs.mkdirSync(directory, { mode: 0o700 }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Error(`Jasper storage is already owned or has an unrecovered ownership lock: ${directory}. Stop the owning agent before restarting. After a crash, verify that no agent uses these stores before manually removing this lock; startup will not reclaim it.`);
    }
    const token = randomUUID();
    // A crash between mkdir and this write leaves an ambiguous lock, which
    // also fails closed. The owner file contains diagnostics, never secrets.
    fs.writeFileSync(path.join(directory, 'owner.json'), JSON.stringify({
      pid: process.pid, token, hostname: os.hostname(), startedAt: new Date().toISOString(), ...metadata,
    }), { flag: 'wx', mode: 0o600 });
    claimed.set(directory, token);
  }
  return {
    claim(root) {
      fs.mkdirSync(root, { recursive: true });
      claimDirectory(path.join(fs.realpathSync(root), '.jasper-agent-owner.lock'));
    },
    claimVault(root) {
      fs.mkdirSync(root, { recursive: true });
      const canonical = fs.realpathSync(root);
      const legacy = path.join(canonical, '.jasper-agent-owner.lock');
      const legacyExists = (() => { try { fs.lstatSync(legacy); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } })();
      if (legacyExists) {
        throw new Error(`Jasper found a legacy or cloud-synced vault ownership lock: ${legacy}. Startup refuses to reclaim it, including locks copied from another machine. Stop all agents using this vault on every synced machine and verify no writer remains before manually removing this exact legacy lock. New vault claims live outside the synced vault.`);
      }
      claimDirectory(vaultOwnershipDirectory(canonical), { kind: 'vault', vault: canonical });
    },
  };
}
