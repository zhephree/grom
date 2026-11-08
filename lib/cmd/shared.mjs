import { ensureDefaultConfig, validateConfig, getConfigPath } from '../config.mjs';
import { findLocalRepos, matchRepos, getTrackedRepos } from '../discover.mjs';
import { getBugSourceForRepo } from '../bugs/base.mjs';

export const VERSION = '0.1.0';

export function printHelp() {
  console.log(`devflow ${VERSION} — one place for bugs → fix → PR → merge → deploy → close

Usage:
  devflow status [--json] [--no-deploy-probe]
  devflow bugs [--repo <owner/repo>] [--json]
  devflow next [--json]
  devflow worktree <bug_id> [--json] [--dry-run]
  devflow merge <repo> <pr[,pr2...]> [--yes] [--dry-run] [--strategy squash|merge|rebase] [--force] [--delete-branch]
  devflow pr close <repo> <pr[,pr2...]> [--delete-branch] [--close-issue] [--close-state dismissed|resolved] [-m|--body "reason"] [--dry-run] [--yes]
  devflow pr reopen <repo> <pr[,pr2...]> [-m|--body "reason"] [--dry-run] [--yes]
  devflow pr review <repo> <pr[,pr2...]> --request-changes|--approve|--comment -m "reason" [--dry-run] [--yes]
  devflow deploy <repo> [--yes] [--dry-run]
  devflow close <bug_id> [--yes] [--dry-run] [--state resolved|dismissed]
  devflow watch <repo> <pr> [--foreground] [--timeout 60m]
  devflow jobs [--json]
  devflow jobs kill <id> [--json]
  devflow logs <id> [--tail] [--json]
  devflow autofix <bug_id> [--dry-run] [--json]
  devflow autofix kill <bug_id> [--json]
  devflow ship <repo> <pr> [--yes] [--dry-run] [--force] [--deploy] [--strategy squash|merge|rebase] [--delete-branch]
  devflow clean [--yes] [--dry-run] [--force]
  devflow repos [--json]
  devflow serve [--port 4747] [--host 127.0.0.1] [restart|stop|status]
  devflow doctor [--json]
  devflow init [--force] [--json]
  devflow scan [--repo <owner/repo>] [--category <name>] [--dry-run] [--full] [--json]
  devflow scan promote <id> [--repo <owner/repo>] [--to <provider>]
  devflow scan dismiss <id> [--repo <owner/repo>] [--reason <r>]
  devflow scan history --repo <owner/repo> [--json]

Options:
  --json        machine-readable output
  --dry-run     print what would run, don't mutate
  --yes         skip confirmation
  --force       override green gate (merge/ship) / prune error jobs (clean)
  --delete-branch  delete branch after merge (merge/ship)
  --deploy      actually deploy (ship only, otherwise hint)
  --foreground  run watcher in foreground (watch)
  --timeout     watcher timeout (e.g. 30m, 1h, default 60m)
  --tail        tail logs

Config: ${getConfigPath()}
`);
}

export function parseArgs(argv) {
  const args = argv.slice(2);
  const flags = { json: false, dryRun: false, yes: false, help: false, version: false, foreground: false, force: false, deploy: false, tail: false, deleteBranch: false, closeIssue: false, reviewEvent: null, body: '' };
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
    else if (a === '--delete-branch') flags.deleteBranch = true;
    else if (a === '--close-issue') flags.closeIssue = true;
    else if (a === '--request-changes') flags.reviewEvent = 'REQUEST_CHANGES';
    else if (a === '--approve') flags.reviewEvent = 'APPROVE';
    else if (a === '--comment') flags.reviewEvent = 'COMMENT';
    else if (a === '-m' || a === '--body' || a === '--message') { flags.body = args[++i] || ''; }
    else if (a.startsWith('--body=')) { flags.body = a.split('=').slice(1).join('='); }
    else if (a.startsWith('--message=')) { flags.body = a.split('=').slice(1).join('='); }
    else if (a === '--close-state') { closeState = args[++i]; }
    else if (a.startsWith('--close-state=')) { closeState = a.split('=')[1]; }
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
    else if (a === '--category') { /* scan */ positionals.push(a); if (args[i+1] && !args[i+1].startsWith('--')) positionals.push(args[++i]); }
    else if (a.startsWith('--category=')) { positionals.push(a); }
    else if (a === '--full') { positionals.push(a); }
    else if (a === '--chunk') { positionals.push(a); if (args[i+1] && !args[i+1].startsWith('--')) positionals.push(args[++i]); }
    else if (a.startsWith('--chunk=')) { positionals.push(a); }
    else if (a === '--to') { positionals.push(a); if (args[i+1]) positionals.push(args[++i]); }
    else if (a.startsWith('--to=')) { positionals.push(a); }
    else if (a === '--reason') { positionals.push(a); if (args[i+1]) positionals.push(args[++i]); }
    else if (a.startsWith('--reason=')) { positionals.push(a); }
    else if (a.startsWith('--')) { console.error(`Unknown flag ${a}`); process.exit(1); }
    else positionals.push(a);
  }
  return { flags, positionals, port, host, repoFilter, strategy, probe, closeState, timeout, interval };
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
