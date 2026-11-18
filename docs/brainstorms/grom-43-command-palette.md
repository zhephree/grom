# GROM-43 — Global Command Palette (v1)

> Status: brainstorm approved — approach 2 (idiomatic/standard). Ready for Plan agent.
> Source: `grom-43` — "Add a Global Command Palette to the grom dashboard for quick keyboard-driven navigation and actions."

## Decisions (locked)

- **Scope:** nav + actions + fuzzy bug/PR/repo search.
- **Trigger:** `Cmd/Ctrl+K` toggles everywhere (even inside inputs — only hijacks that exact chord) + visible `⌘K` topbar button next to Refresh.
- **Data:** client-side only over `S.overview` cache. No new API endpoints. No `config.mjs` changes (zero config keys in v1).
- **Action set:** standard set — navigation, `grom next`, refresh, New PR/Issue, theme/palette toggles, repo focus. No lifecycle (merge/close/autofix) in v1.
- **Config-via-palette:** 7× goto-config-section + 8× appearance commands (see below), same semantics as Appearance card (`localStorage` + `S.configData.ui` + `markConfigDirty()` + instant preview).
- **Naming:** new module is `command-palette.js` — `palette.js` is already the color scheme (classic/violet/ocean/ember).

## 1. Overview & Data Model

**New files:**
- `dashboard/js/command-palette.js` — overlay, fuzzy scoring, static command list + search sources. Transient UI state stays module-local (same pattern as `_bugCommentsCache`), not in `S`.
- `dashboard/styles/components/command-palette.css` — top-anchored overlay (Linear/VSCode style), semantic vars from `tokens.css` only, no inline styles, `is-open` state class. Add `<link>` in `index.html` `<head>` (existing guarded `/styles/*` handler serves it — no `server.mjs` change).
- Wiring: `⌘K` button in `.topbar-right` (next to Refresh) + `import './command-palette.js'` in `app.js` (existing guarded `/js/*` handler serves it).

**Data sources (all from `S.overview`):**
- Bugs: `queue` (id, title, repo, priority) — show `P1·shortRepo·title`.
- PRs: `repos[].openPRs` filtered to OPEN + not settled (number, title, repo, ci).
- Repos: `repos` (name) — boost when `S.globalRepo` matches.
- Commands: static array (~20 + 15 config, see §2).
- Recents: `localStorage grom:cmdPaletteRecent` — command/result ids, max 10, MRU boost.

**Fuzzy scoring:** tiny `scoreMatch(query, target)` — case-insensitive subsequence + bonuses for word-start / string-start / consecutive chars. No dependency (no-build constraint). Cap 8 per group, 50 total. Empty `S.overview` (still loading) → commands only, search groups show "Loading…".

## 2. Key Interfaces & Edge Cases

**Command list (v1 final):**

| id | title | run via |
|----|-------|---------|
| `go-queue` / `go-prs` / `go-repos` / `go-tasks` | Go to Queue / PRs / Repos / Tasks | `S.view=…; pushUrl(); render()` |
| `go-config-appearance` (+ discovery/automation/scanning/notifications/network/repos) | Go to Config → … | `S.view='config'; S.configSection=…; pushUrl(); render()` |
| `grom-next` | Open next bug | `topBug()` → bug view (same as `gromNextBtn`) |
| `refresh` | Refresh now | `load()` (same as Refresh button) |
| `new-pr` / `new-issue` | New PR… / New issue… | existing `initGlobalNew` seams |
| `focus-clear` | Clear repo focus | `setGlobalRepo(null)` |
| `theme-dark` / `theme-light` / `theme-system` | Set theme … | `localStorage THEME_KEY` + `S.configData.ui.theme` + `applyTheme(resolveTheme())` + `markConfigDirty()` |
| `palette-classic` / `violet` / `ocean` / `ember` / `palette-follow` | Set priority palette … / Follow config | `localStorage PALETTE_KEY` + `S.configData.ui.priorityScheme` + `applyPalette()` + `markConfigDirty()` |
| `toggle-navstats` | Toggle queue stats strip | `S.configData.ui.showNavStats` flip + `updateChrome()` + `markConfigDirty()` |
| `go-bug-<id>` / `go-pr-<repo>-<n>` / `go-repo-<name>` / `focus-<repo>` | dynamic search results | bug/pr/repo nav or `setGlobalRepo(repo)` |

Non-goals: no merge/close/autofix, no inline config value editing (palette jumps to Config sections), no plugin/registry API — leave a 5-line `getSources()` seam only.

**Keyboard & focus:**
- `Cmd/Ctrl+K` toggles from anywhere (`preventDefault`, works in inputs/textareas/selects). Plain keys never trigger.
- `Esc` closes palette first (before underlying `#modal` handler). `↑↓` move, `Enter` runs, click runs.
- Autofocus input on open; restore previous `document.activeElement` on close. Coexists with existing `Esc`-closes-modal and `Cmd+S`-saves-config handlers.
- Leave a `getSources()` function boundary so a future registry (approach 3) / server search can plug in.

**A11y & style:** `role=dialog` + `listbox/options` + `aria-activedescendant`. CSS via `tokens.css` vars, BEM-ish, `is-*` for JS state. No `el.style.*`. Delegated listeners, `esc()` all interpolated titles (same as `chrome.js`).

**Edge cases:**
- Dirty config (`S.configDirty`) + palette nav → v1 just navigates; `beforeunload` still guards reloads.
- `palette.js` import collision → file must be named `command-palette.js`.
- Large queues → caps above keep render <50 rows; repo-focused results rank first.

## 3. Verification & Handoff

**Manual:**
1. `Cmd+K` and `⌘K` button open from queue / bug / pr / config / inside a comment input.
2. Type partial bug title or `grom-…` id → `Enter` lands on right bug; same for `owner/repo#123` PRs and repo names.
3. `↑↓` + `Enter`, mouse click, `Esc` close, focus returns to prior element.
4. Theme/palette toggles preview instantly and Config shows dirty; queue-stats toggle updates strip.
5. `grom next`, refresh, new PR/issue, focus clear all behave like their button equivalents. No console errors.

**Automated:** `npm test` (no backend change expected) + `npm run format:check` (tabs, new CSS file in `dashboard/styles/`).

**Plan-agent scope:** new `command-palette.js` + `command-palette.css` + 3-line `index.html`/`app.js` wiring. No `lib/` changes, no `config.mjs`/`config.example.json` changes, no new routes. Tests: manual checklist above (dashboard has no unit harness for this); add regression only if harness exists at plan time.
