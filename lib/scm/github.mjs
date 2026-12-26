import { execFileLogged as execFileAsync } from '../exec.mjs';
import { ScmProvider, stripMarkdownCode, normalizePrAuthor, normalizePrLabels } from './provider.mjs';
import { ensureLabels } from './labels.mjs';

const PR_FIELDS = 'number,title,author,headRefName,baseRefName,body,labels,statusCheckRollup,mergeable,reviewDecision,updatedAt,url,state,isDraft,autoMergeRequest,mergeCommit';

function normalizeGhPr(pr) {
  return {
    ...pr,
    branch: pr.headRefName,
    ci: deriveCi(pr.statusCheckRollup),
    author: normalizePrAuthor(pr.author),
    labels: normalizePrLabels(pr.labels),
    detailBugId: extractBugId(pr.body),
    linkedIssueIds: extractClosesIssueIds(pr.body),
    autoMergeEnabled: !!pr.autoMergeRequest,
    // the commit this PR landed as — a deploy comparison needs it to answer
    // "is what's live the thing I merged", not just "is something live"
    mergeSha: pr.mergeCommit?.oid || (typeof pr.mergeCommit === 'string' ? pr.mergeCommit : null)
  };
}

export async function ghPrList(repoFullName, opts = {}) {
  // R1 fix: `gh pr list` defaults to 30 items, so `--state all` alone paged
  // out older OPEN scan PRs (e.g. 504comedy #657..669 sat behind #670..699
  // MERGED/CLOSED and the dashboard showed OPEN 0). Fetch open (up to 100)
  // plus the 30 most recent overall (so overview auto-close still sees
  // MERGED/CLOSED) and merge dedup by number. openPRs is therefore "all
  // open + recent", not just open — callers filter state==OPEN for the queue.
  const execFn = opts.execFn || ((args) => execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024 }));
  const openArgs = ['pr', 'list', '--repo', repoFullName, '--state', 'open', '--limit', String(opts.limitOpen ?? 100), '--json', PR_FIELDS];
  // recentFields lets callers that only need the state/head/time slice
  // (branches endpoint merged-PR suppression) skip the heavy payload.
  const recentArgs = ['pr', 'list', '--repo', repoFullName, '--state', 'all', '--limit', String(opts.limitRecent ?? 30), '--json', opts.recentFields || PR_FIELDS];
  let open = null;
  let recent = null;
  try {
    open = JSON.parse((await execFn(openArgs)).stdout);
  } catch {}
  // openOnly skips the second "recent 30" call — the branches picker only needs
  // open-PR heads for annotation, and one fewer gh round trip matters there.
  // Overview and everything else still fetches both.
  if (!opts.openOnly) {
    try {
      recent = JSON.parse((await execFn(recentArgs)).stdout);
    } catch (e) {
      if (open === null) throw e;
    }
  }
  const byNumber = new Map();
  for (const pr of [...(open || []), ...(recent || [])]) {
    const key = pr.number ?? pr.id;
    if (!byNumber.has(key)) byNumber.set(key, pr);
  }
  return [...byNumber.values()].map(normalizeGhPr);
}

export async function ghPrReady(repoFullName, prNumber) {
  const { stdout, stderr } = await execFileAsync('gh', ['pr', 'ready', String(prNumber), '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
  return { stdout, stderr };
}

export async function ghPrDiff(repoFullName, prNumber, opts = {}) {
  const execFn = opts.execFn || ((args) => execFileAsync('gh', args, { maxBuffer: 20 * 1024 * 1024 }));
  try {
    const { stdout } = await execFn(['pr', 'diff', String(prNumber), '--repo', repoFullName]);
    return stdout;
  } catch (e) {
    const stderr = (e.stderr || '').toString();
    const msg = (stderr || e.message || '').toString();
    if (/too_large|exceeded the maximum|HTTP 406|diff.*too large/i.test(msg)) {
      const err = new Error('diff too large — GitHub caps PR diffs at 20,000 lines, view the files on GitHub instead');
      err.code = 'DIFF_TOO_LARGE';
      err.stderr = stderr;
      throw err;
    }
    if (/maxBuffer|stdout maxBuffer/i.test(e.message || '')) {
      const err = new Error('diff too large to load — view the files on GitHub instead');
      err.code = 'DIFF_TOO_LARGE';
      err.stderr = stderr;
      throw err;
    }
    throw e;
  }
}

export async function ghPrView(repoFullName, prNumber) {
  const { stdout } = await execFileAsync('gh', ['pr', 'view', String(prNumber), '--repo', repoFullName, '--json', 'number,title,author,body,labels,headRefName,baseRefName,mergeable,reviewDecision,statusCheckRollup,url,state,isDraft,autoMergeRequest,mergeCommit,updatedAt'], { maxBuffer: 5 * 1024 * 1024 });
  const v = JSON.parse(stdout);
  if (v && typeof v === 'object') {
    if (!('autoMergeEnabled' in v)) v.autoMergeEnabled = !!v.autoMergeRequest;
    v.author = normalizePrAuthor(v.author);
    v.labels = normalizePrLabels(v.labels);
    v.mergeSha = v.mergeCommit?.oid || (typeof v.mergeCommit === 'string' ? v.mergeCommit : null);
  }
  return v;
}

export async function ghPrAddLabels(repoFullName, prNumber, labels, opts = {}) {
  const list = (Array.isArray(labels) ? labels : [labels]).filter(Boolean).map(String);
  if (!list.length) return { applied: true, labels: [] };
  if (opts.dryRun) return { dryRun: true, cmd: `gh pr edit ${prNumber} --repo ${repoFullName} ${list.map((l) => `--add-label ${l}`).join(' ')}` };
  await ensureLabels('github', repoFullName, list, opts);
  const execFn = opts.execFn || ((args) => execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }));
  await execFn(['pr', 'edit', String(prNumber), '--repo', repoFullName, ...list.flatMap((l) => ['--add-label', l])]);
  return { applied: true, labels: list };
}

export async function ghPrMerge(repoFullName, prNumber, strategy = 'squash', opts = {}) {
  const flag = strategy === 'merge' ? '--merge' : strategy === 'rebase' ? '--rebase' : '--squash';
  const args = ['pr', 'merge', String(prNumber), '--repo', repoFullName, flag];
  if (opts.auto) args.push('--auto');
  if (opts.deleteBranch) args.push('--delete-branch');
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const execFn = opts.execFn || ((a) => execFileAsync('gh', a, { maxBuffer: 5 * 1024 * 1024, timeout: 30000 }));
  const attempt = async () => execFn(args);
  try {
    const { stdout, stderr } = await attempt();
    return { stdout, stderr };
  } catch (e) {
    const msg = e.stderr ? e.stderr.toString() : (e.message || '');
    const isStack = /part of a stack|asynchronous merge/i.test(msg);
    if (isStack) {
      try {
        return await ghPrMergeAsync(repoFullName, prNumber, strategy, opts);
      } catch (ae) {
        // if async fallback also failed, throw the more informative error
        const aMsg = ae.stderr ? ae.stderr.toString() : (ae.message || '');
        // prefer async error if it has detail, otherwise original
        if (aMsg && !/part of a stack/i.test(aMsg)) throw ae;
        throw e;
      }
    }
    if (/504|Unicorn|Gateway Timeout|Something went wrong while executing your query/i.test(msg)) {
      await new Promise(r=> setTimeout(r, 2500));
      try {
        const { stdout, stderr } = await attempt();
        return { stdout, stderr };
      } catch (e2) {
        e2.message = e2.message + (ScmProvider.isTransientMergeError(msg) ? ' (after 1 retry for transient GitHub error)' : ' (after 1 retry)');
        throw e2;
      }
    }
    throw e;
  }
}

async function ghPrMergeAsync(repoFullName, prNumber, strategy = 'squash', opts = {}) {
  const mergeMethod = strategy === 'merge' ? 'merge' : strategy === 'rebase' ? 'rebase' : 'squash';
  const apiArgs = ['api', '--method', 'PUT', `repos/${repoFullName}/pulls/${prNumber}/merge-async`, '-f', `merge_method=${mergeMethod}`];
  let headRef = null;
  let prView = null;
  try {
    prView = await ghPrView(repoFullName, prNumber);
    headRef = prView.headRefName || null;
    if (prView.isDraft) {
      const err = new Error(`PR #${prNumber} is a draft — mark ready for review first (gh pr ready ${prNumber} --repo ${repoFullName})`);
      err.stderr = `PR is draft`;
      throw err;
    }
  } catch (e) {
    if (/is a draft/i.test(e.message || '')) throw e;
  }
  let stdout = '';
  let data = null;
  try {
    const res = await execFileAsync('gh', apiArgs, { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
    stdout = res.stdout || '';
    try { data = JSON.parse(stdout); } catch {}
  } catch (e) {
    const out = (e.stdout || '').toString();
    const errStr = (e.stderr || '').toString();
    const combined = (out + '\n' + errStr).trim();
    // try to extract structured message from JSON in stdout
    let parsedMsg = null;
    try { const j = JSON.parse(out); if (j?.details?.message) parsedMsg = j.details.message; else if (j?.message) parsedMsg = j.message; } catch {}
    if (!parsedMsg) try { const je = JSON.parse(errStr); if (je?.details?.message) parsedMsg = je.details.message; else if (je?.message) parsedMsg = je.message; } catch {}
    const m = parsedMsg || combined || e.message || '';
    // 409 means already enqueued — treat as accepted, poll for completion
    if (/409|already.*(merge|enqueued)/i.test(combined) || /409|already.*(merge|enqueued)/i.test(m)) {
      try { data = JSON.parse(out || '{}'); } catch {}
      stdout = out || m;
    } else {
      if (parsedMsg && /draft/i.test(parsedMsg)) {
        const friendly = `PR #${prNumber} is a draft — mark ready for review first (gh pr ready ${prNumber} --repo ${repoFullName})`;
        const err2 = new Error(friendly);
        err2.stderr = friendly + (parsedMsg ? `: ${parsedMsg}` : '');
        err2.stdout = out;
        throw err2;
      }
      const friendly = parsedMsg ? `async merge failed: ${parsedMsg}` : `async merge failed: ${combined.slice(0, 800) || errStr.slice(0,800)}`;
      e.message = friendly;
      e.stderr = friendly;
      e.stdout = out;
      throw e;
    }
  }
  // poll for merged status — async merge runs in background (202) or queue
  for (let i = 0; i < 15; i++) {
    await new Promise(r => setTimeout(r, 2000));
    try {
      const prInfo = await ghPrView(repoFullName, prNumber);
      if (String(prInfo.state).toUpperCase() === 'MERGED') {
        if (opts.deleteBranch && headRef) {
          try { await execFileAsync('gh', ['api', '--method', 'DELETE', `repos/${repoFullName}/git/refs/heads/${headRef}`], { maxBuffer: 2 * 1024 * 1024, timeout: 10000 }); } catch {}
        }
        return { stdout: stdout || 'merged via async API (stack)', stderr: '', async: true, data };
      }
    } catch {}
  }
  // still pending after ~30s — return as accepted; caller/server will re-check via PR view
  return { stdout: stdout || 'merge-async accepted (polling timeout, still pending)', stderr: '', async: true, pending: true, data };
}

export async function ghPrDisableAuto(repoFullName, prNumber, opts = {}) {
  const args = ['pr', 'merge', String(prNumber), '--repo', repoFullName, '--disable-auto'];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const execFn = opts.execFn || ((a) => execFileAsync('gh', a, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }));
  const { stdout } = await execFn(args);
  return { stdout, disabled: true };
}

export async function ghPrRerun(repoFullName, prNumber, opts = {}) {
  // Re-run the failed checks for a PR via the latest workflow run on its
  // head branch. dryRun cannot know the run id (runtime data), so it
  // returns the resolving commands plus the rerun shape.
  const listArgs = ['run', 'list', '--repo', repoFullName, '--branch', opts.headBranch || '', '-L', '1', '--json', 'databaseId,status'];
  const rerunShape = `gh run rerun <run-id> --failed --repo ${repoFullName}`;
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${listArgs.join(' ')} && ${rerunShape}` };
  const execFn = opts.execFn || ((a) => execFileAsync('gh', a, { maxBuffer: 5 * 1024 * 1024, timeout: 30000 }));
  let head = opts.headBranch || '';
  if (!head) {
    const { stdout } = await execFn(['pr', 'view', String(prNumber), '--repo', repoFullName, '--json', 'headRefName']);
    try { head = JSON.parse(stdout).headRefName || ''; } catch {}
  }
  if (!head) {
    const err = new Error('cannot recheck: PR head branch unknown');
    err.code = 'NO_RUN';
    throw err;
  }
  const { stdout } = await execFn(['run', 'list', '--repo', repoFullName, '--branch', head, '-L', '1', '--json', 'databaseId,status']);
  let runs = [];
  try {
    const parsed = JSON.parse(stdout);
    runs = Array.isArray(parsed) ? parsed : [];
  } catch {}
  if (!runs.length) {
    const err = new Error(`no workflow runs found for branch ${head} — nothing to re-run`);
    err.code = 'NO_RUN';
    throw err;
  }
  const runId = runs[0].databaseId ?? runs[0].id ?? runs[0].number;
  await execFn(['run', 'rerun', String(runId), '--failed', '--repo', repoFullName]);
  return { ok: true, reran: 'failed', runId };
}

export async function ghPrComment(repoFullName, prNumber, body, opts = {}) {
  const args = ['pr', 'comment', String(prNumber), '--repo', repoFullName, '--body', body];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
  return { stdout, commented: true };
}

export async function ghDeleteBranch(repoFullName, branch) {
	if (!branch) return { deletedBranch: false };
	try {
		await execFileAsync('gh', ['api', '--method', 'DELETE', `repos/${repoFullName}/git/refs/heads/${branch}`], { maxBuffer: 2 * 1024 * 1024, timeout: 15000 });
		return { deletedBranch: true };
	} catch (e) {
		return ScmProvider.swallowBranchDeleteError(e) || (() => { throw e; })();
	}
}

export async function ghPrClose(repoFullName, prNumber, opts = {}) {
  if (opts.dryRun) {
    const cmds = [];
    if (opts.comment) cmds.push(`gh pr comment ${prNumber} --repo ${repoFullName} --body ${JSON.stringify(opts.comment)}`);
    cmds.push(`gh pr close ${prNumber} --repo ${repoFullName}`);
    if (opts.deleteBranch) cmds.push(`gh api --method DELETE repos/${repoFullName}/git/refs/heads/<branch>`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  let view = null;
  try { view = await ghPrView(repoFullName, prNumber); } catch {}
  const state = String(view?.state || '').toUpperCase();
  if (state === 'MERGED') { const e = new Error(`PR #${prNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (state === 'CLOSED') return { closed: true, alreadyClosed: true };
  if (opts.comment) {
    try { await ghPrComment(repoFullName, prNumber, opts.comment); } catch (e) { throw e; }
  }
  try {
    const { stdout } = await execFileAsync('gh', ['pr', 'close', String(prNumber), '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
    let warning = null;
    let deletedBranch = false;
    if (opts.deleteBranch && view?.headRefName) {
      const r = await ghDeleteBranch(repoFullName, view.headRefName);
      deletedBranch = !!r.deletedBranch;
      warning = r.warning || null;
    }
    return { closed: true, stdout, deletedBranch, warning };
  } catch (e) {
    const msg = (e.stderr || e.message || '').toString();
    if (/already closed/i.test(msg)) return { closed: true, alreadyClosed: true };
    throw e;
  }
}

export async function ghPrReopen(repoFullName, prNumber, opts = {}) {
  if (opts.dryRun) {
    const cmds = [];
    cmds.push(`gh pr reopen ${prNumber} --repo ${repoFullName}`);
    if (opts.comment) cmds.push(`gh pr comment ${prNumber} --repo ${repoFullName} --body ${JSON.stringify(opts.comment)}`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  let view = null;
  try { view = await ghPrView(repoFullName, prNumber); } catch {}
  const state = String(view?.state || '').toUpperCase();
  if (state === 'MERGED') { const e = new Error(`PR #${prNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (state === 'OPEN') return { reopened: true, alreadyOpen: true };
  const { stdout } = await execFileAsync('gh', ['pr', 'reopen', String(prNumber), '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
  if (opts.comment) {
    try { await ghPrComment(repoFullName, prNumber, opts.comment); } catch {}
  }
  return { reopened: true, stdout };
}

export async function ghPrReview(repoFullName, prNumber, opts = {}) {
  const event = String(opts.event || '').toUpperCase();
  if (!['REQUEST_CHANGES', 'APPROVE', 'COMMENT'].includes(event)) throw new Error(`review event must be REQUEST_CHANGES|APPROVE|COMMENT, got "${opts.event}"`);
  const body = opts.body || '';
  if (event === 'REQUEST_CHANGES' && !body.trim()) { const e = new Error('review body required for REQUEST_CHANGES'); e.code = 'EMPTY_BODY'; throw e; }
  const flag = event === 'REQUEST_CHANGES' ? '--request-changes' : event === 'APPROVE' ? '--approve' : '--comment';
  const args = ['pr', 'review', String(prNumber), '--repo', repoFullName, flag];
  if (body) args.push('-b', body);
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.map(a => /\s/.test(a) ? JSON.stringify(a) : a).join(' ')}` };
  const execOpts = { maxBuffer: 5 * 1024 * 1024, timeout: 20000 };
  if (opts.env) execOpts.env = opts.env;
  const { stdout } = await execFileAsync('gh', args, execOpts);
  const reviewDecision = event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : event === 'APPROVE' ? 'APPROVED' : 'COMMENTED';
  return { reviewed: true, stdout, reviewDecision };
}

export function normalizeGhComments(comments) {
  return (comments || []).map(c => ({
    id: c.id ?? c.databaseId ?? null,
    author: c.author?.login || c.author?.name || 'unknown',
    body: c.body || '',
    createdAt: c.createdAt || c.created_at || null,
    url: c.url || null,
    _raw: c,
  }));
}

export async function ghPrComments(repoFullName, prNumber, opts = {}) {
  const args = ['pr', 'view', String(prNumber), '--repo', repoFullName, '--json', 'comments'];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024, timeout: 20000 });
  const data = JSON.parse(stdout);
  const raw = Array.isArray(data) ? data : (data.comments || []);
  return normalizeGhComments(raw);
}

export function normalizeGhReviews(reviews) {
  return (reviews || []).map(r => ({
    id: r.id ?? null,
    author: r.author?.login || r.author?.name || 'unknown',
    state: String(r.state || '').toUpperCase(),
    body: r.body || '',
    submittedAt: r.submittedAt || r.submitted_at || null,
    url: r.url || null,
    _raw: r,
  }));
}

export async function ghPrReviews(repoFullName, prNumber, opts = {}) {
  const args = ['pr', 'view', String(prNumber), '--repo', repoFullName, '--json', 'reviews'];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024, timeout: 20000 });
  const data = JSON.parse(stdout);
  return normalizeGhReviews(Array.isArray(data) ? data : (data.reviews || []));
}

export function normalizeGhFiles(files) {
  return (files || []).map(f => typeof f === 'string'
    ? { path: f, additions: null, deletions: null }
    : { path: f.path || f.filename || '', additions: f.additions ?? null, deletions: f.deletions ?? null, _raw: f })
    .filter(f => f.path);
}

export async function ghPrFiles(repoFullName, prNumber, opts = {}) {
  const args = ['pr', 'view', String(prNumber), '--repo', repoFullName, '--json', 'files'];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024, timeout: 20000 });
  const data = JSON.parse(stdout);
  return normalizeGhFiles(Array.isArray(data) ? data : (data.files || []));
}

export async function ghIssueClose(repoFullName, issueNumber, opts = {}) {
  const args = ['issue', 'close', String(issueNumber), '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  try {
    const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024 });
    return { stdout, closed: true };
  } catch (e) {
    const msg = e.stderr?.toString() || e.message || '';
    if (/already closed/i.test(msg)) return { stdout: msg, closed: true, alreadyClosed: true };
    throw e;
  }
}

export async function ghIssueView(repoFullName, issueNumber) {
  const { stdout } = await execFileAsync('gh', ['issue', 'view', String(issueNumber), '--repo', repoFullName, '--json', 'number,title,state,url'], { maxBuffer: 5 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function ghIssueReopen(repoFullName, issueNumber, opts = {}) {
  const num = String(issueNumber).replace(/^gh-/, '');
  const args = ['issue', 'reopen', num, '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  try {
    const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
    return { stdout, reopened: true };
  } catch (e) {
    const msg = (e.stderr?.toString() || e.message || '').toString();
    if (/already open/i.test(msg)) return { stdout: msg, reopened: true, alreadyOpen: true };
    try {
      const r = await execFileAsync('gh', ['issue', 'edit', num, '--repo', repoFullName, '--state', 'open'], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
      return { stdout: r.stdout, reopened: true, viaFallback: true };
    } catch {
      throw e;
    }
  }
}

export async function ghIssueComment(repoFullName, issueNumber, body, opts = {}) {
  const num = String(issueNumber).replace(/^gh-/, '');
  const args = ['issue', 'comment', num, '--repo', repoFullName, '--body', body];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
  return { stdout, commented: true };
}

export function rollupState(r) {
  // gh's statusCheckRollup entries carry completion in `conclusion` and
  // liveness in `status` (IN_PROGRESS/QUEUED); older shapes use `state`.
  // A running check has conclusion:'' + status:'IN_PROGRESS' — reading only
  // conclusion misses it (GH #164: pending CI reported with pending:[]).
  return String(r?.conclusion || r?.status || r?.state || '').toUpperCase();
}

export function deriveCi(rollup) {
  if (!rollup || rollup.length === 0) return 'unknown';
  const states = rollup.map(rollupState);
  if (states.some(s => s === 'FAILURE' || s === 'FAILED' || s === 'ERROR' || s === 'TIMED_OUT' || s === 'STARTUP_FAILURE' || s === 'STALE' || s === 'CANCELLED')) return 'fail';
  if (states.some(s => s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING' || s === 'ACTION_REQUIRED')) return 'pending';
  if (states.every(s => s === 'SUCCESS' || s === 'SKIPPED' || s === 'NEUTRAL')) return 'pass';
  return 'pending';
}

export function extractBugId(body) {
  if (!body) return null;
  const text = stripMarkdownCode(body);
  // full UUID first: bodies often carry the short `bug_<8hex>` form early
  // (title line) and the full id later — first-match would return the
  // truncated prefix, and merge-time auto-close would 404 on it silently.
  let m = text.match(/\bbug_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i)
    || text.match(/\bbug_[0-9a-f-]{8,}\b/i);
  if (m) return m[0];
  // GROM-21: `grom-21` (any case) is a bug id like `gh-123`.
  m = text.match(/(?<![\w-])scan-[a-z0-9-]+\b/i);
  if (m) return m[0];
  m = text.match(/\bgrom-\d+\b/i);
  if (m) return m[0].toLowerCase();
  m = text.match(/\bgl-\d+\b/i);
  if (m) return m[0];
  m = text.match(/\bgh-\d+\b/i);
  return m ? m[0] : null;
}

export function extractClosesIssueIds(body) {
  if (!body) return [];
  const text = stripMarkdownCode(body);
  const ids = [...String(text).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/gi)].map(m => m[1]);
  // GROM-21: `Closes grom-21` is a close-linked grom issue, same as `Closes #N`.
  for (const m of String(text).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*grom-(\d+)\b/gi))
    ids.push(`grom-${m[1].toLowerCase()}`);
  return ids;
}

// Provider shape for the SCM abstraction — github is the reference implementation
export function normalizeGhBranches(arr) {
  const list = Array.isArray(arr) ? arr : [];
  return list.map((b) => {
    const name = b?.name || '';
    const sha = b?.commit?.sha || b?.commit?.id || '';
    const dateStr = b?.commit?.commit?.committer?.date || b?.commit?.commit?.author?.date || b?.commit?.committed_date || null;
    let lastCommitAt = 0;
    if (dateStr) {
      const t = Date.parse(dateStr);
      if (Number.isFinite(t)) lastCommitAt = Math.floor(t / 1000);
    }
    return { name, displayName: name, lastCommitAt, commitSha: sha ? String(sha).slice(0, 7) : '', isRemote: true, source: 'api' };
  }).filter((b) => b.name);
}

export async function ghBranchList(repoFullName, opts = {}) {
  const execFn = opts.execFn || ((args) => execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 }));
  try {
    const { stdout } = await execFn(['api', `repos/${repoFullName}/branches?per_page=100`, '--paginate']);
    return normalizeGhBranches(JSON.parse(stdout));
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) {
      const err = new Error('github provider requires gh CLI — not found on PATH; install gh (https://cli.github.com) or set scm for this repo');
      err.code = 'PROVIDER_MISSING';
      throw err;
    }
    throw e;
  }
}

export async function ghPrCreate(repoFullName, { head, base, title, body, draft } = {}, opts = {}) {
  if (!head || !base || !String(title || '').trim()) {
    const e = new Error('head, base, and title are required to create a PR');
    e.code = 'BAD_ARGS';
    throw e;
  }
  const execFn = opts.execFn || ((args) => execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }));
  const args = ['pr', 'create', '--repo', repoFullName, '--head', head, '--base', base, '--title', String(title).trim()];
  if (body) args.push('--body', String(body));
  if (draft) args.push('--draft');
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}` };
  try {
    const { stdout } = await execFn(args);
    const out = String(stdout || '').trim();
    const urlMatch = out.match(/https?:\/\/\S+/);
    const url = urlMatch ? urlMatch[0].replace(/[),.]*$/, '') : null;
    let number = null;
    if (url) {
      const m = url.match(/\/pull\/(\d+)/);
      if (m) number = Number(m[1]);
    }
    if (!number) {
      const m = out.match(/#(\d+)/);
      if (m) number = Number(m[1]);
    }
    return { number, url, title: String(title).trim(), headRefName: head, baseRefName: base, isDraft: !!draft, _raw: { stdout: out } };
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '') && /gh/i.test(e.message || '')) {
      const err = new Error('github provider requires gh CLI — not found on PATH; install gh (https://cli.github.com)');
      err.code = 'PROVIDER_MISSING';
      throw err;
    }
    const msg = String(e.stderr || e.message || '');
    if (/already exists|already.*open|a pull request.*exists/i.test(msg)) {
      const urlMatch = msg.match(/https?:\/\/\S+/);
      const existingUrl = urlMatch ? urlMatch[0].replace(/[),.]*$/, '') : null;
      let existingNumber = null;
      if (existingUrl) {
        const m = existingUrl.match(/\/pull\/(\d+)/);
        if (m) existingNumber = Number(m[1]);
      }
      const err = new Error(`a PR already exists for ${head} → ${base}${existingUrl ? `: ${existingUrl}` : ''}`);
      err.code = 'ALREADY_EXISTS';
      err.existingUrl = existingUrl;
      err.existingNumber = existingNumber;
      throw err;
    }
    throw e;
  }
}

export class GithubScm extends ScmProvider {
	get name() { return 'github'; }
	get hosts() { return ['github.com']; }

	async listPRs(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return ghPrList(repo, opts);
	}
	async getPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrView(repo, num, opts);
	}
	async mergePR(a, b, c, d) {
		const { repo, num, strategy, opts } = this._forRepoMerge(a, b, c, d);
		return ghPrMerge(repo, num, strategy, opts);
	}
	async disableAutoMerge(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrDisableAuto(repo, num, opts);
	}
	async supportsRecheck() {
		return true;
	}
	async recheckPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrRerun(repo, num, opts);
	}
	async closePR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrClose(repo, num, opts);
	}
	async reopenPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrReopen(repo, num, opts);
	}
	async reviewPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrReview(repo, num, opts);
	}
	async readyPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrReady(repo, num, opts);
	}
	async listComments(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrComments(repo, num, opts);
	}
	async listReviews(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrReviews(repo, num, opts);
	}
	async listChangedFiles(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrFiles(repo, num, opts);
	}
	async commentPR(a, b, c, d) {
		const { repo, num, body, opts } = this._forRepoComment(a, b, c, d);
		return ghPrComment(repo, num, body, opts);
	}
	async addPrLabels(a, b, c, d) {
		const { repo, num, labels, opts } = this._forRepoLabels(a, b, c, d);
		return ghPrAddLabels(repo, num, labels, opts);
	}
	async deleteBranch(a, b, c) {
		const { repo, branch, opts } = this._forRepoBranch(a, b, c);
		return ghDeleteBranch(repo, branch, opts);
	}
	async diffPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghPrDiff(repo, num, opts);
	}
	async closeIssue(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghIssueClose(repo, num, opts);
	}
	async viewIssue(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghIssueView(repo, num, opts);
	}
	async reopenIssue(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return ghIssueReopen(repo, num, opts);
	}
	async commentIssue(repoOrNum, maybeNumOrBody, maybeBodyOrOpts, maybeOpts) {
		let repo = this.repo;
		let num = null;
		let body = null;
		let opts = {};
		if (isRepoString(repoOrNum)) {
			repo = repoOrNum;
			num = maybeNumOrBody;
			if (typeof maybeBodyOrOpts === 'string') { body = maybeBodyOrOpts; opts = maybeOpts || {}; }
			else { body = null; opts = maybeBodyOrOpts || {}; }
			if (body == null && typeof opts === 'string') { body = opts; opts = {}; }
		} else {
			num = repoOrNum;
			body = maybeNumOrBody;
			opts = maybeBodyOrOpts || {};
		}
		const merged = { ...(this.config ? { config: this.config } : {}), ...(opts || {}) };
		return ghIssueComment(repo, num, body, merged);
	}
	extractBugId(body) { return extractBugId(body); }
	extractLinkedIssueIds(body) { return extractClosesIssueIds(body); }
	deriveCi(data) { return deriveCi(data); }
	async createPR(a, b, c) {
		const { repo, params, opts } = this._forRepoCreate(a, b, c);
		return ghPrCreate(repo, params, opts);
	}
	async listBranches(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return ghBranchList(repo, opts);
	}
	async getDefaultBranch(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		const execFn = opts.execFn || ((args) => execFileAsync('gh', args, { maxBuffer: 2 * 1024 * 1024, timeout: 10000 }));
		try {
			const { stdout } = await execFn(['api', `repos/${repo}`, '--jq', '.default_branch']);
			const name = String(stdout || '').trim().replace(/"/g, '');
			if (name) return { name, source: 'api' };
		} catch {}
		return { name: 'main', source: 'fallback' };
	}
}

function isRepoString(v) {
	return typeof v === 'string' && v.includes('/');
}

export const githubProvider = new GithubScm();
