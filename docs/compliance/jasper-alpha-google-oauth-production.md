# Jasper Gmail OAuth Production Readiness

Last updated: 2026-09-07

This file tracks the Jasper-owned Google OAuth app needed before Gmail can be
broadly enabled for paid beta or public download users.

- Status: requires production setup

## Current Gate

- `npm run release:google-oauth:check -- --allow-not-ready` writes a
  machine-readable OAuth readiness report without failing while owner actions
  remain incomplete.
- `npm run release:paid-beta:preflight` reads this file and fails paid beta
  readiness until `release:google-oauth:check` reports `ready: true`.
- Normal users should not create a Google Cloud project, download OAuth client
  secrets, or register redirect URIs to use Jasper.
- Jasper must own and operate the Google OAuth app. Users should only approve
  access in Google's consent flow.

## Selected Product Direction

Jasper will use a Jasper-owned public Google OAuth app for the commercial Gmail
experience. This is the default product path:

- A user clicks Connect Gmail in Jasper.
- Google shows the Jasper consent screen.
- The user approves or cancels.
- Google redirects back to the Jasper local callback on the user's Mac.
- Jasper stores only the user's local Gmail token state on that Mac and shows
  `GMAIL CONNECTED`.

The public OAuth client ID may be distributed through Jasper-owned app
configuration because it is not a client secret. OAuth client secrets, refresh
tokens, authorization codes, Gmail content, and private screenshots must not be
bundled into the app, committed to the repo, added to the evidence kit, or
requested from normal users.

Self-owned Google OAuth clients remain an advanced developer/fork/testing path
only. They must not be presented as the normal commercial Gmail setup, and they
must not satisfy paid-beta readiness.

## Generated Policy Pages

For the approved **free beta with user-supplied AI access**, prepare the homepage,
privacy, terms, Gmail data-use and support pages independently of app packaging:

```bash
npm run release:direct-download:page -- --policy-only --owner-config=/path/to/owner-policy.json --out-dir=/path/to/jasper-policy-draft
```

See [the free-beta launch and owner packet](../jasper-free-beta-launch.md) for the
required owner fields and exact-content review attestation. Missing domain,
support/retention ownership, audience, tested-Mac scope or review produces a
visible draft and publication blockers. This command does not read an app
manifest, create download links, publish anything, or approve Google access.

After explicit owner authorization, these reviewed policy pages can be hosted
on the Jasper-controlled domain before an app artifact is released. Verify the
actual HTTPS pages and their content hashes against the approved local output;
retain that evidence separately. A passing artifact-download preflight is not
required merely to establish policy URLs. Google review and real OAuth consent
remain separate gates. The instructions below describe the later full artifact
distribution path, which still requires its complete host preflight.

`npm run release:commercial:packet` runs `npm run release:direct-download:page`
and `npm run release:direct-download:site`. The page command writes these
hostable starting pages:

- `release/alpha/Jasper Alpha-download-page/privacy.html`
- `release/alpha/Jasper Alpha-download-page/terms.html`
- `release/alpha/Jasper Alpha-download-page/gmail-data-use.html`

The site-bundle command then writes
`release/alpha/Jasper Alpha-direct-download-site/`, which contains the
download-page folder, app artifacts, checksums, release evidence, `HOSTING.md`,
and a site manifest in one upload-ready relative layout.

The release owner should review and approve those pages, upload the contents of
`Jasper Alpha-direct-download-site/` unchanged to Jasper-controlled HTTPS URLs,
and use the hosted privacy and terms URLs in the Google OAuth consent screen.
The Gmail data-use page can be used as the scope justification starting point,
but it does not replace Google OAuth verification, restricted-scope review, or
real redirect proof.

After the site bundle is hosted, run:

```bash
npm run release:direct-download:host-check -- --base-url=https://YOUR-JASPER-DOMAIN/path/to/Jasper%20Alpha-download-page/
```

The report must be `ready: true` before the full download is treated as verified
distribution evidence. Policy-only URLs use the separate page verification above. The default check downloads and hashes
the hosted DMG and zip fallback; do not use `--skip-artifact-hash` for final
paid-beta evidence.

## Required Owner Actions

1. Create or designate the Jasper-owned Google Cloud project for production.
2. Configure the OAuth consent screen with production Jasper branding.
3. Verify domain ownership for the app domain used on the consent screen if
   Google requires it for production verification.
4. Review and approve the generated privacy, terms, and Gmail data-use pages.
5. With explicit publication authorization, publish the approved policy-only
   pages on a Jasper-controlled HTTPS site and verify the served content. The
   full app download can be published later after its own release gates pass.
6. Publish production HTTPS privacy and terms URLs that cover Gmail data use,
   storage, deletion, support diagnostics, and user revocation.
7. Configure an OAuth client for the downloadable Mac app.
8. Register authorized redirect URI:
   `http://127.0.0.1:8787/oauth/gmail/callback`.
9. Document any fallback localhost redirect URIs if the packaged agent supports
   dynamic ports in the production Gmail flow.
10. Select the narrowest Gmail scopes that satisfy the shipped feature set.
11. Write a scope justification for every sensitive or restricted scope.
12. Submit Google OAuth verification for sensitive scopes before broad release.
13. Complete restricted-scope verification and third-party security assessment
    if the final Gmail architecture uses restricted scopes and Google requires
    it.
14. Confirm the production app no longer shows `redirect_uri_mismatch`, app
    testing-limit, unverified-app, or access-blocked errors for intended users.
15. Record revocation and disconnect behavior in Jasper support docs.

## Exact Production Values

- Product: Jasper Alpha direct-download Mac app.
- Commercial OAuth app: Jasper-owned public Google OAuth app.
- Normal user responsibility: approve access in Google only. Users should not
  create Google Cloud projects, OAuth clients, client secrets, or redirect URIs.
- OAuth redirect URI required by the packaged local agent:
  `http://127.0.0.1:8787/oauth/gmail/callback`.
- OAuth flow: authorization code. Jasper supports PKCE when no client secret is
  configured. If the chosen production OAuth client type requires a client
  secret, store it only in the Jasper-owned secret path and do not bundle it in
  the app, docs, release artifact, or evidence kit.
- Gmail scopes requested by the shipped Gmail feature set:
  - `https://www.googleapis.com/auth/gmail.readonly`
  - `https://www.googleapis.com/auth/gmail.modify`
  - `https://www.googleapis.com/auth/gmail.compose`
  - `https://www.googleapis.com/auth/gmail.send`
- Test proof required before marking ready: a real beta test account starts from
  Jasper, approves the Google consent flow, returns to the local callback with
  `code` and `state`, and Jasper shows `GMAIL CONNECTED`.

## Owner Setup Checklist

- [ ] Jasper-owned Google Cloud project exists for production Gmail access.
- [ ] OAuth consent screen is configured with Jasper production branding.
- [ ] App domain ownership is verified where Google requires it.
- [ ] Generated homepage, `privacy.html`, `terms.html`, and `gmail-data-use.html`
  pages are reviewed, approved, and hosted on Jasper-controlled HTTPS URLs;
  policy-only publication is permitted before app distribution.
- [ ] Actual hosted policy page contents match the approved local output, with
  URLs, timestamp and hashes recorded. App artifact distribution additionally
  requires its own direct-download preflight report to be `ready: true`.
- [ ] HTTPS privacy policy and terms URLs are published and cover Gmail data use,
  storage, deletion, support diagnostics, and revocation.
- [ ] OAuth client is configured for the downloadable Mac app and includes the
  exact redirect URI above.
- [ ] Scope justification covers read-only digest, labeling/state changes, draft
  creation, and user-approved send actions.
- [ ] Google OAuth verification request or approval is recorded for
  sensitive/restricted scopes.
- [ ] Restricted-scope security assessment status or approved exception is
  recorded if Google requires it.
- [ ] A real beta test account reaches `GMAIL CONNECTED` after Google redirects
  back with `code` and `state`.
- [ ] The test no longer shows `redirect_uri_mismatch`, access-blocked,
  unverified-app, testing-limit, or invalid-request errors.

## Evidence To Attach Before Marking Ready

The readiness checker treats empty, `pending`, `TBD`, `unknown`, `n/a`, and
similar placeholders as incomplete. It also requires the local callback URI,
HTTPS privacy and terms URLs, the current Gmail feature scopes, and real Google
OAuth redirect proof. The client owner must explicitly name Jasper. Consent
publishing status must explicitly say production or published; an external
audience alone, unpublished state, or pending verification does not qualify. Manually opening the callback URL is not sufficient. Do
not paste client secrets, refresh tokens, authorization codes, Gmail content, or
private mailbox screenshots into this file.

- Jasper-owned Google Cloud project name:
- OAuth consent screen publishing status:
- Domain ownership status:
- Production OAuth client ID owner:
- Production ownership attestation:
- Authorized redirect URI list:
- Gmail scopes requested:
- Generated policy pages reviewed and approved:
- Hosted policy page URLs, date and exact-content verification:
- Hosted direct-download preflight report:
- Scope justification document:
- Privacy policy URL:
- Terms URL:
- Verification Center request or approval link:
- Restricted-scope security assessment status, if applicable:
- Test account result:
- Date approved:
- Owner:

## Ready-State Edit

After the owner actions and evidence are complete, edit the existing unfenced
`- Status:` line near the top of this document to the phrase shown below, then
run `npm run release:google-oauth:check`. Do not edit or copy the fence markers;
this fenced block is an example and never counts as readiness evidence:

```text
- Status: production ready
```

## Primary References

- Google OAuth policy compliance:
  https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance
- Google sensitive scope verification:
  https://developers.google.com/identity/protocols/oauth2/production-readiness/sensitive-scope-verification
- Google restricted scope verification:
  https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification
- Gmail API scopes:
  https://developers.google.com/workspace/gmail/api/auth/scopes

Policy-only hosted verification is manual. Retain a policy-host-verification.json evidence record with each final HTTPS URL, fetch timestamp, status, and downloaded SHA-256 compared with the approved policy-page-manifest.json files. Record no redirects, premature app availability claim, or unapproved content. Attach the matching approved manifest. This record remains pending until authorized hosting and verification occur.

## Evidence checker limits

The readiness command lints owner-entered evidence; it does not authenticate
Google project ownership, visit the referenced approval records, or validate
Google console state. A release owner must review the underlying records.
The word Jasper in project/client fields is a formatting requirement identifying
the product, not proof of control or a requirement that a legal entity be named
Jasper. Use factual phrasing such as `Actual project name (for Jasper)` and
`Jasper (operated by <actual owner>)`; replace placeholders with verified facts,
not an invented company or operator. In **Production ownership attestation**,
record who reviewed control of the named production project and OAuth client
for this release, when, and the underlying evidence reference. The checker
requires this non-placeholder attestation but cannot authenticate its author or
truth; the release owner must review it. Self-owned developer sandboxes, test
clients and user forks cannot qualify merely by including the product name.
Consent must affirm production or published status without a contradictory non-production/testing state.
Fenced examples are excluded from live evidence parsing.

Google Calendar client-ID entry is available only when the development server
explicitly enables `JASPER_EXPOSE_CLIENT_OAUTH_CONFIG=1`. Packaged/custom-mode
builds keep that developer flow disabled, including previously saved developer
client IDs. Ordinary users receive an unavailable message and can use Mac
Calendar. This does not imply that provisioning is underway or scheduled.

### Consent evidence format

Consent status label before the first semicolon must be Production, In production, or Published (case-insensitive). Optional slash or parenthesized suffixes are production, published, or verified; for example, Production / verified or In production (verified). Put additional details after a semicolon. No part may describe testing, internal, draft, non-production, pre-production, unpublished, unverified, pending, sandbox, test users, a closed group, a limited/restricted audience, a closed/private beta, test-only access, only approved/invited/allowlisted users, or negated production/published status.

An unterminated Markdown fence is an evidence error. Required fields inside fenced examples do not count; put actual owner evidence outside them. These format checks do not verify Google console state.
