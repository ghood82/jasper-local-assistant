# Public Repo Readiness

Use this checklist before flipping the GitHub repository to public or creating a
new public mirror.

## Current Public-Prep Baseline

- Tracked environment surface is limited to `.env.example`.
- Repo-local secret scanner passes with `.dev/bin/dev-secret-scan --all --repo .`.
- `.env`, `.env.*`, local OAuth files, token files, key material, local context,
  generated app state, logs, and release archives are ignored.
- The README now describes Jasper instead of the generated AI Studio template.
- Security and contribution policies exist at the repo root.
- `package.json` is marked `private` to prevent npm publication and licensed as
  `Apache-2.0` for public source reuse.
- The commercial morning intro MP3 was removed from the current tree.
- The local personal retro snapshot under `.context/` was removed from the
  current tree.
- Owner-specific runtime prompt/test defaults were scrubbed to generic owner
  language.

## Required Before Going Public With Existing History

The latest tree is not the same thing as the full repository history. Before
making this exact GitHub repository public, confirm whether old commits contain:

- Commercial audio or other licensed media.
- Real provider keys, OAuth files, tokens, or credentials.
- Personal local memory, transcripts, diagnostics, or productivity snapshots.
- Release archives or notarization/certificate material.

If any of those exist in history, either rewrite history with an explicit owner
approval path or publish a clean public mirror from a sanitized export. Deleting
a file in the latest commit does not remove it from historical commits.

## Refreshing The Public Mirror

The public source is <https://github.com/ghood82/jasper-local-assistant>. This
development repository stays private because its history contains material
that must not be published. Refresh the mirror from one commit, never by
pushing this repository's history:

```bash
git clone https://github.com/ghood82/jasper-local-assistant.git ../jasper-local-assistant
npm run release:public-mirror:export -- --out=../jasper-local-assistant
cd ../jasper-local-assistant
git -c user.email=131040578+ghood82@users.noreply.github.com commit -m "Sync Jasper source"
```

Use a clean clone whose fetch and push origin both point to the public repository.
The exporter leaves out `docs/dev/features/` and `progress.md`. It runs the secret
and private-marker scans on a temporary snapshot before updating the clone.
A failed scan leaves the clone's files and staging area intact. A successful
export stages the validated tree and preserves unrelated ignored files. Review
the staged diff before committing, and push only with the owner's explicit approval.

## Pre-Public Commands

```bash
git status --short
.dev/bin/dev-secret-scan --all --repo .
git log --all --name-only --pretty=format: | sort -u | rg '(^|/)(\.env|.*secret.*|.*credential.*|.*token.*|.*private.*|.*\.pem|.*\.p12|.*\.key|id_rsa)'
npm run typecheck
npm run test:security
npm run build
```

Run GitHub secret scanning after the repo is public, or run an external history
scanner before publication if a full-history public flip is planned.

## License Decision

This public mirror uses Apache License 2.0. Keep the private development repo
private unless its historical commits are separately reviewed and cleaned.
