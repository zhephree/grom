# devflow

one place for bugs → fix → pr → merge → deploy → close. i was tired of checking five places to answer "what needs attention?" so i put it in one tool. it joins a bug source and a code host, matches those repos to your local checkouts, and figures out what's next.

## why

pick your bug source (`detail` or `github` issues) and your host (`github`, `gitlab`, `bitbucket`) per repo. devflow joins them with your local checkouts and deploy and tells you the queue. most days i just run `devflow next` and it tells me what to do. defaults are `bugs=github` + `scm=github` so a fresh clone works with just `gh`.

| bug source | scm | how it finds bugs | pr/mr | link convention |
|---|---|---|---|---|
| `detail` | `github` | `detail bugs list` | `gh pr` | `bug_xxx` in pr body + `Closes #123` |
| `github` | `github` | `gh issue list` (mapped to bugs, priority via labels) | `gh pr` | `gh-123` in branch/pr body |
| `github` | `gitlab` | `gh` or `glab` issues | `glab mr` | same, host inferred from remote |
| `github` | `bitbucket` | `gh`/`bb` issues | `bb pr` | same |

per-repo overrides in `~/.config/devflow/config.json` (see `config.example.json`) let you mix — e.g. `defaults.bugs=github` globally, one `repos["myco/jira-repo"].bugs=detail` for the detail repo.

the AI CLI autofix runs is also yours to pick: `defaults.agent` (or `repos[repo].agent`) accepts a preset name (`opencode`, `claude`, `codex`, `aider`, `gemini`, `cursor`), a bare command, or a full `{command, args, cwd}` object. args is a template with `{prompt}`, `{title}`, `{worktree}`, `{bugId}`, `{repo}`, `{issueId}` placeholders. the dashboard config page autofills the fields from a preset so you can edit them.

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
# or: npm install -g devflow  (once published)
```

needs node >=20, plus `gh` on your path. `detail` only if you use `defaults.bugs = detail` or per-repo `bugs: detail`. `glab` for gitlab repos, `bb` for bitbucket. quick start:

```sh
devflow init              # writes ~/.config/devflow/config.json from config.example.json
# edit scanRoots/repos if needed, then:
devflow repos --json
devflow status
```

config lives at `~/.config/devflow/config.json` (`XDG_CONFIG_HOME` respected; cache at `~/.cache/devflow` / `XDG_CACHE_HOME`). `scanRoots` + `defaults.autoDiscover`/`maxAutoDiscovered` controls whether local checkouts are auto-tracked or only `repos` keys are. priority for github issues comes from labels via `repos["owner/repo"].priorityLabels` (e.g. `{"p0":"P1"}`) — defaults map `p0→P1, p1→P2, p2→P3`.

## building

no build. plain esm.

## tests

```sh
npm test
```

runs `node --test "test/*.test.mjs"` — 79 tests at last count. quoted glob matters, bare `node --test test/` blows up on node 25.

## docs

design notes live in `docs/brainstorms/` — the code health split and state race fix are the ones that matter if you're touching `lib/state.mjs` or `bin/devflow`.
