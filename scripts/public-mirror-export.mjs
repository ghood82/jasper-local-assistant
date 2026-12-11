#!/usr/bin/env node
// Refreshes a local clone of the public source repository
// (github.com/ghood82/jasper-local-assistant) from this development repository.
//
// The development repository's history is never copied: only the files of one
// commit are exported, without internal agent notes, and the result is checked
// for secrets and private markers before anyone commits or pushes it.
//
//   npm run release:public-mirror:export -- --out=/path/to/jasper-local-assistant [--ref=HEAD]
//
// It changes files in the clone only. It does not commit or push.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { findPrivateMarkers } from './private-release-markers.mjs';
import { createWorkBrainScanner, isWorkBrainExempt, loadWorkBrainPhrases } from './work-brain-release-guard.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Not published: agent handoff notes and work-in-progress checkpoints.
export const PUBLIC_MIRROR_EXCLUDES = ['docs/dev/features', 'progress.md'];

const RISKY_FILE_PATTERNS = [
  /(^|\/)\.env($|\.(?!example$))/,
  /\.(pem|p12|key|mobileprovision|dmg|pkg|zip|asar|sqlite3?|db)$/i,
  /\.(mp3|m4a|wav|aac|flac)$/i,
  /(^|\/)\.context\//,
  /(^|\/)(client_secret|credentials|token)[^/]*\.json$/i,
];

const PUBLIC_ORIGIN = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)ghood82\/jasper-local-assistant(?:\.git)?\/?$/i;
const args = new Map(process.argv.slice(2).map(arg => {
  const [key, ...rest] = arg.split('=');
  return [key, rest.join('=')];
}));

function git(cwd, command, options) {
  return execFileSync('git', ['-C', cwd, ...command], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options,
  });
}

function checkDestination(out, source) {
  const root = fs.realpathSync(git(out, ['rev-parse', '--show-toplevel']).trim());
  const sourceGit = fs.realpathSync(git(source, ['rev-parse', '--absolute-git-dir']).trim());
  const commonGit = cwd => fs.realpathSync(git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
  if (root !== out || out === source || out.startsWith(source + path.sep) ||
      source.startsWith(out + path.sep) || commonGit(out) === commonGit(source) ||
      out === sourceGit || out.startsWith(sourceGit + path.sep)) {
    throw new Error('--out must be the root of a separate clone of the public repository');
  }
  for (const mode of [[], ['--push']]) {
    const urls = git(out, ['remote', 'get-url', ...mode, '--all', 'origin']).trim().split('\n');
    if (!urls.every(url => PUBLIC_ORIGIN.test(url))) {
      throw new Error('The destination origin must identify github.com/ghood82/jasper-local-assistant for fetch and push');
    }
  }
  if (git(out, ['ls-files', '-v', '-z']).split('\0').some(entry => /^[a-zS] /.test(entry))) {
    throw new Error('The public clone must have a full index with no hidden tracked changes');
  }
  // Include untracked files even when the user's Git configuration hides them.
  if (git(out, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all']).trim()) {
    throw new Error('The public clone has uncommitted changes');
  }
}

// Git may overwrite ignored data during a two-tree checkout. Check names in
// both directions so file-to-directory transitions also preserve local data.
function checkUntrackedPaths(out, files) {
  const config = spawnSync('git', ['-C', out, 'config', '--bool', '--get', 'core.ignoreCase'], { encoding: 'utf8' });
  if (config.status !== 0 && config.status !== 1) throw new Error('Could not read destination case-sensitivity setting');
  const ignoreCase = config.stdout.trim() === 'true';
  const key = name => ignoreCase ? name.normalize('NFC').toLowerCase() : name;
  function ancestors(name) {
    const parents = [];
    for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1)) parents.push(name.slice(0, i));
    return parents;
  }
  const exported = new Set(files.map(key));
  const directories = new Set([...exported].flatMap(ancestors));
  const untracked = git(out, ['ls-files', '--others', '-z'], { maxBuffer: 64 * 1024 * 1024 });
  for (const name of untracked.split('\0').filter(Boolean)) {
    const local = key(name.replace(/\/$/, ''));
    if (exported.has(local) || directories.has(local) || ancestors(local).some(parent => exported.has(parent))) {
      throw new Error('A local untracked or ignored path overlaps the export; the destination was not updated.');
    }
  }
}

function validateSnapshot(snapshot) {
  const format = git(snapshot, ['rev-parse', '--show-object-format']).trim();
  // The owner's Work Brain stays on this Mac: none of its people, projects or to-dos may be exported.
  const workBrain = loadWorkBrainPhrases();
  const findWorkBrain = createWorkBrainScanner(workBrain.phrases);
  console.log(workBrain.roots.length ? `Work Brain check: ${workBrain.phrases.size} phrases from this Mac's Work Brain.` : 'Work Brain check: no Work Brain on this Mac.');
  const index = git(snapshot, ['ls-files', '--stage', '-z'], { maxBuffer: 64 * 1024 * 1024 });
  const files = [];
  for (const entry of index.split('\0').filter(Boolean)) {
    const separator = entry.indexOf('\t');
    const [, stagedBlob] = entry.slice(0, separator).split(' ');
    const file = entry.slice(separator + 1);
    files.push(file);
    if (findPrivateMarkers(file).length) throw new Error('Private marker found in an exported filename');
    if (PUBLIC_MIRROR_EXCLUDES.some(entry => file === entry || file.startsWith(entry + '/')) ||
        RISKY_FILE_PATTERNS.some(pattern => pattern.test(file))) {
      throw new Error('Disallowed export path: ' + file);
    }
    const full = path.join(snapshot, file);
    const isLink = fs.lstatSync(full).isSymbolicLink();
    const buffer = isLink ? fs.readlinkSync(full, { encoding: 'buffer' }) : fs.readFileSync(full);
    // Global Git filters or line-ending settings can change a blob during add.
    // Only transfer the bytes that were actually inspected.
    const digest = createHash(format).update('blob ' + buffer.length + '\0').update(buffer).digest('hex');
    if (digest !== stagedBlob) throw new Error('Staged bytes differ from the snapshot: ' + file);
    if (isLink) {
      const link = buffer.toString('utf8');
      const target = fs.realpathSync(full);
      const relative = path.relative(snapshot, target);
      if (path.isAbsolute(link) || relative === '..' || relative.startsWith('..' + path.sep) ||
          relative === '.git' || relative.startsWith('.git' + path.sep) || findPrivateMarkers(link).length) {
        throw new Error('Unsafe link in the export: ' + file);
      }
      continue;
    }
    if (buffer.subarray(0, 8192).includes(0)) continue;
    const text = buffer.toString('utf8');
    const kinds = findPrivateMarkers(text);
    if (kinds.length) throw new Error(kinds.join(', ') + ': ' + file);
    const workBrainHits = isWorkBrainExempt(file) ? [] : findWorkBrain(text);
    if (workBrainHits.length) throw new Error('Work Brain content (' + workBrainHits.join(', ') + '): ' + file);
  }
  // The scanner prints matching source lines. Never forward its output to release logs.
  const scan = spawnSync(path.join(projectRoot, '.dev/bin/dev-secret-scan'),
    ['--all', '--repo', snapshot], { stdio: 'ignore' });
  if (scan.status !== 0) throw new Error('Secret scan failed. The candidate was not staged in the public clone.');
  return files;
}

function exportMirror() {
  if (!args.get('--out')) throw new Error('Pass --out=/path/to/a/clone/of/the/public/repository');
  const out = fs.realpathSync(path.resolve(args.get('--out')));
  const source = fs.realpathSync(projectRoot);
  checkDestination(out, source);
  const commit = git(source, ['rev-parse', '--verify', '--end-of-options', (args.get('--ref') || 'HEAD') + '^{commit}']).trim();

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'jasper-mirror-'));
  try {
    const snapshot = path.join(fs.realpathSync(scratch), 'snapshot');
    const archive = path.join(scratch, 'source.tar');
    fs.mkdirSync(snapshot);
    const exclusions = PUBLIC_MIRROR_EXCLUDES.map(entry => ':(exclude)' + entry);
    git(source, ['archive', '--format=tar', '--output=' + archive, commit, '--', '.', ...exclusions]);
    execFileSync('tar', ['-xf', archive, '-C', snapshot]);
    git(snapshot, ['init', '--quiet']);
    git(snapshot, ['add', '--force', '--all', '--', '.']);
    const files = validateSnapshot(snapshot);
    const tree = git(snapshot, ['write-tree']).trim();
    git(snapshot, ['update-ref', 'refs/jasper/snapshot', tree]);

    // Transfer only the validated tree from a repository with no commits. Git's
    // two-tree checkout updates the index and working tree together.
    checkDestination(out, source);
    checkUntrackedPaths(out, files);
    const oldTree = git(out, ['write-tree']).trim();
    git(out, ['fetch', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance',
      '--no-recurse-submodules', snapshot, 'refs/jasper/snapshot']);
    git(out, ['read-tree', '-m', '-u', oldTree, tree]);
    const summary = git(out, ['diff', '--cached', '--shortstat']).trim() || 'no changes';
    console.log('Exported ' + files.length + ' files from ' + commit.slice(0, 12) + ' into ' + out + '.');
    console.log('Left out: ' + PUBLIC_MIRROR_EXCLUDES.join(', ') + '.');
    console.log('Staged: ' + summary + '.');
    console.log('Secret scan and private-marker scan passed. Nothing was committed or pushed.');
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  exportMirror();
} catch (error) {
  console.error('public-mirror-export: ' + error.message);
  process.exitCode = 1;
}
