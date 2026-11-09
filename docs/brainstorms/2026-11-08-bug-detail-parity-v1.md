# Plan — Bug Detail Parity v1: Close (split), Bulk, Reopen, Conversation

**Source:** gap audit of `dashboard/index.html:renderBug()` vs `renderPR()` + `lib/close.mjs` + `lib/bugs/*`
**Date:** 2026-11-08
**Owner:** devflow — bug detail parity
**Status:** spec — not yet implemented
**Applies to:** all 4 bug sources (detail, github, forgejo, scan) and all 4 SCM hosts for branch delete.

## Goal

Bring bug detail to PR-detail parity for lifecycle actions. One always-enabled split Close button (GitHub-style primary `Resolved` + dropdown `Dismissed`), bulk Close/Dismiss + Reopen on the queue, reopen of closed bugs, and a read-only Conversation timeline. No deploy gate, no inline merge — link to PR is enough.

## Non-goals (still out)

- Inline `Merge linked PR` on bug detail
- Deploy gate before close (PR step 3 has it, bugs stay always-enabled)
- Compose/reply in timeline (read-only)
- File diff preview for `bug.filePath`
- Priority / label editing

## Decisions

- **Split button is GitHub-style:** primary is last-used `closeState` (`resolved` vs `dismissed`, persisted `localStorage devflow:bugCloseState`), arrow opens dropdown. Never does a close without a modal — reason/comment chance required.
- **Reuse PR patterns wholesale:** same `modalBox` + `stream modal-output` + `ansiToHtml` + `trackBackgroundTask()` + `_optimisticTasks` 30s grace + `pruneBugFromOverview()` + `taskBar` `202 {taskId}` background. No new UI language.
- **Single close stays `POST /api/close`** (existing). Bulk adds `POST /api/bugs/bulk-close` / `bulk-reopen` mirroring `POST /api/prs/bulk-close` / `bulk-merge` (max 50, `summary` shape, `202` background).
- **Reopen is a new `reopenBugAndIssues()`** in `lib/close.mjs` alongside `closeBugAndIssues()`. Detail fallback probes `detail bugs reopen` then `detail bugs update --state open` for older CLIs.
- **Timeline is read-only, lazy, capped at 100** like PR timeline, cached in `window._bugCommentsCache[bugId]`, invalidated on close/reopen.

## Architecture

### A — Split Close button + modal (full parity)

**Dashboard:** in `renderBug()` toolbar, replace `scanFixedBtn` / `bugWorktreeBtn + mf-btn` cluster with:

```html
<div class="btn-group btn-group--split" id="bugCloseGroup">
  <button class="btn primary" id="bugClosePrimary">Close · Resolved</button>
  <button class="btn primary btn--split-arrow" id="bugCloseArrow" aria-haspopup="menu" aria-expanded="false">▾</button>
  <div class="dropdown is-hidden" id="bugCloseMenu" role="menu">
    <button role="menuitem" data-state="resolved">✓ Resolved — fixed</button>
    <button role="menuitem" data-state="dismissed">⊘ Dismissed — won't fix</button>
  </div>
</div>
<button class="btn btn--mini" id="bugWorktreeBtn">Create worktree</button>
<!-- scan keeps Promote outside the split -->
```

- CSS in `dashboard/styles/components.css` (`btn-group`, `btn--split-arrow`, `dropdown is-open`) + `views/bug.css` sizing. No `style=""`, semantic vars only, BEM-ish `--modifier` / `is-*`. Keyboard: `Esc` closes, click-outside closes, `ArrowDown` navigates.
- Click primary → `openBugCloseModal(bugId, repo, state=lastUsed)`. Click dropdown item → same modal with that `state` preselected. Persist choice to `localStorage`.

**Modal `openBugCloseModal(bugId, repo, defaultState)`** mirrors `openPrActionModal(..., 'close')`:

- Header: `Close <bugId>?`
- Radio: `Resolved (fixed)` vs `Dismissed (won't fix)` — labels provider-aware: `scan → Fixed/Dismissed`, `detail → Resolved/Dismissed`, `github/forgejo → Closed` (still uses `resolved` underneath, helper text clarifies)
- Input `#bugCloseReason` placeholder `reason (posted as comment before close, optional)`
- Checkbox `#bugCloseDeleteBranch` — enabled only if `linkedPR && OPEN` (label `Delete branch fix/<id> after close`)
- Checkbox `#bugCloseBg` — `Run in background` (auto-checked when `total>5` in bulk)
- Meta: `Scan → fixed/dismissed · Detail → resolved/dismissed + linked gh closes · GitHub/Forgejo → close issue`

Action:
- Single: `POST /api/close {bugId, closeState, repo, comment: reason||null, deleteBranch, background}`
- On 200: `pruneBugFromOverview(bugId)`, invalidate `window._bugCommentsCache[bugId]`, render `closeResultSummaryHtml()` in `stream` (show `alreadyClosed` green, `warning` for branch), `showToast()`, 450ms → `view='queue'; pushUrl(); render(); load()`
- On `202 {taskId}`: `document.getElementById('modal').classList.remove('open'); trackBackgroundTask(taskId,'bug-close', 'Closing '+bugId)` → `taskBar`

**Server:** extend `POST /api/close` to accept `{comment, deleteBranch}` and thread through to `closeBugAndIssues(bugId, closeState, {repo, comment, deleteBranch})`. Inside `closeBugAndIssues`:
- After closing the bug, if `comment` then post comment first: `detail bugs comment <id> --body`, `gh issue comment <n> --repo <repo> --body`, `forgejo POST /issues/{n}/comments`.
- If `deleteBranch` and `linkedPR.branch` exists, `gh api DELETE /repos/{repo}/git/refs/heads/{branch}` swallow 403/404/422 like PR `swallowBranchDeleteError` → return `{warning}` not failure.
- Already-closed stays success: `{alreadyClosed:true}` not 500.

### B — Bulk on the bug queue

**UI:** above `tableHead` when `view==='queue'`, mirror PR `bulk-bar`:

```html
<div class="bulk-bar" id="bugBulkBar">
  <label><input type="checkbox" id="bugBulkSelectAll"> Select all · N filtered · X/Y selected</label>
  <div class="bulk-actions">
    <span class="bulk-count">X selected</span>
    <button class="btn btn--bulk-clear" id="bugBulkClear">Clear</button>
    <button class="btn primary" id="bugBulkClose">Close selected →</button>
    <button class="btn" id="bugBulkReopen">Reopen selected</button>
  </div>
</div>
```

- Selection: `Set<bugId>` global `bulkSelectedBugs`, not `repo:pr`. Checkbox col (16px, `bulk-check`) in queue rows. `getFilteredQueue()` (existing filterState: prio/security/repo/search/sort) drives `Select all` scope, `some` → `indeterminate`. Pruned on `load()` when bugs disappear. `renderQueue()` is auto-refresh safe (preserves `filterSearch` focus + `window.scrollY` like PR list).
- Button `Close selected` → `openBulkBugModal(items, 'close')` — same modal as single but with `items.length` header, radio for `resolved|dismissed`, reason, deleteBranch (applied per item if `linkedPR` exists), background. `Reopen selected` → `openBulkBugModal(items, 'reopen')` — no state radio, just reason + background.

**API:**

- `POST /api/bugs/bulk-close` — body `{items:[{bugId,repo}], closeState:'resolved'|'dismissed', comment, deleteBranch, background}` max 50. Handler fans `closeBugAndIssues` per item, collects `results:[{ok,bugId,repo,alreadyClosed,warning,error,code}]`, `summary:{total,succeeded,failed}`. If `background` → `createTask('bulk-bug-close',{items})` → `spawnTaskRunner` → `202`.
- `POST /api/bugs/bulk-reopen` — body `{items:[{bugId,repo}], comment, background}` same shape. Fans `reopenBugAndIssues`.

Both mirror `POST /api/prs/bulk-close` contract so bulk modals can share rendering.

### C — Reopen single + bulk

**lib/close.mjs:** new `export async function reopenBugAndIssues(bugId, opts={repo, comment})`

- `scan`: `updateFindingStatus(repo, bugId, 'open')` — finding reappears (category filter still applies).
- `github`: `gh issue reopen <num> --repo <repo>` (try `gh issue reopen`, fallback `gh issue edit --state open`).
- `forgejo`: `PATCH /api/v1/repos/{repo}/issues/{n} {state:'open'}`.
- `detail`: try `detail bugs reopen <id>`, on `unknown command` fallback `detail bugs update <id> --state open`, on both fail return `{code:'UNSUPPORTED', error:'detail CLI too old — update detail'}` 400.
- If `opts.comment`, post comment before reopen (same posting as close).
- No `prune` — success path triggers `load()`; bug reappears on next `buildLiveOverview` because `detailBugsList` / `gh issue list --state open` re-emits it.

**UI:**

- Data: `GET /api/bugs/:id` already returns `status` via `detailBugShow` (`open|resolved|dismissed`); ensure `renderBug()` branches: if `bug.status && bug.status!=='open' && bug.status!=='pending'` show rail `lifecycle-card is-closed` with `Reopen` button (mirrors PR `CLOSED → Reopen`), otherwise no reopen.
- Modal `openBugReopenModal(bugId, repo)` — header `Reopen <bugId>?`, input `reason`, checkbox `Run in background`, calls `POST /api/bugs/:id/reopen` (single) or bulk path above. On success toast + `load()` + `renderBug()` (now shows open state + Close split reappears).

### D — Conversation timeline (read-only)

**API:** `GET /api/bugs/:id/comments?repo=<repo>` — auth-gated, 400 on unknown host, 200 `[]` if none.

- Dispatch via `getBugSourceForRepo(repo, config).sourceName` or `inferSourceFromBugId`:
  - `detail`: `detail bugs comments list <id> --format json` (probe `detail bugs show <id> --with-comments` fallback). Normalize to `{id, author, body, createdAt, url, _raw}`.
  - `github`: `gh issue view <n> --repo <repo> --json comments` → `{author: c.author.login, body, createdAt, url}`.
  - `forgejo`: `GET /api/v1/repos/{repo}/issues/{n}/comments` via `resolveForgejoBase` + `authHeaders`.
  - `scan`: `[]` + `note:"scan findings have no conversation"`.
- Cap 100, `more` + `moreLink` to provider (like PR), `note` on empty or `scan`.

**Dashboard:** in `renderBug()` below `Description` card, before `Worktree` card, mirror PR `prTimeline`:

```html
<details class="bug-timeline" id="bugTimeline">
  <summary class="bug-timeline-head">
    <span class="filter-label">Conversation</span>
    <span class="meta" id="bugTimelineCount">expand to load</span>
    <span class="meta">read-only · no compose here</span>
  </summary>
  <div class="bug-timeline-body" id="bugTimelineBody"><span class="spinner"></span> Loading conversation…</div>
</details>
```

- Fetch on first `toggle` if `!dataset.loaded`, cache `window._bugCommentsCache[bugId]`. Render via existing `mdToHtml()` (no new deps). On `close/reopen` success invalidate cache and re-fetch if expanded. Styles in `views/bug.css`, semantic vars, `is-open` state.
- Errors: `PROVIDER_MISSING` → `scan` note, `UNKNOWN_HOST` → 400 actionable `set hosts["…"]="forgejo"`.

## Data & cache notes

- `overview.json` `baseline.detailMode` still guards stabilization (like `lib/state.mjs` `saveOverview`). Bulk prunes call `pruneClosedBugFromCache` per succeeded item inside task runner (same as single close) — bulk `done` writes overview once at end to avoid 50× `saveOverview` thrash.
- Background tasks: reuse `lib/tasks/store.mjs` `createTask` / `spawnTaskRunner` / `GET /api/tasks` polling (5s). Types: `bulk-bug-close`, `bulk-bug-reopen`, `bug-close`, `bug-reopen`. `taskBar` already distinguishes `taskTypeLabel` — add entries for those 4.
- No new persisted schema beyond `localStorage devflow:bugCloseState`.

## UI constraints

- Vanilla HTML, no build, `node ./bin/devflow`. CSS via classes only — zero `style=""` / `el.style.*`. Tokens in `tokens.css` (raw hex → semantic alias), `views/bug.css` last, BEM `--modifier` / `is-*`.
- Reuse `modalBox` wide? Keep standard `modal-box` unless timeline needs `modal-box--wide` (close modal stays standard).
- Accessibility: split button `aria-haspopup`, `aria-expanded`, `role="menu"` / `menuitem`, `Esc` + click-outside, focus trap in modal (reuse `openPrActionModal` handlers).

## Verification

**Manual matrix (one repo per source):**
- `scan-xxx` in `owner/repo` with no linked PR: Close → `Fixed` prunes instantly, Conversation shows `scan findings have no conversation`. Reopen finding → reappears.
- `bug_...` (detail) with `linkedIssues: [{issueId:'#42'}]` + `linkedPR #42 OPEN`: Close `Resolved` + reason `dup` + deleteBranch → detail closed + `gh issue close #42` + comment posted + branch deleted. Verify `alreadyClosed` remains green on second close. Reopen → detail + issue reopen.
- `gh-123` (github): Close → `gh issue close`, Conversation loads `gh` comments. `UNKNOWN_HOST` on forgejo host without `hosts` → actionable 400.
- Queue bulk: filter to `P1`, select 3, bulk `Dismiss` with background → `taskBar` `1 running · Bulk close 1/3`, navigate to `/tasks` shows progress, done toast `2 succeeded · 1 failed of 3` with per-item errors. Always-enabled: bulk buttons stay enabled even when `deployConfigured===false`.

**Automated:**
- Extend `test/close.test.mjs` (or new `test/bug-close-reopen.test.mjs`) — mock `execFile` for `detail`/`gh`/`forgejo` close+reopen idempotent, alreadyClosed branch, comment posting, deleteBranch swallow, inferSourceFromBugId, scan path.
- New `test/server-bug-comments.test.mjs` — `GET /api/bugs/:id/comments` caps, unknown host 400, scan empty, caching.
- New `test/server-bug-bulk.test.mjs` — bulk caps at 50, summary shape, background `202` + task runner, per-item `alreadyClosed`.

**Docs:**
- Update `AGENTS.md` Config section if adding `hosts` hint reuse (none new here). Update `config.example.json` only if adding reopen comment behavior (no new keys).
- Write `FIXES.md` one-liners per bug fixed, not standing rules.

## Work breakdown (tasks, in order)

1. **Reopen core** — `lib/bugs/detail.mjs` + `github.mjs` + `forgejo.mjs` `reopen` + `lib/close.mjs:reopenBugAndIssues` + `prune` inverse tests
2. **Comments API** — `lib/bugs/base.mjs:listComments` + `lib/server.mjs GET /api/bugs/:id/comments` (4 sources, cap, error mapping)
3. **Close split + modal** — `dashboard/index.html:renderBug` toolbar split button + `openBugCloseModal` + `POST /api/close` extension (`comment, deleteBranch`) + `views/bug.css`
4. **Queue bulk** — `renderQueue` bulk-bar + `POST /api/bugs/bulk-close` + `bulk-reopen` + `taskBar` types + `load()` preservation
5. **Timeline UI** — `renderBug` `<details class="bug-timeline">` + `views/bug.css` + cache/invalidation wiring
6. **Reopen UI** — `lifecycle-card` when `status !== open` + `openBugReopenModal` + bulk reopen bar
7. **Tests & docs** — test files above + `docs/brainstorms` final spec + `example_pr.txt` body
8. **Manual matrix** — 4-source exercise, capture notes in `FIXES.md`

## Risks & mitigations

- **`detail bugs reopen` doesn't exist on older CLI** → probe + fallback `update --state open`, surface actionable `detail CLI too old` instead of 500; dashboard shows toast with upgrade hint.
- **Forged `repo` hint missing** → `resolveBugAndRepo` full scan still works but slow; dashboard always sends `repo` to hit fast path.
- **Bulk thundering herd** → task runner loops sequentially (like `bulk-merge`), not `Promise.all`, so `gh` rate limits + `pruneClosedBugFromCache` doesn't thrash; cap at 50.
- **Conversation large threads** → cap 100 + `more` link, same as PR timeline; no pagination in v1.
- **Stale overview after reopen** → don't manually re-insert; rely on next `load()` live rebuild (detail `pending` list re-emits). Bulk-reopen tasks also `load()` on done.

