# Jasper free-beta launch contract and owner packet

Decision recorded September 7, 2026: the first public offering is a **free beta;
users supply their own AI provider access**. This supersedes the earlier open
free-versus-paid choice. No Jasper subscription, payment processing, entitlement
server, billing recovery or Jasper-funded inference is part of this release.
The decision does not approve publishing, enabling Google access, or skipping
source, privacy, signing, device acceptance or support gates.

## Launch contract

Jasper is a standalone Mac application with a local UI, local helper and
local memory. It has no selected website/domain. Bundled Help and data-use guidance
work offline; reading Help does not require a Jasper account or website.
Users connect supported provider access and bear those providers'
charges and limits. A consumer AI subscription is not a promise of API access.
An optional CLI login is not proof that a working account session exists and is
not a replacement for the voice provider required by setup.

The next milestone is an invited beta of the reviewed, signed and notarized
installer. Public availability follows actual installer acceptance and beta
results. Apple Silicon first remains a proposed support scope until the owner
approves the tested OS/CPU matrix. Do not advertise Intel or arbitrary compatible
model endpoints as verified without their own acceptance evidence.

| Launch item | Source that exists in the integrated candidate | Evidence required before advertising |
|---|---|---|
| Setup and own AI access | `components/FirstRunSetupWizard.tsx`, provider-access stores and setup smokes | Clean Mac reaches first interaction using every advertised provider route; denied permissions recover |
| Voice conversation | OpenAI/Gemini realtime services, cancellation and default-provider regressions | Real microphone/provider/headset interruption, stop, refusal, network loss and sleep/wake |
| Orb and Glass | Orb preferences, eye renderer, Glass display hub and browser fixtures | Packaged shell, keyboard/VoiceOver, multiple displays and graphics fallback |
| Local memory and Wave | Existing memory stores, storage governance, connector/linking jobs | Durable save/export, provenance, deliberate sync/retry/cancel; temporary-vault recovery |
| App context and automation | Permission/action policies, native-context and workflow modules | Denied/revoked actions fail; capture visibly stops; no injected content grants approval |
| Document/DOCX work | Existing document actions and DOCX dependency | Round-trip text/layout/images in named readers for each advertised edit/export flow |
| Google/Gmail | Existing OAuth/PKCE path, scope checker and email commands | Jasper-owned client, applicable review, synthetic-account real consent/revoke and shipped scope match |
| Support/data control | Local diagnostic action, Trust Center, inventory/reset-to-archive | Minimized bundle and deliberate sharing; permanent deletion and retained-copy semantics separately verified |
| Barehands | Separate opt-in evaluation lane | Excluded from public packages and claims; license and physical gesture acceptance unresolved |
| Public phone companion | Existing phone/intercom source is not a public mobile release | Separate future release contract and acceptance; no public phone support claim in this beta |

This is a candidate/evidence matrix, not a list of passing features. Release
notes must identify each included feature, provider route, tested machine and
known limitation at the exact release SHA and artifact hash. Preserve the
existing September release buckets; do not combine unrelated work to clear this
table. The source integration candidate used to prepare this packet was
`c227885535a64422ca8ccbf0d4dbd0f4d9e8f703`; it is not a release approval.

## Owner decisions required

| Decision | Owner responsible | Completion evidence |
|---|---|---|
| Audience, geography, age/eligibility and supported Macs | Product owner, legal reviewer where applicable | Approved contract and actual device matrix |
| Legal operating entity and policy authority | Legal owner | Named operator, effective date and approval of exact public wording |
| Hosting for any selected download, OAuth/policy or update distribution service | Domain/hosting owner (person unassigned) | Approved host/domain where applicable; hosted recipients/logs, retention, deletion and access documented before publication |
| Support and privacy contacts | Support/privacy owner | Monitored addresses, tested intake, assigned primary and backup, approved availability |
| Support records | Support/privacy owner | System/location, access roles, retention period, backup treatment and verified deletion procedure |
| Signing and release | Apple/release owner | Identity and renewal backup, signature/notary proof and approved release artifact |
| Google audience/scopes/recipients | Google app/privacy owner | Narrowest final scopes; all data recipients and review requirements resolved; actual consent proof |

All owners other than the product decision-maker remain **unassigned** until
accepted. No response-time, uptime, retention duration, legal jurisdiction,
certification or vendor approval is invented by this packet. Free beta excludes
PAY-01/PAY-02; it does not remove any applicable installation, privacy or safety
gate.

## Bundled help and optional hosted policy preparation

The app's **Help → Jasper Help** and **Help → Data Use and Privacy Guidance** menus
open bundled local files. This is the default help surface for the standalone app,
with no website, login, provider call or support submission. The current guide
accurately marks final operator/legal and support details as missing. An offline
guide does not supply a verified support operation or finalize legal notices.

Hosting is a separate external-service decision, not a requirement to turn Jasper
into a web product. Google's production OAuth policy requires a publicly accessible
homepage on a verified owned domain with links to privacy and terms. Bundled files
cannot replace those URLs if public Google OAuth remains in scope. That applicability
and project audience must still be resolved before access is enabled.
[Google OAuth policy](https://developers.google.com/identity/protocols/oauth2/policies).

An in-app updater also needs hosted update metadata/artifacts; those can be separate
from a product website. No domain, provider, platform, hosting account or publication
is selected or authorized here. Update configuration stays disabled until its owner
inputs and actual signed update acceptance pass. A controlled manual-installer
path requires an explicit release decision, not an invented updater result.

The existing page generator remains optional tooling for a later approved Google
production OAuth or public-policy publication path. Its required URL fields apply
to that hosted output only; their absence does not prevent reading bundled Help.
Reuse the existing page generator in policy-only mode when that path is selected. It writes `index.html`,
`privacy.html`, `terms.html`, `gmail-data-use.html`, `support.html` and a policy
manifest into a separate folder. It has no download button or artifact files and
does not contact a host, provider, account or running app.

First run without owner configuration to create an explicitly blocked draft.
`--allow-blocked` permits draft preparation to exit successfully, but JSON still
reports `ok: false` and `blocked: true`; without it, publication blockers yield
exit code 1 after writing into an empty or unapproved draft directory:

```bash
npm run release:direct-download:page -- --policy-only --allow-blocked --out-dir=/path/to/empty/jasper-policy-draft
```

Prepare a local owner configuration using the fields below. Empty fields remain
blockers. This is a private input, not a website upload; only the named public
fields are rendered. Never add credentials. The descriptions are instructions
for the owner, not suggested operational promises.

```json
{
  "operator": "",
  "publicBaseUrl": "",
  "supportEmail": "",
  "privacyEmail": "",
  "audience": "",
  "supportedMacs": "",
  "supportAvailability": "",
  "supportRetention": "",
  "websiteDataUse": "",
  "effectiveDate": "",
  "review": {
    "approvedBy": "",
    "approvedAt": "",
    "contentSha256": ""
  }
}
```

`publicBaseUrl` is the owned HTTPS URL; `effectiveDate` is `YYYY-MM-DD`.
`supportRetention` must explain the live support record and backup treatment,
deletion-request route and limits. `websiteDataUse` must describe the actual
host/CDN logs and analytics, recipients and retention. Do not claim the website
collects nothing unless that configuration has been verified.

```bash
npm run release:direct-download:page -- --policy-only --owner-config=/path/to/owner-policy.json --out-dir=/path/to/empty/jasper-policy-draft
```

The owner/legal reviewer reviews all five pages, the launch scope and relevant
data flows. After actual approval, retain their decision in the private release
evidence and record their name, ISO approval timestamp and the manifest's
`publication.contentSha256` in `review`. The reviewer must be named rather than a placeholder, and the approval timestamp must not be in the future. Regenerate the unapproved draft to promote it. Once approved, the output directory is immutable to this generator, even for identical content or `--allow-blocked`. Use a new empty directory for any later regeneration; preserve the prior approved pages and manifest as evidence. The `release:direct-download:page` generator also refuses a directory containing a policy manifest when used in artifact mode. Other bundle and evidence writers can clear their `--out-dir`; always give those writers a separate empty directory, never a retained policy-output directory.

The writer verifies every
HTML hash against the recorded draft/publication hash before replacing any page.
Any public content or owner
field change invalidates the digest and requires review again. This attestation
is not cryptographic proof of the person's identity; engineering must retain the
actual approval. `ownerReviewComplete` only describes the recorded local
attestation and filled fields; the app release and hosted verification remain
false. Do not fill or backdate a review to make a report pass.

Generated pages are engineering drafts requiring legal/privacy review. They do
not establish legal sufficiency, Google approval or compliance. Edit the source
content and regenerate if the reviewer changes it; do not silently edit the
hosted copy. The default artifact download generator remains available for its
separate release pipeline.

After the owner explicitly authorizes **policy publication**, the host owner
may upload only the approved five HTML pages. Record their actual HTTPS URLs,
final local and served SHA-256 hashes, fetch dates and content review. Check each
navigation link, contact, mobile layout and keyboard path. Confirm there is no
app download or premature availability claim. The policy-only path can supply
Google review URLs without releasing an unapproved installer. Domain ownership,
scope review and real OAuth testing remain separate; publishing a policy does
not approve Google account changes. The full app site still requires signed
artifact and host checksum preflight before its publication is accepted.

## Support operating packet

The existing in-app support action produces a local JSON status bundle and
opens it for the user to inspect. It has no upload or ticket submission path.
Ordinary setup, Trust Center and clean-install collection now explicitly skip
deeper connection setup probes (Messages, Teams and Gmail). A user can
intentionally run those separate setup diagnostics while diagnosing the named connection; they are not
silently included in a generic support bundle.

Request the least information needed first: app version/build, Mac/OS, provider
route without credentials, observed error, reproduction steps and whether data
or an external action was affected. Ask for a local bundle only when needed and
tell the user to review every field before manually sending it to the approved
contact. Status metadata can still include private folder or endpoint names;
redaction is not a guarantee that every user-specific string has disappeared.
Do not request raw logs, screenshots, mailbox exports, memory vaults, API keys,
OAuth codes or tokens as routine support evidence.

| Workflow | Required implementation/owner evidence before operating |
|---|---|
| Intake | Named inbox/system, primary and backup, receipt and routing test, approved availability text; no invented SLA |
| Triage | Assign issue ID, severity, affected version, impact and reproducer; distinguish provider outage from Jasper failure without discarding failures |
| Private attachments | Explicit user sharing; limited access; no public issue attachment; retention/deletion policy and access log where the selected system supports it |
| Deletion request | Verify request through the approved contact route; locate records/attachments and backups; record action and communicate remaining copies/expiry accurately |
| Escalation | Release/security owner for unauthorized action/capture, credential exposure, corruption, install failure or widespread crash; stop distribution expansion until assessed |
| Follow-up | Reproduce with synthetic data; fix in focused reviewed change; verify replacement artifact; tell affected users the concrete recovery steps through authorized communications |

No new cloud support service is needed to prepare this workflow. Choosing and
configuring a live system, inviting staff, forwarding messages or creating
external tickets requires the relevant owner authorization.

### Incident runbook

1. Record time, affected release/hash and observed impact without copying private
   content. Ask the user to stop the affected action/capture and preserve data.
2. Assign a named incident lead and backup. Distinguish confirmed facts from
   suspected scope. Preserve minimized reproduction/evidence in the approved
   access-controlled location.
3. If distribution may harm users, prepare a concrete pause/rollback and owner
   notification for authorization. Do not silently change the public host,
   account, flags or customer files.
4. Revoke exposed credentials through their owner. Do not ask support users to
   send them. Investigate with isolated fixtures; preserve existing vaults.
5. Prepare reviewed remediation and an exact replacement artifact. Roll back an
   executable only if current data remains compatible; never overwrite new
   user writes with an older vault.
6. The owner approves any external notice and resumption. Record what changed,
   affected versions, accepted evidence and remaining follow-up. Do not promise
   a notification deadline until the actual audience and incident policy are
   approved.

## Data retention and recipient inventory for owner completion

| Data | Current engineering behavior to verify on the release | Required owner closure |
|---|---|---|
| Provider keys | Mac credential path uses Keychain; explicit local-file modes exist in development/tests | Verify packaged path and removal; do not claim every token store is Keychain |
| Google/connector tokens | Local connection-specific stores and disconnect/revoke paths | Inventory exact stores, encryption/access, token removal and provider revocation |
| Memory and imported content | Local vault, derived indexes/links and workflow stores | Define per-feature retention; verify export, complete deletion, archives and backups |
| Local diagnostics | Local support-bundle JSON; no automatic upload in the action | User-visible retention/removal, canary leak testing, no hidden private-app probe |
| Capture/log/cache data | Several feature-specific files under runtime/vault roots | Final inventory, retention and capture-stop checks; no blanket ephemeral claim |
| Support submissions | No staffed destination or retention proven by this lane | Owner chooses recipient/system/roles/retention/backups; verify intake and deletion |
| Website requests | No production host configuration proven by this lane | Host/CDN/analytics fields, recipients, region, retention and removal policy |
| Provider processing | Selected features transmit relevant task context | Name each advertised provider/data route; review current provider retention and terms |

SEC-03/OPS-03 must supply exact permanent-removal and uninstall evidence before
final public wording promises those outcomes. Archiving is explicitly not
deletion. Deleting the app alone does not revoke provider access or erase
provider-side data and external backups.

## Completion and rollback boundary

This lane prepares the contract, site content, owner/support/incident packet and
minimal diagnostic collection controls. Local synthetic tests are necessary but
do not demonstrate staffed support, legal acceptance, a hosted policy, real
Google consent, clean-Mac installation or a public release. Owner/publication
blocks must remain visible in the main acceptance record.

For a code rollback, revert this independent lane and regenerate the affected
policy output; retain previously approved published text until the owner
approves its replacement. Generated policy output refuses unrelated files or
final symlink destinations. A directory containing incidental files such as `.DS_Store` is refused; choose a new empty directory instead of deleting files to force regeneration. The tool assumes a single operator and a trusted local directory: it does not harden symlinked parents or concurrent path changes, and writing a mutable draft is not a directory-wide atomic transaction. After any interrupted draft generation, use a new directory and verify every file against the matching manifest before review or hosting. No release artifact, live vault, provider account, domain
or public website is changed by preparing these pages.

Policy-only hosted verification is manual. Retain a policy-host-verification.json evidence record with each final HTTPS URL, fetch timestamp, status, and downloaded SHA-256 compared with the approved policy-page-manifest.json files. Record no redirects, premature app availability claim, or unapproved content. Attach the matching approved manifest. This record remains pending until authorized hosting and verification occur.

The local owner digest covers exact draft and publishable HTML hashes, including renderer text, styles, navigation and publication markers. The output manifest records both expected forms; final page hashes must match the publication form before manual hosting verification.

When regenerating a legacy download site, regenerate its complete site bundle
and host-preflight checksum evidence together. Shared renderer changes, including
whitespace, can change a policy page hash; previous host hashes do not transfer.

The rendered Gmail scope check is part of `test:direct-download-page`, registered in `npm run verify`; it reads the connector declaration without loading accounts. Run that check against the final release source before policy approval. The generator itself does not independently inspect the connector. Its writer trusts the builder's approval state and checks rendered-byte consistency; real approval evidence remains an owner responsibility.
