import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const chosen = new Map();
const types = new Set(['.docx', '.doc', '.pdf', '.rtf', '.odt', '.txt', '.md', '.markdown', '.csv', '.tsv']);
const under = (root, file) => file.startsWith(root + path.sep);

// Paths arrive only from the desktop file dialog over its inherited private
// channel. A renderer action or model-supplied path cannot register a grant.
export async function acceptChosenDocument(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Choose a document on this Mac.');
  const real = await fs.realpath(file);
  const home = await fs.realpath(os.homedir());
  if ((!under(home, real) && !under('/Volumes', real)) || !types.has(path.extname(real).toLowerCase())
      || real.split(path.sep).some(part => part.startsWith('.') || /\.(?:app|bundle|framework|photoslibrary)$/i.test(part))) {
    throw new Error('Choose a document in your home folder, iCloud Drive or a mounted drive.');
  }
  const stat = await fs.stat(real);
  if (!stat.isFile()) throw new Error('Choose an individual document.');
  chosen.delete(real);
  if (chosen.size >= 32) chosen.delete(chosen.keys().next().value);
  chosen.set(real, { ino: stat.ino, dev: stat.dev });
  return real;
}

export async function wasChosenDocument(real) {
  const entry = chosen.get(real);
  if (!entry || await fs.realpath(real) !== real) return false;
  const stat = await fs.stat(real);
  return stat.ino === entry.ino && stat.dev === entry.dev;
}

export function listenForChosenDocuments(channel) {
  channel.on('message', async message => {
    if (message?.kind !== 'choose-document' || typeof message.id !== 'string') return;
    const response = { kind: 'chosen-document', id: message.id };
    try { response.path = await acceptChosenDocument(message.path); }
    catch (error) { response.error = error.message; }
    if (channel.connected) channel.send(response, () => {});
  });
}
