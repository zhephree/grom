# Plan — PR Lifecycle v1.2: Timeline (RO), Gating, Batch, Linked-Issue Wording, Hardening

**Source:** `docs/brainstorms/2026-11-07-pr-close-review.md` (v1) + `2026-11-07-pr-lifecycle-v1.1-polish.md` (v1.1)
**Date:** 2026-11-07
**Owner:** devflow — PR detail parity (remaining items)
**Applies to:** All 4 forges. Read-only timeline per stakeholder. Two PRs recommended: (A) timeline, (B) gating + batch + wording + hardening.

## Goal

Close the remaining parity gaps: make close reasons visible (timeline), optionally block merges on `CHANGES_REQUESTED`, allow bulk lifecycle actions, clarify linked-issue wording, and harden the 4-forge matrix. No new persisted schema; timeline is fetch-only cache.

## Non-goals (still out)

- Reply / compose in-dashboard (read-only only)
- Convert to draft
- Auto-dismiss of `CHANGES_REQUESTED` on push

## Decisions

- **Timeline is read-only** — `GET` only, no `POST comment` from dashboard (compose stays in provider UI).
- **Gating is opt-in** — `merge.blockOnChangesRequested` defaults `false` (preserves v1 display-only). GH branch protection remains the source of truth when flag is off.
- **Batch reuses `bulk merge` patterns** — max 50, same `summary` shape, no `--all-open` CLI flag.
- **No new top-level config beyond one gating flag** (plus per-repo override) — satisfies `AGENTS.md` "surface in UI" rule.

## Architecture

### A — Read-only Timeline (item 4)

**API:** `GET /api/prs/:owner/:repo/:n/comments` (auth-gated like `/api/prs/:repo/:n`, 404 if PR not found, 200 `[]` if provider has no comments)

- GH: `gh pr view <n> --repo <repo> --json comments` → normalize to `{id, author, body, createdAt, url, _raw}`
- GL: `glab mr notes <n> --repo <repo> --output json` → same shape
- BB: `GET /2.0/repositories/:repo/pullrequests/:n/activities` filtered to `comment` activities, or `bb pr activities` if available
- FJ: `GET /api/v1/repos/:repo/issues/:n/comments` via `forgejoFetch` + `resolveForgejoBase` (fail-closed on unknown host, return 400 with `set hosts["…"]="forgejo"` hint — same as `forgejoPrClose`)

**Dashboard:** In `dashboard/index.html` `renderPR()`, below `descHtml`, collapsed `<details class="pr-timeline">` — header `Conversation · N comments`. Fetch on first expand, cache in `window._prCommentsCache[repo:pr]`. Render via existing `mdToHtml()`, no new deps. On `close/reopen/review` success, invalidate `repo:pr` cache and re-fetch if expanded. Styles in `views/pr.css`, semantic vars, `is-*` for open state.

**Errors:** Provider missing comments → `[]` not 500. Unknown host → 400 actionable. Large threads → cap at 100, show `+N more on <host>`.

### B1 — Gating `CHANGES_REQUESTED` (item 5) — opt-in

**Config:** `repos[repo].merge.blockOnChangesRequested?: boolean` + `defaults.merge.blockOnChangesRequested?: boolean` (global). Default `false`. Follow `AGENTS.md` new-key rule: update `config.example.json`, `dashboard/index.html` `cfgDefaultsHtml` + `cfgRepoDetailHtml` + `saveConfigGlobal` wiring, and `AGENTS.md` Config shape line.

**Logic:** `lib/cmd/gate.mjs#greenGate` (CLI) and `lib/server.mjs#attemptSingleMerge` (dashboard) check `pr.reviewDecision === 'CHANGES_REQUESTED'` (normalized uppercase) → when flag true, return `409 {code:'CHANGES_REQUESTED', error:'Review requests changes — resolve or use --force', reviewDecision}`. `force` still overrides (like CI/conflict).

**Dashboard:** `renderPR()` `canMerge` respects it — merge button `disabled` + hint `Blocked: changes requested — resolve or force` when gated. `openMergeModal` shows same hint. Bitbucket `Decline` path unaffected.

### B2 — Batch + List Visibility (item 6)

**List:** `prFilterState.state` currently defaults to `OPEN` only. Expose `CLOSED`/`MERGED` toggles in `syncPRFilterPanel()` (default stays `OPEN` so queue doesn't flood; user opts into `CLOSED` to see declinable set).

**Bulk close/decline:** `POST /api/prs/bulk-close` with body `{items: [{repo, pr}], comment?, deleteBranch?, closeLinkedIssue?, closeState?}` → loop `attemptPrAction({action:'close'})` max 50, returns `{ok, results, summary}` like `bulk merge`. Dashboard `bulk-bar` shows `Close`/`Decline` (label switches on `scm`) when selection contains OPEN PRs.

**CLI:** Keep parity with `merge` bulk form: `devflow pr close <repo> <pr[,pr2...]>` already supports comma-separated `extraPrs`; no `--all-open` flag.

### B3 — Linked-Issue Wording (item 3)

Modal `pr-action-modal` select `dismissed|resolved` → label `Dismiss (won't fix)` / `Resolve (fixed)` with helper `meta`:
- Scan findings: `fixed` (resolved) vs `dismissed`
- Detail bugs: `resolved` vs `dismissed`
- GH issues: `closed`
On success, render `closeResult` summary in `stream` (already returned by `attemptPrAction`) instead of raw JSON dump.

### B4 — Hardening (items 7, 8)

- **7 Verify matrix (one repo per forge):** GH close+reopen+review badge+link, GL via `glab` (note + label path), BB via `bb` (decline + comment prefix) with `bb missing → actionable toast` fallback, FJ via local instance or mocked `forgejoFetch` (close probe then `PATCH`, reviews fallback to issue comment). Record in `FIXES.md`, not `AGENTS.md`.
- **8 Branch delete:** Centralize swallow helper `deleteBranchWithWarning()` per provider (403/404/422 + 200-with-protected → `{deletedBranch:false, warning}`); ensure dashboard distinguishes `warning` (branch) from `closeWarning` (linked issue) — currently only `closeWarning` is toasted. Show branch warning as `meta` under the `stream` on success.
- Audit: ensure every `buildOverview()` call threads `{baseline, detailRepos}` (see `AGENTS.md` Overview stabilization note) — grep for bare `buildOverview(`.

## Work breakdown (tasks, in order)

1. **Timeline API** — `lib/server.mjs` `GET /api/prs/:repo/:n/comments` (4-forge fetch + normalize)
2. **Timeline UI** — `dashboard/index.html` + `views/pr.css` collapsible thread
3. **Gating flag** — `lib/config.mjs` defaults + `config.example.json` + `dashboard/index.html` config tabs + `gate.mjs`/`server.mjs` check
4. **Batch** — `lib/server.mjs` `bulk-close` + dashboard `bulk-bar` + `prFilterState.state` toggles
5. **Wording + branch-warning** — `openPrActionModal` select labels + `stream` rendering
6. **Tests & docs** — `test/scm-pr-timeline.test.mjs`, extend `test/gate.test.mjs` (new) and `test/server-pr-actions.test.mjs`; `AGENTS.md` delta
7. **Manual matrix** — 4-forge exercise, capture notes

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| BB activities pagination | Cap at 100, `+N more on bitbucket.org` link |
| FJ host unknown | Fail-closed 400 with `set hosts` hint (same as close) |
| Gating surprises users | Opt-in flag, default false, `force` still overrides |
| Batch partial failure | Return per-item results like `bulk merge`, don't throw on first 409 |

## Verification

- **Automated:** `npm test` — timeline mocks `execFile`/`fetch` per provider; gating asserts `CHANGES_REQUESTED` blocks when flag true, passes when false or `force`; batch reuses `bulk merge` test pattern (max 50).
- **Manual 4-forge matrix:** GH close+reopen+review timeline visible, GL note+label, BB decline prefix + task model if enabled, FJ close probe→PATCH and reviews fallback. Protected-branch delete shows warning but PR still closed.
- **Acceptance:** Read-only thread expands under description, gating toggle appears in Config → Defaults/Repos, bulk `Decline` shows on multi-select, linked-issue wording is human-readable.
