# devflow

one place for bugs → fix → pr → merge → deploy → close. i was tired of checking five places to answer "what needs attention?" so i put it in one tool. it reads Detail (source of truth), matches those repos to your local checkouts, and figures out what's next.

## why

detail tracks the bugs, github has the prs, your machine has the checkouts, the server has the deploy. devflow just joins them and tells you the queue. most days i just run `devflow next` and it tells me what to do.

## commands

```
devflow status [--json] [--no-deploy-probe]
devflow bugs [--repo <owner/repo>] [--json]
devflow next [--json]
devflow worktree <bug_id> [--json] [--dry-run]
devflow merge <repo> <pr> [--yes] [--dry-run] [--strategy squash|merge|rebase] [--force]
devflow deploy <repo> [--yes] [--dry-run]
devflow close <bug_id> [--yes] [--dry-run] [--state resolved|dismissed]
devflow watch <repo> <pr> [--foreground] [--timeout 60m]
devflow jobs [--json]
devflow logs <id> [--tail] [--json]
devflow autofix <bug_id> [--dry-run] [--json]
devflow ship <repo> <pr> [--yes] [--dry-run] [--force] [--deploy] [--strategy squash|merge|rebase]
devflow clean [--yes] [--dry-run] [--force]
devflow repos [--json]
devflow serve [--port 4747]
```

`ship` is the happy path — green gate, merge, close detail + linked issues, deploy hint, clean the worktree. add `--deploy` if you actually want it to deploy.

## installing

```sh
npm link
```

needs node >=20, plus `gh` on your path. `detail` is optional — needed only if you use `defaults.bugs = detail` or per-repo `bugs: detail` (see config). for gitlab repos you need `glab`, for bitbucket `bb` or the api. config lives at `~/.config/devflow/config.json` (respects `XDG_CONFIG_HOME`; cache at `~/.cache/devflow` / `XDG_CACHE_HOME`). copy `config.example.json` to that path to get started. `devflow repos` will tell you what's matched and what's missing. `scanRoots` + `autoDiscover` controls whether local checkouts are auto-tracked or only `repos` keys are.

defaults are `bugs=github` + `scm=github` so a fresh install works with just GitHub Issues + PRs — no `detail` needed.

## building

no build. plain esm.

## tests

```sh
npm test
```

runs `node --test "test/*.test.mjs"` — 79 tests at last count. quoted glob matters, bare `node --test test/` blows up on node 25.

## docs

design notes live in `docs/brainstorms/` — the code health split and state race fix are the ones that matter if you're touching `lib/state.mjs` or `bin/devflow`.
