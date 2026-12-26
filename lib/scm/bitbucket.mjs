import { execFileLogged as execFileAsync } from '../exec.mjs';
import { ScmProvider, stripMarkdownCode, normalizePrAuthor, normalizePrLabels } from './provider.mjs';

// Bitbucket has no official CLI, so grom drives bkt (avivsinai/bitbucket-cli):
// gh-shaped commands, a stable --json contract, and contexts of its own.
// Everything here shells out to `bkt`; there is no REST client fallback left,
// because keeping two transports honest meant neither was tested.
const BKT = 'bkt';
const BKT_INSTALL = 'https://github.com/avivsinai/bitbucket-cli';
const BKT_HINT = `bitbucket provider requires the bkt CLI (${BKT_INSTALL} — brew install bitbucket-cli); run "bkt auth login" and "bkt context create" once, then retry`;

export function deriveCi(statuses) {
  if (!statuses || statuses.length === 0) return 'unknown';
  const states = statuses.map(s => String(s.state || s.conclusion || s.status || '').toUpperCase());
  if (states.some(s => s === 'FAILED' || s === 'FAILURE' || s === 'ERROR')) return 'fail';
  if (states.some(s => s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING')) return 'pending';
  if (states.every(s => s === 'SUCCESS' || s === 'SUCCESSFUL' || s === 'SKIPPED' || s === 'NEUTRAL')) return 'pass';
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

export function extractLinkedIssueIds(body) {
  if (!body) return [];
  const text = stripMarkdownCode(body);
  const ids = [...String(text).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/gi)].map(m => m[1]);
  // GROM-21: `Closes grom-21` is a close-linked grom issue, same as `Closes #N`.
  for (const m of String(text).matchAll(/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*grom-(\d+)\b/gi))
    ids.push(`grom-${m[1].toLowerCase()}`);
  return ids;
}

// bkt resolves workspace/repo from its context and the git remote it happens to
// be sitting in. grom's server cwd is its own checkout, so pass both explicitly:
// Cloud wants a workspace + repo slug, and owner/repo splits into exactly that.
function repoFlags(repoFullName) {
  const parts = String(repoFullName || '').split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    const e = new Error(`bitbucket repos must be owner/repo, got "${repoFullName}"`);
    e.code = 'BAD_ARGS';
    throw e;
  }
  return ['--workspace', parts[0], '--repo', parts[1]];
}

function bktMissing(e) {
  return e && (e.code === 'ENOENT' || /ENOENT|not found on PATH|no such file/i.test(String(e.message || '')));
}

async function runBkt(args, opts = {}) {
  const execFn = opts.execFn || ((a) => execFileAsync(BKT, a, {
    maxBuffer: 10 * 1024 * 1024,
    timeout: opts.timeout ?? 15000,
  }));
  try {
    return await execFn(args);
  } catch (e) {
    if (bktMissing(e)) {
      const err = new Error(BKT_HINT);
      err.code = 'PROVIDER_MISSING';
      err.cause = e;
      throw err;
    }
    throw e;
  }
}

// every bkt command prints a wrapper object (pull_requests/comments/branches)
// and versions differ on the exact key, so accept a bare array too.
export function parseBktJson(stdout) {
  const text = String(stdout || '').trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

function pickList(parsed, ...keys) {
  if (Array.isArray(parsed)) return parsed;
  if (!parsed || typeof parsed !== 'object') return [];
  for (const k of [...keys, 'values', 'data', 'items']) {
    if (Array.isArray(parsed[k])) return parsed[k];
  }
  return [];
}

function pickOne(parsed, ...keys) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return parsed;
  for (const k of keys) {
    if (parsed[k] && typeof parsed[k] === 'object') return parsed[k];
  }
  return parsed;
}

// Bitbucket calls it DECLINED; grom's seam speaks CLOSED (raw kept in _raw).
export function normalizeBktState(raw) {
  const s = String(raw || '').toUpperCase();
  if (s === 'DECLINED' || s === 'CLOSED') return 'CLOSED';
  if (s === 'MERGED' || s === 'FULFILLED') return 'MERGED';
  if (s === 'OPEN' || s === 'OPENED') return 'OPEN';
  return s;
}

export function normalizeBktPr(pr) {
  const p = pr && typeof pr === 'object' ? pr : {};
  const body = p.description ?? p.body ?? '';
  const headRefName = p.source?.branch?.name || p.headRefName || p.fromRef?.displayId || '';
  const baseRefName = p.destination?.branch?.name || p.baseRefName || p.toRef?.displayId || '';
  return {
    // list payloads have no build statuses and no merge commit (Bitbucket's
    // list endpoint has neither), so CI stays unknown and the deploy step gets
    // its neutral badge rather than a wrong verdict.
    number: p.id ?? p.number ?? null,
    title: p.title || '',
    body,
    headRefName,
    baseRefName,
    branch: headRefName,
    author: normalizePrAuthor(p.author),
    labels: normalizePrLabels(p.labels),
    state: normalizeBktState(p.state),
    url: p.links?.html?.href || p.url || '',
    isDraft: !!p.draft,
    updatedAt: p.updated_on || p.updatedAt || null,
    statusCheckRollup: [],
    ci: 'unknown',
    detailBugId: extractBugId(body),
    linkedIssueIds: extractLinkedIssueIds(body),
    mergeSha: p.merge_commit?.hash || null,
    _raw: p,
  };
}

export function bktPrAddLabels() {
  // Bitbucket Cloud PRs have no native label field (only marketplace apps /
  // Server plugins). Documented neutral so callers never treat it as an error.
  return { applied: false, labels: [], note: 'bitbucket has no PR labels' };
}

export async function bktPrList(repoFullName, opts = {}) {
  const flags = repoFlags(repoFullName);
  // bkt --state takes one value (no --all), so "everything" is one call per
  // state. open-only stays a single call for the branches picker.
  const states = opts.openOnly ? ['OPEN'] : ['OPEN', 'MERGED', 'DECLINED'];
  const limit = String(opts.limit ?? 100);
  const pages = await Promise.all(states.map(async (state) => {
    try {
      const { stdout } = await runBkt([...flags, 'pr', 'list', '--state', state, '--limit', limit, '--json'], opts);
      return pickList(parseBktJson(stdout), 'pull_requests');
    } catch (e) {
      if (e.code === 'PROVIDER_MISSING') throw e;
      throw new Error(`bkt pr list --state ${state} failed for ${repoFullName}: ${(e.stderr || e.message || '').toString().slice(0, 300)} — check "bkt auth status" and the workspace/repo slug`);
    }
  }));
  const byNumber = new Map();
  for (const page of pages) {
    for (const pr of page) {
      const mapped = normalizeBktPr(pr);
      if (mapped.number != null && !byNumber.has(mapped.number)) byNumber.set(mapped.number, mapped);
    }
  }
  return [...byNumber.values()];
}

export async function bktPrView(repoFullName, prNumber, opts = {}) {
  try {
    const { stdout } = await runBkt([...repoFlags(repoFullName), 'pr', 'view', String(prNumber), '--json'], opts);
    return normalizeBktPr(pickOne(parseBktJson(stdout), 'pull_request', 'pullRequest', 'pr'));
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    throw new Error(`bkt pr view ${prNumber} failed for ${repoFullName}: ${(e.stderr || e.message || '').toString().slice(0, 300)}`);
  }
}

export async function bktPrDiff(repoFullName, prNumber, opts = {}) {
  const args = [...repoFlags(repoFullName), 'pr', 'diff', String(prNumber)];
  if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.join(' ')}` };
  try {
    const { stdout } = await runBkt(args, { ...opts, timeout: opts.timeout ?? 30000 });
    return stdout;
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    const msg = (e.stderr || e.message || '').toString();
    if (/maxBuffer|too large/i.test(msg)) {
      const err = new Error('diff too large — view the files on Bitbucket instead');
      err.code = 'DIFF_TOO_LARGE';
      err.stderr = String(e.stderr || '');
      throw err;
    }
    throw new Error(`bkt pr diff failed for ${repoFullName}#${prNumber}: ${msg.slice(0, 300)}`);
  }
}

// Bitbucket Cloud's merge strategies are merge_commit|squash|fast_forward;
// rebase only exists on Data Center, so let the server reject it there.
const MERGE_STRATEGY = { squash: 'squash', merge: 'merge_commit', rebase: 'rebase_fast_forward' };

export async function bktPrMerge(repoFullName, prNumber, strategy = 'squash', opts = {}) {
  // No per-PR queue-when-green flag exists (pending-merge is a branch setting
  // on Data Center, absent on Cloud) — never merge immediately and pretend it
  // queued; fail loudly so callers can't misread ok:true.
  if (opts.auto) {
    const e = new Error(`auto-merge is not supported on bitbucket (repo ${repoFullName} uses bitbucket) — no per-PR queue-when-green flag exists; merge once checks are green or use force`);
    e.code = 'AUTO_MERGE_UNSUPPORTED';
    throw e;
  }
  const flags = repoFlags(repoFullName);
  const args = [
    ...flags,
    'pr', 'merge', String(prNumber),
    '--strategy', MERGE_STRATEGY[strategy] || 'squash',
    // bkt closes the source branch by default; grom only deletes when asked
    `--close-source=${opts.deleteBranch ? 'true' : 'false'}`,
  ];
  if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.join(' ')}` };
  const { stdout, stderr } = await runBkt(args, { ...opts, timeout: 30000 });
  return { stdout, stderr };
}

export async function bktPrCancelAuto(repoFullName, prNumber, opts = {}) {
  if (opts.dryRun) return { dryRun: true, cmd: `# auto-merge is not supported on bitbucket (nothing to cancel for ${repoFullName}#${prNumber})` };
  const e = new Error(`auto-merge is not supported on bitbucket (repo ${repoFullName} uses bitbucket) — nothing to cancel`);
  e.code = 'AUTO_MERGE_UNSUPPORTED';
  throw e;
}

export async function bktPrComment(repoFullName, prNumber, body, opts = {}) {
  const args = [...repoFlags(repoFullName), 'pr', 'comment', String(prNumber), '--text', String(body ?? '')];
  if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.map(a => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}` };
  const { stdout } = await runBkt(args, opts);
  return { stdout, commented: true };
}

// Cloud only (bkt branch delete is Data Center only), through bkt's REST
// escape hatch: DELETE /2.0/repositories/<ws>/<slug>/refs/branches/<branch>.
export async function bktDeleteBranch(repoFullName, branch, opts = {}) {
  if (!branch) return { deletedBranch: false };
  const [workspace, slug] = String(repoFullName).split('/');
  const path = `/repositories/${workspace}/${slug}/refs/branches/${encodeURIComponent(branch)}`;
  const args = ['api', path, '-X', 'DELETE'];
  if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.join(' ')}` };
  try {
    await runBkt(args, opts);
    return { deletedBranch: true };
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') return { deletedBranch: false, warning: `bkt not found — branch not deleted (PR action still succeeded)` };
    const swallowed = ScmProvider.swallowBranchDeleteError(e);
    if (swallowed) return swallowed;
    return { deletedBranch: false, warning: `branch delete skipped: ${(e.message || '').slice(0, 200)}` };
  }
}

function stateOf(pr) {
  const v = Array.isArray(pr) ? pr[0] : pr;
  return v?.state || '';
}

function branchOf(pr) {
  const v = Array.isArray(pr) ? pr[0] : pr;
  return v?.source?.branch?.name || v?.source_branch || v?.headRefName || v?.branch || '';
}

export async function bktPrClose(repoFullName, prNumber, opts = {}) {
  return bktPrDecline(repoFullName, prNumber, opts);
}

export async function bktPrDecline(repoFullName, prNumber, opts = {}) {
  const flags = repoFlags(repoFullName);
  if (opts.dryRun) {
    const cmds = [];
    cmds.push(`${BKT} pr decline ${prNumber} ${flags.join(' ')}${opts.comment ? ` --comment ${JSON.stringify(opts.comment)}` : ''}`);
    if (opts.deleteBranch) cmds.push(`${BKT} api /repositories/<workspace>/<repo>/refs/branches/<branch> -X DELETE`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  let state = '';
  let branch = '';
  try {
    const view = await bktPrView(repoFullName, prNumber, opts);
    state = stateOf(view);
    branch = view.headRefName || branchOf(view._raw || view);
  } catch (e) {
    // A missing/invalid PR must not read as "already closed" — but bkt's view
    // can also fail on auth, in which case decline would fail anyway.
    if (e.code === 'PROVIDER_MISSING') throw e;
  }
  if (state === 'MERGED') { const e = new Error(`PR #${prNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (state === 'CLOSED') return { closed: true, alreadyClosed: true };
  const args = [...flags, 'pr', 'decline', String(prNumber)];
  if (opts.comment) args.push('--comment', String(opts.comment));
  try {
    const { stdout } = await runBkt(args, { ...opts, timeout: 20000 });
    let warning = null;
    let deletedBranch = false;
    if (opts.deleteBranch && branch) {
      const r = await bktDeleteBranch(repoFullName, branch, opts);
      deletedBranch = !!r.deletedBranch;
      warning = r.warning || null;
    }
    return { closed: true, stdout, _raw: { state: 'DECLINED' }, deletedBranch, warning };
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    const msg = String(e.stderr || e.message || '');
    if (/already (closed|declined)/i.test(msg)) return { closed: true, alreadyClosed: true, _raw: { state: 'DECLINED' } };
    throw new Error(`bkt pr decline failed for ${repoFullName}#${prNumber}: ${msg.slice(0, 300)} — check "bkt auth status"`);
  }
}

export async function bktPrReopen(repoFullName, prNumber, opts = {}) {
  const flags = repoFlags(repoFullName);
  if (opts.dryRun) {
    const cmds = [`${BKT} pr reopen ${prNumber} ${flags.join(' ')}`];
    if (opts.comment) cmds.push(`${BKT} pr comment ${prNumber} ${flags.join(' ')} --text ${JSON.stringify(opts.comment)}`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  let state = '';
  try { state = stateOf(await bktPrView(repoFullName, prNumber, opts)); } catch (e) { if (e.code === 'PROVIDER_MISSING') throw e; }
  if (state === 'MERGED') { const e = new Error(`PR #${prNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (state === 'OPEN') return { reopened: true, alreadyOpen: true };
  try {
    const { stdout } = await runBkt([...flags, 'pr', 'reopen', String(prNumber)], { ...opts, timeout: 20000 });
    if (opts.comment) {
      try { await bktPrComment(repoFullName, prNumber, opts.comment, opts); } catch {}
    }
    return { reopened: true, stdout };
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    throw new Error(`bkt pr reopen failed for ${repoFullName}#${prNumber}: ${(e.stderr || e.message || '').toString().slice(0, 300)} — check "bkt auth status"`);
  }
}

export async function bktPrReview(repoFullName, prNumber, opts = {}) {
  const event = String(opts.event || '').toUpperCase();
  if (!['REQUEST_CHANGES', 'APPROVE', 'COMMENT'].includes(event)) throw new Error(`review event must be REQUEST_CHANGES|APPROVE|COMMENT, got "${opts.event}"`);
  const body = opts.body || '';
  if (event === 'REQUEST_CHANGES' && !body.trim()) { const e = new Error('review body required for REQUEST_CHANGES'); e.code = 'EMPTY_BODY'; throw e; }
  if (event === 'APPROVE') {
    const args = [...repoFlags(repoFullName), 'pr', 'approve', String(prNumber)];
    if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.join(' ')}` };
    await runBkt(args, opts);
    return { reviewed: true, reviewDecision: 'APPROVED' };
  }
  // bkt has no request-changes primitive, so the verdict rides the comment —
  // same prefix the old flow used, and the dashboard renders it as a comment.
  const prefix = event === 'REQUEST_CHANGES' ? '[CHANGES REQUESTED] ' : '';
  const res = await bktPrComment(repoFullName, prNumber, prefix + (body || event), opts);
  if (res.dryRun) return res;
  return { reviewed: true, reviewDecision: event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED' };
}

export function normalizeBktComments(comments) {
  if (!comments) return [];
  const arr = Array.isArray(comments) ? comments : (comments.comments || comments.values || comments.data || []);
  return arr
    .filter(c => c && !c.deleted && !c.pending)
    .map(c => {
      const rawBody = c.content?.raw ?? c.content?.html ?? c.body ?? '';
      return {
        id: c.id ?? null,
        author: c.user?.display_name || c.user?.nickname || c.author?.display_name || 'unknown',
        body: String(rawBody).replace(/<[^>]*>/g, '').trim(),
        createdAt: c.created_on || c.createdAt || null,
        url: c.links?.html?.href || null,
        _raw: c,
      };
    })
    .filter(c => c.body);
}

export async function bktPrComments(repoFullName, prNumber, opts = {}) {
  const args = [...repoFlags(repoFullName), 'pr', 'comments', String(prNumber), '--json'];
  if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.join(' ')}` };
  try {
    const { stdout } = await runBkt(args, opts);
    return normalizeBktComments(pickList(parseBktJson(stdout), 'comments'));
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    throw new Error(`bkt pr comments failed for ${repoFullName}#${prNumber}: ${(e.stderr || e.message || '').toString().slice(0, 300)}`);
  }
}

// Bitbucket has no free-form review objects — approvals are the only read
// model, so listReviews returns APPROVED entries (request-changes rides a
// comment prefix, see bktPrReview).
export function normalizeBktReviews(parsed) {
  return pickList(parsed, 'values', 'approvals', 'participants').map(a => ({
    id: null,
    author: a.user?.display_name || a.user?.nickname || a.display_name || a.nickname || 'unknown',
    state: 'APPROVED',
    body: '',
    submittedAt: a.date || a.created_on || null,
    url: null,
    _raw: a,
  }));
}

export async function bktPrReviews(repoFullName, prNumber, opts = {}) {
  const [workspace, slug] = String(repoFullName).split('/');
  const path = `/repositories/${workspace}/${slug}/pullrequests/${prNumber}/approvals`;
  const args = ['api', path, '--json'];
  if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.join(' ')}` };
  try {
    const { stdout } = await runBkt(args, opts);
    return normalizeBktReviews(parseBktJson(stdout));
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    throw new Error(`bkt pr approvals failed for ${repoFullName}#${prNumber}: ${(e.stderr || e.message || '').toString().slice(0, 300)}`);
  }
}

export function normalizeBktFiles(parsed) {
  return pickList(parsed, 'values', 'files').map(f => ({
    path: f.new?.path || f.old?.path || f.path || f.filename || '',
    additions: f.lines_added ?? f.additions ?? null,
    deletions: f.lines_removed ?? f.deletions ?? null,
    _raw: f,
  })).filter(f => f.path);
}

export async function bktPrFiles(repoFullName, prNumber, opts = {}) {
  const [workspace, slug] = String(repoFullName).split('/');
  const path = `/repositories/${workspace}/${slug}/pullrequests/${prNumber}/diffstat?pagelen=100`;
  const args = ['api', path, '--json'];
  if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.join(' ')}` };
  try {
    const { stdout } = await runBkt(args, opts);
    return normalizeBktFiles(parseBktJson(stdout));
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    throw new Error(`bkt pr diffstat failed for ${repoFullName}#${prNumber}: ${(e.stderr || e.message || '').toString().slice(0, 300)}`);
  }
}

function mapBktBranch(b) {
  const name = b?.name || '';
  const sha = b?.target?.hash || b?.commit?.hash || b?.hash || '';
  const dateStr = b?.target?.date || b?.commit?.date || null;
  let lastCommitAt = 0;
  if (dateStr) {
    const t = Date.parse(dateStr);
    if (Number.isFinite(t)) lastCommitAt = Math.floor(t / 1000);
  }
  return { name, displayName: name, lastCommitAt, commitSha: sha ? String(sha).slice(0, 7) : '', isRemote: true, source: 'api' };
}

export async function bktBranchList(repoFullName, opts = {}) {
  try {
    const { stdout } = await runBkt([...repoFlags(repoFullName), 'branch', 'list', '--limit', '50', '--json'], opts);
    return pickList(parseBktJson(stdout), 'branches').map(mapBktBranch).filter((b) => b.name);
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    throw new Error(`bkt branch list failed for ${repoFullName}: ${(e.stderr || e.message || '').toString().slice(0, 300)}`);
  }
}

export async function bktDefaultBranch(repoFullName, opts = {}) {
  const [workspace, slug] = String(repoFullName).split('/');
  // bkt's `repo view --json` drops mainbranch, so ask the API directly through
  // its escape hatch; fall back to whatever view does expose, then to main.
  const tries = [
    ['api', `/repositories/${workspace}/${slug}`, '--json'],
    [...repoFlags(repoFullName), 'repo', 'view', '--json'],
  ];
  for (const args of tries) {
    try {
      const { stdout } = await runBkt(args, opts);
      const j = parseBktJson(stdout) || {};
      const repo = pickOne(j, 'repository', 'repo');
      const name = repo?.mainbranch?.name || repo?.main_branch?.name || j.mainbranch?.name || j.main_branch?.name;
      if (name) return { name, source: 'api' };
    } catch (e) {
      if (e.code === 'PROVIDER_MISSING') throw e;
    }
  }
  return { name: 'main', source: 'fallback' };
}

export async function bktPrCreate(repoFullName, { head, base, title, body, draft } = {}, opts = {}) {
  if (!head || !base || !String(title || '').trim()) {
    const e = new Error('head, base, and title are required to create a PR');
    e.code = 'BAD_ARGS';
    throw e;
  }
  const args = [
    ...repoFlags(repoFullName),
    'pr', 'create',
    '--source', head,
    '--target', base,
    '--title', String(title).trim(),
  ];
  if (body) args.push('--description', String(body));
  // bkt supports drafts on Cloud and on Data Center 8.18+
  if (draft) args.push('--draft');
  if (opts.dryRun) return { dryRun: true, cmd: `${BKT} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}` };
  try {
    const { stdout } = await runBkt(args, { ...opts, timeout: 20000 });
    const out = String(stdout || '').trim();
    const parsed = parseBktJson(out);
    const v = pickOne(parsed, 'pull_request', 'pullRequest');
    const number = v?.id ?? v?.number ?? (() => { const m = out.match(/#?(\d+)/); return m ? Number(m[1]) : null; })();
    const url = v?.links?.html?.href || v?.url || (() => { const m = out.match(/https?:\/\/\S+/); return m ? m[0].replace(/[),.]*$/, '') : null; })();
    return { number, url, title: String(title).trim(), headRefName: head, baseRefName: base, isDraft: !!draft, _raw: parsed || { stdout: out } };
  } catch (e) {
    if (e.code === 'PROVIDER_MISSING') throw e;
    const msg = String(e.stderr || e.message || '');
    if (/already exists|already.*open/i.test(msg)) {
      const m = msg.match(/https?:\/\/\S+/);
      const err = new Error(`a PR already exists for ${head} → ${base}${m ? `: ${m[0].replace(/[),.]*$/, '')}` : ''}`);
      err.code = 'ALREADY_EXISTS';
      err.existingUrl = m ? m[0].replace(/[),.]*$/, '') : null;
      throw err;
    }
    throw e;
  }
}

export class BitbucketScm extends ScmProvider {
	get name() { return 'bitbucket'; }
	get hosts() { return ['bitbucket.org']; }

	normalizeActionLabel(action) {
		return action === 'close' ? 'decline' : action;
	}

	async listPRs(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return bktPrList(repo, opts);
	}
	async getPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrView(repo, num, opts);
	}
	async diffPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrDiff(repo, num, opts);
	}
	async mergePR(a, b, c, d) {
		const { repo, num, strategy, opts } = this._forRepoMerge(a, b, c, d);
		return bktPrMerge(repo, num, strategy, opts);
	}
	async disableAutoMerge(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrCancelAuto(repo, num, opts);
	}
	async closePR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrClose(repo, num, opts);
	}
	async reopenPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrReopen(repo, num, opts);
	}
	async reviewPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrReview(repo, num, opts);
	}
	async listComments(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrComments(repo, num, opts);
	}
	async listReviews(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrReviews(repo, num, opts);
	}
	async listChangedFiles(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return bktPrFiles(repo, num, opts);
	}
	async commentPR(a, b, c, d) {
		const { repo, num, body, opts } = this._forRepoComment(a, b, c, d);
		return bktPrComment(repo, num, body, opts);
	}
	async addPrLabels(a, b, c, d) {
		this._forRepoLabels(a, b, c, d);
		return bktPrAddLabels();
	}
	async deleteBranch(a, b, c) {
		const { repo, branch, opts } = this._forRepoBranch(a, b, c);
		return bktDeleteBranch(repo, branch, opts);
	}
	// No closeIssue: Bitbucket removed Cloud Issues in Aug 2026 and Data Center
	// never had them, so there is nothing to close — bugs live in grom/Jira.
	extractBugId(body) { return extractBugId(body); }
	extractLinkedIssueIds(body) { return extractLinkedIssueIds(body); }
	deriveCi(data) { return deriveCi(data); }
	async createPR(a, b, c) {
		const { repo, params, opts } = this._forRepoCreate(a, b, c);
		return bktPrCreate(repo, params, opts);
	}
	async listBranches(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return bktBranchList(repo, opts);
	}
	async getDefaultBranch(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return bktDefaultBranch(repo, opts);
	}
}

export const bitbucketProvider = new BitbucketScm();
