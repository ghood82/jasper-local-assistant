import { Readable } from 'node:stream';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MAX_XML_BYTES = 8 * 1024 * 1024;
const unsafeText = /[\u0000-\u001F\uFFFE\uFFFF]/u;

async function readXml(part) {
  let size = 0;
  const chunks = [];
  const source = part.nodeStream('nodebuffer');
  for await (const chunk of new Readable().wrap(source)) {
    size += chunk.length;
    if (size > MAX_XML_BYTES) {
      source.destroy();
      throw new Error('This document is too large for an in-place edit.');
    }
    chunks.push(chunk);
  }
  const xml = Buffer.concat(chunks).toString('utf8');
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('This Word document uses unsupported XML.');
  return new DOMParser({ onError: () => { throw new Error('The Word document contains invalid XML.'); } }).parseFromString(xml, 'application/xml');
}

// A Word paragraph can split a phrase across several differently styled runs.
// Fields, hyperlinks, breaks and revisions are boundaries, so an edit never
// moves visible text across them or changes a formula or link destination.
function textGroups(paragraph) {
  const groups = [];
  let group = [];
  const boundary = () => { if (group.length) groups.push(group); group = []; };
  for (const child of Array.from(paragraph.childNodes)) {
    if (child.nodeType !== 1) continue;
    if (child.namespaceURI !== WORD || child.localName !== 'r') { boundary(); continue; }
    for (const node of Array.from(child.childNodes)) {
      if (node.nodeType !== 1 || (node.namespaceURI === WORD && node.localName === 'rPr')) continue;
      if (node.namespaceURI === WORD && node.localName === 't') group.push(node);
      else boundary();
    }
  }
  boundary();
  return groups;
}

export async function replaceWordText(buffer, findText, replacement) {
  if (typeof findText !== 'string' || !findText.trim() || typeof replacement !== 'string'
      || findText.length > 16000 || replacement.length > 16000 || unsafeText.test(findText + replacement)) {
    throw new Error('Give the original words and their replacement within one paragraph.');
  }
  const zip = await JSZip.loadAsync(buffer);
  if (Object.keys(zip.files).some(name => /^_xmlsignatures\/|vbaProject\.bin$/i.test(name))) {
    throw new Error('Open this signed or macro-enabled document in Word to edit it.');
  }
  const settings = zip.file('word/settings.xml');
  if (settings) {
    const doc = await readXml(settings);
    if (doc.getElementsByTagNameNS(WORD, 'documentProtection').length || doc.getElementsByTagNameNS(WORD, 'trackRevisions').length) {
      throw new Error('Use Word to edit a protected document or one with Track Changes enabled.');
    }
  }
  const part = zip.file('word/document.xml');
  if (!part) throw new Error('This file does not contain a Word document body.');
  const doc = await readXml(part);
  let match;
  for (const paragraph of Array.from(doc.getElementsByTagNameNS(WORD, 'p'))) {
    for (const nodes of textGroups(paragraph)) {
      const text = nodes.map(n => n.textContent).join('');
      const start = text.indexOf(findText);
      if (start < 0) continue;
      if (match || text.indexOf(findText, start + 1) !== -1) throw new Error('Those words occur more than once. Include more surrounding words.');
      match = { nodes, start };
    }
  }
  if (!match) throw new Error('I could not find those exact words in editable body text. The file is unchanged.');
  let offset = 0;
  const end = match.start + findText.length;
  for (const node of match.nodes) {
    const original = node.textContent;
    const next = offset + original.length;
    if (next > match.start && offset < end) {
      const before = original.slice(0, Math.max(0, match.start - offset));
      const after = original.slice(Math.max(0, end - offset));
      node.textContent = before + (offset <= match.start ? replacement : '') + after;
      node.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    }
    offset = next;
  }
  zip.file('word/document.xml', new XMLSerializer().serializeToString(doc));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
