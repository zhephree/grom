# devflow: resume worktrees against current main

Brainstormed 2026-10-27. Status: design agreed, ready for the Plan agent.

## The actual problem

`createWorktree` resumes an existing worktree without fetching anything — it
checks the dir is a git worktree, returns `resumed: true`, done. Come back to a
3-day-old worktree and `fix/<bug_id>` is based on stale `origin/main`: the PR
lands on old code, or conflicts at merge time. Nothing warns you.

Resume should land on current main. The dashboard's `/api/worktree` and
autofix both call `createWorktree`, so fixing it there fixes them too.

## Decision: merge, not rebase

When the branch has local commits and main moved, **merge
`origin/<primary>` into the fix branch**. No force-push ever, no history
rewriting, conflicts stay a normal push-away resolve instead of a
resolve-plus-force-push. The in-branch merge commit is invisible in the final
PR because devflow squashes by default.

## Behavior on resume

Fetch first, then classify with a pure `planSync({ahead, behind, dirty})`:

| State | Action |
|---|---|
| Not behind `origin/<primary>` | nothing |
| Behind, no local commits | `git merge --ff-only origin/<primary>` |
| Behind **and** local commits | `git merge origin/<primary>` |
| Dirty (uncommitted changes) | skip sync entirely, report |
| Conflict mid-merge | `git merge --abort`, report with manual steps |

Rules:

- Fetch uses the repo's primary branch (same main/master detection the create
  path already does). Fetch failure (offline, etc.) → resume unsynced with a
  warning, never a hard error.
- Dirty check runs before any merge — a sync never touches uncommitted work.
- Sync never runs on the **create** path (fresh branch from `origin/<primary>`,
  already current by construction).
- Every outcome prints: `resumed — already current`,
  `resumed — fast-forwarded 3 commits`, `resumed — merged origin/main`,
  `resumed — dirty, not syncing`, `resumed — fetch failed, not syncing`.
- `--dry-run` on an existing worktree reports what sync *would* do instead of
  doing it.

## Implementation

- `lib/worktree.mjs`:
  - `planSync({ahead, behind, dirty})` — pure, returns
    `'noop' | 'ff' | 'merge' | 'skip:dirty'`; tested without git.
  - resume path in `createWorktree`: fetch → `rev-list --left-right --count`
    for ahead/behind → `git status --porcelain` for dirty → act per plan.
  - merge runs with `--no-edit`; on conflict, `merge --abort` and return the
    failure as part of the result (printed by caller, not thrown).
- `bin/devflow` / `server.mjs` — no API change, they already render
  `resumed: true`; the new sync outcome rides along in the result object
  (`sync: 'ff' | 'merge' | 'noop' | 'skipped:dirty' | 'skipped:fetch'`).

## Verification

- Unit tests for `planSync`: all five rows.
- Manual: create a worktree, advance the parent repo's main with a commit,
  resume → expect fast-forward (no local commits) and merge (with a local
  commit). Dirty worktree → untouched. Conflicted merge → aborted clean.

## Out of scope

- Rebasing for linear history (explicitly rejected — force-push cost with no
  gain under squash merge)
- Auto-sync of *existing* stale worktrees without a resume (`devflow clean`
  covers their lifecycle; a `devflow sync` command only if the need shows up)
- Detecting a deleted remote branch
