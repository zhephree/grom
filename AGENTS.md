# devflow — Agent Guidelines

> **Status: pre-release — not live, not released, not in production.** No prod data or backward-compat guarantees yet. Breaking changes to config, cache, or APIs are expected; optimize for the cleanest design, not migration shims.

## Project overview

devflow is a one-place queue: `bugs → fix → PR → merge → deploy → close`. It joins a bug source (`detail` or `github`/`forgejo` issues) with a code host (`github`, `gitlab`, `bitbucket`, `forgejo`) and your local checkouts, then tells you what's next. CLI lives in `bin/devflow`, dashboard is vanilla HTML served by `lib/server.mjs`.

Default bug/scm is `github` so a fresh clone works with just `gh`. Per-repo overrides in `~/.config/devflow/config.json` let you mix — e.g. `defaults.bugs=github` globally, one `repos["myco/detail-repo"].bugs=detail`.

## Commands

```sh
npm test                          # node --test test/*.test.mjs — unquoted glob in package.json (npm's shell expands it; quoted dies on node 20), 289 tests
npm link                          # makes `devflow` available locally
devflow init                      # writes ~/.config/devflow/config.json from config.example.json
devflow status --json
devflow repos --json
devflow doctor --json              # config + token + local discovery diagnostics
devflow serve --port 4747          # dashboard at http://127.0.0.1:4747
devflow autofix kill <bug_id>      # kill a running autofix (also: POST /api/autofix/:id/kill, Kill button in bug detail)
devflow jobs kill <id>             # kill a running job (autofix or watch)
devflow pr close <repo> <pr> [--delete-branch] [--close-issue] [--close-state dismissed|resolved] [-m "reason"] [--dry-run] [--yes]
devflow pr reopen <repo> <pr> [-m "reason"] [--dry-run] [--yes]
devflow pr review <repo> <pr> --request-changes|--approve|--comment -m "reason" [--dry-run] [--yes]
```

No build step. Plain ESM, Node >=20.

CLI entry is `bin/devflow` → `lib/cmd/*.mjs` dispatch. `lib/cmd/shared.mjs` owns arg parsing and help text.

## Architecture

```
bin/devflow
  └── lib/cmd/        each command (status, bugs, next, worktree, merge, pr, deploy, close, watch, jobs, logs, autofix, ship, clean, repos, serve, init, doctor, scan) + shared.mjs (parseArgs, printHelp, getMatchedRepos)
  └── lib/
        config.mjs     load/save/validate, XDG paths, getScanConfig, ensureDefaultConfig
        discover.mjs   parseRemote, getScmForHost, findLocalRepos, matchRepos, getTrackedRepos
        overview.mjs   buildOverview — per-repo bugs + PRs + deploy probe, caches via state.mjs (providers are per-repo class instances: Bugs.forRepo / Scm.forRepo)
        state.mjs      file lock + atomic JSON for ~/.cache/devflow/{state,overview}.json
        bugs/          base.mjs (BugProvider + getBugSourceForRepo) + provider.mjs + github.mjs / detail.mjs / forgejo.mjs (GithubBugs/DetailBugs/ForgejoBugs)
        scm/           base.mjs (ScmProvider + getScmForRepo) + provider.mjs + github.mjs / gitlab.mjs / bitbucket.mjs / forgejo.mjs (GithubScm/GitlabScm/BitbucketScm/ForgejoScm)
        agent/         presets + getAgentConfig / buildAgentInvocation / withScanModel
        server.mjs     dashboard HTTP server + all /api/* handlers
        deploy.mjs     buildDeployCommands / runDeploy / probeDeployedSha
        worktree.mjs   createWorktree (git worktree lifecycle)
        watch.mjs      PR CI watcher
        close.mjs      closeBugAndIssues (detail + linked gh issues)
        jobs.mjs / inflight.mjs / autofix.mjs / notify.mjs / clean.mjs
        tasks/          store.mjs (file-jobs queue: create/write/get/list/kill/prune, autofix+watch adapters), run.mjs (shared detached runner: loop/signal/log + switch(type) dispatch), handlers/{merge,close}.mjs (attemptSingleMerge/attemptPrAction shared by server + runner)
        scan/          runner, chunker, diff, store, daemon, promote, dismiss, detectors/*, verifier, prompts/verifier
  └── dashboard/index.html   SPA shell (markup only) + js/ ESM modules, no build, served raw
  └── dashboard/js/        state, theme, router, repo-focus, utils, api, overview-store, auth, autofix, tasks, chrome, diagnostics, filters, queue, pr-list, pr-detail, bug-detail, repo-views, config, branches (+ app.js entry)
  └── test/*.test.mjs   node:test suites
  └── docs/brainstorms/ design notes (code-health split + state race matter for lib/state.mjs)
```

### Key flows

- **Discovery**: `findLocalRepos(scanRoots)` scans `scanRoots` up to depth 4 for `.git` + `git remote get-url origin` → `parseRemote` → `fullName`. Then either `matchRepos` (when `defaults.bugs=detail`, detail's repo registry is the source of truth) or `getTrackedRepos` (hybrid: explicit `repos` keys + auto-discovered locals capped by `maxAutoDiscovered`).
- **Overview**: `buildOverview(matched, config)` fans out per-repo: `bugs/base.mjs#getBugSourceForRepo` → `provider.listBugs()`, `scm/base.mjs#getScmForRepo` → `scm.listPRs()` (per-repo `BugProvider`/`ScmProvider` instances, `getScmProvider(name)` without ctx returns the shared singleton for compat), then `probeDeployedSha`, `sortBugs`, and `saveOverview` (atomic file in `~/.cache/devflow/overview.json`). `GET /api/overview?cached=1` serves the cached copy for fast first paint, then the client re-fetches live.
- **State**: `state.mjs` uses a file lock (`state.json.lock` with stale 2s / max wait 2s) and `mutateState(fn)` for race-safe read-modify-write. `overview` is split into its own `overview.json` — don't put it back into `state.json` (migrated, see docs/brainstorms state race note). Prefer `mutateState` over `saveState`/`loadState` + write.
- **Overview stabilization**: `overview.json` carries `baseline: { detailMode }`. Both `stabilizeMatched()` (`lib/server.mjs`) and `saveOverview()` (`lib/state.mjs`) skip the transient-drop merge when the cached baseline mode differs from the incoming one (intentional hybrid <-> detail switch, e.g. 66 -> 14). In detail mode both filter restored repos to the detail registry (`detailRepos`), never the path-exists fallback. Thread `detailRepos` through every `buildOverview()` call via `{ baseline, detailRepos }` opts or the guard cannot scope old baseline-less caches.
- **Scan**: `scan/` stores findings per-repo under `~/.cache/devflow/scan/<owner__repo>/` (`findings.json`, `history.json` with fingerprints, `daemon.json`). `store.mjs` does its own file lock. Fingerprints are canonical: `category::file::normalized-summary` (dead-code keys on the extracted `'symbol'`), never evidence wording — evidence lives in `evidenceHash` only. Doc-drift vs dead-code categories have separate schedules (`diff-only`/`full-only`/`diff-and-full`/`off`). Scan LLM calls (runner + verifier) use ephemeral opencode sessions: `withEphemeralSession` injects `--session ses_<24hex>` after `run` (flags must precede prompt/worktree positionals — same reason `withScanModel` inserts `--model` before `{prompt}`), then `deleteOpencodeSession` removes it in a `finally` so automated scans never pollute `session list`; user-set `--session` wins, non-opencode agents untouched, failures only log to `scan.log`. Deterministic detectors cover JS/TS + PHP (`php|phtml|inc`: function/class/interface/trait) + Python (`py`: def/class/top-level assign, bare-word ref for variables) + CSS (`css|scss|less`: unused selectors `low` + unlinked stylesheets `low`, consumers are html/php/js); `**/*.min.css` is always skipped. Doc-drift code set includes `php|css|scss|less` on top of the old `js|py|go|rs|java`.
- **PR lifecycle**: `scm/provider.mjs:ScmProvider` contract is `listPRs/getPR/mergePR/closePR/reopenPR/reviewPR/listComments/createPR/listBranches/getDefaultBranch` on all 4 classes (`GithubScm/GitlabScm/BitbucketScm/ForgejoScm extends ScmProvider`, `getScmForRepo(repo, config)` binds repo; `normalizeActionLabel` maps close→decline on bitbucket) (`reviewGateBlocked` for the opt-in `CHANGES_REQUESTED` merge gate; `swallowBranchDeleteError` centralizes the branch-delete swallow for github/gitlab — bitbucket keeps its bb-missing/API-fallback flow, forgejo is response-code based); `normalizePrState` maps Bitbucket `DECLINED`→`CLOSED` (raw kept in `_raw.state`). Server `attemptPrAction` (in `lib/tasks/handlers/close.mjs`, imported by `lib/server.mjs`) preflights state → 409 `ALREADY_CLOSED|ALREADY_MERGED|ALREADY_OPEN`, swallows protected-branch delete failures with a `warning`, and `ready` is GitHub-only (400 otherwise). `GET /api/prs/:repo/:n/comments` is read-only timeline (caps at 100, fail-closed host → 400 else `[]` + note); `POST /api/prs/bulk-close` mirrors bulk-merge (max 50, per-item results). Dashboard lifecycle card + `openPrActionModal`, CLI `lib/cmd/pr.mjs` (comma-separated PR lists). Creation is dashboard-only (no CLI): `GET /api/repos/:owner/:repo/branches` (local `lib/git/branches.mjs` — `gitFetch` + `listLocalBranches` + `getDefaultBranch` + `isAheadOfBase` — or API `provider.listBranches` fallback, stateless, never mutates `overview.json`) + `POST /api/prs/create` (validates against the fresh branch list, 400 `BRANCH_NOT_FOUND` with push hint, 409 `ALREADY_EXISTS`); both resolve the provider through `resolveScmForRepo` from `lib/tasks/handlers/close.mjs`. Branches endpoint is latency-tuned: config-path fast path skips the scanRoots traversal, provider resolution prefers config/origin over a second scan, `isAheadOfBase` runs only on the 10 newest candidates, `listPRs` passes `openOnly` (skips github's second recent-list call), API-only calls run in parallel, and both network legs race a budget (fetch 2.5s backgrounded + deduped per checkout, listPRs 3.5s degrading to unannotated — creation stays 409-guarded) while POST /create passes `awaitFetch` to validate against fully-fresh refs. Responses carry per-stage `timings` (slow >4s also warns server-side). Dashboard `ensureBranches` (60s `_branchesCache`, same pattern as `_bugCommentsCache`) + `renderCreatePrBanner`/`openCreatePrModal`. The branches response carries `prsIncomplete` (true when the listPRs leg raced/failed) — the banner picker suppresses the nudge on unknown PR state rather than treating it as no-PR, and the modal optimistically marks the head branch `hasOpenPr` on create/409 so a stale cache or slow PR list can't re-nudge. The picker also excludes branches with a MERGED PR via overview's `openPRs` (squash merges leave the tip ahead-looking, so only PR state counts). Title/body drafting is `POST /api/prs/generate` (one-shot agent via `lib/pr-generate.mjs` — `detectAutoCloses`/`buildPrGenPrompt`/`parsePrGenOutput`/`runPrGen`, git context from `getBranchCommits`/`getBranchStat`/`getBranchDiff`, reuses `defaults.agent`+`autofixModel` with ephemeral `ses_*` cleanup, 120s timeout → 504, stateless, no config keys) + `✨ Generate` in `openCreatePrModal` (fills editable fields, never overwrites on head/base change). Merge failures are flagged client-side: `overview-store.js` persists them per repo:pr in `localStorage devflow:prMergeFailures` (record/get/clear, pruned when the PR leaves OPEN or after 24h) and the PR list row (`is-mergefail` + `⚠ merge failed` pill) plus a PR detail rail banner (Retry/Dismiss) surface them. Transient GitHub merge failures share `isTransientMergeError` in `scm/base.mjs` (504/Unicorn + GraphQL something-went-wrong → `ghPrMerge` one-shot auto-retry, `attemptSingleMerge` `retryable` flag, server 502).
- **Bug lifecycle** (bug-detail parity v1, no deploy gate, no new config keys): `lib/bugs/provider.mjs:BugProvider` subclasses (`GithubBugs/ForgejoBugs/DetailBugs`, `getBugSourceForRepo(repo, config)` binds repo) implement `listBugs/getBug/closeBug/reopenBug/commentBug/listComments/listRepos` (detail + old-CLI fallback probe, see below); `lib/close.mjs` `closeBugAndIssues(bugId, state, {repo, comment, deleteBranch, branch})` posts comment before close and deletes the linked branch through the repo's own SCM provider (`deleteBranch` on all 4 `scm/*` providers, 403/404/422 + protected-branch swallow to `{warning}`), `reopenBugAndIssues(bugId, {repo, comment})` for all 4 sources (scan flips finding status). Server: `POST /api/close` extended with `{comment, deleteBranch, branch, background}`, `POST /api/bugs/bulk-close` + `bulk-reopen` (max 50, sequential, per-item `{ok,alreadyClosed,warning,error,code}` + `summary`, 202 via `bulk-bug-close|bulk-bug-reopen|bug-close|bug-reopen` task types in `lib/tasks/run.mjs`), `POST /api/bugs/:id/reopen`, `GET /api/bugs/:id/comments?repo=` (cap 100, scan → `[]` + note, fail-closed host → 400 `UNKNOWN_HOST`). Dashboard: split Close (primary Resolved + dropdown Dismissed, `localStorage devflow:bugCloseState`), queue bulk-bar (`bulkSelectedBugs`, `openBulkBugModal`), lifecycle `is-closed` rail + `openBugReopenModal`, lazy `<details class="bug-timeline">` cached in `_bugCommentsCache`. Detail reopen probes `detail bugs reopen` then `detail bugs update --state open`; command-missing detection is `isUnknownCommandError()` in `lib/bugs/detail.mjs` — never match bare "not found" (real lookup miss, e.g. "Bug not found").
- **Linked issues (closes-keywords)**: every SCM provider parses closing keywords (`Closes/Fixes/Resolves #n`, case-insensitive, all 4 providers) into `PR.linkedIssueIds` at list time (markdown code spans stripped first — `` `Closes #123` `` in backticks never links/closes); the effective linked bug is `detailBugId` first, else the first closes id mapped to `gh-N`/`forgejo-N` — `prLinkedBugId`/`prLinkedIssueIds`/`closesToBugId` in `scm/base.mjs`, mirrored by `prLinkedBugIdOf`/`prLinkedIssueIdsOf`/`linkifyIssues` in the dashboard. Close flows (`attemptPrAction`, CLI `pr`/`ship`, server PR view) and the dashboard header/body-link/rail/modal/filter all resolve through it, so a bare `Closes #123` closes `gh-123`.
- **Cross-platform parity**: when adding a capability to one SCM (`lib/scm/*`) or bug-source (`lib/bugs/*`) provider, implement it for every other provider with a comparable ability — same method name and result shape on each provider class, one contract line in `scm/provider.mjs`/`bugs/provider.mjs`, callers routed through the provider seam (never hardcoded per-platform), and a test per platform. A provider that genuinely lacks the ability (e.g. scan findings have no conversation) returns the documented neutral (`[]` + note, silent skip), not a throw.
- **Background tasks**: `POST /api/merge/bulk`, `/api/prs/bulk-close`, `/api/merge`, `/api/deploy` accept `{background:true}` → `store.createTask()` + detached `node lib/tasks/run.mjs <uuid>` → `202 {taskId}`. Progress/log stream to `~/.cache/devflow/tasks/<uuid>/{job.json,log.txt}` (one writer: the child pid). `GET /api/tasks` merges owned tasks + autofix/watch adapters (read-only, no migration) + active scan heartbeats (`daemon.json` `scan` key written by `runForCategory`, pid-alive only, never killable — a daemon tick's pid is the server pid); `GET /api/tasks/:id[/log]`, `POST /api/tasks/:id/kill` (SIGTERM→SIGKILL fallback, remaining `skipped`, successes kept; scans refuse with 400), `POST /api/tasks/prune` (7-day; `devflow clean` removes terminal task dirs regardless of age). `devflow jobs --json` includes owned tasks (real type) + active scans. Dashboard floating `#taskBar` polls `/api/tasks` every 5s with `_optimisticTasks` 30s grace (same pattern as `_optimisticAutofix`); Kill shows for owned tasks only (`source==='task'`); full history at `view=tasks` (`/tasks`).

## Config

- Path: `~/.config/devflow/config.json` (`XDG_CONFIG_HOME` respected; `XDG_CACHE_HOME` for cache; Windows falls back to `%APPDATA%/devflow` / `%LOCALAPPDATA%/devflow`). Don't hardcode `~/.config`.
- Shape: `scanRoots`, `hosts` (host→`github|gitlab|bitbucket|forgejo`, `gitea` normalizes to `forgejo`), `serve {host, port, token}`, `defaults {bugs, scm, agent, autoDiscover, maxAutoDiscovered, autofixModel, autofixTimeout, merge, includeScmIssues}`, `repos { [owner/repo]: {path, bugs, scm, agent, merge, deploy, notify, scan, priorityLabels, enabled, autofixModel, autofixTimeout, includeScmIssues}}`, `scan {enabled, agent, model, verifierModel, verifierBatch, verifierEndpoint, verifierApiKeyEnv, maxFindingsPerScan, daemon, ignorePatterns, categories}`, `scan.categories[cat] {enabled, schedule, action, minConfidence, verifierModel, verifierBatch, verifierEndpoint, verifierApiKeyEnv}`, top-level `notify` + per-repo `notify`, `ui {theme}` (`light|dark|system`, default `system` — dashboard wiring same as `scan` categories). `merge` is a strategy string (`squash|merge|rebase`) or `{strategy, blockOnChangesRequested}` (gate opt-in, default off, `force` overrides); per-repo wins over `defaults.merge` — see `getMergeConfig` in `lib/config.mjs`. `includeScmIssues` (default false, per-repo wins over defaults — see `getIncludeScmIssues` in `lib/config.mjs`) also pulls orphan SCM-host issues (github/forgejo only) when `bugs != scm`; mirrors already linked from detail (`linkedIssues` + body `bug_` marker) are suppressed via `filterSupplementaryBugs` in `lib/bugs/base.mjs`.
- New config keys: surface in UI — update `dashboard/js/config.js` (`cfgDefaultsHtml` for defaults, `cfgRepoDetailHtml` for per-repo detail, plus `saveConfigGlobal` wiring) and `config.example.json`; add per-repo variant if applicable and document in this file.
- `validateConfig` is strict — check it before persisting. `ensureDefaultConfig` migrates old files (fills missing keys, normalizes `gitea`→`forgejo`).
- Tokens: `serve.token` or `DEVFLOW_TOKEN` env (env wins, must be ≥16 chars). `FORGEJO_TOKEN` / `GITEA_TOKEN` for Forgejo. Jev verifier: auto `scan.verifierModel: "jev-latest"` + `TYPESAFE_API_KEY` → `api.typesafe.ai`, or `"jev-1.13"` + `OPENCODE_API_KEY` → `opencode.ai/inference/systemone` (System One, not `opencode run`); any gateway via `scan.verifierEndpoint` + `scan.verifierApiKeyEnv` + `scan.verifierModel` (e.g. endpoint `https://openrouter.ai/api/alpha/decisions` + env `OPENROUTER_API_KEY` + model `typesafe/jev-1.13`). `jev-1.13-free` also via OpenCode via `OPENCODE_API_KEY`. Never put secrets in `config.example.json` values.

## Coding conventions

- **Modules**: ESM only (`import`/`export`, `type: module`). No CommonJS.
- **Style**: tabs for indentation (1 tab, 4-space display width), single quotes, semicolons, K&R braces. Match the surrounding file — don't reformat unrelated lines.
- **JS**: `const` by default, `let` when reassigning. Favor `async/await` over `.then()`. Use `??` for defaults, `?.` liberally.
- **No build**: don't add bundlers, transpilers, or compiled output. Keep it `node ./bin/devflow`.
- **Files**: break anything over ~300 lines into files by concern. `lib/server.mjs` is already large — add new API routes there but extract helpers to `lib/*.mjs` when they grow.
- **Dashboard CSS**: no inline styles — zero `style=""` and no `el.style.*` / `cssText` in `dashboard/index.html` (except dynamic ANSI colors in `ansiToHtml`, which need runtime `style=""`); style via classes only. Files live in `dashboard/styles/` (`fonts.css` first — self-hosted `@font-face` for Space Grotesk + JetBrains Mono, woff2 in `dashboard/fonts/`, no CDN — then `tokens.css`, `base.css`, `layout.css`, `components/` (one file per concern: `buttons.css`, `buttons-cta.css`, `buttons-secondary.css`, `buttons-danger.css`, `forms.css`, `selects.css`, `switches.css`, `badges.css`, `cards.css`, `modals.css`, `feedback.css`, `taskbar.css`, `diagnostics.css`, `diff.css`, `splits.css`, `banners.css`, `misc.css`), `utilities.css` loaded last, `views/{queue,pr,repo,bug,config}.css`), linked in that order in `<head>`. `tokens.css` holds all literals in two layers (raw hex vars, then semantic aliases referencing raw only) — component/view files use semantic vars, never raw hexes. BEM-ish naming: static variants use `--modifier`, JS-toggled state uses `is-*`. Served by a guarded `GET /styles/*` handler in `lib/server.mjs` (css-only, traversal-checked, same auth gate as html routes); `GET /fonts/*` serves woff2 only (traversal-checked, immutable cache). Format with `npm run format` (`prettier --write "dashboard/styles/**/*.css"`, tabs, 1 tab = 4-space width per `.prettierrc` + `.editorconfig`); check with `npm run format:check`.
- **Dashboard JS**: no inline script in `dashboard/index.html` except the sync FOUC-prevent theme guard in `<head>` — everything else lives in `dashboard/js/` ESM (`app.js` entry via `<script type="module" src="/js/app.js">`, one module per concern). Shared mutable state lives only in `js/state.js` (`S` object + `$app`; modules read/write `S.*`, never bare globals). No `onclick=""` attributes touching globals — use delegated listeners (see `data-nav` in `app.js`); pure-DOM one-liners are fine. Served by a guarded `GET /js/*` handler in `lib/server.mjs` (.js-only, traversal-checked, same auth gate as styles/fonts). Format with `npm run format` (same prettier tabs config as CSS); check with `npm run format:check`.
- **Reuse**: before writing a new helper, search `lib/` and `lib/cmd/` for an existing one (`lib/discover.mjs` for URL parsing, `lib/priority.mjs` for bug sorting, `lib/agent/` for invocation, `lib/config.mjs` for path helpers). Don't duplicate `parseRemote`/`getScmForHost`/`getScanConfig`.
- **Shell-outs**: `node:child_process execFile` with `timeout`, never `exec` with a shell string. Sanitize inputs that become args.
- **Atomic writes**: use `atomicWriteJson` pattern (`tmp` + `renameSync`) for state files; don't `writeFileSync` directly to `state.json`/`overview.json`/`findings.json`.
- **Errors**: throw `Error` with a human message; CLI `catch` in `bin/devflow` prints `e.message` + `e.stderr`.
- **Comments**: only add comments when completely necessary to explain non-obvious logic. Don't add comment blocks for every GH issue, fix, or change — git history covers that.
- **Bug fixes**: NEVER remove a feature, button, or UI element just to make a bug disappear. Fix the root cause (layout, overflow, state, etc.) — removing the element only hides the problem and is not an acceptable fix.

## Security & secrets

- Never hardcode tokens/keys in source. Flag already-committed secrets and suggest rotation.
- `Math.random()` is not for tokens/nonces — use `crypto.randomBytes`/`randomUUID`.
- Dashboard auth: `GET /api/health` is open; everything else needs `Authorization: Bearer <token>` or `devflow_token` cookie when a token is set. Loopback without `X-Forwarded-*` bypasses so local CLI still works — don't weaken that check.
- Validate `notify`/`deploy` configs (command vs exec vs webhook) — prefer `exec` over `command` to avoid shell injection; see `SECURITY.md`.

## Testing

```sh
npm test                          # node --test test/*.test.mjs — unquoted glob in package.json, 202 tests (npm's shell expands it; quoted dies on node 20, bare `node --test test/` breaks on node 25)
node --test test/state.test.mjs   # single suite
```

- Suite files are `test/*.test.mjs` using `node:test` (`describe`/`it` + `assert`).
- Add a regression test with any bug fix. Keep suites focused: `discover*.test.mjs` for URL/host logic, `auth.test.mjs` for token bypass, `priority.test.mjs` for queue sort, `scan` store tests for fingerprint dedup.
- Run the relevant suite before claiming done; run `npm test` before a PR.

## Git & docs

- Don't commit/push/PR unless asked. Delegate prose (commit messages, PR bodies) to the `@git` subagent — it already loads `WRITING_STYLE.md` + `example_pr.txt`; review before publishing.
- Keep commit messages lowercase, casual per `WRITING_STYLE.md` (e.g. `fix: dont wipe defaults when saving from scanning tabs`).
- PR body structure per `example_pr.txt`: headline summary with test stats, grouped changes, testing/docs, cross-linked issue numbers.
- Design notes go in `docs/brainstorms/` — read `code-health` and `state race` notes before touching `lib/state.mjs` or `lib/scan/`.

## Keeping this file updated

Any change to how the project works, is built, or should be built must be documented here — new commands, config keys, auth behavior, scan categories, file locations, or anything a fresh agent would need. Only distill a bug fix here if it reveals a standing convention — otherwise it belongs in `FIXES.md` in the repo root, not here. One-time fix write-ups go to `FIXES.md`; standing rules go here.
