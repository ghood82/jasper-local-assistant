export function matchHostedDirectDownloadPreflight(report = {}, releaseArtifact = {}, releaseSource = {}) {
  const originalIssues = Array.isArray(report.issues) ? report.issues : [];
  const releaseMatchIssues = [];
  const readyBeforeMatch = report.ready === true;

  if (readyBeforeMatch) {
    if (report.artifactVerification !== 'sha256') {
      releaseMatchIssues.push('Hosted direct-download preflight must use SHA-256 artifact verification for paid beta.');
    }

    compareArtifactFields({
      label: 'primary artifact',
      expected: {
        fileName: releaseArtifact.fileName || '',
        sha256: releaseArtifact.sha256 || '',
      },
      actual: report.artifact || {},
      issues: releaseMatchIssues,
    });

    if (releaseArtifact.fallbackFileName || releaseArtifact.fallbackSha256) {
      compareArtifactFields({
        label: 'zip fallback artifact',
        expected: {
          fileName: releaseArtifact.fallbackFileName || '',
          sha256: releaseArtifact.fallbackSha256 || '',
        },
        actual: report.fallbackArtifact || {},
        issues: releaseMatchIssues,
      });
    }

    compareSourceFields({
      expected: releaseSource || {},
      actual: report.source || {},
      issues: releaseMatchIssues,
    });
  }

  const issues = [...new Set([...originalIssues, ...releaseMatchIssues])];
  const matchesReleaseArtifact = readyBeforeMatch && releaseMatchIssues.length === 0;
  const ready = readyBeforeMatch && issues.length === 0 && matchesReleaseArtifact;

  return {
    ...report,
    ready,
    matchesReleaseArtifact,
    releaseMatchIssues,
    issueCount: issues.length,
    issues,
    summary: readinessSummary({ report, readyBeforeMatch, releaseMatchIssues, issues }),
  };
}

function compareArtifactFields({ label, expected, actual, issues }) {
  if (expected.fileName && actual.fileName !== expected.fileName) {
    issues.push(`Hosted direct-download ${label} fileName does not match current release artifact.`);
  }
  if (expected.sha256 && normalizeSha(actual.sha256) !== normalizeSha(expected.sha256)) {
    issues.push(`Hosted direct-download ${label} SHA-256 does not match current release artifact.`);
  }
}

function compareSourceFields({ expected, actual, issues }) {
  if (expected.gitCommit && actual.gitCommit !== expected.gitCommit) {
    issues.push('Hosted direct-download preflight source commit does not match current release commit.');
  }
  if (expected.gitBranch && actual.gitBranch !== expected.gitBranch) {
    issues.push('Hosted direct-download preflight source branch does not match current release branch.');
  }
}

function normalizeSha(value) {
  return String(value || '').trim().toLowerCase();
}

function readinessSummary({ report, readyBeforeMatch, releaseMatchIssues, issues }) {
  if (!readyBeforeMatch) {
    return report.summary || `Hosted direct-download preflight found ${issues.length} issue(s).`;
  }
  if (releaseMatchIssues.length) {
    return `Hosted direct-download preflight does not match the current release artifact: ${releaseMatchIssues.join(' | ')}`;
  }
  if (issues.length) {
    return report.summary || `Hosted direct-download preflight found ${issues.length} issue(s).`;
  }
  return report.summary || 'Hosted direct-download preflight is ready for the current release artifact.';
}
