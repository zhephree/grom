# PR: agent-generated title & body — enriched diff-only (Approach B)

**Status:** design — approved B
**Date:** 2026-11-09
**Issue:** GH #126 — "PR: agent-generated PR title and body"
**Author:** devflow brainstorm session
**Decision:** Approach B — enriched diff-only, reuses existing agent config, manual ✨ Generate in Create PR modal

---

## Summary

Allow the user to have their agent generate PR title & body in the existing Create PR picker. Click `✨ Generate` → agent returns `{title, body}` → fields fill, remain **editable** before `Create PR`. No new config keys in v1.

Server pre-collects cheap context before calling the LLM so the agent stays one-shot and fast (6–16s) without a `cwd` tool loop:

- `git log --oneline base..head | head -20`
- `git diff base...head --stat`
- `git diff base...head` truncated to 15k chars / 400 lines
- `AGENTS.md` / `CLAUDE.md` snippet 2k chars if checkout exists
- `autoCloses` from `head` or commit messages (`bug_`, `gh-`, `scan-`, `Closes #N`)

Reuses `getAgentConfig(repo, config)` → `withScanModel(autofixModel)` → `withEphemeralSession` → `buildAgentInvocation` → `deleteOpencodeSession` in `finally` (same pattern as `scan/runner.mjs`). 60s timeout, `ses_*` cleanup. Works for API-only repos (degraded: branch-name + commits only, no diff).

---

## 1. Overview & Data Model

### Scope

**In v1:**
- Manual `✨ Generate` button in `openCreatePrModal` (head/base picker). Click → spinner → `{title, body}` fills inputs, editable. `Create` stays disabled until title 1..240 chars.
- Auto-Closes footer if `head` or commits contain `bug_…` / `gh-N` / `scan-…` / `Closes #N`.
- Reuses existing agent config — **no new config keys**. Uses `defaults.agent` / `repos[].agent` + `defaults.autofixModel` / `repos[].autofixModel`.
- No streaming, no background task, no CLI, no `draft` generation.

**Out of v1:**
- `defaults.pr` / `repos[].pr` keys, prompt template file, SSE streaming, `POST /api/prs/generate?background=1`, `devflow pr generate` CLI, fork-to-upstream, labels/assignees.

### Components

```
lib/server.mjs                + POST /api/prs/generate
lib/pr-generate.mjs           NEW — pure prompt builder + JSON parser + autoCloses detector
lib/git/branches.mjs          + getBranchCommits + getBranchDiff (thin execFile wrappers)
lib/agent/index.mjs           reuse getAgentConfig / buildAgentInvocation / withScanModel / withEphemeralSession / deleteOpencodeSession
dashboard/index.html          modal wiring: ✨ button, spinner, fill, error
```

No changes to `lib/config.mjs`, `lib/state.mjs`, `lib/overview.mjs`, `config.example.json` shape. Stateless — no `overview.json` mutation.

### State Flow

```
openCreatePrModal(repo, data)  // data from ensureBranches (50 branches, defaultBranch)
  head <select> + base <select> + title <input> + body <textarea> + draft <check>
  + [ ✨ Generate ] button

Click ✨ Generate:
  client validates head && base && head !== base else toast
  -> POST /api/prs/generate {repo, head, base}
     server:
       1. validate repo known, head/base in branches list (same 400 BRANCH_NOT_FOUND as /prs/create)
       2. resolve repoPath fast-path (config.repos[repo].path) ? local : null
       3. collect context (parallel, 8s total cap):
          - gitLog  = git log --oneline base..head | head -20  (or API commits if no checkout)
          - gitStat = git diff base...head --stat
          - gitDiff = git diff base...head  (truncate 15k chars, 400 lines)
          - agentsSnippet = readFile(repoPath/AGENTS.md | CLAUDE.md, 2k) if checkout exists
          - autoCloses = detectAutoCloses(head, gitLog)
       4. prompt = buildPrGenPrompt({repo, head, base, gitLog, gitStat, gitDiff, agentsSnippet, autoCloses})
       5. agent = getAgentConfig(repo, config) |> withScanModel(autofixModel) |> withEphemeralSession
       6. spawn agent with prompt, 60s timeout, capture stdout
       7. {title, body} = parsePrGenOutput(stdout)
       8. deleteOpencodeSession(sessionId) in finally
       9. return 200 {title, body, truncated, autoCloses, timings}
     client:
       titleEl.value = j.title; bodyEl.value = j.body; toast "Generated ✓ — edit before Create"
       doBtn.disabled = !titleEl.value.trim()
  User edits, then Create PR as today.
```

`ensureBranches` cache (60s) reused — Generate does not re-fetch branches.

### Data Model

**Request:**
```json
POST /api/prs/generate
{ "repo": "owner/repo", "head": "feat/foo", "base": "main" }
```

**Response (200):**
```json
{
  "title": "feat: add foo",
  "body": "Summary...\n\nCloses #123",
  "truncated": false,
  "autoCloses": "Closes #123",
  "timings": { "collectMs": 120, "agentMs": 8500, "totalMs": 8620 }
}
```

**Errors:**
- `400 BAD_ARGS` | `BRANCH_NOT_FOUND` | `BAD_HEAD` — same shapes as `/prs/create`
- `500 PROVIDER_ERROR` — agent spawn failed
- `500 PARSE_ERROR` — agent returned non-JSON
- `504 TIMEOUT` — agent >60s

---

## 2. Key Interfaces & Edge Cases

### lib/pr-generate.mjs (new, pure)

```js
export function detectAutoCloses(head, logText): string | null
// head: "fix/bug_abc..." | "feat/gh-42" | "fix/scan-foo" → "Closes bug_..." | "Closes #42"
// logText: "fix: thing (Closes #123)" → first match wins

export function buildPrGenPrompt({repo, head, base, log, stat, diff, snippet, autoCloses}): string
// ends with: "Return ONLY JSON {\"title\":\"...\",\"body\":\"...\"} . Title ≤72 chars imperative. Body: Summary, Changes, Testing, footer with autoCloses if present."

export function parsePrGenOutput(stdout): {title: string, body: string}
// strip ```json fences, extract first {..}, JSON.parse, validate title 1..120, fallback first line
```

### lib/git/branches.mjs (extend)

```js
export async function getBranchCommits(repoPath, base, head, opts): string
// git log --oneline --no-merges origin/base..head | head -20, "" on error (never throws)

export async function getBranchDiff(repoPath, base, head, opts): { diff: string, truncated: boolean }
// git diff origin/base...head | head -c 15000, cap 400 lines
```

API-only fallback: provider compare if available, else empty diff with note.

### lib/server.mjs — POST /api/prs/generate

- Auth: same gate as `/api/prs/create` (loopback bypass else Bearer/cookie 401)
- Validation via `fetchBranchesForRepo(repo, {awaitFetch:true})` for branch existence
- Context collection via `Promise.allSettled` with 8s cap
- Agent: `getAgentConfig` + `withScanModel(autofixModel)` + `withEphemeralSession` + `buildAgentInvocation({title: "pr-gen ...", prompt, worktree: repoPath||"", repo, issueId: autoCloses||"", model})`
- Spawn: `spawn(cmd, args, {timeout: 60000})`, capture 5MB, kill SIGTERM→SIGKILL on timeout, `finally deleteOpencodeSession`
- Timings logged via `warnIfSlowBranches` pattern if needed

### dashboard/index.html

Inside `openCreatePrModal`, next to Title label:

- Button `id="prGenBtn"` disabled if head===base or empty
- Click → `fetch('/api/prs/generate')`, spinner `is-visible`, stream `createPrOut` shows "Generating…"
- On 200: fill `titleEl`/`bodyEl`, toast, `truncated` hint
- On 400/500/504: `ansiToHtml(error)` in stream, toast
- Second click ignored while disabled; head/base change does not overwrite edited text

One CSS class `pr-gen` using semantic vars, same `btn primary` style.

### Edge Cases

| Case | Handling |
|---|---|
| No local checkout | Skip AGENTS.md, diff = note, still returns title/body from branch name |
| git fetch hanging | Uses raced fetch from branches helper; log/diff degrade to current refs |
| Diff >15k / 400 lines | Truncate, `truncated:true`, prompt notes count |
| Agent non-JSON | Fallback first line as title, else 500 PARSE_ERROR |
| Timeout 60s | 504, client shows retry hint |
| Double click Generate | Ignored while disabled |
| No commits vs base | Prompt says "no commits ahead", agent returns sync title |
| Auto-Closes ambiguous | Head first, then log first Closes #; only first, dedup if already in body |
| Provider missing | 500 PROVIDER_MISSING with install hint |
| Auth failure | 401 banner |

---

## 3. Verification & Handoff

### Automated Tests

| Suite | Proves |
|---|---|
| `test/pr-generate.test.mjs` (new) | detectAutoCloses, buildPrGenPrompt truncation, parsePrGenOutput fences/fallback |
| `test/server-pr-generate.test.mjs` (new) | validation 400s, success 200 shape, timeout 504, auth gate, ephemeral cleanup |
| `test/server-branches.test.mjs` (extend) | No regression on GET /branches + POST /create |
| `test/agent.test.mjs` (extend) | withEphemeralSession delete on timeout |

Run `node --test test/pr-generate.test.mjs` single, then `npm test` full.

### Manual Checklist (devflow serve --port 4747)

1. Checkout repo: push `feat/pr-gen-manual-1` (1 commit) → + New PR → head=feat/... base=main → ✨ Generate → 6–16s → title/body → edit → Create → 201 navigate
2. Large diff (600 lines) → truncated:true hint
3. Head `fix/bug_abc123` → body ends `Closes bug_abc123`; `fix/gh-99` → `Closes #99`
4. Config-only repo (no path) → Generate still works (branch name heuristic)
5. Error: head===base disabled, unknown head 400 hint, missing gh binary 500
6. Timeout: stub 70s agent → 504 → retry succeeds
7. Edit preservation: Generate → edit → change head → not overwritten
8. Forgejo repo repeat of (1)

### Artifacts

- This file: `docs/brainstorms/2026-11-09-pr-generate.md`
- Implementation via Plan agent in order: lib/pr-generate.mjs → lib/git/branches.mjs helpers → lib/server.mjs route → dashboard modal → AGENTS.md doc line

### Rollout Order

pure prompt helper → git helpers → server endpoint → dashboard → docs. Prompt helper has no SCM risk and is easiest to test; dashboard depends on stable endpoint.

