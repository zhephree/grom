# UI Critique — 2026-11-16 (both themes, 1440)

| view | theme | H | S | C | T | A11y | top fix |
|------|-------|---|---|---|---|------|---------|
| config-appearance | dark | 3 | 3 | 4 | 3 | 2 | Switch the Priority palette description paragraph from JetBrains Mono to Space G |
| config-appearance | light | 4 | 3 | 3 | 4 | 3 | Darken secondary text (breadcrumb, 'refreshed 4s ago') from --gray-400 to --gray |
| config-automation | dark | 3 | 2 | 4 | 3 | 2 | Standardize card internal padding to 16px on all sides in dashboard/styles/compo |
| config-automation | light | 3 | 2 | 4 | 3 | 2 | Add a single global primary Save automation CTA so the view has a clear primary  |
| config-discovery | dark | 3 | 3 | 4 | 4 | 3 | Promote "Apply to all repos" to a sticky footer or primary card-header CTA so th |
| config-discovery | light | 3 | 2 | 4 | 3 | 2 | Add a filled primary "Save config" button to the config form header in dashboard |
| config-repos | dark | 3 | 2 | 4 | 3 | 2 | add aria-label and focus-visible ring to every repo toggle switch (dashboard/sty |
| config-repos | light | 3 | 3 | 4 | 3 | 2 | add aria labels and ≥44px touch targets to deploy toggles in dashboard/js/config |
| issue-closed | dark | 4 | 2 | 4 | 4 | 2 | Unify the header action row to one button system with consistent 8px padding/gap |
| issue-closed | light | 4 | 2 | 3 | 3 | 2 | Standardize issue action bar button gaps to a single 8px grid step and unify gho |
| issue-open | dark | 3 | 2 | 4 | 3 | 2 | Standardize spacing to the 8px grid: set .prop-labels gap to 8px and bug-detail__property la |
| issue-open | light | 3 | 2 | 4 | 3 | 2 | Standardize issue action-bar button gaps to one 8px grid unit in dashboard/style |
| modal-create-pr | dark | 3 | 3 | 4 | 3 | 2 | Make "+ New" a filled primary button (var(--blue-600) bg, var(--white) text) in  |
| modal-create-pr | light | — | — | — | — | — | — |
| pr-detail | dark | 2 | 3 | 3 | 3 | 2 | Replace bare "Loading..." text with an aria-live="polite" status plus a PR-detai |
| pr-detail | light | 3 | 3 | 4 | 3 | 2 | Add aria-live="polite" to the "Loading…" message in dashboard/js/pr-detail.js so |
| prs-list | dark | 3 | 2 | 4 | 3 | 2 | Standardize badge-to-Review-button gutter to a fixed 12px flex gap with flush-ri |
| prs-list | light | 3 | 3 | 4 | 3 | 2 | Add a fixed flexShrink:0 right action slot (badge + Review button) and a fixed-w |
| queue | dark | 3 | 2 | 4 | 3 | 2 | Standardize PENDING BUGS priority-chip gutters to a uniform 8px gap in dashboard |
| queue | light | 3 | 3 | 4 | 3 | 2 | Add :focus-visible rings and a 44px minimum touch target to 'Open →' buttons, ch |
| repo-detail | dark | 3 | 3 | 4 | 3 | 2 | Wrap 'Repo not found' in an <h1> with aria-labelledby so screen readers get a pa |
| repo-detail | light | 2 | 3 | 3 | 3 | 2 | Wrap the 'Repo not found' empty state in a bordered card container with var(--gr |
| repos-list | dark | 3 | 2 | 3 | 3 | 2 | Truncate long local paths with text-overflow: ellipsis and fixed max-width so th |
| repos-list | light | 3 | 2 | 4 | 3 | 2 | collapse the repo row into name-over-meta on mobile (375px) so the long absolute |
| tasks | dark | 3 | 3 | 4 | 3 | 2 | Add block padding + gap to task list rows in dashboard/styles/components/task-li |
| tasks | light | 2 | 2 | 3 | 2 | 2 | Convert each task row from a cramped single-line table to a card with stacked fi |

## config-appearance (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `config-appearance-1440-dark.png`
Cost: ~$0.0000 (1381 in / 767 out)

| severity | where | what | fix |
|---|---|---|---|
| med | Theme card | Light/Dark pills carry equal visual weight and the "Current: Dark – this browser override (saved locally)" subtitle competes with the pill group, so there is no | Demote the saved-state line to a smaller secondary caption beneath the pill group and give the active pill a stronger fill so the chosen theme is the focal poin |
| med | Priority palette description paragraph | Long prose ("Classic is the current traffic-light. Violet is lavender → deep purple...") is set in JetBrains Mono monospace, violating the Space Grotesk for UI  | Set description text in the sans/UI font (Space Grotesk, var(--font-sans)) and reserve JetBrains Mono for IDs, codes, and badges only; dashboard/styles/views/co |
| high | Segmented toggle pills (Light/Dark, Classic/Violet/Ocean/Ember) | No visible focus ring and no aria-pressed/role, so keyboard users cannot identify which pill is active | Add a visible :focus-visible focus ring and role/aria-pressed state on each pill; dashboard/styles/components/buttons.css and dashboard/js/config.js |
| med | Caption/subtitle text (e.g. "Current: Dark – this browser override (saved locally)") | Gray caption text likely renders at var(--gray-500) (#6b7280) on the dark panel, which falls below WCAG AA 4.5:1 | Raise caption/subtitle text to at least var(--gray-300) on dark surfaces so it meets 4.5:1; dashboard/styles/base.css or tokens.css semantic layer |
| med | Top action strip (All repos dropdown, Refresh, grom next, + New, settings) | At 375px the dropdown plus four buttons will collide or force horizontal scrolling | Collapse secondary actions into a mobile overflow menu, keeping only the repo switcher and primary actions visible; dashboard/js/app.js and dashboard/styles/lay |

Wins: Dark/Light segmented pill reads clearly with white active fill on the dark panel; Priority palette badges (P1/P2/P3/SEC) pair semantic color with text labels, not color-only meaning; Card container pattern is consistent between the Theme and palette sections

Top 3 fixes:
1. Switch the Priority palette description paragraph from JetBrains Mono to Space Grotesk so body copy follows the typography token rule (dashboard/styles/views/config.css)
2. Add a visible :focus-visible ring and aria-pressed to the Light/Dark and Classic/Violet/Ocean/Ember toggle pills so keyboard users can identify the active state (dashboard/styles/components/buttons.cs
3. Raise caption/subtitle text on dark panels to at least var(--gray-300) so it meets 4.5:1 contrast (dashboard/styles/base.css or tokens.css semantic layer)

## config-appearance (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `config-appearance-1440-light.png`
Cost: ~$0.0000 (1381 in / 444 out)

| severity | where | what | fix |
|---|---|---|---|
| med | breadcrumb 'Theme · palette · shared defaults' and 'refreshed 4s ago' | secondary text uses --gray-400 (#9ca3af) ≈ 2.7:1 on white, fails WCAG AA 4.5:1 | darken secondary/caption text to --gray-600 (#6b7280) or darker in dashboard/styles/base.css |
| med | Priority palette chip row 'P1 P2 P3 none SEC' | chips have mixed 4px/12px gaps (P1/P2 tight, uneven gap before 'none') | enforce 8px gap between all chips with uniform 32px pill height in dashboard/styles/components/cards.css |
| med | sidebar repo links (zepheere/504comedy, zepheere/vinyl-thing) | long unbroken repo names will overflow or force horizontal scroll at 375px | add text-overflow ellipsis + overflow hidden + max-width on sidebar repo links in dashboard/styles/layout.css |

Wins: Selected-state pills (Light/Violet) use --black fill on light ground for unambiguous active indication; Priority badges map semantic hues per palette (P1/P2 violet, SEC red) matching config.js priorityScheme; Pill buttons (theme selector, palette selector, Follow system) share consistent border/radius across cards

Top 3 fixes:
1. Darken secondary text (breadcrumb, 'refreshed 4s ago') from --gray-400 to --gray-600 for WCAG AA 4.5:1 in dashboard/styles/base.css
2. Standardize priority chip row (P1 P2 P3 none SEC) to an 8px gap with uniform 32px pill height in dashboard/styles/components/cards.css
3. Add text-overflow ellipsis + max-width to long sidebar repo names to prevent 375px horizontal scroll in dashboard/styles/layout.css

## config-automation (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `config-automation-1440-dark.png`
Cost: ~$0.0000 (1381 in / 783 out)

| severity | where | what | fix |
|---|---|---|---|
| high | card grid (Autofix agent / Generation templates / Scan agent / Verifier) | internal padding drifts between cards (~4px vs ~12px gutters), breaking the 8px grid | Standardize all card padding to 16px on every side in dashboard/styles/components/cards.css and re-check gutters against the 8px grid |
| med | Placeholders callout boxes inside Autofix agent and Scan agent cards | monospace placeholder text sits with only ~8px padding against the card border, feels cramped | Raise Placeholders box padding to 16px and add 12px gap above the “Placeholders:” label in dashboard/styles/components/forms.css |
| high | all selects and text inputs (PRESET, COMMAND, MODEL, ENDPOINT, KEY ENV fields) | no visible focus-visible ring, so keyboard users cannot tell which field is active | Add focus-visible outline: 2px solid var(--blue-400) with -2px offset in dashboard/styles/components/forms.css |
| med | Generation templates card bottom | “Save templates” button has low visual weight and competes equally with field labels; primary action is not obvious | Promote “Save templates” to a primary filled button (var(--blue-600) dark variant) and de-emphasize field labels in dashboard/styles/components/buttons.css and  |
| med | model dropdowns showing values like opencode-go/muse-spark-1.3-con | long IDs truncate awkwardly and can overflow horizontally at 375px with no ellipsis | Apply text-overflow: ellipsis, overflow: hidden, white-space: nowrap, and min-width: 0 on select containers in dashboard/styles/components/forms.css so values t |
| low | placeholder hint text (e.g. “Leave blank for default…”, “BLANK = AGENT DEFAULT”) | gray-500 hint text on near-black backgrounds may fall below 4.5:1 contrast | Bump hint text to at least var(--gray-400) and verify contrast in dashboard/styles/components/forms.css |

Wins: Dark theme contrast is solid — white text on near-black cards meets WCAG AA; Card-based grouping (Autofix, Generation templates, Scan agent, Verifier) gives clear functional separation; JetBrains Mono used for model IDs and placeholder tokens, matching the code/ids convention; Save templates button exists as a clear commit point for the generation templates card

Top 3 fixes:
1. Standardize card internal padding to 16px on all sides in dashboard/styles/components/cards.css so all four cards align to the 8px grid
2. Add focus-visible ring (2px var(--blue-400), -2px offset) to all selects/inputs in dashboard/styles/components/forms.css
3. Make “Save templates” a primary filled button in dashboard/styles/components/buttons.css and visually subordinate field labels in dashboard/styles/components/forms.css

## config-automation (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `config-automation-1440-light.png`
Cost: ~$0.0000 (1381 in / 1082 out)

| severity | where | what | fix |
|---|---|---|---|
| high | top header bar | Logo, Queue/Repos/PRs chips, dropdown, refreshed badge, Refresh, grom next, + New, and settings gear all sit in one horizontal bar; at 375px this will wrap or f | Collapse secondary actions (Refresh, grom next, + New, settings) into an overflow menu below ~640px, keep only Queue/Repos/PRs + All repos + hamburger, see dash |
| high | Automation cards | No single primary action exists; each of the four cards is equal weight and only the Generation templates card has a Save templates button, so the eye has no cl | Add one global primary Save automation CTA in the header or card footer that persists all four agents, styled with var(--blue-600) background per dashboard/styl |
| med | Generation templates card | Two large empty textareas create uneven card height vs the Autofix agent card; internal textarea padding and card padding appear to drift off the 8px grid, leav | Cap PR/ISSUE template textareas to a fixed min-height (e.g. 4 rows) and align card-internal gaps to 8px multiples, see dashboard/styles/components/cards.css and |
| med | form controls across all four cards | No visible focus-visible ring on selects, inputs, textareas, or the Save templates button; keyboard users cannot tell where focus lands. | Add focus-visible outline using var(--blue-600) with 2px offset on all interactive elements, see dashboard/styles/components/forms.css and dashboard/styles/comp |
| med | Placeholders info boxes inside Autofix and Scan agent cards | Light gray info boxes sit inside cards with their own padding that doesn't align to the card's 8px gutter, creating mixed 4/12px drift around the bordered callo | Standardize info-box padding to match card inner gap (8px) and align its border-radius to the card radius, see dashboard/styles/components/cards.css. |
| low | refreshed 6s ago badge | Recency is conveyed only by gray text color with no icon or label, which is color-only meaning for the freshness state. | Add a small clock/dot icon or label text next to the timestamp so freshness isn't color-dependent, see dashboard/js/config.js header rendering. |
| low | Save templates button vs other potential actions | The Save templates button uses a subtle outline style while no other card has a matching save control, breaking action consistency across the view. | Either give each card a matching save button or replace with one global primary save, unifying button style in dashboard/styles/components/buttons.css. |

Wins: Light theme contrast is strong — body ink on var(--white) clears WCAG AA easily.; Automation is clearly highlighted in the sidebar with var(--black) active state, giving clear location context.; Model IDs and commands use JetBrains Mono, distinguishing code/ids from UI text set in Space Grotesk.; Four-card grid gives a scannable one-glance overview of all automation agents.; Placeholder hint boxes use monospace at smaller size, correctly demoting secondary info.

Top 3 fixes:
1. Add a single global primary Save automation CTA so the view has a clear primary action, wired through dashboard/js/config.js and styled in dashboard/styles/components/buttons.css.
2. Collapse the crowded top header bar into an overflow menu below ~640px to prevent horizontal scrolling on 375px viewports, handled in dashboard/styles/layout.css and dashboard/js/app.js.
3. Add focus-visible rings (var(--blue-600), 2px offset) to all selects, inputs, textareas, and buttons across the four cards, defined in dashboard/styles/components/forms.css and dashboard/styles/compon

## config-discovery (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `config-discovery-1440-dark.png`
Cost: ~$0.0000 (1380 in / 853 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Defaults card / top bar | The primary action "Apply to all repos" is a small secondary-style button buried at the bottom of the Defaults card, while top bar "grom next" and "+ New" butto | Promote the save action — move it to a persistent sticky footer bar or a primary CTA in the card header so the primary action is unmistakable (dashboard/views/c |
| med | Ignore card | The Ignore card is roughly 70% blank — an empty SCAN_IGNOREPATTERNS textarea dominates a full-height card, wasting vertical space | Collapse the Ignore card or reduce its height when SCAN_IGNOREPATTERNS is empty (dashboard/views/config.css, dashboard/js/config.js) |
| med | Defaults two-column grid | Left column toggles stack with helper text below each; right column places MAXAUTODISCOVERED label directly above its input with a tighter vertical rhythm — mix | Standardize label→control→helper gaps to the 8px grid across both columns (dashboard/styles/components/forms.css) |
| med | Toggle helper text | Helper lines under toggles (e.g. "opt-in – also pulls orphan github/forgejo issues...") render small and gray, likely var(--gray-500) at ~12px against the dark  | Bump helper text contrast to at least var(--gray-400) or increase size to 13px (dashboard/styles/components/switches.css, dashboard/styles/tokens.css) |
| med | Top bar pills | Queue 19 / Repos 14 / PRs 16 open pills have no truncation and will overflow or force horizontal scroll at 375px | Truncate pill labels or collapse them into a single menu at mobile breakpoints (dashboard/styles/components/badges.css, dashboard/views/config.css) |
| low | Sidebar "More… →" repo list item | "More… →" is visually indistinguishable from a repo name — it's an action but styled as a list entry | Style it as a distinct link/button with an arrow icon, matching other dashboard actions (dashboard/styles/components/selects.css) |

Wins: Dark theme uses consistent semantic surfaces (var(--gray-800)/var(--gray-900)) with readable white/gray text contrast; Cards, dropdowns, toggles, and buttons share a unified dark treatment across the view; Typography split is correct: Space Grotesk for UI, JetBrains Mono for paths/IDs in textareas; The two-column Defaults grid scans cleanly at desktop with clear label/control pairing

Top 3 fixes:
1. Promote "Apply to all repos" to a sticky footer or primary card-header CTA so the save action is unmistakable (dashboard/views/config.css, dashboard/js/config.js)
2. Collapse or shorten the empty Ignore card when SCAN_IGNOREPATTERNS is blank to reclaim vertical space (dashboard/views/config.css, dashboard/js/config.js)
3. Standardize the Defaults two-column grid to the 8px label→control→helper rhythm and raise helper-text contrast to var(--gray-400) minimum (dashboard/styles/components/forms.css, dashboard/styles/token

## config-discovery (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `config-discovery-1440-light.png`
Cost: ~$0.0000 (1381 in / 629 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Config form (Defaults panel) | No primary save CTA — "Apply to all repos" is a low-contrast outline button buried mid-form, so the primary action doesn't stand out | Add a filled var(--black) "Save config" button at the top of the config form in dashboard/js/config.js; demote "Apply to all repos" to secondary |
| med | Hint text under toggles (autoDiscover, include SCM issues, include grom issues) | Small helper text uses var(--gray-500) (#6b7280) on white — borderline/small-text contrast risk below WCAG AA 4.5:1 | Bump hint text to var(--gray-700) in dashboard/styles/components/forms.css |
| med | Toggle switches (autoDiscover on, block merge, include SCM issues, include grom issues) | No visible focus-visible ring; keyboard focus on toggles is invisible | Add 2px var(--blue-600) focus-visible outline to switches in dashboard/styles/components/switches.css |
| med | Defaults panel — between toggle rows and dropdown rows | Vertical gaps drift between ~12px and ~24px; mixed 4/12px gutters between form rows | Standardize form-row gaps to the 8px grid in dashboard/styles/components/cards.css and dashboard/styles/components/forms.css |
| low | Hosts textarea (gitlab.myco.com=gitlab, codeberg.org=forgejo) | Long host=mapping strings risk horizontal overflow or awkward wrapping at 375px | Ensure textarea wraps with max-width and word-break in dashboard/styles/components/cards.css |

Wins: Toggle on-state uses solid black fill with clear off/on distinction (var(--black) vs var(--gray-100)); Panel cards use consistent background separation (var(--gray-50)/var(--gray-100)); Monospace (JetBrains Mono) correctly used for paths like ~/Documents/projects and repo ids like acme/grom-issues

Top 3 fixes:
1. Add a filled primary "Save config" button to the config form header in dashboard/js/config.js and demote "Apply to all repos" to secondary
2. Bump all hint/helper text under toggles from var(--gray-500) to var(--gray-700) in dashboard/styles/components/forms.css for WCAG AA contrast
3. Add a 2px var(--blue-600) focus-visible ring to all toggle switches in dashboard/styles/components/switches.css

## config-repos (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `config-repos-1440-dark.png`
Cost: ~$0.0000 (1378 in / 483 out)

| severity | where | what | fix |
|---|---|---|---|
| high | repo row toggle switches | toggles have no accessible name/label and status is conveyed by badge color only (var(--green-600) deploy vs var(--gray-400) no deploy) | add aria-label to each toggle and a visible focus-visible ring, dashboard/styles/components/switches.css |
| med | repo row right stack | path is right-alined next to badge + toggle + chevron, breaking the 8px grid with uneven internal gutters | rebuild row as fixed 8px-grid slots (name → path → controls) so badge/toggle/chevron align across every row, dashboard/styles/components/cards.css |
| med | repo row at 375px | path + badge + toggle + chevron crowd the row and horizontally overflow/truncate on narrow viewports | stack the right-side controls vertically under the repo name at 375px to remove horizontal scroll, dashboard/styles/views/config.css |
| low | top header bar | + New and grom next buttons compete with the repo list for primary action | visually demote secondary header actions so the repo list is the clear focus, dashboard/styles/layout.css |

Wins: deploy green badge gives immediate status signal on dark background; Filter repos input affords scanning 14 items; left sidebar keeps navigation stable while scanning the list

Top 3 fixes:
1. add aria-label and focus-visible ring to every repo toggle switch (dashboard/styles/components/switches.css)
2. rebuild repo row as fixed 8px-grid slots so badge/toggle/chevron align across rows (dashboard/styles/components/cards.css)
3. stack row right-side controls under the repo name at 375px to kill horizontal scroll (dashboard/styles/views/config.css)

## config-repos (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `config-repos-1440-light.png`
Cost: ~$0.0000 (1379 in / 689 out)

| severity | where | what | fix |
|---|---|---|---|
| high | deploy toggle switches in repo rows | each toggle has no accessible name; the adjacent “deploy”/“no deploy” text is not programmatically associated, and the toggle control is roughly 36–40px, under  | add aria-label to every toggle (“Enable deploy for zhephree/504comedy”) and size the toggle to at least 44px; see dashboard/js/config.js and dashboard/styles/co |
| med | repo list status column | “deploy” renders as a green pill badge while “no deploy” is plain muted text, and the path “/Users/geoffreygauchet/tools/…” appears only on the zhephree/grom ro | render both statuses in the same badge pill shape (var(--badge-sec-background-color) / var(--badge-sec-text-color)) and either show the path column on every row |
| med | left sidebar REPOS section and “More…” button | “More…” is a full-width solid black pill (var(--button-primary-background-color)) that competes with primary navigation, and section headers (“SOURCE”, “INTELLI | demote “More…” to a secondary button (var(--button-background-color)) and standardize section-header padding to the 8px grid; see dashboard/styles/components/bu |
| low | page heading “14 repos” | heading carries no stronger visual weight than the list rows; no clear primary action is emphasized on the view | style “14 repos” with var(--text-primary) at a larger scale and give the primary action (e.g. “+ New”) clear prominence; see dashboard/js/config.js and dashboar |

Wins: clean light theme using semantic tokens — green deploy state, gray “no deploy”, black ON toggles — with readable contras; consistent row height across the 14-repo list keeps the table scannable; filter input and “Refresh” placed predictably top-right

Top 3 fixes:
1. add aria labels and ≥44px touch targets to deploy toggles in dashboard/js/config.js + dashboard/styles/components/forms.css
2. unify deploy/no-deploy into one badge pill and make the path column consistent in dashboard/styles/components/badges.css + dashboard/js/repo-views.js
3. demote sidebar “More…” to a secondary button and regularize section-header spacing to the 8px grid in dashboard/styles/components/buttons.css + dashboard/styles/layout.css

## issue-closed (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `issue-closed-1440-dark.png`
Cost: ~$0.0000 (1378 in / 914 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Header action row | "Copy ID", "View issue #103", "Create worktree" are outlined ghost buttons while "Auto-fix" is a filled primary button and "Close · Resolved" is a pill dropdown | Unify the row to one button system (primary filled "Auto-fix", secondary outlined for the rest, select/pill for status) with consistent 8px padding and 8px gap  |
| high | Inline bug markers | The red dot next to "← BUG" in code blocks conveys severity by color alone with no text/icon fallback | Add a visible text label or icon beside each red bug dot so the marker isn't color-only, in dashboard/js/bug-detail.js and dashboard/styles/components/cards.css |
| med | Code blocks and section cards | Inner gutters around code blocks and the "Code with Bug"/"Recommended Fix" cards drift between 4px, 8px and 12px instead of a single 8px grid | Standardize card/code-block padding and gap to 8px steps in dashboard/styles/components/cards.css |
| med | Status dropdown | "Close · Resolved" dropdown competes visually with the primary "Auto-fix" CTA; the resolved state should read as metadata, not an action | Demote the status pill to muted metadata styling (lower contrast, no border) so "Auto-fix" remains the clear primary action, in dashboard/styles/components/butt |
| low | Subtitle metadata line | The "bug_271e1e09... · nfc_service.py · 2026-10-08 · 39d · introduced..." line mixes ID, path, date and age at the same weight, hard to scan | Split into labeled metadata with JetBrains Mono for the ID/hash and lighter weight for dates, in dashboard/views/bug.css |
| low | Right sidebar Properties/Next Steps | At 375px the sidebar column will stack but no mobile breakpoint is visible in this desktop shot; long hash strings like "fix/bug_271e..." risk truncation/overfl | Add word-break: break-word on hash/issue text and test the 375px stack in dashboard/styles/views/bug.css |
| low | Focus states | No visible focus-visible ring on "Copy ID", "View issue", "Create worktree", "Refresh" buttons in this view | Add a high-contrast focus-visible outline (var(--blue-400) ring) to all interactive buttons in dashboard/styles/components/buttons.css |

Wins: Issue title and "Closed · Resolved" status communicate state immediately at the top; Dark mode text (var(--gray-300) on var(--gray-800)) meets WCAG AA contrast for readability; Code blocks use JetBrains Mono with clear syntax highlighting and readable line height; Right sidebar Properties + Next Steps surface file, linked issue, age and repo at a glance; P1 badge stands out via red color for priority triage

Top 3 fixes:
1. Unify the header action row to one button system with consistent 8px padding/gap in dashboard/styles/components/buttons.css
2. Replace color-only red bug dots with text+icon markers so severity isn't conveyed by color alone, in dashboard/js/bug-detail.js and dashboard/styles/components/cards.css
3. Standardize code-block and card inner gutters to the 8px grid (remove 4px/12px drift) in dashboard/styles/components/cards.css

## issue-closed (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `issue-closed-1440-light.png`
Cost: ~$0.0000 (1379 in / 672 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Code blocks (Code with Bug / Recommended Fix) | Red ● bullet markers mark the buggy lines via color only, with no text label or pattern | Add a visible text label (e.g. "BUG") or non-color indicator next to each marker; dashboard/styles/components/cards.css |
| high | Issue action bar (Copy ID / View issue / Create worktree / Close · Resolved / Auto-fix) | Mixed horizontal gutters between buttons, roughly 8px/12px drift, and three button variants in one same-tier row | Standardize all button gaps to one 8px grid step and unify same-tier action variants; dashboard/styles/components/buttons.css |
| med | P1 priority pill (top left of issue header) | Touch target visually ~26px tall, below the 44px mobile minimum | Enlarge pill padding so the tap target is ≥44px; dashboard/styles/components/badges.css |
| med | Issue action bar | Same-tier actions use ghost outline, filled pill, and filled dark button styles with no clear primary | Promote one primary (Auto-fix) and demote the rest to a consistent ghost/secondary variant; dashboard/styles/components/buttons.css |
| low | Issue metadata line (bug id, sha, dates) | Hex ids and dates rendered in UI font instead of JetBrains Mono | Set font-family to JetBrains Mono for bug id / sha strings; dashboard/styles/tokens.css and base.css |
| med | Black code blocks | Internal padding and edge alignment drift off the 8px grid relative to surrounding cards | Snap code-block padding and border-radius to the 8px grid; dashboard/styles/components/cards.css |

Wins: Issue title lands first and clearly states the problem; primary actions (Auto-fix, Close · Resolved) sit right below it; Right sidebar PROPERTIES / NEXT STEPS groups secondary info cleanly without competing with the body; Dark code blocks (var(--black) background) keep long snippets readable against the light page

Top 3 fixes:
1. Standardize issue action bar button gaps to a single 8px grid step and unify ghost vs filled variants (dashboard/styles/components/buttons.css)
2. Add a text label or non-color indicator to the red ● bug markers inside code blocks so meaning isn't color-only (dashboard/styles/components/cards.css)
3. Enlarge the P1 priority pill to a ≥44px touch target (dashboard/styles/components/badges.css)

## issue-open (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `issue-open-1440-dark.png`
Cost: ~$0.0000 (1377 in / 906 out)

| severity | where | what | fix |
|---|---|---|---|
| high | toolbar copy / autofix controls | Copy ID (bug-detail__copy-btn, padding 2px 6px) and autofix kill/toggle buttons (bug-detail__autofix-kill/bug-detail__autofix-toggle, 20x20px) are below the 44px touch target | Set min-width/min-height 44px on .bug-detail__copy-btn, .bug-detail__autofix-kill, .bug-detail__autofix-toggle in dashboard/styles/views/bug.css |
| high | Properties rail label rows and prop-labels | bug-detail__property label rows use gap: 1px (bug.css:427) and .prop-labels uses gap: 4px (bug.css:451), drifting from the 8px grid | Standardize both to gap: 8px and audit remaining padding/margin in dashboard/styles/views/bug.css to 8px multiples |
| med | action toolbar (bug-detail__toolbar) | Packs ~7 buttons (Copy ID, View issue, Create worktree, Close split, Auto-fix, Edit, Promote, Refresh) plus a meta span with gap: 8px, mixing btn (13px), btn--m | Collapse to primary + secondary + an overflow menu, two button size tiers max, in dashboard/js/bug-detail.js renderBug() and dashboard/styles/views/bug.css |
| med | not-found card (bug-detail__not-found) | Uses var(--red-50) background with var(--red-200) border — a near-white light-theme tint on a dark surface | Switch to a dark-safe tint (e.g. red-900 background / red-800 border) via a :root[data-theme='dark'] override in dashboard/styles/tokens.css |
| med | right rail (bug-detail__rail) | Fixed width: 240px with flex-shrink: 0; at 375px it crowds the main column and risks horizontal scroll | Change to width: min(240px, 100%) and add a <640px media query stacking the rail below the main column in dashboard/styles/views/bug.css |
| low | rendered markdown description | mdToHtml output has no font-family reset, so headings/links may fall off Space Grotesk while the UI uses it | Add font-family: Space Grotesk to .markdown in dashboard/styles/views/bug.css |
| low | badges and pills across the view | Four distinct pill/badge patterns (.badge 4px 8px/11px, .pill 3px 7px/10px JetBrains, .label-pill 2px 7px/10px, bug-detail__copy-btn 2px 6px/10px) appear on one screen | Consolidate to one badge component and one pill component in dashboard/styles/components/badges.css |

Wins: Title lands first (22px / 700 Space Grotesk, var(--text-primary)) — hierarchy anchor is clear.; Semantic tokens used throughout (var(--surface-background), var(--border-default), var(--text-primary/muted/faint)).; Bug IDs render in JetBrains Mono — correct code/ids font choice.; Lazy conversation timeline and on-demand worktree keep the initial view light.; Dark-theme label-pill override keeps issue labels legible.; Empty description handled with a 'No description' placeholder rather than a blank hole.

Top 3 fixes:
1. Standardize spacing to the 8px grid: set .prop-labels gap to 8px and bug-detail__property label-row gap to 8px, then round remaining bug.css padding/margin to 8px multiples (dashboard/styles/views/bug.css).
2. Enlarge sub-44px touch targets: copy button (bug-detail__copy-btn) and autofix kill/toggle (bug-detail__autofix-kill/bug-detail__autofix-toggle) to at least 44x44px (dashboard/styles/views/bug.css).
3. Fix responsive rail: change bug-detail__rail width: 240px; flex-shrink: 0 to width: min(240px, 100%) and add a <640px stack-below media query (dashboard/styles/views/bug.css).

## issue-open (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `issue-open-1440-light.png`
Cost: ~$0.0000 (1378 in / 643 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Issue action button bar | Mixed 4px/8px/12px gutters between Copy ID, View issue #103, Create worktree, Close·Resolved, and Auto-fix buttons | Standardize every gap in that row to 8px (one grid unit) in dashboard/styles/components/buttons.css |
| med | All action buttons | Buttons appear ~32–36px tall, below the 44px minimum touch target | Set min-height: 44px on .btn / button components in dashboard/styles/components/buttons.css |
| med | Buttons and View raw / View repo links | No visible focus-visible ring; keyboard users can't tell where focus lands | Add :focus-visible outline using var(--blue-600) in dashboard/styles/components/buttons.css and dashboard/styles/components/cards.css |
| med | Header toolbar | Auto-fix button is solid black, visually heavier than the issue title and competing with Close·Resolved as the primary action | Demote Auto-fix to a secondary/outline button style so Close·Resolved (the workflow action) owns the primary visual weight, in dashboard/styles/components/butto |
| low | Properties sidebar | Inconsistent gap between PROPERTIES heading and its first field row vs between field rows | Apply a single 8px gap token to the sidebar field list in dashboard/styles/components/cards.css |
| low | Section headers | Mixed vertical rhythm between Summary, Code with Bug, Explanation, Recommended Fix, History blocks | Lock all section blocks to an 8px grid (title-to-body 16px, body-to-next-section 24px) in dashboard/styles/components/cards.css |

Wins: Code blocks use JetBrains Mono on a black background with strong contrast and readable line length; P1 severity badge uses semantic red (var(--red-600)) consistently in header and toolbar; Clean section separation with clear labels: Summary, Code with Bug, Explanation, Recommended Fix, History

Top 3 fixes:
1. Standardize issue action-bar button gaps to one 8px grid unit in dashboard/styles/components/buttons.css
2. Bump all buttons to min-height: 44px for touch-target compliance in dashboard/styles/components/buttons.css
3. Add :focus-visible rings using var(--blue-600) on buttons and links in dashboard/styles/components/buttons.css

## modal-create-pr (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `modal-create-pr-1440-dark.png`
Cost: ~$0.0000 (1380 in / 1334 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Header top-right "+ New" button | "+ New" is an outline/secondary button equal in weight to "Refresh" and "grom next"; the primary create action is buried two clicks deep in a dropdown with no v | Promote "+ New" to a filled primary button (var(--blue-600) background, var(--white) text) per the primary-button style in dashboard/styles/components/buttons.c |
| med | New dropdown menu items ("New PR...", "New issue...") | No visible focus-visible ring on menu items and terse labels with no accessible name/description; keyboard and screen-reader users cannot tell what each item do | Add a focus-visible ring (var(--blue-600)) and aria-label/descriptive text to each menu item in the dropdown handler (dashboard/js/*), ensure keyboard focus mov |
| med | New dropdown menu | Menu item padding and internal gap don't sit on the 8px grid; items look cramped against generous surrounding whitespace | Standardize dropdown item padding to 8px grid (e.g. 8px vertical / 12px horizontal) and consistent item gap in dashboard/styles/components/modals.css (or button |
| low | Header pill group (Queue 19 / Repos 14 / PRs 16 open) and dropdown | At 375px the header pills likely wrap/truncate and the dropdown "New PR..." / "New issue..." labels may overflow or wrap awkwardly | Stack or truncate header pills with tooltips on narrow viewports and make the creation dropdown full-width with non-wrapping labels at 375px |
| low | PR row badges vs header buttons | Badge pill height/roundness (pass, risk:medium, conflicts) differs slightly from header button radius, breaking visual rhythm | Unify badge and button border-radius to the dashboard token in dashboard/styles/components/badges.css and buttons.css |
| low | New dropdown menu | Only two menu items in an oversized menu panel, leaving large empty area | Tighten the dropdown panel min-height/padding so it fits two items snugly without excess whitespace |
| low | PR ID chips (#228, #768, etc.) | Monospace IDs use JetBrains Mono but sit at the same visual weight as adjacent Space Grotesk text, competing for attention | Reduce ID chip opacity slightly (var(--gray-400)) and keep JetBrains Mono at one step smaller than UI text, per tokens scale |
| low | Row highlight (#668 conflicts row) | The conflicts row uses a dark red/maroon fill that reduces contrast of the row text below WCAG AA (4.5:1) | Lighten the row highlight to var(--red-100) or var(--red-50) with dark text, keeping the red badge for the conflicts state |
| low | "Sort: Newest first" dropdown | Sort dropdown has no visible label association for screen readers and no focus indicator | Add an associated <label> or aria-label and focus-visible ring to the sort select |
| low | Bottom scan indicator ("1 running · Scan 4/72") + Expand button | At 375px the scan chip and Expand button may collide or force horizontal scroll | Stack the scan chip above Expand on narrow widths and cap width to avoid overflow |
| low | "Review" action buttons on PR rows | Review buttons use outline style that matches secondary actions but look identical to primary actions in some rows | Differentiate primary vs secondary Review button treatment using the filled/outline pair in dashboard/styles/components/buttons.css |
| low | Queue header ("OPEN PRs: 16 / 159") | Count text competes with the Sort dropdown for visual weight; filtered state ("16 filtered · 0 / 0 selected") is low-contrast gray | Bump filtered-state text to var(--gray-400) minimum and give the open/total count a semibold Space Grotesk weight |
| low | PR row gutters | Avatar/check/badge/Review button spacing mixes 8px and 12px gutters across rows | Align all row action gutters to 8px increments in the row component styles |

Wins: Dark theme with semantic color badges (pass green, risk:medium amber, conflicts red) is scannable and WCAG-friendly on d; PR IDs consistently set in JetBrains Mono, visually distinct from Space Grotesk UI text; "+ New" unifies PR and issue creation in a single entry point, reducing surface area

Top 3 fixes:
1. Make "+ New" a filled primary button (var(--blue-600) bg, var(--white) text) in dashboard/styles/components/buttons.css
2. Add focus-visible rings and accessible labels to "New PR..." / "New issue..." dropdown items in the menu handler
3. Standardize dropdown item padding/gap to the 8px grid in dashboard/styles/components/modals.css

## modal-create-pr (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `modal-create-pr-1440-light.png`
Cost: ~$0.0000 (1380 in / 95 out)

## pr-detail (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `pr-detail-1440-dark.png`
Cost: ~$0.0000 (1377 in / 653 out)

| severity | where | what | fix |
|---|---|---|---|
| high | PR detail main panel | Bare centered "Loading..." text with no skeleton or primary target, so the eye has nothing to land on while the PR loads | Render a PR-detail skeleton (title, repo/meta bar, body, comments list) using existing card tokens so the PR number/title is the first thing the eye lands on; s |
| med | "Loading..." text | Likely var(--gray-500) #6b7280 on var(--black) #111111 ≈ 3.75:1, below WCAG AA 4.5:1 for normal text | Bump loading text to var(--gray-300) #d1d5db (or var(--gray-200)) and verify contrast; set in dashboard/js/overview-store.js or the pr-detail view render |
| med | Loading region | No role="status" / aria-live="polite" announcement, so screen readers do not report that content is loading | Add role="status" aria-live="polite" to the loading container and toggle it via dashboard/js/overview-store.js when data arrives |
| low | Header pill badges (Queue 19 / Repos 14 / PRs 16 open) alongside the repo dropdown and action buttons | Pill heights appear inconsistent with the dropdown/button row, possible mixed 4px drift off the 8px grid | Standardize all header controls to a single 32px height on the 8px grid in dashboard/styles/components/buttons.css and dashboard/styles/components/badges.css |
| low | Header row: repo dropdown + Refresh + grom next + + New + settings | Unverified at 375px; likely wraps or horizontally scrolls on mobile | Test at 375px and collapse secondary actions into a more menu if they overflow; see dashboard/js/app.js header handler |

Wins: Header establishes context (grom, queue/repos/PR counts, repo filter) before content loads; Dark theme uses the token system (var(--black) background) consistently; "refreshed 3s ago" gives freshness feedback

Top 3 fixes:
1. Replace bare "Loading..." text with an aria-live="polite" status plus a PR-detail skeleton so screen readers announce the load state and the PR title/number is the primary visual target
2. Bump loading-text color from var(--gray-500) to var(--gray-300) to meet WCAG AA 4.5:1 on var(--black)
3. Standardize header pills/dropdown/buttons to a single 32px (8px grid) height in buttons.css and badges.css

## pr-detail (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `pr-detail-1440-light.png`
Cost: ~$0.0000 (1377 in / 498 out)

| severity | where | what | fix |
|---|---|---|---|
| high | PR-detail loading state | Bare "Loading…" text with no aria-live region, so screen readers get no announcement when content arrives or the view fails | Add aria-live="polite" to the loading message and swap to a labeled spinner/skeleton once data fetches; see dashboard/js/pr-detail.js |
| med | PR-detail content area | No primary action or PR metadata visible — view is stuck on loading so the eye lands on nothing actionable | When loaded, place PR title/number/repo at the top of the content column with the primary merge/close action first; see dashboard/styles/views/pr.css |
| low | Top nav bar | At 375px the "All repos (14)" dropdown, Refresh, grom next, and + New buttons crowd together and risk horizontal scroll or tap-target collision | Stack nav actions into a overflow menu below 640px; see dashboard/js/app.js nav handler and dashboard/styles/components/buttons.css |

Wins: Top nav clearly signals context: grom → PRs (16 open) selected pill, repo filter "All repos (14)", and refresh status ar; Selected state uses the dark pill (var(--black)/var(--white)) so the active section is unmistakable against the light th; Semantic color vars appear applied consistently (gray buttons, dark selected pill) matching the rest of the dashboard

Top 3 fixes:
1. Add aria-live="polite" to the "Loading…" message in dashboard/js/pr-detail.js so screen readers announce state changes
2. Replace bare loading text with a labeled spinner/skeleton in dashboard/js/pr-detail.js + dashboard/styles/components/feedback.css
3. On load, render PR title/number/repo at the top of the content area with the primary merge/close action first, per dashboard/styles/views/pr.css

## prs-list (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `prs-list-1440-dark.png`
Cost: ~$0.0000 (1376 in / 803 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Row right column (badge + Review button) | gap between status pill (risk:medium/pass/conflicts) and Review button drifts; pass uses a dot badge while others use full pills, so right-edge alignment is inc | Wrap badge+button in a flex row with fixed gap (var(--space-3), 12px) and force the Review button flush right; normalize badge width so pass dot doesn't short t |
| high | Row meta line (repo · branch · date) | body text rendered in gray-400/gray-500 on near-black surface, contrast falls below WCAG AA 4.5:1 | Raise meta text to at least var(--gray-300) (#d1d5db) on dark theme; verify with contrast check — dashboard/styles/components/lists.css |
| med | PR row at 375px | long title + repo/branch/date + status badge + Review button on one line causes truncation overlap or horizontal scroll on narrow viewports | Add media query <=375px that stacks the right column (badge above Review button) and truncates title with ellipsis instead of overflow — dashboard/styles/compon |
| med | Row primary CTA | Review button carries equal visual weight on pass, risk, and conflicts rows, so the eye isn't drawn to the rows needing action (conflicts) first | Give conflicts rows a stronger Review treatment (red outline/fill via var(--red-600)) and de-emphasize pass rows (gray-700 ghost) — dashboard/styles/components/ |
| low | Section header bar (OPEN PRs · 16/159 left, Sort: Newest first right) | title and sort control sit on different visual baselines with mixed inner padding (4px vs 8px drift) | Put both in one flex row with align-items:center and uniform 8px padding — dashboard/styles/components/cards.css |
| low | Empty/helper state | no PRs-empty state exists here (list is populated), but the 16/159 shown + filter chip combo has no clear path to clear filters | Add a small clear-all/x on the active filter pill when a filter is applied — dashboard/js/queue.js + dashboard/styles/components/badges.css |

Wins: Conflicts rows are immediately scannable via red row fill + red conflicts badge — status is color + label, not color-onl; Badge system is consistent across rows (pass green dot, risk:medium amber pill, conflicts red pill); Bulk hint "tick PRs to merge multiple at once" sets clear expectation for the select-all checkbox pattern

Top 3 fixes:
1. Standardize badge-to-Review-button gutter to a fixed 12px flex gap with flush-right button on every row (badges.css + lists.css)
2. Raise row meta text contrast to var(--gray-300) minimum for WCAG AA on dark (lists.css)
3. Add <=375px media query stacking badge above Review button and ellipsis-truncating titles to prevent horizontal scroll (lists.css)

## prs-list (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `prs-list-1440-light.png`
Cost: ~$0.0000 (1377 in / 610 out)

| severity | where | what | fix |
|---|---|---|---|
| high | conflict rows #668 / #661 / #658 | title text --red-600 (#dc2626) on --red-50 (#fef2f2) highlight ≈ 4.4:1, below WCAG AA 4.5:1; small conflicts dot also carries state by color alone | darken conflict-row title to --red-800 (#991b1b); badge already pairs color with a text label |
| med | PR list rows | right-aligned badge + Review button slot drifts with long branch/SHA meta (e.g. fix/scan-dead-code-...), breaking the 8px grid; gutters checkbox→number→title→me | give each row a fixed flexShrink:0 right slot for badge+Review button and a fixed-width meta/SHA column; lock gutters to the 8px grid |
| med | Review buttons, checkboxes, Filter/Sort dropdowns | no visible :focus-visible ring; keyboard focus is invisible | add 2px outline in var(--blue-600) on :focus-visible |
| med | PR list rows at 375px | title + meta + badge + Review button collide; no text-overflow ellipsis, risk of horizontal scrolling | clamp the PR title to 2 lines with text-overflow ellipsis and keep the action slot pinned right |

Wins: Conflict state is clearly surfaced via the red row fill plus a "conflicts" badge that pairs color with a text label (not

Top 3 fixes:
1. Add a fixed flexShrink:0 right action slot (badge + Review button) and a fixed-width meta/SHA column to each PR row so gutters lock to the 8px grid (dashboard/styles/components/cards.css, dashboard/js
2. Darken conflict-row titles from --red-600 to --red-800 (#991b1b) on --red-50 to reach ≥4.5:1 WCAG AA (dashboard/styles/components/badges.css).
3. Add :focus-visible 2px var(--blue-600) outlines to Review buttons, checkboxes, and Filter/Sort dropdowns (dashboard/styles/components/buttons.css, forms.css, selects.css).

## queue (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `queue-1440-dark.png`
Cost: ~$0.0000 (1375 in / 529 out)

| severity | where | what | fix |
|---|---|---|---|
| high | PENDING BUGS stat card priority chips | P1 x5 / P2 x3 / P3 x3 chips use mixed tight gutters (~4-12px drift) instead of a uniform 8px grid | Set a fixed gap: 8px and uniform chip padding in dashboard/styles/components/cards.css |
| med | PENDING BUGS stat card subtitle | '19 across3repos' is missing a space between 'across' and '3repos' | Insert the missing space in the rendered subtitle text (queue list/header rendering, dashboard/js/*) |
| med | Bulk action bar | 'Select all —19 filtered • 0 • 0 selected' uses tight inconsistent spacing around the em-dash and dot separators | Normalize to 8px grid spacing with consistent separators in the bulk bar (dashboard/styles/components/*) |
| med | Table row selection checkboxes | Checkboxes are small (<44px touch target) and no visible focus ring is apparent | Enlarge checkboxes to at least 44px and add a visible focus-visible ring using var(--blue-400) in dashboard/styles/components/buttons.css |
| low | Bug table (AGE + ACTION columns) | At 375px the fixed AGE and ACTION columns will overflow or force horizontal scroll; 'Open' buttons may collide with age text | Stack AGE above ACTION or collapse ACTION into a menu at mobile via media query in dashboard/styles/layout.css |

Wins: Dark theme uses semantic vars with strong contrast (P1 red badges, P3 yellow), stat cards give fast at-a-glance counts, 

Top 3 fixes:
1. Standardize PENDING BUGS priority-chip gutters to a uniform 8px gap in dashboard/styles/components/cards.css
2. Fix the missing space in '19 across3repos' subtitle text
3. Enlarge row checkboxes to >=44px touch targets with a visible focus-visible ring in dashboard/styles/components/buttons.css

## queue (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `queue-1440-light.png`
Cost: ~$0.0000 (1375 in / 940 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Queue row 'Open →' action buttons, checkboxes, and header buttons (Refresh / grom next / + New) | No visible :focus-visible ring; keyboard focus is invisible | Add a 2px :focus-visible outline in dashboard/styles/components/buttons.css (and checkboxes) using var(--blue-600) with 2px offset so focus is clear on every in |
| high | 'Open →' buttons, priority badges (P1/P2/P3), and type badges (GROM/GH/enhancement/ui/chore/feature) | Touch targets appear under 44px (buttons ~32px, badges ~26px, checkboxes ~20px) | Enforce min-height/min-width 44px with padding in dashboard/styles/components/buttons.css and dashboard/styles/components/badges.css so every tappable cell clea |
| med | Secondary metadata text — file paths ('fix/bug-271e · worktree') and PR-intro lines ('introduced in PR #60 by zephyrre') | Light gray (likely var(--gray-400)) at ~12px on white, roughly 2.5:1, below WCAG AA 4.5:1 | Bump to var(--gray-600) and/or 13px in the row cell styles (dashboard/styles/components/cards.css or queue row styles) so body-adjacent metadata passes 4.5:1 |
| med | Category badges in REPO column — 'chore' and 'feature' pills both render salmon/rose | Two different categories share one fill color so they're indistinguishable at a glance; badge height/padding also differs from the taller priority pills | Give each category its own semantic fill (e.g. chore var(--amber-100)/var(--amber-800), feature var(--blue-100)/var(--blue-800)) and unify all badge height/padd |
| med | Every queue row carries an identical black 'Open →' button; the black 'NEXT UP · GROM NEXT' panel pulls eye away | No single primary action stands out — 19 equal-weight buttons compete with the P1 red badges, and the dark sidebar panel out-contrasts the actual queue | De-emphasize secondary actions and add a left border accent (var(--red-600)) or stronger row weight to P1 rows in dashboard/js/queue.js + dashboard/styles/views |
| high | Queue table (checkbox · priority · repo+branch · title+filepath · age · action) | Six columns with long titles and fixed action buttons have no mobile adaptation; at 375px content clips or forces horizontal scroll | Switch to stacked card layout below ~640px (or sticky horizontal scroll with a pinned action column) in dashboard/js/queue.js row template + dashboard/styles/vi |

Wins: P1/P2/P3 color coding (red/dark/amber) gives instant triage signal; Top summary cards (pending bugs · open PRs · deploy state) give at-a-glance status; Consistent 'Open →' action on every row plus sort/filter/select-all bulk bar supports batch work

Top 3 fixes:
1. Add :focus-visible rings and a 44px minimum touch target to 'Open →' buttons, checkboxes, and header buttons (dashboard/styles/components/buttons.css, badges.css)
2. Raise secondary metadata text to var(--gray-600) for 4.5:1 contrast, unify badge padding to the 8px grid, and split the duplicated chore/feature salmon color (dashboard/styles/components/badges.css)
3. Collapse the six-column queue table into stacked cards below ~640px so nothing clips or scrolls at 375px (dashboard/js/queue.js row template + dashboard/styles/views/queue.css)

## repo-detail (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `repo-detail-1440-dark.png`
Cost: ~$0.0000 (1378 in / 569 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Repo not found empty state | Entire 1440px viewport is empty except one centered 'Repo not found' line and a small back button — no visual anchor or recovery path | Add an empty-state illustration plus primary/secondary CTAs (e.g., 'Browse all repos', 'Create repo') below the Queue button so the screen isn't 95% blank void |
| high | Repo not found heading | 'Repo not found' is announced as plain text with no heading semantics; screen readers get no page-title equivalent | Wrap the message in an <h1> with a unique id and reference it via aria-labelledby on the page region |
| med | Queue back button | The only recovery action is a ghost-styled '← Queue' button that competes visually with nothing and reads as secondary | Promote the Queue button to a filled primary action (var(--blue-600) bg, var(--white) text) so the escape path is obvious |
| low | Center empty-state card | Vertical rhythm of the lone message + button can't be verified against an 8px grid with no neighboring elements to align to | Lock the empty-state block to an 8px grid with a max-width container and centered gutter gutters; cap content width at ~600px |

Wins: Dark theme chrome is consistent across the top bar (var(--black) bg, var(--white) text); Top-nav pill badges (Queue 19, Repos 14, PRs 16 open) are scannable and use consistent var(--gray-*) tokens; 'Refresh', 'grom next', '+ New' button trio follows the dashboard's primary/ghost button pattern

Top 3 fixes:
1. Wrap 'Repo not found' in an <h1> with aria-labelledby so screen readers get a page title
2. Add empty-state CTAs ('Browse all repos', 'Create repo') plus an illustration to fill the 1440px void
3. Make the Queue back button a filled primary action so the recovery path is unmistakable

## repo-detail (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `repo-detail-1440-light.png`
Cost: ~$0.0000 (1378 in / 907 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Repo not found empty state | The 'Repo not found' heading and '← Queue' button are isolated in a vast empty white field with no card, container, or surrounding content, making the view feel | Wrap the empty state in a bordered card (var(--gray-200) border, var(--gray-50) fill, var(--spacing-4) padding) centered on the page, see dashboard/styles/compo |
| high | Repo not found empty state | 'Repo not found' is small gray text with no visual weight, so the eye lands on the crowded header buttons instead of the page's actual message | Increase empty-state heading to Space Grotesk at 20px/24px in var(--gray-800), add a supporting description line in var(--gray-500), and give the '← Queue' butt |
| med | Repo not found empty state | 'Repo not found' appears rendered in a low-contrast gray (likely var(--gray-500) or lighter) on white, risking failure of WCAG AA 4.5:1 for body text | Ensure empty-state heading uses var(--gray-800) and description uses var(--gray-500) minimum; verify contrast with a check, see dashboard/styles/tokens.css |
| med | ← Queue empty-state button | The arrow-button likely lacks an accessible name beyond the arrow glyph and no visible focus state is evident, failing keyboard navigation | Add an accessible label (aria-label='Return to queue' or visually-hidden text) and a visible focus-visible ring using var(--blue-600), see dashboard/js/app.js d |
| med | Header action strip | At 375px the header packs logo, Queue/Repos/PR pills, dropdown, refreshed text, Refresh, grom next, + New, and settings into one row — likely to wrap, truncate, | Collapse secondary actions into an overflow menu or stack the header at mobile breakpoints; keep the dropdown and primary actions visible, see dashboard/styles/ |
| low | Repo not found empty state | Vertical gap between 'Repo not found' heading and '← Queue' button appears inconsistent with the 8px grid (looks like 12px or 16px drift) | Set the heading-to-button gap to exactly 2 units (16px) via margin utilities, see dashboard/styles/utilities.css |

Wins: Active 'Repos 14' pill clearly signals the current section using var(--black) fill with white text, matching dashboard p; Header uses consistent token-based colors (var(--gray-*) for secondary text, var(--blue-*) accents) and the 'refreshed 8; '← Queue' escape hatch is present so users aren't dead-ended on the not-found state

Top 3 fixes:
1. Wrap the 'Repo not found' empty state in a bordered card container with var(--gray-50) fill and var(--gray-200) border so it isn't lost in empty white space (dashboard/styles/components/cards.css)
2. Bump the empty-state heading to Space Grotesk 20px/24px in var(--gray-800), add a description line in var(--gray-500), and make '← Queue' a visually prominent primary button (dashboard/styles/componen
3. Collapse the crowded header action strip into an overflow menu or stacked layout at 375px so nothing wraps or scrolls horizontally (dashboard/styles/layout.css)

## repos-list (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `repos-list-1440-dark.png`
Cost: ~$0.0000 (1377 in / 757 out)

| severity | where | what | fix |
|---|---|---|---|
| high | repo row local path | absolute paths like "/Users/geoffreygauchet/Documents/webpages/504comedy" run full width and will overflow/truncate at 375px | Cap path column width and apply text-overflow: ellipsis with white-space: nowrap in dashboard/styles/components/cards.css |
| high | toggle switches on each repo row | toggles appear ~24px tall, below the 44px minimum touch target; no visible focus ring | Enlarge toggles to >=44px and add a focus-visible ring in dashboard/styles/components/switches.css |
| med | repo row right column | "disabled"/"no deploy" text, toggle, and "Open" button sit with mixed 4px/8px/12px gutters between them | Standardize the inter-element gaps to the 8px grid in dashboard/styles/components/cards.css |
| med | local path text | path text is dim gray on dark panel, likely below WCAG AA 4.5:1 contrast | Bump path color to at least var(--gray-400) in dashboard/styles/components/cards.css |
| low | global nav vs section header | "+ New" in top nav and "+ Add repo" in the REPOS section compete as the primary add action | Keep a single add action; remove "+ Add repo" from the section or demote it to secondary in dashboard/js/repos-list view |
| low | repo row | path + counts + status + toggle + button crowd each row; "no deploy" text duplicates the disabled badge | Drop the redundant "no deploy" text and rely on the disabled badge in dashboard/js/repos-list row renderer |
| low | repo name column | repo names use UI weight while paths appear mono; scale is consistent but path size competes with counts | Keep repo names bold Space Grotesk and paths smaller JetBrains Mono; no change needed beyond existing dashboard/styles/tokens.css scale |
| low | "Open" buttons | "Open" buttons match across all rows — consistent | none needed |

Wins: Dark theme applied consistently across nav, panels, and rows; Green "deploy" badge vs gray "disabled" gives instant per-repo status signal; Repo names bold and scannable down the left edge; "Open" button placement consistent on every row

Top 3 fixes:
1. Truncate long local paths with text-overflow: ellipsis and fixed max-width so they don't crowd counts/status on the right (dashboard/styles/components/cards.css)
2. Enlarge toggle switches to >=44px touch target and add a visible focus-visible ring (dashboard/styles/components/switches.css)
3. Raise path text color to at least var(--gray-400) for WCAG AA contrast on dark panels (dashboard/styles/components/cards.css)

## repos-list (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `repos-list-1440-light.png`
Cost: ~$0.0000 (1378 in / 513 out)

| severity | where | what | fix |
|---|---|---|---|
| high | repo list row | six columns (repo name, absolute path, bug/PR count, status pill, toggle, Open button) won't fit a 375px viewport without horizontal scroll or heavy truncation | collapse the row to two lines on mobile — name on top, meta + actions below; hide the full path behind a truncated tooltip; dashboard/js/repo-views.js and dashb |
| med | repo toggle switches | no visible label or aria-label, so screen readers cannot tell what each toggle controls | add aria-label (e.g. "Toggle repo zhephree/grom") to every toggle; dashboard/js/repo-views.js |
| med | repo row gutters | mixed 4px/8px/12px spacing between name, path, counts, and actions instead of a single 8px grid | standardize all intra-row gaps to var(--space-4, 8px) and column gutters to 16px; dashboard/styles/components/cards.css |
| low | disabled / no deploy status captions | gray-400 (#9ca3af) small text on white is roughly 2.7:1, below WCAG AA 4.5:1 | bump to gray-700 (#374151) or promote to a filled badge; dashboard/styles/components/badges.css |

Wins: black "Repos 14" pill plus green "deploy" badges create an instantly scannable status hierarchy; consistent "Open" button styling across all 14 rows builds reliable pattern recognition

Top 3 fixes:
1. collapse the repo row into name-over-meta on mobile (375px) so the long absolute path never forces horizontal scroll — dashboard/js/repo-views.js + dashboard/styles/components/list.css
2. add an aria-label to every repo toggle switch (e.g. "Toggle repo zhephree/grom") — dashboard/js/repo-views.js
3. bump "disabled"/"no deploy" caption text from gray-400 to gray-700 so it passes WCAG AA 4.5:1 — dashboard/styles/components/badges.css

## tasks (dark)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `tasks-1440-dark.png`
Cost: ~$0.0000 (1375 in / 641 out)

| severity | where | what | fix |
|---|---|---|---|
| high | task list rows | rows are extremely compact — no padding between lines, making task titles bleed into each other at tiny font size | add var(--spacing-4) block padding and var(--spacing-2) block gap per row in dashboard/styles/components/task-list.css |
| med | header action bar | title "Tasks" sits flush left against the viewport edge with no left padding, while nav pills on right cram against the right edge | wrap header content in a container with var(--spacing-4) inline padding in dashboard/styles/layout.css |
| med | status badges | red error text and colored status dots convey meaning with no accessible label or aria attribute | add aria-label="error" or visually hidden status text next to each badge in dashboard/js/tasks.js |
| med | task rows | long task IDs and descriptions run edge-to-edge and will truncate/overlap at 375px with no ellipsis or wrapping strategy | apply text-overflow: ellipsis + max-width to task ID cells and wrap descriptions in dashboard/styles/components/task-list.css |
| low | task IDs and timestamps | UI text (task titles) uses JetBrains Mono instead of Space Grotesk, breaking the type scale | set font-family: var(--font-ui) on task titles, keep var(--font-mono) only on IDs/timestamps in dashboard/styles/tokens.css + task-list.css |
| low | nav pills in header | pills use mixed 4px and 8px gaps between icon and text | standardize pill internal gap to var(--spacing-2) in dashboard/styles/components/buttons.css |

Wins: dark theme uses var(--gray-800)/var(--gray-900) consistently with good contrast on var(--white) text; status color coding (red errors, green complete) is instantly scannable in the list; row height is uniform across the list, creating a clean vertical rhythm

Top 3 fixes:
1. Add block padding + gap to task list rows in dashboard/styles/components/task-list.css so titles don't collide
2. Wrap header content with var(--spacing-4) inline padding in dashboard/styles/layout.css so title and nav don't hug viewport edges
3. Add ellipsis truncation and wrapping for long task IDs/descriptions in dashboard/styles/components/task-list.css for 375px safety

## tasks (light)

Model: `opencode/nemotron-3.5-super-vl-free` · png: `tasks-1440-light.png`
Cost: ~$0.0000 (1375 in / 519 out)

| severity | where | what | fix |
|---|---|---|---|
| high | Tasks list rows | Rows ~12px tall with 6+ columns crammed into one line, ~11px gray-500 text, no breathing room between fields | Convert each row to a card with 10px vertical padding (var(--space-4)) and stacked fields in dashboard/views/tasks.css |
| high | Task row gutters | Mixed 4px/6px/12px horizontal gutters between id, status, and title columns | Standardize all intra-row gaps to 8px (var(--space-2)) via gap utilities in dashboard/styles/utilities.css |
| med | Task ids and status text | All text same ~11px weight; ids not monospace; ids and titles visually indistinguishable | Set ids to JetBrains Mono 12px (font-mono), titles to Space Grotesk 13px (font-ui) in dashboard/styles/base.css |
| med | Status badges | Status conveyed by color dot only (green/red/amber), no text label or icon | Append a text label (ok/failed/running) beside each status dot in dashboard/js/tasks.js renderRow |
| low | Task table at 375px | Multi-column row overflows viewport, forcing horizontal scroll and truncating the title | Stack columns vertically below 640px with field labels in dashboard/styles/views/tasks.css @media (max-width: 640px) |

Wins: Consistent alternating row striping (var(--gray-50) / var(--white)) aids vertical scanning; Top nav retains global filter, refresh, and pull actions

Top 3 fixes:
1. Convert each task row from a cramped single-line table to a card with stacked fields and 10px padding (var(--space-4)), dashboard/views/tasks.css
2. Add a text label to every status badge so status isn't color-only, dashboard/js/tasks.js
3. Stack task columns vertically at 375px to eliminate horizontal scroll, dashboard/styles/views/tasks.css @media (max-width: 640px)

---
Total estimated cost: $0.0000 · 26 views · scores present: 25/26 with a11y
