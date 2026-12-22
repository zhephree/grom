# public release + install readiness (grom)

**Date:** 2026-12-20 (updated 2026-12-22)
**Status:** install/packaging work implemented on branch `release/public-ready`; verified locally. Pending: commit/PR, merge, grom public, npm publish, docs Pass B.
**Scope:** make `zhephree/grom` safe and sane to flip public and installable by a stranger; paired with the docs update plan at `/Users/geoffreygauchet/Documents/webpages/grom-docs/specs/2026-12-20-docs-update-public-release.md` (docs Pass A is PR #1 on `zhephree/grom-docs`).

## Current state (verified 2026-12-20)

- `main` clean, remote `zhephree/grom` is **private** (`gh repo view` reports `visibility: PRIVATE`).
- Clean `git archive HEAD` copy: `npm test` passes **834 tests / 263 suites** in ~14.6s, no `node_modules` needed.
- Runtime is already zero-dependency: `lib/` and `bin/` import only `node:*`. `@twinkleplop/*` exist only to vendor browser grammars into `dashboard/vendor/` (committed).
- `bin/grom` is mode `100755`, MIT LICENSE present, no secrets in current tree or full git history (only the dummy `AKIA...` test fixture and `ts_xxx` docs).
- `grom` on npm is an unrelated `0.0.0` package from 2014 owned by `sel` — unavailable. `@zhephree/grom` and `grom-cli` are free.
- Public blockers found:
  1. `grom init` copies `config.example.json` wholesale → fresh home gets 7 fictional `myco/*` repos, fake hosts, fake deploy host/webhook, `doctor` warnings, and `repos` claims `Matched: 7` for nonexistent paths.
  2. Node 22+ prints `ExperimentalWarning: localStorage is not available because --localstorage-file was not provided.` on **every** CLI command. Chain: `lib/issues/store.mjs` → `dashboard/js/nlp.js` → `dashboard/js/utils.js` → `dashboard/js/state.js:6` touches global `localStorage`. Node 20 CI won't catch it.
  3. No `files` allowlist: `npm pack --dry-run` includes 488 files (packed 1.7MB / unpacked 5.8MB) — `test/`, `docs/`, `scripts/`, `.github/`, `AGENTS.md`, `FIXES.md`, `.grom/issues/grom-45.json`, and **ignored local files** not covered by root `.gitignore` (only `.git/info/exclude`): `.impeccable/config.local.json`, `.impeccable/live/roots.json`, `.impeccable/live/sessions/3479651f.jsonl` (55KB interaction recording).
  4. `package.json` has stale description ("across Detail-tracked repos") and no `repository`/`homepage`/`bugs`/`keywords`/`author`.
  5. No `.dockerignore`; `Dockerfile` runs `COPY . .` and `npm install --production` although runtime needs neither.
  6. `grom doctor` never checks the configured agent CLI (`opencode`/`claude`/…), so a missing agent only shows up when a user clicks Fix.
  7. README install section is pre-public (`npm link`, "`npm install -g grom` (once published)" which now installs the wrong package); test count says 641/141 (actual 834/263); requires `git` but only says Node + `gh`; platform limits (macOS/Linux primary, Windows partial) unstated; `.opencode/skills/grom/SKILL.md` says "`npm link` from the grom checkout".
  8. Unrelated bug noticed while auditing: `lib/watch.mjs:99` calls `require('node:fs')` in an ESM file; `try/catch` swallows the ReferenceError so that watch-log line is never written.

## Decisions to lock before starting

| Question | Recommendation |
|---|---|
| npm package name | **Locked: `@zhephree/grom`** (`bin` stays `grom`). Never unscoped `grom` (taken by a 2014 placeholder). |
| `grom init` scan roots | Write clean defaults; auto-add only roots that exist among `~/code`, `~/src`, `~/projects`, `~/dev`; leave `[]` if none; print `grom doctor` next step. |
| Tracked dev artifacts | Remove from tracked set before public: `.impeccable/*` (3 files), `.grom/issues/grom-45.json`, `.github/hooks/impeccable.json` — or consciously keep and accept they ship in the GitHub tree (the npm `files` allowlist excludes them regardless). |
| `dashboard/components.html` + `dashboard/js/components-tester.js` | Dev-only component tester; leave for now unless it's meant for users (it's in the `dashboard/` publish tree). |
| grom-docs visibility | Make `grom-docs` public when grom goes public, or drop `editLink` from the docs config while it stays private. Decide with docs plan. |

## Work plan

### 1. Fix first-run `grom init`

- `lib/cmd/init.mjs`: stop reading/copying `config.example.json`. Build a minimal config from `DEFAULTS`/`ensureDefaultConfig()` (empty `repos`, empty `hosts`, clean `notify`/`serve`/`scan`/`ui`/`defaults`).
- Detect existing checkout roots (e.g. `~/code`, `~/src`, `~/projects`, `~/dev`) and set `scanRoots` to those that exist; otherwise `[]`.
- Keep `--force` overwrite behavior and `--json` output; improve printed next steps (`grom doctor`, `grom repos --json`, `grom serve`).
- `config.example.json` stays the annotated reference only. Ensure its keys remain valid (`validateConfig`).
- Tests: extend init coverage (fresh temp HOME/config/cache): config validates; `repos` reports 0 matched unless a real root exists; no fictional repo names; `doctor` has no fake-host Forgejo warning. Mind `test/BUDGET.json` — collapse into an existing suite instead of a new file; bump only with rationale if unavoidable.

### 2. Remove the Node 22+ `localStorage` warning

- Short fix: in `dashboard/js/state.js` guard localStorage access behind a browser check (`typeof window === 'undefined'` / `typeof document === 'undefined'` first) so the Node global getter is never touched.
- Better fix (optional, bigger): move pure helpers (`inferPriority` and its `labelsOf` dependency) out of the dashboard state chain, e.g. `lib/issues/priority.mjs`, and have `dashboard/js/nlp.js` reuse them. Stops server code from importing dashboard modules at all.
- Verify: `node bin/grom --version`, `init`, `doctor`, `repos`, `status` produce **no** stderr warning on local Node 26 (and `node --trace-warnings` shows no webstorage warning). Node 20 stays clean.
- If `dashboard/js/*.js` changed, run `npm run format` (prettier is dashboard-only; never on `lib/`/`test/`) and `npm run format:check`.

### 3. Package metadata, dependency move, publish allowlist

- `package.json`:
  - move all `@twinkleplop/*` from `dependencies` to `devDependencies`; regenerate `package-lock.json` (`npm install --package-lock-only`); `dependencies` becomes empty/removed.
  - add `"files": ["bin/", "lib/", "dashboard/", "assets/", "config.example.json", ".opencode/skills/grom/SKILL.md", "SECURITY.md"]` (README/LICENSE/package.json auto-included by npm). Verify `.opencode/skills/grom/SKILL.md` packs with a leading-dot directory; if npm drops it, move the skill source under `lib/` or `skills/` and update `lib/skills.mjs#getSkillSourcePath`.
  - add `repository` (`https://github.com/zhephree/grom`), `homepage` (docs site), `bugs`, `keywords`, `author`; update `description` to the one-liner (drop Detail-only framing); keep `license: MIT`, `engines.node >=20`.
- Root `.gitignore`: add `.impeccable/config.local.json`, `.impeccable/live/roots.json`, `.impeccable/live/sessions/`, etc. (whatever is currently only in `.git/info/exclude`), so future clones don't see them as untracked.
- Untrack decisions above (`git rm --cached` only when the user confirms; never delete local files).
- `.dockerignore`: `node_modules`, `.git`, `.impeccable`, `.DS_Store`, `test`, `docs`, `scripts`, `AGENTS.md`, `FIXES.md`, `*.log`.
- `Dockerfile`: drop `npm install --production` (nothing to install); keep `COPY . .` now safe with `.dockerignore`; optionally pin `COPY package.json` etc. `grom.service`: add a note that `%h/tools/grom` assumes checkout there (or switch docs to an install-agnostic example).

### 4. `grom doctor`: check configured agent

- In `lib/cmd/doctor.mjs` (or its diagnostics helper), resolve configured `defaults.agent` (and note per-repo overrides can't all be probed cheaply) and check the binary on PATH; print `warn` when missing: "agent `<cmd>` not found — needed for Fix/autofix/chaperone; set defaults.agent or install it". Keep exit code "OK with warnings" behavior.
- Add minimal test/assertion next to existing doctor coverage; mind test budget.

### 5. README, skill, and repo-facing docs

- README:
  - Rewrite **installing** as the primary quick start:
    - after publication: `npm install -g @zhephree/grom` (or `npx @zhephree/grom …`), alternative `npm install -g github:zhephree/grom` before/after publish;
    - contributor path: clone + `npm link` (still correct);
    - keep the warning that `npm install -g grom` is an unrelated 2014 placeholder;
    - prerequisites: Node ≥20, git, `gh auth login` (defaults), optional `glab`/`bkt`/`detail`, optional agent CLI (`opencode` default; presets claude/codex/aider/gemini/cursor) for Fix/scan; SSH only for deploy;
    - quick start: `grom init` → `grom doctor` → `grom serve` → `http://127.0.0.1:4747`.
  - Note platform support honestly: macOS/Linux primary; Windows paths work but deploy/bash, POSIX signals, systemd, apple-fm are not full parity.
  - Update test count to 834 tests / 263 suites (~15s).
  - `grom init` wording (writes clean defaults, not the example).
- `.opencode/skills/grom/SKILL.md`: prerequisites now installed CLI (`npm i -g @zhephree/grom` / github install), not "npm link from the grom checkout".
- Update `AGENTS.md` install/docs bullets if they state old behavior (keep standing rules accurate). One-time notes can go to `FIXES.md` if desired.

### 6. Drive-by fix

- `lib/watch.mjs:99`: replace `require('node:fs')` with the module's already-imported `fs` (or add import). Confirm watch-log append works; small test only if existing watch tests cover it.

### 7. CI (small)

- `.github/workflows/ci.yml`: add `push: branches: [main]` trigger so main itself is tested; keep Node 20. No `npm install` needed for tests (verify that stays true after dependency move).

## Verification (must all pass before public/publish)

1. `npm test` — 834/834 pass (or new count), `pretest` budget passes. Use clean env (note: `GIT_EDITOR=false` in the shell breaks `test/stale-base.test.mjs`; unset it when running locally).
2. `npm run format:check` if any `dashboard/js/**` or `dashboard/styles/**` changed; `npm run format` first.
3. Fresh HOME smoke (`HOME`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME` pointed at temp dir):
   - `node bin/grom init` → config valid, `repos` is 0 matched (no `myco/*`), `doctor` has no fictional-host warnings, `status` works.
   - no `ExperimentalWarning` on stderr for `--version`, `init`, `doctor`, `repos`, `status`.
4. `npm pack --dry-run --json` file assertions:
   - present: `bin/grom`, `lib/`, `dashboard/` (including `fonts/`, `vendor/`, `views/`), `assets/`, `config.example.json`, `.opencode/skills/grom/SKILL.md`, `SECURITY.md`, `README.md`, `LICENSE`, `package.json`.
   - absent: `test/`, `docs/`, `scripts/`, `.github/`, `.impeccable/`, `.grom/`, `AGENTS.md`, `FIXES.md`, `ICONS.md`, `PRODUCT.md`, `DESIGN.md`, `Dockerfile`, `.DS_Store`.
5. Tarball install smoke: `npm pack`, install into a temp `--prefix`, run `grom --version`, `grom doctor`, `grom init` fresh home, `grom serve` on an ephemeral port and `GET /api/health`, verify `POST /api/skill/install` finds the skill source.
6. Git hygiene: `git status` shows only intended files; `.gitignore` catches local `.impeccable` state; re-run secret grep over HEAD (history was clean as of this audit).
7. Docs gate: grom-docs plan's verification passes against the final install commands/behavior.

## Release sequence (after verification)

1. Merge grom changes to `main` (work on a branch/worktree; do not commit until asked).
2. Merge grom-docs update (can happen in parallel pre-publish, but install commands depend on the final package name).
3. Flip `zhephree/grom` visibility to public (`gh repo edit --visibility public`); optionally make `grom-docs` public too (docs plan decides).
4. `npm publish --access public` as `@zhephree/grom` (run `npm publish --dry-run` first); verify `npm view @zhephree/grom`, fresh `npm install -g @zhephree/grom`, and `npm install -g github:zhephree/grom`.
5. Optional: tag `v0.1.0` GitHub release.
6. Update docs site: confirm GitHub Pages deployment succeeded, landing/index install links match reality, search works.

## Coordination with grom-docs

The docs repo has its own plan at `/Users/geoffreygauchet/Documents/webpages/grom-docs/specs/2026-12-20-docs-update-public-release.md` (two passes: Pass A mechanical sync against current main now; Pass B release-dependent pages after this work lands and `@zhephree/grom` publishes). Docs IA mirrors the grom Config UI; docs repo gets a sync-check script + PR build CI and a dashboard screenshot. Ordering: grom behavior/packaging changes + README first; Pass B docs second (needs final install command, init behavior, doctor behavior); publish docs after npm publish or in lockstep with named package. Do not leave the docs shipping "not on npm / clone + npm link" after publish.

## Open questions

- Remove `.impeccable/*` and `.grom/issues/grom-45.json` from tracked files, or keep them?
- Should `dashboard/components.html` / `components-tester.js` remain in the published dashboard tree?
- Is `apple-fm`/swiftc discovery documented well enough for a non-macOS user (doctor message already handles unavailable); docs plan covers it.
