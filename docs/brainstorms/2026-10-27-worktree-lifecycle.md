# devflow: worktree lifecycle — ship cleanup, `devflow clean`

Brainstormed 2026-10-27. Status: shipped — ship step-5 cleanup (`cleanupWorktreeAfterShip` in `lib/clean.mjs`, wired in `lib/cmd/ship.mjs`) and `devflow clean` (`classifyWorktree` / `planClean` / `executeClean` in `lib/clean.mjs`, `lib/cmd/clean.mjs`) both landed; dead `removeWorktree` export dropped in #21 instead of gaining a non-force mode. Kept as design history.

> Update 2026-11-04: references below to `removeWorktree` being dead code describe the pre-#21 state.

## The actual problem

Worktrees never get cleaned up. `removeWorktree` in `lib/worktree.mjs` was dead
code — nothing called it (removed in #21; cleanup now inlines
`git worktree remove` in `lib/clean.mjs`). Every fix leaves `~/.cache/devflow/worktrees/<repo>/<bug_id>`
and a local `fix/<bug_id>` branch behind forever, even though `ship` already
deletes the *remote* branch. Right now all four worktrees on disk have merged
PRs and zero uncommitted changes: pure cruft that `devflow clean` would reclaim
today.

## 1. `ship` step 5 — cleanup after merge

Runs after the close step and the deploy hint, whether or not you deploy:

1. `bugId` is already extracted from the PR body in step 3 →
   `getWorktreePath(repo, bugId)` (deterministic path, no lookup).
2. Worktree missing → skip silently.
3. `git status --porcelain` in it:
   - **clean** → `git worktree remove` (no `--force`), then
     `git -C <parent> branch -D fix/<bug_id>`, `git worktree prune`, delete the
     `state.worktrees` entry, print `[ship] worktree cleaned`.
   - **dirty** → leave it, print
     `kept worktree (uncommitted changes) — remove manually: git worktree remove <path>`.
4. No bug id in the PR body → skip with a message (can't map PR → worktree).

Branch deletion uses `-D`, not `-d`: squash merge means the fix commits aren't
ancestors of main. Safe only because the PR is known merged — which is the
precondition for reaching this step.

`--dry-run` prints the cleanup commands alongside the rest of the chain.

## 2. `devflow clean` — prune orphans

Scans **the disk** (`~/.cache/devflow/worktrees/*/*`), not `state.worktrees`.
Disk is the source of truth; state is metadata that can be missing.

Per worktree:

| Condition | Action |
|---|---|
| Not a git worktree (stale dir) | Remove |
| Uncommitted changes (`status --porcelain` non-empty) | **Keep**, report "dirty" |
| PR for `fix/<bug_id>` MERGED or CLOSED | Remove worktree + local branch + state entry |
| PR still OPEN | Keep, report "PR #n open" |
| No PR at all | Keep, report "no PR (worktree kept)" |

Parent repo path recovered from the worktree itself:
`git -C <worktree> rev-parse --path-format=absolute --git-common-dir`, strip
`/.git`. Not from config — still works if the repo's config entry moved.

One `gh pr list --state all --head fix/<bug>` per candidate (4 calls today, no
caching needed). Follows the house convention: **print the plan, require
`--yes`** to delete — same as merge/deploy/close. Runs `git worktree prune` in
each parent afterward.

Also runs `git branch -D` only when the PR is merged/closed (same squash-merge
reason as ship).

## 3. Job dir pruning (in `devflow clean`)

`~/.cache/devflow/autofix/<bug_id>/` and `~/.cache/devflow/watch/<owner>__<repo>__<pr>/`
accumulate logs from finished jobs forever. Same command, same plan-plus-`--yes`
pattern:

- **Autofix job**: `status !== 'running'` (or PID dead) → prunable.
  Keep if running.
- **Watch job**: same — `status !== 'running'` or PID dead → prunable.
- Dirty-worktree equivalent: a job whose status is `error` gets **kept** by
  default (logs are the debugging record), reported as `error (kept)`.
- Running jobs always kept.

Removes the whole job dir. `devflow jobs`/`devflow logs` then report nothing
for pruned jobs — expected, they're done.

Report grouped: `worktrees: N removed, M kept` / `jobs: X removed, Y kept`.

## Implementation

- `lib/clean.mjs` — `classifyWorktree({isWorktree, dirty, prState})` as a pure
  function (`'remove' | 'keep:dirty' | 'keep:pr-open' | 'keep:no-pr'`), plus
  `classifyJob({status, pid})`, and the orchestration that runs git/gh/fs.
- `removeWorktree` in `worktree.mjs` was dropped in #21 instead of gaining a
  non-force mode — `executeClean`/`cleanupWorktreeAfterShip` in `lib/clean.mjs`
  inline `git worktree remove` directly.
- `bin/devflow` — `clean` command wired into the dispatcher, `--yes`/`--dry-run`
  flags, help text.

## Verification

- Unit tests: `classifyWorktree` all five rows, `classifyJob` (running / done /
  error / dead-pid).
- `ship --dry-run` against a real merged PR shows the cleanup commands.
- `devflow clean` for real against the four merged worktrees → confirm
  `git worktree list` clean in both parents, `state.worktrees` empty, branches
  gone.
- `devflow clean` (dry-run) shows finished autofix/watch jobs prunable and
  error jobs kept.

## Out of scope

- Auto-rebase of stale worktrees on resume (separate concern)
- Dashboard UI for worktrees
- Pruning `state.overview` cache (it's overwritten on every status run anyway)
