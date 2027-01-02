import fs from 'node:fs';
import { ensureDefaultConfig, validateConfig, getConfigPath } from '../config.mjs';
import { findLocalRepos, matchRepos, getTrackedRepos, inferRepoFromCwd } from '../discover.mjs';
import { getBugSourceForRepo } from '../bugs/base.mjs';

function readVersion() {
	try {
		const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
		return pkg.version || '0.0.0';
	} catch {
		return '0.0.0';
	}
}

export const VERSION = readVersion();

export function printHelp() {
  console.log(`grom ${VERSION} — everything passes through: bugs → fix → PR → merge → deploy → close

Usage:
  grom status [--json] [--no-deploy-probe]
  grom bug list [--repo <owner/repo>|all] [--where <src>] [--json]
  grom bugs [--repo <owner/repo>|all] [--json]                      # alias for bug list
  grom bug show <id> [--repo <owner/repo>] [--where <src>] [--json]
  grom bug create [<repo>] --title "..." [--body "..."] [--label <l>] [--where <src>] [--also-create-on-tracker] [--json] [--dry-run]
  grom bug update [<repo>] <id> [--title "..."] [--body "..."] [--label <l>] [--where <src>] [--json] [--dry-run]
  grom bug comment <id> --body "msg" [--agent <name>] [--repo <owner/repo>] [--where <src>] [--json] [--dry-run]
  grom bug comments <id> [--repo <owner/repo>] [--where <src>] [--json]
  grom bug close <id> [--repo <owner/repo>] [--where <src>] [--state resolved|dismissed] [-m "reason"] [--delete-branch [<branch>]] [--json] [--dry-run] [--yes]
  grom bug reopen <id> [--repo <owner/repo>] [--where <src>] [-m "reason"] [--json] [--dry-run] [--yes]
  grom bug bulk-close <id...> [--repo <owner/repo>] [--where <src>] [--state resolved|dismissed] [-m "reason"] [--delete-branch [<branch>]] [--json] [--dry-run] [--yes]
  grom bug bulk-reopen <id...> [--repo <owner/repo>] [--where <src>] [-m "reason"] [--json] [--dry-run] [--yes]
  grom bug promote [<repo>] <id> [--close-local] [--json] [--dry-run]
  grom next [--json]
  grom worktree <bug_id> [--json] [--dry-run]
  grom merge <repo> <pr[,pr2...]> [--yes] [--dry-run] [--strategy squash|merge|rebase] [--force] [--delete-branch] [--deploy]
  grom pr create [<repo>] [--head <branch>] [--base <branch>] --title "..." [--body "..."] [--draft] [--push] [--dry-run] [--yes] [--json]
  grom pr close <repo> <pr[,pr2...]> [--delete-branch] [--close-issue] [--close-state dismissed|resolved] [-m|--body "reason"] [--dry-run] [--yes]
  grom pr reopen <repo> <pr[,pr2...]> [-m|--body "reason"] [--dry-run] [--yes]
  grom pr review <repo> <pr[,pr2...]> --request-changes|--approve|--comment -m "reason" [--dry-run] [--yes]
  grom pr comment <repo> <pr[,pr2...]> -m "message" [--agent <name>] [--dry-run] [--yes]
  grom chaperone <repo> <pr> [--max-rounds N] [--json]  # watch a PR and fix blockers (stop: grom chaperone stop <repo> <pr>)
  grom approvals <repo> <pr> [--dry-run] [--json]  # run the separate approver agent against .grom/approvals.json
  grom deploy [<repo>] [--yes] [--dry-run] [--env staging] [--env production] [--pending]
  grom close <bug_id> [--yes] [--dry-run] [--state resolved|dismissed]  # alias for bug close
  grom watch <repo> <pr> [--foreground] [--timeout 60m]
  grom jobs [--json]
  grom jobs kill <id> [--json]
  grom jobs ack <id> [--by <name>] [--json]  # acknowledge a task's human handoff
  grom jobs resolve <id> [--by <name>] [--resolution "text"] [--json]  # resolve a task's human handoff
  grom logs <id> [--tail] [--json]
  grom shell-log [--repo <owner/repo>] [--cmd <cmd>] [--q <text>] [--limit 500] [--json]
  grom discuss list [--json]  # discussion threads linked to work records
  grom discuss open <kind:owner/repo:id> --title "..." [--body "what needs deciding"] [--json]
  grom discuss show <thread-id> [--json]
  grom discuss comment <thread-id> -m "message" [--json]
  grom discuss resolve <thread-id> [-m "resolution"] [--by <name>] [--json]
  grom autofix <bug_id> [--autonomy observe|assist|autopilot] [--dry-run] [--json]
  grom autofix --next [N] [--repo <owner/repo>] [--autonomy <p>] [--concurrency 1-5] [--dry-run] [--json]
  grom autofix kill <bug_id> [--json]
  grom ship <repo> <pr> [--yes] [--dry-run] [--force] [--deploy] [--env staging] [--strategy squash|merge|rebase] [--delete-branch]
  grom clean [--yes] [--dry-run] [--force]
  grom repos [--json]
  grom serve [--port 4747] [--host 127.0.0.1] [restart|stop|status]
  grom doctor [--json]
  grom init [--force] [--json] [--track machine|team] [--storage local|in-repo|sidecar] [--sync-repo owner/repo] [--repos all|none|1,2] [--bugs <src>] [--scm <host>] [--agent <cli>] [--dry-run] [--yes]
  grom scan [--repo <owner/repo>] [--category <name>] [--dry-run] [--full] [--json]
  grom scan promote <id> [--repo <owner/repo>] [--to <provider>]
  grom scan dismiss <id> [--repo <owner/repo>] [--reason <r>]
  grom scan history --repo <owner/repo> [--json]

Options:
  --json        machine-readable output
  --dry-run     print what would run, don't mutate
  --yes         skip confirmation
  --force       override green gate (merge/ship) / prune error jobs (clean)
  --delete-branch  delete branch after merge (merge/ship)
  --deploy      deploy after a merge/bulk merge, or actually deploy (ship)
  --draft       create the PR as a draft (pr create)
  --push        push the head branch before creating the PR (pr create)
  --max-rounds  fix rounds the chaperone may run before waiting on a human (chaperone, default config/3)
  --by          who acknowledges or resolves a task handoff (jobs ack/resolve, default human)
  --resolution  note recorded when resolving a task handoff (jobs resolve)
  --foreground  run watcher in foreground (watch)
  --timeout     watcher timeout (e.g. 30m, 1h, default 60m)
  --tail        tail logs
  --where       bug source: detail|github|gitlab|forgejo|grom|monday|scan (default: from id prefix or repo config)
  --title       title for create/update
  --label       label (repeatable, comma-separated)
  --also-create-on-tracker  also create on the repo tracker when --where grom
  --close-local also close local grom issue after promote
  --repo       repo filter: defaults to the current directory's repo when omitted;
               pass 'all' to see every repo (list only)

Config: ${getConfigPath()}
`);
}

export function parseArgs(argv) {
  const args = argv.slice(2);
  const flags = { json: false, dryRun: false, yes: false, help: false, version: false, foreground: false, force: false, deploy: false, tail: false, deleteBranch: false, closeIssue: false, reviewEvent: null, body: '', where: null, title: null, head: null, base: null, draft: false, push: false, maxRounds: null, labels: [], alsoCreateOnTracker: false, closeLocal: false, limit: null, cmdFilter: null, query: null, env: [], agent: null, next: false, nextCount: null, autonomy: null, concurrency: null, pending: false, track: null, storage: null, syncRepo: null, bugs: null, scm: null, repos: null, by: null, resolution: null };
  const positionals = [];
  let port = 4747;
  let host = null;
  let repoFilter = null;
  let strategy = null;
  let probe = true;
  let closeState = 'resolved';
  let timeout = '60m';
  let interval = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') flags.json = true;
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--yes' || a === '-y') flags.yes = true;
    else if (a === '--help' || a === '-h') flags.help = true;
    else if (a === '--version' || a === '-v') flags.version = true;
    else if (a === '--no-deploy-probe') probe = false;
    else if (a === '--foreground') flags.foreground = true;
    else if (a === '--force') flags.force = true;
    else if (a === '--deploy') flags.deploy = true;
    else if (a === '--tail' || a === '--follow') flags.tail = true;
    else if (a === '--delete-branch') {
      // Only `bug close` / `bug bulk-close` document `--delete-branch [<branch>]`
      // with an optional value. Everywhere else (pr close, merge, ship) it is a
      // plain boolean, so never consume the next token there — otherwise short
      // flags like -y/-m (or positionals like o/r) get swallowed as a "branch".
      const sub = positionals[1];
      const withBranchValue = (positionals[0] === 'bug' || positionals[0] === 'bugs' || positionals[0] === 'issue')
        && (sub === 'close' || sub === 'bulk-close');
      const nxt = args[i + 1];
      if (withBranchValue && nxt && !nxt.startsWith('-')) {
        // heuristic: if next token looks like a branch (contains / or - or no spaces and not a known subcommand), consume it
        // but don't consume if next is an id (gh-*, bug_*, etc.) — those are positionals, not branches
        const isBugId = /^(gh-|forgejo-|grom-|scan-|bug_)/.test(nxt);
        const isSub = ['list','show','create','update','comment','comments','close','reopen','bulk-close','bulk-reopen','promote'].includes(nxt);
        if (!isBugId && !isSub) {
          flags.deleteBranch = nxt;
          i++;
        } else {
          flags.deleteBranch = true;
        }
      } else {
        flags.deleteBranch = true;
      }
    } else if (a.startsWith('--delete-branch=')) { const v = a.split('=').slice(1).join('='); flags.deleteBranch = v || true; }
    else if (a === '--close-issue') flags.closeIssue = true;
    else if (a === '--request-changes') flags.reviewEvent = 'REQUEST_CHANGES';
    else if (a === '--approve') flags.reviewEvent = 'APPROVE';
    else if (a === '--comment') flags.reviewEvent = 'COMMENT';
    else if (a === '-m' || a === '--body' || a === '--message') { flags.body = args[++i] || ''; }
    else if (a.startsWith('--body=')) { flags.body = a.split('=').slice(1).join('='); }
    else if (a.startsWith('--message=')) { flags.body = a.split('=').slice(1).join('='); }
    else if (a === '--close-state') { closeState = args[++i]; }
    else if (a.startsWith('--close-state=')) { closeState = a.split('=')[1]; }
    else if (a === '--agent') { flags.agent = args[++i] || null; }
    else if (a.startsWith('--agent=')) { flags.agent = a.split('=').slice(1).join('=') || null; }
    else if (a === '--timeout') { timeout = args[++i] || timeout; }
    else if (a.startsWith('--timeout=')) { timeout = a.split('=')[1]; }
    else if (a === '--interval') { interval = args[++i] || interval; }
    else if (a.startsWith('--interval=')) { interval = a.split('=')[1]; }
    else if (a === '--port') { port = parseInt(args[++i], 10) || 4747; }
    else if (a.startsWith('--port=')) { port = parseInt(a.split('=')[1], 10) || 4747; }
    else if (a === '--host') { host = args[++i] || host; }
    else if (a.startsWith('--host=')) { host = a.split('=')[1]; }
    else if (a === '--repo') { repoFilter = args[++i]; }
    else if (a.startsWith('--repo=')) { repoFilter = a.split('=')[1]; }
    else if (a === '--strategy') { strategy = args[++i]; }
    else if (a.startsWith('--strategy=')) { strategy = a.split('=')[1]; }
    else if (a === '--state') { closeState = args[++i]; }
    else if (a.startsWith('--state=')) { closeState = a.split('=')[1]; }
    else if (a === '--where' || a === '--source' || a === '--provider') { flags.where = args[++i] || null; }
    else if (a.startsWith('--where=')) { flags.where = a.split('=').slice(1).join('='); }
    else if (a.startsWith('--source=')) { flags.where = a.split('=').slice(1).join('='); }
    else if (a.startsWith('--provider=')) { flags.where = a.split('=').slice(1).join('='); }
    else if (a === '--title') { flags.title = args[++i] || ''; }
    else if (a.startsWith('--title=')) { flags.title = a.split('=').slice(1).join('='); }
    else if (a === '--head') { flags.head = args[++i] || null; }
    else if (a.startsWith('--head=')) { flags.head = a.split('=').slice(1).join('=') || null; }
    else if (a === '--base') { flags.base = args[++i] || null; }
    else if (a.startsWith('--base=')) { flags.base = a.split('=').slice(1).join('=') || null; }
    else if (a === '--max-rounds') { flags.maxRounds = parseInt(args[++i], 10) || null; }
    else if (a.startsWith('--max-rounds=')) { flags.maxRounds = parseInt(a.split('=')[1], 10) || null; }
    else if (a === '--by') { flags.by = args[++i] || null; }
    else if (a.startsWith('--by=')) { flags.by = a.split('=').slice(1).join('=') || null; }
    else if (a === '--resolution') { flags.resolution = args[++i] || null; }
    else if (a.startsWith('--resolution=')) { flags.resolution = a.split('=').slice(1).join('=') || null; }
    else if (a === '--draft') flags.draft = true;
    else if (a === '--push') flags.push = true;
    else if (a === '--label' || a === '--labels') { const v = args[++i] || ''; for (const p of String(v).split(',')) { const t = p.trim(); if (t) flags.labels.push(t); } }
    else if (a.startsWith('--label=')) { for (const p of a.split('=').slice(1).join('=').split(',')) { const t = p.trim(); if (t) flags.labels.push(t); } }
    else if (a.startsWith('--labels=')) { for (const p of a.split('=').slice(1).join('=').split(',')) { const t = p.trim(); if (t) flags.labels.push(t); } }
    else if (a === '--also-create-on-tracker' || a === '--also-on-tracker') { flags.alsoCreateOnTracker = true; }
    else if (a === '--close-local') { flags.closeLocal = true; }
    else if (a === '--category') { /* scan */ positionals.push(a); if (args[i+1] && !args[i+1].startsWith('--')) positionals.push(args[++i]); }
    else if (a.startsWith('--category=')) { positionals.push(a); }
    else if (a === '--full') { positionals.push(a); }
    else if (a === '--chunk') { positionals.push(a); if (args[i+1] && !args[i+1].startsWith('--')) positionals.push(args[++i]); }
    else if (a.startsWith('--chunk=')) { positionals.push(a); }
    else if (a === '--to') { positionals.push(a); if (args[i+1]) positionals.push(args[++i]); }
    else if (a.startsWith('--to=')) { positionals.push(a); }
    else if (a === '--reason') { positionals.push(a); if (args[i+1]) positionals.push(args[++i]); }
    else if (a.startsWith('--reason=')) { positionals.push(a); }
    else if (a === '--limit') { flags.limit = args[++i] ?? null; }
    else if (a.startsWith('--limit=')) { flags.limit = a.split('=').slice(1).join('='); }
    else if (a === '--pending') flags.pending = true;
    else if (a === '--next') {
      flags.next = true;
      const nxt = args[i + 1];
      if (nxt && /^\d+$/.test(nxt)) { flags.nextCount = nxt; i++; }
    }
    else if (a.startsWith('--next=')) { flags.next = true; flags.nextCount = a.split('=').slice(1).join('=') || null; }
    else if (a === '--autonomy') { flags.autonomy = args[++i] ?? null; }
    else if (a.startsWith('--autonomy=')) { flags.autonomy = a.split('=').slice(1).join('=') || null; }
    else if (a === '--concurrency') { flags.concurrency = args[++i] ?? null; }
    else if (a.startsWith('--concurrency=')) { flags.concurrency = a.split('=').slice(1).join('=') || null; }
    else if (a === '--env') { const v = args[++i] ?? ''; for (const p of String(v).split(',')) { const t = p.trim(); if (t) flags.env.push(t); } }
    else if (a.startsWith('--env=')) { for (const p of a.split('=').slice(1).join('=').split(',')) { const t = p.trim(); if (t) flags.env.push(t); } }
    else if (a === '--cmd') { flags.cmdFilter = args[++i] ?? null; }
    else if (a.startsWith('--cmd=')) { flags.cmdFilter = a.split('=').slice(1).join('='); }
    else if (a === '--q' || a === '--query') { flags.query = args[++i] ?? null; }
    else if (a.startsWith('--q=')) { flags.query = a.split('=').slice(1).join('='); }
    else if (a.startsWith('--query=')) { flags.query = a.split('=').slice(1).join('='); }
    else if (a === '--track') { flags.track = args[++i] || null; }
    else if (a.startsWith('--track=')) { flags.track = a.split('=').slice(1).join('=') || null; }
    else if (a === '--storage') { flags.storage = args[++i] || null; }
    else if (a.startsWith('--storage=')) { flags.storage = a.split('=').slice(1).join('=') || null; }
    else if (a === '--sync-repo') { flags.syncRepo = args[++i] || null; }
    else if (a.startsWith('--sync-repo=')) { flags.syncRepo = a.split('=').slice(1).join('=') || null; }
    else if (a === '--bugs') { flags.bugs = args[++i] || null; }
    else if (a.startsWith('--bugs=')) { flags.bugs = a.split('=').slice(1).join('=') || null; }
    else if (a === '--scm') { flags.scm = args[++i] || null; }
    else if (a.startsWith('--scm=')) { flags.scm = a.split('=').slice(1).join('=') || null; }
    else if (a === '--repos') { flags.repos = args[++i] || null; }
    else if (a.startsWith('--repos=')) { flags.repos = a.split('=').slice(1).join('=') || null; }
    else if (a.startsWith('--')) { console.error(`Unknown flag ${a}`); process.exit(1); }
    else positionals.push(a);
  }
  return { flags, positionals, port, host, repoFilter, strategy, probe, closeState, timeout, interval };
}

/**
 * Resolve the effective --repo filter. Explicit `--repo` wins. `--repo all`
 * means "no filter" (list everything) and skips inference. When omitted, infer
 * from the current directory's git origin (grom-22) and hint on stderr.
 * Returns null when there's nothing to filter on (current behavior unchanged).
 */
export async function resolveRepoFilter(repoFilter, config) {
  if (repoFilter != null && String(repoFilter).toLowerCase() === 'all') return null;
  if (repoFilter) return repoFilter;
  const inferred = await inferRepoFromCwd(config);
  if (inferred) console.error(`inferred repo ${inferred} from CWD (use --repo to override)`);
  return inferred;
}

/**
 * Same as resolveRepoFilter but for commands where a repo argument is required
 * (create/update/promote positional). Returns null when neither the positional
 * nor CWD yields one, so the caller can fall back to its existing usage() error.
 */
export async function resolveRepoArg(repoArg, config) {
  return resolveRepoFilter(repoArg || null, config);
}

export async function getMatchedRepos() {
  const config = ensureDefaultConfig();
  const errors = validateConfig(config);
  if (errors.length) {
    for (const e of errors) console.error(`config: ${e}`);
  }
  const localFindings = await findLocalRepos(config.scanRoots, config);
  // Detail vs hybrid: if defaults.bugs is detail, use detail's repo registry; otherwise use hybrid (config + discovered)
  const wantsDetailRegistry = config.defaults?.bugs === 'detail';
  let detailRepos = [];
  let detailAvailable = false;
  if (wantsDetailRegistry) {
    try {
      const { detailReposList } = await import('../bugs/detail.mjs');
      detailRepos = await detailReposList();
      detailAvailable = true;
    } catch (e) {
      detailAvailable = false;
      console.error(`detail source configured but detail CLI failed: ${e.message} — falling back to discovered repos`);
    }
  }

  if (wantsDetailRegistry && detailAvailable && detailRepos.length) {
    const { matched, gaps, ignored } = matchRepos(detailRepos, localFindings, config);
    const annotated = matched.map(m => ({
      ...m,
      scm: config.repos?.[m.fullName]?.scm || config.defaults?.scm || 'github',
      bugs: config.repos?.[m.fullName]?.bugs || config.defaults?.bugs || 'detail',
    }));
    return { config, detailRepos, matched: annotated, gaps, ignored, localFindings };
  }

  // Hybrid path: github (or other non-detail) — config + discovered
  const { matched, gaps, ignored } = getTrackedRepos(localFindings, config);
  if (matched._truncated) {
    console.error(`autoDiscover truncated: ${matched._totalDiscovered} discovered, showing ${matched.length - Object.keys(config.repos||{}).length} (maxAutoDiscovered=${config.defaults?.maxAutoDiscovered ?? 50}); set scanRoots or repos to narrow, or raise maxAutoDiscovered`);
  }
  // Detail repos not applicable in hybrid; keep empty array for compat
  return { config, detailRepos, matched, gaps, ignored, localFindings };
}
