# devflow: PR watchers, green-gated merge, ship, autofix CLI

Brainstormed 2026-10-27. Status: design agreed, ready for the Plan agent.

## The actual problem

I open PRs and forget about them. They sit green until I happen to look, which
means the back half of the loop (merge → close → deploy) only happens when I
rediscover the PR by accident. The dashboard helps, but only while I'm staring
at it.

Everything here follows from one decision: **no always-on polling.** I'm not
working on these projects all day, I'm the only dev, and a 60s timer running
forever is the wrong shape for how I actually work — bursts of activity, then
away. The only time anything needs watching is between opening a PR and CI
finishing. Before that there's nothing to watch; after that, a nudge from
`devflow status` covers it.

So: watchers with a lifetime, spawned when a PR appears, dead when it's done.

## 1. Detached PR watchers

`devflow watch <repo> <pr>` spawns a detached process (same pattern as the
existing autofix jobs) that polls that one PR every 30s and fires a macOS
notification on CI transition.

Job files:

```
~/.cache/devflow/watch/<owner>__<repo>__<pr>/job.json   # type, repo, pr, pid, status,
                                                # startedAt, timeoutAt, lastCi,
                                                # notified[], logPath
~/.cache/devflow/watch/<owner>__<repo>__<pr>/log.txt
```

Lifecycle rules:

- Poll via `gh pr view --json state,statusCheckRollup` (single call, one PR).
- Derive CI with `deriveCi` from `lib/github.mjs` — it's currently private, so
  export it. That also lets `server.mjs` delete its duplicated copy.
- Notify on transition, not on every poll. `state.json` gains a `prCi` map
  (`"repo#12": "pass"`) so a restart never re-fires a notification.
- Exit when: PR merged or closed, timeout hits (default 60m, `--timeout` to
  change), or 4 notifications fired (flapping-PR guard).
- Consecutive `gh` failures don't kill it — keep polling, error out only after
  ~10 straight.
- `--foreground` parks a terminal on it instead of detaching.

CLI surface:

- `devflow watch <repo> <pr>` — detached by default
- `devflow jobs` — table covering autofix *and* watch jobs: type, target,
  status, age. Reads both job dirs (`lib/jobs.mjs`, `listJobs()`).
- `devflow logs <id> [--tail]` — works for both job types.

Skill change (`~/.config/opencode/skills/devflow/SKILL.md`): step 5 adds one
line — after `gh pr create`, run `devflow watch <repo> <pr>` and include it in
the handoff output. Step 7's "stop before merge" is unchanged.

Accepted gap: PRs opened by hand get no watcher. Covered by the status nudge
below. If that gap turns out to matter, an adaptive background poller can be
added later — the transition-detection code is shared either way.

## 2. Green-gated merge

`devflow merge` (CLI) and `POST /api/merge` (server) pre-flight the PR:

- Fetch PR state + checks. If `ci !== 'pass'`, refuse and list the failing
  check names instead of dumping raw gh output.
- `--force` on the CLI, `force: true` in the request body, to override.
- Merged/closed PRs get the friendly handling the server already does.

## 3. `devflow ship <repo> <pr>`

One command for the back half of the loop:

1. Green gate (refuse unless `--force`).
2. Merge with the strategy from config (`repos[repo].merge`, default squash).
3. Extract the Detail bug id from the PR body (`extractBugId` already exists)
   and close it plus its linked GitHub issues. The body of `cmdClose` moves
   into a reusable helper first — it's duplicated between CLI and server
   today.
4. Print the deploy hint if deploy is configured. **No auto-deploy.** That's
   the one step with real blast radius; `--deploy` opts in explicitly.

No bug id in the PR body → skip the close step with a message, don't fail the
chain. `--dry-run` prints every command the chain would run. `--yes` skips
prompts like the other commands.

## 4. Autofix CLI parity

The autofix job-spawning logic (~60 lines) moves out of `server.mjs` into
`lib/autofix.mjs` (`startAutofix(bugId)`, `getJob(bugId)`, `listJobs()`); the
server imports it. Then:

- `devflow autofix <bug_id>` — start, or report `alreadyRunning`
- `devflow jobs`, `devflow logs` — shared with watchers per above

When a job's PID dies the existing status logic flips it to `done`; hook a
notification there too ("autofix for bug_x finished").

## 5. Status nudge

`devflow status` gains one line: `2 PRs green, unmerged: repo#12, repo#3`.
This is the safety net for everything without a watcher. `--json` includes the
same data as `greenPRs`.

## Fold-in fixes (small, same files)

- **CORS**: `server.mjs` sets `Access-Control-Allow-Origin: *` on mutating
  endpoints (`/api/merge`, `/api/deploy`, `/api/close`, config PUT). The
  dashboard is same-origin, so CORS isn't needed at all — as-is any website I
  visit can POST to localhost and merge things on my behalf. Delete the CORS
  headers; optionally check `Origin`.
- **`getMainSha`** reads local `HEAD` instead of `origin/main`, so
  `status`'s "main X → deployed Y" is wrong whenever the checkout is behind or
  on another branch.

## Verification

- Unit tests for `checkTransitions` (pure): pending→pass fires, pass→pass
  doesn't, restart with persisted `prCi` doesn't re-fire.
- `deriveCi` export — parity test against the copy being deleted from
  `server.mjs`.
- Ship's command chain under `--dry-run`.
- Manual: real PR → watcher spawns → notification lands; `ship --dry-run`
  against a merged PR.

## Out of scope

- Worktree cleanup (shipped separately — see `2026-10-27-worktree-lifecycle.md`: `cleanupWorktreeAfterShip` + `devflow clean` in `lib/clean.mjs`; was: `removeWorktree` is still dead code)
- Adaptive background polling for hand-opened PRs (revisit only if the status
  nudge isn't enough)
- Dashboard UI for watchers (job files exist; the dashboard can read them
  later if wanted)
