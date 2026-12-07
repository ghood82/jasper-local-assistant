import assert from 'node:assert/strict';
import { buildAlphaReleaseFullCommands, parseAlphaReleaseFullArgs, runAlphaReleaseFull } from './alpha-release-full.mjs';

const defaultOptions = parseAlphaReleaseFullArgs([]);
assert.equal(defaultOptions.releaseBranch, 'main');
assert.equal(defaultOptions.skipBuild, false);
assert.equal(defaultOptions.skipPackage, false);
assert.equal(defaultOptions.skipDmg, false);
assert.equal(defaultOptions.skipAudit, false);
assert.equal(defaultOptions.skipSigningPreflight, false);

const defaultCommands = buildAlphaReleaseFullCommands(defaultOptions);
assert.deepEqual(defaultCommands.map(command => command.id), [
  'package',
  'dmg',
  'smoke',
  'share-gate',
  'evidence',
  'audit',
]);
assert.deepEqual(defaultCommands[0].args, ['run', 'package:alpha:mac']);
assert.deepEqual(defaultCommands[1].args, ['run', 'release:alpha:mac:dmg']);
assert.deepEqual(defaultCommands[2].args, ['run', 'smoke:alpha:mac']);
assert(defaultCommands[3].args.includes('--require-clean-source'));
assert(defaultCommands[3].args.includes('--release-branch=main'));
assert(defaultCommands[4].args.includes('--release-branch=main'));
assert.deepEqual(defaultCommands[5].args, ['run', 'release:audit']);

assert.equal(defaultOptions.includePkgCandidate, false);
const candidateCommands = buildAlphaReleaseFullCommands(parseAlphaReleaseFullArgs(['--include-pkg-candidate']));
assert.equal(candidateCommands.find(step => step.id === 'pkg')?.args.join(' '), 'run release:alpha:mac:pkg');

const customOptions = parseAlphaReleaseFullArgs([
  '--release-branch=release/test-alpha',
  '--clean-install-checklist=/tmp/jasper-clean-install.txt',
  '--skip-build',
  '--skip-package',
  '--skip-dmg',
  '--skip-audit',
  '--skip-signing-preflight',
]);
const customCommands = buildAlphaReleaseFullCommands(customOptions);
assert.deepEqual(customCommands.map(command => command.id), [
  'smoke',
  'share-gate',
  'evidence',
]);
assert(customCommands[1].args.includes('--release-branch=release/test-alpha'));
assert(customCommands[2].args.includes('--release-branch=release/test-alpha'));
assert(customCommands[2].args.includes('--clean-install-checklist=/tmp/jasper-clean-install.txt'));
assert(customCommands[2].args.includes('--skip-signing-preflight'));

const runOrder = [];
const runResult = await runAlphaReleaseFull(customOptions, async step => {
  runOrder.push(step.id);
});
assert.equal(runResult.ok, true);
assert.equal(runResult.releaseBranch, 'release/test-alpha');
assert.equal(runResult.cleanInstallChecklistPath, '/tmp/jasper-clean-install.txt');
assert.deepEqual(runOrder, ['smoke', 'share-gate', 'evidence']);
assert.deepEqual(runResult.steps.map(step => step.id), runOrder);

console.log(JSON.stringify({
  ok: true,
  defaultStepCount: defaultCommands.length,
  customStepCount: customCommands.length,
  runOrder,
}, null, 2));
