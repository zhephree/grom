# devflow: autofix monitor — PR opened → auto-watch → green → ship

Brainstormed 2026-10-28. Status: design agreed, ready for the Plan agent.

## The actual problem

`devflow autofix <bug_id>` gets you a fixed bug and a PR, but the two handoffs
after that both silently require you to remember to look:

1. **The "done" notification only fires if someone reads the job.** The
   `running → done` flip lives inside `getJob()`/`listJobs()` — a side effect
   of reading status. Never run `devflow jobs`, never open the dashboard
   → the agent finishing is silent.
2. **Nobody watches the PR the agent opens.** CI runs unwatched, so even when
   you do learn the agent finished, you're back to babysitting CI yourself.

Goal: `devflow autofix bug_x` → walk away → ping when the PR opens → ping when
CI is green → `devflow ship`. Zero lookups in between.

## Design: a dumb monitor between autofix and watch

`startAutofix` spawns a second detached process alongside opencode — a
monitor that waits, looks up one PR, hands off, exits. It reuses the watcher's
job-file pattern; all real machinery (transition detection, notifications,
timeouts) stays in `runWatchLoop`.

```
autofix job starts
      │
      ▼
[monitor] waits for opencode PID to die
      ├─ notify "autofix for bug_x finished"   ← fixes gap 1: no reader needed
      ├─ gh pr list --repo <repo> --head fix/<bug_id> --state open
      │     ├─ found    → spawn watcher (devflow's existing detached path)
      │     └─ not found → notify "finished, no PR found", exit
      ▼
[watcher] existing runWatchLoop → "PR #12 green" notification
      ▼
devflow ship <repo> 12
```

### Monitor rules

- Spawned by `startAutofix` with the same detached pattern `bin/devflow` uses
  for watchers (`process.execPath`, stdio → log, `unref`).
- Polls the autofix PID (`process.kill(pid, 0)`) every 15s — cheap, local,
  no gh calls until the PID dies.
- Job file: `~/.cache/devflow/autofix/<bug_id>/monitor.json`
  (`{pid, status, startedAt, prFound, handedOff}`), log appends to the
  existing `log.txt` so `devflow logs <bug_id>` shows the whole story.
- **No timeout of its own** — it lives exactly as long as the autofix job.
  Autofix itself currently has *no* timeout (a hung agent sits `running`
  forever), so the monitor inherits that hang rather than dying first and
  leaving the job unread. Timeout for autofix jobs is a separate concern
  (out of scope below).
- PID dead + PR found → spawn the watcher via the existing detached path and
  mark `handedOff: true`. Duplicate monitors are prevented the same way
  autofix jobs are: if `monitor.json` exists with a live PID, don't spawn
  another.
- PR lookup failure (gh error) → retry a few times over ~2 min, then notify
  "finished — couldn't check for a PR" rather than exiting silently.
- Monitor crash never affects the autofix job — separate process, job.json
  untouched.

### Notification texts

- `autofix done` / `bug_x finished — checking for PR`
- `PR opened` / `repo#12 — watching CI` (only when handed off)
- `autofix done` / `bug_x finished — no PR found` (agent failed or didn't push)
- existing watcher notifications unchanged from there.

## Implementation

- `lib/autofix.mjs`:
  - extract `notify()` already there; add `spawnMonitor(bugId, repoFullName,
    pid)` — writes monitor.json, spawns `node lib/autofix.mjs --internal-monitor
    <bugId> <repo> <autofixPid>`.
  - `--internal-monitor` CLI entry at the bottom of the module (same pattern
    as `watch.mjs --internal-watch`): wait loop → PR lookup → handoff.
- Handoff spawns `bin/devflow watch <repo> <pr>` (or invokes the same
  `process.execPath` + `lib/watch.mjs --internal-watch` path `cmdWatch` uses —
  same code, no duplication).
- `lib/jobs.mjs`: surface monitor status in `devflow jobs` as a column or
  folded into the autofix row (`monitor: waiting | handed-off | dead`), so a
  stuck monitor is visible.

## Verification

- Unit tests: PR-lookup arg construction (`--head fix/<bug_id>`), monitor
  state transitions (running → handed-off / no-pr / failed-lookup), duplicate
  spawn guard.
- Manual: real autofix → kill the opencode process after the PR appears →
  expect "finished" + "PR opened — watching CI" notifications → green →
  watcher notification. Second manual run with no PR pushed → "no PR found".

## Out of scope

- Autofix timeout for hung agents (real gap, separate spec — a monitor with
  no timeout is intentional so it never outlives or predeceases its job
  confusingly)
- Monitor state in the dashboard UI
- Re-running a failed autofix automatically
