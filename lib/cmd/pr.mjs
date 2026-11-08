import { ensureDefaultConfig } from '../config.mjs';
import { getScmProvider } from '../scm/base.mjs';
import { findLocalRepos, parseRemote, getScmForHost } from '../discover.mjs';
import { normalizePrState } from '../scm/base.mjs';

function usage() {
  console.error('Usage:');
  console.error('  devflow pr close <repo> <pr> [--delete-branch] [--close-issue] [--close-state dismissed|resolved] [-m|--body "reason"] [--dry-run] [--yes]');
  console.error('  devflow pr reopen <repo> <pr> [-m|--body "reason"] [--dry-run] [--yes]');
  console.error('  devflow pr review <repo> <pr> --request-changes|--approve|--comment -m "reason" [--dry-run] [--yes]');
  console.error('  Supports owner/repo:123 shorthand for <repo> <pr>.');
  process.exit(1);
}

function resolveRepoPr(repoArg, prArg) {
  if (prArg == null) {
    const m = String(repoArg || '').match(/^(.+\/.+):(\d+)$/);
    if (!m) usage();
    return { repo: m[1], pr: m[2] };
  }
  return { repo: repoArg, pr: String(prArg) };
}

async function resolveProvider(repo) {
  const config = ensureDefaultConfig();
  const perRepo = config.repos?.[repo]?.scm;
  if (perRepo) return { provider: getScmProvider(perRepo), config };
  try {
    const localFindings = await findLocalRepos(config.scanRoots, config);
    const m = localFindings.find(f => f.fullName === repo);
    if (m?.origin) {
      const parsed = parseRemote(m.origin, config);
      if (parsed?.host) return { provider: getScmProvider(getScmForHost(parsed.host, config)), config };
    }
  } catch {}
  return { provider: getScmProvider(config.defaults?.scm || 'github'), config };
}

function viewState(view) {
  const v = Array.isArray(view) ? view[0] : view;
  return { raw: v || {}, state: normalizePrState(v?.state) };
}

function bugIdOf(provider, view) {
  const v = Array.isArray(view) ? view[0] : view;
  return v?.detailBugId || (typeof provider.extractBugId === 'function' ? provider.extractBugId(v?.body || v?.description || '') : null);
}

export async function cmdPr(sub, repoArg, prArg, flags, closeState) {
  if (!['close', 'reopen', 'review'].includes(sub)) usage();
  const { repo, pr } = resolveRepoPr(repoArg, prArg);
  if (!repo || !pr) usage();
  const { provider } = await resolveProvider(repo);
  const body = flags.body || '';
  const closeLabel = provider.name === 'bitbucket' && sub === 'close' ? 'decline' : sub;

  if (sub === 'review') {
    const event = flags.reviewEvent || null;
    if (!event) {
      console.error('review needs one of --request-changes|--approve|--comment');
      process.exit(1);
    }
    if (event === 'REQUEST_CHANGES' && !String(body).trim()) {
      console.error('review --request-changes needs -m|--body "reason" (body required)');
      process.exit(1);
    }
    if (flags.dryRun) {
      const r = await provider.reviewPR(repo, pr, { event, body, dryRun: true });
      console.log(`[dry-run] ${r.cmd}`);
      return;
    }
    if (!flags.yes) {
      console.error(`${event === 'REQUEST_CHANGES' ? 'Request changes on' : event === 'APPROVE' ? 'Approve' : 'Comment on'} PR #${pr} in ${repo} ... use --yes to confirm`);
      const r = await provider.reviewPR(repo, pr, { event, body, dryRun: true });
      console.log(`Run: ${r.cmd}`);
      console.log('Re-run with --yes to execute.');
      process.exit(0);
    }
    const res = await provider.reviewPR(repo, pr, { event, body });
    if (flags.json) console.log(JSON.stringify(res, null, 2));
    else console.log(`PR #${pr}: reviewed (${res.reviewDecision || event}).`);
    return;
  }

  if (sub === 'reopen') {
    if (flags.dryRun) {
      const r = await provider.reopenPR(repo, pr, { comment: body || null, dryRun: true });
      console.log(`[dry-run] ${r.cmd}`);
      return;
    }
    if (!flags.yes) {
      console.error(`Reopen PR #${pr} in ${repo} ... use --yes to confirm`);
      const r = await provider.reopenPR(repo, pr, { comment: body || null, dryRun: true });
      console.log(`Run: ${r.cmd}`);
      console.log('Re-run with --yes to execute.');
      process.exit(0);
    }
    const res = await provider.reopenPR(repo, pr, { comment: body || null });
    if (res.alreadyOpen) {
      console.log(`PR #${pr} already open.`);
      return;
    }
    if (flags.json) console.log(JSON.stringify(res, null, 2));
    else console.log(`PR #${pr}: reopened.`);
    return;
  }

  // close
  const wantCloseIssue = !!flags.closeIssue;
  const state = closeState === 'resolved' ? 'resolved' : 'dismissed';
  const opts = { comment: body || null, deleteBranch: !!flags.deleteBranch };
  if (flags.dryRun) {
    const r = await provider.closePR(repo, pr, { ...opts, dryRun: true });
    console.log(`[dry-run] ${r.cmd}`);
    if (wantCloseIssue) console.log(`[dry-run] also close linked issue (bug_xxx → ${state}) if the PR has one`);
    return;
  }
  if (!flags.yes) {
    console.error(`${closeLabel === 'decline' ? 'Decline' : 'Close'} PR #${pr} in ${repo} ... use --yes to confirm`);
    const r = await provider.closePR(repo, pr, { ...opts, dryRun: true });
    console.log(`Run: ${r.cmd}`);
    if (wantCloseIssue) console.log(`Also: close linked issue → ${state} (if the PR has one)`);
    console.log('Re-run with --yes to execute.');
    process.exit(0);
  }
  const res = await provider.closePR(repo, pr, opts);
  if (res.warning) console.error(`warning: ${res.warning}`);
  if (wantCloseIssue) {
    let bugId = null;
    try {
      const view = await provider.getPR(repo, pr);
      bugId = bugIdOf(provider, view);
    } catch {}
    if (!bugId) {
      console.error(`warning: --close-issue passed but PR #${pr} has no linked bug id — closed PR only`);
    } else {
      const { closeBugAndIssues } = await import('../close.mjs');
      const cr = await closeBugAndIssues(bugId, state, { repo });
      if (flags.json) console.log(JSON.stringify({ ...res, closeResult: cr }, null, 2));
      else console.log(`PR #${pr}: ${res.alreadyClosed ? 'already closed' : 'closed'}${res.deletedBranch ? ' + branch deleted' : ''}; linked ${bugId} → ${state}.`);
      return;
    }
  }
  if (flags.json) console.log(JSON.stringify(res, null, 2));
  else if (res.alreadyClosed) console.log(`PR #${pr} already closed.`);
  else console.log(`PR #${pr}: closed${res.deletedBranch ? ' + branch deleted' : ''}.`);
}
