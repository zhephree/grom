// api.js — fetch layer (credentials wrapper, overview + comment fetchers) (GH #115: split from dashboard/index.html).
import { showAuthBanner } from './auth.js';

export async function fetchOverview(
	cached = false,
	{ timeoutMs = 45000, fresh = false } = {},
) {
	// fresh=1 makes the server rebuild instead of serving its cached overview
	// (grom-113) — only the explicit Refresh paths need it
	const qs = cached ? '?cached=1' : fresh ? '?fresh=1' : '';
	// a hung overview build must fail, not hang forever: without a timeout
	// a stalled /api/overview leaves load() awaiting forever — no clock
	// reset, no failure flag, ring stuck full with "auto in 0s". 45s stays
	// under the 60s auto-refresh interval so polls can't overlap.
	const ctrl = new AbortController();
	const t = setTimeout(() => ctrl.abort(), timeoutMs);
	try {
		const r = await fetch('/api/overview' + qs, {
			credentials: 'same-origin',
			signal: ctrl.signal,
		});
		if (r.status === 401) {
			showAuthBanner(true);
			throw new Error('unauthorized — enter token');
		}
		if (!r.ok) throw new Error('overview failed ' + r.status);
		return r.json();
	} catch (e) {
		if (e && e.name === 'AbortError')
			throw new Error('overview timed out — retrying');
		throw e;
	} finally {
		clearTimeout(t);
	}
}
// grom-113: slim issue history for the tag ranker (labels + title only, no
// bodies). Cached per repo for 60s — the same pattern as _branchesCache — so
// opening the modal twice in a row doesn't re-walk the issue store.
window._issueHistoryCache = window._issueHistoryCache || {};
export async function fetchIssueHistory(repo, { force = false } = {}) {
	if (!repo) return [];
	const hit = window._issueHistoryCache[repo];
	if (!force && hit && Date.now() - hit.at < 60000) return hit.issues;
	try {
		const r = await fetch(
			`/api/issues/history?repo=${encodeURIComponent(repo)}&limit=200`,
		);
		const j = await r.json().catch(() => ({}));
		const issues = Array.isArray(j.issues) ? j.issues : [];
		window._issueHistoryCache[repo] = { at: Date.now(), issues };
		return issues;
	} catch {
		return hit?.issues || [];
	}
}
export function invalidateIssueHistory(repo) {
	try {
		if (repo) delete window._issueHistoryCache[repo];
		else window._issueHistoryCache = {};
	} catch {}
}
export async function fetchPrComments(repo, prNum, { force = false } = {}) {
	window._prCommentsCache = window._prCommentsCache || {};
	const key = `${repo}:${prNum}`;
	if (!force && window._prCommentsCache[key])
		return window._prCommentsCache[key];
	const r = await fetch(`/api/prs/${repo}/${prNum}/comments`);
	const j = await r.json().catch(() => ({}));
	const out = {
		comments: j.comments || [],
		more: j.more || 0,
		moreLink: j.moreLink || null,
		note: j.note || j.error || null,
		scm: j.scm || null,
	};
	window._prCommentsCache[key] = out;
	return out;
}
// sync cache read for render paths: a re-render must not re-claim "loading…"
// for a timeline that already has its answer (grom-114)
export function peekPrComments(repo, prNum) {
	return window._prCommentsCache?.[`${repo}:${prNum}`] || null;
}
export async function postPrComment(repo, prNum, body, { agent } = {}) {
	const r = await fetch(`/api/prs/${repo}/${prNum}/comments`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ body, ...(agent ? { agent } : {}) }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || `comment failed (${r.status})`);
	delete window._prCommentsCache?.[`${repo}:${prNum}`];
	return j;
}
export async function fetchBugComments(bugId, repo, { force = false } = {}) {
	window._bugCommentsCache = window._bugCommentsCache || {};
	const key = `${repo || ''}:${bugId}`;
	if (!force && window._bugCommentsCache[key])
		return window._bugCommentsCache[key];
	const qs = repo ? `?repo=${encodeURIComponent(repo)}` : '';
	const r = await fetch(
		`/api/bugs/${encodeURIComponent(bugId)}/comments${qs}`,
	);
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || 'failed to load comments');
	const out = {
		comments: j.comments || [],
		more: j.more || 0,
		moreLink: j.moreLink || null,
		note: j.note || null,
		source: j.source || null,
	};
	window._bugCommentsCache[key] = out;
	return out;
}

export function peekBugComments(bugId, repo) {
	return window._bugCommentsCache?.[`${repo || ''}:${bugId}`] || null;
}

export async function postBugComment(bugId, repo, body, { agent } = {}) {
	const r = await fetch(`/api/bugs/${encodeURIComponent(bugId)}/comments`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ repo, body, ...(agent ? { agent } : {}) }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || `comment failed (${r.status})`);
	delete window._bugCommentsCache?.[`${repo || ''}:${bugId}`];
	return j;
}

export async function createIssue(repo, data) {
	const r = await fetch('/api/issues/create', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ repo, ...data }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok)
		throw Object.assign(new Error(j.error || 'create failed'), {
			code: j.code,
			status: r.status,
		});
	return j;
}

export async function stageAttachment(repo, { filename, mime, data }) {
	const r = await fetch('/api/issues/attachments/stage', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ repo, filename, mime, data }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok)
		throw Object.assign(new Error(j.error || 'stage failed'), {
			code: j.code,
			status: r.status,
		});
	return j;
}

export async function removeStagedAttachment(repo, stagedId) {
	const r = await fetch(
		`/api/issues/attachments/staged/${encodeURIComponent(stagedId)}?repo=${encodeURIComponent(repo)}`,
		{
			method: 'DELETE',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ repo }),
		},
	);
	const j = await r.json().catch(() => ({}));
	if (!r.ok)
		throw Object.assign(new Error(j.error || 'remove failed'), {
			code: j.code,
		});
	return j;
}
export async function updateIssue(id, repo, patch) {
	const r = await fetch(`/api/issues/${encodeURIComponent(id)}`, {
		method: 'PATCH',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ repo, ...patch }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || 'update failed');
	return j.issue;
}
export async function promoteIssue(id, repo, opts = {}) {
	const r = await fetch(`/api/issues/${encodeURIComponent(id)}/promote`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ repo, ...opts }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok)
		throw Object.assign(new Error(j.error || 'promote failed'), {
			code: j.code,
			existing: j.existing,
		});
	return j;
}

// GROM-42: free status transition on any bug source (grom/issues PATCH for
// grom ids, provider updateBug with label surgery + overlay fallback for
// github/forgejo/detail). Returns {bug, warning}.
export async function updateBugStatus(repo, bugId, status) {
	const r = await fetch(`/api/bugs/${encodeURIComponent(bugId)}/status`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ repo, status }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok)
		throw Object.assign(new Error(j.error || 'status update failed'), {
			code: j.code,
		});
	return j;
}

// credentials wrapper — ensure cookies sent
(function () {
	const orig = window.fetch;
	window.fetch = function (url, opts) {
		opts = opts || {};
		if (!opts.credentials) opts.credentials = 'same-origin';
		return orig.call(this, url, opts).then((r) => {
			if (
				r.status === 401 &&
				String(url).startsWith('/api/') &&
				url !== '/api/health'
			)
				showAuthBanner(true);
			return r;
		});
	};
})();
