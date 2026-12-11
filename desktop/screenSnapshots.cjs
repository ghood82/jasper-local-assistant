// Only the dashboard's policy-checked local helper gets this IPC channel.
const kind = 'jasper-screen-snapshot';

async function capture({ desktopCapturer, systemPreferences }, request) {
  const status = systemPreferences.getMediaAccessStatus('screen');
  if (['denied', 'restricted'].includes(status)) throw new Error('Screen Recording is off for Jasper. In Setup, open Allow Mac access and click Allow next to Screen Recording.');
  const bounded = (n, low, high) => Math.max(low, Math.min(high, Math.trunc(Number(n) || low)));
  const edge = bounded(request.maxEdge, 720, 2400);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: edge, height: edge }, fetchWindowIcons: false });
  if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') throw new Error('Screen Recording is not on yet. In Setup, open Allow Mac access: click Allow, or Quit & Reopen Jasper if it asks.');
  const capturedAt = new Date().toISOString();
  const screens = [];
  for (const source of sources.slice(0, bounded(request.maxDisplays, 1, 6))) {
    if (source.thumbnail.isEmpty()) continue;
    const { width, height } = source.thumbnail.getSize();
    const bytes = source.thumbnail.toJPEG(75);
    if (!bytes.length || width <= 1 || height <= 1) continue;
    const displayIndex = screens.length + 1;
    screens.push({ displayIndex, label: 'Monitor ' + displayIndex, width, height, capturedAt,
      mimeType: 'image/jpeg', imageBase64: bytes.toString('base64') });
  }
  if (!screens.length) throw new Error('No display image was available. Check Screen Recording in Mac permissions and try again.');
  return { ok: true, screens, capturedAt, message: 'Captured ' + screens.length + ' display(s).' };
}

function attachScreenSnapshots(child, electron) {
  let busy = false;
  const reply = data => { if (child.connected) child.send(data, () => {}); };
  child.on('message', async message => {
    if (message?.kind !== kind || typeof message.id !== 'string' || message.id.length > 64) return;
    const envelope = { kind, id: message.id };
    if (busy) return reply({ ...envelope, error: 'A screen capture is already in progress.' });
    busy = true;
    try { reply({ ...envelope, result: await capture(electron, message) }); }
    catch (error) { reply({ ...envelope, error: error.message || 'Screen capture failed.' }); }
    finally { busy = false; }
  });
}

function requestScreenSnapshot(channel, args, id) {
  return new Promise((resolve, reject) => {
    const finish = (error, result) => {
      clearTimeout(timer);
      channel.off('message', receive);
      channel.off('disconnect', disconnected);
      if (error) reject(error);
      else resolve(result);
    };
    const receive = message => {
      if (message?.kind === kind && message.id === id) finish(message.error ? new Error(message.error) : null, message.result);
    };
    const disconnected = () => finish(new Error('The Jasper desktop window disconnected.'));
    const timer = setTimeout(() => finish(new Error('Screen capture timed out. Review Screen Recording in Mac permissions.')), 20000);
    channel.on('message', receive);
    channel.once('disconnect', disconnected);
    channel.send({ kind, id, maxDisplays: args.maxDisplays, maxEdge: args.maxEdge }, error => { if (error) finish(error); });
  });
}
module.exports = { capture, attachScreenSnapshots, requestScreenSnapshot };
