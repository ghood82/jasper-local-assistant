// Prints what each failed browser test saw, so a red run can be read from the
// job log alone (the uploaded traces need a download and a trace viewer).
//
// For every trace Playwright kept under test-results/ it prints the error and
// page snapshot from error-context.md and a timeline taken from the trace: the test's
// page actions, when the page painted, console messages, and what it requested.
// Times are milliseconds after the first navigation started.
//
// Two things to know when reading it. A snapshot printed right under the error
// (no "Page snapshot" heading) is from the last time the page answered the
// failing check, which can be seconds before the failure. And "page answered
// N ms later" on a step means the page was too busy to respond when the step
// ended: look there first for a page that is held up, not wrong.
//
// Usage: node scripts/print-failed-browser-tests.mjs [folder]   (needs `unzip`)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'test-results');
const MAX_DETAIL_CHARS = 7000;
const MAX_LINES = 60;
const BUSY_PAGE_MS = 250;

const find = (folder, name) => fs.existsSync(folder)
  ? fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(folder, entry.name);
    return entry.isDirectory() ? find(full, name) : entry.name === name ? [full] : [];
  })
  : [];

const entries = (zip, pattern) => {
  try {
    return execFileSync('unzip', ['-p', zip, pattern], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
      .split('\n').flatMap(line => { try { return line ? [JSON.parse(line)] : []; } catch { return []; } });
  } catch { return []; }
};

const short = (value, length = 160) => String(value ?? '').replace(/\s+/g, ' ').slice(0, length);
const shown = (lines, limit = MAX_LINES) => lines.length > limit
  ? [...lines.slice(0, limit), `    … ${lines.length - limit} more`] : lines;

function describe(zip) {
  const trace = entries(zip, '*-trace.trace');
  const network = entries(zip, '*-trace.network').map(entry => entry.snapshot).filter(Boolean);
  const first = trace.find(entry => entry.type === 'before' && entry.method === 'goto');
  if (!first) return ['  (no page navigation in this trace)'];
  const at = time => String(Math.round(time - first.startTime)).padStart(7);
  const ends = new Map(trace.filter(entry => entry.type === 'after').map(entry => [entry.callId, entry]));
  const snapshotTimes = new Map(trace.filter(entry => entry.type === 'frame-snapshot').map(entry => [entry.snapshot?.snapshotName, entry.snapshot?.timestamp]));
  const answeredLate = end => {
    const lag = (snapshotTimes.get(end.afterSnapshot) ?? end.endTime) - end.endTime;
    return lag >= BUSY_PAGE_MS ? ` (page answered ${Math.round(lag)} ms later)` : '';
  };

  const timeline = [];
  for (const entry of trace) {
    if (entry.type === 'before' && !['continue', 'abort', 'fulfill'].includes(entry.method)) {
      const end = ends.get(entry.callId);
      const detail = short(entry.params?.url || entry.params?.selector || entry.params?.expression || '', 110);
      timeline.push([entry.startTime, `${entry.method} ${detail}`.trim()]);
      if (end) timeline.push([end.endTime, `${entry.method} ${end.error ? `FAILED: ${short(end.error.message || end.error.error?.message, 110)}` : 'done'}${answeredLate(end)}`]);
    }
    if (entry.type === 'console' && entry.messageType !== 'log' && entry.messageType !== 'debug' && entry.messageType !== 'info') {
      timeline.push([entry.time, `console ${entry.messageType}: ${short(entry.text)}${entry.location?.url ? ` (${short(entry.location.url, 80)})` : ''}`]);
    }
    if (entry.type === 'event' && /pageError|crash/i.test(entry.method || '')) {
      timeline.push([entry.time, `${entry.method}: ${short(JSON.stringify(entry.params), 200)}`]);
    }
  }
  timeline.sort((a, b) => a[0] - b[0]);

  const frames = trace.filter(entry => entry.type === 'screencast-frame').map(entry => Math.round(entry.timestamp - first.startTime));
  const loaded = ends.get(first.callId)?.endTime ?? Infinity;
  const request = item => `${at(item._monotonicTime)} ${item._wasAborted ? 'blocked' : `${String(item.response?.status ?? '').padStart(3)} ${String(Math.round(item.time)).padStart(5)}ms`} ${short(item.request?.url, 110)}`;
  const answered = network.filter(item => !item._wasAborted);
  const late = answered.filter(item => item._monotonicTime > loaded).sort((a, b) => a._monotonicTime - b._monotonicTime);
  const slowest = [...answered].sort((a, b) => b.time - a.time).slice(0, 8);
  const lastDone = Math.max(...answered.map(item => item._monotonicTime + Math.max(0, item.time)));

  return [
    '  timeline (ms after navigation started):',
    ...shown(timeline.map(([time, text]) => `  ${at(time)} ${text}`)),
    `  page painted at: ${frames.join(' ') || '(no frames recorded)'}`,
    `  requests: ${network.length} (${network.length - answered.length} blocked by the test); last answer at ${at(lastDone).trim()}`,
    '  requested after the page finished loading:',
    ...shown(late.map(item => `  ${request(item)}`), 40),
    '  slowest answers:',
    ...slowest.map(item => `  ${request(item)}`),
  ];
}

const traces = find(root, 'trace.zip');
if (!traces.length) console.log(`No kept traces under ${root}.`);
for (const zip of traces) {
  console.log(`\n===== ${path.relative(root, path.dirname(zip)) || path.basename(root)}`);
  const context = path.join(path.dirname(zip), 'error-context.md');
  if (fs.existsSync(context)) {
    const text = fs.readFileSync(context, 'utf8');
    const start = Math.max(0, text.indexOf('# Error details'));
    const end = text.indexOf('# Test source', start);
    const details = text.slice(start, end < 0 ? undefined : end).trim();
    console.log(details.length > MAX_DETAIL_CHARS ? `${details.slice(0, MAX_DETAIL_CHARS)}\n… (cut)` : details);
  }
  console.log(describe(zip).join('\n'));
}
