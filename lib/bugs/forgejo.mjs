import { resolveForgejoBase, authHeaders } from '../forgejo-base.mjs';
import { BugProvider } from './provider.mjs';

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

function mapIssueToBug(issue, repo, priorityLabels, base) {
  const labels = issue.labels || [];
  const priority = derivePriorityFromLabels(labels, priorityLabels);
  const isSecurity = isSecurityFromLabels(labels);
  const num = issue.number ?? issue.id;
  const bugId = `forgejo-${num}`;
  const fallbackBase = base || 'https://codeberg.org';
  return {
    id: bugId,
    number: num,
    repo,
    status: String(issue.state || 'open').toLowerCase(),
    title: issue.title || '',
    body: issue.body || '',
    priority,
    isSecurityVulnerability: isSecurity,
    createdAt: issue.created_at ? new Date(issue.created_at).getTime() : (issue.createdAt ? new Date(issue.createdAt).getTime() : Date.now()),
    created_at: issue.created_at || issue.createdAt,
    url: issue.html_url || issue.url || `${fallbackBase}/${repo}/issues/${num}`,
    filePath: '',
    summary: issue.body || '',
    labels,
    linkedIssues: [],
    raw: issue,
  };
}

export async function forgejoBugsList(repoFullName, opts = {}) {
  const priorityLabels = opts.priorityLabels || null;
  const base = await resolveForgejoBase(repoFullName, opts);
  const url = forgejoApiUrl(base, repoFullName, '/issues?state=open&type=issues&limit=100');
  const res = await forgejoFetch(url);
  const issues = await res.json();
  if (!Array.isArray(issues)) return [];
  // filter out PRs if API returns both (forgejo issues API may include pulls)
  const filtered = issues.filter(i => !i.pull_request && i.pull_request == null);
  return filtered.map(issue => mapIssueToBug(issue, repoFullName, priorityLabels, base));
}

export async function forgejoBugShow(repoFullName, issueNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const cleanNum = String(issueNumber).replace(/^forgejo-/, '');
  const url = forgejoApiUrl(base, repoFullName, `/issues/${cleanNum}`);
  const res = await forgejoFetch(url);
  const issue = await res.json();
  return mapIssueToBug(issue, repoFullName, null, base);
}

export async function forgejoBugsClose(repoFullName, issueNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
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

export async function forgejoIssueComment(repoFullName, issueNumber, body, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const cleanNum = String(issueNumber).replace(/^forgejo-/, '');
  const url = forgejoApiUrl(base, repoFullName, `/issues/${cleanNum}/comments`);
  if (opts.dryRun) return { dryRun: true, url };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`forgejo comment failed ${res.status}: ${text.slice(0, 500)}`);
  }
  const data = await res.json().catch(() => ({}));
  return { commented: true, data };
}

export async function forgejoIssueReopen(repoFullName, issueNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const cleanNum = String(issueNumber).replace(/^forgejo-/, '');
  const url = forgejoApiUrl(base, repoFullName, `/issues/${cleanNum}`);
  if (opts.dryRun) return { dryRun: true, url };
  const res = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ state: 'open' }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`forgejo reopen failed ${res.status}: ${text.slice(0, 500)}`);
  }
  const data = await res.json().catch(() => ({}));
  return { reopened: true, data };
}

export async function forgejoIssueComments(repoFullName, issueNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const cleanNum = String(issueNumber).replace(/^forgejo-/, '');
  const url = forgejoApiUrl(base, repoFullName, `/issues/${cleanNum}/comments`);
  if (opts.dryRun) return { dryRun: true, url };
  const res = await forgejoFetch(url);
  const raw = await res.json();
  if (!Array.isArray(raw)) return [];
  return raw.map(c => ({
    id: c.id ?? null,
    author: c.user?.login || c.user?.username || 'unknown',
    body: c.body || '',
    createdAt: c.created_at || c.createdAt || null,
    url: c.html_url || null,
    _raw: c,
  }));
}

export function parseBugIdFromBody(body) {
  if (!body) return null;
  const m = body.match(/forgejo-\d+/i) || body.match(/gh-\d+/i) || body.match(/bug_[0-9a-f-]{8,}/i);
  return m ? m[0] : null;
}

export class ForgejoBugs extends BugProvider {
	get name() { return 'forgejo'; }
	async listRepos() { return null; }
	async listBugs(a, b) {
		const { repo, opts } = this._forRepoList(a, b);
		return forgejoBugsList(repo, opts);
	}
	async getBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^forgejo-/, '');
		return forgejoBugShow(repo, num, opts);
	}
	async closeBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^forgejo-/, '');
		return forgejoBugsClose(repo, num, opts);
	}
	async reopenBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^forgejo-/, '');
		return forgejoIssueReopen(repo, num, opts);
	}
	async commentBug(a, b, c, d) {
		const { repo, bugId, body, opts } = this._forRepoComment(a, b, c, d);
		const num = String(bugId).replace(/^forgejo-/, '');
		return forgejoIssueComment(repo, num, body, opts);
	}
	async listComments(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^forgejo-/, '');
		return forgejoIssueComments(repo, num, opts);
	}
	parseBugId(body) { return parseBugIdFromBody(body); }
	parseLinkedIssueIds() { return []; }
	async createBug(repo, data, opts = {}) {
		if (typeof repo === 'object') { opts = data || {}; data = repo; repo = this.repo; }
		const title = String(data.title || '').trim();
		if (!title) throw Object.assign(new Error('title required'), { code: 'BAD_ARGS' });
		let body = data.body || '';
		if (data.prompt) body += `\n\nAgent prompt:\n${data.prompt}`;
		try {
			const base = resolveForgejoBase(repo, opts.config);
			const res = await forgejoFetch(forgejoApiUrl(base, repo, '/issues'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, body: body || title, labels: data.labels || [] }) });
			const j = await res.json();
			const number = j.number ?? j.id ?? null;
			return { id: number ? `forgejo-${number}` : `forgejo-${Date.now()}`, number, repo, title, body, url: j.html_url || j.url || '', source: 'forgejo', status: 'open', labels: data.labels || [], raw: j };
		} catch (e) {
			throw Object.assign(new Error(String(e.message || 'forgejo create failed').replace(/<[^>]*>/g, '')), { code: e.status ? 'PROVIDER_ERROR' : (e.code || 'PROVIDER_ERROR') });
		}
	}
	async updateBug() { throw Object.assign(new Error('forgejo provider does not implement updateBug'), { code: 'NOT_IMPLEMENTED' }); }
}

export const forgejoProvider = new ForgejoBugs();
