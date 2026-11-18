---
name: grom
description: Use the grom MCP first (fallback to CLI) during bug triage — list, inspect, comment on, create, promote, close and reopen bugs across the grom|detail|github|forgejo|scan sources, including local grom issues and scan findings. Load when the user asks to triage bugs, check the queue, or file/close issues with grom.
---

# grom — bug triage

`grom` is a one-place queue: `bugs → fix → PR → merge → deploy → close`. This
skill covers the bug-triage half. For merge/deploy/PR lifecycle, defer to the
dashboard (`grom serve`) or `grom --help`.

## Prerequisites

- `grom` on PATH (`npm link` from the grom checkout).
- Config exists: `grom init` writes `~/.config/grom/config.json`. Run
  `grom doctor --json` if anything looks off — it diagnoses config, tokens and
  local repo discovery.

## Tooling: try the MCP first, CLI as fallback

- If the `grom` MCP server is connected (tools under `tools.grom.*` via
  `execute`: `queue_overview`, `list_bugs`, `get_bug`, `list_bug_comments`,
  `create_bug`, `update_bug`, `comment_bug`, `close_bug`, `reopen_bug` plus
  the PR equivalents), prefer it over the CLI — same provider seams, no shell
  quoting, no `--yes`/`--json` flags.
- If the MCP server is missing/disabled, or the operation isn't exposed there
  (bulk ops, `promote`, scan run/promote/dismiss, `--delete-branch`,
  merge/deploy/push), continue with the CLI commands below.
- Never treat a missing MCP tool as a missing feature — always try the CLI
  fallback before saying it can't be done.

## Core concepts

**Bug sources.** Every bug lives in one source: `detail`, `github`,
`forgejo`, `grom` (local file store), or `scan` (findings, synthetic). The
repo's primary source comes from config (`repos[<owner/repo>].bugs`, else
`defaults.bugs`, else `github`).

**ID prefixes tell you the source** — no `--where` needed when the id has one:

| Prefix      | Source  |
| ----------- | ------- |
| `bug_...`   | detail  |
| `gh-<n>`    | github  |
| `forgejo-<n>` | forgejo |
| `grom-<n>`  | grom (local) |
| `scan-...`  | scan    |

**`--where <src>`** forces the source. Use it when:
- listing one source's queue (`--where grom` = local issues only,
  `--where scan` = scan findings only);
- the id has no recognizable prefix;
- a repo's configured primary differs from where the bug actually lives.

Valid values: `detail|github|forgejo|grom|scan` (`gitea` normalizes to
`forgejo`). Omit `--where` for the default: prefix inference, then the repo's
primary source.

**`--repo <owner/repo>`** filters which repo. Defaults to the repo inferred
from your current directory (grom prints `inferred repo ... from CWD` on
stderr). Pass `--repo all` on `list` to skip inference and see everything.

**Local grom issues** are plain JSON files under
`~/.local/share/grom/issues/<owner__repo>/grom-<n>.json` — no host, no token,
private to this machine. Promote one to the repo's real tracker when it earns
that.

## Triage workflow

### 1. List the queue

```sh
grom bug list --json                      # current repo, primary source
grom bug list --repo all --json           # every tracked repo
grom bug list --where grom --json         # local issues only
grom bug list --where scan --json         # open/staged scan findings only
grom bugs                                 # alias, human-readable
```

Human output sorts by priority and annotates in-flight work:
`[p1] owner/repo gh-42 — title (path/to/file 2026-11-01) [in flight: PR #7]`.
Prefer `--json` when parsing.

### 2. Inspect a bug

```sh
grom bug show <id> --json                 # bare id works: grom bug show gh-42
grom bug show <id> --repo owner/repo --json
grom bug comments <id> --repo owner/repo --json   # capped at 100
```

Detail reports (root cause, suggested fix) may need the detail CLI directly:
`detail bugs show <bug_id> --format json` (load the `detail-bugs` skill).

### 3. File a new bug

```sh
grom bug create owner/repo --title "..." --body "..." --label bug --json
grom bug create --title "..." --where grom --json           # local only (CWD repo)
grom bug create --title "..." --where grom --also-create-on-tracker   # dual-write
```

`grom issue ...` is the `--where grom` shortcut (`grom issue create`,
`grom issue --json` for the local list). Title is 1..240 chars. Add
`--dry-run` first to see what would run.

### 4. Update or comment

```sh
grom bug update <id> --body "..." --where grom      # update: grom issues only
grom bug comment <id> --body "triaging — checking repro" --json
```

`comment` works on every source except scan (findings have no conversation).
`update` (retitle/relabel) only implements for `grom` — other sources return
`NOT_IMPLEMENTED`.

### 5. Promote a local issue to the tracker

```sh
grom bug promote owner/repo grom-3 --json           # --yes to confirm, or --json
grom bug promote owner/repo grom-3 --close-local    # also close the local copy
```

Only ever goes `grom → tracker`. Errors if the repo's tracker is itself grom
or the issue was already promoted.

### 6. Close or reopen

```sh
grom bug close <id> --dry-run                       # preview linked issues/commands
grom bug close <id> -m "fixed in #7" --yes --json
grom bug close <id> --state dismissed -m "not a bug" --yes
grom bug close gh-42 --delete-branch --yes          # branch cleanup too
grom bug reopen <id> -m "regressed" --yes
grom bug bulk-close <id...> --repo owner/repo --yes # max 50 ids
```

- Closing **without `--yes` never mutates** — it prints a preview and exits.
  Always pass `--dry-run` first when unsure, `--yes` when sure.
- `--state resolved|dismissed` (default `resolved`); `-m` is the comment.
- Close goes through `closeBugAndIssues`: the linked issues (detail bug +
  `gh-`/`forgejo-` ids from closes-keywords) close with it.
- `grom close <id>` is an alias for `bug close`.

### 7. Scan findings

```sh
grom scan                                    # run a scan
grom scan promote <scan-id> --repo owner/repo   # turn finding into a real bug
grom scan dismiss <scan-id> --repo owner/repo --reason "false positive"
grom scan history --repo owner/repo --json
grom bug list --where scan --json            # see open findings as a queue
```

`--where scan` cannot create bugs — promote instead. Dismissed fingerprints
never restage.

## Recipes

```sh
# What should I work on next?
grom next --json

# Full triage pass for one repo
grom bug list --repo owner/repo --json | jq '.[] | {id, priority, title, status}'

# Read local issue, then close it with a reason
grom bug show grom-3 --json
grom bug close grom-3 -m "promoted to gh-51" --yes
```

## Flag reference

| Flag | Meaning |
| ---- | ------- |
| `--json` | machine-readable output — use this when parsing |
| `--dry-run` | print what would run, don't mutate |
| `--yes` / `-y` | skip confirmation (close/reopen/promote won't act without it) |
| `--where <src>` | force source: `detail\|github\|forgejo\|grom\|scan` |
| `--repo <owner/repo>\|all` | repo filter; defaults to CWD inference |
| `--title` / `--body` / `-m` | create/update fields; `-m` is the close/comment message |
| `--label <l>` | repeatable, comma-separated |
| `--state resolved\|dismissed` | close outcome (default `resolved`) |
| `--delete-branch [branch]` | delete branch on close |
| `--also-create-on-tracker` | with `--where grom`, also file on the tracker |
| `--close-local` | with `promote`, close the local grom issue |

## Other commands

Beyond triage: `grom status`, `grom repos`, `grom worktree <bug_id>`,
`grom pr close/reopen/review`, `grom merge`, `grom ship`, `grom deploy`,
`grom watch`, `grom autofix`, `grom jobs`/`logs`, `grom serve`. Run
`grom --help` for the full usage sheet — don't guess flags.
