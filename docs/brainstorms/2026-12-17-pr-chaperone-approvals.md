# pr chaperone, path-scoped approvals, and a /ship any agent can call

**Date:** 2026-12-17
**Status:** idea. nothing agreed, nothing built.
**Scope:** the part of the loop after "done", for every agent preset and all four forges.

Came out of a TikTok transcript about Claude Code's `/ship`, `/steward` and
`approvals.yml`. The numbers and file paths below come from checking this
checkout, not from the video.

## The actual problem

Writing code got fast, so the waiting moved to the PR. The transcript lists
five things that keep one from merging: review findings, a failing check, a
conflict with main, comments to answer, and a missing approval. They pile up
because somebody still has to watch each one.

Grom's loop is `bugs → fix → PR → merge → deploy → close` and it owns that
whole surface. What it doesn't own is the continuous part. Post-PR automation
here is one-shot: `POST /api/autofix-conflict` and `/api/autofix-checks` each
fire one agent run, the watcher only notifies on CI transitions, and
`maybeAutoMergeByRisk` merges when green. Nobody works a PR until it's clean.

Two earlier notes saw this coming and deferred it. `2026-10-28-autofix-monitor.md`
put "re-running a failed autofix automatically" out of scope.
`2026-12-14-autonomy-profiles.md` listed "autofix retry-with-context" and
"approval inbox" as non-goals. This is those two things, plus a `/ship` that
isn't tied to one agent.

## What grom already has

| Transcript | Grom |
|---|---|
| `/ship` commits, pushes, opens the PR | dashboard-only: `POST /api/prs/create`, `POST /api/repos/:repo/push`, `lib/git/branches.mjs`, `POST /api/prs/generate` for title/body |
| "the watch" | `lib/watch.mjs#runWatchLoop` — notify-only, see below |
| fix failing checks | `POST /api/autofix-checks` → `prepareChecksAutofixInput` → `startChecksAutofix` |
| fix conflicts by merging base | `POST /api/autofix-conflict` → `lib/autofix/md-resolve.mjs`, `lib/git/stale-base.mjs` guarding reverts |
| merge when green | provider-aware auto-merge (`mergePR` auto passthrough, `disableAutoMerge`) |
| answer comments | `commentOnPr` + `POST /api/prs/:repo/:n/comments` (compose only) |
| observe mode / you still merge | `defaults.autonomy` `observe|assist|autopilot`, `autoMergeRisk` as the risk filter |
| "starts within 9 seconds of opening" | `kickDeploySweep`, 30s throttle, fire-and-forget from `/api/overview` + `/api/tasks` |
| "session must stay open, 7-day limit" | detached task runner in `lib/tasks/`; none of those limits |

Grom goes further than Claude on merge: `assist` merges + closes + cleans,
`autopilot` also deploys. Claude never merges. So the autonomy chain already
answers "who decides" at the repo level — it just isn't path-scoped and has no
separation of duties.

One decision from `2026-10-27-watch-ship-autofix.md` I want to keep: no
always-on polling. Watchers have a lifetime, spawned when a PR appears, dead
when done. Claude's cloud watch on every PR is the expensive part of their
design and doesn't fit bursts-then-away work. Their docs say "set a spend
limit"; ours already has `autofixTimeout`, `maxNotifications` and bounded
watcher lifetimes.

## What I'd steal

### 1. a CLI `/ship`

Claude's `/ship` commits, pushes and opens the PR with no confirmation, just
"escape to cancel". Grom has no CLI path for that. `grom pr` only does
`close|reopen|review|comment` (`lib/cmd/pr.mjs:51`); PR creation is
dashboard-only, and the commit/push/open sequence lives inside the autofix
agent prompt (`lib/autofix.mjs:1228-1229`).

For "works with all coding agents" this is the most portable surface in the
whole transcript. Any of the six presets (`opencode`, `claude`, `codex`,
`aider`, `gemini`, `cursor`) can shell out to `grom pr create`. A dashboard
button is useless to codex. Reuse `assertBranchUsable` and
`assertPushableBranch` so an unpushed head gets the same 400
`BRANCH_NOT_FOUND` push hint as the API, keep `--dry-run`/`--yes`, and put the
cancel line in the CLI output where every agent can see it. Also the natural
home for the conventions file in idea 3.

### 2. turn the watcher into a chaperone

`lib/watch.mjs` is the honest gap. `pollOnce` (`:55`) hardcodes
`gh pr view --json state,statusCheckRollup` with `deriveCi` from the github
shim; `runWatchLoop` (`:84`) is a 30s loop, 60m timeout, 4-notification flap
guard, 10 straight `gh` failures, notifying on `pass → fail` style
transitions and exiting on MERGED/CLOSED. GitHub-only and CI-only, while the
rest of PR lifecycle went provider-aware through `resolveScmForRepo`.

Grow it instead of adding a parallel daemon:

- Take `pollOnce` through the provider seam (`provider.getPR`) so the five
  blockers read off the normalized view on all four forges.
- Classify blockers into findings, failing checks, conflict, unanswered
  comments, missing approval. Route the first four to existing seams:
  `startChecksAutofix`, `startConflictAutofix`, `commentOnPr`, and a new agent
  run for findings and comments via `getAgentConfig` →
  `withEphemeralSession` → `buildAgentInvocation` (`lib/agent/index.mjs`).
  That chain is why this works with every agent: grom builds the invocation
  from the repo's configured preset, no Claude-specific flags.
- Keep the lifetime. Bounded watchers spawned when a PR appears.
- `kickChaperoneSweep` next to `kickDeploySweep` (`lib/server.mjs:63-73`),
  same singleflight + 30s throttle, driven by the `/api/overview` and
  `/api/tasks` polls. The precedent for per-repo reconcile is
  `reconcileRepoScans` (`lib/overview.mjs:103`) and
  `releaseAgentClaimsOnPrLink` (`lib/issues/pr-link.mjs:65`).
- Cap rounds at 3, stored in the task payload. Their PR went through more
  than 50 review/fix rounds overnight; our `claimAutofixRecord` dedupe,
  `alreadyRunning`, `start-timeout` reaping and `autofixTimeout` already
  contain that. Reuse, don't invent.
- A `needs-human` outcome with a reason string, stopping the rounds and
  surfacing in the PR rail/taskbar. Their PR 40 died on a fork with no
  runners; the chaperone explained and handed the decision back. That's the
  behavior I want, and it belongs in the job flow, not in persistent
  notifications (see corrections below).

Explicit `POST /api/chaperone` + `POST /api/chaperone/stop`, or CLI
`grom chaperone <repo> <pr>`. Don't call it `ship`: `grom ship` is already
`greenGate → ghPrMerge → closeBugAndIssues → runDeploy →
cleanupWorktreeAfterShip` (`lib/cmd/ship.mjs`). Reusing that name would break
the CLI and the skill docs.

One wiring detail: `'watch'` is in `TASK_TYPES` but `lib/tasks/run.mjs` has
no `watch` case (`run.mjs:384-393`). Watch jobs are read-only file adapters
via `adaptWatchJob` (`lib/tasks/store.mjs:157`), and nothing calls
`createTask('watch')`. So a chaperone owned task means adding a real dispatch
case. Extending the detached watcher's job-file pattern is cheaper though —
`spawnWatcher` (`lib/autofix.mjs:201`) already hands off from `runMonitor`, so
a newly-opened PR arrives there with no new wiring.

### 3. a checked-in conventions file

Claude's "short skill file in the repo" says things like leave human
reviewers' comments to the author, and this one test is flaky so rerun it once
first. Cheapest idea here, and the most portable, because grom feeds the file
into the prompt rather than relying on each agent's own skill loader.

`buildAutofixContext` (`lib/autofix/context.mjs:60`) already reads `AGENTS.md`
out of the checkout to derive `testCmd` and an excerpt. `lib/templates.mjs`
is the user-level precedent; a `.grom/ship.md` (or a `## grom ship` section of
`AGENTS.md`) read from `repos[repo].path` is a small step from both. Guard it
with the `path.relative` check from `readSourceContext`
(`lib/scan/verifier.mjs:93-108`) and cap it.

The flaky-test rule should be structured, not prose: `chaperone.flakyChecks`
→ rerun once before spawning an agent. Prose rules that need an LLM to notice
a config claim are where loops come from.

### 4. path-scoped approvals

Their `approvals.yml` is CODEOWNERS plus an agent as one approver: rules by
path, action `approve only|comment|block`, seats required, an override that
loosens, strictest match wins, every changed file covered, rules can't look
at CI (CI stays a separate required check), the author counts as a seat, and
0 seats plus auto-merge means nobody touches it.

Port it as a deterministic `evaluateApprovals()` next to `reviewGateBlocked`
(`lib/scm/base.mjs:198`), which today is one line: block if
`reviewDecision === 'CHANGES_REQUESTED'` and the opt-in flag is set. Called
from `greenGate` (`lib/cmd/gate.mjs:27`) and `attemptSingleMerge` plus
`maybeAutoMergeByRisk` (`lib/tasks/handlers/merge.mjs:135`, `:302`). Pure
helper, same shape as `lib/scan/risk.mjs` — no LLM, no tokens, no loop risk.

Specifics:

- `.grom/approvals.json`, not YAML. `package.json` has no YAML parser (only
  `@twinkleplop/*` plus playwright/prettier/sharp), and adding one for a
  config file is the wrong trade. Read it from the default branch of the
  checkout so the team shares it.
- The approve *write* side already exists on all four forges: `reviewPR` is
  on the `ScmProvider` contract (`lib/scm/provider.mjs:146`) with
  `event:'APPROVE'`, down to `bkt pr approve` and forgejo's
  `POST /pulls/:n/reviews`; `POST /api/prs/:.../review` accepts all three
  events through `attemptPrAction({action:'review'})`. Only the read side is
  missing.
- Make separation of duties structural. Two agents from one model aren't two
  independent people, and the transcript says so. In grom the fixing run's
  session/task id should never reach `provider.reviewPR --approve`; the
  approver is a separate one-shot run under a distinct session id, with no
  branch write access. The deterministic rules answer "can it approve", so
  the agent only supplies review judgment. That's testable, which a prompt
  instruction isn't.
- Shadow mode (don't call it `observe`, that already means "never auto-merge"
  in the autonomy chain): record what it would have decided, surface it in the
  PR rail, approve nothing. Matches `--dry-run` conventions elsewhere.
- Keep CI out of the rules. `greenGate` owns that already.
- The 0-seat hazard is worse here: `autoMergeRisk: high` plus
  `autonomy: assist` really does merge untouched. A `minSeats: 1` floor that
  takes a deliberate override, and a warning in the config UI.

Two prerequisites, both parity work:

- No `listReviews`, no review threads, no resolve-thread anywhere.
  `reviewDecision` is a scalar that's hardcoded `null` on forgejo
  (`lib/scm/forgejo.mjs:64`) and absent on bitbucket; github asks for it in
  `ghPrView` and gitlab passes `raw.reviewDecision ?? null`.
  `GET /api/prs/:.../comments` (`lib/server.mjs:1758-1803`) is
  `provider.listComments` only, capped at 100, no reviews. Seat counting
  needs a new contract method on all four, with bitbucket returning the
  documented neutral rather than throwing.
- Changed files and diff are partial. `fetchPrFilesGithub` (`gh --json
  files`, cap 20) and `fetchPrFilesForgejo` via `tea` live in
  `lib/scan/daemon.mjs:166-197` and are used only by the scan PR-overlap
  guard; no gitlab/bitbucket, not on `ScmProvider`.
  `GET /api/prs/:.../diff` hardcodes `ghPrDiff` (`lib/server.mjs:1607`), and
  `provider.diffPR` exists only on github/forgejo. Local alternatives exist
  (`git diff --name-only <ref>...<head>` in `lib/git/branches.mjs:272`,
  `getChangedFiles` in `lib/scan/diff.mjs:45`) but need a checkout. So a
  forge-agnostic chaperone that reads findings needs three parity fixes, not
  one.

New config keys for the chaperone (`defaults.chaperone` / `repos[repo].chaperone`:
`enabled`, `agent`, `model`, `maxRounds`, `on`, default off) have to show up
in `dashboard/js/config.js`, `config.example.json` and AGENTS.md per the
standing rule.

## Things I got wrong checking the code

- I assumed `reportActionRequiredFromText` would cover "CI setup is broken,
  not code". It doesn't. `classifyFailure` (`lib/notifications/classify.mjs:157`)
  only returns `model_unavailable` and `provider_auth`; `TRANSIENT_RE` (`:134`)
  deliberately sends rate limits, timeouts, network, merge conflicts, test
  failures and checks failures to `null` — recoverable job failures stay in
  the taskbar/job flow. Hence `needs-human` on the task instead.
- `watch` looked like a task-runner type from `TASK_TYPES`. It isn't; see
  above.
- Changed files aren't entirely absent, just scan-side and only on two
  forges. The parity hole is wider than the changed-file list alone.
- The approve write side is done. I nearly proposed building it.

## What I'd skip

- The GitHub-check-shaped approval doesn't port. Grom's gate has to live
  locally plus `reviewPR --approve` on providers that support it;
  `AUTO_MERGE_UNSUPPORTED` is the right neutral shape for bitbucket.
- Keep the approver out of MCP. `review_pr` is deliberately COMMENT-only
  (`lib/mcp/registry.mjs:94-98`, "no approve/request-changes in v1") and the
  safe-write stance excludes merge/deploy/push; `close_pr` hard-passes
  `deleteBranch:false`. `test/mcp-registry.test.mjs:24` asserts that.
- Don't claim parity on "Claude can't force push". `lib/autofix/md-resolve.mjs`
  does `push --force-with-lease` in the stale-base repair path. It's guarded
  and deliberate, but it's still a force push.
- A continuous cloud watch on every open PR across every tracked repo is a
  lot of agent runs. Opt-in per repo, bounded lifetimes, `maxRounds`, and
  `autofixTimeout` are the spend limit grom already has. No token accounting
  needed.

## Order of work

1. CLI create path (`grom pr create`, unpushed-head guard, `--yes`/`--dry-run`).
   Cheap, agent-agnostic, closes a real gap.
2. Make `pollOnce` provider-aware; plus `listReviews` and changed-files as the
   parity groundwork.
3. Conventions file fed into the existing conflict/checks prompts.
4. Chaperone loop with round cap, `needs-human` outcome and `kickChaperoneSweep`.
5. Path-scoped approvals last: `evaluateApprovals()`, separate approver
   session, `.grom/approvals.json`, shadow mode.

## Verification

The test budget is at 15857/15860 — three lines of headroom, checked by
`scripts/check-test-budget.mjs` via `pretest`. So: one parameterized contract
suite across the four forges for `listReviews`/changed-files parity, pure
helper tests for rule evaluation and round capping, no one-file-per-platform,
no regression test per fix. Anything else needs a `test/BUDGET.json` bump with
a rationale and reviewer sign-off. Collapse into tables first.

## Out of scope

Multi-user sync, approval inbox, token/spend accounting, resolving review
threads, a cloud agent that starts on its own, and anything that makes the
watcher always-on.

## Prior art

- `2026-10-27-watch-ship-autofix.md` — no always-on polling, bounded watchers
- `2026-10-28-autofix-monitor.md` — monitor handoff to `spawnWatcher`
- `2026-11-08-task-queue-background.md` — owned background task shape
- `2026-12-14-autonomy-profiles.md` — chain ceiling, deferred approval inbox
