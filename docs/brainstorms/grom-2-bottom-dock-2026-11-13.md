# GROM-2 — Bottom Dock: task bar vs sticky save / autofix

**Date:** 2026-11-13
**Status:** brainstorm → ready for Plan
**Approach:** B — Auto-shift (detect & nudge)
**Related:** `dashboard/styles/components/taskbar.css`, `dashboard/styles/views/config.css`, `dashboard/styles/views/bug.css`, `dashboard/styles/components/feedback.css`, `dashboard/js/tasks.js`, `dashboard/js/config.js`, `dashboard/js/bug-detail.js`, `dashboard/js/pr-detail.js`, `dashboard/js/app.js`, `dashboard/index.html`

## Problem

* `task-bar` is `position:fixed bottom:16 right:16 width:360 z55` global card. `config-global-save` (`sticky bottom:0 z10` black bar, injected when `S.configDirty`) and bug/PR autofix card (`.bug-detail__autofix-bar` `sticky bottom:24 z5`) both want the viewport bottom.
* `fixed` never reserves layout. `sticky` does but only inside its scroll ancestor. On short config panes or scrolled-to-bottom, the 360px card sits over the right third of the save bar — covering Discard/Save and the last form fields with no way to scroll clear. Expanded drawer (`max-height:60vh`) can swallow the whole bottom half.
* `toast` is `fixed bottom:20 right:20 z60` — same corner, sits *over* task bar when a bulk finishes on `/config`.
* Task bar today stays visible for recent/done (`active || recent`). Noisy when idle; its `View all →` is the only path to `/tasks`.

Goal: never cover, slick lift when intersecting, bar only for active work, `/tasks` still reachable.

## Scope & Non-Goals

**In:**
- Lift task bar above intersecting bottom stickies (config dirty **and** bug/PR autofix — both views).
- Toast stacks above task bar, top-most in bottom cluster: `toast → task-bar → sticky`.
- Reserve just-enough `padding-bottom` on the scroll ancestor so last content can scroll above the lifted stack.
- Task bar `is-visible` = active only (`running|queued`). Recent moves exclusively to `/tasks`.
- Permanent nav entry for `/tasks` inside the config sidebar rail (seldom-needed view, not top nav).
- Quick animated exit on idle (~150ms fade/slide), not instant disappearance.

**Out:**
- No changes to top stickies (`topbar z20`, `stale-banner`, `diagnostics`), modals (`z50`), or `bulk-bar` (in-flow). No new semantic tokens, no `style=""`, no `el.style.*`, no new config keys. Pre-release, no migration.

## Overview & Data Model

### Layout inventory

- Fixed bottom: `#taskBar.task-bar` (always mounted, hidden when idle), `#toast.toast`.
- Sticky bottom: `#config-global-save.config-global-save` (only when dirty, inside `.config-pane`), `.bug-detail__autofix-bar` (bug detail) and equivalent on PR detail (`sticky bottom:24` autofix card).

### State

No server shape change. `Task` shape unchanged.

`S.tasksCache` + derived `activeTasks = S.tasksCache.filter(isTaskActive)` already in `tasks.js`. `renderTaskBar()` visibility flips from `active.length || recent.length` to `active.length > 0`. Drawer when expanded now iterates only `active` (no recent section). `/tasks` view (`S.view === 'tasks'`) retains both active + recent/done.

New JS module `dashboard/js/bottom-dock.js` (or folded into `tasks.js` if kept under ~300 lines) owns three CSS vars on `:root` (or `body`):

- `--task-lift: 0px | calc(stickyH + 16px)`
- `--toast-lift: 0px | calc(taskBarH + 12px)`
- `--bottom-pad: max(32px, calc(var(--task-lift) + 32px))`

Those vars drive pure-CSS position — no inline style writes per element.

### Flow

1. On any `renderTaskBar()`, `updateConfigSaveBar()`, `renderBug()`/`renderPR()` mount, schedule `updateDock()` via `requestAnimationFrame`.
2. `updateDock()` measures `offsetHeight` of present nodes (`#taskBar.is-visible`, `#config-global-save`, `.bug-detail__autofix-bar` visible instance) via `ResizeObserver` (so collapsed→expanded drawer growth is tracked). Also `IntersectionObserver` (root null, threshold 0) on each sticky tells whether it intersects viewport bottom.
3. If sticky not present or not intersecting → `--task-lift=0`. Else `--task-lift = stickyH + 16`.
4. If task bar not visible → `--toast-lift=0`. Else `--toast-lift = taskBarH + 12`.
5. Scroll ancestor gets `--bottom-pad` so you can always scroll last field above the lifted stack.

## Key Interfaces

### CSS (`dashboard/styles/components/taskbar.css`, `components/feedback.css`, `views/config.css`, `views/bug.css`, `views/pr.css`)

- `.task-bar{ bottom: calc(16px + var(--task-lift,0px)); transition: bottom 180ms ease, opacity 150ms ease, transform 150ms ease; }`
- `.task-bar.is-hidden{ opacity:0; transform: translateY(8px); pointer-events:none; }` then `display:none` after `transitionend` so the quick slide-out plays.
- `.task-bar.is-visible{ opacity:1; transform: translateY(0); }` slide-in.
- `.toast{ bottom: calc(20px + var(--toast-lift,0px)); transition: bottom 180ms ease; z-index:60; }`
- `.config-pane, .bug-detail-layout, .pr-detail-layout{ padding-bottom: var(--bottom-pad,32px); transition: padding-bottom 180ms ease; }`
- Reduced-motion: `@media(prefers-reduced-motion:reduce){ .task-bar, .toast, .config-pane, .bug-detail-layout{ transition:none } }`
- Z-clarified (no value change, just documented): `toast 60 > task-bar 55 > topbar 20 > config-save 10 > autofix 5`.

### JS

- `bottom-dock.js`: `export function updateDock()` + `setupDockObservers()` called once on boot (`app.js` after `render()`). Sets up persistent `ResizeObserver`s on the three nodes (re-attached on view change when sticky is re-rendered) and `IntersectionObserver`s. Writes vars via `document.documentElement.style.setProperty`.
- `tasks.js:renderTaskBar()` — filter to `active` only, toggle `is-visible` / `is-hidden` with exit animation; on `is-hidden` wait 150ms then remove from layout (or just keep opacity 0 but no `pointer-events` — cheaper). Calls `updateDock()`.
- `config.js:updateConfigSaveBar()` + `wireConfigSection()` — after injecting/removing `#config-global-save`, call `updateDock()`.
- `bug-detail.js:renderBug()` and `pr-detail.js:renderPR()` — after injecting `.bug-detail__autofix-bar` card, call `updateDock()`.
- `config.js:renderConfigRail()` — add `Tasks` item: `<div class="config-rail-group">System</div>` + `<div class="config-rail-item" data-config-section="tasks" ...>Tasks <span class="rail-count">`active count`</span></div>` handler sets `S.view='tasks'; pushUrl(); render();` (route already in `lib/server.mjs:586` and `app.js:123`).
- Ordering: `updateDock` debounced to `rAF` so `load({isAuto:true})` 60s + `refreshTasks` 5s coalesce.

### Config sidebar detail

- Config rail is the right home because `/tasks` is control-plane, seldom needed — mirrors `Tasks` as a system view, not a queue/PR top-nav pill.
- Active count badge reuses `.rail-count` (same as repo counts). Dim when zero.

## Edge Cases & Failure Modes

- Short config panes (no scroll): sticky is intersecting immediately → bar starts lifted, no flicker.
- Expanded drawer (`max-height:60vh`): `ResizeObserver` captures growth → toast + bottom-pad grow, `--task-lift` unchanged (saveH still the lift). Drawer never pushes off-screen.
- No active tasks: bar hidden, `--toast-lift=0`, toast returns to `bottom:20`. `/tasks` still shows history; config rail badge shows `0` dim.
- Both stickies never coexist (config vs bug/pr) — `updateDock` takes `max(intersectedSaveH, intersectedAutofixH)`.
- View switch while exit anim runs: `renderInner()` kills old timers and clears `is-exiting` before `window.scrollTo(0,0)` new render.
- Observer unsupported: fallback is current behavior (fixed at 16px) — never worse.
- `z-index` unchanged; toast stays top-most by spec.

## Verification & Handoff

**Manual:**
1. `/config` → dirty → start background bulk merge (bar pops in) → scroll to bottom → bar lifts above black save bar, both tappable, last textarea scrolls clear. Trigger `showToast` → toast sits above bar.
2. `/bug/<id>` (or `/prs/<id>` with autofix card) with a `running` task → scroll to sticky autofix bottom:24 → bar lifts, 180ms ease. Navigate to `/queue` (no sticky) → bar drops to 16px.
3. Idle (kill or finish task, no active) → bar quick fade/slide out (~150ms) → toast still works → config rail `Tasks` routes to `/tasks` (full history).

**Automated:**
- Extend `test/dashboard-tasks.test.mjs`: assert `renderTaskBar` uses `isTaskActive` only, `position:fixed bottom:calc(16px` var, toast var, Tasks rail item exists, `/tasks` route mapped in `app.js` + `lib/server.mjs`.
- No server test change. `npm test` must stay green; `npm run format:check` passes (tabs, no raw hex in components).

**Artifacts for Plan agent:**
- `dashboard/js/bottom-dock.js` (or folded into `tasks.js`), patches `dashboard/styles/components/taskbar.css`, `components/feedback.css`, `views/config.css`/`bug.css`/`pr.css`, `dashboard/index.html` (Tasks nav via `config.js` rail), `dashboard/js/tasks.js`, `config.js`, `bug-detail.js`, `pr-detail.js`, `app.js` wiring.
