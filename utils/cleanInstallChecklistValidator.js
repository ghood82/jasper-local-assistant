const requiredMetadata = [
  'Name',
  'Email or team',
  'Date',
  'Mac model',
  'macOS version',
];

const artifactMetadataKeys = [
  'DMG filename',
  'Zip fallback filename, if used',
  'Zip filename',
  'Download filename',
  'Artifact filename',
];

const sensitiveEvidenceRules = [
  {
    label: 'OpenAI-style API key',
    scope: 'global',
    pattern: /sk-[A-Za-z0-9_-]{20,}/,
  },
  {
    label: 'Google API key',
    scope: 'global',
    pattern: /AIza[0-9A-Za-z_-]{20,}/,
  },
  {
    label: 'OAuth client secret value',
    scope: 'global',
    pattern: /client_secret\s*[:=]\s*\S+/i,
  },
  {
    label: 'OAuth refresh token value',
    scope: 'global',
    pattern: /refresh_token\s*[:=]\s*\S+/i,
  },
  {
    label: 'OAuth access token value',
    scope: 'global',
    pattern: /access_token\s*[:=]\s*\S+/i,
  },
  {
    label: 'authorization code value',
    scope: 'global',
    pattern: /authorization(?:\s+code)?\s*[:=]\s*\S{8,}/i,
  },
  {
    label: 'API key value',
    scope: 'global',
    pattern: /api[_\s-]?key\s*[:=]\s*\S{8,}/i,
  },
  {
    label: 'unredacted local user path',
    scope: 'global',
    pattern: /\/Users\/(?!REDACTED\b|redacted\b|\[redacted\]|<redacted>)[^\s)]+/i,
  },
  {
    label: 'environment file reference',
    scope: 'returned-field',
    pattern: /(^|[/\s])\.env(?:\.local)?(?:\b|$)/i,
  },
  {
    label: 'mailbox or Gmail content reference',
    scope: 'returned-field',
    pattern: /\b(?:gmail|mailbox|email)\s+(?:message\s+bod(?:y|ies)|content|export|screenshot)\b/i,
  },
  {
    label: 'local memory file reference',
    scope: 'returned-field',
    pattern: /\b(?:local\s+memor(?:y|ies)|memory\s+file|memory\s+export|\.jasper-autonomy)\b/i,
  },
  {
    label: 'private screenshot reference',
    scope: 'returned-field',
    pattern: /\bscreenshot\b.*\b(?:private|account|mailbox|email|calendar|personal)\b/i,
  },
];

export function parseCleanInstallChecklistText(text, options = {}) {
  const sourcePath = options.sourcePath || '';
  const lines = String(text || '').split(/\r?\n/);
  const metadata = {};
  const checkboxItems = [];
  const returnedFieldTargets = [];
  let overallResult = 'UNKNOWN';
  let blockingIssue = '';

  lines.forEach((line, index) => {
    const metadataMatch = line.match(/^\s*-\s*([^:]+):\s*(.*)$/);
    if (metadataMatch) {
      const key = metadataMatch[1].trim();
      const value = metadataMatch[2].trim();
      returnedFieldTargets.push({
        lineNumber: index + 1,
        text: `${key}: ${value}`,
      });
      if (requiredMetadata.includes(key) || artifactMetadataKeys.includes(key)) metadata[key] = value;
      if (/^Overall result$/i.test(key)) overallResult = normalizeResult(value);
      if (/^Blocking issue$/i.test(key)) blockingIssue = value;
    }

    const checkboxMatch = line.match(/^\s*\[( |x|X)\]\s+(.+?)\s*$/);
    if (checkboxMatch) {
      checkboxItems.push({
        checked: checkboxMatch[1].toLowerCase() === 'x',
        label: checkboxMatch[2].trim(),
        line,
      });
    }
  });

  const missingMetadata = requiredMetadata.filter(key => !metadata[key]);
  const artifactMetadata = artifactMetadataKeys
    .map(key => ({ key, value: metadata[key] || '' }))
    .find(item => item.value);
  const uncheckedItems = checkboxItems.filter(item => !item.checked);
  const sensitiveEvidence = findSensitiveEvidence(lines, returnedFieldTargets);
  const issues = [];
  if (!/Jasper Alpha Clean Install Checklist/i.test(text)) {
    issues.push('Checklist title is missing.');
  }
  if (!checkboxItems.length) {
    issues.push('Checklist has no checkbox evidence.');
  }
  if (uncheckedItems.length) {
    issues.push(`${uncheckedItems.length} checklist item(s) are not marked complete.`);
  }
  if (missingMetadata.length) {
    issues.push(`Missing tester metadata: ${missingMetadata.join(', ')}.`);
  }
  if (!artifactMetadata) {
    missingMetadata.push('DMG filename or Zip filename');
    issues.push('Missing artifact metadata: record the DMG filename or zip fallback filename tested.');
  }
  if (overallResult !== 'PASS') {
    issues.push(`Overall result is ${overallResult}; expected PASS.`);
  }
  if (overallResult === 'PASS' && !blockingIssue) {
    issues.push('PASS checklist must list Blocking issue: None or N/A.');
  }
  if (overallResult === 'PASS' && blockingIssue && !/^(none|n\/a|na|not applicable)$/i.test(blockingIssue)) {
    issues.push('PASS checklist still lists a blocking issue.');
  }
  if (sensitiveEvidence.length) {
    issues.push(`Returned checklist includes sensitive evidence: ${formatSensitiveEvidence(sensitiveEvidence)}. Remove or redact it before returning evidence.`);
  }

  return {
    schema: 'jasper.cleanInstallChecklist.v1',
    checklistPath: sourcePath,
    result: overallResult,
    valid: issues.length === 0,
    metadata,
    checkboxCount: checkboxItems.length,
    checkedCount: checkboxItems.filter(item => item.checked).length,
    uncheckedItems: uncheckedItems.map(item => item.label),
    missingMetadata,
    artifact: artifactMetadata || null,
    blockingIssue,
    sensitiveEvidence,
    issues,
    summary: issues.length
      ? `Clean-install checklist is not acceptable: ${issues.join(' ')}`
      : 'Clean-install checklist reports PASS with all required evidence complete.',
  };
}

function normalizeResult(value) {
  const normalized = String(value || '').trim().toUpperCase();
  if (/^PASS\b/.test(normalized)) return 'PASS';
  if (/^FAIL\b/.test(normalized)) return 'FAIL';
  return normalized || 'UNKNOWN';
}

function findSensitiveEvidence(lines, returnedFieldTargets) {
  const matches = [];
  const seen = new Set();
  const targets = [
    ...lines.map((line, index) => ({
      lineNumber: index + 1,
      text: line,
      scope: 'global',
    })),
    ...returnedFieldTargets.map(target => ({
      ...target,
      scope: 'returned-field',
    })),
  ];

  for (const target of targets) {
    for (const rule of sensitiveEvidenceRules) {
      if (rule.scope !== target.scope || !rule.pattern.test(target.text)) continue;
      const key = `${rule.label}:${target.lineNumber}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push({
        label: rule.label,
        lineNumber: target.lineNumber,
      });
    }
  }

  return matches;
}

function formatSensitiveEvidence(matches) {
  return matches
    .map(match => `${match.label} on line ${match.lineNumber}`)
    .join('; ');
}
