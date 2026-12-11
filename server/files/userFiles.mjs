// Lets Jasper find, read and save documents in the user's Downloads,
// Documents and Desktop folders, and nowhere else.
//
// - Paths are checked twice: as written, and after following links, so a
//   link inside Downloads cannot lead out of these folders.
// - Hidden files and folders, files named like secrets, and Jasper's own
//   program folder are never opened. Jasper's data folder is read-only here.
// - Saving never replaces a file unless the caller says overwrite, and then
//   the old version is copied to Jasper's backup folder first.
// - Word, RTF and ODT are read with macOS textutil; PDF with PDFKit through
//   osascript. Both ship with macOS. Web pages are stripped of tags here.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { openDocument } from './openDocument.mjs';
import { acceptChosenDocument, wasChosenDocument } from './chosenDocuments.mjs';
import { replaceWordText } from './editWord.mjs';
import { shellMinimalEnv } from '../security/subprocessEnv.mjs';
import { DocxPackageMissingError, markdownToDocxBuffer } from './markdownDocx.mjs';

const execFileAsync = promisify(execFile);
const activeFileWrites = new Set();

export const USER_FILE_FOLDERS = ['Downloads', 'Documents', 'Desktop'];
const PLAIN_TEXT = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv']);
const CONVERTED_TEXT = new Set(['.docx', '.doc', '.rtf', '.odt', '.html', '.htm']);
export const READABLE_EXTENSIONS = new Set([...PLAIN_TEXT, ...CONVERTED_TEXT, '.pdf']);
export const WRITABLE_EXTENSIONS = new Set(['.docx', '.md', '.markdown', '.txt', '.csv']);
// Names that usually hold passwords or keys. Jasper sends what it reads to an
// AI provider, so these stay closed even when asked.
export const SENSITIVE_NAME = /(^\.env|client[_ -]?secret|credentials?\b|secrets?\b|passwords?|passwd|private[_ -]?key|id_rsa|id_ed25519|keychain|recovery[_ -]?codes?|backup[_ -]?codes?|seed[_ -]?phrase|api[_ -]?keys?)/i;
const PACKAGE_FOLDER = /\.(app|bundle|framework|photoslibrary|musiclibrary|tvlibrary|fcpbundle|imovielibrary|xcodeproj|xcworkspace)$/i;
const SKIPPED_FOLDERS = new Set(['node_modules', 'Library', 'Pods', 'DerivedData', '__pycache__', 'site-packages']);

const MAX_READ_BYTES = 25 * 1024 * 1024;
const DEFAULT_READ_CHARS = 40_000;
const MAX_READ_CHARS = 120_000;
const MAX_WRITE_CHARS = 2_000_000;
const DEFAULT_LIST = 30;
const MAX_LIST = 100;
const DEFAULT_MATCHES = 20;
const MAX_MATCHES = 50;
const MAX_SEARCH_DEPTH = 5;
const MAX_SEARCH_ENTRIES = 25_000;
const MAX_SEARCH_MS = 6000;
const CONVERT_TIMEOUT_MS = 20_000;

const PDF_TEXT_SCRIPT = [
  'ObjC.import("PDFKit");',
  'function run(argv) {',
  '  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));',
  '  if (!doc || doc.isNil()) return "__JASPER_NOT_A_PDF__";',
  '  return ObjC.unwrap(doc.string) || "";',
  '}',
].join('\n');

const failure = (status, message, extra = {}) => ({ ok: false, status, message, ...extra });
const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};
const clampInt = (value, min, max, fallback) => {
  const number = Number.parseInt(value, 10);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};
const permissionCode = error => ['EPERM', 'EACCES'].includes(error?.code)
  || /operation not permitted|permission denied|not authorized/i.test(`${error?.stderr || ''} ${error?.message || ''}`);

function wordsOf(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

function cleanText(text) {
  return String(text || '')
    .replace(/^﻿/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n');
}

export function createUserFiles({
  homeDir = os.homedir(),
  folders = USER_FILE_FOLDERS,
  blockedRoots = [],
  writeBlockedRoots = [],
  backupDir = '',
  exportDir = '',
  platform = process.platform,
  run = execFileAsync,
  reviewOpen = async () => { throw new Error('Open the Jasper desktop app to review this document.'); },
  now = () => new Date(),
} = {}) {
  const roots = folders.map(name => ({ name, lexical: path.join(homeDir, name) }));
  if (exportDir) roots.push({ name: 'Jasper Exports', lexical: path.resolve(exportDir) });
  const folderList = `${folders.slice(0, -1).join(', ')} and ${folders[folders.length - 1]}`;
  const blocked = blockedRoots.filter(Boolean).map(root => path.resolve(root));
  const writeBlocked = writeBlockedRoots.filter(Boolean).map(root => path.resolve(root));

  async function realOrSelf(target) {
    try { return await fs.realpath(target); } catch { return target; }
  }

  // Follows links for a path that may not exist yet: resolves the nearest
  // folder that does exist, then adds the rest back on.
  async function realLocation(target) {
    const tail = [];
    let current = target;
    for (;;) {
      try {
        const real = await fs.realpath(current);
        return tail.length ? path.join(real, ...tail.reverse()) : real;
      } catch (error) {
        if (!['ENOENT', 'ENOTDIR'].includes(error?.code)) throw error;
        const parent = path.dirname(current);
        if (parent === current) return target;
        tail.push(path.basename(current));
        current = parent;
      }
    }
  }

  const displayPath = absolute => exportDir && inside(exportDir, absolute)
    ? path.join('Jasper Exports', path.relative(exportDir, absolute))
    : inside(homeDir, absolute) ? path.relative(homeDir, absolute) || '~' : absolute;
  const folderOf = absolute => roots.find(root => inside(root.lexical, absolute))?.name || 'that';

  function permissionFailure(folder) {
    return failure('macos_permission_needed',
      `macOS hasn't let Jasper into your ${folder} folder yet. Open System Settings > Privacy & Security > Files & Folders, `
      + `find the app that runs Jasper (Jasper, or "Start Jasper" or Terminal for the developer version) and turn on ${folder}. Then try again.`,
      { folder });
  }

  function requestedPath(raw) {
    let text = String(raw ?? '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
    if (!text) return { error: failure('path_required', `Say which file or folder, for example Downloads/notes.docx. Jasper can open files in ${folderList}.`) };
    if (text === '~' || text.startsWith('~/')) text = path.join(homeDir, text.slice(2));
    if (!path.isAbsolute(text)) {
      const [first = '', ...rest] = text.split(/[\\/]+/).filter(Boolean);
      const folder = roots.find(root => root.name.toLowerCase() === first.toLowerCase());
      if (!folder) {
        return { error: failure('outside_allowed_folders', `Jasper can only open files in ${folderList}. Start the path with one of them, for example Downloads/${text}.`) };
      }
      text = path.join(folder.lexical, ...rest);
    }
    return { absolute: path.resolve(text) };
  }

  async function checkPath(raw, { forWrite = false, forEdit = false } = {}) {
    const requested = requestedPath(raw);
    if (requested.error) return requested.error;
    const { absolute } = requested;
    const exportRoot = exportDir && roots.at(-1);
    const isExport = exportRoot && inside(exportRoot.lexical, absolute);
    let root = isExport ? exportRoot : roots.find(item => inside(item.lexical, absolute));
    const selected = !root && await wasChosenDocument(absolute);
    if (selected && (!forWrite || forEdit)) root = { name: 'Selected document', lexical: path.dirname(absolute) };
    if (!root) return failure('outside_allowed_folders', `Jasper can only open files in ${folderList}.`);
    const relative = path.relative(root.lexical, absolute);
    if (relative && relative.split(path.sep).some(part => part.startsWith('.'))) {
      return failure('hidden_path', "Jasper doesn't open hidden files or folders.");
    }
    const [real, rootReal] = await Promise.all([realLocation(absolute), realOrSelf(root.lexical)]);
    if (!inside(rootReal, real)) return failure('outside_allowed_folders', `That path leads outside ${folderList}, so Jasper won't open it.`);
    // A link can point at a hidden file in the same folder: check where it
    // really leads, not only the name it was asked by.
    const realRelative = path.relative(rootReal, real);
    if (realRelative && realRelative.split(path.sep).some(part => part.startsWith('.'))) {
      return failure('hidden_path', "That leads to a hidden file or folder, which Jasper doesn't open.");
    }
    if (blocked.some(item => inside(item, absolute) || inside(item, real))) {
      return failure('protected_path', "That's Jasper's own program folder. Jasper doesn't open it as a document.");
    }
    if (isExport && (rootReal !== path.join(await realOrSelf(path.dirname(exportDir)), path.basename(exportDir))
        || path.relative(root.lexical, absolute) !== realRelative || (forWrite && !forEdit))) {
      return failure('protected_path', 'Use Jasper Documents to create an export. Existing exported Word files can be opened or edited by name.');
    }
    if (forWrite && !(isExport && forEdit) && writeBlocked.some(item => inside(item, absolute) || inside(item, real))) {
      return failure('protected_path', "That's Jasper's own data folder. Save to Downloads, Documents or Desktop instead, or use Jasper's documents for drafts.");
    }
    return { ok: true, absolute, real, root, selected, isRoot: !relative, display: selected ? absolute : displayPath(absolute), names: [...new Set([path.basename(absolute), path.basename(real)])] };
  }

  // Runs one file operation and turns macOS and file-system errors into plain
  // answers the voice model can repeat.
  async function guarded(raw, work) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof DocxPackageMissingError) return failure('docx_unavailable', error.message);
      const requested = requestedPath(raw);
      const folder = requested.absolute ? folderOf(requested.absolute) : 'that';
      if (permissionCode(error)) return permissionFailure(folder);
      if (error?.code === 'ENOENT') {
        return failure('not_found', `Jasper couldn't find ${requested.absolute ? displayPath(requested.absolute) : 'that file'}. Ask Jasper to find it by name.`);
      }
      return failure('file_error', `Jasper couldn't use that file: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function describeEntry(absolute, stat, isFolder) {
    const name = path.basename(absolute);
    return {
      name,
      path: displayPath(absolute),
      kind: isFolder ? 'folder' : 'file',
      size: isFolder ? undefined : stat?.size,
      modifiedAt: stat?.mtime ? stat.mtime.toISOString() : undefined,
      readable: !isFolder && READABLE_EXTENSIONS.has(path.extname(name).toLowerCase()) && !SENSITIVE_NAME.test(name),
    };
  }

  async function listFolder(checked, limit) {
    const entries = await fs.readdir(checked.real, { withFileTypes: true });
    const visible = entries.filter(entry => !entry.name.startsWith('.'));
    const described = await Promise.all(visible.map(async entry => {
      const absolute = path.join(checked.absolute, entry.name);
      const stat = await fs.stat(path.join(checked.real, entry.name)).catch(() => null);
      const isFolder = stat ? stat.isDirectory() : entry.isDirectory();
      return describeEntry(absolute, stat, isFolder && !PACKAGE_FOLDER.test(entry.name));
    }));
    described.sort((a, b) => String(b.modifiedAt || '').localeCompare(String(a.modifiedAt || '')));
    const shown = described.slice(0, limit);
    return {
      ok: true,
      message: visible.length
        ? `${checked.display} has ${visible.length} item${visible.length === 1 ? '' : 's'}${visible.length > shown.length ? `; showing the ${shown.length} most recent` : ''}.`
        : `${checked.display} is empty.`,
      folder: checked.display,
      total: visible.length,
      files: shown,
    };
  }

  // Finds files whose names contain every word asked for. Searches all the
  // starting folders together, shallow levels first, so a big Documents
  // folder cannot hide a file on the Desktop. Does not follow links, skips
  // hidden folders and app bundles, and stops after a bounded number of
  // entries or seconds so a huge folder cannot stall Jasper.
  async function searchFolders(starts, query, limit) {
    const wanted = wordsOf(query);
    const matches = [];
    const deniedFolders = [];
    const startedAt = Date.now();
    let scanned = 0;
    let stoppedEarly = false;
    const visited = new Set();
    const queue = starts.map(start => ({ absolute: start.absolute, real: start.real, depth: 0 }));
    for (let next = 0; next < queue.length && !stoppedEarly; next += 1) {
      const current = queue[next];
      if (visited.has(current.real)) continue;
      visited.add(current.real);
      let entries;
      try {
        entries = await fs.readdir(current.real, { withFileTypes: true });
      } catch (error) {
        if (current.depth === 0 && permissionCode(error)) deniedFolders.push(folderOf(current.absolute));
        continue;
      }
      for (const entry of entries) {
        if (scanned >= MAX_SEARCH_ENTRIES || Date.now() - startedAt > MAX_SEARCH_MS) { stoppedEarly = true; break; }
        scanned += 1;
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
        const absolute = path.join(current.absolute, entry.name);
        const real = path.join(current.real, entry.name);
        const isFolder = entry.isDirectory() && !PACKAGE_FOLDER.test(entry.name);
        const nameWords = wordsOf(entry.name).join(' ');
        if (wanted.every(word => nameWords.includes(word))) {
          const stat = await fs.stat(real).catch(() => null);
          matches.push(describeEntry(absolute, stat, isFolder));
        }
        if (isFolder && current.depth + 1 < MAX_SEARCH_DEPTH && !SKIPPED_FOLDERS.has(entry.name)
          && !blocked.some(item => inside(item, absolute) || inside(item, real))) {
          queue.push({ absolute, real, depth: current.depth + 1 });
        }
      }
    }
    matches.sort((a, b) => String(b.modifiedAt || '').localeCompare(String(a.modifiedAt || '')));
    const shown = matches.slice(0, limit);
    const where = starts.length === 1 ? starts[0].display : folderList;
    if (!shown.length && deniedFolders.length === starts.length) return permissionFailure(deniedFolders[0]);
    const notes = [
      deniedFolders.length ? `macOS hasn't let Jasper into ${deniedFolders.join(' or ')} yet.` : '',
      stoppedEarly ? 'The search stopped early; name the folder to look deeper.' : '',
    ].filter(Boolean).join(' ');
    return {
      ok: true,
      message: `${shown.length ? `Found ${matches.length} match${matches.length === 1 ? '' : 'es'} for "${query}" in ${where}.` : `Nothing in ${where} is named like "${query}".`}${notes ? ` ${notes}` : ''}`,
      query,
      total: matches.length,
      files: shown,
      ...(deniedFolders.length ? { deniedFolders } : {}),
      incomplete: stoppedEarly,
    };
  }

  async function listFiles(args = {}) {
    const rawPath = String(args.path || args.folder || '').trim();
    const query = String(args.query || args.name || '').trim();
    return guarded(rawPath, async () => {
      if (!rawPath && !query) {
        return {
          ok: true,
          message: `Jasper can find, read and save files in ${folderList}. Name a folder to list it, or a few words of a file name to find it.`,
          folders: folders.slice(),
        };
      }
      if (query) {
        if (!wordsOf(query).length) return failure('query_required', 'Say a few words of the file name to look for.');
        const limit = clampInt(args.limit, 1, MAX_MATCHES, DEFAULT_MATCHES);
        if (!rawPath) {
          const starts = await Promise.all(roots.map(async root => ({ absolute: root.lexical, real: await realOrSelf(root.lexical), display: root.name })));
          return searchFolders(starts, query, limit);
        }
        const checked = await checkPath(rawPath);
        if (!checked.ok) return checked;
        const stat = await fs.stat(checked.real);
        if (!stat.isDirectory()) return failure('not_a_folder', `${checked.display} is a file, not a folder.`);
        return searchFolders([checked], query, limit);
      }
      const checked = await checkPath(rawPath);
      if (!checked.ok) return checked;
      const stat = await fs.stat(checked.real);
      if (!stat.isDirectory()) return { ok: true, message: `${checked.display} is a file.`, total: 1, files: [describeEntry(checked.absolute, stat, false)] };
      return listFolder(checked, clampInt(args.limit, 1, MAX_LIST, DEFAULT_LIST));
    });
  }

  async function convertedText(file, extension) {
    // Web pages are stripped here rather than by textutil, which can load
    // their remote images and so tell a server the file was opened.
    if (extension === '.html' || extension === '.htm') return stripHtml(await fs.readFile(file, 'utf8'));
    if (platform !== 'darwin') return null;
    const options = { timeout: CONVERT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: shellMinimalEnv() };
    const { stdout } = await run('/usr/bin/textutil', ['-convert', 'txt', '-encoding', 'UTF-8', '-stdout', file], options);
    return String(stdout || '');
  }

  async function pdfText(file) {
    if (platform !== 'darwin') return null;
    const options = { timeout: CONVERT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: shellMinimalEnv() };
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', PDF_TEXT_SCRIPT, file], options);
    return String(stdout || '');
  }

  async function readFile(args = {}) {
    const rawPath = args.path || args.file;
    return guarded(rawPath, async () => {
      const checked = await checkPath(rawPath);
      if (!checked.ok) return checked;
      const stat = await fs.stat(checked.real);
      if (stat.isDirectory()) return failure('is_folder', `${checked.display} is a folder. Ask Jasper to list it, then pick a file.`);
      if (!stat.isFile()) return failure('not_a_file', `${checked.display} isn't a regular file.`);
      const name = path.basename(checked.absolute);
      // Checked under the name asked for and, for a link, the file it leads
      // to; the real file's type decides how it is read.
      if (checked.names.some(item => SENSITIVE_NAME.test(item))) return failure('sensitive_file', `${name} looks like it holds passwords or keys, so Jasper won't read it.`);
      const unreadable = checked.names.find(item => !READABLE_EXTENSIONS.has(path.extname(item).toLowerCase()));
      if (unreadable) {
        const type = path.extname(unreadable).toLowerCase();
        return failure('unsupported_type', `Jasper can read Word, PDF, RTF, text, Markdown, CSV and web-page files. ${unreadable} is ${type ? `a ${type} file` : 'a file without a type'}.`);
      }
      const extension = path.extname(checked.real).toLowerCase();
      if (args.openInApp === true) {
        if (platform !== 'darwin') return failure('needs_macos', 'Opening in a desktop app requires macOS.');
        if (['.html', '.htm'].includes(extension)) return failure('unsupported_type', 'Ask me to read the saved web page.');
        await reviewOpen(checked.real, args);
        const current = await checkPath(rawPath);
        if (!current.ok || current.real !== checked.real) return failure('file_changed', 'The file moved. Select the document again.');
        const latest = await fs.stat(current.real);
        if (stat.ino !== latest.ino || stat.dev !== latest.dev || stat.mtimeMs !== latest.mtimeMs) return failure('file_changed', 'The file changed. Select the document again.');
        await openDocument(checked.real, run);
        return { ok: true, path: checked.display, message: 'Opened ' + name + '.' };
      }
      if (stat.size > MAX_READ_BYTES) return failure('too_large', `${name} is larger than 25 MB, too big for Jasper to read.`);

      let raw;
      if (PLAIN_TEXT.has(extension)) raw = await fs.readFile(checked.real, 'utf8');
      else if (extension === '.pdf') raw = await pdfText(checked.real);
      else raw = await convertedText(checked.real, extension);
      if (raw === null) return failure('needs_macos', `Reading ${extension} files needs macOS.`);
      if (raw === '__JASPER_NOT_A_PDF__' || raw.trim() === '__JASPER_NOT_A_PDF__') return failure('unreadable', `${name} couldn't be opened as a PDF.`);

      const text = cleanText(raw);
      const total = text.length;
      const offset = clampInt(args.offset, 0, total, 0);
      const maxChars = clampInt(args.maxChars, 1000, MAX_READ_CHARS, DEFAULT_READ_CHARS);
      const part = text.slice(offset, offset + maxChars);
      const end = offset + part.length;
      const truncated = end < total;
      const message = !total
        ? `${name} has no text Jasper can read${extension === '.pdf' ? ' (it may be a scanned image)' : ''}.`
        : truncated
          ? `Read ${name}: characters ${offset + 1} to ${end} of ${total}. Read again with offset ${end} for the rest.`
          : `Read ${name}${offset ? ` from character ${offset + 1}` : ''} (${total} characters).`;
      return {
        ok: true,
        message,
        path: checked.display,
        name,
        format: extension.slice(1),
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        totalChars: total,
        offset,
        truncated,
        nextOffset: truncated ? end : null,
        text: part,
      };
    });
  }

  async function backupCopy(file, name) {
    if (!backupDir) throw new Error('No backup folder is set, so Jasper will not replace files.');
    const stamp = now().toISOString();
    const folder = path.join(backupDir, stamp.slice(0, 10));
    await fs.mkdir(folder, { recursive: true });
    const backupPath = path.join(folder, `${stamp.slice(11, 19).replace(/:/g, '')}-${randomUUID().slice(0, 6)}-${name}`);
    await fs.copyFile(file, backupPath, fsConstants.COPYFILE_EXCL);
    return backupPath;
  }

  async function editWordFile(args, checked) {
    if (checked.names.some(name => SENSITIVE_NAME.test(name) || path.extname(name).toLowerCase() !== '.docx')) {
      return failure('unsupported_type', 'Choose a Word .docx document to edit.');
    }
    const name = path.basename(checked.real);
    const temp = path.join(path.dirname(checked.real), '.' + randomUUID() + '.tmp');
    try {
      const stat = await fs.stat(checked.real);
      if (!stat.isFile() || stat.size > MAX_READ_BYTES) return failure('unsupported_file', 'Choose a regular Word document under 25 MB.');
      const original = await fs.readFile(checked.real);
      const edited = await replaceWordText(original, args.findText, args.replacement);
      await fs.writeFile(temp, edited, { flag: 'wx', mode: stat.mode & 0o777 });
      const backupPath = await backupCopy(checked.real, name);
      if (!(await fs.readFile(backupPath)).equals(original) || !(await fs.readFile(checked.real)).equals(original)) {
        return failure('file_changed', 'The document changed during this edit. Read it again and retry.');
      }
      await fs.rename(temp, checked.real);
      if (checked.selected) await acceptChosenDocument(checked.real);
      return { ok: true, path: checked.display, backupPath, message: 'Edited ' + name + '. The previous version is in Jasper’s File Backups folder.' };
    } finally {
      await fs.rm(temp, { force: true });
    }
  }

  async function writeFile(args = {}) {
    const rawPath = args.path || args.file;
    return guarded(rawPath, async () => {
      const checked = await checkPath(rawPath, { forWrite: true, forEdit: args.edit === true });
      if (!checked.ok) return checked;
      if (activeFileWrites.has(checked.real)) return failure('busy', 'This file is being saved. Try again after the save.');
      activeFileWrites.add(checked.real);
      try {
        return args.edit === true ? await editWordFile(args, checked) : await saveFile(args, checked);
      } finally {
        activeFileWrites.delete(checked.real);
      }
    });
  }

  async function saveFile(args, checked) {
    if (typeof args.content !== 'string') return failure('content_required', 'write_file needs the full text to save as content.');
    if (args.content.length > MAX_WRITE_CHARS) return failure('too_large', 'That is more text than Jasper saves in one file (2 million characters).');
    if (checked.isRoot) return failure('path_required', `Give the file a name, for example ${checked.display}/notes.docx.`);
    const existing = await fs.stat(checked.real).catch(error => {
      if (error?.code === 'ENOENT') return null;
      throw error;
    });
    if (existing?.isDirectory()) return failure('is_folder', `${checked.display} is a folder. Give the file a name inside it.`);
    const name = path.basename(checked.absolute);
    const extension = path.extname(name).toLowerCase();
    if (!extension) return failure('type_required', `Add a file type to ${name}: .docx for Word, or .md, .txt or .csv.`);
    if (!WRITABLE_EXTENSIONS.has(extension)) {
      return failure('unsupported_type', `Jasper saves Word (.docx), Markdown (.md), text (.txt) and CSV (.csv) files, not ${extension}.`);
    }
    if (checked.names.some(item => SENSITIVE_NAME.test(item))) return failure('sensitive_file', `Jasper won't write a file named like it holds passwords or keys (${name}).`);
    if (path.extname(checked.real).toLowerCase() !== extension) {
      return failure('unsupported_type', `${checked.display} is a link to a different kind of file, so Jasper won't write through it.`);
    }
    if (existing && !existing.isFile()) return failure('not_a_file', `${checked.display} isn't a regular file, so Jasper won't replace it.`);
    if (existing && args.overwrite !== true) {
      return failure('file_exists',
        `${checked.display} already exists. Ask the user whether to replace it (Jasper keeps a backup of the old one) or save under a new name.`,
        { path: checked.display });
    }

    const data = extension === '.docx'
      ? await markdownToDocxBuffer({ title: String(args.title || '').trim() || path.basename(name, extension), content: args.content })
      : Buffer.from(args.content.endsWith('\n') ? args.content : `${args.content}\n`, 'utf8');

    const folder = path.dirname(checked.real);
    await fs.mkdir(folder, { recursive: true });
    const backupPath = existing ? await backupCopy(checked.real, name) : '';
    const temp = path.join(folder, `.${name}.jasper-${randomUUID().slice(0, 8)}.tmp`);
    await fs.writeFile(temp, data, { flag: 'wx', mode: existing ? 0o600 : 0o644 });
    try {
      if (existing) {
        // The new version keeps the old one's permissions, so a private
        // document stays private.
        await fs.chmod(temp, existing.mode & 0o777);
        await fs.rename(temp, checked.real);
      } else {
        // Link, then remove the temporary name: a file that appeared in the
        // meantime is never replaced.
        try {
          await fs.link(temp, checked.real);
        } catch (error) {
          if (error?.code === 'EEXIST') throw error;
          await fs.copyFile(temp, checked.real, fsConstants.COPYFILE_EXCL);
        }
        await fs.rm(temp, { force: true });
      }
    } catch (error) {
      await fs.rm(temp, { force: true });
      if (error?.code === 'EEXIST') {
        return failure('file_exists', `${checked.display} was just created by something else. Save under a new name.`, { path: checked.display });
      }
      throw error;
    }
    const where = path.dirname(checked.display);
    return {
      ok: true,
      message: `${existing ? 'Replaced' : 'Saved'} ${name} in ${where}.${backupPath ? ' The old version is kept in Jasper\'s File Backups folder.' : ''}`,
      path: checked.display,
      name,
      bytes: data.length,
      replaced: Boolean(existing),
      ...(backupPath ? { backupPath } : {}),
    };
  }

  return { listFiles, readFile, writeFile, folders: folders.slice() };
}
