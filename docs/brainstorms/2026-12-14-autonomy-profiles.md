# autonomy profiles + fix-loop batch

**Date:** 2026-12-14
**Status:** implemented (branch `feat/autonomy-profiles`)
**Scope:** solo power user, fix loop

## Problem

The per-issue loop is automated through the middle (autofix → PR → auto-merge by risk → bug close) but manual at the ends: launching fixes one at a time, choosing per-issue whether to ship, deploying after every merge, and cleaning worktrees.

Verified in the codebase:
- `maybeAutoMergeByRisk` (`lib/tasks/handlers/merge.mjs`) already queues green PRs for merge from the overview/server/scan-daemon backfill.
- The merge handler already closes the linked bug (`autoCloseLinkedBug`).
- `cleanupWorktreeAfterShip` (`lib/clean.mjs`) is only called from `lib/cmd/ship.mjs` — the merge handler never cleans.
- Deploy never follows a merge; it is always a manual `grom deploy` / `ship --deploy`.

## Decisions

| question | answer |
|---|---|
| bigger bet | B. autonomy profiles |
| first quick wins | deploy batch, batch autofix, per-issue override, cleanup on auto-merge |
| autopilot deploy envs | per-env opt-in |
| batch concurrency | 2 per repo |
| override UI | row split button |

## Profile model

Profile is a **chain ceiling**; `autoMergeRisk` stays the "which PRs qualify" filter.

| profile | merge | close + clean | deploy |
|---|---|---|---|
| `observe` | never (explicit hold) | no | no |
| `assist` *(default)* | green + risk ≤ threshold | yes | no |
| `autopilot` | same as assist | yes | batch, when the repo is quiet |

Resolution order, highest wins: `job.autonomy` → `repos[repo].autonomy` → `defaults.autonomy` → `assist`. The default preserves today's behavior exactly (risk defaults `off`, so nothing merges until opted in).

Config keys: `defaults.autonomy`, `repos[repo].autonomy` (`observe|assist|autopilot`, validated). Per-issue override lives in `job.json` as `job.autonomy`.

## Pieces

### 1. Deploy batch

- On a successful merge under `autopilot`, `mutateState` writes `deployPending[repo] = {sha, at, merges}`.
- A sweep (task-runner settle + server tick) deploys once when no merge/autofix/deploy task is running for that repo, then clears the marker.
- `grom deploy --pending` flushes manually for CLI-only use.
- Envs are per-env opt-in: `deployByEnv[env].auto: true` (the legacy single `deploy` target opts in with `deploy.auto`), deployed in config order.
- Five merges → one deploy.

### 2. Batch autofix

- `grom autofix --next N` + "Autofix selected" in the existing bulk bar.
- Selection = queue sort order (priority, age), skipping `blocked`, already-running, and over the cap.
- Concurrency: 2 per repo (checked via `listJobs`).

### 3. Per-issue override

- Row split button: Fix (repo profile) / Fix only / Fix & ship / Fix & deploy.
- Stored as `job.autonomy`; the merge gate resolves it from the linked bug's job.

### 4. Cleanup on auto-merge

- Call `cleanupWorktreeAfterShip({repo, bugId})` in the merge handler after `autoCloseLinkedBug`.
- Skip if a running job still holds the worktree.
- Same keep rules as `ship` (dirty / open-PR worktrees are never deleted).

## Edge cases

- Review gate and failing CI beat the profile; `CHANGES_REQUESTED` is a hard stop.
- Merge failure stops the chain at the PR (existing `merge failed` pill); deploy never fires for an unmerged sha.
- Deploy failure keeps the marker, surfaces in the task bar, one attempt per quiet window (manual retry after).
- Kill switch stops the chain, not just the agent.
- Deploy batch is per repo, never cross-repo.

## Verification

- Unit: profile resolution matrix (repo × job × default), `deployPending` coalescing (3 merges → 1 deploy), batch selection (sort/caps/skips), env opt-in filtering.
- Integration: `assist` → merge closes + cleans; `autopilot` → pending → one deploy; `observe` → no merge even at risk `high`.
- CLI: `grom autofix --next 2` launches 2 and respects the per-repo cap.

## Non-goals

Autofix retry-with-context, approval inbox, multi-user sync.
