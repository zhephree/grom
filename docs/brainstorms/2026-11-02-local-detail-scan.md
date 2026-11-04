# local detail scan — staged findings + progressive chunking

**Date:** 2026-11-02
**Status:** shipped — scan feature landed in `lib/scan/` (runner, chunker, diff, store, daemon, promote, dismiss), `lib/cmd/scan.mjs`, scan config in `lib/config.mjs`, scan daemon in `lib/cmd/serve.mjs`. Kept as design history, not Plan work.

## the actual problem

`devflow` is great at consuming bugs (detail, github, forgejo) and driving fix → pr → merge. it doesn't produce bugs. i want a local detail that scans the repo for cheap wins like doc drift and dead code, stages findings in devflow first, and lets me promote, autofix, or dismiss — without spamming the remote tracker. it should run on diffs (cheap, on push/pr) and as a progressive full scan (chunk by chunk, like detail does), with a cap so one scan never files 30 issues.

## 1. core idea

scan findings are **local devflow bugs first**, not remote issues. they live in `~/.cache/devflow/scan/<owner__repo>/` and surface in `devflow status` / dashboard alongside detail/github bugs. the user explicitly promotes to the configured bug source (github/detail/forgejo), runs autofix, or dismisses. fingerprint history prevents re-finding the same thing.

this also unlocks the future where `devflow` is the primary tracker: `repos["owner/repo"].bugs = "local"` just means the source *is* `findings.json` and promotion is a no-op. no rewrite needed.

## 2. config

extends `~/.config/devflow/config.json`. all fields editable in the dashboard config page (same `POST /api/config` path as `defaults.agent`).

```json
"scan": {
  "enabled": false,
  "agent": "opencode",
  "model": "anthropic/claude-haiku-4.5",
  "maxFindingsPerScan": 5,
  "daemon": { "intervalMinutes": 60, "chunkSize": 50 },
  "ignorePatterns": ["vendor/**", "*.min.js"],
  "categories": {
    "doc-drift": { "enabled": true, "schedule": "diff-and-full" },
    "dead-code":  { "enabled": true, "schedule": "full-only" }
  }
}
```

### defaults + per-repo merge

- add `DEFAULTS.scan` in `lib/config.mjs`.
- merge order: `DEFAULTS.scan` ← `config.scan` ← `repos[repo].scan` (shallow for top-level, deep for `categories`).
- `validateConfig` additions:
  - `scan.enabled: boolean`
  - `scan.agent: string|object` (reuse `validateAgent`)
  - `scan.model: string|null` — freeform, no enum. empty string treated as null.
  - `scan.maxFindingsPerScan: integer >=1`
  - `scan.daemon.intervalMinutes: integer >=5`
  - `scan.daemon.chunkSize: integer >=10`
  - `scan.ignorePatterns: string[]`
  - `scan.categories: { [name]: { enabled: boolean, schedule: "diff-only"|"full-only"|"diff-and-full"|"off" } }`

### model selection — scan-global for v1

- `scan.model` is a single cheap model for all scan categories. no per-category override in v1.
- wiring: `lib/scan/runner.mjs` passes `{model}` to `buildAgentInvocation(agent, {prompt, title, worktree, bugId, repo, issueId, model})`.
- presets: if `agent.command` is `claude|codex|gemini|aider|cursor` and `model` is set, ensure `args` contains `--model {model}` (append if missing). for `opencode`, use `--model {model}`. for custom agents, only expand `{model}` if the user already put it in `args` — don't guess the flag.
- `scan.agent` defaults to `config.defaults.agent` if omitted. `scan.model` defaults to null (use agent's default model).
- validation: freeform string, no model list discovery. typo → agent fails fast, logged to `scan/daemon.log`, job marked `failed`.

### UI

dashboard config page new "Scan" section:
- enabled toggle
- agent preset dropdown (reuses `AGENT_PRESETS` + autofill like defaults)
- model text input (placeholder `e.g. anthropic/claude-haiku-4.5`, help text: "cheap model for scans — haiku/mini recommended")
- maxFindingsPerScan number input
- intervalMinutes + chunkSize numbers
- ignorePatterns textarea (one per line)
- per-category toggles (table: category | enabled | schedule)

## 3. storage — out of state.json

all under `~/.cache/devflow/scan/<owner__repo>/` where `owner__repo = fullName.replaceAll("/", "__")`.

**`findings.json` — staged inbox:**

```json
[
  {
    "id": "scan-doc-drift-a3f9c1",
    "repo": "owner/repo",
    "category": "doc-drift",
    "file": "lib/scan/chunker.mjs",
    "line": 42,
    "fingerprint": "sha256:abc123...",
    "summary": "README lists `devflow scan` but code exports `scanRun`",
    "confidence": "high",
    "evidence": "README.md:12 vs chunker.mjs:8",
    "createdAt": "2026-11-02T00:00:00.000Z",
    "lastSeenAt": "2026-11-02T00:00:00.000Z",
    "status": "staged"
  }
]
```

- `id = scan-<category>-<fingerprint.slice(0,6)>`
- `status: staged | promoted | dismissed | fixed` (fixed = autofix pr merged)
- `confidence: high|medium|low` (from agent, used for sorting — promote high first)

**`history.json` — dedup ledger + cursor:**

```json
{
  "cursor": { "chunkIndex": 3, "totalChunks": 12, "updatedAt": "2026-11-02T00:00:00.000Z" },
  "fingerprints": {
    "sha256:abc123": { "firstSeen": "...", "lastSeen": "...", "status": "dismissed", "dismissReason": "wontfix", "evidenceHash": "sha256:..." }
  }
}
```

- `status` in fingerprints mirrors finding status. dismissed entries suppress restaging unless evidence diverges > threshold (new evidenceHash differs).
- cursor advances modulo totalChunks. totalChunks recomputed each tick from `listTrackedFiles`.

**`daemon.json` — pid + last tick:** `{ pid, startedAt, lastTickAt, status }` — same `isAlive(pid)` pattern as `autofix/monitor.json`.

**write discipline:** `fs.writeFileSync(tmpPath, ...) → fs.renameSync(tmpPath, target)` + per-repo `scan.lock` (stale after 2s, retry 3× 100ms). daemon is the only cursor writer; CLI `stageFindings` does read-modify-write under lock. no contention with `state.json`.

## 4. modules

all under `lib/scan/`.

**`chunker.mjs` — pure:**

```js
listTrackedFiles(repoPath, ignorePatterns) // git ls-files --cached --others --exclude-standard, filtered by .gitignore + scan.ignorePatterns, stable sorted
getChunks(files, chunkSize) // sliced, stable
getNextChunkInfo(files, chunkSize, cursor) // pure — caller reads history.json cursor; computes next index modulo totalChunks, returns { chunkIndex, files, totalChunks, chunks }
advanceCursor(nextIndex, totalChunks) // returns new cursor { chunkIndex, totalChunks, updatedAt }
```

Chunking is stable-sorted so adding a file only affects its chunk — like detail's sharding.

**`diff.mjs`:**

```js
getChangedFiles(repoPath, baseRef="origin/main") // git diff --name-only + --diff-filter + untracked
expandRelatedFiles(files, repoPath) // PoC: grep for import/require of changed basenames — 1 hop, capped +20 files
```

**`runner.mjs` — orchestrator, reuses `agent/index.mjs`:**

```js
runScan({ repo, files, category }) // loads prompt, builds invocation with {model}, spawns agent, parses json
parseFindings(rawStdout) // expects { findings: [{ file, line, summary, evidence, confidence }] }, validates, computes fingerprint if missing
stageFindings(repoKey, findings) // dedup vs history.json + existing findings.json, writes staged only
```

Prompt contract: each `lib/scan/prompts/<category>.md` is markdown with placeholders `{{repo}} {{category}} {{fileList}} {{fileCount}} {{chunkIndex}} {{totalChunks}} {{diff}}`. runner appends instruction: `Return ONLY JSON: { "findings": [{ "file": "...", "line": 42, "summary": "...", "evidence": "...", "confidence": "high|medium|low" }] }`. strict JSON parse — non-json → log to `scan/daemon.log`, job `failed`, no staging.

**`promote.mjs` / `dismiss.mjs`:**

```js
promoteFinding(repo, findingId, targetSource?) // targetSource defaults to getBugSourceForRepo(repo).sourceName
// checks history[fingerprint] not dismissed, respects maxFindingsPerScan counter per tick, calls provider.createIssue({ title, body: summary + evidence + fingerprint footer, labels: ["scan:"+category] }), marks promoted
dismissFinding(repo, findingId, reason)
```

Promotion caps at `maxFindingsPerScan` per daemon tick — if scan finds 20, only 5 oldest staged get promoted per tick, rest stay staged.

**`daemon.mjs`:**

```js
tick(globalConfig) // for each enabled repo: if interval elapsed since lastTick, pick one chunk × each full-schedule category, runScan sequentially
startDaemon() // detached spawn, pid in daemon.json, logs to scan/daemon.log, isAlive check
```

Sequential, not parallel — token budget. backoff on failure: 2× interval, max 4h.

## 5. wiring into devflow

- `overview.mjs` / `server.mjs`: if `scan.enabled`, merge `findings.json` staged entries into `repo.pendingBugs` with `source: "scan"` and `bugId: "scan-..."`. `devflow bugs --repo X` shows them with `scan:` prefix. filtering by source in dashboard.
- `autofix.mjs` `resolveBugRepo`: check local `findings.json` before network providers — scan bugs resolve without `gh` call. autofix prompt for scan bugs is same shape as github/detail but with `fingerprint` and `evidence`.
- `close.mjs`: dismissing a scan finding also writes `history.json` dismissed.
- `serve` spawns scan daemon on startup if `scan.enabled` (same detached pattern as `spawnWatcher` in `autofix.mjs`). `devflow scan` one-shot diff scan (default) or `--full --chunk N`. `devflow scan daemon --foreground` for debugging. `devflow scan promote|dismiss` wrappers.

## 6. prompts — v1 PoC categories

**`lib/scan/prompts/doc-drift.md`:**

> You are scanning for documentation drift in {{repo}}.
> Files in scope: {{fileList}} ({{fileCount}} files, chunk {{chunkIndex}}/{{totalChunks}})
> {{#if diff}}Changed files: {{diff}}{{/if}}
> Task: find places where documentation (README, docs/*.md, comments) describes behavior, flags, or files that no longer match the code. prefer high-confidence only. return evidence as `docPath:line vs codePath:line`.
> Return ONLY JSON: { "findings": [...] }

**`lib/scan/prompts/dead-code.md`:**

> You are scanning for dead code in {{repo}}.
> Files in scope: {{fileList}} ({{fileCount}} files, chunk {{chunkIndex}}/{{totalChunks}})
> Task: find exported functions, files, or branches that appear unused — no imports, no call sites in the chunk. be conservative — only flag if you see no references in the listed files and the symbol is not part of a public api. include evidence as `file:line symbol`.
> Return ONLY JSON: { "findings": [...] }

Both are small so a cheap model (haiku/mini) stays precise. future categories (security, vuln, a11y) get their own prompt files with tool-assisted evidence.

## 7. edge cases

- **fingerprint brittleness:** hash is `sha256(category + normalizedPath + evidenceSnippet.slice(0,200))` — not line number. two identical drifts on different lines collide only if evidence identical, which is rare. dismissed fingerprints store `evidenceHash` — if new evidence diverges, re-surface as new finding.
- **concurrent scans:** daemon chunk 3 vs user `devflow scan --dry-run`. lock file serializes `stageFindings`, retry 3× 100ms. no lost findings.
- **agent failure / bad json:** log raw stdout to `scan/daemon.log`, job `{ status: "failed", error, chunk }` in `scan/<repo>/jobs.json`. dashboard shows last scan failed. daemon backoff 2× interval.
- **token budget:** if file list would exceed ~80k tokens, runner truncates to chunkSize smallest files first, logs `truncated: true`.
- **ignore drift:** `.gitignore` + `scan.ignorePatterns` + dismissed history. no in-repo suppression file in v1.
- **branch with no diff:** `getChangedFiles` on `main` with no diff → no-op, logs `no changes`.
- **promotion spam:** cap enforced at promote time per tick, not scan time.
- **security:** prompts read-only — runner never gives agent write tools. findings bodies escaped before issue creation. no auto-commit from scan. promotion uses existing provider auth.

## 8. verification

- **unit — `test/scan.test.mjs`:**
  - chunker stability: add file doesn't reshuffle other chunks
  - fingerprint dedup, ignore filtering, `parseFindings` rejects malformed json, `stageFindings` respects dismissed history
  - `getScanConfig` merge + `validateConfig` rejects bad schedule/model types
  - atomic write + lock: two concurrent `stageFindings` both persist
- **integration (no llm):** `devflow scan --dry-run --repo X --category doc-drift` with stub agent `echo '{"findings":[...]}'` — asserts `findings.json` written, second run with same fingerprint doesn't duplicate, `promote` with `maxFindingsPerScan=1` only promotes one
- **poc prompts (manual):** run doc-drift against repo with intentionally stale readme, verify agent finds it; dead-code against file with unused export. tune until precision >50% on 20-file sample before enabling daemon
- **daemon:** `devflow scan daemon --foreground` for 3 ticks, verify cursor advances, no torn writes, concurrent cli + daemon both stage

## 9. out of scope for v1

- security / vuln / a11y categories (need tool-assisted prompts)
- `ts-prune` / `dep-audit` / `axe` integration
- auto-fix from scan findings
- `local` as primary bug source (`lib/bugs/local.mjs`) — design supports it, not built
- in-repo suppression file (`.devflow-scan-ignore`)
- token-aware chunking / auto-tuning chunkSize
- per-category model override (scan-global only)
- re-scan of dismissed after N days

## 10. order of work

1. `config.mjs` — DEFAULTS.scan + validate + getScanConfig + UI fields
2. `chunker.mjs` + `diff.mjs` — pure, fully tested
3. `runner.mjs` + `prompts/` — prompt loading, agent invocation with {model}, json parse, fingerprint
4. `stage/history` + lock + atomic write
5. `promote/dismiss` + maxFindingsPerScan cap
6. `daemon.mjs` hook in `serve` + `devflow scan` cli commands
7. dashboard rail for scan findings + promote/dismiss buttons

## 11. handoff

- create `lib/scan/` with above modules, `lib/scan/prompts/*.md`, `test/scan.test.mjs`
- extend `lib/config.mjs`, `lib/agent/index.mjs` (model placeholder), `lib/overview.mjs`, `dashboard/` config page
- extend `bin/devflow` dispatch to include `scan` subcommands via `lib/cmd/scan.mjs`

