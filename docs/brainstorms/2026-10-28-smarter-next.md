# devflow: smarter `next` — skip work already in flight

Brainstormed 2026-10-28. Status: design agreed, ready for the Plan agent.

## The actual problem

`cmdNext` sorts pending bugs and returns the top one. It has no memory of
anything you've already started: a bug with an open PR, an existing worktree,
or a running autofix comes up as "Next" exactly like a fresh one. Double-fixing
is now a real possibility — autofix can be working on a bug in the background
while `next` tells you to start it.

## Signals (all exist already, none are read by `next`)

1. **Open PR** referencing the bug — `openPRs[].detailBugId` from `ghPrList`
   (body scan), PR state OPEN.
2. **Worktree on disk** — `~/.cache/devflow/worktrees/<repo>/<bug_id>/`,
   presence of `.git` (a stale dir without `.git` doesn't count; disk is the
   source of truth, `state.worktrees` is not consulted).
3. **Running autofix** — `~/.cache/devflow/autofix/<bug_id>/job.json` with
   live PID (reuse `lib/jobs.mjs`).
4. **Merged PR** referencing the bug, bug still pending — not "in flight",
   it's *done awaiting close*. Must also be skipped from the fix queue,
   otherwise `next` suggests re-fixing a bug whose PR already merged.

## Behavior

`cmdNext` reuses `buildOverview(matchedWithPath, config,
{skipDeployProbe: true})` for pending bugs + open PRs (already parallel,
already computes `detailBugId`), then adds the disk scan and job scan.

Partition the sorted queue into **actionable** vs **skipped**:

- `next` returns the first actionable bug.
- Skipped bugs print one line each with reason:
  `skipped: bug_x — PR #12 open`, `skipped: bug_y — worktree exists`,
  `skipped: bug_z — autofix running`, `skipped: bug_w — PR #15 merged
  (run: devflow ship zhephree/repo 15)`.
- No actionable bugs but some in flight → `Nothing actionable — N bugs in
  flight.` (instead of "No pending bugs").
- `--json`: existing fields (`repo`, `path`, `bug`, `issueId`, `issueUrl`,
  `bugUrl`, `hint`) unchanged for the skill; add `skipped: [{id, repo,
  reason, pr?}]`.
  If everything is skipped, `bug: null` + `skipped` populated.

`devflow bugs` gets the same signals as a suffix on each line —
`[in flight: PR #12]`, `[worktree]`, `[autofix]`, `[merged PR #15]` — so the
full list stays useful without a second command.

PR-signal failure (gh down) degrades to "no PR info" rather than erroring;
worktree/autofix signals are local and can't fail that way.

## Implementation

- New `lib/inflight.mjs`:
  - `collectSignals({openPRs, worktreeBase, autofixBase})` — reads disk +
    jobs, returns `{prOpen: Map<bugId, pr>, prMerged: Map<bugId, pr>,
    worktrees: Set<bugId>, autofix: Set<bugId>}`. Dir reads take bases as
    params for testability.
  - `partitionQueue(bugs, signals)` — pure: returns `{actionable, skipped}`
    with reasons. Never mutates input order (already sorted).
- `bin/devflow` — `cmdNext` and `cmdBugs` call the above; `cmdNext` switches
  from its hand-rolled per-repo loop to `buildOverview` (drops ~15 lines,
  gains parallel fetch).

## Verification

- Unit tests for `partitionQueue`: each reason, merged-PR skip, empty-signal
  passthrough (queue unchanged), all-skipped → actionable empty.
- Unit tests for `collectSignals` against temp dirs: stale worktree dir
  ignored, dead-PID autofix ignored, live PID counted.
- Manual: `devflow next` with one of your four merged-PR bugs still pending →
  expect the merged-PR skip line pointing at `ship`.

## Out of scope

- Changing what the skill does with `next` output (its parse stays valid;
  the skill only ever acts on `bug`)
- Marking in-flight bugs in the dashboard queue (same data, separate UI call)
- Auto-skipping based on age or assignee (no such data in Detail yet)
