import { execFileLogged as execFileAsync } from '../exec.mjs';
import { BugProvider } from './provider.mjs';
import { normalizeStatus, coerceStatus, isTerminalStatus, parseStatusFromLabels, statusLabelFor, otherStatusLabels, AGENT_LABEL } from '../issues/status.mjs';
import { writeOverlay, clearOverlay, resolveScmStatus } from '../issues/overlay.mjs';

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

function deriveStatus(issue) {
  const state = String(issue.state || 'open').toLowerCase();
  if (state === 'closed') return 'resolved';
  return parseStatusFromLabels(issue.labels);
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
    status: deriveStatus(issue),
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

// Merge the local overlay over tracker state: labels win when they name a
// status, otherwise a remembered overlay (e.g. dismissed, or a status set
// while label writes were failing) wins.
function withOverlay(repo, bug, opts) {
  try {
    const { status, overlay, claimedByAgent } = resolveScmStatus(repo, bug.id, { status: bug.status, labels: bug.labels, dataHome: opts?.dataHome });
    const out = { ...bug, status, claimedByAgent: claimedByAgent === true };
    if (overlay) out._overlay = overlay;
    return out;
  } catch { return bug; }
}

function fullId(bugId) {
  const s = String(bugId);
  return s.startsWith('gh-') ? s : `gh-${s}`;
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
  return issues.map(issue => withOverlay(repoFullName, mapIssueToBug(issue, repoFullName, priorityLabels), opts));
}

export async function githubBugShow(repoFullName, issueNumber, opts = {}) {
  const { stdout } = await execFileAsync('gh', ['issue', 'view', String(issueNumber), '--repo', repoFullName, '--json', 'number,title,body,labels,url,createdAt,updatedAt,state'], { maxBuffer: 5 * 1024 * 1024 });
  const issue = JSON.parse(stdout);
  return withOverlay(repoFullName, mapIssueToBug(issue, repoFullName, null), opts);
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

// Best-effort `gh label create`: grom never pre-creates status:*/agent
// labels, and `gh issue edit --add-label` fails when the repo doesn't define
// the label. Swallow everything (including "already exists") — the edit below
// surfaces real failures through the overlay fallback.
async function ensureGhLabels(repoFullName, names) {
	for (const name of names) {
		try {
			await execFileAsync('gh', ['label', 'create', name, '--repo', repoFullName, '--description', `grom ${name}`, '--color', '0E8A16'], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
		} catch {}
	}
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
		const out = await githubBugsClose(repo, num, opts);
		// Remember dismissed-vs-resolved: GH has one closed bucket.
		// Closing drops the agent claim either way.
		const st = coerceStatus(opts.state || opts.closeState || 'resolved');
		if (!opts.dryRun) {
			try { await execFileAsync('gh', ['issue', 'edit', num, '--repo', repo, '--remove-label', AGENT_LABEL], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }); } catch {}
		}
		try {
			if (st === 'dismissed') writeOverlay(repo, fullId(bugId), st, { dataHome: opts.dataHome });
			else clearOverlay(repo, fullId(bugId), { dataHome: opts.dataHome });
		} catch {}
		return out;
	}
	async reopenBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^gh-/, '');
		try { clearOverlay(repo, fullId(bugId), { dataHome: opts.dataHome }); } catch {}
		const out = await githubIssueReopen(repo, num, opts);
		// Reopening clears the agent claim — a human took it back.
		if (!opts.dryRun) {
			try { await execFileAsync('gh', ['issue', 'edit', num, '--repo', repo, '--remove-label', AGENT_LABEL], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }); } catch {}
		}
		return out;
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
		const createLabels = [...(data.labels || [])];
		let createStatus = null;
		if (data.status !== undefined) {
			createStatus = normalizeStatus(data.status);
			const l = statusLabelFor(createStatus);
			if (l && !createLabels.some(x => String(typeof x === 'string' ? x : x?.name || '').toLowerCase() === l.toLowerCase())) createLabels.push(l);
		}
		if (createLabels.length) args.push('--label', createLabels.map(l => typeof l === 'string' ? l : l?.name).filter(Boolean).join(','));
		try {
			const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
			const url = String(stdout || '').trim().split('\n').pop() || '';
			const m = url.match(/\/issues\/(\d+)/);
			const number = m ? Number(m[1]) : null;
			const created = { id: number ? `gh-${number}` : `gh-${Date.now()}`, number, repo, title, body, url, source: 'github', status: createStatus && !isTerminalStatus(createStatus) ? createStatus : 'open', labels: createLabels || [], raw: { url } };
			if (createStatus && isTerminalStatus(createStatus) && number) {
				try { await githubBugsClose(repo, number, opts); } catch {}
				try {
					if (createStatus === 'dismissed') writeOverlay(repo, created.id, createStatus, { dataHome: opts.dataHome });
					else clearOverlay(repo, created.id, { dataHome: opts.dataHome });
				} catch {}
				created.status = createStatus;
			}
			return created;
		} catch (e) {
			if (e.code === 'ENOENT') throw Object.assign(new Error('gh CLI not found'), { code: 'PROVIDER_MISSING' });
			throw Object.assign(new Error(String(e.stderr || e.message || 'github create failed').replace(/<[^>]*>/g, '')), { code: 'PROVIDER_ERROR' });
		}
	}
	async updateBug(repo, bugId, patch, opts = {}) {
		if (typeof repo !== 'string' || !repo.includes('/')) { opts = patch || {}; patch = bugId; bugId = repo; repo = this.repo; }
		const r = repo || this.repo;
		const id = fullId(bugId);
		const num = id.replace(/^gh-/, '');
		patch = patch || {};
		const rest = Object.keys(patch).filter(k => !['status', 'title', 'body', 'claimedByAgent'].includes(k) && patch[k] !== undefined);
		if (rest.length) throw Object.assign(new Error(`github updateBug does not support: ${rest.join(', ')}`), { code: 'NOT_IMPLEMENTED' });
		// Terminal states close the tracker issue (GH has one closed bucket —
		// dismissed is remembered via overlay). Closing drops the agent claim.
		if (patch.status !== undefined && isTerminalStatus(normalizeStatus(patch.status))) {
			const st = normalizeStatus(patch.status);
			const args = ['issue', 'close', num, '--repo', r];
			if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}`, status: st, claimedByAgent: false };
			await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
			try { await execFileAsync('gh', ['issue', 'edit', num, '--repo', r, '--remove-label', AGENT_LABEL], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 }); } catch {}
			try {
				if (st === 'dismissed') writeOverlay(r, id, st, { dataHome: opts.dataHome });
				else clearOverlay(r, id, { dataHome: opts.dataHome });
			} catch {}
			const bug = await this.getBug(r, id, opts).catch(() => null);
			return { ...(bug || { id, repo: r, source: 'github' }), status: st, claimedByAgent: false };
		}
		// Active state (or title/body-only): ensure the issue is open, then
		// swap the single status label. Label surgery failures fall back to
		// the local overlay so grom still shows the right status.
		let cur = null;
		if (!opts.dryRun) {
			try { cur = await this.getBug(r, id, opts); } catch {}
		}
		const st = patch.status !== undefined ? normalizeStatus(patch.status) : (cur ? coerceStatus(cur.status) : 'open');
		const have = new Set(((cur?.labels) || []).map(l => String(typeof l === 'string' ? l : l?.name || '').toLowerCase()));
		const args = ['issue', 'edit', num, '--repo', r];
		if (patch.title !== undefined) args.push('--title', String(patch.title));
		if (patch.body !== undefined) args.push('--body', String(patch.body));
		const target = statusLabelFor(st);
		if (target) args.push('--add-label', target);
		// dryRun previews removals unconditionally (have is unknown without a
		// fetch); the live path only removes labels the issue actually has —
		// `gh issue edit` exits 1 on a --remove-label name the repo doesn't
		// define (same guard the `agent` removal below already uses).
		for (const l of otherStatusLabels(st)) {
			if (opts.dryRun || have.has(l.toLowerCase())) args.push('--remove-label', l);
		}
		// Agent claim rides as the `agent` label. Explicit patch.claimedByAgent
		// wins; a status transition without one clears a stale claim; an
		// untouched status preserves whatever is there.
		let agentOp = null;
		if (patch.claimedByAgent === true) agentOp = 'add';
		else if (patch.claimedByAgent === false) agentOp = 'remove';
		else if (patch.status !== undefined) agentOp = 'remove';
		const wantAgent = agentOp === 'add' || (agentOp === null && have.has(AGENT_LABEL));
		if (wantAgent && (opts.dryRun || !have.has(AGENT_LABEL))) args.push('--add-label', AGENT_LABEL);
		// dryRun previews the removal unconditionally (have is unknown without
		// a fetch); the live path only removes when the label is present so
		// `gh issue edit` never errors on a missing label. Title-only updates
		// (agentOp null) leave labels untouched.
		if (!wantAgent && agentOp !== null && (opts.dryRun || have.has(AGENT_LABEL))) args.push('--remove-label', AGENT_LABEL);
		if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}`, status: st, claimedByAgent: wantAgent };
		const needReopen = cur && isTerminalStatus(cur.status);
		const needsEdit = needReopen || patch.title !== undefined || patch.body !== undefined
			|| (target && !have.has(target.toLowerCase()))
			|| otherStatusLabels(st).some(l => have.has(l.toLowerCase()))
			|| wantAgent !== have.has(AGENT_LABEL);
		if (!needsEdit) {
			try { clearOverlay(r, id, { dataHome: opts.dataHome }); } catch {}
			return cur || this.getBug(r, id, opts);
		}
		try {
			if (needReopen) await githubIssueReopen(r, num, opts);
			const missing = [];
			if (target && !have.has(target.toLowerCase())) missing.push(target);
			if (wantAgent && !have.has(AGENT_LABEL)) missing.push(AGENT_LABEL);
			if (missing.length) await ensureGhLabels(r, missing);
			await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
			try { clearOverlay(r, id, { dataHome: opts.dataHome }); } catch {}
			return this.getBug(r, id, opts);
		} catch (e) {
			try { writeOverlay(r, id, st, { dataHome: opts.dataHome }); } catch {}
			return { ...(cur || { id, repo: r, source: 'github' }), status: st, _overlayFallback: true, warning: String(e.message || e).slice(0, 300) };
		}
	}
}

export const githubProvider = new GithubBugs();
