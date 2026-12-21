# grom

grom — everything passes through: bugs → fix → PR → merge → deploy → close

```
grom (n.)
1. a young rider learning the break.
2. short for grommet: the eyelet everything passes through.
```

one place for bugs → fix → pr → merge → deploy → close. i was tired of checking five places to answer "what needs attention?" so i put it in one tool. it joins a bug source and a code host, matches those repos to your local checkouts, and figures out what's next.

## why

pick your bug source (`detail`, `github`, `gitlab`, `forgejo`, `grom`, or `monday` boards) and your host (`github`, `gitlab`, `bitbucket`, `forgejo`) per repo. grom joins them with your local checkouts and deploy and tells you the queue. most days i just run `grom next` and it tells me what to do. defaults are `bugs=github` + `scm=github` so a fresh clone works with just `gh`.

| bug source | scm | how it finds bugs | pr/mr | link convention |
|---|---|---|---|---|
| `detail` | `github` | `detail bugs list` | `gh pr` | `bug_xxx` in pr body + `Closes #123` |
| `github` | `github` | `gh issue list` (mapped to bugs, priority via labels) | `gh pr` | `gh-123` in branch/pr body |
| `gitlab` | `gitlab` | `glab issue list` (mapped to bugs, priority via labels) | `glab mr` | `gl-123` in branch/pr body |
| `github` | `gitlab` | `glab issue list` (mapped to bugs, priority via labels) | `glab mr` | same, host inferred from remote |
| `github` | `bitbucket` | `gh` issues | `bkt pr` | same |
| `forgejo` | `forgejo` | forgejo `/api/v1/repos/:owner/:repo/issues` (via `FORGEJO_TOKEN`) | forgejo `POST /pulls/:n/merge` | `forgejo-123` |

per-repo overrides in `~/.config/grom/config.json` (see `config.example.json`) let you mix — e.g. `defaults.bugs=github` globally, one `repos["myco/jira-repo"].bugs=detail` for the detail repo.

the AI CLI autofix runs is also yours to pick: `defaults.agent` (or `repos[repo].agent`) accepts a preset name (`opencode`, `claude`, `codex`, `aider`, `gemini`, `cursor`), a bare command, or a full `{command, args, cwd}` object. args is a template with `{prompt}`, `{title}`, `{worktree}`, `{bugId}`, `{repo}`, `{issueId}`, `{model}` placeholders. the dashboard config page autofills the fields from a preset so you can edit them. `scan.model` (global or per-repo `repos[repo].scan.model`) expands as `{model}` — preset scan agents auto-append `--model {model}`, custom agents need `{model}` in `args` to use it.

PR and issue drafts can take extra instructions for formatting and project conventions on top of the built-in prompt: a global `~/.config/grom/instructions/{pr,issues}.md` (editable in Config → Automation → Templates) plus repo-local `.grom/instructions/{pr,issues}.md` checked into the checkout. They override the style rules but never the JSON output contract, and `AGENTS.md` / `CLAUDE.md` / `.grom/ship.md` conventions are still included automatically. The body headings stay in the separate template files.

want to skip an agent CLI for text work? on macOS 26+ with Apple Intelligence turned on, set `defaults.prGenerateModel`, `defaults.issueGenerateModel`, an `approverModel`, `scan.model`, or `scan.verifierModel` (global or per-repo) to `apple-fm` (aliases: `apple`, `apple-local`) and grom answers through Apple's on-device Foundation Model — no agent, no network — using a Swift helper compiled once into `~/.cache/grom/bin`. autofix and the chaperone still need your own agent because they edit files and run commands. `grom doctor` tells you whether the model is usable and why not (macOS version, Apple Intelligence off, model not ready, missing swiftc).

## deploy

deploy is per-repo in `repos["owner/repo"].deploy` — four types:

- `ssh-pull` — `ssh host "git -C dir pull --ff-only && post"` — live check is `ssh host "git -C dir rev-parse --short HEAD"` on the deployed host
- `docker` — `ssh host "cd dir && docker compose pull && docker compose up -d"` — same `git rev-parse` live check
- `script` — `bash -c cmd` locally (your `npm run deploy` case) — live check is `statusProbeGit: true` (`git rev-parse --short HEAD` in the repo's checkout, no command to write) or a custom `statusProbe` shell command that prints the deployed sha (also run in the checkout); with neither, `live` in the dashboard falls back to `lastRun.ok` from the last successful `grom deploy` so a script deploy still flips `1 live` after you run it
- `none` or no `deploy` block — shows as `unknown` / `none` in the dashboard

the deploy command itself is only shown in the deploy modal (not in the PR/bug rails). A merged PR's rail compares what's live against that PR's merge commit: `live` (green) only when the probe says your commit is the one running, `merged as <sha>` + a neutral `deployed` badge when something else is, and nothing at all before the merge (what's live has nothing to do with an unmerged branch). The repo card shows `main <sha> · up to date` when main's head is the live commit.

## commands

```
grom status [--json] [--no-deploy-probe]
grom bug list [--repo <owner/repo>] [--where <src>] [--json]                          # bugs is alias
grom bug show <id> [--repo <owner/repo>] [--where <src>] [--json]
grom bug create <repo> --title "..." [--body "..."] [--label <l>] [--where <src>] [--also-create-on-tracker] [--json] [--dry-run]
grom bug update <repo> <id> [--title "..."] [--body "..."] [--label <l>] [--where <src>] [--json]
grom bug comment <id> --body "msg" [--repo <owner/repo>] [--where <src>] [--json] [--dry-run]
grom bug comments <id> [--repo <owner/repo>] [--where <src>] [--json]
grom bug close <id> [--repo <owner/repo>] [--where <src>] [--state resolved|dismissed] [-m "reason"] [--delete-branch [<branch>]] [--json] [--dry-run] [--yes]
grom bug reopen <id> [--repo <owner/repo>] [--where <src>] [-m "reason"] [--json] [--dry-run] [--yes]
grom bug bulk-close <id...> --repo <owner/repo> [--where <src>] [--state resolved|dismissed] [-m "reason"] [--delete-branch [<branch>]] [--json] [--dry-run] [--yes]
grom bug bulk-reopen <id...> --repo <owner/repo> [--where <src>] [-m "reason"] [--json] [--dry-run] [--yes]
grom bug promote <repo> <id> [--close-local] [--json] [--dry-run]                 # grom local → tracker
grom issue list|create|show ... [--where grom]                                     # alias for bug --where grom
grom next [--json]
grom worktree <bug_id> [--json] [--dry-run]
grom merge <repo> <pr[,pr2...]> [--yes] [--dry-run] [--strategy squash|merge|rebase] [--force] [--delete-branch] [--deploy]
grom deploy [<repo>] [--yes] [--dry-run] [--env staging] [--env production] [--pending]
grom close <bug_id> [--yes] [--dry-run] [--state resolved|dismissed]               # alias for bug close
grom watch <repo> <pr> [--foreground] [--timeout 60m]
grom jobs [--json]
grom logs <id> [--tail] [--json]
grom autofix <bug_id> [--autonomy observe|assist|autopilot] [--dry-run] [--json]
grom autofix --next [N] [--repo <owner/repo>] [--autonomy <p>] [--concurrency 1-5] [--dry-run] [--json]
grom ship <repo> <pr> [--yes] [--dry-run] [--force] [--deploy] [--env staging] [--strategy squash|merge|rebase] [--delete-branch]
grom clean [--yes] [--dry-run] [--force]
grom repos [--json]
grom serve [--port 4747] [--host 127.0.0.1] [restart|stop|status]
grom doctor [--json]
grom init [--force] [--json]
grom scan [--repo <owner/repo>] [--category <name>] [--dry-run] [--full] [--json]
grom scan promote <id> [--repo <owner/repo>] [--to <provider>]
grom scan dismiss <id> [--repo <owner/repo>] [--reason <r>]
grom scan history --repo <owner/repo> [--json]
```

`ship` is the happy path — green gate, merge, close detail + linked issues, deploy hint, clean the worktree. add `--deploy` if you actually want it to deploy.

## autonomy

`defaults.autonomy` (or per-repo `repos[repo].autonomy`) decides how far an autofixed PR goes on its own:

- `observe` — never auto-merge (explicit hold)
- `assist` (default) — auto-merge when green and within `merge.autoMergeRisk`, close the bug, clean the worktree
- `autopilot` — same, plus coalesce merges into one batch deploy when the repo is quiet (each deploy target opts in with `"auto": true`; `grom deploy --pending` flushes manually)

per-issue override lives on the autofix job (`--autonomy` / queue row Fix menu). `grom autofix --next [N]` drains the queue (filters respected, 2 per repo at a time, `--concurrency` overrides). a bulk merge can deploy once when the whole batch finishes — checkbox in the bulk merge modal, or `grom merge <repo> <prs> --deploy`; each merged repo deploys once, to its configured environments.

`serve` binds `127.0.0.1:4747` by default; `--host`/`--port` flags win, then `GROM_HOST`/`GROM_PORT` env, then `serve.host`/`serve.port` in config. `restart|stop|status` manage the background server (pidfile + log under `~/.cache/grom/`).

## installing

```sh
npm link
# or: npm install -g grom  (once published)
```

needs node >=20, plus `gh` on your path. `detail` only if you use `defaults.bugs = detail` or per-repo `bugs: detail`. `glab` for gitlab repos, [`bkt`](https://github.com/avivsinai/bitbucket-cli) for bitbucket (`brew install bitbucket-cli`). quick start:

```sh
grom init              # writes ~/.config/grom/config.json from config.example.json
# edit scanRoots/repos if needed, then:
grom repos --json
grom status
```

config lives at `~/.config/grom/config.json` (`XDG_CONFIG_HOME` respected; cache at `~/.cache/grom` / `XDG_CACHE_HOME` — on Windows falls back to `%APPDATA%/grom` / `%LOCALAPPDATA%/grom`). `scanRoots` + `defaults.autoDiscover`/`maxAutoDiscovered` controls whether local checkouts are auto-tracked or only `repos` keys are. priority for github/forgejo issues comes from labels via `repos["owner/repo"].priorityLabels` (e.g. `{"p0":"P1"}`) — built-ins map `p0/critical/high/priority:high→P1, p1/medium/priority:medium→P2, p2/low/priority:low→P3` (per-repo `priorityLabels` replaces the whole map). local grom issues default to `priority: auto`, inferred from title/body wording (crash/security → P1, errors/regressions → P2, typo/docs → P3, P2 fallback) unless labels say otherwise. `hosts` maps a git host to `github|gitlab|bitbucket|forgejo` (`gitea` alias → `forgejo`).

self-host hardening: `serve.token` or `GROM_TOKEN` env (≥16 chars, env wins, `openssl rand -hex 32`) enables bearer + cookie auth; loopback without proxy headers bypasses so local `grom` still works. `FORGEJO_TOKEN` / `GITEA_TOKEN` for forgejo hosts. scan verifier: Jev is System One — auto `TYPESAFE_API_KEY` → `api.typesafe.ai` (`jev-latest`) or `OPENCODE_API_KEY` → `opencode.ai/inference/systemone` (`jev-1.13` / `jev-1.13-free`), any gateway via `scan.verifierEndpoint` + `scan.verifierApiKeyEnv` + `scan.verifierModel` (e.g. OpenRouter `typesafe/jev-1.13`). see `SECURITY.md` and `config.example.json`.

## building

no build. plain esm.

## tests

```sh
npm test
```

runs `node --test test/*.test.mjs` — 641 tests in 141 suites at last count. the glob stays unquoted in `package.json` on purpose: npm's shell expands it to the suite files, while node 20 can't expand globs itself (that landed in node 21), so `node --test "test/*.test.mjs"` dies with `Could not find` there. bare `node --test test/` blows up on node 25.

## docs

design notes live in `docs/brainstorms/` — the code health split and state race fix are the ones that matter if you're touching `lib/state.mjs` or `bin/grom`.
