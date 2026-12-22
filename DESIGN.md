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
  onboarding-title:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "30px"
    fontWeight: 700
    lineHeight: "36px"
    letterSpacing: "-0.02em"
  onboarding-title-lg:
    fontFamily: "Space Grotesk, system-ui, sans-serif"
    fontSize: "34px"
    fontWeight: 700
    lineHeight: "40px"
    letterSpacing: "-0.03em"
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
  button-onboarding:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.box}"
    padding: "0 20px"
    minHeight: "44px"
  card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "14px"
---

# Design System: grom

<!-- impeccable:design-map -->
Name: grom
Colors: primary: ink #111111; secondary: signal-blue #2563eb; tertiary: alert-red #dc2626; neutral: paper #ffffff; tertiary: caution-amber #f59e0b; tertiary: ok-green #059669 (+1 more in the sidecar)
Fonts: Space Grotesk (display, headline, title, body, label); JetBrains Mono (mono-id)
Spacing: xs 6px, sm 8px, md 16px, lg 24px
Radius: pill 999px, card 14px, box 12px, control 10px, input 8px, tag 6px, small 4px
North Star: "The Dispatch Board"
Rules:
- The Ink Rule. Near-black is grom's accent.
- The Wash Rule. Status color appears as a pale wash + matching 1px border + deepened text.
- The Mono Rule. Mono carries IDs, code, SHAs, timestamps, and literal config values — never body copy, captions, or headings.
- The Flat-By-Default Rule. Cards and rows are flat at rest.
Elevation:
- Control rest — primary: 0 1px 2px rgba(0,0,0,0.15), 0 4px 12px rgba(0,0,0,0.10), inset 0 1px 0 rgba(255,255,255,0.14)
- Control rest — secondary: 0 1px 2px rgba(0,0,0,0.08), 0 2px 8px rgba(0,0,0,0.06), inset 0 1px 0 rgba(255,255,255,0.95)
- Control press: inset 0 2px 4px rgba(0,0,0,0.18)
- Overlay: 0 8px 24px rgba(0,0,0,0.12), 0 2px 8px rgba(0,0,0,0.08)
Don't:
- Don't add hero sections, decorative gradients, or chart garnish — marketing-dashboard polish is the anti-reference.
- Don't flood large surfaces with saturated color; washes + borders carry status, saturation is for small badges.
- Don't set body copy, captions, or headings in mono.
- Don't invent a per-component focus treatment or a second accent hue.
- Don't write raw hex or inline styles in component files — semantic tokens from `tokens.css` only.
- Don't add a shadow to a card or row at rest.
Do:
- Do keep the base achromatic — ink on paper — and reach for hue only for state, focus, or links.
- Do keep lists dense: 11–13px type, fixed column widths, hairline separators, rows over cards.
- Do pair every fixed light wash with a `:root[data-theme='dark']` override in the same change.
- Do reserve shadows for controls and floating layers; separate structure with 1px borders and tonal steps.
- Do use JetBrains Mono for IDs, SHAs, timestamps, code, and literal config values only.
- Do honor `prefers-reduced-motion` and `forced-colors` — existing components already carry these patterns; match them.
- (+1 more)
Full: .impeccable/design-full.md (read a section when you need its detail)
