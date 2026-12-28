// overview-store.js — overview cache, settled-PR suppression, load() (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc, normStatus } from './utils.js';
import { fetchOverview } from './api.js';
import { validateGlobalRepo } from './repo-focus.js';
import { render } from './app.js';
import { updateChrome } from './chrome.js';
import { refreshAutofixRunning } from './autofix.js';
import { refreshTasks, isTaskActive } from './tasks.js';
import {
	maybeShowStaleBanner,
	hideStaleBanner,
	noteRendered,
	isActiveOpOnView,
	isExpectedRemoval,
	staleSelOf,
} from './stale-banner.js';
import { diffOverview } from './stale-sig.js';
import { resetRefreshClock, markRefreshFailed } from './refresh-ring.js';
import { dispatchSound } from './sound.js';

export function pruneBugFromOverview(bugId) {
	if (!S.overview || !bugId) return false;
	let changed = false;
	for (const r of S.overview.repos || []) {
		const bugs = r.pendingBugs || [];
		const next = bugs.filter((b) => b && b.id !== bugId);
		if (next.length !== bugs.length) {
			r.pendingBugs = next;
			changed = true;
		}
	}
	if (Array.isArray(S.overview.queue)) {
		const nextQ = S.overview.queue.filter((b) => b && b.id !== bugId);
		if (nextQ.length !== S.overview.queue.length) {
			S.overview.queue = nextQ;
			changed = true;
		}
	}
	return changed;
}
export function persistClosedBugs() {
	// refresh-safe: a reload right after a close must not resurrect the
	// card while the server still reports the bug as open.
	try {
		const obj = {};
		for (const [k, ts] of S._closedBugs) {
			if (Date.now() - ts < 5 * 60 * 1000) obj[k] = ts;
		}
		const trimmed = {};
		for (const k of Object.keys(obj).slice(-100)) trimmed[k] = obj[k];
		localStorage.setItem('grom:closedBugs', JSON.stringify(trimmed));
	} catch {}
}
export function markBugClosed(bugId) {
	if (bugId) {
		S._closedBugs.set(bugId, Date.now());
		persistClosedBugs();
		try {
			dispatchSound('success');
		} catch {}
	}
}
export function unmarkBugClosed(bugId) {
	if (bugId && S._closedBugs.delete(bugId)) persistClosedBugs();
}
export function isBugClosed(bugId) {
	if (!bugId) return false;
	const ts = S._closedBugs.get(bugId);
	if (!ts) return false;
	if (Date.now() - ts > 5 * 60 * 1000) {
		S._closedBugs.delete(bugId);
		persistClosedBugs();
		return false;
	}
	return true;
}
// Deploys launched from a PR page that reported success — "this repo was
// deployed from this PR's view". Keyed repo:pr (a repo-only deploy can't be
// attributed to a PR). No TTL: unlike the suppression marks above this is a
// fact about what happened, not a hedge against server lag. Capped + persisted
// so a refresh keeps the rail's green check.
export function persistDeployedPrs() {
	try {
		const obj = {};
		for (const [k, ts] of S._deployedPrs) obj[k] = ts;
		const trimmed = {};
		for (const k of Object.keys(obj).slice(-100)) trimmed[k] = obj[k];
		localStorage.setItem('grom:deployedPrs', JSON.stringify(trimmed));
	} catch {}
}
export function markDeployed(repo, prNum) {
	if (!repo || prNum == null) return;
	S._deployedPrs.set(`${repo}:${prNum}`, Date.now());
	persistDeployedPrs();
	try {
		dispatchSound('success', repo);
	} catch {}
}
export function isDeployed(repo, prNum) {
	if (!repo || prNum == null) return false;
	return S._deployedPrs.has(`${repo}:${prNum}`);
}
// PRs we know are gone (merged/closed) but `gh pr list` (search-backed) may
// still report as OPEN for a while — the post-action load() would otherwise
// resurrect them into the list. Suppressed until the server confirms non-OPEN
// or 5 minutes pass (bounds the reopen-right-after-merge corner, which stays
// hidden until expiry).
export function persistSettledPrs() {
	// refresh-safe: a reload right after a merge must not resurrect the PR
	// while the server still reports it OPEN (search lag)
	try {
		const obj = {};
		for (const [k, ts] of S._settledPrs) {
			if (Date.now() - ts < 5 * 60 * 1000) obj[k] = ts;
		}
		const trimmed = {};
		for (const k of Object.keys(obj).slice(-50)) trimmed[k] = obj[k];
		localStorage.setItem('grom:settledPrs', JSON.stringify(trimmed));
	} catch {}
}
export function markPrSettled(repo, prNum) {
	if (repo && prNum != null) {
		S._settledPrs.set(`${repo}:${prNum}`, Date.now());
		persistSettledPrs();
		try {
			dispatchSound('success', repo);
		} catch {}
	}
}
export function unmarkPrSettled(repo, prNum) {
	if (!repo || prNum == null) return false;
	const had = S._settledPrs.delete(`${repo}:${prNum}`);
	if (had) persistSettledPrs();
	return had;
}
export function isPrSettled(repo, prNum) {
	const k = `${repo}:${prNum}`;
	const ts = S._settledPrs.get(k);
	if (!ts) return false;
	if (Date.now() - ts > 5 * 60 * 1000) {
		S._settledPrs.delete(k);
		persistSettledPrs();
		return false;
	}
	let cur = null;
	try {
		cur = S.overview?.repos
			.find((r) => r.repo === repo)
			?.openPRs.find((p) => String(p.number) === String(prNum));
	} catch {}
	// server converged (no longer OPEN) → normal state filters take over
	if (cur && String(cur.state || '').toUpperCase() !== 'OPEN') {
		S._settledPrs.delete(k);
		persistSettledPrs();
		return false;
	}
	return true;
}
export function prunePrFromOverview(repo, prNum) {
	if (!S.overview || !repo || prNum == null) return false;
	const r = (S.overview.repos || []).find((x) => x.repo === repo);
	if (!r || !Array.isArray(r.openPRs)) return false;
	const before = r.openPRs.length;
	r.openPRs = r.openPRs.filter((pr) => String(pr.number) !== String(prNum));
	return r.openPRs.length !== before;
}
// Optimistic insert for a just-created PR: POST /api/prs/create already
// returned number/url/title from the SCM, so seed the overview entry and
// paint the detail view instantly instead of staring at the previous page
// while the full overview reload (or the single-PR fetch) comes back. ci is
// seeded 'pending' — honest for a seconds-old PR, and it arms renderPR's 10s
// live poll, which converges the view (load + re-render) when checks report.
export function seedCreatedPr(repo, created, meta) {
	if (!S.overview || !repo || created?.number == null) return false;
	const r = (S.overview.repos || []).find((x) => x.repo === repo);
	if (!r) return false;
	if (!Array.isArray(r.openPRs)) r.openPRs = [];
	const num = String(created.number);
	if (r.openPRs.some((p) => String(p.number) === num)) return false;
	const m = meta || {};
	r.openPRs.unshift({
		number: created.number,
		title: created.title || m.title || '',
		body: m.body || '',
		state: 'OPEN',
		headRefName: created.headRefName || m.head || '',
		branch: created.headRefName || m.head || '',
		baseRefName: created.baseRefName || m.base || '',
		url: created.url || null,
		isDraft: !!created.isDraft,
		ci: 'pending',
		statusCheckRollup: [],
	});
	try {
		dispatchSound('success', repo);
	} catch {}
	return true;
}
export function seedCreatedIssue(repo, issue) {
	if (!S.overview || !repo || !issue?.id) return false;
	const r = (S.overview.repos || []).find((x) => x.repo === repo);
	if (!r) return false;
	const nid = String(issue.id).toLowerCase();
	if (
		Array.isArray(S.overview.queue) &&
		S.overview.queue.some((b) => String(b?.id || '').toLowerCase() === nid)
	)
		return false;
	if (
		Array.isArray(r.pendingBugs) &&
		r.pendingBugs.some((b) => String(b?.id || '').toLowerCase() === nid)
	)
		return false;
	if (!Array.isArray(r.pendingBugs)) r.pendingBugs = [];
	if (!Array.isArray(S.overview.queue)) S.overview.queue = [];
	const labels = Array.isArray(issue.labels) ? issue.labels : [];
	const prio = issue.priority || 'none';
	const isSec = labels.some(
		(l) =>
			String(typeof l === 'string' ? l : l?.name || '').toLowerCase() ===
			'security',
	);
	const ts = issue.createdAt
		? new Date(issue.createdAt).getTime()
		: Date.now();
	const bug = {
		id: issue.id,
		repo: issue.repo || repo,
		title: issue.title || '',
		body: issue.body || '',
		summary: issue.body || '',
		priority: prio,
		isSecurityVulnerability: isSec,
		createdAt: ts,
		created_at: issue.createdAt || new Date(ts).toISOString(),
		url: issue.url || '',
		filePath: '',
		status: normStatus(issue.status || 'open'),
		labels,
		source: 'grom',
		raw: issue,
	};
	for (const k of [
		'assignee',
		'milestone',
		'prompt',
		'contextBundle',
		'promotedTo',
	])
		if (issue[k] !== undefined) bug[k] = issue[k];
	r.pendingBugs.push(bug);
	S.overview.queue.push(bug);
	const order = { P1: 0, P2: 1, P3: 2, none: 3 };
	S.overview.queue.sort((a, b) => {
		const ao = order[a.priority] ?? 3,
			bo = order[b.priority] ?? 3;
		if (ao !== bo) return ao - bo;
		if (a.isSecurityVulnerability !== b.isSecurityVulnerability)
			return a.isSecurityVulnerability ? -1 : 1;
		return (a.createdAt || 0) - (b.createdAt || 0);
	});
	try {
		dispatchSound('success', repo);
	} catch {}
	return true;
}

export function patchIssueInOverview(repo, issue) {
	if (!S.overview || !issue?.id) return false;
	let patched = false;
	const nid = String(issue.id).toLowerCase();
	const toBugPatch = (cur) => {
		const labels = Array.isArray(issue.labels) ? issue.labels : cur.labels;
		const prio = issue.priority || cur.priority;
		const isSec = (labels || []).some(
			(l) =>
				String(
					typeof l === 'string' ? l : l?.name || '',
				).toLowerCase() === 'security',
		);
		return {
			...cur,
			id: issue.id,
			title: issue.title ?? cur.title,
			body: issue.body ?? cur.body,
			summary: issue.body ?? cur.summary,
			labels,
			priority: prio,
			isSecurityVulnerability: isSec,
			status: issue.status || cur.status,
			assignee: issue.assignee ?? cur.assignee,
			milestone: issue.milestone ?? cur.milestone,
			prompt: issue.prompt ?? cur.prompt,
			contextBundle:
				issue.contextBundle !== undefined
					? issue.contextBundle
					: cur.contextBundle,
			attachments: issue.attachments ?? cur.attachments,
			updatedAt: issue.updatedAt ?? cur.updatedAt,
			updated_at: issue.updatedAt ?? cur.updated_at,
			raw: { ...(cur.raw || {}), ...issue },
		};
	};
	const r = (S.overview.repos || []).find((x) => x.repo === repo);
	if (r && Array.isArray(r.pendingBugs)) {
		const idx = r.pendingBugs.findIndex(
			(b) => String(b?.id || '').toLowerCase() === nid,
		);
		if (idx !== -1) {
			r.pendingBugs[idx] = toBugPatch(r.pendingBugs[idx]);
			patched = true;
		}
	}
	if (Array.isArray(S.overview.queue)) {
		const qidx = S.overview.queue.findIndex(
			(b) => String(b?.id || '').toLowerCase() === nid,
		);
		if (qidx !== -1) {
			S.overview.queue[qidx] = toBugPatch(S.overview.queue[qidx]);
			const order = { P1: 0, P2: 1, P3: 2, none: 3 };
			S.overview.queue.sort((a, b) => {
				const ao = order[a.priority] ?? 3,
					bo = order[b.priority] ?? 3;
				if (ao !== bo) return ao - bo;
				if (a.isSecurityVulnerability !== b.isSecurityVulnerability)
					return a.isSecurityVulnerability ? -1 : 1;
				return (a.createdAt || 0) - (b.createdAt || 0);
			});
			patched = true;
		}
	}
	return patched;
}

// Merge the full single-PR view over an optimistic seed (or any entry) —
// keeps number stable, lets the server's fields win.
export function patchPrInOverview(repo, prNum, fresh) {
	const r = (S.overview?.repos || []).find((x) => x.repo === repo);
	if (!r || !Array.isArray(r.openPRs)) return false;
	const i = r.openPRs.findIndex((p) => String(p.number) === String(prNum));
	if (i === -1 || !fresh || typeof fresh !== 'object') return false;
	const seeded = r.openPRs[i];
	r.openPRs[i] = { ...seeded, ...fresh, number: seeded.number };
	return true;
}
// Merge failures worth surfacing after you leave the modal: `gh pr merge`
// can fail transiently (GitHub 504/GraphQL hiccup) and the modal is the only
// place that shows it. Recorded per repo:pr in memory + localStorage so the
// PR list row and the PR detail rail can flag it. Cleared on merge success,
// manual dismiss, after 24h, or once the server stops reporting the PR as OPEN.
export function persistPrMergeFailures() {
	// refresh-safe: a reload right after a failed merge must not lose the flag
	try {
		const obj = {};
		for (const [k, v] of S._prMergeFailures) {
			if (Date.now() - v.at < 24 * 60 * 60 * 1000) obj[k] = v;
		}
		const keys = Object.keys(obj).slice(-50);
		const trimmed = {};
		for (const k of keys) trimmed[k] = obj[k];
		localStorage.setItem('grom:prMergeFailures', JSON.stringify(trimmed));
	} catch {}
}
export function recordPrMergeFailure(
	repo,
	prNum,
	{ error, raw, retryable, code, staleBase } = {},
) {
	if (!repo || prNum == null) return;
	const trimmed = Array.isArray(staleBase)
		? staleBase.slice(0, 10).map((f) => ({
				file: String(f?.file || '').slice(0, 200),
				count: Number(f?.discarded?.count) || 0,
				commits: (f?.discarded?.commits || []).slice(0, 4).map((c) => ({
					sha: String(c?.sha || '').slice(0, 12),
					subject: String(c?.subject || '').slice(0, 120),
				})),
			}))
		: null;
	S._prMergeFailures.set(`${repo}:${prNum}`, {
		error: String(error || 'Merge failed').slice(0, 500),
		raw: String(raw || '').slice(0, 1200),
		retryable: !!retryable,
		...(code ? { code: String(code).slice(0, 40) } : {}),
		...(trimmed && trimmed.length ? { staleBase: trimmed } : {}),
		at: Date.now(),
	});
	persistPrMergeFailures();
	try {
		dispatchSound('error', repo);
	} catch {}
}
export function getPrMergeFailure(repo, prNum) {
	const k = `${repo}:${prNum}`;
	const f = S._prMergeFailures.get(k);
	if (!f) return null;
	if (Date.now() - f.at > 24 * 60 * 60 * 1000) {
		S._prMergeFailures.delete(k);
		persistPrMergeFailures();
		return null;
	}
	let cur = null;
	try {
		cur = S.overview?.repos
			.find((r) => r.repo === repo)
			?.openPRs.find((p) => String(p.number) === String(prNum));
	} catch {}
	// server converged (no longer OPEN) → the flag served its purpose
	if (cur && String(cur.state || '').toUpperCase() !== 'OPEN') {
		S._prMergeFailures.delete(k);
		persistPrMergeFailures();
		return null;
	}
	return f;
}
export function clearPrMergeFailure(repo, prNum) {
	if (!repo || prNum == null) return false;
	const had = S._prMergeFailures.delete(`${repo}:${prNum}`);
	if (had) persistPrMergeFailures();
	return had;
}
// Forcing a merge past a stale-base block drops landed commits, so the typed
// reason is kept with the PR: localStorage here, and the job payload when the
// merge runs in the background.
const STALE_OVERRIDE_MS = 7 * 24 * 60 * 60 * 1000;
export function recordStaleBaseOverride(repo, prNum, { reason, files } = {}) {
	const text = String(reason || '')
		.trim()
		.slice(0, 500);
	if (!repo || prNum == null || text.length < 10) return null;
	const rec = {
		reason: text,
		at: Date.now(),
		files: (Array.isArray(files) ? files : [])
			.slice(0, 10)
			.map((f) => String(f || '').slice(0, 200)),
	};
	S._staleBaseOverrides.set(`${repo}:${prNum}`, rec);
	persistStaleBaseOverrides();
	return rec;
}
export function getStaleBaseOverride(repo, prNum) {
	const k = `${repo}:${prNum}`;
	const v = S._staleBaseOverrides.get(k);
	if (!v) return null;
	if (Date.now() - v.at > STALE_OVERRIDE_MS) {
		S._staleBaseOverrides.delete(k);
		persistStaleBaseOverrides();
		return null;
	}
	return v;
}
export function persistStaleBaseOverrides() {
	try {
		const obj = {};
		for (const [k, v] of S._staleBaseOverrides)
			if (Date.now() - v.at < STALE_OVERRIDE_MS) obj[k] = v;
		const keys = Object.keys(obj).slice(-50);
		const trimmed = {};
		for (const k of keys) trimmed[k] = obj[k];
		localStorage.setItem(
			'grom:staleBaseOverrides',
			JSON.stringify(trimmed),
		);
	} catch {}
}
export function pruneStalePrMergeFailures() {
	// drop flags for PRs that are no longer open (merged/closed since the
	// failure) so the list doesn't cry wolf after a successful retry
	try {
		const open = new Set();
		for (const r of S.overview?.repos || [])
			for (const p of r.openPRs || [])
				if (String(p.state || 'OPEN').toUpperCase() === 'OPEN')
					open.add(`${r.repo}:${p.number}`);
		let changed = false;
		for (const k of [...S._prMergeFailures.keys()])
			if (!open.has(k)) {
				S._prMergeFailures.delete(k);
				changed = true;
			}
		if (changed) persistPrMergeFailures();
	} catch {}
}
// Auto-merge queued via "merge when checks pass": optimistic local mark so the
// rail shows the waiting state immediately (before the server's gh pr list
// converges on autoMergeRequest) and across reloads. Cleared on merge success,
// manual cancel, or once the server stops reporting the PR as OPEN.
export function persistAutoMergeQueued() {
	try {
		const obj = {};
		for (const [k, v] of S._autoMergeQueued) {
			if (Date.now() - v.at < 7 * 24 * 60 * 60 * 1000) obj[k] = v;
		}
		const keys = Object.keys(obj).slice(-50);
		const trimmed = {};
		for (const k of keys) trimmed[k] = obj[k];
		localStorage.setItem('grom:autoMergeQueued', JSON.stringify(trimmed));
	} catch {}
}
export function markAutoMergeQueued(repo, prNum) {
	if (!repo || prNum == null) return;
	S._autoMergeQueued.set(`${repo}:${prNum}`, { at: Date.now() });
	persistAutoMergeQueued();
}
export function unmarkAutoMergeQueued(repo, prNum) {
	if (!repo || prNum == null) return false;
	const had = S._autoMergeQueued.delete(`${repo}:${prNum}`);
	if (had) persistAutoMergeQueued();
	return had;
}
export function isAutoMergeQueued(repo, prNum, pr) {
	if (pr && (pr.autoMergeRequest || pr.autoMergeEnabled)) return true;
	const k = `${repo}:${prNum}`;
	const f = S._autoMergeQueued.get(k);
	if (!f) return false;
	if (Date.now() - f.at > 7 * 24 * 60 * 60 * 1000) {
		S._autoMergeQueued.delete(k);
		persistAutoMergeQueued();
		return false;
	}
	let cur = null;
	try {
		cur = S.overview?.repos
			.find((r) => r.repo === repo)
			?.openPRs.find((p) => String(p.number) === String(prNum));
	} catch {}
	// server converged (no longer OPEN) → the flag served its purpose
	if (cur && String(cur.state || '').toUpperCase() !== 'OPEN') {
		S._autoMergeQueued.delete(k);
		persistAutoMergeQueued();
		return false;
	}
	// server caught up and reports no auto-merge → clear the optimistic mark
	if (cur && !cur.autoMergeRequest && !cur.autoMergeEnabled) {
		// keep the mark for 5 minutes after queueing (gh search lag), then trust the server
		if (Date.now() - f.at > 5 * 60 * 1000) {
			S._autoMergeQueued.delete(k);
			persistAutoMergeQueued();
			return false;
		}
	}
	return true;
}
export function pruneStaleAutoMergeQueued() {
	try {
		const open = new Set();
		for (const r of S.overview?.repos || [])
			for (const p of r.openPRs || [])
				if (String(p.state || 'OPEN').toUpperCase() === 'OPEN')
					open.add(`${r.repo}:${p.number}`);
		let changed = false;
		for (const k of [...S._autoMergeQueued.keys()])
			if (!open.has(k)) {
				S._autoMergeQueued.delete(k);
				changed = true;
			}
		if (changed) persistAutoMergeQueued();
	} catch {}
}
// Merge dispatched from a hold-to-confirm: the background task is in flight, so
// the rail + merge buttons need to read as "merging" until the server has the PR
// merged (or the mark ages out / the merge fails).
export function persistPrMergePending() {
	try {
		const obj = {};
		for (const [k, v] of S._prMergePending) {
			if (Date.now() - v.at < 10 * 60 * 1000) obj[k] = v;
		}
		const keys = Object.keys(obj).slice(-50);
		const trimmed = {};
		for (const k of keys) trimmed[k] = obj[k];
		localStorage.setItem('grom:prMergePending', JSON.stringify(trimmed));
	} catch {}
}
export function markPrMergePending(repo, prNum) {
	if (!repo || prNum == null) return;
	S._prMergePending.set(`${repo}:${prNum}`, { at: Date.now() });
	persistPrMergePending();
}
export function unmarkPrMergePending(repo, prNum) {
	if (!repo || prNum == null) return false;
	const had = S._prMergePending.delete(`${repo}:${prNum}`);
	if (had) persistPrMergePending();
	return had;
}
export function isPrMergePending(repo, prNum) {
	const k = `${repo}:${prNum}`;
	const f = S._prMergePending.get(k);
	if (!f) return false;
	if (Date.now() - f.at > 10 * 60 * 1000) {
		S._prMergePending.delete(k);
		persistPrMergePending();
		return false;
	}
	let cur = null;
	try {
		cur = S.overview?.repos
			.find((r) => r.repo === repo)
			?.openPRs.find((p) => String(p.number) === String(prNum));
	} catch {}
	// server converged (no longer OPEN) → merged or closed; flag served its purpose
	if (cur && String(cur.state || '').toUpperCase() !== 'OPEN') {
		S._prMergePending.delete(k);
		persistPrMergePending();
		return false;
	}
	return true;
}
// An active bulk-merge task owns the in-flight state of the PRs in its
// payload: progress.current is the one merging now, settled done items are
// merged (unless they only queued auto-merge), and the rest are queued
// behind it. Derived from /api/tasks so it survives reload.
export function prBulkMergeState(repo, prNum) {
	if (!repo || prNum == null) return null;
	for (const t of S.tasksCache || []) {
		if (t.type !== 'bulk-merge' || !isTaskActive(t)) continue;
		const merges = t.payload?.merges || [];
		if (
			!merges.some(
				(m) => m.repo === repo && String(m.pr) === String(prNum),
			)
		)
			continue;
		const settled = (t.items || []).find(
			(i) => i.repo === repo && String(i.pr) === String(prNum),
		);
		if (settled) {
			if (settled.status === 'done' && !settled.autoQueued)
				return 'merged';
			continue;
		}
		const cur = t.progress?.current;
		if (cur && cur.repo === repo && String(cur.pr) === String(prNum))
			return 'merging';
		return 'queued';
	}
	return null;
}

export function pruneStalePrMergePending() {
	try {
		const open = new Set();
		for (const r of S.overview?.repos || [])
			for (const p of r.openPRs || [])
				if (String(p.state || 'OPEN').toUpperCase() === 'OPEN')
					open.add(`${r.repo}:${p.number}`);
		let changed = false;
		for (const k of [...S._prMergePending.keys()])
			if (!open.has(k)) {
				S._prMergePending.delete(k);
				changed = true;
			}
		if (changed) persistPrMergePending();
	} catch {}
}
// GROM-GR-111: one surgical patch per view. True only when the DOM now matches
// the live overview — anything a patch cannot express (reorder, batch
// membership churn, a structural card swap) falls through to the banner.
async function applyOverviewPatch(diff) {
	try {
		if (S.view === 'queue') {
			const { patchQueueRows } = await import('./queue.js');
			return patchQueueRows(diff);
		}
		if (S.view === 'prs') {
			const { patchPrRows } = await import('./pr-list.js');
			return patchPrRows(diff);
		}
		if (S.view === 'pr') {
			const { patchPrRail } = await import('./pr-detail.js');
			return patchPrRail(diff);
		}
	} catch {}
	return false;
}

// One overview load may answer for a while — config toggles must not be
// overwritten by a response fetched before the mutation. The mutation bumps
// the token so in-flight loads drop their result; load() captures the token
// and only applies if it is still current.
let _overviewLoadToken = 0;
let _overviewMutationPending = 0;
export function beginOverviewMutation() {
	_overviewMutationPending++;
	_overviewLoadToken++;
}
export function endOverviewMutation() {
	if (_overviewMutationPending > 0) _overviewMutationPending--;
	_overviewLoadToken++;
}

export async function load(opts = {}) {
	if (_overviewMutationPending > 0) return;
	const loadToken = _overviewLoadToken;
	const viewAtStart = S.view;
	const isDetailAtStart = [
		'bug',
		'pr',
		'file',
		'config',
		'onboarding',
		'repo',
		'repos',
		'prs',
	].includes(viewAtStart);
	const hadOverview = !!S.overview;
	const isAuto = !!opts.isAuto;
	if (!hadOverview) {
		try {
			S._skeletonUntil = Date.now() + 400;
		} catch {}
	}
	// Use cached S.overview only for the initial paint (no S.overview yet). On subsequent
	// loads the in-memory S.overview may contain optimistic patches (e.g. bulk-merge
	// removals or add-repo inserts) that haven't been written to S.overview.json yet.
	// Fetching cached here would clobber those patches with stale disk state and
	// make the nav PR count (and queue count) flicker back to the old value until
	// the live fetch completes — that's the "doesn't update all the time" bug.
	if (!hadOverview) {
		try {
			const cached = await fetchOverview(true);
			if (
				loadToken !== _overviewLoadToken ||
				_overviewMutationPending > 0
			)
				return;
			if (cached && cached.queue) {
				S.overview = cached;
				S.lastGeneratedAt = cached.generatedAt;
				// start the sweep here, not just on live loads — otherwise
				// the ring steps on 1s JS ticks until the live fetch lands,
				// then visibly snaps back to 0 when the sweep finally starts.
				resetRefreshClock();
				validateGlobalRepo();
				// don't clobber detail views — they own their scroll; just refresh chrome counts, but do render on first load
				if (
					!isAuto &&
					viewAtStart !== 'onboarding' &&
					(!isDetailAtStart || !hadOverview) &&
					!(viewAtStart === 'config' && S.configDirty)
				)
					render();
				updateChrome();
			}
		} catch {}
	}
	try {
		const live = await fetchOverview(false, { fresh: !!opts.fresh });
		if (loadToken !== _overviewLoadToken || _overviewMutationPending > 0)
			return;
		// 400ms skeleton hold on first paint — hides cached→live flash.
		if (!hadOverview) {
			try {
				const wait = Number(S._skeletonUntil || 0) - Date.now();
				if (wait > 0) await new Promise((r) => setTimeout(r, wait));
			} catch {}
			if (S.view !== viewAtStart) {
				updateChrome();
				return;
			}
		}
		const prevOverview = S.overview;
		S.overview = live;
		S.lastGeneratedAt = live.generatedAt;
		resetRefreshClock();
		validateGlobalRepo();
		pruneStalePrMergeFailures();
		pruneStaleAutoMergeQueued();
		pruneStalePrMergePending();
		// if user navigated away during fetch, don't re-render and reset scroll
		if (S.view !== viewAtStart) {
			updateChrome();
			return;
		}
		// never clobber dirty config edits
		if (S.view === 'config' && S.configDirty) {
			updateChrome();
			return;
		}
		if (isAuto) {
			// GH #113 / GROM-GR-111: auto-refresh swaps data (chrome counts stay
			// live) and patches the view surgically. The banner is now the last
			// resort — only when the change cannot be expressed as a patch.
			updateChrome();
			if (S.view === 'onboarding') return;
			if (!hadOverview) {
				hideStaleBanner();
				render();
				return;
			}
			// a failed tick paints .load-fail over the view (queue only) —
			// the next success must repaint, not patch: there are no rows
			// left to patch, so patch-and-banner leaves the error up forever.
			if ($app.querySelector('.load-fail')) {
				hideStaleBanner();
				render();
				return;
			}
			const active = isActiveOpOnView();
			// measure against what the screen was painted from, not this fetch:
			// a change a tick couldn't paint must stay visible to the next tick
			// or the banner disappears while the DOM stays stale
			const baseline = S._renderedOverview || prevOverview;
			const diff = diffOverview(baseline, live, S.view, staleSelOf());
			const expected = isExpectedRemoval(diff.removed, S.view);
			const patched = await applyOverviewPatch(diff);
			if (patched) {
				// the banner used to be the only report of a row appearing or
				// leaving — keep that signal as a toast now the banner is quiet
				try {
					const { notifyOverviewChanges } =
						await import('./overview-notice.js');
					void notifyOverviewChanges({
						prev: baseline,
						live,
						view: S.view,
						sel: staleSelOf(),
						ours: active || expected,
					});
				} catch {}
				noteRendered();
				return;
			}
			// an op of ours is going to repaint this view itself. skip the tick
			// WITHOUT adopting — the diff is measured against the painted
			// overview, so the next tick tries again instead of forgetting
			if (active) return;
			// lists repaint instead of nagging: a batch of arrivals, a reorder
			// or a row we closed is cheaper to render than to explain, and
			// render() restores scroll, search focus and the drag anchor
			if (S.view === 'queue' || S.view === 'prs') {
				try {
					const { notifyOverviewChanges } =
						await import('./overview-notice.js');
					void notifyOverviewChanges({
						prev: baseline,
						live,
						view: S.view,
						sel: staleSelOf(),
						ours: expected,
					});
				} catch {}
				render();
				return;
			}
			// ours, on a detail view — the flow that caused it repaints
			if (expected) return;
			maybeShowStaleBanner();
			return;
		}
		hideStaleBanner();
		if (S.view === 'onboarding') {
			updateChrome();
			return;
		}
		render();
		updateChrome();
	} catch (e) {
		if (loadToken !== _overviewLoadToken || _overviewMutationPending > 0)
			return;
		markRefreshFailed();
		// only overwrite if we're on the queue
		if (['queue'].includes(S.view))
			$app.innerHTML = `<div class="load-fail">Failed to load overview: ${esc(e.message)}</div>`;
		else updateChrome();
	}
	// non-blocking — don't stall S.overview on autofix fetch, and never write
	refreshAutofixRunning();
	refreshTasks();
}
try {
	const raw = localStorage.getItem('grom:settledPrs');
	if (raw) {
		const obj = JSON.parse(raw);
		for (const [k, ts] of Object.entries(obj)) {
			if (typeof ts === 'number' && Date.now() - ts < 5 * 60 * 1000)
				S._settledPrs.set(k, ts);
		}
	}
} catch {}
try {
	const raw = localStorage.getItem('grom:closedBugs');
	if (raw) {
		const obj = JSON.parse(raw);
		for (const [k, ts] of Object.entries(obj)) {
			if (typeof ts === 'number' && Date.now() - ts < 5 * 60 * 1000)
				S._closedBugs.set(k, ts);
		}
	}
} catch {}
try {
	const raw = localStorage.getItem('grom:deployedPrs');
	if (raw) {
		const obj = JSON.parse(raw);
		for (const [k, ts] of Object.entries(obj)) {
			if (typeof ts === 'number') S._deployedPrs.set(k, ts);
		}
	}
} catch {}
try {
	const raw = localStorage.getItem('grom:prMergeFailures');
	if (raw) {
		const obj = JSON.parse(raw);
		for (const [k, v] of Object.entries(obj)) {
			if (
				v &&
				typeof v.at === 'number' &&
				Date.now() - v.at < 24 * 60 * 60 * 1000
			)
				S._prMergeFailures.set(k, v);
		}
	}
} catch {}
try {
	const raw = localStorage.getItem('grom:staleBaseOverrides');
	if (raw) {
		const obj = JSON.parse(raw);
		for (const [k, v] of Object.entries(obj)) {
			if (
				v &&
				typeof v.at === 'number' &&
				Date.now() - v.at < 7 * 24 * 60 * 60 * 1000
			)
				S._staleBaseOverrides.set(k, v);
		}
	}
} catch {}
try {
	const raw = localStorage.getItem('grom:autoMergeQueued');
	if (raw) {
		const obj = JSON.parse(raw);
		for (const [k, v] of Object.entries(obj)) {
			if (
				v &&
				typeof v.at === 'number' &&
				Date.now() - v.at < 7 * 24 * 60 * 60 * 1000
			)
				S._autoMergeQueued.set(k, v);
		}
	}
} catch {}
try {
	const raw = localStorage.getItem('grom:prMergePending');
	if (raw) {
		const obj = JSON.parse(raw);
		for (const [k, v] of Object.entries(obj)) {
			if (
				v &&
				typeof v.at === 'number' &&
				Date.now() - v.at < 10 * 60 * 1000
			)
				S._prMergePending.set(k, v);
		}
	}
} catch {}
