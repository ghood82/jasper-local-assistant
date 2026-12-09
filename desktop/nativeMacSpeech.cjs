const { spawn } = require('node:child_process');
const path = require('node:path');

function createMacSpeech({ directory, spawnHelper = spawn }) {
  let active;
  let enabled = false;
  const stop = (id) => {
    if (!active || (id !== undefined && id !== active.id)) return;
    const { child } = active;
    active = null;
    child.stdin.end();
    child.kill();
  };
  return {
    enable() { enabled = true; },
    reset() { enabled = false; stop(); },
    stop,
    start(id, notify) {
      if (!enabled) throw new Error('Click Start voice or Start wake listening to enable Mac Voice.');
      if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid speech session.');
      stop();
      const child = spawnHelper(path.join(directory, 'jasper-mac-speech'), ['--listen'], {
        stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: '/usr/bin:/bin' },
      });
      active = { id, child };
      let pending = '';
      const fail = message => {
        if (active?.child !== child) return;
        stop(id);
        notify({ id, type: 'error', text: message });
      };
      child.stdin.on('error', () => {});
      child.on('error', () => fail('The installed Mac speech helper could not run.'));
      child.on('close', () => {
        if (active?.child !== child) return;
        active = null;
        notify({ id, type: 'error', text: 'The Mac speech helper stopped.' });
      });
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        if (active?.child !== child) return;
        pending += chunk;
        let offset;
        while ((offset = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, offset);
          pending = pending.slice(offset + 1);
          let event;
          try { event = JSON.parse(line); } catch { fail('The Mac speech helper returned an invalid response.'); return; }
          if (!['ready', 'partial', 'final', 'end', 'error'].includes(event?.type) || typeof event.text !== 'string' || event.text.length > 8000) {
            fail('The Mac speech helper returned an invalid event.'); return;
          }
          if (event.type === 'end') { stop(id); notify({ id, type: 'end', text: '' }); return; }
          if (event.type === 'error') { fail(event.text); return; }
          notify({ id, type: event.type, text: event.text });
          if (active?.child !== child) return;
        }
        if (pending.length > 32768) fail('The Mac speech helper returned an oversized event.');
      });
    },
  };
}

module.exports = { createMacSpeech };
