# Security Policy

Jasper is a local-first assistant that can interact with local files, apps,
provider APIs, and machine-level workflows. Treat security issues as sensitive
even when they appear to affect only local development.

## Reporting Vulnerabilities

Do not open a public issue that includes exploit details, secrets, private logs,
provider tokens, OAuth material, or personal local-agent data.

Use GitHub private vulnerability reporting if it is enabled for this repository.
If it is not enabled, open a minimal public issue asking for a private contact
path and omit sensitive details until a private channel is available.

Include:

- Affected commit or release.
- Impacted area, such as local agent, provider key handling, OAuth, file access,
  workflows, generated apps, or packaging.
- Reproduction steps with fake data.
- Whether the issue requires local network access, browser access, a malicious
  page, or an already compromised machine.

## Supported Versions

Security review currently targets the default branch and the latest alpha Mac
packaging work. Older local experiments, generated apps, and private runtime
state are not supported security surfaces unless they are part of the tracked
repository.

## Local Secrets

Never commit:

- `.env`, `.env.local`, or provider key files.
- OAuth client secret downloads, access tokens, refresh tokens, or Wave tokens.
- Jasper local memory exports, transcripts, or generated app state.
- Release archives, notarization material, certificates, or provisioning files.
- Runtime logs that may contain prompts, local paths, or provider diagnostics.

Rotate any credential that may have been committed, shared, or included in a
diagnostic bundle. Removing a credential from the latest commit does not remove
it from git history.

## Security Checks

Useful local checks:

```bash
.dev/bin/dev-secret-scan --all --repo .
npm run test:security
npm run typecheck
```

Run `npm run build` before publishing a branch intended for external review.
