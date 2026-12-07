#!/usr/bin/env bash

dp_die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

dp_warn() {
  printf 'warning: %s\n' "$*" >&2
}

dp_info() {
  printf '%s\n' "$*"
}

dp_has() {
  command -v "$1" >/dev/null 2>&1
}

dp_require_gstack() {
  if [ ! -d "$HOME/.codex/skills/gstack" ]; then
    dp_die "gstack is missing. Install it before using this pipeline."
  fi
}

dp_repo_root() {
  local dir="${1:-$PWD}"
  git -C "$dir" rev-parse --show-toplevel 2>/dev/null
}

dp_require_repo() {
  local dir="${1:-$PWD}"
  local root
  root="$(dp_repo_root "$dir")" || dp_die "not inside a git repo: $dir"
  printf '%s\n' "$root"
}

dp_current_branch() {
  local root="$1"
  git -C "$root" symbolic-ref --quiet --short HEAD 2>/dev/null ||
    dp_die "repository is in detached HEAD state"
}

dp_is_protected_branch() {
  case "$1" in
    main | master | trunk | production | prod)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

dp_slug() {
  local raw="$1"
  local slug
  slug="$(printf '%s' "$raw" |
    tr '[:upper:]' '[:lower:]' |
    tr -cs '[:alnum:]' '-' |
    sed 's/^-//; s/-$//; s/--*/-/g' |
    cut -c 1-64)"
  [ -n "$slug" ] || dp_die "could not derive a feature slug from: $raw"
  printf '%s\n' "$slug"
}

dp_repo_name() {
  basename "$1"
}

dp_has_origin() {
  git -C "$1" remote get-url origin >/dev/null 2>&1
}

dp_maybe_fetch() {
  local root="$1"
  if dp_has_origin "$root"; then
    git -C "$root" fetch --prune origin >/dev/null 2>&1 || dp_warn "could not fetch origin; using local refs"
  fi
}

dp_base_branch() {
  local root="$1"
  local remote_head
  remote_head="$(git -C "$root" symbolic-ref --quiet --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##')" || true
  if [ -n "$remote_head" ]; then
    printf '%s\n' "$remote_head"
    return 0
  fi

  local candidate
  for candidate in main master trunk develop; do
    if git -C "$root" show-ref --verify --quiet "refs/heads/$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
    if git -C "$root" show-ref --verify --quiet "refs/remotes/origin/$candidate"; then
      printf '%s\n' "$candidate"
      return 0
    fi
  done

  dp_current_branch "$root"
}

dp_base_ref() {
  local root="$1"
  local base_branch="$2"
  if git -C "$root" show-ref --verify --quiet "refs/remotes/origin/$base_branch"; then
    printf 'origin/%s\n' "$base_branch"
  else
    printf '%s\n' "$base_branch"
  fi
}

dp_feature_slug_from_branch() {
  local branch="$1"
  case "$branch" in
    feature/* | fix/* | chore/* | security/* | experiment/* | hotfix/*)
      branch="${branch#*/}"
      ;;
  esac
  dp_slug "$branch"
}

dp_handoff_path() {
  local root="$1"
  local branch
  local slug
  branch="$(dp_current_branch "$root")"
  slug="$(dp_feature_slug_from_branch "$branch")"
  printf '%s/docs/dev/features/%s.md\n' "$root" "$slug"
}

dp_timestamp() {
  date '+%Y-%m-%d %H:%M:%S %Z'
}

dp_has_npm_script() {
  local root="$1"
  local script="$2"
  [ -f "$root/package.json" ] || return 1
  dp_has node || return 1
  node -e "const p=require(process.argv[1]); process.exit(p.scripts && p.scripts[process.argv[2]] ? 0 : 1)" \
    "$root/package.json" "$script"
}

dp_run() {
  printf '\n> %s\n' "$*"
  "$@"
}

dp_run_npm_script_if_present() {
  local root="$1"
  local script="$2"
  if dp_has_npm_script "$root" "$script"; then
    (cd "$root" && dp_run npm run "$script")
  else
    dp_info "skip: npm script '$script' not present"
  fi
}

dp_dirty_status() {
  git -C "$1" status --short
}

dp_has_changes() {
  [ -n "$(dp_dirty_status "$1")" ]
}
