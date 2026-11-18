# Refresh button countdown ring

## Context
Global Refresh button in nav currently uses `span#refreshedAgo` ("refreshed Ns ago",
ticking every second) next to `button#refreshBtn`. Goal: reduce topbar width (~100px
saving) by replacing the text with a colored border that grows around the perimeter
of the refresh button like a progress bar showing when it will refresh again.

Decisions (2026-11-18):
- Ring tracks countdown to next auto-refresh (60s cycle), not freshness count-up.
- Remove text entirely; exact time lives in tooltip + screen-reader label only.
- Visual: conic-gradient perimeter ring, single muted color.
- Approach: Standard (class + helper, token-compliant, a11y-safe).
- Reset on both manual + auto success. On failure: hold at full + tooltip update.

## Goal
Remove `span#refreshedAgo` from topbar, replace ticking text with single-color
conic-gradient perimeter ring on `#refreshBtn` showing countdown to next auto-refresh.

## Scope
IN: index.html (delete span), buttons.css (.btn--countdown + --refresh-p +
@supports fallback + reduced-motion), new js/refresh-ring.js helper,
rewire app.js ticker + chrome.js updateChrome + overview-store.js load() settle.
OUT: interval value change, backend, stale-banner, footer, generic ring component.

## Overview & data model
Current:
- `dashboard/index.html:53-55` — `.topbar-right` = `span#refreshedAgo.meta` + `button#refreshBtn.btn`
- `dashboard/js/app.js:312-323` — 60s `load({isAuto:true})` + 1s ticker rewriting text from `S.lastGeneratedAt`
- `dashboard/js/chrome.js:123-125` — `updateChrome()` also rewrites same text (two writers)

Proposed:
- HTML: delete span. Button becomes `<button class="btn btn--countdown" id="refreshBtn">Refresh</button>`.
- CSS (new class in `dashboard/styles/components/buttons.css`, tokens from `tokens.css`):
  position relative, `--refresh-p: 0 -> 1` set from JS, conic-gradient ring via
  padding-box/border-box trick so it hugs perimeter + respects border-radius.
  Single color: muted `var(--text-muted)` or `var(--blue-600)` at low alpha so dark
  mode + classic/violet/ocean/ember palettes follow for free. `is-refreshing` spins icon.
- JS state: reuse `S.lastGeneratedAt`, add `nextRefreshAt = lastCompletion + 60000`.
  Ticker sets `--refresh-p` + `title` + `aria-label`. Consolidate two writers into
  one helper (`refresh-ring.js` or in `chrome.js`).

No backend / config / overview.json changes. Stale banner + footer untouched.

## Behavior
- `nextRefreshAt = Date.now() + 60000` on every load() success (manual + auto).
- Ticker (1s): `--refresh-p = clamp(elapsed/60000)` + `title = refreshed Ns ago / auto in Ms`.
- aria-label static except success/fail flips to avoid announcement spam:
  base `"Refresh, auto-refreshes every 60 seconds"`.
- Failure: hold p=1, `title = "refresh failed — retrying…"`, stays until next success. No red.
- Hidden tab: recompute from timestamps (Date.now() diff), never tick-count.
- Disabled/refreshing: existing disabled + text stays; ring pauses, icon spins unless reduced-motion.

## Styling constraints
- No inline styles, semantic vars only, BEM `btn--countdown`, `is-*` for JS state.
- `tokens.css` literals only, component file uses semantic aliases.
- `@supports` fallback: plain button if no conic-gradient support.
- `prefers-reduced-motion: reduce`: no transition/spin.
- Format with `npm run format` (prettier tabs).

## Edge cases
- Manual click + auto load both reset clock on success.
- Offline/gaps: hold full + tooltip, single color (no color-only meaning issue).
- Screen reader: title dynamic, aria-label static (updated at most on settle/focus).
- 375px mobile: verifies topbar no longer overflows (see ui-critique-2026-11-16.md).
- Conic-gradient widely supported; fallback is graceful degradation.

## Tests / verification
- Static assertions (extend `test/server-static.test.mjs` or new suite):
  no `refreshedAgo` in index.html, `btn--countdown` present, no per-second
  `textContent = refreshed` write remains, helper sets `--refresh-p` + `title`.
- Manual matrix: light/dark, reduced-motion, offline-hold, 375px overflow, tooltip accuracy,
  ring fills over 60s, manual click resets.
- Run relevant suite + `npm test` before PR.

## Non-goals (v1)
- Changing 60s interval, touching stale-banner/footer copy, reusable ring for CI/autofix polls,
  multi-color green-to-amber progression.
