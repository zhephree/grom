# scan auto-PR (default) with issue fallback

Brainstormed 2026-11-03. Status: design agreed, ready for the Plan agent.

## the actual problem

`devflow` scan today is staged-first: `runner` → `findings.json` (staged) → dashboard as `source: scan` → human clicks `promote` (GitHub/Forgejo issue) or `autofix` (creates `fix/scan-*` PR via `lib/autofix.mjs:startAutofix`). For `doc-drift` and `dead-code` that extra issue step is busywork — the fix is the diff. The user wants the default to be direct PR, with an opt-back to the current staged inbox, throttled per-repo, and without duplicate PRs (including manual PRs from another dev that already touch the same file).

The building blocks exist: `autofix.mjs:resolveBugRepo` already resolves `scan-*` ids without a remote issue, `store.mjs` dedups by `fingerprint`, `overview.mjs` auto-closes scan findings when `fix/scan-*` merges. We're wiring them automatically.

## 1. decision — approach B (idiomatic)

We considered:

* **A minimal** — boolean `autoPR` + global `maxPRsPerDay` — blunt, no confidence gate.
* **B idiomatic** (chosen) — per-category `action: pr | issue` + `minConfidence` + per-repo `limits {maxPRsPerDay, maxPRsPerTick}` + explicit `pr-open` status + per-repo daily counter + file-level manual-PR dedup.
* **C extensible** — policy rule engine — overkill for 2 categories.

B gives the default-PR you want, the escape hatch to `issue`, and the cap you asked for, without inventing a policy language. Config merges via `getScanConfig()` exactly like `schedule` does today.

## 2. config shape

Extends `~/.config/devflow/config.json`. All fields editable in dashboard (global + per-repo).

```js
scan: {
  enabled: false,
  agent: "opencode",
  model: null, // cheap model, e.g. haiku
  maxFindingsPerScan: 5, // unchanged — caps findings per runScan
  limits: { maxPRsPerDay: 3, maxPRsPerTick: 2 }, // NEW
  daemon: { intervalMinutes: 60, chunkSize: 50 },
  ignorePatterns: [],
  keepPromoted: false,
  categories: {
    "doc-drift": { enabled: true, schedule: "diff-and-full", action: "pr", minConfidence: "medium" },
    "dead-code":  { enabled: true, schedule: "full-only",      action: "pr", minConfidence: "high" }
    // future categories default: action "issue", minConfidence "medium"
    // action enum: "pr" | "issue"
    // minConfidence enum: "high" | "medium" | "low"
  }
}
```

Per-repo override `repos["owner/repo"].scan` may contain any subset: `enabled`, `keepPromoted`, `limits`, `categories[cat]` (any of `enabled/schedule/action/minConfidence`). Missing keys inherit.

### defaults + merge

* `DEFAULTS.scan.limits = {maxPRsPerDay:3, maxPRsPerTick:2}`. `DEFAULTS.scan.categories` extended with `action`/`minConfidence` defaults as above.
* `getScanConfig(repoFullName, config)` deep-merges `limits` (shallow) and `categories` (per-key deep) — `DEFAULTS ← global scan ← repos[repo].scan`. Same pattern as today.
* `validateConfig` additions:
  * `scan.limits.maxPRsPerDay: integer >=1`
  * `scan.limits.maxPRsPerTick: integer >=1`
  * `scan.categories[cat].action in pr|issue`
  * `scan.categories[cat].minConfidence in high|medium|low`
* `loadConfig` / `ensureDefaultConfig` migration: existing configs without `limits`/`action`/`minConfidence` get defaults filled. `doc-drift`/`dead-code` default `pr` with thresholds above, other cats `issue`. No forced rewrite.
* `model` stays scan-global for v1 (per plan).

## 3. storage — out of state.json

All under `~/.cache/devflow/scan/<owner__repo>/` where `owner__repo = fullName.replaceAll("/", "__")`.

**`findings.json`** — extend status enum:

`staged | pr-open | promoted | dismissed | fixed` (`pr-open` new). When auto-PR succeeds, entry gains `prNumber`, `prUrl`, `prOpenedAt`. Mirrors `promotedUrl` today.

**`history.json`** — fingerprints gain `status: "pr-open"` variant. `pr-open` suppresses restaging like `dismissed`/`fixed`.

**`pr-state.json` — NEW per-repo daily counter:**

```json
{ "date": "2026-11-03", "count": 2, "updatedAt": "2026-11-03T14:00:00Z" }
```

Date is local `YYYY-MM-DD` (not UTC) at write time, per-repo (so one noisy repo doesn't starve another). Reset when `date !== today`. Written via `tmp` + `renameSync` under same `scan.lock` (stale 2s, retry 3×100ms) as `store.mjs`.

`daemon.json` unchanged (cursor only).

### fingerprint & dedup

* `computeFingerprint(category, file, evidence)` unchanged — `doc-drift` strips `:\d+`, collapses whitespace, lowercases, caps at 200 chars, so line shifts don't dup.

Three-layer dedup before calling `startAutofix`:

1. **Fingerprint exact:** `history.fingerprints[fp].status in pr-open|fixed|dismissed` → skip. If `existingByFp` in findings already has `pr-open` with same `fp` → skip.
2. **Devflow inflight:** any `findings.json` entry `status===pr-open` with same `fingerprint` → skip (covers daemon restart window).
3. **Manual PR file overlap (new, cheap):** After staging, before picking candidates, call `getScmProvider(scm).listPRs(repo)` (same as `overview.mjs`). Ignore PRs where `headRefName` starts with `fix/scan-` (our own). For each remaining open PR, fetch changed files:
   * GitHub: `gh pr view <n> --repo <repo> --json files` or `GET /repos/<repo>/pulls/<n>/files` via `execFile` pattern from `promote.mjs`. Cap 20 files/PR, 5 PRs max per tick.
   * Forgejo: `GET /api/v1/repos/<repo>/pulls/<n>/files` (fail-open if API errors — don't block).
   Then if `finding.file` is in any manual PR's file list → mark finding `skippedDueToManualPR: prNumber, reason: manual-pr-overlap`, leave `staged`. User sees `Staged (skipped — #123 touches same file)` and can force-PR via dashboard button. File-level is conservative — false positive just leaves it staged for human. Once manual PR merges, evidence disappears and next scan won't re-stage.

## 4. modules & flow

**`lib/config.mjs`** — DEFAULTS, validation, merge, migration.

**`lib/scan/store.mjs`** — add `getPrStatePath`, `readPrState`, `writePrState`, `bumpPrCount(repo, n)`, `canOpenPr(repo, n)` + `updateFindingStatus` handling `pr-open`. Extend `stageFindings` no-op. Export `isFingerprintBlocked`.

**`lib/scan/daemon.mjs` — `tick()` extension:**

```js
// after stageFindings(repo, findings)
const stagedForPr = staged.filter(f => action===pr && confidenceGte(f.confidence, minConfidence));
const sorted = sortByConfidenceHighFirst(stagedForPr);
const remainingDay = maxPRsPerDay - todayCount;
const remainingTick = Math.min(maxPRsPerTick, remainingDay);
const {open, skipped} = await maybeAutoPR(repo, sorted.slice(0, remainingTick), {scm, todayCount});
```

`maybeAutoPR` does layers 1-3, then for each candidate:
`await startAutofix(finding.id)` → `updateFindingStatus(pr-open, {prNumber, prUrl, prOpenedAt})` → `bumpPrCount`. Sequential, not parallel. Agent failure/timeout → finding stays `staged`, count not bumped, logged to `scan.log`.

**`lib/overview.mjs`** — extend auto-close:
* `pr-open` + `openPR head===fix/<id> && state===MERGED` → `updateFindingStatus(fixed, {fixedAt, fixedByPR})` and history `fixed` (already does for staged/promoted — extend to pr-open).
* `pr-open` + PR `CLOSED` without merge → move back to `staged` with `closedWithoutMergeAt`, `lastManualClosePr`. Don't auto-dismiss — lets human decide; next scan will re-stage if evidence still present.

**`lib/autofix.mjs`** — no change (already handles `scan-*` via `resolveBugRepo`).

**`lib/scan/runner.mjs`** — unchanged.

**Dashboard `dashboard/index.html`:**

*Global — `Config → Scanning` (`cfgScanningHtml`)*
- After `max per tick` input, add `Max PRs/day` (default 3) + `Max PRs/tick` (default 2) numbers, help text `per-repo counters in scan/<repo>/pr-state.json, local date`.
- Categories table expand from 3 to 5 cols: `Category | Enabled | Schedule | Action | Min confidence`
  - Action select: `pr` / `issue`. Defaults as above.
  - Min confidence select: `high` / `medium` / `low`.

*Per-repo — `Config → Repos → owner/repo` (`cfgRepoDetailHtml`)*
- In `Scan override for this repo` `F9FAFB` card, add:
  - `Scan enabled` + `Keep promoted` (existing, keep `inherit (global ...)` first option)
  - `Limits override` row: two `type=number` inputs with `placeholder="inherit (global 3)"`. Empty = inherit (don't write `repos[repo].scan.limits`).
  - Per-category overrides table — same 5 cols as global, but every select's first option is `inherit (global X)` (e.g. `inherit (global pr)`). Empty/inherit = don't write `repos[repo].scan.categories[cat]` entry; any non-inherit writes that category's override object. This matches `getScanConfig` deep-merge.
  - Help: `Inherit uses global Scanning settings. Use this to e.g. set dead-code → issue for a noisy repo, or lower maxPRs/day to 1.`

*Wiring*
- `renderConfigSection` hydrates new controls from `configData.scan` and `configData.repos[repo].scan`.
- `wireConfigSection` adds `input`/`change` listeners → `markConfigDirty()`.
- `saveConfigGlobal` builds `payload.scan.limits` + `payload.scan.categories[k] = {enabled, schedule, action, minConfidence}` (global) and `base[repo].scan = {enabled?, keepPromoted?, limits?, categories}` (per-repo, only non-inherit keys, delete empty `scan`). Reuses existing `PUT /api/config` → `validateConfig` errors in `configErrors` banner.

**`lib/server.mjs`** — `/api/config` PUT already validates via `validateConfig`; no new routes except optional `POST /api/scan/:repo/:findingId/force-pr` for manual override of file-overlap skip (v1: can reuse existing `POST /api/autofix` with `scan-*` id — just surface the button).

## 5. verification

*Unit — `test/scan.test.mjs` extensions:*
- `getScanConfig` merge: global `action:pr` overridden by per-repo `issue`, defaults filled, limits inherit.
- `validateConfig` rejects bad `action`/`minConfidence`/`limits`.
- Fingerprint still normalizes doc-drift line numbers.
- `bumpPrCount` atomic: two concurrent bumps both persist, date rollover resets, per-repo isolation.
- `maybeAutoPR` filters: `medium` doc-drift passes, `medium` dead-code blocked (needs high), `low` blocked, cap enforcement, fingerprint blocked skipped, manual file overlap skipped (stub listPRs + prFiles).

*Integration (stub agent, no LLM):*
- `devflow scan --dry-run --repo X --category doc-drift` staged, second run same fingerprint no dupe.
- Daemon tick with `action:pr`, stub spawn returning `{"findings":[...high...]}` and stub `startAutofix` → `findings.json` transitions to `pr-open`, `pr-state.json` increments, second tick same fp no second PR.
- Manual PR overlap: stub `listPRs` returns PR touching same file → remains `staged` with `skippedDueToManualPR`.
- `maxPRsPerDay=1`: stage 2, only 1 auto-PRs, next day (mock date) second opens.
- `action:issue` repo: staging does not call `startAutofix`, remains `staged`.

*Manual POC:*
- Create repo with stale README, run `devflow scan daemon --foreground` 2 ticks → `fix/scan-doc-drift-*` PR opened → merge → next overview marks `fixed` and history suppresses.
- Open manual PR touching same dead file, scan with dead-code on same file → auto-PR skipped.

## 6. edge cases

* Agent failure/timeout (180s) → job `failed`, finding stays `staged`, count not bumped, `scan.log`.
* `gh` missing/auth fails → tick logs, backoff 2× interval.
* Daily cap hit → remaining stay `staged`, log `pr cap hit`.
* Concurrent ticks (daemon + CLI) → `scan.lock` serializes.
* Branch collision `fix/scan-*` exists → `createWorktree` resume, force-push.
* Token budget truncation → `truncateFiles` caps.
* Manual PR API fails/rate-limited → fail-open, skip file-overlap check that tick.

## 7. out of scope for v1

* Evidence-level diff vs manual PR diff (file-level only)
* Cross-repo global daily cap
* Auto-merge / auto-close linked issues after PR merge
* Per-finding CLI `force-pr` beyond dashboard button
* Token-aware chunk tuning
* `local` as primary bug source (`lib/bugs/local.mjs`)

## 8. order of work

1. `lib/config.mjs` — defaults, validate, merge, migration
2. `lib/scan/store.mjs` — pr-state.json + pr-open status + daily counter
3. `lib/scan/daemon.mjs` — maybeAutoPR + manual file-overlap helper
4. `lib/overview.mjs` — pr-open → fixed/staged transitions
5. `dashboard/index.html` + `lib/server.mjs` — global + per-repo UI, save path, force-pr button
6. tests + docs/brainstorm update + `lib/state.mjs` / `AGENTS.md` notes if needed

## 9. handoff

* Create `lib/scan/pr-state` helpers (or extend `store.mjs`), extend `daemon.mjs`, `overview.mjs`, `config.mjs`, `dashboard/index.html`
* Add `test/scan.test.mjs` cases for limits, action/minConfidence, overlap, caps
* Extend dashboard config save path for both global and per-repo scan fields
