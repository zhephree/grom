# Config Reorg — Workflow Groups (Reorg B)

**Date:** 2026-11-04  
**Status:** brainstorm locked — ready for Plan  
**Paper:** [devflow — dashboard mockup](https://app.paper.design/file/01M5T3A6WBP5J6FM4PNA94DEFZ/p-1-0) — artboards "Config — Reorg B (Clean)" + "Config — Notes"  
**Related:** `config-left-nav-2026-11-01.md`, `2026-11-04-scan-byoj-verifier.md`, `lib/config.mjs`

## Problem

Config grew by accretion. Scanning mixes discovery + execution + verifiers (~30 inputs), agent/model fields duplicate across `defaults.agent` / `scan.agent` / `defaults.autofixModel` / `scan.model` / per-repo overrides, `Defaults` name is opaque, `hosts` lives in Network while `scanRoots` lives in Scanning, and per-repo detail clones the full form even though overrides are rare. Help text and badges clutter the UI.

## Goals

- Make Config scannable in <10s. Answer "where do I change the model?" exactly once.
- Keep `config.json` shape backward compatible — regroup UI only, no migration.
- Progressive disclosure: sane defaults visible, verifier/daemon/ignore behind Advanced.
- Hybrid AI: centralize agents/models/verifiers in one hub, features show `inherit`.
- Rare overrides: per-repo detail starts as `inherit` (dashed fields), only overridden keys write.

## Non-Goals

- No RBAC / team multi-tenant.
- No new config keys, no validator changes.
- No auto-migration of existing files (load/save already handles `gitea→forgejo`).

## IA — Old → New

| Before (6 + repos) | After (6 + repos as tabs) | Owns (config keys) |
|---|---|---|
| Scanning | **Discovery** | `scanRoots`, `hosts` *(moved from Network)*, `defaults.bugs/scm`, `defaults.autoDiscover/maxAutoDiscovered`, `scan.ignorePatterns` (global) |
| Defaults + Agent + part of Scanning | **Automation** (new hub, black header) | `defaults.agent`, `scan.agent`, `defaults.autofixModel/Timeout`, `scan.model`, `scan.verifierModel/Batch/Endpoint/ApiKeyEnv` |
| Scanning (remainder) | **Scanning** (lean) | `scan.enabled/keepPromoted/limits/daemon`, `scan.categories[*].enabled/schedule/action/minConf` — model/verifier fields removed |
| Notifications | **Notifications** | `notify` global |
| Network | **Network** (infra only) | `serve.host/port/token` |
| Repos | **Repos** | list + detail tabs `Overview / Deploy / Automation / Scan` — inherit-by-default |

Rail order: Source → Intelligence → Platform → Repos
```
Source: Discovery
Intelligence: Automation · Scanning
Platform: Notifications · Network
Repos: 5 most active + More… → /config/repos
```

- Left rail Repos group shows **5 most active repos** (sorted by pending bugs + open PRs, derived from `overview.repos`; fallback `Object.keys(configData.repos)` before overview loads) then **More… →** to full `/config/repos`. Clicking a repo in rail → `/config/repos/:repo` (detail tabs). No number badges (removed per feedback).
- `/config` defaults to `/config/discovery` — no empty "Select a section" state. Active section in rail is Discovery on first load.

## Data Model

- No schema change. `loadConfig()`/`validateConfig()`/`saveConfig()` untouched.
- Save via `PUT /api/config` whole-object. Inherit = delete key / don't write it. Empty input at save = don't write that key (preserve inheritance), not `"" → null`.
- Reads scoped per section: `readDiscovery()`, `readAutomation()`, `readScanning()` merge into payload. Existing `card.querySelector('[data-f]')` pattern stays but scoped per section so hidden fields don't get read.

## Components

### Discovery
- `Scan roots` textarea (one per line). Help: `one per line · depth 4` (only ambiguous help).
- `Hosts` textarea (`host = scm`). Help: `host = scm`.
- `Defaults` card: `bugs` select (black when active), `scm` select, `autoDiscover` switch, `maxAutoDiscovered` input.

### Automation (hub)
- Three columns: Autofix agent (preset pills `claude`/`opencode`/`custom`), Scan agent, Verifier (`jev-1.13`, `leave blank to disable`).
- Row: Models — `autofix: anthropic/claude-haiku-4.5 + 15m`, `scan: agent default` (dashed = inherit).
- Row: Verifier gateway — `endpoint` + `key env` (e.g. `https://openrouter.ai/api/alpha/decisions` + `OPENROUTER_API_KEY`). Help only for verifier blank.

### Scanning (lean)
- Header switch: `Enabled`.
- `Keep promoted in queue` switch + `interval`/`chunk`/`max / tick` inputs.
- `Categories` 4-col table: `Category / On (switch) / Schedule / Action`. `doc-drift: diff + full / PR`, `dead-code: full only / PR`.
- `<details> Advanced` collapsed — verifier overrides per-category, limits, daemon tuning. Categories show inherit via Automation hub (no per-category model inputs in table).

### Repos
- List: `Repo / Path / Deploy (pill) / On (switch)`, filtered, with `+ Add repo`.
- Detail tabs: `Overview` (path, bugs inherit, scm inherit), `Deploy` (type/host/dir), `Automation` (autofix model override, else dashed inherit), `Scan` (dashed inherit). Only overridden field writes key; rest stays inherited.

## UI Rules (from feedback)

- **Booleans → switches.** Any on/off, yes/no, enabled/disabled is a light switch. Checkboxes only for multiselect ≤5 items (not used in Config currently; preset pills are the multiselect analogue).
- **No meaningless labels/badges.** No "3 consumers", "Used by", "no file change", or count pills on rail repos. Former removed from design.
- **Help text only where ambiguous.** Kept: `one per line · depth 4`, `host = scm`, `leave blank to disable`. Everything else bare label + control. Dashed border = inherit (visual, no paragraph).
- **Notes separate from design.** Design notes live only in Paper artboard "Config — Notes", not in the UI.

## URLs & Navigation

- `/config` → redirect `/config/discovery`
- `/config/discovery`, `/config/automation`, `/config/scanning`, `/config/notifications`, `/config/network`
- `/config/repos` (full list), `/config/repos/:repo` (detail, default tab `?tab=overview`, tabs via `?tab=deploy|automation|scan`)
- Legacy: `/config/agent` → redirect `/config/automation`, `/config/scanning` stays.
- Dirty guard: `showDirtyModal()` on rail and on tab switch inside repo detail (same `configDirty` flag, already exists).

## Wiring

- `renderConfig()` still shell: rail + pane + fetch `/api/config` + `/api/agent-presets`.
- Split `renderConfigSection()` into `cfgDiscoveryHtml()`, `cfgAutomationHtml()`, `cfgScanningHtml()`, `cfgReposListHtml()`, `cfgRepoDetailHtml()` with tabs.
- `wireConfigSection()` → `wireDiscovery()`, `wireAutomation()`, `wireScanning()`, `wireRepos()`. Preset sync: two selects (autofix vs scan) each target their column.
- `saveConfigGlobal()` refactored to helpers reading only visible section's non-empty inputs; inherit = omit key. Keep `ctrl+S` + sticky save bar.
- `renderConfigRail()` renders 5 + More list from `overview.repos` sorted by `pendingBugs.length + openPRs.length` desc, capped 5. No badges. Active state via `configSection` + `configRepo`.

## Edge Cases

- Empty `scanRoots` + `hosts` empty → discovery finds nothing — banner "Add a scan root or host mapping" (not validation error).
- Verifier endpoint without model → inline error, block save (existing validator).
- `serve.token` masked `••••` + Generate/Clear behavior unchanged, now isolated in Network card.
- Raw JSON `<details>` at pane bottom on every section, still overrides form only if non-empty (banner warn).
- Sorting for top 5: if `overview` not yet loaded, fallback to alphabetical `Object.keys(configData.repos)`. No badge counts, so no count staleness issue.

## Verification

1. Locate scanRoots, change scan model, edit per-repo deploy in <3 clicks — time it.
2. Changing `scan.model` in Automation updates dashed inherit display in repo Automation tab after save (without editing Scanning).
3. With 13 repos, rail shows 5 + More, full list via More, detail opens with 0 overrides visible and only overridden field writes key (inspect `GET /api/config` after save).
4. Advanced collapsed by default; expanding doesn't lose values.
5. `npm test` + manual `PUT /api/config` with old payload still validates; switching rail/tabs with dirty changes prompts save/discard.
6. Booleans render as switches only; no checkboxes appear for single toggles.

## Paper

- Artboard "Config — Reorg B (Clean)" is the handoff (switches, no badges, Discovery default).
- Artboard "Config — Notes" holds rationale + Mobbin refs (Supabase card grouping, GitHub collapsible groups, OpenAI org→project nav, Cursor hub).
- Old verbose "Config — Reorg B (Workflow Groups)" kept for reference but superseded.

## Next — Plan Agent

When Plan runs (Tab), break into tasks:
1) Rail reorder + Discovery card (move hosts, build cfgDiscoveryHtml)
2) Automation hub (cfgAutomationHtml, two preset wires, gateway)
3) Scanning lean (strip model/verifier, 4-col table, Advanced details)
4) Repos rail top-5 + More + tabbed detail (inherit dashed fields, per-tab wiring)
5) Save refactor (read* helpers, inherit omit) + URL redirects + dirty guard for tabs

