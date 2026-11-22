# grom: issue id convention — repo keys + loud ambiguity

Brainstormed 2026-11-22. Status: design agreed, ready for the Plan agent. Issue: grom-54.

## The actual problem

Bug ids are a mess of half-overlapping namespaces. `gh-123` means one issue
per repo, so two repos can both have one. `grom-54` has the same problem now
that the local issue counter is per-repo — the original grom-54 body claimed
grom issues were global, which was true when the store lived at the top level,
but `counterPath(dir)` in `lib/issues/store.mjs` moved into each
`<owner__repo>/` dir and nobody revisited the claim. The only globally unique
id in the system is Detail's `bug_*`, which is also the one nobody has to
type from memory.

The machine-level defect is worse than the naming. `resolveBugRepo`
(`lib/autofix.mjs`) and `resolveBugAndRepo` (`lib/close.mjs`) do
first-match-wins across repos, and the bug→repo hint cache makes the first
answer sticky. A bare `gh-42` that lands on the wrong repo once keeps landing
there. For an agent that's the worst failure mode available: confident and
repeated.

What kept it hidden: bare ids barely exist in the machine paths. The skill
examples all pass `--repo`, MCP handlers take repo explicitly, queue output
always shows the repo next to the id, and closes-keywords in PR bodies are
repo-scoped by construction. Bare ids show up where humans write prose —
"fix gh-42" in chat, `GROM-21:` in a commit message. And zhephree/grom is the
live multi-source case: gh-51 and grom-54 both exist in one repo, and
`includeGromIssues` defaults true, so every repo carries at least two
numbering spaces.

## The decision

Two things, not one:

**Loud ambiguity.** A bare id matching multiple repos errors and lists them:
`gh-42 matches 3 repos: a/one, b/two, c/three — pass --repo or use a keyed id`.
The hint cache is only populated on unique resolution, explicit `--repo`, or a
keyed id. First-match-wins dies. This is worth doing even if the naming debate
never resolves.

**Keyed references, always source-tagged.** `MBED-gh-123`, `MBED-g-54`. No
sugar form, no "primary source may drop the tag." A bare `GROM-123` would put
the repo-key/tracker-prefix collision right back in play, undetectable — and
implicit defaults are exactly what trips agents. The grammar is the shape,
three tokens, so parsing never depends on casing or hidden state:

| Form | Example | Meaning |
|---|---|---|
| keyed | `MBED-gh-123`, `MBED-g-54`, `MBED-fj-12` | repo via key, then source tag + number |
| qualified fallback | `adafruit/asf4#gh-12` | repos with no key; also the maximally explicit form |
| legacy bare | `gh-123` | still accepted, new resolution rules |
| detail | `bug_*` | untouched, already unique |

Source tags: `gh`, `g`, `fj` (`scan` parses but never generates — scan
ids are ephemeral and always shown in per-repo context, so they display
bare). Three tokens = keyed, two tokens with a known source prefix = legacy.
Case-insensitive everywhere (agents type lowercase); stored and displayed
uppercase.

## Keys, two tiers

Explicit `repos[repo].key` — uppercase alnum, 2–5 chars, validated against
other explicit keys and the source tags — is the real vocabulary. I set keys
for repos I own and say them out loud. Derived keys are display-only chips for
auto-discovered repos: name part, strip non-alphanumerics, uppercase, truncate
to 5. If two repos derive the same key, both lose theirs and fall back to the
qualified form. No `MBED2` suffixes and no memorizing auto-keys — the
detail-tracked upstream crowd (mbedtls, nrfx, asf4) doesn't need keys at all
since their bugs come through as `bug_*`; if a supplementary source shows up
for one of them anyway, the derived chip is what covers it.

## Where it plugs in

- new `lib/repo-keys.mjs` (~100 lines): derive, collision fallback, key
  table, parse, format
- parse seams, all pre-existing: `resolveBugRepo` (`lib/autofix.mjs`),
  `resolveBugAndRepo` (`lib/close.mjs`), id args in `lib/cmd/bug.mjs` +
  bulk-close/bulk-reopen lists. MCP handlers already take `repo` + `id`, so no
  signature change — responses gain a `keyedId` so agents echo the canonical
  form
- `buildOverview` adds `key` per repo (one line) so the dashboard never
  derives; queue rows show the chip, bug detail gets a copy button for the
  canonical ref
- config surface per AGENTS.md: `repos[repo].key` in `config.example.json`,
  the dashboard repo-detail card, `validateConfig`, and the AGENTS.md Config
  section

## Non-goals

- No `GROM-123` sugar for a primary source. That's the ambiguity again, this
  time undetectable.
- No keyed forms in PR bodies. `Closes #123` is repo-scoped by construction
  and `closesToBugId` already handles it. PR bodies talk native.
- No renumbering. Nothing on disk moves; the key layer is references only.
- Not doing Linear-style central numbering now (one grom-minted sequence per
  repo, native numbers as attributes). It's the right shape if issueSync ships
  and grom becomes a real shared tracker — one number per bug, no source tags.
  The cost is a per-repo index with lifecycle problems (new repos, team sync,
  surviving reinstalls), two numbers per bug that agents still have to
  translate to close anything on GitHub, and both forms accepted at every
  id-taking surface. Revisit trigger: team sync actually shipping. Not before.

## Edge cases

- Repo rename shifts a derived key, so old prose refs break. Same as a Jira
  project rename; explicit keys are immune.
- A derived key equal to a source tag (`GH`) still parses — three-token shape
  — but `validateConfig` rejects explicit keys that collide with tags.
- One repo, same number, two sources: `MBED-gh-54` vs `MBED-g-54`. Distinct
  strings, which is the point. zhephree/grom is the live test case.
- The `GROM-21:` comments already in the codebase meant grom-21; under the
  new convention they read as repo-key refs. Stale but harmless — don't
  migrate anything.
- The hint cache gets the keyed/qualified form on keyed resolution — never
  the bare id, so a keyed lookup can't launder a multi-homed bare id into a
  sticky wrong-repo hint. Bare `gh-42` after `MBED-gh-42` still errors while
  both repos hold it; it resolves once it's genuinely unique.

## Effort

Loud ambiguity is a day: the resolve seams error on multi-match, hint cache
rules, tests asserting multi-repo bare-id behavior — nothing does today, which
is the gap this fills. The key layer is 2–3 focused sessions: helper, seams,
dashboard + config surfacing.
