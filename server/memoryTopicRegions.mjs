import { createHash } from 'node:crypto';

const START = '<!-- jasper-memory-topic:v2 ';
const END = '<!-- /jasper-memory-topic:v2 -->';
const hash = text => createHash('sha256').update(text).digest('hex');
// Derived topic formatting is canonical; original content remains in snapshots.
const normalize = text => text.replace(/\r\n?/g, '\n').replace(/[\t ]+$/gm, '');
const escapeMarkers = text => text.replace(/<!-- (\/?jasper-memory-topic:v2)/g, '&lt;!-- $1');

export function isGeneratedMemoryTopic(text) {
  return String(text).startsWith(START);
}

// Never infer ownership of old text. Only verified regions can be replaced.
// Recovery is manual and preserves content: remove the reserved marker lines
// (not their contents), leaving those edits as user-owned text, then retry.
export function mergeMemoryTopic(existing, generated, topicPath = 'this topic') {
  const body = generated ? `${normalize(escapeMarkers(generated)).trim()}\n` : '';
  const region = body ? `${START}${hash(body)} -->\n${body}${END}\n` : '';
  // Only standalone reserved lines delimit ownership. Inline documentation,
  // quotations and Markdown blockquotes belong to the user, not this parser.
  const starts = [...existing.matchAll(/^<!-- jasper-memory-topic:v2 [^\r\n]*-->[\t ]*\r?$/gm)];
  const ends = [...existing.matchAll(/^<!-- \/jasper-memory-topic:v2 -->[\t ]*\r?$/gm)];
  if (!starts.length && !ends.length) return region ? `${existing}${existing ? '\n\n' : ''}${region}` : existing;
  const markerLines = [...starts, ...ends].map(match => existing.slice(0, match.index).split('\n').length).sort((a, b) => a - b);
  const recovery = `Preserving "${topicPath}". Marker lines: ${markerLines.join(', ')}. Back up this page, then remove only all Jasper memory-topic marker lines while keeping their content, and retry. Retained text becomes user-owned and is not erased by memory deletion.`;
  const start = starts[0]?.index ?? -1;
  const end = ends[0]?.index ?? -1;
  if (starts.length !== 1 || ends.length !== 1 || end < start) throw new Error(`Memory topic has ambiguous generated-region markers. ${recovery}`);
  const headerEnd = existing.indexOf('\n', start);
  const header = existing.slice(start, headerEnd).trimEnd();
  const expected = header.match(/^<!-- jasper-memory-topic:v2 ([a-f0-9]{64}) -->$/)?.[1];
  const existingBody = existing.slice(headerEnd + 1, end);
  if (!expected || (hash(existingBody) !== expected && hash(normalize(existingBody)) !== expected)) throw new Error(`The generated memory topic region was edited outside Jasper. ${recovery}`);
  const markerEnd = end + ends[0][0].length;
  const afterEnd = markerEnd + (existing[markerEnd] === '\n' ? 1 : 0);
  return existing.slice(0, start) + region + existing.slice(afterEnd);
}
