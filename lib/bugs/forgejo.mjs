import { resolveForgejoBase, authHeaders } from '../forgejo-base.mjs';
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

function deriveStatus(issue) {
  const state = String(issue.state || 'open').toLowerCase();
  if (state === 'closed') return 'resolved';
  return parseStatusFromLabels(issue.labels);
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
    status: deriveStatus(issue),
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

// Same overlay rule as github (see github.mjs withOverlay).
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
  return s.startsWith('forgejo-') ? s : `forgejo-${s}`;
}

// Swap the single status:* label via the Forgejo labels API. Creates the
// target label if the repo doesn't have it yet. Throws on any API failure
// so callers can fall back to the local overlay.
async function forgejoSetStatusLabels(repo, num, st, opts = {}) {
  const base = await resolveForgejoBase(repo, opts);
  const showRes = await forgejoFetch(forgejoApiUrl(base, repo, `/issues/${num}`));
  const show = await showRes.json();
  const curLabels = Array.isArray(show.labels) ? show.labels : [];
  const curNames = curLabels.map(l => typeof l === 'string' ? l : l.name);
  const target = statusLabelFor(st);
  const remove = new Set(otherStatusLabels(st).map(l => l.toLowerCase()));
  const finalNames = curNames.filter(n => !remove.has(String(n).toLowerCase()));
  if (target && !finalNames.some(n => String(n).toLowerCase() === target.toLowerCase())) finalNames.push(target);
  const allRes = await forgejoFetch(forgejoApiUrl(base, repo, '/labels?limit=100'));
  const all = await allRes.json().catch(() => []);
  const byName = new Map((Array.isArray(all) ? all : []).map(l => [String(l.name).toLowerCase(), l.id]));
  if (target && !byName.has(target.toLowerCase())) {
    const cr = await fetch(forgejoApiUrl(base, repo, '/labels'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ name: target, color: '#0366d6' }),
    });
    if (!cr.ok) {
      const t = await cr.text().catch(() => '');
      throw new Error(`forgejo label create failed ${cr.status}: ${t.slice(0, 200)}`);
    }
    const created = await cr.json().catch(() => ({}));
    if (created?.id != null) byName.set(target.toLowerCase(), created.id);
  }
  const ids = [];
  for (const n of finalNames) {
    const v = byName.get(String(n).toLowerCase());
    if (v != null) ids.push(v);
  }
  const put = await fetch(forgejoApiUrl(base, repo, `/issues/${num}/labels`), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify({ labels: ids }),
  });
  if (!put.ok) {
    const t = await put.text().catch(() => '');
    throw new Error(`forgejo label replace failed ${put.status}: ${t.slice(0, 200)}`);
  }
  return true;
}

// Ensure/remove the `agent` claim label. Forgejo replaces the whole label
// set, so read-modify-write like forgejoSetStatusLabels. Throws on failure
// so callers can fall back to the local overlay.
async function forgejoEnsureAgentLabel(repo, num, want, opts = {}) {
	const base = await resolveForgejoBase(repo, opts);
	const showRes = await forgejoFetch(forgejoApiUrl(base, repo, `/issues/${num}`));
	const show = await showRes.json();
	const curLabels = Array.isArray(show.labels) ? show.labels : [];
	const names = curLabels.map(l => typeof l === 'string' ? l : l.name);
	const has = names.some(n => String(n).toLowerCase() === AGENT_LABEL);
	if (want === has) return true;
	const finalNames = want ? [...names, AGENT_LABEL] : names.filter(n => String(n).toLowerCase() !== AGENT_LABEL);
	const allRes = await forgejoFetch(forgejoApiUrl(base, repo, '/labels?limit=100'));
	const all = await allRes.json().catch(() => []);
	const byName = new Map((Array.isArray(all) ? all : []).map(l => [String(l.name).toLowerCase(), l.id]));
	if (want && !byName.has(AGENT_LABEL)) {
		const cr = await fetch(forgejoApiUrl(base, repo, '/labels'), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...authHeaders() },
			body: JSON.stringify({ name: AGENT_LABEL, color: '#0366d6' }),
		});
		if (!cr.ok) {
			const t = await cr.text().catch(() => '');
			throw new Error(`forgejo label create failed ${cr.status}: ${t.slice(0, 200)}`);
		}
		const created = await cr.json().catch(() => ({}));
		if (created?.id != null) byName.set(AGENT_LABEL, created.id);
	}
	const ids = [];
	for (const n of finalNames) {
		const v = byName.get(String(n).toLowerCase());
		if (v != null) ids.push(v);
	}
	const put = await fetch(forgejoApiUrl(base, repo, `/issues/${num}/labels`), {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json', ...authHeaders() },
		body: JSON.stringify({ labels: ids }),
	});
	if (!put.ok) {
		const t = await put.text().catch(() => '');
		throw new Error(`forgejo label replace failed ${put.status}: ${t.slice(0, 200)}`);
	}
	return true;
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
  return filtered.map(issue => withOverlay(repoFullName, mapIssueToBug(issue, repoFullName, priorityLabels, base), opts));
}

export async function forgejoBugShow(repoFullName, issueNumber, opts = {}) {
  const base = await resolveForgejoBase(repoFullName, opts);
  const cleanNum = String(issueNumber).replace(/^forgejo-/, '');
  const url = forgejoApiUrl(base, repoFullName, `/issues/${cleanNum}`);
  const res = await forgejoFetch(url);
  const issue = await res.json();
  return withOverlay(repoFullName, mapIssueToBug(issue, repoFullName, null, base), opts);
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
		const out = await forgejoBugsClose(repo, num, opts);
		const st = coerceStatus(opts.state || opts.closeState || 'resolved');
		// Closing drops the agent claim.
		if (!opts.dryRun) {
			try { await forgejoEnsureAgentLabel(repo, num, false, opts); } catch {}
		}
		try {
			if (st === 'dismissed') writeOverlay(repo, fullId(bugId), st, { dataHome: opts.dataHome });
			else clearOverlay(repo, fullId(bugId), { dataHome: opts.dataHome });
		} catch {}
		return out;
	}
	async reopenBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const num = String(bugId).replace(/^forgejo-/, '');
		try { clearOverlay(repo, fullId(bugId), { dataHome: opts.dataHome }); } catch {}
		const out = await forgejoIssueReopen(repo, num, opts);
		// Reopening clears the agent claim — a human took it back.
		if (!opts.dryRun) {
			try { await forgejoEnsureAgentLabel(repo, num, false, opts); } catch {}
		}
		return out;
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
		const createLabels = [...(data.labels || [])];
		let createStatus = null;
		if (data.status !== undefined) {
			createStatus = normalizeStatus(data.status);
			const l = statusLabelFor(createStatus);
			if (l && !createLabels.some(x => String(typeof x === 'string' ? x : x?.name || '').toLowerCase() === l.toLowerCase())) createLabels.push(l);
		}
		try {
			const base = await resolveForgejoBase(repo, opts);
			// Forgejo's create endpoint takes label IDs (int64), not names —
			// resolve first, creating anything missing like forgejoSetStatusLabels.
			const labelIds = [];
			if (createLabels.length) {
				const allRes = await forgejoFetch(forgejoApiUrl(base, repo, '/labels?limit=100'));
				const all = await allRes.json().catch(() => []);
				const byName = new Map((Array.isArray(all) ? all : []).map(l => [String(l.name).toLowerCase(), l.id]));
				for (const entry of createLabels) {
					if (typeof entry === 'number' && Number.isInteger(entry)) { labelIds.push(entry); continue; }
					if (entry != null && typeof entry === 'object' && Number.isInteger(entry.id)) { labelIds.push(entry.id); continue; }
					const name = String(typeof entry === 'string' ? entry : entry?.name ?? '').trim();
					if (!name) continue;
					let id = byName.get(name.toLowerCase());
					if (id == null) {
						try {
							const cr = await fetch(forgejoApiUrl(base, repo, '/labels'), {
								method: 'POST',
								headers: { 'Content-Type': 'application/json', ...authHeaders() },
								body: JSON.stringify({ name, color: '#0366d6' }),
							});
							if (cr.ok) {
								const createdLabel = await cr.json().catch(() => ({}));
								if (createdLabel?.id != null) {
									byName.set(name.toLowerCase(), createdLabel.id);
									id = createdLabel.id;
								}
							}
						} catch {}
					}
					if (id != null) labelIds.push(id);
				}
			}
			const res = await forgejoFetch(forgejoApiUrl(base, repo, '/issues'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title, body: body || title, labels: labelIds }) });
			const j = await res.json();
			const number = j.number ?? j.id ?? null;
			const created = { id: number ? `forgejo-${number}` : `forgejo-${Date.now()}`, number, repo, title, body, url: j.html_url || j.url || '', source: 'forgejo', status: createStatus && !isTerminalStatus(createStatus) ? createStatus : 'open', labels: createLabels, raw: j };
			if (createStatus && isTerminalStatus(createStatus) && number) {
				try { await forgejoBugsClose(repo, number, opts); } catch {}
				try {
					if (createStatus === 'dismissed') writeOverlay(repo, created.id, createStatus, { dataHome: opts.dataHome });
					else clearOverlay(repo, created.id, { dataHome: opts.dataHome });
				} catch {}
				created.status = createStatus;
			}
			return created;
		} catch (e) {
			throw Object.assign(new Error(String(e.message || 'forgejo create failed').replace(/<[^>]*>/g, '')), { code: e.status ? 'PROVIDER_ERROR' : (e.code || 'PROVIDER_ERROR') });
		}
	}
	async updateBug(repo, bugId, patch, opts = {}) {
		if (typeof repo !== 'string' || !repo.includes('/')) { opts = patch || {}; patch = bugId; bugId = repo; repo = this.repo; }
		const r = repo || this.repo;
		const id = fullId(bugId);
		const num = id.replace(/^forgejo-/, '');
		patch = patch || {};
		const rest = Object.keys(patch).filter(k => !['status', 'title', 'body', 'claimedByAgent'].includes(k) && patch[k] !== undefined);
		if (rest.length) throw Object.assign(new Error(`forgejo updateBug does not support: ${rest.join(', ')}`), { code: 'NOT_IMPLEMENTED' });
		if (patch.status !== undefined && isTerminalStatus(normalizeStatus(patch.status))) {
			const st = normalizeStatus(patch.status);
			if (opts.dryRun) return { dryRun: true, status: st, claimedByAgent: false };
			await forgejoBugsClose(r, num, opts);
			// Closing drops the agent claim.
			try { if (!opts.dryRun) await forgejoEnsureAgentLabel(r, num, false, opts); } catch {}
			try {
				if (st === 'dismissed') writeOverlay(r, id, st, { dataHome: opts.dataHome });
				else clearOverlay(r, id, { dataHome: opts.dataHome });
			} catch {}
			const bug = await this.getBug(r, id, opts).catch(() => null);
			return { ...(bug || { id, repo: r, source: 'forgejo' }), status: st, claimedByAgent: false };
		}
		const st = patch.status !== undefined ? normalizeStatus(patch.status) : 'open';
		// Agent claim rides as the `agent` label. Explicit patch.claimedByAgent
		// wins; a status transition without one clears a stale claim.
		let agentOp = null;
		if (patch.claimedByAgent === true) agentOp = 'add';
		else if (patch.claimedByAgent === false) agentOp = 'remove';
		else if (patch.status !== undefined) agentOp = 'remove';
		if (opts.dryRun) return { dryRun: true, status: st, label: statusLabelFor(st), agent: agentOp || 'keep' };
		let cur = null;
		try { cur = await this.getBug(r, id, opts); } catch {}
		const needReopen = cur && isTerminalStatus(cur.status);
		try {
			if (patch.title !== undefined || patch.body !== undefined) {
				const base = await resolveForgejoBase(r, opts);
				const edit = await fetch(forgejoApiUrl(base, r, `/issues/${num}`), {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json', ...authHeaders() },
					body: JSON.stringify({
						...(patch.title !== undefined ? { title: String(patch.title) } : {}),
						...(patch.body !== undefined ? { body: String(patch.body) } : {}),
					}),
				});
				if (!edit.ok) {
					const t = await edit.text().catch(() => '');
					throw new Error(`forgejo edit failed ${edit.status}: ${t.slice(0, 200)}`);
				}
			}
			if (needReopen) await forgejoIssueReopen(r, num, opts);
			if (patch.status !== undefined) await forgejoSetStatusLabels(r, num, st, opts);
			if (agentOp !== null) await forgejoEnsureAgentLabel(r, num, agentOp === 'add', opts);
			try { clearOverlay(r, id, { dataHome: opts.dataHome }); } catch {}
			return this.getBug(r, id, opts);
		} catch (e) {
			try {
				if (patch.status !== undefined || agentOp !== null) {
					const haveAgent = Array.isArray(cur?.labels) && cur.labels.some(l => String(typeof l === 'string' ? l : l?.name || '').toLowerCase() === AGENT_LABEL);
					const wantAgent = agentOp === 'add' || (agentOp === null && haveAgent);
					writeOverlay(r, id, st, { dataHome: opts.dataHome, claimedByAgent: wantAgent });
				}
			} catch {}
			return { ...(cur || { id, repo: r, source: 'forgejo' }), status: patch.status !== undefined ? st : coerceStatus(cur?.status), _overlayFallback: patch.status !== undefined, warning: String(e.message || e).slice(0, 300) };
		}
	}
}

export const forgejoProvider = new ForgejoBugs();
