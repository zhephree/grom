# devflow

one place for bugs → fix → pr → merge → deploy → close. i was tired of checking five places to answer "what needs attention?" so i put it in one tool. it joins a bug source and a code host, matches those repos to your local checkouts, and figures out what's next.

## why

pick your bug source (`detail`, `github`, or `forgejo` issues) and your host (`github`, `gitlab`, `bitbucket`, `forgejo`) per repo. devflow joins them with your local checkouts and deploy and tells you the queue. most days i just run `devflow next` and it tells me what to do. defaults are `bugs=github` + `scm=github` so a fresh clone works with just `gh`.

| bug source | scm | how it finds bugs | pr/mr | link convention |
|---|---|---|---|---|
| `detail` | `github` | `detail bugs list` | `gh pr` | `bug_xxx` in pr body + `Closes #123` |
| `github` | `github` | `gh issue list` (mapped to bugs, priority via labels) | `gh pr` | `gh-123` in branch/pr body |
| `github` | `gitlab` | `gh` or `glab` issues | `glab mr` | same, host inferred from remote |
| `github` | `bitbucket` | `gh`/`bb` issues | `bb pr` | same |
| `forgejo` | `forgejo` | forgejo `/api/v1/repos/:owner/:repo/issues` (via `FORGEJO_TOKEN`) | forgejo `POST /pulls/:n/merge` | `forgejo-123` |

per-repo overrides in `~/.config/devflow/config.json` (see `config.example.json`) let you mix — e.g. `defaults.bugs=github` globally, one `repos["myco/jira-repo"].bugs=detail` for the detail repo.

the AI CLI autofix runs is also yours to pick: `defaults.agent` (or `repos[repo].agent`) accepts a preset name (`opencode`, `claude`, `codex`, `aider`, `gemini`, `cursor`), a bare command, or a full `{command, args, cwd}` object. args is a template with `{prompt}`, `{title}`, `{worktree}`, `{bugId}`, `{repo}`, `{issueId}`, `{model}` placeholders. the dashboard config page autofills the fields from a preset so you can edit them. `scan.model` (global or per-repo `repos[repo].scan.model`) expands as `{model}` — preset scan agents auto-append `--model {model}`, custom agents need `{model}` in `args` to use it.

## deploy

deploy is per-repo in `repos["owner/repo"].deploy` — four types:

- `ssh-pull` — `ssh host "git -C dir pull --ff-only && post"` — live check is `ssh host "git -C dir rev-parse --short HEAD"` on the deployed host
- `docker` — `ssh host "cd dir && docker compose pull && docker compose up -d"` — same `git rev-parse` live check
- `script` — `bash -c cmd` locally (your `npm run deploy` case) — live check is `statusProbe` if you set it (`bash -c statusProbe` should print the deployed sha), otherwise `live` in the dashboard falls back to `lastRun.ok` from the last successful `devflow deploy` so a script deploy still flips `1 live` after you run it
- `none` or no `deploy` block — shows as `unknown` / `none` in the dashboard

the deploy command itself is only shown in the deploy modal (not in the PR/bug rails) — the rails just show `unknown — last run` or the sha + `✓` when the probe (or `lastRun`) says live.

## commands

```
devflow status [--json] [--no-deploy-probe]
devflow bugs [--repo <owner/repo>] [--json]
devflow next [--json]
devflow worktree <bug_id> [--json] [--dry-run]
devflow merge <repo> <pr[,pr2...]> [--yes] [--dry-run] [--strategy squash|merge|rebase] [--force] [--delete-branch]
devflow deploy <repo> [--yes] [--dry-run]
devflow close <bug_id> [--yes] [--dry-run] [--state resolved|dismissed]
devflow watch <repo> <pr> [--foreground] [--timeout 60m]
devflow jobs [--json]
devflow jobs kill <id> [--json]
devflow logs <id> [--tail] [--json]
devflow autofix <bug_id> [--dry-run] [--json]
devflow autofix kill <bug_id> [--json]
devflow ship <repo> <pr> [--yes] [--dry-run] [--force] [--deploy] [--strategy squash|merge|rebase] [--delete-branch]
devflow clean [--yes] [--dry-run] [--force]
devflow repos [--json]
devflow serve [--port 4747] [--host 127.0.0.1] [restart|stop|status]
devflow doctor [--json]
devflow init [--force] [--json]
devflow scan [--repo <owner/repo>] [--category <name>] [--dry-run] [--full] [--json]
devflow scan promote <id> [--repo <owner/repo>] [--to <provider>]
devflow scan dismiss <id> [--repo <owner/repo>] [--reason <r>]
devflow scan history --repo <owner/repo> [--json]
```

`ship` is the happy path — green gate, merge, close detail + linked issues, deploy hint, clean the worktree. add `--deploy` if you actually want it to deploy.

`serve` binds `127.0.0.1:4747` by default; `--host`/`--port` flags win, then `DEVFLOW_HOST`/`DEVFLOW_PORT` env, then `serve.host`/`serve.port` in config. `restart|stop|status` manage the background server (pidfile + log under `~/.cache/devflow/`).

## installing

```sh
npm link
# or: npm install -g devflow  (once published)
```

needs node >=20, plus `gh` on your path. `detail` only if you use `defaults.bugs = detail` or per-repo `bugs: detail`. `glab` for gitlab repos, `bb` for bitbucket. quick start:

```sh
devflow init              # writes ~/.config/devflow/config.json from config.example.json
# edit scanRoots/repos if needed, then:
devflow repos --json
devflow status
```

config lives at `~/.config/devflow/config.json` (`XDG_CONFIG_HOME` respected; cache at `~/.cache/devflow` / `XDG_CACHE_HOME` — on Windows falls back to `%APPDATA%/devflow` / `%LOCALAPPDATA%/devflow`). `scanRoots` + `defaults.autoDiscover`/`maxAutoDiscovered` controls whether local checkouts are auto-tracked or only `repos` keys are. priority for github/forgejo issues comes from labels via `repos["owner/repo"].priorityLabels` (e.g. `{"p0":"P1"}`) — built-ins map `p0/critical/high/priority:high→P1, p1/medium/priority:medium→P2, p2/low/priority:low→P3` (per-repo `priorityLabels` replaces the whole map). `hosts` maps a git host to `github|gitlab|bitbucket|forgejo` (`gitea` alias → `forgejo`).

self-host hardening: `serve.token` or `DEVFLOW_TOKEN` env (≥16 chars, env wins, `openssl rand -hex 32`) enables bearer + cookie auth; loopback without proxy headers bypasses so local `devflow` still works. `FORGEJO_TOKEN` / `GITEA_TOKEN` for forgejo hosts. scan verifier: Jev is System One — auto `TYPESAFE_API_KEY` → `api.typesafe.ai` (`jev-latest`) or `OPENCODE_API_KEY` → `opencode.ai/inference/systemone` (`jev-1.13` / `jev-1.13-free`), any gateway via `scan.verifierEndpoint` + `scan.verifierApiKeyEnv` + `scan.verifierModel` (e.g. OpenRouter `typesafe/jev-1.13`). see `SECURITY.md` and `config.example.json`.

## building

no build. plain esm.

## tests

```sh
npm test
```

runs `node --test test/*.test.mjs` — 203 tests in 60 suites at last count. the glob stays unquoted in `package.json` on purpose: npm's shell expands it to the suite files, while node 20 can't expand globs itself (that landed in node 21), so `node --test "test/*.test.mjs"` dies with `Could not find` there. bare `node --test test/` blows up on node 25.

## docs

design notes live in `docs/brainstorms/` — the code health split and state race fix are the ones that matter if you're touching `lib/state.mjs` or `bin/devflow`.
