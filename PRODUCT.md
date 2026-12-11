# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Geoffrey, personally, is the primary user today: a single developer running grom daily across his own repos, tired of checking five places to answer "what needs attention." Two expansions are planned but not yet real: open-sourcing to other individual developers, and use by his small team at his day job. How that team would run grom (everyone locally vs. one shared instance) is undecided.

## Product Purpose

grom is a one-place queue for bugs → fix → PR → merge → deploy → close. It joins a bug source and a code host, matches those repos to local checkouts, and tells the user what's next. Success means `grom next` or `grom status` answers "what needs attention" in one run, without hopping across trackers, hosts, and deploys.

## Positioning

The join across sources: any bug source (detail / github / gitlab / forgejo / local grom store / scan findings) × any code host (github / gitlab / bitbucket / forgejo) × local checkouts × deploy state, resolved into one prioritized queue. The cross-product match — not any single tracker view — is the part a neighboring tool couldn't truthfully copy.

## Operating Context

- CLI-first daily use (`grom next`, `grom ship`) plus an optional dashboard served by `grom serve`, loopback by default (127.0.0.1:4747).
- Config at `~/.config/grom/config.json` (XDG-aware); cache/state at `~/.cache/grom`; local checkouts discovered under `scanRoots`.
- Depends on host CLIs on the user's path (`gh`, `glab`, `bkt`, optional `detail`); AI CLI agents (opencode, claude, codex, aider, gemini, cursor) run the autofix jobs.
- Self-hosted: optional bearer/cookie token auth (`serve.token` / `GROM_TOKEN`) with a loopback bypass for local CLI. Never a hosted multi-tenant service.
- Design notes live in `docs/brainstorms/`; one-time fix write-ups in `FIXES.md`; standing rules in `AGENTS.md`.
- Pre-release: no backward-compat guarantees yet — breaking changes to config, cache, or APIs are expected; optimize for the cleanest design, not migration shims.

## Capabilities and Constraints

- Lifecycle coverage today: queue/status, worktrees, autofix, PR create/merge/close/review (incl. merge-when-green), deploy (ssh-pull / docker / script / none), watch, ship, scan with a verifier, background tasks, an MCP endpoint, and the dashboard SPA.
- Per-repo config lets any bug source pair with any code host; defaults are `bugs=github` + `scm=github` so a fresh clone works with just `gh`.
- Confirmed constraints:
  - Fully offline dashboard — no CDN or external requests; self-hosted fonts, vendored JS.
  - Local/self-hosted only — loopback by default with optional token auth.
  - JavaScript, not TypeScript, indefinitely; an eventual build step is acceptable if it earns its keep.
  - Node >= 20, plain ESM today.
- Open decision: team deployment model (everyone runs grom locally vs. one shared instance). Local/self-hosted is the confirmed default until that's decided.
- Terminology worth keeping: bug vs. issue, keyed id refs (`MBED-GH-123`), priority P1–P3, scan categories (dead-code, doc-drift, security, a11y, defects), `ship` as the happy path.

## Brand Commitments

- Name: grom — "a young rider learning the break"; short for grommet, "the eyelet everything passes through." Tagline: "everything passes through."
- Existing copy (README, docs) is lowercase, casual, first-person, and honest about reasoning. Treat it as the incumbent voice until the user says otherwise.

## Evidence on Hand

- README.md (positioning, command surface, provider matrix), AGENTS.md (architecture and conventions), SECURITY.md, config.example.json.
- ~50 design notes in `docs/brainstorms/` (dark mode, priority palette, command palette, scan, PR lifecycle, and more).
- Test suite: several hundred `node:test` cases (README: 641 tests / 141 suites; AGENTS.md: 593 — counts drift between the two).
- UI critique harness: `scripts/ui-critique/` with `npm run ui:critique` (Playwright captures + critique report).
- Absences future work must not fabricate: no testimonials, customers, press, case studies, benchmarks, or published npm package. No DESIGN.md yet — a visual world exists in the code but is not recorded as an authority.

## Product Principles

1. The join is the product — strengthen the bug source × host × local checkout × deploy match instead of adding another place to check.
2. One run answers the question — success is `grom next` / `grom status` telling the user what needs attention.
3. Offline and local first — the dashboard works with no network, and grom never becomes a hosted service.
4. Cross-provider parity — a capability added to one bug source or code host lands on all of them through the provider seam, same contract, same tests.
5. Cleanest design over shims — pre-release, breaking changes are allowed; no speculative back-compat layers.

## Accessibility & Inclusion

WCAG 2.2 AA is the target for dashboard work (confirmed). Conventions already in the dashboard to preserve: keyboard paths, live regions, reduced-motion and forced-colors support, and light/dark theming.
