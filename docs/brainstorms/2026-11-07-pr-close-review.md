# PR Detail Parity — Close/Decline, Reopen, Request Changes

**Date:** 2026-11-07
**Area:** PR detail view + SCM providers (github, gitlab, bitbucket, forgejo)
**Status:** brainstorm → ready for plan

## Context

Current PR detail (`dashboard/index.html#renderPR`) only supports Merge (plus Draft→Ready). Users want GitHub-like lifecycle: Close/Decline, Reopen, and Request changes, with full parity across all 4 forges and both surfaces (dashboard + CLI). Whenever git-adjacent work happens, it must go through `lib/scm/base.mjs#getScmProvider`.

Existing wiring:
- `lib/scm/{github,gitlab,bitbucket,forgejo}.mjs` + `scm/base.mjs` (listPRs/getPR/mergePR/closeIssue today; github richest)
- `lib/server.mjs` merge/ready/conflicts endpoints are gh-hardcoded
- `lib/cmd/merge.mjs` + `greenGate` (draft/CONFLICTING/CI)
- Dashboard rail: Checks → Conflicts(0) → Draft → Step1 Merge → Step2 Deploy → Step3 Close bug

## Decision

**Approach 2 — Idiomatic contract extension (chosen).** Extend SCM provider contract, build server + dashboard + CLI on it. Rejects:
- Approach 1 Minimal (thin wrappers, leaked inconsistencies)
- Approach 3 Extensible (full state machine/event log — overkill pre-release)

Defaults: `deleteBranch` off, `closeLinkedIssue` reuses `closeBugAndIssues`.

## Overview & Data Model

### Components

```
lib/scm/base.mjs          # contract extension
lib/scm/github.mjs        # ghPrClose, ghPrReopen, ghPrReview
lib/scm/gitlab.mjs        # glabMrClose, glabMrReopen, glabMrReview
lib/scm/bitbucket.mjs     # bbPrDecline→closePR, bbPrReopen, bbPrReview
lib/scm/forgejo.mjs       # forgejoPrClose/Reopen/Review via forgejoFetch
lib/server.mjs            # 3 POST routes, provider-aware
lib/cmd/pr.mjs            # NEW — close/reopen/review (keep <300 lines)
bin/devflow               # dispatch `pr`
dashboard/index.html      # Lifecycle card + shared textarea modal
lib/close.mjs             # reused, not changed
```

### State flow

```
Close/Decline or Request changes → modal {comment, deleteBranch?, closeLinkedIssue?/closeState}
 → POST /api/prs/:owner/:repo/:n/close|review
 → getScmForHost(host, config) → getScmProvider(scm) → provider.closePR(...)
 → if deleteBranch: delete (provider native or DELETE refs/heads/:branch)
 → if closeLinkedIssue && pr.detailBugId: await closeBugAndIssues(bugId, closeState||'dismissed', {repo})
 → 200 {ok, closed, alreadyClosed?, deletedBranch?, closeResult?} → toast + load() + renderPR()
```

CLI mirrors: `devflow pr close owner/repo 123 --delete-branch --close-issue -m "reason" --yes`

Reopen symmetric. Review via `provider.reviewPR({event:'REQUEST_CHANGES'|'APPROVE'|'COMMENT', body})`.

### Data model

No new persisted schema. `overview.json` already has `state, mergeable, reviewDecision, isDraft`.

- Extend provider type in `lib/scm/base.mjs`:
  ```js
  closePR(repo, n, {comment, deleteBranch}?)
  reopenPR(repo, n, {comment}?)
  reviewPR(repo, n, {event:'REQUEST_CHANGES'|'APPROVE'|'COMMENT', body})
  ```
- PR normalization: `state` uppercased `OPEN|CLOSED|MERGED|DECLINED` (Bitbucket DECLINED→CLOSED for UI, kept in `_raw.state`), `reviewDecision` synthesized for non-GitHub.

No new config keys; uses `hosts`, `defaults.scm`, `repos[repo].scm`, tokens.

Non-goals v1: timeline/conversation, batch close, draft conversion beyond readyPR.

## Key Interfaces

### Server

```
POST /api/prs/:owner/:repo/:n/close
  body: {comment?:string, deleteBranch?:bool, closeLinkedIssue?:bool, closeState?:'dismissed'|'resolved'}
  200 {ok:true, closed:true, alreadyClosed?, deletedBranch?, closeResult?}
  409 already closed|merged
  404 repo/PR not found

POST /api/prs/:owner/:repo/:n/reopen
  body: {comment?:string}
  200 {ok:true, reopened:true}
  409 already open/merged

POST /api/prs/:owner/:repo/:n/review
  body: {event:'REQUEST_CHANGES'|'APPROVE'|'COMMENT', body:string}
  200 {ok:true, reviewed:true}
  400 body missing for REQUEST_CHANGES
  409 merged/closed
```

Helper `attemptPrAction({repo, pr, action, opts})` does host→provider dispatch, preflight (getPR state check), then provider call + optional deleteBranch + optional closeBugAndIssues. Bitbucket label `Decline` via `provider.name==='bitbucket'`.

### Providers

- **GitHub:** `gh pr close`, `gh pr reopen`, `gh pr review --request-changes|--approve|--comment -b "<body>"`; comment via `gh pr comment` before close if body present; deleteBranch via `gh api DELETE repos/:repo/git/refs/heads/:branch`.
- **GitLab:** `glab mr close/reopen`, `glab mr note -m` for comment; deleteBranch via `glab api DELETE projects/:id/repository/branches/:branch`; request-changes mapped to note + CHANGES_REQUESTED label (synthesized decision).
- **Bitbucket:** `bb pr decline/reopen` (fallback to `POST /2.0/repositories/:repo/pullrequests/:n/decline`), `bb pr comment`, branch DELETE via API.
- **Forgejo:** `forgejoFetch` + `resolveForgejoBase` + `authHeaders()`: close via `POST /repos/:repo/pulls/:n/close` or `PATCH {state:'closed'}` (Gitea compat shim), comment via `POST /repos/:repo/issues/:n/comments`, review via `POST /repos/:repo/pulls/:n/reviews`.

Errors use `code='ALREADY_CLOSED'|'ALREADY_MERGED'|'ALREADY_OPEN'` → 409; else 500 with stripped stderr (first 800 chars).

### CLI

```
devflow pr close <repo> <pr> [--delete-branch] [--close-issue] [--close-state dismissed|resolved] [-m|--body ""] [--dry-run] [--yes]
devflow pr reopen <repo> <pr> [-m|--body ""] [--dry-run] [--yes]
devflow pr review <repo> <pr> --request-changes|--approve|--comment -m "reason" [--yes]
```

Supports `owner/repo:123` shorthand. `--dry-run` prints underlying `gh`/`glab`/`bb`/`curl` command. Without `--yes` prints plan like `devflow merge`.

### Dashboard

Lifecycle card below Step1 Merge:

```
[Step1 Merge]
[Lifecycle · PR #123 · OPEN]  → Close / Request changes (OPEN) | Reopen (CLOSED/DECLINED/MERGED)
[Step2 Deploy · Step3 Close bug]
```

Shared modal `openPrActionModal(action)`:
- textarea (required for request-changes)
- Close-only: `[ ] Delete branch` (off) + `[ ] Also close linked issue · bug_xxx → dismissed|resolved` (disabled if no detailBugId)
- Footer Cancel + destructive/primary action

No inline styles; classes in `dashboard/styles/views/pr.css` + `tokens.css`.

## Edge Cases

| Case | Handling |
|---|---|
| Already closed → close | 409 already closed, toast + refresh; CLI exits 0 |
| Already open → reopen | 409 already open |
| Merged → close/review | 409 already merged |
| Missing CLI (gh/glab/bb) | Actionable error: `... requires glab CLI — install or set scm` |
| Protected branch on delete | Swallow 403/422, `{deletedBranch:false, warning}` but close still ok |
| No linked bug + closeIssue | Disable checkbox; CLI warns `no linked bug` but succeeds |
| Empty comment on request-changes | 400 both client+server |
| Forgejo host unknown | Fail-closed with `set hosts["…"]="forgejo"` hint |
| BB DECLINED vs CLOSED | Normalize DECLINED→CLOSED for state, keep _raw, label switches |
| Branch already deleted | DELETE 404 swallowed |
| Auth missing | Forgejo needs FORGEJO_TOKEN; GH/GL/BB rely on CLI auth status |

## Verification

Automated:
- `test/scm-pr-close.test.mjs` — mock execFile/fetch per provider, cover close+comment+deleteBranch, reopen, review events, alreadyClosed/Merged, missing CLI.
- `test/server-pr-actions.test.mjs` — mock getScmProvider, verify 409/400/200 and closeLinkedIssue → closeBugAndIssues mock.
- `test/cmd-pr.test.mjs` — dry-run printing, --yes invocation.

Manual matrix (one repo per forge):
- GH: close+deleteBranch, reopen, request-changes blocks reviewDecision, approve clears, close+closeIssue dismisses Detail bug
- GL via glab, BB via bb (if missing verify actionable toast), Forgejo via API

## Handoff

- Spec: this file
- AGENTS.md delta: document `lib/scm/base.mjs` contract (closePR/reopenPR/reviewPR) + hosts→forgejo norm
- CSS: new `lifecycle-card`, `pr-action-modal`, `btn--destructive` in pr.css/tokens.css
- Next: Plan agent to break into tasks (scm impls → server → dashboard → CLI → tests)

## Implemented (2026-11-07)

One atomic pass, tasks 1–10 in order. `npm test`: 249 pass, 0 fail (38 new: `test/scm-pr-close.test.mjs` 21, `test/server-pr-actions.test.mjs` 11, `test/cmd-pr.test.mjs` 6).

- Contract (`lib/scm/base.mjs`): `closePR/reopenPR/reviewPR` JSDoc + `normalizePrState` (`DECLINED`→`CLOSED`; `MERGED`/`OPEN` pass through).
- Providers: `ghPrClose/Reopen/Review` (comment-then-close, `gh api DELETE` branch refs, idempotency via `ghPrView`); `glabMrClose/Reopen/Review` (note + `CHANGES_REQUESTED` label attempt, synthesized decision); `bbPrDecline/close` alias + reopen/review (comment prefix fallback, `DECLINED`→`CLOSED` in list/view with `_raw.state` preserved); `forgejoPrClose/Reopen/Review` (`forgejoFetch` + `POST .../close` → `PATCH {state}` shim, reviews endpoint → issue-comment fallback).
- Server (`lib/server.mjs`): `resolveScmForRepo` (per-repo scm → local origin → defaults) + `attemptPrAction` + `POST /api/prs/:owner/:repo/:n/{close,reopen,review}` with 409/400/500 mapping, `closeBugAndIssues` reuse behind `closeLinkedIssue` (warns when no bug), `ready` guarded GH-only. `overview.mjs` now emits `scm` per repo for the dashboard label switch.
- Dashboard: Lifecycle card between merge and deploy (Open → `Close`/`Decline` + Request changes; Closed/Declined → Reopen; Merged → disabled), shared `openPrActionModal` (required textarea for REQUEST_CHANGES, delete-branch + linked-issue rows close-only), toast + `load/renderPR/updateChrome` on success.
- Styles (`views/pr.css` only): `lifecycle-card`, `pr-action-modal`, `pr-action-stack/text/state`, `btn--destructive` (semantic vars, no raw hex); destructive reuses existing danger tokens.
- CLI (`lib/cmd/pr.mjs` + `bin/devflow`): close/reopen/review with `--dry-run`/`--yes` plan-then-run, `owner/repo:123` shorthand, new `parseArgs` flags (`--request-changes|--approve|--comment`, `-m/--body`, `--close-issue`, `--close-state`); `--close-issue` without a bug warns but succeeds.
- AGENTS.md: `pr` command lines, key-flows bullet, test count 202→249.

Deliberate deviations: provider `closePR` owns branch deletion internally (server just passes `deleteBranch` through) instead of a server-side delete step; dashboard shows no `reviewDecision` badge beyond the toast/JSON (display-only per v1 non-goals). Manual 4-forge matrix still open — automated suites mock `execFile`/`fetch` boundaries only via dry-run + HTTP stubs.

