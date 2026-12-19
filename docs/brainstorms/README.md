# brainstorms

design notes and specs. each file opens with a date and a status line — that header is the source of truth for whether it's shipped, in progress, or still just an idea.

| file | what it's about |
|---|---|
| [2026-10-27-watch-ship-autofix.md](2026-10-27-watch-ship-autofix.md) | PR watchers, green-gated merge, ship, autofix CLI |
| [2026-10-27-worktree-lifecycle.md](2026-10-27-worktree-lifecycle.md) | worktree lifecycle — ship cleanup, `grom clean` |
| [2026-10-27-worktree-resume-sync.md](2026-10-27-worktree-resume-sync.md) | resume worktrees against current main |
| [2026-10-28-autofix-monitor.md](2026-10-28-autofix-monitor.md) | autofix monitor — PR opened → auto-watch → green → ship |
| [2026-10-28-code-health.md](2026-10-28-code-health.md) | code health — git, file split, state races, dead weight |
| [2026-10-28-smarter-next.md](2026-10-28-smarter-next.md) | smarter `next` — skip work already in flight |
| [2026-11-01-global-repo-selector.md](2026-11-01-global-repo-selector.md) | global repo selector |
| [2026-11-02-local-detail-scan.md](2026-11-02-local-detail-scan.md) | local detail scan — staged findings + progressive chunking |
| [config-left-nav-2026-11-01.md](config-left-nav-2026-11-01.md) | config left-nav redesign spec |
| [queue-cleanup-2026-11-01.md](queue-cleanup-2026-11-01.md) | queue page mono/sans + spacing cleanup (approach B) |
| [self-host-hardening-2026-11-02.md](self-host-hardening-2026-11-02.md) | self-host hardening |
| [2026-12-14-autonomy-profiles.md](2026-12-14-autonomy-profiles.md) | autonomy profiles (observe/assist/autopilot), deploy batching, per-issue ship override |
| [2026-12-17-pr-chaperone-approvals.md](2026-12-17-pr-chaperone-approvals.md) | PR chaperone watch loop, checked-in conventions, path-scoped approvals, agent-agnostic CLI /ship |
