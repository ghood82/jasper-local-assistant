# Contributing

Jasper is still product work in progress. Contributions should keep the local
security boundary, provider-key handling, and Mac-specific runtime behavior
intact.

## Local Setup

```bash
npm install
cp .env.example .env.local
npm run dev
```

Use placeholder values in examples and tests. Do not commit real keys, local
memory, runtime logs, generated apps, release archives, or personal machine
state.

## Development Flow

Use a branch for every change. The local project pipeline is available under
`.dev/bin`:

```bash
.dev/bin/dev-start --no-worktree --no-push "feature name"
.dev/bin/dev-checkpoint --no-push -m "what changed"
.dev/bin/dev-review
```

Before opening or updating a PR, run the narrowest checks that match your
change. For security, provider, local-agent, or packaging changes, include the
security check.

Common checks:

```bash
npm run typecheck
npm run test:security
npm run build
```

Use `npm run verify` for broad regression coverage when the change touches wake
behavior, local-agent actions, memory, provider routing, packaging, or release
readiness.

## Pull Requests

PRs should explain:

- What changed.
- Why it changed.
- How it was verified.
- Security and data impact.
- Rollback plan.

Call out any change that affects localhost origin policy, provider key exposure,
OAuth handling, local file writes, shell execution, generated apps, microphone
or camera capture, memory storage, or external API writes.
