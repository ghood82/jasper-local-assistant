import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseThirdPartyCommercialReadinessArgs,
  parseThirdPartyCommercialReadinessText,
  readThirdPartyCommercialReadiness,
  writeThirdPartyCommercialReadinessReport,
} from './third-party-commercial-readiness.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-third-party-readiness-smoke-'));

try {
  const reviewPath = path.join(tempRoot, 'third-party-review.md');
  const packageJsonPath = path.join(tempRoot, 'package.json');
  const outPath = path.join(tempRoot, 'third-party.json');
  await fs.writeFile(packageJsonPath, JSON.stringify({
    dependencies: {
      'mapbox-gl': '^3.23.1',
    },
  }, null, 2), 'utf8');

  const pending = parseThirdPartyCommercialReadinessText([
    '# Jasper Alpha Third-Party Review',
    '',
    '### mapbox-gl',
    '',
    '- Package: mapbox-gl',
    '- Current version: 3.23.1',
    '- Status: requires commercial review',
    '- Production Mapbox account owner: pending',
    '- Billing owner: pending',
    '- Production public token owner: pending',
    '- Production public token scope list: pending',
    '- Token restriction strategy: pending',
    '- Domain/app restriction status: pending',
    '- Terms review owner: pending',
    '- Terms review decision or approval link: pending',
    '- Approved feature scope: pending',
    '- Date approved: pending',
    '- Owner: pending',
  ].join(os.EOL), { reviewPath, expectedMapboxVersion: '3.23.1' });
  assert.equal(pending.ready, false);
  assert.equal(pending.mapboxStatus, 'requires-commercial-review');
  assert(pending.mapbox.missingEvidence.includes('Production Mapbox account owner'));
  assert(pending.issues.some(issue => /expected approved/i.test(issue)));

  const readyText = [
    '# Jasper Alpha Third-Party Review',
    '',
    '### mapbox-gl',
    '',
    '- Package: mapbox-gl',
    '- Current version: 3.23.1',
    '- Status: approved',
    '- Production Mapbox account owner: Jasper Production Mapbox account',
    '- Billing owner: Jasper Finance',
    '- Production public token owner: Jasper Release Engineering',
    '- Production public token scope list: `styles:read`, `fonts:read`',
    '- Token restriction strategy: distinct production token for direct-download Mac app and separate development token',
    '- Domain/app restriction status: documented direct-download exception approved for packaged localhost UI; web surfaces restricted where available',
    '- Terms review owner: Jasper Legal',
    '- Terms review decision or approval link: https://jasper.example/legal/mapbox-review approved',
    '- Approved feature scope: tactical map views and geocoding in the direct-download Mac app',
    '- Date approved: 2026-06-01',
    '- Owner: Jasper Release Owner',
    '',
    '## Remaining Release Work',
    '',
    '- Keep audit clean.',
  ].join(os.EOL);
  const ready = parseThirdPartyCommercialReadinessText(readyText, {
    reviewPath,
    expectedMapboxVersion: '3.23.1',
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.mapboxStatus, 'approved');
  assert.deepEqual(ready.issues, []);
  assert.deepEqual(ready.mapbox.tokenScopes, ['styles:read', 'fonts:read']);

  await fs.writeFile(reviewPath, readyText, 'utf8');
  const readReady = await readThirdPartyCommercialReadiness(reviewPath, { packageJsonPath });
  assert.equal(readReady.ready, true);
  const writtenPath = await writeThirdPartyCommercialReadinessReport(readReady, outPath);
  assert.equal(JSON.parse(await fs.readFile(writtenPath, 'utf8')).schema, 'jasper.thirdPartyCommercialReadiness.v1');

  const packageWithoutMapboxPath = path.join(tempRoot, 'package-without-mapbox.json');
  await fs.writeFile(packageWithoutMapboxPath, JSON.stringify({
    dependencies: {
      react: '^19.0.0',
    },
  }, null, 2), 'utf8');
  const notApplicable = await readThirdPartyCommercialReadiness(reviewPath, { packageJsonPath: packageWithoutMapboxPath });
  assert.equal(notApplicable.ready, true);
  assert.equal(notApplicable.mapboxStatus, 'not-applicable');
  assert.deepEqual(notApplicable.issues, []);
  assert.match(notApplicable.summary, /not required/i);

  const versionMismatch = parseThirdPartyCommercialReadinessText(readyText.replace(
    '- Current version: 3.23.1',
    '- Current version: 3.22.0',
  ), {
    expectedMapboxVersion: '3.23.1',
  });
  assert.equal(versionMismatch.ready, false);
  assert(versionMismatch.issues.some(issue => /does not match package\.json/i.test(issue)));

  const riskyScopes = parseThirdPartyCommercialReadinessText(readyText.replace(
    '`styles:read`, `fonts:read`',
    '`styles:read`, `fonts:read`, `tokens:write`',
  ), {
    expectedMapboxVersion: '3.23.1',
  });
  assert.equal(riskyScopes.ready, false);
  assert(riskyScopes.issues.some(issue => /secret-token risk/i.test(issue)));

  const missingRestrictions = parseThirdPartyCommercialReadinessText(readyText.replace(
    'documented direct-download exception approved for packaged localhost UI; web surfaces restricted where available',
    'pending',
  ), {
    expectedMapboxVersion: '3.23.1',
  });
  assert.equal(missingRestrictions.ready, false);
  assert(missingRestrictions.issues.some(issue => /Domain\/app restriction status/i.test(issue)));

  const parsed = parseThirdPartyCommercialReadinessArgs([
    `--review=${reviewPath}`,
    `--out=${outPath}`,
    '--allow-not-ready',
  ]);
  assert.equal(parsed.reviewPath, reviewPath);
  assert.equal(parsed.outPath, outPath);
  assert.equal(parsed.allowNotReady, true);

  console.log(JSON.stringify({
    ok: true,
    pendingIssueCount: pending.issues.length,
    readyScopeCount: ready.mapbox.tokenScopes.length,
    absentDependencyReady: notApplicable.ready,
    outPath,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
