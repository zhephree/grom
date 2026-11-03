# scan BYOJ verifier (deterministic detectors + batched Jev) — design

Source: `docs/brainstorms/2026-11-03-scan-auto-pr.md` + 2026-11-04 discussion (BYOJ)
Status: design agreed 2026-11-04 — Code first (B) with dual-backend verifier, batched, fallback to scan.model
Project status: **pre-release — not live** (`AGENTS.md:3`). Breaking config changes OK; optimize for cleanest design.

## Context

`devflow scan` today (post `2026-11-03` auto-PR) is: `daemon tick` → `runScan` (LLM finds drift/dead-code across 50-file chunk) → `stageFindings` → `maybeAutoPR` (confidence gate + limits + manual-PR file dedup) → `startAutofix`. Scan tick is ~37k tokens per chunk; fix per finding is separate. The LLM is doing work that `rg`+AST can do for 0 tokens, and the verifier yes/no is ideal for a System One model (Jev) vs a text LLM.

Goal: cut scan tokens ~80-99% with **code first, LLM verifies**, keep `maybeAutoPR`/caps/dedup unchanged, and support **BYOJ** so any user can use Jev whether their `opencode` agent already provides it (case 1) or they pay Jev direct via TypeSafe API key (case 2).

Jev is TypeSafe's System One model: send `state` + typed `questions` (Choice/Score/Noul) to `POST https://api.typesafe.ai/v1/systemone` with `TYPESAFE_API_KEY`, get `{noul, confidence, probabilities}` directly — no text parsing. Docs: https://docs.typesafe.ai/introduction + https://docs.typesafe.ai/introduction/quickstart

## Decisions (2026-11-04)

1. **Hybrid (B) — code proposes, LLM disposes.** `dead-code` becomes 0-token deterministic; `doc-drift` becomes deterministic candidates + batched verifier. Not "scan agent also fixes".
2. **Generic `verifierModel: string|null`, not hardcoded `jev`.** `jev-latest` is just a value the user sets. Works for anyone: `null`=off, `haiku`=via opencode, `jev-latest`=via Jev. Validation `string|null`.
3. **Dual-backend, auto-swapped:** If `verifierModel` starts with `jev` and `process.env.TYPESAFE_API_KEY` is set → direct `fetch(api.typesafe.ai)` with `Noul` questions (structured, cheap). Else if `verifierModel` set → `buildAgentInvocation(withScanModel(scan.agent, verifierModel))` via `opencode` (same path as `scan.model`). Single config key covers both cases.
4. **Batched by default (5 per call), per-candidate later.** Adding `verifierBatch: true` global + per-category. Batched = one `systemOne({questions: {c0: Noul(...)...}})` or one LLM prompt with 5 evidences (evidence capped 200 chars like `computeFingerprint`). If batch not perfect, add per-candidate loop later behind `verifierBatch: false` without breaking config.
5. **Fallback to `scan.model`.** If Jev batch returns `confidence low`, `parse fail`, `timeout 30s`, or `unknown model jev` / `401` (missing key / model not in opencode) → log to `scan.log` and retry that batch once with `scan.model` (your existing cheap haiku). If fallback also fails → drop candidate (`dismissReason: verifier-parse-fail`), don't stage. Don't persist fallback.
6. **Dead-code defaults to no verifier.** `dead-code.verifierModel: null` — deterministic AST is enough. `doc-drift.verifierModel: "jev-latest"` inherits global if set.

## Config shape

Extends `~/.config/devflow/config.json` (XDG respected). Dashboard global + per-repo.

```js
scan: {
  enabled: false,
  agent: "opencode", // default agent for scan + fallback verifier
  verifier: null, // NEW global - agent for verifier: string preset, {command,args,cwd}, or null=inherit scan.agent. e.g. {command:"jev",args:["--prompt","{prompt}"]} for BYOJ CLI
  verifierModel: null, // NEW global - e.g. "jev-latest", "anthropic/claude-haiku-4.5", null=off
  verifierBatch: true, // NEW global - true=batch 5, false=per-candidate (future)
  maxFindingsPerScan: 5,
  limits: { maxPRsPerDay: 3, maxPRsPerTick: 2 },
  daemon: { intervalMinutes: 60, chunkSize: 50 },
  categories: {
    "doc-drift": { enabled: true, schedule: "diff-and-full", action: "pr", minConfidence: "medium", verifier: null, verifierModel: "jev-latest", verifierBatch: true },
    "dead-code":  { enabled: true, schedule: "full-only",      action: "pr", minConfidence: "high", verifier: null, verifierModel: null, verifierBatch: true },
    // future cats default: verifier null (inherit global), verifierModel null (inherit global), verifierBatch true
  }
}
```

Per-repo `repos["owner/repo"].scan` may override `verifier`, `verifierModel`, `verifierBatch`, `categories[cat].verifierModel/verifierBatch`. `null` or missing = inherit. Empty string in dashboard = inherit (don't write key).

### Defaults + merge

- `DEFAULTS.scan.verifier = null`, `DEFAULTS.scan.verifierModel = null`, `DEFAULTS.scan.verifierBatch = true`
- `DEFAULTS.scan.categories[].verifier = null`, `verifierModel = null` for all; user opts in via global `verifierModel`. Default global `null` (deterministic only), per-category inherits global. So setting `scan.verifierModel:"jev-latest"` auto-enables Jev for doc-drift unless that category overrides to `null`.
- `getScanConfig(repoFullName, config)` deep-merges `verifier`/`verifierModel`/`verifierBatch` like `limits`/`action` already do (`DEFAULTS ← global ← per-repo`). `verifier` uses `validateAgent` (string|{command,args,cwd}|null) like `scan.agent`.
- `validateConfig` additions: `scan.verifier` via `validateAgent`, `scan.verifierModel string|null`, `scan.verifierBatch boolean`, per-category same.
- `loadConfig`/`ensureDefaultConfig` fill missing `verifier`/`verifierModel`/`verifierBatch` with defaults. No hardcode "jev" in defaults.

### BYOJ wiring

- **Case 1 (opencode already has Jev):** User sets `scan.verifierModel: "jev-latest"` (or per-category). `opencode`'s own `opencode.json` provider routes it. No `TYPESAFE_API_KEY` needed in devflow. Works like `scan.model`. `scan.verifier` stays `null` (inherits `scan.agent`).
- **Case 2a (pay Jev direct, TypeSafe API):** User exports `TYPESAFE_API_KEY=ts_xxx` (env, never in config.json - same as `FORGEJO_TOKEN`/`DEVFLOW_TOKEN` per `AGENTS.md`/`SECURITY.md`) and sets `scan.verifierModel: "jev-latest"`. Daemon detects `verifierModel.startsWith("jev") && process.env.TYPESAFE_API_KEY` and calls `https://api.typesafe.ai/v1/systemone` directly via `fetch` (no need to install `@typesafe-ai/sdk` as required dep - use direct `fetch` like docs `curl` tab). `opencode` not involved.
- **Case 2b (pay Jev direct, custom CLI):** User has `jev` binary that takes `{prompt}` e.g. `jev --prompt "{prompt}" --format json` and pays Jev via that binary's own auth. Set `scan.verifier: {command:"jev", args:["--prompt","{prompt}","--format","json"]}` and `scan.verifierModel: null` (or still `jev-latest` if binary uses model flag). Devflow calls that command via `buildAgentInvocation(withScanModel(verifierAgent, verifierModel))` - same path as scan, but separate agent. This also covers `curl` wrappers: `scan.verifier: {command:"curl", args:["-s","-H","Authorization: Bearer $JEV_API_KEY", ...]}`.
- If `verifierModel: "jev-latest"` but no key and opencode doesn't know `jev` (stderr `unknown model`), daemon logs `scan.log: verifier jev not available via opencode and no TYPESAFE_API_KEY, falling back to scan.model` and retries once with `scan.model`.

## Storage

No new files. Reuses `~/.cache/devflow/scan/<owner__repo>/findings.json` (`staged|pr-open|fixed|dismissed`) and `history.json` fingerprints + `scan.log`. Verifier `no` → `history.fingerprints[fp].status = dismissed` with `dismissReason: verifier-no` so we don't re-propose same false candidate. `confidence low` fallback preserves evidence.

## Modules & flow

### `lib/config.mjs`
- Add `verifier`/`verifierModel`/`verifierBatch` to `DEFAULTS`, `validateScan`, `loadConfig`, `getScanConfig`, `ensureDefaultConfig` (fill missing).

### `lib/scan/detectors/dead-code.mjs` (NEW, 0 tokens)
`findUnusedExports(repoPath, ignorePatterns)` → `[{file, line, summary, evidence, confidence}]` same shape as `runner.mjs:enrichFindings`. Uses `ts-morph` or `rg`+`acorn` to collect `export` and check imports/refs. `confidence high` if 0 refs, `medium` if re-export/dynamic import, else skip.

### `lib/scan/detectors/doc-drift.mjs` (NEW, 0 tokens)
`findDriftCandidates(repoPath)` → `candidates[]` with `evidence: "README:42 ```js foo()``` vs src/api.ts:12 export function fooBar(a,b)"`. Parse `README.md` code fences + headings vs `src/**` AST (`extractDocSymbols`/`extractCodeSymbols`), diff.

### `lib/scan/verifier.mjs` (NEW, dual-backend)
`verifyCandidates(repo, candidates, verifierCfg, fallbackModel, opts)` where `verifierCfg = {agent: verifierAgent, model: verifierModel, batch}` → `{yes, no, lowConfidence, error}`.
- If `verifierModel` null/empty and `verifier` null → return `{yes: candidates}` (no LLM).
- If `verifierModel.startsWith("jev") && TYPESAFE_API_KEY` → `fetch(api.typesafe.ai)` with `state: candidate.evidence` and `questions: {c0: Noul("This doc drift is real and should be fixed"), ...}` batched to 5, evidence capped 200 chars, timeout 30s. Map `noul>0.5 && confidence>0.6` → yes. **Takes precedence over `verifier` agent if both set.**
- Else if `verifier` or `verifierModel` set → resolve `rawVerifier = verifier ?? scan.agent` via `getAgentConfigFromRaw`, then `buildAgentInvocation(withScanModel(agent, verifierModel), {prompt: "For each candidate, isRealDrift? yes/no + confidence"})` via `opencode`/custom CLI, parse `JSON {results:[{id,isReal,confidence}]}`, timeout 30s. This is how custom `jev` CLI or `curl` BYOJ works.
- On `low`/`parse fail`/`model_not_found`/`401` → retry that batch once with `fallbackModel` (scan.model) via `scan.agent`, log to `scan.log`.

### `lib/scan/daemon.mjs` — `tickOneRepo` change
Replace `runScan` for `doc-drift`/`dead-code` with `runDetectors`:
```js
candidates = await runDetectors(repoPath, category, scanCfg) // detectors above
if ((categoryCfg.verifier || categoryCfg.verifierModel) && candidates.length) {
  const verifierCfg = {agent: categoryCfg.verifier ?? scanCfg.verifier, model: categoryCfg.verifierModel ?? scanCfg.verifierModel, batch: categoryCfg.verifierBatch ?? scanCfg.verifierBatch}
  const v = await verifyCandidates(repo, candidates, verifierCfg, scanCfg.model, {batch: verifierCfg.batch})
  if (v.error === "model_not_found" && verifierCfg.model !== scanCfg.model) {
    // fallback handled inside verifier, but daemon also logs
  }
  stagedCandidates = v.yes
} else stagedCandidates = candidates
// then existing: confidenceGte → sortByConfidence → limits (pr-state UTC) → maybeAutoPR (file overlap) → pr-open
```
Keep `stageFindings`, `isFingerprintBlocked`, `pr-state.json`, `maybeAutoPR` caps unchanged. Advance `history.cursor` and `daemon.json` as today.

### `lib/scan/runner.mjs`
Unchanged — still used if `categories[k].verifierModel` is an LLM that needs full scan prompt (future categories). Detectors bypass it for the two cats.

### Dashboard `dashboard/index.html` + `lib/server.mjs`
- Global `Config → Scanning`: add row `Verifier agent` (preset/command/args, inherit scan.agent) + `Verifier model` (placeholder `inherit`, empty=null) + `Batch` toggle `batch 5 / per-candidate`, help `BYOJ: export TYPESAFE_API_KEY to use jev-latest directly; else set Verifier to jev CLI or leave null to use scan.agent via opencode`.
- Per-repo `Config → Repos → owner/repo` scan override: add `Verifier agent`/`Verifier model`/`Batch` per-category (first option `inherit (global X)`), same 5-col table extended. `saveConfigGlobal` writes only non-inherit keys to `repos[repo].scan`. `verifier` uses preset dropdown like `scan.agent` (opencode/jev/custom).
- No new API routes; reuses `PUT /api/config`.

## Verification

### Unit
- `getScanConfig` merge: global `verifierModel:jev` overridden by per-repo `null`, defaults `null`
- `verifyCandidates` batch: 5 candidates → 1 prompt / 1 systemOne call, yes filtered, low fallback called
- `model_not_found` → retry with fallback, logged
- `runDetectors` zero candidates → no verifier call

### Integration (stub detectors/verifier, no LLM)
- `dead-code` with `verifierModel:null` → `findUnusedExports` → staged high → `maybeAutoPR` opens PR, `pr-state` bumps
- `doc-drift` with `verifierModel:jev` mocked → detectors finds 2, verifier says 1 yes/1 no → 1 staged
- `verifierModel:jev` with no `TYPESAFE_API_KEY` and opencode missing jev → falls back to `scan.model` haiku mock, still stages

### Manual POC
- `TYPESAFE_API_KEY=xxx scan.verifierModel:jev-latest` on repo with stale README → `scan.log: verifier jev ...` and PR opens via direct API. Unset key → same repo falls back to haiku via opencode, still works.

## Edge cases
- Model missing/401 → tick logs, retry with fallback, don't block tick.
- Daily cap hit (UTC) → remain `staged`, log `pr cap hit`.
- Concurrent ticks (daemon+CLI) → `scan.lock` serializes.
- Token budget truncation → detectors cap evidence 200 chars, verifier batch 5.
- No `TYPESAFE_API_KEY` and no opencode jev → no crash, fallback.

## Out of scope for v1
- `scan.verifier` *agent* override (custom `{command,args}` for verifier) - keep model-only, add only if someone needs `jev` CLI
- Vercel AI Gateway as Jev proxy (use native `api.typesafe.ai` first)
- Per-finding CLI `verify` beyond daemon
- Token-aware chunk tuning for verifiers

## Order of work
1. `lib/config.mjs` — verifier/verifierModel/verifierBatch defaults, validate, merge, migration
2. `lib/scan/detectors/*` — dead-code + doc-drift deterministic
3. `lib/scan/verifier.mjs` — dual backend (fetch typesafe + opencode), batched, fallback
4. `lib/scan/daemon.mjs` — swap runScan → detectors+verifier
5. `dashboard/index.html` + `lib/server.mjs` — global + per-repo UI, save path
6. Tests + docs/brainstorm update + `AGENTS.md` notes if needed

## Handoff
- Create `lib/scan/detectors`, `lib/scan/verifier.mjs`, extend `config.mjs`, `daemon.mjs`, `dashboard/index.html`
- Add `test/scan.test.mjs` cases for verifier merge, batch, fallback, BYOJ
- `AGENTS.md` note: scan now has `verifierModel`/`verifierBatch` + `TYPESAFE_API_KEY` env for BYOJ Jev
