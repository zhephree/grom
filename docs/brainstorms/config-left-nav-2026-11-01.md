# Config left-nav redesign — spec

**Date:** 2026-11-01
**Status:** brainstorm → ready for Plan
**Approach:** B — Idiomatic / Left nav inside Config (Linear/Hex/Jira pattern)
**Decisions:** Advanced/Raw JSON folded as collapsed disclosure at bottom of every pane (1a), Hybrid save (2b), Linear density for config-only (3)

---

## 1. Problem

`dashboard/index.html` `renderConfig()` renders `scanRoots` + `Defaults` + `Agent (preset/command/args/cwd)` + `Raw JSON` + every repo card expanded (13 repos × 8 fields) on one scroll. No grouping, no search, ~40 inputs visible. `?repo=` focus only dims; page still huge. Repos editing risks accidental cross-repo edits.

Closest analogs from Mobbin research that solve this: Linear Initiatives, Jira Space configuration, Hex Environment settings, Slite Preferences, incident.io Overview (card grid), Cloudflare AI Gateway (collapsible + sticky save), Kajabi Settings (icon-card directory).

## 2. Goals / Non-goals

**Goals v1:**
- One concern visible at a time. Rail navigation + one pane section.
- Repos searchable, single-repo detail (not 13 forms stacked).
- Preserve existing visual language (mono pills, cards) and `PUT /api/config` contract.
- Deep-linkable: `/config`, `/config/:section`, `/config/repos/:repo`.
- Hybrid save: per-repo save + global sticky bar when >1 section dirty.

**Non-goals v1:**
- No backend/schema change to `config.example.json`.
- No reorder, bulk edit, import/export, audit log, deploy test, per-repo agent override UI (data field exists, hidden).
- No change to Queue/Repos/PRs routes.

## 3. UX — layout

```
Topbar (existing)
#app[data-config-density="linear"] display:flex; gap:0; min-height:60vh
  .config-rail  width:220px; bg:#F9FAFB; border-right:1px solid #E5E7EB; sticky top 0
    group "GENERAL"
      Scanning · Defaults · Agent
    group "REPOS"
      Repos (badge 13) — click goes to list; detail uses back link
    footer: (dropped — rail has no footer in implementation; auth status
    lives in the Network section + auth banner, and "no auth" is stale
    now that serve.token / DEVFLOW_TOKEN auth exists — see SECURITY.md)
  .config-pane flex:1; bg:#FFF; padding:14px
    .config-section-header: title + mono subtitle + save hint
    section body: 1–2 cards max, density Linear (11px mono labels, 8–10px card padding)
    <details id="config-advanced"> Advanced — Raw JSON (optional — overrides form) </details>  — collapsed by default, present on every section
    #config-global-save sticky bottom bar when configDirty (Save config / Discard)
```

Mobile <980px: rail collapses to horizontal tabs (reuse existing @media for .split).

**Sections:**

| id | label | body |
|---|---|---|
| `scanning` | Scanning | scanRoots textarea (one path/line) + help "depth 4, path overrides discovery" |
| `defaults` | Defaults | 2×2 grid: bugs | scm / autoDiscover | maxAutoDiscovered + "Apply to all repos" (existing modal) |
| `agent` | Agent | preset select → autofills command/args/cwd (editable after), placeholders box, command + args (one/line) + cwd |
| `repos` | Repos | list OR detail; list has search input at pane top; detail has full repo form |
| (footer) | Advanced | Raw JSON textarea, banner "non-empty overrides form" |

Default landing: `scanning`. Last visited persisted in localStorage as fallback but URL wins.

## 4. Data model

No change to `config.example.json` shape.

Client state (dashboard/index.html):

```js
let configSection = 'scanning'; // 'scanning'|'defaults'|'agent'|'repos'
let configRepo = null;          // string "owner/repo" when detail, else null
let configDirty = false;
let configSnapshot = null;      // deep clone of fetched j.config for diff
```

Reuse existing: `configData`, `configErrors`, `agentPresetsCache`, `overview.repos` (source of truth for list/counts), `globalRepo` (focus highlight, not dim).

## 5. Routing

Extend `parseUrl` / `buildUrl` / `pushUrl` / `replaceUrl`:

```js
// parse
if (p === '/config') { view='config'; configSection='scanning'; configRepo=null; }
else if (p.startsWith('/config/')) {
  const seg = p.slice(8);
  if (['scanning','defaults','agent','repos'].includes(seg)) { configSection=seg; configRepo=null; }
  else if (seg.startsWith('repos/')) { configSection='repos'; configRepo=decodeURIComponent(seg.slice(6)); }
  else if (seg === 'advanced') { configSection='advanced'; } // not used as rail, but handle legacy
}
// build
else if (view === 'config') {
  if (configSection === 'repos' && configRepo) path='/config/repos/'+encodeURIComponent(configRepo);
  else if (configSection !== 'scanning') path='/config/'+configSection;
  else path='/config';
}
```

`?repo=` global focus rides along unchanged; `setGlobalRepo` remains single writer.

## 6. Components / functions

```js
renderConfig()              // shell: rail + pane container, delegates (no rail footer — see §3)
renderConfigSection(id)
renderConfigScanning()
renderConfigDefaults()
renderConfigAgent()
renderConfigReposList()     // searchable list, enabled toggle inline, row click → detail
renderConfigRepoDetail(repo)// single repo full form (path/merge/deploy*/bugs/scm/priorityLabels/enabled)
renderConfigAdvancedFooter()// <details> Raw JSON — rendered on every pane

saveConfig(opts) // existing PUT /api/config
  // opts.stay=true for per-repo; compute configDirty via JSON diff vs configSnapshot;
  // per-repo button calls saveConfig({stay:true}); global bar calls saveConfig()
```

Reuse selectors: inputs keep `data-f="path|merge|deploy.*|bugs|scm|priorityLabels|enabled"` so `saveConfig` serialization is unchanged.

`renderConfigReposList` reads `overview.repos` for counts; falls back to `Object.keys(configData.repos)` if overview not yet loaded. Preserves input selection + scrollTop like PR filter does.

## 7. Save & dirty behavior (2b hybrid)

- On any input/change, diff current form vs `configSnapshot` → set `configDirty`.
- Per-repo detail has `Save this repo` (`data-save-repo`) — calls `saveConfig({stay:true})`, flashes row `background:#D1FAE5` 800ms, inline `data-save-out` for errors, stays on detail.
- If user edits a second repo or Defaults/Agent without saving, `#config-global-save` sticky bar appears at pane bottom: `Unsaved changes · Save config · Discard`.
- `Save config` does full PUT; success clears `configDirty`, updates `configSnapshot`, hides bar, refreshes `overview` via `load()`.
- `Discard` restores from `configSnapshot` and re-renders.
- Navigating sections while `configDirty` → modal "Unsaved changes — Save / Discard / Cancel" (reuse `modalBox`).

## 8. Styling notes (3 — Linear density)

- `#app[data-config-density="linear"] .card` padding `8–10px` vs `14px` elsewhere; `.mono` labels `11px`/`0.05em` uppercase; rail bg `#F9FAFB`; active rail item `bg:#111;color:#fff` like `.nav-pill.active`.
- Rail items: `div[data-config-section]` with `.active`; badge uses existing `count` pill.
- Repos rows: `border-left:3px solid #111` for focused/active, like current dim but without opacity.
- No new color tokens; reuse `#111`, `#E5E7EB`, `#F9FAFB`, `#059669` for success.

## 9. Edge cases

| case | handling |
|---|---|
| Unknown repo deep-link `/config/repos/bad/repo` | Render "Repo not found · Create entry?" with path prefilled; no 404. Check `overview.repos` + `configData.repos`. |
| Dirty nav away | Modal Save/Discard/Cancel; `replaceUrl` only after choice. |
| Validation error on PUT `{errors:[]}` | Global bar stays; pane `#config-pane-out` shows FEF2F2 card; per-repo also shows inline `data-save-out`. Scroll into view. |
| Raw JSON non-empty | Yellow banner "Raw JSON will override form values"; `payload = JSON.parse(raw)` wins (existing). |
| globalRepo focus | No dimming; highlight matching row + scrollIntoView; search hint "Focused on x — clear header to multi-search". |
| 0 repos | "No repos yet — add scanRoots or create one" + Add repo input → `repos[new]= {}`. |
| overview not loaded | Rail renders from `configData.repos` keys; merges counts diff-safe when overview arrives. |
| priorityLabels bad JSON | Inline red error under field, block save for that repo, don't block other sections. |
| Back/forward popstate | Restore `configSection`/`configRepo` from URL; re-render; preserve pane scroll. |

## 10. Verification

1. `npm test` / `go test` green (dashboard-only change).
2. Manual:
   - `/config` → rail 4 items + repos badge, Scanning open, Advanced collapsed.
   - Switch sections → URL updates (`/config/agent`), refresh persists.
   - Repos search filters live, click row → `/config/repos/owner%2Frepo` detail as single form, per-repo save flashes green.
   - Edit 2 repos without saving → global sticky bar appears.
   - Deep-link `/config/repos/zhephree%2F504comedy` loads detail; back works; popstate restores.
   - Set priorityLabels to invalid JSON → inline error, global save blocked.
   - Raw JSON non-empty banner appears.
3. A11y: rail `role="tab"` + `aria-selected`, pane `aria-labelledby`, Esc closes modal, `<details>` for Advanced is keyboard accessible.

## 11. Tasks for Plan agent (create granular issues)

1. CSS + layout shell — split `renderConfig` into rail/pane, add density overrides, sticky bar hidden.
2. Section renderers — scanning/defaults/agent as separate functions, move "Apply to all" modal wiring.
3. Repos list + detail + search + globalRepo highlight + back nav.
4. Router — extend `parseUrl`/`buildUrl` for `/config/:section` and `/config/repos/:repo`, handle 0-repos and unknown repo.
5. Dirty tracking + hybrid save (per-repo + global bar) + Advanced `<details>` footer + discard modal + manual QA checklist.

## 12. Mobbin references

- Linear Initiatives — https://mobbin.com/screens/26f3f918-526f-4a2d-97dc-efd016b1dcd0
- Jira Space configuration — https://mobbin.com/screens/8822797a-4e34-46d7-89da-62dafed8fb41
- Hex Environment settings — https://mobbin.com/screens/95f35b9a-33ea-4fd5-8f49-1814652b99dc
- Slite Preferences — https://mobbin.com/screens/0bd65060-cd77-4ecb-a35f-1996dd957316
- Cloudflare AI Gateway — https://mobbin.com/screens/b39c9873-09c9-4ab5-906d-94713cd52092
- Microsoft Teams Settings — https://mobbin.com/screens/f6904629-5f3e-4ce0-9fff-a2524964b383
- Hotjar Site information — https://mobbin.com/screens/39e9dbfc-2e91-4220-87cc-20d91c64d4de
- incident.io Overview — https://mobbin.com/screens/f12f3e02-0c13-47da-8369-65164d7c8bc6
- Kajabi Settings grid — https://mobbin.com/screens/e4ace8bd-5026-42eb-ab41-dcc729032ad6
- Cursor Self-hosted Agents — https://mobbin.com/screens/0ea8d2f9-a3a0-4090-b7c0-eac2b5f69f83
