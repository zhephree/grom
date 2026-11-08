# Task Queue — Background Bulk & Long-Running Tasks

**Date:** 2026-11-08  
**Status:** brainstorm → ready for Plan  
**Approach:** 2a — File-jobs behind `lib/tasks/store.mjs` (json today, sqlite-swappable later)  
**Related:** `lib/autofix.mjs`, `lib/jobs.mjs`, `lib/server.mjs`, `dashboard/index.html`

## Problem

- Bulk merge/close (up to 50 PRs) blocks the modal — 20 merges means sitting and watching `gh pr merge` sequentially.
- Autofix / conflict-autofix / watch run detached but have no unified visible queue — you lose track while doing other stuff.
- Single merge, deploy, and scan can also be long (big PR, slow CI gate, large scan) and should be backgroundable.

Goal: optional background for all long tasks + one global queue visible everywhere.

## Scope & Non-Goals

**In v1:**
- Backgroundable: `bulk merge`, `bulk close/decline`, `single merge`, `deploy`, `scan`, `autofix`/`conflict autofix`/`watch` (unified view)
- Bulk modals get `☐ Run in background` (unchecked = current blocking, checked = 202 + task) + `Move to background` button after 2s when running in blocking mode
- Global floating bar — fixed bottom-right, not full-width, not sticky; same language as bug-detail autofix pill but global (~360px card, shadow). Collapsed shows running counts; expand shows drawer. Toasts on start/done.
- Survives reload (file jobs), cancellable mid-run (stop remaining, keep successes)
- History: bar shows last 10 done as dimmed "recent", full history on `view=tasks` (`/tasks`), prune after 7 days via `devflow clean` / `POST /api/tasks/prune`

**Out v1 (explicit):**
- No priority queue, concurrency limiter, retry/backoff, dedup, or rollback
- No sqlite yet — abstracted so it can swap later
- No new build step, no bundler

## Overview & Data Model

### File layout (XDG-aware)
```
~/.cache/devflow/tasks/<uuid>/job.json
~/.cache/devflow/tasks/<uuid>/log.txt
~/.cache/devflow/autofix/<bugId>/job.json   // existing, read via store
~/.cache/devflow/watch/<owner>__<repo>__<pr>/job.json // existing
```
One writer per `job.json` (the detached child pid). Readers poll via `store`. `atomicWriteJson` (tmp+rename) covers torn writes. No shared lock needed per-task.

### Store abstraction
```
lib/tasks/store.mjs
  createTask(type, payload) -> { id, dir, job }
  writeTask(id, patch)       // only owner pid calls, atomicWriteJson
  getTask(id) -> Task|null
  listTasks() -> Task[]       // merges tasks/* + autofix/* + watch/*, sorts by startedAt desc
  killTask(id) -> { ok, killed, pid }
```
`lib/jobs.mjs` extends to include `tasks/` so `devflow jobs --json` already shows them.

### Unified Task
```ts
type Task = {
  id: string              // uuid for bulk/deploy/merge, bugId for autofix compat
  type: 'bulk-merge'|'bulk-close'|'merge'|'deploy'|'scan'|'autofix'|'watch'
  status: 'queued'|'running'|'done'|'failed'|'cancelled'|'dead'
  repo?: string; pr?: string; bugId?: string
  progress: { total:number, done:number, succeeded:number, failed:number, current?:{repo,pr} }
  items?: Array<{repo,pr,status:'done'|'failed'|'skipped', error?:string, warning?:string}>
  pid?: number
  startedAt: string; endedAt?: string
  logPath: string
  payload?: object; result?: object
  reason?: string
}
```
`dead` = `status:running && !isAlive(pid)` (same `process.kill(pid,0)` liveness as today). `cancelled` = killed by user, remaining items marked `skipped`.

### Component flow
1. Checkbox path: `POST /api/merge/bulk {background:true}` → `store.createTask()` + `spawn(detached lib/tasks/run-bulk-merge.mjs uuid)` → `202 {taskId}`. Modal closes, bar polls `GET /api/tasks` (5s, same cadence as `refreshAutofixRunning`) and shows `0/20`.
2. Blocking path: existing `POST` loops in-request. After 2s show `[Move to background]` — click just closes modal, keeps bar visible; the fetch continues. For true background tasks the bar is already driven by file poll, so minimize is just UX.
3. Bar merges optimistic entries (`_optimisticTasks` map with 30s grace, same pattern as `_optimisticAutofix`) to avoid flicker before first poll.
4. Click expanded row → `View log` modal tails `GET /api/tasks/:id/log?bytes=200k` (reuse `getJobLog` truncation), `Kill` → `POST /api/tasks/:id/kill`.

## Key Interfaces

### Server (`lib/server.mjs`)
- `POST /api/merge/bulk` `{ merges:[{repo,pr}], strategy, force, deleteBranch, background? }` → `202 {taskId}` if background else current `{ok, results, summary}`
- `POST /api/prs/bulk-close` `{ items:[{repo,pr}], comment, deleteBranch, background? }` same
- `POST /api/merge` `{repo,pr, background?}` and `POST /api/deploy` `{repo, background?}` get same opt-in
- `GET /api/tasks` → `{tasks: Task[]}`
- `GET /api/tasks/:id` → `Task` + optional `?includeLog=1`
- `GET /api/tasks/:id/log?bytes=200000` → `{log, truncated}`
- `POST /api/tasks/:id/kill` → `{ok, killed, job}`
- `POST /api/tasks/prune` → `{removed, kept}` (7-day, uses `devflow clean` logic)
- `GET /api/autofix` kept for compat, but dashboard switches to `GET /api/tasks` as source. Auth via `isAuthenticated`/`shouldBypassAuth` like today.

### Runner workers (`lib/tasks/run-*.mjs`)
Each is a detached `node` child that:
- loads `job.json`, loops items sequentially (reuse `attemptSingleMerge` / `attemptPrAction` / `runDeployStreaming` logic)
- after each item: `store.writeTask(id,{progress:{done: n, succeeded, failed, current: next}, items:[...], log append})`
- traps SIGTERM → writes `cancelled`, marks remaining `skipped`, appends `[cancelled at ...]` to log, exits 0
- on 504 unicorn re-checks `gh pr view` like current `attemptSingleMerge` before marking failed

### Dashboard (`dashboard/index.html` + `dashboard/styles/components.css`)
- `#taskBar.task-bar` — `position:fixed; bottom:16px; right:16px; width:360px; max-width:calc(100vw - 32px);` card, semantic tokens only, `is-visible`/`is-expanded` state classes (no `style=""`, no `el.style.*`). Progress via `data-progress` attribute + CSS or class buckets.
- Collapsed: spinner + `“2 running · bulk merge 5/20”` + Expand.
- Drawer: `max-height:60vh; overflow:auto;` rows with per-task progress bar, Kill, View log, Open PR links. Recent done section (last 10, dimmed).
- Modal: add `Run in background` checkbox + `Move to background` button (appears 2s after blocking start).
- Toasts: reuse `#toast.is-visible` — start/done/failed (via `showToast`).
- Full view: `view=tasks` (`/tasks`) — page-height version of drawer with `Clear done`.

## Edge Cases & Failure Modes

- **Cancel:** SIGTERM → SIGKILL fallback, remaining items `skipped (cancelled)`, successes kept. No rollback. Bar updates optimistically, then poll confirms.
- **Per-item fail doesn't abort batch:** continues, summary `{succeeded, failed}`, retry filters to failed only (existing bulk retry UX).
- **Reload:** bar repopulates from `GET /api/tasks` on next 5s poll — no lost state.
- **Server restart / pid dead:** next `listTasks` marks `dead` (`pid-dead`), shown as `interrupted — retry` dim.
- **Multiple concurrent bulks:** allowed, each own pid/dir, stacked in bar. No ordering v1.
- **GH 504 unicorn:** per-item re-check `gh pr view` before marking failed (reuse current logic).
- **Deploy streaming:** background deploy writes chunks to `log.txt` + final `result` JSON; bar tails via log endpoint (SSE not needed v1).
- **Scan:** adapter reads `~/.cache/devflow/scan/*` into Task shape; no change to `scan/daemon.mjs`.
- **File churn:** 20 merges = ~20 writes spaced seconds apart, not high frequency. One writer per file, so no contention.
- **Auth:** all new `/api/tasks/*` under existing `Authorization: Bearer` / `devflow_token` cookie gate, loopback bypass preserved.
- **CSS:** strict — `tokens.css` raw→semantic, component files use semantic only, BEM-ish `--modifier` static vs `is-*` JS state, no inline styles.

## Verification & Handoff

**Manual:**
- Start 20 bulk merge with checkbox → modal closes instantly, bar `0/20` → nav to queue/prs/config, bar persists → cancel at 10/20 → 10 merged (nav PR count drops optimistically), 10 `cancelled` → reload → bar still running with same progress → `Move to background` from blocking run works same.

**Logs:** `GET /api/tasks/:id/log` truncates at 200KB (`…[truncated]`), `devflow jobs --json` includes `type:bulk-merge`.

**Automated:**
- `test/tasks.test.mjs` — store create/list/kill, pid-dead normalization, progress writes, cancel marks skipped.
- `test/server-tasks.test.mjs` — `POST /api/merge/bulk` with `background:true` returns 202 + taskId, `GET /api/tasks` shape, kill path.
- `test/dashboard-tasks.test.mjs` (or inline) — bar `is-visible` toggles with `status:running`, optimistic merge.
- Keep `validateConfig` unchanged; no `state.mjs` lock changes. Run `npm test` (node --test) before PR.

**Artifacts for Plan:**
- `lib/tasks/store.mjs`, `lib/tasks/run-bulk-merge.mjs`, `run-bulk-close.mjs`, `run-merge.mjs`, `run-deploy.mjs` (or shared `run.mjs` + dispatch)
- Patch `lib/jobs.mjs`, `lib/server.mjs`, `dashboard/index.html`, `dashboard/styles/components.css`, `dashboard/styles/tokens.css` (if new semantic tokens)
- Tests + docs (this file)

