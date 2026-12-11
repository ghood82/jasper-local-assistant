// These native dialogs review a fixed document/open-composer action. They
// cannot authorize keystrokes, shortcuts, shell commands or policy changes.
function attachHandoffReview(child, { dialog, getWindow }) {
  let active;
  child.on('exit', () => active?.abort());
  child.on('message', async message => {
    if (message?.kind !== 'review-handoff' || typeof message.id !== 'string' || message.id.length > 64) return;
    const codex = message.operation === 'codex';
    if ((!codex && message.operation !== 'document') || typeof message.detail !== 'string' || message.detail.length > 4096) return;
    const reply = accepted => { if (child.connected) child.send({ kind: 'handoff-reviewed', id: message.id, accepted }, () => {}); };
    const window = getWindow();
    if (active || !window || window.isDestroyed()) return reply(false);
    const controller = new AbortController();
    active = controller;
    const timer = setTimeout(() => controller.abort(), 60000);
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question', title: 'Jasper', message: codex ? 'Open the Codex composer?' : 'Open this document on your Mac?',
        detail: (codex ? 'Review the draft in Codex before sending.\n\n' : '') + message.detail,
        buttons: ['Cancel', codex ? 'Open Codex' : 'Open document'], defaultId: 1, cancelId: 0, signal: controller.signal,
      });
      reply(response === 1 && !controller.signal.aborted);
    } catch { reply(false); }
    finally { clearTimeout(timer); active = undefined; }
  });
}

function requestHandoffReview(channel, operation, detail, id) {
  if (!channel.connected || typeof channel.send !== 'function') return Promise.reject(new Error('Open the installed Jasper desktop app to review this request.'));
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer);
      channel.off('disconnect', disconnected);
      channel.off('message', receive);
      if (error) reject(error);
      else resolve();
    };
    const disconnected = () => finish(new Error('The desktop window disconnected.'));
    const receive = message => {
      if (message?.kind === 'handoff-reviewed' && message.id === id) finish(message.accepted === true ? null : new Error('Opening cancelled.'));
    };
    const timer = setTimeout(() => finish(new Error('The request to open the app expired.')), 62000);
    channel.once('disconnect', disconnected);
    channel.on('message', receive);
    channel.send({ kind: 'review-handoff', operation, detail, id }, error => { if (error) finish(error); });
  });
}
module.exports = { attachHandoffReview, requestHandoffReview };
