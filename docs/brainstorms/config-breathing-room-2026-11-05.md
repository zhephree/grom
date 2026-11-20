# Config Breathing Room — Design Brief

**Date:** 2026-11-05
**Status:** Approved approach B (Rhythmic Scale + Grouping)
**Scope:** `dashboard/styles/views/config.css` + `dashboard/styles/tokens.css` + minor class tweaks in `dashboard/index.html` `cfg*Html()` strings
**Non-goals:** No schema/validation/save logic changes; no rail/nav rework; not touching queue/pr/repo pages yet.

## Overview

All Config forms feel cramped: labels kiss inputs (4px), cards are 10x12px, pane gap 12px, tables 6x8px cells. Goal is comfortable scannability with moderate scroll increase (~25-30%), small structural tweaks allowed (dividers, grouping), no crazy airy layout.

Covers every config tab: Discovery, Automation, Scanning, Network, Notifications, Repos list, Repo detail (Overview/Deploy/Automation/Scan).

## Architecture

```
config-wrap (flex: rail 220px | pane flex-1)
 └─ config-pane (primary spacing — gap + padding)
    ├─ config-section-head (h2 + meta + switch)
    ├─ config-card (per group)
    │  ├─ config-label (11px mono uppercase)
    │  ├─ config-input / select / textarea
    │  └─ grids: config__grid--2col, config__grid--2col-spaced, config-cols-3, config__grid--2col-roomy
    ├─ config-tabs / config-tab (repo detail)
    ├─ config-overview (two-col)
    ├─ config-advanced (details)
    └─ config-global-save (sticky)
```

No data model change. `configData`, `configSnapshot`, `configSection`, `configTab` unchanged. Purely presentational, class-only (AGENTS.md: no inline styles, semantic vars only, BEM-ish `--modifier` / `is-*`).

## Token Strategy

Add semantic spacing aliases in `tokens.css` two-layer pattern (raw → semantic), e.g.:

```css
--space-xs: 6px; --space-sm: 8px; --space-md: 16px; --space-lg: 24px;
--config-card-padding: 18px 20px;
--config-pane-gap: 24px;
--config-label-gap: 6px;
```

View files reference semantic vars only.

## Detailed Changes (Approach B)

| Area | Before | After |
| :--- | :--- | :--- |
| `config-pane` | `padding:16px 20px; gap:12px` | `padding:24px 28px; gap:24px` |
| `config-card` | `10px 12px` | `18px 20px` + `display:flex; flex-direction:column; gap:16px` |
| `config-card h4` | `0 0 8px` | `0 0 14px` + `padding-bottom:8px` + `border-bottom:1px solid var(--border-default)` for cards >2 fields |
| `.config-label` | `display:block` | `margin:0 0 6px; line-height:14px` |
| `.config-input` | `padding:7px 9px; margin-top:4px` | `padding:9px 12px; margin-top:0` (parent gap handles) |
| `textarea` | `min-height:56-90px` | keep, add `line-height:1.5` |
| `config__grid--2col/23/26` grids | `gap:10px` | `gap:16px` |
| `config-cols-3` | `gap:10px` | `gap:16px` |
| `config-advanced-body` | `10px 12px` | `16px 20px` |
| `config-tabs` | `margin:10px 0 0` | `margin:16px 0 0; gap:4px` |
| `config-tab` | `7px 14px` | `8px 16px` |
| `config-overview` | `gap:16px; padding:16px 20px` | `gap:20px; padding:0` + cols `gap:16px` |
| `config-repo-row` | `9px 10px` | `12px 14px` |
| `config-rail-item` | `7px 10px` | `8px 12px` |
| Scanning tables `config__table-cell/31/32` | `6px 8px / 4px 6px` | `9px 12px / 8px 12px` + `line-height:1.4` (~38px rows) |
| `config-global-save` | `10px 14px` | `12px 16px; gap:16px` |
| Spacers `config__card--spaced` | `12px` | `20px` |
| Spacers `config__section--spaced` | `10px` | `16px` |

Structural: use existing wrappers, add subtle card header divider, ensure `.meta + cfgLabel` combos get 4px top margin. No new DOM depth unless needed.

## Edge Cases

- **Mobile `@980px`**: `utilities.css` stacks `config-wrap` column, rail horizontal scroller. Verify pane padding `24px 16px` at <980, `config__automation-grid` 1fr collapse still works.
- **Tab switching / dirty preservation**: `renderConfigSection()` preserves `detailsOpen`, `dirtySnapshot`, focus, `scrollY` — same IDs/`data-f` keys must remain.
- **Sticky save bar**: increased pane `padding-bottom:32px` so bar doesn't overlap last card.
- **Tables**: `config__table` has `border-radius:8px; overflow:hidden` — larger cell padding must not break `border-collapse`.
- **No inline styles**: changes via classes/semantic vars only.

## Verification

1. Visit every route: `/config/discovery`, `/config/automation`, `/config/scanning`, `/config/network`, `/config/notifications`, `/config/repos`, `/config/repos/<repo>?tab=overview|deploy|automation|scan`.
2. Checklist: labels ≥6px above inputs, cards ≥18px padding, pane ≥24px between cards, table rows ≥36px, no collisions at 320px.
3. Interact: edit field → save bar appears not overlapping; toggle `Scanning > Advanced`; search repos filter.
4. `npm test` passes.
5. Screenshots before/after at 1280px + 390px.

## Handoff

Implementation plan should split into: (a) tokens, (b) pane/cards/labels, (c) grids/tables, (d) QA. Then `Plan` agent can task it.

