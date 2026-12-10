# GROM-GR-111 — Refresh: surgical updates, no needless banner

Date: 2026-12-10
Status: **B implemented** (2026-12-10, branch `grom-111-refresh-surgical`) — C stays deferred
Related: GH #113 stale banner, GROM-g-91 patch slice 1, refresh-ring, overview-store load()

## 1. Problem (what hurts now)

- Global 60s `load({isAuto:true})` swaps `S.overview` (chrome counts live) but never re-renders. It tries `patchQueueRows` / `patchPrRows` (status/priority only), else raises `maybeShowStaleBanner()` — "New version of this page available".
- PR detail has its own 5s/10s/30s live polls (autofix, checks, CI) *plus* global 60s poll.
- Merge flow: hold-confirm -> `markPrMergePending(repo:pr, 10m TTL)` + background task + CI poll + global poll all race. Global sees `OPEN -> MERGED` first, banners, then 2s later rail catches up (`renderPR`) and banner looks stupid. User must click Refresh for what auto-refresh already knew.
- All refreshes are full `render()` — loses scroll, focus, drag-select anchor, modal context. No enter/exit animation. `flashFresh(row)` / `.is-fresh` exists but only for status-only patches.

Goal (user): banner never pops needlessly; auto-refresh never loses your place while working in dashboard.

Non-goals for v1 (explicit):
- No `lib/refresh.mjs` shared TTL, no CLI `--cached/--fresh`, no `fetchedAt/stale` JSON changes. Dashboard-only.
- No websocket/SSE. Keep 60s poll + detail fast polls.
- No change to manual Refresh button + `r` shortcut + stale Dismiss semantics.

## 2. Decisions (from brainstorm Q&A 2026-12-10)

1. Scope v1 = Dashboard surgical only.
2. Merge conflict rule = Suppress banner on active ops. While merge/deploy/autofix task or PR live-poll active on viewed subject, never show banner — global poll silently patches + adopts sig.
3. Animation = Slide-in + purple ring. New rows slide/fade in, updates get purple ring flash (~1-2s, same violet as refresh ring token), `prefers-reduced-motion` -> instant. Structural reorder anim TBD in plan.

## 3. Approaches considered

### A — Minimal / Scrappy: suppress + widen patch (Low)
- Add `isActiveOp()` guard in `maybeShowStaleBanner()`: `isPrMergePending` / `isAutoMergeQueued` / taskBar running for repo/PR, or detail fast-poll ran <15s ago -> skip banner, `noteRendered()`.
- Extend patch fns to handle single add (with `is-enter`), drop remove silently.
- Pros: 1-2 files, fast. Cons: still racy, rail still full re-renders, reorder still banners, TTL-guess suppression.
- Verdict: rejected as v1 (too thin), but guard logic reused in B.

### B — Idiomatic / Standard: diff-and-patch coordinator (Medium) — SELECTED FOR BUILD
- `load({isAuto})` computes `diffOverview(prev, live)` per view: `{added, removed, updated, moved}` from existing `staleViewSig` / `staleHotSig` IDs.
- Per-view `applyPatch(diff)`:
  - queue / prs: insert with `.is-enter` (slide+fade), update with `flashFresh` (purple ring, refresh token), remove with fold-out (max-height collapse). Never touch selection, action cells, focus.
  - pr detail rail: patch status pills/checks/mergeable in place, no `renderPR()`.
  - repo / repos / bug: same pattern, fallback to banner if unpatchable.
- New `refresh-coordinator` (logic in `overview-store.js` + `stale-banner.js`): global tick pauses banner while (a) modal open, (b) `prMergePending`/task active on viewed subject, (c) detail fast poll <15s old. Data still swaps, sig auto-adopts.
- Banner becomes last resort: filter change, ghost PR/bug (route to list + toast), load-fail recovery, unpatchable reorder.
- Pros: kills merge-cycling false positive, slick without jank, reuses patch/flash/hot-sig infra, respects reduced-motion + no-layout-shift + tokens + BEM rules.
- Cons: touches 4-5 JS + 2 CSS files; must define "updated" strictly via hot fields so CI flap doesn't ring every tick.
- Complexity: Med.

### C — Extensible / Future-proof: entity store + event feed (High) — DEFERRED, KEEP FOR LATER
- Versioned client store: `store.prs: Map<id,{data,v}>`, all updaters (global, detail, task) dispatch events (`pr:merged`, `bug:added`), views subscribe + animate. Dedup/ordering free, merge-complete supersedes poll events. Enables persistent "what changed" feed, sounds/toasts, multi-machine (GR-69), SSE later.
- Pros: cleanest long-term, ends all races.
- Cons: rewrite of `load()` + renderers, high regression risk (drag-select, bulk, filters).
- When to revisit: after B ships and proves diff taxonomy; or when multi-machine / realtime transport lands.
- Complexity: High.

Recommendation stands: build B now, design B so C can reuse `diffOverview` taxonomy + `applyPatch` contracts.

## 4. Design brief for B (for Plan agent)

### 4.1 Overview & data flow
- `overview-store.js load({isAuto})`:
  - keep: cached-first paint, skeleton 400ms, `validateGlobalRepo`, prune helpers, `updateChrome`, dirty-config guard, navigated-away guard, `load-fail` full-repaint path.
  - add: `prev = S.overview` snapshot before swap, `diff = diffOverview(prev, live, S.view, staleSelOf())`.
  - if `isActiveOpOnView()` -> `S.overview=live; noteRendered(); updateChrome(); patch silently if safe; return` (never banner).
  - else try `applyPatchForView(diff)` -> if true `noteRendered(); return`, else `maybeShowStaleBanner()`.
- `stale-sig.js`: add `diffOverview()` pure helper (no DOM/S) returning added/removed/updated/moved by id. Reuse `prFields/prHotFields/bugFields/bugHotFields`. Unit-testable in node.
- `stale-banner.js`: add `isActiveOpOnView()` (checks `isPrMergePending`, `isAutoMergeQueued`, `getPrMergeFailure` recent?, floating tasks for repo/PR, `window._pr*Poll` recency, modal open, `status-pop` open). `maybeShowStaleBanner()` returns false early when active.
- `queue.js patchQueueRows`, `pr-list.js patchPrRows`: extend from status-only to add/remove/update contract `true=fully matches live`. New rows via template clone + `is-enter`, then `flashFresh`. Keep focus/scroll guards.
- `pr-detail.js`: extract `patchRail(livePr)` — update pills, checks rollup, mergeable, CI without full `renderPR`. Fast polls call it; global tick calls it when on `pr` view.
- CSS: `views/queue.css`, `views/pr.css` ( + `components/*` if rail): `.is-enter` slide/fade, `.is-exit` fold, `.is-fresh` purple ring already exists — tie color to refresh token (`--refresh` / violet). `prefers-reduced-motion: reduce` -> no transform/transition. No inline styles, tokens only, BEM, `npm run format`.

### 4.2 Key interfaces & edge cases
- `diffOverview(prev, live, view, sel)` -> `{added:[], removed:[], updated:[], moved:bool, hotChanged:bool}`. Membership via id sets, updated via hot-sig compare, moved via order compare.
- `applyPatch` contract: returns true only if DOM now fully matches live (else banner). Must not steal focus, scroll, selection, drag anchor (`getAnchor` keys survive — settle creates new enhancer, so patch must preserve `data-bug-row` / `data-pr-row` keys).
- Suppression: `prMergePending` 10m TTL + taskBar `source==='task'` running + `autoMergeQueued` + detail poll recency. Clear marks when PR leaves OPEN (existing prune). Expired marks must not suppress forever.
- Ghost: if viewed PR/bug vanished (merged/closed while reading) and no active op -> keep existing `staleRefresh` ghost-route to list + toast. If active op -> wait for settle, don't route mid-merge.
- Modal / popover / typing / drag in progress -> never patch that region, banner or silent adopt only.
- CI flap: `prHotFields` (state/fail/resolved/mergeable/draft/decision) gates ring/sound; full `prFields` (titles, conclusions, order) stays cosmetic/quiet.
- Accessibility: `role=status` banner unchanged; `is-enter` rows `aria-live` polite? Keep SR announcement dedup (`_staleShownSig`). Reduced-motion + forced-colors overrides.
- Sounds: material-only chime stays; silent patches never chime (or quiet tick? TBD in plan).

### 4.3 Verification & handoff
- Manual: (1) merge PR while on its detail -> no banner, rail flips to Merging… -> merged via patch + ring; (2) add issue in another tab -> queue row slides in, no banner, no scroll jump, ring flashes; (3) status-only change -> ring, no banner; (4) reorder -> defined behavior (banner or FLIP, per plan choice); (5) modal open + background tick -> no clobber.
- Tests: keep suite <15s, LOC budget. One pure `diffOverview` happy+edge `it`, parameterized parity where touched, no static markup pins except XSS/security. Reuse `test/helpers/`.
- Docs: update AGENTS.md only if standing convention changes (coordinator rules); else FIXES.md one-liner. No new config keys -> no config UI changes.
- Plan agent next: break 4.1-4.2 into tasks (diff helper -> coordinator guard -> queue patch -> pr-list patch -> rail patch -> CSS/motion -> tests/docs). Include file-by-file seams above.

## 5. Open questions for Plan
1. Reorder anim (FLIP move) vs banner for queue priority resort?
2. Purple ring on PR rail too, or lists only for v1?
3. Silent-patch sound: none vs quiet tick?

---
Handoff: switch to Plan agent (Tab) with this file as input. Build B. Revisit C when realtime/multi-machine lands.
