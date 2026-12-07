const { createHash } = require('node:crypto');
const MAX_MESSAGE_BYTES = 64 * 1024;
const LIFETIME_MS = 60_000;
const bindingFor = request => createHash('sha256').update(JSON.stringify({
  session: request.session, id: request.id, action: request.action,
  args: request.args, expiresAt: request.expiresAt,
})).digest('hex');

function readMessages(pipe, receive, disconnect) {
  let buffered = '';
  let closed = false;
  const fail = () => { if (!closed) { closed = true; disconnect(); } };
  pipe.setEncoding('utf8');
  pipe.on('data', chunk => {
    if (closed) return;
    buffered += chunk;
    if (Buffer.byteLength(buffered) > MAX_MESSAGE_BYTES) return fail();
    let end;
    while ((end = buffered.indexOf('\n')) >= 0 && !closed) {
      const line = buffered.slice(0, end);
      buffered = buffered.slice(end + 1);
      try { receive(JSON.parse(line)); } catch { fail(); }
    }
  });
  pipe.on('error', fail);
  pipe.on('end', fail);
  pipe.on('close', fail);
  return fail;
}
const sendMessage = (pipe, value) => pipe.write(`${JSON.stringify(value)}\n`);
module.exports = { MAX_MESSAGE_BYTES, LIFETIME_MS, bindingFor, readMessages, sendMessage };
