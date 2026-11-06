# Buttons — dimensional CTA v1 (modern 2010s, B medium lift)

Status: design agreed 2026-11-05 — Approach B (idiomatic, tokens → components)
Scope: primary/CTA only, rounded rect, medium lift + depress, buttons only

## Context

Current buttons are flat + pill (`border-radius: 999px`, `1px solid var(--border-default)`, flat `var(--white)` / `var(--black)`).
Refs (user-provided):
- Ember sidebar selected state — subtle inset / top highlight
- Manage subscription / Manage privacy / Buy credits — dark gradient top→bottom, `inset 0 1px 0 rgba(255,255,255,.10-.14)` highlight, `0 1px 2px + 0 4px 12px` lift, radius ~10-12px (not pill)
- Download signed copy (dark) vs Go to platform (light) — heavier outer shadow + gloss, same radius
- Bootstrap 6 `btn-styled` — canonical modern 2010s: `--bs-btn-gradient-start: rgb(255 255 255 / 12.5%)`, `--bs-btn-gradient-end: rgb(0 0 0 / 7.5%)`, `--bs-btn-shadow: 0 1px 2px rgb(0 0 0 / 15%), inset 0 1px 0 rgb(255 255 255 / 10%)`, `--bs-btn-active-shadow: inset 0 2px 4px rgb(0 0 0 / .15)`, border via `color-mix` 10% → 12.5% → 20%.

Goal for devflow: bring that tactile depth to primary CTAs on the white-page dashboard without rebuilding the whole button system.

## Decision — Approach B (idiomatic, recommended)

Do it the devflow way: add semantic tokens in `tokens.css` (raw → semantic), then upgrade only the CTA family in `components.css`. Mirrors Bootstrap's `btn-styled` tokens but scoped to primary. Leave secondary/ghost flat + pill so the contrast validates the direction before v2.

Alternatives considered:
- A Minimal (hardcode rgba in components only) — fast but drifts, no token discipline.
- C Extensible (full `::after` pseudo primitive + `btn--dimensional`) — overkill for "try primary first".

## Scope & non-goals

In (v1):
- Dark CTA family: `.btn.primary` (`devflow next`, `Add repo`, `Login`, `Merge selected →`, `Add repo` modal), `.btn--promote` (`Promote`), `.af-btn` (`Auto-fix`), `.btn--autofix-next` (`Auto-fix next bug →` repo rail), `.merge-btn.is-ready` / `.btn--ready` / `.btn--conflict` (`Merge`, `Mark ready`, `Autofix conflict`). If needed, `.btn--deploy` white-on-black stays flat (exception, black card context).
- Radius: CTA only → `12px` (`--radius-box`). Chips/filters stay `999px`.
- Intensity: B — `0 4px 12px` lift + `inset 0 1px 0 14%` highlight (hover `0 6px 16px`, active `inset 0 2px 4px`).

Out (v1):
- Light/secondary dimensional (`.btn`, `.btn--filter`, `.btn--mini`, `.btn--pr`, `.btn--open-strong` not is-ready, `.btn--copy`) — remain flat + pill.
- Nav `nav-pill.active` bevel, stat cards, inputs — later.
- No JS, no `style=""`, no `el.style.*` (dashboard rule: classes + tokens only).

## Data model — tokens & components

### `dashboard/styles/tokens.css`

Add in raw block if strict `raw → semantic` lint:
```css
--white-fade-12: rgba(255,255,255,0.12);
--white-fade-14: rgba(255,255,255,0.14);
--shadow-sm: rgba(0,0,0,0.15);
--shadow-md: rgba(0,0,0,0.10);
```

Add in semantic block:
```css
--button-cta-radius: var(--radius-box); /* 12px. Alt: var(--radius-control)=10px if tighter */

--button-primary-gradient-top: var(--white-fade-12); /* or rgba(255,255,255,0.12) */
--button-primary-gradient-bottom: rgba(0,0,0,0.07);
--button-primary-highlight: var(--white-fade-14); /* inset 0 1px 0 */

--button-primary-shadow: 0 1px 2px rgba(0,0,0,0.15), 0 4px 12px rgba(0,0,0,0.10), inset 0 1px 0 var(--button-primary-highlight);
--button-primary-shadow-hover: 0 1px 2px rgba(0,0,0,0.16), 0 6px 16px rgba(0,0,0,0.12), inset 0 1px 0 var(--button-primary-highlight);
--button-primary-shadow-active: inset 0 2px 4px rgba(0,0,0,0.18), inset 0 1px 0 rgba(255,255,255,0.06);

--button-primary-border-mix: 10%;
--button-primary-border-hover-mix: 12.5%;
--button-primary-border-active-mix: 20%;
```

### `dashboard/styles/components.css` — CTA dimensional block (append at end, after base `.btn`)

```css
/* CTA dimensional v1 — primary only */
.btn.primary,
.btn--promote,
.af-btn,
.btn--autofix-next:not(.is-off),
.merge-btn.is-ready,
.btn--ready,
.btn--conflict {
  border-radius: var(--button-cta-radius);
  background: linear-gradient(to bottom, var(--button-primary-gradient-top), var(--button-primary-gradient-bottom)), var(--button-primary-background-color);
  border-color: color-mix(in oklch, var(--button-primary-background-color) calc(100% - var(--button-primary-border-mix)), black);
  box-shadow: var(--button-primary-shadow);
  transition: transform 120ms ease, box-shadow 120ms ease, border-color 120ms ease, background 120ms ease;
}
.btn.primary:hover, .btn--promote:hover, .af-btn:hover { border-color: color-mix(in oklch, var(--button-primary-background-color) calc(100% - var(--button-primary-border-hover-mix)), black); box-shadow: var(--button-primary-shadow-hover); }
.btn.primary:active:not(:disabled):not(.is-off):not(.is-busy), .btn--promote:active:not(.is-off) { transform: translateY(1px); box-shadow: var(--button-primary-shadow-active); border-color: color-mix(in oklch, var(--button-primary-background-color) calc(100% - var(--button-primary-border-active-mix)), black); }
.btn.primary:focus-visible { outline: 2px solid var(--blue-600); outline-offset: 2px; }

/* fallbacks & a11y */
.btn.primary { border-color: var(--button-primary-background-color); } /* fallback before color-mix line */
@media (prefers-reduced-motion: reduce) { .btn.primary, .btn--promote, .af-btn, .merge-btn.is-ready { transition: none; transform: none !important; } }
@media (forced-colors: active) { .btn.primary, .btn--promote, .af-btn { box-shadow: none; border: 1px solid CanvasText; } }
```

### `dashboard/styles/views/*.css` — cleanup

Delete `background: var(--black)` / `border-color: var(--black)` from CTA overrides:
- `views/queue.css`: `.btn--promote { background:var(--black) }` → keep only padding/font.
- `views/bug.css`: `.af-btn { background:var(--black); border-color:var(--black) }` → remove paint, keep padding.
- `views/pr.css`: `.merge-btn.is-ready` → remove duplicate.
- `views/repo.css`: `.btn--autofix-next` → remove `background:var(--black)` when not `.is-off`.

Base `.btn` stays `border-radius: var(--radius-pill)` + flat.

## Key interfaces & edge cases

**Cascade order:** default → `:hover:not(:disabled):not(.is-off):not(.is-busy)` (12.5% mix, hover shadow) → `:active` (translateY 1px, active shadow, 20% mix) → `:focus-visible` (blue ring) → `:disabled/.is-off/.is-busy/[disabled]` wins (box-shadow:none, bg var(--gray-100), opacity .6, cursor:not-allowed, transform:none). Place disabled rules last.

**A11y:**
- White on `--black` (#111) with gradient stays ~16:1 (AAA). Hover not light enough to drop.
- Focus: `outline: 2px solid var(--blue-600); outline-offset: 2px` outside 12px radius, not box-shadow, so visible in HCM.
- `prefers-reduced-motion: reduce` → disable transform/transition.
- `forced-colors: active` → `box-shadow:none; border:1px solid CanvasText`.
- `color-mix` fallback: declare `border-color: var(--black)` before `color-mix` line; older browsers use fallback flat border.

**Interaction:**
- `translateY(1px)` on `inline-flex` doesn't reflow siblings or `.row-action` gap. Full-width `Merge` (width:100%) also safe. Don't apply to disabled.
- No `will-change`.

**Visual pitfalls:**
- Pill + inset = tube artifact → why CTA only gets 12px.
- Border + inset double-line: solved by `color-mix` darkening border 10%→20%.
- Dark card (`deploy-card` black) — white CTA there stays flat v1 (exception).
- `bulk-bar.is-active` white button, `queue-row.is-autofix` amber bg — shadows still read but verify amber doesn't swallow `0 4px 12px`; tune down to `0 2px 8px` if needed.

**State collisions:** `is-busy` + `is-ready` + `:hover` simultaneously (autofix running while merge ready). `is-busy`/`is-off` specificity wins; use `:not(.is-busy)` on hover if needed.

## Verification

**Manual visual (light page truth):**
- Queue, PR detail, Repo detail screenshots before/after for each CTA (devflow next, Promote, Auto-fix, Merge).
- Default: top highlight + 0 4px 12px visible on white.
- Hover: grows to 0 6px 16px.
- Active (mousedown hold): depress 1px, outer shadow gone, inset 0 2px 4px.
- Filter/Clear/Copy unchanged (pill + flat).

**Keyboard & a11y:**
- Tab to each CTA → blue ring outside radius.
- HCM emulate, reduced-motion emulate, disabled/off/busy states.

**Browser:**
- Chrome 111+, Safari 16+, FF 113+ → mix works; older → fallback flat border ok.
- Zoom 100/150/200% — inset line stays 1px.

**Lint:**
- `grep -r 'style="' dashboard` → 0
- `grep -r 'background:var(--black)' dashboard/styles/views` no longer hits CTA selectors
- `tokens.css` semantic vars only reference raw (or add raw fades)

## Handoff to Plan

Plan agent should break into tasks:
1. tokens — add raw fades + semantic CTA vars
2. components — add dimensional block + fallbacks + a11y media queries
3. views — strip duplicate paint from CTA overrides
4. manual verify — screenshots + keyboard + HCM + reduced-motion
5. optional — decide `.btn--cta` utility vs 6-selector alias for v2

Open question for v2: dimensional secondary (white) with `--button-secondary-*`, and `nav-pill.active` bevel.

