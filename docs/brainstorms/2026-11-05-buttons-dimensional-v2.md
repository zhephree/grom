# Buttons — dimensional secondary v2 (Filter / Cancel / Refresh etc.)

Status: design agreed 2026-11-05 — extends v1 (2026-11-05-buttons-dimensional-v1.md)
Scope: light/neutral buttons dimensional, softer than primary, rect, depress

## Context

v1 shipped dimensional primary/CTA (`.btn.primary`, `.btn--promote`, `.af-btn`, `.merge-btn.is-ready`, etc.) — `12px` rect, `linear-gradient(white12% → black7%)` + `inset 0 1px 0 14%` + `0 1px 2px + 0 4px 12px`, hover `0 6px 16px`, active `translateY(1px) + inset 0 2px 4px`. Kept secondary flat + pill.

v1 "perfect" → expand to remaining buttons so the page doesn't have two button languages.

Targets v2 (all currently flat pill white/muted):
- Toolbar: `Refresh` (#refreshBtn), `Filter` (.btn--filter), `Back` / `← Queue` / `← Repos` (plain .btn)
- Filter panels: `All` (.btn--tiny), `Clear` / `Clear filters` (.btn--clear), search clear
- Modals/bars: `Cancel` (.btn), `Copy` (.btn--copy), `Open` (.btn--open), `View on GitHub` (.btn)
- Row actions: `Open →` (.btn--open-strong when not is-ready), `Review →` white variant (.btn--review-pr), `Dismiss` (.btn--mini), `PR #n →` (.btn--pr)
- Also: `.btn--filter` (muted bg), `.btn.small/.btn--slim/.btn--tiny` size variants

Badges (`P1`/`P2` pills) stay pill — not buttons.

Background context: white (`--surface-background`) and muted `#F9FAFB` (`--surface-muted-background`). On muted, drop shadow is less visible → need subtler shadow, not stronger.

## Decision — Approach B again (tokens → components, softer)

Mirror v1's idiomatic pattern, but new `--button-secondary-*` tokens with softer lift. All non-primary buttons go same `12px` rect (`--button-secondary-radius` = `--button-cta-radius`) so primary + secondary share family; hierarchy is color + shadow weight, not shape.

Intentionally softer than primary:
- Primary: `0 4px 12px` / hover `0 6px 16px` (medium, target refs)
- Secondary: `0 1px 2px + 0 2px 8px` / hover `0 3px 10px` — reads as paper, not plastic. Primary still heaviest when side-by-side in `.row-action` (e.g. `PR #n →` + `Open →` next to `Promote`).

Alternatives:
- A Minimal — hardcode rgba/box-shadow in views — drifts.
- Equal lift — parity shadow makes secondary compete with CTA.
- Keep pill for secondary — leaves two radii, capped highlight looks tubular.

## Data model — tokens & components

### `dashboard/styles/tokens.css`

Raw (if strict lint):
```css
--white-fade-95: rgba(255,255,255,0.95);
--shadow-sec-sm: rgba(0,0,0,0.08);
--shadow-sec-md: rgba(0,0,0,0.06);
```

Semantic:
```css
--button-secondary-radius: var(--button-cta-radius); /* 12px — shared family. Alt: var(--radius-control)=10px */

--button-secondary-gradient-top: #FFFFFF;
--button-secondary-gradient-bottom: var(--surface-muted-background); /* #F9FAFB — subtle paper gradient, not gray-100 */

--button-secondary-highlight: rgba(255,255,255,0.95); /* stronger than primary's 14% because base is white */

--button-secondary-shadow: 0 1px 2px rgba(0,0,0,0.08), 0 2px 8px rgba(0,0,0,0.06), inset 0 1px 0 var(--button-secondary-highlight);
--button-secondary-shadow-hover: 0 1px 2px rgba(0,0,0,0.08), 0 3px 10px rgba(0,0,0,0.08), inset 0 1px 0 var(--button-secondary-highlight);
--button-secondary-shadow-active: inset 0 1.5px 3px rgba(0,0,0,0.12), inset 0 1px 0 rgba(255,255,255,0.55);

--button-secondary-border-mix: 6%;        /* lighter than primary's 10% */
--button-secondary-border-hover-mix: 8%;
--button-secondary-border-active-mix: 14%;

--button-secondary-border-color: var(--border-default); /* fallback before color-mix */
```

For `.btn--filter` which starts muted (`--surface-muted-background`), gradient can be `muted → gray-100` with same shadows — still paper, or just inherit secondary and accept white-on-muted pop. Choice: keep secondary white even for Filter (cleaner, filter toolbar already muted bg) — or add `--button-filter-*` if muted reads too bright.

Tiny variant adjustment: `.btn--tiny` keeps same shadows — at `2px 6px` padding the shadow scale is fine; if chunky, reduce to `0 1px 2px` only for `--tiny` (optional).

### `dashboard/styles/components.css` — secondary dimensional block

Append after v1 block:
```css
/* Secondary dimensional v2 — neutral/white family (softer than primary) */
/* Covers plain .btn plus all neutral aliases; :not(.primary) keeps CTA untouched */
.btn:not(.primary):not(.btn--promote):not(.af-btn):not(.btn--autofix-next):not(.merge-btn),
.btn--filter, .btn--clear, .btn--tiny, .btn--slim,
.btn--copy, .btn--open, .btn--open-strong:not(.is-ready):not(.is-conflict),
.btn--mini, .btn--pr, .btn--review-pr,
.btn--diag, .btn--add, .btn--deploy:not(.btn--rail-light) {
  border-radius: var(--button-secondary-radius);
  background: linear-gradient(to bottom, var(--button-secondary-gradient-top), var(--button-secondary-gradient-bottom)), var(--button-background-color);
  border-color: color-mix(in oklch, var(--border-default) calc(100% - var(--button-secondary-border-mix)), black);
  box-shadow: var(--button-secondary-shadow);
  transition: transform 120ms ease, box-shadow 120ms ease, border-color 120ms ease, background 120ms ease;
}
.btn:not(.primary):hover, .btn--filter:hover, .btn--mini:hover { border-color: color-mix(in oklch, var(--border-default) calc(100% - var(--button-secondary-border-hover-mix)), black); box-shadow: var(--button-secondary-shadow-hover); background: linear-gradient(to bottom, var(--button-secondary-gradient-top), var(--button-secondary-gradient-bottom)), var(--button-background-hover-color); }
.btn:not(.primary):active:not(:disabled):not(.is-off):not(.is-busy),
.btn--filter:active { transform: translateY(1px); box-shadow: var(--button-secondary-shadow-active); border-color: color-mix(in oklch, var(--border-default) calc(100% - var(--button-secondary-border-active-mix)), black); }
.btn:not(.primary):focus-visible, .btn--filter:focus-visible { outline: 2px solid var(--blue-600); outline-offset: 2px; }

/* fallbacks & a11y — placed before color-mix lines in actual sheet */
.btn:not(.primary) { border-color: var(--border-default); }
@media (prefers-reduced-motion: reduce) { .btn, .btn--filter, .btn--mini, .btn--pr { transition: none; transform: none !important; } }
@media (forced-colors: active) { .btn, .btn--filter, .btn--mini { box-shadow: none; border: 1px solid CanvasText; } }

/* Keep size paddings from views/components — only paint changed */
/* Retain disabled wins: place :disabled/.is-off/.is-busy after hover/active */
```

Chose explicit alias list over pure `:not(.primary)` so future `.badge` pills or `.pill--*` aren't accidentally hit; still includes bare `.btn` for Refresh/Cancel/Back.

For `views/*.css` cleanup — same as v1: strip any remaining `background:var(--white)` / `border:1px solid...` paint overrides for these selectors if they duplicate; leave layout/padding.

Dark exception: `.btn--deploy` white-on-black rail and `.bulk-bar.is-active .btn` white-on-black stay flat v1 exception (dark card) — already excluded via `:not(.btn--rail-light)`.

## Key interfaces & edge cases

**Hierarchy wins:** When `row-action` has `PR #n → (.btn--pr white)` + `Dismiss (.btn--mini white)` + `Open → (.btn-review white-or-black)` next to `Promote (.btn--promote black)` — primary's `0 4px 12px` must visually outweigh secondary's `0 2px 8px`. Verified by putting them in same flex gap:6 row; color (black vs white) already does 60% of work, shadow does rest.

**Background pairs:**
- White page (`--surface-background`): secondary white gradient `white→F9FAFB` reads as paper edge.
- Muted strip (`queue-controls`, `filter-panel`, `table-head` on #F9FAFB): secondary white button's `0 2px 8px` is subtler — still visible because highlight `inset 0 1px 0 white95` lifts edge. If washed out, bump `shadow-md` to `0.07` — don't go to primary's `0.10`.

**Cascade:** default → hover (8% mix, hover shadow, bg hover) → active (1px depress + inset 1.5px 3px, 14% mix) → focus-visible (blue ring) → disabled wins (`box-shadow:none; background:var(--gray-100); opacity .45/.6; cursor:not-allowed; transform:none`). Place disabled after hover/active.

**A11y — same as v1, plus:**
- White button text `var(--text-primary)` (#111) on white→F9FAFB gradient passes 15:1.
- Blue ring on white still ≥3:1 UI.
- `forced-colors` → shadow none, border CanvasText.
- `prefers-reduced-motion` → disable transform/transition for all secondary.
- `color-mix` fallback: `border-color: var(--border-default)` before mix line.

**Tiny/mini:** `.btn--tiny` (2px 6px, 10px font) with same shadow can look heavy at small scale. If eyeball says chunky, add override: `.btn--tiny { --button-secondary-shadow: 0 1px 2px rgba(0,0,0,0.08), inset 0 1px 0 var(--button-secondary-highlight); }` (drop outer `0 2px 8px` for tiny only).

**Filter specifics:** `.btn--filter` already `background:var(--surface-muted-background)` — switching to white dimensional will pop more in toolbar; intentional (filter is action). If you prefer it to stay muted, add `--button-filter-gradient: muted → gray-100` variant — note as decision point at implementation.

## Verification

- Queue toolbar: `Refresh` + `Filter` side-by-side — both rect 12px, filter slightly muted or white per choice, hover lifts to 3px 10px, active depress 1px.
- Filter panel: `All` (tiny) + `Clear` — tiny still rect, not pill; check small-scale shadow not chunky.
- Row action: `PR #n →` / `Dismiss` vs `Promote` (primary) — primary heavier.
- Modal: `Cancel` (secondary white) next to `Merge 3 PRs` (primary black) or `Add repo` modal — hierarchy clear, secondary paper, primary plastic.
- PR detail: `View on GitHub`, `Copy` path chip button — secondary paper.
- Keyboard Tab through each → blue ring outside 12px.
- HCM, reduced-motion, disabled (is-off/is-busy) → no shadow, no transform.

## Handoff to Plan

Plan tasks (on top of v1 done):
1. tokens — add `--button-secondary-*` + `--button-secondary-radius`
2. components — add secondary block + tiny tweak + a11y queries
3. views — strip duplicate paint for secondary selectors (queue/pr/repo/bug)
4. decide — Filter stays muted gradient vs white (pick one, document)
5. manual verify — screenshots toolbar/panel/row/modal + HCM + reduced-motion

Open for v3: danger/warn CTA (`--button-danger-*` red dimensional) if needed.

