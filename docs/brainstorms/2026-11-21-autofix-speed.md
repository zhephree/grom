# autofix speed: context bundle + scan fixHint + md fast-path

## problem
autofix wall-time dominated by model latency: agent burns 30-80 tool calls on discovery (reading AGENTS.md, exploring repo, re-deriving ours-vs-theirs) before fixing. startup (fetch + worktree) already partly optimized via FETCH_HEAD coalescing + lazy worktree. goal: cut agent tool calls from ~40 to ~10 with zero extra scan LLM calls.

## decision
v1 = A (pre-packed context bundle) + B (scan fixHint in same call) + C-prose-only (deterministic .md resolve). D (warm worktrees + model routing) deferred.

constraints from discovery:
- fatter prompt (~2-3k tokens) acceptable
- scan budget: no extra LLM call; fixHint/testHint must ride in existing JSON output
- fixHint required only for dead-code + doc-drift initially, optional elsewhere
- deterministic auto-resolve approved for .md-only conflicts

## changes

### 1. scan schema: fixHint + testHint (lib/scan/runner.mjs)
- `parseFindings()`: accept optional `fixHint` (trim, cap 500 chars) + `testHint` (trim, cap 200 chars). missing/null -> undefined.
- `enrichFindings()`: carry both through to stored finding.
- `buildPrompt()`: for dead-code + doc-drift only, append: `Also return "fixHint" (1-2 sentences, imperative, e.g. "Delete unused export foo") and "testHint" (exact command, e.g. "node --test test/x.test.mjs"). Null if unsure.`
- prompts edited: `lib/scan/prompts/dead-code.md`, `lib/scan/prompts/doc-drift.md`.
- fingerprint unchanged (`category::file::summary`); verifier ignores new fields. old findings.json without fields keeps working.
- non-goal: no verifier change, no second scan call, no severity change.

### 2. context bundle (new lib/autofix/context.mjs, pure fs/git)
```js
buildAutofixContext({ repoPath, file, line }) -> { fileSlice, testCmd, relatedFiles }
buildConflictContext({ worktreePath, baseRef, headRef, conflictedFiles }) -> { sides: [{ file, ours, theirs }] }
```
- fileSlice: target file ±60 lines around line, cap 100 lines. line 0 / missing -> first 80 lines + note. binary -> skip with note.
- testCmd: grep AGENTS.md for test line + package.json scripts, first match wins, else "npm test". excerpt only.
- relatedFiles: `rg -l` 1-hop importer search, cap 5. best-effort, empty on failure.
- conflict sides: full hunk bodies via `git merge-tree` + `git show :2:file :3:file`, cap 8 files x 150 lines each.
- `startAutofix()` + `startConflictAutofix()` (lib/autofix.mjs) call builder before `buildAgentInvocation()`. prompt leads with `Scan suggested: <fixHint>. Prefer unless contradicted.` + fileSlice + `Verify with: <testHint || testCmd>`.
- add `[timing] buildContext: Nms` + promptTokensEst to log.txt.

### 3. deterministic .md resolve (new lib/autofix/md-resolve.mjs)
```js
tryMdResolve({ worktreePath, baseRef }) -> { ok:true, pushed:true } | { ok:false, reason }
```
- entry guard: only when proseOnly (all conflicted files /\.md$/i). any code file -> skip (return ok:false, reason: non-md-present).
- safety: refuse if resolve(worktreePath) == resolve(main checkout). push only via --force-with-lease.
- algo: fetch origin + rebase origin/<base>; per file `git merge-file -p ours base theirs`; FIXES.md union-merge (keep both sections, dedupe headings); verify via merge-tree no markers + `grep -r '<<<<<<<'`; add + rebase --continue + push.
- called at top of startConflictAutofix(); any failure falls through to agent with reason logged. success -> no agent spawned.
- verify: `gh pr view --json mergeable` == MERGEABLE before declaring success.

## edge cases
- old cache: findings without hints -> "diagnose normally" path, no crash.
- hints are advisory only; agent may contradict with evidence.
- md fast-path failures (rebase conflict outside .md, markers remain, lease-stale push) are fallbacks, not errors.
- token caps enforced in builder, not prompt template.

## verification
- reuse log.txt [timing] lines; manual A/B on 1 dead-code + 1 FIXES.md conflict (tool-call count + wall-time).
- tests (no new files; extend existing suites; keep npm test <15s):
  - parseFindings: with-hints happy + without-hints compat (parameterized)
  - buildConflictPrompt: bundle arg
  - tryMdResolve describe: union-append -> clean; same-line overlap -> ok:false; code file -> skipped
  - scan parity stays describe.each; hints neutral (never throw)
- no regression test per bugfix unless deploy-verification gap named (per AGENTS.md).

## non-goals (v1)
- no worktree pre-warming, no model routing, no autofixModel change
- no fingerprint/verifier/dedup change
- no new config keys (no config UI update needed)
