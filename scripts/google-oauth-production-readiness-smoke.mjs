import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseGoogleOAuthReadinessArgs,
  parseGoogleOAuthReadinessText,
  readGoogleOAuthReadiness,
  writeGoogleOAuthReadinessReport,
} from './google-oauth-production-readiness.mjs';

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jasper-google-oauth-readiness-smoke-'));

try {
  const reviewPath = path.join(tempRoot, 'google-oauth.md');
  const outPath = path.join(tempRoot, 'google-oauth.json');

  const pending = parseGoogleOAuthReadinessText([
    '# Jasper Gmail OAuth Production Readiness',
    '',
    '- Status: requires production setup',
    '- Jasper-owned Google Cloud project name: pending',
    '- OAuth consent screen publishing status: pending',
    '- Domain ownership status: pending',
    '- Production OAuth client ID owner: pending',
    '- Authorized redirect URI list: http://127.0.0.1:8787/oauth/gmail/callback',
    '- Gmail scopes requested: pending',
    '- Scope justification document: pending',
    '- Privacy policy URL: pending',
    '- Terms URL: pending',
    '- Verification Center request or approval link: pending',
    '- Restricted-scope security assessment status, if applicable: pending',
    '- Test account result: pending',
    '- Date approved: pending',
    '- Owner: pending',
  ].join(os.EOL), { reviewPath });
  assert.equal(pending.ready, false);
  assert(pending.issues.some(issue => /Status is requires-production-setup/i.test(issue)));
  assert(pending.missingEvidence.includes('Jasper-owned Google Cloud project name'));

  const blankEvidence = parseGoogleOAuthReadinessText([
    '# Jasper Gmail OAuth Production Readiness',
    '',
    '- Status: production ready',
    '- Jasper-owned Google Cloud project name:',
    '- OAuth consent screen publishing status:',
    '- Domain ownership status:',
    '- Production OAuth client ID owner:',
    '- Authorized redirect URI list:',
    '- Gmail scopes requested:',
    '- Scope justification document:',
    '- Privacy policy URL:',
    '- Terms URL:',
    '- Verification Center request or approval link:',
    '- Restricted-scope security assessment status, if applicable:',
    '- Test account result:',
    '- Date approved:',
    '- Owner:',
  ].join(os.EOL), { reviewPath });
  assert.equal(blankEvidence.ready, false);
  assert.equal(blankEvidence.evidence['Jasper-owned Google Cloud project name'], '');
  assert(blankEvidence.missingEvidence.includes('Owner'));
  assert(blankEvidence.issues.some(issue => /Owner is missing/i.test(issue)));

  const readyText = [
    '# Jasper Gmail OAuth Production Readiness',
    '',
    '- Status: production ready',
    '- Jasper-owned Google Cloud project name: Jasper Production',
    '- OAuth consent screen publishing status: production / verified',
    '- Domain ownership status: jasper.example verified in Search Console',
    '- Production OAuth client ID owner: Jasper Inc production Google Cloud project',
    '- Production ownership attestation: Synthetic fixture reviewer confirmed production project and client control for this Jasper release on 2026-06-01; reference https://jasper.example/ownership-review',
    '- Authorized redirect URI list: http://127.0.0.1:8787/oauth/gmail/callback',
    '- Gmail scopes requested: https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/gmail.modify, https://www.googleapis.com/auth/gmail.compose, https://www.googleapis.com/auth/gmail.send',
    '- Scope justification document: https://jasper.example/security/google-oauth-scope-justification',
    '- Privacy policy URL: https://jasper.example/privacy',
    '- Terms URL: https://jasper.example/terms',
    '- Verification Center request or approval link: https://console.cloud.google.com/apis/credentials/consent?project=jasper-production approved',
    '- Restricted-scope security assessment status, if applicable: completed by Google-approved assessor on 2026-06-01',
    '- Test account result: real Google redirect with code/state returned GMAIL CONNECTED for approved beta test account',
    '- Date approved: 2026-06-01',
    '- Owner: Jasper Release Owner',
  ].join(os.EOL);
  const ready = parseGoogleOAuthReadinessText(readyText, { reviewPath });
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.issues, []);
  assert(ready.scopeClassifications.some(item => item.classification === 'restricted'));

  const backtickedReady = parseGoogleOAuthReadinessText(readyText
    .replace(
      'http://127.0.0.1:8787/oauth/gmail/callback',
      '`http://127.0.0.1:8787/oauth/gmail/callback`',
    )
    .replace(
      'https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/gmail.modify, https://www.googleapis.com/auth/gmail.compose, https://www.googleapis.com/auth/gmail.send',
      '`https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/gmail.modify`, `https://www.googleapis.com/auth/gmail.compose`, `https://www.googleapis.com/auth/gmail.send`',
    ));
  assert.equal(backtickedReady.ready, true);

  await fs.writeFile(reviewPath, readyText, 'utf8');
  const readReady = await readGoogleOAuthReadiness(reviewPath);
  assert.equal(readReady.ready, true);
  const writtenPath = await writeGoogleOAuthReadinessReport(readReady, outPath);
  assert.equal(JSON.parse(await fs.readFile(writtenPath, 'utf8')).schema, 'jasper.googleOAuthProductionReadiness.v1');

  const missingCallback = parseGoogleOAuthReadinessText(readyText.replace(
    'http://127.0.0.1:8787/oauth/gmail/callback',
    'http://127.0.0.1:9999/oauth/gmail/callback',
  ));
  assert.equal(missingCallback.ready, false);
  assert(missingCallback.issues.some(issue => /must include http:\/\/127\.0\.0\.1:8787\/oauth\/gmail\/callback/i.test(issue)));

  const invalidPrivacy = parseGoogleOAuthReadinessText(readyText.replace(
    'https://jasper.example/privacy',
    'http://jasper.example/privacy',
  ));
  assert.equal(invalidPrivacy.ready, false);
  assert(invalidPrivacy.issues.some(issue => /Privacy policy URL/i.test(issue)));

  const userOwnedOAuth = parseGoogleOAuthReadinessText(readyText
    .replace('Jasper Production', 'Personal Developer Sandbox')
    .replace('Jasper Inc production Google Cloud project', 'user-owned developer project'));
  assert.equal(userOwnedOAuth.ready, false);
  assert(userOwnedOAuth.issues.some(issue => /Jasper-owned production Google Cloud project/i.test(issue)));

  for (const consentStatus of [
    'testing',
    'unpublished',
    'external / testing',
    'production / unverified',
    'not published',
    'unknown consent state',
    'external',
    'non-production',
    'pre-production',
    'non production',
    'never published',
    'not in production',
    'not currently in production',
    'non–production',
    'preproduction',
    'Published; only approved test users can sign in',
    'Production; audience limited to a closed group',
    'Production; limited audience',
    'Production; restricted audience',
    'Published; private beta',
    'Production; test-only',
    'Published; only invited users',
    'Production; non–production app',
  ]) {
    const invalidConsent = parseGoogleOAuthReadinessText(readyText.replace(
      'production / verified',
      consentStatus,
    ));
    assert.equal(invalidConsent.ready, false, `must reject consent status: ${consentStatus}`);
    assert(invalidConsent.issues.some(issue => /consent screen must/i.test(issue)));
  }

  const unrelatedClientOwner = parseGoogleOAuthReadinessText(readyText.replace(
    'Jasper Inc production Google Cloud project',
    'Unrelated company production project',
  ));
  assert.equal(unrelatedClientOwner.ready, false);
  assert(unrelatedClientOwner.issues.some(issue => /ownership must be explicit/i.test(issue)));

  for (const owner of ['Jasper self-owned dev sandbox client', 'Jasper dev sandbox', 'Jasper test client', 'jasper-fork-by-user project']) {
    assert.equal(parseGoogleOAuthReadinessText(readyText.replace('Jasper Inc production Google Cloud project', owner)).ready, false, `must reject owner: ${owner}`);
  }
  assert.equal(parseGoogleOAuthReadinessText(readyText.replace('Jasper Production', 'Unrelated Production')).ready, false);
  assert.equal(parseGoogleOAuthReadinessText(readyText.replace('production / verified', 'In production; brand verification not required for these scopes')).ready, true);
  const noLiveStatus = readyText.replace('- Status: production ready', '');
  for (const fence of ['```', '~~~']) {
    assert.equal(parseGoogleOAuthReadinessText(`${noLiveStatus}\n${fence}markdown\n- Status: production ready\n${fence}`).ready, false, 'fenced examples are not live evidence');
    assert.equal(parseGoogleOAuthReadinessText(`${fence}markdown\n${readyText}\n${fence}`).ready, false);
  }

  for (const fence of ['```', '````']) {
    const malformed = parseGoogleOAuthReadinessText(`${readyText}\n${fence}markdown\nexample`);
    assert.equal(malformed.ready, false);
    assert(malformed.issues.some(issue => /unterminated.*fence/i.test(issue)));
  }
  const onlyFenced = parseGoogleOAuthReadinessText(`~~~\n${readyText}\n~~~`);
  assert(onlyFenced.issues.some(issue => /Owner.*only inside a fenced example/.test(issue)));
  const parenthesized = parseGoogleOAuthReadinessText(readyText.replace('production / verified', 'In production (verified)'));
  assert.equal(parenthesized.ready, true, 'accept the truthful console label with a verified suffix');
  assert(onlyFenced.issues.some(issue => /status appears only inside a fenced example/i.test(issue)));
  for (const placeholder of ['', 'pending']) {
    const pendingWithExample = parseGoogleOAuthReadinessText(readyText.replace('- Owner: Jasper Release Owner', `- Owner: ${placeholder}`) + '\n```\n- Owner: Filled example only\n```');
    assert(pendingWithExample.issues.includes('Owner is missing or still a placeholder.'));
    assert(!pendingWithExample.issues.some(issue => /Owner was found only/.test(issue)), 'a present placeholder is not an absent unfenced field');
    const statusWithExample = parseGoogleOAuthReadinessText(readyText.replace('- Status: production ready', `- Status: ${placeholder}`) + '\n```\n- Status: production ready\n```');
    assert(!statusWithExample.issues.some(issue => /status appears only inside/i.test(issue)));
    assert.equal(statusWithExample.ready, false);
  }
  const noAttestation = parseGoogleOAuthReadinessText(readyText.replace(/^- Production ownership attestation:.*$/m, ''));
  assert.equal(noAttestation.ready, false);
  assert(noAttestation.missingEvidence.includes('Production ownership attestation'));
  // The product label does not require a legal entity named Jasper.
  assert.equal(parseGoogleOAuthReadinessText(readyText.replace('Jasper Production', 'Actual production project (for Jasper)').replace('Jasper Inc production Google Cloud project', 'Jasper (operated by Fixture Studio)')).ready, true);

  const missingLiveProof = parseGoogleOAuthReadinessText(readyText.replace(
    'real Google redirect with code/state returned GMAIL CONNECTED for approved beta test account',
    'opened the local callback URL manually',
  ));
  assert.equal(missingLiveProof.ready, false);
  assert(missingLiveProof.issues.some(issue => /real Google OAuth redirect/i.test(issue)));

  const parsed = parseGoogleOAuthReadinessArgs([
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
    readyScopeCount: ready.scopes.length,
    outPath,
  }, null, 2));
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}
