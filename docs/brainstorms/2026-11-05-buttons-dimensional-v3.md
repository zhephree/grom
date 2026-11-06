# Buttons — dimensional danger/warn v3 (red CTA)

Status: design agreed 2026-11-05 — extends v1+v2 (2026-11-05-buttons-dimensional-v1.md, v2.md)
Scope: solid red/warn CTA dimensional, same family, same depress, 12px rect

## Context

v1 dimensional primary (black) done. v2 dimensional secondary (white paper) scoped. Remaining gap: destructive/warning actions should have same depth language, not flat color. Today red is flat:
- `P1` badge (not button), `is-conflict` row treatment (red border-left, not button), `conflict` buttons are black primary today (`.btn--conflict { background:var(--black) }` was repurposed). No true solid red CTA exists, so flat red would look like the old system when introduced.

Refs same as v1/v2: Manage subscription lift + Download signed copy gloss — works on saturated color too (Bootstrap btn-styled does `color-mix` border on red/accent/etc.). Want red that feels like pressable plastic, not flat alert.

Targets v3:
- **Solid red CTA** — any `.btn.danger` / `.btn--danger` / `.btn.primary.danger` / `.is-conflict.is-cta` for destructive: e.g. `Delete branch`, `Force merge`, `Dismiss + close`, future `Remove repo` confirm. Also `conflict` autofix if you want it red not black.
- **Warn (amber) CTA** — optional `.btn.warn` for `Draft`/`conflict` warn path if you want amber CTA distinct from red. Can share red block with amber tokens — defer if not needed now, but token shape included.
- NOT: pill badges (`P1` red pill), `is-conflict` row tint, outline red — v3 is solid fill only.

## Decision — Approach B again (tokens → components, same geometry, red palette)

Keep exact same geometry as primary: `12px` rect, `gradient top12%→bottom7%`, `inset 0 1px 0` highlight, `0 1px 2px + 0 4px 12px` / hover `0 6px 16px` / active `inset 0 2px 4px + translateY(1px)`. Only palette changes to red (or amber). Hierarchy: primary black heaviest, danger red equally heavy (different hue), secondary white lightest.

Reuse `color-mix(in oklch, bg, black)` for border darkening so border tracks the red, not black.

Alternatives:
- Flat red — cheap, but breaks family (primary dimensional next to flat red looks like two eras).
- Red with no gradient — reads as alert, not button.
- Same lift as secondary (softer) — would make danger feel weaker than white, wrong.

## Data model — tokens & components

### `dashboard/styles/tokens.css`

Raw (if strict):
```css
--red-fade-highlight: rgba(255,255,255,0.16);
```

Semantic — danger (solid):
```css
--button-danger-background: var(--red-600); /* #DC2626 */
--button-danger-background-hover: var(--red-600); /* keep same, border does work; alt: color-mix 95% */
--button-danger-gradient-top: rgba(255,255,255,0.12);
--button-danger-gradient-bottom: rgba(0,0,0,0.08);
--button-danger-highlight: rgba(255,255,255,0.16); /* a touch more than black's 0.14 to read on saturated red */
--button-danger-shadow: 0 1px 2px rgba(0,0,0,0.16), 0 4px 12px rgba(0,0,0,0.12), inset 0 1px 0 var(--button-danger-highlight);
--button-danger-shadow-hover: 0 1px 2px rgba(0,0,0,0.16), 0 6px 16px rgba(0,0,0,0.14), inset 0 1px 0 var(--button-danger-highlight);
--button-danger-shadow-active: inset 0 2px 4px rgba(0,0,0,0.22), inset 0 1px 0 rgba(255,255,255,0.08);
--button-danger-border-mix: 10%;
--button-danger-border-hover-mix: 12.5%;
--button-danger-border-active-mix: 20%;
--button-danger-radius: var(--button-cta-radius); /* 12px */

--button-danger-text: var(--white);
```

Semantic — warn (optional, amber solid):
```css
--button-warn-background: var(--amber-500); /* #F59E0B or var(--amber-600) if you want darker */
--button-warn-gradient-top: rgba(255,255,255,0.14);
--button-warn-gradient-bottom: rgba(0,0,0,0.06);
--button-warn-highlight: rgba(255,255,255,0.20);
--button-warn-shadow: 0 1px 2px rgba(0,0,0,0.14), 0 4px 12px rgba(0,0,0,0.10), inset 0 1px 0 var(--button-warn-highlight);
--button-warn-shadow-hover: 0 1px 2px rgba(0,0,0,0.14), 0 6px 16px rgba(0,0,0,0.12), inset 0 1px 0 var(--button-warn-highlight);
--button-warn-shadow-active: inset 0 2px 4px rgba(0,0,0,0.18), inset 0 1px 0 rgba(255,255,255,0.10);
--button-warn-border-mix: 10%;
--button-warn-radius: var(--button-cta-radius);
--button-warn-text: var(--black); /* or var(--amber-800) if you keep amber-500 bg — check contrast. Black text on F59E0B passes. */
```

Text choice: red-600 (#DC2626) with white text passes ~5.2:1 (AA). Amber-500 (#F59E0B) with black text passes ~9:1. If you use amber-500 with white text it fails — use black/amber-800.

### `dashboard/styles/components.css` — danger/warn block (append after v2)

```css
/* Danger dimensional v3 — solid red */
.btn.danger, .btn--danger, .btn.primary.danger,
.btn--conflict.is-cta, .btn.danger.is-ready {
  border-radius: var(--button-danger-radius);
  color: var(--button-danger-text);
  background: linear-gradient(to bottom, var(--button-danger-gradient-top), var(--button-danger-gradient-bottom)), var(--button-danger-background);
  border-color: color-mix(in oklch, var(--button-danger-background) calc(100% - var(--button-danger-border-mix)), black);
  box-shadow: var(--button-danger-shadow);
  transition: transform 120ms ease, box-shadow 120ms ease, border-color 120ms ease, background 120ms ease;
}
.btn.danger:hover { border-color: color-mix(in oklch, var(--button-danger-background) calc(100% - var(--button-danger-border-hover-mix)), black); box-shadow: var(--button-danger-shadow-hover); }
.btn.danger:active:not(:disabled):not(.is-off) { transform: translateY(1px); box-shadow: var(--button-danger-shadow-active); border-color: color-mix(in oklch, var(--button-danger-background) calc(100% - var(--button-danger-border-active-mix)), black); }
.btn.danger:focus-visible { outline: 2px solid var(--blue-600); outline-offset: 2px; }
/* fallback before color-mix */
.btn.danger { border-color: var(--red-600); }

/* Warn dimensional — optional, same shape */
.btn.warn { border-radius: var(--button-warn-radius); color: var(--button-warn-text); background: linear-gradient(to bottom, var(--button-warn-gradient-top), var(--button-warn-gradient-bottom)), var(--button-warn-background); border-color: color-mix(in oklch, var(--button-warn-background) calc(100% - var(--button-warn-border-mix)), black); box-shadow: var(--button-warn-shadow); }
.btn.warn:hover { box-shadow: var(--button-warn-shadow-hover); }
.btn.warn:active:not(:disabled) { transform: translateY(1px); box-shadow: var(--button-warn-shadow-active); }
.btn.warn:focus-visible { outline: 2px solid var(--blue-600); outline-offset: 2px; }

@media (prefers-reduced-motion: reduce) { .btn.danger, .btn.warn { transition: none; transform: none !important; } }
@media (forced-colors: active) { .btn.danger, .btn.warn { box-shadow: none; border: 1px solid CanvasText; } }
```

No views paint to strip yet (no solid red buttons exist). When you add a destructive modal CTA, use `<button class="btn danger">Delete</button>` — gets depth for free.

Alias note: if you want existing `.btn--conflict` (currently black) to become red dimensional, just add `.btn--conflict` to danger selector list and change its `background` token to `--button-danger-background`. Document as one-line decision at implementation.

## Key interfaces & edge cases

**Palette:** Gradient `white12%→black8%` on red produces richer gloss than on black; highlight `16%` vs `14%` reads. Shadow `0.16/0.12` slightly stronger than primary's `0.15/0.10` because red scatters less — tune by eyeballing on white page.

**Contrast & a11y:**
- Red CTA white text on #DC2626 → 5.2:1 passes AA for 13px semibold (you're 13px/600). Hover border darkens, not bg, so contrast holds.
- Amber warn: F59E0B + black text → 9:1 passes; if you use white text on amber it fails — stick to black/amber-800.
- Focus ring same blue `2px offset` on white page; on red background ring still visible (blue on red is distinct).
- `prefers-reduced-motion` disables depress; `forced-colors` → CanvasText border.
- `color-mix` fallback `border-color: var(--red-600)` before mix line.

**Hierarchy:** Danger red equals primary black in weight (`0 4px 12px`), both heavier than secondary white (`0 2px 8px`). When black `Promote` and red `Force delete` appear in same view (unlikely), they tie — that's fine, hue separates.

**No pill conflict:** Badges (`P1` pill) stay flat red — not buttons, not dimensional. Don't style `.badge` or `.pill--p1` with these tokens.

## Verification

- Add a temp `Danger` button in queue toolbar next to `Filter`/`Refresh` for screenshot, then remove — or keep in story if you gate it behind `#dangerPreview`.
- Check: default red gloss + highlight visible on white, hover `0 6px 16px`, active depress 1px + inset 2px 4px.
- Keyboard Tab → blue ring outside 12px.
- HCM + reduced-motion + disabled (opacity .6, shadow none).
- Contrast checker: red-600/white 5.2:1, amber-500/black 9:1.

## Handoff to Plan

Plan tasks on top of v1+v2:
1. tokens — add `--button-danger-*` (+ `--button-warn-*` optional)
2. components — add danger/warn block + a11y queries
3. optional — migrate `.btn--conflict` black → danger red if desired (one-line)
4. verify — temp danger button screenshot + HCM + keyboard

v1 primary + v2 secondary + v3 danger completes the dimensional family.

