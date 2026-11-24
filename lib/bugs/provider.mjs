export const DEFAULT_PRIORITY_LABELS = {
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

export const PRIORITY_RANK = { P1: 0, P2: 1, P3: 2, none: 3 };

export function isRepoString(v) {
	return typeof v === 'string' && v.includes('/');
}

export class BugProvider {
	constructor({ config, repo, priorityLabels, labelFilter } = {}) {
		this.config = config;
		this.repo = repo;
		this.priorityLabels = priorityLabels;
		this.labelFilter = labelFilter;
	}

	get name() {
		throw new Error('unimplemented: bug provider name');
	}

	withRepo(repo, extra = {}) {
		const Ctor = this.constructor;
		return new Ctor({
			config: extra.config || this.config,
			repo: repo || this.repo,
			priorityLabels: extra.priorityLabels || this.priorityLabels,
			labelFilter: extra.labelFilter || this.labelFilter,
		});
	}

	_forRepoList(a, b) {
		if (isRepoString(a)) return { repo: a, opts: { ...(this._baseOpts()), ...(b || {}) } };
		if (a && typeof a === 'object') return { repo: this.repo, opts: { ...(this._baseOpts()), ...a } };
		return { repo: this.repo, opts: { ...(this._baseOpts()), ...(b || {}) } };
	}

	_forRepoBug(a, b, c) {
		if (isRepoString(a)) return { repo: a, bugId: b, opts: { ...(this._baseOpts()), ...(c || {}) } };
		return { repo: this.repo, bugId: a, opts: { ...(this._baseOpts()), ...(b || {}) } };
	}

	_forRepoComment(a, b, c, d) {
		if (isRepoString(a)) return { repo: a, bugId: b, body: c, opts: { ...(this._baseOpts()), ...(d || {}) } };
		return { repo: this.repo, bugId: a, body: b, opts: { ...(this._baseOpts()), ...(c || {}) } };
	}

	_baseOpts() {
		const o = {};
		if (this.config) o.config = this.config;
		if (this.priorityLabels) o.priorityLabels = this.priorityLabels;
		if (this.labelFilter) o.labelFilter = this.labelFilter;
		return o;
	}

	async listRepos(_opts = {}) {
		return null;
	}

	async listBugs(_a, _b) {
		throw Object.assign(new Error(`${this.name} provider does not implement listBugs`), { code: 'NOT_IMPLEMENTED' });
	}

	async getBug(_a, _b, _c) {
		throw Object.assign(new Error(`${this.name} provider does not implement getBug`), { code: 'NOT_IMPLEMENTED' });
	}

	async closeBug(_a, _b, _c) {
		throw Object.assign(new Error(`${this.name} provider does not implement closeBug`), { code: 'NOT_IMPLEMENTED' });
	}

	async reopenBug(_a, _b, _c) {
		throw Object.assign(new Error(`${this.name} provider does not implement reopenBug`), { code: 'NOT_IMPLEMENTED' });
	}

	async commentBug(_a, _b, _c, _d) {
		throw Object.assign(new Error(`${this.name} provider does not implement commentBug`), { code: 'NOT_IMPLEMENTED' });
	}

	async listComments(_a, _b, _c) {
		return [];
	}

	async createBug(_repo, _data, _opts = {}) {
		throw Object.assign(new Error(`${this.name} provider does not implement createBug`), { code: 'NOT_IMPLEMENTED' });
	}

	// Partial update. `patch.status` (GROM-42) accepts any canonical status
	// (open|in_progress|blocked|in_review|resolved|dismissed); terminals on
	// SCM providers close/reopen the tracker issue, active states ride as
	// `status:*` labels with a local overlay fallback (see issues/overlay.mjs).
	// `patch.claimedByAgent` marks the in_progress claim as agent-made: grom
	// store persists the boolean, hosted trackers use the `agent` label
	// (see issues/status.mjs). Any status transition away from in_progress —
	// or close/reopen — drops the claim unless explicitly re-set.
	async updateBug(_repo, _bugId, _patch, _opts = {}) {
		throw Object.assign(new Error(`${this.name} provider does not implement updateBug`), { code: 'NOT_IMPLEMENTED' });
	}

	parseBugId(_body) {
		return null;
	}

	parseLinkedIssueIds(_bug) {
		return [];
	}

	static derivePriorityFromLabels(labels, priorityLabels) {
		if (!labels || !labels.length) return 'none';
		const mapping = priorityLabels || DEFAULT_PRIORITY_LABELS;
		const labelNames = labels.map((l) => (typeof l === 'string' ? l : l.name || '').toLowerCase());
		let best = 'none';
		let bestRank = PRIORITY_RANK.none;
		for (const lbl of labelNames) {
			const prio = mapping[lbl] || mapping[String(lbl).toLowerCase()];
			if (prio && PRIORITY_RANK[prio] != null && PRIORITY_RANK[prio] < bestRank) {
				best = prio;
				bestRank = PRIORITY_RANK[prio];
			}
		}
		return best;
	}

	static isSecurityFromLabels(labels) {
		if (!labels) return false;
		return labels.some((l) => {
			const n = (typeof l === 'string' ? l : l.name || '').toLowerCase();
			return n === 'security' || n === 'sec' || n === 'vulnerability';
		});
	}
}
