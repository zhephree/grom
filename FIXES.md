# fixes

One-time write-ups for bug fixes. Standing conventions go in AGENTS.md.

## 2026-12-22 — merged branch still nudged "Recent push · Create PR"

The branches endpoint already computes `hasMergedPr` from a fresh 100-recent PR slice (with the lastCommitAt guard), but `branchHasMergedPr()` only checked overview's `openPRs` ("all open + recent 30"). Right after a merge, overview can still show the PR as OPEN or miss it past the recent-30 window, so `pickBannerCandidate` kept nudging `fix/detail-graceful-fallback · Create PR → main` even though PR #541 was merged. Trust `branch.hasMergedPr` first and fall back to overview's openPRs; `test/dashboard-nudge-merged.test.mjs` pins the server-flag path.

## 2026-12-19 — merging a stacked parent could delete its child PRs silently (grom-129 fallout)

PR #513 (grom-129) was based on `grom-128-mobile-actions`; merging #512 deleted that base branch, and GitHub auto-closed #513 unmerged — its fix never reached main and the branch kept getting nudged. Deleting a parent branch during merge had no warning or guard.

Fixed across the merge path and dashboard:
- `lib/tasks/handlers/merge.mjs#attemptSingleMerge` checks open child PRs (`provider.listPRs(repo, { openOnly: true })` where `baseRefName` is this PR's head) when `deleteBranch` is set and refuses with `code: 'DELETE_PARENT_BRANCH'` + `deleteParentBranch: {branch, children}` (409 in `POST /api/merge`) until the caller passes `allowDeleteParentBranch: true`. `force` does not bypass it; lookup errors fail open. Flag threaded through single/bulk routes and background `merge`/`bulk-merge` tasks (`lib/tasks/run.mjs`).
- Dashboard `branches.js#stackedChildPrs`/`stackedChildPrText` derive the warning from overview's openPRs: class `.pr-detail__merge-warn` on rail checkbox (`#deleteBranchRailWarn`) and single-merge modal (`#deleteBranchWarn`), shown when delete-branch is checked; bulk modal (`#bulkDeleteWarn`) lists overloaded parent branches. The modal catches a server-only 409, shows the child list without a JSON dump, and re-submits with `allowDeleteParentBranch` on `Merge anyway`; current-overview cases send the flag only after the warning is visible. Hold-to-merge passes it only when the rail already showed children; quick actions accept/pass the flag.
- Added one fake-provider test in `test/merge-gate.test.mjs` for blocked + confirmed merge; `test/BUDGET.json` 16000→16040 (+34 LOC, history entry, reviewer sign-off noted). No dashboard DOM test harness exists.
- Verified headless Playwright with mocked overview + delayed `/api/merge`: rail warning toggles with the checkbox, modal prefill shows the same warning and sends the flag, a server-only 409 closes the drawer, shows the warning, labels the button `Merge anyway`, and the second click sends `allowDeleteParentBranch: true`; bulk warning + flag verified too. `format:check` clean, full suite 834 pass (with `GIT_EDITOR`/`GIT_SEQUENCE_EDITOR` unset).

## 2026-12-19 — stacked PR relationships now visible on rows and detail

A child PR stacked on another open PR's branch looked identical to any ordinary PR in the list and detail view; only the merge-warning work knew about the relationship.

Added pure helper `dashboard/js/stacked.js` (`prStackInfo`, `stackShortText`, `stackFullText`): an open PR is a child when its `baseRefName` equals another open PR's `headRefName` in the same repo, and a parent when others base on its head. Merged/closed PRs are ignored.

- **Row status** (`dashboard/js/pr-list.js`): `prStatusPill` wraps the existing pill plus a `.pr-status__stack` caption (`stack` icon + `child of #10` / `parent of #11`, both joined; multi-child parents read `parent of N PRs`) with a full `stackFullText` tooltip; `prStatusDetail` adds a rich `Stack` row listing parent/children with titles, so stacked rows get the status caret/popover even when that's their only detail. `views/pr.css` adds `.pr-status__body`/`.pr-status__stack` (132px column unchanged; mobile wraps fine).
- **Detail view** (`dashboard/js/pr-detail.js`, `views/pr-detail.html`): header meta gets `#prStackMeta` with `.pr-stack-chip` buttons (`child of #10` linked to the parent, one `parent of #11` per child, capped at 4 + `+N more` with full title), styled in `views/pr.css`. `app.js` gained a `[data-nav-pr]` delegate so chips navigate SPA-style to the related PR.
- Verified with headless Playwright mocked overview at desktop 1280px and phone 390px: parent row `pass` + `parent of #11`, child row `pass` + `child of #10`, solo row unaffected; child status popover shows `Stack · child of #10 — Parent work`; detail #10 chip navigates to #11 which shows `child of #10`; #12 has no chips. `format:check` clean; `npm test` 833 pass. No committed test (pure DOM display feature; no dashboard DOM harness).

## 2026-12-19 — queue Fix menu gave no feedback until autofix launched (GROM-GR-133)

Picking a row's Fix ▾ action (`Fix & ship`, `Fix only`, `Fix — repo profile`, `Fix & deploy`) closed the menu and then awaited `POST /api/autofix`, which takes a second or two on the server. Nothing changed on the row until the response landed and `S.autofixRunning.add(bugId)` triggered a render, so the click read as a no-op.

Fix: `startRowAutofix` now marks the row optimistically before the request — the same `_optimisticAutofix` + `autofixRunning` + `autofixJobs` shape bug detail and PR detail already use (`markAutofixStarting`), renders immediately so the row flips to the amber autofix state with the spinner/`Autofix` mini caption and `View log →` replaces `Fix`, and rolls the mark back with a render if the POST fails (`rollbackAutofixStarting`, error toast unchanged). Reconcile's 30s optimistic grace keeps a 5s poll from clearing the spinner before the server job shows in `/api/autofix`, and the `S.autofixRunning.has(bugId)` guard stops a double dispatch.

Verified with mocked `/api/overview` + a delayed `POST /api/autofix` in headless Chromium: spinner/amber row/View log all paint within ~120ms of clicking `Fix & ship` (before the 1.2s response), the success toast lands after, and a 500 response restores the Fix button/plain row and leaves `autofixRunning`, `_optimisticAutofix` and `autofixJobs` empty. No test added: DOM-only feedback on an existing flow and dashboard has no DOM test harness; `format:check` clean, `npm test` 833 pass (with `GIT_EDITOR`/`GIT_SEQUENCE_EDITOR` unset).

## 2026-12-19 — repo focus selector shaved descenders (GROM-GR-129)

Every visible repo-focus label sits in an `overflow: hidden; text-overflow: ellipsis` flex item with no explicit `line-height`, so its height came from the browser's `line-height: normal`. Space Grotesk's descenders (`g`, `y`, `p`, `q`, `j`) ink past the em box; when an engine's `normal` leading lands tight, the clip cuts the bottom of those glyphs. The same shape appeared in the dropdown rows: `.repo-select-menu__name` (1.35), `.repo-select-menu__detail` (1.4), and the `#repoMenu` / `#ctxRepoList` menuitems (`overflow: hidden`, no line-height).

Fix: explicit `line-height: 1.5` on the clipped text boxes — `.repo-select-btn__label` (desktop trigger), `.repo-menu-btn__label`, `.context-menu-btn__label` (phone trigger), `.repo-select-menu__name`, `.repo-select-menu__detail`, `#repoMenu [role='menuitem']`, `#ctxRepoList [role='menuitem']`. Buttons keep their 32px / 44px min-heights (content stays under the floor); the desktop dropdown grows ~2px per row.

Verified against the dashboard with a mocked overview in headless Chromium at 1100px and 390px: ink-row scans show descenders inside the label box with room below (space-grotesk 12px label box 16px → 18px), button heights unchanged, dropdown name box 17.55px → 19.5px, and `format:check` clean. `npm test` 833 pass. No test added: CSS-only visual fix and the repo policy rules out static CSS pins. (`npm test` needs `GIT_EDITOR`/`GIT_SEQUENCE_EDITOR` unset in this shell — the exported `GIT_EDITOR=false` breaks stale-base's `git rebase --continue`.)

### follow-up — descenders still clipped once the list overflows

`line-height: 1.5` wasn't the whole story. `.repo-select-wrap .dropdown` is a flex column capped at `max-height: min(60vh, 420px)` with `overflow-y: auto`, and its `[role='menuitem']` buttons are flex items with default `flex-shrink: 1`. With 8+ repos the menu can't fit, so flex squeezes every row from its natural 55px to ~46px; the inner `__name`/`__detail` spans (also shrinkable flex items, `overflow: hidden`) compress below their line box and clip `g`/`p` tails on every row. The fix is `flex-shrink: 0` on the rows, the name/detail spans and the filter block — the menu now scrolls at its natural row height instead of compressing content.

## 2026-12-14 — copy buttons had no click feedback besides the toast (GROM-GR-121)

`#bugCopyBtn` was a bare pill with no `:hover`, `:active` or `:focus-visible` styling and its click handler only wrote to the clipboard and toasted `Copied ✓`. Repo path copy hand-swapped `textContent` to `Copied!` with a timer; the eight other copy-ish buttons had four different ad-hoc feedback approaches (or none — two file-view menu items didn't even await `writeText`, so a denied clipboard still toasted success).

Fix: one shared `dashboard/js/copy-feedback.js` module driving every dashboard copy button. `armCopyFeedback(btn, opts)` is idempotent (WeakMap) and builds two stacked layers in one CSS grid cell; label buttons get the original nodes plus a `check` icon + `Copied!` layer, icon-only buttons (shell row copies) or `feedback: 'icon'` (config field-key pills) swap the copy glyph for a check. `flashCopied(btn)` toggles `.is-copied` for 1500ms, `copyWithFeedback(btn, text)` awaits the clipboard write first and only flashes on success, so callers keep their own failure UI/toasts. CSS lives in `components/copy-feedback.css`: click-triggered swap (not hover), 220ms in / 160ms back on `cubic-bezier(0.23, 1, 0.32, 1)`, 5px blur overlap, done layer colored via `--copy-done-color` (light `green-800`, dark `green-400` in `tokens.css`), reduced-motion crossfade at 150ms. Labels are `aria-hidden` under a stable `aria-label` (existing toasts stay the live status). `#bugCopyBtn` got hover/active states in `bug.css`; config `field-key` got an active press. Wired across bug detail, repo path, config effective command/field-key/token copy, shell log (failed + per-row, re-armed after each row insert), file view menu, task log modal, and tag-cleanup button.

Verified with a headless Playwright smoke run over the helper (label swap, icon swap, clipboard success/failure, timed reset) and `npm test`: 813 pass, `format:check` clean. No new test file — the change is DOM/CSS feedback on an existing behavior, and the repo's test policy rules out static markup pins; the clipboard integration path itself is unchanged.

## 2026-12-13 — conversation timeline always said "loading…" (GROM-GR-114)

Both detail timelines hardcoded `loading…` in the collapsed `<details>` summary, and the only writer of that span lived inside the lazy `toggle` handler. A collapsed Conversation row therefore claimed to be fetching forever, while the feature underneath worked fine. Worse, `renderBug()`/`renderPR()` replace `$app.innerHTML` wholesale: expanding once and then letting anything re-render put the view back to collapsed `loading…`, so it really did always say that. The PR close path had an ad-hoc `_tlWasOpen` reopen that only covered the one flow it was written for.

Fix: the collapsed default is `expand to load`, which is what the bug-detail-parity brainstorm had before it got "improved". The loaded answer now survives renders — `peekPrComments`/`peekBugComments` in `dashboard/js/api.js` are sync readers over the existing `_prCommentsCache`/`_bugCommentsCache`, so a render repaints the real count and body from cache, and module-scope `_prTimelineOpenFor`/`_bugTimelineOpenFor` (keyed `repo#num`, so switching PRs doesn't inherit the flag) reopen the section. Painting moved into `paintPrTimeline`/`paintBugTimeline` so the fetch path and the cached path can't drift apart. The `_tlWasOpen` hack is gone.

Verified live against a server running the branch: collapsed reads `expand to load`, expanding paints `no comments yet` / `0 comments`, and a list → detail SPA round trip keeps it open with the count intact. `npm test`: 803 pass.

## 2026-12-12 — priority auto stored nothing usable, now infers via the NLP tiers (GROM-GR-115)

The Priority dropdown's `auto` option (the default) sent empty/omitted, and the store resolved that to label-derived-or-`none` — plus a literal `'auto'` string passed through the API was stored verbatim, which no queue sort understands. So `auto` left priority unresolved while the new NLP ranker (`dashboard/js/nlp.js`) only did tags.

Fix: `inferPriority(text)` in `nlp.js` — deterministic keyword tiers over the same tokenizer (crash/data-loss/security → P1, broken/error/regression → P2, typo/docs/feature-request → P3, severity wins upward, P2 at low confidence when nothing matches). `lib/issues/store.mjs` resolves auto as labels-first (explicit labels still win, explicit `P1/P2/P3/none` untouched), inference second, via shared `normalizePriority`/`priorityFromLabels`/`resolveAutoPriority` helpers that replaced the two inline label-map copies in create/update. Covers server, CLI, and MCP paths since they all funnel through the store; no new config keys, no new 400s (unknown strings still pass through).

Tests: `inferPriority` contract rows + store auto/explicit/update cases in the existing suites (table-style, +19 lines, budget 15150→15200 with history entry). Full suite 800 pass. Left alone: pre-existing `format:check` warn on `dashboard/js/quick-actions.js` (dirty on clean HEAD, unrelated).

Follow-up on live data: grom-117 ("Nothing is saving to files") and grom-116 ("Show App Version in Config") both fell to the P2 fallback — persistence-loss wording (`lost`, `not saving`, `doesn't persist`, `fails to save`) now scores P1, and feature-request wording (`show/display/surface/expose/version/add/question`) scores P3, with past-tense inflections covered (`crashed/crashing`, `broke`, `timed`, `froze`, `hung`, `leaked`). Severity still wins upward, so `version 2 crashes on startup` stays P1 and `button color is wrong` stays P2. Both issues re-resolved through the fixed path (116 → P3, 117 → P1).

## 2026-12-11 — overview refresh: cache the rebuild, gzip the payload, stop polling hidden tabs (grom-113)

Profiling the dashboard's 60s poll turned up the actual cost. `GET /api/overview` rebuilt everything on every request — discovery walk, then per-repo `listBugs` + `listPRs` (CLI spawns for gh/glab/detail), deploy probes, scan reads and reconcile — with no cache and no singleflight:

| request | before |
| --- | --- |
| `GET /api/overview?cached=1` (reads the file) | 6–15 ms, 890 KB |
| `GET /api/overview` (live rebuild) | 5.7–9.1 s, 894 KB |

and `JSON.parse` was 2 ms of it, so splitting the payload across requests would have optimised noise. After: a cold build still takes ~5 s, but every other poll is 6–20 ms and ships 253 KB gzipped, and a hidden tab costs nothing.

What changed in `lib/server.mjs`:

- The last build lives in module scope and is served stale-while-revalidate. Within `GROM_OVERVIEW_CACHE_MS` (default 15s) the response comes from memory; past it the response is still immediate and a background rebuild starts behind it. `startOverviewBuild()` holds one promise, so tabs polling together join a build instead of each starting one, and `/api/repos/:repo` plus the bug-lookup fallback reuse it instead of rebuilding.
- `?fresh=1` waits for a real build. The topbar Refresh and the stale banner's Refresh now pass `load({fresh:true})` so an explicit click never shows cached data.
- Every non-GET `/api/*` request calls `invalidateOverviewCache()` before dispatch — one line instead of a per-route list, and it means our own close/merge/issue actions show up on the next poll.
- `sendJson` gzips JSON over 1KB when the request advertises `Accept-Encoding: gzip` (sets `Vary: Accept-Encoding`). Integration tests don't send the header, so they still read plain JSON — the header check is what keeps the whole suite working.
- Responses carry `servedFrom: build|memory|stale` and `cacheAgeMs`, which is how the test asserts behaviour without timing anything.
- `app.js` `autoTick` skips hidden tabs, catches up once on `visibilitychange`, and skips up to 3 ticks while `S.refreshFailed` instead of hammering a failing source.

Found while testing: the first cut returned the memory copy even for `?fresh=1` (the fresh check came after the cache hit), so the test caught it before the browser ever did.

Deferred at the time: pulling closed history out of the overview, and parallelising the per-repo provider chain inside `buildOverview`. The first landed as a follow-up on top of this branch — `GET /api/issues/history?repo=&limit=` returns slim records (id/labels/title/createdAt/status, no body) from the local grom store, 200 default / 500 max, `BAD_REPO` on anything that isn't two safe path segments (the store builds a directory from the repo name). The tag chips fetch it once per repo, cache it 60s and dedupe against the queue by id, which takes the corpus from 5 closed issues to ~110 on this repo — enough that "button padding is broken" finally ranks `ui` above `enhancement`. Because history arrives outside `/api/overview`, `recentlyClosedBugs` can stay at 5 and the extra examples cost the poll nothing. The parallel chain is still open.

_Update (step 5):_ `buildOverview` now starts the PR fetch, the deploy probe and `getMainSha` before awaiting `listBugs`, so the four per-repo CLI spawns overlap instead of running back to back. Each leg keeps its own `.catch`/error marker, and the parts that read two legs (`reconcileRepoScans`, `releaseAgentClaimsOnPrLink`) still run after both settle — only the start order changed. Cold build on this box went 5.0–5.1s → 3.1–3.9s across three `?fresh=1` runs with the same 14 repos and 48 queue items. No test pins the timing (a latency assertion would be flaky here); the existing `overview-baseline` and `overview-scm-issues` suites cover the assembly output.

## 2026-12-11 — issue tags: local deterministic suggestions instead of a history list (GROM-GR-108)

The create/edit issue modal suggested labels from `localStorage grom:issueLabels` alone — insertion order, capped at 30, no signal from the draft. So the list of "tags" was whatever you happened to type before, in the order you typed it, and it could not tell you that "button padding is off" is a `ui` issue.

Added `dashboard/js/nlp.js`, a pure ranker (no DOM, no timers, no randomness — `test/suggest-tags.test.mjs` imports it directly, same rule as `stale-sig.js`):

- `tokenize` splits identifiers/paths/CamelCase (`createIssueLabels` → create/issue/label), drops stopwords, folds plurals (crashes → crash).
- `buildTagIndex` keeps per-tag term counts (title weighted 2×), document frequencies, and frequency/latest timestamps.
- `suggestTags(draft, items, {limit, now})` scores `Σ (count/freq)·idf` per tag and sorts `score desc → tag name asc`. Counts are averaged per tagged issue — without that, the tag with the most examples wins every draft on accumulated vocabulary (measured on this repo: `enhancement`, 4 of 12 issues, was matching "button" and "queue" purely by volume). The tie-break is a plain codepoint compare, **not** `localeCompare` — locale is host state, and the whole promise is "same bug list in, same suggestions out". No sampling, so nothing to seed.
- The frequency/recency prior only breaks ties, with a `0.001` floor so an unmatched tag can never outrank a matched one; tags with no term match aren't returned at all. A draft matching nothing falls back to the repo's usual tags, and an empty corpus falls back to a small keyword map so a fresh repo still gets `bug`/`ui`/`docs` hints.
- Machine labels (`priority:*`, `scan:*`, `status:*`, `severity:*`, `agent`) are filtered out of the pool — priority is already its own field, and suggesting `priority:low` as a tag is noise.

Wiring: `dashboard/js/tag-suggest.js` (`attachTagAssist`) renders clickable "Suggest" chips (with the matched terms in the tooltip) plus a near-duplicate line ("Looks similar to GROM-GR-112 — …") in both the create modal (`queue.js`) and the edit modal (`bug-detail.js`). Corpus is the repo's `pendingBugs` + `recentlyClosedBugs`, and the user's own label history rides along as one content-less pseudo-item so a repo with an unlabelled queue still shows the old usual-tags list. The chips listen for `input` on the title/body fields, so ✨ Generate (which assigns `textarea.value` directly and fires no event) calls `tagAssist.refresh()` itself — otherwise the chips would keep describing the pre-generate draft. `issue-autocomplete.js` now matches order-free (`button style` finds "Styles are broken on buttons") via the same tokenizer, with shared-token count as the tie-break. `labelsOf` in `utils.js` is the shared `{key, display}` normalizer behind `labelKeys`/`labelsHtml`/the ranker.

Also capped the `AGENTS.md`/`CLAUDE.md` snippet sent to **issue** generation at 900 chars (`ISSUE_GEN_SNIPPET_MAX_CHARS` in `lib/pr-generate.mjs`) — the dev instructions in that file are dead weight when drafting an issue body. PR generation keeps the full 2k. Deliberately not done here: the scan verifier pre-filter and the embedding retrieve (phase 2 of `~/.opencode/plan/2026-12-10-grom-108-deterministic-tag-suggestions.md`) — the first trades scan recall, the second vendors a 20-40MB model, and neither belongs on a tag fix. The `jev` → `scan.model` double-bill from grom-11 is already fixed (the fallback only retries the uncertain subset), so there was no cheap win left to take.

Test budget: the new contract suite pushed `test/` past `test/BUDGET.json`, so `test/pr-close-modal.test.mjs` and `test/pr-deploy-recovery.test.mjs` were deleted rather than bumping the limit. Both were pure `readFileSync` + `includes()` pins on dashboard source — the pattern AGENTS.md forbids — and the behaviour they described is covered by `server-bug-bulk` (`/api/close`), `server-deploy` (`/api/deploy`) and `tasks`/`server-tasks` (`createTask('deploy')`). What genuinely existed only in `pr-deploy-recovery` was the client-side "EOF without a done event → verify before claiming success" guard from the self-restarting-deploy bug; that has no DOM harness today, so it is now unguarded — worth a real DOM test later, not a string pin.

## 2026-12-04 — autofix jobs unresolvable via keyed/qualified ids (bug_c37e7306-f973-44df-a27d-defe7e774916)

`getJob` in `lib/jobs.mjs` used the raw input string verbatim as the on-disk dir key (`~/.cache/grom/autofix/<id>/job.json`), so a job started under the bare id was invisible to `grom logs owner/repo#gh-12` / `grom jobs kill GROM-gh-12` — "No job found" / "no job for ..." — even though AGENTS.md says CLI accepts keyed/qualified ids wherever a bare id works. Same story in `lib/autofix.mjs` (`getJob`, `killJob`, `getMonitorJob`, `spawnMonitor`, `runMonitor`, `startAutofix` + conflict/checks variants), which all built paths from the raw string.

Fixed by normalizing through `parseKeyedId(...).bareId` at the seam: `getAutofixJobDir()` now maps every form to the bare key, so new jobs are always stored under the bare id, and every read checks the bare key first, then the verbatim input (miss-only scan also matches legacy keyed dirs like `GROM-gh-12/` and legacy nested qualified dirs like `autofix/owner/repo#gh-12/` by normalized key). Writes that loaded an existing legacy dir write back to that same dir instead of cloning into the normalized one. `lib/jobs.mjs#getJob` got the same treatment: normalized-first direct lookup, then the `listJobs()` fallback comparing normalized `bugId`s, then a one-level nested scan. Verified all three forms resolve for fresh, legacy-keyed, and legacy-nested jobs across `getJob`/`getJobLog`/`getJobWithLog`/`killJob`. Regression: `test/jobs.test.mjs` grew "resolves autofix jobs across bare/keyed/qualified id forms" (isolated `XDG_CACHE_HOME`, so unlike the older tests in that file it doesn't touch the real cache).

## 2026-11-29 — task bar covered modals/+ menu; emoji icons moved to shared SVG set (grom-65, grom-66)

grom-66: `.task-bar` sat at `z-index: 55`, above `.modal` (50) and above the topbar/thumb-bar stacking contexts (20/30) that contain the `.dropdown` (56) menus — so the floating bar painted over open modals and the `+` menu, worst on mobile where the thumb-bar `+` menu lives under the bar. one-property fix: bar to `z-index: 15`, still above page content, now below topbar, thumb-bar, modals, dropdowns, toasts. verified with live-browser screenshots (playwright + chromium against `grom serve`): desktop `+ New` menu and New issue modal both paint above the visible bar, mobile thumb-bar `+` menu opens over the bar pill, bar still floats above the thumb bar when nothing is open. standing rule in AGENTS.md: never raise the bar above an overlay layer, fix the overlap instead.

grom-65: emoji and bare unicode glyphs (🔒 ✨ ⚠ ✓ ✕ ✗ ⊘) were used as UI icons with no shared system. added `dashboard/js/icons.js`: `icon(name)` returning house-style inline SVG (16px viewBox, fill none, stroke currentColor, rounded caps, `aria-hidden`) over one swappable `ICON_SET` registry (`check`, `x`, `circle-x`, `warning`, `lock`, `sparkles`), so a future icon set is a single-table edit. converted all icon uses across index.html, bug-detail, queue, branches, pr-list, pr-detail, diff, config. deliberately left: text punctuation (→ · …), `✓` inside `showToast` strings (textContent can't paint svg), `ansiToHtml` log `✗`, css `content`, dev-only `components.html`/`components-tester.js`, and `grom-rattle` spinner frames. full suite 635 tests, 632 pass — the 3 fails are pre-existing on clean HEAD (labelsHtml arity, autofix-grace regex, status-badge preset), unrelated to this change.

## 2026-11-22 — per-repo scan overrides skipped security/a11y/defects

The per-repo Scan tab only ever listed `doc-drift` and `dead-code`. `getScanConfig` had merged `repos[repo].scan.categories` generically since the new categories landed, so the backend was fine — the dashboard table built its rows from `['doc-drift', 'dead-code', ...globalCats filtered to exclude doc-drift, dead-code, security, a11y, defects]`, i.e. an exclusion list that swallowed exactly the three categories the feature was added for. Overriding `security` per repo meant hand-editing config JSON.

Fixed by deleting the duplicated hardcoded key lists (there were four in `dashboard/js/config.js`: category rows, extra-cat filters in the scanning tab, advanced rows, and the per-repo table) and introducing `dashboard/js/scan-categories.js` as the single metadata source (key, label, description, defaults). Both tables render from it, so a future category can't be half-wired. `test/scan.test.mjs` asserts the dashboard keys equal `getScanConfig` default keys.

Same change adds the requested per-repo severity floor: `minSeverity` on any category, merged per-repo like the rest (the UI's `none` option writes explicit `null`, which clears an inherited global floor), enforced at staging, auto-PR eligibility, promote, overview queue, and `grom bug list --where scan`. UI: a "Min sev" column in the per-repo table and in the global advanced table. Full suite: 593 pass / 0 fail.

## 2026-11-21 — scan-dead-code-2e4610 stale, __setProbeCache already gone (#210)

scan-dead-code-2e4610 flags `Unused export '__setProbeCache' in lib/notify.mjs`, but that export doesn't exist anymore. #210 (scan-dead-code-f487ab) already deleted both `__resetProbeCache`/`__setProbeCache` test-only helpers plus the dead mock test that imported them. grep for `setProbeCache|ProbeCache` in this checkout hits only the real `autoProbeCache` internals, and `findUnusedExports` on the repo returns zero hits for `lib/notify.mjs` — the four remaining exports (`expand`, `resolveNotifier`, `notify`, `notifySync`) are all referenced from `lib/autofix.mjs`, `lib/watch.mjs`, `lib/cmd/doctor.mjs`, and tests. no source change needed; this entry is the paper trail so the duplicate id is findable. full suite 536 pass / 0 fail.

## 2026-11-20 — scan reopen wrote status 'open', orphaning the finding from queue and direct URLs

A staged `scan-a11y-*` finding showed "Lifecycle · Closed" with a Reopen button. Clicking Reopen made it vanish: gone from the queue, direct URL won't load.

Two compounding causes. `dashboard/js/bug-detail.js` computed `_isClosedBug` for scan as `status !== 'open' && !== 'pending'`, so `staged` — the active queue state — rendered as closed. And `reopenBugAndIssues` in `lib/close.mjs` wrote status `'open'`, which isn't a scan state at all: `lib/overview.mjs` only queues `staged`/`promoted`, and bug-detail resolves from `pendingBugs`/`queue`, so an `'open'` finding is invisible everywhere. `test/bug-close-reopen.test.mjs` even asserted the buggy value.

Fixed: reopen writes `'staged'`; scan-closed is now the `fixed/dismissed/closed/resolved` set; overview also accepts legacy `'open'` as staged so already-orphaned findings reappear until their next close/reopen normalizes them. Recovered the reporter's finding through the fixed reopen path (`staged`). Regression: reopen assertion flipped to `'staged'` plus a static pin in `test/dashboard-bug.test.mjs` that the scan-closed check stays the fixed/dismissed set. Full suite 522 pass / 0 fail.

Also fixed while here (introduced by the GROM-35/36 branch, same inconsistency): `lib/cmd/scan.mjs` hardcoded `doc-drift`/`dead-code` as the detector list while `daemon.mjs` already routes `security`/`a11y` through detectors — `DETECTOR_CATEGORIES` is now exported from the daemon and shared. Left alone: dry-run messages reference `grom scan reopen`, which doesn't exist as a subcommand — worth either adding it or rewording, separate change.

## 2026-11-18 — single-PR endpoint imported deriveCi from a module that never exported it (found during grom-51)

`GET /api/prs/:owner/:repo/:n` in `lib/server.mjs` destructured `deriveCi` from `./scm/base.mjs`, which only exports `prLinkedIssueIds`/`prLinkedBugId`/`isTransientMergeError` (the real `deriveCi` lives in `lib/scm/github.mjs` and as a method on `GithubScm`). The import threw on every request, the surrounding `try{}` swallowed it, and `v.ci` stayed whatever raw `gh pr view` returned — which has no `ci` field at all. So the live CI poll (`refreshCiState` in `dashboard/js/pr-detail.js`) compared `undefined` against its base and could miss transitions the overview already knew about.

Fixed: prefer `provider.deriveCi` when present, else import `deriveCi` from `./scm/github.mjs`. No new test — covered implicitly by the grom-51 auto-merge poll, which now keys transitions on `ci` plus `autoMerge`.

## 2026-11-18 — backdrop click / Escape on new PR / new issue modals wiped typed drafts

The global `#modal` backdrop-click and Escape handlers in `dashboard/js/app.js` closed any modal unconditionally, so a stray click outside the new PR or new issue modal discarded whatever the user had typed.

Fixed: `isCreateFormDirty()` in `dashboard/js/modal-drawer.js` reports whether any create-form field (both modals' title/body, issue labels/priority/assignee/milestone/prompt/files, staged attachments) is non-empty. Both implicit-dismiss paths now keep the modal open with a "Draft kept — use Cancel to discard it" toast when dirty; empty modals still dismiss as before and Cancel stays the explicit discard path. Regression test in `test/dashboard-create-dirty.test.mjs`.

## 2026-11-18 — status route used repo primary, so union bugs reset on refresh (GROM-42)

`POST /api/bugs/:id/status` resolved the provider from the repo's primary `bugs` source. On a detail-primary repo (the default), setting a `grom-*` id's status went to `DetailBugs.updateBug`, which wrote an overlay the grom store never reads. The response was 200 with the new status so the UI patched optimistically — then the next overview rebuild read the untouched store and the pill flipped back to open.

Fixed: route by `inferSourceFromBugId` first (grom/gh/forgejo/detail own their ids; `scan-*` 400s), repo primary only as fallback. Same class of bug by accident worked for `gh-*` ids (detail wrote the overlay under the same key the github read path merges). Regression test posts a grom-id status against a detail-primary repo and reads it back from the store.

## 2026-11-18 — forgejo createBug passed a Promise as the API base (found during GROM-42)

`ForgejoBugs.createBug` called the async `resolveForgejoBase(repo, opts.config)` without `await`, then fed the result into `forgejoApiUrl(base, ...)` which calls `base.replace` — a Promise has no `.replace`, so every forgejo issue create threw into the `catch` and came back `PROVIDER_ERROR`. Every other call site awaits it; create was the only one that didn't.

Fixed: `await resolveForgejoBase(repo, opts.config || opts)` in createBug (falls back to full opts so `host`/`repoPath` hints still work when config isn't threaded through). No new test — the GROM-42 `test/bugs-status.test.mjs` forgejo dryRun path exercises the module, and create itself needs a live instance.

## 2026-11-12 — Jev answered every batch "uncertain", so every batch paid for a second model (GROM-11)

`scan.log` had 942 `jev custom uncertain noul in batch` lines against 4 successes. Every one retried through `scan.model`, so each scan was billed twice.

The cause was circular input, not the API and not the thresholds. `buildJevQuestionsAndState` sent the claim as *both* the state and the question: state was `[{id, file, evidence}]`, where evidence is the detector's own verdict (`no imports/refs found`), and `instructions` restated that same sentence. Jev was asked "is this true?" with nothing to evaluate, so it returned ~0.46–0.56 — dead centre of the 0.3–0.7 band `mapJevAnswersToResults` calls uncertain. I probed the live endpoint before touching code: the shipped payload scored 0/5, so there was no guessing about which lever mattered.

Fixed:
- **State carries the source.** `readSourceContext` slices ±12 lines around the finding out of `repoPath`, behind a `path.relative` guard so a candidate file can't read outside the checkout (falls back to `evidence` when `repoPath` is missing or the file is gone). Real dead code went 0/5 → 5/5 at noul ≥ 0.7.
- **Questions carry `criteria`.** The noul docs say to spell out what counts as true and false when the boundary is subtle, and "is this export really dead?" is exactly that. `NOUL_CRITERIA` is per-category (`dead-code` / `doc-drift`); an unknown category gets no criteria rather than a guessed one.
- **State is budgeted per record, not sliced.** The old shape did `JSON.stringify(records).slice(0, 2000)`; at the larger size that risks cutting mid-record, and invalid JSON gets rejected — sending the batch right back through the fallback this fix exists to stop. `sourceCap` is derived from batch size so the payload is always parseable.
- **`noul` values are logged.** Both the success and the uncertain path now write `nouls=[c0=0.730 ...]`, so the next calibration question is answerable from `scan.log` instead of a new probe.

Second bug found while measuring: `JS_EXT_RE` has no match for extensionless files, so `bin/grom` was never part of the reference scan and every symbol it imported looked dead — all 22 `lib/cmd/*` exports were false positives flagged `high`, which is above `dead-code.minConfidence` and therefore auto-PR-able. `isScannedSource` now admits files whose first line is `#!` + `node`. Those candidates drop to `medium` and stop opening PRs.

Left alone (separate bug, not this issue): `hasReference` decides `isDynamic` with `content.includes('import(')` at *file* level, so `bin/grom` having an unrelated dynamic import at line 64 mislabels the statically-imported `cmdBugs` as "dynamic import only". It needs a symbol-level check.

Verified against the live API, not just unit tests: high-confidence batch `0.73 0.70 0.75 0.70 0.70` → 5/5 yes, borderline batch `0.23 0.26 0.30 0.30 0.13` → 5/5 no, `uncertain=0` on both, so `callOpencodeBatch` never runs.

Tests: new `test/scan-verifier.test.mjs` (9 cases — source in state, criteria per category, no-criteria fallback, c0..cN keys, budget/JSON validity under a full batch, traversal guard, evidence fallbacks) plus 2 in `test/detectors-dead-code.test.mjs` (shebang entry counts as a source, `Makefile` does not). Full suite 612 pass / 0 fail, `format:check` clean.

## 2026-11-10 — +/- markers lived in the text, not the gutter (GH #116 round 5)

Every gutter showed `— —` while the raw `+`/`-` prefix stayed in the line text, so changed lines read `-- Admin…` / `+- Admin…` with the marker floating off-column. The CSS already described the intended design (`.diff-gutter--blank` faded empty side, colored markers on `--add`/`--del` rows) — the template just never implemented it.

Fixed:
- `dashboard/js/diff.js` `lineHtml`: add rows render `—` + `+` gutters, del rows `-` + `—`, and the single-char prefix is stripped from the text (content dashes survive: `-- x` → text `- x`). Context and hunk rows byte-identical.
- `test/dashboard-diff.test.mjs`: gutter contract test (exact row markup, content-dash survival, context untouched). Full suite: 547 pass. `format:check` clean.
- Follow-up: stripping only add/del left context lines one column right (their marker-column space survived). Context now strips a single leading space too (`\ No newline` has no prefix and stays verbatim), so all three row types start text in the same column.
- Follow-up 2: gutter still jagged on long-line files (PR 147). `.file-pre` doesn't wrap, so long rows overflow their flex container and the 28px gutters shrank to glyph width — which differs per `—`/`+`/`-`. `.diff-gutter` now `flex: none` + fixed width + `overflow: hidden`, so the box (and the text column) can't move; static contract test pins it.

## 2026-11-10 — diff header showed hardcoded 3 files +18 −7 (GH #116 round 4)

The `DIFF 3 files +18 −7` header was a hardcoded mockup placeholder the renderer never filled in — every PR showed the same numbers. The per-file `+N −N` counts were always computed; only the header lied.

Fixed:
- `dashboard/js/diff.js`: new `countDiffStats(text)` — same single-scan classification as the renderer (`+++`/`---` excluded, in-body markers can't split), returns `{files, adds, dels}`.
- `dashboard/js/pr-detail.js`: header spans got ids and real values from cache when available, `…` placeholders otherwise; new `updateDiffStats` fills them everywhere the diff paints (cache-mid + fetch paths). Same `−` (U+2212) styling, no CSS change.
- `test/dashboard-diff.test.mjs`: `countDiffStats` parity case (matches the renderer's counts on the shared fixture) + header-exclusion/multi-file edges. Full suite: 546 pass. `format:check` clean.

## 2026-11-10 — main diff blocked on conflicts + cheaper conflict source (GH #116 round 3)

Two questions came back on the conflicts work: is there a less intensive way to get the conflict diff, and is the main diff blocked by it? Answer to the second was yes — the previous change overlapped the *fetches* but the diff still didn't *paint* until `/conflicts` resolved, because `renderDiff` needs the conflicted set for badges.

Fixed:
- `dashboard/js/diff.js`: file blocks carry `data-diff-file`; new `markConflictedFiles(container, set)` patches `is-conflicted` + glyph + flag onto an already-rendered diff (mirrors the render-time markup exactly).
- `dashboard/js/pr-detail.js`: two-phase paint — the diff fetch starts immediately and renders the moment it arrives (badges absent), conflict badges patch in via `_patchConflicts` whenever `/conflicts` resolves (stale-view guarded, cache updated for later renders). Cached renders get the same patch treatment. Conflicts failure can no longer hold the diff hostage.
- `lib/server.mjs` `/conflicts`: accepts `?baseRef=&headRef=` (validated ref-ish tokens, `execFile` arg-safe) and skips `gh pr view` when both are present — the PR view already knows them from the overview (saves 0.5–1.6s every load). `git fetch origin` throttled per checkout (90s, only successful fetches update the stamp; failures retry). Merge-tree itself was never the cost (10ms) so the parse is untouched.
- Tests: `markConflictedFiles` + `data-diff-file` cases in `test/dashboard-diff.test.mjs` (fake-DOM, incl. double-patch no-op); `?baseRef=&headRef=` case in `test/server-pr-conflicts.test.mjs` asserting `mergeable: null` (proves no `gh` call) plus repeat-view agreement under the throttle. Full suite: 545 pass. `format:check` clean.
- Trade-off noted: with caller refs + throttle, the conflict list can lag a very fresh push by ~1–2 min (overview refresh + 90s window). The modal links out to GitHub, which stays authoritative.

## 2026-11-10 — conflicted PRs still slow after the diff rewrite (GH #116 follow-up)

The renderer rewrite didn't touch the real wait on conflicted PRs: `GET /api/prs/:o/:r/:n/conflicts` took 5–8s on zhephree/504comedy#661, and the client fetched conflicts and diff serially on top. Timed per stage: `gh pr view` ~0.5–1.6s, `findLocalRepos` ~0.3s, `detail repos list --format json` ~0.5–2.6s (no timeout on the exec), `git fetch origin` ~0.7s, `merge-tree` ~0.01s — all serial, and the `detail` call was pure overhead (the origin URL already identifies the checkout).

Fixed:
- `lib/server.mjs` conflicts handler: explicit `repos.<full>.path` skips discovery entirely; otherwise `gh pr view` and `findLocalRepos` run in parallel, the checkout resolves straight from local findings, and the detail registry is fallback-only. Same precedence as before (config path wins). Also replaced an O(n²) `fileDetails.some` fill-in loop with a `Set`.
- `dashboard/js/pr-detail.js`: the diff fetch starts before the conflicts wait instead of after (error/abort semantics unchanged).
- New `test/server-pr-conflicts.test.mjs`: fake `gh` + real git fixture with conflicting `base`/`head` branches, fake `detail` that sleeps 5s and leaves a marker — asserts 200 with correct conflicts and no marker. Fails on old code (6.3s + marker), passes on new (0.76s). Full suite: 542 pass. `npm run format:check` clean.
- Kept `git fetch origin` as-is: skipping it when refs exist would serve stale conflict lists on active PRs — freshness wins over the 0.7s.

## 2026-11-10 — diff rendering was very slow on big PRs (GH #116)

`renderDiff`/`renderDiffLines` in `dashboard/js/pr-detail.js` re-scanned every file body four times (split + join + two `/^.../gm` count passes + a second split for rendering), allocated a per-line closure and escape-map object, and used `Math.random` ids — but string building was never the real cost (a 757KB diff builds in ~9ms). The freeze came from unbounded DOM: every line becomes 2–4 flex-layout nodes, so one 10k-line lockfile diff dropped ~40k nodes into `innerHTML` in a single frame.

Fixed (hand-rolled rewrite, no new dependency — a library would need a build step, which this repo doesn't have):
- New pure module `dashboard/js/diff.js`: one `split('\n')` + one linear scan per diff (counts, filenames, and row HTML in the same pass), hoisted escape map, array push + join, deterministic `df-N` file ids. Markup per line is byte-identical to the old renderer.
- Files over `MAX_DIFF_LINES_PER_FILE` (500) render the first 500 rows plus a "showing first N of M lines / Show all" footer; the button expands via `expandDiffFile` wired in `bindDiffToggles`. The +N/−N counts always reflect the full file.
- Two drive-by correctness fixes the rewrite exposed: the old splitter left the `\n` before each `diff --git` boundary inside the previous chunk, rendering a phantom empty row at the end of every file but the last; and lone `+`/`-` lines (empty added/removed lines) were never counted. Both now behave.
- `pr-detail.js` imports from `diff.js` (re-exported under the same names); new `.diff-more` footer styled in `dashboard/styles/components/diff.css` with semantic vars only.
- New `test/dashboard-diff.test.mjs` (12 tests: classes/counts/escaping, `+++/---` exclusion, marker-in-body, conflict flags, truncation + expand + second-expand no-op, 300KB perf smoke). Full suite: 541 pass. `npm run format:check` clean.

## 2026-11-09 — create-PR nudge kept suggesting after PR creation (#128)

Banner stayed up after the PR was made, even with no new pushes. The picker only looked at `hasOpenPr` from the branches endpoint, and that PR lookup is best-effort: it races `listPRs` at 3.5s and returns `[]` on timeout or error, so unknown PR state read as "no PR" and the branch stayed a candidate. Stale 60s client cache (plus an in-flight GET resolving after the modal's cache delete) could also re-seed pre-create data.

Fixed:
- `lib/server.mjs` `fetchBranchesForRepo` now returns `prsIncomplete` (true when the listPRs leg races or throws, both local and API paths).
- `dashboard/index.html` `pickBannerCandidate` returns null when `prsIncomplete` — never nudge on unknown PR state; `ensureBranches` propagates the flag and ignores stale resolves that land after a newer optimistic write; new `markBranchHasOpenPr` optimistically flips the head branch on create success and on 409 ALREADY_EXISTS.
- Regressions in `test/server-branches.test.mjs`: slow list → `prsIncomplete:true`, throw → `prsIncomplete:true`, happy path → `false` with `openPrBranches` intact.
- Follow-up (merged branch still nudged): after a merge the PR leaves the OPEN set so `hasOpenPr` flips false, and squash merges leave the branch tip intact so `isAheadOfBase` still reads it as ahead — only PR state knows it merged. The picker now also consults overview's `openPRs` (all open + recent 30, already fetched): new `branchHasMergedPr()` excludes branches with a MERGED PR, absence of evidence suppresses nothing. Behavioral regressions in `test/dashboard-nudge-merged.test.mjs` (extracts the real picker functions and runs them: merged suppressed, unmerged still nudged, open-PR/unknown-state still suppressed). Full suite: 460 pass.

## 2026-11-09 — PR detail stale while tests run (#123)

Staring at a PR with `ci==='pending'` showed stale checks for up to a minute: the only refresh was the 60s global `load({isAuto:true})`, and the 7s single-PR polls only ran while a conflict/checks autofix job was active.

Fixed:
- `dashboard/index.html` `renderPR()` now live-polls `GET /api/prs/:owner/:repo/:n` every 10s while the PR is open and `ci==='pending'`, re-running `load()` + `renderPR()` on any ci/mergeable/state/rollup change. Same `window._prCiPoll` clear-on-navigate + stale-view guard pattern as the autofix polls, stops when checks converge, 30min cap so a background tab falls back to the global refresh.
- New `test/dashboard-pr-pending.test.mjs` (4 static contract checks). Full suite: 449 pass.

## 2026-11-09 — bug detail page stuck on "Loading bug…" (TDZ ReferenceError + slow lookup)

Loading a bug page printed "Loading bug <id>…" and never rendered, with `ReferenceError: Cannot access uninitialized variable` from `renderBug`. Two problems stacked:

- `renderBug()` in `dashboard/index.html` read `_isClosedBug` in the `_splitHtml` ternary before its `const` declaration a dozen lines below — temporal dead zone, throws for every bug that resolves. Moved `_bugStatus`/`_isClosedBug` above first use.
- `GET /api/bugs/:id` in `lib/server.mjs` ran the full live-overview fanout (listBugs+listPRs on every repo) before trying `detailBugShow`, so direct `bug_*` links sat on "Loading…" for tens of seconds. Now `bug_*` ids try the single cheap detail lookup first (repoId mapped via `repos list`), overview only as fallback.
- The acompañing 404 for `zhephree__504comedy__664` is benign noise: the PR view's `refreshAutofixConflictState` probes `/api/autofix/<repo__pr>` as a fallback key when no conflict-autofix job exists. Already caught in-page; left as-is.
- Note: the reported URL's id (`…6d76…ca5a…`) doesn't match any known bug — the cached overview has `…6b76…4ca5…` for that crossposter Bluesky bug, and the detail CLI 403s the pasted id. With the TDZ fixed, genuinely-unknown ids render the "not found" card instead of hanging.

Fixed:
- `dashboard/index.html` declaration order in `renderBug()`.
- `lib/server.mjs` detail-first ordering with a shared `tryDetail()` helper (old `bug_ || includes('-')` branch preserved for legacy dashed ids).
- New `test/dashboard-bug.test.mjs` (init-order pin + not-found card) and `test/server-bug-detail-fastpath.test.mjs` (fake `detail` binary on PATH: `bug_` resolves with repo mapping, unknown `bug_` 404s, fast path precedes fanout in source). Full suite: 381 pass.

## 2026-11-09 — scan opened duplicate PRs and resurrected PRs closed without merge

Live on zhephree/504comedy: scan PRs #663 + #664 for the same finding, and a PR closed without merge (file shouldn't be deleted) kept getting recreated. Two root causes, both state-transition errors, not lookup cost:

- `reconcileRepoScans()` in `lib/overview.mjs` reset `pr-open` findings whose PR came back `CLOSED` to `staged` — so the next daemon tick re-queued the exact issue the user rejected. Now it dismisses (`dismissReason: pr-closed-without-merge`) plus staged canonical twins, and the `dismissed` summary gate in `stageFindings` still lets a genuinely new finding (summary diverged) back in.
- `maybeAutoPR()` in `lib/scan/daemon.mjs` built its `openScanCanonical`/`openScanFiles` guard sets once from disk and never updated them as it opened PRs in the loop — so two same-tick candidates for one file+category both opened. Now each successful `pr-open` also adds its canonical key, file, and file::category to the in-memory sets, so the second twin hits `scan-pr-overlap`.

Fixed:
- `lib/overview.mjs` CLOSED branch → `dismissed` (finding + staged canonical twins), history touched as `dismissed`.
- `lib/scan/daemon.mjs` intra-tick guard mutation after each `pr-open` + cap bump.
- Regressions in `test/scan-dedup.test.mjs`: same-tick file+category twins open one PR; closed-without-merge dismisses, blocks the same summary, allows a new symbol. Full suite: 376 pass.

## 2026-11-08 — `grom serve restart` spawned a doomed server onto a busy port

Restarting the dashboard (`serve restart` on :4747) printed `still busy after kill` and then spawned a replacement anyway — which died instantly with `EADDRINUSE` ("port 4747 already in use" in `serve.log`), leaving the stale pre-fonts server (pid 81157, started before `dashboard/styles/fonts.css` existed) holding the port. So `/styles/fonts.css` 404'd no matter how many times the user restarted: the HTML was new, the server was old.

Fixed:
- `lib/cmd/serve.mjs` `cmdServe` restart path now re-checks `portBusy()` after the kill and throws instead of spawning when the port is still held (`kill $(lsof -ti :PORT)` hint), so a failed kill is loud instead of a silent EADDRINUSE death. Also fixed the misleading `still listening — forcing` message (nothing was forced; the spawn below just crashed).
- Killed the stale server, started fresh on :4747, verified `/`, `/styles/fonts.css`, and a woff2 all 200, then ran `serve restart` again to confirm stop → start → 200 end to end. Full suite: 374 pass.

## 2026-11-08 — detail reopen fell into the legacy `update` fallback on "Bug not found"

While building bug-detail parity v1 I caught this live: `POST /api/bugs/bug_nope/reopen` ran `detail bugs update bug_nope --state open` (which doesn't exist on this CLI) instead of surfacing the real `reopen` failure. Root cause: `detailBugsReopen()` in `lib/bugs/detail.mjs` matched the old-CLI fallback on bare `/not found|usage/i` — and the real CLI reports missing bugs as "Bug not found or access denied", so every genuinely-missing bug took the legacy path and produced a confusing `unrecognized subcommand 'update'` error.

Fixed:
- New `isUnknownCommandError()` in `lib/bugs/detail.mjs` matches only missing-subcommand signatures (`unknown command`, `no such (sub)command`, `unrecognized subcommand`, `not recognized`, `is [not|n't] a …command`) — never a lookup miss.
- Both `detailBugsReopen()` levels use it: first failure on an old CLI falls back to `update --state open`, and if that is *also* an unknown command it throws `{code:'UNSUPPORTED'}` (400, "detail CLI too old") instead of leaking exec noise.
- `lib/close.mjs` `reopenBugAndIssues()` maps the helper to `UNSUPPORTED` too, keeping the provider-object path (used by tests) consistent with the real-CLI path.
- Regression test in `test/bug-close-reopen.test.mjs`: the live 403 "Bug not found" message returns `false`, old-CLI strings return `true`. Full suite: 367 pass.

## 2026-11-07 — stale 66-repo overview survived detail-mode switch via stabilization loop

Live discovery was correct at 14 repos (`detail repos list` = 14, `grom repos` = matched 14 / ignored 56) but the dashboard kept showing 66 from `~/.cache/grom/overview.json` (built 06:29 via the hybrid github path). Two guards conspired: `stabilizeMatched()` in `lib/server.mjs` saw the 66 -> 14 drop as transient (drop >= 3, ratio < 0.6) and re-injected 52 cached repos, and `saveOverview()` in `lib/state.mjs` re-merged the same missing set on every write — so the cache never converged. The path-exists fallback kept hybrid auto-discovered repos (micropython, wesbos, etc.) that are outside the detail registry.

Fixed:
- `overview.json` now carries `baseline: { detailMode }`, stamped by `buildOverview()` from `{ baseline, detailRepos }` opts.
- `stabilizeMatched(matched, config, { detailMode, detailRepos })` returns the new set as-is on mode switch and, in detail mode, only restores cached repos still in the detail registry.
- `saveOverview(overview, { baseline, detailRepos })` does the same: mode switch overwrites, detail-mode merges are allowlist-filtered (including the tiny-cache `<=2` refusal path).
- Threaded `detailRepos` through all `buildOverview()` callers (`server` both branches, `cmd/status`, `cmd/bugs`, `cmd/next`, `close`, `autofix` via `resolveAndMatch`).
- New `test/overview-baseline.test.mjs`: mode-switch accept, detail scope filter on baseline-less old cache, same-mode transient still preserved. Full suite: 211 pass.

## 2026-11-04 — watch timeout/gh-failure exits dropped final notification (detail bug_828690a7-d97c-4844-bed9-bfb741d7fed2)

`lib/watch.mjs` called fire-and-forget `notify()` then `process.exit()` on
the timeout and gh-failure paths. The default `auto` notifier starts with
`await probeAuto()` and `webhook` is fully-async `fetch()`, so the event
loop was torn down before anything was spawned/sent — user got no
"watch timed out / failed" notice and thought CI was still watched.

Fixed:
- `lib/watch.mjs`: both exit paths now `await notifySync(...)` (try/catch)
  before `process.exit()`. CI-transition call site stays fire-and-forget
  since the loop continues.
- `lib/notify.mjs`: webhook branch now `await fetch()` instead of
  fire-and-forget `.then()`, so `notifySync` only resolves after the
  request is sent. Other types already spawn before `dispatch()` resolves.

Regression tests in `test/notify.test.mjs` (local webhook server gets 1 hit
right after `await notifySync`) and `test/watch.test.mjs` (both exit paths
await notifySync). Full suite: 174 pass.

## 2026-11-04 — scan skipped non-ascii filenames via quoted git ls-files (detail bug_843b2a4b)

`listTrackedFiles` (`lib/scan/chunker.mjs`) and `getChangedFiles` (`lib/scan/diff.mjs`)
ran `git ls-files` / `git diff --name-only` without `-z` or `core.quotepath=false`,
so git's default quotepath returned C-style quoted octal escapes (e.g. literally
`"\321\204..."`) for non-ascii names. Those fake paths went verbatim into the scan
prompt, the agent couldn't open them, and the files were silently skipped. The old
`.trim()` also mangled legit space-prefixed/suffixed filenames.

Fixed by passing `-c core.quotepath=false` + `-z` and splitting on `\0` with no trim,
in both `ls-files` calls and the three `git diff --name-only` calls in `diff.mjs`.
Regression tests in `test/scan-chunker.test.mjs` + new `test/scan-diff.test.mjs`
build temp repos with cyrillic + space-prefixed names. Full suite: 176 pass.

## 2026-11-04 — scan daemon overlapping duplicate scans (detail bug_f764b70b)

`grom serve` fired `tick()` every 30s with no reentrancy guard while a
scan cycle takes minutes, and `daemon.json` `lastTickAt` was only written
after the full scan — so every interval firing started another concurrent
duplicate agent run of the same chunk (token burn + `history.json` races).

Fixed with two layers:
- `lib/cmd/serve.mjs`: scheduler-level `ticking` flag, skips the firing
  while a tick is still running.
- `lib/scan/daemon.mjs`: module-level in-flight guard inside `tick()`
  (returns `[{ skipped: 'in-flight' }]`), so any concurrent caller is
  safe, not just the serve scheduler. Original body moved to `tickInner`.
- `lib/scan/store.mjs`: new locked `advanceHistoryCursor` /
  `recordDaemonTick` helpers (reuse `withLock` + pid-unique `atomicWrite`);
  `tickOneRepo` uses them instead of raw `writeFileSync` + shared `.tmp`
  renames.

Regression tests in `test/scan.test.mjs`: overlapping `tick()` calls run
exactly one scan; locked writers round-trip. Full suite: 146 pass.

## 2026-11-04 — `grom worktree` ignored provider dispatch

`lib/cmd/worktree.mjs` shelled to the `detail` CLI for every repo, so
github/forgejo-tracked bugs could never resolve (and github-only setups
without a `detail` binary crashed with `spawn detail ENOENT`). Now resolves
via `getBugSourceForRepo` per matched repo (`getBug`, then `listBugs`
fallback) and the detail-registry fallback is guarded. Regression tests in
`test/worktree.test.mjs`.

## 2026-11-04 — scan history --repo never wired (detail bug_a24df565)

`parseArgs` returns `--repo` as top-level `repoFilter`, not `flags.repoFilter`,
but `cmdScan` read `flags.repoFilter` and the `scan` dispatch in `bin/grom`
dropped `repoFilter` (only `cmdBugs` got it). So `scan history --repo ...`
always threw its usage error. Fixed by threading `repoFilter` into `cmdScan`
as a third arg (`flags.repoFilter ?? repoFilter`) and forwarding it at the
dispatch site. Regression test: `test/scan-history.test.mjs`.
## 2026-11-04 repo count dropping to 1 during scan

Root cause: `findLocalRepos` runs `git remote get-url` with a 2 s timeout for every
checkout. Under load (daemon scan, `gh` calls, or just a lot of repos) some
`git` calls timed out, pushing findings with `fullName: null`. `matchRepos`
then treated those repos as gaps, so the overview shrank from 14 → 1. The
dashboard polls `/api/overview` every 60 s and writes `overview.json` on every
build, so the cached overview was immediately overwritten with the tiny set.
Next poll a few more `git` calls would succeed, so the count slowly climbed
back — classic transient-discovery flapping.

Change:
- `lib/discover.mjs`: bump `git remote get-url` timeout 2 s → 5 s (still bounded, but less flaky under load).
- `lib/server.mjs`: `buildLiveOverview` now runs `stabilizeMatched()` before calling `buildOverview`. If the new matched set is drastically smaller than the cached overview (`cached >=5 && next <=2`, or `drop >=3 && ratio < 0.6`), missing repos whose `path` still exists on disk or that are pinned in `config.repos` are re-injected as stale entries instead of being deleted. Diagnostics surface `_stabilized` so the banner can explain.
- `lib/state.mjs`: `saveOverview` has the same guard as a last resort — it refuses to shrink `14 → 1` and merges stale repos on `14 → ~5` drops, so a direct `buildOverview` caller can't wipe the cache either. One-repo legitimate removals (`14 → 13`) still go through.

Notes: real repo deletions (checkout removed, `config.repos` entry removed, or `scanRoots` narrowed) will eventually win once the ratio stays < 0.6 across polls and the cached path no longer exists. The fix is about not deleting repos while a scan is in progress.

## 2026-11-08 — PR lifecycle v1.2 (timeline, gating, batch, wording)

Shipped read-only timeline (`GET /api/prs/:repo/:n/comments`, capped at 100),
opt-in `CHANGES_REQUESTED` merge gate (`defaults.merge` /
`repos[repo].merge` `blockOnChangesRequested`, default off, `force`
overrides), bulk close (`POST /api/prs/bulk-close`, max 50, per-item
results), human-readable linked-issue wording, and CLI comma PR lists.

Decisions worth remembering:

- `merge` accepts a string (`squash|merge|rebase`) or
  `{strategy, blockOnChangesRequested}`. Strings stay valid forever —
  normalize at read time via `normalizeMergeConfig`/`getMergeConfig`
  (`lib/config.mjs`), never rewrite the user's file. `validateConfig`
  accepts both shapes; `ensureDefaultConfig` adds nothing (no migration
  writes). Dashboard preserves the string shape when only a strategy is
  set, writes the object shape only when the gate is on.
- `github.mjs`/`gitlab.mjs` import `swallowBranchDeleteError` from
  `scm/base.mjs`, which also imports the providers — so the registry in
  `base.mjs` is lazy (`providers()` function, not a top-level map).
  Importing `github.mjs` first otherwise throws at eval time (TDZ on the
  half-initialized cycle). Seen as `ReferenceError: Cannot access
  'githubProvider' before initialization` in `test/server-pr-actions`.
- Bitbucket keeps its own branch-delete flow (bb-missing hint + Cloud API
  fallback) and Forgejo stays response-code based; only github/gitlab
  route through the shared helper.
- Timeline degrades gracefully: provider without comments API → 200 `[]`
  + note, fetch failure → 200 `[]` + note, fail-closed Forgejo host →
  400 `UNKNOWN_HOST`, missing PR → 404. Cap 100 with `more` + `moreLink`.
- Dashboard timeline cache is `window._prCommentsCache[repo:pr]`,
  invalidated on close/reopen/review success and 409 refresh; expanded
  state survives the post-action re-render.
- State toggles (`OPEN`/`MERGED`/`CLOSED`) already existed in the PR
  filter panel, so batch visibility needed only the bulk Close/Decline
  button (label switches to Decline when every selected open PR is
  bitbucket).
- `attemptPrAction` success now also returns `repo` + `pr` (additive) so
  bulk-close results correlate without a second lookup.

Manual matrix (dry-run, no live forges available here): `grom pr
close o/r 1,2`, `reopen o/r 3,4`, gitlab/bitbucket close, and forgejo
review all print the right provider commands; `config.example.json`
passes strict `validateConfig`. Live-forge exercise (GH timeline +
gating on, GL note+label, BB decline prefix + bb-missing toast, FJ
close probe→PATCH + protected-branch warning) still wants a real
4-forge pass before calling this done.

## 2026-11-08 — closing a bug left the queue stale until the next slow rebuild

Closing from the dashboard waited on `resolveBugAndRepo()` first — `findLocalRepos` + full `buildOverview` (listBugs + listPRs per repo) — before even running the close, then never patched the cached `overview.json`. So the queue kept showing the bug until the next live rebuild finished, and `?cached=1` stayed stale on top of that.

Fixed:
- `lib/close.mjs`: new `pruneClosedBugFromCache(bugId)` strips the id from cached `repos[].pendingBugs` + `queue` (repo count untouched, so the shrink guards don't trip). Called after every successful close (scan, github, forgejo, detail) and after scan dismiss.
- `lib/close.mjs`: repo-hint fast path — when `opts.repo` is present (dashboard already sends `bug.repo`) and the source is directly inferable (github/forgejo prefix or detail `bug_` with a working `detailBugShow`), skip discovery/overview and do at most one single-bug fetch.
- `lib/server.mjs`: `/api/scan/dismiss` also prunes the cache.
- `dashboard/index.html`: new `pruneBugFromOverview()` for instant in-memory removal; Mark fixed / Dismiss render optimistically then revalidate in background (`load().then(render)` instead of `await load()`); `openCloseModal` now sends `repo` too.
- `test/close.test.mjs`: prune keeps repo count, drops from pendingBugs + queue; miss returns false. Full suite: 294 pass.

### follow-up — header repo-selector counts stayed stale after close/merge

`renderHeaderSelector()` only rebuilt the `<select>` options when the repo-name list changed (`repos.join('|')`), so per-option `N bugs · M PRs` labels never refreshed after a close/merge even though the nav pills did. Fixed by including counts in the signature (`repo:bugs:prs`) so options rebuild on count change, plus a new `prunePrFromOverview(repo, pr)` for instant PR removal on single merge / single PR-close (linked bug pruned too via `closeResult.bugId`). Full suite: 294 pass.

## 2026-11-08 — conflict-modal autofix looked dead for seconds after click

`conflictDetailAutofix` closed the modal and forwarded a click to the hidden `autofixConflictBtn`, but that handler called `render()` (which replaces the button DOM, detaching its `btn` reference) before awaiting a slow POST (`gh view` + `git fetch` + `merge-tree` + worktree before the job exists). `refreshAutofixConflictState()` then saw no server job and flipped the fresh button back to idle — the post-POST `btn.innerHTML = autofixing…` updated a detached node.

Fixed (dashboard only):
- `window._prConflictStarting = repo:pr` pending flag set before the optimistic render; `refreshAutofixConflictState()` holds "starting…" while the flag is set and no job exists yet.
- Re-query the button after every `render()` (both before POST and on settle) instead of using the stale reference.
- Roll back optimistic `autofixJobs`/`autofixRunning`/`_optimisticAutofix` entries on POST failure so the button doesn't stick.
- Conflict modal button shows "starting…" itself, waits ~200ms for the main handler to plant its state, then closes with a "Autofix starting…" toast.

## 2026-11-10 — PR list kept stale status after autofix completed (#125)

The PR detail view live-polls (`/api/prs` every 7s while autofix runs, CI poll every 10s while pending) and re-renders on change, but the PR list (view='prs') only had the 60s global overview tick. Worse, `load({isAuto:true})` early-returns for the prs view (updateChrome only, no render), so even the one prompt reload that `refreshAutofixRunning()` fired when the autofix set changed never repainted the list — rows kept the old CI/mergeable status plus a stale autofix pill until the next minute tick.

Fixed (dashboard only, polling ramps up solely while an autofix is active):
- `refreshAutofixRunning()` completion path now chains an explicit render after the overview reload for prs/queue views (same pattern as the tasks-settled path).
- New `ensurePrsAutofixPoll()`: 10s overview refresh + render while (and only while) `autofixRunning`/`autofixPrKeys` is non-empty and view is 'prs'; final refresh when the last job finishes, `window._prsAutofixPoll` cleared on navigation, 10min cap so backgrounded tabs fall back to the 60s tick.
- New `test/dashboard-prs-autofix.test.mjs` (5 static contract checks mirroring dashboard-pr-pending.test.mjs). Full suite: 465 pass.

## 2026-11-10 — PR markdown showed double arrows on linked bugs (#142)

`linkifyIssues` in `dashboard/js/utils.js` ran two replacements in the wrong order: the closing-keyword pass first inserted `<a …>#n ↗</a>`, then the bare-`#n` pass re-matched `#n` inside that just-created anchor (preceded by `>`), nesting anchors and rendering `#123 ↗↗`.

Fixed:
- `dashboard/js/utils.js`: bare-`#n` pass now runs first. The keyword pass needs literal `keyword #n` adjacency, and the inserted `<a …>` tag between keyword and `#n` means it can't re-match inside its own output. No-space form (`Fixes#5`, which the bare pass can't match) still links via the keyword pass.
- Regression in `test/dashboard-markdown.test.mjs`: `Closes #123` is one link / one arrow with no nesting, multi-issue bodies link each ref once, `Fixes#5` still links, pre-existing links and code blocks untouched.

## 2026-11-10 — create-PR sat on the old view before navigating to the new PR

After POST /api/prs/create succeeded, the modal closed and `render()` ran, but renderPR found no PR in S.overview — so the first paint waited on the single-PR fetch (full findLocalRepos scan when no per-repo scm is set, plus gh) while the stale page sat behind it, and the concurrent full-overview `load({isAuto:true})` never re-rendered detail views anyway.

Fixed:
- `dashboard/js/overview-store.js`: new `seedCreatedPr()` (optimistic openPRs insert from the create response + the typed title/body, `ci: 'pending'` so renderPR's 10s live poll arms and converges checks) and `patchPrInOverview()` (merge the full PR view over the seed, number stable).
- `dashboard/js/branches.js`: success path seeds, then sets view/pushUrl/render for an instant paint; a targeted `GET /api/prs/:repo/:n` enriches the seed and re-renders if still on that PR; background `load({isAuto:true})` still converges global state.
- New `test/dashboard-create-seed.test.mjs` (extracts the real store functions: seed shape, no-dupe, unknown-repo false, patch merge + stability, patch misses).

## 2026-11-10 — phantom gh-123 linked bug on PRs (GH #145)

PR #145's header/rail showed linked bug `gh-123` and `linkedIssueIds` came back `["123","5","142"]`. Its Testing section discussed `` `Closes #123` `` and `` `Fixes#5` `` in backticks — the closes-keyword extractors regexed the raw body with no code awareness, so illustration refs became linked (and close-targeted) issues, and the first phantom id won `linkedBugId`.

Fixed:
- `lib/scm/provider.mjs`: new shared `stripMarkdownCode()` (fenced blocks + inline code). All four providers' `extractLinkedIssueIds`/`extractBugId` and base `extractLinkedIssueIdsFromBody` strip before matching — no import cycle, providers already import from `provider.mjs`.
- `dashboard/js/utils.js`: `prLinkedIssueIdsOf` (raw-body fallback for cached PRs) applies the same strip.
- Verified against the real #145 body: ids `["142"]`, bug `gh-142`. Note: the `, #143` continuation in `Closes #142, #143` is still not captured (unchanged behavior — only explicitly keyword-prefixed refs drive close targeting).
- Regressions: `test/pr-linked-issues.test.mjs` (per-platform code-span cases for closes + bug ids) and `test/dashboard-markdown.test.mjs` (fallback ignores backtick refs). Full suite: 529 pass.

## 2026-11-12 — create-PR died on a local-only branch with GitHub's GraphQL wall

Opening a PR for `bugs/display-issues` came back with GitHub's four-line rejection: `Head sha can't be blank, Base sha can't be blank, No commits between main and bugs/display-issues, Head ref must be a branch`. The branch existed locally, one commit ahead of main, and nowhere else — `git ls-remote origin` had never heard of it.

`POST /api/prs/create` validated the head against `listLocalBranches()`, which reads `refs/heads` and `refs/remotes/origin` in the same pass, so a local-only branch sailed through. Then `ghPrCreate` runs `gh pr create --head <branch>`, and `--head` is documented to skip gh's push/fork prompt entirely — gh handed GitHub a ref it had never seen, and GitHub answered with that wall. The endpoint's existing "git push origin <branch> first?" hint only fired when the name was missing from the list altogether, so the one situation it was written for never reached it.

Fixed:
- `lib/git/branches.mjs#listLocalBranches`: each branch now carries `pushed`, true when an `origin/<name>` ref turned up alongside the local one. Local still wins the `source` field; the remote ref is recorded whichever order `for-each-ref` hands them over.
- `lib/server.mjs`: new `assertBranchUsable(data, head, base)` replaces the two near-identical validation loops in `/api/prs/create` and `/api/prs/generate`. An unpushed head gets the same 400 `BRANCH_NOT_FOUND` plus push hint as an unknown one, and `defaultBranch` still rides along in the response.
- The check skips only when the fetch itself failed. A failed fetch (no origin, offline) leaves remote-tracking refs stale, and rejecting on those would block a branch pushed seconds earlier; API branch lists carry no `pushed` field at all, so those stay unguarded too.
- Found in the field: the first cut required `fetchOk === true`, which meant "the fetch returned ok". On the GET path the fetch is *raced* against a 2.5s budget by design, so a slow remote made `fetchRes` null, `fetchOk` false, and both guards went dark — the nudge banner then suggested an unpushed branch, the modal stayed quiet, and only the server (which always `awaitFetch`es) rejected with "exists locally but isn't on the remote". `fetchOk` now means "the fetch did not definitively fail": a raced fetch still reflects the last good refs and stays enforceable, and a false positive costs one idempotent push. Regression asserts both sides — a raced fetch keeps `fetchOk` true, a failed one drops it.
- `fetchBranchesForRepo` now exposes `fetchOk` on the local path so the guard has something to read.
- The create modal says so on select rather than waiting for the click to fail: `updateCreatePrWarning` shows the same banner the other blockers use, carrying an inline `Push <branch>` button. It gates on `fetchOk` exactly like the server check, since `ensureBranches` now passes that flag through — without it a failed fetch would paint "isn't on the remote" over a branch that is.
- The button POSTs to a new `POST /api/repos/:owner/:repo/push {branch}` → `pushBranch()` in `lib/git/branches.mjs`, which pushes to origin only, validates the name shape before it reaches git (a leading `--` would otherwise be read as an option), and leaves `--set-upstream` alone because `pushed` is origin-based and rewriting a branch's tracking config isn't ours to do. On success the modal patches `pushed` in both the open modal and the 60s cache instead of refetching, which would re-run `listPRs` for nothing.
- `pickBannerCandidate` won't suggest an unpushed branch either. "Recent push to X · Create PR" for something that can't be PR'd just walks you into the same wall.
- Regressions: `test/branches.test.mjs` covers `pushed` for both ref orders plus `assertPushableBranch`/`pushBranch`; `test/server-branches.test.mjs` grew a real bare origin in its fixture plus a `feat-local` branch, asserting the 400 fires before the provider is called, that a pushed local branch still creates, and that the push endpoint actually flips the flag the banner reads; new `test/dashboard-unpushed.test.mjs` covers the nudge filter and the modal wiring; `fetchOk` is pinned from both sides (raced stays true, failed drops to false — the failed-fetch case must run before the hanging-fetch test, since `ensureBackgroundFetch` dedups per checkout and would otherwise hand it a still-pending fetch). Full suite: 622 pass.

## 2026-12-05 — autofix retry double-dispatched after a terminal state (GROM-g-90)

Tapping Retry Autofix after a failed/no-PR run left the button enabled with no spinner, so a second tap fired a second POST and queued a duplicate run. Reproduced live: seeded `window._autofixFinalMode = 'failed'`, stubbed POST /api/autofix with a 1.5s delay, double-clicked — 2 POSTs, button never disabled.

Root cause was not the network: every start path already paints busy synchronously. The terminal modes (`failed`, `no_pr`) latch `window._autofixFinalMode` in `setBugActionButtons`, whose `mode === 'running'` branch early-returns while the latch is set — and the retry handler's `setAutoFixRunning(true)` goes through exactly that branch. The latch comment says "until next autofix start", but nothing cleared it on start.

Fix is one line in the `#autoFixBtn` click handler (`dashboard/js/bug-detail.js`): `window._autofixFinalMode = null;` before painting running. Same repro after the fix: 1 POST, button disabled with spinner. Full suite: 710 pass.

Adjacent lesson, will bite again: `test/dashboard-bug.test.mjs` pins two grace-period lines in their exact single-line form (`...StartedBugId === expectedBugId ? ... : 0;`, expects exactly 2). Main's `bug-detail.js` already fails `prettier --check` on those lines — do NOT run repo-wide `prettier --write` on that file or the suite goes red. Reverted the unrelated reflows to keep the diff to the 5-line fix.
- Wider version of the same trap (GROM-g-82): `npm run format` only covers `dashboard/` (tabs per `.prettierrc`). `lib/` and `test/` are 2-space and not prettier-clean — running `npx prettier --write lib/notify.mjs lib/watch.mjs lib/cmd/doctor.mjs test/notify.test.mjs` converted all four files to tabs plus wrapped every long line. Caught via `git diff --stat`, reverted, re-applied edits in native style. Standing rule added to AGENTS.md: never prettier anything outside `npm run format`'s globs.

## 2026-12-05 — mobile modals clipped sideways, fixed as bottom sheet (GROM-g-76)

The create-issue modal on a ~390px phone was cut off left and right (report screenshot). No ≤640px gate existed for `.modal` at all: fixed 20px padding plus a 2-column `.issue-grid` whose `filter-input`/`filter-select` children had no width constraint — each ~155px column squeezed an intrinsically ~170px input into overflow, and the grid carried the whole modal-box off-screen. The nowrap title rows (`.issue-title-row`, `.pr-gen-row`) compounded it.

Fix is CSS-only (3 files):
- `styles/components/modals.css`: ≤640px bottom-sheet treatment — `.modal` drops padding and docks to `flex-end`, `.modal-box` goes full-width with top-only radius, `92dvh` cap (vh fallback), slide-up enter (motion-gated), safe-area bottom padding; `.field-col`/`.combo-wrap` get `min-width: 0`, modal `filter-input`/`filter-select` go `width: 100%`, `.modal-row` wraps, drawer width matches the sheet.
- `styles/views/queue.css`: `.issue-grid` stacks to 1fr and the title row wraps under 640 (covers create + edit forms, same markup).
- `styles/components/banners.css`: `.pr-gen-row` wraps under 640.
- Verified live at 460px: box spans the full viewport, 0px overflow, single-column grid, no console errors. Full suite: 710 pass.
- Follow-up (same day): fixed modal chrome + background scroll lock. The title/header (`.modal-title`/`.modal-header-row` as first child) and the button row (`.modal-row` as last child) are now `position: sticky` with full-bleed negative side margins and divider borders, so long forms scroll between a pinned header and pinned actions. Guarded to first/last children so modals whose button row sits above an output area (task log, edit-issue output) are untouched. First cut used `top/bottom: -16px` to counter the pad — wrong frame: sticky offsets are relative to the scrollport, so the header parked half-clipped (`top: -15` measured). Correct is `top/bottom: 0` with horizontal-only negative margins. Background scroll is locked via `body:has(#modal.open) { overflow: hidden }` (body is the app's scroller; #app must never clip) plus `overscroll-behavior: contain` on the box. Verified live scrolled to max: header stuck flush top, footer flush bottom, body overflow hidden. Full suite still 710 pass.

## 2026-12-05 — OS notification overhaul (GROM-g-82)

Notifications were generic (`title: 'grom'`, raw `bug_<uuid>` dumps, em-dash bodies, no click-through, no icon).

- `lib/notify.mjs`: new `formatNotification()` contract — title `grom: <repo> <bug|#pr> - <outcome>`, body one line / URLs stripped / raw `bug_` shortened to 8 hex / ASCII-folded / capped 120 chars + `...`, plus `dashboardUrl()` (`/bug/<id>`, `/prs/<repo>/<num>`, root fallback) from the serve port. Applied in `notify()`/`notifySync()` so every backend and custom template gets it; new `{outcome}` `{url}` `{icon}` expand keys. Auto backends: terminal-notifier with `-open` + `-appIcon` when a url exists and the binary is present (osascript can't click or icon), else osascript; notify-send gains `-a grom` + `-i`. Subtitle concatenation dropped (repo already in title).
- `lib/watch.mjs`: the three generic `title: 'grom'` calls now pass `outcome` (`watch timeout`, `CI a → b`, `watch failed`). Autofix callers untouched — their titles already read as outcomes.
- `assets/`: grom-docs `logo.svg` (violet ring) copied as source, rendered to `grom-icon.png` (512, qlmanage) + `grom.icns` (sips + iconutil) for the two icon flags. `lib/cmd/doctor.mjs` probe notes terminal-notifier when present.
- Verified: targeted 11 pass, full suite 713 pass, `grom doctor` probe OK, one real osascript ping sent. terminal-notifier isn't installed here so the click path falls back (code-simple, untested live).
- Icon follow-up (same day): user saw no icon — two causes. (1) `-appIcon` is dead in terminal-notifier 3.x (`-appIcon is no longer supported and will be ignored`: macOS offers no API to override the app icon; `-contentImage` is the supported branding path), so the code now sends the png as `-contentImage` and the unused `grom.icns` was deleted. (2) terminal-notifier was blocked at the OS level (`Could not request notification permission`) — just `brew install`ed, defaulted to denied; user allowed it in System Settings after a direct ping triggered the system prompt (Sequoia Settings takes no drag-and-drop). Live-confirmed: ring thumbnail renders, user says it looks better. Click-through (`-open`) wired but not explicitly confirmed.
- Regressions: `test/notify.test.mjs` gained a table-driven format block (title/body/url/cap/ascii/fallback cases), `{outcome} {url} {icon}` expand case, and the webhook test now asserts the formatted title/body/url in the delivered JSON.

## 2026-12-05 — mobile gestures: sheet swipe-down + edge-swipe back (GROM-g-92)

No gesture infra existed (only drag-select bands and hold-confirm). Two gestures, per the gestures skill's track/release split:

- Sheet swipe-down: grabs the sticky sheet header (full-width chrome, never scrolling fields), tracks 1:1 via direct transform writes, rubber-bands upward, fades the overlay from drag progress, dismisses on distance (>max(90px, 35% height)) or flick velocity, snaps back fast otherwise. Dirty create forms refuse with the kept-draft toast and snap back. All dismiss paths (backdrop, Escape, gesture) now share `dismissModal()` in modal-drawer.js.
- Edge-swipe right: starts within 28px of the left edge, commits past 12px of horizontal-dominant movement, fires on distance/velocity. Modal open → dismisses top layer; else clicks the same `#backBtn` Esc uses; no back button (queue root) → no-op. Never starts on controls, the bulk-select grab zone, or inside horizontal scrollers (diff panes, table wraps).
- Interruptibility fix (skill rule — no keyframes on gestured elements): the g76 sheet enter ran as a 240ms keyframe, which ignores inline transforms mid-flight. Replaced with a transition-based enter (same iOS curve) + `data-swiping` guard; touch-action pan-x on the sheet header only.
- Known accepted quirk: mobile Safari's OS swipe-back can't be suppressed by page JS, so both may fire there. Primary context is the in-app browser/PWA where ours is the only back swipe.
- Verified live with synthetic TouchEvents: 1:1 track (300px), dismiss past threshold, snap-back under threshold, dirty refusal + toast, edge-swipe /bugs/grom-91 → /. Full suite: 713 pass.
- Follow-up (same day): user reported the PR modal wouldn't swipe — reproduced the real cause, not a selector bug (headers matched): the grab zone was header-only, but thumbs land mid-sheet. Widened to anywhere-on-sheet with iOS semantics (engages only when the sheet itself is at scrollTop 0, otherwise it's a scroll; form fields keep native behavior; horizontal scrollers still own their axis; engage re-bases so there's no jump). Threshold also eased to max(80px, 30%). Live-verified: body-grab tracks + dismisses at top, ignored when scrolled, header path unchanged.
- Jitter pass (same day): drag showed ghosting/jumping on-device. Two causes fixed: (1) every touchmove wrote transform + a full-screen background repaint — several per frame; now coalesced to one rAF-throttled write per frame, sheet promoted via will-change while swiping, and any queued frame is cancelled at release so it can't paint over the release pose. (2) pre-engage scroll fight: the browser could scroll a few px before takeover, shifting content under the moving sheet — now preventDefault lands at the engage decision and scrollTop snaps back. Emulator (1000px tab at the time) couldn't re-verify feel — needs the real thumb; state machine unchanged and still suite-green.
- Skill review (same day, gestures skill): two bent rules straightened. (1) Linked values must be composited: the overlay fade wrote backgroundColor on .modal (full-page repaint per frame) — moved to a dedicated ::before layer faded with opacity via --sheet-p, desktop rendering untouched (gated ≤640, backdrop taps still land on .modal through pointer-events:none). (2) Sticky chrome inside a transformed sheet recomputes mid-drag on iOS — frozen to plain boxes for the drag (identical rendering at scrollTop 0, where every gesture starts). Refactored dismiss paths re-verified live (Escape close, dirty-guard toast, backdrop close, zero console errors). Sheet feel itself still needs the real thumb.
- Skill review (same day, gestures skill): graded rule by rule. Fixes: (1) release timing per skill — full-width sheets dismiss on the 500ms iOS curve, small floating cards on the 200ms small-drawer curve (was 240ms everywhere); snap-backs unchanged. (2) true mid-dismiss interruptibility — a fresh touchstart during a dismiss slide cancels the pending close and re-bases tracking at the caught position (verified live: re-grab holds, drag back up cancels). (3) data-swiping transition guards for palette/menu cards. Deliberate deviations: hand-rolled not Base UI (vanilla, zero-dep); no bounce; no touch-action on body-grab areas (would kill scrolling — engage-time preventDefault instead). Bonus find: velocity over sub-frame touch bursts reads near-infinite and dismisses slow drags — now measured over a real >=32ms window.
- Dismiss-everywhere (same day): command palette + context menu get the same downward-dismiss (scroll-aware lists, inputs exempt). Found via testing: the horizontal-scroll guard vetoed ellipsis-truncated text (scrollWidth > clientWidth but nothing scrollable) — now only overflow-x:auto|scroll containers veto. Verified live: palette dismisses, menu dismisses, slow drags snap back, flicks dismiss. Suite still 713.
- Dismiss-everywhere, pull-to-refresh (same day, GROM-g-92): command palette + context menu get the same downward-dismiss (scroll-aware inner lists, inputs exempt; palette backdrop fades as the linked value). Pull-to-refresh on any top-of-page downward drag: pill indicator tracks 1:1 with resistance, label flips at 64px, release past 80px clicks the real Refresh button (auto-refresh untouched). Found along the way: (1) the inHScroll guard vetoed ellipsis-truncated text — now only overflow-x:auto|scroll counts; (2) the pull indicator element never got its id, so it was invisible to queries (worked, untestable) — one-line fix. Verified live: palette/menu dismiss, indicator track + label flip, refresh fires, slow drags snap back. Suite still 713.
- Row swipe actions (same day, GROM-g-92): left-swipe a queue/PR row reveals an overlay action panel (row content never moves, so future washes need no twin rules). Bug rows get Open + hold-to-Close, PR rows get Review + hold-to-Merge, scan rows get Open (their Promote/Dismiss are already thumb-sized). Reuses the row's own Open button (proxy click) and hold-confirm quick actions with live merge-gating. Tap on an open row closes + swallows the nav click (capture-phase, row-keyed, 600ms window, mirrors isRowOpenClick's guard list). Panel is lazily built, removed on close, aria-managed; drag-select grab zone, tap-to-open, horizontal scrollers, and scrolled content all keep priority via direction locks. Verified live: swipe opens with 1:1 follow, tap closes without navigating, Open navigates, holds wired. Suite still 713.

## 2026-12-05 — mobile lists too narrow + config tables unusable (GROM-g-93)

Real-device screenshots (390px) showed every main list inset ~15% while chrome went full-bleed. Measured: `.list-wrap` (queue/PRs) and `.page-stack`/`.page-toolbar` (repos) all carry 28px side gutters — 56px lost on a 390px screen. The ≤375px gate trimmed some of this to 16px, but a 393px iPhone missed the gate entirely and ate the full 28px.

Fixed:
- `views/pr.css`: `.list-wrap` → 8px sides at ≤640 (covers queue, PRs, skeletons; later stylesheet wins over the stale ≤375 16px rule in layout.css, left untouched).
- `views/repo.css`: `.page-toolbar`/`.page-stack` → 8px sides at ≤640.
- Config `.config__table`s (scan categories/verifier/per-repo): measured 1251px wide in a ~386px wrap (865px hidden behind blind sideways scroll). At ≤640 they now transform to stacked full-width cards per the adapt playbook — thead visually hidden (kept for AT), rows as cards, each control full-width with a `data-label` caption (added to all 3 table builders in `dashboard/js/config.js`, markup-only). Verified live: tables 386px, zero overflow, caution/is-off states intact.
- Craft note: inner bordered row-cards could read as nested-cards, but bordered inner boxes (mode-box, drawer inner) are already this world's language — keeping them is commitment, not drift.
- Full suite: 713 pass.
- Row swipe rework (same day, per user review): the action panel no longer slides OVER the row — the row content now slides left inside a transparent .row-slide wrapper, revealing the buttons parked beneath with an inset-shadow recessed track (same language as the sideboard todo lists). The wrapper mirrors the row's own flex layout (display/align/gap + the 1023px wrap query) so rows render identically; washes, hovers and stripes stay on the row and need no twins. Underlay hides with visibility (never painted at rest, unfocusable until opened) instead of translate-off. Old inline-transform cleanup replaced with class toggles + guarded node reuse. Verified live with a temp loopback server (main server is tailnet-bound): mid-drag slide follows finger, row itself unmoved, panel opens with Open/Close, hold wired, tap-outside closes clean, wash intact. Suite still 713.
- Row underlay, true underlay pass (same day, GROM-g-92): per review the overlay panel became a real underlay — the row's own content slides left inside a transparent .row-slide wrapper, buttons park beneath. Slide mirrors the row's flex layout (incl. the 1023px wrap query) so rows render identically; verified wash bg intact and layout unchanged. Follow-up: sliding layer must stay opaque, never ghost text over buttons — .row-slide now inherits the row's own background (live, so washes/hover track with zero twin rules), and the status stripe keeps z-index above the slide only while swiping. Suite still 713.
- Swipe vs layout audit (same day): with the opaque slide, verified the stripe stays visible at the row edge mid-swipe, washes travel with content, and the revealed underlay aligns edge to edge (slide at exactly -panelWidth). Re-measure at release covers late webfont/hold-layer growth that otherwise leaves the Open button half-covered.
- Swipe depth pass (same day): per review, (1) the sliding layer is now opaque via background:inherit (tracks washes/hover live, no twins) so text never mashes with buttons mid-swipe; (2) the status stripe rides the slide through a per-frame --slide-x var (z-index lifted only while swiping); (3) the slide casts a right-edge shadow onto the recess while transformed. Verified live mid-drag: opaque slide, riding stripe, shadow seam, full-bleed alignment. Suite still 713.
- Real-buttons underlay (same day): the underlay now hosts the row's OWN action slot (moved, listeners intact) plus one hold action (tracker Close, PR Merge; scan rows keep their inline trio). Proxy Open button deleted. On close the slot moves back, so desktop rows never lose inline buttons; on phones the slide's action slot is display:none so the underlay is the sole action surface. Unified moved-button styling to fill the bar. Verified live: moved Open navigates, hold Close wired, panel restores on close, layout unchanged. Suite still 713.
- Auto-refresh vs mid-swipe rows (same day, GROM-g-92): any render() (auto-refresh tick, filter sync, task settle) replaces row nodes mid-drag, orphaning the gesture (was driving a detached node — the swipe "died"). Now move/end bail the moment their row leaves the document; open panels are already guarded the same way. Verified live by swapping the row node mid-drag: clean abort, no errors, and a normal swipe right after still opens.
- Stripe layering (same day): desktop Chrome paints the z-indexed stripe above the opaque slide correctly (verified with a magenta slide override — stripe stays crisp on top). iOS Safari flattens z-order between composited and non-composited siblings, so the stripe also gets its own compositor layer (translateZ(0), visually a no-op) — standard fix for the vanishing-at-swipe-start symptom. Needs on-device confirmation.
- Stripe follow-up (same day): the stripe must ride INSIDE the sliding layer, not hover above it — moved the ::before rules from the row onto .row-slide (7 selectors in drag-select.css; identical geometry since the slide fills the row box, var inherits through). Removed the now-dead pin/z-index hacks. Verified: stripe travels with content mid-swipe, parks off-screen when open, returns on close; untouched rows render exactly as before.
- Config Discovery crash (grom-94 session): `cfgDiscoveryHtml()` referenced `dflts.environments` but that function names its defaults `d` (`dflts` only exists in `cfgAutomationHtml`) — a copy-paste leftover on main that threw on the default config tab so nothing rendered. One-line fix to `(d.environments || [])`; verified no other undeclared names in that function. No regression test: no suite executes `cfgDiscoveryHtml` (static-pin tests can't catch it), covering it needs a DOM harness that doesn't exist yet.

## 2026-12-10 — deploy live sha: one-click probe + stop claiming the PR already deployed (GROM-GR-104)

Two things, same card. First, the status probe was a raw shell string and nothing told you it ran with the *server's* cwd — `statusProbe: "git rev-parse --short HEAD"` on 504comedy probed grom's own checkout and reported grom's HEAD as 504comedy's live sha. Probes now run with the repo checkout as cwd (overview passes the discovered path; `statusProbeGit: true` is the checkbox that writes `git rev-parse --short HEAD` for you, no typing).

Second, the presentation. A merged PR's rail showed `SHA 5a6983d ✓` with no label, the repo card showed `main 5a6983d → 5a6983d`, and the deploy modal's env checkbox showed `production · 5a6983d` — the same sha three times, one of them inside the control that deploys, so a merged PR read as already shipped. Since the live sha is *usually* the viewed PR's own merge commit, this was the normal case, not an edge. Relabelling it "live" was not enough (first pass): a green check and a green `live` badge next to a sha, on a specific PR, still reads as "this PR is live" whatever the word says. So the rail now compares instead of asserting: every provider maps `mergeSha` (the commit the PR landed as), and step 2 only turns green with an env badge of `live` on an exact prefix match against the probed live sha; otherwise it shows `merged as <pr-sha>` over the env rows and a neutral `deployed` badge. An unmerged PR shows no live refs at all — they belong to the repo, not this branch, and that adjacency was the actual bug. The repo card keeps `main <sha> · up to date` when main's head is the live commit. The modal's checkbox says `currently live <sha>` so it can't read as the deploy target. The modal also stopped saying "no deploy configured" for env-only configs — `overview.deployInfos` carries each env's resolved command, so the box shows what will actually run and tracks the checked envs.

No regression test for the copy (server-static pins are off-limits); the probe got one table-style `it()` that runs both probe modes against a real fixture repo and asserts the exact HEAD, and `mergeSha` mapping is asserted inside three existing provider tests (github list, gitlab gate view, forgejo view — bitbucket has no stubbed seam without the `bb` CLI, and a missed mapping only degrades to the neutral badge). Offsetting it required collapsing the duplicated config-home boilerplate in `deploy.test.mjs` into `withTempHome`, so the budget stayed at 15150. Full suite: 801 pass.

## 2026-12-10 — bitbucket provider moves from the mythical `bb` to bkt (GROM-GR-101)

The provider had been shelling out to a `bb` CLI with gh-shaped flags (`bb pr list --repo owner/repo --format json --all`, `bb pr merge --squash`, `bb pr activities`, `bb pr branch delete`) and pointing every error at `support.atlassian.com/.../managing-commands`, which 404s. There is no official Bitbucket CLI, so none of that was verifiable and probably none of it ever ran. Meanwhile the one real gh-shaped option, [bkt](https://github.com/avivsinai/bitbucket-cli), has a different surface: `--workspace` + `--repo` slug instead of `owner/repo`, `--state OPEN|MERGED|DECLINED` with no `--all`, `--strategy squash|merge_commit|rebase_fast_forward` instead of `--squash`, `pr comments` instead of `pr activities`, and `branch delete` that only speaks Data Center.

Picked bkt as the only backend rather than plumbing a tool selector: a choice between one verifiable tool and one that never worked is a config key nobody needs. `lib/scm/bitbucket.mjs` is now bkt-only — `bkt*` exports, `repoFlags()` splits `owner/repo` into `--workspace`/`--repo`, `runBkt()` centralizes spawn + the `PROVIDER_MISSING` message, `normalizeBktPr`/`normalizeBktComments` map bkt's JSON (`pull_requests`/`comments`/`branches` wrappers) into the PR shape the rest of grom expects. Everything accepts `opts.execFn`, so argv is testable without the binary.

Details worth knowing:
- `listPRs` fires one call per state (OPEN, then MERGED/DECLINED for the closed tail) because bkt has no `--all`; `openOnly` stays a single call.
- Merges pass `--close-source=false` unless `deleteBranch` is set — bkt closes the source branch by default, which would have deleted branches grom meant to keep.
- Branch delete on Cloud goes through bkt's REST escape hatch (`bkt api ... -X DELETE`) since `bkt branch delete` is Data Center only; failures stay warnings.
- `closeIssue` is gone: Bitbucket removed Cloud Issues in Aug 2026 and Data Center never had them.
- Reviews: APPROVE maps to `bkt pr approve`; request-changes still rides a `[CHANGES REQUESTED]` comment because bkt has no such primitive.
- bkt's list payload has no build statuses and no merge commit, so `ci` stays `unknown` and the grom-104 deploy step falls back to its neutral `deployed` badge on bitbucket. Same data the old code never got.
- Doctor checks `bkt` instead of `bb`; README/PRODUCT/AGENTS and the shell-log cmd filter follow.

Tests: the fake-binary suite now stubs `bkt` and asserts one `--state` per call plus workspace/repo forwarding; a table-style `it()` pins the argv for merge strategies, create (draft), approve, request-changes and the branch-delete API call; timeline normalization feeds bkt comment objects. `npm test`: 801 pass, budget 15148/15150.

## 2026-12-12 — filter search boxes lose focus on re-render (queue empty branches, tasks)

Typing in the queue search re-renders on every keystroke. The full-list path captured focus and handed it back, but the two filter-zero early returns (and the all-clear branch) returned without restoring — so every keystroke that left zero matches dropped focus to `<body>`. Tasks was worse: `renderTasksView` rebuilds the whole view (new `#tasksSearch` node) and never restored at all, so its search lost focus on every keystroke with or without matches. PR list, repos filter, config repos search, shell-log, palette, and the repo dropdowns were already fine (restore at end, explicit refocus, or row-only refresh that never touches the inputs).

Fix is capture + hand-back on all paths: queue got a `restoreSearchFocus()` closure called in both empty branches and the full path; tasks captures `#tasksSearch` focus/selection at the top of `renderTasksView` and restores after the rebuild. Verified live in the browser (visible-panel.queue typing keeps caret at end of query, tasks typing keeps focus, zero console errors). The `tasks.js` visibility bug found alongside this (`visibleTasks()` never returned its filter `f`, crashing every tasks render) is fixed in the same branch.

## 2026-12-14 — nested cards audit (GROM-GR-120)

Looked everywhere with a Playwright DOM scan (elements with border/shadow + radius >= 6px inside another card-like ancestor) in light and dark, then flattened what it found using the incumbent language — hairlines and tonal steps instead of a second bordered box.

- PR detail: check rows (`pr-check-list` / `.pr-check-row`) are flat hairline-separated rows inside the check card; the card keeps its wash only when checks fail/pend. Conflict file rows and the conflict preview are flat sections inside the red `conflict-wrap` instead of white bordered cards. `mergefail-wrap` drops its card chrome when nested in `conflict-wrap`, `check-card`, or another `mergefail-wrap`. The diff failure banner sits flush inside `.diff-card`. Removed `.right-rail`'s grey panel background so rail cards sit on the page background like the main column cards.
- Bug detail: evidence, evidence-body, triage and the staged banner are sections inside the Description card (hairline dividers, tonal evidence block, full-bleed amber staged band) instead of nested cards. Attachment tiles are borderless; the image carries the border.
- Repos list: diagnostics moved out of `.list-card` into a `.repo-diags` stack so notices and diag folds are sibling cards, not nested ones.
- Config: flattened inner boxed surfaces (`config__advanced`, `config__code-note`, `config__effective`, `config__notify-current`, `shell-legend`, `config__per-repo-more`, `palette-preview`) to hairlines or tonal strips, and gave `config__advanced` + `config__per-repo-more` the same chevron disclosure as other config details. Tables, segmented controls and inputs stay — they are controls, not cards.
- Compact empty states where they render inside a card (tasks list, config repos list, file view error).

Verified: DOM audit leaves only tables/controls flagged; screenshots checked light + dark for PR detail (checks, conflict, diff error), bug scan detail, repos, and config tabs. `npm test`: 813 pass; `npm run format:check` clean.

## 2026-12-16 — the branch bar never woke up when you came back (GROM-GR-125)

The PR list's create-PR nudge is built from `GET /api/repos/:repo/branches` and cached for 60s in `_branchesCache`. `mountCreatePrSlot` only runs on a full `render()`, and the 60s auto tick usually patches rows instead of rendering (GROM-GR-111), so while you sat on that view nothing asked for branches again. The reported case is an app switch: going to a terminal or IDE doesn't hide the document, so `visibilitychange` never fires and the one existing "back in view" seam did nothing. You could push, come back, and the bar kept saying `main · 50 branches` until you navigated away and back.

I added a `window 'focus'` listener in `app.js`, plus the same call in the `visibilitychange` handler and in `autoTick`, so a push made while Grom stays focused lands within a minute too. All three go through `refreshBranchBarOnReturn()`, which picks the repo from `S.view` (`prs` → `S.globalRepo`, `repo` → `S.selectedRepo`), checks `#createPrSlot` exists, and throttles to one force fetch per 2s because focus, visibilitychange and the catch-up tick tend to arrive together on a tab switch.

`refreshCreatePrBanner()` in `branches.js` does `ensureBranches(repo, {force:true})` and repaints just the slot if `createPrSlotHtml(repo, data)` differs from what's there. No spinner flash on a no-change return, no full render (that would drop scroll and the row drag anchor). I pulled `paintCreatePrSlot`/`bindCreatePrButtons`/`createPrSlotHtml` out of `mountCreatePrSlot` so mount and refresh build the exact same markup and bind the same buttons — a refreshed banner can't drift from a painted one. `ensureBranches`'s existing `_branchesInflight` map dedupes a force fetch with a mount already in flight, and `getElementById(slotId) !== slot` bails if a render swapped the slot mid-fetch.

Verified live against the running dashboard: on `/prs?repo=zhephree/grom` a synthetic `focus` event produced a second `/api/repos/zhephree/grom/branches` request, and stubbing that response with a fresh candidate flipped the bar from `main · 50 branches New PR` to `Recent push to feat/focus-test · Create PR → main`, zero console errors. One compact contract `it()` in `dashboard-unpushed.test.mjs` pins the focus hook and the force bypass — no suite executes these browser modules, so without it deleting the listener would pass all 828. Budget 15857/15860. `npm test`: 828 pass; `npm run format:check` clean.

## 2026-12-16 — two Accepted pills on promoted rows, one of them over the age column

The queue's promoted scan rows used to have three controls — `Accepted → #N`, `Dismiss`, `Open →` — and commit `4c9c955` gave them a 288px action cell on desktop so they'd fit on one line. Commit `31a36be` (autonomy profiles) added a fourth button, `Fix ▾`, to those rows but left the width alone. `.row-action` is `flex-shrink: 0` with `justify-content: flex-end` and `flex-wrap: nowrap`, so the extra 59px didn't push the row wider: it spilled out of the left edge of the cell onto the age column, right over `25d`. Measured at a 1400px viewport: the four controls need 333px (134 + 64 + 53 + 64 + three 6px gaps), so 288px overflowed by 45px — 12px of row gap plus 33px into the 56px age cell. That's exactly the overlap in the reported screenshot; injecting the old 288px rule reproduced it.

Widening the cell would have fixed the overlap but left two pills saying `Accepted` on every promoted row (amber status badge + green link), and made those rows' status/age columns drift ~100px left of the header because the flexible title column absorbs the extra width. So the green link moved into the status column instead: a compact `→ #769` anchor replacing the amber badge, with `Accepted → #769` in title/aria-label, http(s)-allowlisted href, and the green pill styling + dark override in `badges.css`. The action cell goes back to 232px for every row (promoted rows now hold Dismiss + Fix + Open, ~193px), so the columns line up again and no row pays for a wider action column.

`queueStatusHtml()` in `queue.js` is shared by `bugRowFrag` and `patchQueueCells`, so a painted status cell and an auto-refresh patch build the same markup — no inline SVG in it, since serialized `innerHTML` is what the patch compares. The `is-promoted` row hook, the 288px/auto rule, and the now-unused `.btn--promoted` / `.mini-pill--done` styles are gone. Bug detail keeps its amber `Accepted` status pill; that page's Filed card is a separate link, not a second status badge.

`Dismiss` also came off promoted rows — once the finding is filed, the issue owns the lifecycle and the button read like undoing the acceptance. Accept/Dismiss stay on staged findings. This drops the one-click way to retire a `keepPromoted` row (the config is on here, which is why accepted rows show up); the escape hatch is bug detail → Close → Dismissed, which writes the same `dismissed` status through `/api/close`. Those rows now carry exactly Fix + Open → like every other row.

Verified in the in-app browser with a 1400px iframe (so the real desktop media query applies): before, the green pill started 33px inside the age cell; after, status/age/action columns match the header on every row and the compact green link sits in the status column. Cards still lay out at 1000px. No regression test — the repo rule against static CSS pins applies, and this is a pure layout fix; `npm run format:check` and `npm test` are the checks that matter here.

## 2026-12-16 — "missing head ref" killed conflict autofix before it started

Reported from the dashboard on `zhephree/grom#490` (`fix-bulk-autofix-drain`, CONFLICTING/DIRTY): clicking Fix conflict produced `Autofix failed to start — cannot autofix conflict for zhephree/grom#490: missing head ref`. The PR had no `Closes #N` and no `bug_` marker, so `prLinkedBugIdOf` gave it no linked bug. That matters because `claimAutofixRecord` had a fail-fast `if (!bugId && !headRef) throw missingHeadErr` — a guard copied from `startConflictAutofix`, where headRef really is needed to build the isolated worktree. The async claim doesn't need it: `prepareConflictAutofixInput` resolves head from the PR view and hands it to `startConflictAutofix`. The dashboard's conflict runner posted only `{repo, pr, bugId}` (the checks runner next to it already posted `baseRef`/`headRef`), so unlinked PRs died with a 500 before any work happened. The stale-base runner and `postStaleBaseRepair` had the same hole.

I took the guard out of the claim and left it where the decision is made — `startConflictAutofix`/`startChecksAutofix` still refuse to fall back to the user's main checkout, and their isolation tests still pin that. Now a POST with no refs gets a 202 + `starting` record, and genuine pre-work failures (`no local checkout`, a bad `gh`/`glab`/`bkt` view) land on the job record via `failClaimedAutofix` with the actual reason instead of a bare 500.

The provider part is the bigger half. Both prepare functions called `ghPrView` directly, so non-github repos could never have worked even with a head ref. `autofixPrView` now resolves through `resolveScmForRepo` → `provider.getPR` (`getScmForRepo` with `{config, host, path}` in conflict pre-work, since `resolveAndMatch` already did discovery there), and normalizes `Array.isArray` views the same way `prActionState` does. `scmName` rides into the agent prompts: github keeps its `gh pr view`/`gh pr checks` hints, the other three get a neutral instruction pointing at the failing-check details URLs and CI logs. I didn't invent `glab`/`bkt` check commands I couldn't verify.

For the normalized refs to exist everywhere, github's `PR_FIELDS` and gitlab's `glabMrList`/`normalizeGlabMr` now map `baseRefName` (forgejo and bitbucket already did). The dashboard's conflict and stale-base runners send `baseRef`/`headRef` from the overview PR object, matching the checks runner. Worktree creation stays local `git` against `origin`, so it's provider-independent.

Verified: a node check ran `prepareChecksAutofixInput` with an injected resolver for all four forges — each returned `scmName`, `head=fix/x`, `base=main`, one failing check. `npm test`: 828 pass, budget 15857/15860 (test edit is one line changed for one line, no bump). `prettier --check` clean via the main checkout's binary, since the worktree has no `node_modules`. No new regression test by choice: the parity contract is owned by the existing provider suites, and the budget has 3 lines of headroom.

## 2026-12-16 — bulk merge never flipped the PR rows to Merging, and the rest had no Queued state

`prStatusPill` renders "Merging…" only when `prRowFlags` sees `isPrMergePending(repo, pr)`, and the only thing that set `S._prMergePending` was a hold-dispatched single merge (`quick-actions.js`) plus the stale-base override. `openBulkMergeModal` dispatched `/api/merge/bulk` without touching that mark, so a bulk merge left every row showing its normal CI pill until the next overview refresh — even though the modal said "Merging N PRs…" and the background task was grinding through them one at a time.

Two paths, one pill: the blocking request has no progress stream, so it now marks every dispatched PR pending up front (cleared on results or in the catch, failures included) and all of them read "Merging…". The background `bulk-merge` task has real progress, so `prBulkMergeState()` in overview-store.js derives its state from `S.tasksCache`: `progress.current` → `merging`, `payload.merges` entries not yet in `items` → `queued`. No new localStorage key — the task is the source of truth and survives a reload. `prRowFlags` gained `isQueued`, `prStatusPill` gained a `pill--ci` + pending-dot "queued" pill, `prStatusDetail` a State row, `prWashClass` an `is-queued` blue wash (paired with the dark override in tokens.css). `refreshTasks` computes a task-id/done/current signature and repaints the PR list when it changes, so the Merging mark walks down the selection on the 5s poll and everything clears when the task settles.

Verified against an isolated `grom serve` on port 4849 serving this checkout's dashboard: injected an active bulk-merge task with PR 2 current and PR 3/4 pending → rows read `pass` / `Merging…` (`is-merging`) / `queued` / `queued` (`is-queued`), matching `prBulkMergeState`. Blocking-path marks put all four rows on "Merging…" and clearing them restored "pass". A real `POST /api/merge/bulk {background:true}` with four fake PRs produced 202; `refreshTasks` painted all four "queued" while the task was queued, and all four returned to "pass" after the runner settled with four failed items. Zero console errors. `npm test` and `npm run format:check` clean; no new test (browser modules aren't exercised by the node suites and the budget is 15857/15860).
## 2026-12-16 — Autofix selected starts 2, clears the selection, never continues

`Autofix selected` posted the whole `S.bulkSelectedBugs` set to `/api/autofix/batch`, but that endpoint calls `startBatchAutofix` → `selectAutofixCandidates`, which applies the 2-per-repo `DEFAULT_CONCURRENCY` **once**. With ten selected bugs in one repo, 2 were `picked` and 8 came back `skipped: 'concurrency-cap'`. The client then called `S.bulkSelectedBugs.clear()` in its `try` block and had no follow-up call, no pending state and no sweep — so the "2 per repo at a time" in the button tooltip was a single wave. The 8 were simply dropped.

Fixed by making the dashboard path an owned background task: `POST /api/autofix/batch` with `{bugIds, background:true}` resolves the queue entries (`resolveSelectedBugs` / `loadOrBuildOverview`, both in `lib/autofix/batch.mjs`) into a `batch-autofix` task and answers 202. `lib/tasks/run.mjs` now has `runBatchAutofix`, which loops over the payload's items and re-runs the pure `selectAutofixCandidates` against `listJobs()` each pass; `concurrency-cap` items wait 3s, blocked/already-running ones are retired, and a freed slot starts the next bug through the same `startAutofix` the one-shot call used. `concurrency` is clamped at task creation and `autonomy` rides along. `TASK_TYPES`, `progressFor`, the runner dispatch and `tasks.js#taskTypeLabel` know the new type; `markCancelled` now carries `bugId` on skipped items.

The client sends `background:true`, calls `trackBackgroundTask` (taskbar progress + toast), and keeps the selection — the drain lives on the server now, so closing or reloading the tab can't lose it. A second post while a drain is active returns `alreadyRunning` instead of spawning a duplicate; Kill cancels the drain without touching agents already started. `grom autofix --next` stays one-shot and the blocking `/api/autofix/batch` path is unchanged for callers that don't ask for background.

Verified against an isolated `grom serve` on port 4848 with a temp XDG_CACHE_HOME/XDG_CONFIG_HOME and a seeded `overview.json`: a 4-item selection produced a 202 with `progress.total: 4`, a duplicate post returned `alreadyRunning`, and the runner drained all 4 to `done 4/4`. With two fake running autofix jobs occupying the repo's slots the drain sat at `0/4`; killing those two pids let it start the rest within a sweep and finish `4/4`. Kill on a third drain produced `cancelled` with three `skipped` items carrying their bugIds. No new test — the pure `selectAutofixCandidates` cap is already covered by `test/autonomy-profiles.test.mjs`, and the test LOC budget is 15857/15860; `npm test` and `npm run format:check` are the gates that ran.

## 2026-12-17 — detail mode dropped explicit config repos (grom-127)

With `defaults.bugs: "detail"`, `matchRepos` iterated only the Detail repo registry, so an explicit `config.repos["x/y"]` entry for a repo Detail doesn't know was ignored: the local landed in `ignored`, per-repo `bugs` overrides were dead, and a mixed Detail + github/grom setup needed a separate grom instance with its own XDG dirs and port. Fixed at the matching seam in `lib/discover.mjs`: `matchRepos` now unions explicit config repos outside the Detail registry into `matched` (path from config or local discovery, gap when neither, `bugs`/`scm` from config/defaults) and keeps them out of `ignored`; Detail remains the registry for `bugs: detail` repos, `autoDiscover` stays out of detail mode.

Cache restore had the same blind spot: `stabilizeMatched` (server) and `saveOverview` (state, via `buildOverview`) only allowed Detail registry repos back after a transient drop. `detailScopeRepos(detailRepos, config)` now returns the registry plus explicit config repos and feeds both guards without changing the `detailMode` baseline key. `test/discover.test.mjs` covers the mixed matching and scope helper; two low-value pure-helper `it()` blocks collapsed to stay under the test LOC budget. `npm test` clean.

Follow-up: the union took every config repo outside Detail's registry, so stale `bugs: detail` entries for repos Detail doesn't list (e.g. `ARMmbed/mbedtls`, `NordicSemiconductor/nrfx`, `adafruit/asf4`, `andrewleech/wiznet_ioLibrary_Driver`, `atgreen/libffi`, `bluekitchen/btstack` — nested checkouts under `micropython/lib`, disabled in Detail) came back as tracked with upstream GitHub PR lists at `defaults.bugs: detail`. `matchRepos` and `detailScopeRepos` now only union entries with a non-detail effective `bugs` source; Detail-sourced entries stay governed by Detail's registry and land in `ignored` as before. `test/discover.test.mjs` pins the stale-entry case.

## 2026-12-17 — conflict autofix kept dying on a branch that already existed

Two failed starts, 78s apart, on `zhephree/504comedy#661` (a doc-drift scan PR, head `fix/scan-doc-drift-c6406b`, base `master`, CONFLICTING/DIRTY): `fatal: a branch named 'fix/scan-doc-drift-c6406b' already exists`. The claim and pre-work were fine — `buildOverview`, `getBug:parallel` and `createWorktree` all ran — but createWorktree's last line is `git worktree add <wpath> -b fix/<bugId> origin/<primary>`, and it only resumes when its own `~/.cache/grom/worktrees/<repo>/<bugId>` path exists.

That branch was real: `e04f12ef "docs: point copilot instructions admin auth bullet at verifyAdminStatus()"`, tracking `origin/fix/scan-doc-drift-c6406b`, checked out at `/Users/geoffreygauchet/.cache/devflow/worktrees/zhephree__504comedy/scan-doc-drift-c6406b`. A devflow run had created and pushed the PR; its worktree lives under a different cache home, so grom never saw it and tried to make a second branch with the same name from `origin/master`. Even without the collision that would have been wrong — a PR repair keyed off `bugId` creates a fresh branch that isn't the PR head, and its push would never update #661.

`createWorktree` now asks git first: `worktree list --porcelain` finds where the branch is checked out → resume that path; `show-ref` finds a free branch → `worktree add <wpath> <branch>`; only if neither exists does it do `-b`. No branch is ever reset or deleted, so unpushed work and upstream tracking survive. `opts.branch`/`opts.startPoint` let the conflict and checks repair paths pass `headRef` from the provider view, and `startPoint` fetches `origin/<headRef>` before creating (falling back to `origin/<primary>` for fork heads). A stale "checked out at <path>" entry throws a message naming the path plus `git worktree prune` instead of a raw git fatal. A resumed foreign worktree isn't `recordWorktree`'d — it isn't grom's to clean.

Verified against the real 504comedy checkout with a dry-run call: it now resolves to the devflow worktree path with `resumed: true`. Added one real-git test in `worktree.test.mjs` covering both paths (resume at existing worktree, then checkout the free branch after `worktree remove`). That needed a budget bump to 15885 with a rationale + history entry — reviewer signed off. `npm test`: 829 pass / 0 fail, budget 15882/15885; prettier clean. No provider-specific code here: branch resolution is local `git` against whatever `origin` the checkout has, so all four forges behave the same.

## 2026-12-20 — queue bulk tasks never marked the current or queued rows (grom-134)

Clicking `Autofix selected` (or background bulk close/reopen) left every selected queue row looking idle until the overview happened to refresh: only `S.autofixRunning` painted the one job that had already spawned, nothing marked the rest of the selection as queued, and a background runner's bug status changes sat behind the server's 15s overview cache.

Added `dashboard/js/queue-batch.js` (`queueBatchState`, `queueBatchSignature`, `queueBatchProgressed`) deriving state from `S.tasksCache` for active `batch-autofix`/`bulk-bug-close`/`bulk-bug-reopen` tasks: payload items not yet in the task's settled `items` read `queued`, and `progress.current.bugId` is current. `queueStatusHtml` paints a `Queued` badge (`st-queued` in badges.css) for queued rows and `Closing…`/`Reopening…` for the current close/reopen row; current batch-autofix rows reuse the existing autofix spinner/wash/View log mark, pointing View log at the batch task id until the autofix adapter log exists. `refreshTasks` watches a signature over those tasks and repaints the queue on change, then fresh-loads `/api/overview` when a task's `progress.done` advanced or it settled so rows flip to the real status (In Progress / In Review when a PR opens); `reconcileAutofixView` also fresh-loads when an autofix run finishes. `trackBackgroundTask` now carries the created task's payload into the optimistic task so queued state doesn't wait on the first poll.

Verified the pure module against synthetic current/queued/settled tasks and `queueBatchProgressed` transitions, ran `env -u GIT_EDITOR npm test` (834 pass; `GIT_EDITOR=false` in the shell otherwise breaks the stale-base fixtures) and `prettier --check` via the main checkout's binary. No new test: the test LOC budget is at 16039/16040, and the pure module was checked directly against synthetic current/queued/settled tasks.

## 2026-12-20 — bulk-merged PR rows dropped back to their CI pill instead of reading "merged"

A background `bulk-merge` task already walked rows through `queued` → `Merging…` via `prBulkMergeState()`, but once an item settled in `t.items` the helper returned null (`settled` skip) and the row fell back to its old CI pill until the whole task finished and `refreshTasks` pruned the list. `prBulkMergeState()` now returns `'merged'` for settled `done` items that actually merged (skipping `autoQueued`, which is still waiting on checks). `prRowFlags`/`prStatusPill`/`prStatusDetail` render a green `pill--ok` "merged" pill + State row, `prWashClass` adds an `is-merged` green wash (dark override in tokens.css), and `patchPrCells` now toggles the `is-merged`/`is-queued` washes too so in-place auto-refresh patches don't leave stale row classes. Verified with `env -u GIT_EDITOR npm test` (834 pass) and prettier check; no new test (LOC budget 16039/16040).

## 2027-01-02 — background merge failures never reached the PR, and the chaperone ignored stale base

A background merge on `zhephree/grom#554` was refused by the stale-base guard (`STALE_BASE`). The error sat in the task log and nothing else happened: the PR row/rail showed no failure, there was no `Repair branch`, and a chaperone-enabled repo never ran a chaperone for it. Three separate gaps lined up:

1. `runSingleMerge` / `runBulkMerge` in `lib/tasks/run.mjs` stored failed items with only `error`, `mergeable`, `ci`, `state`, dropping `code`, `raw`, `retryable` and `staleBase` — the verdict `attemptSingleMerge` returns. Moved the shape into `mergeFailureItem` in `lib/tasks/handlers/merge.mjs` and both runners use it now, so task items carry the same stale-base files/commits detail the blocking `/api/merge` response gives the client.
2. `refreshTasks` never translated a settled `merge`/`bulk-merge` task into a merge failure. It now processes each terminal merge task once (task ids remembered in `localStorage grom:mergeTaskSeen` so a reload after the task ended still flags the PR but a dismissed rail card doesn't come back), calling `recordPrMergeFailure` for failed items and `clearPrMergeFailure` for done ones, falling back to `t.reason` for a single merge that died before writing an item, and setting `tasksSettled` so the current view renders the existing row pill / rail card (stale-base detail included, so `Repair branch` appears). The merge modal's background path now also calls `markPrMergePending` like hold-to-merge does.
3. The chaperone only looked at conflicts, failing checks, reviews and comments; a branch that reverts the target looks green. `classifyBlockers` accepts a `staleBase` gate verdict and `decideChaperoneStep` returns `action: 'stale-base'` after the existing blockers. `runChaperoneTask` probes `staleBaseGate` when the step would otherwise be `done`/`ready`, resolves the checkout path once per task, and routes the refusal through `doAutofixRound` → `startConflictAutofixAsync({..., staleBase: true})` (the same repair as the rail button) with a counted round. `sweepChaperones` probes the same gate for open PRs with no view blockers (repo path resolved once per repo), so an otherwise-clean stale PR gets a chaperone at all.

Tests added inside existing suites: `mergeFailureItem` preserves `code`/`staleBase` on the blocked fixture in `stale-base.test.mjs`, stale-base decide + repair + sweep cases in `chaperone.test.mjs`, and two wiring pins in `dashboard-tasks.test.mjs`. That needed a `test/BUDGET.json` bump 16700 → 16720 with a rationale + history entry (reviewer sign-off noted there).

Verified with `env -u GIT_EDITOR npm test` (859 pass / 0 fail; note `GIT_EDITOR=false` in this shell otherwise breaks the stale-base rebase fixtures) and prettier on the changed dashboard JS. Not verified against the live dashboard/dashboard bundle — the rail card and row pill reuse the existing `recordPrMergeFailure` rendering unchanged.
