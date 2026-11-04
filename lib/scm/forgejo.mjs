import { loadConfig } from '../config.mjs';

function getForgejoToken() {
  return process.env.FORGEJO_TOKEN || process.env.GITEA_TOKEN || process.env.FORGE_TOKEN || null;
}

function getForgejoBase() {
  if (process.env.FORGEJO_URL) return process.env.FORGEJO_URL.replace(/\/$/, '');
  if (process.env.FORGEJO_HOST) {
    const h = process.env.FORGEJO_HOST.replace(/^https?:\/\//, '').replace(/\/$/, '');
    return `https://${h}`;
  }
  try {
    const cfg = loadConfig();
    for (const [h, v] of Object.entries(cfg.hosts || {})) {
      const lower = String(v).toLowerCase();
      if (lower === 'forgejo' || lower === 'gitea') return `https://${h}`;
    }
  } catch {}
  return 'https://codeberg.org';
}

function authHeaders() {
  const token = getForgejoToken();
  if (token) return { Authorization: `token ${token}` };
  return {};
}

function forgejoApiUrl(base, repo, suffix) {
  // repo may be N-part like group/subgroup/repo — use as-is in path
  return `${base.replace(/\/$/, '')}/api/v1/repos/${repo}${suffix}`;
}

async function forgejoFetch(url, opts = {}) {
  const headers = { Accept: 'application/json', ...authHeaders(), ...(opts.headers || {}) };
  const res = await fetch(url, { ...opts, headers });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`forgejo api ${res.status} ${res.statusText}: ${text.slice(0, 500)}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

export async function forgejoPrList(repoFullName) {
  const base = getForgejoBase();
  const url = forgejoApiUrl(base, repoFullName, '/pulls?state=open');
  const res = await forgejoFetch(url);
  const prs = await res.json();
  if (!Array.isArray(prs)) return [];
  return prs.map(pr => ({
    number: pr.number ?? pr.id,
    title: pr.title || '',
    headRefName: pr.head?.ref || pr.head_branch || pr.headBranch || '',
    baseRefName: pr.base?.ref || pr.base_branch || pr.baseBranch || 'main',
    body: pr.body || '',
    url: pr.html_url || pr.url || `${base}/${repoFullName}/pulls/${pr.number ?? pr.id}`,
    state: pr.state || 'open',
    mergeable: pr.mergeable ?? true,
    statusCheckRollup: [],
    // keep raw for debugging
    _raw: pr,
    branch: pr.head?.ref || pr.head_branch || pr.headBranch || '',
    ci: deriveCi(pr),
    detailBugId: extractBugId(pr.body),
  }));
}

export async function forgejoPrView(repoFullName, prNumber) {
  const base = getForgejoBase();
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}`);
  const res = await forgejoFetch(url);
  const pr = await res.json();
  return {
    number: pr.number ?? pr.id,
    title: pr.title || '',
    body: pr.body || '',
    headRefName: pr.head?.ref || pr.head_branch || pr.headBranch || '',
    baseRefName: pr.base?.ref || pr.base_branch || pr.baseBranch || 'main',
    mergeable: pr.mergeable ?? true,
    reviewDecision: null,
    statusCheckRollup: [],
    url: pr.html_url || pr.url || `${base}/${repoFullName}/pulls/${pr.number ?? pr.id}`,
    state: pr.state || 'open',
    _raw: pr,
  };
}

export async function forgejoPrDiff(repoFullName, prNumber) {
  const base = getForgejoBase();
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
  const base = getForgejoBase();
  const url = forgejoApiUrl(base, repoFullName, `/pulls/${prNumber}/merge`);
  // Forgejo merge API expects JSON body with Do: merge|rebase|rebase-merge|squash
  let Do = 'merge';
  if (strategy === 'rebase') Do = 'rebase';
  else if (strategy === 'squash') Do = 'squash';
  else if (strategy === 'merge') Do = 'merge';
  const body = JSON.stringify({ Do });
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
  return { merged: true, data };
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
  const m = body.match(/bug_[0-9a-f-]{8,}/i) || body.match(/forgejo-\d+/i) || body.match(/gh-\d+/i);
  return m ? m[0] : null;
}

export function extractLinkedIssueIds(body) {
  if (!body) return [];
  return [...body.matchAll(/Closes\s+#(\d+)/gi)].map(m => m[1]);
}

export const forgejoProvider = {
  name: 'forgejo',
  hosts: [],
  listPRs: forgejoPrList,
  getPR: forgejoPrView,
  mergePR: forgejoPrMerge,
  diffPR: forgejoPrDiff,
  deriveCi,
  extractBugId,
  extractLinkedIssueIds: extractLinkedIssueIds,
};
