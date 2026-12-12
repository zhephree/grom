# GROM-GR-97 (grom-97) — Better Empty / Loading States

> Status: brainstorm approved — approach B (Idiomatic/Standard).
> Scope: all surfaces. Empty: per-view illustrative. Loading: fill gaps only.
> Date: 2026-12-11
> Source: grom-97 "Global: Better Empty / Loading States" — lists and other areas should show no-data AND loading (skeleton, cool animation like file viewer).

## 1. Problem

- File view `file-skel` (4 code-like lines filling with syntax colors left-to-right, 2.4s loop) is the gold standard; everywhere else is mixed:
  lists use `skeletonFor(queue/prs)` neutral sweep (good), but diff/checks/conversation/tasks/shell-log/branches-preview/palette have bare `Loading…` / `…` / `<option>Loading…</option>` text.
- Empties are plain text and inconsistent: `.empty-note` ("No pending bugs", "No open PRs", "No conversation yet"),
  `.empty-card` ("No pending bugs — all clear", "Repo not found", "Failed to load…Retry"),
  `.check-empty`, `.pr-detail__diff-empty`, `.tasks-empty` (best of the bunch but uses `◈` — violates icons.js no-emoji rule),
  file "No file selected", shell-log `meta`, cleanup `meta`, config `config__repos-empty`, palette `cmd-palette__empty`, autocomplete `issue-ac__empty`.
- No loading vs empty vs error trichotomy: filter-zero, true-zero, and fetch-fail often share one string.

## 2. Goals / non-goals

Goals:
- One systematic empty component with per-view icon + title + sub + action; file-skel color-fill spreads ONLY to code areas (diff), everything else keeps the neutral sweep.
- All surfaces: queue, PR list, repos list, repo detail, bug detail, PR detail (+diff/checks/conversation), file view, tasks, shell-log, cleanup, config repos, command palette, issue autocomplete, branches preview, tag-release, chrome strip.
- Loading/empty/error visually distinct; filter-empty always carries its exit (Clear filters/focus/search).

Non-goals:
- No file-skel-everywhere; no row stagger, glow, or new motion beyond existing 2.4s timing.
- No new server schema, no new config keys, no new localStorage keys (reuse `S._skeletonUntil`, `fileActiveKey`, `shouldRenderPr`/`bugPollGen` gates).
- No raw hexes, no inline styles / `el.style`. Tokens only, BEM `empty-state__*`, `is-*` for JS state. `npm run format` tabs.

## 3. Design (approach B)

- New `dashboard/js/empty-state.js`: `emptyState({icon, title, sub, action})` → trusted HTML. Icons via `icon()` only; text via `textContent`/slots or `esc()`. Fixes `tasks-empty ◈` → `icon('stack')`.
- New `dashboard/styles/components/empty.css` (after `feedback.css`): `.empty-state`, `__icon`, `__title`, `__sub`, `__action`. Old classes stay as aliases during migration.
- Extend `skeletonFor()` with `diff` (file-skel 4-line fill + title box) and `inline` (single skel-box row for conversation/checks/shell-log/branches/palette). Keep `queue/prs/bug/pr/config` as-is.
- New icons in `ICON_SET` (16px stroke, same house style): `inbox` (all-clear), `git-branch` (PR-empty), `file` (file-empty). Keep names stable.
- Per-view map:
  - queue: `check` All clear / `search` No match + Clear filters / `folder` No bugs in focus + Clear focus
  - PR list: `git-branch` No open PRs / `search` No match + Clear filters
  - repos/config: `compass`/`folder` No repos tracked + Add
  - repo detail: reuse queue/PR rows per section
  - bug: keep No-description, `No linked issue`, `No conversation yet` (+view-all when truncated)
  - PR: `PR not found` + Back; `check` None reported; `No comments`; `No diff — no file changes`
  - file: `file` No file selected + path:line hint; BINARY / NO_CHECKOUT + View repo; not-found + Retry
  - tasks/shell/cleanup: `stack` No tasks yet; `terminal` No entries + Clear; `trash` No worktrees
  - palette/autocomplete/branches/tag: `search` No results; `inline` skel for loading; empty-diff vs fetch-fail stay distinct; `No origin head — fetched?`
- Templates: views with `<template>` shells use `clone` + `textContent` slots (GROM-GR-68); string islands only where provider-gated cards already do.
- Motion/a11y: shimmer rides `file-skel-fill 2.4s`; `prefers-reduced-motion: reduce` → static wash; `forced-colors` → CanvasText 0.15. Loading = `role=status` + `skel-live`; empty = illustrative; error = `warning` icon + Retry. 8s skeleton timeout → existing `load-fail` path.

## 4. Touch list

`js/empty-state.js` (new), `js/skeleton.js`, `js/icons.js`, `styles/components/empty.css`, `index.html` (link),
`js/queue.js`, `js/pr-list.js`, `js/repo-views.js`, `js/bug-detail.js`, `js/pr-detail.js` + `js/diff.js`,
`js/file-view.js`, `js/tasks.js`, `js/shell-log.js`, `js/cleanup.js`, `js/config.js`,
`js/command-palette.js`, `js/issue-autocomplete.js`, `js/branches.js`, `js/tag-release.js`, `views/shared/` partial if needed.

## 5. Verification

- Manual Fast 3G walk: queue→bug→pr→file→repo→tasks→config→palette = skeleton → content OR illustrative empty; filter to zero → empty + working Clear; server down → error + Retry; `offsetHeight` stable on bulk-bar flip; dark + 640px + reduced-motion pass.
- Tests: `npm test <15s`, `test/ LOC <= lib/ LOC` (`test/BUDGET.json` blocks). One happy + one error for `emptyState`/`skeletonFor(diff|inline)` only; plus one XSS assertion (text via `textContent`). Note deploy-verification gap in PR desc if adding regression tests.
- Style: `npm run format` + `format:check`; pair every wash with `:root[data-theme='dark']` override in same change.

## 6. Plan handoff

Break by: (1) tokens + empty.css + icons + index.html, (2) empty-state.js + skeletonFor gaps, (3) lists (queue/PRs/repos/repo), (4) details (bug/PR/file/diff/checks), (5) aux (tasks/shell/cleanup/config/palette/branches/tag), (6) verification + docs.

## Follow-up 2026-12-12 (review round 1)
- PR detail showed list-style rows on cold boot (`app.js` overview-missing fallback used queue rows for every view) → fallback is now view-aware (`pr`/`bug`/`repo`/`config` skeletons; repos list keeps rows).
- New `pr` skeleton mirrors the detail layout (repo pill + title + meta + diff card with diff lines); new `repo` skeleton mirrors repo detail (title + bugs card + PRs card).
- Diff loader now wears diff colors (add green / del red / context neutral via `--diff-add-marker`/`--diff-del-marker`/`--text-faint`), not syntax purple. Same 2.4s loop + stagger.
- Config skeleton mirrors rail (6 items) + pane (title + 3 label/input fields) instead of one sparse card.
- Bug skeleton is one unified shell (title + meta + pill + desc card + conversation card, single live region); timeline bodies in bug/PR templates use the inline skeleton instead of spinner rows, so there is no second loader.
- Also fixed in passing: `visibleTasks()` never returned its filter `f`, so every tasks render threw `ReferenceError` (broken on main, found via browser console).
