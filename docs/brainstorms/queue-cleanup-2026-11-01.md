# Queue cleanup — Approach B — spec

**Date:** 2026-11-01
**Status:** partially shipped — mono→sans swaps (§5/§6) and spacing fixes landed in `aed03d2`; token classes (§3) and row restructure (§9.3) still open
**Approach:** B — Idiomatic / spacing + hierarchy cleanup (recommended)
**Scope:** Queue page only, visual cleanup, header stats frozen
**Decisions:** Mono = technical only (branches, file paths, dirs, bug IDs, code, worktree paths, SHAs). All labels/headers/counts/age → sans. Repo name is mono in rows, sans when acting as header/filter title.

---

## 1. Problem

Queue feels rushed: spacing between `queue-controls` (8px), `table-head` (8px), `bug-row` (14px) is inconsistent, and typography hierarchy is flat — everything from column headers (`Prio/Repo/Bug/Age/Action`) to file paths to age uses `JetBrains Mono 10px uppercase`. Technical content is under-emphasized because structure is also mono.

Mobbin comps (Linear All Issues, Plane Your Work) show the fix: sans for structure (11px/600 muted headers), mono only for IDs/paths (11-12px), title sans 13px/600 on line 1 with technical subtitle below, consistent 12-14px row padding, hover #F9FAFB.

## 2. Goals / Non-goals

**Goals v1:**
- Consistent type + spacing system for Queue
- Clear hierarchy: title (sans) > technical (mono) > meta (sans muted)
- Reserve mono for technical content per rule above
- Light row restructure if it improves scannability

**Non-goals v1:**
- No change to header stats cards
- No new filtering/sorting logic, no API/data model change
- No token extraction beyond Queue (future pass for PRs/Repos/Config)
- No change to `fetchOverview`/`renderQueue` semantics

## 3. UX — tokens & row structure

Tokens (add under `/* --- queue cleanup (B) --- */` in `<style>`):

```css
.mono-technical { font-family:'JetBrains Mono'; font-size:12px; font-weight:500; color:#6B7280 }
.label-s { font-family:'Space Grotesk'; font-size:11px; font-weight:600; letter-spacing:0.06em; text-transform:uppercase; color:#9CA3AF }
.title-s { font-family:'Space Grotesk'; font-size:13px; font-weight:600; color:#111 }
.meta-s { font-family:'Space Grotesk'; font-size:11px; font-weight:500; color:#9CA3AF }
```

Spacing: base 4px → controls 12px pad, header 8px, row 14px 28px, gap 12px, border 1px #E5E7EB, row hover #F9FAFB.

Row (was `[badge 84][repo 140][bug flex][age 84][action 210]` single line):
```
[badge 84px fixed] [middle flex: <div class="title-s">title</div> + <div class="mono-technical">filePath</div>] [meta group: repo mono-technical + age meta-s] [action]
```
`middle` truncates with ellipsis; second line only if filePath exists.

## 4. Data model

No change. Reuses `overview.queue[]` fields: `priority`, `repo`, `title`, `filePath`, `age`, `isSecurityVulnerability`.

## 5. Components / functions

CSS: override `.table-head > div` to sans label-s, override `.queue-controls` labels to sans, add `.mono-technical`.
JS: `renderQueue()` — swap `font-family:'JetBrains Mono'` to `'Space Grotesk'` for header/label/meta spans; wrap filePath in `<div class="mono-technical">`. No new functions.

## 6. Mono audit — keep vs switch (Queue)

Switch to sans: table-head cols, queue-controls labels, filter titles, `Sort:`/`Repo` sidebar labels, counts, age, status pill text.
Keep mono: repo value in row, filePath, bugId/branch, worktree paths, code snippets. Badge `P1·SECURITY` label stays sans (not technical).

## 7. Edge cases

| case | handling |
|---|---|
| Long title, no filePath | title line-clamp 1 ellipsis, no second line, row stays 14px |
| Title + long filePath | filePath truncated ~40ch, `title=` on hover for full path |
| Security `P1·SECURITY` | badge sans 700 white on red, filePath below still mono |
| Repo in row vs header | row mono 12px, header/filter title sans |
| Focused `?repo=` | keep `background:#F9FAFB` + `border-left:3px solid #111`, just font swap |
| Empty/filtered 0 | existing empty state sans centered |
| Mobile <980px | header hides, rows flex-wrap gap 8px, middle column stacks |
| Missing age/repo | fallback `—` in meta-s |

## 8. Verification

1. `npm test` — 202 pass
2. 1440px + 375px: mono only on technical, all labels sans
3. a11y: #6B7280 on white passes 4.5:1, tab order intact
4. Screenshots before/after — consistent 14px rows, no gap mismatch

## 9. Tasks for Plan agent

1. Add tokens + `.mono-technical` + override table-head/controls to sans
2. Update `renderQueue` strings for label/meta vs technical
3. Restructure row middle to title + filePath stacked, QA truncation + focused state + mobile

## 10. Mobbin references

- Linear All Issues / High Priority Tasks — 8 hits (sans headers, mono IDs, stacked title)
- Plane Your Work — validates title over mono subtitle
- Wrike/Airtable/ClickUp — status pill confirmation, header- not mono
