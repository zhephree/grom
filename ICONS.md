# ICONS.md — grom dashboard icon spec

## Origin

Classic outline set, measured from the project's own `dashboard/js/icons.js`
(35 icons: the original 19 plus `clock`, `half`, the 10-icon config-rail pass
in grom-95, and 6 notification-type icons) plus 4 inline SVGs in
`dashboard/index.html`. No icon library is used anywhere. Weight and corners
follow the UI: 13px semibold button labels want ~1.6-unit lines; pill-radius
controls want fully round caps/joins. The refresh button previously used a `↻`
text glyph; it now uses the set's `refresh` entry. The gear was the only
24-grid outlier and was rebuilt on the 16-grid by scaling the product's own
24px gear teeth ×16/24. Notification icons (`pull-request`, `autofix`,
`deploy`, `bug`, `model`, `provider`) join the existing `scan` / `check` /
`warning` / `circle-x` entries for toast and persistent-notification badges.

## Rules

All values in viewBox units (canvas 16):

- Canvas: `viewBox="0 0 16 16"`, one unit = one display pixel at 16px.
- Live area: 11–13 units (69–82%). Circles overshoot squares slightly;
  pointed shapes (arrow-down tip, external arrow) may touch 13.5.
- View: straight on, no projection.
- Construction: stroked paths, `fill="none"`, except `dot` (filled r=4
  circle) and `half` (filled half-disc inset, same pattern for solid accents).
- Weight: 1.6 regular; 1.8 for check / x / chevrons / plus / minus /
  arrow-down only. Never two weights in one icon.
- Ends and corners: round caps, round joins, everywhere. Corner radius on
  rects ~1.5 (copy, lock, stop).
- Line quality: exact geometry, no wobble or overshoot.
- Tones: one tone, `currentColor` only. No secondary opacity, no depth edge.
  Flat UI with one accent, so icons stay flat.
- Surface: plain, no texture.
- Negative space: gaps between separate pieces, minimum 1 unit at 16px
  (1.5 where room). Cut-outs are separate strokes, never masks or clips
  (inline duplicates share the document; IDs would collide).
- Detail: 1–3 elements per icon. Dense toolbars, so nothing smaller than a
  1-unit gap survives.
- Modifiers: none yet. If a badge is added later, put it bottom-right at
  ~5 units with the gap cut out of the base.
- Signature: none. The set's character is consistency (Classic).

## Pipeline

No build step. New icons are hand-drawn SVG pasted into `ICON_SET`
(`dashboard/js/icons.js`, keyed `icon(name)`), with the identical markup
inlined in `dashboard/index.html` for the static buttons (static HTML cannot
call `icon()`). Verify with the draw-icons sheet script:

```bash
node /Users/geoffreygauchet/.agents/skills/draw-icons/scripts/sheet.mjs out.png 16 *.svg
```

Sheet holds up to 24 tiles: new icon beside 2–3 neighbors at 16px, enlarged
with hard pixels. Gear normalization used a coordinate scale of the old
24-grid path (×16/24, rounded to 2dp) keeping stroke 1.6; weight goes
relatively heavier as size drops, which is intended.

## Sizes

- 16px standalone: icon-only buttons (config 32px box, thumb bar, shell copy
  32px box) and status glyphs. `viewBox 16` = 16px display, edges on pixels.
- 12px beside text: external links, detail chevrons, banner plus, copy-key
  button (11px mono), shell exit x (10px pill). Same drawing scaled; 16 vs 12
  is 1.33×, so no separate drawing needed (rule: split at 1.5×).
- The config gear dropped from 20px to 16px display when it moved to the
  16-grid. Deliberate: the old 20px came from the CSS forcing any svg to 20px
  (`.config-btn svg`), not from a size decision.

## Shared parts

- `lock` (auth banner inline) is byte-identical to the set's `lock`.
- `menu` / `search` entries mirror the `index.html` inline hamburger and
  magnifier exactly; the inlines stay because static HTML cannot import.
- `utils.js#externalIcon` duplicates `icon('external', {size:12})` on purpose:
  tests extract `linkifyIssues` via string slice, so it cannot import
  `icons.js`. Keep the two in sync by hand.

## Decisions

- Brand mark (`assets/logo.svg`, 32px violet ring) stays out of the icon set
  and is inlined as-is where the brand shows: the global nav `brandLink`
  renders it at 20px beside the wordmark (fixed violet both themes — brand
  owns that color). Never redraw it onto the 16-grid; a redrawn logo reads
  as fake. Remaining `◈` wordmarks (tasks empty state, Automation heading)
  are decor, not icons.
- Toast `✓` text (`showToast('Merged ✓')`) and log output stay as text;
  the no-glyph rule covers icons, not status words. Lone `Done ✓` buttons
  keep their text for the same reason; the `✓` was only stripped where an
  `icon('check')` already sat in the same element (double marking).
- Status pills (`◐ draft`, `◷ auto-merge`, `◐ truncated`) and `●` count
  badges were intentionally left as text in this pass: swapping in SVGs
  changes row metrics and needs per-pill layout review. Next sweep.
- Native-select chevrons are hardcoded data-URI SVGs in `layout.css`
  (12-grid, fixed gray + white dark variant). Left alone: form-control
  affordance with explicit theming, not part of the icon language.
- Config rail (grom-95) drew 10 fresh icons instead of reusing `search` /
  `clock` / `half` / `sparkles`: those already mean palette, merging-wait,
  draft, and Generate — one icon with two meanings reads as a bug. Rail set:
  `compass` Discovery, `bolt` Automation, `scan` Scanning, `bell`
  Notifications, `globe` Network, `moon` Appearance, `stack` Tasks,
  `terminal` Shell log, `trash` Cleanup, `folder` Repos. Rail icons render at
  16px beside 13px semibold labels; `.config-rail-item` already had an 8px
  gap waiting for them, plus `flex:none` so long repo names ellipsis instead
  of squeezing the icon. Departures: `bolt` is only ~8 units wide (bolts are
  narrow; its 12-unit height fills the live area instead); `moon` and
  `folder` are single-element; `bell` clapper sits 1.2 units under the body
  so the pixels don't bridge at 16px.

## Neighbors

Render newcomers beside: `check` + `clock` (stroke reference at both
weights), and `refresh` + `search` for anything joining the topbar. Rail
newcomers render beside `check` + `search` at 16px on light and `--dark`.
Notification newcomers render beside `warning` + `scan` (16px on light and
`--dark`); `pull-request` reuses `git-branch`'s node-and-line construction
with a merge arrow, `autofix` pairs a wand with the existing sparkle shape,
`deploy` is an upload arrow over a baseline, `bug` is a stubby rounded body
with antennae and side legs, `model` is a chip with two nested squares and
four center pins, and `provider` is a two-prong plug with a short cord.
