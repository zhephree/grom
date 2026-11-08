# Plan — PR Lifecycle v1.1 Polish: Review Badge, 409/Empty States, Per-SCM Links

**Source:** `docs/brainstorms/2026-11-07-pr-close-review.md` + shipped v1 (`lib/scm/base.mjs` contract, 249 tests)
**Date:** 2026-11-07
**Owner:** devflow — PR detail parity polish
**Applies to:** All 4 forges (GitHub primary, Bitbucket daily, GitLab incoming, Forgejo). No new config keys, no new persisted schema, one atomic PR.

## Goal

Make the shipped `close/reopen/review` feel done: surface the already-synthesized `reviewDecision`, stop 409s from leaving buttons enabled, and stop linking every PR to `github.com`.

## Non-goals (deferred to v1.2)

- Timeline / conversation rendering (read-only, separate brief)
- Gating `CHANGES_REQUESTED` in `greenGate` (display-only stays for v1.1; opt-in flag in v1.2)
- Batch close
- Linked-issue `dismissed` vs `resolved` wording change (v1.2)

## Decisions

- **Review badge is display-only** in v1.1 — does not block `Merge` (whether GH protection is on or off, devflow stays permissive until the opt-in flag lands in v1.2).
- **409 handling reuses existing disabled styling** (`is-disabled`, `is-muted`, `is-faint`) — no new layout.
- **Per-SCM link derives from `overview.mjs:repo.scm` + `repo.host`** — Forgejo host via `overview.repos[].host`; if missing, show `View on Forgejo` to `codeberg.org` or hide link (don't guess and don't send tokens).

## Architecture

### Components

```
dashboard/index.html      # renderPR() badge + getFilteredPRs/syncPRFilterPanel + openPrActionModal 409 path + scmLink()
dashboard/styles/views/pr.css  # pill/badge reuse, no new raw hex, semantic vars only
lib/overview.mjs          # already emits repo.scm (done in v1); no change
lib/server.mjs            # already returns code ALREADY_CLOSED|ALREADY_MERGED|ALREADY_OPEN + scm in attemptPrAction; no change
test/scm-pr-close.test.mjs / test/server-pr-actions.test.mjs  # small extensions, no new suites
```

### 1 — Review badge + list filter

**Detail rail** — below the `OPEN/CLOSED/MERGED` state in `renderPR()`, when `pr.reviewDecision` is set:

- Pill: `CHANGES_REQUESTED` → amber/warn (`--amber-200`/`--amber-800`), `APPROVED` → green/ok, `COMMENTED` → muted. Reuse `prio-tag` / `pill` tokens, BEM `--modifier`, `is-*` for JS state per `AGENTS.md`.
- Helper line (meta, 11px): `New push dismisses request — review is stale until re-requested` (GitHub behavior, informative for GL/BB/FJ where we synthesize).

**List** — `getFilteredPRs()` already has `prFilterState.review: Set()` (empty). Add Review filter group: `No review`, `CHANGES_REQUESTED`, `APPROVED`, `COMMENTED` to `syncPRFilterPanel()` using existing `normalizeReview()`.

### 2 — 409 / empty-state polish

**Preflight (client):** Before `POST /api/prs/:repo/:n/{close,reopen,review}`, re-check cached `pr.state` (from `overview.repos[].openPRs` or last `GET /api/prs/:repo/:n`). If already in the target state, toast `Already {closed|merged|open} — refreshed.` + `await load(); await renderPR(); updateChrome();` without POSTing.

**On 409:** Map `code` in JSON (`ALREADY_CLOSED`, `ALREADY_MERGED`, `ALREADY_OPEN`) to:
- `showToast('Already {closed|merged|open} — refreshed.', 2500)`
- `await load(); await renderPR(); updateChrome();`
- Disable the lifecycle button that triggered it (`disabled`, `is-disabled`, hint `Already closed — refreshed`) so a second click doesn't re-POST.

Existing `openPrActionModal` success path already does `load/renderPR/updateChrome`; 409 path should mirror it. Keep `lifecycle-card` border-dashed styling.

### 3 — Per-SCM "View on <host>" link (fix #9)

Replace hardcoded `https://github.com/${repo}/pull/${n}` in `renderPR()` header and list row links with `scmLink(repo, n, scm, host)`:

- `github` → `https://github.com/${repo}/pull/${n}` (and `https://github.com/${repo}` for repo link)
- `gitlab` → `https://${host||'gitlab.com'}/${repo}/-/merge_requests/${n}`
- `bitbucket` → `https://bitbucket.org/${repo}/pull-requests/${n}`
- `forgejo` → `https://${host||'codeberg.org'}/${repo}/pulls/${n}` (host from `repoState.host`; if missing, fallback to `codeberg.org` or hide link — don't fabricate)

`host` comes from `overview.mjs:repo.host` (populated from `discover.mjs` origin) or `config.hosts` map. No `resolveForgejoBase` call from the dashboard (would leak token logic).

## Verification

- **Automated:** Extend `test/server-pr-actions.test.mjs` with 409-code assertions for the preflight-equivalent path (already has 409 cases — add `ALREADY_*` code checks); smoke `normalizeReview` badge mapping in `test/scm-pr-close.test.mjs`. No new suites, keep `npm test` under 300 lines per file.
- **Manual 4-forge:** GH OPEN with `CHANGES_REQUESTED` shows amber badge + filter `review:CHANGES_REQUESTED` finds it; BB OPEN still shows `Decline` label; GL/FJ header links point to correct host; 409 path: close an already-closed PR → toast `Already closed — refreshed.`, button disables, no second POST; reopen on OPEN → 409 `ALREADY_OPEN`.

## Handoff

Spec is this file. Build agent: dashboard + `pr.css` + small test extensions. No `AGENTS.md` change beyond test count if suites grow. After this, hand off to v1.2 brief.
