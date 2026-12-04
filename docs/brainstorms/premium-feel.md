# Premium feel — skeletons, view transitions, anti-flicker (B track)

> Status: brainstorm approved — approach B (Idiomatic/Standard).
> Scope: all views incl. config. Motion: whisper-quiet. Strategy: hide-the-lag.
> Date: 2026-11-24

## 1. Problem

- First paint and view switches are hard `innerHTML` cuts with plain `Loading…` text (`app.js:164`, `pr-list.js:584`, `repo-views.js:27`, `config.js:191`).
- Topbar counts start as `—` (repos hardcoded `13` in `index.html`), then jump cached → live.
- Bug detail two-stage (`Loading bug…` → card → timeline spinner), PR diff `…` pills change width on load.
- Buttons flip `starting…` → `autofixing…` → idle across 5 PR-detail polls.
- Bulk bars mount/unmount `bulkCloseBtn`, causing layout shift + jolt when selecting rows.
- No shared transition: toast pops (`display:none/block`), modal/drawer/stale-banner instant.

File view `file-skel` is the gold standard to copy.

## 2. Goals / non-goals

Goals:
- Skeleton shells everywhere instead of text loaders, 400ms min hold to hide cached→live flash.
- One `#app` view-transition (View Transitions API with `.is-entering` fallback), same easing for modal/drawer/toast/banner.
- Bulk bars stable box + instant visibility flip, never mount/unmount.
- Buttons/counts hold pending state until server settles (extend existing `_settledPrs/_closedBugs/_prMergePending` pattern).

Non-goals:
- No row stagger, no glow, no AI shimmer beyond existing file-skel timing.
- No new server schema, no new config keys, no new localStorage keys.
- No raw hexes, no inline styles. Tokens only. `prefers-reduced-motion` disables all motion.

## 3. Data model / tokens (no schema change)

- `tokens.css`: add `--ease-premium: 140ms ease;` + `--motion-fast: 120ms;` semantic only.
- `styles/components/skeleton.css` (new, linked in `index.html` after `feedback.css`):
  - `.skel-row`, `.skel-detail`, `.skel-diff`, `.skel-config` — reuse `file-skel-fill 2.4s` shimmer, `aria-hidden`, static wash under reduced-motion / forced-colors.
- JS: `S._skeletonUntil` (in-memory only). `load()` sets `minUntil = Date.now()+400`, skeleton stays until `live confirms OR minUntil`.
- Reuse `S._settledPrs/_closedBugs/_prMergeFailures/_autoMergeQueued/_prMergePending` + `window._prConflictStarting`-style flags for all pending buttons.

## 4. Changes by file

- `dashboard/index.html`: link `skeleton.css`; `reposCount` default `—` not `13`.
- `dashboard/js/app.js:renderInner`: add `withViewSwap(fn)` — if reduced-motion or file view → instant; elif `document.startViewTransition` → wrap nav swaps only (same-view refresh renders skip the transition so the list never shifts under the cursor), `view-transition-name: app-view`; else `.is-entering` fade (opacity-only, 140ms).
- `dashboard/js/overview-store.js:load()`: skeleton-until-live-or-400ms; keep cached-skip when `hadOverview` (existing anti-flicker); prune stale marks after live.
- `dashboard/js/queue.js`, `pr-list.js`: `skeletonFor()` rows; bulk bars always render buttons, toggle `disabled` + `visibility` only; preserve `prevScrollY` + focus as today.
- `dashboard/js/bug-detail.js`, `pr-detail.js`: `skel-detail` first paint; diff counts `min-width: ch` so `…` → numbers doesn't reflow; extend pending holds to conflict/checks/generate; keep `shouldRenderPr` / `bugPollGen` gates on every poll callback.
- `dashboard/js/config.js`: `skel-config` pane; `applyTheme/applyPalette` before first paint where possible.
- `dashboard/js/chrome.js:updateChrome`: fixed `min-width` for counts; no behavior change.
- `dashboard/styles/*`: modal/drawer/toast/stale-banner share `var(--ease-premium)`; pair every light wash with `:root[data-theme='dark']` override in same change; `npm run format`.

## 5. Bulk-bar detail (user requirement)

- Keep current hint vs actions structure. Stack both in one grid cell, flip `visibility` (never `display` mount/unmount).
- `bulkCloseBtn` always in DOM. `openSelected.length===0` → `disabled` + dimmed, not removed. Metrics identical in all variants (pad `btn--bulk-close` to match).
- Selection empty→active plays a one-shot rise+fade on the actions only (`renderBarMorph` in app.js adds `.is-arriving`; keyframes in skeleton.css, transform+opacity so no reflow). Fresh mounts with an already-active bar (filter keystrokes, poll refreshes) and the active→empty Clear never animate. No View Transitions involved: works in every browser, gated by `prefers-reduced-motion: no-preference`.

## 6. Edge cases / failure modes

- No View Transitions API → fallback path, never blank.
- Skeleton timeout 8s → existing `load-fail` + Retry (same as `renderBug`/`renderFile`).
- Poll resolves after nav away → `shouldRenderPr` / gen check drops it.
- Server lag >5min → optimistic marks expire (existing TTLs), truth wins.
- Forced-colors / reduced-motion → static skeletons, no shimmer, no translate.

## 7. Verification

- Manual (Fast 3G): queue→bug→pr→file→config shows skeleton → content; counts don't jump; bulk select-all doesn't change bar height (`offsetHeight` stable); toast/banner fade; reduced-motion → no motion.
- Tests: keep `npm test <15s`, `test/ LOC <= lib/ LOC`. One happy + one error for `skeletonFor`/`withViewSwap` fallback only. No per-platform files. Note deploy-verification gap in PR desc if adding regression test.
- Style: `npm run format` + `format:check` (tabs, 1 tab = 4sp).

## 8. Handoff to Plan

Break down by: (1) tokens + skeleton.css + index.html wiring, (2) withViewSwap in app.js, (3) queue/PR list skeletons + bulk-bar lock, (4) bug/PR detail skeletons + pending holds + poll gates, (5) config/file/tasks polish + chrome min-widths, (6) verification + docs.
