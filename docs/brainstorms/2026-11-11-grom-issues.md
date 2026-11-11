# Grom Issues — local-first tracker with optional team sync

**Status:** brainstorm — approved approach B (Idiomatic / Standard) with local-first + Store seam
**Date:** 2026-11-11
**Author:** grom brainstorm session
**Replaces:** prior devflow naming; all paths/tokens now `grom`

## Summary

Add a native issue tracker to grom. Grom becomes a 4th `BugProvider` (`detail|github|forgejo|grom`) alongside the existing three, but unlike the others it is local-first:

1. **Default: solo dev** — issues live only in `~/.local/share/grom/issues/` (durable, survives `~/.cache` clear). No repo pollution, works even for config-only repos.
2. **Team option A — sidecar sync repo** — a dedicated forge repo (e.g. `acme/grom-issues`) holds `issues/<owner__repo>/grom-*.json`. A daemon commits/pulls/pushes like `scan` does. No per-repo pollution, one clone syncs all tracked repos.
3. **Team option B — in-repo `.grom`** — issues live as `<repo>/.grom/issues/grom-*.json` and travel with normal `git push/pull`. Zero extra repo, but pollutes each code repo.

Users choose per-repo via `issueSync.mode: 'local'|'sidecar'|'in-repo'`. Scan findings are the precedent: `grom` issues are human-authored scan findings with the same lifecycle (`open → resolved/dismissed`), same promote-to-tracker flow, and the same queue/close/reopen/timeline UI.

Parity is GitHub-like (8 fields: title, body, labels, assignee, milestone, state, comments, closeReason) plus agentic sugar: `prompt` + `contextBundle` + `✨ Generate` draft.

No migration shims — pre-release. No DB in v1 (file-per-issue JSON behind a `Store` abstraction; SQLite FTS can be added later as a derived index).

---

## 1. Overview & Data Model

### Scope

- **In v1 (ship):** `LocalStore` only (`~/.local/share/grom/issues/`), `BugProvider` contract extended with `createBug/updateBug`, `POST /api/issues/*` create/update/promote, queue `New issue` modal, detail view with prompt/context/promote/timeline, overview union so grom issues are always visible even when `bugs != grom`. No daemon, no sidecar clone, no `.grom` folder.
- **In v1.1 (sidecar sync):** `SidecarStore` + daemon `lib/issues/sync.mjs` (git pull/commit/push on interval, same heartbeat pattern as `scan/daemon`), config `issueSync: {mode:'sidecar', repo, intervalMinutes}`.
- **In v1.2 (in-repo):** `InRepoStore` (`<repo>/.grom/issues/`), union read from both local and in-repo on `listBugs`, write to both when mode is `in-repo`.
- **Out of scope:** SQLite/FTS (deferred to derived index), assignee/milestone pickers (free text in v1), issue templates, reactions, cross-repo move, import from GitHub.

### Components

```
lib/issues/store.mjs        NEW — Store abstraction (LocalStore + future SidecarStore/InRepoStore)
lib/issues/sync.mjs         NEW (v1.1) — sidecar git sync (pull/commit/push, daemon heartbeat)
lib/bugs/grom.mjs           NEW — GromBugs extends BugProvider, backed by Store
lib/bugs/provider.mjs       extend contract: createBug, updateBug
lib/bugs/base.mjs           add `grom` to registry, includeDevflowIssues → includeGromIssues helper
lib/bugs/github.mjs         + createBug (gh issue create)
lib/bugs/forgejo.mjs        + createBug (REST)
lib/bugs/detail.mjs         + createBug (detail bugs create)
lib/config.mjs              + VALID_BUGS includes grom, issueSync + includeGromIssues, XDG_DATA_HOME helper
lib/overview.mjs            union grom issues even when primary != grom (like scan + includeGromIssues)
lib/state.mjs               no change (issues are not in state.json)
lib/server.mjs              + POST /api/issues/create, PATCH /api/issues/:id, POST /api/issues/:id/promote,
                              GET /api/issues/:id/comments?repo=
dashboard/js/bug-detail.js  prompt/context cards + Promote button + Generate wiring
dashboard/js/queue.js       New issue button + modal
dashboard/js/api.js         fetch helpers for issues
dashboard/styles/views/bug.css  prompt/context/promote styles (semantic vars only)
dashboard/styles/views/queue.css  new-issue modal styles
```

No changes to `lib/tasks/*` in v1 (issues close/reopen reuse `closeBugAndIssues`/`reopenBugAndIssues` — grom ids go through the Store). Sidecar daemon reuses `scan/store.mjs` lock + `state.mjs` atomicWrite patterns.

### State flow

```
Create (solo, v1):
  queue header "New issue" → openCreateIssueModal(repo)
    → title* (1..240), body (markdown), labels chips, priority (derived P1/P2/P3/none),
       assignee (text), milestone (text),
       collapsible "Agent prompt" (textarea, separate from body),
       "Attach context" (file picker from git ls-files + "include current diff" checkbox),
       checkbox "Also create on <tracker>" (hidden when tracker==detail, label shows actual tracker)
       + "✨ Generate" (reuses pr-generate one-shot agent: title → draft body)
    → POST /api/issues/create {repo, title, body, labels, priority, assignee, milestone, prompt, contextBundle, alsoCreateOnTracker}
      → server: validate repo/title, Store.create() → grom-N.json + counter.json (file-locked)
                if alsoCreateOnTracker → provider.createBug() in parallel (gh/forgejo/detail), save promotedTo link
                if issueSync.mode==sidecar → enqueue sync (commit, push on daemon tick)
      → 201 {issue} → toast + load({isAuto:true}) → queue shows grom-N immediately

List (overview):
  buildOverview(matched, config):
    primary = getBugSourceForRepo(repo) // may be grom
    pendingBugs = await primary.listBugs()
    if (getIncludeGromIssues(repo, config) && primary.name !== 'grom')
      pendingBugs.push(...await gromProvider.listBugs(repo)) // union, dedup by id
    pendingBugs.push(...scanStaged) // existing
    // stabilization: baseline includes grom count so transient devflow file drop doesn't flicker

Detail:
  bug-detail view shows Prompt card + Context bundle card above Conversation
  Promote button when !promotedTo → POST /api/issues/:id/promote {target?}
    → provider.createBug() + update local promotedTo + toast with link, optional close local as resolved
  Auto-fix button feeds prompt || body + contextBundle.files into agent (same as scan)
  Conversation: lazy <details> cached in _bugCommentsCache, capped 100 (reuse bug-detail parity)
```

### Data model

**XDG paths (new helper `getXdgDataHome()` like `getXdgConfigHome/CacheHome`):**

```
~/.local/share/grom/issues/<owner__repo>/     # LocalStore — durable (XDG_DATA_HOME, not cache)
  counter.json                 # {nextId: 43}
  grom-12.json
  grom-13.json

~/.local/share/grom/sync/<host>__<owner>__<repo>/  # Sidecar clone (v1.1)
  issues/<owner__repo>/grom-12.json

<repo>/.grom/issues/grom-12.json                # InRepoStore (v1.2)
```

Why file-per-issue, not one `issues.json` array? `git diff` readable, `git blame` useful, no JSON-array merge hell, sidecar/in-repo sync is just `git add`. Mirrors `scan/history.json` per-issue thinking.

**GromIssue:**

```ts
type GromIssue = {
  id: `grom-${number}`          // per-repo counter, stable for fix/grom-12 branch naming
  repo: "acme/app"              // owning repo
  title: string                 // 1..240, required
  body: string                  // markdown
  labels: string[]              // free-form, maps to priority via DEFAULT_PRIORITY_LABELS
  priority: "P1"|"P2"|"P3"|"none" // derived
  isSecurity: boolean
  assignee: string | null       // free text v1
  milestone: string | null      // free text v1
  status: "open"|"resolved"|"dismissed" // resolved = fixed, dismissed = won't fix
  closeReason: string | null
  prompt: string | null         // agentic sugar — fed to Auto-fix instead of body when present
  contextBundle: {
    files: { path: string, lines?: string }[] // from git ls-files picker
    diffBase?: string           // snapshot of git diff origin/main...HEAD when checkbox ticked
    logTail?: string
  } | null
  createdAt: string             // ISO
  updatedAt: string
  closedAt: string | null
  url: string                   // "" for local, filled after promote
  promotedTo: { source: "github"|"forgejo"|"detail", id: string, url: string } | null
  comments: { id: string, author: string, body: string, createdAt: string }[]
}
```

**Config:**

```js
// lib/config.mjs
VALID_BUGS = new Set(['detail','github','forgejo','grom'])
defaults: {
  bugs: 'github',
  issueSync: { mode: 'local', repo: null, intervalMinutes: 15 },
  includeGromIssues: true // union grom issues even when bugs != grom, like includeScmIssues
}
repos: {
  "acme/app": {
    bugs: 'grom', // optional — make grom primary
    issueSync: { mode: 'local|sidecar|in-repo', repo: 'acme/grom-issues', intervalMinutes: 15 },
    includeGromIssues: true
  }
}
```

**BugProvider contract:**

```js
// lib/bugs/provider.mjs
async createBug(repo, {title, body, labels, priority, assignee, milestone, prompt, contextBundle}, opts) -> {id, url, number?}
async updateBug(repo, bugId, {title, body, labels, assignee, milestone, prompt, contextBundle}, opts) -> {ok}
```

Implement for all 4 (cross-platform parity): `github` via `gh issue create`, `forgejo` via `POST /api/v1/repos/{repo}/issues`, `detail` via `detail bugs create`, `grom` via Store. `scan` returns neutral (no create).

**Store abstraction:**

```js
// lib/issues/store.mjs
export function getIssueStore(repoFullName, config) // returns LocalStore | SidecarStore | InRepoStore
// LocalStore: ~/.local/share/grom/issues/<key>/{counter.json, grom-*.json} — file-locked (scan/store pattern)
// SidecarStore: delegates to LocalStore + mirrors to sync clone/issues/<key>/, daemon pulls before list
// InRepoStore: reads both local and <repo>/.grom/issues/, writes to both when mode==in-repo, union deduped by id (newer updatedAt wins)
```

---

## 2. Key Interfaces & Edge Cases

### lib/issues/store.mjs (new, pure fs)

```js
export function getIssueStore(repo, config) -> Store
Store {
  async listIssues(repo) -> GromIssue[]          // readdir + JSON.parse, sort by createdAt desc, capped 200
  async getIssue(repo, id) -> GromIssue|null
  async createIssue(repo, data) -> GromIssue     // lock counter.json, alloc grom-N, atomicWrite grom-N.json, bump updatedAt
  async updateIssue(repo, id, patch) -> GromIssue // lock file, merge, atomicWrite
  async addComment(repo, id, body) -> Comment
  async closeIssue(repo, id, {state, reason}) -> GromIssue // status + closedAt
  async reopenIssue(repo, id) -> GromIssue
}
```

All use `execFile` never `exec`, `atomicWriteJson` (tmp+rename), per-issue `.lock` (2s stale, like `scan/store.mjs: withLock`).

### Provider createBug per forge

| Forge | Command / API | Notes |
|---|---|---|
| github | `gh issue create --repo <full> --title <title> --body <body> [--label <labels>]` | Parse number+url; labels comma-joined. Assignee via `gh issue edit --add-assignee` if needed (v1: skip). |
| forgejo | `POST {base}/api/v1/repos/<full>/issues` `{title, body, labels: [ids]}` | Needs label id resolve; v1 store label names, map on push. |
| detail | `detail bugs create <repo> --title <title> --body <body>` | Label/priority mapping via detail fields; prompt/contextBundle appended to body. |
| grom | Store.createIssue() | Counter + file, no network. |

Update flows through `closeBugAndIssues`/`reopenBugAndIssues` — grom ids dispatch to Store, not to external CLI.

### Server (lib/server.mjs)

```
POST /api/issues/create
  body {repo, title, body?, labels?, priority?, assignee?, milestone?, prompt?, contextBundle?, alsoCreateOnTracker?:bool}
  validate: repo/title required, title 1..240, repo known (via getMatchedRepos or findLocalRepos)
  201 {issue} + warning if alsoCreate failed (local still created)
  400 BAD_ARGS, 400 UNKNOWN_REPO, 500 PROVIDER_ERROR (stripHtml)

PATCH /api/issues/:id
  body {title?, body?, labels?, assignee?, milestone?, prompt?, contextBundle?}
  200 {issue}

POST /api/issues/:id/promote
  body {target?: github|forgejo|detail, closeLocal?: bool}
  → resolves target from repo's tracker (or explicit), provider.createBug(), saves promotedTo, optionally closes local as resolved
  200 {issue, promoted: {id, url}}, 409 ALREADY_PROMOTED

GET /api/issues/:id/comments?repo=
  cap 100, like GET /api/bugs/:id/comments — grom returns Store comments
```

All auth-gated same as `/api/overview` (loopback bypass, Bearer/`grom_token`).

### Sync (v1.1 sidecar, lib/issues/sync.mjs)

```
ensureSidecarClone(repo) // git clone if missing to ~/.local/share/grom/sync/<key>, git pull --rebase on tick
syncSidecar(repo) // copy LocalStore files → clone/issues/<key>/, git add, git commit -m "grom issues: <ids>" if diff, git push
```

Reuse `scan` daemon heartbeat: `daemon.json` `issuesSync` key `{pid, startedAt, lastPush, lastPull}`, pid-alive check, 15m interval (config `intervalMinutes`, 0 = manual only). Also commit-on-create (debounced 30s) so modal doesn't wait for push.

### Dashboard

```
queue header: "New issue" button (always) → openCreateIssueModal(repo)
  → title*, body, labels chips, priority, assignee/milestone text, prompt (collapsible), context attach (file picker + diff checkbox), "Also create on <tracker>" checkbox, "✨ Generate" (one-shot agent draft), submit → POST /api/issues/create → toast + load({isAuto:true})

bug-detail: Prompt card + Context bundle card above Conversation
  → Promote button when !promotedTo → POST /api/issues/:id/promote → toast with link
  → Auto-fix feeds prompt||body + contextBundle.files
  → Conversation lazy <details> in _bugCommentsCache (reuse bug-detail parity)
```

Styles in `dashboard/styles/views/bug.css` + `queue.css`, semantic vars only, BEM `--modifier` / `is-*`, no inline styles.

### Edge cases

| Case | Handling |
|---|---|
| No `~/.local/share/grom/issues` yet | Ensure on first create, counter starts at 1 |
| alsoCreateOnTracker + gh missing | Return warning, local issue still 201, toast "created locally — tracker push failed" |
| alsoCreate when tracker==detail | Checkbox hidden, no duplicate (per decision) |
| Sidecar repo not cloned / offline | Local write succeeds, daemon retries next tick, response warning "sync pending" |
| Sidecar push conflict | `git pull --rebase` first; on conflict newer `updatedAt` wins, log to `sync.log`, never 500 to user |
| In-repo mode but repo has no checkout | 400 `in-repo requires checkout` — fallback to local |
| Two devs create grom-12 concurrently via sidecar | Counter race → on pull, duplicate id → rename newer to next free id, log, no data loss |
| Cache clear | Issues survive (XDG_DATA_HOME, not cache) |
| Title too long / missing | 400 BAD_TITLE |
| DB future | Files remain source of truth; SQLite index would be derived cache (hybrid) — no migration needed |

---

## 3. Verification & Handoff

### Automated tests (npm test — node --test test/*.test.mjs)

| Suite | Proves |
|---|---|
| test/issues-store.test.mjs (new) | LocalStore create/list/get/update/close/reopen/comment, counter alloc, file-per-issue, atomic lock, XDG_DATA_HOME path |
| test/bugs-grom.test.mjs (new) | GromBugs provider implements BugProvider contract, createBug happy path + update + close, listBugs union, includeGromIssues flag |
| test/bugs-create.test.mjs (new) | One test per provider for createBug (github gh stub, forgejo fetch stub, detail exec stub, grom file stub) + missing CLI warning shape |
| test/server-issues.test.mjs (new) | POST /api/issues/create validation (title length, unknown repo), PATCH, promote 409, GET comments cap, auth gate |
| test/server-issues-sync.test.mjs (new, v1.1) | Sidecar sync: ensureClone, syncSidecar commit/push stubbed git, pull-before-list, conflict newer-wins |
| test/overview.test.mjs (add) | buildOverview unions grom issues when includeGromIssues true, dedup when primary==grom, stabilization includes grom count |
| test/config.test.mjs (add) | VALID_BUGS includes grom, issueSync validation, XDG_DATA_HOME helper, ensureDefaultConfig migration |

### Manual checklist (grom serve --port 4747)

1. Solo: `grom init` → create `grom-1` in `acme/app` with prompt+context → queue shows it, detail shows Prompt/Context cards, `✨ Generate` drafts body, `Also create on GitHub` unchecked → only local file in `~/.local/share/grom/issues/acme__app/grom-1.json`.
2. alsoCreate: create `grom-2` with "Also create on GitHub" checked → local `grom-2.json` has `promotedTo: {source:github, id:gh-123, url}`, GitHub issue #123 exists, queue shows both grom and gh ids without dup.
3. Promote: open `grom-1` → Promote → GitHub issue created, local `promotedTo` filled, toast with link, no duplicate on second Promote (409).
4. Primary switch: set `repos["acme/app"].bugs=grom` → overview primary is grom, `gh-123` still visible via `includeGromIssues` union (no disappearance).
5. Sidecar (v1.1): set `issueSync: {mode:sidecar, repo:acme/grom-issues}` → create `grom-3` → file appears in `~/.local/share/grom/sync/.../issues/acme__app/grom-3.json`, second dev `git pull` sees it. Offline → create `grom-4` succeeds locally, sync pending warning, push on next tick.
6. In-repo (v1.2): set `mode:in-repo` → create `grom-5` → file in `<repo>/.grom/issues/grom-5.json` + local share, `git status` shows untracked, normal `git push` syncs.
7. Close/reopen parity: close `grom-1` as dismissed with reason → status dismissed, comment added, queue prunes, reopen → reappears.
8. Cache clear: `rm -rf ~/.cache/grom` → `grom status --json` still shows grom issues (they're in `~/.local/share`).

### Artifacts

- This file: `docs/brainstorms/2026-11-11-grom-issues.md` (this spec)
- Implementation plan (next step via Plan agent) in dependency order:
  1. `lib/issues/store.mjs` + `lib/bugs/grom.mjs` + `lib/bugs/provider.mjs` contract + tests
  2. `lib/config.mjs` (VALID_BUGS, issueSync, XDG_DATA_HOME) + `lib/bugs/base.mjs` registry + `lib/overview.mjs` union + tests
  3. `lib/bugs/github|forgejo|detail` `createBug` + tests
  4. `lib/server.mjs` issues endpoints + tests
  5. Dashboard new-issue modal + detail prompt/context/promote + styles + manual checklist
  6. (v1.1) `lib/issues/sync.mjs` sidecar daemon + tests
  7. (v1.2) InRepoStore + union read + tests
  8. AGENTS.md + config.example.json + dashboard/js/config.js docs update

### Rollout order

LocalStore → provider contract → github/forgejo/detail createBug → server endpoints → dashboard (solo shippable) → sidecar sync → in-repo sync. Each step is independently testable; sidecar/in-repo are additive behind `issueSync.mode`.
