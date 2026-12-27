import { execFileLogged as execFileAsync } from '../exec.mjs';
import { ScmProvider, stripMarkdownCode, normalizePrAuthor, normalizePrLabels } from './provider.mjs';

export function deriveCi(pipelines) {
  if (!pipelines || pipelines.length === 0) return 'unknown';
  const statuses = pipelines.map(p => String(p.status || p.conclusion || '').toUpperCase());
  if (statuses.some(s => s === 'FAILED' || s === 'FAILURE' || s === 'ERROR')) return 'fail';
  if (statuses.some(s => s === 'RUNNING' || s === 'PENDING' || s === 'CREATED' || s === 'WAITING')) return 'pending';
  if (statuses.every(s => s === 'SUCCESS' || s === 'PASSED' || s === 'SKIPPED' || s === 'NEUTRAL' || s === 'MANUAL')) return 'pass';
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

export async function glabMrList(repoFullName, opts = {}) {
  // glab defaults to open MRs (correct for visibility), but state:'all'
  // callers (MCP list_prs, overview auto-close) need merged/closed too — pass
  // --all unless the caller asked for open only. Overview passes no openOnly
  // and already filters state itself, same as the github open+recent seam.
  // Fall back to the flag-less call for old glab versions without --per-page.
  const baseArgs = ['mr', 'list', '--repo', repoFullName, '--output', 'json'];
  const stateArgs = opts.openOnly ? [] : ['--all'];
  const run = (args) => (opts.execFn || (a => execFileAsync('glab', a, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 })))(args);
  let stdout;
  try {
    ({ stdout } = await run([...baseArgs, ...stateArgs, '--per-page', String(opts.perPage ?? 100)]));
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message)) {
      throw new Error(`gitlab provider requires glab CLI (https://gitlab.com/gitlab/cli) — not found on PATH; install glab or set scm to github for this repo`);
    }
    if (/unknown flag|per-page/i.test(e.stderr?.toString() || e.message || '')) {
      ({ stdout } = await run([...baseArgs, ...stateArgs]));
    } else {
      throw e;
    }
  }
  const mrs = JSON.parse(stdout);
  const arr = Array.isArray(mrs) ? mrs : (mrs.data || []);
  return arr.map(mr => ({
    number: mr.iid || mr.number || mr.id,
    title: mr.title || '',
    headRefName: mr.source_branch || mr.sourceBranch || '',
    baseRefName: mr.target_branch || mr.targetBranch || '',
    branch: mr.source_branch || mr.sourceBranch || '',
    body: mr.description || mr.body || '',
    author: normalizePrAuthor(mr.author),
    labels: normalizePrLabels(mr.labels),
    state: String(mr.state || '').toUpperCase(),
    url: mr.web_url || mr.webUrl || mr.url || '',
    statusCheckRollup: mr.pipelines || mr.pipeline || [],
    ci: deriveCi(mr.pipelines || mr.pipeline || []),
    detailBugId: extractBugId(mr.description || mr.body || ''),
    linkedIssueIds: extractLinkedIssueIds(mr.description || mr.body || ''),
    mergeSha: mr.squash_commit_sha || mr.merge_commit_sha || null,
    updatedAt: mr.updated_at || mr.updatedAt || null,
    _raw: mr,
  }));
}

export async function glabMrAddLabels(repoFullName, mrNumber, labels, opts = {}) {
  const list = (Array.isArray(labels) ? labels : [labels]).filter(Boolean).map(String);
  if (!list.length) return { applied: true, labels: [] };
  if (opts.dryRun) return { dryRun: true, cmd: `glab mr update ${mrNumber} --repo ${repoFullName} ${list.map((l) => `--add-label ${l}`).join(' ')}` };
  const execFn = opts.execFn || ((args) => execFileAsync('glab', args, { maxBuffer: 2 * 1024 * 1024, timeout: 15000 }));
  await execFn(['mr', 'update', String(mrNumber), '--repo', repoFullName, ...list.flatMap((l) => ['--add-label', l])]);
  return { applied: true, labels: list };
}

export async function glabMrView(repoFullName, mrNumber) {
  const { stdout } = await execFileAsync('glab', ['mr', 'view', String(mrNumber), '--repo', repoFullName, '--output', 'json'], { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
  return normalizeGlabMr(JSON.parse(stdout));
}

// Normalized gate view: glab's raw MR JSON varies by version (draft vs
// work_in_progress, detailed_merge_status vs merge_status), so map the
// aliases once here. Raw fields are spread through so existing callers
// (close/reopen reading source_branch) keep working.
export function normalizeGlabMr(view) {
  const v = Array.isArray(view) ? view[0] : view;
  const raw = v && typeof v === 'object' ? v : {};
  const num = raw.iid ?? raw.number ?? raw.id ?? null;
  const title = raw.title || '';
  const headRefName = raw.source_branch || raw.sourceBranch || raw.headRefName || '';
  const body = raw.description ?? raw.body ?? '';
  let state = String(raw.state || 'opened').toUpperCase();
  if (state === 'OPENED' || state === 'OPEN') state = 'OPEN';
  else if (state === 'MERGED') state = 'MERGED';
  else if (state === 'CLOSED' || state === 'CLOSE') state = 'CLOSED';
  const isDraft = !!(
    raw.draft ?? raw.work_in_progress ?? raw.workInProgress ??
    /^(draft|wip)\s*:/i.test(title)
  );
  let mergeable = null;
  const detailed = String(raw.detailed_merge_status || '').toLowerCase();
  const simple = String(raw.merge_status || raw.mergeStatus || '').toLowerCase();
  if (raw.has_conflicts === true || detailed === 'conflict' || simple === 'cannot_be_merged' || simple === 'conflict') mergeable = 'CONFLICTING';
  else if (detailed === 'mergeable' || simple === 'can_be_merged') mergeable = 'MERGEABLE';
  else if (raw.mergeable != null && typeof raw.mergeable !== 'object') mergeable = raw.mergeable ? 'MERGEABLE' : 'CONFLICTING';
  const pipes = Array.isArray(raw.pipelines) ? raw.pipelines : (raw.pipeline ? [raw.pipeline].flat() : (raw.head_pipeline ? [raw.head_pipeline] : []));
  const rollup = pipes.length ? pipes : (Array.isArray(raw.statusCheckRollup) ? raw.statusCheckRollup : []);
  return {
    ...raw,
    number: num,
    title,
    headRefName,
    baseRefName: raw.target_branch || raw.targetBranch || raw.baseRefName || '',
    branch: headRefName,
    body,
    author: normalizePrAuthor(raw.author),
    labels: normalizePrLabels(raw.labels),
    state,
    url: raw.web_url || raw.webUrl || raw.url || '',
    mergeable,
    reviewDecision: raw.reviewDecision ?? null,
    isDraft,
    statusCheckRollup: rollup,
    ci: deriveCi(rollup),
    detailBugId: extractBugId(body),
    linkedIssueIds: extractLinkedIssueIds(body),
    mergeSha: raw.squash_commit_sha || raw.merge_commit_sha || null,
    updatedAt: raw.updated_at || raw.updatedAt || null,
    autoMergeEnabled: !!(raw.auto_merge_enabled ?? raw.autoMergeEnabled ?? raw.merge_when_pipeline_succeeds ?? false),
    _raw: raw,
  };
}

export async function glabMrMerge(repoFullName, mrNumber, strategy = 'squash', opts = {}) {
  // glab mr merge <id> --squash / --rebase / default merge
  const flag = strategy === 'rebase' ? '--rebase' : strategy === 'merge' ? '--merge' : '--squash';
  // glab queues auto-merge by default when a pipeline runs — be explicit so
  // "merge now" means immediately and auto means queue-when-green.
  const args = ['mr', 'merge', String(mrNumber), '--repo', repoFullName, flag, opts.auto ? '--auto-merge' : '--auto-merge=false'];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  const { stdout, stderr } = await execFileAsync('glab', args, { maxBuffer: 5 * 1024 * 1024, timeout: 30000 });
  return { stdout, stderr };
}

export async function glabMrCancelAuto(repoFullName, mrNumber, opts = {}) {
  const encoded = encodeURIComponent(repoFullName);
  // GitLab 19.5+: cancel_auto_merge; older: cancel_merge_when_pipeline_succeeds
  const endpoints = [
    `projects/${encoded}/merge_requests/${mrNumber}/cancel_auto_merge`,
    `projects/${encoded}/merge_requests/${mrNumber}/cancel_merge_when_pipeline_succeeds`,
  ];
  if (opts.dryRun) return { dryRun: true, cmd: `glab api --method POST ${endpoints[0]} (fallback ${endpoints[1]})` };
  let lastErr = null;
  for (const ep of endpoints) {
    try {
      const { stdout } = await execFileAsync('glab', ['api', '--method', 'POST', ep], { maxBuffer: 2 * 1024 * 1024, timeout: 15000 });
      return { cancelled: true, stdout };
    } catch (e) {
      lastErr = e;
      if (e.code === 'ENOENT') throw new Error(`gitlab provider requires glab CLI — not found on PATH; install glab or set scm to github for this repo`);
      const msg = (e.stderr || e.message || '').toString();
      // a 404 on the new endpoint may mean an old server (try the legacy
      // endpoint) or nothing scheduled (surfaces on the second 404)
      if (/404|not found/i.test(msg) && ep === endpoints[0]) continue;
      if (/404|not found|no.*auto|not.*scheduled/i.test(msg)) return { cancelled: false, note: 'no auto-merge scheduled' };
      throw e;
    }
  }
  throw lastErr;
}

export async function glabMrDiff(repoFullName, mrNumber, opts = {}) {
  const args = ['mr', 'diff', String(mrNumber), '--repo', repoFullName, '--raw'];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  const execOpts = { maxBuffer: 20 * 1024 * 1024, timeout: 30000 };
  if (opts.env) execOpts.env = opts.env;
  const execFn = opts.execFn || ((a) => execFileAsync('glab', a, execOpts));
  try {
    const { stdout } = await execFn(args);
    return stdout;
  } catch (e) {
    if (e?.code === 'ENOENT' || /not found/i.test(String(e?.message || ''))) throw new Error('gitlab provider requires glab CLI (https://gitlab.com/gitlab-org/cli) — not found on PATH');
    const msg = (e?.stderr || e?.message || '').toString();
    if (/maxBuffer|too large/i.test(msg)) {
      const err = new Error('diff too large — view the files on GitLab instead');
      err.code = 'DIFF_TOO_LARGE';
      err.stderr = String(e?.stderr || '');
      throw err;
    }
    throw e;
  }
}

export async function glabMrNote(repoFullName, mrNumber, body, opts = {}) {
  const args = ['mr', 'note', String(mrNumber), '--repo', repoFullName, '-m', body];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.map(a => /\s/.test(a) ? JSON.stringify(a) : a).join(' ')}` };
  const execOpts = { maxBuffer: 5 * 1024 * 1024, timeout: 15000 };
  if (opts.env) execOpts.env = opts.env;
  const { stdout } = await execFileAsync('glab', args, execOpts);
  return { stdout, commented: true };
}

export async function glabMrRerun(repoFullName, mrNumber, opts = {}) {
  // Re-run the failed jobs of the MR's latest pipeline. `glab ci retry`
  // with no job arg drops into interactive selection, which hangs headless
  // runs — so resolve the failed job ids first and retry each explicitly.
  const encoded = encodeURIComponent(repoFullName);
  const iid = parseInt(String(mrNumber), 10);
  const pipesPath = `projects/${encoded}/merge_requests/${Number.isFinite(iid) ? iid : mrNumber}/pipelines?per_page=1&order_by=id&sort=desc`;
  const retryShape = `glab ci retry <failed-job-id> -R ${repoFullName}`;
  if (opts.dryRun) return { dryRun: true, cmd: `glab api ${pipesPath} && ${retryShape}` };
  const execFn = opts.execFn || ((a) => execFileAsync('glab', a, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }));
  const asList = (out) => {
    try {
      const parsed = JSON.parse(out);
      return Array.isArray(parsed) ? parsed : (parsed.data || parsed.values || []);
    } catch { return []; }
  };
  const pipes = asList((await execFn(['api', pipesPath])).stdout);
  if (!pipes.length || pipes[0].id == null) {
    const err = new Error(`no pipelines found for MR !${mrNumber} — nothing to re-run`);
    err.code = 'NO_RUN';
    throw err;
  }
  const jobs = asList((await execFn(['api', `projects/${encoded}/pipelines/${pipes[0].id}/jobs?scope[]=failed&per_page=100`])).stdout);
  const ids = jobs.map((j) => j && j.id).filter((id) => id != null);
  if (!ids.length) return { ok: true, retried: [], note: 'no failed jobs in the latest pipeline' };
  for (const id of ids) await execFn(['ci', 'retry', String(id), '-R', repoFullName]);
  return { ok: true, retried: ids };
}

export async function glabDeleteBranch(repoFullName, branch, opts = {}) {
  if (!branch) return { deletedBranch: false };
  const encoded = encodeURIComponent(repoFullName);
  const args = ['api', '--method', 'DELETE', `projects/${encoded}/repository/branches/${encodeURIComponent(branch)}`];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  try {
    await execFileAsync('glab', args, { maxBuffer: 2 * 1024 * 1024, timeout: 15000 });
    return { deletedBranch: true };
  } catch (e) {
    return ScmProvider.swallowBranchDeleteError(e) || (() => { throw e; })();
  }
}

function glabStateOf(view) {
  // glab view may return {state} or an array-wrapped object
  const v = Array.isArray(view) ? view[0] : view;
  return { raw: v || {}, state: String(v?.state || '').toUpperCase() };
}

export async function glabMrClose(repoFullName, mrNumber, opts = {}) {
  if (opts.dryRun) {
    const cmds = [];
    if (opts.comment) cmds.push(`glab mr note ${mrNumber} --repo ${repoFullName} -m ${JSON.stringify(opts.comment)}`);
    cmds.push(`glab mr close ${mrNumber} --repo ${repoFullName}`);
    if (opts.deleteBranch) cmds.push(`glab api --method DELETE projects/${encodeURIComponent(repoFullName)}/repository/branches/<branch>`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  let state = '';
  let branch = '';
  try { const v = await glabMrView(repoFullName, mrNumber); const s = glabStateOf(v); state = s.state; branch = s.raw.source_branch || s.raw.sourceBranch || ''; } catch {}
  if (state === 'MERGED') { const e = new Error(`MR !${mrNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (state === 'CLOSED') return { closed: true, alreadyClosed: true };
  if (opts.comment) {
    try { await glabMrNote(repoFullName, mrNumber, opts.comment); } catch (e) { throw e; }
  }
  try {
    const { stdout } = await execFileAsync('glab', ['mr', 'close', String(mrNumber), '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
    let warning = null;
    let deletedBranch = false;
    if (opts.deleteBranch && branch) {
      const r = await glabDeleteBranch(repoFullName, branch);
      deletedBranch = !!r.deletedBranch;
      warning = r.warning || null;
    }
    return { closed: true, stdout, deletedBranch, warning };
  } catch (e) {
    const msg = (e.stderr || e.message || '').toString();
    if (/already closed/i.test(msg)) return { closed: true, alreadyClosed: true };
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error(`gitlab provider requires glab CLI (https://gitlab.com/gitlab-org/cli) — not found on PATH; install glab or set scm to github for this repo`);
    throw e;
  }
}

export async function glabMrReopen(repoFullName, mrNumber, opts = {}) {
  if (opts.dryRun) {
    const cmds = [`glab mr reopen ${mrNumber} --repo ${repoFullName}`];
    if (opts.comment) cmds.push(`glab mr note ${mrNumber} --repo ${repoFullName} -m ${JSON.stringify(opts.comment)}`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  let state = '';
  try { state = glabStateOf(await glabMrView(repoFullName, mrNumber)).state; } catch {}
  if (state === 'MERGED') { const e = new Error(`MR !${mrNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (state === 'OPENED' || state === 'OPEN') return { reopened: true, alreadyOpen: true };
  const { stdout } = await execFileAsync('glab', ['mr', 'reopen', String(mrNumber), '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
  if (opts.comment) {
    try { await glabMrNote(repoFullName, mrNumber, opts.comment); } catch {}
  }
  return { reopened: true, stdout };
}

export async function glabMrReview(repoFullName, mrNumber, opts = {}) {
  const event = String(opts.event || '').toUpperCase();
  if (!['REQUEST_CHANGES', 'APPROVE', 'COMMENT'].includes(event)) throw new Error(`review event must be REQUEST_CHANGES|APPROVE|COMMENT, got "${opts.event}"`);
  const body = opts.body || '';
  if (event === 'REQUEST_CHANGES' && !body.trim()) { const e = new Error('review body required for REQUEST_CHANGES'); e.code = 'EMPTY_BODY'; throw e; }
  if (opts.dryRun) {
    const cmds = [`glab mr note ${mrNumber} --repo ${repoFullName} -m ${JSON.stringify(body || event)}`];
    if (event === 'REQUEST_CHANGES') cmds.push(`# + add CHANGES_REQUESTED label if the project has it`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds };
  }
  const noteBody = body || (event === 'APPROVE' ? 'Approved' : event === 'REQUEST_CHANGES' ? 'Requesting changes' : 'Comment');
  await glabMrNote(repoFullName, mrNumber, noteBody, opts);
  let reviewDecision = event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : event === 'APPROVE' ? 'APPROVED' : 'COMMENTED';
  if (event === 'REQUEST_CHANGES') {
    // add CHANGES_REQUESTED label if the project has it; note-only fallback otherwise (no throw)
    try {
      const execOpts = { maxBuffer: 2 * 1024 * 1024, timeout: 15000 };
      if (opts.env) execOpts.env = opts.env;
      await execFileAsync('glab', ['mr', 'update', String(mrNumber), '--repo', repoFullName, '--add-label', 'CHANGES_REQUESTED'], execOpts);
    } catch {}
  }
  return { reviewed: true, reviewDecision };
}

export function normalizeGlabNotes(notes) {
  const arr = Array.isArray(notes) ? notes : ((notes && (notes.notes || notes.data)) || []);
  return arr.map(n => ({
    id: n.id ?? null,
    author: n.author?.username || n.author?.name || 'unknown',
    body: n.body || n.note || '',
    createdAt: n.created_at || n.createdAt || null,
    url: n.url || null,
    _raw: n,
  }));
}

export async function glabMrNotes(repoFullName, mrNumber, opts = {}) {
  const encoded = encodeURIComponent(repoFullName);
  const args = ['api', `projects/${encoded}/merge_requests/${mrNumber}/notes`, '--paginate'];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  try {
    const { stdout } = await execFileAsync('glab', args, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
    return normalizeGlabNotes(JSON.parse(stdout));
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error(`gitlab provider requires glab CLI (https://gitlab.com/gitlab-org/cli) — not found on PATH; install glab or set scm to github for this repo`);
    throw e;
  }
}

export function normalizeGlabApprovals(data) {
  const arr = Array.isArray(data) ? data : ((data && data.approved_by) || []);
  return arr.map(a => ({
    id: null,
    author: a.user?.username || a.user?.name || a.username || 'unknown',
    state: 'APPROVED',
    body: '',
    submittedAt: a.created_at || a.approved_at || null,
    url: null,
    _raw: a,
  }));
}

export async function glabMrReviews(repoFullName, mrNumber, opts = {}) {
  const encoded = encodeURIComponent(repoFullName);
  const args = ['api', `projects/${encoded}/merge_requests/${mrNumber}/approvals`];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  try {
    const { stdout } = await execFileAsync('glab', args, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
    return normalizeGlabApprovals(JSON.parse(stdout));
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error('gitlab provider requires glab CLI (https://gitlab.com/gitlab-org/cli) — not found on PATH; install glab or set scm to github for this repo');
    throw e;
  }
}

function countDiffLines(diff) {
  let additions = 0, deletions = 0;
  for (const line of String(diff || '').split('\n')) {
    if (/^(\+\+\+|---)/.test(line)) continue;
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}

export function normalizeGlabChanges(data) {
  const arr = Array.isArray(data) ? data : ((data && data.changes) || []);
  return arr.map(c => {
    const path = c.new_path || c.old_path || c.path || '';
    if (!path) return null;
    const counts = (c.additions == null && c.deletions == null && typeof c.diff === 'string')
      ? countDiffLines(c.diff)
      : { additions: c.additions ?? null, deletions: c.deletions ?? null };
    return { path, additions: counts.additions, deletions: counts.deletions, _raw: c };
  }).filter(Boolean);
}

export async function glabMrChanges(repoFullName, mrNumber, opts = {}) {
  const encoded = encodeURIComponent(repoFullName);
  const args = ['api', `projects/${encoded}/merge_requests/${mrNumber}/changes`];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  try {
    const { stdout } = await execFileAsync('glab', args, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
    return normalizeGlabChanges(JSON.parse(stdout));
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error('gitlab provider requires glab CLI (https://gitlab.com/gitlab-org/cli) — not found on PATH; install glab or set scm to github for this repo');
    throw e;
  }
}

// glabMrNote above is the review/comment primitive every GitLab write path
// already uses; PR compose delegates to it so there is one argv shape.
export async function glabMrComment(repoFullName, mrNumber, body, opts = {}) {
  const text = String(body ?? '');
  if (!text.trim()) {
    const e = new Error('comment body required');
    e.code = 'EMPTY_BODY';
    throw e;
  }
  try {
    return await glabMrNote(repoFullName, mrNumber, text, opts);
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) throw new Error(`gitlab provider requires glab CLI (https://gitlab.com/gitlab-org/cli) — not found on PATH; install glab or set scm to github for this repo`);
    throw e;
  }
}

export async function glabIssueClose(repoFullName, issueNumber, opts = {}) {
  const args = ['issue', 'close', String(issueNumber), '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  const { stdout } = await execFileAsync('glab', args, { maxBuffer: 5 * 1024 * 1024 });
  return { stdout, closed: true };
}

function mapGlabBranch(b) {
  const name = b?.name || b?.branch || '';
  const sha = b?.commit?.id || b?.commit?.short_id || '';
  const dateStr = b?.commit?.committed_date || b?.commit?.created_at || null;
  let lastCommitAt = 0;
  if (dateStr) {
    const t = Date.parse(dateStr);
    if (Number.isFinite(t)) lastCommitAt = Math.floor(t / 1000);
  }
  return { name, displayName: name, lastCommitAt, commitSha: sha ? String(sha).slice(0, 7) : '', isRemote: true, source: 'api' };
}

export async function glabBranchList(repoFullName, opts = {}) {
  const execFn = opts.execFn || ((args) => execFileAsync('glab', args, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 }));
  const encoded = encodeURIComponent(repoFullName);
  try {
    const { stdout } = await execFn(['api', `projects/${encoded}/repository/branches?per_page=100`]);
    const arr = JSON.parse(stdout);
    const list = Array.isArray(arr) ? arr : (arr.data || arr.values || []);
    return list.map(mapGlabBranch).filter((b) => b.name);
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message || '')) {
      const err = new Error('gitlab provider requires glab CLI (https://gitlab.com/gitlab/cli) — not found on PATH; install glab or set scm to github for this repo');
      err.code = 'PROVIDER_MISSING';
      throw err;
    }
    throw e;
  }
}

export async function glabMrCreate(repoFullName, { head, base, title, body, draft } = {}, opts = {}) {
  if (!head || !base || !String(title || '').trim()) {
    const e = new Error('head, base, and title are required to create an MR');
    e.code = 'BAD_ARGS';
    throw e;
  }
  const execFn = opts.execFn || ((args) => execFileAsync('glab', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }));
  const args = ['mr', 'create', '--repo', repoFullName, '--source-branch', head, '--target-branch', base, '--title', String(title).trim()];
  if (body) args.push('--description', String(body));
  let wantDraft = !!draft;
  if (wantDraft) args.push('--draft');
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}` };
  const run = async (a) => execFn(a);
  try {
    let stdout = '';
    try {
      ({ stdout } = await run(args));
    } catch (e) {
      const msg = String(e.stderr || e.message || '');
      if (wantDraft && /unknown flag|draft/i.test(msg)) {
        // older glab without --draft: retry without it, warn instead of fail
        const fallback = args.filter((a) => a !== '--draft');
        ({ stdout } = await run(fallback));
        const urlM = String(stdout || '').match(/https?:\/\/\S+/);
        const url = urlM ? urlM[0].replace(/[),.]*$/, '') : null;
        let number = null;
        if (url) {
          const m = url.match(/merge_requests\/(\d+)/);
          if (m) number = Number(m[1]);
        }
        if (!number) {
          try {
            const existing = await glabMrList(repoFullName, { ...opts, execFn });
            const hit = (existing || []).find((mr) => mr.headRefName === head);
            if (hit) number = hit.number;
          } catch {}
        }
        return { number, url, title: String(title).trim(), headRefName: head, baseRefName: base, isDraft: false, warning: 'draft not supported by this glab version (created as non-draft)', _raw: { stdout: String(stdout || '') } };
      }
      throw e;
    }
    const out = String(stdout || '').trim();
    const urlM = out.match(/https?:\/\/\S+/);
    const url = urlM ? urlM[0].replace(/[),.]*$/, '') : null;
    let number = null;
    if (url) {
      const m = url.match(/merge_requests\/(\d+)/) || out.match(/!(\d+)/);
      if (m) number = Number(m[1]);
    }
    if (!number) {
      const m = out.match(/!(\d+)/);
      if (m) number = Number(m[1]);
    }
    if (!number) {
      // older glab prints little — look up by source branch
      try {
        const existing = await glabMrList(repoFullName, { ...opts, execFn });
        const hit = (existing || []).find((mr) => mr.headRefName === head);
        if (hit) {
          number = hit.number;
          return { number, url: url || hit.url || null, title: String(title).trim(), headRefName: head, baseRefName: base, isDraft: wantDraft, _raw: { stdout: out } };
        }
      } catch {}
    }
    return { number, url, title: String(title).trim(), headRefName: head, baseRefName: base, isDraft: wantDraft, _raw: { stdout: out } };
  } catch (e) {
    if (e.code === 'ENOENT' || (/not found/i.test(e.message || '') && /glab/i.test(e.message || ''))) {
      const err = new Error('gitlab provider requires glab CLI (https://gitlab.com/gitlab/cli) — not found on PATH; install glab or set scm to github for this repo');
      err.code = 'PROVIDER_MISSING';
      throw err;
    }
    const msg = String(e.stderr || e.message || '');
    if (/already exists|already.*open|already.*created/i.test(msg)) {
      const urlM = msg.match(/https?:\/\/\S+/);
      const existingUrl = urlM ? urlM[0].replace(/[),.]*$/, '') : null;
      let existingNumber = null;
      if (existingUrl) {
        const m = existingUrl.match(/merge_requests\/(\d+)/);
        if (m) existingNumber = Number(m[1]);
      }
      if (!existingNumber) {
        try {
          const list = await glabMrList(repoFullName, { ...opts, execFn: opts.execFn });
          const hit = (list || []).find((mr) => mr.headRefName === head);
          if (hit) existingNumber = hit.number;
        } catch {}
      }
      const err = new Error(`an MR already exists for ${head} → ${base}${existingUrl ? `: ${existingUrl}` : ''}`);
      err.code = 'ALREADY_EXISTS';
      err.existingUrl = existingUrl;
      err.existingNumber = existingNumber;
      throw err;
    }
    throw e;
  }
}

export class GitlabScm extends ScmProvider {
	get name() { return 'gitlab'; }
	get hosts() { return ['gitlab.com']; }

	async listPRs(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return glabMrList(repo, opts);
	}
	async getPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrView(repo, num, opts);
	}
	async diffPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrDiff(repo, num, opts);
	}
	async mergePR(a, b, c, d) {
		const { repo, num, strategy, opts } = this._forRepoMerge(a, b, c, d);
		return glabMrMerge(repo, num, strategy, opts);
	}
	async disableAutoMerge(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrCancelAuto(repo, num, opts);
	}
	async supportsRecheck() {
		return true;
	}
	async recheckPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrRerun(repo, num, opts);
	}
	async closePR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrClose(repo, num, opts);
	}
	async reopenPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrReopen(repo, num, opts);
	}
	async reviewPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrReview(repo, num, opts);
	}
	async listComments(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrNotes(repo, num, opts);
	}
	async listReviews(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrReviews(repo, num, opts);
	}
	async listChangedFiles(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabMrChanges(repo, num, opts);
	}
	async commentPR(a, b, c, d) {
		const { repo, num, body, opts } = this._forRepoComment(a, b, c, d);
		return glabMrComment(repo, num, body, opts);
	}
	async addPrLabels(a, b, c, d) {
		const { repo, num, labels, opts } = this._forRepoLabels(a, b, c, d);
		return glabMrAddLabels(repo, num, labels, opts);
	}
	async deleteBranch(a, b, c) {
		const { repo, branch, opts } = this._forRepoBranch(a, b, c);
		return glabDeleteBranch(repo, branch, opts);
	}
	async closeIssue(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return glabIssueClose(repo, num, opts);
	}
	extractBugId(body) { return extractBugId(body); }
	extractLinkedIssueIds(body) { return extractLinkedIssueIds(body); }
	deriveCi(data) { return deriveCi(data); }
	async createPR(a, b, c) {
		const { repo, params, opts } = this._forRepoCreate(a, b, c);
		return glabMrCreate(repo, params, opts);
	}
	async listBranches(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return glabBranchList(repo, opts);
	}
	async getDefaultBranch(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		const execFn = opts.execFn || ((args) => execFileAsync('glab', args, { maxBuffer: 2 * 1024 * 1024, timeout: 10000 }));
		try {
			const { stdout } = await execFn(['api', `projects/${encodeURIComponent(repo)}`]);
			try {
				const j = JSON.parse(stdout);
				if (j?.default_branch) return { name: j.default_branch, source: 'api' };
			} catch {}
		} catch {}
		return { name: 'main', source: 'fallback' };
	}
}

export const gitlabProvider = new GitlabScm();
