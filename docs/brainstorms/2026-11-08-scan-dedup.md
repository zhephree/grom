# scan dedup fix — 2026-11-08

Twins in `zhephree/504comedy` (695/694 same `const $` dead-code, `:28` doc-drift ×6) came from evidence-sensitive fingerprints: any verifier/LLM rewording forked a new `sha256` → new id → new branch → new PR. Caps limited blast radius but never deduped.

Fix (breaking, pre-release): fingerprint = `category::file::normalized-summary` (dead-code uses the extracted `'symbol'` so two dead symbols in one file stay distinct). Evidence stays in `evidenceHash` for dismissed re-checks only. Three layers:

1. `runner.mjs` — `computeFingerprint` hashes the canonical key; 4th arg takes summary string or `{summary}`; legacy evidence-only path kept for callers that pass no summary.
2. `store.mjs` — `stageFindings` groups incoming by canonical key (keeps best confidence, rest `duplicate-canonical`), suppresses vs existing `pr-open|fixed|dismissed` by canonical key, keeps exact-fp check as migration fallback. `migrateNoLock` rehashes legacy `sha256:` entries and aliases old history fps; custom non-sha test fps are left alone. `isCanonicalBlocked` is the gate `maybeAutoPR` uses.
3. `daemon.mjs` — `runForCategory` dedups before staging; `maybeAutoPR` pre-dedups the tick slice, checks canonical + legacy blocks, then scan-PR file overlap (`file::category` conservative — a second symbol in the same file waits its turn as `staged`), then autofix-job liveness before `startAutofix`.

Existing caches migrate lazily on next `stageFindings`/gate check. Twin PR cleanup on 504comedy (close one of each pair, e.g. keep 694) is still manual.
