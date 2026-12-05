import { BugProvider } from './provider.mjs';
import { getIssueStore } from '../issues/store.mjs';
import { coerceStatus, isActiveStatus } from '../issues/status.mjs';

function toBug(issue, repo) {
	return {
		id: issue.id, repo: issue.repo || repo, title: issue.title || '', body: issue.body || '',
		summary: issue.body || '', priority: issue.priority || 'none',
		isSecurityVulnerability: (issue.labels || []).some(l => String(typeof l === 'string' ? l : l.name || '').toLowerCase() === 'security'),
		createdAt: issue.createdAt ? new Date(issue.createdAt).getTime() : Date.now(),
		created_at: issue.createdAt, url: issue.url || '', filePath: '', status: coerceStatus(issue.status || 'open'),
		claimedByAgent: issue.claimedByAgent === true,
		labels: issue.labels || [], source: 'grom', raw: issue,
	};
}

export class GromBugs extends BugProvider {
	get name() { return 'grom'; }
	_store(repo, opts) { return getIssueStore(repo || this.repo, { dataHome: opts?.dataHome, priorityLabels: opts?.priorityLabels || this.priorityLabels }); }
	async listBugs(a, b) {
		const { repo, opts } = this._forRepoList(a, b);
		try {
			const local = this._store(repo, opts).listIssues().filter(i => isActiveStatus(i.status || 'open'));
			try {
				const cfg = opts.config || this.config;
				const { getIssueSync } = await import('../config.mjs');
				const { mode } = getIssueSync(repo, cfg);
				if (mode === 'sidecar') {
					const { pullSidecarBeforeList, readSidecarIssues, unionIssues } = await import('../issues/sync.mjs');
					await pullSidecarBeforeList(repo, cfg, { dataHome: opts.dataHome }).catch(() => null);
					const extra = readSidecarIssues(repo, cfg, { dataHome: opts.dataHome }).filter(i => isActiveStatus(i.status || 'open'));
					return unionIssues(local, extra).map(i => toBug(i, repo));
				}
				if (mode === 'in-repo') {
					const { readInRepoIssues, unionIssues } = await import('../issues/sync.mjs');
					const extra = readInRepoIssues(repo, cfg).filter(i => isActiveStatus(i.status || 'open'));
					return unionIssues(local, extra).map(i => toBug(i, repo));
				}
			} catch {}
			return local.map(i => toBug(i, repo));
		}
		catch { return []; }
	}
	async getBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		return toBug(this._store(repo, opts).getIssue(bugId), repo);
	}
	async createBug(repo, data, opts = {}) {
		if (typeof repo === 'object') { opts = data || {}; data = repo; repo = this.repo; }
		const r = repo || this.repo;
		try {
			const cfg = opts.config || this.config;
			const { getIssueSync } = await import('../config.mjs');
			if (getIssueSync(r, cfg).mode === 'sidecar') {
				// Fresh checkouts start their counter at 1. Seed it from the
				// already-cloned sidecar (no network) so this create doesn't
				// re-mint an id the shared repo holds.
				const { readSidecarIssues } = await import('../issues/sync.mjs');
				const { seedCounterForIssues } = await import('../issues/store.mjs');
				seedCounterForIssues(r, readSidecarIssues(r, cfg, { dataHome: opts.dataHome }), opts.dataHome);
			}
		} catch {}
		const issue = this._store(r, { ...opts, priorityLabels: opts.priorityLabels || this.priorityLabels }).createIssue(data);
		try {
			const cfg = opts.config || this.config;
			const { mirrorToInRepo } = await import('../issues/sync.mjs');
			mirrorToInRepo(r, cfg, issue);
		} catch {}
		return toBug(issue, r);
	}
	async updateBug(repo, bugId, patch, opts = {}) {
		if (typeof repo !== 'string' || !repo.includes('/')) { opts = patch || {}; patch = bugId; bugId = repo; repo = this.repo; }
		const issue = this._store(repo || this.repo, opts).updateIssue(bugId, patch);
		return toBug(issue, repo || this.repo);
	}
	async closeBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		const st = opts.state || opts.closeState || 'resolved';
		const issue = this._store(repo, opts).closeIssue(bugId, { state: st, reason: opts.reason });
		return toBug(issue, repo);
	}
	async reopenBug(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		return toBug(this._store(repo, opts).reopenIssue(bugId), repo);
	}
	async commentBug(a, b, c, d) {
		const { repo, bugId, body, opts } = this._forRepoComment(a, b, c, d);
		const issue = this._store(repo, opts).addComment(bugId, { author: opts.author || 'local', body });
		return toBug(issue, repo);
	}
	async listComments(a, b, c) {
		const { repo, bugId, opts } = this._forRepoBug(a, b, c);
		try {
			const issue = this._store(repo, opts).getIssue(bugId);
			return (issue.comments || []).map(cm => ({ author: cm.author || 'local', body: cm.body || '', createdAt: cm.createdAt || null, url: null }));
		} catch { return []; }
	}
	async listRepos() { return null; }
}

export const gromProvider = new GromBugs();
