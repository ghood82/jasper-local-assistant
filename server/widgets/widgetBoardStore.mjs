// The Home widget board, saved as one JSON file in the JASPER folder
// (<JASPER folder>/Widgets/board.json), so the layout and each card's
// refresh settings live with the rest of the user's Jasper data and survive
// a browser reset or a reinstall. The dashboard keeps a copy in its own
// storage for a fast start; this file is the one that wins.
//
// The file is checked on the way in and out: only known card types, at most
// 12 cards, and a size cap, so a hand-edited or damaged file cannot break Home.

import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const WIDGET_BOARD_FILE = path.join('Widgets', 'board.json');
const WIDGET_TYPES = new Set(['stat', 'bar', 'line', 'funnel', 'list', 'brief']);
const MAX_WIDGETS = 12;
const MAX_BYTES = 256 * 1024;

export function cleanBoard(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.widgets) ? raw.widgets : [];
  const seen = new Set();
  const widgets = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = String(item.id || '').slice(0, 40);
    if (!id || seen.has(id) || !WIDGET_TYPES.has(item.type) || typeof item.title !== 'string') continue;
    seen.add(id);
    widgets.push(item);
    if (widgets.length >= MAX_WIDGETS) break;
  }
  return widgets;
}

export function createWidgetBoardStore({ rootDir, now = () => new Date() } = {}) {
  const file = () => path.join(typeof rootDir === 'function' ? rootDir() : rootDir, WIDGET_BOARD_FILE);

  async function load() {
    let text;
    try {
      text = await readFile(file(), 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') return { ok: true, exists: false, widgets: [], updatedAt: '', file: file(), message: 'No saved Home board yet.' };
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      // ok: true so the dashboard gets the details; it keeps its own copy and
      // does not overwrite a file the user may be fixing by hand.
      return { ok: true, status: 'unreadable', unreadable: true, exists: true, widgets: [], file: file(), message: `The saved Home board at ${file()} is not valid JSON. Fix or delete it.` };
    }
    const widgets = cleanBoard(parsed);
    return { ok: true, exists: true, widgets, updatedAt: String(parsed?.updatedAt || ''), file: file(), message: `Loaded ${widgets.length} Home card${widgets.length === 1 ? '' : 's'}.` };
  }

  async function save({ widgets } = {}) {
    if (!Array.isArray(widgets)) return { ok: false, message: 'widgets must be a list.' };
    const clean = cleanBoard(widgets);
    const updatedAt = now().toISOString();
    const text = `${JSON.stringify({ version: 1, updatedAt, widgets: clean }, null, 2)}\n`;
    if (Buffer.byteLength(text) > MAX_BYTES) return { ok: false, message: 'The Home board is too large to save.' };
    const target = file();
    await mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, text, 'utf8');
      await rename(temp, target);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
    return { ok: true, saved: clean.length, updatedAt, file: target, message: `Saved ${clean.length} Home card${clean.length === 1 ? '' : 's'}.` };
  }

  return { load, save, file };
}
