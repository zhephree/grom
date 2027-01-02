// router.js — history / deep-linking (?repo=, view paths, PR filters in URL) (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { canonicalBugRef, parseBugRef } from './utils.js';
import { findBug } from './stale-sig.js';

// URL ref read from a deep link (keyed/qualified) until the overview can
// map it to a repo key; keeps a copied `/bugs/GROM-GR-119` stable across the
// first replaceUrl() before S.overview arrives.
let _pendingBugRef = null;

function selectedBugUrlRef() {
	const id = S.selectedBugId || '';
	if (!id) return '';
	let repo = S.selectedBugRepo || null;
	if (!repo && S.overview) {
		const hit = findBug(S.overview, id);
		repo = hit?.repo || null;
	}
	if (repo) return canonicalBugRef(id, repo);
	if (_pendingBugRef && _pendingBugRef.id === id) return _pendingBugRef.ref;
	return id;
}

const QUEUE_SORTS = new Set([
	'priority',
	'priority_desc',
	'age_asc',
	'age_desc',
	'repo',
	'repo_desc',
	'title_asc',
	'title_desc',
	'status_asc',
	'status_desc',
]);

export function queueSortToQuery() {
	try {
		const v = S.filterState?.sort;
		if (!v || v === 'priority' || !QUEUE_SORTS.has(v)) return '';
		return v;
	} catch {
		return '';
	}
}

export function applyQueueSortFromQuery(search) {
	try {
		if (!S.filterState) return;
		const p = new URLSearchParams(search || location.search);
		const raw = p.get('sort') || p.get('queue_sort') || '';
		if (QUEUE_SORTS.has(raw)) S.filterState.sort = raw;
		else S.filterState.sort = 'priority';
	} catch {}
}

export function prFilterStateToQuery() {
	try {
		if (typeof S.prFilterState === 'undefined') return '';
		const p = new URLSearchParams();
		if (S.prFilterState.repos && S.prFilterState.repos.size)
			p.set('pr_repo', [...S.prFilterState.repos].join(','));
		if (
			S.prFilterState.state &&
			S.prFilterState.state.size &&
			!(
				S.prFilterState.state.size === 1 &&
				S.prFilterState.state.has('OPEN')
			)
		) {
			if (S.prFilterState.state.size < 3)
				p.set('pr_state', [...S.prFilterState.state].join(','));
		}
		if (
			S.prFilterState.ci &&
			S.prFilterState.ci.size &&
			S.prFilterState.ci.size < 4
		)
			p.set('pr_ci', [...S.prFilterState.ci].join(','));
		if (
			S.prFilterState.mergeable &&
			S.prFilterState.mergeable.size &&
			S.prFilterState.mergeable.size < 3
		)
			p.set('pr_mergeable', [...S.prFilterState.mergeable].join(','));
		if (
			S.prFilterState.risk &&
			S.prFilterState.risk.size &&
			S.prFilterState.risk.size < 3
		)
			p.set('pr_risk', [...S.prFilterState.risk].join(','));
		if (S.prFilterState.review && S.prFilterState.review.size)
			p.set('pr_review', [...S.prFilterState.review].join(','));
		if (S.prFilterState.linked && S.prFilterState.linked !== 'all')
			p.set('pr_linked', S.prFilterState.linked);
		if (S.prFilterState.search) p.set('pr_search', S.prFilterState.search);
		if (S.prFilterState.sort && S.prFilterState.sort !== 'updated_desc')
			p.set('pr_sort', S.prFilterState.sort);
		const s = p.toString();
		return s;
	} catch {
		return '';
	}
}
export function applyPrFilterFromQuery(search) {
	try {
		if (typeof S.prFilterState === 'undefined') return;
		const p = new URLSearchParams(search || location.search);
		// reset to defaults first
		S.prFilterState.repos = new Set();
		S.prFilterState.state = new Set(['OPEN']);
		S.prFilterState.ci = new Set(['pass', 'pending', 'fail', 'unknown']);
		S.prFilterState.mergeable = new Set([
			'MERGEABLE',
			'CONFLICTING',
			'UNKNOWN',
		]);
		S.prFilterState.risk = new Set(['low', 'medium', 'high']);
		S.prFilterState.review = new Set();
		S.prFilterState.linked = 'all';
		S.prFilterState.search = '';
		S.prFilterState.sort = 'updated_desc';
		if (p.has('pr_repo')) {
			const v = p.get('pr_repo');
			if (v)
				v.split(',')
					.filter(Boolean)
					.forEach((r) => S.prFilterState.repos.add(r));
		}
		if (p.has('pr_state')) {
			const v = p.get('pr_state');
			if (v) {
				S.prFilterState.state = new Set();
				v.split(',')
					.filter(Boolean)
					.forEach((c) => S.prFilterState.state.add(c.toUpperCase()));
			}
		}
		if (p.has('pr_ci')) {
			const v = p.get('pr_ci');
			if (v) {
				S.prFilterState.ci = new Set();
				v.split(',')
					.filter(Boolean)
					.forEach((c) => S.prFilterState.ci.add(c));
			}
		}
		if (p.has('pr_mergeable')) {
			const v = p.get('pr_mergeable');
			if (v) {
				S.prFilterState.mergeable = new Set();
				v.split(',')
					.filter(Boolean)
					.forEach((c) => S.prFilterState.mergeable.add(c));
			}
		}
		if (p.has('pr_risk')) {
			const v = p.get('pr_risk');
			if (v) {
				S.prFilterState.risk = new Set();
				v.split(',')
					.filter(Boolean)
					.forEach((c) => S.prFilterState.risk.add(c.toLowerCase()));
			}
		}
		if (p.has('pr_review')) {
			const v = p.get('pr_review');
			if (v)
				v.split(',')
					.filter(Boolean)
					.forEach((c) =>
						S.prFilterState.review.add(c.toUpperCase()),
					);
		}
		if (p.has('pr_linked'))
			S.prFilterState.linked = p.get('pr_linked') || 'all';
		if (p.has('pr_search'))
			S.prFilterState.search = p.get('pr_search') || '';
		if (p.has('pr_sort'))
			S.prFilterState.sort = p.get('pr_sort') || 'updated_desc';
	} catch {}
}
function tasksFilterToQuery() {
	try {
		const f = S.tasksFilter || {};
		const p = new URLSearchParams();
		if (f.q) p.set('task_q', String(f.q));
		if (f.status && f.status !== 'all') p.set('task_status', f.status);
		if (f.type && f.type !== 'all') p.set('task_type', f.type);
		return p.toString();
	} catch {
		return '';
	}
}
function applyTasksFilterFromQuery(search) {
	try {
		const p = new URLSearchParams(search || location.search);
		const status = p.get('task_status') || 'all';
		S.tasksFilter = {
			q: p.get('task_q') || '',
			status: [
				'all',
				'running',
				'waiting',
				'attention',
				'finished',
			].includes(status)
				? status
				: 'all',
			type: p.get('task_type') || 'all',
		};
	} catch {
		S.tasksFilter = { q: '', status: 'all', type: 'all' };
	}
}
export function buildUrl() {
	let path = '/';
	let query = '';
	if (S.view === 'queue') {
		path = '/';
		const qs = queueSortToQuery();
		if (qs) query = new URLSearchParams({ sort: qs }).toString();
	} else if (S.view === 'repos') path = '/repos';
	else if (S.view === 'repo' && S.selectedRepo)
		path = '/repos/' + S.selectedRepo;
	else if (S.view === 'prs') {
		path = '/prs';
		query = prFilterStateToQuery();
	} else if (S.view === 'pr' && S.selectedRepo && S.selectedPR)
		path = '/prs/' + S.selectedRepo + '/' + S.selectedPR;
	else if (S.view === 'bug' && S.selectedBugId)
		path = '/bugs/' + encodeURIComponent(selectedBugUrlRef());
	else if (S.view === 'file' && S.selectedRepo)
		path = '/repos/' + S.selectedRepo + '/file';
	else if (S.view === 'tasks') {
		path = '/tasks';
		query = tasksFilterToQuery();
	} else if (S.view === 'onboarding') path = '/onboarding';
	else if (S.view === 'config') {
		if (S.configSection === 'repos' && S.configRepo)
			path = '/config/repos/' + encodeURIComponent(S.configRepo);
		else if (S.configSection === 'repos') {
			path = '/config/repos';
			if (S.configReposScanOnly)
				query = new URLSearchParams({ scan: 'overrides' }).toString();
		} else if (S.configSection !== 'discovery')
			path = '/config/' + S.configSection;
		else path = '/config/discovery';
	}
	// ?repo= (global focus) rides along on every S.view; pr_repo comes from prFilterStateToQuery above
	// when focused (setter keeps S.prFilterState.repos in sync), so ?repo= wins on read and both stay in step
	const p = new URLSearchParams(query || '');
	if (S.globalRepo) p.set('repo', S.globalRepo);
	if (S.view === 'file') {
		if (S.filePath) p.set('path', S.filePath);
		if (S.fileLine != null) p.set('line', String(S.fileLine));
	}
	if (S.view === 'config' && S.configSection === 'repos' && S.configRepo)
		p.set('tab', S.configTab);
	if (
		S.view === 'config' &&
		S.configSection === 'automation' &&
		['policy', 'templates', 'scan'].includes(S.automationTab)
	)
		p.set('tab', S.automationTab);
	const s = p.toString();
	return path + (s ? '?' + s : '');
}
export function pushUrl() {
	const url = buildUrl();
	const full = location.pathname + location.search;
	if (full !== url)
		history.pushState(
			{
				view: S.view,
				selectedRepo: S.selectedRepo,
				selectedPR: S.selectedPR,
				selectedBugId: S.selectedBugId,
				selectedBugRepo: S.selectedBugRepo,
				filePath: S.filePath,
				fileLine: S.fileLine,
				fileReturnTo: S.fileReturnTo,
			},
			'',
			url,
		);
}
export function replaceUrl() {
	const url = buildUrl();
	const full = location.pathname + location.search;
	if (full !== url)
		history.replaceState(
			{
				view: S.view,
				selectedRepo: S.selectedRepo,
				selectedPR: S.selectedPR,
				selectedBugId: S.selectedBugId,
				selectedBugRepo: S.selectedBugRepo,
				filePath: S.filePath,
				fileLine: S.fileLine,
				fileReturnTo: S.fileReturnTo,
			},
			'',
			url,
		);
}
export function parseUrl() {
	const p = location.pathname;
	const search = location.search || '';
	S.configReposScanOnly = false;
	// ?repo= wins over legacy ?pr_repo=; a bare value without a slash is garbage, ignore it
	const rawRepo = new URLSearchParams(search).get('repo');
	S.pendingGlobalRepo = rawRepo && rawRepo.includes('/') ? rawRepo : null;
	if (p === '/' || p === '/queue' || p === '/index.html') {
		S.view = 'queue';
		S.selectedRepo = null;
		S.selectedPR = null;
		S.selectedBugId = null;
		S.selectedBugRepo = null;
		applyQueueSortFromQuery(search);
		return;
	}
	if (p === '/repos') {
		S.view = 'repos';
		S.selectedRepo = null;
		return;
	}
	if (p.startsWith('/repos/')) {
		const fileMatch = p.match(/^\/repos\/([^/]+\/[^/]+)\/file$/);
		if (fileMatch) {
			S.view = 'file';
			S.selectedRepo = fileMatch[1];
			S.selectedPR = null;
			S.selectedBugId = null;
			S.selectedBugRepo = null;
			const q = new URLSearchParams(search);
			S.filePath = q.get('path') || null;
			const ln = q.get('line') || '';
			S.fileLine = /^\d+$/.test(ln) ? parseInt(ln, 10) : null;
			if (!S.pendingGlobalRepo) S.pendingGlobalRepo = S.selectedRepo;
			return;
		}
		const repo = p.slice('/repos/'.length);
		if (repo) {
			S.view = 'repo';
			S.selectedRepo = decodeURIComponent(repo);
			S.selectedPR = null;
			S.selectedBugId = null;
			S.selectedBugRepo = null;
			if (!S.pendingGlobalRepo) S.pendingGlobalRepo = S.selectedRepo;
			return;
		}
	}
	if (p === '/prs' || p === '/prs/') {
		S.view = 'prs';
		applyPrFilterFromQuery(search);
		return;
	}
	if (p.startsWith('/prs/')) {
		const rest = p.slice('/prs/'.length); // owner/repo/num
		const m = rest.match(/^([^\/]+\/[^\/]+)\/(\d+)$/);
		if (m) {
			S.view = 'pr';
			S.selectedRepo = m[1];
			S.selectedPR = m[2];
			return;
		}
		// also handle /prs/owner/repo without number? fallback to repo
		const m2 = rest.match(/^([^\/]+\/[^\/]+)$/);
		if (m2) {
			S.view = 'repo';
			S.selectedRepo = m2[1];
			return;
		}
	}
	if (p.startsWith('/bugs/') || p.startsWith('/bug/')) {
		const id = p.startsWith('/bugs/')
			? p.slice('/bugs/'.length)
			: p.slice('/bug/'.length);
		if (id) {
			const raw = decodeURIComponent(id);
			const parsed = parseBugRef(raw);
			S.view = 'bug';
			S.selectedBugId = parsed.bareId || raw;
			S.selectedBugRepo =
				parsed.kind === 'qualified' ? parsed.repo : null;
			_pendingBugRef =
				parsed.bareId && parsed.bareId !== raw
					? { id: parsed.bareId, ref: raw }
					: null;
			return;
		}
	}
	if (p === '/tasks') {
		S.view = 'tasks';
		S.selectedRepo = null;
		S.selectedPR = null;
		S.selectedBugId = null;
		S.selectedBugRepo = null;
		applyTasksFilterFromQuery(search);
		return;
	}
	if (p === '/onboarding') {
		S.view = 'onboarding';
		S.selectedRepo = null;
		S.selectedPR = null;
		S.selectedBugId = null;
		S.selectedBugRepo = null;
		return;
	}
	if (p === '/config' || p.startsWith('/config/')) {
		S.view = 'config';
		if (p === '/config') {
			S.configSection = 'discovery';
			S.configRepo = null;
			S.configTab = 'overview';
			return;
		}
		const seg = p.slice('/config/'.length);
		if (
			[
				'discovery',
				'automation',
				'scanning',
				'notifications',
				'notify',
				'network',
				'repos',
				'appearance',
				'shell',
				'cleanup',
				'raw',
			].includes(seg)
		) {
			S.configSection = seg === 'notify' ? 'notifications' : seg;
			S.configRepo = null;
			S.configTab = 'overview';
			if (seg === 'repos')
				S.configReposScanOnly =
					new URLSearchParams(search).get('scan') === 'overrides';
			if (seg === 'automation') {
				const at = new URLSearchParams(search).get('tab');
				S.automationTab = [
					'agents',
					'policy',
					'templates',
					'scan',
				].includes(at)
					? at
					: 'agents';
			}
			return;
		}
		if (seg === 'defaults') {
			S.configSection = 'discovery';
			S.configRepo = null;
			S.configTab = 'overview';
			return;
		}
		if (seg === 'agent') {
			S.configSection = 'automation';
			S.configRepo = null;
			S.configTab = 'overview';
			return;
		}
		if (seg.startsWith('repos/')) {
			S.configSection = 'repos';
			S.configReposScanOnly = false;
			S.configRepo = decodeURIComponent(seg.slice(6));
			const tb = new URLSearchParams(search).get('tab');
			S.configTab = ['overview', 'deploy', 'automation', 'scan'].includes(
				tb,
			)
				? tb
				: 'overview';
			return;
		}
		S.configSection = 'discovery';
		S.configRepo = null;
		S.configTab = 'overview';
		return;
	}
	// fallback
	S.view = 'queue';
}

// --- global repo focus (single writer: setGlobalRepo) ---
// invariant: S.globalRepo != null => S.filterState.repos === S.prFilterState.repos === Set([S.globalRepo])
