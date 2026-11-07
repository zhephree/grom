# Self-host hardening — B

**Date:** 2026-11-02
**Status:** shipped — all in-scope deliverables landed (`GET /api/health`, `devflow doctor`, pluggable notifier, `hosts` map, Dockerfile/compose, `SECURITY.md`). Kept as design history, not Plan work.

> **Update:** token auth has since shipped (`DEVFLOW_TOKEN` env wins over `serve.token` config, `Authorization: Bearer` + `devflow_token` cookie session via `POST /api/auth/login` and `POST /api/auth/logout`, `GET /api/health` open, direct loopback without `X-Forwarded-*` bypasses for local CLI). The "defer `DEVFLOW_TOKEN` / no built-in auth" notes below are historical — see `SECURITY.md` and `lib/server.mjs` for current behavior.

## Context
devflow at `0.1.0` works for the author on macOS with `detail` + `gh` but has
macOS-isms, Detail coupling, and no self-host story. Goal: a Linux homelab /
VPS clone works with `bugs=github` + `gh` alone, behind an optional reverse
proxy, without code changes.

## Scope
**In for B:**
- Linux self-host fixes (lsof, osascript, scanRoots, dashboard personalisms)
- N-part GitLab subgroups + custom hosts map
- Pluggable notifier (command / exec / webhook / script)
- `127.0.0.1` default, `--host` seam, `/api/health`, `devflow doctor`, Dockerfile/compose

**Out for B (deferred to C at the time — auth has since shipped, see note at top):**
- No built-in auth / multi-user. `127.0.0.1` only, proxy does auth. (historical — token auth landed later)
- No Forgejo/Gitea provider (seam only).
- No Windows support beyond `XDG_*` fallbacks.

## Decisions
1. Auth = document proxy pattern, add `--host` seam now, defer `DEVFLOW_TOKEN`. (historical — `DEVFLOW_TOKEN` / `serve.token` + login/logout endpoints shipped later)
2. Git = N-part `fullName` for gitlab hosts, `hosts` map for custom domains.
3. Notify = pluggable `lib/notify.mjs`, `auto` probes `osascript`→`notify-send`→noop.

## Data model — config
```json
{
  "scanRoots": ["~/projects", "~/code"],
  "hosts": {
    "gitlab.myco.com": "gitlab",
    "ghe.myco.com": "github"
  },
  "serve": { "host": "127.0.0.1", "port": 4747 },
  "notify": "auto",
  "defaults": { "bugs": "github", "scm": "github", "agent": "opencode", "autoDiscover": true, "maxAutoDiscovered": 50 },
  "repos": {
    "platform/apps/api": { "path": "~/code/api" }
  }
}
```
- `hosts` top-level `Record<string, "github"|"gitlab"|"bitbucket">`.
- `serve.host` string, `serve.port` number (env `DEVFLOW_HOST`/`DEVFLOW_PORT` / flags `--host`/`--port` override config).
- `notify` = `"auto"|"off"|null|{"type":"command","cmd":"notify-send '{title}' '{message}'"}|{"type":"exec","command":"/bin/sh","args":["{title}"]}|{"type":"webhook","url":"https://...","method":"POST","headers":{},"body":"..."}|{"type":"script","path":"~/bin/hook.sh"}`.
- Migration: `ensureDefaultConfig()` adds missing keys, preserves existing file.
- Validation: `hosts` values in `VALID_SCM`, `serve.host` string, `serve.port` 1-65535, `notify` shape.

## Changes by component

### lib/config.mjs
- Add `hosts`, `serve` to `DEFAULTS`, `validateConfig()`, `ensureDefaultConfig()`.

### lib/discover.mjs + lib/scm/base.mjs
- `parseRemote(url, config?)` → for gitlab/bitbucket hosts keep `fullName = cleaned` (all segments); for github hosts require 2 segments (warn if 3, return null for >2 to avoid silent mis-map).
- `getScmForHost(host, config)` → `config.hosts[lower(host)] ?? hostToScm[host] ?? defaults.scm`.
- `worktreePathFor` → `repo.replaceAll('/','__')`.
- `findLocalRepos` unchanged (still `~` → `os.homedir()`).

### lib/server.mjs + lib/cmd/serve.mjs
- `createServer({host,port})`, `server.listen(port, host)`.
- `cmdServe` parses `--host` / `DEVFLOW_HOST`, reads `config.serve` as fallback, writes `~/.cache/devflow/serve.pid`.
- Replace `lsof` with pidfile + `net` probe: `pidOnPort` → `readPidFile` + `process.kill(pid,0)` + `ss`/`net.createServer` probe fallback. `stop/restart/status` use pidfile first.
- New `GET /api/health` → `{ok:true, version}`.
- Dashboard `fonts.googleapis.com` removed or made optional.

### lib/notify.mjs (new)
- `resolveNotifier(config, repo)` → precedence per-repo `notify` > `defaults.notify` > `"auto"`.
- `notify({title,message,subtitle,repo,pr,bugId,ci})` — fire-and-forget, timeout 5s for webhook, `execFile` for `exec`, `spawn('bash',['-c',expanded])` for `command`. On failure append to `~/.cache/devflow/notify.log`.
- Placeholder expansion `{title}`,`{message}`,`{subtitle}`,`{repo}`,`{pr}`,`{bugId}`,`{ci}` via `expand()`.

### lib/watch.mjs + lib/autofix.mjs
- Replace `osascript` calls with `import {notify} from './notify.mjs'`.
- Autofix prompt branches: if `getBugSourceForRepo(repo,config).sourceName==="github"` use `gh issue view {issueId} --repo {repo}` and `https://github.com/{repo}/issues/{issueId}`; else detail wording + `https://detail.dev/bugs/{bugId}`.
- Gate `detail` imports: `if(sourceName==="detail") { await import('./bugs/detail.mjs') }` else skip. `closeBugAndIssues` does the same — github path calls `githubProvider.closeBug`.

### lib/close.mjs
- Branch on `getBugSourceForRepo(bugRepo, config)` — github → `githubBugsClose`, detail → `detailBugsClose` + linked `ghIssueClose`.

### dashboard/index.html
- Remove `zhephree/504comedy` fallback → `overview.repos[0]`.
- Remove `FOFSwitch` comment that leaks internal name.

### config.example.json + docs
- `scanRoots` → `["~/projects","~/code"]`, add `hosts` + `serve` + `notify` examples, comment proxy auth pattern.
- New `SECURITY.md` (loopback-only threat model), `Dockerfile`, `docker-compose.example.yml`, `devflow.service` example (optional for Plan slice).

## Key interfaces & edge cases
- Unknown host not in `hosts` → warn, default to `github` (or `defaults.scm`), `validateConfig` surfaces it.
- GitHub 3-part path e.g. `github.com:org/team/repo` → `parseRemote` returns null + warning "github host expects owner/repo (2 parts)".
- Notify `command` is shell — docs warn about injection, recommend `exec`.
- Webhook `Authorization` header: allowed in `headers` but docs advise using env-substituted secret via `notify` command wrapper, not plain config.
- `scanRoots` missing dir → skip, don't throw.
- `detail` missing but `bugs=detail` configured → error "detail CLI not found — install detail or set defaults.bugs=github".
- Deploy `ssh` string interpolation keeps current escaping but `host`/`dir` validated as non-empty strings; `script.cmd` validated non-empty.

## Verification
- `devflow doctor` — checks `gh`/`glab`/`bb` on PATH, `git`, `ssh`, `notify` probe, `config` validate, `scanRoots` existence, port availability.
- `node --test test/*.test.mjs` — add `discover.test.mjs` cases: `git@gitlab.myco.com:group/subgroup/proj.git`, `hosts` map mapping, `worktreePathFor` with 3-part name. Add `notify.test.mjs` for placeholder expansion.
- Manual: fresh Linux container `devflow init` → `devflow doctor` green, `devflow repos --json` shows discovered, `devflow close gh-1 --dry-run` prints `gh issue close`, dashboard loads without `detail`.
- Docker: `docker compose up --build` → `curl localhost:4747/api/health` 200.
- Existing tests keep passing (mock `os.homedir` via `XDG_*`).

## Rollout
1. config schema + discover/hosts
2. notify module + watch/autofix wiring + close decoupling
3. serve pidfile/host/health + dashboard de-personalize
4. docs + Dockerfile/compose + doctor (can land last)

## Open for C (deferred)
- ~~`DEVFLOW_TOKEN` bearer + cookie, localhost bypass, `Authorization` on deploy/merge/config.~~ shipped — see note at top (`DEVFLOW_TOKEN`/`serve.token`, `POST /api/auth/login|logout`, bearer + `devflow_token` cookie, loopback bypass).
