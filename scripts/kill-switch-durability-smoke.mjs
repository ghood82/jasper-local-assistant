import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createKillSwitchStore } from '../server/security/killSwitchStore.mjs';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-kill-durability-'));
const originalOpen = fs.open;
const originalRename = fs.rename;
const operations = [];
try {
  fs.open = async (...args) => {
    const handle = await originalOpen(...args);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => { operations.push(args[0] === root ? 'directory-sync' : 'file-sync'); return sync(); };
    return handle;
  };
  fs.rename = async (...args) => { operations.push('rename'); return originalRename(...args); };
  const filePath = path.join(root, 'kill-switch.json');
  const store = createKillSwitchStore({ filePath, env: {} });
  assert.equal((await store.setEnabled(true)).persisted, true);
  assert.deepEqual(operations, ['file-sync', 'rename', 'directory-sync'], 'success must mean the contents and rename were flushed in order');
  assert.equal(createKillSwitchStore({ filePath, env: {} }).isActive(), true);
  console.log('Kill switch success flushes the record and its parent directory.');
  let releaseSave;
  const blocked = createKillSwitchStore({ filePath: path.join(root, 'pending.json'), env: {}, writeFile: () => new Promise(resolve => { releaseSave = resolve; }) });
  const changes = [];
  const unsubscribe = blocked.subscribe(active => changes.push(active));
  const saving = blocked.setEnabled(true);
  assert.equal(blocked.isActive(), true, 'stop takes effect synchronously before disk I/O');
  assert.deepEqual(changes, [true], 'outputs receive stop before the save resolves');
  await new Promise(resolve => setImmediate(resolve));
  releaseSave();
  await saving;
  unsubscribe();
  console.log('Kill switch cancels subscribers immediately, before persistence.');
} finally {
  fs.open = originalOpen;
  fs.rename = originalRename;
  await fs.rm(root, { recursive: true, force: true });
}
