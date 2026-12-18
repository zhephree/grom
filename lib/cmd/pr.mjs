import { ensureDefaultConfig } from '../config.mjs';
import { getScmForRepo, getScmProvider, prLinkedBugId } from '../scm/base.mjs';
import { findLocalRepos, parseRemote } from '../discover.mjs';
import { normalizePrState } from '../scm/base.mjs';
import { resolveRepoArg } from './shared.mjs';

function usage() {
  console.error('Usage:');
  console.error('  grom pr create [<repo>] [--head <branch>] [--base <branch>] --title "..." [--body "..."] [--draft] [--push] [--dry-run] [--yes] [--json]  # repo defaults to CWD when omitted');
  console.error('  grom pr close <repo> <pr[,pr2...]> [--delete-branch] [--close-issue] [--close-state dismissed|resolved] [-m|--body "reason"] [--dry-run] [--yes]');
  console.error('  grom pr reopen <repo> <pr[,pr2...]> [-m|--body "reason"] [--dry-run] [--yes]');
  console.error('  grom pr review <repo> <pr[,pr2...]> --request-changes|--approve|--comment -m "reason" [--dry-run] [--yes]');
  console.error('  grom pr comment <repo> <pr[,pr2...]> -m "message" [--agent <name>] [--dry-run] [--yes]');
  console.error('  Supports owner/repo:123 shorthand for <repo> <pr> and comma-separated PR lists.');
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
  if (perRepo) return { provider: getScmForRepo(repo, config), config };
  try {
    const localFindings = await findLocalRepos(config.scanRoots, config);
    const m = localFindings.find(f => f.fullName === repo);
    if (m?.origin) {
      const parsed = parseRemote(m.origin, config);
      if (parsed?.host) return { provider: getScmForRepo(repo, config, { host: parsed.host }), config };
    }
    if (m?.host) return { provider: getScmForRepo(repo, config, { host: m.host }), config };
  } catch {}
  return { provider: getScmForRepo(repo, config), config };
}

function viewState(view) {
  const v = Array.isArray(view) ? view[0] : view;
  return { raw: v || {}, state: normalizePrState(v?.state) };
}

function bugIdOf(provider, view, opts = {}) {
  return prLinkedBugId(Array.isArray(view) ? view[0] : view, provider, opts);
}

function withPushHint(e) {
  if (e?.code === 'BRANCH_NOT_FOUND' && /isn't on the remote/.test(e.message || '')) e.message += ' (or pass --push)';
  return e;
}

async function cmdPrCreate(repoArg, flags = {}, repoFilter = null) {
  const config = ensureDefaultConfig();
  const title = String(flags.title || '').trim();
  if (!title) {
    console.error('create needs --title "..."');
    process.exit(1);
  }
  if (title.length > 240) {
    console.error('title must be 1..240 chars');
    process.exit(1);
  }
  const repo = await resolveRepoArg(repoArg || repoFilter || null, config);
  if (!repo) {
    console.error('could not determine repo — pass owner/repo or run from a checkout');
    process.exit(1);
  }
  const { fetchBranchesForRepo, assertBranchUsable } = await import('../server.mjs');
  let data = await fetchBranchesForRepo(repo, { awaitFetch: true, config });
  const repoPath = data.source === 'local' && data.path ? data.path : null;
  let head = String(flags.head || '').trim();
  const base = String(flags.base || data.defaultBranch || 'main').trim();
  if (!head) {
    if (!repoPath) {
      console.error(`no local checkout for ${repo} — pass --head <branch>`);
      process.exit(1);
    }
    const { currentBranch } = await import('../clean.mjs');
    head = String((await currentBranch(repoPath)) || '').trim();
    if (!head) {
      console.error('could not determine the current branch — pass --head <branch>');
      process.exit(1);
    }
  }
  if (head === base) {
    console.error(`head and base must differ (both are "${head}")`);
    process.exit(1);
  }
  const body = flags.body || '';
  const draft = !!flags.draft;
  const scmName = data.scm || 'github';
  const provider = getScmProvider(scmName, { config, repo, path: data.path || null });
  if (typeof provider.createPR !== 'function') {
    console.error(`${scmName} provider does not implement createPR`);
    process.exit(1);
  }
  const { assertPushableBranch, pushBranch, isAheadOfBase } = await import('../git/branches.mjs');
  if (flags.push) assertPushableBranch(head);
  const headEntry = (data.branches || []).find((b) => b.name === head);
  const willPush = !!(flags.push && headEntry?.pushed === false && headEntry.source === 'local' && repoPath);
  // Dry-run and the --yes preview validate against refs as if --push had run.
  const previewData = willPush
    ? { ...data, fetchOk: true, branches: data.branches.map((b) => (b.name === head ? { ...b, pushed: true } : b)) }
    : data;
  try {
    assertBranchUsable(previewData, head, base);
  } catch (e) {
    throw withPushHint(e);
  }
  if (repoPath) {
    try {
      if ((await isAheadOfBase(repoPath, head, base)) === false) {
        console.error(`${head} has no commits ahead of ${base} — nothing to compare (already merged or no changes)`);
        process.exit(1);
      }
    } catch {}
  } else if (headEntry && headEntry.aheadOfBase === false) {
    console.error(`${head} has no commits ahead of ${base} — nothing to compare`);
    process.exit(1);
  }
  if (flags.dryRun) {
    if (willPush) console.log(`[dry-run] git push origin ${head}`);
    const r = await provider.createPR(repo, { head, base, title, body: body || undefined, draft }, { dryRun: true, config });
    console.log(`[dry-run] ${r.cmd}`);
    return;
  }
  if (!flags.yes) {
    console.error(`Create PR ${head} → ${base} in ${repo} ... use --yes to confirm`);
    if (willPush) console.log(`Push: git push origin ${head}`);
    const r = await provider.createPR(repo, { head, base, title, body: body || undefined, draft }, { dryRun: true, config });
    console.log(`Run: ${r.cmd}`);
    console.log('Re-run with --yes to execute.');
    process.exit(0);
  }
  if (willPush) {
    console.log(`Pushing ${head} to origin ...`);
    await pushBranch(repoPath, head);
    data = await fetchBranchesForRepo(repo, { awaitFetch: true, config });
  }
  try {
    assertBranchUsable(data, head, base);
  } catch (e) {
    throw withPushHint(e);
  }
  console.log(`Creating PR ${head} → ${base} in ${repo} ... (Ctrl-C to cancel)`);
  const created = await provider.createPR(repo, { head, base, title, body: body || undefined, draft }, { config });
  if (created.warning) console.error(`warning: ${created.warning}`);
  const out = {
    ok: true,
    repo,
    scm: scmName,
    pr: {
      number: created.number ?? null,
      url: created.url || null,
      title: created.title || title,
      headRefName: created.headRefName || head,
      baseRefName: created.baseRefName || base,
      isDraft: !!created.isDraft,
      ...(created.warning ? { warning: created.warning } : {}),
    },
  };
  if (flags.json) console.log(JSON.stringify(out, null, 2));
  else console.log(`PR #${out.pr.number ?? '?'}: created${out.pr.url ? ` — ${out.pr.url}` : ''}`);
}

export async function cmdPr(sub, repoArg, prArg, flags, closeState, repoFilter) {
  if (sub === 'create') {
    if (prArg != null) usage();
    await cmdPrCreate(repoArg, flags, repoFilter);
    return;
  }
  if (!['close', 'reopen', 'review', 'comment'].includes(sub)) usage();
  const { repo, pr } = resolveRepoPr(repoArg, prArg);
  if (!repo || !pr) usage();
  const prs = String(pr).split(',').map(s => s.trim()).filter(Boolean);
  if (!prs.length) usage();
  if (sub === 'comment' && !String(flags.body || '').trim()) {
    console.error('comment needs -m|--body "message"');
    process.exit(1);
  }
  if (sub === 'review') {
    const event = flags.reviewEvent || null;
    if (!event) {
      console.error('review needs one of --request-changes|--approve|--comment');
      process.exit(1);
    }
    if (event === 'REQUEST_CHANGES' && !String(flags.body || '').trim()) {
      console.error('review --request-changes needs -m|--body "reason" (body required)');
      process.exit(1);
    }
  }
  if (prs.length > 1 && !flags.yes && !flags.dryRun && sub !== 'comment') {
    const { provider } = await resolveProvider(repo);
    const closeLabel = typeof provider.normalizeActionLabel === 'function' ? provider.normalizeActionLabel(sub) : sub;
    console.error(`${closeLabel === 'decline' ? 'Decline' : sub === 'close' ? 'Close' : sub === 'reopen' ? 'Reopen' : 'Review'} ${prs.length} PRs in ${repo} ... use --yes to confirm`);
    for (const single of prs) {
      try {
        const r = sub === 'review'
          ? await provider.reviewPR(repo, single, { event: flags.reviewEvent, body: flags.body || '', dryRun: true })
          : sub === 'reopen'
            ? await provider.reopenPR(repo, single, { comment: flags.body || null, dryRun: true })
            : await provider.closePR(repo, single, { comment: flags.body || null, deleteBranch: !!flags.deleteBranch, dryRun: true });
        console.log(`Run: ${r.cmd}`);
      } catch (e) {
        console.log(`PR #${single}: dry-run failed — ${e.message || e}`);
      }
    }
    console.log('Re-run with --yes to execute.');
    process.exit(0);
  }
  if (prs.length === 1) {
    await cmdPrSingle(sub, repo, prs[0], flags, closeState);
    return;
  }
  let ok = 0, fail = 0;
  for (const single of prs) {
    try {
      await cmdPrSingle(sub, repo, single, flags, closeState);
      ok++;
    } catch (e) {
      console.error(`PR #${single}: ${e.message || e}`);
      fail++;
    }
  }
  console.log(`\nBulk ${sub}: ${ok} succeeded, ${fail} failed of ${prs.length}`);
  if (fail) process.exit(1);
}

async function cmdPrSingle(sub, repo, pr, flags, closeState) {
  const { provider, config } = await resolveProvider(repo);
  const body = flags.body || '';
  const closeLabel = typeof provider.normalizeActionLabel === 'function' ? provider.normalizeActionLabel(sub) : sub;

  if (sub === 'comment') {
    const { commentOnPr } = await import('../scm/base.mjs');
    const { normalizeAgentName } = await import('../issues/author.mjs');
    const agentName = normalizeAgentName(flags.agent);
    if (flags.dryRun) {
      console.log(`[dry-run] comment on PR #${pr} in ${repo}: ${JSON.stringify(body.slice(0, 120))}${agentName ? ` (agent: ${agentName})` : ''}`);
      return;
    }
    if (!flags.yes) {
      console.error(`Comment on PR #${pr} in ${repo} ... use --yes to confirm`);
      console.log(`Would post: ${body.slice(0, 200)}`);
      console.log('Re-run with --yes to execute.');
      process.exit(0);
    }
    const out = await commentOnPr({ repo, prNum: pr, body, agent: agentName, config });
    if (flags.json) console.log(JSON.stringify(out, null, 2));
    else console.log(`PR #${pr}: commented.`);
    return;
  }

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
      bugId = bugIdOf(provider, view, { config, repo });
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
