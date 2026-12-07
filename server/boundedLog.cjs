const fs = require('node:fs');

const LOG_LIMITS = Object.freeze({ maxBytes: 10 * 1024 * 1024, keep: 3 });
const ROTATION_RETRY_MS = 60 * 1000;
const trackedSizes = new Map();
const rotationRetryAt = new Map();

function limitsFor(options = {}) {
  return { maxBytes: options.maxBytes || LOG_LIMITS.maxBytes, keep: Math.max(1, options.keep || LOG_LIMITS.keep) };
}

function copyTail(source, target, maxBytes) {
  const input = fs.openSync(source, 'r');
  try {
    let position = Math.max(0, fs.fstatSync(input).size - maxBytes);
    const output = fs.openSync(target, 'w');
    try {
      const buffer = Buffer.alloc(Math.min(1024 * 1024, maxBytes));
      let read;
      while ((read = fs.readSync(input, buffer, 0, buffer.length, position)) > 0) {
        fs.writeSync(output, buffer, 0, read);
        position += read;
      }
    } finally { fs.closeSync(output); }
  } finally { fs.closeSync(input); }
}

// Copy then truncate, so a process or launchd that holds the file open in
// append mode keeps writing to the live file after rotation. The copy is staged
// so a failed copy leaves rotated history intact; when the disk is full the
// live file is truncated anyway so the cap still holds.
function rotateLog(filePath, options) {
  if ((rotationRetryAt.get(filePath) || 0) > Date.now()) return false;
  const { maxBytes, keep } = limitsFor(options);
  const staged = `${filePath}.1.tmp`;
  try { copyTail(filePath, staged, maxBytes); }
  catch (error) {
    rotationRetryAt.set(filePath, Date.now() + ROTATION_RETRY_MS);
    try { fs.unlinkSync(staged); } catch {}
    if (error.code === 'ENOSPC') {
      fs.truncateSync(filePath, 0);
      trackedSizes.set(filePath, 0);
    }
    throw error;
  }
  rotationRetryAt.delete(filePath);
  for (let index = keep - 1; index >= 1; index -= 1) {
    try { fs.renameSync(`${filePath}.${index}`, `${filePath}.${index + 1}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  fs.renameSync(staged, `${filePath}.1`);
  fs.truncateSync(filePath, 0);
  trackedSizes.set(filePath, 0);
  return true;
}

function rotateLogIfOversize(filePath, options) {
  let size;
  try { size = fs.statSync(filePath).size; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (size <= limitsFor(options).maxBytes) return false;
  return rotateLog(filePath, options);
}

function appendBoundedLog(filePath, text, options) {
  const { maxBytes } = limitsFor(options);
  const bytes = Buffer.byteLength(text);
  if (!trackedSizes.has(filePath)) {
    rotateLogIfOversize(filePath, options);
    let size = 0;
    try { size = fs.statSync(filePath).size; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    trackedSizes.set(filePath, size);
  }
  if (trackedSizes.get(filePath) > 0 && trackedSizes.get(filePath) + bytes > maxBytes) rotateLog(filePath, options);
  fs.appendFileSync(filePath, text);
  trackedSizes.set(filePath, trackedSizes.get(filePath) + bytes);
}

module.exports = { appendBoundedLog, rotateLogIfOversize };
