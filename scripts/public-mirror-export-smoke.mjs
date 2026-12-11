// Exercise the CLI with disposable source and destination repositories.
// The configured GitHub origin is an identifier only; these tests run offline.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-mirror-smoke-'));
const source = path.join(tmp, 'source');
const out = path.join(tmp, 'destination');
const publicUrl = 'https://github.com/ghood82/jasper-local-assistant.git';

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }).trim();
}
function write(root, file, text) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text);
}
function init(root) {
  fs.mkdirSync(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Mirror test');
  git(root, 'config', 'user.email', 'mirror@example.invalid');
}
function commit(root) {
  git(root, 'commit', '-qm', 'fixture');
}
function tree(root) {
  return git(root, 'write-tree');
}
function runExport(ok, ref = 'HEAD') {
  const result = spawnSync(process.execPath, [path.join(source, 'scripts/public-mirror-export.mjs'),
    '--out=' + out, '--ref=' + ref], { encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status === 0, ok, result.stderr);
  return result.stderr + result.stdout;
}

try {
  init(source);
  init(out);
  for (const file of ['scripts/public-mirror-export.mjs', 'scripts/private-release-markers.mjs', 'scripts/work-brain-release-guard.mjs',
    '.dev/bin/dev-secret-scan', '.dev/lib/dev-pipeline.sh']) {
    fs.mkdirSync(path.dirname(path.join(source, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(source, file));
  }
  write(source, '.gitignore', '*.local\n');
  write(source, 'current.txt', 'current\n');
  fs.symlinkSync('current.txt', path.join(source, 'current-link'));
  write(source, 'docs/dev/features/internal.md', 'private task notes\n');
  write(source, 'progress.md', 'internal progress\n');
  git(source, 'add', '.gitignore', 'current.txt', 'current-link', 'docs', 'progress.md');
  commit(source);

  write(out, 'previous.txt', 'previous\n');
  write(out, '.gitignore', '*.local\n');
  git(out, 'add', '.');
  commit(out);
  const originalHead = git(out, 'rev-parse', 'HEAD');
  const originalIndex = tree(out);
  function unchanged() {
    assert.equal(git(out, 'rev-parse', 'HEAD'), originalHead);
    assert.equal(tree(out), originalIndex);
    assert.equal(git(out, 'status', '--porcelain', '--untracked-files=all'), '');
    assert.equal(fs.readFileSync(path.join(out, 'previous.txt'), 'utf8'), 'previous\n');
    assert.equal(fs.existsSync(path.join(out, 'current.txt')), false);
  }

  runExport(false);
  unchanged();
  git(out, 'remote', 'add', 'origin', 'https://github.com/example/unrelated.git');
  runExport(false);
  unchanged();
  git(out, 'remote', 'set-url', 'origin', publicUrl);
  git(out, 'remote', 'set-url', '--push', 'origin', 'git@github.com:example/unrelated.git');
  runExport(false);
  unchanged();
  git(out, 'remote', 'set-url', '--push', 'origin', 'git@github.com:ghood82/jasper-local-assistant.git');
  runExport(false, 'absent-commit');
  unchanged();

  git(out, 'update-index', '--assume-unchanged', 'previous.txt');
  write(out, 'previous.txt', 'local editing session\n');
  runExport(false);
  assert.equal(fs.readFileSync(path.join(out, 'previous.txt'), 'utf8'), 'local editing session\n');
  git(out, 'update-index', '--no-assume-unchanged', 'previous.txt');
  write(out, 'previous.txt', 'previous\n');
  // A synthetic scanner match must veto staging and stay out of the logs.
  const marker = 'AKIA' + 'X'.repeat(16);
  write(source, 'résumé.txt', marker + '\n');
  git(source, 'add', 'résumé.txt');
  commit(source);
  const diagnostic = runExport(false);
  assert.match(diagnostic, /secret scan failed/i);
  assert.ok(!diagnostic.includes(marker));
  unchanged();
  git(source, 'rm', 'résumé.txt');
  write(source, 'settings.local', 'from the source\n');
  git(source, 'add', '-f', 'settings.local');
  commit(source);

  // Ignored data can exist in an otherwise clean public checkout.
  write(out, 'settings.local', 'local settings\n');
  runExport(false);
  unchanged();
  assert.equal(fs.readFileSync(path.join(out, 'settings.local'), 'utf8'), 'local settings\n');
  fs.unlinkSync(path.join(out, 'settings.local'));
  write(out, 'keep.local', 'preserve\n');
  runExport(true);
  assert.deepEqual(git(out, 'ls-files').split('\n'), ['.gitignore', 'current-link', 'current.txt', 'settings.local']);
  assert.equal(fs.readFileSync(path.join(out, 'keep.local'), 'utf8'), 'preserve\n');
  assert.equal(fs.readFileSync(path.join(out, 'current.txt'), 'utf8'), 'current\n');
  assert.equal(git(out, 'rev-parse', 'HEAD'), originalHead);
  assert.equal(git(out, 'diff', '--name-only'), '');
  assert.equal(fs.readlinkSync(path.join(out, 'current-link')), 'current.txt');
  assert.equal(spawnSync('git', ['-C', out, 'cat-file', '-e', git(source, 'rev-parse', 'HEAD')]).status, 1,
    'the private commit must not enter the public object database');
  commit(out);
  const exportedCommit = git(out, 'rev-parse', 'HEAD');
  runExport(true);
  assert.equal(git(out, 'status', '--porcelain'), '');
  assert.equal(git(out, 'rev-parse', 'HEAD'), exportedCommit);
  console.log('Public mirror checks passed: destination identity, safe rejection, redacted diagnostics, clean staging and history isolation.');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
