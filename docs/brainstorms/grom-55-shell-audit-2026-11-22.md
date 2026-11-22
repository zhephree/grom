# GROM-55 — Central shell audit log

- issue: grom-55 "Log all shell commands" — central logging of every shell command for auditing
- decisions: option B (idiomatic seam), truncate long args (len+sha256), last 500 in UI, rail item in config below Tasks
- purpose: security audit trail, command-line-only, aggressive redaction, rich context, file+UI+CLI, rotate by time/count

## 1. Overview & data model

One new seam, no new service:

```
any caller today: import { execFile } from 'node:child_process'
after:            import { execFileLogged, spawnLogged } from '../exec.mjs'
                  -> times, redacts, appends one JSONL line
                  -> ~/.cache/grom/shell-audit.log (XDG_CACHE_HOME respected)
                  -> GET /api/shell-log + config pane + grom shell-log
```

New module `lib/exec.mjs` (~150 lines). Only place allowed to touch `node:child_process` for shells.
Swap list (no logic change): `lib/scm/*` (4), `lib/bugs/*` (4), `lib/git/branches.mjs`,
`lib/deploy.mjs`, `lib/server.mjs`, `lib/agent/index.mjs`, `lib/scan/runner.mjs` + `verifier.mjs`,
`lib/pr-generate.mjs`, `lib/notify.mjs`, `lib/watch.mjs`, `lib/cmd/serve.mjs`,
`lib/scan/promote.mjs`, `lib/discover.mjs`, `lib/forgejo-base.mjs`.
No allowlist in v1 (open-in-editor, lsof/which probes in scope) so the ban-raw-import test stays simple.

Context via AsyncLocalStorage in `lib/exec.mjs`:
- server middleware sets `{ trigger:'server' }`, routes add `repo` where known
- `lib/tasks/run.mjs` sets `{ trigger:'task', taskId }` (re-established from job.json, no env passing)
- scan daemon / autofix set `{ trigger:'scan'|'autofix', repo }`
- CLI entry sets `{ trigger:'cli' }`

Storage: `~/.cache/grom/shell-audit.log`, append-only JSONL, `appendFileSync`
(same atomic-small-write trick as scan.log, no lock). One line per spawn:

```json
{"ts":"2026-11-22T06:30:00.123Z","pid":1234,"trigger":"server","repo":"owner/repo","taskId":null,"cmd":"git","args":["-C","/path","remote","get-url","origin"],"cwd":"/path","durationMs":12,"exit":0,"truncated":[false,false,false]}
```

Redaction (centralized `redactArgs()`): arg >512 chars -> `"<len chars:sha256:8hex…>"`;
mask-next-token for --token/--api-key/--secret/--password/*token*/Authorization/Bearer -> "[redacted]";
never log env. cwd logged as-is. Spawn streaming logs once on close with duration/exit/signal.
Detached spawns log at spawn with `detached:true, exit:null`.

Rotation (no new config key v1): prune to last 10k lines when >5MB or >20k lines, checked on write,
tmp+rename, last-writer-wins. Reads default last 500 (cap 1000 server-side).

Readers: `GET /api/shell-log?limit=&repo=&cmd=&q=` (auth-gated like /api/tasks, tail 512KB like getTaskLog);
dashboard `S.configSection='shell'` in config pane (rail item "Shell log" below Tasks in System group,
`data-config-shell`, filters + 5s refresh + mono table, read-only);
CLI `grom shell-log [--repo --cmd --limit --json]` via `lib/cmd/shell-log.mjs`.

Non-goals v1: no stdout/stderr capture, no hash-chain/tamper-evidence (reserve `prevHash`),
no `audit` config keys, no per-repo files, no shipping.

## 2. Key interfaces & edge cases

```
runWithShellContext(ctx, fn)
getShellContext()
execFileLogged(cmd, args, opts) -> {stdout,stderr}, logs on settle incl. errors (code only, no body)
spawnLogged(cmd, args, opts) -> ChildProcess, logs on close
redactArgs(cmd, args) -> {args, truncated[]} (pure, unit-tested)
getShellLogPath() / readShellLog({limit,repo,cmd,q}) / pruneIfNeeded()
```

- execFileLogged preserves timeout/maxBuffer/cwd semantics; error path logs exit/signal/ETIMEDOUT, not output.
- Log write never breaks child: try/catch swallow (disk-full = silent skip).
- Concurrent writers: single appendFileSync <1KB is atomic; prune race is benign (both keep last 10k).
- Never-closing children (tail -f, daemon): visible via /api/tasks already; acceptable.
- Volume: ~10 lines per repo per overview refresh; 50 repos ~150KB/day; prune rarely fires.
- Dashboard/API abuse: limit capped 1000, filters applied after bounded tail-read.
- tail -f self-logging: one spawn line, no recursion (reading audit file never spawns).

## 3. Verification & handoff

- `test/shell-audit.test.mjs` (one file, ~3 its): redactArgs table; execFileLogged real-I/O
  (`node -e exit(2)` with XDG_CACHE_HOME tmp, assert exit/duration/repo); spawnLogged close + detached.
- grep guard (extend existing suite): no `from 'node:child_process'` outside `lib/exec.mjs`.
- auth.test + cmd help (no new files): /api/shell-log auth + limit cap newest-first; `shell-log --json --limit 2` exits 0 on empty.
- manual: serve -> overview refresh + merge dry-run -> `grom shell-log --limit 5` and config Shell log show same git/gh lines redacted; tail file parses as JSONL.
- gates: npm test <15s; lib/exec.mjs + test <300 lines.

## Plan-agent spec

See sections 1-2 above. Implement lib/exec.mjs first, then context wiring, then swap imports,
then API+CLI+UI, then tests. Keep hardcoded 10k/5MB/500; no config keys.
