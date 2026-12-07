import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseCleanInstallChecklistText, readCleanInstallChecklist, writeCleanInstallChecklistReport } from './clean-install-checklist.mjs';

const completeChecklist = [
  'Jasper Alpha Clean Install Checklist',
  '',
  'Tester:',
  '- Name: Test User',
  '- Email or team: Alpha',
'- Date: 2026-06-04',
'- Mac model: MacBook Pro M3',
'- macOS version: 15.5',
  '- DMG filename: Jasper Alpha-darwin-arm64.dmg',
  '- Zip fallback filename, if used:',
'- Starting condition: no Jasper repo, no Node requirement, no Terminal steps.',
'',
'Download and open:',
  '[x] Downloaded the primary DMG from the shared Jasper alpha link.',
  '[x] Opened the DMG and saw Jasper Alpha.app, or used the zip fallback only if the DMG was unavailable.',
  '[x] Opened Jasper Alpha.app from Applications, the mounted DMG, or the zip fallback folder.',
  '[x] If macOS blocks the app, approved it with right-click Open or System Settings > Privacy & Security > Open Anyway.',
  '[x] Did not use Terminal.',
  '[x] Did not install Node or developer tools.',
  '',
  'Startup:',
  '[x] Jasper window opened within 30 seconds.',
  '[x] Jasper reported a local-first runtime or local-agent-ready state.',
  '[x] Jasper did not show a missing repo, missing source file, missing Node, or missing npm error.',
  '[x] Jasper remained usable if another process already used the default local-agent port.',
  '',
  'Setup surfaces:',
  '[x] Settings > Model Access is visible.',
  '[x] Model Access distinguishes API-key routes, OpenAI-compatible endpoint routes, local account/session routes, and unsupported account routes.',
  '[x] Settings > Clean Install Evidence is visible.',
  '[x] Settings > Admin Controls is visible.',
  '[x] Risky capabilities such as Terminal, self-repair, capture, external writes, and provider-data use are controlled by toggles.',
  '[x] Settings > Uninstall & Data is visible.',
  '[x] Product Expansion or connector setup shows clear setup-needed states instead of developer instructions.',
  '',
  'Provider and Gmail expectations:',
  '[x] User can add their own supported AI provider key where available.',
  '[x] User is not asked to create Google Cloud credentials.',
  '[x] Gmail setup either connects through the Jasper Google app or clearly says Jasper must finish app-owner setup first.',
  '[x] Unsupported consumer AI account routes do not claim Jasper can scrape browser sessions.',
  '',
  'Permissions:',
  '[x] Microphone prompt appears only when voice input is enabled or used.',
  '[x] Camera prompt appears only when camera vision is enabled or used.',
  '[x] Screen Recording prompt appears only when screen inspection is enabled or used.',
  '[x] Accessibility or Automation prompts appear only for desktop-control features.',
  '',
  'Diagnostics and privacy:',
  '[x] Create diagnostics is visible when setup fails.',
  '[x] Diagnostic bundle does not include API keys, OAuth tokens, email bodies, screenshots, or screen contents.',
  '[x] Package does not include the tester or developer .env files, provider keys, OAuth tokens, local mailbox data, or local memories.',
  '',
  'Offboarding:',
  '[x] User can open Settings > Uninstall & Data.',
  '[x] User can archive or reset Jasper-owned local data before deleting the app.',
  '[x] Quitting Jasper stops the packaged runtime.',
  '',
  'Result:',
  '- Overall result: PASS',
  '- Blocking issue: None',
  '- Confusing step: None',
  '- Screenshot or diagnostic bundle path, if any: /tmp/redacted.png',
  '- Notes: clean run',
  '',
].join(os.EOL);

const incompleteChecklist = completeChecklist
  .replace('- Name: Test User', '- Name:')
  .replace('[x] Did not install Node or developer tools.', '[ ] Did not install Node or developer tools.')
  .replace('- Overall result: PASS', '- Overall result: PASS')
  .replace('- Blocking issue: None', '- Blocking issue: Local helper failed once');

const blankBlockingIssueChecklist = completeChecklist
  .replace('- Blocking issue: None', '- Blocking issue:');

const sensitiveEvidenceChecklist = completeChecklist
  .replace('- Screenshot or diagnostic bundle path, if any: /tmp/redacted.png', '- Screenshot or diagnostic bundle path, if any: /Users/tester/Desktop/gmail-private.png')
  .replace('- Notes: clean run', '- Notes: client_secret=returned-by-mistake');

const completeReport = parseCleanInstallChecklistText(completeChecklist);
assert.equal(completeReport.valid, true);
assert.equal(completeReport.result, 'PASS');
assert.equal(completeReport.uncheckedItems.length, 0);
assert.equal(completeReport.missingMetadata.length, 0);
assert.equal(completeReport.metadata['Email or team'], 'Alpha');
assert.equal(completeReport.artifact.key, 'DMG filename');
assert.equal(completeReport.artifact.value, 'Jasper Alpha-darwin-arm64.dmg');
assert(completeReport.checkboxCount > 20);

const zipFallbackChecklist = completeChecklist
  .replace('- DMG filename: Jasper Alpha-darwin-arm64.dmg', '- DMG filename:')
  .replace('- Zip fallback filename, if used:', '- Zip fallback filename, if used: Jasper Alpha-darwin-arm64.zip');
const zipFallbackReport = parseCleanInstallChecklistText(zipFallbackChecklist);
assert.equal(zipFallbackReport.valid, true);
assert.equal(zipFallbackReport.artifact.key, 'Zip fallback filename, if used');

const incompleteReport = parseCleanInstallChecklistText(incompleteChecklist);
assert.equal(incompleteReport.valid, false);
assert.equal(incompleteReport.result, 'PASS');
assert(incompleteReport.uncheckedItems.some(item => /Node/.test(item)));
assert(incompleteReport.missingMetadata.includes('Name'));
assert(incompleteReport.issues.some(issue => /blocking issue/i.test(issue)));

const blankBlockingIssueReport = parseCleanInstallChecklistText(blankBlockingIssueChecklist);
assert.equal(blankBlockingIssueReport.valid, false);
assert(blankBlockingIssueReport.issues.some(issue => /Blocking issue: None/i.test(issue)));

const sensitiveEvidenceReport = parseCleanInstallChecklistText(sensitiveEvidenceChecklist);
assert.equal(sensitiveEvidenceReport.valid, false);
assert.equal(sensitiveEvidenceReport.sensitiveEvidence.length, 3);
assert(sensitiveEvidenceReport.sensitiveEvidence.some(item => item.label === 'unredacted local user path'));
assert(sensitiveEvidenceReport.sensitiveEvidence.some(item => item.label === 'OAuth client secret value'));
assert(sensitiveEvidenceReport.sensitiveEvidence.some(item => item.label === 'private screenshot reference'));
assert(sensitiveEvidenceReport.issues.some(issue => /sensitive evidence/i.test(issue)));
assert(!sensitiveEvidenceReport.issues.join('\n').includes('/Users/tester/Desktop/gmail-private.png'));
assert(!sensitiveEvidenceReport.issues.join('\n').includes('returned-by-mistake'));

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-clean-install-checklist-smoke-'));
try {
  const checklistPath = path.join(tempRoot, 'completed.txt');
  const reportPath = path.join(tempRoot, 'report.json');
  await fs.writeFile(checklistPath, completeChecklist, 'utf8');
  const readReport = await readCleanInstallChecklist(checklistPath);
  assert.equal(readReport.valid, true);
  await writeCleanInstallChecklistReport(readReport, reportPath);
  assert.equal(JSON.parse(await fs.readFile(reportPath, 'utf8')).schema, 'jasper.cleanInstallChecklist.v1');

  console.log(JSON.stringify({
    ok: true,
    checkboxCount: completeReport.checkboxCount,
    reportPath,
    incompleteIssueCount: incompleteReport.issues.length,
    sensitiveEvidenceCount: sensitiveEvidenceReport.sensitiveEvidence.length,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
