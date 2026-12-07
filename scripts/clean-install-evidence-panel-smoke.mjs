import assert from 'node:assert/strict';
import {
  allCleanInstallChecklistItems,
  buildCleanInstallChecklistText,
  cleanInstallEvidenceReadiness,
} from '../utils/cleanInstallEvidence.ts';
import { parseCleanInstallChecklistText } from './clean-install-checklist.mjs';

const allItems = allCleanInstallChecklistItems();
assert(allItems.includes('Settings > Clean Install Evidence is visible.'));

const complete = {
  artifactKind: 'dmg',
  artifactFileName: 'Jasper Alpha-darwin-arm64.dmg',
  artifactSha256: 'a'.repeat(64),
  zipFallbackFileName: 'Jasper Alpha-darwin-arm64.zip',
  zipFallbackSha256: 'b'.repeat(64),
  testerName: 'Release Tester',
  emailOrTeam: 'Alpha QA',
  date: '2026-06-05',
  macModel: 'MacBook Pro / arm64 / 24GB RAM',
  macosVersion: 'Darwin 24.5.0',
  dmgFilename: 'Jasper Alpha-darwin-arm64.dmg',
  startingCondition: 'no Jasper repo, no Node requirement, no Terminal steps.',
  checkedItems: allItems,
  result: 'PASS',
  blockingIssue: 'None',
  confusingStep: 'None',
  screenshotOrDiagnosticPath: '$JASPER_RUNTIME_ROOT/.jasper-autonomy/logs/support-bundles/redacted.json',
  notes: 'Clean install completed.',
};

const completeReadiness = cleanInstallEvidenceReadiness(complete);
assert.equal(completeReadiness.validatorReady, true);
assert.equal(completeReadiness.checkboxCount, allItems.length);
assert.equal(completeReadiness.checkedCount, allItems.length);

const checklistText = buildCleanInstallChecklistText(complete);
assert.match(checklistText, /Artifact kind: dmg/);
assert.match(checklistText, /Return rules:/);
assert.match(checklistText, /A PASS return must include tester name, email or team/);
assert.match(checklistText, /Blocking issue: None or N\/A/);
assert.match(checklistText, /Do not include API keys, OAuth tokens/);
assert.match(checklistText, /Settings > Clean Install Evidence is visible\./);
assert.match(checklistText, /\[x\] Downloaded the primary DMG/);
assert.equal(parseCleanInstallChecklistText(checklistText).valid, true);

const incomplete = {
  ...complete,
  testerName: '',
  checkedItems: allItems.slice(0, -1),
  result: 'PASS',
};
const incompleteReadiness = cleanInstallEvidenceReadiness(incomplete);
assert.equal(incompleteReadiness.validatorReady, false);
assert(incompleteReadiness.missingFields.includes('Name'));
assert.equal(parseCleanInstallChecklistText(buildCleanInstallChecklistText(incomplete)).valid, false);

const missingContact = { ...complete, emailOrTeam: '' };
const missingContactReadiness = cleanInstallEvidenceReadiness(missingContact);
assert.equal(missingContactReadiness.validatorReady, false);
assert(missingContactReadiness.missingFields.includes('Email or team'));
assert.equal(parseCleanInstallChecklistText(buildCleanInstallChecklistText(missingContact)).valid, false);

const blankBlockingIssue = { ...complete, blockingIssue: '' };
const blankBlockingIssueReadiness = cleanInstallEvidenceReadiness(blankBlockingIssue);
assert.equal(blankBlockingIssueReadiness.validatorReady, false);
assert(blankBlockingIssueReadiness.missingFields.includes('Blocking issue must be explicitly None for PASS'));
assert.equal(parseCleanInstallChecklistText(buildCleanInstallChecklistText(blankBlockingIssue)).valid, false);

console.log(JSON.stringify({
  ok: true,
  checklistItemCount: allItems.length,
  completeValidatorReady: completeReadiness.validatorReady,
  incompleteOpenItems: incompleteReadiness.missingFields.length + incompleteReadiness.uncheckedItems.length,
}, null, 2));
