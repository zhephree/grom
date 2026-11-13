// filters.js — queue + PR filter state, filtering, panel sync (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { prLinkedIssueIdsOf, labelKeys, esc } from './utils.js';
import { isPrSettled } from './overview-store.js';
import { render } from './app.js';
import { replaceUrl } from './router.js';
import { setGlobalRepo } from './repo-focus.js';

export function inferBugSource(b) {
	if (b?.source) return String(b.source).toLowerCase();
	const id = String(b?.id || '');
	if (id.startsWith('scan-')) return 'scan';
	if (id.startsWith('gh-')) return 'github';
	if (id.startsWith('forgejo-')) return 'forgejo';
	if (id.startsWith('bug_')) return 'detail';
	return 'detail';
}

export function getFilteredQueue() {
	if (!S.overview) return [];
	let q = [...S.overview.queue];
	// priority
	q = q.filter((b) => S.filterState.prios.has(b.priority || 'none'));
	// source (GH #117: secondary SCM issues carry source github/forgejo)
	if (S.filterState.sources?.size)
		q = q.filter((b) => S.filterState.sources.has(inferBugSource(b)));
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
	else {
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
				label.innerHTML = `<input type="checkbox" data-filter-repo="${r}" checked> <span class="x-pr-90">${r.split('/')[1]}</span> <button class="btn x-queue-01" data-only-repo="${r}">only</button>`;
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
				hint.textContent = `Focused on ${S.globalRepo.split('/')[1]} — clear header to multi-select`;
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
				label.innerHTML = `<input type="checkbox" data-filter-label="${esc(k)}" checked> <span class="x-pr-90">${esc(name)}</span>`;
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
}
// --- PR filters & sorting ---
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
	else if (S.prFilterState.sort === 'mergeable') {
		const order = { MERGEABLE: 0, UNKNOWN: 1, CONFLICTING: 2 };
		all.sort(
			(a, b) =>
				(order[a._merge] ?? 1) - (order[b._merge] ?? 1) ||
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
			prHint.textContent = `Focused on ${S.globalRepo.split('/')[1]} — clear header to multi-select`;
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
document.getElementById('filterBtn')?.addEventListener('click', () => {
	const panel = document.getElementById('filterPanel');
	const isHidden = !panel.classList.contains('is-visible');
	panel.classList.toggle('is-visible', isHidden);
	if (isHidden) syncFilterPanel();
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
	S.filterState.sort = e.target.value;
	render();
});
document.getElementById('filterClear')?.addEventListener('click', () => {
	if (S.globalRepo) setGlobalRepo(null);
	S.filterState = {
		prios: new Set(['P1', 'P2', 'P3', 'none']),
		sources: new Set(['detail', 'github', 'forgejo', 'scan']),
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
		.querySelectorAll('[data-filter-source]')
		.forEach((cb) => (cb.checked = true));
	document.getElementById('filterSecOnly').checked = false;
	document.getElementById('filterExcludeSec').checked = false;
	document.getElementById('filterSearch').value = '';
	document.getElementById('filterSort').value = 'priority';
	document
		.querySelectorAll('[data-filter-repo]')
		.forEach((cb) => (cb.checked = true));
	document
		.querySelectorAll('[data-filter-label]')
		.forEach((cb) => (cb.checked = true));
	render();
	syncFilterPanel();
});
