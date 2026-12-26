import { parseKeyedId, buildKeyTable } from '../repo-keys.mjs';

export function isRepoString(v) {
	return typeof v === 'string' && v.includes('/');
}

// Markdown code spans are prose *about* code, not actionable refs: a body
// that discusses `Closes #123` in backticks must not link or close gh-123.
// Strip fenced blocks and inline code before extracting bug/issue ids.
export function stripMarkdownCode(text) {
	let s = String(text || '');
	s = s.replace(/```[\s\S]*?(?:```|$)/g, '');
	s = s.replace(/`[^`\n]+`/g, '');
	return s;
}

function mergedOpts(base, extra) {
	return { ...(base || {}), ...(extra || {}) };
}

// Keyed refs (KEY-TT-N, e.g. GROM-GR-84) in a PR body resolve to the bare id
// via the repo key table. Only keys the table knows count — an unknown key
// is not a reference. scan-tagged refs stay out: findings have their own
// lifecycle and must never auto-close from a stray mention.
const KEYED_TOKEN_RE = /\b([A-Za-z0-9]{2,5})-(gh|gr|g|fj|gl|scan)-([A-Za-z0-9_.-]+)\b/gi;

export function keyedBugIdFromBody(body, config) {
	if (!body || !config) return null;
	const text = stripMarkdownCode(body);
	let table = null;
	for (const m of String(text).matchAll(KEYED_TOKEN_RE)) {
		let parsed = null;
		try {
			parsed = parseKeyedId(m[0]);
		} catch {
			continue;
		}
		if (!parsed || parsed.kind !== 'keyed' || parsed.sourceTag === 'scan') continue;
		try {
			if (!table) table = buildKeyTable(Object.keys(config.repos || {}), config);
		} catch {
			return null;
		}
		if (!table.byKey.has(parsed.key)) continue;
		return parsed.bareId;
	}
	return null;
}

// Map a `Closes #N` number to its per-host bug id: gh-N, gl-N, forgejo-N.
// grom ids pass through untouched (GROM-21) — they are not issue numbers.
export function bugIdFromClosesId(id, scmName) {
	const s = String(id ?? '').trim();
	if (!s) return null;
	if (/^grom-\d+$/i.test(s)) return s.toLowerCase();
	const scm = String(scmName || '').toLowerCase();
	if (scm === 'forgejo') return `forgejo-${s}`;
	if (scm === 'gitlab') return `gl-${s}`;
	return `gh-${s}`;
}

// Normalized PR author: every provider maps whatever its API/CLI exposes to
// the same { login, name, isBot } shape so the dashboard can spot bot PRs
// without provider branches.
export function normalizePrAuthor(author) {
	if (!author) return null;
	if (typeof author === 'string') {
		const login = author.trim();
		if (!login) return null;
		return { login, name: login, isBot: /\[bot\]$/i.test(login) };
	}
	if (typeof author !== 'object') return null;
	const login = String(
		author.login ||
			author.username ||
			author.nickname ||
			author.handle ||
			author.name ||
			author.display_name ||
			author.full_name ||
			'',
	).trim();
	const name = String(
		author.name ||
			author.full_name ||
			author.display_name ||
			login ||
			'',
	).trim();
	const botFlag =
		author.is_bot === true ||
		author.isBot === true ||
		author.bot === true ||
		String(author.type || author.user_type || '').toLowerCase() === 'bot';
	if (!login && !name && !botFlag) return null;
	return {
		login,
		name: name || login,
		isBot: botFlag || /\[bot\]$/i.test(login),
	};
}

// Normalized PR labels: string[] on every provider (bitbucket stays [] — it
// has no native PR labels).
export function normalizePrLabels(labels) {
	if (!Array.isArray(labels)) return [];
	const out = [];
	for (const label of labels) {
		const name =
			typeof label === 'string'
				? label
				: label && typeof label === 'object'
					? label.name || label.label || ''
					: '';
		if (name) out.push(String(name));
	}
	return out;
}

export class ScmProvider {
	constructor({ config, repo, host, path } = {}) {
		this.config = config;
		this.repo = repo;
		this.host = host;
		this.path = path;
	}

	get name() {
		throw new Error('unimplemented: provider name');
	}

	get hosts() {
		return [];
	}

	withRepo(repo, extra = {}) {
		const Ctor = this.constructor;
		return new Ctor({
			config: extra.config || this.config,
			repo: repo || this.repo,
			host: extra.host || this.host,
			path: extra.path || this.path,
		});
	}

	_forRepo(repoOrOpts, maybeOpts) {
		if (isRepoString(repoOrOpts)) return { repo: repoOrOpts, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, maybeOpts) };
		if (repoOrOpts && typeof repoOrOpts === 'object' && !Array.isArray(repoOrOpts)) {
			return { repo: this.repo, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, repoOrOpts) };
		}
		if (repoOrOpts == null) return { repo: this.repo, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, maybeOpts) };
		return { repo: this.repo, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, maybeOpts) };
	}

	_forRepoNum(a, b, c) {
		if (isRepoString(a)) return { repo: a, num: b, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, c) };
		return { repo: this.repo, num: a, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, b) };
	}

	_forRepoMerge(a, b, c, d) {
		if (isRepoString(a)) return { repo: a, num: b, strategy: c, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, d) };
		return { repo: this.repo, num: a, strategy: b, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, c) };
	}

	_forRepoComment(a, b, c, d) {
		if (isRepoString(a)) return { repo: a, num: b, body: c, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, d) };
		return { repo: this.repo, num: a, body: b, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, c) };
	}

	_forRepoCreate(a, b, c) {
		if (isRepoString(a)) return { repo: a, params: b || {}, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, c) };
		return { repo: this.repo, params: a || {}, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, b) };
	}

	_forRepoLabels(a, b, c, d) {
		if (isRepoString(a)) return { repo: a, num: b, labels: c ?? [], opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, d) };
		return { repo: this.repo, num: a, labels: b ?? [], opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, c) };
	}

	_forRepoBranch(a, b, c) {
		if (isRepoString(a)) return { repo: a, branch: b, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, c) };
		return { repo: this.repo, branch: a, opts: mergedOpts({ config: this.config, host: this.host, repoPath: this.path }, b) };
	}

	_notImplemented(fn) {
		throw Object.assign(new Error(`${this.name || 'scm'} provider does not implement ${fn}`), { code: 'NOT_IMPLEMENTED' });
	}

	async listPRs(repoOrOpts, maybeOpts) {
		return this._notImplemented('listPRs');
	}

	async getPR(a, b, c) {
		return this._notImplemented('getPR');
	}

	async mergePR(a, b, c, d) {
		return this._notImplemented('mergePR');
	}

	async closePR(a, b, c) {
		return this._notImplemented('closePR');
	}

	async reopenPR(a, b, c) {
		return this._notImplemented('reopenPR');
	}

	async reviewPR(a, b, c) {
		return this._notImplemented('reviewPR');
	}

	// Full unified diff text for a PR/MR (caller enforces the display cap).
	// Providers map their host's "diff too large" failure to DIFF_TOO_LARGE.
	async diffPR(a, b, c) {
		return this._notImplemented('diffPR');
	}

	async listComments(a, b, c) {
		return this._notImplemented('listComments');
	}

	// Reviews (approval state per reviewer) and changed files — read-only,
	// normalized like listComments. State maps to APPROVED|CHANGES_REQUESTED|
	// COMMENTED|DISMISSED|PENDING where the forge exposes it; files map to
	// { path, additions, deletions }.
	async listReviews(a, b, c) {
		return this._notImplemented('listReviews');
	}

	async listChangedFiles(a, b, c) {
		return this._notImplemented('listChangedFiles');
	}

	// Write side of the PR timeline. Every provider has a comment path except
	// none — bitbucket rides `bkt pr comment`, forgejo POSTs the issue-style
	// comments endpoint (Forgejo PRs *are* issues).
	async commentPR(a, b, c, d) {
		return this._notImplemented('commentPR');
	}

	// Add labels to an existing PR. Best-effort seam: github/gitlab/forgejo
	// apply them (creating missing github/forgejo labels first); bitbucket
	// returns { applied:false, note } because it has no native PR labels.
	async addPrLabels(a, b, c, d) {
		return this._notImplemented('addPrLabels');
	}

	async deleteBranch(a, b, c) {
		return this._notImplemented('deleteBranch');
	}

	// Recheck: re-run the failed CI for a PR. Base default is unsupported —
	// providers override both when they have a clean rerun path. Bitbucket
	// has no rerun API at all (triggering a new pipeline is not a rerun),
	// so it inherits this: the dashboard shows no button, never a throw.
	async supportsRecheck() {
		return false;
	}

	async recheckPR() {
		const err = new Error(`${this.name || 'scm'} provider has no clean rerun path for failed checks`);
		err.code = 'RECHECK_UNSUPPORTED';
		throw err;
	}

	async createPR(a, b, c) {
		return this._notImplemented('createPR');
	}

	async listBranches(repoOrOpts, maybeOpts) {
		return this._notImplemented('listBranches');
	}

	async getDefaultBranch(repoOrOpts, maybeOpts) {
		return { name: 'main', source: 'fallback' };
	}

	extractBugId(body) {
		if (!body) return null;
		let m = String(body).match(/\bbug_[0-9a-f-]{8,}\b/i);
		if (m) return m[0];
		// GROM-21: `grom-21` (any case) is a bug id like `gh-123`, ahead of the gh fallback.
		m = String(body).match(/(?<![\w-])scan-[a-z0-9-]+\b/i);
		if (m) return m[0];
		m = String(body).match(/\bgrom-\d+\b/i);
		if (m) return m[0].toLowerCase();
		m = String(body).match(/\bgl-\d+\b/i);
		if (m) return m[0];
		m = String(body).match(/\bgh-\d+\b/i);
		return m ? m[0] : null;
	}

	extractLinkedIssueIds(body) {
		if (!body) return [];
		const text = stripMarkdownCode(body);
		const ids = [
			...String(text).matchAll(
				/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/gi,
			),
		].map((m) => m[1]);
		// GROM-21: `Closes grom-21` is a close-linked grom issue, same as `Closes #N`.
		// Case-insensitive; bare `grom-21` elsewhere is link-only (see linkifyIssues).
		for (const m of String(text).matchAll(
			/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*grom-(\d+)\b/gi,
		))
			ids.push(`grom-${m[1].toLowerCase()}`);
		return ids;
	}

	deriveCi(_data) {
		return 'unknown';
	}

	normalizeActionLabel(action) {
		return action;
	}

	prLinkedIssueIds(pr) {
		if (Array.isArray(pr?.linkedIssueIds) && pr.linkedIssueIds.length) return pr.linkedIssueIds.map(String);
		if (Array.isArray(pr?.closesIssues) && pr.closesIssues.length) return pr.closesIssues.map(String);
		const body = pr?.body ?? pr?.description ?? '';
		try {
			return (this.extractLinkedIssueIds(body) || []).map(String);
		} catch {
			return [];
		}
	}

	prLinkedBugId(pr, opts = {}) {
		const v = Array.isArray(pr) ? pr[0] : pr;
		if (!v) return null;
		if (v.detailBugId) return v.detailBugId;
		let fromBody = null;
		try {
			fromBody = this.extractBugId(v.body ?? v.description ?? '');
		} catch {
			fromBody = null;
		}
		if (fromBody) {
			// GROM-21: a grom id is terminal — it is not a gh/gl/forgejo issue number.
			if (/^grom-\d+$/i.test(fromBody)) return fromBody.toLowerCase();
			return fromBody;
		}
		const ids = this.prLinkedIssueIds(v);
		if (ids.length) {
			// GROM-21: `Closes grom-21` resolves to grom-21 on every SCM.
			return bugIdFromClosesId(ids[0], this.name);
		}
		// Keyed refs (GROM-GR-84): the dashboard teaches the canonical form,
		// so bodies reference it — but no extract step above matches it.
		// Resolve against the repo key table when the caller passes one in.
		// scan-tagged refs stay out: findings have their own lifecycle.
		try {
			const keyed = keyedBugIdFromBody(v.body ?? v.description ?? '', opts.config);
			if (keyed) return keyed;
		} catch {
			// fall through to null
		}
		return null;
	}

	static swallowBranchDeleteError(e) {
		const msg = ((e.stderr || e.message) || '').toString();
		if (/403|404|422|protected|not found|already gone/i.test(msg)) {
			return { deletedBranch: false, warning: `branch delete skipped: ${msg.slice(0, 200)}` };
		}
		return null;
	}

	static isTransientMergeError(text) {
		return /504|Unicorn|Gateway Timeout|Something went wrong while executing your query/i.test(String(text || ''));
	}
}
