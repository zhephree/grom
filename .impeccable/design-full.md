---
name: grom
description: Dispatch-board design system for the grom dashboard — ink-on-paper monochrome, signal color for state only, dense rows, machined pressable controls.
colors:
  ink: "#111111"
  ink-hover: "#222222"
  paper: "#ffffff"
  paper-muted: "#f9fafb"
  paper-raised: "#f3f4f6"
  hairline: "#e5e7eb"
  hairline-soft: "#e8e8e8"
  graphite: "#374151"
  slate: "#4b5563"
  fog: "#6b7280"
  signal-blue: "#2563eb"
  signal-blue-light: "#60a5fa"
  alert-red: "#dc2626"
  alert-wash: "#fef2f2"
  alert-deep: "#991b1b"
  caution-amber: "#f59e0b"
  caution-wash: "#fffbeb"
  caution-deep: "#92400e"
  ok-green: "#059669"
  ok-wash: "#ecfdf5"
  ok-deep: "#065f46"
  progress-violet: "#6e0ff6"
  progress-violet-hover: "#5b0dcb"
  progress-violet-pressed: "#4b0aa8"
  glow-violet: "#7c3aed"
  night-surface: "#191919"
  night-surface-muted: "#282828"
  night-hairline: "#3d3d3d"
  night-add-wash: "#0f241a"
  night-del-wash: "#26141f"
  night-warn-wash: "#2b2214"
  night-select-wash: "#221a3a"
typography:
  display:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 700
    lineHeight: "28px"
    letterSpacing: "-0.03em"
  headline:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "18px"
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  title:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 700
    lineHeight: "18px"
  body:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.6
  label:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "11px"
    fontWeight: 600
    letterSpacing: "0.06em"
  mono-id:
    fontFamily: "JetBrains Mono, monospace"
    fontSize: "11px"
    fontWeight: 500
rounded:
  pill: "999px"
  card: "14px"
  box: "12px"
  control: "10px"
  input: "8px"
  tag: "6px"
  small: "4px"
spacing:
  xs: "6px"
  sm: "8px"
  md: "16px"
  lg: "24px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.box}"
    padding: "7px 14px"
  button-primary-hover:
    backgroundColor: "{colors.ink-hover}"
    textColor: "{colors.paper}"
    rounded: "{rounded.box}"
    padding: "7px 14px"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.box}"
    padding: "7px 14px"
  button-danger:
    backgroundColor: "{colors.alert-red}"
    textColor: "{colors.paper}"
    rounded: "{rounded.box}"
    padding: "7px 14px"
  input:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.input}"
    padding: "9px 12px"
  nav-pill-active:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.pill}"
    padding: "7px 14px"
  badge-p1:
    backgroundColor: "{colors.alert-red}"
    textColor: "{colors.paper}"
    rounded: "{rounded.tag}"
    padding: "4px 8px"
  card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "14px"
---

# Design System: grom

## Overview

**Creative North Star: "The Dispatch Board"**

grom's dashboard is a dispatch board: everything passes through one surface, ranked and routed. Density is the feature, not a compromise — fixed-width columns, mono issue IDs, 11–13px type, rows separated by hairlines instead of floating as cards. Color is spent only where it carries meaning: priority, status, failure, focus. The base is achromatic (ink on paper), and near-black is the action color, so emphasis never has to compete with hue.

The second half of the system is how controls feel. Buttons, selects, and switches are machined and pressable: a top-to-bottom gradient, an inset highlight along the upper edge, a border darkened a few percent, and a 1px press on `:active`. Structure around them stays flat — surfaces separate with 1px hairlines and tonal steps, and a shadow always means either an interactive control or a floating layer, never decoration.

The confirmed anti-reference is marketing-dashboard polish: hero gradients, decorative charts, and spacious card grids that push the queue below the fold. Dark mode is first-class, not an afterthought — every fixed light wash ships with a paired dark override in the same change.

**Key Characteristics:**
- Achromatic base — ink (`#111111`) on paper (`#ffffff`); hue appears only as state
- Dense information design — 11–13px type, fixed-width table columns, hairline separators
- Semantic washes — pale fill + matching border + deepened text for status; full-saturation fills only on small badges
- Flat structure, lifted controls — cards and rows are shadowless at rest
- Machined controls — gradient fill, inset top highlight, 1px press
- Light and dark are equal citizens — paired overrides, hand-tuned dark washes
- Space Grotesk for all UI prose; JetBrains Mono strictly for IDs, code, SHAs, timestamps

## Colors

Ink & Signal: a deliberately monochrome working surface with a small set of signal colors that mean exactly one thing each.

### Primary
- **Ink** (`#111111`): every primary action — primary/CTA buttons, the active nav pill, the focused select fill, the P2 badge, active switch tracks. In dark mode the primary action inverts to paper so it stays the highest-contrast element on screen.
- **Ink Hover** (`#222222`): the primary button's hover step — one notch lighter, no hue shift.

### Secondary
- **Brand Violet** (`#6e0ff6`, `--violet-700`): the single interactive accent — links, the global focus ring, selected-row washes, step completion, and the "in progress" status chip. Hover `#5b0dcb`, pressed `#4b0aa8`; selected wash `#f5f0ff`. Dark mode shifts links and focus to **Violet Light** (`#b794ff`, `--violet-300`). Signal Blue (`#2563eb`) stays only as the default P2 palette and AI-glow step, never links or focus.

### Tertiary (status signals)
- **Alert Red** (`#dc2626`) with wash `#fef2f2` and deep text `#991b1b`: P1 priority, conflicts, failed CI, error banners. The one place full saturation is allowed as a fill, because it lives on 4px-tall badges.
- **Caution Amber** (`#f59e0b`) with wash `#fffbeb` and deep text `#92400e`: autofix-running rows, draft PRs, pending checks, warn banners.
- **Ok Green** (`#059669`) with wash `#ecfdf5` and deep text `#065f46`: passing checks, live deploys, resolved status.
- **Brand / Progress Violet** (`#6e0ff6`, `--violet-700`): the grom violet — refresh countdown ring and onboarding selection, link and focus accent; hover `#5b0dcb`, pressed `#4b0aa8`. `--violet-600` (`#7c3aed`) remains the violet priority palette and AI-generation glow step.

### Neutral
- **Paper** (`#ffffff`) / **Paper Muted** (`#f9fafb`) / **Paper Raised** (`#f3f4f6`): the three light surface steps (page → hover/muted → raised chips and table heads).
- **Hairline** (`#e5e7eb`) / **Hairline Soft** (`#e8e8e8`): every border and separator is a 1px line in this range; there are no heavy outlines.
- **Graphite** (`#374151`) / **Slate** (`#4b5563`) / **Fog** (`#6b7280`): the three text steps (secondary → muted → faint). Faint is the floor and must clear 4.5:1 on its usual surface — demote to it only what can afford it.
- **Night surfaces** (`#191919`, `#282828`, `#3d3d3d`): the dark-mode equivalents — surface, muted surface, hairline — plus hand-tuned dark washes for state: add `#0f241a`, del `#26141f`, warn `#2b2214`, selected `#221a3a`.

### Named Rules
**The Ink Rule.** Near-black is grom's accent. When a control needs emphasis it goes ink-on-paper before it goes colored; hue is spent only on state the user must act on.

**The Wash Rule.** Status color appears as a pale wash + matching 1px border + deepened text. Full-saturation fills are permitted only on small badges (P1, conflict, blocked) where the small area earns them.

## Typography

**Display Font:** Space Grotesk (with system-ui, sans-serif fallback)
**Body Font:** Space Grotesk (with system-ui, sans-serif fallback)
**Label/Mono Font:** JetBrains Mono (with monospace fallback)

**Character:** A geometric grotesk that reads technical without going cold, paired with a strictly utilitarian mono. The pairing says "instrument panel, not brochure" — the sans carries every sentence, the mono carries every machine fact.

### Hierarchy
- **Display** (700, 22px/28px, -0.03em): bug and PR detail page titles only.
- **Onboarding title** (700, 30px/36px, -0.02em; Start 34px/40px, -0.03em): onboarding step H1s only. Mobile steps 24px/29px; mobile Start 26px/32px.
- **Headline** (700, 18px, -0.02em): rendered markdown h1 and config section titles.
- **Title** (700, 14px/18px): row titles in queue/PR/bug lists, card headings (13px in compact cards).
- **Body** (400–500, 13px, 1.6): UI prose and rendered markdown body. The dashboard lives at 10–13px; 11px is the default label size and the most-used size in the codebase.
- **Label** (600, 11px, +0.06em, uppercase): table column heads, field labels, control captions. Uppercase + tracking is reserved for this role.
- **Mono ID** (JetBrains Mono 500, 11px): issue IDs, branch names, SHAs, timestamps, config values. Row repo names step up to mono 700 at 13px.

### Named Rules
**The Mono Rule.** Mono carries IDs, code, SHAs, timestamps, and literal config values — never body copy, captions, or headings.

## Layout

A full-bleed app shell, not a centered marketing container: sticky 64px topbar with brand, nav pills, and utilities; content gutters at 28px (16px on mobile).

- **Queue/lists:** a fixed-width column table — priority (84px), repo (140px), ID (104px), title (flex), age (84px), action (210px) — with a sticky uppercase column header under the topbar. Density is deliberate: rows pad 12px 14px.
- **Detail views:** a two-pane split with a 320px sticky right rail (deploy state, lifecycle steps, actions). The rail goes static and full-width when stacked.
- **Config:** left section rail + pane grid, cards in a responsive column grid.
- **Spacing rhythm:** 4/6/8/16/24px steps; page gutters 28px; component padding clusters at 8–16px. No arbitrary in-between values.
- **Responsive:** 980px stacks detail rails and the config rail; 640px wraps the topbar/controls and turns splits vertical; 375px trims all gutters to 16px. Wrap, never horizontal-scroll.

## Elevation & Depth

Hybrid: flat structure, lifted controls. Surfaces themselves are flat — they separate through 1px hairlines and the three-step tonal ladder (paper → paper-muted → paper-raised). Shadows belong to two things only: interactive controls (buttons and selects carry a layered drop shadow plus an inset highlight along the top edge, so they read as machined parts sitting above the surface) and floating overlays (modals, the task bar, drawers). Rows and cards at rest have no shadow at all.

### Shadow Vocabulary
- **Control rest — primary** (`0 1px 2px rgba(0,0,0,0.15), 0 4px 12px rgba(0,0,0,0.10), inset 0 1px 0 rgba(255,255,255,0.14)`): primary/CTA buttons at rest.
- **Control rest — secondary** (`0 1px 2px rgba(0,0,0,0.08), 0 2px 8px rgba(0,0,0,0.06), inset 0 1px 0 rgba(255,255,255,0.95)`): secondary buttons and selects at rest — softer, because they're paper, not ink.
- **Control press** (`inset 0 2px 4px rgba(0,0,0,0.18)`): the `:active` state on any dimensional control, paired with `translateY(1px)`.
- **Overlay** (`0 8px 24px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.08)`): modal boxes and the floating task bar.

### Named Rules
**The Flat-By-Default Rule.** Cards and rows are flat at rest. A shadow means either an interactive control or a floating layer — never decoration.

## Shapes

A single radius ladder doing semantic work: fully rounded **pills** (`999px`) for anything selectable or scannable — nav pills, filter buttons, priority pills, status chips, label pills; **14px** for cards and modals; **12px** for the CTA button family; **10px** for selects and config cards; **8px** for inputs, code blocks, and inline error boxes; **6px** for rectangular badges and tags; **4px** for inline code spans.

Borders are always 1px hairlines — there are no 2px outlines and no double borders. Row state is expressed as a 3px left stripe plus a wash (amber = autofix/draft, red = conflict, violet = selected), with wash precedence: conflict/autofix/draft win over selected. No diagonal cuts, blobs, or decorative geometry anywhere.

## Components

### Buttons
- **Character:** machined and pressable — the dimensional system is the house style.
- **Shape:** pill (`999px`) for compact/filter/review variants; 12px for the CTA family (primary, promote, autofix, merge-ready, review).
- **Primary:** ink background, paper text, a white→transparent gradient overlay, inset top highlight, border darkened via `color-mix` (10% toward black at rest, 12.5% on hover, 20% on active); padding 7px 14px (13px/600 type).
- **Onboarding variant:** flat ink fill, 44px min-height, 12px radius, `0 20px` horizontal padding, no gradient/inset shadow — used only inside setup/onboarding flows; hover `#222222`, pressed `#000000`.
- **Hover / Focus / Active:** hover deepens the shadow and background (120ms ease); active presses `translateY(1px)` into an inset shadow; focus is the global 2px violet outline at 2px offset — never a component-specific ring.
- **Secondary:** paper gradient fill (white → paper-muted), hairline border, soft shadow; same press behavior. **Danger:** alert-red fill with the same dimensional treatment.
- **States:** `disabled`/`is-off`/`is-busy` drop shadow and transform entirely; `prefers-reduced-motion` disables transitions and the press transform.

### Chips / Badges / Pills
- **Priority badge:** 6px radius, 11px/700, +0.04em tracking — P1 alert-red fill, P2 ink fill, P3 caution wash + amber border, none = paper + hairline.
- **Priority pill:** fully rounded, JetBrains Mono 10px/700 — mono because it's a machine-assigned rank.
- **Status chip (open / in progress / blocked / in review / resolved / dismissed):** pill radius, 10px/600, pastel wash + border + deep text. Dark mode swaps to translucent `color-mix` fills with light text.
- **Status pill (ok / CI / conflict / risk):** pill radius, 11px — green wash, neutral wash, or alert-red fill for conflict; risk low/medium/high map to green wash / amber wash / red fill.
- **Label pill:** per-name hue from `hsl(var(--label-h) 72% 92%)` light wash, pill radius, 10px/600; dark mode flips to a dark hsl fill with light text.

### Cards / Containers
- **Corner Style:** 14px (`--card-border-radius`); config cards use 10px.
- **Background:** paper; rails and muted regions use paper-muted.
- **Shadow Strategy:** none at rest (Flat-By-Default Rule).
- **Border:** 1px hairline; the card header is separated by a 1px bottom hairline.
- **Internal Padding:** 14px body, 12px 14px header; config cards 18px 20px.

### Inputs / Fields
- **Style:** paper background, 1px hairline border, 8px radius, padding 9px 12px. Config inputs are JetBrains Mono 13px (they hold literal paths and values); prose inputs are Space Grotesk.
- **Focus:** the global 2px violet outline at 2px offset, plus a soft ring shadow on selects.
- **Selects:** 10px radius, paper gradient fill, inline SVG chevron; hover lifts the shadow; the focused variant flips to an ink fill with paper text and a white chevron.
- **Error / Disabled:** error = alert wash + alert border + deep-red text at 8px radius; disabled drops the shadow and sets `opacity: 0.55`.

### Navigation
- **Topbar:** sticky, 64px min-height, 1px bottom hairline, paper background. Brand is 16px/700, -0.03em.
- **Nav pills:** fully rounded, 13px/600, muted text at rest; active = ink fill with paper text. Count badges sit in a raised-gray pill (mono 11px/600); the active count uses a 18% white overlay.
- **Mobile treatment:** at 640px the topbar folds to two rows (brand + nav, then actions); the nav scrolls inside its row and its counts hide (the queue strip repeats them), pills keep their shape.

### Signature Component: Queue Rows
The list row is grom's real hero: fixed-width columns, 12px 14px padding, 1px hairline separators, hover → paper-muted, title 14px/700 with a mono 11px meta line beneath. State rides as a 3px left stripe + wash with fixed precedence (conflict/autofix/draft beat selected), and every wash has a hand-tuned dark twin (`#26141f`, `#2b2214`, `#221a3a`). Rows are clickable end-to-end; the only interactive cells are the bulk-select grab zone and the action column.

## Do's and Don'ts

### Do:
- **Do** keep the base achromatic — ink on paper — and reach for hue only for state, focus, or links.
- **Do** keep lists dense: 11–13px type, fixed column widths, hairline separators, rows over cards.
- **Do** pair every fixed light wash with a `:root[data-theme='dark']` override in the same change.
- **Do** reserve shadows for controls and floating layers; separate structure with 1px borders and tonal steps.
- **Do** use JetBrains Mono for IDs, SHAs, timestamps, code, and literal config values only.
- **Do** honor `prefers-reduced-motion` and `forced-colors` — existing components already carry these patterns; match them.
- **Do** use the single global focus ring: 2px violet outline (`#6e0ff6` light, `#b794ff` dark), 2px offset.

### Don't:
- **Don't** add hero sections, decorative gradients, or chart garnish — marketing-dashboard polish is the anti-reference.
- **Don't** flood large surfaces with saturated color; washes + borders carry status, saturation is for small badges.
- **Don't** set body copy, captions, or headings in mono.
- **Don't** invent a per-component focus treatment or a second accent hue.
- **Don't** write raw hex or inline styles in component files — semantic tokens from `tokens.css` only.
- **Don't** add a shadow to a card or row at rest.
