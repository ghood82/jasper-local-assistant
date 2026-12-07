// Test-only loader. The production agent never imports this module.
import fs from 'node:fs/promises';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
const mode = process.env.JASPER_SHUTDOWN_FIXTURE;
const delay = () => new Promise(resolve => setTimeout(resolve, 450));
if (mode === 'startup') {
  const original = fs.readFile;
  let delayed = false;
  fs.readFile = async function (file, ...args) {
    if (!delayed && String(file).endsWith('/generated-apps/servers.json')) {
      delayed = true;
      process.send?.({ event: 'startup-await' });
      await delay();
    }
    return original.call(this, file, ...args);
  };
}
if (mode === 'transaction' || mode === 'transaction-websocket') {
  const original = fs.rename;
  let delayed = false;
  fs.rename = async function (source, target) {
    const result = await original.call(this, source, target);
    if (!delayed && String(target).includes('/Todos/') && String(target).endsWith('.md')) {
      delayed = true;
      process.send?.({ event: 'transaction-await' });
      await new Promise(resolve => setTimeout(resolve, 2500));
    }
    return result;
  };
}
if (mode === 'ui-startup' || mode === 'ui-leader-first') {
  globalThis.fetch = async () => { throw new Error('UI shutdown fixture blocks all network probes.'); };
  const original = childProcess.spawn;
  await fs.mkdir(process.env.JASPER_RUNTIME_ROOT, { recursive: true });
  childProcess.spawn = function (command, args, options) {
    if (command !== 'npm' || args?.[1] !== 'dev:vite' || options?.detached !== true) throw new Error('Unexpected managed UI spawn in shutdown fixture');
    const record = path.join(process.env.JASPER_RUNTIME_ROOT, 'ui-fixture.json');
    let source = `const {spawn}=require('node:child_process');const fs=require('node:fs');const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({pid:process.pid,descendant:c.pid}));setInterval(()=>{},1000)`;
    if (mode === 'ui-leader-first') {
      const descendant = "process.on('SIGTERM',()=>{});require('node:net').createServer().listen(0,'127.0.0.1',function(){process.send({port:this.address().port})});";
      source = `const {spawn}=require('node:child_process');const fs=require('node:fs');const c=spawn(process.execPath,['-e',${JSON.stringify(descendant)}],{stdio:['ignore','ignore','ignore','ipc']});c.once('message',({port})=>{fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({pid:process.pid,descendant:c.pid,port}));c.disconnect();c.unref();process.exit(0)});`;
    }
    return original.call(this, process.execPath, ['-e', source], options);
  };
  syncBuiltinESMExports();
}
process.on('message', message => {
  if (message?.event === 'reject') void Promise.reject(new Error('Synthetic unknown-state rejection'));
});

if (mode === 'transaction-websocket') {
  // No OS helper, Accessibility or camera is used. Promote only the synthetic
  // in-app session record so the real production WebSocket handler can be held
  // open while a real HTTP mutation is being drained. Authorization/device
  // acceptance is outside this teardown fixture.
  const originalSet = Map.prototype.set;
  Map.prototype.set = function (key, value) {
    if (String(key).startsWith('gesture') && value?.sessionId === key && value?.mode === 'in_app' && value.clients instanceof Set) {
      value.mode = 'native';
      process.send?.({ event: 'gesture-promoted' });
    }
    return originalSet.call(this, key, value);
  };
}

if (mode === 'blocked-flush') {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...args) => {
    if (String(chunk).includes('Storage transactions drained.')) {
      process.send?.({ event: 'flush-blocked' });
      return false; // Never invoke the completion callback.
    }
    return write(chunk, ...args);
  };
}
if (mode === 'stop-reject') {
  const originalClose = (await import('node:http')).Server.prototype.close;
  (await import('node:http')).Server.prototype.close = function (...args) {
    originalClose.apply(this, args);
    // The local-agent listener catches close throws; intercom's async stop
    // rejects. Both listeners still close, so this fixture leaks no socket.
    throw new Error('Synthetic listener cleanup rejection');
  };
}
