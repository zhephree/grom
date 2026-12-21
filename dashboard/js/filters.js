// filters.js — queue + PR filter state, filtering, panel sync (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import {
	prLinkedIssueIdsOf,
	labelKeys,
	esc,
	normStatus,
	statusRank,
} from './utils.js';
import { isPrSettled, getPrMergeFailure } from './overview-store.js';
import { isPrAutofixing } from './autofix.js';
import { render } from './app.js';
import { replaceUrl } from './router.js';
import { setGlobalRepo } from './repo-focus.js';

export function inferBugSource(b) {
	if (b?.source) return String(b.source).toLowerCase();
	const id = String(b?.id || '');
	if (id.startsWith('scan-')) return 'scan';
	if (id.startsWith('gh-')) return 'github';
	if (id.startsWith('gl-')) return 'gitlab';
	if (id.startsWith('forgejo-')) return 'forgejo';
	if (id.startsWith('monday-')) return 'monday';
	if (id.startsWith('bug_')) return 'detail';
	return 'detail';
}

export function getFilteredQueue() {
	if (!S.overview) return [];
	let q = [...S.overview.queue];
	// priority
	q = q.filter((b) => S.filterState.prios.has(b.priority || 'none'));
	// source (GH #117: secondary SCM issues carry source github/gitlab/forgejo)
	if (S.filterState.sources?.size)
		q = q.filter((b) => S.filterState.sources.has(inferBugSource(b)));
	// status (GROM-42: empty set = no filter; scan actives pass on raw too)
	if (S.filterState.statuses?.size)
		q = q.filter((b) =>
			S.filterState.statuses.has(
				normStatus(b.status || b.state || 'open'),
			),
		);
	// labels (GROM-26: empty set = no filter; a bug passes on any selected label)
	if (S.filterState.labels?.size)
		q = q.filter((b) =>
			labelKeys(b.labels).some((k) => S.filterState.labels.has(k)),
		);
	// security
	if (S.filterState.secOnly) q = q.filter((b) => b.isSecurityVulnerability);
	if (S.filterState.excludeSec)
		q = q.filter((b) => !b.isSecurityVulnerability);
	// repo — global focus wins over panel multi-select
	if (S.globalRepo) q = q.filter((b) => b.repo === S.globalRepo);
	else if (S.filterState.repos.size)
		q = q.filter((b) => S.filterState.repos.has(b.repo));
	// search
	if (S.filterState.search) {
		const s = S.filterState.search.toLowerCase();
		q = q.filter(
			(b) =>
				(b.title || '').toLowerCase().includes(s) ||
				(b.filePath || '').toLowerCase().includes(s) ||
				b.id.toLowerCase().includes(s),
		);
	}
	// sort
	if (S.filterState.sort === 'age_asc')
		q.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
	else if (S.filterState.sort === 'age_desc')
		q.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
	else if (S.filterState.sort === 'repo')
		q.sort(
			(a, b) =>
				a.repo.localeCompare(b.repo) ||
				(a.priority || '').localeCompare(b.priority || ''),
		);
	else if (S.filterState.sort === 'repo_desc')
		q.sort(
			(a, b) =>
				b.repo.localeCompare(a.repo) ||
				(a.priority || '').localeCompare(b.priority || ''),
		);
	else if (S.filterState.sort === 'title_asc')
		q.sort(
			(a, b) =>
				(a.title || '').localeCompare(b.title || '') ||
				(a.createdAt || 0) - (b.createdAt || 0),
		);
	else if (S.filterState.sort === 'title_desc')
		q.sort(
			(a, b) =>
				(b.title || '').localeCompare(a.title || '') ||
				(a.createdAt || 0) - (b.createdAt || 0),
		);
	else if (S.filterState.sort === 'status_asc')
		q.sort(
			(a, b) =>
				statusRank(a.status || a.state) -
					statusRank(b.status || b.state) ||
				(a.createdAt || 0) - (b.createdAt || 0),
		);
	else if (S.filterState.sort === 'status_desc')
		q.sort(
			(a, b) =>
				statusRank(b.status || b.state) -
					statusRank(a.status || a.state) ||
				(b.createdAt || 0) - (a.createdAt || 0),
		);
	else if (S.filterState.sort === 'priority_desc') {
		const order = { P1: 0, P2: 1, P3: 2, none: 3 };
		q.sort((a, b) => {
			const ao = order[a.priority] ?? 3,
				bo = order[b.priority] ?? 3;
			if (ao !== bo) return bo - ao;
			if (a.isSecurityVulnerability !== b.isSecurityVulnerability)
				return a.isSecurityVulnerability ? 1 : -1;
			return (b.createdAt || 0) - (a.createdAt || 0);
		});
	} else {
		// priority sort (default) - reuse existing logic inline
		const order = { P1: 0, P2: 1, P3: 2, none: 3 };
		q.sort((a, b) => {
			const ao = order[a.priority] ?? 3,
				bo = order[b.priority] ?? 3;
			if (ao !== bo) return ao - bo;
			if (a.isSecurityVulnerability !== b.isSecurityVulnerability)
				return a.isSecurityVulnerability ? -1 : 1;
			return (a.createdAt || 0) - (b.createdAt || 0);
		});
	}
	return q;
}
export const QUEUE_SORT_VALUES = new Set([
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

// Human labels for the sort order, in the cycle/menu order: priority
// workflow first, then recency, repo, title, status.
export const QUEUE_SORT_LABELS = {
	priority: 'P1 → P3 · oldest',
	priority_desc: 'P3 → P1 · newest',
	age_asc: 'Oldest first',
	age_desc: 'Newest first',
	repo: 'Repo A→Z',
	repo_desc: 'Repo Z→A',
	title_asc: 'Title A→Z',
	title_desc: 'Title Z→A',
	status_asc: 'Status open → dismissed',
	status_desc: 'Status dismissed → open',
};

export const PR_SORT_VALUES = new Set([
	'updated_desc',
	'updated_asc',
	'repo',
	'repo_desc',
	'number_desc',
	'number_asc',
	'ci',
	'mergeable',
	'risk_asc',
	'risk_desc',
	'title',
	'title_desc',
	'status_asc',
	'status_desc',
]);

// Human labels for the sort menu, in the same order as PR_SORT_VALUES:
// recency first, then repo, number, signals, title, attention state.
export const PR_SORT_LABELS = {
	updated_desc: 'Newest first',
	updated_asc: 'Oldest first',
	repo: 'Repo A→Z',
	repo_desc: 'Repo Z→A',
	number_desc: 'PR # high→low',
	number_asc: 'PR # low→high',
	ci: 'Healthiest checks first',
	mergeable: 'Ready to merge first',
	risk_asc: 'Risk: low → high',
	risk_desc: 'Risk: high → low',
	title: 'Title A→Z',
	title_desc: 'Title Z→A',
	status_asc: 'Needs attention first',
	status_desc: 'Clean first',
};

// Menu groups for the sort pill — same values, same order, chunked so
// the 14-item wall scans as six short decisions. The default
// (Newest first) and the value order stay exactly as they were.
export const PR_SORT_GROUPS = [
	{ label: 'Recency', values: ['updated_desc', 'updated_asc'] },
	{ label: 'Repo', values: ['repo', 'repo_desc'] },
	{ label: 'Number', values: ['number_desc', 'number_asc'] },
	{ label: 'Signals', values: ['ci', 'mergeable', 'risk_asc', 'risk_desc'] },
	{ label: 'Title', values: ['title', 'title_desc'] },
	{ label: 'Attention', values: ['status_asc', 'status_desc'] },
];

// worst-of rank mirroring the row status pill (low = needs attention first)
export function prStatusRank(pr) {
	if (isPrAutofixing(pr)) return 0;
	if (pr.isDraft) return 1;
	if (String(pr.mergeable || '').toUpperCase() === 'CONFLICTING') return 2;
	try {
		if (getPrMergeFailure(pr.repo, pr.number)) return 3;
	} catch {}
	if (pr.ci === 'fail') return 4;
	const risk = String(pr.risk || '').toLowerCase();
	const headName = pr.headRefName || pr.branch || '';
	const isScan =
		String(headName).includes('scan-') || !!pr.riskSource || !!pr.risk;
	if ((risk === 'medium' || risk === 'high') && isScan) return 5;
	if (pr.ci === 'pass' || pr.ci === 'pending') return 6;
	if (risk === 'low' && isScan) return 7;
	return 8;
}

export function nextPrSort(col) {
	const cur = S.prFilterState.sort;
	if (col === 'number')
		return cur === 'number_desc' ? 'number_asc' : 'number_desc';
	if (col === 'repo') return cur === 'repo' ? 'repo_desc' : 'repo';
	if (col === 'title') return cur === 'title' ? 'title_desc' : 'title';
	if (col === 'status')
		return cur === 'status_asc' ? 'status_desc' : 'status_asc';
	if (col === 'updated')
		return cur === 'updated_desc' ? 'updated_asc' : 'updated_desc';
	return 'updated_desc';
}

export function setPrSort(next) {
	if (!PR_SORT_VALUES.has(next)) next = 'updated_desc';
	if (S.prFilterState.sort === next) return false;
	S.prFilterState.sort = next;
	replaceUrl();
	render();
	syncPrSortHeaders();
	syncPRFilterPanel();
	return true;
}

export function syncPrSortHeaders() {
	const head = document.querySelector('.pr-table-head');
	if (!head) return;
	const cur = S.prFilterState.sort;
	const map = {
		number_asc: 'number',
		number_desc: 'number',
		repo: 'repo',
		repo_desc: 'repo',
		title: 'title',
		title_desc: 'title',
		status_asc: 'status',
		status_desc: 'status',
		updated_asc: 'updated',
		updated_desc: 'updated',
	};
	const activeCol = map[cur] || null;
	const ascSet = new Set([
		'number_asc',
		'repo',
		'title',
		'status_asc',
		'updated_asc',
	]);
	head.querySelectorAll('[data-sort-col]').forEach((btn) => {
		const col = btn.dataset.sortCol;
		const isActive = col === activeCol;
		btn.classList.toggle('is-active', isActive);
		btn.setAttribute(
			'aria-sort',
			isActive ? (ascSet.has(cur) ? 'ascending' : 'descending') : 'none',
		);
		const arrow = btn.querySelector('.sort-arrow');
		if (arrow)
			arrow.textContent = !isActive
				? ''
				: ascSet.has(cur)
					? ' \u25B2'
					: ' \u25BC';
	});
	const sel = document.getElementById('prSort');
	if (sel) sel.value = cur;
	// pill menu (heads are quick-toggles, pill is the chooser — same
	// pair as the Queue; the native select is gone)
	const pill = document.getElementById('prSortPill');
	if (pill) pill.textContent = PR_SORT_LABELS[cur] || 'Newest first';
	const menu = document.getElementById('prSortMenu');
	if (menu) {
		menu.querySelectorAll('[data-pr-sort]').forEach((item) => {
			item.setAttribute(
				'aria-checked',
				String(item.dataset.prSort === cur),
			);
		});
	}
}

// Active PR filters as chips — same contract as activeQueueFilters:
// one chip per applied restriction, × clears just that dimension.
export function activePrFilters() {
	const chips = [];
	if (!S.overview) return chips;
	const shortRepo = (r) =>
		String(r || '')
			.split('/')
			.pop() || r;
	if (S.globalRepo)
		chips.push({
			dim: 'focus',
			key: S.globalRepo,
			label: `Focus: ${shortRepo(S.globalRepo)}`,
			clear: 'Clear repo focus',
		});
	else if (S.prFilterState.repos?.size) {
		const all = [...new Set(S.overview.repos.map((r) => r.repo))];
		const sel = [...S.prFilterState.repos]
			.filter((r) => all.includes(r))
			.sort();
		if (sel.length && sel.length < all.length)
			for (const r of sel)
				chips.push({
					dim: 'repo',
					key: r,
					label: shortRepo(r),
					clear: `Show all repos (remove ${shortRepo(r)})`,
				});
	}
	if (S.prFilterState.state?.size && S.prFilterState.state.size < 3)
		for (const s of [...S.prFilterState.state].sort())
			chips.push({
				dim: 'state',
				key: s,
				label: `State: ${s.toLowerCase()}`,
				clear: `Remove ${s.toLowerCase()} state filter`,
			});
	if (S.prFilterState.ci?.size && S.prFilterState.ci.size < 4)
		for (const c of [...S.prFilterState.ci].sort())
			chips.push({
				dim: 'ci',
				key: c,
				label: `Checks: ${c}`,
				clear: `Remove ${c} checks filter`,
			});
	if (S.prFilterState.mergeable?.size && S.prFilterState.mergeable.size < 3)
		for (const m of [...S.prFilterState.mergeable].sort())
			chips.push({
				dim: 'mergeable',
				key: m,
				label: `Mergeable: ${MERGEABLE_DISPLAY[m] || m.toLowerCase()}`,
				clear: `Remove ${MERGEABLE_DISPLAY[m] || m.toLowerCase()} mergeable filter`,
			});
	if (S.prFilterState.review?.size)
		for (const r of [...S.prFilterState.review].sort())
			chips.push({
				dim: 'review',
				key: r,
				label: `Review: ${r === 'NO_REVIEW' ? 'no review' : r.toLowerCase()}`,
				clear: 'Remove review filter',
			});
	if (S.prFilterState.risk?.size && S.prFilterState.risk.size < 3)
		for (const r of [...S.prFilterState.risk].sort())
			chips.push({
				dim: 'risk',
				key: r,
				label: `Risk: ${r}`,
				clear: `Remove ${r} risk filter`,
			});
	if (S.prFilterState.linked && S.prFilterState.linked !== 'all')
		chips.push({
			dim: 'linked',
			key: S.prFilterState.linked,
			label:
				S.prFilterState.linked === 'with'
					? 'With linked bug'
					: 'Without linked bug',
			clear: 'Show all PRs regardless of linked bug',
		});
	if (S.prFilterState.search)
		chips.push({
			dim: 'search',
			key: '',
			label: `"${S.prFilterState.search}"`,
			clear: 'Clear search',
		});
	return chips;
}

export function clearPrFilter(dim, key) {
	const st = S.prFilterState;
	switch (dim) {
		case 'focus':
			setGlobalRepo(null);
			break;
		case 'repo':
			st.repos.delete(key);
			break;
		case 'state':
			st.state.delete(key);
			break;
		case 'ci':
			st.ci.delete(key);
			break;
		case 'mergeable':
			st.mergeable.delete(key);
			break;
		case 'review':
			st.review.delete(key);
			break;
		case 'risk':
			if (!st.risk) st.risk = new Set(['low', 'medium', 'high']);
			st.risk.delete(key);
			break;
		case 'linked':
			st.linked = 'all';
			{
				const el = document.getElementById('prFilterLinked');
				if (el) el.value = 'all';
			}
			break;
		case 'search':
			st.search = '';
			{
				const el = document.getElementById('prFilterSearch');
				if (el) el.value = '';
			}
			break;
		default:
			return;
	}
	replaceUrl();
	render();
	syncPRFilterPanel();
}

export function nextQueueSort(col) {
	const cur = S.filterState.sort;
	if (col === 'priority')
		return cur === 'priority' ? 'priority_desc' : 'priority';
	if (col === 'age') return cur === 'age_asc' ? 'age_desc' : 'age_asc';
	if (col === 'repo') return cur === 'repo' ? 'repo_desc' : 'repo';
	if (col === 'title')
		return cur === 'title_asc' ? 'title_desc' : 'title_asc';
	if (col === 'status')
		return cur === 'status_asc' ? 'status_desc' : 'status_asc';
	return 'priority';
}

export function setQueueSort(next) {
	if (!QUEUE_SORT_VALUES.has(next)) next = 'priority';
	if (S.filterState.sort === next) return false;
	S.filterState.sort = next;
	replaceUrl();
	render();
	syncQueueSortHeaders();
	syncFilterPanel();
	return true;
}

export function syncQueueSortHeaders() {
	const head = document.getElementById('tableHead');
	if (!head) return;
	const cur = S.filterState.sort;
	const map = {
		priority: 'priority',
		priority_desc: 'priority',
		age_asc: 'age',
		age_desc: 'age',
		repo: 'repo',
		repo_desc: 'repo',
		title_asc: 'title',
		title_desc: 'title',
		status_asc: 'status',
		status_desc: 'status',
	};
	const activeCol = map[cur] || 'priority';
	const dirFor = (v) => {
		if (v === 'priority') return 'ascending';
		if (v === 'priority_desc') return 'descending';
		if (
			v === 'age_asc' ||
			v === 'title_asc' ||
			v === 'repo' ||
			v === 'status_asc'
		)
			return 'ascending';
		if (
			v === 'age_desc' ||
			v === 'title_desc' ||
			v === 'repo_desc' ||
			v === 'status_desc'
		)
			return 'descending';
		return 'none';
	};
	head.querySelectorAll('[data-sort-col]').forEach((btn) => {
		const col = btn.dataset.sortCol;
		const isActive = col === activeCol;
		btn.classList.toggle('is-active', isActive);
		btn.setAttribute('aria-sort', isActive ? dirFor(cur) : 'none');
		const arrow = btn.querySelector('.sort-arrow');
		if (arrow) {
			if (!isActive) arrow.textContent = '';
			else if (
				cur === 'priority' ||
				cur === 'age_asc' ||
				cur === 'title_asc' ||
				cur === 'repo' ||
				cur === 'status_asc'
			)
				arrow.textContent = ' \u25B2';
			else arrow.textContent = ' \u25BC';
		}
	});
	const pill = document.getElementById('queueSortPill');
	if (pill) {
		const labels = QUEUE_SORT_LABELS;
		pill.textContent = labels[cur] || labels.priority;
		pill.setAttribute(
			'title',
			'Sort: ' +
				(labels[cur] || labels.priority) +
				' — activate for sort options',
		);
	}
	const sel = document.getElementById('filterSort');
	if (sel && QUEUE_SORT_VALUES.has(cur)) sel.value = cur;
}

export function syncFilterPanel() {
	const panel = document.getElementById('filterPanel');
	const countEl = document.getElementById('filterCount');
	if (panel && countEl && S.overview) {
		const total = S.overview.queue.length;
		const filtered = getFilteredQueue().length;
		countEl.textContent =
			filtered === total
				? `${total} bugs`
				: `${filtered} / ${total} shown`;
	}
	// populate repo list once, then always re-sync checked/disabled to the focus state
	const list = document.getElementById('filterRepoList');
	if (list && S.overview) {
		if (list.children.length === 0) {
			const repos = [
				...new Set(S.overview.queue.map((b) => b.repo)),
			].sort();
			for (const r of repos) {
				const label = document.createElement('label');
				label.className = 'filter-check';
				label.innerHTML = `<input type="checkbox" data-filter-repo="${r}" checked> <span class="pr__flex-fill">${r.split('/')[1]}</span> <button class="btn queue__only-btn" data-only-repo="${r}">only</button>`;
				list.appendChild(label);
			}
			list.querySelectorAll('[data-filter-repo]').forEach((cb) => {
				cb.addEventListener('change', () => {
					if (S.globalRepo != null) {
						setGlobalRepo(null);
						return;
					} // unchecking the focused repo = clear focus
					const r = cb.dataset.filterRepo;
					if (cb.checked) S.filterState.repos.delete(r);
					else {
						if (S.filterState.repos.size === 0) {
							for (const rr of [
								...new Set(S.overview.queue.map((b) => b.repo)),
							])
								S.filterState.repos.add(rr);
						}
						S.filterState.repos.delete(r);
						if (
							S.filterState.repos.size ===
							[...new Set(S.overview.queue.map((b) => b.repo))]
								.length
						)
							S.filterState.repos.clear();
					}
					S.filterState.repos.clear();
					const checked = [
						...list.querySelectorAll('[data-filter-repo]:checked'),
					].map((c) => c.dataset.filterRepo);
					if (
						checked.length &&
						checked.length <
							[...new Set(S.overview.queue.map((b) => b.repo))]
								.length
					) {
						checked.forEach((r) => S.filterState.repos.add(r));
					}
					render();
					syncFilterPanel();
				});
			});
			list.querySelectorAll('[data-only-repo]').forEach((btn) => {
				btn.addEventListener('click', (e) => {
					e.preventDefault();
					e.stopPropagation();
					const r = btn.dataset.onlyRepo;
					if (S.globalRepo != null) setGlobalRepo(null); // 'only' on another repo drops focus, then multi-select takes over
					S.filterState.repos.clear();
					S.filterState.repos.add(r);
					list.querySelectorAll('[data-filter-repo]').forEach(
						(cb) => {
							cb.checked = cb.dataset.filterRepo === r;
						},
					);
					render();
					syncFilterPanel();
				});
			});
			document
				.getElementById('filterRepoAll')
				?.addEventListener('click', () => {
					if (S.globalRepo != null) setGlobalRepo(null);
					S.filterState.repos.clear();
					list.querySelectorAll('[data-filter-repo]').forEach(
						(cb) => (cb.checked = true),
					);
					render();
					syncFilterPanel();
				});
		}
		list.querySelectorAll('[data-filter-repo]').forEach((cb) => {
			const r = cb.dataset.filterRepo;
			cb.disabled = S.globalRepo != null && r !== S.globalRepo;
			cb.checked =
				S.globalRepo != null
					? r === S.globalRepo
					: S.filterState.repos.size === 0 ||
						S.filterState.repos.has(r);
		});
		const hint = document.getElementById('filterRepoHint');
		if (hint) {
			hint.classList.toggle('is-visible', S.globalRepo != null);
			if (S.globalRepo != null)
				hint.textContent = `Focused on ${S.globalRepo} — clear header to multi-select`;
		}
	}
	// labels (GROM-26): union of queue labels, rebuilt when the union changes;
	// empty set = no filter, all-checked collapses back to empty (like reviews)
	const llist = document.getElementById('filterLabelList');
	if (llist && S.overview) {
		const seen = new Map();
		for (const b of S.overview.queue)
			for (const k of labelKeys(b.labels))
				if (!seen.has(k)) {
					const raw = (b.labels || []).find(
						(l) =>
							String(typeof l === 'string' ? l : l?.name || '')
								.trim()
								.toLowerCase() === k,
					);
					seen.set(
						k,
						String(
							typeof raw === 'string' ? raw : raw?.name || k,
						).trim() || k,
					);
				}
		const lkey = [...seen.keys()].sort().join('|');
		if (!llist.dataset.bound) {
			llist.dataset.bound = '1';
			// delegated: survives innerHTML rebuilds when the union changes
			llist.addEventListener('change', (e) => {
				const t = e.target?.closest?.('[data-filter-label]');
				if (!t) return;
				const checked = [
					...llist.querySelectorAll('[data-filter-label]:checked'),
				].map((c) => c.dataset.filterLabel);
				S.filterState.labels.clear();
				const total = llist.querySelectorAll(
					'[data-filter-label]',
				).length;
				if (checked.length && checked.length < total)
					checked.forEach((k) => S.filterState.labels.add(k));
				render();
				syncFilterPanel();
			});
			document
				.getElementById('filterLabelAll')
				?.addEventListener('click', () => {
					S.filterState.labels.clear();
					llist
						.querySelectorAll('[data-filter-label]')
						.forEach((cb) => (cb.checked = true));
					render();
					syncFilterPanel();
				});
		}
		if (llist.dataset.labelsKey !== lkey) {
			llist.innerHTML = '';
			for (const [k, name] of [...seen.entries()].sort((a, b) =>
				a[1].localeCompare(b[1]),
			)) {
				const label = document.createElement('label');
				label.className = 'filter-check';
				label.innerHTML = `<input type="checkbox" data-filter-label="${esc(k)}" checked> <span class="pr__flex-fill">${esc(name)}</span>`;
				llist.appendChild(label);
			}
			llist.dataset.labelsKey = lkey;
		}
		llist.querySelectorAll('[data-filter-label]').forEach((cb) => {
			cb.checked =
				S.filterState.labels.size === 0 ||
				S.filterState.labels.has(cb.dataset.filterLabel);
		});
	}
	try {
		syncQueueSortHeaders();
	} catch {}
}
// --- Active-filter summary (queue list head) ---
// One chip per applied restriction, each with × to clear just that
// dimension. Sort is excluded — the sort pill already shows it.
const QUEUE_PRIO_ALL = ['P1', 'P2', 'P3', 'none'];
const QUEUE_SOURCE_ALL = [
	'detail',
	'github',
	'gitlab',
	'forgejo',
	'monday',
	'scan',
	'grom',
];
const QUEUE_STATUS_ALL = [
	'open',
	'in_progress',
	'blocked',
	'in_review',
	'resolved',
	'dismissed',
];
const QUEUE_STATUS_DISPLAY = {
	open: 'Open',
	in_progress: 'In progress',
	blocked: 'Blocked',
	in_review: 'In review',
	resolved: 'Resolved',
	dismissed: 'Dismissed',
};

export function activeQueueFilters() {
	const chips = [];
	if (!S.overview) return chips;
	const shortRepo = (r) =>
		String(r || '')
			.split('/')
			.pop() || r;
	// repo focus wins over panel multi-select in getFilteredQueue
	if (S.globalRepo)
		chips.push({
			dim: 'focus',
			key: S.globalRepo,
			label: `Focus: ${shortRepo(S.globalRepo)}`,
			clear: 'Clear repo focus',
		});
	else if (S.filterState.repos?.size) {
		const all = [...new Set(S.overview.queue.map((b) => b.repo))];
		const sel = [...S.filterState.repos]
			.filter((r) => all.includes(r))
			.sort();
		if (sel.length && sel.length < all.length)
			for (const r of sel)
				chips.push({
					dim: 'repo',
					key: r,
					label: shortRepo(r),
					clear: `Show all repos (remove ${shortRepo(r)})`,
				});
	}
	if (S.filterState.prios && S.filterState.prios.size < QUEUE_PRIO_ALL.length)
		for (const p of [...S.filterState.prios].sort())
			chips.push({
				dim: 'prio',
				key: p,
				label: `Priority: ${p}`,
				clear: `Remove ${p} priority filter`,
			});
	if (
		S.filterState.sources &&
		S.filterState.sources.size < QUEUE_SOURCE_ALL.length
	)
		for (const s of [...S.filterState.sources].sort())
			chips.push({
				dim: 'source',
				key: s,
				label: `Source: ${s}`,
				clear: `Remove ${s} source filter`,
			});
	if (
		S.filterState.statuses &&
		S.filterState.statuses.size < QUEUE_STATUS_ALL.length
	)
		for (const s of [...S.filterState.statuses].sort())
			chips.push({
				dim: 'status',
				key: s,
				label: `Status: ${QUEUE_STATUS_DISPLAY[s] || s}`,
				clear: `Remove ${QUEUE_STATUS_DISPLAY[s] || s} status filter`,
			});
	if (S.filterState.labels?.size)
		for (const k of [...S.filterState.labels].sort())
			chips.push({
				dim: 'label',
				key: k,
				label: k,
				clear: `Remove label filter ${k}`,
			});
	if (S.filterState.secOnly)
		chips.push({
			dim: 'secOnly',
			key: '',
			label: 'Security only',
			clear: 'Show all bugs',
		});
	else if (S.filterState.excludeSec)
		chips.push({
			dim: 'excludeSec',
			key: '',
			label: 'Hiding security',
			clear: 'Show security bugs',
		});
	if (S.filterState.search)
		chips.push({
			dim: 'search',
			key: '',
			label: `"${S.filterState.search}"`,
			clear: 'Clear search',
		});
	return chips;
}

export function filterChipHtml(c) {
	return `<span class="filter-chip"><span class="filter-chip__label">${esc(c.label)}</span><button type="button" class="filter-chip__x" data-clear-filter="${esc(c.dim)}" data-clear-key="${esc(c.key)}" aria-label="${esc(c.clear)}" title="${esc(c.clear)}">×</button></span>`;
}

export function clearQueueFilter(dim, key) {
	switch (dim) {
		case 'focus':
			setGlobalRepo(null);
			break;
		case 'repo': {
			const allRepos = [
				...new Set((S.overview?.queue || []).map((b) => b.repo)),
			];
			const next = new Set(
				[...(S.filterState.repos || [])].filter(
					(r) => r !== key && allRepos.includes(r),
				),
			);
			S.filterState.repos.clear();
			if (next.size && next.size < allRepos.length)
				next.forEach((r) => S.filterState.repos.add(r));
			break;
		}
		case 'prio': {
			S.filterState.prios.delete(key);
			if (!S.filterState.prios.size)
				S.filterState.prios = new Set(QUEUE_PRIO_ALL);
			document
				.querySelectorAll('[data-filter-prio]')
				.forEach(
					(cb) =>
						(cb.checked = S.filterState.prios.has(
							cb.dataset.filterPrio,
						)),
				);
			break;
		}
		case 'source': {
			S.filterState.sources.delete(key);
			if (!S.filterState.sources.size)
				S.filterState.sources = new Set(QUEUE_SOURCE_ALL);
			document
				.querySelectorAll('[data-filter-source]')
				.forEach(
					(cb) =>
						(cb.checked = S.filterState.sources.has(
							cb.dataset.filterSource,
						)),
				);
			break;
		}
		case 'status': {
			S.filterState.statuses.delete(key);
			if (!S.filterState.statuses.size)
				S.filterState.statuses = new Set(QUEUE_STATUS_ALL);
			document
				.querySelectorAll('[data-filter-status]')
				.forEach(
					(cb) =>
						(cb.checked = S.filterState.statuses.has(
							cb.dataset.filterStatus,
						)),
				);
			break;
		}
		case 'label':
			S.filterState.labels.delete(key);
			break;
		case 'secOnly':
			S.filterState.secOnly = false;
			document.getElementById('filterSecOnly').checked = false;
			break;
		case 'excludeSec':
			S.filterState.excludeSec = false;
			document.getElementById('filterExcludeSec').checked = false;
			break;
		case 'search':
			S.filterState.search = '';
			document.getElementById('filterSearch').value = '';
			break;
		default:
			return;
	}
	render();
	syncFilterPanel();
}
// --- PR filters & sorting ---
export const MERGEABLE_DISPLAY = {
	MERGEABLE: 'ready to merge',
	CONFLICTING: 'has conflicts',
	UNKNOWN: 'unknown',
};
export function normalizeMergeable(v) {
	const s = String(v || 'UNKNOWN').toUpperCase();
	if (s === 'CONFLICTING') return 'CONFLICTING';
	if (s === 'MERGEABLE') return 'MERGEABLE';
	return 'UNKNOWN';
}
export function normalizeReview(v) {
	const s = String(v || '').toUpperCase();
	if (!s) return 'NO_REVIEW';
	return s;
}
export function normalizePRState(v) {
	return String(v || 'OPEN').toUpperCase();
}
export function getFilteredPRs() {
	if (!S.overview) return [];
	let all = S.overview.repos.flatMap((r) =>
		(r.openPRs || []).map((pr) => ({
			...pr,
			repo: r.repo,
			path: r.path,
			_merge: normalizeMergeable(pr.mergeable),
			_review: normalizeReview(pr.reviewDecision),
			_state: normalizePRState(pr.state),
		})),
	);
	// state filter — default to OPEN only so PR S.view doesn't show 100+ merged/closed
	if (S.prFilterState.state.size && S.prFilterState.state.size < 3)
		all = all.filter((pr) => S.prFilterState.state.has(pr._state));
	// hide confirmed merges/closes the server still reports as OPEN (search lag)
	if (S._settledPrs.size)
		all = all.filter((pr) => !isPrSettled(pr.repo, pr.number));
	// repo filter — global focus wins over panel multi-select so nav count and list stay in sync
	if (S.globalRepo) all = all.filter((pr) => pr.repo === S.globalRepo);
	else if (S.prFilterState.repos.size)
		all = all.filter((pr) => S.prFilterState.repos.has(pr.repo));
	// ci filter
	if (S.prFilterState.ci.size && S.prFilterState.ci.size < 4)
		all = all.filter((pr) => S.prFilterState.ci.has(pr.ci || 'unknown'));
	// mergeable filter
	if (S.prFilterState.mergeable.size && S.prFilterState.mergeable.size < 3)
		all = all.filter((pr) => S.prFilterState.mergeable.has(pr._merge));
	// review filter - if set is non-empty, filter
	if (S.prFilterState.review.size)
		all = all.filter((pr) => S.prFilterState.review.has(pr._review));
	// risk filter — staged scan PRs carry pr.risk; absent means unrated (show when all selected, hide otherwise)
	if (
		S.prFilterState.risk &&
		S.prFilterState.risk.size &&
		S.prFilterState.risk.size < 3
	) {
		all = all.filter((pr) => {
			const r = String(pr.risk || '').toLowerCase();
			// unrated risk never hides a PR — unknown is not low, and a
			// dispatcher must see it to judge it.
			if (!r) return true;
			return S.prFilterState.risk.has(r);
		});
	}
	// linked filter
	if (S.prFilterState.linked === 'with')
		all = all.filter(
			(pr) =>
				!!(
					pr.linkedBugId ||
					pr.detailBugId ||
					prLinkedIssueIdsOf(pr).length
				),
		);
	else if (S.prFilterState.linked === 'without')
		all = all.filter(
			(pr) =>
				!(
					pr.linkedBugId ||
					pr.detailBugId ||
					prLinkedIssueIdsOf(pr).length
				),
		);
	// search
	if (S.prFilterState.search) {
		const s = S.prFilterState.search.toLowerCase();
		all = all.filter(
			(pr) =>
				(pr.title || '').toLowerCase().includes(s) ||
				(pr.repo || '').toLowerCase().includes(s) ||
				(pr.headRefName || pr.branch || '').toLowerCase().includes(s) ||
				String(pr.number).includes(s) ||
				(pr.linkedBugId || pr.detailBugId || '')
					.toLowerCase()
					.includes(s) ||
				prLinkedIssueIdsOf(pr).some((n) =>
					n.includes(s.replace(/^#/, '')),
				),
		);
	}
	// sort
	if (S.prFilterState.sort === 'repo')
		all.sort((a, b) => a.repo.localeCompare(b.repo) || a.number - b.number);
	else if (S.prFilterState.sort === 'repo_desc')
		all.sort((a, b) => b.repo.localeCompare(a.repo) || b.number - a.number);
	else if (S.prFilterState.sort === 'updated_asc')
		all.sort((a, b) => new Date(a.updatedAt) - new Date(b.updatedAt));
	else if (S.prFilterState.sort === 'updated_desc')
		all.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
	else if (S.prFilterState.sort === 'number_asc')
		all.sort((a, b) => a.number - b.number);
	else if (S.prFilterState.sort === 'number_desc')
		all.sort((a, b) => b.number - a.number);
	else if (S.prFilterState.sort === 'ci') {
		const order = { pass: 0, pending: 1, fail: 2, unknown: 3 };
		all.sort(
			(a, b) =>
				(order[a.ci || 'unknown'] ?? 3) -
					(order[b.ci || 'unknown'] ?? 3) ||
				new Date(b.updatedAt) - new Date(a.updatedAt),
		);
	} else if (S.prFilterState.sort === 'title')
		all.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
	else if (S.prFilterState.sort === 'title_desc')
		all.sort((a, b) => (b.title || '').localeCompare(a.title || ''));
	else if (S.prFilterState.sort === 'status_asc')
		all.sort(
			(a, b) =>
				prStatusRank(a) - prStatusRank(b) ||
				new Date(b.updatedAt) - new Date(a.updatedAt),
		);
	else if (S.prFilterState.sort === 'status_desc')
		all.sort(
			(a, b) =>
				prStatusRank(b) - prStatusRank(a) ||
				new Date(b.updatedAt) - new Date(a.updatedAt),
		);
	else if (S.prFilterState.sort === 'mergeable') {
		const order = { MERGEABLE: 0, UNKNOWN: 1, CONFLICTING: 2 };
		all.sort(
			(a, b) =>
				(order[a._merge] ?? 1) - (order[b._merge] ?? 1) ||
				new Date(b.updatedAt) - new Date(a.updatedAt),
		);
	} else if (S.prFilterState.sort === 'risk_asc') {
		const order = { low: 0, medium: 1, high: 2 };
		all.sort(
			(a, b) =>
				(order[String(a.risk || '').toLowerCase()] ?? 1) -
					(order[String(b.risk || '').toLowerCase()] ?? 1) ||
				new Date(b.updatedAt) - new Date(a.updatedAt),
		);
	} else if (S.prFilterState.sort === 'risk_desc') {
		const order = { low: 0, medium: 1, high: 2 };
		all.sort(
			(a, b) =>
				(order[String(b.risk || '').toLowerCase()] ?? 1) -
					(order[String(a.risk || '').toLowerCase()] ?? 1) ||
				new Date(b.updatedAt) - new Date(a.updatedAt),
		);
	} else all.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
	return all;
}
export function syncPRFilterPanel() {
	if (!S.overview) return;
	const total = S.overview.repos.flatMap((r) => r.openPRs || []).length;
	const filtered = getFilteredPRs().length;
	const countEl = document.getElementById('prFilterCount');
	if (countEl)
		countEl.textContent =
			filtered === total
				? `${total} PRs`
				: `${filtered} / ${total} shown`;
	const list = document.getElementById('prFilterRepoList');
	if (list && list.children.length === 0) {
		const repos = [...new Set(S.overview.repos.map((r) => r.repo))].sort();
		for (const r of repos) {
			const label = document.createElement('label');
			label.className = 'filter-check';
			const isChecked =
				S.globalRepo != null
					? r === S.globalRepo
					: S.prFilterState.repos.size === 0 ||
						S.prFilterState.repos.has(r);
			const isDisabled = S.globalRepo != null && r !== S.globalRepo;
			label.innerHTML = `<input type="checkbox" data-pr-filter-repo="${r}" ${isChecked ? 'checked' : ''} ${isDisabled ? 'disabled' : ''}> <span class="repo-short${isDisabled ? ' is-off' : ''}">${r.split('/')[1]}</span> <button class="btn btn--only" data-only-pr-repo="${r}">only</button>`;
			list.appendChild(label);
		}
		list.querySelectorAll('[data-pr-filter-repo]').forEach((cb) => {
			cb.addEventListener('change', () => {
				if (S.globalRepo != null) {
					setGlobalRepo(null);
					return;
				} // unchecking the focused repo = clear focus
				S.prFilterState.repos.clear();
				const checked = [
					...list.querySelectorAll('[data-pr-filter-repo]:checked'),
				].map((c) => c.dataset.prFilterRepo);
				if (
					checked.length &&
					checked.length <
						[...new Set(S.overview.repos.map((r) => r.repo))].length
				) {
					checked.forEach((r) => S.prFilterState.repos.add(r));
				}
				replaceUrl();
				render();
			});
		});
		list.querySelectorAll('[data-only-pr-repo]').forEach((btn) => {
			btn.addEventListener('click', (e) => {
				e.preventDefault();
				e.stopPropagation();
				const r = btn.dataset.onlyPrRepo;
				if (S.globalRepo != null) setGlobalRepo(null); // 'only' on another repo drops focus, then multi-select takes over
				S.prFilterState.repos.clear();
				S.prFilterState.repos.add(r);
				list.querySelectorAll('[data-pr-filter-repo]').forEach(
					(cb) => (cb.checked = cb.dataset.prFilterRepo === r),
				);
				replaceUrl();
				render();
			});
		});
		document
			.getElementById('prFilterRepoAll')
			?.addEventListener('click', () => {
				if (S.globalRepo != null) setGlobalRepo(null);
				S.prFilterState.repos.clear();
				list.querySelectorAll('[data-pr-filter-repo]').forEach(
					(cb) => (cb.checked = true),
				);
				replaceUrl();
				render();
			});
	}
	const prHint = document.getElementById('prFilterRepoHint');
	if (prHint) {
		prHint.classList.toggle('is-hidden', S.globalRepo == null);
		if (S.globalRepo != null)
			prHint.textContent = `Focused on ${S.globalRepo} — clear header to multi-select`;
	}
	// review list — canonical 4 values so filter is discoverable even when data is sparse
	const rlist = document.getElementById('prFilterReviewList');
	if (rlist && rlist.children.length === 0) {
		const canonicalReviews = [
			'NO_REVIEW',
			'CHANGES_REQUESTED',
			'APPROVED',
			'COMMENTED',
		];
		for (const v of canonicalReviews) {
			const label = document.createElement('label');
			label.className = 'filter-check';
			const checked =
				S.prFilterState.review.size === 0 ||
				S.prFilterState.review.has(v)
					? 'checked'
					: '';
			label.innerHTML = `<input type="checkbox" data-pr-filter-review="${v}" ${checked}> ${v === 'NO_REVIEW' ? 'no review' : v.toLowerCase()}`;
			rlist.appendChild(label);
		}
		rlist.querySelectorAll('[data-pr-filter-review]').forEach((cb) => {
			cb.addEventListener('change', () => {
				// if all checked, clear set (means no filter)
				const checked = [
					...rlist.querySelectorAll(
						'[data-pr-filter-review]:checked',
					),
				].map((c) => c.dataset.prFilterReview);
				const allVals = [
					'NO_REVIEW',
					'CHANGES_REQUESTED',
					'APPROVED',
					'COMMENTED',
				];
				S.prFilterState.review.clear();
				if (checked.length && checked.length < allVals.length)
					checked.forEach((v) => S.prFilterState.review.add(v));
				replaceUrl();
				render();
			});
		});
	}
	const linkedSel = document.getElementById('prFilterLinked');
	if (linkedSel) linkedSel.value = S.prFilterState.linked;
}
document.addEventListener('click', (e) => {
	if (!e.target.closest('#filterBtn')) return;
	const panel = document.getElementById('filterPanel');
	const isHidden = !panel.classList.contains('is-visible');
	panel.classList.toggle('is-visible', isHidden);
	if (isHidden) syncFilterPanel();
});
// active-filter chips: × clears just that dimension (scoped per list —
// queue chips and PR chips share markup but clear through their own fn)
document.addEventListener('click', (e) => {
	const btn = e.target.closest('[data-clear-filter]');
	if (!btn) return;
	if (btn.closest('#activePrFilters')) {
		e.preventDefault();
		clearPrFilter(btn.dataset.clearFilter, btn.dataset.clearKey || '');
		return;
	}
	if (!btn.closest('#activeFilters')) return;
	e.preventDefault();
	clearQueueFilter(btn.dataset.clearFilter, btn.dataset.clearKey || '');
});
document.querySelectorAll('[data-filter-source]').forEach((cb) => {
	cb.addEventListener('change', () => {
		const s = cb.dataset.filterSource;
		if (!S.filterState.sources) S.filterState.sources = new Set();
		if (cb.checked) S.filterState.sources.add(s);
		else S.filterState.sources.delete(s);
		render();
		syncFilterPanel();
	});
});
document.querySelectorAll('[data-filter-prio]').forEach((cb) => {
	cb.addEventListener('change', () => {
		const p = cb.dataset.filterPrio;
		if (cb.checked) S.filterState.prios.add(p);
		else S.filterState.prios.delete(p);
		render();
		syncFilterPanel();
	});
});
document.querySelectorAll('[data-filter-status]').forEach((cb) => {
	cb.addEventListener('change', () => {
		const s = cb.dataset.filterStatus;
		if (!S.filterState.statuses) S.filterState.statuses = new Set();
		if (cb.checked) S.filterState.statuses.add(s);
		else S.filterState.statuses.delete(s);
		render();
		syncFilterPanel();
	});
});
document.getElementById('filterSecOnly')?.addEventListener('change', (e) => {
	S.filterState.secOnly = e.target.checked;
	if (e.target.checked) {
		document.getElementById('filterExcludeSec').checked = false;
		S.filterState.excludeSec = false;
	}
	render();
	syncFilterPanel();
});
document.getElementById('filterExcludeSec')?.addEventListener('change', (e) => {
	S.filterState.excludeSec = e.target.checked;
	if (e.target.checked) {
		document.getElementById('filterSecOnly').checked = false;
		S.filterState.secOnly = false;
	}
	render();
	syncFilterPanel();
});
document.getElementById('filterSearch')?.addEventListener('input', (e) => {
	S.filterState.search = e.target.value;
	render();
	syncFilterPanel();
});
document.getElementById('filterSort')?.addEventListener('change', (e) => {
	const v = e.target.value;
	if (QUEUE_SORT_VALUES.has(v)) {
		S.filterState.sort = v;
		replaceUrl();
		render();
		syncQueueSortHeaders();
	} else {
		S.filterState.sort = e.target.value;
		render();
	}
});

document.addEventListener('click', (e) => {
	const btn = e.target.closest('#tableHead [data-sort-col]');
	if (!btn) return;
	e.preventDefault();
	setQueueSort(nextQueueSort(btn.dataset.sortCol));
});
document.getElementById('filterClear')?.addEventListener('click', () => {
	if (S.globalRepo) setGlobalRepo(null);
	S.filterState = {
		prios: new Set(['P1', 'P2', 'P3', 'none']),
		sources: new Set([
			'detail',
			'github',
			'gitlab',
			'forgejo',
			'monday',
			'scan',
			'grom',
		]),
		statuses: new Set([
			'open',
			'in_progress',
			'blocked',
			'in_review',
			'resolved',
			'dismissed',
		]),
		labels: new Set(),
		secOnly: false,
		excludeSec: false,
		repos: new Set(),
		search: '',
		sort: 'priority',
	};
	document
		.querySelectorAll('[data-filter-prio]')
		.forEach((cb) => (cb.checked = true));
	document
		.querySelectorAll('[data-filter-status]')
		.forEach((cb) => (cb.checked = true));
	document
		.querySelectorAll('[data-filter-source]')
		.forEach((cb) => (cb.checked = true));
	document.getElementById('filterSecOnly').checked = false;
	document.getElementById('filterExcludeSec').checked = false;
	document.getElementById('filterSearch').value = '';
	document.getElementById('filterSort') &&
		(document.getElementById('filterSort').value = 'priority');
	document
		.querySelectorAll('[data-filter-repo]')
		.forEach((cb) => (cb.checked = true));
	document
		.querySelectorAll('[data-filter-label]')
		.forEach((cb) => (cb.checked = true));
	replaceUrl();
	render();
	syncFilterPanel();
	syncQueueSortHeaders();
});
