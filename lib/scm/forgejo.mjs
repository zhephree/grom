import { resolveForgejoBase, authHeaders } from '../forgejo-base.mjs';
import { ScmProvider, stripMarkdownCode, normalizePrAuthor, normalizePrLabels } from './provider.mjs';
import { ensureLabels } from './labels.mjs';

export function normalizeForgejoPr(pr, { base = '', repo = '' } = {}) {
  const number = pr.number ?? pr.id;
  const headRefName = pr.head?.ref || pr.head_branch || pr.headBranch || '';
  return {
    number,
    title: pr.title || '',
    headRefName,
    baseRefName: pr.base?.ref || pr.base_branch || pr.baseBranch || 'main',
    body: pr.body || '',
    url: pr.html_url || pr.url || (base ? `${base}/${repo}/pulls/${number}` : ''),
    state: pr.state || 'open',
    mergeable: pr.mergeable ?? true,
    reviewDecision: pr.reviewDecision ?? null,
    isDraft: !!(pr.draft ?? pr.is_draft ?? false),
    statusCheckRollup: [],
    // keep raw for debugging
    _raw: pr,
    branch: headRefName,
    ci: deriveCi(pr),
    author: normalizePrAuthor(pr.user || pr.author),
    labels: normalizePrLabels(pr.labels ?? pr.label),
    detailBugId: extractBugId(pr.body),
    linkedIssueIds: extractLinkedIssueIds(pr.body),
    mergeSha: pr.merged_commit_id || pr.merge_commit_sha || null,
    updatedAt: pr.updated_at || pr.updatedAt || null,
  };
}

function forgejoApiUrl(base, repo, suffix) {
  // repo may be N-part like group/subgroup/repo — use as-is in path
  return `${base.replace(/\/$/, '')}/api/v1/repos/${repo}${suffix}`;
}

async function forgejoFetch(url, opts = {}) {
  const headers = { Accept: 'application/json', ...authHeaders(), ...(opts.headers || {}) };
  const { fetchFn, ...init } = opts;
  const res = await (fetchFn || fetch)(url, { ...init, headers });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`forgejo api ${res.status} ${res.statusText}: ${text.slice(0, 500)}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

export async function forgejoPrList(repoFullName, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  // Gitea/Forgejo list-pulls defaults to state=open — state:'all' callers
  // (MCP list_prs) need closed too, so ask for everything unless the caller
  // asked for open only. Overview passes no openOnly and filters state itself.
  const state = opts.openOnly ? 'open' : 'all';
  const url = forgejoApiUrl(base, repoFullName, `/pulls?state=${state}`);
  const res = await forgejoFetch(url, { fetchFn: opts.fetchFn });
  const prs = await res.json();
  if (!Array.isArray(prs)) return [];
  return prs.map(pr => normalizeForgejoPr(pr, { base, repo: repoFullName }));
}

export async function forgejoPrView(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}`);
  const res = await forgejoFetch(url, { fetchFn: opts.fetchFn });
  const pr = await res.json();
  return normalizeForgejoPr(pr, { base, repo: repoFullName });
}

export async function forgejoPrAddLabels(repoFullName, prNumber, labels, opts = {}) {
  const list = (Array.isArray(labels) ? labels : [labels]).filter(Boolean).map(String);
  if (!list.length) return { applied: true, labels: [] };
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = `${base.replace(/\/$/, '')}/api/v1/repos/${repoFullName}/issues/${prNumber}/labels`;
  if (opts.dryRun) return { dryRun: true, cmd: `POST ${url} labels=${list.join(',')}` };
  await ensureLabels('forgejo', repoFullName, list, opts);
  await forgejoFetch(url, {
    method: 'POST',
    fetchFn: opts.fetchFn,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ labels: list }),
  });
  return { applied: true, labels: list };
}

export async function forgejoPrDiff(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  // Try diff via API — forgejo serves diff at /pulls/:index.diff or via header Accept
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}.diff`);
  const res = await fetch(url, { headers: { ...authHeaders(), Accept: 'text/plain' } });
  if (!res.ok) {
    // fallback: try git-style diff endpoint
    const alt = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/diff`);
    const r2 = await fetch(alt, { headers: { ...authHeaders(), Accept: 'text/plain' } });
    if (!r2.ok) throw new Error(`forgejo diff fetch failed: ${res.status} ${await res.text().catch(() => '')}`);
    return r2.text();
  }
  return res.text();
}

export async function forgejoPrMerge(repoFullName, prNumber, strategy = 'merge', opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/merge`);
  // Forgejo merge API expects JSON body with Do: merge|rebase|rebase-merge|squash
  let Do = 'merge';
  if (strategy === 'rebase') Do = 'rebase';
  else if (strategy === 'squash') Do = 'squash';
  else if (strategy === 'merge') Do = 'merge';
  const payload = { Do };
  // queue-when-green instead of merging immediately
  if (opts.auto) payload.merge_when_checks_succeed = true;
  const body = JSON.stringify(payload);
  if (opts.dryRun) return { dryRun: true, url, body };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`forgejo merge failed ${res.status}: ${text.slice(0, 1000)}`);
  }
  const data = await res.json().catch(() => ({}));
  return { merged: true, autoQueued: !!opts.auto, data };
}

export async function forgejoPrCancelAuto(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/merge`);
  if (opts.dryRun) return { dryRun: true, cmd: `DELETE ${url}`, url };
  const fetchFn = opts.fetchFn || fetch;
  const res = await fetchFn(url, { method: 'DELETE', headers: { ...authHeaders() } });
  if (res.status === 204 || res.ok) return { cancelled: true };
  if (res.status === 404) return { cancelled: false, note: 'no auto-merge scheduled' };
  const text = await res.text().catch(() => '');
  if (res.status === 403) throw new Error(`forgejo cancel auto-merge forbidden (not yours?): ${text.slice(0, 300)}`);
  throw new Error(`forgejo cancel auto-merge failed ${res.status}: ${text.slice(0, 500)}`);
}

export async function forgejoPrComment(repoFullName, prNumber, body, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/issues/${prNumber}/comments`);
  if (opts.dryRun) return { dryRun: true, cmd: `POST ${url} {"body": ${JSON.stringify(body)}}`, url, body: JSON.stringify({ body }) };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders(opts.token) },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`forgejo comment failed ${res.status}: ${text.slice(0, 500)}`);
  }
  return { commented: true, data: await res.json().catch(() => ({})) };
}

export async function forgejoDeleteBranch(repoFullName, branch, opts = {}) {
  if (!branch) return { deletedBranch: false };
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/branches/${encodeURIComponent(branch)}`);
  if (opts.dryRun) return { dryRun: true, cmd: `DELETE ${url}`, url };
  const res = await fetch(url, { method: 'DELETE', headers: { ...authHeaders() } });
  if (res.ok || res.status === 404) {
    return res.status === 404 ? { deletedBranch: false, warning: 'branch already gone (404)' } : { deletedBranch: true };
  }
  if ([403, 422].includes(res.status)) {
    const text = await res.text().catch(() => '');
    return { deletedBranch: false, warning: `branch delete skipped (${res.status}): ${text.slice(0, 200)}` };
  }
  const text = await res.text().catch(() => '');
  throw new Error(`forgejo branch delete failed ${res.status}: ${text.slice(0, 500)}`);
}

function forgejoStateOf(pr) {
  const v = Array.isArray(pr) ? pr[0] : pr;
  const merged = v?.merged === true;
  const s = String(v?.state || 'open').toUpperCase();
  if (merged || s === 'MERGED') return { raw: v || {}, state: 'MERGED' };
  if (s === 'CLOSED' || s === 'CLOSE') return { raw: v || {}, state: 'CLOSED' };
  return { raw: v || {}, state: 'OPEN' };
}

export async function forgejoPrClose(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  if (opts.dryRun) {
    const cmds = [];
    // provider-native comment endpoint where supported, otherwise comment-then-close uniformly
    cmds.push(`POST ${forgejoApiUrl(base, repoFullName, `/issues/${prNumber}/comments`)}${opts.comment ? ` {"body": ${JSON.stringify(opts.comment)}}` : ' (no comment)'}`);
    cmds.push(`POST ${forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/close`)} (fallback PATCH {state:"closed"})`);
    if (opts.deleteBranch) cmds.push(`DELETE ${forgejoApiUrl(base, repoFullName, '/branches/<branch>')}`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds, url: base };
  }
  let st = '';
  let branch = '';
  try { const s = forgejoStateOf(await forgejoPrView(repoFullName, prNumber, opts)); st = s.state; branch = s.raw.headRefName || ''; } catch {}
  if (st === 'MERGED') { const e = new Error(`PR #${prNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (st === 'CLOSED') return { closed: true, alreadyClosed: true };
  if (opts.comment) {
    try { await forgejoPrComment(repoFullName, prNumber, opts.comment, opts); } catch (e) { throw e; }
  }
  // Probe POST .../close (newer Gitea/Forgejo), then PATCH {state:'closed'} shim
  let closed = false;
  let data = null;
  const closeUrl = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/close`);
  try {
    const res = await forgejoFetch(closeUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    data = await res.json().catch(() => ({}));
    closed = true;
  } catch (e) {
    if (e.status && e.status !== 404 && e.status !== 405 && e.status !== 501) throw e;
    const patchUrl = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}`);
    const res = await fetch(patchUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ state: 'closed' }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`forgejo close failed ${res.status}: ${text.slice(0, 500)}`);
    }
    data = await res.json().catch(() => ({}));
    closed = true;
  }
  let warning = null;
  let deletedBranch = false;
  if (opts.deleteBranch && branch) {
    const r = await forgejoDeleteBranch(repoFullName, branch, opts);
    deletedBranch = !!r.deletedBranch;
    warning = r.warning || null;
  }
  return { closed, data, deletedBranch, warning };
}

export async function forgejoPrReopen(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  if (opts.dryRun) {
    const cmds = [`POST ${forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/reopen`)} (fallback PATCH {state:"open"})`];
    if (opts.comment) cmds.push(`POST ${forgejoApiUrl(base, repoFullName, `/issues/${prNumber}/comments`)} {"body": ${JSON.stringify(opts.comment)}}`);
    return { dryRun: true, cmd: cmds.join(' && '), commands: cmds, url: base };
  }
  let st = '';
  try { st = forgejoStateOf(await forgejoPrView(repoFullName, prNumber, opts)).state; } catch {}
  if (st === 'MERGED') { const e = new Error(`PR #${prNumber} is already merged`); e.code = 'ALREADY_MERGED'; throw e; }
  if (st === 'OPEN') return { reopened: true, alreadyOpen: true };
  try {
    const res = await forgejoFetch(forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/reopen`), { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    const data = await res.json().catch(() => ({}));
    if (opts.comment) {
      try { await forgejoPrComment(repoFullName, prNumber, opts.comment, opts); } catch {}
    }
    return { reopened: true, data };
  } catch (e) {
    if (e.status && e.status !== 404 && e.status !== 405 && e.status !== 501) throw e;
    const patchUrl = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}`);
    const res = await fetch(patchUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ state: 'open' }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`forgejo reopen failed ${res.status}: ${text.slice(0, 500)}`);
    }
    const data = await res.json().catch(() => ({}));
    if (opts.comment) {
      try { await forgejoPrComment(repoFullName, prNumber, opts.comment, opts); } catch {}
    }
    return { reopened: true, data };
  }
}

export async function forgejoPrReview(repoFullName, prNumber, opts = {}) {
  const event = String(opts.event || '').toUpperCase();
  if (!['REQUEST_CHANGES', 'APPROVE', 'COMMENT'].includes(event)) throw new Error(`review event must be REQUEST_CHANGES|APPROVE|COMMENT, got "${opts.event}"`);
  const body = opts.body || '';
  if (event === 'REQUEST_CHANGES' && !body.trim()) { const e = new Error('review body required for REQUEST_CHANGES'); e.code = 'EMPTY_BODY'; throw e; }
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/reviews`);
  if (opts.dryRun) return { dryRun: true, cmd: `POST ${url} {"event": "${event}", "body": ${JSON.stringify(body || event)}} (fallback: issue comment)`, url };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders(opts.token) },
      body: JSON.stringify({ event, body: body || event }),
    });
    if (!res.ok) throw new Error(`reviews endpoint ${res.status}`);
    const data = await res.json().catch(() => ({}));
    return { reviewed: true, data, reviewDecision: event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : event === 'APPROVE' ? 'APPROVED' : 'COMMENTED' };
  } catch {
    // Gitea-version fallback: plain issue comment with a prefix, synthesized decision for the UI badge
    const prefix = event === 'REQUEST_CHANGES' ? '[CHANGES REQUESTED] ' : event === 'APPROVE' ? '[APPROVED] ' : '';
    await forgejoPrComment(repoFullName, prNumber, prefix + (body || event), opts);
    return { reviewed: true, via: 'comment', reviewDecision: event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : event === 'APPROVE' ? 'APPROVED' : 'COMMENTED' };
  }
}

export function normalizeForgejoComments(comments, base, repoFullName, prNumber) {
  const arr = Array.isArray(comments) ? comments : [];
  return arr.map(c => ({
    id: c.id ?? null,
    author: c.user?.login || c.user?.full_name || 'unknown',
    body: c.body || '',
    createdAt: c.created_at || c.updated_at || null,
    url: c.html_url || `${base}/${repoFullName}/pulls/${prNumber}#issuecomment-${c.id ?? ''}`,
    _raw: c,
  }));
}

export async function forgejoPrComments(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/issues/${prNumber}/comments`);
  if (opts.dryRun) return { dryRun: true, cmd: `GET ${url}`, url };
  const res = await forgejoFetch(url);
  const arr = await res.json();
  return normalizeForgejoComments(arr, base, repoFullName, prNumber);
}

function normalizeForgejoReviewState(state) {
  const s = String(state || '').toUpperCase();
  if (s === 'REQUEST_CHANGES') return 'CHANGES_REQUESTED';
  if (s === 'COMMENT') return 'COMMENTED';
  return s;
}

export function normalizeForgejoReviews(reviews) {
  const arr = Array.isArray(reviews) ? reviews : [];
  return arr.map(r => ({
    id: r.id ?? null,
    author: r.user?.login || r.user?.full_name || 'unknown',
    state: normalizeForgejoReviewState(r.state),
    body: r.body || '',
    submittedAt: r.submitted_at || r.submittedAt || null,
    url: r.html_url || null,
    _raw: r,
  }));
}

export async function forgejoPrReviews(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/reviews`);
  if (opts.dryRun) return { dryRun: true, cmd: `GET ${url}`, url };
  const res = await forgejoFetch(url);
  return normalizeForgejoReviews(await res.json());
}

export function normalizeForgejoFiles(files) {
  const arr = Array.isArray(files) ? files : [];
  return arr.map(f => ({
    path: f.filename || f.path || f.name || '',
    additions: f.additions ?? null,
    deletions: f.deletions ?? null,
    _raw: f,
  })).filter(f => f.path);
}

export async function forgejoPrFiles(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/files`);
  if (opts.dryRun) return { dryRun: true, cmd: `GET ${url}`, url };
  const res = await forgejoFetch(url);
  return normalizeForgejoFiles(await res.json());
}

export function deriveCi(pr) {
  if (!pr) return 'unknown';
  // Forgejo PR has mergeable + state; no statusCheckRollup equivalent
  // If PR object has mergeable flag and state, map to pass/pending/fail
  if (pr.merged === true || String(pr.state).toLowerCase() === 'closed' && pr.merged) return 'pass';
  if (pr.mergeable === false) return 'fail';
  // Otherwise unknown/pending — forgejo doesn't expose checks in PR list by default
  return 'unknown';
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
  // GROM-21: `grom-21` (any case) is a bug id like `forgejo-123`.
  m = text.match(/(?<![\w-])scan-[a-z0-9-]+\b/i);
  if (m) return m[0];
  m = text.match(/\bgrom-\d+\b/i);
  if (m) return m[0].toLowerCase();
  m = text.match(/\bforgejo-\d+\b/i) || text.match(/\bgl-\d+\b/i) || text.match(/\bgh-\d+\b/i);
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

function mapForgejoBranch(b) {
  const name = b?.name || b?.branch || '';
  const sha = b?.commit?.id || b?.commit?.sha || '';
  const ts = b?.commit?.timestamp || b?.commit?.created || b?.commit?.created_at || null;
  let lastCommitAt = 0;
  if (ts) {
    if (typeof ts === 'number') lastCommitAt = ts > 1e12 ? Math.floor(ts / 1000) : ts;
    else {
      const t = Date.parse(ts);
      if (Number.isFinite(t)) lastCommitAt = Math.floor(t / 1000);
    }
  }
  return { name, displayName: name, lastCommitAt, commitSha: sha ? String(sha).slice(0, 7) : '', isRemote: true, source: 'api' };
}

export async function forgejoBranchList(repoFullName, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const fetchFn = opts.fetchFn || fetch;
  const res = await fetchFn(forgejoApiUrl(base, repoFullName, '/branches?limit=50'), { headers: { ...authHeaders() } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    if (text && /host unknown|refusing to guess|set hosts/i.test(text)) {
      const err = new Error(text.slice(0, 400));
      err.code = 'UNKNOWN_HOST';
      throw err;
    }
    const err = new Error(`forgejo branch list failed ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  const arr = await res.json().catch(() => []);
  const list = Array.isArray(arr) ? arr : [];
  return list.map(mapForgejoBranch).filter((b) => b.name);
}

export async function forgejoPrCreate(repoFullName, { head, base, title, body, draft } = {}, opts = {}) {
  if (!head || !base || !String(title || '').trim()) {
    const e = new Error('head, base, and title are required to create a PR');
    e.code = 'BAD_ARGS';
    throw e;
  }
  const fetchFn = opts.fetchFn || fetch;
  if (opts.dryRun) {
    const baseUrl = await resolveForgejoBase(repoFullName, opts).catch(() => '<base>');
    return { dryRun: true, cmd: `POST ${baseUrl}/api/v1/repos/${repoFullName}/pulls {"head":"${head}","base":"${base}","title":${JSON.stringify(String(title).trim())}}`, url: baseUrl };
  }
  const apiBase = await resolveForgejoBase(repoFullName, opts);
  const payload = { head, base, title: String(title).trim(), body: body || '' };
  if (draft) payload.draft = true;
  const res = await fetchFn(forgejoApiUrl(apiBase, repoFullName, '/pulls'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(payload),
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    if (res.status === 404 && /host unknown|refusing to guess/i.test(text)) {
      const err = new Error(text.slice(0, 400));
      err.code = 'UNKNOWN_HOST';
      throw err;
    }
    if (res.status === 409 || /already exists|already.*open/i.test(text)) {
      let data = null;
      try { data = JSON.parse(text); } catch {}
      const existingUrl = data?.html_url || data?.url || null;
      let existingNumber = data?.number ?? data?.id ?? null;
      if (existingUrl && !existingNumber) {
        const m = String(existingUrl).match(/\/pulls\/(\d+)/);
        if (m) existingNumber = Number(m[1]);
      }
      const err = new Error(`a PR already exists for ${head} → ${base}${existingUrl ? `: ${existingUrl}` : ''}`);
      err.code = 'ALREADY_EXISTS';
      err.existingUrl = existingUrl;
      err.existingNumber = existingNumber;
      throw err;
    }
    const err = new Error(`forgejo create failed ${res.status}: ${text.slice(0, 500)}`);
    err.status = res.status;
    throw err;
  }
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return {
    number: data?.number ?? data?.id ?? null,
    url: data?.html_url || data?.url || `${apiBase}/${repoFullName}/pulls/${data?.number ?? ''}`,
    title: String(title).trim(),
    headRefName: data?.head?.ref || head,
    baseRefName: data?.base?.ref || base,
    isDraft: !!(data?.draft ?? draft),
    _raw: data,
  };
}

// Recheck support is version-gated: the rerun endpoints only exist on
// Forgejo 17+ / Gitea 1.26+ (older servers 404). Probe once per minute per
// base — a failed probe means unsupported, never a throw, so the PR view
// (which asks every render) stays cheap and unbreakable.
const recheckSupportCache = new Map();
const RECHECK_PROBE_TTL_MS = 60_000;

function rerunSupportedByVersion(version) {
  const v = String(version || '');
  let m = v.match(/^1\.(\d+)/);
  if (m) return Number(m[1]) >= 26; // gitea-style 1.x line
  m = v.match(/(\d+)/);
  return m ? Number(m[1]) >= 17 : false;
}

export async function forgejoSupportsRecheck(repoFullName, opts = {}) {
  let base = null;
  try {
    base = await resolveForgejoBase(repoFullName, opts);
  } catch { return false; }
  const now = Date.now();
  const hit = recheckSupportCache.get(base);
  if (hit && now - hit.at < RECHECK_PROBE_TTL_MS) return hit.ok;
  const fetchFn = opts.fetchFn || fetch;
  let ok = false;
  try {
    const res = await fetchFn(`${base.replace(/\/$/, '')}/api/v1/version`, { headers: { ...authHeaders() } });
    if (res.ok) ok = rerunSupportedByVersion((await res.json()).version);
  } catch { ok = false; }
  recheckSupportCache.set(base, { at: now, ok });
  return ok;
}

export async function forgejoPrRerun(repoFullName, prNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const api = forgejoApiUrl(base, repoFullName, '');
  const shape = `POST ${api}/actions/jobs/<failed-job-id>/rerun`;
  if (opts.dryRun) return { dryRun: true, cmd: `GET ${api}/pulls/${prNumber} && GET ${api}/actions/runs && ${shape}` };
  if (!(await forgejoSupportsRecheck(repoFullName, opts))) {
    const err = new Error('forgejo instance predates the actions rerun API (needs Forgejo 17+ / Gitea 1.26+)');
    err.code = 'RECHECK_UNSUPPORTED';
    throw err;
  }
  const fetchFn = opts.fetchFn || fetch;
  const get = async (suffix) => {
    const res = await fetchFn(`${api}${suffix}`, { headers: { ...authHeaders() } });
    if (!res.ok) {
      const err = new Error(`forgejo actions ${res.status} on ${suffix}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  };
  const pr = await get(`/pulls/${prNumber}`);
  const head = pr?.head?.ref || pr?.head_branch || '';
  const runsRaw = await get('/actions/runs');
  const runs = Array.isArray(runsRaw) ? runsRaw : (runsRaw.runs || runsRaw.workflow_runs || []);
  const mine = runs.filter((r) => (r.head_branch || r.head?.ref || r.headBranch) === head);
  const run = mine.sort((a, b) => (b.id || 0) - (a.id || 0))[0];
  if (!run || run.id == null) {
    const err = new Error(`no actions runs found for branch ${head || '(unknown)'} — nothing to re-run`);
    err.code = 'NO_RUN';
    throw err;
  }
  let jobs = [];
  try {
    const jobsRaw = await get(`/actions/runs/${run.id}/jobs`);
    jobs = Array.isArray(jobsRaw) ? jobsRaw : (jobsRaw.jobs || []);
  } catch (e) {
    if (e.status !== 404) throw e;
  }
  const failed = jobs.filter((j) => ['FAILURE', 'FAILED', 'ERROR'].includes(String(j.conclusion || j.status || '').toUpperCase()));
  if (!failed.length) return { ok: true, runId: run.id, retried: [], note: 'no failed jobs in the latest run' };
  for (const j of failed) {
    await fetchFn(`${api}/actions/jobs/${j.id}/rerun`, { method: 'POST', headers: { ...authHeaders() } });
  }
  return { ok: true, reran: 'failed', runId: run.id, retried: failed.map((j) => j.id) };
}

export class ForgejoScm extends ScmProvider {
	get name() { return 'forgejo'; }
	get hosts() { return []; }

	async listPRs(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return forgejoPrList(repo, opts);
	}
	async getPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrView(repo, num, opts);
	}
	async mergePR(a, b, c, d) {
		const { repo, num, strategy, opts } = this._forRepoMerge(a, b, c, d);
		return forgejoPrMerge(repo, num, strategy, opts);
	}
	async disableAutoMerge(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrCancelAuto(repo, num, opts);
	}
	async supportsRecheck(a, b) {
		const { repo, opts } = this._forRepo(a, b);
		return forgejoSupportsRecheck(repo, opts);
	}
	async recheckPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrRerun(repo, num, opts);
	}
	async closePR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrClose(repo, num, opts);
	}
	async reopenPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrReopen(repo, num, opts);
	}
	async reviewPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrReview(repo, num, opts);
	}
	async listComments(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrComments(repo, num, opts);
	}
	async listReviews(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrReviews(repo, num, opts);
	}
	async listChangedFiles(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrFiles(repo, num, opts);
	}
	async commentPR(a, b, c, d) {
		const { repo, num, body, opts } = this._forRepoComment(a, b, c, d);
		return forgejoPrComment(repo, num, body, opts);
	}
	async addPrLabels(a, b, c, d) {
		const { repo, num, labels, opts } = this._forRepoLabels(a, b, c, d);
		return forgejoPrAddLabels(repo, num, labels, opts);
	}
	async deleteBranch(a, b, c) {
		const { repo, branch, opts } = this._forRepoBranch(a, b, c);
		return forgejoDeleteBranch(repo, branch, opts);
	}
	async diffPR(a, b, c) {
		const { repo, num, opts } = this._forRepoNum(a, b, c);
		return forgejoPrDiff(repo, num, opts);
	}
	extractBugId(body) { return extractBugId(body); }
	extractLinkedIssueIds(body) { return extractLinkedIssueIds(body); }
	deriveCi(data) { return deriveCi(data); }
	async createPR(a, b, c) {
		const { repo, params, opts } = this._forRepoCreate(a, b, c);
		return forgejoPrCreate(repo, params, opts);
	}
	async listBranches(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		return forgejoBranchList(repo, opts);
	}
	async getDefaultBranch(repoOrOpts, maybeOpts) {
		const { repo, opts } = this._forRepo(repoOrOpts, maybeOpts);
		try {
			const { resolveForgejoBase: _base } = await import('../forgejo-base.mjs');
			const base = await _base(repo, opts);
			const { authHeaders: _auth } = await import('../forgejo-base.mjs');
			const fetchFn = opts.fetchFn || fetch;
			const res = await fetchFn(`${base.replace(/\/$/, '')}/api/v1/repos/${repo}`, { headers: { Accept: 'application/json', ..._auth() } });
			if (res.ok) {
				const j = await res.json().catch(() => ({}));
				if (j?.default_branch) return { name: j.default_branch, source: 'api' };
			}
		} catch {}
		return { name: 'main', source: 'fallback' };
	}
}

export const forgejoProvider = new ForgejoScm();
