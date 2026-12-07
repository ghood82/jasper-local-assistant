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

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPrivateMarkers } from './private-release-markers.mjs';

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

const args = new Map(process.argv.slice(2).map(arg => {
  const [key, ...rest] = arg.split('=');
  return [key, rest.join('=')];
}));
const outDir = args.get('--out') ? path.resolve(args.get('--out')) : '';
const ref = args.get('--ref') || 'HEAD';

const fail = message => {
  console.error(`public-mirror-export: ${message}`);
  process.exit(1);
};

const git = (gitArgs, options = {}) => {
  const result = spawnSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
  if (result.status !== 0) fail(`git ${gitArgs.join(' ')} failed: ${(result.stderr || '').trim()}`);
  return result.stdout;
};

if (!outDir) fail('pass --out=/path/to/a/clone/of/the/public/repository');
if (!fs.existsSync(path.join(outDir, '.git'))) fail(`${outDir} is not a git clone`);

const realOut = fs.realpathSync(outDir);
const realRoot = fs.realpathSync(projectRoot);
if (realOut === realRoot || realOut.startsWith(realRoot + path.sep)) fail('--out must be a separate clone, not this repository');

const outOrigin = spawnSync('git', ['-C', outDir, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout.trim();
const ownOrigin = spawnSync('git', ['-C', projectRoot, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }).stdout.trim();
if (outOrigin && ownOrigin && outOrigin === ownOrigin) fail('--out points at the same GitHub repository as this one');
if (git(['-C', outDir, 'status', '--porcelain']).trim()) fail(`${outDir} has uncommitted changes; commit or discard them first`);

const commit = git(['-C', projectRoot, 'rev-parse', '--verify', `${ref}^{commit}`]).trim();

// Replace every tracked file in the clone with the exported tree.
for (const file of git(['-C', outDir, 'ls-files', '-z']).split('\0').filter(Boolean)) {
  fs.rmSync(path.join(outDir, file), { force: true });
}
const pathspecs = ['.', ...PUBLIC_MIRROR_EXCLUDES.map(entry => `:(exclude)${entry}`)];
const archive = spawnSync('git', ['-C', projectRoot, 'archive', '--format=tar', commit, '--', ...pathspecs], { maxBuffer: 1024 * 1024 * 1024 });
if (archive.status !== 0) fail(`git archive failed: ${String(archive.stderr || '').trim()}`);
const extract = spawnSync('tar', ['-x', '-f', '-', '-C', outDir], { input: archive.stdout });
if (extract.status !== 0) fail(`tar failed: ${String(extract.stderr || '').trim()}`);
git(['-C', outDir, 'add', '-A']);

// Check the exported files before anyone commits them.
const exported = git(['-C', outDir, 'ls-files', '-z']).split('\0').filter(Boolean);
const problems = [];
for (const entry of PUBLIC_MIRROR_EXCLUDES) {
  if (exported.some(file => file === entry || file.startsWith(`${entry}/`))) problems.push(`excluded path was exported: ${entry}`);
}
for (const file of exported) {
  if (RISKY_FILE_PATTERNS.some(pattern => pattern.test(file))) problems.push(`risky file: ${file}`);
  const fullPath = path.join(outDir, file);
  const stat = fs.lstatSync(fullPath);
  if (!stat.isFile() || stat.size > 8 * 1024 * 1024) continue;
  const buffer = fs.readFileSync(fullPath);
  if (buffer.subarray(0, 8192).includes(0)) continue;
  for (const kind of findPrivateMarkers(buffer.toString('utf8'))) problems.push(`${kind}: ${file}`);
}
const secretScan = spawnSync(path.join(projectRoot, '.dev/bin/dev-secret-scan'), ['--all', '--repo', outDir], { encoding: 'utf8' });
if (secretScan.status !== 0) problems.push(`secret scan failed:\n${(secretScan.stdout + secretScan.stderr).trim()}`);

if (problems.length) {
  console.error(problems.map(problem => `- ${problem}`).join('\n'));
  fail(`${problems.length} problem(s) found; the clone at ${outDir} is staged but must not be committed`);
}

const summary = git(['-C', outDir, 'diff', '--cached', '--shortstat']).trim() || 'no changes';
console.log(`Exported ${exported.length} files from ${commit.slice(0, 12)} into ${outDir}.`);
console.log(`Left out: ${PUBLIC_MIRROR_EXCLUDES.join(', ')}.`);
console.log(`Staged: ${summary}.`);
console.log('Secret scan and private-marker scan passed. Nothing was committed or pushed.');
