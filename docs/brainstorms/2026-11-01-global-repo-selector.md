# devflow: global repo selector

Brainstormed 2026-11-01. Status: design agreed, ready for the Plan agent.

## The actual problem

devflow watches 13 repos. the queue, pr list, stats, and next-up all show everything. useful as an overview, but noisy when i'm heads-down on one site (e.g. 504comedy). existing per-view repo checkboxes (queue filter panel, prs filter panel) are independent and don't carry across tabs — pick 504comedy in the queue, click PRs, and you're back to unfiltered. want one control that says "i'm working on this repo right now" and makes the whole app behave as if it's the only repo.

## Decision: approach 2 — url-synced global focus

Header control `All | <repo>` (default `All`) that is source of truth for repo focus across queue, prs, repos list, and config. derived state drives the existing per-view filters so we don't end up with two competing filter layers.

Why not scrappy (#1) or server-aware (#3):
- scrappy is in-memory only — not shareable, resets on refresh, and someone will want to slack a focused link ten minutes after we ship it.
- server-aware (api?repo=) is the right call at 50+ repos but we have 13. overview is 400kb and fetching all repos is cheap. no need to split the cache or fan out gh calls per-repo yet.

## Scope & non-goals

In:
- header selector in `.topbar-left` between brand and pill-addr — always visible.
- queue: filters bugs, stats cards, and next-up to selected repo.
- prs: filters list to selected repo.
- repos view: show all rows, highlight + scroll to selected.
- config: show all cards, highlight + scroll to selected (scanRoots stays visible).
- url persistence via `?repo=owner%2Fname` carried across all views. shareable, survives refresh, works with back/forward.

Out:
- no server change (`/api/overview` still returns all repos, filtering is display-only).
- no `config.json` field, no localStorage, no cli `--repo` (future if needed).
- no multi-repo focus — single select only (`All` or one repo).
- no server-side pr fetching reduction.

## Overview & data model

State:

```js
let globalRepo = null; // null = All, string = "zhephree/504comedy"
```

- `null` => today's behavior.
- `"zhephree/504comedy"` => `filterState.repos = Set(["zhephree/504comedy"])` and `prFilterState.repos = Set(["zhephree/504comedy"])`, stats/next-up computed from filtered sets, repos/config highlight.

URL: one new query param `?repo=` (singular "focus", vs legacy `?pr_repo=` per-view multi). when `globalRepo` is set we keep `?pr_repo=` in sync (write both) so old links keep working; if both present, `?repo=` wins.

Flow:

```
header <select> change
  -> setGlobalRepo(repo|null)
    -> globalRepo = repo
    -> filterState.repos = repo ? Set([repo]) : Set()
    -> prFilterState.repos = repo ? Set([repo]) : Set()
    -> replaceUrl()
    -> render() + updateChrome() + applyHighlight()
```

On load: `parseUrl()` reads `?repo=`, validates against known repos (re-validate after first `load()` if overview not ready yet; fallback to null if unknown).

On `popstate`: re-derive `globalRepo` from `location.search` before render.

Header visual: pill matching existing topbar chips — `border 1px solid #E5E7EB, border-radius 999px, JetBrains Mono 11px 600`. `All` label `All repos (13)` with count; repo options `owner/repo` with bug/pr counts. when focused, active style `#111111` bg / white text (mirrors `.nav-pill.active`).

## Key interfaces & edge cases

### Header component — `renderHeaderSelector()`

Idempotent, called from `updateChrome()` after overview loads (options stay fresh as repos appear).

```js
function renderHeaderSelector()
// builds <select id="globalRepoSelect"> in .topbar-left after .brand
// options: All + overview.repos sorted asc, selected = globalRepo
// onchange -> setGlobalRepo(value)
```

### Canonical setter — `setGlobalRepo(repo|null)`

Only writer for `globalRepo`. all paths (select, parseUrl, deep-link, checkbox escape hatch) go through it. enforces invariant: `globalRepo != null => filterState.repos and prFilterState.repos are exactly Set([globalRepo])`.

```js
function setGlobalRepo(repo) {
  globalRepo = repo;
  if (repo) {
    filterState.repos = new Set([repo]);
    prFilterState.repos = new Set([repo]);
  } else {
    filterState.repos.clear();
    prFilterState.repos.clear();
  }
  replaceUrl();
  render();
  updateChrome();
  applyHighlight(repo);
}
```

### URL plumbing — edits to existing functions

- `parseUrl()` — read `?repo=`, validate, seed derived sets.
- `buildUrl()` — if `globalRepo` set, append `repo=<encoded>` for every view (`/`, `/prs`, `/repos`, `/config`) alongside existing `prFilterStateToQuery()` params.
- `pushUrl()` / `replaceUrl()` — carry `?repo=`; keep `?pr_repo=` in sync (write same single value when focused).
- `popstate` — re-derive `globalRepo` before render.

Precedence: `?repo=` overwrites `?pr_repo=` on next replaceUrl.

### Per-view checkbox sync rule

When `globalRepo != null`, queue `#filterRepoList` and prs `#prFilterRepoList` checkboxes render **checked for globalRepo, disabled for others** + hint `Focused on 504comedy — clear header to multi-select`. clicking uncheck / "only" on another repo first calls `setGlobalRepo(null)` then applies the intended multi-select. avoids "global says foo but checkboxes say bar" drift.

### View-specific rendering

- **Queue** (`renderQueue` + `updateChrome`): `getFilteredQueue()` already respects `filterState.repos` — covered by setter sync. `updateChrome()` computes stats from filtered queue when focused: `pendingBig = filtered.length`, `acrossRepos = 1`, chips from filtered counts, footer `3 of 12 total` sublabel. `nextUpCard` uses `getFilteredQueue()[0]`; if empty => `No pending bugs in 504comedy` + "Clear focus" button.
- **PRs** (`renderPRsList`/`getFilteredPRs`): already respects `prFilterState.repos`. no query change needed.
- **Repos** (`renderReposList`): show all rows. row where `r.repo === globalRepo` gets ring `1px solid #111, bg #F9FAFB, box-shadow 0 0 0 2px rgba(17,17,17,.08), left accent 3px solid #111` + `scrollIntoView({behavior:'smooth', block:'center'})`.
- **Config** (`renderConfig`): show all cards. card `data-repo === globalRepo` gets same ring + scroll. scanRoots/raw json always visible. focused banner `Focused on zhephree/504comedy — other repos dimmed (opacity 0.55)`.

### Edge cases

- unknown `?repo=bad/repo` => fallback to All, strip param, no toast.
- overview not loaded on first parseUrl => store pendingGlobalRepo, re-validate after first load then silently setGlobalRepo.
- zero bugs/prs in focused repo => empty states with "Clear focus" -> setGlobalRepo(null).
- deep link `/repos/zhephree/foo` => implies focus: `selectedRepo=foo` and `globalRepo=foo`, header reflects it.
- deep link `/prs/zhephree/foo/123` => detail view does not clobber globalRepo — header stays as-is unless ?repo= absent.
- new repo appears (13->14) => renderHeaderSelector rebuilds options on next updateChrome.
- legacy `?pr_repo=foo,bar` without `?repo=` => don't promote to global; keep per-view only. only `?repo=` sets global.
- back/forward => popstate re-derives globalRepo so header tracks history.

## Verification

Manual harness:

1. header shows `All repos (13)` on `/` with no param — queue all bugs, prs all counts, stats = totals.
2. pick 504comedy — url `/?repo=zhephree%2F504comedy`, queue only that repo, stats + next-up reflect filtered, click PRs tab stays on 504comedy without re-filtering, `?repo=` persists to repos/config.
3. refresh on focused url — stays on 504comedy.
4. repos focused — that row highlighted + centered, others normal.
5. config focused — that card ringed + scrolled, scanRoots visible.
6. per-view filter panels: repo checkboxes disabled while focused; "Clear focus" or All restores multi-select.
7. bad `?repo=bad/repo` => falls back to All, url cleaned.
8. share link with `?repo=` => recipient sees same focus.
9. back button All -> 504comedy -> All traverses correctly.
10. no regressions: `npm test` green (dashboard-only change, but run `node --test "test/*.test.mjs"` anyway).

## Files

- primary: `dashboard/index.html` (header markup + `globalRepo` var + `setGlobalRepo` + url plumbing + per-view sync + stats/highlight tweaks).
- maybe: `lib/server.mjs` comment that `?repo=` is frontend-only (no api change).

## Order of work for plan agent

1. header markup + `globalRepo` var + `renderHeaderSelector()` + `setGlobalRepo()` — behind flag so All still default.
2. queue wiring — sync filterState.repos + updateChrome dual counts + nextUp filtered.
3. prs wiring — sync prFilterState.repos + pr filter panel disable logic.
4. url plumbing — parseUrl/buildUrl/push/replace/popstate for `?repo=` with pr_repo sync.
5. repos/config highlight + scroll.
6. empty states + bad-param fallback + polish (dim, banner copy).

