const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

// Protect the exact-build receipt with Electron's Mac Keychain encryption.
// Keep it outside Jasper's model data and never expose it over the agent API.
function createLocalMacApprovalConsent(directory, safeStorage) {
  const file = path.join(directory, 'local-mac-approval');
  return {
    async matches(fingerprint) {
      try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size > 4096 || (stat.mode & 0o077)) return false;
        const result = await safeStorage.decryptStringAsync(await fs.readFile(file));
        return result.result === fingerprint;
      } catch { return false; }
    },
    async save(fingerprint) {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('Unlock your Mac keychain to save the approval.');
      const encrypted = await safeStorage.encryptStringAsync(fingerprint);
      const temporary = file + '.' + randomUUID();
      try {
        await fs.writeFile(temporary, encrypted, { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, file);
      } finally { await fs.rm(temporary, { force: true }); }
    },
    async revoke() {
      await fs.rm(file, { force: true });
    },
  };
}
module.exports = { createLocalMacApprovalConsent };
