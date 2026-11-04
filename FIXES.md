# fixes

One-time write-ups for bug fixes. Standing conventions go in AGENTS.md.

## 2026-11-04 — watch timeout/gh-failure exits dropped final notification (detail bug_828690a7-d97c-4844-bed9-bfb741d7fed2)

`lib/watch.mjs` called fire-and-forget `notify()` then `process.exit()` on
the timeout and gh-failure paths. The default `auto` notifier starts with
`await probeAuto()` and `webhook` is fully-async `fetch()`, so the event
loop was torn down before anything was spawned/sent — user got no
"watch timed out / failed" notice and thought CI was still watched.

Fixed:
- `lib/watch.mjs`: both exit paths now `await notifySync(...)` (try/catch)
  before `process.exit()`. CI-transition call site stays fire-and-forget
  since the loop continues.
- `lib/notify.mjs`: webhook branch now `await fetch()` instead of
  fire-and-forget `.then()`, so `notifySync` only resolves after the
  request is sent. Other types already spawn before `dispatch()` resolves.

Regression tests in `test/notify.test.mjs` (local webhook server gets 1 hit
right after `await notifySync`) and `test/watch.test.mjs` (both exit paths
await notifySync). Full suite: 174 pass.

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

## 2026-11-04 — scan history --repo never wired (detail bug_a24df565)

`parseArgs` returns `--repo` as top-level `repoFilter`, not `flags.repoFilter`,
but `cmdScan` read `flags.repoFilter` and the `scan` dispatch in `bin/devflow`
dropped `repoFilter` (only `cmdBugs` got it). So `scan history --repo ...`
always threw its usage error. Fixed by threading `repoFilter` into `cmdScan`
as a third arg (`flags.repoFilter ?? repoFilter`) and forwarding it at the
dispatch site. Regression test: `test/scan-history.test.mjs`.
