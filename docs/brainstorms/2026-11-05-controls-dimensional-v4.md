# Controls — dimensional selects + switch thumb v4

Status: design agreed 2026-11-05 — extends buttons v1-v3 (2026-11-05-buttons-dimensional-v1.md, v2.md, v3.md)
Scope: selects dimensional (paper family, 10px) + switch thumb dimensional + track recession, a11y-first

## Context

Buttons v1-v3 shipped dimensional family (primary black 12px 0 4px 12px, secondary white 12px 0 2px 8px, danger red). Controls left flat:
- **Selects:** `.repo-select` (topbar All repos — pill 999px, gray-100, svg chevron), `.filter-select` / `.sort-select` (8px white), `select.config-input` (8px white, svg chevron). Hover only `border-color`.
- **Switch:** `.switch-slider` track flat gray-200/black active, thumb `::before` flat white 14px circle `0 1px 2px` shadow. No gloss, track not recessed.

Goal: same 2010s paper language as secondary buttons, but tuned per control. User green-lit track changes. A11y is decision driver.

## Decision — Approach B (idiomatic, a11y + best practice)

Best-practice pick per delegation:
- **All selects → 10px rect (`var(--radius-control)`), not 12px, not pill/8px.** Why: buttons stay 12px (`--radius-box`) as most prominent CTA; selects/inputs at 10px read as same family but 2px tighter → fits dense filter-panel/config forms without chunky 12px on `2px 6px` tiny selects, yet not as tight as old 8px. Keeps one rounded-rect language, avoids pill tubular highlight, maintains rhythm without competing with CTA. A11y: larger than 8px improves focus-ring clearance; still generous click target. If eyeball says topbar `repo-select` wants 12px to match primary, bump that one to `--radius-box` locally — but default to 10px everywhere.
- **`repo-select.focused` (black) → secondary soft lift, not primary heavy.** Per delegation, even black active stays paper-weight `0 2px 8px` + secondary highlight logic (white14% on black) so it doesn't out-punch primary CTAs in same topbar (`devflow next` primary sits next to it). Color does hierarchy (black vs white), not shadow weight.
- **Switch:** thumb is raised, track is recessed groove (ok per user). Thumb gets primary-like lift but smaller; track gets `inset` shadows.

Alternatives:
- All 12px — consistent but chunky in filter panel tiny selects.
- Keep pill for selects — leaves two radii post-buttons, bad family.
- Track flat + thumb lift only — sticker effect, not groove.

## Data model — tokens & components

### `dashboard/styles/tokens.css`

Raw if strict:
```css
--white-fade-thumb: rgba(255,255,255,0.95);
--shadow-select-sm: rgba(0,0,0,0.08);
--shadow-select-md: rgba(0,0,0,0.06);
--shadow-track-inset: rgba(0,0,0,0.14);
--shadow-thumb-outer: rgba(0,0,0,0.16);
```

Semantic — selects (secondary paper, select-specific names so tweak doesn't drift buttons):
```css
--select-radius: var(--radius-control); /* 10px — my pick per a11y/best practice. Buttons stay 12px. */
--select-gradient-top: #FFFFFF;
--select-gradient-bottom: var(--surface-muted-background); /* F9FAFB */
--select-highlight: rgba(255,255,255,0.95);
--select-shadow: 0 1px 2px rgba(0,0,0,0.08), 0 2px 8px rgba(0,0,0,0.06), inset 0 1px 0 var(--select-highlight);
--select-shadow-hover: 0 1px 2px rgba(0,0,0,0.08), 0 3px 10px rgba(0,0,0,0.08), inset 0 1px 0 var(--select-highlight);
--select-shadow-active: inset 0 1.5px 3px rgba(0,0,0,0.12), inset 0 1px 0 rgba(255,255,255,0.55);
--select-shadow-focused: 0 0 0 3px var(--dark-fade-08), var(--select-shadow); /* focus ring composes */
--select-border-mix: 6%;
--select-border-hover-mix: 8%;
--select-border-active-mix: 14%;
--select-border-color: var(--border-default); /* fallback before color-mix */
```

For `repo-select.focused` (black) variant — reuse danger/primary highlight logic but with secondary shadow weight:
```css
--select-focused-gradient-top: rgba(255,255,255,0.10);
--select-focused-gradient-bottom: rgba(0,0,0,0.06);
--select-focused-highlight: rgba(255,255,255,0.14);
--select-focused-shadow: 0 1px 2px rgba(0,0,0,0.10), 0 2px 8px rgba(0,0,0,0.08), inset 0 1px 0 var(--select-focused-highlight);
```

Semantic — switch:
```css
--switch-track-radius: var(--radius-pill); /* keep pill — track is pill */
--switch-track-background-off: var(--gray-200); /* keep, but add depth */
--switch-track-border-off: var(--gray-300);
--switch-track-inset-shadow: inset 0 1px 3px rgba(0,0,0,0.14), inset 0 1px 0 rgba(0,0,0,0.06);
--switch-track-active-background: var(--black);
--switch-track-active-inset: inset 0 1px 2px rgba(0,0,0,0.28), inset 0 1px 0 rgba(255,255,255,0.06);

--switch-thumb-size: 14px;
--switch-thumb-gradient-top: #FFFFFF;
--switch-thumb-gradient-bottom: #F9FAFB;
--switch-thumb-highlight: rgba(255,255,255,0.98);
--switch-thumb-shadow: 0 1px 2px rgba(0,0,0,0.16), 0 3px 8px rgba(0,0,0,0.12), inset 0 1px 0 var(--switch-thumb-highlight);
--switch-thumb-shadow-active: 0 1px 2px rgba(0,0,0,0.16), inset 0 1px 1px rgba(0,0,0,0.08);
--switch-thumb-shadow-checked: 0 1px 2px rgba(0,0,0,0.20), 0 3px 8px rgba(0,0,0,0.16), inset 0 1px 0 var(--switch-thumb-highlight);
```

### `dashboard/styles/components.css` — selects + switch

Selects — dimensional (all three selectors, unified):
```css
/* Selects dimensional v4 — paper family, 10px */
.repo-select, .filter-select, .sort-select, select.config-input {
  border-radius: var(--select-radius);
  background-color: var(--button-background-color); /* fallback */
  background-image: linear-gradient(to bottom, var(--select-gradient-top), var(--select-gradient-bottom)), var(--button-background-color);
  /* chevron must stay on top — declare as second background layer */
  background: linear-gradient(to bottom, var(--select-gradient-top), var(--select-gradient-bottom)), var(--button-background-color);
  border-color: color-mix(in oklch, var(--select-border-color) calc(100% - var(--select-border-mix)), black);
  box-shadow: var(--select-shadow);
  transition: transform 120ms ease, box-shadow 120ms ease, border-color 120ms ease, background 120ms ease;
}
/* keep svg chevron — layer it */
.repo-select, select.config-input, .sort-select {
  background-image: url("data:image/svg+xml,..."), linear-gradient(to bottom, var(--select-gradient-top), var(--select-gradient-bottom));
  background-repeat: no-repeat, no-repeat;
  background-position: right 8px center, 0 0;
  background-size: 12px, auto;
}
.repo-select:hover, .filter-select:hover, select.config-input:hover { border-color: color-mix(in oklch, var(--select-border-color) calc(100% - var(--select-border-hover-mix)), black); box-shadow: var(--select-shadow-hover); }
.repo-select:active, .filter-select:active { transform: translateY(0.5px); box-shadow: var(--select-shadow-active); border-color: color-mix(in oklch, var(--select-border-color) calc(100% - var(--select-border-active-mix)), black); }
.repo-select:focus-visible, .filter-select:focus-visible, select.config-input:focus-visible { outline: 2px solid var(--blue-600); outline-offset: 2px; box-shadow: var(--select-shadow-focused); }
.repo-select:disabled, .filter-select:disabled { box-shadow: none; opacity: .55; cursor: not-allowed; transform: none; }

/* repo-select focused (black) — secondary weight, not primary heavy */
.repo-select.focused {
  border-radius: var(--select-radius);
  background: linear-gradient(to bottom, var(--select-focused-gradient-top), var(--select-focused-gradient-bottom)), var(--black);
  border-color: color-mix(in oklch, var(--black) calc(100% - var(--select-border-mix)), black);
  color: var(--white);
  box-shadow: var(--select-focused-shadow);
}
/* fallback before color-mix */
.repo-select, .filter-select { border-color: var(--border-default); }
@media (prefers-reduced-motion: reduce) { .repo-select, .filter-select, select.config-input { transition: none; transform: none !important; } }
@media (forced-colors: active) { .repo-select, .filter-select, select.config-input { box-shadow: none; border: 1px solid CanvasText; } }
```

Note: exact `background` shorthand for chevron + gradient needs testing — ensure gradient doesn't overwrite svg. Use `background-image: url(...), linear-gradient(...)` order (svg first = top).

Switch — thumb dimensional + track recession:
```css
/* Switch track — recessed groove */
.switch-slider {
  background: var(--switch-track-background-off);
  border: 1px solid var(--switch-track-border-off);
  border-radius: var(--switch-track-radius);
  box-shadow: var(--switch-track-inset-shadow);
  transition: background .2s ease, border-color .2s ease, box-shadow .2s ease;
}
.switch input:checked + .switch-slider {
  background: var(--switch-track-active-background);
  border-color: var(--switch-track-active-background);
  box-shadow: var(--switch-track-active-inset);
}

/* Thumb — dimensional raised */
.switch-slider:before {
  width: var(--switch-thumb-size); height: var(--switch-thumb-size);
  background: radial-gradient(40% 30% at 30% 22%, var(--switch-thumb-gradient-top) 0%, var(--switch-thumb-gradient-bottom) 100%);
  border-radius: 50%;
  box-shadow: var(--switch-thumb-shadow);
  border: 1px solid rgba(0,0,0,0.06);
  transition: transform .2s ease, box-shadow .15s ease;
}
.switch-slider:active:before { box-shadow: var(--switch-thumb-shadow-active); transform: translateX(0) scale(0.96); } /* press */
.switch input:checked + .switch-slider:before { transform: translateX(16px); box-shadow: var(--switch-thumb-shadow-checked); }
.switch input:checked + .switch-slider:active:before { transform: translateX(16px) scale(0.96); }
.switch input:focus-visible + .switch-slider { outline: 2px solid var(--blue-600); outline-offset: 2px; }
.switch input:disabled + .switch-slider { opacity: .5; cursor: not-allowed; box-shadow: none; }
.switch input:disabled + .switch-slider:before { box-shadow: 0 1px 2px rgba(0,0,0,0.12); }

@media (prefers-reduced-motion: reduce) { .switch-slider, .switch-slider:before { transition: none; } }
@media (forced-colors: active) { .switch-slider { box-shadow: none; } .switch-slider:before { box-shadow: none; border: 1px solid CanvasText; } }
```

Keep `width:36px height:20px` — thumb 14px leaves 2px inset, recession shows ring around thumb.

For `views` — strip any duplicate `background:var(--gray-100)` / `background:var(--white)` paint for selects if they override; keep padding/font. No JS.

## Key interfaces & edge cases

**Radius choice rationale (my pick):** All selects 10px (`--radius-control`) not 12px — buttons stay 12px CTA hierarchy, selects slightly tighter for dense filter/config forms (filter-panel has 3 selects + input + pills in 120px height). A11y: 10px still clears 2px focus-offset ring; 8px→10px improves distinguishability without chunky 12px on `2px 6px` tiny label. If topbar `repo-select` feels small next to `12px` primary `devflow next`, allow local override to `--radius-box` — note as tweak, not default.

**A11y:**
- Focus: same blue `2px offset` as buttons — on white page, contrast ≥3:1 UI. Select `focus-visible` adds `--dark-fade-08` 3px spread + shadow so keyboard users see both ring and depth.
- Contrast: white→F9FAFB gradient with `text-secondary` (#374151) on select → 10:1 passes. Black focused repo-select white text on black+gradient → 16:1.
- `forced-colors`: shadows off, border CanvasText, thumb border visible.
- `prefers-reduced-motion`: disable transform/transition for selects + switch thumb.
- Disabled: `opacity .5-.55`, `cursor-not-allowed`, no shadow.

**Depth language:**
- Select hover `0 3px 10px` vs primary `0 6px 16px` — select lighter, doesn't compete when `Filter` button (12px 0 2px 8px) sits next to `Repo` select (10px 0 2px 8px) in same toolbar.
- Track recession `inset 0 1px 3px .14` makes groove; thumb lift `0 3px 8px` pops above. On black active track, thumb shadow `0.20/0.16` slightly stronger so white thumb still floats.

**Chevron stacking:** `background-image: url(svg), linear-gradient` — svg must be first layer (top). Ensure `appearance:none` stays, `padding-right:28px/32px` keeps text clear. Tested pattern: `background-image` order matters; fallback if linear gradient hides svg, split to `background-image` + `background-color`.

**Hit area:** Selects keep `padding:3px 28px 3px 10px` etc. — 10px radius doesn't clip chevron at `right 8px center`. Verify `select.config-input` in config pane (dense) still legible at 10px.

**Switch thumb press:** `:active:before { scale(0.96) }` gives squish, not translateY — switch slides, not depresses. Keep `transform: translateX(16px) scale(0.96)` on checked active so it doesn't jump back.

## Verification

- Topbar: `All repos` select (default gray-100 muted) vs `Filter` button — both rect, select 10px, button 12px, family but hierarchy clear. Hover both lifts (select 3px 10px, button 3px 10px similar) — okay because color differs (gray-100 vs white). Active select 0.5px nudge.
- Filter panel: `Sort: P1 → P3` + repo `All` + search + `Sort select` — all 10px, not pill, dense but not chunky. Tiny `All` button next to selects — button 12px vs select 10px subtle diff acceptable.
- Config: `select.config-input` in repo/detail forms — 10px, gradient paper, white text readable, chevron crisp.
- `repo-select.focused` black — depth visible as subtle white14% highlight + 2px 8px, not heavy primary 4px 12px — verify next to `devflow next` primary that primary is clearly heaviest.
- Switch: off track recessed groove visible, thumb glossy radial + 3px 8px float. On/off toggle — thumb slides 16px, shadow persists on black track slightly stronger. Focus ring blue outside pill. Disabled 50% opacity. HCM → no shadows, thumb border CanvasText.
- Keyboard Tab through selects + Tab to switch (space to toggle) → blue rings.

## Handoff to Plan

Tasks on top of v1-v3:
1. tokens — add `--select-*` + `--switch-*` (radius, gradients, shadows, mixes)
2. components — adds selects dimensional block (all 4 selectors) + chevron layering + focused black variant + switch track/thumb upgrade
3. views — strip duplicate paint for selects (config.css `select.config-input:hover` border-color only keep as hover mix, queue.css .filter-select bg)
4. verify — screenshots toolbar / filter-panel / config select + switch off/on + HCM + reduced-motion + keyboard

Open for v5: inputs/textareas dimensional if needed — same paper gradient but keep flat for now per controls scope.

