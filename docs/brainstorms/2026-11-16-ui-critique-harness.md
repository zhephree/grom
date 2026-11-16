# Live UI Critique Harness — view-by-view screenshot + vision model

**Status:** spec — Approach 2 (Playwright live capture, section-by-section, `muse-spark-1.3` primary)
**Date:** 2026-11-16
**Decision:** Approach 2 — idiomatic Playwright harness against live `grom` dashboard at `http://127.0.0.1:4747`. No Paper, no visual regression diff in v1. Captures both `light` + `dark` themes.

---

## 1. Overview & data model

### Problem
Paper artboards drift from prod. User wants *all* of grom UI critiqued for design quality, but not as one giant page — section-by-section so feedback is actionable. Need live truth (running dashboard) via screenshot or browser integration, with a cheap vision model loop.

### Goal
Repeatable harness that walks every dashboard view, screenshots it live (desktop + optional mobile), feeds PNG + design tokens to a vision model, and writes a per-view critique report with concrete fixes. Re-runnable before/after a design pass to measure delta. Cost stays at pennies per full run.

### Non-goals v1
- No auto-fix / auto-apply of suggestions
- No Paper artboard comparison
- No pixel-diff visual regression against baseline
- No inline overlay annotations (future: extension)
- No committed PNGs (cache only)

### View matrix — one capture + critique per row

Both themes captured per view (`light` then `dark` via `localStorage grom:theme` toggle and `data-theme` attribute). Primary viewport `1440x900`, optional `375x812` mobile pass flagged.

| # | View | Hash / Route | Prereqs to seed | Modal / interaction before capture |
|---|------|--------------|-----------------|-----------------------------------|
| 1 | Queue | `#/` or `#queue` | overview with 2-3 bugs/PRs mixed states (open/closed, P1/P2) | Bulk bar: select 2 rows |
| 2 | Issue Detail — Open | `#bug/:id` (open) | open bug with comments | Close dropdown (Resolved/Dismissed), Timeline `<details>` expanded |
| 3 | Issue Detail — Closed | `#bug/:id` (closed) | closed bug | Reopen modal |
| 4 | PRs List | `#prs` | open + merged PRs | Bulk close |
| 5 | PR Detail | `#pr/:repo/:n` | diff + comments + lifecycle card | Merge / Close / Reopen / Review modals; diff wrap toggle |
| 6 | Repos List | `#repos` | >=2 repos | — |
| 7 | Repo Detail | `#repo/:owner/:repo` | branches + PRs | Create PR modal, Push banner (select unpushed branch) |
| 8 | Config — Discovery | `#config` / `#config#discovery` | — | — |
| 9 | Config — Automation | `#config#automation` | — | — |
| 10 | Config — Per-Repo | `#config#repo-:owner__repo` | expand one repo row | — |
| 11 | Config — Appearance | `#config#appearance` | — | theme + palette (if shipped) |
| 12 | Tasks / Jobs | `#tasks` | one terminal task + one running | Task log drawer |
| 13 | Modals (standalone) | overlay | — | Create PR (with ✨ Generate), Bulk Bug Close, PR Action — each as isolated PNG with backdrop |

Total v1: 13 views x 2 themes = 26 PNGs (13 if single theme). With mobile: x2.

### Model selection

Costs per 1M tokens. A view screenshot + prompt ~1.5-3k tokens.

| role | model id | cost in/out | why |
|------|----------|-------------|-----|
| **Primary (recommended)** | `opencode-go/muse-spark-1.3-contributor` | $0.10 / $0.20 | Built for frontend/UI critique + code. Cheapest pro. ~$0.04 for all 13 views. |
| **Free dry-run** | `opencode/nemotron-3.5-super-vl-free` | $0 / $0 | VL native vision, zero cost to validate loop. Use for `--free` flag. |
| **Alt cheap** | `opencode-go/gpt-6-luna` | $0.10 / $0.50 | Tiny GPT-6, strong vision + taste at Haiku price. Good second opinion. |
| **Escalation** | `opencode/gemini-3.8-flash` | $0.75 / $3.75 | Best vision judgment mid-tier. Re-run only low-scoring views (<3/5). |
| **Escalation 2** | `opencode-go/mimo-v2.6-pro` | $0.435 / $0.87 | Best sub-$1 reasoning, near-frontier taste. |

Full run on Spark: ~13 views x ~2k tokens x $0.10 = ~$0.003 input + output ~$0.01 = <$0.02. Both themes ~$0.04.

### State flow

```
grom serve --port 4747 (loopback, no X-Forwarded-*)
  -> capture.mjs: setTheme('light'), goto 127.0.0.1:4747#queue, wait #app[data-ready], screenshot
  -> setTheme('dark'), repeat -> .cache/grom/ui-critique/<YYYY-MM-DD>/<view>-<viewport>-<theme>.png
  -> critique.mjs: for each PNG -> read tokens.css + viewMeta -> POST to model (vision) with prompt.md
  -> write .cache/.../<view>-<theme>.json + aggregate docs/brainstorms/ui-critique-YYYY-MM-DD.md
  -> report.mjs: markdown table per view (scores, top 3 fixes), file refs
```

Theme helper:
```js
async function setTheme(page, t){ // t='light'|'dark'
  await page.evaluate(tt=>{
    localStorage.setItem('grom:theme', tt);
    document.documentElement.dataset.theme = tt;
  }, t);
  await page.reload({waitUntil:'networkidle'});
}
```

### Data model

```js
// .cache/grom/ui-critique/2026-11-16/queue-1440-light.json
{
  view: "queue",
  route: "#queue",
  viewport: "1440x900",
  theme: "light",
  png: ".cache/grom/ui-critique/2026-11-16/queue-1440-light.png",
  model: "opencode-go/muse-spark-1.3-contributor",
  critique: {
    scores: { hierarchy: 3, spacing: 2, color: 4, typography: 3, a11y: 2, density: 3 }, // 1-5
    issues: [
      { severity:"high", area:"spacing", where:"Queue bulk bar", what:"4px/8px/12px mixed gutters", fix:"Standardize to 8px grid, see dashboard/styles/components/cards.css:42" }
    ],
    wins: ["Clear P1 vs P2 distinction"],
    top3Fixes: ["...","...","..."]
  },
  tokens: { input: 1820, output: 640, costUsd: 0.0003 }
}
```

Only `docs/brainstorms/ui-critique-YYYY-MM-DD.md` is committed. PNGs + JSON stay in `.cache` (gitignored).

---

## 2. Key interfaces

### `scripts/ui-critique/prompt.md` — shared rubric

```
You are a senior product designer critiquing a live app screenshot.
Context: grom dashboard (vanilla HTML, no build), view=<view>, viewport=<viewport>, theme=<theme>, design tokens=<tokens.css excerpt>.
Rubric: hierarchy / information density / spacing (8px grid) / color & contrast / typography (Space Grotesk + JetBrains Mono) / component consistency / a11y (WCAG AA) / responsive behavior.
Output JSON only: {scores, issues[{severity,where,what,fix}], wins, top3Fixes}
Be specific: cite pixels, tokens (var(--...)), and file paths (dashboard/styles/*, dashboard/js/*) where fix lives. No vague "improve spacing". Reference 375px behavior if mobile PNG provided.
```

Tokens injected: raw `dashboard/styles/tokens.css` (both raw hex + semantic aliases) truncated to ~2k chars, plus `dashboard/styles/base.css` spacing scale excerpt.

### `scripts/ui-critique/capture.mjs` (~180 LOC)

```js
// deps: playwright (devDep, npx playwright install chromium)
// usage: node scripts/ui-critique/capture.mjs [--theme light|dark|both] [--viewport 1440|375|both] [--view queue,pr-detail]
export async function captureView({ view, route, viewport, theme, outDir })
```

Steps per view:
1. `browser.newPage({viewport:{width,height}, deviceScaleFactor:1})`
2. `setTheme(page, theme)` before first nav (also sets localStorage for FOUC guard).
3. `page.goto('http://127.0.0.1:4747'+route, {waitUntil:'networkidle', timeout:8000})` fallback to `domcontentloaded` on timeout.
4. `page.waitForSelector('#app[data-ready], #app', {timeout:3000})` and `page.waitForTimeout(400)` for overview fetch.
5. If modal view: `page.click('[data-open="..."]')` then `waitForSelector('.modal.is-open')`.
6. If timeline: `page.click('.bug-timeline summary')` if collapsed.
7. `page.screenshot({ path, fullPage: view!=='modal', type:'png' })` — downscale via `sharp` to max 1440w if >2.5MB before critique (vision cost = pixels).

Auth: loopback bypass means no header on `127.0.0.1` without `X-Forwarded-*`. If `GROM_TOKEN` set or `serve.token` in config, also set `page.setExtraHTTPHeaders({Authorization: 'Bearer '+token})` and `page.context().addCookies([{name:'grom_token', value:token, domain:'127.0.0.1'}])` for safety. Document `grom serve --port 4747` prereq.

CLI flags: `--theme both` (default both per user request), `--viewport 1440` default, `--both-viewports` adds 375, `--view` filter for single-view iteration, `--out .cache/grom/ui-critique/2026-11-16`.

### `scripts/ui-critique/critique.mjs` (~150 LOC)

```js
// usage: node scripts/ui-critique/critique.mjs [--model opencode-go/muse-spark-1.3-contributor] [--free] [--view queue]
// --free swaps to opencode/nemotron-3.5-super-vl-free
// --escalate re-runs views scoring <3 with gemini-3.8-flash
export async function critiquePng({ pngPath, view, theme, viewport, model })
```

- Reads PNG as base64, builds messages: `[{role:'system', content: prompt.md}, {role:'user', content:[{type:'image', ...}, {type:'text', text: viewMeta}]}]`
- Calls `opencode run --model <id>` (or direct API via `lib/agent` helper) with `response_format: json_object` if provider supports.
- Retry once on non-JSON, then log `WARN invalid JSON for <view>-<theme>`.
- Writes JSON sidecar + appends to report markdown.

Batch: sequential per view to respect rate limits on free tier; 1s delay between calls.

### `scripts/ui-critique/report.mjs` (~70 LOC)

Aggregates all `*.json` in cache dir -> `docs/brainstorms/ui-critique-YYYY-MM-DD.md`:

```md
# UI Critique — 2026-11-16 (both themes, 1440)

| view | theme | H | S | C | T | A11y | top fix |
|------|-------|---|---|---|---|------|---------|
| queue | light | 3 | 2 | 4 | 3 | 2 | standardize bulk bar to 8px grid |
| queue | dark | 3 | 2 | 3 | 3 | 3 | increase bulk bar contrast 2.1 -> 4.5:1 |
```

Plus per-view detail sections with `issues` table and file refs.

### `package.json`

```json
{ "scripts": { "ui:critique": "node scripts/ui-critique/capture.mjs && node scripts/ui-critique/critique.mjs", "ui:critique:free": "node scripts/ui-critique/capture.mjs && node scripts/ui-critique/critique.mjs --free" } }
```

Dev dep: `playwright` + `sharp` (resize only, optional). No build step — plain ESM, Node >=20, tabs indent per AGENTS.md.

---

## 3. Edge cases & failure modes

| case | handling |
|------|----------|
| auth required | loopback bypass on 127.0.0.1 handles local; if token set, add Authorization + cookie. Fail with `ERR 401 — run grom serve with GROM_TOKEN or check config` |
| empty queue / no PRs | harness warns `empty state — seeding advice`; capture still valuable (empty-state critique). Optional `?mock=1` fixture future, not v1 |
| lazy timeline collapsed | explicitly click `<details><summary>` and wait; if missing, skip |
| modal backdrop | capture with backdrop (fullPage false, centered modal). Also capture background page without modal for context — two PNGs for modal views |
| diff wrap nowrap vs wrap | capture both: default wrap + toggle `is-nowrap` via `page.click('[data-diff-wrap]')` then second screenshot |
| network timeout (overview fetch 5s) | still screenshot — banner `prsIncomplete` / spinner is real UI state worth critiquing; log WARN |
| huge fullPage PNG (retina, long queue) | `sharp` resize to 1440w, keep aspect; if still >2MB, jpeg fallback 85% (vision tolerates) |
| model returns prose not JSON | retry once with `Respond JSON only` suffix; if still prose, extract ```json block; if fail, write raw + mark `needs Manual Review` |
| free tier rate limit | sequential + 1s delay; on 429 backoff 5s retry once, then skip and note in report |
| both themes requested | run light then dark sequentially per view to reuse browser context; cost doubles, documented in report header |
| mobile viewport | 375x812 — run only if `--both-viewports`; note horizontal scroll / truncation issues separately |
| cache dir | `.cache/grom/ui-critique/` already gitignored via `.cache`; `report.mjs` creates `docs/brainstorms/ui-critique-*.md` only |

---

## 4. Verification

### Manual

1. `grom serve --port 4747` running, `grom status --json` shows repos.
2. `node scripts/ui-critique/capture.mjs --view queue --theme both` -> two PNGs `queue-1440-light.png` + `queue-1440-dark.png` in `.cache/...` look correct (light bg vs dark bg, data-theme applied).
3. `node scripts/ui-critique/critique.mjs --view queue --free` -> `queue-1440-light.json` exists, valid JSON, `scores` 1-5, `top3Fixes` length 3, file refs include `dashboard/styles/*`.
4. Full run: `npm run ui:critique:free` completes 13 views x 2 themes = 26 PNGs + 26 JSON + one markdown report.
5. Second run with `--model opencode-go/muse-spark-1.3-contributor` costs <$0.05 total (check token log in JSON).
6. Flip a token (e.g., change `--space-2`) and re-run — report shows score delta.

### Automated

- `test/ui-critique.test.mjs` (new, ~15 cases): prompt builds valid JSON schema, view matrix has 13 entries, theme flag expands 13->26, png resize helper strips >2MB, invalid JSON retry extracts block, cost calc <0.10 for full run.
- `npm test` green (657+ tests).
- `npm run format:check` passes (tabs).
- `grep -r "style=" dashboard/js` still only `ansiToHtml`.

### Visual / a11y checks in critiques

Each view critique must mention contrast (WCAG AA), spacing grid, and responsive note if mobile captured. Report lints: fail if any view lacks `scores.a11y`.

---

## 5. File checklist for Plan agent

| # | file | action |
|---|------|--------|
| 1 | `scripts/ui-critique/prompt.md` | new — shared rubric |
| 2 | `scripts/ui-critique/capture.mjs` | new — playwright, theme toggle, view navigation, screenshot |
| 3 | `scripts/ui-critique/critique.mjs` | new — vision model loop, JSON sidecars |
| 4 | `scripts/ui-critique/report.mjs` | new — aggregate markdown |
| 5 | `package.json` | add `ui:critique` scripts, devDeps `playwright`, `sharp` optional |
| 6 | `.gitignore` | confirm `.cache/` already ignored |
| 7 | `docs/brainstorms/ui-critique-YYYY-MM-DD.md` | generated per run (not template) |
| 8 | `test/ui-critique.test.mjs` | new — schema + view matrix + cost guard |
| 9 | `AGENTS.md` | note harness location if project rule |

---

## 6. Execution order for Plan

1. Spike capture for 1 view (Queue) + both themes proof
2. Expand to all 13 views + modal triggers + diff toggle
3. Add critique loop with `--free` first, then `--model` flag
4. Add report aggregation + markdown template
5. Add tests + cost guard + docs
6. Optional: `--both-viewports` (375) after desktop stable

---

## 7. Open tuning

- Lock viewport: 1440 is desktop standard; 1280 alternative if queue table overflows. Decide after first capture.
- Confirm `data-theme` vs `localStorage grom:theme` precedence — mirror `dashboard/js/theme.js` exactly.
- Decide whether to commit one reference PNG set for PR review or keep cache-only (recommend cache-only, report embeds relative paths).

