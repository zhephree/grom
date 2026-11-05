# devflow: code health — git, file split, state races, dead weight

Brainstormed 2026-10-28. Status: design agreed, ready for the Plan agent.

## The actual problem

devflow is ~3,300 lines of tooling I rely on daily with no version control,
no documented test command, a single 859-line CLI file, and a shared state
file written by 11 call sites with a read-modify-overwrite pattern. Nothing
here is broken *yet*. All of it makes the next change riskier than it should
be.

## 1. Put it in git (first, before anything else gets built)

Not a git repo. One bad `rm` or a botched refactor with no way back. This
precedes every other item — the file split and race fix both land as commits
on top of a clean initial one.

- `git init`, `.gitignore` (`.DS_Store`, `node_modules/`, but **not**
  `dashboard/` — that's real code, `.bak` gets deleted instead).
- Initial commit of the tree as-is, message noting it's the pre-refactor
  baseline.
- `git add` only staged intentionally; no secrets (none exist — config lives
  in `~/.config/devflow/`, outside the repo).
- Delegated to the @git subagent per the global rule.

## 2. Split `bin/devflow` (859 lines → dispatcher + `lib/cmd/`)

15 `cmd*` functions plus `parseArgs`, `printHelp`, `getMatchedRepos`,
`greenGate`. Target: `bin/devflow` under ~100 lines (shebang, imports,
dispatch table, `main()`), everything else in `lib/cmd/`:

- `lib/cmd/shared.mjs` — `parseArgs`, `getMatchedRepos`, `printHelp`
- `lib/cmd/gate.mjs` — `greenGate` (used by merge + ship)
- one file per command: `status.mjs`, `bugs.mjs`, `next.mjs`, `worktree.mjs`,
  `merge.mjs`, `deploy.mjs`, `close.mjs`, `watch.mjs`, `jobs.mjs`, `logs.mjs`,
  `autofix.mjs`, `ship.mjs`, `clean.mjs`, `repos.mjs`, `serve.mjs`

Mechanical move: function bodies unchanged, imports hoisted, dispatch table
`{ status: cmdStatus, ... }` replaces the if/else chain. **No behavior
changes in this commit** — 74 tests must pass before and after, `devflow
--help` output unchanged. Behavior work (if any) lands separately after.

## 3. Fix the `state.json` write races

Current `saveState(patch)`: load whole file → shallow-spread → overwrite.
11 call sites across `bin/`, `watch.mjs`, `server.mjs`, `overview.mjs`,
`clean.mjs`. Two concurrent writers = one loses its keys. Watchers write
every 30s; the server writes on overview builds and deploys; the CLI writes
from whatever command you're running. A lost `prCi` key means a duplicate
notification; a lost `lastRun` means a wrong deploy status.

Fix, in two parts:

- **Atomic write**: serialize to `state.json.tmp` in the same dir, then
  `fs.renameSync` over the target. Kills torn/partial files from concurrent
  writes (the corrupt-JSON path `loadState` silently swallows today).
- **Merge at write time, not read time**: replace `saveState(patch)` with
  `mutateState(fn)` — load → `fn(draft)` → write, where every caller passes
  an intent ("set `prCi[k]`", "set `lastRun[repo]`") instead of a full state
  object they loaded earlier. Since load→write stays synchronous, node's
  single-threadedness makes each mutation atomic *within* a process; across
  processes, add a lock file (`state.lock`, stale after 2s) with short
  retry — watchers fire every 30s, contention is rare and waiting 100ms is
  free.

Also worth doing while in here: the 476K `state.json` is almost entirely the
`overview` cache blob, rewritten by every watcher tick for no reason (watchers
never read it). Either exclude `overview` from watcher writes, or move the
overview cache to its own file (`overview.json`) so hot small state and cold
big cache stop fighting over one file. Preferred: **separate file** — the
cache has different lifetime and different writers (only `status`/server).

## 4. Dead weight + docs

- Delete `dashboard/index.html.bak`.
- `package.json` `scripts`: `"test": "node --test test/*.test.mjs"` (unquoted
  glob — npm's shell expands it; quoted dies on node 20, bare `node --test test/` fails on Node 25).
- Short `README.md`: what it is (one paragraph), install (`npm link`), the
  command list, config path, how to run tests, pointer to `docs/brainstorms/`.
  Written in my voice per WRITING_STYLE.md — no marketing.
- Sweep for orphans the split creates (unused imports in `bin/devflow` left
  over from moves).

## Order of work

1. git init + baseline commit + `.gitignore`
2. `package.json` test script → `npm test` green as the safety net
3. state fix (`mutateState`, atomic rename, overview split) + its tests
4. file split, behavior-neutral, tests green before/after
5. `.bak` deletion, README, orphan sweep

## Verification

- Step 1: `git status` clean, log shows one baseline commit.
- Step 2: `npm test` runs all 74.
- Step 3: unit tests — concurrent `mutateState` calls from two spawned
  processes both persist (the current code loses one); tmp+rename leaves no
  partial file; watcher-style write doesn't touch `overview.json`.
- Step 4: 74 tests pass before and after; `devflow --help`, `devflow status
  --json` byte-identical (modulo timestamps).

## Out of scope

- TypeScript or a build step (plain ESM stays)
- Tests for `bin/devflow` command wiring beyond what exists (integration
  coverage for cmd functions is a separate effort)
- Autofix job timeout (separate spec — tracked under autofix-monitor's
  out-of-scope)
