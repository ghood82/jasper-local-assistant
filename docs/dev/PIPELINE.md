# Development Pipeline

This toolkit makes a clean feature workflow the default path across product repos.

## Commands

```bash
dev-start "feature name"
```

Creates a feature branch, a sibling git worktree, and a handoff note under `docs/dev/features/`.

```bash
dev-checkpoint -m "progress note"
```

Appends to the handoff note, stages changes, runs a secret scan, creates a WIP checkpoint commit, and pushes when an `origin` remote exists.

```bash
dev-review
```

Runs local quality gates that can be discovered from the repo: git whitespace checks, secret scan, npm lint/typecheck/test/build, Go tests, Rust tests, or pytest.

```bash
dev-ship
```

Runs `dev-review`, requires a clean working tree, pushes the branch, and creates or shows a draft PR when `gh` is available.

## Install Into A Product Repo

From this toolkit directory:

```bash
./install.sh /path/to/product-repo
```

Then either call commands directly:

```bash
/path/to/product-repo/.dev/bin/dev-start "feature name"
```

Or add the repo's `.dev/bin` to your shell path while working in that repo:

```bash
export PATH="/path/to/product-repo/.dev/bin:$PATH"
```

## Recommended Daily Rhythm

```text
dev-start
 -> implement one small slice
 -> dev-checkpoint
 -> repeat
 -> dev-review
 -> dev-ship
 -> /review
 -> /browse <staging-url>
 -> /ship
```
