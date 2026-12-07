import assert from 'node:assert/strict';
import {
  buildCommercialReleasePacketCommands,
  parseCommercialReleasePacketArgs,
  runCommercialReleasePacket,
} from './commercial-release-packet.mjs';

const defaultOptions = parseCommercialReleasePacketArgs([]);
assert.equal(defaultOptions.arch, process.arch === 'arm64' ? 'arm64' : 'x64');
assert.equal(defaultOptions.releaseBranch, 'main');
assert.equal(defaultOptions.cleanInstallChecklistPath, '');
assert.equal(defaultOptions.hostBaseUrl, '');
assert.equal(defaultOptions.hostAllowHttp, false);
assert.equal(defaultOptions.hostSkipArtifactHash, false);
assert.equal(defaultOptions.requireReady, false);
assert.equal(defaultOptions.writeManifest, false);

const defaultCommands = buildCommercialReleasePacketCommands(defaultOptions);
assert.deepEqual(defaultCommands.map(command => command.id), [
  'google_oauth_readiness',
  'third_party_readiness',
  'package_alpha',
  'alpha_dmg',
  'alpha_evidence',
  'commercial_blockers_sync',
  'direct_download_page_staging',
  'direct_download_site_bundle_staging',
  'direct_download_host_preflight_missing_url',
  'paid_beta_report',
  'owner_actions_packet',
  'commercial_evidence_kit',
  'clean_install_tester_packet',
  'clean_install_tester_archive',
  'commercial_handoff_bundle',
  'commercial_handoff_archive',
  'direct_download_page',
  'direct_download_site_bundle',
  'direct_download_site_archive',
  'direct_download_site_archive_preflight',
]);
assert(defaultCommands[0].args.includes('--allow-not-ready'));
assert(defaultCommands[1].args.includes('--allow-not-ready'));
assert.deepEqual(defaultCommands[2].args, ['run', 'package:alpha:mac', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[3].args, ['run', 'release:alpha:mac:dmg', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[4].args, [
  'scripts/alpha-release-evidence.mjs',
  `--arch=${defaultOptions.arch}`,
  '--release-branch=main',
]);
assert(defaultCommands[5].args.includes(`--arch=${defaultOptions.arch}`));
assert(defaultCommands[5].args.includes('--dry-run'));
assert(defaultCommands[5].args.includes('--allow-not-ready'));
assert.deepEqual(defaultCommands[6].args, ['run', 'release:direct-download:page', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[7].args, ['run', 'release:direct-download:site', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[8].args, [
  'run',
  'release:direct-download:host-check',
  '--',
  '--allow-not-ready',
]);
assert(defaultCommands[9].args.includes('--release-branch=main'));
assert(defaultCommands[9].args.includes(`--arch=${defaultOptions.arch}`));
assert(defaultCommands[9].args.includes('--allow-not-ready'));
assert.deepEqual(defaultCommands[10].args, ['run', 'release:owner-actions:packet', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[11].args, ['run', 'release:commercial-evidence:kit', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[12].args, ['run', 'release:clean-install:packet', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[13].args, ['run', 'release:clean-install:archive']);
assert.deepEqual(defaultCommands[14].args, ['run', 'release:commercial-handoff:bundle', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[15].args, ['run', 'release:commercial-handoff:archive']);
assert.deepEqual(defaultCommands[16].args, ['run', 'release:direct-download:page', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[17].args, ['run', 'release:direct-download:site', '--', `--arch=${defaultOptions.arch}`]);
assert.deepEqual(defaultCommands[18].args, ['run', 'release:direct-download:site-archive']);
assert.deepEqual(defaultCommands[19].args, ['run', 'release:direct-download:site-archive-check']);
assert(defaultCommands.findIndex(command => command.id === 'package_alpha') < defaultCommands.findIndex(command => command.id === 'alpha_dmg'));
assert(defaultCommands.findIndex(command => command.id === 'paid_beta_report') > defaultCommands.findIndex(command => command.id === 'alpha_evidence'));
assert(defaultCommands.findIndex(command => command.id === 'direct_download_host_preflight_missing_url') < defaultCommands.findIndex(command => command.id === 'paid_beta_report'));
assert(defaultCommands.findIndex(command => command.id === 'owner_actions_packet') > defaultCommands.findIndex(command => command.id === 'paid_beta_report'));
assert(defaultCommands.findIndex(command => command.id === 'clean_install_tester_packet') > defaultCommands.findIndex(command => command.id === 'commercial_evidence_kit'));
assert(defaultCommands.findIndex(command => command.id === 'clean_install_tester_archive') > defaultCommands.findIndex(command => command.id === 'clean_install_tester_packet'));
assert(defaultCommands.findIndex(command => command.id === 'direct_download_site_bundle_staging') > defaultCommands.findIndex(command => command.id === 'direct_download_page_staging'));
assert(defaultCommands.findIndex(command => command.id === 'direct_download_page') > defaultCommands.findIndex(command => command.id === 'commercial_handoff_archive'));
assert(defaultCommands.findIndex(command => command.id === 'direct_download_site_bundle') > defaultCommands.findIndex(command => command.id === 'direct_download_page'));
assert(defaultCommands.findIndex(command => command.id === 'direct_download_site_archive') > defaultCommands.findIndex(command => command.id === 'direct_download_site_bundle'));
assert(defaultCommands.findIndex(command => command.id === 'direct_download_site_archive_preflight') > defaultCommands.findIndex(command => command.id === 'direct_download_site_archive'));

const readyOptions = parseCommercialReleasePacketArgs([
  '--arch=x64',
  '--release-branch=release/paid-beta',
  '--clean-install-checklist=/tmp/clean-install.txt',
  '--require-ready',
  '--write-manifest',
]);
assert.equal(readyOptions.arch, 'x64');
assert.equal(readyOptions.releaseBranch, 'release/paid-beta');
assert.equal(readyOptions.cleanInstallChecklistPath, '/tmp/clean-install.txt');
assert.equal(readyOptions.requireReady, true);
assert.equal(readyOptions.writeManifest, true);

const readyCommands = buildCommercialReleasePacketCommands(readyOptions);
assert(!readyCommands[0].args.includes('--allow-not-ready'));
assert(!readyCommands[1].args.includes('--allow-not-ready'));
assert(readyCommands[4].args.includes('--clean-install-checklist=/tmp/clean-install.txt'));
assert(!readyCommands[5].args.includes('--dry-run'));
assert(readyCommands[5].args.includes('--arch=x64'));
assert(!readyCommands[5].args.includes('--allow-not-ready'));
assert.deepEqual(readyCommands[8].args, [
  'run',
  'release:direct-download:host-check',
  '--',
]);
assert(readyCommands[9].args.includes('--arch=x64'));
assert(readyCommands[9].args.includes('--release-branch=release/paid-beta'));
assert(!readyCommands[9].args.includes('--allow-not-ready'));
assert.deepEqual(readyCommands[15].args, ['run', 'release:commercial-handoff:archive', '--', '--require-ready']);
assert.deepEqual(readyCommands[16].args, ['run', 'release:direct-download:page', '--', '--arch=x64']);
assert.deepEqual(readyCommands[17].args, ['run', 'release:direct-download:site', '--', '--arch=x64']);
assert.deepEqual(readyCommands[18].args, ['run', 'release:direct-download:site-archive']);
assert.deepEqual(readyCommands[19].args, ['run', 'release:direct-download:site-archive-check']);

const hostedOptions = parseCommercialReleasePacketArgs([
  '--host-base-url=https://download.jasper.test/releases/alpha/Jasper%20Alpha-download-page/',
  '--host-allow-http',
  '--host-skip-artifact-hash',
]);
assert.equal(hostedOptions.hostBaseUrl, 'https://download.jasper.test/releases/alpha/Jasper%20Alpha-download-page/');
assert.equal(hostedOptions.hostAllowHttp, true);
assert.equal(hostedOptions.hostSkipArtifactHash, true);
const hostedCommands = buildCommercialReleasePacketCommands(hostedOptions);
const hostedIds = hostedCommands.map(command => command.id);
assert.deepEqual(hostedIds.slice(6, 9), [
  'direct_download_page_staging',
  'direct_download_site_bundle_staging',
  'direct_download_host_preflight',
]);
assert(hostedIds.indexOf('direct_download_host_preflight') < hostedIds.indexOf('paid_beta_report'));
assert.equal(hostedCommands.at(-4).id, 'direct_download_page');
assert.equal(hostedCommands.at(-3).id, 'direct_download_site_bundle');
assert.equal(hostedCommands.at(-2).id, 'direct_download_site_archive');
assert.equal(hostedCommands.at(-1).id, 'direct_download_site_archive_preflight');
const hostedPreflightCommand = hostedCommands.find(command => command.id === 'direct_download_host_preflight');
assert.deepEqual(hostedPreflightCommand.args, [
  'run',
  'release:direct-download:host-check',
  '--',
  '--base-url=https://download.jasper.test/releases/alpha/Jasper%20Alpha-download-page/',
  '--allow-http',
  '--skip-artifact-hash',
  '--allow-not-ready',
]);

const runOrder = [];
const runResult = await runCommercialReleasePacket(defaultOptions, async step => {
  runOrder.push(step.id);
});
assert.equal(runResult.ok, true);
assert.equal(runResult.arch, defaultOptions.arch);
assert.equal(runResult.releaseBranch, 'main');
assert.equal(runResult.cleanInstallChecklistPath, '');
assert.equal(runResult.requireReady, false);
assert.equal(runResult.writeManifest, false);
assert.deepEqual(runOrder, defaultCommands.map(command => command.id));
assert.deepEqual(runResult.steps.map(step => step.id), runOrder);

console.log(JSON.stringify({
  ok: true,
  defaultStepCount: defaultCommands.length,
  readyStepCount: readyCommands.length,
  hostedStepCount: hostedCommands.length,
  runOrder,
}, null, 2));
