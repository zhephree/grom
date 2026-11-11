import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BugProvider } from './provider.mjs';
const execFileAsync = promisify(execFile);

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

function derivePriorityFromLabels(labels, priorityLabels) {
  if (!labels || !labels.length) return 'none';
  const mapping = priorityLabels || DEFAULT_PRIORITY_LABELS;
  const labelNames = labels.map(l => (typeof l === 'string' ? l : l.name || '').toLowerCase());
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
    const n = (typeof l === 'string' ? l : l.name || '').toLowerCase();
    return n === 'security' || n === 'sec' || n === 'vulnerability';
  });
}

function mapIssueToBug(issue, repo, priorityLabels) {
  const labels = issue.labels || [];
  const priority = derivePriorityFromLabels(labels, priorityLabels);
  const isSecurity = isSecurityFromLabels(labels);
  // Use gh-style id: gh-<number> — stable for worktree/branch naming
  const bugId = `gh-${issue.number}`;
  return {
    id: bugId,
    number: issue.number,
    repo,
    status: String(issue.state || 'open').toLowerCase(),
    title: issue.title || '',
    body: issue.body || '',
    priority,
    isSecurityVulnerability: isSecurity,
    createdAt: issue.createdAt ? new Date(issue.createdAt).getTime() : (issue.created_at ? new Date(issue.created_at).getTime() : Date.now()),
    created_at: issue.createdAt || issue.created_at,
    url: issue.url || '',
    filePath: '',
    summary: issue.body || '',
    labels,
    linkedIssues: [],
    raw: issue,
  };
}

export async function githubBugsList(repoFullName, opts = {}) {
  const priorityLabels = opts.priorityLabels || null;
  const labelFilter = opts.labelFilter || null;
  const args = ['issue', 'list', '--repo', repoFullName, '--state', 'open', '--json', 'number,title,body,labels,url,createdAt,updatedAt,state'];
  if (labelFilter) {
    args.push('--label', labelFilter);
  }
  // Use gh to list issues; if repo has many, limit to 100 for performance
  args.push('--limit', '100');
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
  const issues = JSON.parse(stdout);
  if (!Array.isArray(issues)) return [];
  return issues.map(issue => mapIssueToBug(issue, repoFullName, priorityLabels));
}

export async function githubBugShow(repoFullName, issueNumber) {
  const { stdout } = await execFileAsync('gh', ['issue', 'view', String(issueNumber), '--repo', repoFullName, '--json', 'number,title,body,labels,url,createdAt,updatedAt,state'], { maxBuffer: 5 * 1024 * 1024 });
  const issue = JSON.parse(stdout);
  return mapIssueToBug(issue, repoFullName, null);
}

export async function githubBugsClose(repoFullName, issueNumber, opts = {}) {
  const args = ['issue', 'close', String(issueNumber), '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024 });
  return { stdout, closed: true };
}

export async function githubIssueComment(repoFullName, issueNumber, body, opts = {}) {
  const num = String(issueNumber).replace(/^gh-/, '');
  const args = ['issue', 'comment', num, '--repo', repoFullName, '--body', body];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
  return { stdout, commented: true };
}

export async function githubIssueReopen(repoFullName, issueNumber, opts = {}) {
  const num = String(issueNumber).replace(/^gh-/, '');
  if (opts.dryRun) return { dryRun: true, cmd: `gh issue reopen ${num} --repo ${repoFullName}` };
  try {
    const { stdout } = await execFileAsync('gh', ['issue', 'reopen', num, '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
    return { stdout, reopened: true };
  } catch (e) {
    const msg = (e.stderr?.toString() || e.message || '').toString();
    if (/already open/i.test(msg)) return { reopened: true, alreadyOpen: true };
    // fallback for older gh: edit --state open
    try {
      const r = await execFileAsync('gh', ['issue', 'edit', num, '--repo', repoFullName, '--state', 'open'], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
      return { stdout: r.stdout, reopened: true, viaFallback: true };
    } catch (e2) {
      const m2 = (e2.stderr?.toString() || e2.message || '').toString();
      if (/already open/i.test(m2)) return { reopened: true, alreadyOpen: true };
      throw e;
    }
  }
}

export async function githubIssueComments(repoFullName, issueNumber, opts = {}) {
  const num = String(issueNumber).replace(/^gh-/, '');
  const args = ['issue', 'view', num, '--repo', repoFullName, '--json', 'comments'];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024, timeout: 20000 });
  const data = JSON.parse(stdout);
  const raw = Array.isArray(data) ? data : (data.comments || []);
  return raw.map(c => ({
    id: c.id ?? c.databaseId ?? null,
    author: c.author?.login || c.author?.name || 'unknown',
    body: c.body || c.bodyText || '',
    createdAt: c.createdAt || c.created_at || null,
    url: c.url || null,
    _raw: c,
  }));
}

export function parseBugIdFromBody(body) {
  if (!body) return null;
  // For github provider, bug ids are gh-<n> — match that plus legacy bug_ pattern
  const m = body.match(/gh-\d+/i) || body.match(/bug_[0-9a-f-]{8,}/i);
  return m ? m[0] : null;
}

export class GithubBugs extends BugProvider {
	get name() { return 'github'; }
	async listRepos() { return null; }
	async listBugs(a, b) {
		const { repo, opts } = this._forRepoList(a, b);
		return githubBugsList(repo, opts);
	}
	async getBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^gh-/, '');
		return githubBugShow(repo, num, opts);
	}
	async closeBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^gh-/, '');
		return githubBugsClose(repo, num, opts);
	}
	async reopenBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^gh-/, '');
		return githubIssueReopen(repo, num, opts);
	}
	async commentBug(a, b, c, d) {
		const { repo, bugId, body, opts } = this._forRepoComment(a, b, c, d);
		const num = String(bugId).replace(/^gh-/, '');
		return githubIssueComment(repo, num, body, opts);
	}
	async listComments(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^gh-/, '');
		return githubIssueComments(repo, num, opts);
	}
	parseBugId(body) { return parseBugIdFromBody(body); }
	parseLinkedIssueIds() { return []; }
	async createBug(repo, data, opts = {}) {
		if (typeof repo === 'object') { opts = data || {}; data = repo; repo = this.repo; }
		const title = String(data.title || '').trim();
		if (!title) throw Object.assign(new Error('title required'), { code: 'BAD_ARGS' });
		let body = data.body || '';
		if (data.prompt) body += `\n\n---\nAgent prompt:\n${data.prompt}`;
		if (data.contextBundle) body += `\n\nContext: ${typeof data.contextBundle === 'string' ? data.contextBundle : JSON.stringify(data.contextBundle)}`;
		const args = ['issue', 'create', '--repo', repo, '--title', title, '--body', body || title];
		if (data.labels?.length) args.push('--label', data.labels.join(','));
		try {
			const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
			const url = String(stdout || '').trim().split('\n').pop() || '';
			const m = url.match(/\/issues\/(\d+)/);
			const number = m ? Number(m[1]) : null;
			return { id: number ? `gh-${number}` : `gh-${Date.now()}`, number, repo, title, body, url, source: 'github', status: 'open', labels: data.labels || [], raw: { url } };
		} catch (e) {
			if (e.code === 'ENOENT') throw Object.assign(new Error('gh CLI not found'), { code: 'PROVIDER_MISSING' });
			throw Object.assign(new Error(String(e.stderr || e.message || 'github create failed').replace(/<[^>]*>/g, '')), { code: 'PROVIDER_ERROR' });
		}
	}
	async updateBug() { throw Object.assign(new Error('github provider does not implement updateBug'), { code: 'NOT_IMPLEMENTED' }); }
}

export const githubProvider = new GithubBugs();
