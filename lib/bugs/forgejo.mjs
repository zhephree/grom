import { loadConfig } from '../config.mjs';

const DEFAULT_PRIORITY_LABELS = {
  'p0': 'P1',
  'critical': 'P1',
  'priority:high': 'P1',
  'high': 'P1',
  'p1': 'P2',
  'priority:medium': 'P2',
  'medium': 'P2',
  'p2': 'P3',
  'priority:low': 'P3',
  'low': 'P3',
};

const PRIORITY_RANK = { P1: 0, P2: 1, P3: 2, none: 3 };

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

function derivePriorityFromLabels(labels, priorityLabels) {
  if (!labels || !labels.length) return 'none';
  const mapping = priorityLabels || DEFAULT_PRIORITY_LABELS;
  const labelNames = labels.map(l => (typeof l === 'string' ? l : (l.name || '')).toLowerCase());
  let best = 'none';
  let bestRank = PRIORITY_RANK['none'];
  for (const lbl of labelNames) {
    const prio = mapping[lbl] || mapping[lbl.toLowerCase()];
    if (prio && PRIORITY_RANK[prio] != null && PRIORITY_RANK[prio] < bestRank) {
      best = prio;
      bestRank = PRIORITY_RANK[prio];
    }
  }
  return best;
}

function isSecurityFromLabels(labels) {
  if (!labels) return false;
  return labels.some(l => {
    const n = (typeof l === 'string' ? l : (l.name || '')).toLowerCase();
    return n === 'security' || n === 'sec' || n === 'vulnerability';
  });
}

function mapIssueToBug(issue, repo, priorityLabels) {
  const labels = issue.labels || [];
  const priority = derivePriorityFromLabels(labels, priorityLabels);
  const isSecurity = isSecurityFromLabels(labels);
  const num = issue.number ?? issue.id;
  const bugId = `forgejo-${num}`;
  const base = getForgejoBase();
  return {
    id: bugId,
    number: num,
    repo,
    title: issue.title || '',
    body: issue.body || '',
    priority,
    isSecurityVulnerability: isSecurity,
    createdAt: issue.created_at ? new Date(issue.created_at).getTime() : (issue.createdAt ? new Date(issue.createdAt).getTime() : Date.now()),
    created_at: issue.created_at || issue.createdAt,
    url: issue.html_url || issue.url || `${base}/${repo}/issues/${num}`,
    filePath: '',
    summary: issue.body || '',
    labels,
    linkedIssues: [],
    raw: issue,
  };
}

export async function forgejoBugsList(repoFullName, opts = {}) {
  const priorityLabels = opts.priorityLabels || null;
  const base = getForgejoBase();
  const url = forgejoApiUrl(base, repoFullName, '/issues?state=open&type=issues&limit=100');
  const res = await forgejoFetch(url);
  const issues = await res.json();
  if (!Array.isArray(issues)) return [];
  // filter out PRs if API returns both (forgejo issues API may include pulls)
  const filtered = issues.filter(i => !i.pull_request && i.pull_request == null);
  return filtered.map(issue => mapIssueToBug(issue, repoFullName, priorityLabels));
}

export async function forgejoBugShow(repoFullName, issueNumber) {
  const base = getForgejoBase();
  const cleanNum = String(issueNumber).replace(/^forgejo-/, '');
  const url = forgejoApiUrl(base, repoFullName, `/issues/${cleanNum}`);
  const res = await forgejoFetch(url);
  const issue = await res.json();
  return mapIssueToBug(issue, repoFullName, null);
}

export async function forgejoBugsClose(repoFullName, issueNumber, opts = {}) {
  const base = getForgejoBase();
  const cleanNum = String(issueNumber).replace(/^forgejo-/, '');
  const url = forgejoApiUrl(base, repoFullName, `/issues/${cleanNum}`);
  if (opts.dryRun) return { dryRun: true, url };
  // Forgejo close is PATCH with state closed
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ state: 'closed' }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`forgejo close failed ${res.status}: ${text.slice(0, 500)}`);
  }
  const data = await res.json().catch(() => ({}));
  return { closed: true, data };
}

export function parseBugIdFromBody(body) {
  if (!body) return null;
  const m = body.match(/forgejo-\d+/i) || body.match(/gh-\d+/i) || body.match(/bug_[0-9a-f-]{8,}/i);
  return m ? m[0] : null;
}

export const forgejoProvider = {
  name: 'forgejo',
  async listRepos() {
    return null;
  },
  async listBugs(repo, opts = {}) {
    return forgejoBugsList(repo, opts);
  },
  async getBug(repo, bugId) {
    const num = String(bugId).replace(/^forgejo-/, '');
    return forgejoBugShow(repo, num);
  },
  async closeBug(repo, bugId, opts = {}) {
    const num = String(bugId).replace(/^forgejo-/, '');
    return forgejoBugsClose(repo, num, opts);
  },
  parseBugId: parseBugIdFromBody,
  parseLinkedIssueIds: () => [],
};
