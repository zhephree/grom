# GROM-20 — Priority color scheme options

**Status:** spec — Approach 2 (token-driven `data-palette`, curated palettes, preview strip)
**Issue:** grom-20 "Issues: Priority color scale options — Right now it's traffic light based, but we could have a gradient, a blue/purple scale, etc"
**Decision:** Approach 2 — idiomatic, mirrors `ui.theme` pattern. No custom hex in v1.

---

## 1. Overview & data model

### Problem
Priority badges/pills today are traffic-light-ish categorical (`P1 red-600`, `P2 black`, `P3 amber`, `none` neutral). User wants curated hue pairings / gradients (e.g. lavender → deep purple) that still read as increasing urgency, selectable in **Config → Appearance** alongside Theme.

### Goal
Let users pick one of 4 curated palettes in Appearance. Live preview strip shows `P1 · P2 · P3 · none · SEC` so the scale + SEC distinctness is obvious before saving. Persists like theme: `localStorage > config.json > default`.

### Non-goals v1
- No freeform hex per-tier picker
- No per-repo `repos[repo].priorityScheme` override (global only)
- No CLI / terminal colors, no "system" palette, no custom palette JSON import
- Sorting unchanged (`lib/priority.mjs` stays P1>P2>P3>none + sec-first)

### Config shape

```json
{
  "ui": { "theme": "system", "priorityScheme": "classic" }
}
```

```js
// lib/config.mjs
DEFAULTS.ui = { theme: 'system', priorityScheme: 'classic' }
VALID_PRIORITY_SCHEME = new Set(['classic','violet','ocean','ember'])
```

- `ui.priorityScheme: 'classic'|'violet'|'ocean'|'ember'` — enum, default `'classic'` (existing visuals = classic, so upgrade is invisible)
- `loadConfig()` — forgiving at load: illegal/missing → `'classic'` (same as theme's `''→system` pattern)
- `validateConfig()` — strict on PUT: `ui.priorityScheme must be classic|violet|ocean|ember`
- `ensureDefaultConfig()` — backfills missing key, `changed→saveConfig`. Handles raw file inspection like other migrations.

### Palettes (4, `none` stays neutral)

Perceived urgency = darker / more saturated = higher priority. `none` is deliberately outside each scale (muted gray). SEC is red-ish but hue-shifted so P1 ≠ SEC.

| id | story | P3 (low) | P2 (med) | P1 (high) | SEC (red-ish distinct) | none |
|---|---|---|---|---|---:|---|
| `classic` | Current categorical — default/compat | light `amber-100 #fef3c7 / amber-800 #92400e` b `amber-200` · dark `amber-500 #f59e0b / black` b `amber-600` | light `black #111 / white` · dark `white / black` | light `red-600 #dc2626 / white` · dark `red-600 / white` | light `red-50 #fef2f2 / red-600` b `red-200` · dark `diff-del-dark #26141f / red-400` b `red-800` | light `white / gray-500 #6b7280` b `gray-200` · dark `neutral-850 #242424 / gray-300` b `border-dark` |
| `violet` | Lavender → deep purple sequential | light `violet-50 #f5f3ff / violet-800 #4c1d95` b `violet-200 #ddd6fe` · dark `violet-400 #a78bfa / violet-950` (or white) b `violet-600` | light `violet-600 #7c3aed / white` · dark `violet-400 / black` | light `violet-800 #4c1d95 / white` · dark `violet-200 #ddd6fe / violet-950` | light `rose-50 #fff1f2 / rose-600 #e11d48` b `rose-200 #fecdd3` · dark `rose-950 / rose-200` b `rose-800` | neutral |
| `ocean` | Cool sequential cyan → blue → indigo | light `cyan-50 #ecfeff / cyan-800 #155e75` b `cyan-100` · dark `cyan-400 #22d3ee / black` b `cyan-600` | light `blue-400 #60a5fa / white` (or `blue-600 #2563eb`) · dark `blue-400 / black` | light `indigo-700 #4338ca / white` · dark `blue-200 #bfdbfe / indigo-950` | light `red-50 / red-600` desaturated vs classic · dark `diff-del-dark / red-400` | neutral |
| `ember` | Warm sequential amber → orange → crimson | light `amber-50 #fffbeb / amber-800` b `amber-100` · dark `amber-400 / black` | light `orange-500 #f97316 / white` · dark `orange-400 #fb923c / black` | light `crimson-600 #dc2626 warm / white` (or `#be123c`) · dark `red-400 / red-950` | light `rose-50 / rose-700 #be123c` b `rose-200` · dark `rose-950 / rose-200` b `rose-800` | neutral |

Raw additions in `tokens.css` if missing: `--violet-800 #4c1d95`, `--violet-900 #4c1e99`, `--violet-950`, `--rose-*`, `--orange-*`, `--indigo-*`. Otherwise reuse existing.

### State flow

```
boot:  loadConfig() → S.configData.ui.priorityScheme
        → palette.js applyPalette(resolvePalette()) before first paint (head guard)
        → :root[data-palette='violet'][data-theme='dark'] CSS vars active
        → badge/pill render via var(--badge-p1-...) — no JS color

user picks in Appearance → localStorage.setItem + applyPalette(p) (instant)
                        → caption update + markConfigDirty → Save → PUT /api/config
                        → validate → saveConfig
                        → other tabs hear storage event → re-apply
```

Precedence: `localStorage 'grom:priorityScheme' > S.configData.ui.priorityScheme > 'classic'`.

---

## 2. Key interfaces

### lib/config.mjs
- `DEFAULTS.ui.priorityScheme`, `VALID_PRIORITY_SCHEME`, `loadConfig` clamp, `validateConfig` strict, `ensureDefaultConfig` backfill.

### dashboard/js/palette.js (new, ~70 LOC, ESM, mirrors theme.js)

```js
export const PALETTE_KEY = 'grom:priorityScheme'
export const PALETTE_ENUM = ['classic','violet','ocean','ember']
export function getStoredPalette()        // localStorage → enum or null
export function getConfigPalette()        // S.configData?.ui?.priorityScheme || 'classic'
export function resolvePalette()          // stored ?? config ?? 'classic'
export function resolvePaletteSource()    // 'local'|'config'|'default'
export function paletteCaption()          // "Current: Violet — this browser override (saved locally) / saved to config / default"
export function applyPalette(p)           // document.documentElement.dataset.palette = p; dispatchEvent('grom:palette')
```

Side-effect on import: `applyPalette(resolvePalette())`. Listeners:
```js
window.addEventListener('storage', e => { if(e.key===PALETTE_KEY) applyPalette(resolvePalette()) })
document.addEventListener('grom:palette', () => {
  if(S.view==='config' && S.configSection==='appearance' && !S.configDirty) renderConfigSection()
})
```

### dashboard/styles/tokens.css — contract
Semantic vars already consumed by `badges.css`:
```
--badge-p1-background-color / --badge-p1-text-color
--badge-p2-background-color / --badge-p2-text-color
--badge-p3-background-color / --badge-p3-text-color / --badge-p3-border-color
--badge-none-background-color / --badge-none-text-color  (border = --border-default)
--badge-sec-background-color / --badge-sec-text-color / --badge-sec-border-color
--pill--p1 / --pill--p2 / --pill--p3 if chrome pills use raw (otherwise same badge vars)
```
Defaults remain classic. Overrides:
```css
:root[data-palette='violet'] { /* light */ }
:root[data-palette='violet'][data-theme='dark'] { /* dark */ }
:root[data-palette='ocean'] { }
:root[data-palette='ocean'][data-theme='dark'] { }
:root[data-palette='ember'] { }
:root[data-palette='ember'][data-theme='dark'] { }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme])[data-palette='violet'] { /* mirror dark for system */ }
}
```
No `style=""`, no `el.style` — attribute switch only.

### dashboard/js/config.js — Appearance
```js
export function cfgAppearanceHtml() // renders Theme card + new Palette card
// helpers:
function paletteOptsHtml()          // 4-button seg (role tablist, aria-selected), active = resolvePalette()
function palettePreviewHtml(scheme) // <div class="palette-preview"><span class="badge p1">P1</span> ... <span class="badge sec">SEC</span></div>
function wirePaletteSection()       // click → localStorage.setItem + applyPalette + caption + markConfigDirty; "Follow config" clears local
```

Card layout `max-width:560px` like theme card, preview row `flex-wrap` for mobile. Caption mirrors `themeCaption()`.

### dashboard/index.html — FOUC guard (head)
```html
<script>try{var p=localStorage.getItem('grom:priorityScheme');if(['classic','violet','ocean','ember'].includes(p))document.documentElement.dataset.palette=p;else{document.documentElement.dataset.palette='classic'}}catch{}</script>
```
Must run before `<link rel="stylesheet" href="/styles/tokens.css">`.

### dashboard/js/app.js + state
Import `palette.js` for side-effect. No shape change to `S` (palette is derived).

### Server — lib/server.mjs
No new route. `GET /api/config` already returns `ui.priorityScheme`. `PUT /api/config` validation via `validateConfig()` surfaces errors in `config__validation-errors` banner.

---

## 3. Edge cases & failure modes

| case | handling |
|---|---|
| invalid localStorage (hand-edited, legacy) | strict enum check → null → fallback to config |
| invalid config.json (hand-edited) | `loadConfig` forgives → classic; PUT validation blocks save until fixed |
| missing key on upgrade | backfill to classic — no visual change |
| dark + palette combo | each palette defines both light and dark overrides; preview reads `resolveTheme()` so colors stay legible |
| SEC vs P1 collision | invariant `SEC bg/border ≠ P1 bg` for each palette×theme; enforce in test |
| contrast | each tier WCAG AA ≥4.5:1. Light P3 pale bg + dark text ~12:1, dark P3 mid bg + black/white whichever passes. Numbers documented beside token overrides |
| style ban | zero `style=""` / `el.style` except `ansiToHtml`; lint grep |
| FOUC | head guard sets `data-palette` synchronously |
| cross-tab | storage event re-applies; `grom:palette` re-renders appearance if not dirty (same dirty-snapshot as theme) |
| save race | reuses `saveConfigGlobal()` — no new endpoint |
| overview cache | palette is view-only, never cached in `overview.json` |
| a11y | seg uses `role=tablist`/`aria-selected`, roving tabindex, Enter/Space; preview `aria-label` |

---

## 4. Verification

### Unit
- `test/config.test.mjs` — valid palettes pass, unknown → error `ui.priorityScheme must be classic|violet|ocean|ember`, load forgives, ensureDefaultConfig backfills
- `test/palette.test.mjs` (new, ~20 cases) — resolve precedence, invalid local ignored, applyPalette sets attribute, caption variants, SEC≠P1 per palette×theme, contrast helper ≥4.5

### Visual / manual
1. Clean profile → Appearance shows Theme + Palette, Classic active, preview = classic badges
2. Pick Violet → instant recolor, caption "this browser override", dirty bar, preview reflects violet
3. Follow config → local cleared, resolves to config
4. Save → reload persists from config; second browser (no local) shows config value
5. Toggle Light/Dark with each palette → preview + real queue/PR/bug badges legible; axe / Lighthouse contrast
6. Hand-edit `ui.priorityScheme:"neon"` → load shows classic, PUT shows validation banner until fixed

### Integration
- `npm test` (656+ tests) green
- `npm run format:check` passes (tabs, prettier)
- `grep -r "style=" dashboard/js` returns only `ansiToHtml`
- `GET /api/config` includes `ui.priorityScheme`

---

## 5. File checklist for Plan agent

| # | file | action |
|---|---|---|
| 1 | `lib/config.mjs` | enum + defaults + validate + migrate |
| 2 | `dashboard/js/palette.js` | new module |
| 3 | `dashboard/styles/tokens.css` | raw additions + 8 override blocks |
| 4 | `dashboard/index.html` | head FOUC guard |
| 5 | `dashboard/js/config.js` | palette card + preview + wire |
| 6 | `dashboard/js/app.js` | import palette side-effect |
| 7 | `config.example.json` | add `ui.priorityScheme` |
| 8 | `AGENTS.md` + `README` | doc |
| 9 | `test/config.test.mjs` + `test/palette.test.mjs` | tests |

---

## 6. Open palette tuning (before Plan locks hex)

Current proposal uses `violet-800 #4c1d95` for Violet P1; alternatives `#5b21b6` is slightly lighter but still 7:1 on white. Ocean P1 `indigo-700 #4338ca` vs `blue-700 #1d4ed8` — pick one after contrast audit. Ember P1 `crimson #be123c` vs `red-600 #dc2626` — former warmer, keeps SEC distinct. Final hex to be locked during `tokens.css` authoring with contrast tool, but enum + architecture stays.

