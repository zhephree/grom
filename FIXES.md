# fixes

One-time write-ups for bug fixes. Standing conventions go in AGENTS.md.

## 2026-11-04 — scan daemon overlapping duplicate scans (detail bug_f764b70b)

`devflow serve` fired `tick()` every 30s with no reentrancy guard while a
scan cycle takes minutes, and `daemon.json` `lastTickAt` was only written
after the full scan — so every interval firing started another concurrent
duplicate agent run of the same chunk (token burn + `history.json` races).

Fixed with two layers:
- `lib/cmd/serve.mjs`: scheduler-level `ticking` flag, skips the firing
  while a tick is still running.
- `lib/scan/daemon.mjs`: module-level in-flight guard inside `tick()`
  (returns `[{ skipped: 'in-flight' }]`), so any concurrent caller is
  safe, not just the serve scheduler. Original body moved to `tickInner`.
- `lib/scan/store.mjs`: new locked `advanceHistoryCursor` /
  `recordDaemonTick` helpers (reuse `withLock` + pid-unique `atomicWrite`);
  `tickOneRepo` uses them instead of raw `writeFileSync` + shared `.tmp`
  renames.

Regression tests in `test/scan.test.mjs`: overlapping `tick()` calls run
exactly one scan; locked writers round-trip. Full suite: 146 pass.

## 2026-11-04 — `devflow worktree` ignored provider dispatch

`lib/cmd/worktree.mjs` shelled to the `detail` CLI for every repo, so
github/forgejo-tracked bugs could never resolve (and github-only setups
without a `detail` binary crashed with `spawn detail ENOENT`). Now resolves
via `getBugSourceForRepo` per matched repo (`getBug`, then `listBugs`
fallback) and the detail-registry fallback is guarded. Regression tests in
`test/worktree.test.mjs`.
