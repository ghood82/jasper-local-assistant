export type CleanInstallResult = 'PASS' | 'FAIL';

export type CleanInstallChecklistSection = {
  title: string;
  items: string[];
};

export type CleanInstallEvidenceInput = {
  artifactKind?: string;
  artifactFileName?: string;
  artifactSha256?: string;
  zipFallbackFileName?: string;
  zipFallbackSha256?: string;
  testerName?: string;
  emailOrTeam?: string;
  date?: string;
  macModel?: string;
  macosVersion?: string;
  dmgFilename?: string;
  zipFallbackFilename?: string;
  startingCondition?: string;
  checkedItems?: string[];
  result?: CleanInstallResult;
  blockingIssue?: string;
  confusingStep?: string;
  screenshotOrDiagnosticPath?: string;
  notes?: string;
};

export const CLEAN_INSTALL_CHECKLIST_SECTIONS: CleanInstallChecklistSection[] = [
  {
    title: 'Download and open',
    items: [
      'Downloaded the primary DMG from the shared Jasper alpha link.',
      'Opened the DMG and saw Jasper Alpha.app, or used the zip fallback only if the DMG was unavailable.',
      'Opened Jasper Alpha.app from Applications, the mounted DMG, or the zip fallback folder.',
      'If macOS blocks the app, approved it with right-click Open or System Settings > Privacy & Security > Open Anyway.',
      'Did not use Terminal.',
      'Did not install Node or developer tools.',
    ],
  },
  {
    title: 'Startup',
    items: [
      'Jasper window opened within 30 seconds.',
      'Jasper reported a local-first runtime or local-agent-ready state.',
      'Jasper did not show a missing repo, missing source file, missing Node, or missing npm error.',
      'Jasper remained usable if another process already used the default local-agent port.',
    ],
  },
  {
    title: 'Setup surfaces',
    items: [
      'Settings > Model Access is visible.',
      'Model Access distinguishes API-key routes, OpenAI-compatible endpoint routes, local account/session routes, and unsupported account routes.',
      'Settings > Clean Install Evidence is visible.',
      'Settings > Admin Controls is visible.',
      'Risky capabilities such as Terminal, self-repair, capture, external writes, and provider-data use are controlled by toggles.',
      'Settings > Uninstall & Data is visible.',
      'Product Expansion or connector setup shows clear setup-needed states instead of developer instructions.',
    ],
  },
  {
    title: 'Provider and Gmail expectations',
    items: [
      'User can add their own supported AI provider key where available.',
      'User is not asked to create Google Cloud credentials.',
      'Gmail setup either connects through the Jasper Google app or clearly says Jasper must finish app-owner setup first.',
      'Unsupported consumer AI account routes do not claim Jasper can scrape browser sessions.',
    ],
  },
  {
    title: 'Permissions',
    items: [
      'Microphone prompt appears only when voice input is enabled or used.',
      'Camera prompt appears only when camera vision is enabled or used.',
      'Screen Recording prompt appears only when screen inspection is enabled or used.',
      'Accessibility or Automation prompts appear only for desktop-control features.',
    ],
  },
  {
    title: 'Diagnostics and privacy',
    items: [
      'Create diagnostics is visible when setup fails.',
      'Diagnostic bundle does not include API keys, OAuth tokens, email bodies, screenshots, or screen contents.',
      'Package does not include the tester or developer .env files, provider keys, OAuth tokens, local mailbox data, or local memories.',
    ],
  },
  {
    title: 'Offboarding',
    items: [
      'User can open Settings > Uninstall & Data.',
      'User can archive or reset Jasper-owned local data before deleting the app.',
      'Quitting Jasper stops the packaged runtime.',
    ],
  },
];

const REQUIRED_FIELDS: Array<{ key: keyof CleanInstallEvidenceInput; label: string }> = [
  { key: 'testerName', label: 'Name' },
  { key: 'emailOrTeam', label: 'Email or team' },
  { key: 'date', label: 'Date' },
  { key: 'macModel', label: 'Mac model' },
  { key: 'macosVersion', label: 'macOS version' },
];

export function allCleanInstallChecklistItems() {
  return CLEAN_INSTALL_CHECKLIST_SECTIONS.flatMap(section => section.items);
}

export function cleanInstallEvidenceReadiness(input: CleanInstallEvidenceInput = {}) {
  const checked = new Set(input.checkedItems || []);
  const allItems = allCleanInstallChecklistItems();
  const missingFields = REQUIRED_FIELDS
    .filter(field => !String(input[field.key] || '').trim())
    .map(field => field.label);
  if (!String(input.dmgFilename || input.zipFallbackFilename || input.artifactFileName || '').trim()) {
    missingFields.push('DMG filename or Zip filename');
  }
  const uncheckedItems = allItems.filter(item => !checked.has(item));
  const result = input.result || 'FAIL';
  const blockingIssue = String(input.blockingIssue || '').trim();
  if (result === 'PASS' && !blockingIssue) {
    missingFields.push('Blocking issue must be explicitly None for PASS');
  }
  if (result === 'PASS' && blockingIssue && !/^(none|n\/a|na|not applicable)$/i.test(blockingIssue)) {
    missingFields.push('Blocking issue must be None for PASS');
  }
  return {
    missingFields,
    uncheckedItems,
    checkboxCount: allItems.length,
    checkedCount: allItems.length - uncheckedItems.length,
    result,
    validatorReady: missingFields.length === 0 && uncheckedItems.length === 0 && result === 'PASS',
  };
}

export function buildCleanInstallChecklistText(input: CleanInstallEvidenceInput = {}) {
  const checked = new Set(input.checkedItems || []);
  const artifactFileName = valueOrBlank(input.artifactFileName || input.dmgFilename || input.zipFallbackFilename);
  const lines = [
    'Jasper Alpha Clean Install Checklist',
    '',
    'Use this checklist on a Mac that does not have the Jasper repo checked out. The goal is to prove a normal alpha user can install, approve, set up, and remove Jasper without Terminal or developer console work.',
    'For every item that passes or is not applicable on the tester Mac, change [ ] to [x]. Leave any failed item unchecked and set Overall result to FAIL.',
    'Before sending the file back, use Settings > Clean Install Evidence > Validate Returned File to confirm it passes the same release checklist rules.',
    '',
    'Return rules:',
    '- A PASS return must include tester name, email or team, date, Mac model, macOS version, and the DMG or zip filename tested.',
    '- A PASS return must have every checklist item marked [x], Overall result: PASS, and Blocking issue: None or N/A.',
    '- If any item fails, leave it unchecked, set Overall result: FAIL, describe the blocking issue, and attach diagnostics if available.',
    '- Do not include API keys, OAuth tokens, email bodies, screenshots with private data, or local memory files.',
    '',
    `Artifact under test: ${artifactFileName}`,
    `Artifact kind: ${valueOrBlank(input.artifactKind || (artifactFileName.endsWith('.dmg') ? 'dmg' : 'zip'))}`,
    `SHA-256: ${valueOrBlank(input.artifactSha256)}`,
    ...(input.zipFallbackFileName || input.zipFallbackFilename
      ? [
          `Zip fallback: ${valueOrBlank(input.zipFallbackFileName || input.zipFallbackFilename)}`,
          `Zip fallback SHA-256: ${valueOrBlank(input.zipFallbackSha256)}`,
        ]
      : []),
    '',
    'Tester:',
    `- Name: ${valueOrBlank(input.testerName)}`,
    `- Email or team: ${valueOrBlank(input.emailOrTeam)}`,
    `- Date: ${valueOrBlank(input.date)}`,
    `- Mac model: ${valueOrBlank(input.macModel)}`,
    `- macOS version: ${valueOrBlank(input.macosVersion)}`,
    `- DMG filename: ${valueOrBlank(input.dmgFilename || (artifactFileName.endsWith('.dmg') ? artifactFileName : ''))}`,
    `- Zip fallback filename, if used: ${valueOrBlank(input.zipFallbackFilename || (!artifactFileName.endsWith('.dmg') ? artifactFileName : ''))}`,
    `- Starting condition: ${valueOrBlank(input.startingCondition || 'no Jasper repo, no Node requirement, no Terminal steps.')}`,
    '',
  ];

  for (const section of CLEAN_INSTALL_CHECKLIST_SECTIONS) {
    lines.push(`${section.title}:`);
    for (const item of section.items) {
      lines.push(`[${checked.has(item) ? 'x' : ' '}] ${item}`);
    }
    lines.push('');
  }

  lines.push(
    'Result:',
    `- Overall result: ${input.result || 'FAIL'}`,
    `- Blocking issue: ${valueOrBlank(input.blockingIssue)}`,
    `- Confusing step: ${valueOrBlank(input.confusingStep)}`,
    `- Screenshot or diagnostic bundle path, if any: ${valueOrBlank(input.screenshotOrDiagnosticPath)}`,
    `- Notes: ${valueOrBlank(input.notes)}`,
    '',
  );

  return `${lines.join('\n')}\n`;
}

function valueOrBlank(value?: string) {
  return String(value || '').trim();
}
