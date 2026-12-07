# Project Development Pipeline

Before work starts, verify gstack:

```bash
test -d ~/.codex/skills/gstack && echo "GSTACK_OK" || echo "GSTACK_MISSING"
```

Feature work should use the local pipeline:

```bash
dev-start "feature name"
dev-checkpoint -m "what changed"
dev-review
dev-ship
```

Rules:

- Plan before implementation.
- Use one feature branch/worktree per active feature.
- Checkpoint before switching context.
- Do not work directly on `main`, `master`, `trunk`, `production`, or `prod`.
- Run `dev-review` before opening or updating a PR.
- Run `/review` and `/browse <staging-url>` before deployment.
- Use `/ship` for the final gstack shipping path.
